import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, test, vi } from 'vitest';

import { getPubKeyFromPrivKey } from '../../src/crypto/curve_secp';
import { hashToCurveHexForKeyset } from '../../src/crypto/curves';
import {
  buildNutrootSecret,
  deriveReceiverKeyedNutrootSecret,
  keyTrialCache,
  nutrootScriptDigest,
  nutrootTweakPubkey,
  serializeNutrootLeaf,
  type NutrootLeaf,
  type NutrootConditionLeaf,
} from '../../src/crypto/nutroot';
import {
  inputDigest,
  proofInputContextKey,
  transactionInputs,
  verifyTransactionInputWitness,
} from '../../src/crypto/transcript';
import { NULL_LOGGER } from '../../src/logger';
import { Amount } from '../../src/model/Amount';
import type { Proof, SerializedBlindedMessage } from '../../src/model/types';
import { bytesToHex, hexToBytes } from '../../src/utils';
import {
  attachTransactionWitnesses,
  collectSpendInfoKeys,
  planHashlockLeaves,
  prepareScriptPathSpends,
  type NutrootWalletState,
} from '../../src/wallet/nutroot';
import type { CosignRequest } from '../../src/wallet/types';
import vectors from '../vectors/nutroot-v3.json';

const KEYSET = vectors.nut13_v3.keyset_id; // a v3 keyset id

// Deterministic key material, independent of any seed derivation.
const PRIV_A = '11'.repeat(32);
const PRIV_B = '22'.repeat(32);
const PUB_A = bytesToHex(getPubKeyFromPrivKey(hexToBytes(PRIV_A)));
const PUB_B = bytesToHex(getPubKeyFromPrivKey(hexToBytes(PRIV_B)));

function makeState(seed?: Uint8Array): NutrootWalletState {
  return {
    seed,
    counters: { peekNext: vi.fn().mockResolvedValue(0) },
    logger: NULL_LOGGER,
  };
}

function v3Proof(secret: string, spend_info?: Proof['spend_info']): Proof {
  return {
    id: KEYSET,
    amount: Amount.from(1),
    secret,
    C: '02' + 'aa'.repeat(32),
    ...(spend_info && { spend_info }),
  };
}

const OUTPUT: SerializedBlindedMessage = {
  amount: Amount.from(1),
  id: KEYSET,
  B_: '02' + 'bb'.repeat(32),
};

// The input digest of `inputs[0]` (or `ofSecret`) in the transaction over these inputs: each
// input signs its own message now (NUT-10), so tests verify against the input's digest.
function digestOf(
  inputs: Proof[],
  meltQuote?: { quoteId: string; amount: Amount },
  ofSecret?: string,
): Uint8Array {
  const proof = inputs.find((input) => input.secret === (ofSecret ?? inputs[0].secret))!;
  return transactionInputsOf(inputs, meltQuote).proofs.get(
    proofInputContextKey({ keysetId: proof.id, secret: proof.secret }),
  )!.digest;
}

function transactionInputsOf(inputs: Proof[], meltQuote?: { quoteId: string; amount: Amount }) {
  return transactionInputs({
    proofInputs: inputs.map((p) => ({
      amount: Amount.from(p.amount).toBigInt(),
      keysetId: p.id,
      Y: hashToCurveHexForKeyset(p.secret, p.id),
      C: p.C,
    })),
    blindedOutputs: [{ amount: OUTPUT.amount.toBigInt(), keysetId: OUTPUT.id, B_: OUTPUT.B_ }],
    meltQuoteOutputs: meltQuote
      ? [{ amount: meltQuote.amount.toBigInt(), quoteId: meltQuote.quoteId }]
      : undefined,
  });
}

