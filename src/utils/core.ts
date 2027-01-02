import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { bech32 } from '@scure/base';

import {
  isLegacyKeysetId,
  isNutrootKeyset,
  isNutrootSecret,
  MAX_SUPPORTED_KEYSET_VERSION_BYTE,
} from '../crypto';
import { Amount, type AmountLike } from '../model/Amount';
import { CTSError } from '../model/Errors';
import { PaymentRequest } from '../model/PaymentRequest';
import type {
  TokenMetadata,
  DeprecatedToken,
  HTLCWitness,
  Keys,
  P2PKWitness,
  Proof,
  ProofLike,
  SerializedProofDLEQ,
  SpendInfo,
  Token,
  TokenV4Template,
  V4DLEQTemplate,
  V4InnerToken,
  V4ProofTemplate,
} from '../model/types';

import {
  decodeBase64UrlToJson,
  decodeBase64UrlToUint8,
  encodeUint8ToBase64,
  encodeUint8ToBase64Url,
} from './base64';
import { minimalBytesBE } from './bytes';
import { decodeCBOR, encodeCBOR } from './cbor';
import { JSONInt } from './JSONInt';
import {
  MAX_BOLT11_HRP_LENGTH,
  MAX_MINT_URL_LENGTH,
  MAX_PAYLOAD_DECODE_ATTEMPTS,
  MAX_PAYLOAD_LENGTH,
  MAX_SPLIT_OUTPUTS,
} from './limits';

/**
 * Splits the amount into denominations present in the given keys.
 *
 * @remarks
 * Partial splits will be filled up to value using minimum splits required. Sorting is only applied
 * if a fill was made - exact custom splits are always returned in the same order.
 * @param value Amount to split.
 * @param keys Denomination-to-pubkey map of the keyset (`Keyset.keys`).
 * @param split? Optional custom split amounts.
 * @param order? Optional order for split amounts (if fill was required)
 * @returns Array of split amounts.
 * @throws Error if split sum is greater than value, the keys lack requested denominations, or the
 *   fill would exceed an internal output cap (coarse denominations over a large value).
 */
export function splitAmount(
  value: AmountLike,
  keys: Keys,
  split?: AmountLike[],
  order?: 'desc' | 'asc',
): Amount[] {
  let remainingValue = toAmount(value, 'splitAmount.value', true);
  let normalizedSplit = split?.map((amt) => toAmount(amt, 'splitAmount.split', true));

  if (normalizedSplit) {
    if (normalizedSplit.length > MAX_SPLIT_OUTPUTS) {
      throw new CTSError(`Cannot split amount: split would exceed ${MAX_SPLIT_OUTPUTS} outputs`);
    }
    const totalSplitAmount = Amount.sum(normalizedSplit);

    // Special case: explicit "zero-total" outputs (restore or NUT-08 blanks)
    if (remainingValue.isZero() && totalSplitAmount.isZero()) {
      return normalizedSplit;
    }

    // Normal positive-value paths: ignore zeros for validation and totals
    const positive = normalizedSplit.filter((amt) => !amt.isZero());
    const totalPositive = Amount.sum(positive);
    if (totalPositive.greaterThan(remainingValue)) {
      throw new CTSError(
        `Split is greater than total amount: ${totalPositive.toString()} > ${remainingValue.toString()}`,
      );
    }
    if (positive.some((amt) => !hasCorrespondingKey(amt, keys))) {
      throw new CTSError(
        'Provided amount preferences do not match the amounts of the mint keyset.',
      );
    }

    // if caller supplied an exact custom split, preserve their order
    if (totalPositive.equals(remainingValue)) {
      return positive;
    }

    // Work only with validated positive amounts from here on
    normalizedSplit = positive;
    remainingValue = remainingValue.subtract(totalPositive);
  } else {
    normalizedSplit = [];
  }

  // Denomination fill for the remaining value
  const sortedKeyAmounts = getKeysetAmountsAsAmount(keys, 'desc');
  if (sortedKeyAmounts.length === 0) {
    throw new CTSError('Cannot split amount, keyset is inactive or contains no keys');
  }
  for (const amtAsAmount of sortedKeyAmounts) {
    if (amtAsAmount.isZero()) continue;
    // Calculate how many of this denomination fit into the remaining value.
    // Guard requireCount: small keyset denom + large value could be millions of outputs.
    // Compare against remaining budget, so an oversized count never reaches toNumber().
    const requireCount = remainingValue.divideBy(amtAsAmount);
    const budget = MAX_SPLIT_OUTPUTS - normalizedSplit.length;
    if (budget <= 0 || requireCount.greaterThan(budget)) {
      throw new CTSError(`Cannot split amount: fill would exceed ${MAX_SPLIT_OUTPUTS} outputs`);
    }
    const count = requireCount.toNumber();
    for (let i = 0; i < count; i++) {
      normalizedSplit.push(amtAsAmount);
    }
    remainingValue = remainingValue.subtract(amtAsAmount.multiplyBy(requireCount));
    // Break early once target is satisfied
    if (remainingValue.isZero()) break;
  }
  if (!remainingValue.isZero()) {
    throw new CTSError(`Unable to split remaining amount: ${remainingValue.toString()}`);
  }

  // Only sort when we performed a fill and it was requested
  // Exact custom splits were returned unsorted earlier
  if (order) {
    normalizedSplit = normalizedSplit.sort((a, b) =>
      order === 'desc' ? b.compareTo(a) : a.compareTo(b),
    );
  }
  return normalizedSplit;
}

/**
 * Returns the amounts in the keyset sorted by the order specified.
 *
 * @param keyset To search in.
 * @param order Order to sort the amounts in.
 * @returns The amounts in the keyset sorted by the order specified.
 */
export function getKeysetAmounts(keyset: Keys, order: 'asc' | 'desc' = 'desc'): Amount[] {
  return getKeysetAmountsAsAmount(keyset, order);
}

function getKeysetAmountsAsAmount(keyset: Keys, order: 'asc' | 'desc'): Amount[] {
  const amounts = Object.keys(keyset).map((k: string) => Amount.from(k));
  amounts.sort((a, b) => (order === 'desc' ? b.compareTo(a) : a.compareTo(b)));
  return amounts;
}

/**
 * Checks if the provided amount is in the keyset.
 *
 * @param amount Amount to check.
 * @param keyset To search in.
 * @returns True if the amount is in the keyset, false otherwise.
 */
export function hasCorrespondingKey(amount: AmountLike, keyset: Keys): boolean {
  // Own denominations only: a `Keys` object inherits from Object.prototype, and only the keys
  // the keyset id commits to count.
  const denomination = toAmount(amount, 'hasCorrespondingKey.amount', true).toString();
  return Object.prototype.hasOwnProperty.call(keyset, denomination);
}

