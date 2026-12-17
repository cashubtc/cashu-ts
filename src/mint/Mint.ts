/**
 * Cashu Mint Class.
 *
 * @remarks
 * You should ordinarily not need to instantiate a Mint, as it will be auto-instantiated by the
 * Wallet class when you pass in the mint url.
 */
import type { AuthProvider } from '../auth/AuthProvider';
import { type Logger, NULL_LOGGER, failIf } from '../logger';
import { Amount, type AmountLike } from '../model/Amount';
import { CTSError } from '../model/Errors';
import { MintInfo } from '../model/MintInfo';
import {
  type MintQuoteBaseResponse,
  type MintQuotesByPubkeyRequest,
  type MintQuotesByPubkeyResponse,
  type MintQuoteGenericResponse,
  type MintQuoteBolt11Response,
  type MintQuoteBolt12Response,
  type MeltQuoteBaseResponse,
  type MeltQuoteGenericResponse,
  type MeltQuoteBolt11Response,
  type MeltQuoteBolt12Response,
  MeltQuoteState,
  MintQuoteState,
  type MintResponse,
  type GetInfoResponse,
  type MeltRequest,
  type CheckStateResponse,
  type MeltQuoteBolt11Request,
  type MeltQuoteBolt12Request,
  type MintRequest,
  type MintQuoteBolt11Request,
  type MintQuoteBolt12Request,
  type MintQuoteOnchainRequest,
  type MintQuoteOnchainResponse,
  type MeltQuoteOnchainRequest,
  type MeltQuoteOnchainResponse,
  type Proof,
  type SwapRequest,
  type SerializedBlindedMessage,
  type SerializedBlindedSignature,
} from '../model/types';
import type { GetKeysResponse, GetKeysetsResponse } from '../model/types/keyset';
import { type BatchMintRequest } from '../model/types/NUT29';
import request, {
  WSConnection,
  setRequestLogger,
  type RequestFn,
  type RequestFetch,
  type RequestOptions,
  type ResponseMeta,
} from '../transport';
import {
  deriveMintQuoteAccounting,
  isObj,
  isRecord,
  isValidHex,
  joinUrls,
  JSONInt,
  MAX_KEYSET_LIST,
  MAX_MINT_INFO_LIST,
  normalizeMeltPreimage,
  normalizeMintKeys,
  normalizeMintKeyset,
  normalizeMintUrl,
  normalizeSafeIntegerMetadata,
  nullIfUndefined,
} from '../utils';

import type {
  PostRestoreResponse,
  SwapResponse,
  CheckStatePayload,
  PostRestorePayload,
} from './types';

/**
 * Names the shape of a refused response for logs, without handing the value itself to a
 * consumer-supplied logger that would enumerate it.
 */
function describeShape(value: unknown): string {
  return Array.isArray(value) ? 'array' : typeof value;
}

/**
 * Shortens a quote id for logs.
 *
 * @remarks
 * Hides short ids whole, since their ends would be most of the id. Takes `unknown` because a
 * consumer `normalize` hook can drop the id, and a melt must not throw once inputs are spent.
 */
function maskQuoteId(id: unknown): string {
  if (typeof id !== 'string' || id.length < 16) return '(hidden)';
  return `${id.slice(0, 4)}...${id.slice(-4)}`;
}

/**
 * Per-call options for a mint request: a `customRequest` override, a `signal` that aborts the
 * request (rejects with `CallerAbortError`), and a `requestTimeout` per attempt in milliseconds,
 * overriding any global value.
 */
export type MintCallOptions = {
  customRequest?: RequestFn;
  signal?: AbortSignal;
  requestTimeout?: number;
};

/**
 * True when a melt quote names the payment target that was asked for (NUT-05 echoes `request`).
 *
 * @remarks
 * A missing or empty `request` means the mint echoed nothing to compare. Bech32 targets (bolt11,
 * bolt12, segwit addresses) are single-case, so a single-case pair compares without case; anything
 * else, eg a base58 address or a custom method's target, must match exactly.
 */
function answersRequest(returned: unknown, requested: string): boolean {
  if (typeof returned !== 'string' || returned === '') return true;
  if (returned === requested) return true;
  const singleCase = (v: string) => v === v.toLowerCase() || v === v.toUpperCase();
  return (
    singleCase(returned) &&
    singleCase(requested) &&
    returned.toLowerCase() === requested.toLowerCase()
  );
}

/**
 * Class represents Cashu Mint API.
 *
 * @remarks
 * This class contains lower-level functions that are implemented by Wallet.
 */
class Mint {
  private ws?: WSConnection;
  private _mintUrl: string;
  private _request: RequestFn;
  private _logger: Logger;
  private _mintInfo?: MintInfo;
  private _authProvider?: AuthProvider;
  private _lastResponseMetadata: ResponseMeta | undefined = undefined;
  private readonly _wsKeepaliveMs?: number;
  private readonly _captureResponseMetadata = (meta: ResponseMeta): void => {
    this._lastResponseMetadata = meta;
  };

  /**
   * @param mintUrl Requires mint URL to create this object.
   * @param customRequest Optional, for custom network communication with the mint. Implementations
   *   must follow the {@link RequestFn} error contract.
   * @param requestFetch Optional fetch-compatible transport for the default mint request pipeline.
   *   Ignored when `customRequest` is supplied.
   * @param authTokenGetter Optional. Function to obtain a NUT-22 BlindedAuthToken (e.g. from a
   *   database or localstorage)
   * @param wsKeepaliveMs Optional. Probes the NUT-17 socket at this interval and drops it as an
   *   abnormal close when the mint stops answering, so a half-open connection fails loudly.
   */
  constructor(
    mintUrl: string,
    options?: {
      customRequest?: RequestFn;
      requestFetch?: RequestFetch;
      authProvider?: AuthProvider;
      logger?: Logger;
      wsKeepaliveMs?: number;
    },
  ) {
    this._mintUrl = normalizeMintUrl(mintUrl);
    this._wsKeepaliveMs = options?.wsKeepaliveMs;
    if (options?.customRequest) {
      this._request = options.customRequest;
    } else if (options?.requestFetch) {
      const requestFetch = options.requestFetch;
      this._request = <T>(args: RequestOptions): Promise<T> =>
        request<T>({ ...args, fetch: requestFetch });
    } else {
      this._request = request;
    }
    this._authProvider = options?.authProvider;
    this._logger = options?.logger ?? NULL_LOGGER;
    setRequestLogger(this._logger);
  }

  get mintUrl() {
    return this._mintUrl;
  }

  /**
   * Metadata from the most recent HTTP response, including rate-limit headers.
   *
   * `undefined` before any request has been made.
   *
   * @remarks
   * A convenience for coarse backoff planning. This getter is not request-scoped and may be
   * overwritten by concurrent requests. For more precise tracking, use the global `onResponseMeta`
   * callback. Rate limit policy is not widely supported, so ensure you handle `429` responses.
   */
  get lastResponseMetadata(): ResponseMeta | undefined {
    return this._lastResponseMetadata;
  }

  /**
   * Fetches mint's info at the /info endpoint, as received.
   *
   * @remarks
   * Not normalized: `MintInfo` (eg via `fetchMintInfo`) derives missing members and sanitizes
   * values.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns The mint's information response.
   */
  async getInfo(opts?: MintCallOptions): Promise<GetInfoResponse> {
    const requestInstance = this.requestFor(opts);
    return requestInstance<GetInfoResponse>({
      signal: opts?.signal,
      requestTimeout: opts?.requestTimeout,
      endpoint: joinUrls(this._mintUrl, '/v1/info'),
      onResponseMeta: this._captureResponseMetadata,
      logger: this._logger,
    });
  }

  /**
   * Returns the mint's info, fetching and caching it when none is held or `forceRefresh` is set.
   *
   * @param opts Per-call `customRequest` override, `signal`, `requestTimeout`, and `forceRefresh`
   *   to refetch over a cached copy.
   */
  async fetchMintInfo(opts?: MintCallOptions & { forceRefresh?: boolean }): Promise<MintInfo> {
    if (this._mintInfo && !opts?.forceRefresh) {
      return this._mintInfo;
    }
    this._mintInfo = new MintInfo(await this.getInfo(opts), this._logger);
    return this._mintInfo;
  }

