import { type WeierstrassPoint } from '@noble/curves/abstract/weierstrass.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToNumberBE } from '@noble/curves/utils.js';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

import { failIf, type Logger } from '../logger';
import { CTSError } from '../model/Errors';
import { decodeBase64ToUint8Legacy, hexToNumber, isBase64String, isValidHex } from '../utils';
import { hasLoneSurrogate } from '../utils/bytes';

import { type RawBlindedMessage } from './core';
import {
  assertNutrootSecret,
  type G1Point,
  hashToCurveBls,
  nutrootSecretHashInput,
  pointFromHexG1,
} from './curve_bls';
import { blindPoint, hashToCurveNutroot, hashToCurvePreV3, pointFromHex } from './curve_secp';

/**
 * Tagged-union point covering both keyset curves on the wallet output / proof path.
 *
 * - `secp`: secp256k1 compressed point (33 bytes, 66 hex), v0/v1/v2/v3 keysets.
 * - `blsG1`: BLS12-381 G1 compressed point (48 bytes, 96 hex), v4 keysets.
 */
export type CurvePoint =
  { kind: 'secp'; pt: WeierstrassPoint<bigint> } | { kind: 'blsG1'; pt: G1Point };

export function asSecpPoint(pt: WeierstrassPoint<bigint>): CurvePoint {
  return { kind: 'secp', pt };
}

export function asBlsG1Point(pt: G1Point): CurvePoint {
  return { kind: 'blsG1', pt };
}

/**
 * Decode a compressed point hex string to a {@link CurvePoint}, picking the curve by length: 66 hex
 * chars → secp256k1, 96 hex chars → BLS12-381 G1.
 *
 * Lengths are disjoint across the supported curves (secp uncompressed is 130; G2 compressed is
 * 192), so there is no ambiguity.
 */
export function pointFromHexAuto(hex: string): CurvePoint {
  if (hex.length === 66) return { kind: 'secp', pt: secp256k1.Point.fromHex(hex) };
  if (hex.length === 96) return { kind: 'blsG1', pt: pointFromHexG1(hex) };
  throw new CTSError(`Cannot decode point: unexpected hex length ${hex.length}`);
}

export function pointToHex(p: CurvePoint): string {
  return p.pt.toHex(true);
}

/**
 * Highest keyset id version byte this build can spend: 0x02, the v3 keysets.
 *
 * @remarks
 * Keysets above this are refused before binding, loading keys, or computing `Y`. Bump it only with
 * the curve and derivation dispatch a new version needs. The v4 (0x03, BLS12-381) dispatch exists
 * but is held back: raise this to 0x03 to exercise it.
 * @internal
 */
export const MAX_SUPPORTED_KEYSET_VERSION_BYTE = 0x02;

/**
 * Name a keyset id version byte the way the docs do.
 *
 * @remarks
 * Version bytes are zero-indexed and the names are not: byte 0x02 is a "v3" keyset, and a legacy
 * base64 id (byte -1) is v0.
 * @internal
 */
export const versionName = (versionByte: number): string => `v${versionByte + 1}`;

/**
 * Refuse unsupported keyset versions, including paths that do not load keys.
 *
 * @remarks
 * Takes the id rather than a `Keyset` so the curve dispatch below can use it: crypto cannot import
 * from wallet. The parse mirrors `Keyset.version`, which reads the same byte off a loaded keyset.
 * @internal
 */
export function assertSpendableVersion(keysetId: string, logger?: Logger): void {
  const version =
    isValidHex(keysetId) && !isLegacyKeysetId(keysetId)
      ? Number.parseInt(keysetId.slice(0, 2), 16)
      : -1;
  failIf(
    version > MAX_SUPPORTED_KEYSET_VERSION_BYTE,
    `Keyset '${keysetId}' is a ${versionName(version)} keyset; this build of cashu-ts supports ` +
      `up to ${versionName(MAX_SUPPORTED_KEYSET_VERSION_BYTE)}. Upgrade to use this keyset.`,
    logger,
    { keysetId, versionByte: version, supported: MAX_SUPPORTED_KEYSET_VERSION_BYTE },
  );
}

