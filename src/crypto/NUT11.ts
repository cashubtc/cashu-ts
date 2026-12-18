import { schnorr } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

import { type Logger, NULL_LOGGER } from '../logger';
import { CTSError } from '../model/Errors';
import { type OutputDataLike } from '../model/OutputData';
import { type HTLCWitness, type P2PKWitness, type Proof } from '../model/types';
import {
  MAX_P2BK_SLOTS,
  MAX_P2PK_PUBKEYS,
  MAX_P2PK_SIGNATURES,
  MAX_WITNESS_LENGTH,
  NUTROOT_MAX_SLOTS,
} from '../utils/limits';
import { type NUT10Option } from '../wallet/types/payment-requests';

import {
  computeMessageDigest,
  type DigestInput,
  getValidSigners,
  schnorrSignDigest,
  schnorrVerifyDigest,
  type PrivKey,
} from './core';
import { isNutrootSecret } from './curve_bls';
import { normalizeSecpPubkey } from './curve_secp';
import {
  getTagInt,
  getTagScalar,
  getDataField,
  getTag,
  getTags,
  assertSecretKind,
  createSecret,
  type Secret,
  type SpendingConditionsBase,
  getSecretKind,
} from './NUT10';
import { deriveP2BKSecretKeys } from './NUT28';
import type { NutrootConditionLeaf } from './nutroot';

export const SigFlags = {
  SIG_INPUTS: 'SIG_INPUTS',
  SIG_ALL: 'SIG_ALL',
} as const;
export type SigFlag = (typeof SigFlags)[keyof typeof SigFlags];
const VALID_SIG_FLAGS: ReadonlySet<SigFlag> = new Set(Object.values(SigFlags));

export type LockState = 'PERMANENT' | 'ACTIVE' | 'EXPIRED';

export type P2PKSpendingPath = 'MAIN' | 'REFUND' | 'UNLOCKED' | 'FAILED';

/**
 * Tag entry for additional NUT-11 P2PK secret tags.
 */
export type P2PKTag = [key: string, ...values: string[]];

/**
 * Shared NUT-11 lock tags, reused by P2PK (NUT-11) and HTLC (NUT-14).
 *
 * @remarks
 * Every field is optional and maps onto an optional NUT-11 tag. `pubkeys` (additional / receiver
 * keys) is _always_ optional (a keyless HTLC spends by preimage alone). The mandatory lock material
 * lives in {@link SpendingConditionsBase.data}.
 */
export type P2PKConditions = {
  pubkeys?: string[];
  locktime?: number;
  refundKeys?: string[];
  requiredSignatures?: number;
  requiredRefundSignatures?: number;
  additionalTags?: P2PKTag[];
  blindKeys?: boolean; // default false
  sigFlag?: SigFlag;
};

/**
 * A complete, persistable lock for the P2PK-based family.
 *
 * @remarks
 * Comprises the NUT-10 {@link SpendingConditionsBase} envelope plus NUT-11 family
 * {@link P2PKConditions} tags. `data` is a pubkey for `'P2PK'`, a hashlock for `'HTLC'`.
 */
export type P2PKOptions = SpendingConditionsBase & P2PKConditions & { kind: 'P2PK' | 'HTLC' };

/**
 * Signature info for a single spending path (main or refund).
 */
export interface P2PKPathInfo {
  /**
   * Canonical hex pubkeys eligible to sign for this path.
   */
  pubkeys: string[];
  /**
   * Number of signatures required (threshold).
   */
  requiredSigners: number;
  /**
   * Canonical hex pubkeys whose signatures were accepted.
   */
  receivedSigners: string[];
}

export interface P2PKVerificationResult {
  /**
   * True when the proof is currently spendable via the returned path.
   */
  success: boolean;
  /**
   * Which spending path was evaluated.
   *
   * - `MAIN`: main P2PK pubkeys satisfied the threshold.
   * - `REFUND`: refund pubkeys satisfied the threshold after locktime expiry.
   * - `UNLOCKED`: no active signer requirement remains, so anyone can spend.
   * - `FAILED`: the proof is well-formed but the required threshold was not met.
   */
  path: P2PKSpendingPath;
  /**
   * Current lock state derived from the proof secret.
   *
   * - `PERMANENT`: no finite locktime is set.
   * - `ACTIVE`: a finite locktime exists and has not expired yet.
   * - `EXPIRED`: the finite locktime has already expired.
   */
  lockState: LockState;
  /**
   * Locktime from the proof secret as a unix timestamp, or `Infinity` for a permanent lock.
   */
  locktime: number;
  /**
   * Main spending path info — always populated.
   */
  main: P2PKPathInfo;
  /**
   * Refund spending path info — empty pubkeys/signers if no refund keys configured.
   */
  refund: P2PKPathInfo;
}

/**
 * @internal
 */
type WitnessData = {
  preimage?: string;
  signatures: string[];
};

// NUT-11 tag keys that map onto structured lock fields, so they are reserved as additional tags.
const P2PK_KNOWN_TAG_KEYS = new Set([
  'locktime',
  'pubkeys',
  'n_sigs',
  'refund',
  'n_sigs_refund',
  'sigflag',
]);

/**
 * True if a tag key is one NUT-11 reserves.
 *
 * @internal
 */
export function isP2PKKnownTagKey(key: string): boolean {
  return P2PK_KNOWN_TAG_KEYS.has(key);
}

// ------------------------------
// NUT-11 Secrets
// ------------------------------

/**
 * Returns `tags` with the keys of each `pubkeys` and `refund` tag validated and lowercased.
 *
 * @throws If any of those keys is not a compressed secp256k1 point.
 * @internal
 */
export function normalizeKeyTags(tags?: string[][]): string[][] | undefined {
  return tags?.map((tag) =>
    tag[0] === 'pubkeys' || tag[0] === 'refund'
      ? [tag[0], ...tag.slice(1).map((key) => normalizeSecpPubkey(key))]
      : tag,
  );
}

/**
 * Create a P2PK secret.
 *
 * @param pubkey - The 33-byte compressed pubkey to add to Secret.data.
 * @param tags - Optional. Additional P2PK tags.
 * @throws If a pubkey (the data key, or one in a `pubkeys` or `refund` tag) is not a compressed
 *   secp256k1 point, or the sigflag is unrecognised.
 */