function toAmount(amount: AmountLike, op: string, allowZero = false): Amount {
  const parsed = Amount.from(amount);
  if (!allowZero && parsed.isZero()) {
    throw new CTSError(`Amount must be positive: ${parsed.toString()}, op: ${op}`);
  }
  return parsed;
}

/**
 * Drops the optional proof fields a peer wrote as `null`, which on the wire means absent.
 *
 * @internal
 */
export function dropNullProofFields<T extends object>(proof: T): T {
  const out = { ...proof } as Record<string, unknown>;
  for (const key of ['witness', 'p2pk_e', 'spend_info']) {
    if (out[key] === null) delete out[key];
  }
  return out as T;
}

/**
 * Converts a hex string to a bigint scalar. Returns `0n` for empty/falsy input.
 */
export function hexToNumber(hex: string): bigint {
  return hex ? BigInt(`0x${hex}`) : 0n;
}

/**
 * Converts a bigint scalar to a zero-padded 64-character hex string (32 bytes).
 *
 * @throws If `scalar` is not a bigint or does not fit in 32 bytes.
 */
export function numberToHexPadded64(scalar: bigint): string {
  if (typeof scalar !== 'bigint' || scalar < 0n || scalar >> 256n !== 0n) {
    throw new CTSError('Scalar must be a bigint in the range 0 to 2^256 - 1');
  }
  return scalar.toString(16).padStart(64, '0');
}

/**
 * Returns `true` if the value is byte-decodable hex (a string, even length, hex chars only).
 *
 * @remarks
 * Accepts `unknown`: IDs reach here from decoded tokens and mint responses, so a non-string must
 * return `false`, not throw.
 * @internal
 */
export function isValidHex(str: unknown): str is string {
  return typeof str === 'string' && str.length % 2 === 0 && /^[a-f0-9]+$/i.test(str);
}

function hasNonHexId(proofs: Proof[]) {
  return proofs.some((proof) => !isValidHex(proof.id) || isLegacyKeysetId(proof.id));
}

/**
 * `JSON.stringify` replacer that converts `bigint` values to strings.
 *
 * @internal
 */
export function bigIntStringify<T>(_key: unknown, value: T) {
  return typeof value === 'bigint' ? value.toString() : value;
}

/*
 * Convert a keyset ID into short form
 */
function convertToShortKeysetId(proofs: Proof[]) {
  return proofs.map((p) => {
    const newP = { ...p };
    newP.id = newP.id.slice(0, 16);
    return newP;
  });
}

/**
 * Encodes a {@link Token} as a cashu token string. `token.mint` is normalized via
 * {@link normalizeMintUrl}.
 *
 * @throws CTSError if `token.mint` is not a valid mint URL, or if any proof has a legacy/non-hex
 *   keyset ID.
 */
export function getEncodedToken(token: Token, opts?: { removeDleq?: boolean }): string {
  // Normalize amounts for untyped (JS) callers who may pass JSON.parse'd tokens directly.
  const proofs = normalizeProofAmounts(token.proofs);
  if (hasNonHexId(proofs)) {
    throw new CTSError(
      'Proofs contain a legacy keyset ID and cannot be encoded. Swap them at the mint first.',
    );
  }
  return getEncodedTokenV4({ ...token, proofs }, opts?.removeDleq);
}

/**
 * Encodes a {@link Token} as a v4 CBOR cashu token string (`cashuB…`).
 *
 * @internal Use {@link getEncodedToken} instead.
 */
function getEncodedTokenV4(token: Token, removeDleq?: boolean): string {
  let proofs = token.proofs;
  if (removeDleq) {
    proofs = stripDleq(proofs);
  }
  const nonHex = hasNonHexId(proofs);
  if (nonHex) {
    throw new CTSError('can not encode to v4 token if proofs contain non-hex keyset id');
  }
  // Map keyset IDs to short IDs
  proofs = convertToShortKeysetId(proofs);

  const tokenTemplate = toV4CborTemplate({ ...token, proofs });

  const encodedData = encodeCBOR(tokenTemplate);
  const prefix = 'cashu';
  const version = 'B';
  const base64Data = encodeUint8ToBase64Url(encodedData);
  return prefix + version + base64Data;
}

/**
 * True when a token entry's witness is a v3 transaction witness, so it must not travel.
 *
 * @remarks
 * A nutroot witness signs one transaction's digest, so it means nothing outside that transaction
 * and a token carries no transaction. Tokens drop it in both directions: emitting one hands the
 * next owner a witness that can never verify, and keeping one on receive leaves it in place of the
 * signature the new owner must produce, so their sweep is refused for a witness a stranger chose.
 *
 * Dispatch is on the keyset, not on the secret's shape. A pre-v3 secret is an arbitrary string and
 * may happen to look like a compressed point, and that proof's witness is a NUT-11 witness which
 * does travel. Which rules apply follows the keyset (NUT-10), the same rule the transcript uses.
 */
function isV3TransactionWitness(keysetId: string, secret: string): boolean {
  return isNutrootKeyset(keysetId) && isNutrootSecret(secret);
}

/**
 * Encodes a proof's DLEQ for the v4 wire format.
 *
 * @remarks
 * Per NUT-12 the wallet adds its own blinding factor `r` to the mint's `{e, s}`. A DLEQ without it
 * is unverifiable by the next holder and costs its owner privacy, so refuse rather than pad `r`: a
 * zero blinding factor would also assert the message was never blinded.
 */
function toV4CborDleq(dleq: SerializedProofDLEQ): V4DLEQTemplate {
  if (dleq.r == undefined) {
    throw new CTSError('Missing blinding factor in included DLEQ proof');
  }
  return { e: hexToBytes(dleq.e), s: hexToBytes(dleq.s), r: hexToBytes(dleq.r) };
}

/**
 * Holds the `si` fields of a decoded cashuB proof that this library does not read, so a re-encode
 * writes them back (NUT-00).
 *
 * @remarks
 * In memory only: a symbol key survives object spread but no JSON or structured-clone form, so the
 * fields end at storage. They have no JSON translation to store.
 */
const UNKNOWN_SI = Symbol('unknownSi');
const V4_SI_KEYS = ['k', 'e', 'i', 'u', 't'];
type HeldSpendInfo = SpendInfo & { [UNKNOWN_SI]?: Record<string, unknown> };

