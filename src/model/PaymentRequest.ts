import { equalBytes } from '@noble/curves/utils.js';

import { normalizeSecpPubkey } from '../crypto/curve_secp';
import { isLegacyKeysetId } from '../crypto/curves';
import { getTag, getTagInt, getTagScalar } from '../crypto/NUT10';
import type { P2PKOptions, P2PKTag } from '../crypto/NUT11';
import { isP2PKKnownTagKey, p2pkOptionsToPRNut10, parseP2PKSecret } from '../crypto/NUT11';
import {
  isNutrootConditionLeaf,
  parseNutrootLeaf,
  serializeNutrootLeaf,
  serializeNutrootLeafHex,
  NUTROOT_MAX_TREE_LEAVES,
  NUTROOT_NUMS_KEY,
  type NutrootOptions,
} from '../crypto/nutroot';
import {
  decodeBase64ToUint8Legacy,
  decodeBase64UrlToUint8,
  decodeCBOR,
  dropNullProofFields,
  hexToBytes,
  encodeCBOR,
  getEncodedToken,
  isBlsProof,
  isRecord,
  encodeUint8ToBase64UrlPadded,
  normalizeMintUrl,
  getTokenMetadata,
  sumProofs,
} from '../utils';
import { decodeBech32m, encodeBech32m } from '../utils/bech32m';
import { JSONInt } from '../utils/JSONInt';
import {
  ABSOLUTE_MAX_ARRAY_LENGTH,
  MAX_MINT_INFO_LIST,
  MAX_P2PK_PUBKEYS,
  MAX_PAYLOAD_LENGTH,
} from '../utils/limits';
import { decodeTLV, encodeTLV } from '../utils/tlv';
import type { DecodedTLVPaymentRequest } from '../utils/tlv';
import type { LockBuilder, LockFamily } from '../wallet/LockBuilder';
import { PaymentRequestTransportType } from '../wallet/types';
import type {
  RawPaymentRequest,
  NUT10Option,
  PaymentRequestPayload,
  PaymentRequestTransport,
  SupportedMethod,
  NutrootRequestOption,
} from '../wallet/types';

import { Amount, type AmountLike } from './Amount';
import { CTSError } from './Errors';
import { lockToNutrootOptions, lockToP2PKOptions, type CashuLockOptions } from './lock';
import type { Proof } from './types/proof';
import type { Token, TokenMetadata } from './types/token';

/**
 * Normalizes a wire boolean flag, admitting true/false, the numeric 0/1 form, and null.
 *
 * @remarks
 * `null` is treated the same as an absent key: some encoders (eg cdk) serialize an unset optional
 * field as CBOR null rather than omitting it.
 * @throws If `value` is present, non-null, and not one of those four values.
 */
function normalizePaymentRequestFlag(value: unknown, field: 's' | 'mp'): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  throw new CTSError(`invalid payment request: ${field} must be a boolean (or 0/1)`);
}

/**
 * Reads the wire `sm` list into constructor input, with `null` read as absent as for flags.
 *
 * @throws If `sm` is not a list of `{ mn: string, mf? }` entries. A malformed `mf` throws when the
 *   constructor reads it as an amount.
 */
function readSupportedMethods(
  sm: unknown,
): Array<{ method: string; fee?: AmountLike }> | undefined {
  if (sm === undefined || sm === null) return undefined;
  if (!Array.isArray(sm)) {
    throw new CTSError('invalid payment request: sm must be a list');
  }
  return sm.map((m: unknown, i) => {
    if (typeof m !== 'object' || m === null || typeof (m as { mn?: unknown }).mn !== 'string') {
      throw new CTSError(`invalid payment request: malformed sm entry at index ${i}`);
    }
    const { mn, mf } = m as { mn: string; mf?: AmountLike | null };
    return { method: mn, fee: mf ?? undefined };
  });
}

/**
 * Reads a wire `kv`, with `null` read as absent.
 *
 * @throws If `kv` is not an integer from 0 to 255.
 */
function readKeysetVersion(kv: unknown): number | undefined {
  if (kv === undefined || kv === null) return undefined;
  const version = typeof kv === 'bigint' ? Number(kv) : kv;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0 || version > 255) {
    throw new CTSError('invalid payment request: kv must be an integer from 0 to 255');
  }
  return version;
}

/**
 * The version byte of a keyset id (NUT-02); `0` for a base64 id, which predates the byte.
 *
 * @internal
 */
export function keysetVersionOf(keysetId: string): number {
  if (isLegacyKeysetId(keysetId)) return 0;
  return Number.parseInt(keysetId.slice(0, 2), 16) || 0;
}

function readText(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') {
    throw new CTSError(`invalid payment request: ${field} must be a string`);
  }
  return v;
}

function readRequiredText(v: unknown, field: string): string {
  const text = readText(v, field);
  if (text === undefined) throw new CTSError(`invalid payment request: missing ${field}`);
  return text;
}

function readTexts(v: unknown, field: string): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    throw new CTSError(`invalid payment request: ${field} must be a list of strings`);
  }
  return v;
}

function readTags(v: unknown, field: string): string[][] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) {
    throw new CTSError(`invalid payment request: ${field} must be a list of tags`);
  }
  return v.map((tag: unknown) => {
    if (!Array.isArray(tag) || !tag.every((x) => typeof x === 'string')) {
      throw new CTSError(`invalid payment request: ${field} must be a list of tags`);
    }
    return tag;
  });
}

/**
 * Reads an optional wire object, with `null` read as absent.
 *
 * @throws If `v` is present and not a map.
 */
function readRecord(v: unknown, field: string): Record<string, unknown> | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isRecord(v)) throw new CTSError(`invalid payment request: ${field} must be a map`);
  return v;
}

/**
 * Throws unless a payload holds between one and the receive limit of proofs.
 */
function checkPayloadProofCount(count: number): void {
  if (count === 0) {
    throw new CTSError('invalid payment payload: missing proofs');
  }
  if (count > ABSOLUTE_MAX_ARRAY_LENGTH) {
    throw new CTSError(
      `invalid payment payload: too many proofs: ${count}, maximum is ${ABSOLUTE_MAX_ARRAY_LENGTH}`,
    );
  }
}

/**
 * Checks a payload's `token` is a bare V4 or newer token string, length-capped before any decode.
 */
function checkPayloadToken(token: unknown): string {
  if (typeof token !== 'string') {
    throw new CTSError('invalid payment payload: token must be a string');
  }
  if (token.length > MAX_PAYLOAD_LENGTH) {
    throw new CTSError(`invalid payment payload: token exceeds ${MAX_PAYLOAD_LENGTH} characters`);
  }
  if (!/^cashu[B-Z]/.test(token)) {
    throw new CTSError('invalid payment payload: token must be a bare V4 (cashuB) or newer token');
  }
  return token;
}