export function createP2PKsecret(pubkey: string, tags?: string[][]): string {
  const secret = createSecret('P2PK', normalizeSecpPubkey(pubkey), normalizeKeyTags(tags));
  parseP2PKSecret(secret); // validates
  return secret;
}

/**
 * Parse a P2PK Secret and validate NUT-10 shape and NUT-11 tag-level constraints.
 *
 * @remarks
 * Layer 1 validation: Checks NUT-10 structure, rejects duplicate or key-only P2PK tags, and
 * validates sigflag value. Does NOT validate cross-tag semantics (e.g. n_sigs <= pubkeys) — use
 * {@link verifyP2PKSpendingConditions} for full semantic validation.
 * @param secret - The Proof secret.
 * @returns Secret object.
 * @throws If the NUT-10 secret is oversized or malformed, a P2PK tag is duplicated or key-only, or
 *   sigflag is unrecognised.
 */
export function parseP2PKSecret(secret: string | Secret): Secret {
  // HTLC extends P2PK, so we include it in our expected list.
  const parsed = assertSecretKind(['P2PK', 'HTLC'], secret);
  assertP2PKTagRules(getTags(parsed));
  const flag = getTagScalar(parsed, 'sigflag');
  if (flag !== undefined) assertSigFlag(flag);
  return parsed;
}

// ------------------------------
// Normalizer Functions
// ------------------------------

/**
 * Validate and canonicalise an HTLC hashlock (a SHA-256 digest).
 *
 * @remarks
 * Lowercases so the stored hashlock byte-matches the lowercase output of createHTLCHash() /
 * verifyHTLCHash().
 * @param hashlock - Expected 64-char hex string.
 * @throws If not a 64-character hex string.
 * @internal
 */
export function normalizeHashlock(hashlock: string): string {
  if (typeof hashlock !== 'string' || !/^[0-9a-f]{64}$/i.test(hashlock)) {
    throw new CTSError('HTLC hashlock must be a 64-character hex string (SHA-256)');
  }
  return hashlock.toLowerCase();
}

/**
 * Dedupes pubkeys by their x-only portion (last 64 chars).
 *
 * @remarks
 * Pubkeys are normalized before dedupe. The list is capped at {@link NUTROOT_MAX_SLOTS} entries,
 * duplicates included, as no lock can hold more.
 * @param keys - Raw key strings.
 * @throws If any key is malformed, or the list is over the cap.
 * @internal
 */
export function dedupeP2PKPubkeys(keys: string[]): string[] {
  if (keys.length > NUTROOT_MAX_SLOTS) {
    throw new CTSError(`Too many pubkeys: ${keys.length}, maximum is ${NUTROOT_MAX_SLOTS}`);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keys) {
    const k = normalizeSecpPubkey(raw);
    const xOnly = k.slice(-64);
    if (!seen.has(xOnly)) {
      seen.add(xOnly);
      result.push(k);
    }
  }
  return result;
}

/**
 * Validate and normalize a {@link P2PKOptions} into a canonical, deduplicated copy (not mutated).
 *
 * @remarks
 * Dedupes keys, defaults the signature threshold, and rejects unsatisfiable thresholds.
 * `LockBuilder` and `PaymentRequest.toP2PKOptions()` call this internally.
 * @internal
 */
export function normalizeP2PKOptions(p2pk: P2PKOptions): P2PKOptions {
  const { kind } = p2pk;
  if (kind !== 'P2PK' && kind !== 'HTLC') {
    throw new CTSError(`Unknown lock kind: ${String(kind)}`);
  }
  if (typeof p2pk.data !== 'string' || p2pk.data.length === 0) {
    throw new CTSError(`${kind} requires a ${kind === 'HTLC' ? 'hashlock' : 'pubkey'} in data`);
  }
  const refundKeys = dedupeP2PKPubkeys(p2pk.refundKeys ?? []);

  let data = p2pk.data;
  let pubkeys: string[];
  if (kind === 'P2PK') {
    // data = primary pubkey, extras ride the pubkeys tag; dedupe both, data first.
    const all = dedupeP2PKPubkeys([p2pk.data, ...(p2pk.pubkeys ?? [])]);
    data = all[0];
    pubkeys = all.slice(1);
  } else {
    // data is a hashlock (SHA-256), not a key; validate + canonicalise it. Only the
    // (optional) pubkeys tag carries signers.
    data = normalizeHashlock(data);
    pubkeys = dedupeP2PKPubkeys(p2pk.pubkeys ?? []);
  }

  // Signers: P2PK - data key + pubkeys; HTLC - data is a hash, so only pubkeys.
  const signerCount = (kind === 'P2PK' ? 1 : 0) + pubkeys.length;
  // NUT-28 slot map: [data, ...pubkeys, ...refund]. `data` always fills slot 0 (a pubkey for
  // P2PK, a hashlock for HTLC), so HTLC allows one fewer key.
  const slotCount = 1 + pubkeys.length + refundKeys.length;
  if (slotCount > MAX_P2BK_SLOTS) {
    throw new CTSError(
      `Too many pubkeys, ${slotCount} slots provided, maximum allowed is ${MAX_P2BK_SLOTS} in total`,
    );
  }
  if (p2pk.sigFlag !== undefined) assertSigFlag(p2pk.sigFlag);

  // No signers (keyless HTLC) => no default threshold, but pass an explicit one through
  // so an impossible n_sigs is rejected below, not silently dropped to preimage-only.
  const requiredSignatures =
    signerCount > 0 ? (p2pk.requiredSignatures ?? 1) : p2pk.requiredSignatures;
  const requiredRefundSignatures = p2pk.requiredRefundSignatures;

  // Shared semantic validation
  assertSpendingConditionRules({
    mainKeyCount: signerCount,
    refundKeyCount: refundKeys.length,
    nSigs: requiredSignatures,
    nSigsRefund: requiredRefundSignatures,
  });
  // Refused when building, as a likely mistake (a forgotten locktime). Reading one is allowed:
  // the refund keys are inert and the main keys spend.
  if (refundKeys.length > 0 && p2pk.locktime === undefined) {
    throw new CTSError('refund keys require a locktime');
  }

  return {
    kind,
    data,
    ...(pubkeys.length ? { pubkeys } : {}),
    ...(refundKeys.length ? { refundKeys } : {}),
    // Drop a redundant default threshold of 1 (1-of-N is implied); the builder does the same.
    ...(requiredSignatures !== undefined && requiredSignatures > 1 ? { requiredSignatures } : {}),
    ...(requiredRefundSignatures !== undefined && requiredRefundSignatures > 1
      ? { requiredRefundSignatures }
      : {}),
    ...(p2pk.locktime !== undefined ? { locktime: p2pk.locktime } : {}),
    ...(p2pk.additionalTags?.length ? { additionalTags: p2pk.additionalTags } : {}),
    ...(p2pk.blindKeys ? { blindKeys: true } : {}),
    ...(p2pk.sigFlag !== undefined ? { sigFlag: p2pk.sigFlag } : {}),
  };
}

