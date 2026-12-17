import { assertNutrootSecret, isBlsKeyset, isNutrootSecret, schnorrSignDigest } from '../crypto';
import {
  createRandomSecretKey,
  getPubKeyFromPrivKey,
  normalizeSecpPubkey,
} from '../crypto/curve_secp';
import { hashToCurveHex } from '../crypto/curves';
import { parseSecret } from '../crypto/NUT10';
import {
  getP2PKSigFlag,
  getP2PKWitnessSignatures,
  hasP2PKSignedProof,
  maybeDeriveP2BKPrivateKeys,
  p2pkToSpendLeaves,
} from '../crypto/NUT11';
import { createBip32KeyPairDeriver, deriveQuoteLockKey } from '../crypto/NUT13';
import { verifyHTLCHash } from '../crypto/NUT14';
import {
  assertPreimageOpensLeaf,
  buildScriptPathWitness,
  NUTROOT_LEAF_TYPE,
  nutrootLeafTypeHex,
  parseNutrootLeaf,
  readDisclosedTree,
  type NutrootLeaf,
  type UnknownNutrootLeaf,
  type KeyTrialCache,
  keyTrialCache,
  recoverLeafKeySecretKeys,
  recoverReceiverKeyedSecretKey,
  selectRequiredLeafSignatures,
  nutrootLeafHash,
  nutrootScriptDigest,
  nutrootMerkleRoot,
  nutrootTweakSeckey,
  verifyNutrootSpendInfo,
} from '../crypto/nutroot';
import { inputsForPayload, signTransactionInput } from '../crypto/transcript';
import { type Logger, fail, failIf } from '../logger';
import { type Amount } from '../model/Amount';
import { CTSError } from '../model/Errors';
import { type MeltRequest } from '../model/types';
import type { Proof } from '../model/types/proof';
import { bytesToHex, hexToBytes } from '../utils';
import { budgetedYield, mapInChunks } from '../utils/chunked';

import { quoteCounterKey } from './CounterSource';
import type { ScriptPathPlan, LeafSpendOption, ProofSpendOptions } from './types';

/**
 * Wallet-side nutroot secrets logic: witness attachment, spend info key recovery, and script path
 * planning. Free functions over an explicit state slice, so Wallet stays orchestration.
 */

/**
 * The slice of wallet state the nutroot signing rules read.
 */
export type NutrootWalletState = {
  seed?: Uint8Array;
  counters: { peekNext(counterKey: string): Promise<number> };
  logger: Logger;
  /**
   * Leaf types the mint lists (NUT-10), once its info is loaded.
   */
  listedLeafTypes?: string[];
};

/**
 * One resolved script path spend, awaiting only its transaction input digest.
 */
export type ScriptPathSpend = {
  tree: string[];
  leafIndex: number;
  K: string;
  preimage?: string;
  keys: string[];
  leaf: NutrootLeaf;
  cosign?: ScriptPathPlan['cosign'];
};

/**
 * Drops the transaction witness from v3 point-secret proofs.
 *
 * @remarks
 * A nutroot witness signs one transaction (NUT-10), so it cannot follow a proof into a new one.
 * Left in place it would stop `attachTransactionWitnesses` signing, and the mint would refuse it.
 */
export function dropTransactionWitnesses(proofs: Proof[]): Proof[] {
  return proofs.map((proof) => {
    if (!isBlsKeyset(proof.id) || !isNutrootSecret(proof.secret)) return proof;
    const { witness, ...withoutWitness } = proof;
    void witness;
    return withoutWitness;
  });
}

/**
 * Attaches nutroot transaction witnesses to v3 point-secret inputs (NUT-10).
 *
 * @remarks
 * Builds the transcript from the request's own inputs and outputs, then signs each input's digest
 * with its spend-info key, delivered in `keyPathKeys`, or its script digest for a script path
 * spend. Signing is per input, so a mixed transaction signs its v3 inputs and leaves v0-v2 inputs
 * to their own rules (NUT-10). Inputs whose key is not recoverable are left unsigned and the mint
 * rejects them.
 */
