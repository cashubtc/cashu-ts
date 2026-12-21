import { MintErrorCode } from './ErrorCodes';
import type { OutputDataLike } from './OutputData';
import type { MeltQuoteBaseResponse } from './types/NUT05';

/**
 * Base error for errors raised by cashu-ts itself.
 */
export class CTSError extends Error {
  readonly cause?: unknown;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'CTSError';
    if (options?.cause !== undefined) {
      Object.defineProperty(this, 'cause', {
        configurable: true,
        enumerable: false,
        value: options.cause,
        writable: true,
      });
    }
    Object.setPrototypeOf(this, CTSError.prototype);
  }
}

/**
 * This error is thrown when a HTTP response is not 2XX nor a protocol error.
 */
export class HttpResponseError extends CTSError {
  status: number;
  constructor(message: string, status: number, options?: { cause?: unknown }) {
    super(message, options);
    this.status = status;
    this.name = 'HttpResponseError';
    Object.setPrototypeOf(this, HttpResponseError.prototype);
  }
}

/**
 * This error is thrown when a network request fails.
 */
export class NetworkError extends CTSError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NetworkError';
    Object.setPrototypeOf(this, NetworkError.prototype);
  }
}

/**
 * Thrown when the caller's `AbortSignal` fires; never retried.
 *
 * @remarks
 * Not a {@link NetworkError}: the caller cancelled, so nothing is known about the mint.
 */
export class CallerAbortError extends CTSError {
  constructor(message: string) {
    super(message);
    this.name = 'CallerAbortError';
    Object.setPrototypeOf(this, CallerAbortError.prototype);
  }
}

/**
 * A timeout that fired while reading a response body that could not be cancelled (the no-stream
 * fallback). The underlying read may still be consuming the body, so this is NOT retried: another
 * attempt would start a second uncancellable read against the same (possibly unbounded) body.
 */
export class UncancellableReadError extends NetworkError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'UncancellableReadError';
    Object.setPrototypeOf(this, UncancellableReadError.prototype);
  }
}

/**
 * Thrown by `Amount` on invalid input, arithmetic underflow or an unsafe implicit coercion.
 */
export class AmountError extends CTSError {
  constructor(message: string) {
    super(message);
    this.name = 'AmountError';
    Object.setPrototypeOf(this, AmountError.prototype);
  }
}

/**
 * Thrown by `AmountWithUnit` on a missing unit, a unit mismatch or an unsafe implicit coercion.
 */
export class AmountWithUnitError extends CTSError {
  constructor(message: string) {
    super(message);
    this.name = 'AmountWithUnitError';
    Object.setPrototypeOf(this, AmountWithUnitError.prototype);
  }
}

/**
 * Thrown when a keyset id cannot be resolved against the wallet's view of the mint.
 *
 * @remarks
 * `refreshed: false` means the wallet has no answer from the mint (rate limited, strict mode, or a
 * failed refresh), so a retry or a `loadMint(true)` may still resolve the id.
 */
export class UnknownKeysetError extends CTSError {
  /**
   * The keyset id that could not be resolved.
   */
  readonly keysetId: string;
  /**
   * True when a refresh ran and the id was still unknown, so the mint really does not have it.
   */
  readonly refreshed: boolean;
  constructor(keysetId: string, options?: { refreshed?: boolean; cause?: unknown }) {
    const refreshed = options?.refreshed ?? false;
    const message =
      options?.cause !== undefined
        ? `Could not resolve unknown keyset '${keysetId}': mint refresh failed`
        : refreshed
          ? `Keyset '${keysetId}' is not a keyset of this mint`
          : `Keyset '${keysetId}' is not in the wallet snapshot and no refresh was attempted; call loadMint(true), or retry once the repair cooldown clears`;
    super(message, options);
    this.keysetId = keysetId;
    this.refreshed = refreshed;
    this.name = 'UnknownKeysetError';
    Object.setPrototypeOf(this, UnknownKeysetError.prototype);
  }
}

/**
 * Thrown when a melt went through but its NUT-08 change could not be reconstructed.
 *
 * @remarks
 * The inputs are spent and the payment stands. `cause` says which recovery applies: a keyset that
 * can be loaded (see `wallet.ensureOperableKeysets`) rebuilds from `outputData` and the quote's
 * `change` signatures via `wallet.createMeltChangeProofs()`. Anything else, eg invalid DLEQ or a
 * signature count mismatch, needs a NUT-09 restore on a seeded wallet. `outputData` and `quote` are
 * non-enumerable, so read them directly; a spread or `JSON.stringify` of the error will not carry
 * them.
 */