// ------------------------------
// Lock Tag Serialization
// ------------------------------

/**
 * Asserts P2PK Tag key is valid.
 *
 * @param key Tag Key.
 * @throws If not a string, or is a reserved string.
 * @internal
 */
export function assertValidTagKey(key: string) {
  if (!key || typeof key !== 'string') throw new CTSError('tag key must be a non empty string');
  if (isP2PKKnownTagKey(key)) {
    throw new CTSError(`additionalTags must not use reserved key "${key}"`);
  }
}

/**
 * Serializes NUT-11 lock fields into secret tags.
 *
 * @remarks
 * Expects {@link normalizeP2PKOptions}-canonical input (deduped keys, redundant thresholds dropped).
 * Thresholds are only emitted alongside their key tag.
 * @throws If an additional tag uses a reserved or invalid key.
 * @internal
 */
export function buildP2PKTags(lock: P2PKConditions): string[][] {
  const tags: string[][] = [];
  const pubkeys = lock.pubkeys ?? [];
  const refund = lock.refundKeys ?? [];

  // Reject a present-but-invalid locktime, don't drop it: a silent drop would leave any refund
  // keys inert.
  if (lock.locktime !== undefined) {
    if (!Number.isSafeInteger(lock.locktime) || lock.locktime < 0) {
      throw new CTSError(`locktime must be a non-negative integer, got ${lock.locktime}`);
    }
    tags.push(['locktime', String(lock.locktime)]);
  }

  if (pubkeys.length > 0) {
    tags.push(['pubkeys', ...pubkeys]);
    if ((lock.requiredSignatures ?? 1) > 1) {
      tags.push(['n_sigs', String(lock.requiredSignatures)]);
    }
  }

  if (refund.length > 0) {
    tags.push(['refund', ...refund]);
    if ((lock.requiredRefundSignatures ?? 1) > 1) {
      tags.push(['n_sigs_refund', String(lock.requiredRefundSignatures)]);
    }
  }

  if (lock.sigFlag == 'SIG_ALL') {
    tags.push(['sigflag', 'SIG_ALL']);
  }

  if (lock.additionalTags?.length) {
    const extraTags = lock.additionalTags.map(([k, ...vals]) => {
      assertValidTagKey(k); // Validate key
      const stringVals = vals.map(String); // all to strings
      // NUT-10 tag values must be non-empty strings (parseSecret rejects empties on read).
      if (stringVals.some((v) => v.length === 0)) {
        throw new CTSError(`tag "${k}" values must be non-empty strings`);
      }
      return [k, ...stringVals];
    });
    tags.push(...extraTags);
  }

  return tags;
}

/**
 * Converts a {@link P2PKOptions} into the NUT-18 payment request `nut10` option.
 *
 * @remarks
 * Validates and canonicalises the lock (deduped keys, redundant thresholds dropped). `blindKeys`
 * throws: P2BK blinding is applied per output at send time, so a static request cannot carry it.
 */
export function p2pkOptionsToPRNut10(p2pk: P2PKOptions): NUT10Option {
  const normalized = normalizeP2PKOptions(p2pk);
  if (normalized.blindKeys) {
    throw new CTSError(
      'blindKeys is not expressible in a payment request; the payer applies P2BK blinding per output',
    );
  }
  return {
    kind: normalized.kind,
    data: normalized.data,
    tags: buildP2PKTags(normalized),
  };
}

// ------------------------------
// Public Getters
// ------------------------------

/**
 * Returns the expected witness public keys from a NUT-11 P2PK secret.
 *
 * @remarks
 * Does not tell you the pathway (Locktime or Refund MultiSig), only the keys that CAN currently
 * sign. If no keys are returned, the proof is unlocked or expired with no refund path.
 * @param secretStr - The NUT-11 P2PK secret.
 * @returns Array of public keys or empty array.
 * @throws If the secret is malformed or not P2PK.
 */
export function getP2PKExpectedWitnessPubkeys(secretStr: string | Secret): string[] {
  const secret: Secret = parseP2PKSecret(secretStr);
  const lockState: LockState = deriveLockState(getLocktime(secret));
  const mainKeys = getP2PKWitnessPubkeys(secret);
  const refundKeys = getP2PKWitnessRefundkeys(secret);
  // Locktime pathway
  if (lockState === 'ACTIVE' || lockState === 'PERMANENT') {
    return mainKeys;
  }
  // Refund pathway
  if (lockState === 'EXPIRED' && refundKeys.length) {
    return Array.from(new Set([...mainKeys, ...refundKeys]));
  }
  return []; // Unlocked or expired with no refund keys
}

/**
 * Returns the sigflag from a NUT-11 P2PK secret.
 *
 * @param secretStr - The NUT-11 P2PK secret.
 * @returns The sigflag (`'SIG_INPUTS'` or `'SIG_ALL'`).
 * @throws If secret is not P2PK, or if the sigflag tag contains an unrecognised value.
 */
export function getP2PKSigFlag(secretStr: string | Secret): SigFlag {
  const secret = parseP2PKSecret(secretStr); // also validates sigflag
  return (getTagScalar(secret, 'sigflag') as SigFlag) ?? 'SIG_INPUTS';
}

/**
 * Gets witness signatures as an array.
 *
 * @remarks
 * Entries that are not 64 bytes of hex are left out.
 * @param witness From Proof.
 * @returns Array of witness signatures.
 * @throws If the witness is oversized, or holds more signatures than a lock can use.
 */
export function getP2PKWitnessSignatures(witness: Proof['witness']): string[] {
  const signatures = parseWitnessData(witness)?.signatures ?? [];
  if (signatures.length > MAX_P2PK_SIGNATURES) {
    throw new CTSError(`Too many witness signatures: ${signatures.length}`);
  }
  return signatures;
}