export async function attachTransactionWitnesses(
  payload: Pick<MeltRequest, 'inputs' | 'outputs'>,
  meltQuote: { quoteId: string; amount: Amount; feeIndex?: number } | undefined,
  keyPathKeys: Map<string, Uint8Array> | undefined,
  scriptSpends: Map<string, ScriptPathSpend> | undefined,
  state: NutrootWalletState,
  signal?: AbortSignal,
): Promise<void> {
  const v3Inputs = payload.inputs.filter((p) => isBlsKeyset(p.id) && isNutrootSecret(p.secret));
  if (v3Inputs.length === 0) return;
  // Each input has its own input digest over the shared transcript (NUT-00), which names
  // inputs by Y, so hash each nutroot secret once here.
  // Hashing and signing are curve work per input, so both yield; nothing is posted yet, so an
  // abort here is safe.
  const Ys = new Map(
    await mapInChunks(v3Inputs, (p) => [p.secret, hashToCurveHex(p.secret, p.id)] as const, {
      signal,
    }),
  );
  const { transactionMessage, proofs: inputContexts } = inputsForPayload({
    inputs: payload.inputs.map((p) => {
      const Y = Ys.get(p.secret);
      return Y !== undefined && isBlsKeyset(p.id) ? { amount: p.amount, id: p.id, C: p.C, Y } : p;
    }),
    outputs: payload.outputs ?? [],
    ...(meltQuote && { meltQuote }),
  });
  // Script path spends first: they name their own leaf, so they take precedence over the key
  // path even where both are available. Everything but the signature was settled before the
  // request was built; only the digest was missing, and now it is not.
  for (const [secret, spend] of scriptSpends ?? []) {
    const input = payload.inputs.find((p) => p.secret === secret && isBlsKeyset(p.id));
    if (!input) {
      fail('Script path plan names a secret not in this transaction', state.logger);
    }
    const { digest: inputDigest, inputContainer } = inputContexts.get(Ys.get(input.secret)!)!;
    // NUT-10: script-path signatures sign the script digest, which binds the revealed leaf.
    const digest = nutrootScriptDigest(inputDigest, hexToBytes(spend.tree[spend.leafIndex]));
    const mine = spend.keys.map((k: string) => schnorrSignDigest(digest, k));
    // The co-signer sees the digest only now, which is why it is a hook and not a signature the
    // caller could have supplied up front: the digest covers the outputs, and those are only
    // fixed (and ordered) once the transaction is built.
    const theirs = spend.cosign
      ? await spend.cosign({
          digest,
          transactionMessage,
          inputContainer,
          leaf: spend.leaf,
        })
      : [];
    const signatures = selectRequiredLeafSignatures(spend.leaf, digest, [
      ...mine,
      ...theirs.map((sig: string) => sig.toLowerCase()),
    ]);
    input.witness = buildScriptPathWitness(
      spend.tree,
      spend.leafIndex,
      spend.K,
      signatures,
      spend.preimage,
    );
  }
  await mapInChunks(
    v3Inputs,
    (input) => {
      if (input.witness) return; // pre-built witness (e.g. script path): leave it alone
      const secretKey = keyPathKeys?.get(input.secret);
      const context = inputContexts.get(Ys.get(input.secret)!);
      if (secretKey && context) input.witness = signTransactionInput(context.digest, secretKey);
    },
    { signal },
  );
  // Every v3 input signs (NUT-10), so an unsigned one is a request the mint will refuse.
  // Say which proof and why here, rather than letting it come back as a witness error naming
  // nothing: the cause is a key this wallet does not hold, or a plan it was not handed.
  const unsigned = v3Inputs.find((p) => !p.witness);
  if (unsigned) {
    fail('No key or script path plan to sign a v3 input', state.logger, {
      id: unsigned.id,
      amount: unsigned.amount.toString(),
    });
  }
}

/**
 * What each proof can be spent through; see `Wallet.spendOptions`.
 */