function isHexKeysetId(keysetId: string): boolean {
  return (keysetId.length === 16 || keysetId.length === 66) && isValidHex(keysetId);
}

function hasVersionByte(keysetId: string, ...versions: string[]): boolean {
  return isHexKeysetId(keysetId) && versions.some((v) => keysetId.startsWith(v));
}

/**
 * True if `keysetId` is a v4 BLS12-381 keyset id (modern hex, version byte 0x03) and this build
 * accepts v4.
 *
 * @remarks
 * Picks the curve only. Whether nutroot rules apply is {@link isNutrootKeyset}. False for every id
 * while {@link MAX_SUPPORTED_KEYSET_VERSION_BYTE} is below 0x03, so no dispatch reaches the BLS
 * code.
 * @internal
 */
export function isBlsKeyset(keysetId: string): boolean {
  return MAX_SUPPORTED_KEYSET_VERSION_BYTE >= 0x03 && hasVersionByte(keysetId, '03');
}

/**
 * True if the keyset takes nutroot secrets and the transaction signing rule: a v3 keyset (version
 * byte 0x02).
 *
 * @remarks
 * Strict version gate: does not assume future keyset versions are nutroot.
 */
export function isNutrootKeyset(keysetId: string): boolean {
  return hasVersionByte(keysetId, '02') || isBlsKeyset(keysetId);
}

/**
 * Parse a mint key or signature point for the keyset it belongs to.
 *
 * @remarks
 * NUT-00: on a v3 keyset a point is 33 bytes of lowercase hex, compressed. Earlier keysets take
 * what `pointFromHex` takes.
 * @throws {@link CTSError} If a v3 point is not in that form.
 * @internal
 */
export function secpPointForKeyset(hex: string, keysetId: string): WeierstrassPoint<bigint> {
  if (isNutrootKeyset(keysetId) && !/^0[23][0-9a-f]{64}$/.test(hex)) {
    throw new CTSError('A v3 point must be 33 bytes of lowercase hex, compressed');
  }
  return pointFromHex(hex);
}

/**
 * `Y = hash_to_curve(secret)` on secp256k1, by the rule of the secret's keyset.
 *
 * @remarks
 * NUT-00: a v3 keyset hashes a point secret's raw 33 bytes under a tagged hash. Earlier keysets
 * hash the secret string's UTF-8 bytes under the original domain separator.
 * @internal
 */
export function secpHashToCurveForKeyset(
  secretUtf8: Uint8Array,
  keysetId: string,
): WeierstrassPoint<bigint> {
  return isNutrootKeyset(keysetId)
    ? hashToCurveNutroot(nutrootSecretHashInput(secretUtf8))
    : hashToCurvePreV3(secretUtf8);
}

/**
 * The id is erased at runtime, so a plain-JS caller on the old keyset-free signature lands here.
 */
function assertSecpKeysetId(fn: string, keysetId: unknown): asserts keysetId is string {
  if (typeof keysetId !== 'string') throw new CTSError(`${fn}: keyset id required`);
  // Any other string would select the pre-v3 rule, whatever version it was meant to name.
  if (!isLegacyKeysetId(keysetId) && !isHexKeysetId(keysetId)) {
    throw new CTSError(`${fn}: invalid keyset id`);
  }
  assertSpendableVersion(keysetId);
  if (isBlsKeyset(keysetId)) throw new CTSError(`${fn}: not a secp256k1 keyset`);
}

/**
 * `Y = hash_to_curve(secret)` on secp256k1, by the rule of the secret's keyset.
 *
 * @param secret The proof secret string as UTF-8 bytes.
 * @throws {@link CTSError} If the keyset id is missing, malformed or of an unsupported version.
 */