/**
 * Whether a witness entry is shaped like a signature: 64 bytes of hex. Says nothing of validity.
 *
 * @internal
 */
export function isSignatureHex(entry: unknown): entry is string {
  return typeof entry === 'string' && /^[0-9a-f]{128}$/i.test(entry);
}

/**
 * Serializes a P2PK or HTLC witness for a mint from the fields NUT-11 and NUT-14 define.
 *
 * @remarks
 * Rebuilt as `preimage` and signature-shaped `signatures` only, so nothing else in the witness is
 * forwarded. An oversized or unreadable witness is left as it is, for the mint to refuse.
 * @internal
 */
export function serializeWitnessForMint(witness: NonNullable<Proof['witness']>): string {
  let data: WitnessData | undefined;
  try {
    data = parseWitnessData(witness);
  } catch {
    data = undefined;
  }
  if (!data) return typeof witness === 'string' ? witness : JSON.stringify(witness);
  const { preimage, signatures } = data;
  // A preimage alone is a whole witness (a keyless HTLC), so no empty signature list beside it.
  return JSON.stringify(
    preimage === undefined
      ? { signatures }
      : { preimage, ...(signatures.length && { signatures }) },
  );
}

/**
 * Normalize Proof.witness into a WitnessData object.
 *
 * @remarks
 * Signature entries that are not 64 bytes of hex are dropped, so they are never verified, counted
 * or written back.
 * @param witness From Proof.
 * @returns WitnessData object or undefined.
 * @throws If a serialized witness is oversized, or an object one holds more entries than that.
 * @internal
 */
export function parseWitnessData(witness: Proof['witness']): WitnessData | undefined {
  if (!witness) return undefined;
  if (typeof witness === 'string' && witness.length > MAX_WITNESS_LENGTH) {
    throw new CTSError(
      `Witness too long (${witness.length} characters), maximum is ${MAX_WITNESS_LENGTH}`,
    );
  }
  let parsed: Partial<HTLCWitness & P2PKWitness>;
  try {
    parsed =
      typeof witness === 'string'
        ? (JSON.parse(witness) as Partial<HTLCWitness & P2PKWitness>)
        : witness;
  } catch {
    // Unparseable JSON is treated as no witness; the verdict reports the missing signatures.
    return undefined;
  }
  // A parsed primitive (eg "null", "1", "true") is not a witness; treat it as absent.
  if (!parsed || typeof parsed !== 'object') return undefined;
  // always normalize signatures to an array (untrusted witness may carry a non-array value)
  const entries: unknown[] = Array.isArray(parsed.signatures) ? parsed.signatures : [];
  // An object witness gets the bound a string one has: none under the length cap holds more.
  if (entries.length > MAX_WITNESS_LENGTH) {
    throw new CTSError(`Too many witness signatures: ${entries.length}`);
  }
  const data: WitnessData = {
    signatures: entries.filter(isSignatureHex),
  };

  // Only set preimage if it is a non empty string
  if (typeof parsed.preimage === 'string' && parsed.preimage.length > 0) {
    data.preimage = parsed.preimage;
  }
  return data;
}

// ------------------------------
// Signing Proofs
// ------------------------------

/**
 * Signs proofs with provided private key(s) if required.
 *
 * @remarks
 * NB: Will only sign if the proof requires a signature from the key. Invalid or unrelated
 * signatures are also stripped from SIG_INPUTS proofs.
 * @param proofs - An array of proofs to sign.
 * @param privateKey - A single private key or array of private keys (hex string or Uint8Array).
 * @param logger - Optional logger (default: NULL_LOGGER)
 * @param digest - Optional. The 32-byte digest to sign (SIG_ALL only).
 * @returns Signed proofs.
 * @throws On general errors.
 */
export function signP2PKProofs(
  proofs: Proof[],
  privateKey: PrivKey | PrivKey[],
  logger: Logger = NULL_LOGGER,
  digest?: DigestInput,
): Proof[] {
  // Convert to hex strings for maybeDeriveP2BKPrivateKeys
  const toHex = (k: PrivKey): string => (typeof k === 'string' ? k : bytesToHex(k));
  const privateKeyHex = Array.isArray(privateKey) ? privateKey.map(toHex) : toHex(privateKey);
  // Derived once per call: a key costs one derivation however many proofs it is tried on.
  const xOnlyOf = new Map<string, string>();
  const xOnly = (priv: string): string => {
    let pubkey = xOnlyOf.get(priv);
    if (pubkey === undefined) {
      pubkey = bytesToHex(schnorr.getPublicKey(hexToBytes(priv)));
      xOnlyOf.set(priv, pubkey);
    }
    return pubkey;
  };
  return proofs.map((proof, index) => {
    // A nutroot secret carries no NUT-11 conditions and signs the transaction
    // instead (NUT-10), so parsing it here would only log a failure per proof
    if (isNutrootSecret(proof.secret)) return proof;
    const privateKeys: string[] = maybeDeriveP2BKPrivateKeys(privateKeyHex, proof);
    let secret: Secret | undefined;
    let signedProof = proof;
    let cleaned = false;
    for (const priv of privateKeys) {
      try {
        secret ??= parseP2PKSecret(proof.secret);
        const pubkey = xOnly(priv);
        // Read per key, not once per proof: who may sign follows the clock.
        if (!getP2PKExpectedWitnessPubkeys(secret).some((k) => k.slice(2) === pubkey)) {
          logger.warn(`Proof #${index + 1}: Signature not required from [02|03]${pubkey}`);
          continue;
        }
        if (!cleaned) {
          cleaned = true;
          signedProof = cleanP2PKWitness(signedProof, secret);
        }
        // A path that has its threshold needs no more signatures, however many keys are held.
        if (isSpendPathMet(signedProof, digest)) break;
        signedProof = signP2PKProof(signedProof, priv, digest);
      } catch (error: unknown) {
        // Log signature failures only - these are not fatal, just informational
        // as not all keys will be needed for some proofs (eg P2BK, NIP60 etc)
        const message = error instanceof Error ? error.message : 'Unknown error';
        logger.warn(`Proof #${index + 1}: ${message}`);
      }
    }
    return signedProof;
  });
}