export function proofSpendOptions(
  proofs: Proof[],
  opts: { privkey?: string | string[]; now?: number; preimage?: string } | undefined,
  state: NutrootWalletState,
): ProofSpendOptions[] {
  const privkeys = opts?.privkey === undefined ? [] : [opts.privkey].flat();
  if (opts?.now != null && !Number.isFinite(opts.now)) {
    throw new CTSError('now must be a finite number of Unix seconds');
  }
  const now = opts?.now ?? Math.floor(Date.now() / 1000);
  // One cache for the call: a key is derived once however many proofs it is tried on.
  const cache = keyTrialCache();
  return proofs.map((proof) => spendOptionsOf(proof, privkeys, now, cache, state, opts?.preimage));
}

function spendOptionsOf(
  proof: Proof,
  privkeys: string[],
  now: number,
  cache: KeyTrialCache,
  state: NutrootWalletState,
  preimage?: string,
): ProofSpendOptions {
  if (!isBlsKeyset(proof.id)) return legacySpendOptions(proof, privkeys, now, cache, preimage);
  assertNutrootSecret(proof.secret);

  // Key path: the spend-info key, bearer or receiver-keyed. Nothing scans the seed: every v3
  // output this wallet makes keeps its key in spend info, and a lost one is a NUT-09 restore.
  const keyPath = collectSpendInfoKeys([proof], privkeys, state.logger, cache).has(proof.secret);

  const info = proof.spend_info;
  const mine = info?.k !== undefined ? 'bearer' : 'you';
  const tree = info?.tree;
  if (!tree || tree.length === 0) {
    // NUT-00: a NUMS offset without a tree is malformed.
    if (info?.u !== undefined) verifyNutrootSpendInfo(proof.secret, info);
    return withVerdict(keyPath, [], keyPath ? mine : 'other');
  }

  const K = proof.spend_info?.K ?? internalKeyOf(proof, privkeys, cache);
  if (!K) throw new CTSError('Disclosed tree needs an internal key to verify the proof secret');
  verifyNutrootSpendInfo(proof.secret, { ...proof.spend_info, K });

  const leaves = readDisclosedTree(tree);
  const hits = recoverLeafKeySecretKeys(tree, proof.spend_info?.E, privkeys, cache);
  // `u` was checked against `K` above, so a NUMS key is one nobody signs for.
  const unkeyed = info?.u !== undefined ? 'nobody' : 'other';
  const script = scriptOptions(leaves, hits, now, preimage, state.listedLeafTypes);
  return withVerdict(keyPath, script, keyPath ? mine : unkeyed);
}

/**
 * Spend options for a pre-v3 proof: an unlocked secret spends as it stands, a NUT-11 lock reads as
 * leaves, and an unknown NUT-10 kind or a malformed NUT-10 secret throws.
 */
function legacySpendOptions(
  proof: Proof,
  privkeys: string[],
  now: number,
  cache: KeyTrialCache,
  preimage?: string,
): ProofSpendOptions {
  try {
    parseSecret(proof.secret);
  } catch (e) {
    // A JSON array this wallet cannot read is not a bearer secret: a mint with a laxer parser may
    // still enforce it as a lock, so it fails closed like any other condition it cannot judge.
    if (typeof proof.secret !== 'string' || proof.secret.trimStart().startsWith('[')) throw e;
    return withVerdict(true, [], 'bearer'); // not a NUT-10 secret: a bearer proof anyone can spend
  }
  const leaves = p2pkToSpendLeaves(proof.secret);
  // Held keys by x coordinate, so an x-only import matches either parity (NUT-11 signatures are
  // x-only). A P2BK proof's keys are blinded, so the held keys are their derivations (NUT-28).
  const blinded = proof.p2pk_e !== undefined;
  const scalars = blinded ? maybeDeriveP2BKPrivateKeys(privkeys, proof) : privkeys;
  const held = new Set(scalars.map((k) => cache.pubkey(k).slice(2)));
  const hits = leaves.flatMap((leaf, leafIndex) =>
    leaf.keys.flatMap((key, keyIndex) =>
      held.has(key.slice(2)) ? [{ leafIndex, keyIndex, blinded }] : [],
    ),
  );
  // NUT-11: a SIG_INPUTS signature covers the secret alone, so one that came with the proof is
  // already in other hands. A SIG_ALL one cannot be checked without its transaction, so any counts.
  const signed = proof.witness ? getP2PKWitnessSignatures(proof.witness).length > 0 : false;
  const sigAll = getP2PKSigFlag(proof.secret) === 'SIG_ALL';
  const exposed = signed
    ? (pubkey: string) => sigAll || hasP2PKSignedProof(pubkey, proof)
    : undefined;
  return withVerdict(false, scriptOptions(leaves, hits, now, preimage), 'nobody', exposed);
}