export class MeltChangeError extends CTSError {
  /**
   * The melt's blank outputs, the input to change recovery.
   */
  readonly outputData!: OutputDataLike[];
  /**
   * The melt quote, merged from the preview and the mint's response.
   */
  readonly quote!: MeltQuoteBaseResponse;
  constructor(
    outputData: OutputDataLike[],
    quote: MeltQuoteBaseResponse,
    options?: { cause?: unknown },
  ) {
    super(
      'Melt completed but its change could not be reconstructed; see cause: a keyset that will load rebuilds via createMeltChangeProofs(), anything else needs a NUT-09 restore',
      options,
    );
    // Non-enumerable like cause: read outputData/quote directly, not via a spread or
    // JSON.stringify of the error.
    Object.defineProperty(this, 'outputData', {
      configurable: true,
      enumerable: false,
      value: outputData,
      writable: true,
    });
    Object.defineProperty(this, 'quote', {
      configurable: true,
      enumerable: false,
      value: quote,
      writable: true,
    });
    this.name = 'MeltChangeError';
    Object.setPrototypeOf(this, MeltChangeError.prototype);
  }
}

/**
 * A counter's NUT-13 derivation produced an invalid scalar, so it can hold no proof.
 *
 * @remarks
 * Around 2^-128 per counter. Issuance fails and the caller moves on to fresh counters, so a restore
 * scan skips the counter instead of aborting.
 */
export class InvalidScalarError extends CTSError {
  constructor(counter: number, options?: { cause?: unknown }) {
    super(`Derivation for counter ${counter} produced an invalid scalar`, options);
    this.name = 'InvalidScalarError';
    Object.setPrototypeOf(this, InvalidScalarError.prototype);
  }
}

/**
 * This error is thrown when the server responds with 429 Too Many Requests. `retryAfterMs` is the
 * parsed `Retry-After` header in milliseconds, or `undefined` when the header is absent or
 * unparseable.
 */
export class RateLimitError extends HttpResponseError {
  constructor(
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message, 429);
    this.name = 'RateLimitError';
    Object.setPrototypeOf(this, RateLimitError.prototype);
  }
}

/**
 * This error is thrown when a [protocol
 * error](https://github.com/cashubtc/nuts/blob/main/00.md#errors) occurs. See error codes
 * [here](https://github.com/cashubtc/nuts/blob/main/error_codes.md).
 */
export class MintOperationError extends HttpResponseError {
  code: number;
  constructor(code: number, detail: string, options?: { cause?: unknown }) {
    super(detail || 'Unknown mint operation error', 400, options);
    this.code = code;
    this.name = 'MintOperationError';
    Object.setPrototypeOf(this, MintOperationError.prototype);
  }
}

/**
 * Thrown when the mint rejects a keyset the wallet's snapshot considers current.
 *
 * @remarks
 * Carries the mint's `code`, with the mint's own error as `cause`. `repaired: true` means the
 * snapshot was refreshed before throwing: nothing retried for you, so run the operation again.
 * Retrying consumes fresh counters on seeded wallets (recoverable via NUT-09 restore).
 */
export class StaleKeysetError extends MintOperationError {
  /**
   * True when the snapshot was refreshed before throwing, so the operation is worth running again.
   */
  readonly repaired: boolean;
  /**
   * @param cause The mint's keyset rejection.
   */
  constructor(repaired: boolean, cause: MintOperationError) {
    super(
      cause.code,
      repaired
        ? 'Mint rejected a stale keyset; the snapshot has been refreshed, re-prepare the operation'
        : 'Mint rejected a stale keyset; refresh the snapshot (loadMint(true)) and re-prepare',
      { cause },
    );
    this.repaired = repaired;
    this.name = 'StaleKeysetError';
    Object.setPrototypeOf(this, StaleKeysetError.prototype);
  }
}

/**
 * True when `e` is a {@link MintOperationError}, including look-alikes by name + code.
 *
 * @remarks
 * Prefer this over `instanceof`, which misses errors thrown by another copy of this package (eg:
 * npm dedupe failure) or by a custom request layer declaring its own class. A
 * {@link StaleKeysetError} counts, under either copy.
 */
export function isMintOperationError(e: unknown): e is MintOperationError {
  if (e instanceof MintOperationError) return true;
  if (!(e instanceof Error) || !('code' in e)) return false;
  return e.name === 'MintOperationError' || e.name === 'StaleKeysetError';
}

/**
 * True when `e` is a mint operation error whose code is in `codes`.
 *
 * @remarks
 * Uses {@link isMintOperationError} to accept errors from other package copies or custom request
 * layers. Only the code is checked; messages are never matched. Unrecognized codes remain readable
 * on the error and can be checked by passing them in `codes`.
 */
export function hasMintErrorCode(e: unknown, codes: readonly number[]): boolean {
  return isMintOperationError(e) && codes.includes(e.code);
}

/**
 * True when the mint reports that the proofs are already spent.
 */
export function isProofsAlreadySpentError(e: unknown): e is MintOperationError & {
  code: typeof MintErrorCode.PROOFS_ALREADY_SPENT;
} {
  return hasMintErrorCode(e, [MintErrorCode.PROOFS_ALREADY_SPENT]);
}