/**
 * Whether the witness already meets one of the lock's paths; false when that cannot be judged.
 *
 * @remarks
 * An HTLC's main path also needs its preimage, which signatures cannot show, so there only the
 * refund path counts. A digest given for a SIG_INPUTS proof, or a witness holding more signatures
 * than the lock has keys, is not judged here: signing handles both as it always has.
 */
function isSpendPathMet(proof: Proof, digest?: DigestInput): boolean {
  try {
    if (digest !== undefined && !isP2PKSigAll([proof])) return false;
    const secret = parseP2PKSecret(proof.secret);
    // More signatures than keys cannot all count, so checking each against each key is wasted.
    const keys = getP2PKWitnessPubkeys(secret).length + getP2PKWitnessRefundkeys(secret).length;
    if (getP2PKWitnessSignatures(proof.witness).length > keys) return false;
    const { success, path, refund } = verifyP2PKSpendingConditions(proof, NULL_LOGGER, digest);
    if (!success) return false;
    if (path !== 'MAIN' || getSecretKind(secret) !== 'HTLC') return true;
    return refund.requiredSigners > 0 && refund.receivedSigners.length >= refund.requiredSigners;
  } catch {
    return false;
  }
}

/**
 * Asserts the lock currently expects a signature from `privateKey`.
 *
 * @remarks
 * Compared x-only, since Schnorr verification ignores parity. Nostr pubkeys prepend 02 by
 * convention, ignoring actual Y-parity.
 * @param secretStr - The NUT-11 P2PK secret.
 * @param privateKey - A single private key (hex string or Uint8Array).
 * @returns The signer's x-only pubkey.
 * @throws If the secret is malformed or does not name the key.
 * @internal
 */
export function assertSignerAuthorised(secretStr: string | Secret, privateKey: PrivKey): string {
  const privKeyBytes = typeof privateKey === 'string' ? hexToBytes(privateKey) : privateKey;
  const pubkey = bytesToHex(schnorr.getPublicKey(privKeyBytes)); // x-only
  const witnesses = getP2PKExpectedWitnessPubkeys(secretStr);
  if (!witnesses.some((w) => w.slice(2) === pubkey)) {
    throw new CTSError(`Signature not required from [02|03]${pubkey}`);
  }
  return pubkey;
}

/**
 * The signatures made over `digest` by a key the lock lists: one per key, in listed key order.
 *
 * @internal
 */
export function keepValidKeySignatures(
  secret: Secret,
  digest: DigestInput,
  signatures: string[],
): string[] {
  const listed = [...getP2PKWitnessPubkeys(secret), ...getP2PKWitnessRefundkeys(secret)];
  const keys = new Set(listed.map((key) => key.slice(-64).toLowerCase()));
  const pool = new Set(signatures);
  const kept = new Set<string>();
  for (const key of keys) {
    for (const sig of pool) {
      if (!schnorrVerifyDigest(sig, digest, key)) continue;
      kept.add(sig);
      pool.delete(sig);
      break;
    }
  }
  return [...kept];
}

/**
 * Strips invalid or unrelated signatures from a SIG_INPUTS witness.
 *
 * @remarks
 * A SIG_ALL witness is left whole: it may hold signatures over other message formats.
 * @internal
 */
export function cleanP2PKWitness(proof: Proof, secret: Secret): Proof {
  if (getP2PKSigFlag(secret) === 'SIG_ALL') return proof;
  const held = getP2PKWitnessSignatures(proof.witness);
  const signatures = keepValidKeySignatures(secret, computeMessageDigest(proof.secret), held);
  if (signatures.length === held.length) return proof;
  const preimage = parseWitnessData(proof.witness)?.preimage;
  return { ...proof, witness: { ...(preimage !== undefined && { preimage }), signatures } };
}

/**
 * Signs a single proof with the provided private key if required.
 *
 * @remarks
 * Will only sign if the proof requires a signature from the key. Invalid or unrelated signatures
 * are also stripped from SIG_INPUTS proofs.
 * @param proof - A proof to sign.
 * @param privateKey - A single private key (hex string or Uint8Array).
 * @param digest - The 32-byte digest to sign. Required for SIG_ALL proofs; not accepted for
 *   SIG_INPUTS proofs, which sign the secret.
 * @returns Signed proofs.
 * @throws Error if signature is not required, proof is already signed, a digest is missing for a
 *   SIG_ALL proof, or given for a SIG_INPUTS proof.
 */
export function signP2PKProof(proof: Proof, privateKey: PrivKey, digest?: DigestInput): Proof {
  const secret: Secret = parseP2PKSecret(proof.secret);
  // SIG_INPUTS signs the secret and nothing else; only SIG_ALL takes a transaction digest.
  const sigAll = getP2PKSigFlag(secret) === 'SIG_ALL';
  if (sigAll && digest === undefined) {
    throw new CTSError('Cannot sign a SIG_ALL proof without the digest to sign');
  }
  if (!sigAll && digest !== undefined) {
    throw new CTSError('A digest override is only valid for SIG_ALL proofs');
  }
  digest = digest ?? computeMessageDigest(proof.secret); // SIG_INPUTS signs the secret

  const pubkey = assertSignerAuthorised(secret, privateKey);

  // SIG_INPUTS signs one message, so an entry no listed key made is of no use to the spend.
  // A SIG_ALL witness may hold signatures over other message formats, so it is kept whole.
  const held = getP2PKWitnessSignatures(proof.witness);
  const signatures = sigAll ? held : keepValidKeySignatures(secret, digest, held);
  const alreadySigned = signatures.some((sig) => {
    return schnorrVerifyDigest(sig, digest, pubkey);
  });

  if (alreadySigned) {
    throw new CTSError(`Proof already signed by [02|03]${pubkey}`);
  }

  // Appending must not push the witness past the cap the verify path enforces,
  // else we'd hand back a proof getP2PKWitnessSignatures then rejects.
  if (signatures.length >= MAX_P2PK_SIGNATURES) {
    throw new CTSError(
      `Cannot sign: witness already at the ${MAX_P2PK_SIGNATURES}-signature limit`,
    );
  }

  // Add new signature
  const signature = schnorrSignDigest(digest, privateKey);
  const witness = parseWitnessData(proof.witness);
  const newWitness: WitnessData = {
    ...(witness && witness.preimage !== undefined ? { preimage: witness.preimage } : {}),
    signatures: sigAll
      ? [...signatures, signature]
      : keepValidKeySignatures(secret, digest, [...signatures, signature]),
  };
  return { ...proof, witness: newWitness };
}