function toV4CborTemplate(token: Token): TokenV4Template {
  const mint = normalizeMintUrl(token.mint);
  // Keyed by token-supplied IDs, so a plain object would resolve `__proto__` etc. to inherited members.
  const idMap = Object.create(null) as { [id: string]: Proof[] };
  for (let i = 0; i < token.proofs.length; i++) {
    const proof = token.proofs[i];
    if (idMap[proof.id]) {
      idMap[proof.id].push(proof);
    } else {
      idMap[proof.id] = [proof];
    }
  }
  const tokenTemplate: TokenV4Template = {
    m: mint,
    u: token.unit || 'sat',
    t: Object.keys(idMap).map((id: string): V4InnerToken => ({
      i: hexToBytes(id),
      p: idMap[id].map((p: Proof): V4ProofTemplate => ({
        a: p.amount.toBigInt(),
        s: p.secret,
        c: hexToBytes(p.C),
        ...(p.dleq && {
          d: toV4CborDleq(p.dleq),
        }),
        ...(p.p2pk_e && {
          pe: hexToBytes(p.p2pk_e),
        }),
        ...(p.witness &&
          !isV3TransactionWitness(id, p.secret) && {
            // A decoded token's witness is already the wire string; stringifying it again
            // would nest it, and the mint cannot parse what comes back.
            w: typeof p.witness === 'string' ? p.witness : JSON.stringify(p.witness),
          }),
        ...(p.spend_info && {
          si: {
            ...(p.spend_info.k && { k: hexToBytes(p.spend_info.k) }),
            ...(p.spend_info.E && { e: hexToBytes(p.spend_info.E) }),
            ...(p.spend_info.K && { i: hexToBytes(p.spend_info.K) }),
            ...(p.spend_info.u && { u: hexToBytes(p.spend_info.u) }),
            ...(p.spend_info.tree && { t: p.spend_info.tree.map(hexToBytes) }),
            ...(p.spend_info as HeldSpendInfo)[UNKNOWN_SI],
          },
        }),
      })),
    })),
  } as TokenV4Template;
  if (token.memo) {
    tokenTemplate.d = token.memo;
  }
  return tokenTemplate;
}

/**
 * Hex-encodes a byte string read from a decoded token template.
 *
 * @remarks
 * The template types describe what this library emits, but a decoded token holds whatever the
 * sender put on the wire and any field may carry any CBOR type. Without this, a wrong-typed field
 * surfaces as a raw `TypeError` from the hex encoder rather than a token error naming the field.
 */
function templateHex(value: unknown, field: string): string {
  if (!(value instanceof Uint8Array) || value.length === 0) {
    throw new CTSError(`Invalid token: ${field} must be a non-empty byte string`);
  }
  return bytesToHex(value);
}

/**
 * Reads a text field from a decoded token template; the text counterpart of {@link templateHex}.
 */
function templateText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new CTSError(`Invalid token: ${field} must be a non-empty string`);
  }
  return value;
}

/**
 * True when a decoded v4 DLEQ block carries all three of `e`, `s` and `r`.
 *
 * @remarks
 * A block missing any of them is dropped on decode: without `r` it can never verify, and carrying a
 * partial one costs the holder privacy (NUT-12). Absent is tolerated, present-but-malformed is not,
 * so the fields themselves are still read through {@link templateHex}.
 */
function isCompleteDleq(d: V4DLEQTemplate | undefined): d is V4DLEQTemplate {
  return d != undefined && d.e != undefined && d.s != undefined && d.r != undefined;
}

// NUT-00: a v3 token DLEQ without all of e, s and r fails verification.
function assertNotV3Dleq(keysetId: string): void {
  if (isNutrootKeyset(keysetId)) {
    throw new CTSError('Invalid token: incomplete DLEQ on a v3 proof');
  }
}

/**
 * Reads one cashuA proof, checking the type of each field it keeps.
 */
function readCashuAProof(raw: unknown): Proof {
  if (!isRecord(raw)) {
    throw new CTSError('Invalid token');
  }
  const { dleq, witness, p2pk_e, spend_info, ...rest } = dropNullProofFields(raw);
  const id = templateText(rest.id, 'keyset id');
  const completeDleq =
    isRecord(dleq) && [dleq.e, dleq.s, dleq.r].every((v) => typeof v === 'string' && v.length > 0);
  if (dleq != undefined && !completeDleq) assertNotV3Dleq(id);
  return {
    ...rest,
    id,
    secret: templateText(rest.secret, 'secret'),
    C: templateText(rest.C, 'proof C'),
    amount: Amount.from(rest.amount as AmountLike),
    ...(witness ? { witness: readCashuAWitness(witness) } : {}),
    ...(p2pk_e ? { p2pk_e: templateText(p2pk_e, 'p2pk_e') } : {}),
    ...(spend_info !== undefined && { spend_info: readCashuASpendInfo(spend_info) }),
    // An incomplete or malformed DLEQ is useless and leaky, so it does not travel.
    ...(completeDleq && {
      dleq: { e: dleq.e as string, s: dleq.s as string, r: dleq.r as string },
    }),
  };
}

// NUT-00 sends the witness as JSON text; the Proof type also allows it parsed.
function readCashuAWitness(v: unknown): string | P2PKWitness | HTLCWitness {
  if (isRecord(v)) return v;
  return templateText(v, 'witness');
}

/**
 * Reads a cashuA proof's spend_info members, as the cashuB path does; `null` reads as absent.
 */
function readCashuASpendInfo(v: unknown): SpendInfo {
  if (!isRecord(v)) throw new CTSError('Invalid token: malformed spend_info');
  const out: Record<string, unknown> = {};
  for (const key of ['k', 'E', 'K', 'u', 'tree']) {
    const value = v[key];
    if (value == null) continue;
    const ok =
      key === 'tree'
        ? Array.isArray(value) && value.every((l) => typeof l === 'string')
        : typeof value === 'string';
    if (!ok) throw new CTSError('Invalid token: malformed spend_info');
    out[key] = value;
  }
  return out;
}

function unknownSi(si: unknown): HeldSpendInfo {
  // A CBOR byte string is an object with an entry per byte, not a map of fields.
  if (!isRecord(si) || si instanceof Uint8Array) return {};
  const unknown = Object.entries(si).filter(([key]) => !V4_SI_KEYS.includes(key));
  return unknown.length ? { [UNKNOWN_SI]: Object.fromEntries(unknown) } : {};
}