/**
 * True when proofs, outputs or a quote are pending.
 */
export function isPendingError(e: unknown): e is MintOperationError & {
  code:
    | typeof MintErrorCode.PROOFS_PENDING
    | typeof MintErrorCode.OUTPUTS_PENDING
    | typeof MintErrorCode.QUOTE_PENDING;
} {
  return hasMintErrorCode(e, [
    MintErrorCode.PROOFS_PENDING,
    MintErrorCode.OUTPUTS_PENDING,
    MintErrorCode.QUOTE_PENDING,
  ]);
}

/**
 * True when outputs are already signed or a quote has already been issued.
 *
 * @remarks
 * A mint retry after a lost response can encounter either code, depending on whether the mint
 * checks outputs or quote state first. This does not recover the issued proofs.
 */
export function isAlreadyIssuedError(e: unknown): e is MintOperationError & {
  code: typeof MintErrorCode.OUTPUTS_ALREADY_SIGNED | typeof MintErrorCode.QUOTE_ALREADY_ISSUED;
} {
  return hasMintErrorCode(e, [
    MintErrorCode.OUTPUTS_ALREADY_SIGNED,
    MintErrorCode.QUOTE_ALREADY_ISSUED,
  ]);
}

/**
 * True when a quote has not been paid.
 */
export function isQuoteNotPaidError(e: unknown): e is MintOperationError & {
  code: typeof MintErrorCode.QUOTE_NOT_PAID;
} {
  return hasMintErrorCode(e, [MintErrorCode.QUOTE_NOT_PAID]);
}

/**
 * True when a quote has expired.
 */
export function isQuoteExpiredError(e: unknown): e is MintOperationError & {
  code: typeof MintErrorCode.QUOTE_EXPIRED;
} {
  return hasMintErrorCode(e, [MintErrorCode.QUOTE_EXPIRED]);
}

/**
 * True when a Lightning payment failed. Pending payments do not match.
 */
export function isPaymentFailedError(e: unknown): e is MintOperationError & {
  code: typeof MintErrorCode.LIGHTNING_PAYMENT_FAILED;
} {
  return hasMintErrorCode(e, [MintErrorCode.LIGHTNING_PAYMENT_FAILED]);
}

/**
 * True when the mint reports a NUT-21 clear auth or NUT-22 blind auth error.
 */
export function isAuthError(e: unknown): e is MintOperationError & {
  code:
    | typeof MintErrorCode.ENDPOINT_REQUIRES_CLEAR_AUTH
    | typeof MintErrorCode.CLEAR_AUTHENTICATION_FAILED
    | typeof MintErrorCode.ENDPOINT_REQUIRES_BLIND_AUTH
    | typeof MintErrorCode.BLIND_AUTHENTICATION_FAILED
    | typeof MintErrorCode.MAXIMUM_BAT_MINT_AMOUNT_EXCEEDED
    | typeof MintErrorCode.BAT_MINT_RATE_LIMIT_EXCEEDED;
} {
  return hasMintErrorCode(e, [
    MintErrorCode.ENDPOINT_REQUIRES_CLEAR_AUTH,
    MintErrorCode.CLEAR_AUTHENTICATION_FAILED,
    MintErrorCode.ENDPOINT_REQUIRES_BLIND_AUTH,
    MintErrorCode.BLIND_AUTHENTICATION_FAILED,
    MintErrorCode.MAXIMUM_BAT_MINT_AMOUNT_EXCEEDED,
    MintErrorCode.BAT_MINT_RATE_LIMIT_EXCEEDED,
  ]);
}

// Responses whose body could not be read or parsed, so the mint gave no usable answer.
const unusableResponses = new WeakSet<HttpResponseError>();

/**
 * Marks an error as a response with no usable body, for {@link classifyMintError}.
 *
 * @internal
 */
export function markUnusableResponse<T extends HttpResponseError>(e: T): T {
  unusableResponses.add(e);
  return e;
}

/**
 * Says whether a failed mint request was answered by the mint or found it unavailable.
 *
 * @remarks
 * `'refused'`: the mint answered with an error, eg a NUT error code or a 404; the code says why.
 * `'unavailable'`: no usable answer (network failure, timeout, 429, 5xx, or an unusable body, which
 * only cashu-ts's own request pipeline can mark); try later. `undefined` for anything else, eg a
 * caller's abort, a local error, or an error from another copy of cashu-ts.
 */
export function classifyMintError(error: unknown): 'refused' | 'unavailable' | undefined {
  if (error instanceof NetworkError) return 'unavailable';
  if (!(error instanceof HttpResponseError)) return undefined;
  if (unusableResponses.has(error) || error.status === 429 || error.status >= 500) {
    return 'unavailable';
  }
  return 'refused';
}