/**
 * Verifies a pubkey has signed a P2PK Proof.
 *
 * @param pubkey - The Cashu P2PK public key (hex-encoded, X-only or with 02/03 prefix).
 * @param proof - A Cashu proof.
 * @param digest - Optional. The 32-byte digest that was signed (SIG_ALL only; ignored otherwise)
 * @returns True if one of the signatures is theirs, false otherwise.
 */
export function hasP2PKSignedProof(pubkey: string, proof: Proof, digest?: DigestInput): boolean {
  if (!proof.witness) {
    return false;
  }
  // SIG_INPUTS signatures are over the secret; only SIG_ALL verifies against the given digest.
  if (!isP2PKSigAll([proof])) {
    digest = computeMessageDigest(proof.secret);
  } else if (!digest) {
    throw new CTSError('Cannot verify a SIG_ALL proof without the digest to sign');
  }

  const signatures = getP2PKWitnessSignatures(proof.witness);
  // See if any of the signatures belong to this pubkey. We need to do this
  // as Schnorr signatures are non-deterministic (see: signMessage)
  return signatures.some((sig) => {
    return schnorrVerifyDigest(sig, digest, pubkey);
  });
}

// ------------------------------
// Verifying Proofs
// ------------------------------

/**
 * Verify P2PK spending conditions for a single input.
 *
 * Two spending paths are available:
 *
 * 1. Normal path: signatures from the main pubkeys (always valid)
 * 2. Refund path: signatures from refund pubkeys (only valid after locktime)
 *
 * In addition, if the lock has expired and no refund keys are present, the proof is considered
 * unlocked and spendable without witness signatures.
 *
 * @remarks
 * First validates the spending conditions are well-formed, then checks whether the proof's witness
 * signatures meet the threshold.
 *
 * Wallets can call this with unsigned proofs on receive to validate conditions. Returns a detailed
 * P2PKVerificationResult showing the conditions. If you just want a boolean result, use
 * isP2PKSpendAuthorised(). A SIG_INPUTS witness refused for a repeated signer is fixed by
 * re-signing with signP2PKProofs().
 * @param proof - The Proof to check.
 * @param logger - Optional logger (default: NULL_LOGGER)
 * @param digest - Optional. The 32-byte digest to verify (SIG_ALL only; ignored otherwise)
 * @returns A P2PKVerificationResult describing the spending outcome.
 * @throws If spending conditions are malformed, verification is impossible, or the witness holds
 *   two signatures by one key.
 */
export function verifyP2PKSpendingConditions(
  proof: Proof,
  logger: Logger = NULL_LOGGER,
  digest?: DigestInput,
): P2PKVerificationResult {
  // Parse once, before hashing: all tag reads below use the pre-parsed Secret (no re-parsing)
  const secret: Secret = parseP2PKSecret(proof.secret);

  // SIG_INPUTS signatures are over the secret; only SIG_ALL verifies against the given digest.
  if (!isP2PKSigAll([proof])) {
    digest = computeMessageDigest(proof.secret);
  } else if (!digest) {
    logger.error('Cannot verify a SIG_ALL proof without the digest to sign');
    throw new CTSError('Cannot verify a SIG_ALL proof without the digest to sign');
  }

  // Extract keys and validate cross-tag semantics
  const mainKeys = getP2PKWitnessPubkeys(secret);
  const refundKeys = getP2PKWitnessRefundkeys(secret);
  assertSpendingConditionRules({
    mainKeyCount: mainKeys.length,
    refundKeyCount: refundKeys.length,
    nSigs: getTagInt(secret, 'n_sigs'),
    nSigsRefund: getTagInt(secret, 'n_sigs_refund'),
  });

  const signatures = getP2PKWitnessSignatures(proof.witness);
  // A mint may refuse a witness in which one key signed twice, a repeated entry included.
  const kept = new Set(keepValidKeySignatures(secret, digest, signatures));
  const spare = signatures.filter((sig) => !kept.delete(sig));
  const listed = [...mainKeys, ...refundKeys];
  if (spare.some((sig) => listed.some((key) => schnorrVerifyDigest(sig, digest, key)))) {
    logger.error('Witness holds more than one signature by a listed key');
    throw new CTSError('Witness holds more than one signature by a listed key');
  }
  const locktime = getLocktime(secret);
  const lockState: LockState = deriveLockState(locktime);
  // A path with no eligible keys requires no signatures (e.g. a keyless HTLC,
  // spent by preimage alone). The `n_sigs` default of 1 only applies when there
  // are main keys to satisfy it.
  const nsigs = mainKeys.length === 0 ? 0 : resolveNSigs(secret, lockState, refundKeys);
  const nSigsRefund = resolveNSigsRefund(secret, lockState, refundKeys);

  // Verify signatures against both key sets
  const mainSigners = getValidSigners(signatures, digest, mainKeys);
  const refundSigners = refundKeys.length ? getValidSigners(signatures, digest, refundKeys) : [];

  // Build path info (always fully populated)
  const main: P2PKPathInfo = {
    pubkeys: mainKeys,
    requiredSigners: nsigs,
    receivedSigners: mainSigners,
  };
  const refund: P2PKPathInfo = {
    pubkeys: refundKeys,
    requiredSigners: nSigsRefund,
    receivedSigners: refundSigners,
  };

  const resultBase = { locktime, lockState, main, refund };

  // Verify the normal pathway (main pubkeys)
  if (mainKeys.length && nsigs > 0 && mainSigners.length >= nsigs) {
    const result = { ...resultBase, success: true, path: 'MAIN' as const };
    logger.debug('Spending condition satisfied via main pubkeys', { result });
    return result;
  }

  // Check locktime status, continue only if expired
  if (lockState !== 'EXPIRED') {
    const result = { ...resultBase, success: false, path: 'FAILED' as const };
    logger.debug('P2PK lock enabled, but threshold not met by main pubkeys', { result });
    return result;
  }

  // Verify the refund pathway
  logger.debug('P2PK lock expired. Checking refund path.', { lockState });
  if (refundKeys.length) {
    if (nSigsRefund > 0 && refundSigners.length >= nSigsRefund) {
      const result = { ...resultBase, success: true, path: 'REFUND' as const };
      logger.debug('Spending condition satisfied via refund pubkeys', { result });
      return result;
    }
    const result = { ...resultBase, success: false, path: 'FAILED' as const };
    logger.debug('Spending threshold not met by either pathway', { result });
    return result;
  }

  // No refund keys + expired = unlocked
  const result = { ...resultBase, success: true, path: 'UNLOCKED' as const };
  logger.debug('No refund pubkeys, anyone can spend.', { result });
  return result;
}