function fromV4CborTemplate(template: TokenV4Template): Token {
  if (!template || !Array.isArray(template.t)) {
    throw new CTSError('Invalid token');
  }
  const mint = templateText(template.m, 'mint');
  const unit = template.u ? templateText(template.u, 'unit') : 'sat';
  const memo = template.d ? templateText(template.d, 'memo') : undefined;
  const proofs: Proof[] = [];
  template.t.forEach((t) => {
    if (!t || !Array.isArray(t.p)) {
      throw new CTSError('Invalid token');
    }
    t.p.forEach((p) => {
      if (!p || typeof p !== 'object') {
        throw new CTSError('Invalid token');
      }
      if (p.si?.t != undefined && !Array.isArray(p.si.t)) {
        throw new CTSError('Invalid token: spend_info tree must be an array');
      }
      const id = templateHex(t.i, 'keyset id');
      const secret = templateText(p.s, 'secret');
      // NUT-00 carries the witness as serialized JSON text.
      const witness = p.w ? templateText(p.w, 'witness') : undefined;
      if (p.d != undefined && !isCompleteDleq(p.d)) assertNotV3Dleq(id);
      proofs.push({
        secret,
        C: templateHex(p.c, 'proof C'),
        amount: Amount.from(p.a),
        id,
        ...(isCompleteDleq(p.d) && {
          dleq: {
            r: templateHex(p.d.r, 'dleq r'),
            s: templateHex(p.d.s, 'dleq s'),
            e: templateHex(p.d.e, 'dleq e'),
          },
        }),
        ...(p.pe && {
          p2pk_e: templateHex(p.pe, 'p2pk_e'),
        }),
        ...(witness && !isV3TransactionWitness(id, secret) && { witness }),
        ...(p.si && {
          spend_info: {
            ...(p.si.k && { k: templateHex(p.si.k, 'spend_info k') }),
            ...(p.si.e && { E: templateHex(p.si.e, 'spend_info E') }),
            ...(p.si.i && { K: templateHex(p.si.i, 'spend_info K') }),
            ...(p.si.u && { u: templateHex(p.si.u, 'spend_info u') }),
            ...(p.si.t && {
              tree: p.si.t.map((leaf) => templateHex(leaf, 'spend_info tree leaf')),
            }),
            ...unknownSi(p.si),
          },
        }),
      });
    });
  });
  return { mint, proofs, unit, ...(memo && { memo }) };
}

/**
 * Helper function to decode cashu tokens into an object.
 *
 * @param token An encoded cashu token (cashuB...)
 * @param keysets Array of full keyset ID strings, eg: from `KeyChain.getAllKeysetIds()`
 * @returns Cashu token object.
 */
export function getDecodedToken(tokenString: string, keysetIds: readonly string[]): Token {
  // Plain JS callers on the pre-v4 signature otherwise fail deep inside on keysetIds.map
  if (!Array.isArray(keysetIds)) {
    throw new CTSError(
      'getDecodedToken requires keysetIds (the wallet keyset id list) as its second argument; see the v4 migration guide, or use wallet.decodeToken()',
    );
  }
  const tokenStr = removePrefix(tokenString);
  const token: Token = handleTokens(tokenStr);
  token.proofs = mapShortKeysetIds(token.proofs, keysetIds);
  return token;
}

/**
 * Returns the metadata of a cashu token.
 *
 * @param token An encoded cashu token (cashuB...), or a raw binary token (`craw` + `B` + CBOR).
 * @returns Token metadata.
 */
export function getTokenMetadata(token: string | Uint8Array): TokenMetadata {
  const tokenObj =
    typeof token === 'string' ? handleTokens(removePrefix(token)) : decodeBinaryToken(token);
  return {
    unit: tokenObj.unit || 'sat',
    mint: tokenObj.mint,
    amount: sumProofs(tokenObj.proofs),
    ...(tokenObj.memo && { memo: tokenObj.memo }),
    proofAmounts: tokenObj.proofs.map((p) => p.amount),
  };
}

/**
 * What {@link findCashuPayload} located: a cashu token, or a NUT-18 / NUT-26 payment request.
 */
export type CashuPayloadKind = 'token' | 'paymentRequest';

/**
 * One scanner per payload prefix: a literal prefix plus a single character class, so matching
 * cannot backtrack catastrophically, capped by {@link MAX_PAYLOAD_LENGTH}. Tokens and `creqA` use
 * base64url, the alphabet NUT-00 mandates for these payloads. The two characters that separate it
 * from standard base64 are delimiters in the places people paste tokens, `/` in URL paths and `+`
 * as a space in query strings, so stopping at them keeps an embedded payload findable instead of
 * swallowing its surroundings. `creqb1` (NUT-26) uses bech32m, matched case-insensitively because
 * QR alphanumeric mode uppercases it.
 */
const PAYLOAD_SCANNERS: ReadonlyArray<{ regExp: RegExp; kind: CashuPayloadKind }> = [
  { regExp: new RegExp(`cashu[AB][A-Za-z0-9=_-]{1,${MAX_PAYLOAD_LENGTH}}`, 'g'), kind: 'token' },
  {
    regExp: new RegExp(`creqA[A-Za-z0-9=_-]{1,${MAX_PAYLOAD_LENGTH}}`, 'g'),
    kind: 'paymentRequest',
  },
  {
    regExp: new RegExp(`creqb1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{1,${MAX_PAYLOAD_LENGTH}}`, 'gi'),
    kind: 'paymentRequest',
  },
];

/**
 * Finds the first token or payment request out of a block of text, wherever it sits. Covers v3 and
 * v4 tokens and both request encodings (`creqA` per NUT-18, `creqb1` / `CREQB1` per NUT-26).
 * Matches are found by prefix and then decoded to check them, so a prefix that is not really a
 * payload gets skipped. What it finds comes back as it appeared, except for bech32m requests, which
 * are lowercased to their canonical form. Feed it to {@link getDecodedToken} or
 * `PaymentRequest.fromEncodedRequest`.
 *
 * @example
 *
 *     findCashuPayload('paying you back cashuBo2Ft… thanks!');
 *     // { kind: 'token', payload: 'cashuBo2Ft…' }
 *
 * @returns The first valid payload by position or `null` if the text carries none, a valid payload
 *   sits beyond `MAX_PAYLOAD_DECODE_ATTEMPTS` failed candidates, or the only candidate is a
 *   multi-entry v3 token (unsupported).
 */
export function findCashuPayload(text: string): { kind: CashuPayloadKind; payload: string } | null {
  if (typeof text !== 'string') {
    throw new CTSError('text must be a string');
  }
  let searchFrom = 0;
  for (let attempts = 0; attempts < MAX_PAYLOAD_DECODE_ATTEMPTS; attempts++) {
    let earliestMatch: { index: number; text: string; kind: CashuPayloadKind } | null = null;
    for (const scanner of PAYLOAD_SCANNERS) {
      // Global regexes resume from lastIndex, so point each one at the current search position.
      scanner.regExp.lastIndex = searchFrom;
      const match = scanner.regExp.exec(text);
      if (match && (earliestMatch === null || match.index < earliestMatch.index)) {
        earliestMatch = {
          index: match.index,
          // A case-insensitive scanner emits canonical lowercase (bech32m case carries no data).
          text: scanner.regExp.flags.includes('i') ? match[0].toLowerCase() : match[0],
          kind: scanner.kind,
        };
      }
    }
    if (earliestMatch === null) {
      return null;
    }
    try {
      if (earliestMatch.kind === 'token') {
        handleTokens(removePrefix(earliestMatch.text));
      } else {
        PaymentRequest.fromEncodedRequest(earliestMatch.text);
      }
      return { kind: earliestMatch.kind, payload: earliestMatch.text };
    } catch {
      // Resume one character into the failed match because another valid
      // payload may begin inside the same regex match.
      searchFrom = earliestMatch.index + 1;
    }
  }
  return null;
}