  /**
   * Seeds the mint-info cache from already-fetched data.
   */
  setMintInfo(mintInfo: MintInfo | GetInfoResponse): void {
    this._mintInfo = mintInfo instanceof MintInfo ? mintInfo : new MintInfo(mintInfo, this._logger);
  }

  // -----------------------------------------------------------------
  // Section: Swap
  // -----------------------------------------------------------------

  /**
   * Performs a swap operation with ecash inputs and outputs.
   *
   * @param swapPayload Payload containing inputs and outputs.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Signed outputs.
   */
  async swap(swapPayload: SwapRequest, opts?: MintCallOptions): Promise<SwapResponse> {
    failIf(
      !Array.isArray(swapPayload?.inputs),
      'swap: inputs must be an array of proofs',
      this._logger,
    );
    // `dleq`, `p2pk_e` and `spend_info` are wallet-side data: keep them off the wire.
    const data = await this.requestWithAuth<SwapResponse>(
      'POST',
      '/v1/swap',
      { requestBody: { ...swapPayload, inputs: this.stripWalletFields(swapPayload.inputs) } },
      opts,
    );

    if (!isObj(data) || !Array.isArray(data?.signatures)) {
      this._logger.error('Invalid response from mint...', {
        type: describeShape(data),
        op: 'swap',
      });
      throw new CTSError('Invalid response from mint');
    }
    this.assertSignatureCount(data.signatures, swapPayload.outputs, 'swap');
    data.signatures = this.normalizeSignatureAmounts(data.signatures);

    return data;
  }

  // -----------------------------------------------------------------
  // Section: Create Mint Quote
  // -----------------------------------------------------------------