/**
 * Reads a P2PK or HTLC secret as nutroot-shaped leaves, enforcing the spending verifier's rules.
 *
 * @remarks
 * Used by `Wallet.spendOptions` for its leaf view, and as a semantic check where a lock must be
 * judged without signatures. Main path at index 0, refund path as an `after` leaf at index 1 (its
 * `time` is `locktime + 1`, as NUT-11 expires after the locktime). A keyless `after` leaf is
 * NUT-11's anyone-after-expiry, which no nutroot tree can encode: never serialize these leaves.
 * @throws If the secret is not P2PK/HTLC or its tags break the NUT-11 rules.
 * @internal
 */
export function p2pkToSpendLeaves(secretStr: string | Secret): NutrootConditionLeaf[] {
  const secret = parseP2PKSecret(secretStr);
  const mainKeys = getP2PKWitnessPubkeys(secret);
  const refundKeys = getP2PKWitnessRefundkeys(secret);
  const locktime = getLocktime(secret);
  assertSpendingConditionRules({
    mainKeyCount: mainKeys.length,
    refundKeyCount: refundKeys.length,
    nSigs: getTagInt(secret, 'n_sigs'),
    nSigsRefund: getTagInt(secret, 'n_sigs_refund'),
  });
  // A path with no keys needs no signatures (keyless HTLC, or expiry with no refund keys).
  const n = (tag: string, keys: string[]) =>
    keys.length ? Math.max(getTagInt(secret, tag) ?? 1, 1) : 0;
  const main: NutrootConditionLeaf =
    getSecretKind(secret) === 'HTLC'
      ? { type: 'hashlock', n: n('n_sigs', mainKeys), keys: mainKeys, hash: getDataField(secret) }
      : { type: 'threshold', n: n('n_sigs', mainKeys), keys: mainKeys };
  if (!Number.isFinite(locktime)) return [main];
  return [
    main,
    { type: 'after', n: n('n_sigs_refund', refundKeys), keys: refundKeys, time: locktime + 1 },
  ];
}

/**
 * Verify P2PK spending conditions for a single input.
 *
 * @param proof - The Proof to check.
 * @param logger - Optional logger (default: NULL_LOGGER)
 * @param digest - Optional. The 32-byte digest to sign (SIG_ALL only).
 * @returns True if the witness threshold was reached, false otherwise.
 * @throws If verification is impossible.
 */
export function isP2PKSpendAuthorised(
  proof: Proof,
  logger: Logger = NULL_LOGGER,
  digest?: DigestInput,
): boolean {
  return verifyP2PKSpendingConditions(proof, logger, digest).success;
}

// ------------------------------
// P2BK - Pay To Blinded Key
// ------------------------------

/**
 * Derives blinded secret keys for a P2BK proof.
 *
 * @remarks
 * Calculates the deterministic blinding factor for each P2PK pubkey (data, pubkeys, refund) and
 * calling our parity-aware derivation.
 * @param privateKey Secret key (or array of secret keys)
 * @param proof The proof.
 * @returns Deduplicated list of derived secret keys (hex, 64 chars)
 */
export function maybeDeriveP2BKPrivateKeys(privateKey: string | string[], proof: Proof): string[] {
  const privs = Array.isArray(privateKey) ? privateKey : [privateKey];
  const Ehex: string | undefined = proof?.p2pk_e;
  if (!Ehex) {
    return Array.from(new Set(privs));
  }
  // Extract pubkeys and keyset ID from proof
  const secret = parseP2PKSecret(proof.secret);
  const pubs = [...getP2PKWitnessPubkeys(secret), ...getP2PKWitnessRefundkeys(secret)];
  // For HTLC the hashlock occupies slot 0, so key slots start at 1 (NUT-28)
  const dataIsPubkey = getSecretKind(secret) === 'P2PK';
  const keys = deriveP2BKSecretKeys(Ehex, privs, pubs, dataIsPubkey);
  // Deprecated: retry from slot 0 for HTLC proofs blinded by older releases; remove next major
  if (!dataIsPubkey && !keys.length) return deriveP2BKSecretKeys(Ehex, privs, pubs);
  return keys;
}

// ------------------------------
// SIG_ALL Handling
// ------------------------------

/**
 * Validates SIG_ALL inputs have matching secrets and tags.
 *
 * @param inputs Array of Proofs (only `secret` is required).
 * @throws If proofs are not valid for SIG_ALL.
 * @internal
 */
export function assertSigAllInputs(inputs: Array<Pick<Proof, 'secret'>>): void {
  if (inputs.length === 0) throw new CTSError('No proofs');
  // Check first proof
  const first = parseP2PKSecret(inputs[0].secret);
  if (getP2PKSigFlag(first) !== 'SIG_ALL') throw new CTSError('First proof is not SIG_ALL');
  const data0 = first[1].data;
  const tags0 = JSON.stringify(first[1].tags ?? []);
  // Compare remaining proofs
  for (let i = 1; i < inputs.length; i++) {
    const si = parseP2PKSecret(inputs[i].secret);
    if (si[0] !== first[0]) throw new CTSError(`Proof #${i + 1} is not ${first[0]}`);
    if (getP2PKSigFlag(si) !== 'SIG_ALL') throw new CTSError(`Proof #${i + 1} is not SIG_ALL`);
    if (si[1].data !== data0) throw new CTSError('SIG_ALL inputs must share identical Secret.data');
    if (JSON.stringify(si[1].tags ?? []) !== tags0)
      throw new CTSError('SIG_ALL inputs must share identical Secret.tags');
  }
}

/**
 * Message aggregation for SIG_ALL (v0, unframed concatenation).
 *
 * @remarks
 * Hash it with `computeMessageDigest` for the digest the signing functions take. Melt transactions
 * MUST include the quoteId. Inputs are not checked: they must be SIG_ALL proofs sharing one lock.
 * @param inputs Array of Proofs (only `secret` and `C` fields required).
 * @param outputs Array of OutputDataLike objects (OutputData, Factory etc), in payload order.
 * @param quoteId Optional. Quote id for Melt transactions.
 */