/**
 * Private helper function to decode different versions of cashu tokens into an object.
 *
 * @remarks
 * Callers should use {@link getDecodedToken} or {@link getTokenMetadata}
 * @param token An encoded cashu token (cashuB...)
 * @returns Cashu Token object.
 */
function handleTokens(token: string): Token {
  const version = token.slice(0, 1);
  const encodedToken = token.slice(1);
  if (version === 'A') {
    let parsedV3Token: DeprecatedToken;
    try {
      parsedV3Token = decodeBase64UrlToJson<DeprecatedToken>(encodedToken);
    } catch (cause) {
      throw new CTSError('Invalid token', { cause });
    }
    if (!parsedV3Token || !Array.isArray(parsedV3Token.token)) {
      throw new CTSError('Invalid token');
    }
    if (parsedV3Token.token.length > 1) {
      throw new CTSError('Multi entry token are not supported');
    }
    const entry = parsedV3Token.token[0];
    if (!entry || !Array.isArray(entry.proofs)) {
      throw new CTSError('Invalid token');
    }
    const tokenObj: Token = {
      mint: templateText(entry.mint, 'mint'),
      proofs: entry.proofs.map(readCashuAProof),
      unit: parsedV3Token.unit ? templateText(parsedV3Token.unit, 'unit') : 'sat',
    };
    if (parsedV3Token.memo) {
      tokenObj.memo = templateText(parsedV3Token.memo, 'memo');
    }
    return tokenObj;
  } else if (version === 'B') {
    const uInt8Token = decodeBase64UrlToUint8(encodedToken);
    const tokenData = decodeCBOR(uInt8Token) as TokenV4Template;
    return fromV4CborTemplate(tokenData);
  }
  throw new CTSError('Token version is not supported');
}

export type DeriveKeysetIdOptions = {
  expiry?: number;
  input_fee_ppk?: number;
  unit?: string;
  versionByte?: number;
  isDeprecatedBase64?: boolean;
};

const KEYSET_UNIT_RE = /^[a-z0-9_-]+$/;

/**
 * Returns the keyset id of a set of keys.
 *
 * @param keys Keys object to derive keyset id from.
 * @param options.expiry (optional) expiry of the keyset (V2 only; V3 does not commit expiry to the
 *   id).
 * @param options.input_fee_ppk (optional) Input fee for keyset (in ppk)
 * @param options.unit (optional) the unit of the keyset. Default: sat.
 * @param options.versionByte (optional) version of the keyset ID. Default: 1.
 * @param options.isDeprecatedBase64 (optional) version of the keyset ID. Default: false.
 * @returns Keyset id of the keys.
 * @throws If keyset versionByte is not valid, or a denomination is not a canonical decimal integer.
 */
export function deriveKeysetId(keys: Keys, options?: DeriveKeysetIdOptions): string {
  // A u64 denomination is at most 20 digits; bound every key before any amount is parsed.
  for (const amount of Object.keys(keys)) {
    if (amount.length > 20) {
      throw new CTSError('Invalid keyset denomination: exceeds 20 digits');
    }
    Amount.from(amount); // assert canonical decimal only
  }
  const unit = options?.unit ?? 'sat'; // default: sat
  const expiry = options?.expiry;
  const versionByte = options?.versionByte ?? 1; // default: 1
  const input_fee_ppk = options?.input_fee_ppk;
  const isDeprecatedBase64 = options?.isDeprecatedBase64 ?? false; // default: false

  if (isDeprecatedBase64) {
    const pubkeysConcat = Object.entries(keys)
      .sort(([amountA], [amountB]) => Amount.from(amountA).compareTo(amountB))
      .map(([, pubKey]) => pubKey)
      .reduce((prev: string, curr: string) => prev + curr, '');
    const hash = sha256(utf8ToBytes(pubkeysConcat));
    const b64 = encodeUint8ToBase64(hash);
    return b64.slice(0, 12);
  }

  if (versionByte > MAX_SUPPORTED_KEYSET_VERSION_BYTE) {
    throw new CTSError(`Unrecognized keyset ID version: ${versionByte}`);
  }
  switch (versionByte) {
    case 0: {
      const pubkeysConcat = mergeUInt8Arrays(
        ...Object.entries(keys)
          .sort(([amountA], [amountB]) => Amount.from(amountA).compareTo(amountB))
          .map(([, pubKey]) => hexToBytes(pubKey)),
      );
      const hash = sha256(pubkeysConcat);
      const hashHex = bytesToHex(hash).slice(0, 14);
      return '00' + hashHex;
    }
    case 1: {
      if (!unit) {
        throw new CTSError(`Cannot compute keyset ID version 01: unit is required.`);
      }
      // Per NUT-02 V2: pubkey hex and unit string MUST be lowercased in the preimage, and the
      // unit shares V3's alphabet so it cannot collide with the metadata fields that follow it.
      if (!KEYSET_UNIT_RE.test(unit.toLowerCase())) {
        throw new CTSError(`Invalid keyset unit: ${unit}`);
      }
      const sortedEntries = Object.entries(keys).sort(([amountA], [amountB]) =>
        Amount.from(amountA).compareTo(amountB),
      );
      let preimage = sortedEntries
        .map(([amount, pubkey]) => `${amount}:${pubkey.toLowerCase()}`)
        .join(',');
      preimage += `|unit:${unit.toLowerCase()}`;
      // Per NUT-02: input_fee_ppk and expiry must be specified AND non-zero (truthy)
      if (input_fee_ppk) {
        preimage += `|input_fee_ppk:${input_fee_ppk}`;
      }
      if (expiry) {
        preimage += `|final_expiry:${expiry}`;
      }
      const hash = sha256(utf8ToBytes(preimage));
      const hashHex = bytesToHex(hash);
      return '01' + hashHex;
    }
    case 2:
    case 3: {
      if (!unit) {
        throw new CTSError(`Cannot compute keyset ID version 0${versionByte}: unit is required.`);
      }
      // Per NUT-02 V3 (and V4, which shares it): length-framed preimage over raw bytes; unit MUST match
      // [a-z0-9_-]+ and final_expiry is not committed to the id.
      if (!KEYSET_UNIT_RE.test(unit)) {
        throw new CTSError(`Invalid keyset unit: ${unit}`);
      }
      const sortedEntries = Object.entries(keys).sort(([amountA], [amountB]) =>
        Amount.from(amountA).compareTo(amountB),
      );
      const keysBytes = mergeUInt8Arrays(
        ...sortedEntries.flatMap(([amount, pubkey]) => [
          len32Framed(minimalBytesBE(BigInt(amount))),
          len32Framed(hexToBytes(pubkey.toLowerCase())),
        ]),
      );
      const preimage = mergeUInt8Arrays(
        len32Framed(keysBytes),
        len32Framed(utf8ToBytes(unit)),
        len32Framed(minimalBytesBE(BigInt(input_fee_ppk ?? 0))),
      );
      return `0${versionByte}` + bytesToHex(sha256(preimage));
    }
    default:
      throw new CTSError(`Unrecognized keyset ID version: ${versionByte}`);
  }
}