describe('planHashlockLeaves', () => {
  test('plans only an unsigned input whose hashlock leaf the preimage opens', () => {
    const preimage = '11'.repeat(32);
    const hash = bytesToHex(sha256(hexToBytes(preimage)));
    const locked = (h: string) => {
      const b = buildNutrootSecret(PUB_A, [{ type: 'hashlock', n: 1, keys: [PUB_B], hash: h }]);
      return v3Proof(b.secret, { K: PUB_A, tree: b.spendInfo.tree });
    };
    const opens = locked(hash);
    const signed = { ...opens, witness: '{}' };
    const otherHash = locked('cc'.repeat(32));
    const treeless = v3Proof(PUB_A);
    const plan = (proofs: Proof[]) =>
      planHashlockLeaves(proofs, preimage, [PRIV_B], new Set(), makeState(), keyTrialCache());
    expect(plan([opens])).toEqual([{ secret: opens.secret, leafIndex: 0, preimage }]);
    expect(plan([signed, otherHash, treeless])).toEqual([]);
  });
});

/* --------------------------
 * collectSpendInfoKeys
 * -------------------------- */

describe('collectSpendInfoKeys', () => {
  test('bare bearer key: accepted when k*G is the secret, rejected otherwise', () => {
    const good = v3Proof(PUB_A, { k: PRIV_A });
    // A valid scalar that reconstructs neither the bare secret nor any tweak of it.
    const wrong = v3Proof(PUB_A, { k: PRIV_B });
    const keys = collectSpendInfoKeys([good, wrong], undefined, NULL_LOGGER);
    expect(bytesToHex(keys.get(PUB_A)!)).toBe(PRIV_A);
    expect(keys.size).toBe(1);
  });

  test('locked proof: recovers the tweaked key p` = k + t over the disclosed tree', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [PUB_B] }];
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(PUB_A, leaves);
    const proof = v3Proof(secret, { k: PRIV_A, tree });
    const keys = collectSpendInfoKeys([proof], undefined, NULL_LOGGER);
    const recovered = keys.get(secret);
    // What the mint verifies: the key path signature must be by the secret itself.
    expect(recovered).toBeDefined();
    expect(bytesToHex(getPubKeyFromPrivKey(recovered!))).toBe(secret);
  });

  test('empty tweak: recovers p` = k + tagged_hash(K) when no tree is disclosed', () => {
    const secret = bytesToHex(nutrootTweakPubkey(hexToBytes(PUB_A)));
    const proof = v3Proof(secret, { k: PRIV_A });
    const keys = collectSpendInfoKeys([proof], undefined, NULL_LOGGER);
    expect(bytesToHex(getPubKeyFromPrivKey(keys.get(secret)!))).toBe(secret);
  });

  test('refuses spend info carrying both k and E', () => {
    const proof = v3Proof(PUB_A, { k: PRIV_A, E: PUB_B });
    expect(() => collectSpendInfoKeys([proof], undefined, NULL_LOGGER)).toThrow(/both k and E/);
  });

  test('receiver-keyed E: trial-match recovers the key for bare and tweaked secrets', () => {
    const bare = deriveReceiverKeyedNutrootSecret({ receiverKey: PUB_A });
    const bareProof = v3Proof(bare.secret, { E: bare.spendInfo.E });
    const locked = deriveReceiverKeyedNutrootSecret({
      receiverKey: PUB_A,
      leaves: [{ type: 'threshold', n: 1, keys: [PUB_B] }],
    });
    const lockedProof = v3Proof(locked.secret, {
      E: locked.spendInfo.E,
      tree: locked.spendInfo.tree,
    });
    const keys = collectSpendInfoKeys([bareProof, lockedProof], PRIV_A, NULL_LOGGER);
    expect(bytesToHex(getPubKeyFromPrivKey(keys.get(bare.secret)!))).toBe(bare.secret);
    expect(bytesToHex(getPubKeyFromPrivKey(keys.get(locked.secret)!))).toBe(locked.secret);
    // The wrong static key matches nothing.
    const misses = collectSpendInfoKeys([bareProof, lockedProof], PRIV_B, NULL_LOGGER);
    expect(misses.size).toBe(0);
  });

  test('malformed, out-of-curve and non-reconstructing bearer keys are skipped, not thrown', () => {
    const shortK = v3Proof(PUB_A, { k: 'abcd' });
    const overOrder = v3Proof(PUB_B, { k: 'ff'.repeat(32) });
    // A valid scalar whose tweak over the disclosed tree lands elsewhere.
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(PUB_A, [{ type: 'threshold', n: 1, keys: [PUB_B] }]);
    const wrongTreeKey = v3Proof(secret, { k: PRIV_B, tree });
    const keys = collectSpendInfoKeys([shortK, overOrder, wrongTreeKey], undefined, NULL_LOGGER);
    expect(keys.size).toBe(0);
  });
});