/**
 * Judges each leaf from the key hits against it, at `now`. A `preimage` opens the hashlock leaves
 * whose hash it matches.
 */
function scriptOptions(
  leaves: Array<NutrootLeaf | UnknownNutrootLeaf>,
  hits: Array<{ leafIndex: number; keyIndex: number; blinded: boolean }>,
  now: number,
  preimage?: string,
  listed?: string[],
): LeafSpendOption[] {
  return leaves.map((leaf, leafIndex) => {
    if (leaf.type === 'commit') {
      return { leafIndex, leaf, heldKeys: [], satisfiable: false, blockedBy: 'commit' };
    }
    if (leaf.type === 'unknown') {
      // NUT-10: a mint treats a leaf type it does not list as unsatisfiable. With no list loaded
      // the leaf counts as open to others.
      const { version, leafType } = leaf;
      const unlisted = listed && !listed.includes(bytesToHex(new Uint8Array([version, leafType])));
      return {
        leafIndex,
        leaf: { type: 'unknown', version, leafType },
        heldKeys: [],
        satisfiable: false,
        blockedBy: unlisted ? 'unlisted-by-mint' : 'unknown',
      };
    }
    // One hit per leaf key slot: the same private key supplied twice is still one signer.
    const byKeyIndex = new Map(
      hits.filter((h) => h.leafIndex === leafIndex).map((h) => [h.keyIndex, h] as const),
    );
    const keys = [...byKeyIndex.values()]
      // Report the on-tree key, never the recovered scalar: this surface is for
      // planning and diagnostics, which apps log and store.
      .map(({ keyIndex, blinded }) => ({ keyIndex, pubkey: leaf.keys[keyIndex], blinded }));
    const option: LeafSpendOption = { leafIndex, leaf, heldKeys: keys, satisfiable: false };
    if (leaf.type === 'after') option.availableAt = leaf.time;
    // Order matters: a locktime is absolute; then too few keys held, which the leaf itself does
    // not show; a hashlock's preimage need is readable off leaf.type, so it reports last.
    // NUT-00: a disclosed leaf counts only when the mint lists its type.
    if (listed && !listed.includes(nutrootLeafTypeHex(NUTROOT_LEAF_TYPE[leaf.type]))) {
      option.blockedBy = 'unlisted-by-mint';
    } else if (leaf.type === 'after' && now < leaf.time) {
      option.blockedBy = 'locktime';
    } else if (keys.length < leaf.n) {
      option.blockedBy = 'threshold';
    } else if (leaf.type === 'hashlock' && !(preimage && verifyHTLCHash(preimage, leaf.hash))) {
      option.blockedBy = 'preimage';
    } else {
      option.satisfiable = true;
    }
    return option;
  });
}

/**
 * The one-line answer over the key path and every leaf; see `ProofSpendOptions.blockedBy`.
 */