function mergeUInt8Arrays(...arrays: Uint8Array[]): Uint8Array {
  const totalLength = arrays.reduce((a, c) => a + c.length, 0);
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const arr of arrays) {
    merged.set(arr, offset);
    offset += arr.length;
  }
  return merged;
}

/**
 * NUT-02 V3 len32 framing: 4-byte big-endian length prefix.
 */
function len32Framed(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + b.length);
  new DataView(out.buffer).setUint32(0, b.length, false);
  out.set(b, 4);
  return out;
}

/**
 * True if the proof lives on a nutroot keyset (v3 or v4), so nutroot rules apply.
 */
export function isNutrootProof(proof: Pick<Proof, 'id'>): boolean {
  return isNutrootKeyset(proof.id);
}

/**
 * Spend-info shape of a nutroot proof (NUT-10 receive-time check 1).
 */
export type NutrootSpendInfoShape =
  'bearer' | 'script-only' | 'receiver-keyed' | 'disclosed' | 'none';

/**
 * Classifies a nutroot proof's spend info by shape: which key, if any, travels with it.
 *
 * @remarks
 * `bearer`: the private key `k` rides the token. `script-only`: `u` claims a NUMS internal key, so
 * no key path exists and only the disclosed leaves spend (an `E` beside it blinds leaf keys only).
 * `receiver-keyed`: the receiver's static key derives the spending key from `E`. `disclosed`: `K`
 * alone travels, so the key path is held elsewhere (eg an aggregated key's cosigners). `none`: no
 * spend info (eg a proof from a wallet that stores `k` apart from it). Classifies the claimed shape
 * only: `verifyNutrootSpendInfo` checks the commitments.
 */
export function classifyNutrootSpendInfo(proof: Pick<Proof, 'spend_info'>): NutrootSpendInfoShape {
  const si = proof.spend_info;
  if (si?.k) return 'bearer';
  if (si?.u) return 'script-only';
  if (si?.E) return 'receiver-keyed';
  if (si?.K) return 'disclosed';
  return 'none';
}

/**
 * Returns a copy of `proofs` sorted by keyset id (lexicographic).
 */
export function sortProofsById(proofs: Proof[]) {
  return [...proofs].sort((a: Proof, b: Proof) => a.id.localeCompare(b.id));
}

/**
 * Type guard: returns `true` if `v` is a non-null object.
 *
 * @internal
 */
export function isObj(v: unknown): v is object {
  return v != null && typeof v === 'object';
}

/**
 * Type guard: returns `true` if `v` is a record, i.e. a non-null object that is not an array.
 *
 * @remarks
 * Use this over {@link isObj} on anything off the wire: JSON admits an array or a string where a
 * record is declared, and spreading one of those materializes a property per element/character.
 * @internal
 */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return isObj(v) && !Array.isArray(v);
}

/**
 * In-place: set listed keys to `null` if currently `undefined`. Used when normalizing mint
 * responses where the spec defines a nullable wire field but the mint omits it (Postel-style).
 * Pairs with TS types declared as `T | null`.
 *
 * @internal
 */
export function nullIfUndefined(o: Record<string, unknown>, ...keys: string[]): void {
  for (const k of keys) if (o[k] === undefined) o[k] = null;
}

/**
 * Joins URL path segments, stripping leading/trailing slashes from each part.
 *
 * @internal
 */
export function joinUrls(...parts: string[]): string {
  return parts.map((part: string) => stripTrailingSlashes(part.replace(/^\/+/, ''))).join('/');
}

function stripTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

/**
 * Parses and normalizes a mint URL: validates the scheme (http/https only), rejects credentials,
 * query parameters, fragments, and percent-encoded characters in the path, and strips any trailing
 * slashes and any trailing dot from the host.
 *
 * @example
 *
 *     normalizeMintUrl('https://Mint.Example.COM/'); // 'https://mint.example.com'
 *
 * @throws CTSError if the URL is not a string, invalid, non-http(s), over 2048 characters, or
 *   contains credentials, query, fragment, or percent-encoded characters in the path.
 */