  /**
   * Creates a mint quote for any payment method.
   *
   * @remarks
   * Uses `/v1/mint/quote/{method}` and validates method format. Base normalization is applied
   * automatically. For first-class methods (bolt11/bolt12), method-specific normalization is
   * stacked on top. Custom methods can supply an optional `normalize` callback for their own
   * fields.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', or custom method name).
   * @param payload The request body to POST (method-specific fields).
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The mint quote response.
   */
  async createMintQuote<TRes extends MintQuoteBaseResponse = MintQuoteGenericResponse>(
    method: string,
    payload: Record<string, unknown>,
    options?: MintCallOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes> {
    failIf(!this.isValidMethodString(method), `Invalid mint quote method: ${method}`, this._logger);
    const response = await this.requestWithAuth<TRes>(
      'POST',
      `/v1/mint/quote/${method}`,
      { requestBody: payload },
      options,
    );
    return this.normalizeMintQuoteResponse(method, response, options?.normalize);
  }

  /**
   * Requests a new mint quote from the mint.
   *
   * @remarks
   * Thin wrapper around createMintQuote('bolt11', ...).
   * @param mintQuotePayload Payload for creating a new mint quote.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns A new mint quote containing a payment request for the specified amount and unit.
   */
  async createMintQuoteBolt11(
    mintQuotePayload: MintQuoteBolt11Request,
    opts?: MintCallOptions,
  ): Promise<MintQuoteBolt11Response> {
    return this.createMintQuote<MintQuoteBolt11Response>(
      'bolt11',
      {
        ...mintQuotePayload,
        amount: Amount.from(mintQuotePayload.amount).toBigInt(),
      },
      opts,
    );
  }

  /**
   * Requests a new BOLT12 mint quote from the mint using Lightning Network offers.
   *
   * @remarks
   * Thin wrapper around createMintQuote('bolt12', ...).
   * @param mintQuotePayload Payload containing amount, unit, optional description, and required
   *   pubkey.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns A mint quote containing a BOLT12 offer.
   */
  async createMintQuoteBolt12(
    mintQuotePayload: MintQuoteBolt12Request,
    opts?: MintCallOptions,
  ): Promise<MintQuoteBolt12Response> {
    const body: Record<string, unknown> = { ...mintQuotePayload };
    if (mintQuotePayload.amount !== undefined) {
      body.amount = Amount.from(mintQuotePayload.amount).toBigInt();
    }
    const response = await this.createMintQuote<MintQuoteBolt12Response>('bolt12', body, opts);
    this.assertLockedTo(response, mintQuotePayload.pubkey);
    return response;
  }

  /**
   * Requests a new onchain mint quote from the mint.
   *
   * @remarks
   * Thin wrapper around createMintQuote('onchain', ...).
   * @param mintQuotePayload Payload containing unit and required pubkey.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns A mint quote containing a Bitcoin address for minting tokens.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async createMintQuoteOnchain(
    mintQuotePayload: MintQuoteOnchainRequest,
    opts?: MintCallOptions,
  ): Promise<MintQuoteOnchainResponse> {
    const response = await this.createMintQuote<MintQuoteOnchainResponse>(
      'onchain',
      mintQuotePayload,
      opts,
    );
    this.assertLockedTo(response, mintQuotePayload.pubkey);
    return response;
  }

  /**
   * Fails unless a quote is locked to the requested key: NUT-25 and NUT-30 make the lock mandatory,
   * and a quote locked to another key cannot be redeemed by the caller.
   */
  private assertLockedTo(response: { pubkey?: unknown }, requested: string | undefined): void {
    if (requested === undefined) return;
    failIf(typeof response.pubkey !== 'string', 'Mint returned unlocked mint quote', this._logger);
    failIf(
      (response.pubkey as string).toLowerCase() !== requested.toLowerCase(),
      'Mint quote is not locked to the requested pubkey',
      this._logger,
    );
  }

  // -----------------------------------------------------------------
  // Section: Check Mint Quote
  // -----------------------------------------------------------------

  /**
   * Checks an existing mint quote for any payment method.
   *
   * @remarks
   * Uses `/v1/mint/quote/{method}/{quote}` and validates method format. Normalization follows the
   * same stacking pattern as {@link Mint.createMintQuote}.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', or custom method name).
   * @param quote Quote ID.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The mint quote response.
   */
  async checkMintQuote<TRes extends MintQuoteBaseResponse = MintQuoteGenericResponse>(
    method: string,
    quote: string,
    options?: MintCallOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes> {
    failIf(!this.isValidMethodString(method), `Invalid mint quote method: ${method}`, this._logger);
    const response = await this.requestWithAuth<TRes>(
      'GET',
      `/v1/mint/quote/${method}/${quote}`,
      {},
      options,
    );
    const normalized = this.normalizeMintQuoteResponse(method, response, options?.normalize);
    if (normalized.quote !== quote) {
      this._logger.error('Invalid response from mint...', {
        op: `checkMintQuote.${method}`,
        expected: maskQuoteId(quote),
        received: maskQuoteId(normalized.quote),
      });
      throw new CTSError('Mint quote response is for a different quote');
    }
    return normalized;
  }

  /**
   * Gets an existing mint quote from the mint.
   *
   * @remarks
   * Thin wrapper around checkMintQuote('bolt11', ...).
   * @param quote Quote ID.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns The status of the mint quote, including payment details and state.
   */
  async checkMintQuoteBolt11(
    quote: string,
    opts?: MintCallOptions,
  ): Promise<MintQuoteBolt11Response> {
    return this.checkMintQuote<MintQuoteBolt11Response>('bolt11', quote, opts);
  }

  /**
   * Gets an existing BOLT12 mint quote from the mint.
   *
   * @remarks
   * Thin wrapper around checkMintQuote('bolt12', ...).
   * @param quote Quote ID to check.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Updated quote with current payment and issuance amounts.
   */
  async checkMintQuoteBolt12(
    quote: string,
    opts?: MintCallOptions,
  ): Promise<MintQuoteBolt12Response> {
    return this.checkMintQuote<MintQuoteBolt12Response>('bolt12', quote, opts);
  }

  /**
   * Gets an existing onchain mint quote from the mint.
   *
   * @remarks
   * Thin wrapper around checkMintQuote('onchain', ...).
   * @param quote Quote ID.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Updated quote with current payment and issuance amounts.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async checkMintQuoteOnchain(
    quote: string,
    opts?: MintCallOptions,
  ): Promise<MintQuoteOnchainResponse> {
    return this.checkMintQuote<MintQuoteOnchainResponse>('onchain', quote, opts);
  }

  /**
   * Checks existing mint quotes for any payment method in one batched request.
   *
   * @remarks
   * Uses `/v1/mint/quote/{method}/check` and validates method format. The mint returns quote
   * objects in the same order as the request. Normalization follows the same stacking pattern as
   * {@link Mint.checkMintQuote}.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', or custom method name).
   * @param quotes Quote IDs to check.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns Mint quote responses in request order.
   * @experimental only supported by CDK mint >= 0.16.0
   */
  async checkMintQuoteBatch<TRes extends MintQuoteBaseResponse = MintQuoteBaseResponse>(
    method: string,
    quotes: string[],
    options?: MintCallOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes[]> {
    failIf(!this.isValidMethodString(method), `Invalid mint quote method: ${method}`, this._logger);
    failIf(quotes.length === 0, 'checkMintQuoteBatch: no quote ids provided', this._logger);
    failIf(
      new Set(quotes).size !== quotes.length,
      'checkMintQuoteBatch: duplicate quote ids provided',
      this._logger,
    );

    const data = await this.requestWithAuth<TRes[]>(
      'POST',
      `/v1/mint/quote/${method}/check`,
      { requestBody: { quotes } },
      options,
    );

    if (!Array.isArray(data) || data.length !== quotes.length) {
      // Log the counts, not the response: quote ids do not belong in a shared log sink.
      this._logger.error('Invalid response from mint...', {
        expectedCount: quotes.length,
        actualCount: Array.isArray(data) ? data.length : undefined,
        op: `checkMintQuoteBatch.${method}`,
      });
      throw new CTSError('Invalid response from mint');
    }

    return data.map((response, index) => {
      if (!isRecord(response) || response.quote !== quotes[index]) {
        this._logger.error('Invalid response from mint...', {
          index,
          op: `checkMintQuoteBatch.${method}`,
        });
        throw new CTSError('Invalid response from mint');
      }
      return this.normalizeMintQuoteResponse(method, response, options?.normalize);
    });
  }

  /**
   * Checks existing BOLT11 mint quotes in one batched request.
   *
   * @remarks
   * Thin wrapper around checkMintQuoteBatch('bolt11', ...).
   * @param quotes Quote IDs to check.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Updated BOLT11 mint quotes in request order.
   * @experimental only supported by CDK mint >= 0.16.0
   */
  async checkMintQuoteBatchBolt11(
    quotes: string[],
    opts?: MintCallOptions,
  ): Promise<MintQuoteBolt11Response[]> {
    return this.checkMintQuoteBatch<MintQuoteBolt11Response>('bolt11', quotes, opts);
  }

  /**
   * Checks existing BOLT12 mint quotes in one batched request.
   *
   * @remarks
   * Thin wrapper around checkMintQuoteBatch('bolt12', ...).
   * @param quotes Quote IDs to check.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Updated BOLT12 mint quotes in request order.
   * @experimental only supported by CDK mint >= 0.16.0
   */
  async checkMintQuoteBatchBolt12(
    quotes: string[],
    opts?: MintCallOptions,
  ): Promise<MintQuoteBolt12Response[]> {
    return this.checkMintQuoteBatch<MintQuoteBolt12Response>('bolt12', quotes, opts);
  }

  /**
   * Gets one page of NUT-20 locked mint quotes for a set of public keys.
   *
   * @remarks
   * Uses `/v1/mint/quote/{method}/pubkey`. Every key signs the same lookup message (see
   * `signMintQuoteLookup`), which commits to `method`, `timestamp`, the ordered `pubkeys` and
   * `only_mintable`. Pass each non-null `next_cursor` back as `cursor` to finish the scan.
   * @param method The payment method (e.g., 'bolt11').
   * @param payload Wire payload: keys, same-order signatures, timestamp, filter and paging.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The page's normalized quotes and the cursor for the next page.
   * @experimental Implements a draft NUT; no released mint supports it yet.
   */
  async getMintQuotesByPubkey<TRes extends MintQuoteBaseResponse = MintQuoteBaseResponse>(
    method: string,
    payload: MintQuotesByPubkeyRequest,
    options?: MintCallOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<MintQuotesByPubkeyResponse<TRes>> {
    const op = 'getMintQuotesByPubkey';
    failIf(!this.isValidMethodString(method), `Invalid mint quote method: ${method}`, this._logger);
    failIf(!isRecord(payload), `${op}: payload must be an object`, this._logger);
    const { pubkeys, pubkey_signatures, timestamp, only_mintable, limit, cursor } = payload;
    failIf(
      !Array.isArray(pubkeys) || pubkeys.length === 0,
      `${op}: no pubkeys provided`,
      this._logger,
    );
    failIf(
      !Array.isArray(pubkey_signatures) || pubkeys.length !== pubkey_signatures.length,
      `${op}: pubkeys and signatures length mismatch`,
      this._logger,
    );
    failIf(
      pubkeys.some((pubkey) => !isValidHex(pubkey) || pubkey.length !== 66),
      `${op}: pubkeys must be compressed 33-byte hex`,
      this._logger,
    );
    const wanted = new Set(pubkeys.map((pubkey) => pubkey.toLowerCase()));
    failIf(wanted.size !== pubkeys.length, `${op}: duplicate pubkeys provided`, this._logger);
    failIf(
      !Number.isSafeInteger(timestamp) || timestamp < 0,
      `${op}: timestamp must be a non-negative integer`,
      this._logger,
    );
    failIf(
      only_mintable != null && typeof only_mintable !== 'boolean',
      `${op}: only_mintable must be a boolean`,
      this._logger,
    );
    failIf(
      limit != null && (!Number.isSafeInteger(limit) || limit < 1),
      `${op}: limit must be a positive integer`,
      this._logger,
    );
    failIf(
      cursor != null && (typeof cursor !== 'string' || cursor.length === 0),
      `${op}: cursor must be a non-empty string`,
      this._logger,
    );

    const data = await this.requestWithAuth<MintQuotesByPubkeyResponse<TRes>>(
      'POST',
      `/v1/mint/quote/${method}/pubkey`,
      {
        requestBody: {
          pubkeys,
          pubkey_signatures,
          timestamp,
          ...(only_mintable != null && { only_mintable }),
          ...(limit != null && { limit }),
          ...(cursor != null && { cursor }),
        },
      },
      options,
    );

    // Log the reason, not the response: it carries quote ids.
    const invalid = (reason: string): never => {
      this._logger.error('Invalid response from mint...', { reason, op: `${op}.${method}` });
      throw new CTSError('Invalid response from mint');
    };
    if (!isRecord(data) || !Array.isArray(data.quotes)) return invalid('no quotes array');
    const nextCursor: unknown = data.next_cursor ?? null;
    if (nextCursor !== null && (typeof nextCursor !== 'string' || nextCursor.length === 0)) {
      return invalid('malformed next_cursor');
    }
    if (limit != null && data.quotes.length > limit) return invalid('page exceeds limit');
    // An empty page that still points onward could never finish a scan.
    if (data.quotes.length === 0 && nextCursor !== null) return invalid('empty page with cursor');

    const quotes = data.quotes.map((response) => {
      // The mint may only return quotes locked to a key the request signed for.
      const pubkey: unknown = isRecord(response) ? response.pubkey : undefined;
      if (typeof pubkey !== 'string' || !wanted.has(pubkey.toLowerCase())) {
        return invalid('quote pubkey was not requested');
      }
      return this.normalizeMintQuoteResponse(method, response, options?.normalize);
    });
    return { quotes, next_cursor: nextCursor };
  }

  // -----------------------------------------------------------------
  // Section: Mint Proofs
  // -----------------------------------------------------------------

  /**
   * Mints new tokens by requesting blind signatures on the provided outputs.
   *
   * @remarks
   * Thin wrapper around mint('bolt11', ...).
   * @param mintPayload Payload containing the outputs to get blind signatures on.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Serialized blinded signatures.
   */
  async mintBolt11(mintPayload: MintRequest, opts?: MintCallOptions): Promise<MintResponse> {
    return this.mint('bolt11', mintPayload, opts);
  }

  /**
   * Mints new tokens using a BOLT12 quote by requesting blind signatures on the provided outputs.
   *
   * @remarks
   * Thin wrapper around mint('bolt12', ...).
   * @param mintPayload Payload containing the quote ID and outputs to get blind signatures on.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Serialized blinded signatures for the requested outputs.
   */
  async mintBolt12(mintPayload: MintRequest, opts?: MintCallOptions): Promise<MintResponse> {
    return this.mint('bolt12', mintPayload, opts);
  }

  /**
   * Mints new tokens using an onchain quote.
   *
   * @remarks
   * Thin wrapper around mint('onchain', ...).
   * @param mintPayload Payload containing the quote ID and outputs.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Serialized blinded signatures.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async mintOnchain(mintPayload: MintRequest, opts?: MintCallOptions): Promise<MintResponse> {
    return this.mint('onchain', mintPayload, opts);
  }

  /**
   * Mints new tokens for a given payment method.
   *
   * @remarks
   * Uses `/v1/mint/{method}` and validates method format. Signature amounts are always normalized.
   * Custom methods can supply an optional `normalize` callback for any additional response fields.
   * @param method The minting method (e.g., 'bolt11', 'bolt12', or custom method name).
   * @param mintPayload Payload containing the quote ID and outputs to get blind signatures on.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns Serialized blinded signatures for the requested outputs.
   */
  async mint<TRes extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    mintPayload: MintRequest,
    options?: MintCallOptions & {
      normalize?: (raw: Record<string, unknown>) => MintResponse & TRes;
    },
  ): Promise<MintResponse & TRes> {
    failIf(!this.isValidMethodString(method), `Invalid mint method: ${method}`, this._logger);
    const data = await this.requestWithAuth<MintResponse & TRes>(
      'POST',
      `/v1/mint/${method}`,
      { requestBody: mintPayload },
      options,
    );

    if (!isObj(data) || !Array.isArray(data?.signatures)) {
      this._logger.error('Invalid response from mint...', {
        type: describeShape(data),
        op: `mint.${method}`,
      });
      throw new CTSError('Invalid response from mint');
    }
    this.assertSignatureCount(data.signatures, mintPayload.outputs, `mint.${method}`);
    data.signatures = this.normalizeSignatureAmounts(data.signatures);
    return options?.normalize ? options.normalize(data) : data;
  }

  // -----------------------------------------------------------------
  // Section: Mint Batch
  // -----------------------------------------------------------------

  /**
   * Mints new tokens by requesting blind signatures on the provided outputs. Mints multiple quotes
   * at once.
   *
   * @param mintPayload Payload containing the outputs to get blind signatures on.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Serialized blinded signatures.
   */
  async mintBatchBolt11(
    mintPayload: BatchMintRequest,
    opts?: MintCallOptions,
  ): Promise<MintResponse> {
    return this.mintBatch('bolt11', mintPayload, opts);
  }

  /**
   * Mints new tokens using multiple BOLT12 quotes by requesting blind signatures on the provided
   * outputs.
   *
   * @param mintPayload Payload containing the outputs to get blind signatures on.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Serialized blinded signatures.
   */
  async mintBatchBolt12(
    mintPayload: BatchMintRequest,
    opts?: MintCallOptions,
  ): Promise<MintResponse> {
    return this.mintBatch('bolt12', mintPayload, opts);
  }

  /**
   * Mints a batch of new tokens for a given payment method.
   *
   * @remarks
   * Uses `/v1/mint/{method}/batch` and validates method format. Signature amounts are always
   * normalized. Custom methods can supply an optional `normalize` callback for any additional
   * response fields.
   * @param method The minting method (e.g., 'bolt11', 'bolt12', or custom method name).
   * @param mintPayload Payload containing the quote ID and outputs to get blind signatures on.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns Serialized blinded signatures for the requested outputs.
   */
  async mintBatch<TRes extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    mintPayload: BatchMintRequest,
    options?: MintCallOptions & {
      normalize?: (raw: Record<string, unknown>) => MintResponse & TRes;
    },
  ): Promise<MintResponse & TRes> {
    failIf(!this.isValidMethodString(method), `Invalid mint method: ${method}`, this._logger);
    const body = {
      ...mintPayload,
      quote_amounts: mintPayload.quote_amounts.map((a) => Amount.from(a).toBigInt()),
    };
    const data = await this.requestWithAuth<MintResponse & TRes>(
      'POST',
      `/v1/mint/${method}/batch`,
      { requestBody: body },
      options,
    );

    if (!isObj(data) || !Array.isArray(data?.signatures)) {
      this._logger.error('Invalid response from mint...', {
        type: describeShape(data),
        op: `mintBatch.${method}`,
      });
      throw new CTSError('Invalid response from mint');
    }
    this.assertSignatureCount(data.signatures, mintPayload.outputs, `mintBatch.${method}`);
    data.signatures = this.normalizeSignatureAmounts(data.signatures);
    return options?.normalize ? options.normalize(data) : data;
  }

  // -----------------------------------------------------------------
  // Section: Create Melt Quote
  // -----------------------------------------------------------------

  /**
   * Creates a melt quote for any payment method.
   *
   * @remarks
   * Uses `/v1/melt/quote/{method}` and validates method format. Base normalization (amount, expiry,
   * change) is always applied. For first-class methods (bolt11/bolt12), bolt-specific normalization
   * (fee_reserve, request) is stacked on top. Custom methods can supply an optional `normalize`
   * callback for their own fields.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', or custom method name).
   * @param payload The request body to POST (method-specific fields).
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The melt quote response.
   */
  async createMeltQuote<TRes extends MeltQuoteBaseResponse = MeltQuoteGenericResponse>(
    method: string,
    payload: Record<string, unknown>,
    options?: MintCallOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes> {
    failIf(!this.isValidMethodString(method), `Invalid melt quote method: ${method}`, this._logger);
    const response = await this.requestWithAuth<TRes>(
      'POST',
      `/v1/melt/quote/${method}`,
      { requestBody: payload },
      options,
    );
    // A non-object response is refused by the normalizer below.
    if (isRecord(response) && typeof payload.request === 'string') {
      failIf(
        !answersRequest(response.request, payload.request),
        'Melt quote is for a different payment request',
        this._logger,
      );
    }
    return this.normalizeMeltQuoteResponse(method, response, options?.normalize);
  }

  /**
   * Requests a new melt quote from the mint.
   *
   * @remarks
   * Thin wrapper around createMeltQuote('bolt11', ...).
   * @param meltQuotePayload Payload for creating a new melt quote.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns The melt quote response.
   */
  async createMeltQuoteBolt11(
    meltQuotePayload: MeltQuoteBolt11Request,
    opts?: MintCallOptions,
  ): Promise<MeltQuoteBolt11Response> {
    const response = await this.createMeltQuote<MeltQuoteBolt11Response>(
      'bolt11',
      this.normalizeMeltQuoteRequestOptions(meltQuotePayload),
      opts,
    );
    return response;
  }

  /**
   * Requests a new BOLT12 melt quote from the mint for paying a Lightning Network offer. For
   * amount-less offers, specify the amount in options.amountless.amount_msat.
   *
   * @remarks
   * Thin wrapper around createMeltQuote('bolt12', ...).
   * @param meltQuotePayload Payload containing the BOLT12 offer to pay and unit.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Melt quote with amount, fee reserve, and payment state.
   */
  async createMeltQuoteBolt12(
    meltQuotePayload: MeltQuoteBolt12Request,
    opts?: MintCallOptions,
  ): Promise<MeltQuoteBolt12Response> {
    return this.createMeltQuote<MeltQuoteBolt12Response>(
      'bolt12',
      this.normalizeMeltQuoteRequestOptions(meltQuotePayload),
      opts,
    );
  }

  /**
   * Requests an onchain melt quote from the mint.
   *
   * @remarks
   * Thin wrapper around createMeltQuote('onchain', ...).
   * @param meltQuotePayload Payload containing the Bitcoin address, amount, and unit.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Melt quote with fee options.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async createMeltQuoteOnchain(
    meltQuotePayload: MeltQuoteOnchainRequest,
    opts?: MintCallOptions,
  ): Promise<MeltQuoteOnchainResponse> {
    return this.createMeltQuote<MeltQuoteOnchainResponse>(
      'onchain',
      {
        ...meltQuotePayload,
        amount: Amount.from(meltQuotePayload.amount).toBigInt(),
      },
      opts,
    );
  }

  // -----------------------------------------------------------------
  // Section: Check Melt Quote
  // -----------------------------------------------------------------

  /**
   * Checks an existing melt quote for any payment method.
   *
   * @remarks
   * Uses `/v1/melt/quote/{method}/{quote}` and validates method format. Normalization follows the
   * same stacking pattern as {@link Mint.createMeltQuote}.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', or custom method name).
   * @param quote Quote ID.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The melt quote response.
   */
  async checkMeltQuote<TRes extends MeltQuoteBaseResponse = MeltQuoteGenericResponse>(
    method: string,
    quote: string,
    options?: MintCallOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes> {
    failIf(!this.isValidMethodString(method), `Invalid melt quote method: ${method}`, this._logger);
    const response = await this.requestWithAuth<TRes>(
      'GET',
      `/v1/melt/quote/${method}/${quote}`,
      {},
      options,
    );
    const normalized = this.normalizeMeltQuoteResponse(method, response, options?.normalize);
    if (normalized.quote !== quote) {
      this._logger.error('Invalid response from mint...', {
        op: `checkMeltQuote.${method}`,
        expected: maskQuoteId(quote),
        received: maskQuoteId(normalized.quote),
      });
      throw new CTSError('Melt quote response is for a different quote');
    }
    return normalized;
  }

  /**
   * Gets an existing melt quote.
   *
   * @remarks
   * Thin wrapper around checkMeltQuote('bolt11', ...).
   * @param quote Quote ID.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns The melt quote response.
   */
  async checkMeltQuoteBolt11(
    quote: string,
    opts?: MintCallOptions,
  ): Promise<MeltQuoteBolt11Response> {
    return this.checkMeltQuote<MeltQuoteBolt11Response>('bolt11', quote, opts);
  }

  /**
   * Gets an existing BOLT12 melt quote from the mint. Returns current payment state (UNPAID,
   * PENDING, or PAID) and payment preimage if paid.
   *
   * @remarks
   * Thin wrapper around checkMeltQuote('bolt12', ...).
   * @param quote Quote ID to check.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Updated quote with current payment state and preimage if available.
   */
  async checkMeltQuoteBolt12(
    quote: string,
    opts?: MintCallOptions,
  ): Promise<MeltQuoteBolt12Response> {
    return this.checkMeltQuote<MeltQuoteBolt12Response>('bolt12', quote, opts);
  }

  /**
   * Gets an existing onchain melt quote from the mint.
   *
   * @remarks
   * Thin wrapper around checkMeltQuote('onchain', ...).
   * @param quote Quote ID.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Updated melt quote with current state.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async checkMeltQuoteOnchain(
    quote: string,
    opts?: MintCallOptions,
  ): Promise<MeltQuoteOnchainResponse> {
    return this.checkMeltQuote<MeltQuoteOnchainResponse>('onchain', quote, opts);
  }

  // -----------------------------------------------------------------
  // Section: Melt Proofs
  // -----------------------------------------------------------------

  /**
   * Generic method to melt tokens using any payment method endpoint.
   *
   * @remarks
   * This method enables support for custom payment methods without modifying the Mint class. It
   * constructs the endpoint as `/v1/melt/{method}` and POSTs the payload. The response must contain
   * the common fields: quote, amount, state, expiry. Method-specific fields (e.g. `fee_reserve` for
   * bolt11/bolt12) are normalized when present. Custom methods can supply an optional `normalize`
   * callback for their own fields. The response may omit quote fields such as `request` and
   * `fee_reserve` (NUT-05 asynchronous shape): merge it over the quote you already hold.
   * @example
   *
   * ```ts
   * const response = await mint.melt('bolt11', { quote: 'q1', inputs: [...], outputs: [...] });
   * const response = await mint.melt('custom-payment', { quote: 'c1', inputs: [...], outputs: [...] });
   * ```
   *
   * @param method The payment method (e.g., 'bolt11', 'bolt12', or custom method name).
   * @param meltPayload The melt payload containing inputs and optional outputs.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns A response object with at least the required melt quote fields.
   */
  async melt<TRes extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    meltPayload: MeltRequest,
    options?: MintCallOptions & {
      normalize?: (raw: Record<string, unknown>) => MeltQuoteBaseResponse & TRes;
    },
  ): Promise<MeltQuoteBaseResponse & TRes> {
    failIf(!this.isValidMethodString(method), `Invalid melt method: ${method}`, this._logger);
    failIf(
      !Array.isArray(meltPayload?.inputs),
      'melt: inputs must be an array of proofs',
      this._logger,
    );
    // `dleq`, `p2pk_e` and `spend_info` are wallet-side data: keep them off the wire.
    const response = await this.requestWithAuth<MeltQuoteBaseResponse & TRes>(
      'POST',
      `/v1/melt/${method}`,
      { requestBody: { ...meltPayload, inputs: this.stripWalletFields(meltPayload.inputs) } },
      options,
    );
    // The proofs are spent by now, so the response is normalized as an execution result.
    const execution = true;
    const normalized = this.normalizeMeltQuoteResponse(
      method,
      response,
      options?.normalize,
      execution,
    );
    // The inputs are spent by now, so a mismatched id must not cost the caller the response it
    // needs to recover its change: keep the id that was asked for and say so.
    if (normalized.quote !== meltPayload.quote) {
      this._logger.warn('Melt response reports a different quote id', {
        op: `melt.${method}`,
        expected: maskQuoteId(meltPayload.quote),
        received: maskQuoteId(normalized.quote),
      });
      normalized.quote = meltPayload.quote;
    }
    return normalized;
  }

  /**
   * Requests the mint to pay for a Bolt11 payment request by providing ecash as inputs to be spent.
   * The inputs contain the amount and the fee_reserves for a Lightning payment. The payload can
   * also contain blank outputs in order to receive back overpaid Lightning fees.
   *
   * @remarks
   * Thin wrapper around melt('bolt11', ...). The response may omit `request` and `fee_reserve`
   * (NUT-05 asynchronous shape): merge it over the quote you already hold.
   * @param meltPayload The melt payload containing inputs and optional outputs.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @returns The melt response.
   */
  async meltBolt11(
    meltPayload: MeltRequest,
    options?: MintCallOptions,
  ): Promise<MeltQuoteBolt11Response> {
    return this.melt<MeltQuoteBolt11Response>('bolt11', meltPayload, options);
  }

  /**
   * Requests the mint to pay a BOLT12 offer by providing ecash inputs to be spent. The inputs must
   * cover the amount plus fee reserves. Optional outputs can be included to receive change for
   * overpaid Lightning fees.
   *
   * @remarks
   * Thin wrapper around melt('bolt12', ...).
   * @param meltPayload Payload containing quote ID, inputs, and optional outputs for change.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @returns Payment result with state and optional change signatures.
   */
  async meltBolt12(
    meltPayload: MeltRequest,
    options?: MintCallOptions,
  ): Promise<MeltQuoteBolt12Response> {
    return this.melt<MeltQuoteBolt12Response>('bolt12', meltPayload, options);
  }

  /**
   * Requests the mint to execute an onchain melt by providing ecash inputs.
   *
   * @remarks
   * Thin wrapper around melt('onchain', ...). Include blank `outputs` to receive NUT-08 change for
   * any fee reserve the mint does not use (NUT-30); without them that amount is not returned.
   * @param meltPayload The melt payload: inputs, the chosen `fee_index`, and optional blank
   *   outputs.
   * @param options.customRequest Optional override for the request function.
   * @param options.signal Aborts the request.
   * @param options.requestTimeout Per-attempt timeout in milliseconds, overriding any global value.
   * @returns The melt response.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async meltOnchain(
    meltPayload: MeltRequest,
    options?: MintCallOptions,
  ): Promise<MeltQuoteOnchainResponse> {
    return this.melt<MeltQuoteOnchainResponse>('onchain', meltPayload, options);
  }

  // -----------------------------------------------------------------
  // Section: Public Utilities
  // -----------------------------------------------------------------

  /**
   * Checks if specific proofs have already been redeemed.
   *
   * @param checkPayload The payload containing proofs to check.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns Redeemed and unredeemed ordered list of booleans.
   */
  async check(
    checkPayload: CheckStatePayload,
    opts?: MintCallOptions,
  ): Promise<CheckStateResponse> {
    const data = await this.requestWithAuth<CheckStateResponse>(
      'POST',
      '/v1/checkstate',
      { requestBody: checkPayload, idempotent: true },
      opts,
    );

    // Per NUT-07 the mint returns one state per requested Y, so the request bounds the response.
    if (
      !isObj(data) ||
      !Array.isArray(data?.states) ||
      data.states.length > checkPayload.Ys.length
    ) {
      this._logger.error('Invalid response from mint...', {
        type: describeShape(data),
        op: 'check',
      });
      throw new CTSError('Invalid response from mint');
    }

    this.assertRecordEntries(data.states, 'check');

    // Per NUT-07, ProofState.witness is `<str | null>`. Some mints may omit the
    // field instead of sending null; coerce undefined → null so consumers
    // can rely on `state.witness === null` checks.
    for (const state of data.states) {
      nullIfUndefined(state, 'witness');
    }

    return data;
  }

  /**
   * Get the mint's public keys.
   *
   * @param keysetId Optional param to get the keys for a specific keyset. If not specified, the
   *   keys from all active keysets are fetched.
   * @param mintUrl Optional alternative mint URL to use for this request.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns The mint's public keys.
   * @throws If `mintUrl` is not a string.
   */
  async getKeys(
    keysetId?: string,
    mintUrl?: string,
    opts?: MintCallOptions,
  ): Promise<GetKeysResponse> {
    if (mintUrl != null && typeof mintUrl !== 'string') {
      throw new CTSError('getKeys: mintUrl must be a string; options are the third argument');
    }
    const targetUrl = mintUrl || this._mintUrl;
    // backwards compatibility for base64 encoded keyset ids
    if (keysetId) {
      // make the keysetId url safe
      keysetId = keysetId.replace(/\//g, '_').replace(/\+/g, '-');
    }
    const requestInstance = this.requestFor(opts);
    const data = await requestInstance<GetKeysResponse>({
      signal: opts?.signal,
      requestTimeout: opts?.requestTimeout,
      endpoint: keysetId
        ? joinUrls(targetUrl, '/v1/keys', keysetId)
        : joinUrls(targetUrl, '/v1/keys'),
      onResponseMeta: this._captureResponseMetadata,
      logger: this._logger,
    });

    if (!isObj(data) || !Array.isArray(data.keysets)) {
      this._logger.error('Invalid response from mint...', {
        type: describeShape(data),
        op: 'getKeys',
      });
      throw new CTSError('Invalid response from mint');
    }
    this.assertKeysetList(data.keysets, 'getKeys');
    // Every served keyset carries its keys (NUT-01); one without is a broken response, not a gap.
    for (const keyset of data.keysets) {
      const { id, keys } = keyset as { id: unknown; keys: unknown };
      if (typeof id !== 'string') {
        this._logger.error('Invalid response from mint...', { op: 'getKeys' });
        throw new CTSError('Invalid response from mint');
      }
      if (!isRecord(keys)) throw new CTSError(`Mint returned no keys for keyset '${id}'`);
    }

    return {
      ...data,
      keysets: data.keysets.map((keyset) => normalizeMintKeys(keyset)),
    };
  }

  /**
   * Get the mint's keysets in no specific order.
   *
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns All the mint's past and current keysets.
   */
  async getKeySets(opts?: MintCallOptions): Promise<GetKeysetsResponse> {
    const requestInstance = this.requestFor(opts);
    const data = await requestInstance<GetKeysetsResponse>({
      signal: opts?.signal,
      requestTimeout: opts?.requestTimeout,
      endpoint: joinUrls(this._mintUrl, '/v1/keysets'),
      onResponseMeta: this._captureResponseMetadata,
      logger: this._logger,
    });
    if (!isObj(data) || !Array.isArray(data.keysets)) {
      this._logger.error('Invalid response from mint...', {
        type: describeShape(data),
        op: 'getKeySets',
      });
      throw new CTSError('Invalid response from mint');
    }
    this.assertKeysetList(data.keysets, 'getKeySets');
    return {
      ...data,
      keysets: data.keysets.map((keyset) => normalizeMintKeyset(keyset)),
    };
  }

  /**
   * Restores proofs from the provided blinded messages.
   *
   * @param restorePayload The payload containing outputs to restore.
   * @param opts Per-call `customRequest` override, `signal` and `requestTimeout`.
   * @returns The restore response with outputs and signatures.
   */
  async restore(
    restorePayload: PostRestorePayload,
    opts?: MintCallOptions,
  ): Promise<PostRestoreResponse> {
    const requestInstance = this.requestFor(opts);
    const data = await requestInstance<PostRestoreResponse>({
      signal: opts?.signal,
      requestTimeout: opts?.requestTimeout,
      endpoint: joinUrls(this._mintUrl, '/v1/restore'),
      method: 'POST',
      requestBody: restorePayload,
      idempotent: true,
      onResponseMeta: this._captureResponseMetadata,
      logger: this._logger,
    });

    // Per NUT-09 the mint returns paired outputs and signatures, one pair per requested output.
    if (
      !isObj(data) ||
      !Array.isArray(data?.outputs) ||
      !Array.isArray(data?.signatures) ||
      data.outputs.length !== data.signatures.length ||
      data.outputs.length > restorePayload.outputs.length
    ) {
      this._logger.error('Invalid response from mint...', {
        type: describeShape(data),
        op: 'restore',
      });
      throw new CTSError('Invalid response from mint');
    }

    data.outputs = this.normalizeRestoredOutputs(data.outputs);
    data.signatures = this.normalizeSignatureAmounts(data.signatures);
    return data;
  }

  // -----------------------------------------------------------------
  // Section: Websockets
  // -----------------------------------------------------------------

  /**
   * Tries to establish a websocket connection with the websocket mint url according to NUT-17.
   */
  async connectWebSocket() {
    try {
      const mintUrl = new URL(this._mintUrl);
      const wsSegment = 'v1/ws';

      if (mintUrl.pathname.endsWith('/')) mintUrl.pathname += wsSegment;
      else mintUrl.pathname += '/' + wsSegment;

      mintUrl.protocol = mintUrl.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = mintUrl.toString();

      if (!this.ws) {
        this.ws = new WSConnection(wsUrl, this._logger, { keepaliveMs: this._wsKeepaliveMs });
      }

      await this.ws.ensureConnection();
    } catch (e) {
      this._logger.error('Failed to connect to WebSocket...', { e });
      try {
        this.ws?.close();
      } catch {
        // silence
      }
      this.ws = undefined;
      throw new CTSError('Failed to connect to WebSocket...', { cause: e });
    }
  }

  /**
   * Closes a websocket connection.
   */
  disconnectWebSocket() {
    if (this.ws) {
      this.ws.close();
    }
  }

  get webSocketConnection() {
    return this.ws;
  }

  // -----------------------------------------------------------------
  // Section: AUTH
  // -----------------------------------------------------------------

  /**
   * Returns the Clear Authentication Token (CAT) to use in the 'Clear-auth' header, or undefined if
   * not required for the given path and method.
   *
   * @param method The method to call on the path.
   * @param path The API path to check for blind auth requirement.
   * @returns The blind auth token if required, otherwise undefined.
   */
  private async handleClearAuth(
    auth: AuthProvider,
    method: 'GET' | 'POST',
    path: string,
    info: MintInfo,
  ): Promise<string | undefined> {
    if (!info.requiresClearAuthToken(method, path)) return undefined;
    if (auth.ensureCAT) {
      return auth.ensureCAT(); // optional
    }
    return auth.getCAT();
  }

  /**
   * Returns a serialized Blind Authentication Token (BAT) to use in the 'Blind-auth' header, or
   * undefined if not required for the given path and method.
   *
   * @param method The method to call on the path.
   * @param path The API path to check for blind auth requirement.
   * @returns The blind auth token if required, otherwise undefined.
   */
  private async handleBlindAuth(
    auth: AuthProvider,
    method: 'GET' | 'POST',
    path: string,
    info: MintInfo,
    body?: string,
  ): Promise<string | undefined> {
    if (!info.requiresBlindAuthToken(method, path)) return undefined;
    return auth.getBlindAuthToken({ method, path, body });
  }

  /**
   * The transport for one call. Refuses a bare function, which is how v4 passed `customRequest`.
   */
  private requestFor(opts?: MintCallOptions): RequestFn {
    if (opts !== undefined && (opts === null || typeof opts !== 'object')) {
      throw new CTSError(
        'Mint call options must be an object: pass { customRequest } rather than the function',
      );
    }
    return opts?.customRequest ?? this._request;
  }

  private async requestWithAuth<T>(
    method: 'GET' | 'POST',
    path: string,
    init: Omit<RequestOptions, 'endpoint' | 'method' | 'headers' | 'requestBody'> & {
      requestBody?: Record<string, unknown>;
      headers?: Record<string, string>;
    } = {},
    opts?: MintCallOptions,
  ): Promise<T> {
    const requestInstance = this.requestFor(opts);
    // Serialize once and pass the string down: blind auth signs these exact bytes,
    // and the transport contract sends a string body verbatim.
    const bodyString = init.requestBody ? JSONInt.stringify(init.requestBody) : undefined;
    let mintInfo = this._mintInfo;
    let bat: string | undefined;
    let cat: string | undefined;
    if (this._authProvider) {
      // Auth requirements live in the mint info, so an auth-enabled request loads it first.
      mintInfo = await this.fetchMintInfo(opts);
      bat = await this.handleBlindAuth(this._authProvider, method, path, mintInfo, bodyString);
      cat = await this.handleClearAuth(this._authProvider, method, path, mintInfo);
    }
    const headers: Record<string, string> = {
      ...(init.headers ?? {}),
      ...(bat ? { 'Blind-auth': bat } : {}),
      ...(cat ? { 'Clear-auth': cat } : {}),
    };
    const nut19 = mintInfo?.isSupported(19);
    return requestInstance<T>({
      ...init,
      signal: init.signal ?? opts?.signal,
      requestTimeout: init.requestTimeout ?? opts?.requestTimeout,
      requestBody: bodyString,
      endpoint: joinUrls(this._mintUrl, path),
      method,
      headers,
      // A redirect target must never receive a replay of the request: bodies carry
      // proofs and headers carry CAT/BAT tokens. Fail rather than follow.
      ...(bat || cat || init.requestBody ? { redirect: 'error' as const } : {}),
      ...(nut19?.supported && nut19.params ? nut19.params : {}),
      onResponseMeta: this._captureResponseMetadata,
      logger: init.logger ?? this._logger,
    });
  }

  // -----------------------------------------------------------------
  // Section: Normalizers / Helpers
  // -----------------------------------------------------------------

  /**
   * Normalizes AmountLike fields inside melt quote request options so they are serialized as JSON
   * number tokens (not strings) when forwarded to the mint.
   */
  private normalizeMeltQuoteRequestOptions(
    payload: MeltQuoteBolt11Request | MeltQuoteBolt12Request,
  ): Record<string, unknown> {
    if (!payload.options) return { ...payload };
    const opts: Record<string, unknown> = { ...payload.options };
    if (payload.options.amountless) {
      opts.amountless = {
        amount_msat: Amount.from(payload.options.amountless.amount_msat).toBigInt(),
      };
    }
    if ('mpp' in payload.options && payload.options.mpp) {
      opts.mpp = { amount: Amount.from(payload.options.mpp.amount).toBigInt() };
    }
    return { ...payload, options: opts };
  }

  private isValidMethodString(method: unknown): boolean {
    // Is a string at least one character long, containing only 0-9, a-z, _ or -
    if (typeof method === 'string' && /^[a-z0-9_-]+$/.test(method)) {
      return true;
    }
    return false;
  }

  /**
   * Wraps raw `amount` values from JSON into `Amount` objects.
   *
   * `SerializedBlindedSignature.amount` is typed as `Amount`, but JSONInt.parse produces `number |
   * bigint` at the wire boundary. Any code path that receives signatures directly from HTTP (i.e.
   * without going through this class) must apply the same normalization — see AuthManager.topUp for
   * an example.
   */
  private normalizeSignatureAmounts(
    signatures: SerializedBlindedSignature[],
  ): SerializedBlindedSignature[] {
    this.assertRecordEntries(signatures, 'signatures');
    return signatures.map((signature) => ({
      ...signature,
      amount: Amount.from(signature.amount),
    }));
  }

  private normalizeRestoredOutputs(
    messages: SerializedBlindedMessage[],
  ): SerializedBlindedMessage[] {
    this.assertRecordEntries(messages, 'outputs');
    // Wallets match restored outputs by `B_` string, so accept the echo in any case.
    return messages.map((message) => ({
      ...message,
      amount: Amount.from(message.amount),
      ...(typeof message.B_ === 'string' && { B_: message.B_.toLowerCase() }),
    }));
  }

  /**
   * Drops the wallet-side proof fields (`dleq`, `p2pk_e`, `spend_info`) before a request goes out.
   */
  private stripWalletFields(proofs: Proof[]): Array<Omit<Proof, 'dleq' | 'p2pk_e' | 'spend_info'>> {
    return proofs.map((p) => {
      const { dleq, p2pk_e, spend_info, ...rest } = p;
      void dleq;
      void p2pk_e;
      void spend_info;
      return rest;
    });
  }

  /**
   * Rejects list entries that are not records, before any spread copies them. A response element is
   * whatever the JSON held, and spreading a string or an array expands it into indexed properties.
   */
  private assertRecordEntries(entries: unknown[], op: string): void {
    if (entries.every((entry) => isRecord(entry))) return;
    this._logger.error('Invalid response from mint...', { entries: entries.length, op });
    throw new CTSError('Invalid response from mint');
  }

  /**
   * Rejects a response carrying more signatures than the request had outputs. The mint signs the
   * outputs it was sent, so the request bounds the per-entry work a response can cause.
   */
  private assertSignatureCount(signatures: unknown[], outputs: unknown[], op: string): void {
    if (signatures.length <= outputs.length) return;
    this._logger.error('Invalid response from mint...', {
      signatures: signatures.length,
      outputs: outputs.length,
      op,
    });
    // Only used on paths where the mint has already settled, so carry the same recovery route the
    // wallet gives for a short response.
    throw new CTSError(
      `Invalid response from mint: ${signatures.length} signatures, expected ${outputs.length}. ` +
        'The operation may already have been applied; if the wallet is seeded, try restoring ' +
        '(NUT-09) to recover.',
    );
  }

  /**
   * Bounds a mint-supplied keyset list before normalization copies every entry.
   */
  private assertKeysetList(keysets: unknown[], op: string): void {
    if (keysets.length > MAX_KEYSET_LIST) {
      this._logger.error('Invalid response from mint...', { keysets: keysets.length, op });
      throw new CTSError('Invalid response from mint');
    }
    this.assertRecordEntries(keysets, op);
  }

  /**
   * Stacks normalizers for mint quote responses: base normalization (accounting, expiry,
   * updated_at) is always applied, then first-class normalization for known methods, then any
   * custom normalize callback. Works on untyped wire data internally — the caller casts the result
   * to the desired TRes.
   */
  private normalizeMintQuoteResponse<TRes extends MintQuoteBaseResponse>(
    method: string,
    response: TRes,
    normalize?: (raw: Record<string, unknown>) => TRes,
  ): TRes {
    const op = `${method} mint quote`;
    if (!isRecord(response)) {
      this._logger.error('Invalid response from mint...', { type: describeShape(response), op });
      throw new CTSError('Invalid response from mint');
    }
    const data: Record<string, unknown> = { ...response };
    this.normalizeMintBaseFields(data, method, op);
    if (method === 'bolt11') {
      this.normalizeMintQuoteBolt11Fields(data);
    } else if (method === 'bolt12') {
      this.normalizeMintQuoteBolt12Fields(data);
    }
    return normalize ? normalize(data) : (data as TRes);
  }

  /**
   * Mutates `data` in place, normalizing protocol-mandatory mint quote base fields.
   *
   * NUT-04 requires `amount_paid`/`amount_issued` on every mint quote response; for mints that
   * predate quote accounting they are derived from the legacy single-use `state` and `amount`.
   */
  private normalizeMintBaseFields(data: Record<string, unknown>, method: string, op: string): void {
    this.normalizeQuoteMethod(data, method, op);
    // nullish: absent (legacy bolt11) or off-spec null → derive
    if (data.amount_paid != null && data.amount_issued != null) {
      data.amount_paid = Amount.from(data.amount_paid as AmountLike);
      data.amount_issued = Amount.from(data.amount_issued as AmountLike);
    } else {
      const derived = deriveMintQuoteAccounting(data);
      if (!derived) {
        // Log the reason, not the response: it carries the quote id.
        this._logger.error('Invalid response from mint...', { op });
        throw new CTSError('Invalid response from mint');
      }
      [data.amount_paid, data.amount_issued] = derived;
    }
    data.updated_at = normalizeSafeIntegerMetadata(
      data.updated_at as number | undefined,
      'mintQuote.updated_at',
      null,
    );
    data.expiry = normalizeSafeIntegerMetadata(data.expiry as number, 'mintQuote.expiry', null);
    if (
      typeof data.quote !== 'string' ||
      typeof data.request !== 'string' ||
      typeof data.unit !== 'string' ||
      data.unit === '' ||
      (data.pubkey != null && typeof data.pubkey !== 'string')
    ) {
      this._logger.error('Invalid response from mint...', { op });
      throw new CTSError('Invalid response from mint');
    }
  }

  /**
   * Mutates `data` in place, reconciling the quote's `method` with the request endpoint: absent is
   * populated from the endpoint; a disagreeing value is a protocol violation.
   */
  private normalizeQuoteMethod(data: Record<string, unknown>, method: string, op: string): void {
    if (data.method === undefined) {
      data.method = method;
    } else if (data.method !== method) {
      this._logger.error('Invalid response from mint...', { op });
      throw new CTSError('Invalid response from mint');
    }
  }

  /**
   * Derives the deprecated single-use `state` from the accounting fields (NUT-04).
   */
  private deriveMintQuoteState(paid: Amount, issued: Amount): MintQuoteState {
    if (paid.isZero() && issued.isZero()) {
      return MintQuoteState.UNPAID;
    }
    return paid.greaterThan(issued) ? MintQuoteState.PAID : MintQuoteState.ISSUED;
  }

  /**
   * Mutates `data` in place, normalizing bolt11 mint-quote fields.
   */
  private normalizeMintQuoteBolt11Fields(data: Record<string, unknown>): void {
    data.amount = Amount.from(data.amount as AmountLike);
    if (
      typeof data.state !== 'string' ||
      !Object.values(MintQuoteState).includes(data.state as MintQuoteState)
    ) {
      data.state = this.deriveMintQuoteState(
        data.amount_paid as Amount,
        data.amount_issued as Amount,
      );
    }
  }

  /**
   * Mutates `data` in place, normalizing bolt12 mint-quote fields.
   */
  private normalizeMintQuoteBolt12Fields(data: Record<string, unknown>): void {
    // Per NUT-25, `amount` is <int|null> — null for amountless offers. Mints that
    // omit the field altogether get coerced to null (Postel-style); numeric
    // values are coerced to Amount.
    nullIfUndefined(data, 'amount');
    data.amount = data.amount === null ? null : Amount.from(data.amount as Amount);
  }

  /**
   * Stacks normalizers for melt quote responses: base normalization (amount, expiry, change) is
   * always applied, then first-class bolt normalization for known methods, then any custom
   * normalize callback.
   *
   * @remarks
   * `execution` marks the response to `POST /v1/melt/{method}`, which NUT-05 lets the mint answer
   * with the settled fields only. Absent quote fields are dropped there so the caller keeps the
   * values it already holds; the quote endpoint stays strict.
   */
  private normalizeMeltQuoteResponse<TRes extends MeltQuoteBaseResponse>(
    method: string,
    response: TRes,
    normalize?: (raw: Record<string, unknown>) => TRes,
    execution: boolean = false,
  ): TRes {
    const op = `${method} melt quote`;
    if (!isRecord(response)) {
      this._logger.error('Invalid response from mint...', { type: describeShape(response), op });
      throw new CTSError('Invalid response from mint');
    }
    const data: Record<string, unknown> = { ...response };
    if (execution) {
      // An empty request is a mint that echoed nothing back, same as an absent one. A zero
      // fee reserve is a real value, so only a nullish one goes.
      if (data.request == null || data.request === '') delete data.request;
      if (data.fee_reserve == null) delete data.fee_reserve;
    }
    this.normalizeMeltBaseFields(data, method, op, execution);
    if (method === 'bolt11' || method === 'bolt12') {
      this.normalizeMeltBoltFields(data, method, op, execution);
    } else if (method === 'onchain') {
      this.normalizeMeltOnchainFields(data, execution);
    }
    return normalize ? normalize(data) : (data as TRes);
  }

  /**
   * Mutates `data` in place, normalizing protocol-mandatory melt base fields.
   */
  private normalizeMeltBaseFields(
    data: Record<string, unknown>,
    method: string,
    op: string,
    execution: boolean,
  ): void {
    this.normalizeQuoteMethod(data, method, op);
    data.amount = Amount.from(data.amount as AmountLike);
    data.expiry = normalizeSafeIntegerMetadata(
      data.expiry as number,
      'meltQuote.expiry',
      undefined,
    );
    if (data.fee_reserve != null) {
      // nullish
      data.fee_reserve = Amount.from(data.fee_reserve as AmountLike);
    }
    if (data.change) {
      // Bounded before any per-entry work; the wallet still owns the blanks-vs-change comparison.
      if (!Array.isArray(data.change) || data.change.length > MAX_MINT_INFO_LIST) {
        this._logger.error('Invalid response from mint...', {
          type: describeShape(data.change),
          op,
        });
        throw new CTSError('Invalid response from mint');
      }
      data.change = this.normalizeSignatureAmounts(data.change as SerializedBlindedSignature[]);
    }
    // A quote must state its request (NUT-05); only an execution response may omit it.
    const hasRequest =
      (typeof data.request === 'string' && data.request !== '') ||
      (execution && data.request === undefined);
    if (
      !isObj(data) ||
      typeof data.quote !== 'string' ||
      !hasRequest ||
      !(data.amount instanceof Amount) ||
      typeof data.unit !== 'string' ||
      data.unit === '' ||
      typeof data.state !== 'string' ||
      typeof data.expiry !== 'number' ||
      !Object.values(MeltQuoteState).includes(data.state as MeltQuoteState)
    ) {
      // Log the reason, not the response: it carries the quote id, payment request, and any
      // change signatures.
      this._logger.error('Invalid response from mint...', { op });
      throw new CTSError('Invalid response from mint');
    }
  }

  /**
   * Mutates `data` in place, normalizing bolt11/bolt12-specific melt fields.
   */
  private normalizeMeltBoltFields(
    data: Record<string, unknown>,
    method: string,
    op: string,
    execution: boolean,
  ): void {
    // Base normalization already coerced fee_reserve when present; bolt quotes require it.
    const hasFeeReserve =
      data.fee_reserve instanceof Amount || (execution && data.fee_reserve === undefined);
    if (!hasFeeReserve) {
      this._logger.error('Invalid response from mint...', { op });
      throw new CTSError('Invalid response from mint');
    }
    normalizeMeltPreimage(data, method, this._logger, op);
  }

  /**
   * Mutates `data` in place, normalizing onchain-specific melt fields.
   */
  private normalizeMeltOnchainFields(data: Record<string, unknown>, execution: boolean): void {
    // An execution response may carry only the settled fields; the quote endpoint requires them.
    if (execution && data.fee_options === undefined) {
      nullIfUndefined(data, 'selected_fee_index', 'outpoint');
      return;
    }
    if (
      !Array.isArray(data.fee_options) ||
      data.fee_options.length === 0 ||
      data.fee_options.length > MAX_MINT_INFO_LIST
    ) {
      this._logger.error('Invalid response from mint...', { op: 'onchain melt quote' });
      throw new CTSError('Invalid response from mint');
    }
    data.fee_options = data.fee_options.map((raw) => {
      const opt = raw as Record<string, unknown>;
      // fee_index is the load-bearing selector for the melt request
      if (!isRecord(raw) || !Number.isSafeInteger(opt.fee_index)) {
        this._logger.error('Invalid response from mint...', { op: 'onchain melt quote' });
        throw new CTSError('Invalid response from mint');
      }
      return {
        ...opt,
        fee_index: opt.fee_index as number,
        fee_reserve: Amount.from(opt.fee_reserve as AmountLike),
        estimated_blocks: opt.estimated_blocks as number,
      };
    });
    nullIfUndefined(data, 'selected_fee_index', 'outpoint');
    if (
      (data.selected_fee_index !== null && !Number.isSafeInteger(data.selected_fee_index)) ||
      (data.outpoint !== null && typeof data.outpoint !== 'string')
    ) {
      this._logger.error('Invalid response from mint...', { op: 'onchain melt quote' });
      throw new CTSError('Invalid response from mint');
    }
  }
}

export { Mint };