export function buildP2PKSigAllMessageV0(
  inputs: Array<Pick<Proof, 'secret' | 'C'>>,
  outputs: Array<Pick<OutputDataLike, 'blindedMessage'>>,
  quoteId?: string,
): string {
  const parts: string[] = [];
  // Concat inputs: secret_0 || C_0 ... C is lowercase, as the wallet sends it (NUT-11).
  for (const p of inputs) {
    if (typeof p.C !== 'string') {
      throw new CTSError('SIG_ALL input C must be a hex string');
    }
    parts.push(p.secret, p.C.toLowerCase());
  }
  // Concat outputs: amount_0 ||  B_0 ...
  for (const o of outputs) {
    parts.push(String(o.blindedMessage.amount), o.blindedMessage.B_);
  }
  // Add quoteId for melts
  if (quoteId) {
    parts.push(quoteId);
  }
  return parts.join('');
}

/**
 * Check if proofs are SIG_ALL.
 *
 * @remarks
 * Returns true if ANY proof has SIG_ALL, false otherwise.
 * @param inputs Array of Proofs.
 * @internal
 */
export function isP2PKSigAll(inputs: Proof[]): boolean {
  return inputs.some((p) => {
    try {
      return getP2PKSigFlag(p.secret) === 'SIG_ALL';
    } catch {
      return false;
    }
  });
}

// ------------------------------
// Internal helpers
// ------------------------------

// NUT-11: a tag that repeats, or carries no value, makes the secret malformed.
function assertP2PKTagRules(tags: string[][]): void {
  const seen = new Set<string>();
  for (const tag of tags) {
    const key = tag[0];
    if (!isP2PKKnownTagKey(key)) continue;
    if (seen.has(key)) {
      throw new CTSError(`Duplicate P2PK tag "${key}"`);
    }
    if (tag.length < 2) {
      throw new CTSError(`P2PK tag "${key}" has no value`);
    }
    seen.add(key);
  }
}

function assertSigFlag(flag: string): asserts flag is SigFlag {
  if (!VALID_SIG_FLAGS.has(flag as SigFlag)) {
    throw new CTSError(`Invalid sigflag "${flag}": must be "SIG_INPUTS" or "SIG_ALL"`);
  }
}

function assertPositiveInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new CTSError(`${field} must be a positive integer, got ${value}`);
  }
  return value;
}

/**
 * Shared semantic validation for P2PK spending conditions.
 *
 * @remarks
 * Used by both {@link normalizeP2PKOptions} (creation) and {@link assertP2PKSemantics} (receiving) to
 * enforce the same rules.
 * @internal
 */
function assertSpendingConditionRules(params: {
  mainKeyCount: number;
  refundKeyCount: number;
  nSigs?: number;
  nSigsRefund?: number;
}): void {
  const { mainKeyCount, refundKeyCount, nSigs, nSigsRefund } = params;

  if (nSigs !== undefined) {
    assertPositiveInteger(nSigs, 'requiredSignatures (n_sigs)');
    if (nSigs > mainKeyCount) {
      throw new CTSError(
        `requiredSignatures (n_sigs) (${nSigs}) exceeds available pubkeys (${mainKeyCount})`,
      );
    }
  }

  if (nSigsRefund !== undefined) {
    assertPositiveInteger(nSigsRefund, 'requiredRefundSignatures (n_sigs_refund)');
    if (refundKeyCount === 0) {
      throw new CTSError('requiredRefundSignatures (n_sigs_refund) requires refund keys');
    }
    if (nSigsRefund > refundKeyCount) {
      throw new CTSError(
        `requiredRefundSignatures (n_sigs_refund) (${nSigsRefund}) exceeds available refund keys (${refundKeyCount})`,
      );
    }
  }
}

function getP2PKWitnessPubkeys(secret: Secret): string[] {
  const pubkeys = getTag(secret, 'pubkeys') ?? [];
  // Bound EC decompression before mapping over untrusted keys.
  if (pubkeys.length > MAX_P2PK_PUBKEYS) {
    throw new CTSError(`Too many pubkeys: ${pubkeys.length}`);
  }
  // P2PK data is always a signing key (NUT-11); only an HTLC can have no main keys.
  const isP2PK = getSecretKind(secret) === 'P2PK';
  const keys = (isP2PK ? [getDataField(secret), ...pubkeys] : pubkeys).map((key) =>
    normalizeSecpPubkey(key),
  );
  if (dedupeP2PKPubkeys(keys).length !== keys.length) {
    throw new CTSError('Duplicate main pubkeys are not allowed');
  }
  return keys;
}

function getP2PKWitnessRefundkeys(secret: Secret): string[] {
  const refund = getTag(secret, 'refund') ?? [];
  if (refund.length > MAX_P2PK_PUBKEYS) {
    throw new CTSError(`Too many refund pubkeys: ${refund.length}`);
  }
  const keys = refund.map((key) => normalizeSecpPubkey(key));
  if (dedupeP2PKPubkeys(keys).length !== keys.length) {
    throw new CTSError('Duplicate refund pubkeys are not allowed');
  }
  return keys;
}

function getLocktime(secret: Secret): number {
  // NUT-11: a locktime that is not a valid unix time makes the lock permanent, so a malformed
  // value is passed through for the mint to judge rather than rejected here. Arity still throws.
  const v = getTagScalar(secret, 'locktime');
  const ts = v !== undefined && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(ts) ? ts : Infinity;
}

function deriveLockState(
  locktime: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): LockState {
  if (!Number.isFinite(locktime)) return 'PERMANENT';
  return nowSeconds <= locktime ? 'ACTIVE' : 'EXPIRED';
}

function resolveNSigs(secret: Secret, lockState: LockState, refundKeys: string[]): number {
  if (!refundKeys.length && lockState === 'EXPIRED') return 0; // proof unlocked
  return Math.max(getTagInt(secret, 'n_sigs') ?? 1, 1);
}

function resolveNSigsRefund(secret: Secret, lockState: LockState, refundKeys: string[]): number {
  if (refundKeys.length && lockState === 'EXPIRED') {
    return Math.max(getTagInt(secret, 'n_sigs_refund') ?? 1, 1);
  }
  return 0; // refund lock inactive
}