export function normalizeMintUrl(url: string): string {
  if (typeof url !== 'string') {
    throw new CTSError('Mint URL must be a string');
  }
  if (url.length > MAX_MINT_URL_LENGTH) {
    throw new CTSError(`Mint URL exceeds ${MAX_MINT_URL_LENGTH} characters`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (e) {
    throw new CTSError(`Invalid mint URL: ${url}`, { cause: e });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CTSError(`Invalid mint URL scheme: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new CTSError('Mint URL must not contain credentials');
  }
  if (parsed.search || parsed.href.includes('?')) {
    throw new CTSError('Mint URL must not contain query parameters');
  }
  if (parsed.hash || parsed.href.includes('#')) {
    throw new CTSError('Mint URL must not contain a fragment');
  }
  if (/%[0-9a-f]{2}/i.test(parsed.pathname)) {
    throw new CTSError('Mint URL path must not contain percent-encoded characters');
  }
  // A trailing dot names the same host in DNS, but would make a second key for one mint.
  const host = parsed.hostname.replace(/\.+$/, '');
  if (host.length === 0) {
    throw new CTSError(`Invalid mint URL: ${url}`);
  }
  parsed.hostname = host;
  return stripTrailingSlashes(parsed.href);
}

/**
 * Sums the `amount` field of the given proofs.
 */
export function sumProofs(proofs: Array<Pick<ProofLike, 'amount'>>): Amount {
  return Amount.sum(proofs.map((proof) => proof.amount));
}

/**
 * Normalizes raw proof objects (e.g. from a database query) into typed {@link Proof} objects by
 * converting `amount` to {@link Amount}. Use {@link deserializeProofs} if your proofs are stored as
 * JSON.
 *
 * @example
 *
 *     const proofs = normalizeProofAmounts(db.query('SELECT * FROM proofs'));
 */
export function normalizeProofAmounts(raw: ProofLike[]): Proof[] {
  return raw.map((p) => ({ ...p, amount: Amount.from(p.amount) }));
}

/**
 * Serializes one or more {@link Proof} objects to an array of individual JSON strings, one per
 * proof. Amounts are written as JSON numbers without precision loss (plain `JSON.stringify` quotes
 * them).
 *
 * @example
 *
 *     // NutZap proof tags
 *     const proofTags = serializeProofs(proofs).map((s) => ['proof', s]);
 *
 *     // localStorage
 *     localStorage.setItem('proofs', JSON.stringify(serializeProofs(proofs)));
 */
export function serializeProofs(proofs: Proof | Proof[]): string[] {
  const arr = Array.isArray(proofs) ? proofs : [proofs];
  return arr.map((p) => JSONInt.stringify(p) as string);
}

/**
 * Deserializes proofs from JSON back into typed {@link Proof} objects, restoring `amount` as
 * {@link Amount} without silent precision loss. Accepts amounts as JSON numbers or decimal strings.
 *
 * - Pass a `string[]` (individual proof JSON strings) when reading from NutZap proof tags or a
 *   database.
 * - Pass a `string` (a JSON array) when reading from a single stored blob e.g. localStorage.
 * - Pass a `ProofLike[]` of already-parsed proof objects for legacy data or database rows.
 *
 * @example
 *
 *     // NutZap proof tags
 *     const proofs = deserializeProofs(
 *       event.tags.filter((t) => t[0] === 'proof').map((t) => t[1]),
 *     );
 *
 *     // localStorage — pass the raw string, no JSON.parse needed
 *     const proofs = deserializeProofs(localStorage.getItem('proofs') ?? '[]');
 */
export function deserializeProofs(json: string | string[] | ProofLike[]): Proof[] {
  // NutZap tags come from other people, so malformed input fails as a CTSError like a token does.
  const parse = (text: string): unknown => {
    try {
      // NUT-00: a JSON object that repeats a member name is malformed and MUST be rejected.
      return JSONInt.parse(text, undefined, { strict: true });
    } catch (cause) {
      throw new CTSError('deserializeProofs: invalid JSON', { cause });
    }
  };
  if (!Array.isArray(json)) {
    const parsed = parse(json);
    if (!Array.isArray(parsed)) {
      throw new CTSError('deserializeProofs: expected a JSON array of proofs');
    }
    json = parsed;
  }
  const raw = json.map((s: unknown) => (typeof s === 'string' ? parse(s) : s));
  if (!raw.every((p) => isRecord(p))) {
    throw new CTSError('deserializeProofs: expected proof objects');
  }
  return normalizeProofAmounts(raw as ProofLike[]);
}

/**
 * Decodes an encoded cashu payment request string into a {@link PaymentRequest}.
 */
export function decodePaymentRequest(paymentRequest: string) {
  return PaymentRequest.fromEncodedRequest(paymentRequest);
}

/**
 * Removes all traces of DLEQs from a list of proofs.
 *
 * @param proofs The list of proofs that dleq should be stripped from.
 */
export function stripDleq(proofs: Proof[]): Array<Omit<Proof, 'dleq'>> {
  return proofs.map((p) => {
    const { dleq, ...rest } = p;
    void dleq;
    return rest;
  });
}

/**
 * Maps the short keyset IDs stored in the token to actual keyset IDs that were fetched from the
 * Mint.
 *
 * @param proofs Array of Proofs.
 * @param keysets Array of full keyset ID strings, eg: from `KeyChain.getAllKeysetIds()`
 * @returns Array of Proofs with full keyset IDs.
 */
function mapShortKeysetIds(proofs: Proof[], keysetIds: readonly string[]): Proof[] {
  const uniqueIds = [...new Set(keysetIds.map((id) => id.toLowerCase()))];
  // Short ids are 16 hex characters, so index the known ids by that prefix once.
  let byShortId: Map<string, string[]> | undefined;
  const newProofs: Proof[] = [];
  for (const proof of proofs) {
    let idBytes: Uint8Array;
    try {
      idBytes = hexToBytes(proof.id);
    } catch {
      // Base64 keysets don't need conversion
      newProofs.push(proof);
      continue;
    }

    if (idBytes[0] === 0x00) {
      newProofs.push(proof);
    } else {
      // Modern hex keyset IDs (v1+) are spec'd at exactly 8 bytes (short, in tokens) or 33 bytes
      // (full). v0 is the only short-form outlier and was handled above.
      // Permissive version gate: assumes future keyset versions follow same length spec.
      if (proof.id.length === 66) {
        newProofs.push(proof);
        continue;
      }
      if (proof.id.length !== 16) {
        throw new CTSError(`Malformed keyset ID (unexpected length): ${proof.id}`);
      }
      if (!uniqueIds.length) {
        throw new CTSError(
          `Short keyset ID ${proof.id} cannot be resolved. ` +
            'Call `wallet.loadMint()` (or pass `KeyChain.getAllKeysetIds()`) first.',
        );
      }
      // Look for a match: prefix(keyset ID) == short ID
      const shortId = proof.id.toLowerCase();
      if (!byShortId) {
        byShortId = new Map();
        for (const id of uniqueIds) {
          const prefix = id.slice(0, 16);
          const ids = byShortId.get(prefix);
          if (ids) ids.push(id);
          else byShortId.set(prefix, [id]);
        }
      }
      const matches = byShortId.get(shortId) ?? [];
      if (matches.length > 1) {
        throw new CTSError(`Short keyset ID ${proof.id} is ambiguous.`);
      }
      if (matches.length === 0) {
        throw new CTSError(
          `Couldn't map short keyset ID ${proof.id} to any known keysets of the current Mint`,
        );
      }
      proof.id = matches[0];
      newProofs.push(proof);
    }
  }

  return newProofs;
}

/**
 * Encodes a {@link Token} as a raw binary token (`craw` + `B` + CBOR). `token.mint` is normalized
 * via {@link normalizeMintUrl}.
 *
 * @throws CTSError if `token.mint` is not a valid mint URL, or if any proof has a legacy/non-hex
 *   keyset ID.
 */
export function getEncodedTokenBinary(token: Token): Uint8Array {
  const utf8Encoder = new TextEncoder();
  // Normalize amounts for untyped (JS) callers who may pass JSON.parse'd tokens directly.
  const proofs = normalizeProofAmounts(token.proofs);
  if (hasNonHexId(proofs)) {
    throw new CTSError(
      'Proofs contain a legacy keyset ID and cannot be encoded. Swap them at the mint first.',
    );
  }
  const template = toV4CborTemplate({ ...token, proofs });
  const binaryTemplate = encodeCBOR(template);
  const prefix = utf8Encoder.encode('craw');
  const version = utf8Encoder.encode('B');
  return mergeUInt8Arrays(prefix, version, binaryTemplate);
}