/* --------------------------
 * prepareScriptPathSpends
 * -------------------------- */

describe('prepareScriptPathSpends', () => {
  const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [PUB_B] }];
  const built = buildNutrootSecret(PUB_A, leaves);
  const lockedProof = () => v3Proof(built.secret, { k: PRIV_A, tree: built.spendInfo.tree });

  test('resolves a plan: internal key from the bearer scalar, keys deduped lowercase', () => {
    const plan = { secret: built.secret, leafIndex: 0 };
    const out = prepareScriptPathSpends([lockedProof()], [plan], [PRIV_B.toUpperCase(), PRIV_B]);
    const spend = out.get(built.secret)!;
    expect(spend.K).toBe(PUB_A); // k*G, the control block's internal key
    expect(spend.keys).toEqual([PRIV_B]);
    expect(spend.leaf.type).toBe('threshold');
    expect(spend.tree).toEqual(built.spendInfo.tree);
  });

  test('refuses a plan naming a commit leaf', () => {
    const withCommit = buildNutrootSecret(PUB_A, [
      ...leaves,
      { type: 'commit', hash: 'cc'.repeat(32) },
    ]);
    const proof = v3Proof(withCommit.secret, { k: PRIV_A, tree: withCommit.spendInfo.tree });
    expect(() =>
      prepareScriptPathSpends([proof], [{ secret: withCommit.secret, leafIndex: 1 }], []),
    ).toThrow(/not a spend path/);
  });

  test('refuses a plan naming a leaf type the mint does not list', () => {
    // NUT-10: a mint treats a leaf type it does not list as unsatisfiable.
    const plan = { secret: built.secret, leafIndex: 0 };
    expect(() =>
      prepareScriptPathSpends([lockedProof()], [plan], [PRIV_B], { listed: ['0002'] }),
    ).toThrow(/mint does not list the threshold leaf type/);
    expect(() =>
      prepareScriptPathSpends([lockedProof()], [plan], [PRIV_B], { listed: ['0001'] }),
    ).not.toThrow();
  });

  test('takes the internal key from explicit spend_info.K when no scalar is present', () => {
    const proof = v3Proof(built.secret, { K: PUB_A.toUpperCase(), tree: built.spendInfo.tree });
    const out = prepareScriptPathSpends(
      [proof],
      [{ secret: built.secret, leafIndex: 0 }],
      [PRIV_B],
    );
    expect(out.get(built.secret)!.K).toBe(PUB_A);
  });

  test('recovers the internal key and leaf keys from a receiver-keyed proof', () => {
    const keyed = deriveReceiverKeyedNutrootSecret({ receiverKey: PUB_A, leaves });
    const proof = v3Proof(keyed.secret, {
      E: keyed.spendInfo.E,
      tree: keyed.spendInfo.tree,
      K: keyed.spendInfo.K,
    });
    const out = prepareScriptPathSpends(
      [proof],
      [{ secret: keyed.secret, leafIndex: 0 }],
      [PRIV_A, PRIV_B],
    );
    expect(out.get(keyed.secret)!.K).toBe(keyed.spendInfo.K);
  });

  test('a hashlock plan requires its preimage and carries it through', () => {
    const preimage = '11'.repeat(32);
    const hash = bytesToHex(sha256(hexToBytes(preimage)));
    const hashLeaves: NutrootLeaf[] = [{ type: 'hashlock', n: 1, keys: [PUB_B], hash }];
    const b = buildNutrootSecret(PUB_A, hashLeaves);
    const proof = v3Proof(b.secret, { k: PRIV_A, tree: b.spendInfo.tree });
    expect(() =>
      prepareScriptPathSpends([proof], [{ secret: b.secret, leafIndex: 0 }], [PRIV_B]),
    ).toThrow(/preimage/);
    const out = prepareScriptPathSpends(
      [proof],
      [{ secret: b.secret, leafIndex: 0, preimage }],
      [PRIV_B],
    );
    expect(out.get(b.secret)!.preimage).toBe(preimage);
    // A preimage that cannot open this hashlock never reaches a witness.
    expect(() =>
      prepareScriptPathSpends(
        [proof],
        [{ secret: b.secret, leafIndex: 0, preimage: '22'.repeat(32) }],
        [PRIV_B],
      ),
    ).toThrow(/does not open the hashlock leaf/);
  });

  test('refuses a preimage on a leaf that takes none', () => {
    const plan = { secret: built.secret, leafIndex: 0 };
    expect(() =>
      prepareScriptPathSpends([lockedProof()], [{ ...plan, preimage: '11'.repeat(32) }], [PRIV_B]),
    ).toThrow(/threshold leaf takes no preimage/);
  });

  test('rejects unresolvable plans before any request is built', () => {
    const proof = lockedProof();
    const plan = { secret: built.secret, leafIndex: 0 };
    expect(() => prepareScriptPathSpends([proof], [{ ...plan, secret: PUB_B }], [PRIV_B])).toThrow(
      /not in this transaction/,
    );
    expect(() => prepareScriptPathSpends([proof], [plan, plan], [PRIV_B])).toThrow(/twice/);
    // A legacy proof with the same text is a different proof (NUT-10) and never carries the tree:
    // the plan must skip it even when it is ordered first.
    const legacyTwin: Proof = { ...proof, id: `00${'11'.repeat(16)}`, spend_info: undefined };
    expect(
      prepareScriptPathSpends([legacyTwin, proof], [plan], [PRIV_B]).get(built.secret)?.tree,
    ).toEqual(built.spendInfo.tree);
    expect(() => prepareScriptPathSpends([proof], [{ ...plan, leafIndex: 1 }], [PRIV_B])).toThrow(
      /not disclosed/,
    );
    expect(() => prepareScriptPathSpends([proof], [{ ...plan, leafIndex: -1 }], [PRIV_B])).toThrow(
      /not disclosed/,
    );
    const bare = v3Proof(PUB_A, { k: PRIV_A }); // no tree at all
    expect(() =>
      prepareScriptPathSpends([bare], [{ secret: PUB_A, leafIndex: 0 }], [PRIV_B]),
    ).toThrow(/not disclosed/);
    const keyless = v3Proof(built.secret, { tree: built.spendInfo.tree });
    expect(() =>
      prepareScriptPathSpends([keyless], [{ secret: built.secret, leafIndex: 0 }], [PRIV_B]),
    ).toThrow(/internal key/);
    expect(() =>
      prepareScriptPathSpends([proof], [{ secret: built.secret, leafIndex: 0 }], []),
    ).toThrow(/1 signatures, 0 keys/);
  });

  test('recovers a verbatim leaf key from the privkeys held', () => {
    const out = prepareScriptPathSpends(
      [lockedProof()],
      [{ secret: built.secret, leafIndex: 0 }],
      [PRIV_B],
    );
    expect(out.get(built.secret)!.keys).toEqual([PRIV_B]);
  });

  test('an undecodable key source falls through, and no source at all fails loudly', () => {
    // An out-of-curve bearer scalar yields no internal key.
    const badScalar = v3Proof(built.secret, { k: 'ff'.repeat(32), tree: built.spendInfo.tree });
    expect(() =>
      prepareScriptPathSpends([badScalar], [{ secret: built.secret, leafIndex: 0 }], [PRIV_B]),
    ).toThrow(/internal key/);
    // An undecodable explicit K likewise.
    const badPoint = v3Proof(built.secret, {
      K: `02${'00'.repeat(32)}`,
      tree: built.spendInfo.tree,
    });
    expect(() =>
      prepareScriptPathSpends([badPoint], [{ secret: built.secret, leafIndex: 0 }], [PRIV_B]),
    ).toThrow(/internal key/);
    // A malformed k falls through to the explicit K beside it.
    const fallback = v3Proof(built.secret, { k: 'not-hex', K: PUB_A, tree: built.spendInfo.tree });
    const out = prepareScriptPathSpends(
      [fallback],
      [{ secret: built.secret, leafIndex: 0 }],
      [PRIV_B],
    );
    expect(out.get(built.secret)!.K).toBe(PUB_A);
  });

  test('a cosigner defers the key count to signing time', () => {
    const twoOfTwo: NutrootLeaf[] = [{ type: 'threshold', n: 2, keys: [PUB_A, PUB_B] }];
    const b = buildNutrootSecret(PUB_A, twoOfTwo);
    const proof = v3Proof(b.secret, { k: PRIV_A, tree: b.spendInfo.tree });
    const cosign = async () => ['00'.repeat(64)];
    const out = prepareScriptPathSpends(
      [proof],
      [{ secret: b.secret, leafIndex: 0, cosign }],
      [PRIV_B],
    );
    expect(out.get(b.secret)!.cosign).toBe(cosign);
  });
});