function withVerdict(
  keyPath: boolean,
  script: LeafSpendOption[],
  keyPathHeldBy: ProofSpendOptions['keyPathHeldBy'],
  exposed?: (pubkey: string) => boolean,
): ProofSpendOptions {
  // A leaf is open to others when the keys this wallet does not hold meet its threshold; leaf keys
  // are distinct, as the leaf parsers reject duplicates. A leaf type the mint does not list is no
  // spend path (NUT-10). A held key whose signature is `exposed` counts for the others too.
  const foreign = script.filter(
    (o) =>
      o.blockedBy === 'unknown' ||
      (o.leaf.type !== 'commit' &&
        o.leaf.type !== 'unknown' &&
        o.blockedBy !== 'unlisted-by-mint' &&
        o.leaf.keys.length - o.heldKeys.filter((k) => !exposed?.(k.pubkey)).length >= o.leaf.n),
  );
  const opens = foreign.map((o) => o.availableAt ?? 0);
  // A key path another party holds spends at any time (NUT-00 receive check 2), and a bearer key
  // is anyone's who has seen the proof.
  if (keyPathHeldBy === 'other' || keyPathHeldBy === 'bearer') opens.push(0);
  const base = {
    canSpendKeyPath: keyPath,
    keyPathHeldBy,
    noOtherSpenderUntil: Math.min(...opens, Number.MAX_SAFE_INTEGER),
    script,
  };
  if (keyPath || script.some((o) => o.satisfiable)) return { ...base, spendable: true };
  const covered = (o: LeafSpendOption) =>
    o.leaf.type !== 'commit' && o.leaf.type !== 'unknown' && o.heldKeys.length >= o.leaf.n;
  const stuck = { ...base, spendable: false };
  // A locktime counts only on a leaf this wallet otherwise covers: a stranger's refund leaf is
  // not "unlocks later".
  const waiting = script.filter((o) => o.blockedBy === 'locktime' && covered(o));
  if (waiting.length) {
    const availableAt = Math.min(...waiting.map((o) => o.availableAt as number));
    return { ...stuck, blockedBy: 'locktime', availableAt };
  }
  if (script.some((o) => o.blockedBy === 'unlisted-by-mint' && covered(o))) {
    return { ...stuck, blockedBy: 'unlisted-by-mint' };
  }
  if (script.some((o) => o.blockedBy === 'preimage')) return { ...stuck, blockedBy: 'preimage' };
  if (script.some((o) => o.heldKeys.length > 0)) return { ...stuck, blockedBy: 'threshold' };
  return { ...stuck, blockedBy: 'not-keyed-to-you' };
}

/**
 * Plans the hashlock leaf `preimage` opens, for each v3 input that has no other way to sign.
 *
 * @remarks
 * Skips an input that is signed, named in `skip`, or spendable by the key path, so a preimage is
 * revealed only where it is needed.
 * @param skip - Secrets that already have a plan or a key path key.
 */
export function planHashlockLeaves(
  inputs: Proof[],
  preimage: string,
  privkeys: string[],
  skip: Set<string>,
  state: NutrootWalletState,
  cache: KeyTrialCache,
): ScriptPathPlan[] {
  const now = Math.floor(Date.now() / 1000);
  return inputs.flatMap((proof) => {
    if (!isBlsKeyset(proof.id) || proof.witness || skip.has(proof.secret)) return [];
    if (!proof.spend_info?.tree?.length) return [];
    const { script } = spendOptionsOf(proof, privkeys, now, cache, state, preimage);
    const open = script.find((o) => o.satisfiable && o.leaf.type === 'hashlock');
    return open ? [{ secret: proof.secret, leafIndex: open.leafIndex, preimage }] : [];
  });
}

/**
 * Resolves each script path plan against its input, ready for signing once the digest exists.
 *
 * @remarks
 * Runs on the original proofs, not the mint payload: `_prepareInputsForMint` strips spend_info, and
 * the tree and internal key live there. Everything except the signature is settled here, so a plan
 * that cannot be honoured fails before the request is built rather than at the mint.
 * @param opts.cache - Key trials to share with the caller's other lookups.
 * @param opts.listed - The leaf types the mint lists (NUT-10); unchecked when omitted.
 */