/**
 * Runs a token decoder over a payload's token, reporting a failure as a payload error.
 */
function decodePayloadToken<T>(token: string, decode: (token: string) => T): T {
  try {
    return decode(token);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new CTSError(`invalid payment payload: ${reason}`, { cause: e });
  }
}

/**
 * Parses a NUT-18 payment payload's JSON in either form, leaving a token undecoded.
 *
 * @internal Use `PaymentRequest.getPayloadMetadata` or `Wallet.decodePaymentPayload`.
 */
export function readPaymentPayload(
  json: string,
): { id?: string; token: string } | (PaymentRequestPayload & { token?: undefined }) {
  let raw: unknown;
  try {
    raw = JSONInt.parse(json, undefined, { strict: true });
  } catch (e) {
    throw new CTSError('invalid payment payload: not valid JSON', { cause: e });
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new CTSError('invalid payment payload: expected a JSON object');
  }
  const { id, memo, unit, mint, proofs, token } = raw as Record<string, unknown>;
  // null reads as absent: some encoders (eg cdk) write an unset optional field as null.
  if (id != null && typeof id !== 'string') {
    throw new CTSError('invalid payment payload: id must be a string');
  }
  // NUT-18 picks the form by key, so a legacy key beside `token` is a mix even when null.
  const has = (key: string) => Object.prototype.hasOwnProperty.call(raw, key);
  if (has('token')) {
    if (['memo', 'unit', 'mint', 'proofs'].some(has)) {
      throw new CTSError('invalid payment payload: token cannot be combined with legacy fields');
    }
    return { ...(id != null && { id }), token: checkPayloadToken(token) };
  }
  return readPayloadLegacy({ mint, unit, memo, proofs }, id ?? undefined);
}

/**
 * Reads the legacy payload form's fields, for pre-v3 proofs.
 */
function readPayloadLegacy(
  { mint, unit, memo, proofs }: Record<'mint' | 'unit' | 'memo' | 'proofs', unknown>,
  id: string | undefined,
): PaymentRequestPayload & { token?: undefined } {
  if (typeof mint !== 'string' || !mint) {
    throw new CTSError('invalid payment payload: missing mint');
  }
  if (typeof unit !== 'string' || !unit) {
    throw new CTSError('invalid payment payload: missing unit');
  }
  if (memo != null && typeof memo !== 'string') {
    throw new CTSError('invalid payment payload: memo must be a string');
  }
  if (!Array.isArray(proofs)) {
    throw new CTSError('invalid payment payload: missing proofs');
  }
  checkPayloadProofCount(proofs.length);
  const normalized = proofs.map((p: unknown, i: number) => {
    if (
      typeof p !== 'object' ||
      p === null ||
      Array.isArray(p) ||
      typeof (p as Record<string, unknown>).id !== 'string' ||
      typeof (p as Record<string, unknown>).secret !== 'string' ||
      typeof (p as Record<string, unknown>).C !== 'string'
    ) {
      throw new CTSError(`invalid payment payload: malformed proof at index ${i}`);
    }
    // Short keyset ids are a token encoding (NUT-00); a legacy proof carries the full id.
    if (isShortKeysetId((p as Record<string, unknown>).id as string)) {
      throw new CTSError(`invalid payment payload: short keyset id at index ${i}`);
    }
    // NUT-18: v3 proofs travel only in the token form.
    if (isBlsProof(p as Pick<Proof, 'id'>)) {
      throw new CTSError(`invalid payment payload: v3 proof at index ${i} must be sent as a token`);
    }
    const amount = (p as Record<string, unknown>).amount;
    // Accept canonical decimal strings: plain JSON.stringify over Amount writes them.
    if (typeof amount !== 'number' && typeof amount !== 'bigint' && typeof amount !== 'string') {
      throw new CTSError(`invalid payment payload: malformed proof amount at index ${i}`);
    }
    // Same rule as the token decoders: an incomplete DLEQ does not travel.
    const { dleq, ...rest } = p as Omit<Proof, 'amount'>;
    return {
      ...dropNullProofFields(rest),
      amount: Amount.from(amount),
      ...(dleq?.r && dleq.s && dleq.e && { dleq }),
    };
  });
  return {
    ...(id !== undefined && { id }),
    ...(memo != null && { memo }),
    unit,
    mint,
    proofs: normalized,
  };
}

/**
 * True for a 16-hex short keyset id of a v2 or later keyset; v1 ids are 16 hex and full.
 */
function isShortKeysetId(id: string): boolean {
  return /^[0-9a-f]{16}$/i.test(id) && !id.startsWith('00');
}

/**
 * Reads a legacy payload's metadata from its already-checked proofs.
 */
function payloadMetadataLegacy({ mint, unit, memo, proofs }: PaymentRequestPayload): TokenMetadata {
  return {
    mint,
    unit,
    ...(memo !== undefined && { memo }),
    amount: sumProofs(proofs),
    proofAmounts: proofs.map((p) => p.amount),
  };
}

/**
 * Writes the legacy payload form, for payees that cannot read tokens. v3 proofs cannot use it.
 */
function encodePayloadLegacy(
  id: string | undefined,
  mint: string,
  unit: string,
  proofs: Proof[],
  memo: string | undefined,
): string {
  if (proofs.some(isBlsProof)) {
    throw new CTSError('v3 proofs must be sent in the token payload format');
  }
  const short = proofs.findIndex((p) => isShortKeysetId(p.id));
  if (short !== -1) {
    throw new CTSError(`invalid payment payload: short keyset id at index ${short}`);
  }
  const payload = {
    ...(id !== undefined && { id }),
    ...(memo !== undefined && { memo }),
    unit,
    mint,
    proofs,
  };
  // JSONInt writes proof amounts as numbers; plain JSON.stringify would quote them.
  return JSONInt.stringify(payload)!;
}

/**
 * Decodes a NUT-18 payment payload, reading a token with `decodeToken`.
 *
 * @internal Use `Wallet.decodePaymentPayload`, which resolves short keyset ids.
 */
export function decodePaymentPayload(
  json: string,
  decodeToken: (token: string) => Token,
): PaymentRequestPayload {
  const payload = readPaymentPayload(json);
  if (payload.token === undefined) return payload;
  const decoded = decodePayloadToken(payload.token, decodeToken);
  checkPayloadProofCount(decoded.proofs.length);
  return {
    ...(payload.id !== undefined && { id: payload.id }),
    ...decoded,
    // Same default as the token decoders, which already fill it.
    unit: decoded.unit ?? 'sat',
    token: payload.token,
  };
}

// NUT-02 keyset ID version bytes: v2 is the newest pre-v3 version.
const V2_KEYSET_VERSION = 1;
const V3_KEYSET_VERSION = 2;