export function hashToCurve(secret: Uint8Array, keysetId: string): WeierstrassPoint<bigint> {
  assertSecpKeysetId('hashToCurve', keysetId);
  return secpHashToCurveForKeyset(secret, keysetId);
}

/**
 * Blind a secret for an output on `keysetId`: `B_ = Y + r*G`.
 *
 * @param secret The proof secret string as UTF-8 bytes.
 * @param r Optional. Deterministic blinding scalar to use (eg: for testing / seeded)
 * @returns A RawBlindedMessage: {B_, r, secret}
 * @throws {@link CTSError} If the keyset is v3 and the secret is not a nutroot secret.
 */
export function blindMessage(secret: Uint8Array, keysetId: string, r?: bigint): RawBlindedMessage {
  assertSecpKeysetId('blindMessage', keysetId);
  // NUT-00: a v3 keyset signs point secrets only, so any other secret would be unspendable.
  if (isNutrootKeyset(keysetId)) assertNutrootSecret(secret);
  return { ...blindPoint(secpHashToCurveForKeyset(secret, keysetId), r), secret };
}

/**
 * Creates a random blinded message for a pre-v3 keyset.
 *
 * @remarks
 * The secret is a UTF-8 encoded 64-character lowercase hex string, generated from 32 random bytes
 * as recommended by NUT-00. A v3 secret is a key, so a v3 keyset is refused: use `OutputData`.
 * @returns A RawBlindedMessage: {B_, r, secret}
 */
export function createRandomRawBlindedMessage(keysetId: string): RawBlindedMessage {
  const secretStr = bytesToHex(randomBytes(32)); // 64 char ASCII hex string
  return blindMessage(new TextEncoder().encode(secretStr), keysetId);
}

/**
 * `Y = hash_to_curve(secret)` as compressed hex, on the curve the keyset id selects.
 *
 * @remarks
 * Before v3 the secret string is hashed as UTF-8. On a v3 keyset a point secret is hashed as its
 * raw 33 bytes, under its own tag.
 */
export function hashToCurveHexForKeyset(secret: string, keysetId: string): string {
  assertSpendableVersion(keysetId);
  if (hasLoneSurrogate(secret)) {
    throw new CTSError('Secret must be well-formed UTF-16');
  }
  const msg = new TextEncoder().encode(secret);
  return (
    isBlsKeyset(keysetId) ? hashToCurveBls(msg) : secpHashToCurveForKeyset(msg, keysetId)
  ).toHex(true);
}

/**
 * Length of a legacy (pre-2024) base64 keyset id, which has no version byte.
 *
 * @internal
 */
export const LEGACY_KEYSET_ID_LENGTH = 12;

/**
 * True if `keysetId` is a legacy (pre-v1) base64 id.
 *
 * @internal
 */
export function isLegacyKeysetId(keysetId: string): boolean {
  return keysetId.length === LEGACY_KEYSET_ID_LENGTH && isBase64String(keysetId);
}

export const getKeysetIdInt = (keysetId: string): bigint => {
  let keysetIdInt: bigint;
  // Length and alphabet separate the two encodings, the same rule getDerivationKind applies.
  // Legacy ids travelled URL-safe in `GET /keys/{id}`; fold that spelling back to the standard one.
  const legacy = (id: string): bigint =>
    bytesToNumberBE(decodeBase64ToUint8Legacy(id.replace(/-/g, '+').replace(/_/g, '/'))) %
    BigInt(2 ** 31 - 1);
  if (keysetId.length === LEGACY_KEYSET_ID_LENGTH && isBase64String(keysetId)) {
    keysetIdInt = legacy(keysetId);
  } else if (isValidHex(keysetId)) {
    keysetIdInt = hexToNumber(keysetId) % BigInt(2 ** 31 - 1);
  } else if (isBase64String(keysetId)) {
    keysetIdInt = legacy(keysetId);
  } else {
    throw new CTSError('Invalid keyset id: neither hex nor base64');
  }
  return keysetIdInt;
};
