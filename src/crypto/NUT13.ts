import { bytesToNumberBE, numberToBytesBE } from '@noble/curves/utils.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { HDKey, HARDENED_OFFSET } from '@scure/bip32';

import { CTSError, InvalidScalarError } from '../model/Errors';
import { isBase64String, isValidHex } from '../utils';
import { budgetedYield } from '../utils/chunked';
import { NUTROOT_MAX_SLOTS, SEED_BYTES } from '../utils/limits';
import type { AbortOptions } from '../wallet/types';

import { BLS_FR_ORDER } from './curve_bls';
import { getPubKeyFromPrivKey, normalizeSecpPubkey } from './curve_secp';
import {
  getKeysetIdInt,
  isBlsKeyset,
  isNutrootKeyset,
  LEGACY_KEYSET_ID_LENGTH,
  MAX_SUPPORTED_KEYSET_VERSION_BYTE,
} from './curves';

const STANDARD_DERIVATION_PATH = `m/129372'/0'`;

/**
 * Purpose of a deterministically-derived key, selecting the index in the BIP-32 path
 * `m/129373'/{index}'/0'/0'/{counter}`.
 *
 * - `P2PK`: NUT-11 P2PK signing key.
 * - `QuoteLock`: the NUT-20 BIP-32 quote locking key. The wallet does not issue on this path: its
 *   quotes use {@link deriveQuoteLockKey} or a random key.
 */
export type Bip32KeyPurpose = 'P2PK' | 'QuoteLock';

/**
 * Path purpose index per {@link Bip32KeyPurpose}.
 */
const PURPOSE_INDEX: Record<Bip32KeyPurpose, number> = {
  P2PK: 10,
  QuoteLock: 20,
};

const SECP256K1_N = BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141');

enum DerivationKind {
  DEPRECATED_BIP32,
  HMAC_SHA256,
}

export type DerivedSecretAndBlindingFactor = {
  blindingFactor: Uint8Array;
  secret: Uint8Array;
  /**
   * V3 (`02…`) keysets only: the internal private key `k` behind the pubkey secret `K = k*G`.
   */
  secretKey?: Uint8Array;
};
type SecretAndBlindingFactorDeriver = (counter: number) => DerivedSecretAndBlindingFactor;

/**
 * Groups of distinct legacy keyset IDs (base64 or hex version `00`) that share a truncated BIP-32
 * path integer. Other ID versions and unrecognized forms are ignored; this never throws.
 *
 * @param keysetIds - All known keyset IDs, including inactive keysets.
 * @returns Colliding groups of distinct IDs, or an empty array when none collide. Handling a
 *   collision is wallet policy.
 */