// Copies so callers and requests never share mutable state.
const copyTags = (tags: string[][]): string[][] => tags.map((t) => [...t]);
const copyTransport = (t: PaymentRequestTransport): PaymentRequestTransport => ({
  ...t,
  ...(t.tags && { tags: copyTags(t.tags) }),
});
// An empty tag list is the same lock as none (NUT-10), so it is dropped rather than encoded.
const copyNut10 = ({ tags, ...rest }: NUT10Option): NUT10Option => ({
  ...rest,
  ...(tags?.length && { tags: copyTags(tags) }),
});
const copyNutroot = (n: NutrootRequestOption): NutrootRequestOption => ({
  ...n,
  ...(n.leaves && { leaves: [...n.leaves] }),
  ...(n.blindKeys && { blindKeys: [...n.blindKeys] }),
});

/**
 * Constructor options for {@link PaymentRequest}. Keys mirror the class properties; `amount` and
 * method `fee` values accept flexible input and are normalized on construction.
 */
export type PaymentRequestOptions = {
  id?: string;
  amount?: AmountLike;
  unit?: string;
  mints?: string[];
  description?: string;
  transport?: PaymentRequestTransport[];
  singleUse?: boolean;
  nut10?: NUT10Option;
  mintsPreferred?: boolean;
  supportedMethods?: Array<{ method: string; fee?: AmountLike }>;
  nutroot?: NutrootRequestOption;
  keysetVersion?: number;
};

export class PaymentRequest {
  public id?: string;
  public amount?: Amount;
  public unit?: string;
  public mints?: string[];
  public description?: string;
  public transport?: PaymentRequestTransport[];
  public singleUse?: boolean;
  public nut10?: NUT10Option;
  public mintsPreferred?: boolean;
  public supportedMethods?: SupportedMethod[];
  /**
   * @experimental NUT-18's nutroot option is not yet final; may change in a minor release.
   */
  public nutroot?: NutrootRequestOption;
  /**
   * The request's `kv` as written; read {@link PaymentRequest.maxKeysetVersion} for the value in
   * force.
   *
   * @experimental NUT-18's `kv` is not yet final; may change in a minor release.
   */
  public keysetVersion?: number;

  constructor(options: PaymentRequestOptions = {}) {
    // v4 took positional arguments; reading them as options would build an empty request.
    if (!isRecord(options) || arguments.length > 1) {
      throw new CTSError('PaymentRequest takes one options object (see the v5 migration guide)');
    }
    // Real requests list a handful of mints.
    if (options.mints && options.mints.length > MAX_MINT_INFO_LIST) {
      throw new CTSError(
        `invalid payment request: too many mints: ${options.mints.length}, maximum is ${MAX_MINT_INFO_LIST}`,
      );
    }
    this.id = options.id;
    this.nutroot = options.nutroot;
    this.keysetVersion = readKeysetVersion(options.keysetVersion);
    this.unit = options.unit;
    // An empty list means no list: a strict empty one would refuse every payment.
    this.mints = options.mints?.length ? options.mints : undefined;
    this.description = options.description;
    this.transport = options.transport;
    this.nut10 = options.nut10 && copyNut10(options.nut10);
    this.amount = options.amount !== undefined ? Amount.from(options.amount) : undefined;
    // An empty list restricts nothing, so it reads as absent (as cdk, Nutshell and creqB do).
    this.supportedMethods = options.supportedMethods?.length
      ? options.supportedMethods.map((m) => ({
          method: m.method,
          fee: m.fee !== undefined ? Amount.from(m.fee) : undefined,
        }))
      : undefined;
    this.singleUse = normalizePaymentRequestFlag(options.singleUse, 's');
    this.mintsPreferred = normalizePaymentRequestFlag(options.mintsPreferred, 'mp');
  }

  /**
   * The highest keyset ID version byte (NUT-02) the payee accepts proofs from: `2` is v3.
   *
   * @remarks
   * NUT-18: without `kv` it is `2` for a request that sets `nutroot` and `1` otherwise. At `2` or
   * higher the payee reads the token payload; below, only the legacy one.
   * @experimental NUT-18's `kv` is not yet final; may change in a minor release.
   */
  get maxKeysetVersion(): number {
    return this.keysetVersion ?? (this.nutroot ? V3_KEYSET_VERSION : V2_KEYSET_VERSION);
  }

  /**
   * Resolves the NUT-18 mint list strictness per spec.
   *
   * - `undefined` if no mint list is set (`mp` SHOULD be ignored)
   * - `true` if the list is strict (`mp` absent or `false`)
   * - `false` if the list is preferred/advisory (`mp === true`)
   */
  get isMintListStrict(): boolean | undefined {
    if (!this.mints?.length) {
      return undefined;
    }
    return this.mintsPreferred !== true;
  }

  /**
   * NUT-18: `u` MUST be set if `a` or `sm` is set: `mf` and the melt-method check are denominated
   * in the request unit. Enforced when encoding or pricing; parsing stays lenient so foreign
   * requests can still be inspected.
   */
  private assertUnitRule(): void {
    if (!this.unit && (this.amount !== undefined || this.supportedMethods?.length)) {
      throw new CTSError(
        'invalid payment request: unit (u) is required when an amount (a) or supported methods (sm) are set',
      );
    }
  }

  /**
   * The per-method fee (`mf`) the payer must add when paying from `mint`: `0` if `mint` is in the
   * mint list, otherwise the lowest fee among the `sm` methods that `meltMethods` says the mint
   * supports (NUT-18).
   *
   * Use this for amountless requests (where the payer chooses the amount): add the result to the
   * chosen amount. This prices only the fee that applies; it does NOT validate admissibility (e.g.
   * a strict mint list, or a mint supporting none of `sm`) — callers that must reject disallowed
   * mints/methods check that separately.
   *
   * @param mint - The mint URL the payer will send from.
   * @param meltMethods - The methods the mint can melt the request unit via (its NUT-05 melt
   *   methods, matched against `sm`); omit if unknown (prices as `0`).
   * @throws If the request sets `a` or `sm` without `u` (invalid per NUT-18; `mf` is denominated in
   *   the request unit).
   */
  feesFor(mint: string, meltMethods?: string[]): Amount {
    this.assertUnitRule();
    // Fees compensate the payee for melting out: payments from a listed mint carry none.
    if (!this.supportedMethods?.length || this.includesMint(mint)) {
      return Amount.zero();
    }
    const applicable = this.supportedMethods
      .filter((m) => meltMethods?.includes(m.method))
      .map((m) => m.fee ?? Amount.zero());
    if (!applicable.length) {
      return Amount.zero();
    }
    return applicable.reduce((min, fee) => Amount.min(min, fee));
  }