function decodeBinaryToken(bytes: Uint8Array): Token {
  // 'craw' + 'B' as bytes; no decoding needed for a fixed ASCII magic.
  const magic = [0x63, 0x72, 0x61, 0x77, 0x42];
  if (!(bytes instanceof Uint8Array)) {
    throw new CTSError('Token must be a string or a Uint8Array');
  }
  if (bytes.length < 5 || magic.some((b, i) => bytes[i] !== b)) {
    throw new CTSError('not a valid binary token');
  }
  return fromV4CborTemplate(decodeCBOR(bytes.slice(5)) as TokenV4Template);
}

/**
 * Decodes a raw binary token (`craw` + `B` + CBOR) into a {@link Token}.
 *
 * @param bytes The encoded binary token.
 * @param keysetIds Array of full keyset ID strings, eg: from `KeyChain.getAllKeysetIds()`. Short
 *   keyset IDs are mapped to their full form like {@link getDecodedToken} does.
 * @returns Cashu token object.
 */
export function getDecodedTokenBinary(bytes: Uint8Array, keysetIds: readonly string[]): Token {
  // Plain JS callers on the pre-v5 signature otherwise decode short IDs unresolved
  if (!Array.isArray(keysetIds)) {
    throw new CTSError(
      'getDecodedTokenBinary requires keysetIds (the wallet keyset id list) as its second argument; see the v5 migration guide, or use wallet.decodeToken()',
    );
  }
  const token = decodeBinaryToken(bytes);
  token.proofs = mapShortKeysetIds(token.proofs, keysetIds);
  return token;
}

function removePrefix(token: string): string {
  if (typeof token !== 'string') {
    throw new CTSError('Token must be a string');
  }
  token = token.trim();
  // Strip optional URI scheme first, then the required "cashu" token prefix
  const uriSchemes = ['web+cashu://', 'cashu://', 'cashu:'];
  for (const scheme of uriSchemes) {
    if (token.startsWith(scheme)) {
      token = token.slice(scheme.length);
      break;
    }
  }
  if (token.startsWith('cashu')) {
    token = token.slice('cashu'.length);
  }
  return token;
}

/**
 * Detects whether a BOLT-11 Lightning invoice encodes a non-zero amount in the Human-Readable Part
 * (HRP).
 *
 * @internal
 */
export function invoiceHasAmountInHRP(invoice: string): boolean {
  try {
    return bolt11AmountMsat(invoice) !== null;
  } catch {
    return false; // malformed invoice or amount: no readable amount in the HRP
  }
}

/**
 * Msat per HRP amount unit for each BOLT11 multiplier ('p' is handled separately).
 */
const MULTIPLIER_MSAT: Record<string, bigint> = {
  m: 100_000_000n, // milli-bitcoin
  u: 100_000n, // micro-bitcoin
  n: 100n, // nano-bitcoin
};

const MSAT_PER_BTC = 100_000_000_000n;

/**
 * Reads the amount a BOLT11 invoice asks for from its human readable part, in millisats.
 *
 * @remarks
 * HRP only: no checksum or signature validation, that is the payer's job. Returns null for an
 * amountless invoice.
 * @throws If the string is not shaped like a BOLT11 invoice or the amount is malformed.
 * @internal
 */
export function bolt11AmountMsat(pr: string): bigint | null {
  if (typeof pr !== 'string') throw new CTSError('BOLT11 invoice must be a string');
  const lower = pr.toLowerCase();
  // The bech32 charset excludes '1', so the last '1' is the HRP separator.
  const sep = lower.lastIndexOf('1');
  if (
    !lower.startsWith('ln') ||
    sep < 3 ||
    sep > MAX_BOLT11_HRP_LENGTH ||
    sep === lower.length - 1
  ) {
    throw new CTSError('Invalid BOLT11 invoice');
  }
  const match = /^ln[a-z]+?(\d*)([munp]?)$/.exec(lower.slice(0, sep));
  if (!match) throw new CTSError('Invalid BOLT11 invoice');

  const [, digits, multiplier] = match;
  if (digits === '') return null; // amountless invoice
  // BOLT11 forbids leading zeros, which also rules out a zero amount.
  if (digits.startsWith('0')) throw new CTSError('Invalid BOLT11 amount');
  const n = BigInt(digits);
  if (multiplier === '') return n * MSAT_PER_BTC;
  if (multiplier === 'p') {
    // Pico-bitcoin is 0.1 msat per unit; BOLT11 requires a multiple of 10.
    if (n % 10n !== 0n) throw new CTSError('Invalid BOLT11 amount');
    return n / 10n;
  }
  return n * MULTIPLIER_MSAT[multiplier];
}

/**
 * Reads the payment hash from a BOLT11 invoice's tagged fields, as lowercase hex.
 *
 * @remarks
 * Bech32 checksum only, no signature check: that is the payer's job.
 * @throws If the string is not a BOLT11 invoice or carries no payment hash.
 * @internal
 */
export function bolt11PaymentHash(pr: string): string {
  if (typeof pr !== 'string') throw new CTSError('BOLT11 invoice must be a string');
  let words: number[];
  try {
    ({ words } = bech32.decode(pr.toLowerCase(), false));
  } catch (e) {
    throw new CTSError('Invalid BOLT11 invoice', { cause: e });
  }
  // BOLT 11: a 7-word timestamp, then tagged fields (type, 10-bit length, data), then a
  // 104-word signature. The payment hash is type 1, 52 words.
  const end = words.length - 104;
  for (let i = 7; i + 3 <= end;) {
    const type = words[i];
    const len = (words[i + 1] << 5) | words[i + 2];
    const next = i + 3 + len;
    if (next > end) break;
    if (type === 1 && len === 52) {
      try {
        return bytesToHex(bech32.fromWords(words.slice(i + 3, next)));
      } catch (e) {
        throw new CTSError('Invalid BOLT11 payment hash', { cause: e });
      }
    }
    i = next;
  }
  throw new CTSError('BOLT11 invoice has no payment hash');
}

/**
 * Whether a hex preimage hashes to a BOLT11 invoice's payment hash.
 *
 * @throws If the invoice cannot be parsed; a malformed preimage is simply false.
 * @internal
 */
export function bolt11PreimageMatches(pr: string, preimage: string): boolean {
  const paymentHash = bolt11PaymentHash(pr);
  return (
    /^[0-9a-fA-F]{64}$/.test(preimage) && bytesToHex(sha256(hexToBytes(preimage))) === paymentHash
  );
}