/* --------------------------
 * attachTransactionWitnesses
 * -------------------------- */

describe('attachTransactionWitnesses', () => {
  test('an aborted signal rejects before any input is signed', async () => {
    const input = v3Proof(PUB_A);
    const ac = new AbortController();
    ac.abort();
    await expect(
      attachTransactionWitnesses(
        { inputs: [input], outputs: [OUTPUT] },
        undefined,
        new Map([[PUB_A, hexToBytes(PRIV_A)]]),
        undefined,
        makeState(undefined),
        ac.signal,
      ),
    ).rejects.toThrow(/aborted/);
    expect(input.witness).toBeUndefined();
  });

  test('signs the key path from keyPathKeys, which carry the keys proofs hold in spend info', async () => {
    const fromExtra = v3Proof(PUB_A);
    // A random v3 output's key rides on the proof (spend_info.k), not in wallet state; callers
    // deliver it here through collectSpendInfoKeys, merged with any caller-held keys.
    const fromRandom = v3Proof(PUB_B, { k: PRIV_B });
    const state = makeState(undefined);
    const payload = { inputs: [fromExtra, fromRandom], outputs: [OUTPUT] };
    const extra = new Map([
      [PUB_A, hexToBytes(PRIV_A)],
      ...collectSpendInfoKeys([fromRandom], undefined, NULL_LOGGER),
    ]);
    await attachTransactionWitnesses(payload, undefined, extra, undefined, state);
    const inputs = [fromExtra, fromRandom];
    expect(
      verifyTransactionInputWitness(
        digestOf(inputs, undefined, fromExtra.secret),
        PUB_A,
        fromExtra.witness as string,
      ),
    ).toBe(true);
    expect(
      verifyTransactionInputWitness(
        digestOf(inputs, undefined, fromRandom.secret),
        PUB_B,
        fromRandom.witness as string,
      ),
    ).toBe(true);
  });

  test('signs the v3 input of a mixed transaction and leaves the legacy input alone', async () => {
    const legacy = { ...v3Proof(PUB_A), id: '00' + 'ab'.repeat(32), secret: 'plain', witness: 'w' };
    const input = v3Proof(PUB_B, { k: PRIV_B });
    const inputs = [legacy, input];
    await attachTransactionWitnesses(
      { inputs, outputs: [OUTPUT] },
      undefined,
      collectSpendInfoKeys([input], undefined, NULL_LOGGER),
      undefined,
      makeState(undefined),
    );
    expect(legacy.witness).toBe('w');
    const digest = digestOf(inputs, undefined, input.secret);
    expect(verifyTransactionInputWitness(digest, PUB_B, input.witness as string)).toBe(true);
  });

  test('a hashlock leaf spend carries its merkle path and preimage', async () => {
    const preimage = 'cd'.repeat(32);
    const hash = bytesToHex(sha256(hexToBytes(preimage)));
    const tree = buildNutrootSecret(PUB_A, [
      { type: 'threshold', n: 1, keys: [PUB_A] },
      { type: 'hashlock', n: 1, hash, keys: [PUB_B] },
    ]);
    const proof = v3Proof(tree.secret, { k: PRIV_A, tree: tree.spendInfo.tree });
    await attachTransactionWitnesses(
      { inputs: [proof], outputs: [OUTPUT] },
      undefined,
      undefined,
      prepareScriptPathSpends([proof], [{ secret: tree.secret, leafIndex: 1, preimage }], [PRIV_B]),
      makeState(undefined),
    );
    const w = JSON.parse(proof.witness as string) as {
      leaf: string;
      control: { path: string[] };
      signatures: string[];
      preimage: string;
    };
    expect(w.leaf).toBe(tree.spendInfo.tree[1]);
    expect(w.control.path).toHaveLength(1);
    expect(w.preimage).toBe(preimage);
    const digest = nutrootScriptDigest(
      digestOf([proof], undefined, proof.secret),
      hexToBytes(w.leaf),
    );
    expect(schnorr.verify(hexToBytes(w.signatures[0]), digest, hexToBytes(PUB_B).subarray(1))).toBe(
      true,
    );
  });

  test('a melt quote is part of the signed transcript', async () => {
    const input = v3Proof(PUB_A);
    const meltQuote = { quoteId: 'q1', amount: Amount.from(5) };
    const extra = new Map([[PUB_A, hexToBytes(PRIV_A)]]);
    await attachTransactionWitnesses(
      { inputs: [input], outputs: [OUTPUT] },
      meltQuote,
      extra,
      undefined,
      makeState(undefined),
    );
    expect(
      verifyTransactionInputWitness(digestOf([input], meltQuote), PUB_A, input.witness as string),
    ).toBe(true);
    // Without the quote container the digest differs: the witness must not verify.
    expect(verifyTransactionInputWitness(digestOf([input]), PUB_A, input.witness as string)).toBe(
      false,
    );
  });

  test('an unsignable v3 input fails loudly instead of reaching the mint', async () => {
    const input = v3Proof(PUB_A); // no seed, no keys anywhere
    await expect(
      attachTransactionWitnesses(
        { inputs: [input], outputs: [OUTPUT] },
        undefined,
        undefined,
        undefined,
        makeState(undefined),
      ),
    ).rejects.toThrow(/No key or script path plan to sign a v3 input/);
  });

  test('a pre-built witness is left alone', async () => {
    const input = v3Proof(PUB_A);
    input.witness = 'pre-built';
    await attachTransactionWitnesses(
      { inputs: [input], outputs: [OUTPUT] },
      undefined,
      new Map([[PUB_A, hexToBytes(PRIV_A)]]),
      undefined,
      makeState(undefined),
    );
    expect(input.witness).toBe('pre-built');
  });

  test('script path spend: the witness carries the leaf, control block and leaf signatures', async () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [PUB_B] }];
    const built = buildNutrootSecret(PUB_A, leaves);
    const input = v3Proof(built.secret, { k: PRIV_A, tree: built.spendInfo.tree });
    const spends = prepareScriptPathSpends(
      [input],
      [{ secret: built.secret, leafIndex: 0 }],
      [PRIV_B],
    );
    const payload = { inputs: [input], outputs: [OUTPUT] };
    await attachTransactionWitnesses(payload, undefined, undefined, spends, makeState(undefined));
    const witness = JSON.parse(input.witness as string) as {
      leaf: string;
      control: { K: string; path: string[] };
      signatures: string[];
    };
    expect(witness.leaf).toBe(built.spendInfo.tree[0]);
    expect(witness.control.K).toBe(PUB_A);
    expect(witness.signatures).toHaveLength(1);
    // The signature is by the leaf key over the leaf's script digest (NUT-10 script path).
    expect(
      schnorr.verify(
        hexToBytes(witness.signatures[0]),
        nutrootScriptDigest(digestOf([input]), hexToBytes(witness.leaf)),
        hexToBytes(PUB_B).subarray(1),
      ),
    ).toBe(true);
  });

  test('the cosigner is handed the transcript the digest was hashed from', async () => {
    const built = buildNutrootSecret(PUB_A, [{ type: 'threshold', n: 2, keys: [PUB_A, PUB_B] }]);
    const input = v3Proof(built.secret, { k: PRIV_A, tree: built.spendInfo.tree });
    let seen: CosignRequest | undefined;
    const cosign = async (request: CosignRequest) => {
      seen = request;
      return [bytesToHex(schnorr.sign(request.digest, hexToBytes(PRIV_B)))];
    };
    const spends = prepareScriptPathSpends(
      [input],
      [{ secret: built.secret, leafIndex: 0, cosign }],
      [PRIV_A],
    );
    await attachTransactionWitnesses(
      { inputs: [input], outputs: [OUTPUT] },
      undefined,
      undefined,
      spends,
      makeState(undefined),
    );
    expect((seen!.leaf as NutrootConditionLeaf).keys).toEqual([PUB_A, PUB_B]);
    expect(bytesToHex(seen!.transactionMessage)).toContain(bytesToHex(seen!.inputContainer));
    // The script digest is recomputable from the message, the container and the leaf, so a signer
    // can refuse anything it cannot verify.
    const recomputed = nutrootScriptDigest(
      inputDigest(sha256(seen!.transactionMessage), seen!.inputContainer),
      serializeNutrootLeaf(seen!.leaf),
    );
    expect(bytesToHex(recomputed)).toBe(bytesToHex(seen!.digest));
    expect(bytesToHex(seen!.digest)).toBe(
      bytesToHex(nutrootScriptDigest(digestOf([input]), hexToBytes(built.spendInfo.tree[0]))),
    );
  });

  test('a script path signature is valid for its own leaf only', async () => {
    const leaves: NutrootLeaf[] = [
      { type: 'after', n: 1, keys: [PUB_B], time: 1 },
      { type: 'threshold', n: 1, keys: [PUB_B] },
    ];
    const built = buildNutrootSecret(PUB_A, leaves);
    const spend = async (signedLeaf: number) => {
      const input = v3Proof(built.secret, { k: PRIV_A, tree: built.spendInfo.tree });
      const forLeaf = nutrootScriptDigest(
        digestOf([input]),
        hexToBytes(built.spendInfo.tree[signedLeaf]),
      );
      const cosign = () => Promise.resolve([bytesToHex(schnorr.sign(forLeaf, hexToBytes(PRIV_B)))]);
      await attachTransactionWitnesses(
        { inputs: [input], outputs: [OUTPUT] },
        undefined,
        undefined,
        prepareScriptPathSpends([input], [{ secret: built.secret, leafIndex: 1, cosign }], []),
        makeState(undefined),
      );
      return input.witness;
    };
    await expect(spend(1)).resolves.toContain(built.spendInfo.tree[1]);
    await expect(spend(0)).rejects.toThrow(/needs 1 valid signatures, 0 produced/);
  });

  test('the transcript a cosigner sees names companion inputs by Y, never by secret', async () => {
    const built = buildNutrootSecret(PUB_A, [{ type: 'threshold', n: 2, keys: [PUB_A, PUB_B] }]);
    const locked = v3Proof(built.secret, { k: PRIV_A, tree: built.spendInfo.tree });
    const companion: Proof = {
      id: `00${'33'.repeat(7)}`,
      amount: Amount.from(1),
      secret: 'companion-proof-secret',
      C: PUB_A,
    };
    let seen: CosignRequest | undefined;
    const cosign = async (request: CosignRequest) => {
      seen = request;
      return [bytesToHex(schnorr.sign(request.digest, hexToBytes(PRIV_B)))];
    };
    const spends = prepareScriptPathSpends(
      [locked, companion],
      [{ secret: locked.secret, leafIndex: 0, cosign }],
      [PRIV_A],
    );
    await attachTransactionWitnesses(
      { inputs: [locked, companion], outputs: [OUTPUT] },
      undefined,
      undefined,
      spends,
      makeState(undefined),
    );
    const message = bytesToHex(seen!.transactionMessage);
    expect(message).not.toContain(bytesToHex(utf8ToBytes(companion.secret)));
    expect(message).toContain(hashToCurveHexForKeyset(companion.secret, companion.id));
    expect(message).not.toContain(locked.secret);
    expect(locked.witness).toBeDefined();
  });

  test('cosigner signatures fill a threshold; invalid or duplicate extras are trimmed', async () => {
    const twoOfTwo: NutrootLeaf[] = [{ type: 'threshold', n: 2, keys: [PUB_A, PUB_B] }];
    const built = buildNutrootSecret(PUB_A, twoOfTwo);
    const makeInput = () => v3Proof(built.secret, { k: PRIV_A, tree: built.spendInfo.tree });

    const good = makeInput();
    const cosign = async ({ digest }: { digest: Uint8Array }) => [
      bytesToHex(schnorr.sign(digest, hexToBytes(PRIV_A))).toUpperCase(), // case-normalized
      '00'.repeat(64), // junk: trimmed, not forwarded
    ];
    const spends = prepareScriptPathSpends(
      [good],
      [{ secret: built.secret, leafIndex: 0, cosign }],
      [PRIV_B],
    );
    await attachTransactionWitnesses(
      { inputs: [good], outputs: [OUTPUT] },
      undefined,
      undefined,
      spends,
      makeState(undefined),
    );
    const witness = JSON.parse(good.witness as string) as { signatures: string[] };
    // Bounded at the leaf's key count, one valid signature per key (NUT-10 anti-stuffing).
    expect(witness.signatures).toHaveLength(2);

    const short = makeInput();
    const badSpends = prepareScriptPathSpends(
      [short],
      [{ secret: built.secret, leafIndex: 0, cosign: async () => [] }],
      [PRIV_B],
    );
    await expect(
      attachTransactionWitnesses(
        { inputs: [short], outputs: [OUTPUT] },
        undefined,
        undefined,
        badSpends,
        makeState(undefined),
      ),
    ).rejects.toThrow(/2 valid signatures, 1 produced/);
  });

  test('a script spend naming a secret outside the transaction fails', async () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [PUB_B] }];
    const built = buildNutrootSecret(PUB_A, leaves);
    const planned = v3Proof(built.secret, { k: PRIV_A, tree: built.spendInfo.tree });
    const spends = prepareScriptPathSpends(
      [planned],
      [{ secret: built.secret, leafIndex: 0 }],
      [PRIV_B],
    );
    const other = v3Proof(PUB_A);
    await expect(
      attachTransactionWitnesses(
        { inputs: [other], outputs: [OUTPUT] },
        undefined,
        new Map([[PUB_A, hexToBytes(PRIV_A)]]),
        spends,
        makeState(undefined),
      ),
    ).rejects.toThrow(/not in this transaction/);
  });
});