  /**
   * The total amount to send from `mint`: the requested amount plus
   * {@link PaymentRequest.feesFor | feesFor}.
   *
   * @param mint - The mint URL the payer will send from.
   * @param meltMethods - The methods the mint can melt the request unit via (its NUT-05 melt
   *   methods, matched against `sm`); omit if unknown.
   * @throws If the request has no amount (amountless requests have no base to add fees to; use
   *   {@link PaymentRequest.feesFor | feesFor} and add it to the amount the payer chooses), or no
   *   unit (invalid per NUT-18).
   */
  amountToSend(mint: string, meltMethods?: string[]): Amount {
    if (!this.amount) {
      throw new CTSError(
        'cannot compute amount to send: request has no amount; use feesFor() and add the payer-chosen amount',
      );
    }
    return this.amount.add(this.feesFor(mint, meltMethods));
  }

  /**
   * Whether `mintUrl` is in the request's mint list, compared after URL normalization.
   *
   * @remarks
   * Foreign requests may carry non-normalized or unparsable entries; those fall back to a raw
   * string comparison. `false` when the request has no mint list.
   */
  includesMint(mintUrl: string): boolean {
    const norm = (u: string) => {
      try {
        return normalizeMintUrl(u);
      } catch {
        return u;
      }
    };
    const target = norm(mintUrl);
    return this.mints?.some((m) => norm(m) === target) ?? false;
  }

  /**
   * Serializes the default NUT-18 payment payload for this request.
   *
   * @remarks
   * The form follows the request's {@link PaymentRequest.maxKeysetVersion | keyset version}: the
   * token form (`{ id, token }`, a V4 token) at `2` or higher, the legacy proofs form below, which
   * is all such a payee reads. `format` overrides it. Proofs must come from `mint` and net the
   * request after fees: `wallet.ops.sendToRequest` produces both.
   * @param mint - The mint the proofs are from.
   * @param proofs - The proofs to send (eg the `send` half of a send flow).
   * @param opts.memo - Optional memo for the payee.
   * @param opts.unit - Unit when the request has none (default 'sat').
   * @param opts.format - `'token'` or `'legacy'`, overriding the default.
   * @throws If the request has a strict mint list and `mint` is not in it, `proofs` is empty or
   *   over the cap, a proof's keyset version is above the request's, or the legacy form is used
   *   with v3 proofs or short keyset ids.
   */
  encodePayload(
    mint: string,
    proofs: Proof[],
    opts?: { memo?: string; unit?: string; format?: 'token' | 'legacy' },
  ): string {
    if (opts?.format !== undefined && opts.format !== 'token' && opts.format !== 'legacy') {
      throw new CTSError(`unknown payment payload format: ${String(opts.format)}`);
    }
    if (this.isMintListStrict && !this.includesMint(mint)) {
      throw new CTSError("mint is not in the request's strict mint list");
    }
    checkPayloadProofCount(proofs.length);
    // NUT-18: a payer MUST NOT send proofs from a keyset above `kv`.
    const max = this.maxKeysetVersion;
    const over = proofs.findIndex((p) => keysetVersionOf(p.id) > max);
    if (over !== -1) {
      throw new CTSError(
        `proof at index ${over} is from a newer keyset version than the payee accepts (${max})`,
      );
    }
    // NUT-18: below keyset version 2 the payee reads only the legacy payload.
    const format = opts?.format ?? (max >= V3_KEYSET_VERSION ? 'token' : 'legacy');
    const unit = this.unit ?? opts?.unit ?? 'sat';
    if (format === 'legacy') {
      return encodePayloadLegacy(this.id, mint, unit, proofs, opts?.memo);
    }
    const token = getEncodedToken({ mint, unit, proofs, memo: opts?.memo });
    return JSON.stringify({ ...(this.id !== undefined && { id: this.id }), token });
  }

  /**
   * Reads a NUT-18 payment payload's id, mint, unit, memo and amounts, without keysets.
   *
   * @remarks
   * The pre-check: pick the wallet for `mint` and `unit`, then get the proofs from
   * {@link Wallet.decodePaymentPayload}. Caps proof count and token length but not the raw text: cap
   * that at the transport (POST body, DM).
   * @param json - Raw payload text (POST body or Nostr DM content).
   * @throws {@link CTSError} If the text is not valid JSON, not payload-shaped, or mixes the forms.
   */
  static getPayloadMetadata(json: string): TokenMetadata & { id?: string } {
    const payload = readPaymentPayload(json);
    const id = payload.id !== undefined ? { id: payload.id } : {};
    if (payload.token === undefined) {
      return { ...id, ...payloadMetadataLegacy(payload) };
    }
    const meta = decodePayloadToken(payload.token, getTokenMetadata);
    checkPayloadProofCount(meta.proofAmounts.length);
    return { ...id, ...meta };
  }

  toRawRequest() {
    this.assertUnitRule();
    const rawRequest: RawPaymentRequest = {};
    if (this.transport) {
      rawRequest.t = this.transport.map((t: PaymentRequestTransport) => ({
        t: t.type,
        a: t.target,
        ...(t.tags !== undefined && { g: copyTags(t.tags) }),
      }));
    }
    if (this.id) {
      rawRequest.i = this.id;
    }
    if (this.amount) {
      rawRequest.a = this.amount.toBigInt();
    }
    if (this.unit) {
      rawRequest.u = this.unit;
    }
    if (this.mints?.length) {
      rawRequest.m = [...this.mints];
    }
    if (this.mintsPreferred !== undefined) {
      rawRequest.mp = this.mintsPreferred;
    }
    if (this.supportedMethods && this.supportedMethods.length > 0) {
      rawRequest.sm = this.supportedMethods.map((m) =>
        m.fee !== undefined ? { mn: m.method, mf: m.fee.toBigInt() } : { mn: m.method },
      );
    }
    if (this.description) {
      rawRequest.d = this.description;
    }
    if (this.singleUse !== undefined) {
      rawRequest.s = this.singleUse;
    }
    if (this.nut10) {
      rawRequest.nut10 = {
        k: this.nut10.kind,
        d: this.nut10.data,
        ...(this.nut10.tags?.length && { t: copyTags(this.nut10.tags) }),
      };
    }
    if (this.keysetVersion !== undefined) {
      rawRequest.kv = this.keysetVersion;
    }
    if (this.nutroot) {
      rawRequest.nutroot = {
        k: this.nutroot.receiverKey,
        ...(this.nutroot.leaves?.length && { l: [...this.nutroot.leaves] }),
        ...(this.nutroot.blindKeys?.length && { b: [...this.nutroot.blindKeys] }),
      };
    }
    return rawRequest;
  }