export function findLegacyDerivationCollisions(keysetIds: readonly string[]): string[][] {
  const groups = new Map<bigint, string[]>();
  const seenIds = new Set<string>();
  for (const keysetId of keysetIds) {
    let keysetIdInt: bigint;
    try {
      if (getDerivationKind(keysetId) !== DerivationKind.DEPRECATED_BIP32) continue;
      keysetIdInt = getKeysetIdInt(keysetId);
    } catch {
      continue;
    }

    // Hex is case-insensitive; legacy base64 also travelled URL-safe (see getKeysetIdInt).
    const isHexId = isValidHex(keysetId) && keysetId.length !== LEGACY_KEYSET_ID_LENGTH;
    const identity = isHexId
      ? keysetId.toLowerCase()
      : keysetId.replace(/-/g, '+').replace(/_/g, '/');
    if (seenIds.has(identity)) continue;
    seenIds.add(identity);

    const group = groups.get(keysetIdInt);
    if (group) group.push(keysetId);
    else groups.set(keysetIdInt, [keysetId]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

/**
 * Derives the deterministic secret and blinding factor for one counter.
 *
 * @remarks
 * This is the preferred NUT-13 derivation API because deterministic output construction needs both
 * values for the same seed, keyset, and counter. For deprecated BIP-32 keysets, deriving both
 * values together is faster because it avoids repeating the shared path derivation common to the
 * secret and blinding factor.
 *
 * The function supports legacy base64 keyset IDs, deprecated hex keyset IDs with the `00` prefix,
 * and hex keyset IDs with the `01` and `02` (v3) prefixes.
 * @param seed - Wallet seed used for deterministic derivation.
 * @param keysetId - Mint keyset ID that selects the derivation method.
 * @param counter - Deterministic counter for the output.
 * @returns The derived secret bytes and blinding factor bytes, plus `secretKey` for a v3 keyset.
 * @throws {@link CTSError} If the seed is not 64 bytes, the keyset ID version is unsupported, or
 *   derivation produces an invalid private key.
 */
export function deriveSecretAndBlindingFactor(
  seed: Uint8Array,
  keysetId: string,
  counter: number,
): DerivedSecretAndBlindingFactor {
  const derive = createSecretAndBlindingFactorDeriver(seed, keysetId);
  return derive(counter);
}

/**
 * Derives the deterministic keypair for one counter under the BIP-32 path
 * `m/129373'/{purpose}'/0'/0'/{counter}` (the counter child is non-hardened).
 *
 * @remarks
 * Used for NUT-11 P2PK keys. The `QuoteLock` purpose is the NUT-20 BIP-32 path, which the wallet
 * does not issue on: use it to recover keys other wallets created, and derive new quote lock keys
 * with {@link deriveQuoteLockKey}. Both fields are hex: `pubkey` drops into the lock APIs and
 * `privkey` into `signP2PKProofs`. To scan many counters from the same seed, prefer
 * {@link createBip32KeyPairDeriver}, which caches the shared parent.
 *
 * The counter child is non-hardened so the parent xpub can derive counter pubkeys for watch-only
 * use. Consequently, never export the parent xpub alongside any counter's private key: with both,
 * the parent private key (and thus every counter's key) can be recovered.
 * @param seed - Wallet seed used for deterministic derivation.
 * @param purpose - Key purpose (`'P2PK'` or `'QuoteLock'`), which selects the path's purpose index.
 * @param counter - Non-hardened BIP-32 child index.
 * @returns The derived keypair, both hex-encoded: compressed (02/03) `pubkey` and `privkey`.
 * @throws {@link CTSError} If the seed is not 64 bytes, the counter is not a non-hardened index
 *   (integer below 2^31), or derivation produces an invalid private key.
 */
export function deriveBip32KeyPair(
  seed: Uint8Array,
  purpose: Bip32KeyPurpose,
  counter: number,
): { pubkey: string; privkey: string } {
  const derive = createBip32KeyPairDeriver(seed, purpose);
  return derive(counter);
}

/**
 * Creates a deterministic keypair deriver for a seed/purpose pair.
 *
 * @remarks
 * Caches the parent `m/129373'/{purpose}'/0'/0'` derivation once so each per-counter call is a
 * single non-hardened child derivation. This is ~5x faster than re-traversing the full path per
 * counter, so it is the path to use for restore loops scanning many counters. Each call returns a
 * ready-to-use hex keypair; for a single counter use {@link deriveBip32KeyPair}.
 *
 * The counter child is non-hardened so the parent xpub can derive counter pubkeys for watch-only
 * use. Consequently, never export the parent xpub alongside any counter's private key: with both,
 * the parent private key (and thus every counter's key) can be recovered.
 * @param seed - Wallet seed used for deterministic derivation.
 * @param purpose - Key purpose, which selects the path's purpose index.
 * @returns A function mapping a non-hardened counter to its hex keypair.
 * @throws {@link CTSError} If the seed is not 64 bytes.
 */
export function createBip32KeyPairDeriver(
  seed: Uint8Array,
  purpose: Bip32KeyPurpose,
): (counter: number) => { pubkey: string; privkey: string } {
  assertSeed(seed);
  const index = PURPOSE_INDEX[purpose];
  const parentKey = HDKey.fromMasterSeed(seed).derive(`m/129373'/${index}'/0'/0'`);
  return (counter: number) => {
    // deriveChild silently hardens indices >= 2^31, which xpub-only derivation cannot follow.
    if (!Number.isInteger(counter) || counter < 0 || counter >= 0x80000000) {
      throw new CTSError('Counter must be a non-hardened BIP-32 index (0 <= counter < 2^31)');
    }
    const secretKey = parentKey.deriveChild(counter).privateKey;
    /* c8 ignore next */
    if (secretKey === null) {
      throw new CTSError('Could not derive secret key');
    }
    return { pubkey: bytesToHex(getPubKeyFromPrivKey(secretKey)), privkey: bytesToHex(secretKey) };
  };
}

// ------------------------------
// Internal helpers
// ------------------------------

/**
 * Creates a deterministic deriver function for a seed/keyset pair.
 *
 * @remarks
 * For deprecated BIP-32 derivation this caches the shared keyset parent node once, so each counter
 * costs three child derivations instead of a full path walk from the master. Constructing an HDKey
 * node computes its public key, so fewer nodes means fewer EC multiplications.
 * @internal
 */
export function createSecretAndBlindingFactorDeriver(
  seed: Uint8Array,
  keysetId: string,
): SecretAndBlindingFactorDeriver {
  assertSeed(seed);
  switch (getDerivationKind(keysetId)) {
    case DerivationKind.DEPRECATED_BIP32: {
      const keysetIdInt = getKeysetIdInt(keysetId);
      const parentKey = HDKey.fromMasterSeed(seed).derive(
        `${STANDARD_DERIVATION_PATH}/${keysetIdInt}'`,
      );
      return (counter: number) => deriveBip32SecretAndBlindingFactor(parentKey, counter);
    }
    case DerivationKind.HMAC_SHA256: {
      // A private copy, so a caller clearing or reusing its buffer cannot change later outputs.
      const ownSeed = seed.slice();
      return (counter: number) => deriveHmacSecretAndBlindingFactor(ownSeed, keysetId, counter);
    }
  }
}

function getDerivationKind(keysetId: string): DerivationKind {
  // Legacy ids are 12-character base64 and predate the version byte, so length tells them from a
  // modern id: their alphabet overlaps hex.
  if (keysetId.length === LEGACY_KEYSET_ID_LENGTH && isBase64String(keysetId)) {
    return DerivationKind.DEPRECATED_BIP32;
  }
  const isValidHex = /^[a-fA-F0-9]+$/.test(keysetId);
  const hmacVersions =
    MAX_SUPPORTED_KEYSET_VERSION_BYTE >= 0x03 ? ['01', '02', '03'] : ['01', '02'];
  const isHmacHexVersion = hmacVersions.some((v) => keysetId.startsWith(v));
  if (isValidHex && isHmacHexVersion && keysetId.length % 2 !== 0) {
    throw new CTSError('Invalid hex string: odd length.');
  }
  if (!isValidHex && isBase64String(keysetId)) {
    return DerivationKind.DEPRECATED_BIP32;
  }
  if (isValidHex && keysetId.startsWith('00')) {
    return DerivationKind.DEPRECATED_BIP32;
  }
  // Strict version gate: does not assume future keyset versions derive this way.
  if (isValidHex && isHmacHexVersion) {
    return DerivationKind.HMAC_SHA256;
  }
  throw new CTSError(`Unrecognized keyset ID version ${keysetId.slice(0, 2)}`);
}

function deriveBip32SecretAndBlindingFactor(
  parentKey: HDKey,
  counter: number,
): DerivedSecretAndBlindingFactor {
  // HARDENED_OFFSET + counter must stay in the hardened range; a counter outside [0, 2^31) would
  // wrap to a different index and derive the wrong key rather than fail.
  if (!Number.isInteger(counter) || counter < 0 || counter >= 0x80000000) {
    throw new CTSError('Counter must be an integer in the range 0 <= counter < 2^31');
  }
  // After the range check, the only way a child derivation fails is an invalid scalar (BIP-32).
  try {
    const baseKey = parentKey.deriveChild(HARDENED_OFFSET + counter);
    const secret = baseKey.deriveChild(0).privateKey;
    const blindingFactor = baseKey.deriveChild(1).privateKey;
    /* c8 ignore next */
    if (secret === null || blindingFactor === null)
      throw new CTSError('Could not derive private key');
    return { secret, blindingFactor };
    /* c8 ignore next 3 */
  } catch (e) {
    throw new InvalidScalarError(counter, { cause: e });
  }
}

function deriveHmacSecretAndBlindingFactor(
  seed: Uint8Array,
  keysetId: string,
  counter: number,
): DerivedSecretAndBlindingFactor {
  assertCounter(counter);
  if (isNutrootKeyset(keysetId)) {
    const secretKey = deriveV3Scalar(seed, keysetId, counter, DERIVATION_TYPE.secretKey);
    return {
      secret: getPubKeyFromPrivKey(secretKey),
      secretKey,
      // The blinding factor is a scalar of the keyset's own curve.
      blindingFactor: deriveV3Scalar(
        seed,
        keysetId,
        counter,
        DERIVATION_TYPE.blindingFactor,
        undefined,
        isBlsKeyset(keysetId) ? BLS_FR_ORDER : SECP256K1_N,
      ),
    };
  }
  // V2 stays byte-for-byte as deployed: reframing it would silently re-derive every existing
  // secret, and a wallet restoring from seed would find nothing rather than error.
  const base = v2BaseMessage(keysetId, counter);
  return {
    secret: hmac(sha256, seed, concatBytes(base, hexToBytes('00'))),
    blindingFactor: computeV2BlindingFactor(seed, base, counter),
  };
}

/**
 * NUT-13 derivation types. `0x00`-`0x03` are components of one proof allocation and share the
 * keyset's proof counter; `0x04` is counted per mint on a quote counter.
 */
export const DERIVATION_TYPE = {
  /**
   * Internal private key `k`; the secret is `K = k*G`.
   */
  secretKey: 0x00,
  /**
   * Blinding factor `r`.
   */
  blindingFactor: 0x01,
  /**
   * NUMS offset `u` for a script-only secret.
   */
  numsOffset: 0x02,
  /**
   * Self-owned leaf key at index `i`; the message carries `u32_BE(i)`.
   */
  leafKey: 0x03,
  /**
   * Mint quote lock key; scoped to the mint identity and counted per mint, not on a proof counter.
   */
  quoteLock: 0x04,
} as const;

function assertSeed(seed: Uint8Array): void {
  // Every secret, blinding factor and key derived here inherits the seed's strength, and types
  // are erased for JS callers.
  if (!(seed instanceof Uint8Array) || seed.length !== SEED_BYTES) {
    throw new CTSError(`seed must be a ${SEED_BYTES} byte Uint8Array`);
  }
}

function assertCounter(counter: number): void {
  // NUT-13 encodes the counter as u64, but cap at MAX_SAFE_INTEGER: past it
  // `counter + 1 === counter`, so a batch would derive one counter twice.
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new CTSError('Counter must be an integer in the range 0 <= counter <= 2^53 - 1');
  }
}

function v2BaseMessage(keysetId: string, counter: number): Uint8Array {
  return concatBytes(
    utf8ToBytes('Cashu_KDF_HMAC_SHA256'),
    hexToBytes(keysetId),
    // numberToBytesBE throws rather than wrapping, so an out-of-range counter can never
    // be silently encoded as a different one even if the guard above is ever moved.
    numberToBytesBE(counter, 8),
  );
}

/**
 * Derive one V3 scalar by rejection sampling (NUT-13 V3 message).
 *
 * @remarks
 * `DST || u32_BE(len(scope)) || scope || u64_BE(counter) || type || u32_BE(attempt) || suffix`. The
 * scope (a keyset id, or the mint identity for `0x04`) is length-framed because it is the one
 * variable-length field and a type may append its own suffix; `attempt` sits ahead of the suffix
 * because every type samples. Rejection against `SECP256K1_N` is a ~2^-128 event, so the loop is on
 * one pattern with a v4 blinding factor's `BLS_FR_ORDER` rather than a separate shape.
 * @internal
 */
function deriveV3Scalar(
  seed: Uint8Array,
  scope: string,
  counter: number,
  type: number,
  suffix?: Uint8Array,
  order: bigint = SECP256K1_N,
): Uint8Array {
  const base = v3BaseMessage(seed, scope, counter, type);
  for (let attempt = 0; attempt < 1 << 16; attempt++) {
    const msg = concatBytes(base, numberToBytesBE(attempt, 4), suffix ?? new Uint8Array(0));
    const digest = hmac(sha256, seed, msg);
    const x = bytesToNumberBE(digest);
    if (x === 0n || x >= order) continue;
    return digest; // raw 32 bytes; x < order < 2^256 so the BE encoding matches the digest
  }
  /* c8 ignore next */
  throw new InvalidScalarError(counter);
}

function v3BaseMessage(seed: Uint8Array, scope: string, counter: number, type: number): Uint8Array {
  assertSeed(seed);
  assertCounter(counter);
  const scopeBytes = hexToBytes(scope);
  // NUT-13: the full keyset id or the mint identity key, never a short id.
  if (scopeBytes.length !== 33) {
    throw new CTSError('V3 derivation scope must be 33 bytes');
  }
  return concatBytes(
    utf8ToBytes('Cashu_KDF_HMAC_SHA256'),
    numberToBytesBE(scopeBytes.length, 4),
    scopeBytes,
    numberToBytesBE(counter, 8),
    Uint8Array.of(type),
  );
}

function computeV2BlindingFactor(seed: Uint8Array, base: Uint8Array, counter: number): Uint8Array {
  // V2 (secp256k1): single HMAC, single-subtraction modular reduction. SECP256K1_N is ~2^256 so
  // at most one subtraction is needed; bias is ~2^-128 (negligible).
  const digest = hmac(sha256, seed, concatBytes(base, hexToBytes('01')));
  const x = bytesToNumberBE(digest);
  const reduced = x >= SECP256K1_N ? x - SECP256K1_N : x;
  /* c8 ignore next */
  if (reduced === 0n) throw new InvalidScalarError(counter);
  return numberToBytesBE(reduced, 32);
}

/**
 * The NUMS offset `u` for a self-owned script-only secret (NUT-13 type `0x02`).
 *
 * @remarks
 * Shares the proof's counter with the secret key and blinding factor, so reusing a counter repeats
 * `B_` and the mint refuses it. `u` is disclosed in spend info regardless: deriving it rather than
 * randomising it buys uniqueness, not secrecy.
 * @returns The offset as 32-byte hex, as `buildNutrootSecret` takes it.
 */
export function deriveNutrootNumsOffset(
  seed: Uint8Array,
  keysetId: string,
  counter: number,
): string {
  assertV3Keyset(keysetId, 'NUMS offset');
  return bytesToHex(deriveV3Scalar(seed, keysetId, counter, DERIVATION_TYPE.numsOffset));
}

function hexKeyPair(secretKey: Uint8Array): { pubkey: string; privkey: string } {
  return { pubkey: bytesToHex(getPubKeyFromPrivKey(secretKey)), privkey: bytesToHex(secretKey) };
}

/**
 * A self-owned leaf key at index `i` (NUT-13 type `0x03`).
 *
 * @remarks
 * `i` has no canonical meaning and **must not** be read from a leaf's position: transmitted leaf
 * order is not committed. Recover by deriving candidates and matching the tree's keys by value
 * ({@link recoverNutrootLeafKeys}).
 * @returns The keypair, both hex-encoded: compressed `pubkey` and `privkey`.
 */
export function deriveNutrootLeafKey(
  seed: Uint8Array,
  keysetId: string,
  counter: number,
  index: number,
): { pubkey: string; privkey: string } {
  assertV3Keyset(keysetId, 'Leaf key');
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) {
    throw new CTSError('Leaf key index must be an integer in [0, 2^32)');
  }
  return hexKeyPair(
    deriveV3Scalar(seed, keysetId, counter, DERIVATION_TYPE.leafKey, numberToBytesBE(index, 4)),
  );
}

/**
 * A mint quote lock key (NUT-13 message type `0x04`), scoped to the mint's NUT-06 identity pubkey.
 *
 * @remarks
 * The scope is the mint identity pubkey to ensure one seed and counter never yield the same key at
 * two mints. The counter is per mint and not recoverable from the seed alone; recover a key by
 * scanning candidates against the quote's pubkey.
 * @param mintPubkey - The mint's NUT-06 `pubkey` (33-byte compressed, hex).
 * @returns The keypair, both hex-encoded: compressed `pubkey` and `privkey`.
 */
export function deriveQuoteLockKey(
  seed: Uint8Array,
  mintPubkey: string,
  counter: number,
): { pubkey: string; privkey: string } {
  return hexKeyPair(
    deriveV3Scalar(seed, normalizeSecpPubkey(mintPubkey), counter, DERIVATION_TYPE.quoteLock),
  );
}

function assertV3Keyset(keysetId: string, what: string): void {
  if (!isNutrootKeyset(keysetId)) {
    throw new CTSError(`${what} derivation is a v3 keyset operation`);
  }
}

/**
 * Recover a proof's own leaf keys (NUT-13 type `0x03`) by matching derived candidates by value.
 *
 * @remarks
 * Leaf order is not committed and `i` has no canonical meaning, so position tells you nothing:
 * derive `i = 0, 1, 2…` and match the tree's keys by value, as NUT-28 does for slots. The scan is
 * bounded by the slot cap (120 leaf keys), and stops early once every key is accounted for.
 * @param counter - The proof's counter, ie the one its secret key was derived at.
 * @param keysHex - The tree's leaf keys (33-byte compressed hex); foreign keys simply never match.
 * @returns A map of leaf key hex to its private key hex; keys the wallet does not own are absent.
 */
export function recoverNutrootLeafKeys(
  seed: Uint8Array,
  keysetId: string,
  counter: number,
  keysHex: string[],
): Map<string, string> {
  assertV3Keyset(keysetId, 'Leaf key');
  const wanted = new Set(keysHex.map((key) => key.toLowerCase()));
  const found = new Map<string, string>();
  for (let index = 0; index < NUTROOT_MAX_SLOTS - 1 && found.size < wanted.size; index++) {
    const { pubkey, privkey } = deriveNutrootLeafKey(seed, keysetId, counter, index);
    if (wanted.has(pubkey)) found.set(pubkey, privkey);
  }
  return found;
}

/**
 * Recover the internal private keys behind self-owned nutroot secrets by counter scan.
 *
 * @remarks
 * A self-owned plain v3 proof needs no stored spend info: `k` re-derives from the seed (type
 * `0x00`). Legacy proofs without their bearer key require scanning counters `0` to `maxCounter` and
 * trial-matching each derived `K` against the wanted secrets. Returns a map of secret hex to its
 * private key hex; unmatched secrets are absent. Yields every few frames; `signal` stops a long
 * scan with `CallerAbortError`.
 * @param seed - Wallet seed.
 * @param keysetId - V3 (`02…`) keyset id.
 * @param secretsHex - The 66-char hex secrets to resolve.
 * @param maxCounter - Last counter scanned (inclusive), as in `batchRestore`; the wallet's current
 *   counter for the keyset covers every secret issued.
 */
export async function recoverNutrootSecretKeys(
  seed: Uint8Array,
  keysetId: string,
  secretsHex: string[],
  maxCounter: number,
  options?: AbortOptions,
): Promise<Map<string, string>> {
  if (!isNutrootKeyset(keysetId)) {
    throw new CTSError('Secret key recovery is a v3 keyset operation');
  }
  if (!Number.isSafeInteger(maxCounter) || maxCounter < 0) {
    throw new CTSError('maxCounter must be an integer in [0, 2^53 - 1]');
  }
  const wanted = new Set(secretsHex);
  const found = new Map<string, string>();
  const step = budgetedYield(options?.signal);
  for (let counter = 0; counter <= maxCounter && found.size < wanted.size; counter++) {
    await step();
    const secretKey = deriveV3Scalar(seed, keysetId, counter, DERIVATION_TYPE.secretKey);
    const secretHex = bytesToHex(getPubKeyFromPrivKey(secretKey));
    if (wanted.has(secretHex)) {
      found.set(secretHex, bytesToHex(secretKey));
    }
  }
  return found;
}