export function prepareScriptPathSpends(
  inputs: Proof[],
  plans: ScriptPathPlan[],
  privkeys: string[],
  opts?: { cache?: KeyTrialCache; listed?: string[] },
): Map<string, ScriptPathSpend> {
  const cache = opts?.cache ?? keyTrialCache();
  const listed = opts?.listed;
  const out = new Map<string, ScriptPathSpend>();
  for (const plan of plans) {
    // Same-text legacy and nutroot secrets are different proofs (NUT-10): only a v3 input can carry
    // the plan's tree.
    const proof = inputs.find((p) => p.secret === plan.secret && isBlsKeyset(p.id));
    if (!proof) {
      throw new CTSError(`Script path plan names a secret not in this transaction`);
    }
    if (out.has(plan.secret)) {
      throw new CTSError('Script path plan names the same input twice');
    }
    const tree = proof.spend_info?.tree;
    if (!tree || plan.leafIndex < 0 || plan.leafIndex >= tree.length) {
      throw new CTSError(`Script path plan names leaf ${plan.leafIndex}, which is not disclosed`);
    }
    const leaf = parseNutrootLeaf(hexToBytes(tree[plan.leafIndex]));
    if (leaf.type === 'commit') {
      throw new CTSError('Script path plan names a commit leaf, which is not a spend path');
    }
    // NUT-10: a mint treats a leaf type it does not list as unsatisfiable.
    if (listed && !listed.includes(nutrootLeafTypeHex(NUTROOT_LEAF_TYPE[leaf.type]))) {
      throw new CTSError(
        `Script path plan names leaf ${plan.leafIndex}, but the mint does not list the ${leaf.type} leaf type`,
      );
    }
    if (leaf.type === 'hashlock' && plan.preimage === undefined) {
      throw new CTSError('Script path plan for a hashlock leaf needs a preimage');
    }
    assertPreimageOpensLeaf(leaf, plan.preimage);
    // The control block's internal key, from whichever source the spend info offers (NUT-10).
    const K = internalKeyOf(proof, privkeys, cache);
    if (!K) {
      throw new CTSError('Script path spend needs the internal key, which the spend info lacks');
    }
    const recovered = recoverLeafKeySecretKeys(tree, proof.spend_info?.E, privkeys, cache)
      .filter((h) => h.leafIndex === plan.leafIndex)
      .map((h) => h.secretKey);
    const keys = [...new Set(recovered)];
    // A co-signer contributes signatures, not keys, so its share cannot be counted until the
    // digest exists. Everything else about the plan is checkable now.
    if (!plan.cosign && keys.length < leaf.n) {
      throw new CTSError(
        `Script path leaf needs ${leaf.n} signatures, ${keys.length} keys available`,
      );
    }
    out.set(plan.secret, {
      tree,
      leafIndex: plan.leafIndex,
      K,
      ...(plan.preimage !== undefined && { preimage: plan.preimage }),
      keys,
      leaf,
      ...(plan.cosign && { cosign: plan.cosign }),
    });
  }
  return out;
}

/**
 * The internal key `K` behind a proof's secret, from its spend info: explicit, from a bearer
 * scalar, or trial-matched from a receiver-keyed ephemeral. Undefined when none applies.
 */