  toEncodedRequest(): string {
    const rawRequest: RawPaymentRequest = this.toRawRequest();
    const data = encodeCBOR(rawRequest);
    const encodedData = encodeUint8ToBase64UrlPadded(data);
    return 'creq' + 'A' + encodedData;
  }

  /**
   * Encodes the payment request to creqA format (CBOR).
   *
   * @returns A base64url encoded payment request string with 'creqA' prefix.
   */
  toEncodedCreqA(): string {
    return this.toEncodedRequest();
  }

  /**
   * Encodes the payment request to creqB format (TLV + bech32m).
   *
   * @returns A bech32m encoded payment request string with 'CREQB' prefix.
   * @experimental
   */
  toEncodedCreqB(): string {
    this.assertUnitRule();
    const tlvRequest: DecodedTLVPaymentRequest = {
      id: this.id,
      amount: this.amount !== undefined ? this.amount.toBigInt() : undefined,
      unit: this.unit,
      singleUse: this.singleUse,
      mints: this.mints,
      mintsPreferred: this.mintsPreferred,
      supportedMethods: this.supportedMethods?.map((m) => ({
        method: m.method,
        fee: m.fee !== undefined ? m.fee.toBigInt() : undefined,
      })),
      description: this.description,
      transports: this.transport,
      nut10: this.nut10
        ? {
            kind: this.nut10.kind,
            data: this.nut10.data,
            tags: this.nut10.tags,
          }
        : undefined,
      nutroot: this.nutroot,
      keysetVersion: this.keysetVersion,
    };

    const tlvBytes = encodeTLV(tlvRequest);
    return encodeBech32m('creqb', tlvBytes).toUpperCase();
  }

  getTransport(type: PaymentRequestTransportType) {
    return this.transport?.find((t: PaymentRequestTransport) => t.type === type);
  }

  /**
   * A fresh {@link PaymentRequestBuilder}.
   */
  static builder(): PaymentRequestBuilder {
    return new PaymentRequestBuilder();
  }

  /**
   * Converts this request's `nut10` locking option into a wire {@link P2PKOptions}; decode with
   * `p2pkToLockOptions()` for `.asLocked()`, so a payer locks proofs to exactly the requested
   * condition.
   *
   * @remarks
   * Supports `P2PK` (NUT-11) and `HTLC` (NUT-14) only; returns `undefined` for no `nut10` or an
   * unbuildable kind.
   * @throws If the option is missing its `data` field, carries malformed NUT-10 tags, or holds a
   *   non-compliant pubkey (x-only or off-curve). Paying this request creates new outputs under the
   *   lock, so invalid lock semantics must not be silently dropped or repaired.
   */
  toP2PKOptions(): P2PKOptions | undefined {
    return nut10ToP2PKOptions(this.nut10);
  }

  /**
   * Converts this request's `nutroot` option into the arguments for a receiver-keyed nutroot send
   * (NUT-28), so a payer can derive outputs to the payee's static key under the tree they asked
   * for, honouring their blind-me tags.
   *
   * @remarks
   * `undefined` when the request carries no nutroot option. Leaves must round-trip byte for byte: a
   * payer that cannot reproduce the payee's exact leaf bytes would build a different tree, hence a
   * different secret, so it refuses rather than paying to something the payee did not ask for.
   * @throws If the receiver key is not a valid point, or a requested leaf is unparsable or would
   *   not re-serialize to the bytes the payee sent.
   * @experimental NUT-18's nutroot option is not yet final; may change in a minor release.
   */
  toNutrootOptions(): NutrootOptions | undefined {
    const nutroot = this.nutroot;
    if (!nutroot) return undefined;
    if (!nutroot.receiverKey) {
      throw new CTSError('nutroot option is missing its receiver key');
    }
    const receiverKey = normalizeSecpPubkey(nutroot.receiverKey);
    // NUT-10: the payer offsets the NUMS base per output, so uniqueness no longer depends on
    // the tree and the requested leaves are reproduced unchanged. Leaves are still required:
    // nothing else could spend a proof with no key path.
    if (receiverKey === NUTROOT_NUMS_KEY && !nutroot.leaves?.length) {
      throw new CTSError('malformed request: a NUMS receiver key requires leaves');
    }
    if (!nutroot.leaves?.length) {
      if (nutroot.blindKeys?.length) {
        throw new CTSError('malformed request: blind-me keys require a tree');
      }
      return { receiverKey };
    }
    if (nutroot.leaves.length > NUTROOT_MAX_TREE_LEAVES) {
      throw new CTSError(`nutroot tree exceeds ${NUTROOT_MAX_TREE_LEAVES} leaves`);
    }
    const leaves = nutroot.leaves.map((hex, i) => {
      const bytes = hexToBytes(hex);
      const leaf = parseNutrootLeaf(bytes);
      /* v8 ignore next 3 -- backstop: parseNutrootLeaf admits only canonical bytes today */
      if (!equalBytes(serializeNutrootLeaf(leaf), bytes)) {
        throw new CTSError(`requested leaf ${i} does not round-trip: cannot reproduce its bytes`);
      }
      return leaf;
    });
    // Every blind-me key must be a leaf key, so the tree's own key count (at most
    // NUTROOT_MAX_SLOTS) bounds the list before any EC decompression.
    const treeKeys = new Set(leaves.filter(isNutrootConditionLeaf).flatMap((leaf) => leaf.keys));
    // NUT-18: a payer MUST refuse a NUMS request without a spendable leaf.
    if (receiverKey === NUTROOT_NUMS_KEY && treeKeys.size === 0) {
      throw new CTSError('malformed request: a NUMS receiver key requires a spendable leaf');
    }
    const requestedBlindKeys = nutroot.blindKeys ?? [];
    if (requestedBlindKeys.length > treeKeys.size) {
      throw new CTSError(`Too many blind-me keys: ${requestedBlindKeys.length}`);
    }
    const blindKeys = requestedBlindKeys.map((key) => normalizeSecpPubkey(key));
    for (const key of blindKeys) {
      if (!treeKeys.has(key)) {
        throw new CTSError(`blind-me key is not in the requested tree: ${key}`);
      }
    }
    return {
      receiverKey,
      leaves,
      ...(blindKeys.length && { blindKeys }),
    };
  }

  /**
   * Creates a PaymentRequest from a raw payment request. Supports both creqA and creqB versions.
   *
   * @param rawPaymentRequest - The raw payment request string to create a PaymentRequest from.
   * @returns A PaymentRequest object.
   * @throws An error if the raw payment request is not supported.
   */
  static fromRawRequest(rawPaymentRequest: RawPaymentRequest): PaymentRequest {
    // Decoded CBOR is untyped, so each field is checked against its NUT-18 type.
    const raw: unknown = rawPaymentRequest;
    if (!isRecord(raw)) throw new CTSError('invalid payment request: request must be a map');
    const t = raw.t ?? undefined;
    if (t !== undefined && !Array.isArray(t)) {
      throw new CTSError('invalid payment request: t must be a list');
    }
    const transports = t?.map((entry: unknown) => {
      if (!isRecord(entry)) throw new CTSError('invalid payment request: transport must be a map');
      return {
        type: readRequiredText(entry.t, 'transport type') as PaymentRequestTransportType,
        target: readRequiredText(entry.a, 'transport target'),
        tags: readTags(entry.g, 'transport tags'),
      };
    });
    const rawNut10 = readRecord(raw.nut10, 'nut10');
    const nut10 = rawNut10
      ? {
          kind: readRequiredText(rawNut10.k, 'nut10 kind'),
          data: readRequiredText(rawNut10.d, 'nut10 data'),
          tags: readTags(rawNut10.t, 'nut10 tags'),
        }
      : undefined;
    const supportedMethods = readSupportedMethods(raw.sm);
    const rawNutroot = readRecord(raw.nutroot, 'nutroot');
    const nutroot = rawNutroot
      ? {
          receiverKey: readRequiredText(rawNutroot.k, 'nutroot key'),
          leaves: readTexts(rawNutroot.l, 'nutroot leaves'),
          blindKeys: readTexts(rawNutroot.b, 'nutroot blind keys'),
        }
      : undefined;
    return new PaymentRequest({
      nutroot,
      transport: transports,
      id: readText(raw.i, 'i'),
      amount: (raw.a ?? undefined) as AmountLike | undefined,
      unit: readText(raw.u, 'u'),
      mints: readTexts(raw.m, 'm'),
      description: readText(raw.d, 'd'),
      singleUse: raw.s as boolean | undefined,
      nut10,
      mintsPreferred: raw.mp as boolean | undefined,
      supportedMethods,
      keysetVersion: readKeysetVersion(raw.kv),
    });
  }

  static fromEncodedRequest(encodedRequest: string): PaymentRequest {
    if (typeof encodedRequest !== 'string') {
      throw new CTSError('Payment request must be a string');
    }
    const lowerRequest = encodedRequest.toLowerCase();

    // Version B: bech32m + TLV encoding (creqb...)
    if (lowerRequest.startsWith('creqb')) {
      // The HRP must be exactly `creqb` (NUT-26); a longer HRP shares the prefix but is not it.
      const { hrp, data } = decodeBech32m(lowerRequest);
      if (hrp !== 'creqb') {
        throw new CTSError('unsupported pr: invalid prefix');
      }
      const decoded = decodeTLV(data);
      const nut10 = decoded.nut10
        ? {
            kind: decoded.nut10.kind,
            data: decoded.nut10.data,
            tags: decoded.nut10.tags,
          }
        : undefined;
      return new PaymentRequest({
        transport: decoded.transports,
        id: decoded.id,
        amount: decoded.amount,
        unit: decoded.unit,
        mints: decoded.mints,
        description: decoded.description,
        singleUse: decoded.singleUse,
        nut10,
        mintsPreferred: decoded.mintsPreferred,
        supportedMethods: decoded.supportedMethods,
        nutroot: decoded.nutroot,
        keysetVersion: decoded.keysetVersion,
      });
    }

    // Version A: CBOR encoding (creqA...). The prefix check is case-insensitive (NUT-26);
    // the base64 payload keeps its case.
    if (!lowerRequest.startsWith('creq')) {
      throw new CTSError('unsupported pr: invalid prefix');
    }
    const version = lowerRequest[4];
    if (version !== 'a') {
      throw new CTSError('unsupported pr version');
    }
    const encodedData = encodedRequest.slice(5);
    // NUT-18 mandates base64url, but requests this library emitted before it encoded that way
    // are standard base64 and still in circulation. CDK falls back the same way, and only here.
    let data: Uint8Array;
    try {
      data = decodeBase64UrlToUint8(encodedData);
    } catch (urlSafeError) {
      try {
        data = decodeBase64ToUint8Legacy(encodedData);
      } catch {
        throw urlSafeError;
      }
    }
    const decoded = decodeCBOR(data) as RawPaymentRequest;
    return this.fromRawRequest(decoded);
  }
}

/**
 * Fluent builder for authoring a {@link PaymentRequest} (NUT-18).
 *
 * @remarks
 * Setters collect state in any order and never throw on cross-field state; `build()` is the single
 * validation point. The {@link PaymentRequest} class itself stays lenient because it is also the
 * decode type for foreign requests.
 */
export class PaymentRequestBuilder {
  private _id?: string;
  private _amount?: AmountLike;
  private _unit?: string;
  private _description?: string;
  private _mints: string[] = [];
  private _mintsPreferred?: boolean;
  private _singleUse?: boolean;
  private _transports: PaymentRequestTransport[] = [];
  private _nut10?: NUT10Option;
  private _nutroot?: NutrootRequestOption;
  private _keysetVersion?: number;
  private _methods: Array<{ method: string; fee?: AmountLike }> = [];

  /**
   * Sets the optional payment ID reference.
   */
  id(id: string): this {
    this._id = id;
    return this;
  }

  /**
   * Sets the requested amount and its unit together (NUT-18: `u` MUST be set when `a` is set).
   *
   * @throws If the unit is empty.
   */
  amount(amount: AmountLike, unit: string): this {
    if (!unit) {
      throw new CTSError('amount requires a unit (NUT-18: `u` MUST be set when `a` is set)');
    }
    this._amount = amount;
    this._unit = unit;
    return this;
  }

  /**
   * Sets the unit for an amountless request. The last write here or via `amount()` wins.
   *
   * @throws If the unit is empty.
   */
  unit(unit: string): this {
    if (!unit) {
      throw new CTSError('unit must be a non-empty string');
    }
    this._unit = unit;
    return this;
  }

  /**
   * A human readable description for the payment request.
   */
  description(description: string): this {
    this._description = description;
    return this;
  }

  /**
   * Appends to the mint list; URLs are normalized (as `Mint` does) and deduplicated, first-seen
   * order preserved.
   *
   * @throws If a URL is not a valid mint URL.
   */
  addMint(mint: string | string[]): this {
    const arr = Array.isArray(mint) ? mint : [mint];
    for (const m of arr) {
      const normalized = normalizeMintUrl(m);
      if (!this._mints.includes(normalized)) this._mints.push(normalized);
    }
    return this;
  }

  /**
   * Marks the mint list advisory (`mp`) rather than strict; requires mints at `build()`.
   */
  mintsPreferred(preferred = true): this {
    this._mintsPreferred = preferred;
    return this;
  }

  singleUse(single = true): this {
    this._singleUse = single;
    return this;
  }