function internalKeyOf(proof: Proof, privkeys: string[], cache: KeyTrialCache): string | undefined {
  const info = proof.spend_info;
  if (!info) return undefined;
  if (info.k && /^[0-9a-f]{64}$/.test(info.k)) {
    try {
      return bytesToHex(getPubKeyFromPrivKey(hexToBytes(info.k)));
    } catch {
      return undefined;
    }
  }
  if (info.E) {
    for (const priv of privkeys) {
      const hit = recoverReceiverKeyedSecretKey(proof.secret, info.E, priv, info.tree, cache);
      if (hit) return hit.internalKey;
    }
  }
  if (info.K) {
    try {
      return normalizeSecpPubkey(info.K);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Collects key-path keys from the inputs' spend info, keyed by secret hex.
 *
 * @remarks
 * Two sources (NUT-10): a bearer `k`, verified by `k*G`, and a receiver-keyed `E`, which
 * trial-matches against the static keys the caller holds. Proofs whose key is neither are left
 * unsigned; the mint refuses them, which is the honest outcome.
 */
export function collectSpendInfoKeys(
  inputs: Proof[],
  privkeys: string | string[] | undefined,
  logger: Logger,
  cache: KeyTrialCache = keyTrialCache(),
): Map<string, Uint8Array> {
  const keys = new Map<string, Uint8Array>();
  const statics = privkeys === undefined ? [] : [privkeys].flat();
  for (const proof of inputs) {
    const E = proof.spend_info?.E;
    // `k` and `E` are mutually exclusive (NUT-10). Both present is the shape a re-gifted
    // receiver-keyed scalar takes, and that scalar is `p_static + r_i`: whoever knows `r_i`
    // recovers the receiver's static private key from it. The receive cascade rejects this, but
    // it only runs on receive, and melt reaches here directly. Refuse loudly wherever it appears:
    // this is a compromised key, not an input that merely cannot be signed.
    if (E !== undefined && proof.spend_info?.k !== undefined) {
      fail('Spend info carries both k and E', logger);
    }
    if (E && statics.length > 0) {
      for (const priv of statics) {
        const tree = proof.spend_info?.tree;
        const hit = recoverReceiverKeyedSecretKey(proof.secret, E, priv, tree, cache);
        if (hit) {
          keys.set(proof.secret, hexToBytes(hit.secretKey));
          break;
        }
      }
    }
    const k = proof.spend_info?.k;
    if (!k || !/^[0-9a-f]{64}$/.test(k)) continue;
    try {
      const kBytes = hexToBytes(k);
      if (bytesToHex(getPubKeyFromPrivKey(kBytes)) === proof.secret) {
        keys.set(proof.secret, kBytes);
        continue;
      }
      // Locked proof: the key path signs with p' = k + t over the disclosed tree.
      const tree = proof.spend_info?.tree;
      if (tree && tree.length > 0) {
        const root = nutrootMerkleRoot(tree.map((leaf) => nutrootLeafHash(hexToBytes(leaf))));
        const tweaked = nutrootTweakSeckey(kBytes, root);
        if (bytesToHex(getPubKeyFromPrivKey(tweaked)) === proof.secret) {
          keys.set(proof.secret, tweaked);
        }
        continue;
      }
      // Empty tweak, no tree (NUT-10): p' = k + tagged_hash(tag, K). A true aggregate has no
      // single holder of `k`, so this reaches only a single-party key using the same form.
      const empty = nutrootTweakSeckey(kBytes);
      if (bytesToHex(getPubKeyFromPrivKey(empty)) === proof.secret) {
        keys.set(proof.secret, empty);
      }
    } catch {
      // invalid scalar: leave unsigned
    }
  }
  return keys;
}

/**
 * Creates a quote lock keypair; the full contract is documented on `Wallet.createQuoteLockKey`.
 *
 * @remarks
 * Seed-derived under `mintPubkey` from a freshly reserved quote counter when seeded, random
 * otherwise. Reserving (and any persistence events it fires) is the caller's, via
 * `reserveQuoteCounter`.
 */
export async function createQuoteLockKeyPair(
  seed: Uint8Array | undefined,
  mintPubkey: string | undefined,
  reserveQuoteCounter: () => Promise<number>,
): Promise<{ pubkey: string; privkey: string }> {
  if (seed && mintPubkey) {
    return deriveQuoteLockKey(seed, mintPubkey, await reserveQuoteCounter());
  }
  const privkey = createRandomSecretKey();
  return { pubkey: bytesToHex(getPubKeyFromPrivKey(privkey)), privkey: bytesToHex(privkey) };
}

/**
 * Headroom over the quote counter when recovering a quote lock key, covering quotes created by
 * another session since the counter was last persisted.
 */
const QUOTE_SCAN_HEADROOM = 128;

/**
 * Floor on the scan: a seed-only restore recovers no quote cursor (the counter is not derivable
 * from the seed), so the cursor reads 0 and the headroom alone would stop at 128.
 */
const QUOTE_SCAN_MIN_DEPTH = 1024;

/**
 * Scans for the key behind a quote lock pubkey, returning it with the counter it sits at; the full
 * contract is documented on `Wallet.recoverQuoteLockKey`. Returns undefined for a pubkey the seed
 * never derived there.
 *
 * @remarks
 * `publishedMintPubkey` is the mint's NUT-06 `pubkey`, the default scope. `counterKey` is absent
 * for the NUT-20 BIP-32 path, which the wallet keeps no cursor for, so by default it is scanned to
 * the floor depth.
 */
export async function scanQuoteLockKey(
  pubkey: string,
  publishedMintPubkey: string | undefined,
  state: NutrootWalletState,
  options?: {
    signal?: AbortSignal;
    mintPubkey?: string;
    derivation?: 'hmac' | 'bip32';
    minCounter?: number;
    maxCounter?: number;
  },
): Promise<{ privkey: string; counter: number; counterKey?: string } | undefined> {
  if (!state.seed) fail('recoverQuoteLockKey requires a seeded wallet', state.logger);
  const seed = state.seed;
  const mintPubkey = quoteLockScanScope(publishedMintPubkey, options, state.logger);
  const derive = mintPubkey
    ? (counter: number) => deriveQuoteLockKey(seed, mintPubkey, counter)
    : createBip32KeyPairDeriver(seed, 'QuoteLock');
  const normalizedPubkey = normalizeSecpPubkey(pubkey);
  const counterKey = mintPubkey ? quoteCounterKey(mintPubkey) : undefined;
  const next = counterKey ? await state.counters.peekNext(counterKey) : 0;
  // A BIP-32 counter is a non-hardened child index.
  const ceiling = mintPubkey ? Number.MAX_SAFE_INTEGER : 2 ** 31 - 1;
  const first = options?.minCounter ?? 0;
  const defaultLast = Math.max(first + QUOTE_SCAN_MIN_DEPTH, next + QUOTE_SCAN_HEADROOM) - 1;
  const last = options?.maxCounter ?? Math.min(defaultLast, ceiling);
  failIf(
    !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(last) ||
      first < 0 ||
      first > ceiling ||
      last > ceiling,
    `recoverQuoteLockKey: minCounter and maxCounter must be integers in [0, ${ceiling}]`,
    state.logger,
  );
  failIf(last < first, 'recoverQuoteLockKey: maxCounter is below minCounter', state.logger);
  const step = budgetedYield(options?.signal);
  for (let counter = first; counter <= last; counter++) {
    await step();
    const key = derive(counter);
    if (key.pubkey === normalizedPubkey) return { privkey: key.privkey, counter, counterKey };
  }
  return undefined;
}

/**
 * The mint identity key a quote lock scan runs under, or undefined for the NUT-20 BIP-32 path.
 */
function quoteLockScanScope(
  publishedMintPubkey: string | undefined,
  options: { mintPubkey?: string; derivation?: 'hmac' | 'bip32' } | undefined,
  logger: Logger,
): string | undefined {
  const derivation = options?.derivation ?? 'hmac';
  failIf(
    derivation !== 'hmac' && derivation !== 'bip32',
    "recoverQuoteLockKey: derivation must be 'hmac' or 'bip32'",
    logger,
  );
  if (derivation === 'bip32') {
    failIf(
      !!options?.mintPubkey,
      'recoverQuoteLockKey: mintPubkey does not apply to the bip32 derivation',
      logger,
    );
    return undefined;
  }
  // The published pubkey is taken as is until mint info signatures are verified.
  const scope = options?.mintPubkey || publishedMintPubkey;
  if (!scope) {
    fail(
      'recoverQuoteLockKey: the mint publishes no NUT-06 pubkey to scope quote lock keys to',
      logger,
    );
  }
  return normalizeSecpPubkey(scope);
}

/**
 * Asserts the mint locked a quote to the key it was asked for, and returns the key it echoed.
 *
 * @remarks
 * A locked quote the wallet cannot sign for is worthless, and the wallet only finds that out at
 * mint time unless it checks here. Shared by every path that sends a pubkey, because the way this
 * went missing once already was a new locked path being added beside the ones that had it.
 */
export function assertQuoteLockedTo(
  res: { pubkey?: string },
  requested: string,
  logger: Logger,
): string {
  if (typeof res.pubkey !== 'string') fail('Mint returned unlocked mint quote', logger);
  const returned = res.pubkey;
  if (returned.toLowerCase() !== requested) {
    fail('Mint quote is not locked to the requested pubkey', logger);
  }
  return returned;
}