  /**
   * Appends a transport; order is preference order (NUT-18).
   */
  addTransport(transport: PaymentRequestTransport): this {
    this._transports.push(copyTransport(transport));
    return this;
  }

  /**
   * Appends a nostr transport for the given NIPs (default NIP-17 direct messages).
   *
   * @throws If the target is not an nprofile, or `nips` is empty (the `n` tag MUST carry at least
   *   one value).
   */
  addNostrTransport(nprofile: string, nips: string[] = ['17']): this {
    if (!nprofile.startsWith('nprofile1')) {
      throw new CTSError('nostr transport target must be an nprofile');
    }
    if (nips.length === 0) {
      throw new CTSError('nostr transport requires at least one NIP (`n` tag value)');
    }
    return this.addTransport({
      type: PaymentRequestTransportType.NOSTR,
      target: nprofile,
      tags: [['n', ...nips.map(String)]],
    });
  }

  /**
   * Appends an HTTP POST transport; the payer POSTs the payment payload to `url`.
   */
  addHttpPostTransport(url: string): this {
    return this.addTransport({ type: PaymentRequestTransportType.POST, target: url });
  }

  /**
   * Appends a NUT-05 melting method the payee accepts (`sm`), with an optional per-method fee.
   *
   * @throws If the method name is empty.
   */
  addSupportedMethod(method: string, fee?: AmountLike): this {
    if (!method) {
      throw new CTSError('supported method name must be a non-empty string');
    }
    this._methods.push({ method, fee });
    return this;
  }

  /**
   * Sets the request's lock, replacing any set earlier.
   *
   * @remarks
   * Writes both options: `nutroot` (v3 keysets) and `nut10` (pre-v3). `only: 'nutroot'` writes
   * `nutroot` alone, `only: 'p2pk'` writes `nut10` alone. Wire `P2PKOptions` write `nut10` alone.
   * The `nutroot` option is experimental (see {@link PaymentRequestBuilder.nutroot}).
   * @throws If an option cannot express the lock.
   */
  lock(lock: CashuLockOptions | LockBuilder | P2PKOptions, opts?: { only?: LockFamily }): this {
    if (opts !== undefined && (opts === null || typeof opts !== 'object')) {
      throw new CTSError('lock: options must be an object');
    }
    const only = opts?.only;
    if (only !== undefined && only !== 'nutroot' && only !== 'p2pk') {
      throw new CTSError("lock: only must be 'nutroot' or 'p2pk'");
    }
    const semantic = asLockOptions(lock);
    if (!semantic) {
      if (only === 'nutroot') {
        throw new CTSError("lock: P2PKOptions are a nut10 lock, so only: 'nutroot' does not apply");
      }
      this._nut10 = p2pkOptionsToPRNut10(lock as P2PKOptions);
      this._nutroot = undefined;
      return this;
    }
    const wantsNutroot = only !== 'p2pk';
    const wantsNut10 = only !== 'nutroot';
    // Encode before writing, so a refused lock leaves the builder as it was.
    let nutroot: NutrootRequestOption | undefined;
    let nut10: NUT10Option | undefined;
    if (wantsNutroot) {
      try {
        nutroot = checkedNutrootRequest(encodeNutrootRequest(semantic));
      } catch (e) {
        throw lockMisfit('nutroot', e);
      }
    }
    if (wantsNut10) {
      try {
        nut10 = p2pkOptionsToPRNut10(lockToP2PKOptions(semantic));
      } catch (e) {
        throw lockMisfit('nut10', e);
      }
    }
    this._nutroot = nutroot;
    this._nut10 = nut10;
    return this;
  }

  /**
   * Sets the `nut10` option by hand, for kinds `lock()` cannot express. Leaves `nutroot` as it is.
   */
  nut10(option: NUT10Option): this {
    this._nut10 = copyNut10(option);
    return this;
  }

  /**
   * Sets the `nutroot` option by hand: v3 outputs derived to `receiverKey`, optionally under a
   * tree. Leaves `nut10` as it is.
   *
   * @remarks
   * NUT-28: the receiver key is blinded at slot 0 by the payer, so one request can be reused
   * without linking payments. The payer assigns slots in transmitted leaf order; the receiver
   * derives every occupied slot and matches keys by value. `blindKeys` names the leaf keys to
   * blind.
   * @throws If the receiver key is not a valid point, a leaf is unparsable, or a blind-me key is
   *   not one of the leaves' keys.
   * @experimental NUT-18's nutroot option is not yet final; may change in a minor release.
   */
  nutroot(lock: NutrootRequestOption | CashuLockOptions | LockBuilder): this {
    const semantic = asLockOptions(lock);
    const option: NutrootRequestOption = semantic
      ? encodeNutrootRequest(semantic)
      : (lock as NutrootRequestOption);
    this._nutroot = checkedNutrootRequest(option);
    return this;
  }

  /**
   * Sets `kv`, the highest keyset ID version byte the payee accepts proofs from (default `2`, v3).
   *
   * @remarks
   * The default suits a cashu-ts payee, which reads v3 proofs and the token payload. Lower it for a
   * payee that does not, eg `1` when another system settles the payment.
   * @throws If the version is not an integer from 0 to 255.
   * @experimental NUT-18's `kv` is not yet final; may change in a minor release.
   */
  keysetVersion(version: number): this {
    const kv = readKeysetVersion(version);
    if (kv === undefined) {
      throw new CTSError('invalid payment request: kv must be an integer from 0 to 255');
    }
    this._keysetVersion = kv;
    return this;
  }

  /**
   * Validates cross-field state and constructs the {@link PaymentRequest}.
   *
   * @throws If `mintsPreferred` is set without mints (NUT-18 ignores `mp` without `m`), a supported
   *   method is listed twice, or supported methods are set without a unit (NUT-18: `u` MUST be set
   *   when `sm` is set).
   */
  build(): PaymentRequest {
    if (this._mintsPreferred !== undefined && this._mints.length === 0) {
      throw new CTSError('mintsPreferred (mp) requires a mint list; add mints or drop the flag');
    }
    if (this._methods.length > 0 && !this._unit) {
      throw new CTSError(
        'supported methods (sm) require a unit; set it via amount(value, unit) or unit()',
      );
    }
    const seen = new Set<string>();
    for (const m of this._methods) {
      if (seen.has(m.method)) {
        throw new CTSError(`duplicate supported method "${m.method}"`);
      }
      seen.add(m.method);
    }
    // Copy the collected arrays so reusing the builder cannot mutate the built request.
    return new PaymentRequest({
      id: this._id,
      amount: this._amount,
      unit: this._unit,
      mints: this._mints.length ? [...this._mints] : undefined,
      description: this._description,
      transport: this._transports.length ? this._transports.map(copyTransport) : undefined,
      singleUse: this._singleUse,
      nut10: this._nut10 && copyNut10(this._nut10),
      mintsPreferred: this._mintsPreferred,
      supportedMethods: this._methods.length ? this._methods : undefined,
      nutroot: this._nutroot && copyNutroot(this._nutroot),
      // A nutroot option already says v3 (NUT-18), so the default is written only without one.
      keysetVersion: this._keysetVersion ?? (this._nutroot ? undefined : V3_KEYSET_VERSION),
    });
  }
}

/**
 * Reads semantic lock input; undefined for a wire shape (`P2PKOptions` carries `kind`, a
 * `NutrootRequestOption` carries `receiverKey`).
 */
function asLockOptions(
  lock: CashuLockOptions | LockBuilder | P2PKOptions | NutrootRequestOption,
): CashuLockOptions | undefined {
  if (typeof (lock as LockBuilder).toOptions === 'function') {
    return (lock as LockBuilder).toOptions();
  }
  if ('kind' in lock || 'receiverKey' in lock) return undefined;
  return lock as CashuLockOptions;
}

/**
 * A nutroot request option, normalized, or a throw for one no payer could honor.
 */
function checkedNutrootRequest(option: NutrootRequestOption): NutrootRequestOption {
  const nutroot: NutrootRequestOption = {
    receiverKey: normalizeSecpPubkey(option.receiverKey),
    ...(option.leaves?.length && { leaves: [...option.leaves] }),
    // A set: the reader bounds this list by the tree's distinct keys.
    ...(option.blindKeys?.length && {
      blindKeys: [...new Set(option.blindKeys.map((k) => normalizeSecpPubkey(k)))],
    }),
  };
  if ((nutroot.leaves?.length ?? 0) > NUTROOT_MAX_TREE_LEAVES) {
    throw new CTSError(`nutroot tree exceeds ${NUTROOT_MAX_TREE_LEAVES} leaves`);
  }
  // Validate here rather than at build(): a request nobody can pay is worth catching at the
  // point the payee wrote it, not at the payer.
  const treeKeys = new Set(
    (nutroot.leaves ?? [])
      .map((hex) => parseNutrootLeaf(hexToBytes(hex)))
      .filter(isNutrootConditionLeaf)
      .flatMap((leaf) => leaf.keys),
  );
  for (const key of nutroot.blindKeys ?? []) {
    if (!treeKeys.has(key)) {
      throw new CTSError(`blind-me key is not in the requested tree: ${key}`);
    }
  }
  // NUT-18: with a NUMS key, `l` MUST hold at least one spendable leaf.
  if (nutroot.receiverKey === NUTROOT_NUMS_KEY && treeKeys.size === 0) {
    throw new CTSError('A NUMS receiver key requires a spendable leaf');
  }
  return nutroot;
}

/**
 * The error for a lock that a request option cannot express.
 */
function lockMisfit(option: 'nutroot' | 'nut10', cause: unknown): CTSError {
  const reason = (cause as Error).message;
  return new CTSError(`lock does not fit a ${option} request: ${reason}`, { cause });
}

/**
 * Encodes semantic lock options as a wire nutroot request.
 */
function encodeNutrootRequest(lock: CashuLockOptions): NutrootRequestOption {
  const { receiverKey, leaves, blindKeys } = lockToNutrootOptions(lock);
  return {
    receiverKey,
    ...(leaves?.length && { leaves: leaves.map((leaf) => serializeNutrootLeafHex(leaf)) }),
    ...(blindKeys?.length && { blindKeys }),
  };
}

/**
 * A NUT-10 locking option as wire {@link P2PKOptions}, canonicalising kind, data and tags.
 *
 * @remarks
 * Shared by the payer (build the lock) and the payee (check a proof carries it). Supports `P2PK`
 * (NUT-11) and `HTLC` (NUT-14) only; returns `undefined` for no option or an unbuildable kind.
 * @throws If the option is missing `data`, carries malformed tags, or holds a non-compliant pubkey.
 */
export function nut10ToP2PKOptions(nut10: NUT10Option | undefined): P2PKOptions | undefined {
  const isHTLC = nut10?.kind === 'HTLC';
  if (!nut10 || (nut10.kind !== 'P2PK' && !isHTLC)) {
    return undefined;
  }
  if (!nut10.data) {
    throw new CTSError(`NUT-10 ${nut10.kind} option is missing its data field`);
  }

  // Use parseP2PKSecret (the parser the verifier uses): it rejects malformed
  // tags, duplicate tag keys and bad sigflags — all of which NUT-11 says make a
  // proof unspendable — so a bad lock fails loudly instead of silently first-winning.
  const secret = parseP2PKSecret([
    nut10.kind,
    { nonce: '', data: nut10.data, tags: nut10.tags ?? [] },
  ]);
  // Bound EC decompression before mapping over the request's keys; the exact NUT-28 slot
  // rule is enforced by the builder.
  const pubkeys = getTag(secret, 'pubkeys') ?? [];
  if (pubkeys.length > MAX_P2PK_PUBKEYS) {
    throw new CTSError(`Too many pubkeys: ${pubkeys.length}`);
  }
  const refundKeys = getTag(secret, 'refund') ?? [];
  if (refundKeys.length > MAX_P2PK_PUBKEYS) {
    throw new CTSError(`Too many refund pubkeys: ${refundKeys.length}`);
  }
  // `data` is the NUT-10 data slot (hashlock for HTLC, primary pubkey for P2PK);
  // the `pubkeys` tag carries the optional additional / receiver keys for either kind.
  const taggedPubkeys = pubkeys.map(normalizeSecpPubkey);
  const options: P2PKOptions = {
    kind: isHTLC ? 'HTLC' : 'P2PK',
    data: isHTLC ? nut10.data : normalizeSecpPubkey(nut10.data),
    ...(taggedPubkeys.length ? { pubkeys: taggedPubkeys } : {}),
  };

  // Optional fields pass straight through: the accessors return undefined when absent
  // and throw when malformed, and the builder ignores undefined options.
  options.locktime = getTagInt(secret, 'locktime');
  options.refundKeys = refundKeys.length ? refundKeys.map(normalizeSecpPubkey) : undefined;
  options.requiredSignatures = getTagInt(secret, 'n_sigs');
  options.requiredRefundSignatures = getTagInt(secret, 'n_sigs_refund');
  if (getTagScalar(secret, 'sigflag') === 'SIG_ALL') {
    options.sigFlag = 'SIG_ALL';
  }

  // Forward any non-standard tags verbatim.
  const additionalTags = (nut10.tags ?? []).filter(
    (t) => t.length > 0 && !isP2PKKnownTagKey(t[0]),
  ) as P2PKTag[];
  if (additionalTags.length > 0) {
    options.additionalTags = additionalTags;
  }

  return options;
}
