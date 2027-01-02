/**
 * Cashu Wallet Class.
 *
 * @remarks
 * This is the instantiation point for the Cashu-TS library.
 */

import { type AuthProvider } from '../auth/AuthProvider';
import {
  schnorrSignDigest,
  schnorrVerifyDigest,
  findSigningKey,
  signP2PKProofs as cryptoSignP2PKProofs,
  hashToCurveHexForKeyset,
  assertSpendableVersion,
  isBlsKeyset,
  MAX_SUPPORTED_KEYSET_VERSION_BYTE,
  isP2PKSigAll,
  buildP2PKSigAllMessageV0,
  computeMessageDigest,
  assertSigAllInputs,
  parseSecret,
  attachHTLCPreimage,
  getHTLCWitnessPreimage,
  createSecretAndBlindingFactorDeriver,
  isNutrootSecret,
} from '../crypto';
// Internal transitional fallback — not part of crypto/index.ts
import { getPubKeyFromPrivKey, isValidSecpPubkey, normalizeSecpPubkey } from '../crypto/curve_secp';
import { serializeWitnessForMint } from '../crypto/NUT11';
import { mintQuoteDigest } from '../crypto/NUT20';
import {
  NUTROOT_NUMS_KEY,
  type KeyTrialCache,
  keyTrialCache,
  recoverReceiverKeyedSecretKey,
  verifyNutrootRequestTree,
  verifyNutrootSpendInfo,
  type NutrootOptions,
} from '../crypto/nutroot';
import { inputsForPayload, meltQuoteOutput } from '../crypto/transcript';
import { type Logger, NULL_LOGGER, fail, failIf, failIfNullish, safeCallback } from '../logger';
import { Mint } from '../mint';
import { Amount, type AmountLike } from '../model/Amount';
import {
  CallerAbortError,
  CTSError,
  InvalidScalarError,
  MeltChangeError,
  StaleKeysetError,
  UnknownKeysetError,
  isMintOperationError,
} from '../model/Errors';
import {
  lockOptionsOf,
  lockToNutrootOptions,
  p2pkToLockOptions,
  type CashuLockOptions,
} from '../model/lock';
import { MintInfo } from '../model/MintInfo';
import { OutputData, outputsForWire, type OutputDataLike } from '../model/OutputData';
import { DefaultOutputDataCreator, type OutputDataCreator } from '../model/OutputDataCreator';
import {
  type PaymentRequest,
  decodePaymentPayload,
  keysetVersionByteOf,
} from '../model/PaymentRequest';
import type {
  GetInfoResponse,
  MeltRequest,
  MeltQuoteBaseResponse,
  MeltQuoteGenericResponse,
  MeltQuoteBolt11Request,
  MeltQuoteBolt11Response,
  MeltQuoteBolt12Response,
  MeltQuoteOnchainResponse,
  MintRequest,
  MintResponse,
  MintQuoteBaseResponse,
  MintQuoteGenericResponse,
  MintQuoteBolt11Response,
  MintQuoteBolt12Response,
  MintQuoteOnchainResponse,
  MintQuoteBolt11Request,
  MintQuoteBolt12Request,
  SwapRequest,
} from '../model/types';
import type { SerializedBlindedMessage, SerializedBlindedSignature } from '../model/types/blinded';
import type { KeyChainCache } from '../model/types/keyset';
import { CheckStateEnum, type ProofState } from '../model/types/NUT07';
import { type BatchMintRequest, type Nut29Info } from '../model/types/NUT29';
import type { Proof, ProofLike } from '../model/types/proof';
import type { Token } from '../model/types/token';
import { BATCH_POOL_SIZE, runPool } from '../transport';
import type { RequestFetch, RequestFn, RequestLimiter } from '../transport';
import {
  ABSOLUTE_MAX_BATCH_SIZE,
  ABSOLUTE_MAX_ARRAY_LENGTH,
  bolt11AmountMsat,
  bytesToHex,
  hexToBytes,
  DEFAULT_MAX_ARRAY_LENGTH,
  MAX_SECRET_LENGTH,
  getDecodedToken,
  getDecodedTokenBinary,
  invoiceHasAmountInHRP,
  isRecord,
  SEED_BYTES,
  normalizeMeltPreimage,
  normalizeMintUrl,
  normalizeProofAmounts,
  verifyMintSignatures,
  verifyReceivedProofs,
  REPAIR_COOLDOWN_MS,
  splitAmount,
  sumProofs,
} from '../utils';
import { decodeUtf8Field, hasLoneSurrogate } from '../utils/bytes';
import { mapInChunks, yieldToEventLoop, YIELD_BUDGET_MS, YIELD_CHUNK_SIZE } from '../utils/chunked';
import type { ProofVerification, VerifyProofsOptions } from '../utils/verifyProofs';

import {
  assertQuoteUnit,
  definedOnly,
  ceilLog2,
  getKeepAmounts,
  orderOutputsForPayload,
  proofsFromRestoreResponse,
  scanProfile,
  stringifyOutputTypeForLog,
} from './_internal';
import {
  type CounterSource,
  EphemeralCounterSource,
  type OperationCounters,
  type CounterRange,
  quoteCounterKey,
} from './CounterSource';
import { KeyChain } from './KeyChain';
import { type Keyset } from './Keyset';
import { type LockBuilder, lockEncodeIssue } from './LockBuilder';
import {
  type NutrootWalletState,
  attachTransactionWitnesses,
  collectSpendInfoKeys,
  createQuoteLockKeyPair,
  dropTransactionWitnesses,
  prepareScriptPathSpends,
  planHashlockLeaves,
  proofSpendOptions,
  scanQuoteLockKey,
} from './nutroot';
import {
  assertCounterRange,
  assertCreatorOutputs,
  assertLockedOutputs,
  assertSuppliedOutputs,
  assertSecretIsLock,
  encodeLockFor,
} from './outputChecks';
import { selectProofsRotating, type SelectProofs } from './SelectProofs';
import {
  type MeltPreview,
  type OutputType,
  type OutputConfig,
  type SendConfig,
  type SendOfflineConfig,
  type ReceiveConfig,
  type MintProofsConfig,
  type MeltProofsConfig,
  type AbortOptions,
  type CompleteMeltOptions,
  type CompleteMintOptions,
  type CompleteSwapOptions,
  type MeltProofsResponse,
  type SendResponse,
  type ScriptPathPlan,
  type LeafSpendOption,
  type ProofSpendOptions,
  type MintQuoteSignRequest,
  type RestoreConfig,
  type BatchRestoreConfig,
  type RestoreAllConfig,
  type SecretsPolicy,
  type SwapPreview,
  type MintPreview,
  type BatchMintPreview,
  type PaymentRequestPayload,
} from './types';
import { WalletCounters } from './WalletCounters';
import { WalletEvents } from './WalletEvents';
import { WalletOps } from './WalletOps';

// model helpers

const PENDING_KEYSET_ID = '__PENDING__';

// A mint's clock can trail ours: an `after` leaf this recently opened may not be open there yet.
const AFTER_LEAF_CLOCK_MARGIN_S = 60;

// NUT-20 "Signature for mint request invalid"
const MINT_QUOTE_SIGNATURE_INVALID_CODE = 20008;
const BATCH_QUOTES_UNSIGNABLE =
  'Can not sign locked quotes without private key or sign callback (see recoverQuoteLockKey)';

/**
 * The complete-step options a one-shot send or receive config implies.
 */
function completeSwapOptionsFrom(
  config?: Pick<SendConfig, 'privkey' | 'scriptPath' | 'preimage'>,
): CompleteSwapOptions | undefined {
  const privkey = config?.privkey;
  const scriptPath = config?.scriptPath?.length ? config.scriptPath : undefined;
  const preimage = config?.preimage;
  if (privkey === undefined && !scriptPath && preimage === undefined) return undefined;
  return {
    ...(privkey !== undefined && { privkey }),
    ...(scriptPath && { scriptPath }),
    ...(preimage !== undefined && { preimage }),
  };
}

/**
 * The complete-step options a one-shot melt config implies.
 */
function completeMeltOptionsFrom(
  config?: Pick<MeltProofsConfig, 'privkey' | 'scriptPath'>,
): CompleteMeltOptions | undefined {
  const privkey = config?.privkey;
  const scriptPath = config?.scriptPath?.length ? config.scriptPath : undefined;
  if (privkey === undefined && !scriptPath) return undefined;
  return { ...(privkey !== undefined && { privkey }), ...(scriptPath && { scriptPath }) };
}

/**
 * True when a proof's DLEQ has all of `e`, `s` and `r`.
 */
function hasCompleteDleq(proof: Proof): boolean {
  return !!(proof.dleq?.r && proof.dleq.s && proof.dleq.e);
}

/**
 * One scanned counter range. `used` is proven by a SPENT state or a returned signature, and a used
 * range always names the last such counter.
 */
type ScanResult =
  | { proofs: Proof[]; used: false }
  | { proofs: Proof[]; lastCounterWithSignature: number; used: true };

/**
 * Class that represents a Cashu wallet.
 *
 * @remarks
 * This class should act as the entry point for this library. Can be instantiated with a mint
 * instance or mint url.
 * @example
 *
 * ```typescript
 * import { Wallet } from '@cashu/cashu-ts';
 * const wallet = new Wallet('http://localhost:3338', { unit: 'sat' });
 * await wallet.loadMint(); // Initialize mint info, keysets, and keys
 * // Wallet is now ready to use, eg:
 * const proofs = [...]; // your array of unspent proofs
 * const { keep, send } = await wallet.send(32, proofs);
 * ```
 */
class Wallet {
  /**
   * Mint instance - allows direct calls to the mint.
   */
  public readonly mint: Mint;
  /**
   * Entry point for the builder.
   *
   * @example
   *
   *     const { keep, send } = await wallet.ops
   *       .send(5, proofs)
   *       .asDeterministic() // counter: 0 = auto
   *       .keepAsRandom()
   *       .includeFees(true)
   *       .run();
   *
   *     const proofs = await wallet.ops
   *       .receive(token)
   *       .asDeterministic()
   *       .keyset(wallet.keysetId)
   *       .run();
   */
  public readonly ops: WalletOps;
  /**
   * Convenience wrapper for events.
   */
  public readonly on: WalletEvents;
  /**
   * Developer-friendly counters API.
   */
  public readonly counters: WalletCounters;
  private _keyChain: KeyChain;
  private _seed: Uint8Array | undefined = undefined;
  private _unit = 'sat';
  private _mintInfo: MintInfo | undefined = undefined;
  private _denominationTarget = 3;
  private _secretsPolicy: SecretsPolicy = 'auto';
  private _counterSource: CounterSource;
  private _boundKeysetId: string = PENDING_KEYSET_ID;
  private _pendingRepair: Promise<void> | null = null;
  private _lastRepairAt = 0;
  private _explicitBind: boolean = false;
  private _selectProofs: SelectProofs;
  private _outputDataCreator: OutputDataCreator;
  private _hashToCurve: (secret: string, keysetId: string) => string;
  private _requireSigDleq = false;
  private _strictCachedKeysets: boolean = false;
  private _logger: Logger;

  /**
   * Create a wallet for a given mint and unit. Call `loadMint` before use.
   *
   * Binding, if `options.keysetId` is omitted, the wallet binds to the cheapest active keyset for
   * this unit during `loadMint`.
   *
   * Caching, preload mint info and keychain data by calling `loadMintFromCache` after construction.
   *
   * The keychain stores all loaded keysets and filters query results by the wallet unit.
   *
   * Deterministic secrets, pass `bip39seed` and optionally `secretsPolicy`. Deterministic outputs
   * reserve counters from `counterSource`, or an ephemeral in memory source if not supplied.
   * `counterInit` seeds that ephemeral source and is ignored when `counterSource` is supplied.
   *
   * Splitting, `denominationTarget` guides proof splits, default is 3. Override coin selection with
   * `selectProofs` if needed. Logging defaults to a null logger.
   *
   * @param mint Mint instance or URL. `authProvider`, `customRequest`, `requestFetch`, `limiter`
   *   and `wsKeepaliveMs` configure the Mint built from a URL, so passing one with a Mint instance
   *   throws.
   * @param options Optional settings.
   * @param options.unit Wallet unit, default 'sat'.
   * @param options.keysetId Bind to this keyset id, else bind on `loadMint`.
   * @param options.bip39seed BIP39 seed for deterministic secrets, 64 bytes.
   * @param options.secretsPolicy Secrets policy, default 'auto'.
   * @param options.counterSource Counter source for deterministic outputs. If provided, this takes
   *   precedence over counterInit. Use when you need persistence across processes or devices.
   * @param options.counterInit Seed values for the built-in EphemeralCounterSource. Ignored if
   *   counterSource is also provided.
   * @param options.denominationTarget Target proofs per denomination, default 3.
   * @param options.selectProofs Custom proof selection function. Default: selectProofsRotating.
   * @param options.outputDataCreator Custom OutputDataCreator implementation. The canonical and
   *   maintained implementation is the default Noble Curves based behavior exposed by
   *   `OutputData.create*()`. Custom creators are an escape hatch for runtime-specific needs, and
   *   compatibility and maintenance are the integrator's responsibility.
   * @param options.hashToCurve Custom `Y = hash_to_curve(secret)` returning compressed hex, as
   *   `hashToCurveHexForKeyset` does: hash the secret string as UTF-8, except a v3 secret, which is
   *   a point in hex and hashes as its raw 33 bytes. The keyset id selects the curve (v3 `02…` ids
   *   are BLS12-381 G1, all others secp256k1). Use it to plug a WASM or native implementation: a
   *   restore scan hashes every counter it visits, and the pure JS BLS hash dominates that cost.
   *   Same support terms as `outputDataCreator`.
   * @param options.requireSigDleq Fail mint/swap/melt responses when the mint advertises NUT-12
   *   support but omits DLEQ proofs on returned blinded signatures. This is a fail-fast consistency
   *   check, not protection against a malicious mint already consuming inputs or payments.
   * @param options.strictCachedKeysets Never fetch keyset data inside operations; only the snapshot
   *   you load is used. Insufficient state throws the same typed errors as non-strict mode's
   *   terminal cases. Default false.
   * @param options.customRequest Custom mint request function. Use this to route all mint HTTP
   *   requests through runtime-specific transports such as OHTTP, Tor, native HTTP clients, or
   *   proxies. Only used when `mint` is passed as a URL string; pass a configured `Mint` instance
   *   when you need full control.
   * @param options.requestFetch Custom fetch-compatible transport for mint HTTP requests. Use this
   *   for per-wallet OHTTP, Tor, native HTTP clients, or proxies while preserving the default
   *   request pipeline. Ignored when `customRequest` is supplied.
   * @param options.limiter {@link RequestLimiter} for this wallet's mint requests, used in place of
   *   any global one. Ignored when `customRequest` is supplied.
   * @param options.logger Logger instance, default null logger.
   */
  constructor(
    mint: Mint | string,
    options?: {
      unit?: string;
      authProvider?: AuthProvider;
      keysetId?: string; // if omitted, wallet binds to cheapest in loadMint
      bip39seed?: Uint8Array;
      secretsPolicy?: SecretsPolicy; // optional, auto
      counterSource?: CounterSource; // optional, otherwise ephemeral
      counterInit?: Record<string, number>; // optional, starting "next" per keyset
      denominationTarget?: number;
      selectProofs?: SelectProofs; // optional override
      outputDataCreator?: OutputDataCreator;
      hashToCurve?: (secret: string, keysetId: string) => string;
      requireSigDleq?: boolean;
      strictCachedKeysets?: boolean;
      customRequest?: RequestFn;
      requestFetch?: RequestFetch;
      limiter?: RequestLimiter;
      logger?: Logger;
      /**
       * Probes the NUT-17 socket at this interval and drops it as an abnormal close when the mint
       * stops answering, so a half-open connection fails loudly (see `Mint`).
       */
      wsKeepaliveMs?: number;
    },
  ) {
    this.ops = new WalletOps(this);
    this.on = new WalletEvents(this);
    this._logger = options?.logger ?? NULL_LOGGER; // init early (seed can throw)
    this._selectProofs = options?.selectProofs ?? selectProofsRotating; // vital
    this._outputDataCreator = options?.outputDataCreator ?? new DefaultOutputDataCreator();
    for (const method of [
      'createLockedData',
      'createRandomData',
      'createDeterministicData',
      'createSingleDeterministicData',
    ] as const) {
      this.failIf(
        typeof this._outputDataCreator[method] !== 'function',
        `outputDataCreator must implement ${method}; see the v5 migration guide`,
      );
    }
    this._hashToCurve = options?.hashToCurve ?? hashToCurveHexForKeyset;
    if (typeof mint !== 'string') {
      // These configure the Mint the wallet builds, so a Mint instance would drop them unseen.
      for (const key of [
        'authProvider',
        'customRequest',
        'requestFetch',
        'limiter',
        'wsKeepaliveMs',
      ] as const) {
        this.failIf(
          options?.[key] !== undefined,
          `${key} needs a mint URL; set it on the Mint instance instead`,
        );
      }
    }
    this.mint =
      typeof mint === 'string'
        ? new Mint(mint, {
            authProvider: options?.authProvider,
            customRequest: options?.customRequest,
            requestFetch: options?.requestFetch,
            limiter: options?.limiter,
            logger: this._logger,
            wsKeepaliveMs: options?.wsKeepaliveMs,
          })
        : mint;
    this._unit = options?.unit ?? this._unit;
    this._boundKeysetId = options?.keysetId ?? this._boundKeysetId;
    this._explicitBind = options?.keysetId !== undefined;
    // Nullish means no seed; any other value must be one, so a falsy stand-in is not skipped.
    if (options?.bip39seed != null) {
      // failIf forwards this context to the logger, so pass the type, never the seed.
      this.failIf(
        !(options.bip39seed instanceof Uint8Array),
        'bip39seed must be a valid Uint8Array',
        { received: typeof options.bip39seed },
      );
      // Fail here rather than at the first derivation: a wallet on a seed NUT-13 will refuse is
      // broken, and the deriver's own guard would surface it mid-operation.
      this.failIf(
        options.bip39seed.length !== SEED_BYTES,
        `bip39seed must be ${SEED_BYTES} bytes`,
        { length: options.bip39seed.length },
      );
      // A private copy, so a caller clearing or reusing its buffer cannot change later outputs.
      this._seed = options.bip39seed.slice();
    }
    this._secretsPolicy = options?.secretsPolicy ?? this._secretsPolicy;
    if (options?.counterSource) {
      this._counterSource = options.counterSource;
    } else {
      this._counterSource = new EphemeralCounterSource(options?.counterInit);
    }
    this.counters = new WalletCounters(this._counterSource);
    this._keyChain = new KeyChain(this.mint, this._unit, this._logger);
    this._denominationTarget = options?.denominationTarget ?? this._denominationTarget;
    this._requireSigDleq = options?.requireSigDleq ?? this._requireSigDleq;
    this._strictCachedKeysets = options?.strictCachedKeysets ?? this._strictCachedKeysets;
  }

  // Convenience wrappers for "log and throw"
  private fail(message: string, context?: Record<string, unknown>): never {
    return fail(message, this._logger, context);
  }
  private failIf(
    condition: boolean,
    message: string,
    context?: Record<string, unknown>,
  ): asserts condition is false {
    return failIf(condition, message, this._logger, context);
  }
  private failIfNullish<T>(
    value: T,
    message: string,
    context?: Record<string, unknown>,
  ): asserts value is Exclude<T, null | undefined> {
    return failIfNullish(value, message, this._logger, context);
  }
  /**
   * NUT-29 params once loaded mint info advertises it for the method; undefined before mint info is
   * loaded, when the batch endpoints are assumed.
   *
   * @throws When loaded info omits NUT-29, or lists methods without this one.
   */
  private requireNut29(method: string, op: string, alternative: string): Nut29Info | undefined {
    const nut29 = this._mintInfo?.isSupported(29);
    if (nut29 === undefined) return undefined;
    const methods = nut29.params?.methods;
    this.failIf(
      !nut29.supported || (Array.isArray(methods) && !methods.includes(method)),
      `${op}: mint does not advertise NUT-29 for ${method}; use ${alternative} per quote`,
    );
    return nut29.params;
  }
  /**
   * Fails when a batch is over the mint's `max_batch_size`, or the internal cap before mint info is
   * loaded.
   */
  private assertBatchSize(count: number, nut29: Nut29Info | undefined, op: string): void {
    const limit = nut29?.max_batch_size ?? ABSOLUTE_MAX_BATCH_SIZE;
    const source =
      nut29?.max_batch_size != null ? `mint's advertised limit` : `cashu-ts internal cap`;
    this.failIf(count > limit, `${op}: batch size ${count} exceeds ${source} of ${limit}`);
  }
  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new CallerAbortError('Operation aborted by caller');
  }

  private requireSupport(op: 'mint' | 'melt', method: string): void {
    this.failIf(
      !this.getMintInfo().supportsMintMeltMethod(op, method, this._unit),
      `Mint does not support ${method} ${op} for unit '${this._unit}'`,
    );
  }
  private safeCallback<T>(
    cb: ((p: T) => void) | undefined,
    payload: T,
    context?: Record<string, unknown>,
  ): void {
    safeCallback(cb, payload, this._logger, context);
  }

  /**
   * Parses AmountLike to Amount.
   */
  private parseAmount(amount: AmountLike, op: string, allowZero = false): Amount {
    try {
      const parsed = Amount.from(amount);
      if (!allowZero) {
        this.failIf(parsed.isZero(), `Amount must be positive: ${parsed.toString()}`, {
          op,
          amount,
        });
      }
      return parsed;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this._logger.error(message, { op, amount });
      throw new CTSError(message, { cause: e });
    }
  }

  /**
   * Load mint information, keysets, and keys.
   *
   * @remarks
   * Must be called before other methods, unless loading from cache (`loadMintFromCache`). With
   * `forceRefresh`, metadata refreshes, held keys are kept, and an auto-bound wallet re-applies
   * cheapest-keyset selection on every refresh; pinned wallets stay pinned.
   * @param options `true` or `{ forceRefresh: true }` re-fetches data even if the wallet or its
   *   `Mint` already holds it. `signal` aborts the requests.
   * @throws If fetching mint info, keysets, or keys fails.
   */
  async loadMint(options?: boolean | (AbortOptions & { forceRefresh?: boolean })): Promise<void> {
    // An earlier v5 build took the signal as a second argument, which would now be ignored.
    this.failIf(
      arguments.length > 1 ||
        (options != null && typeof options !== 'boolean' && !isRecord(options)),
      'loadMint takes true or one options object: { forceRefresh, signal }',
    );
    const opts = typeof options === 'object' && options !== null ? options : {};
    const forceRefresh = typeof options === 'boolean' ? options : opts.forceRefresh;
    this.throwIfAborted(opts.signal);
    const promises = [];

    // Load mint info
    promises.push(
      this.mint.fetchMintInfo({ ...opts, forceRefresh }).then((info) => {
        this._mintInfo = info;
        return null;
      }),
    );

    // Load KeyChain
    promises.push(this._keyChain.init(forceRefresh));

    await Promise.all(promises);
    this.finishInit();
  }

  /**
   * Load mint information, keysets, and keys from cached data.
   *
   * @remarks
   * Use this when you already have cached mint info and keychain cache and want to avoid network
   * calls.
   *
   * The `cache` argument should usually come from `wallet.keyChain.cache`.
   */
  loadMintFromCache(mintInfo: GetInfoResponse, cache: KeyChainCache): void {
    // The keychain load is the step that can reject the cache, so it goes first and a rejected
    // cache leaves the wallet untouched.
    this._keyChain.loadFromCache(cache);
    this._mintInfo = new MintInfo(mintInfo, this._logger);
    this.mint.setMintInfo(this._mintInfo);
    this.finishInit();
  }

  /**
   * Finishes wiring up the wallet instance and checks we are "Go for launch".
   */
  private finishInit(): void {
    // A per-keyset summary; the full cache with every key is `wallet.keyChain.cache`.
    const { keysets, mintUrl, savedAt } = this._keyChain.cache;
    this._logger.debug('KeyChain loaded', {
      mintUrl,
      savedAt,
      keysets: keysets.map((k) => ({
        id: k.id,
        unit: k.unit,
        active: k.active,
        fee: k.input_fee_ppk,
        keys: k.keys ? Object.keys(k.keys).length : 0,
      })),
    });

    // Go Keychain?
    if (this._boundKeysetId === PENDING_KEYSET_ID) {
      try {
        // Bind the cheapest active keyset
        this._boundKeysetId = this._keyChain.getCheapestKeyset().id;
      } catch (e) {
        // Edge case: mint has no active keysets, so leave wallet unbound
        // May happen if a mint is closing down and unwinding liabilities
        this._logger.warn('No active keyset available, wallet remains unbound', {
          unit: this._unit,
          err: (e as Error).message,
        });
      }
    } else if (this._explicitBind) {
      // Keyset ID was pinned by the caller, so ensure it exists and unit
      // matches, but do NOT require keys yet. It may be an inactive keyset for
      // restore, and if so, keys will be fetched async later.
      const k = this._keyChain.getKeyset(this._boundKeysetId);
      this.failIf(k.unit !== this._unit, 'Keyset unit does not match wallet unit', {
        keyset: k.id,
        unit: k.unit,
        walletUnit: this._unit,
      });
      assertSpendableVersion(k.id, this._logger);
    } else {
      // Auto-bound: re-apply keyset selection so the binding tracks mint truth.
      // getCheapestKeyset prefers the newest version, then lowest fee, then latest expiry.
      const current = this._keyChain.hasKeyset(this._boundKeysetId)
        ? this._keyChain.getKeyset(this._boundKeysetId)
        : undefined;
      try {
        const next = this._keyChain.getCheapestKeyset().id;
        if (next !== this._boundKeysetId) {
          this._boundKeysetId = next;
          this._logger.info('Wallet rebound to cheapest active keyset after refresh', {
            keysetId: next,
          });
        }
      } catch (e) {
        // No active replacement: keep a still-known binding (melt stays possible),
        // unbind only if the keyset vanished from the mint entirely.
        if (!current) {
          this._boundKeysetId = PENDING_KEYSET_ID;
        }
        this._logger.warn('No active keyset available after refresh', {
          unit: this._unit,
          err: (e as Error).message,
        });
      }
    }

    // Go Mintinfo?
    this.getMintInfo();
  }

  // -----------------------------------------------------------------
  // Section: Getters
  // -----------------------------------------------------------------

  /**
   * Get the wallet's KeyChain.
   *
   * @returns The Keychain.
   */
  get keyChain(): KeyChain {
    return this._keyChain;
  }

  /**
   * Get the wallet's unit.
   *
   * @returns The unit (e.g., 'sat').
   */
  get unit(): string {
    return this._unit;
  }

  /**
   * Get information about the mint.
   *
   * @remarks
   * Returns cached mint info. Call `loadMint` first to initialize the wallet.
   * @returns Mint info.
   * @throws If mint info is not initialized.
   */
  getMintInfo(): MintInfo {
    this.failIfNullish(
      this._mintInfo,
      'Mint info not initialized; call loadMint or loadMintFromCache first',
    );
    return this._mintInfo;
  }

  /**
   * NUT-06: the mint's advertised cap on the length of any array in a request, used to size the
   * NUT-07 state check and NUT-09 restore batches. Falls back to the library default until mint
   * info is loaded.
   */
  private get maxArrayLength(): number {
    return this._mintInfo?.maxArrayLength ?? DEFAULT_MAX_ARRAY_LENGTH;
  }

  /**
   * The keyset ID bound to this wallet instance.
   */
  get keysetId(): string {
    // Initialization permits an unbound wallet for restore; surface the selection error on use.
    if (this._boundKeysetId === PENDING_KEYSET_ID && this._mintInfo) {
      try {
        this._keyChain.getCheapestKeyset();
      } catch (e) {
        this.fail(`Wallet has no bound keyset: ${(e as Error).message}`);
      }
    }
    this.failIf(
      this._boundKeysetId === PENDING_KEYSET_ID,
      'Wallet has no bound keyset. The mint may have no active keysets, or wallet was not initialized via loadMint or loadMintFromCache',
    );
    return this._boundKeysetId;
  }

  /**
   * Gets the requested keyset or the keyset bound to the wallet.
   *
   * @remarks
   * This method enforces wallet policies. If `id` is omitted, it returns the keyset bound to this
   * wallet, including validation that:
   *
   * - The keyset exists in the keychain,
   * - The unit matches the wallet's unit,
   * - Keys are loaded for that keyset.
   *
   * Contrast with `keyChain.getKeyset(id?)`, which, when called without an id, returns the cheapest
   * active keyset for the unit, ignoring the wallet binding.
   * @param id Optional keyset id to resolve. If omitted, the wallet's bound keyset is used.
   * @returns The resolved `Keyset`.
   * @throws If the keyset is not found, has no keys, or its unit differs from the wallet.
   */
  public getKeyset(id?: string): Keyset {
    const keyset = this._keyChain.getKeyset(id === undefined ? this.keysetId : id);
    this.failIf(keyset.unit !== this._unit, 'Keyset unit does not match wallet unit', {
      keyset: keyset.id,
      unit: keyset.unit,
      walletUnit: this._unit,
    });
    assertSpendableVersion(keyset.id, this._logger);
    this.failIf(!keyset.hasKeys, 'Keyset has no keys loaded', { keyset: keyset.id });
    return keyset;
  }

  /**
   * Resolves the keyset used to create new proofs, enforcing the output policy.
   *
   * @remarks
   * Legacy (pre-v1, base64-id) keysets may be spent and restored, but never used to create new
   * proofs. Inactive keysets are rejected per NUT-02, the mint would refuse to sign outputs on
   * them, so fail fast here. Unknown hex versions are rejected by `getKeyset` before checking
   * whether keys are loaded.
   *
   * Only the prepare-side ops use this gate. The `complete*` ops use plain `getKeyset` as the mint
   * will have signed.
   * @param id Optional keyset id to resolve. If omitted, the wallet's bound keyset is used.
   * @returns The resolved `Keyset`.
   * @throws If the keyset fails `getKeyset` validation, has a legacy (non-hex) id, or is inactive.
   */
  private getOutputKeyset(id?: string): Keyset {
    const keyset = this.getKeyset(id);
    this.failIf(!keyset.hasHexId, 'Legacy keyset cannot be used to create new proofs', {
      keyset: keyset.id,
    });
    this.failIf(!keyset.isActive, 'Inactive keyset cannot be used to create new proofs', {
      keyset: keyset.id,
    });
    return keyset;
  }

  /**
   * Whether a mint request's outputs sit on a v3 keyset, which selects the quote signing rule.
   *
   * @remarks
   * Chosen from the outputs, not the wallet keyset: custom data may name another. NUT-04 forbids
   * pre-v3 outputs in a v3 mint request; several v3 keysets are fine.
   */
  private mintsOntoV3(outputs: SerializedBlindedMessage[]): boolean {
    const v3 = outputs.some((o) => isBlsKeyset(o.id));
    this.failIf(
      v3 && !outputs.every((o) => isBlsKeyset(o.id)),
      'A mint request with a v3 output cannot have pre-v3 outputs (NUT-04)',
    );
    return v3;
  }

  /**
   * Make the snapshot usable for these keyset ids, without running an operation.
   *
   * @remarks
   * Repairs unknown ids with one `loadMint(true)` and loads any missing keys. An explicit call is
   * the consumer's own request, so it ignores `strictCachedKeysets` and the internal repair rate
   * limit. It emits no `keychainUpdated`: persist `keyChain.cache` yourself afterwards, as with
   * `loadMint`, and after a throw too, since keys for the other ids may still have landed. Aimed at
   * integrations that verify proofs without running wallet ops.
   * @param ids Keyset ids to make operable. Undefined entries are ignored.
   * @throws {@link UnknownKeysetError} For an id the mint does not know, or if the refresh fails.
   * @throws {@link CTSError} If the wallet has never loaded mint info, or if several key fetches
   *   fail, with the individual failures as `cause`. A lone failure is rethrown as-is.
   */
  public async ensureOperableKeysets(ids: Array<string | undefined>): Promise<void> {
    this.failIf(!Array.isArray(ids), 'ensureOperableKeysets: ids must be an array');
    this.failIf(
      !this._mintInfo,
      'Mint info not initialized; call loadMint or loadMintFromCache first',
    );
    return this._ensureOperableKeysets(ids, { implicit: false });
  }

  /**
   * Start, or join, the shared snapshot repair refresh.
   *
   * @remarks
   * Returns null when an implicit repair falls inside the cooldown window, which the caller must
   * treat as terminal. A repair already in flight is always joined, cooldown or not, so concurrent
   * ops still share one refresh. The window covers implicit repairs only: an explicit one neither
   * waits for it nor starts it, so a consumer's call never suppresses the wallet's own repair.
   */
  private startRepair(implicit: boolean): Promise<void> | null {
    if (this._pendingRepair) {
      return this._pendingRepair;
    }
    if (implicit) {
      if (Date.now() - this._lastRepairAt < REPAIR_COOLDOWN_MS) {
        return null;
      }
      this._lastRepairAt = Date.now();
    }
    this._pendingRepair = this.loadMint(true).finally(() => {
      this._pendingRepair = null;
    });
    return this._pendingRepair;
  }

  /**
   * Make the keychain usable for these keyset ids, at op entry or where the ids first become known.
   *
   * @remarks
   * Unknown ids repair once via `loadMint(true)`, throwing {@link UnknownKeysetError} with
   * `refreshed: true` if still unknown; known-but-keyless ids get keys fetched unless
   * `opts.fetchKeys` is false, which spend-side ops pass because their inputs need only the
   * keyset's fee metadata, never its keys. Calls left without an answer (strict mode, rate limited,
   * failed refresh) throw it with `refreshed: false`. Implicit (op-driven) calls honor
   * `strictCachedKeysets`, where unknown ids throw immediately and keyless ids are left for the
   * caller, and the repair cooldown, and emit `keychainUpdated` for anything they change. Explicit
   * calls do the full pass and emit nothing: the consumer who asked persists the cache.
   */
  private async _ensureOperableKeysets(
    ids: Array<string | undefined>,
    opts: { implicit: boolean; fetchKeys?: boolean },
  ): Promise<void> {
    // Never-loaded wallet: an empty keychain is not rotation evidence. Let the op's own
    // assertions report initialization instead of a hidden loadMint(true) here.
    if (!this._mintInfo) {
      return;
    }

    const wanted = [...new Set(ids.filter((id): id is string => !!id))];

    if (opts.implicit && this._strictCachedKeysets) {
      const strictUnknown = wanted.filter((id) => !this._keyChain.hasKeyset(id));
      if (strictUnknown.length > 0) {
        throw new UnknownKeysetError(strictUnknown[0]); // not refreshed: strict never asks the mint
      }
      return; // no backfill: downstream key checks report keyless keysets
    }

    const unknown = wanted.filter((id) => !this._keyChain.hasKeyset(id));
    let changed = false;

    if (unknown.length > 0) {
      const repair = this.startRepair(opts.implicit);
      if (!repair) {
        // Rate limited: terminal for this op, and not refreshed, so the id may well be genuine.
        throw new UnknownKeysetError(unknown[0]);
      }
      try {
        await repair;
      } catch (e) {
        throw new UnknownKeysetError(unknown[0], { cause: e });
      }
      changed = true;
      const still = unknown.filter((id) => !this._keyChain.hasKeyset(id));
      if (still.length > 0) {
        // The refresh itself succeeded and is worth persisting before we fail the op.
        if (opts.implicit) {
          this.on._emitKeychainUpdated();
        }
        throw new UnknownKeysetError(still[0], { refreshed: true });
      }
    }

    const keyless =
      opts.fetchKeys === false
        ? []
        : wanted.filter(
            (id) => this._keyChain.isUnitKeyset(id) && !this._keyChain.getKeyset(id).hasKeys,
          );
    if (keyless.length > 0) {
      // allSettled, not all: a sibling failure must not hide the keys that did land, or the
      // consumer never learns to persist them and refetches on every op.
      const fetches = await Promise.allSettled(
        keyless.map((id) => this._keyChain.ensureKeysetKeys(id)),
      );
      const failed = fetches.filter((f): f is PromiseRejectedResult => f.status === 'rejected');
      if (failed.length < fetches.length) {
        changed = true;
      }
      if (failed.length > 0) {
        if (changed && opts.implicit) {
          // Whatever landed (a repair above, or a sibling fetch) is worth persisting first.
          this.on._emitKeychainUpdated();
        }
        if (failed.length === 1) {
          throw failed[0].reason;
        }
        throw new CTSError(`Could not load keys for ${failed.length} keysets`, {
          cause: failed.map((f): unknown => f.reason),
        });
      }
    }

    // Explicit callers get no event: they asked for the change, so they persist the cache.
    if (changed && opts.implicit) {
      this.on._emitKeychainUpdated();
    }
  }

  /**
   * Refresh the snapshot after the mint rejected a keyset the wallet considered current.
   *
   * @returns True when the refresh ran, so the caller's operation is worth running again.
   */
  private async repairStaleSnapshot(): Promise<boolean> {
    if (this._strictCachedKeysets) {
      return false; // the snapshot is the consumer's to manage
    }
    const repair = this.startRepair(true);
    if (!repair) {
      return false; // rate limited
    }
    try {
      await repair;
    } catch (e) {
      this._logger.warn('Snapshot refresh after a mint keyset rejection failed', {
        err: (e as Error).message,
      });
      return false;
    }
    this.on._emitKeychainUpdated();
    return true;
  }

  /**
   * Run a mint request, treating a keyset rejection as evidence the snapshot is stale.
   *
   * @remarks
   * Repairs the snapshot once and rethrows as {@link StaleKeysetError}. Nothing retries: the outputs
   * were built on the rejected keyset, so the caller runs the operation again.
   */
  private async withStaleKeysetRepair<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (e) {
      // NUT-00 reserves 12xxx for keyset errors (12001 unknown, 12002 inactive, 12003 expired).
      // Mints that answer without a structured code are unaffected, as are look-alike errors from
      // a custom request layer whose `code` is not a finite number (`Number(undefined)` is NaN):
      // every range comparison against those is false, so check before comparing.
      if (
        !isMintOperationError(e) ||
        !Number.isFinite(e.code) ||
        e.code < 12000 ||
        e.code >= 13000
      ) {
        throw e;
      }
      throw new StaleKeysetError(await this.repairStaleSnapshot(), e);
    }
  }

  /**
   * Asserts the mint has at least one usable (active, hex-id, keyed) keyset for the wallet's unit
   * before requesting a mint quote — a paid quote could otherwise never be redeemed for proofs.
   *
   * @param op Operation name for the error message.
   * @throws If the keychain is uninitialized or has no usable active keyset for the unit.
   */
  private requireMintableKeyset(op: string): void {
    try {
      this._keyChain.getCheapestKeyset();
    } catch (e) {
      this.fail(
        `${op}: no active keyset for unit '${this._unit}' — a paid mint quote could not be redeemed. ${(e as Error).message}`,
        { reason: (e as Error).message },
      );
    }
  }

  public get logger(): Logger {
    return this._logger;
  }

  // -----------------------------------------------------------------
  // Section: Counters
  // -----------------------------------------------------------------

  private async reserveFor(keysetId: string, totalOutputs: number): Promise<CounterRange> {
    if (totalOutputs <= 0) return { start: 0, count: 0 };
    return this._counterSource.reserve(keysetId, totalOutputs);
  }

  private countersNeeded(ot: OutputType): number {
    if (ot.type !== 'deterministic' || ot.counter !== 0) return 0;
    return (ot.denominations ?? []).length;
  }

  private async addCountersToOutputTypes(
    keysetId: string,
    ...outputTypes: OutputType[]
  ): Promise<{ outputTypes: OutputType[]; used?: OperationCounters }> {
    // Get all outputTypes with a manual counter and denominations set.
    const manual = outputTypes.filter(
      (ot): ot is Extract<OutputType, { type: 'deterministic' }> =>
        ot.type === 'deterministic' && ot.counter > 0 && (ot.denominations?.length ?? 0) > 0,
    );

    // Reject if manual ranges overlap
    if (manual.length > 1) {
      const ranges = manual
        .map((ot) => ({
          start: ot.counter,
          end: ot.counter + ot.denominations!.length, // exclusive
        }))
        .sort((a, b) => a.start - b.start);
      for (let i = 1; i < ranges.length; i++) {
        this.failIf(ranges[i].start < ranges[i - 1].end, 'Manual counter ranges overlap', {
          keysetId,
          prev: ranges[i - 1],
          cur: ranges[i],
        });
      }
    }

    // Claim the manual range up front. Bumping the cursor afterwards would leave a window
    // for a concurrent auto reservation to hand out counters inside the range, and the bump
    // would then silently do nothing because the cursor had already moved past it.
    let claimed: OperationCounters | undefined;
    if (manual.length > 0) {
      const minManualStart = Math.min(...manual.map((ot) => ot.counter));
      const maxManualEnd = Math.max(...manual.map((ot) => ot.counter + ot.denominations!.length));

      await this._counterSource.reserveAt(keysetId, minManualStart, maxManualEnd - minManualStart);
      claimed = {
        counterKey: keysetId,
        start: minManualStart,
        count: maxManualEnd - minManualStart,
        next: maxManualEnd,
      };
      this._logger.debug('Counter source claimed manual deterministic range', {
        keysetId,
        minManualStart,
        maxManualEnd,
      });
    }

    // Reserve counters for deterministic outputTypes with auto counter (counter===0))
    const total = outputTypes.reduce((n, ot) => n + this.countersNeeded(ot), 0);
    if (total === 0) {
      // With no auto reservation to follow, the claimed range is what moved the cursor.
      if (claimed) this.on._emitCountersReserved(claimed);
      return { outputTypes, used: claimed };
    }

    const range = await this.reserveFor(keysetId, total);
    let cursor = range.start;

    const patched = outputTypes.map((ot): OutputType => {
      if (ot.type === 'deterministic' && ot.counter === 0) {
        const need = ot.denominations?.length ?? 0;
        if (need > 0) {
          const patched: typeof ot = { ...ot, counter: cursor };
          cursor += need;
          return patched;
        }
      }
      return ot;
    });

    // Fire event after successful reservation (wallet does not await handlers)
    const used: OperationCounters = {
      counterKey: keysetId,
      start: range.start,
      count: range.count,
      next: range.start + range.count,
    };
    this.on._emitCountersReserved(used);
    return { outputTypes: patched, used };
  }

  /**
   * Bind this wallet to a specific keyset id.
   *
   * @remarks
   * This changes the default keyset used by all operations that do not explicitly pass a keysetId.
   * The method validates that the keyset exists in the keychain, matches the wallet unit, and has
   * keys loaded.
   *
   * Typical uses:
   *
   * 1. After loadMint, to pin the wallet to a particular active keyset.
   * 2. After a refresh, to rebind deliberately rather than falling back to cheapest.
   *
   * @param id The keyset identifier to bind to.
   * @throws If keyset not found, if it has no keys loaded, or if its unit is not the wallet unit.
   */
  public bindKeyset(id: string): void {
    const ks = this._keyChain.getKeyset(id);
    this.failIf(ks.unit !== this._unit, 'Keyset unit does not match wallet unit', {
      keyset: ks.id,
      unit: ks.unit,
      walletUnit: this._unit,
    });
    // Before the keys check: a keyset this build cannot spend has no keys either, and "no keys
    // loaded" reads as a mint problem rather than a version gap.
    assertSpendableVersion(ks.id, this._logger);
    this.failIf(!ks.hasKeys, 'Keyset has no keys loaded', { keyset: ks.id });
    this._boundKeysetId = ks.id;
    this._explicitBind = true;
    this._logger.debug('Wallet bound to keyset', {
      keysetId: ks.id,
      unit: ks.unit,
      feePPK: ks.fee,
    });
  }

  /**
   * Creates a new Wallet bound to a different keyset, sharing the same CounterSource.
   *
   * Use this to operate on multiple keysets concurrently without mutating your original wallet.
   * Counters remain monotonic across instances because the same CounterSource is reused.
   *
   * Do NOT pass a fresh CounterSource for the same seed unless you know exactly why. Reusing
   * counters can recreate secrets that a mint will reject.
   *
   * @param id The keyset identifier to bind to.
   * @throws If keyset not found, if it has no keys loaded, or if its unit is not the wallet unit.
   */
  public withKeyset(id: string, opts?: { counterSource?: CounterSource }): Wallet {
    const newWallet = new Wallet(this.mint, {
      unit: this._unit,
      keysetId: id,
      bip39seed: this._seed,
      secretsPolicy: this._secretsPolicy,
      denominationTarget: this._denominationTarget,
      selectProofs: this._selectProofs,
      outputDataCreator: this._outputDataCreator,
      hashToCurve: this._hashToCurve,
      requireSigDleq: this._requireSigDleq,
      logger: this._logger,
      counterSource: opts?.counterSource ?? this._counterSource,
      strictCachedKeysets: this._strictCachedKeysets,
    });
    // Share our MintInfo rather than rebuild it from `cache`, which would also replace the shared
    // Mint's copy.
    newWallet._keyChain.loadFromCache(this._keyChain.cache);
    newWallet._mintInfo = this.getMintInfo();
    newWallet.finishInit();
    return newWallet;
  }

  /**
   * Returns the default OutputType for this wallet, based on its configured secrets policy
   * (options?.secretsPolicy) and seed state.
   *
   * - If the secrets policy is 'random', returns { type: 'random' }.
   * - If the policy is 'deterministic', requires a seed and returns { type: 'deterministic', counter:
   *   0 }. Counter 0 is a flag meaning "auto-increment from current state".
   * - If no explicit policy is set, falls back to:
   *
   *   - Deterministic if a seed is present.
   *   - Random if no seed is present.
   *
   * @returns An OutputType object describing the default output strategy.
   * @throws Error if the policy is 'deterministic' but no seed has been set.
   */
  public defaultOutputType(): OutputType {
    if (this._secretsPolicy === 'random') return { type: 'random' };
    if (this._secretsPolicy === 'deterministic') {
      this.failIfNullish(this._seed, 'Deterministic policy requires a seed');
      return { type: 'deterministic', counter: 0 }; // 0 = auto flag
    }
    return this._seed ? { type: 'deterministic', counter: 0 } : { type: 'random' };
  }

  // -----------------------------------------------------------------
  // Section: Output Creation
  // -----------------------------------------------------------------

  /**
   * Configures output denominations with fee adjustments and optimization.
   *
   * @remarks
   * If 'custom' outputType, data outputs MUST sum to the amount. Other outputTypes may supply
   * denominations. If no denominations are passed in, they will be calculated based on proofsWeHave
   * or the default split. If partial denominations are passed in, the balance will be added using
   * default split. Additional denominations to cover fees will then be added if required.
   * @param amount The total amount for outputs.
   * @param keyset The mint keyset.
   * @param outputType The output configuration.
   * @param includeFees Whether to include swap fees in the output amount.
   * @param proofsWeHave Optional proofs for optimizing denomination splitting.
   * @returns OutputType with required denominations.
   */
  private configureOutputs(
    amount: AmountLike,
    keyset: Keyset,
    outputType: OutputType,
    includeFees: boolean = false,
    proofsWeHave: Array<Pick<ProofLike, 'amount'>> = [],
  ): OutputType {
    let newAmount = this.parseAmount(amount, 'configureOutputs', true);
    const normalizedProofsWeHave = proofsWeHave.map((p) => ({ amount: Amount.from(p.amount) }));

    // Custom outputs don't have automatic optimizations or fee inclusion)
    if (outputType.type === 'custom') {
      this.failIf(includeFees, 'The custom OutputType does not support automatic fee inclusion');

      // Validate sum early, as no denominations to fill
      const customTotal = this.parseAmount(
        OutputData.sumOutputAmounts(outputType.data),
        'configureOutputs.customTotal',
        true,
      );
      this.failIf(
        !customTotal.equals(newAmount),
        `Custom output data total (${customTotal.toString()}) does not match amount (${newAmount.toString()})`,
      );
      // Custom data names its own keyset per output; check each is usable before anything is spent.
      for (const d of outputType.data) {
        this.getOutputKeyset(d.blindedMessage.id);
      }
      return outputType;
    }

    // Start with any denominations provided.
    // Note: These MAY be partial ("give me a [16,8], anything for the rest")
    // We will complete the denomination set before we are done.
    let denominations = outputType.denominations ?? [];

    // If no denominations, but proofsWeHave was provided - optimize
    // to get around _denominationTarget proofs of each denomination.
    if (denominations.length === 0 && normalizedProofsWeHave.length > 0) {
      denominations = getKeepAmounts(
        normalizedProofsWeHave,
        newAmount,
        keyset.keys,
        this._denominationTarget,
      );
    }

    // Fill in any missing denominations with default split.
    // NOTE: If we have to fill, the result will be in ASC order.
    // Original order is only maintained for exact denomination sets.
    denominations = splitAmount(newAmount, keyset.keys, denominations);

    // If includeFees, we create additional output amounts to cover the
    // fee the receiver will pay when they spend the proofs (ie sender pays fees)
    if (includeFees) {
      const receiveFeeAmounts = this.receiveFeeAmounts(denominations.length, keyset);
      newAmount = newAmount.add(Amount.sum(receiveFeeAmounts));
      denominations = [...denominations, ...receiveFeeAmounts];
    }
    return { ...outputType, denominations };
  }

  /**
   * Extra denominations that cover the input fee for spending `nOutputs` outputs plus themselves.
   *
   * Iterates until the fee is stable, since fee outputs also incur fees.
   */
  private receiveFeeAmounts(nOutputs: number, keyset: Keyset): Amount[] {
    // Bound the +1 convergence; any realistic keyset converges in a few dozen steps.
    const maxIters = 4_096;
    let receiveFee = this.getFeesForKeyset(nOutputs, keyset.id);
    let receiveFeeAmounts = splitAmount(receiveFee, keyset.keys);
    let iters = 0;
    while (
      this.getFeesForKeyset(nOutputs + receiveFeeAmounts.length, keyset.id).greaterThan(receiveFee)
    ) {
      if (iters++ > maxIters) {
        throw new CTSError(
          `Fee calculation for keyset ${keyset.id} did not converge (input_fee_ppk too high for its denominations)`,
        );
      }
      receiveFee = receiveFee.add(1);
      receiveFeeAmounts = splitAmount(receiveFee, keyset.keys);
    }
    return receiveFeeAmounts;
  }

  /**
   * Sum total implied by a prepared OutputType.
   *
   * Note: Empty denomination is valid (e.g: zero change).
   */
  private preparedTotal(ot: OutputType): Amount {
    if (ot.type === 'custom') return OutputData.sumOutputAmounts(ot.data);
    const denoms = ot.denominations ?? [];
    return Amount.sum(denoms);
  }

  /**
   * Generates blinded messages based on the specified output type.
   *
   * @param amount The total amount for outputs.
   * @param keyset The mint keys.
   * @param outputType The output configuration.
   * @returns Prepared output data.
   */
  private createOutputData(
    amount: AmountLike,
    keyset: Keyset,
    outputType: OutputType,
  ): OutputDataLike[] {
    const outputAmount = this.parseAmount(amount, 'createOutputData', true); // allow zero
    if (
      // 'custom' OutputType has no denominations. Every other OutputType does.
      // so let's sanity check those were filled properly (eg: configureOutputs)
      'custom' != outputType.type &&
      outputType.denominations &&
      outputType.denominations.length > 0
    ) {
      const splitSum = Amount.sum(outputType.denominations);
      this.failIf(
        !splitSum.equals(outputAmount),
        'Denominations do not sum to the expected amount',
        {
          splitSum: splitSum.toString(),
          expected: outputAmount.toString(),
        },
      );
    }
    let outputData: OutputDataLike[];
    // What a creator is asked for, worked out before it runs, to check what it returns.
    const split = () =>
      splitAmount(
        outputAmount,
        keyset.keys,
        'denominations' in outputType ? outputType.denominations : undefined,
      );
    switch (outputType.type) {
      case 'random': {
        const amounts = split();
        outputData = this._outputDataCreator.createRandomData(
          outputAmount,
          keyset,
          outputType.denominations,
        );
        assertCreatorOutputs('createRandomData', keyset.id, amounts, outputData, this._logger);
        break;
      }
      case 'deterministic':
        this.failIfNullish(
          this._seed,
          'Deterministic outputs require a seed configured in the wallet',
        );
        {
          const amounts = split();
          assertCounterRange(outputType.counter, amounts.length, this._logger);
          outputData = this._outputDataCreator.createDeterministicData(
            outputAmount,
            this._seed,
            outputType.counter,
            keyset,
            outputType.denominations,
          );
          const method = 'createDeterministicData';
          assertCreatorOutputs(method, keyset.id, amounts, outputData, this._logger);
        }
        break;
      case 'lock':
        // The one place the keyset version is known: semantic lock options encode here, so
        // consumers never pick an encoding. Inexpressible shapes refuse naming the reason.
        // A mint signs a lock blind and reads it only at spend time, so a kind it does not
        // support spends as a bearer proof (NUT-10). v3 keysets enforce locks by construction.
        {
          const [refusal] = this.lockMintRefusals(outputType.options, keyset.id);
          this.failIf(refusal !== undefined, refusal);
        }
        // Allowed for testing, but the refund path (or anyone, with no refund keys) can spend now.
        if (
          outputType.options.locktime !== undefined &&
          outputType.options.locktime <= Math.floor(Date.now() / 1000)
        ) {
          this._logger.warn('Lock locktime is not in the future', {
            locktime: outputType.options.locktime,
          });
        }
        {
          const expected = encodeLockFor(outputType.options, keyset.id);
          const amounts = split();
          outputData = this._outputDataCreator.createLockedData(
            outputType.options,
            outputAmount,
            keyset,
            outputType.denominations,
          );
          assertCreatorOutputs('createLockedData', keyset.id, amounts, outputData, this._logger);
          assertLockedOutputs(expected, outputData, this._logger);
        }
        break;
      case 'factory': {
        const factorySplit = splitAmount(outputAmount, keyset.keys, outputType.denominations);
        outputData = factorySplit.map((a) => outputType.factory(a, keyset));
        assertSuppliedOutputs('factory', outputData, this._logger);
        break;
      }
      case 'custom': {
        outputData = outputType.data;
        const customTotal = this.parseAmount(
          OutputData.sumOutputAmounts(outputData),
          'createOutputData.customTotal',
          true,
        );
        this.failIf(
          !customTotal.equals(outputAmount),
          `Custom output data total (${customTotal.toString()}) does not match amount (${outputAmount.toString()})`,
        );
        assertSuppliedOutputs('custom', outputData, this._logger);
        break;
      }
      default: {
        this.fail('Invalid OutputType');
      }
    }
    // A key backs at most one secret, ever (NUT-10). Two outputs of the same amount sharing a
    // secret unblind to the same C, so the second is the first again and its value is gone
    // silently. Catches a factory handing every output one secret, or a reused ephemeral.
    // The mint cannot catch this for us: outputs are blinded, and the same secret under different
    // blinding factors gives different `B_`, so both get signed. It surfaces only when the first
    // spend burns the shared `Y`, mint-wide and permanently (NUT-10).
    this.assertUniqueOutputSecrets(outputData);
    // Refuse a bad B_ now, so no preview exists for anyone to sign over.
    outputsForWire(outputData);
    for (const [i, output] of outputData.entries()) {
      // The built-in creators already hold to this; a custom output or factory may not.
      this.failIf(
        output.secret.length > MAX_SECRET_LENGTH,
        `Output secret too long at index ${i} (${output.secret.length} bytes), maximum is ${MAX_SECRET_LENGTH}`,
        { index: i },
      );
    }
    return outputData;
  }

  /**
   * Creates a swap transaction with sorted outputs for privacy. This prevents a mint working out
   * which proofs will be sent or kept.
   *
   * @param inputs Prepared input proofs.
   * @param keepOutputs Outputs to keep (change or receiver's proofs).
   * @param sendOutputs Outputs to send (optional, default empty for receive/mint).
   * @returns Swap transaction with payload and metadata for processing signatures.
   */
  private assertUniqueOutputSecrets(outputData: OutputDataLike[]): void {
    const seenSecrets = new Set<string>();
    for (const [i, d] of outputData.entries()) {
      // Hex is a one-to-one key for the bytes; decoding is not, it merges invalid sequences.
      const secret = bytesToHex(d.secret);
      // Report the position, never the secret: it is the spending material.
      this.failIf(seenSecrets.has(secret), `Duplicate output secret at index ${i}`, { index: i });
      seenSecrets.add(secret);
    }
  }

  private createSwapTransaction(
    inputs: Proof[],
    keepOutputs: OutputDataLike[],
    sendOutputs: OutputDataLike[] = [],
  ): {
    payload: SwapRequest;
    outputData: OutputDataLike[];
    keepVector: boolean[];
    sortedIndices: number[];
  } {
    // Keep and send are generated separately; the duplicate-secret guard has to see them together.
    this.assertUniqueOutputSecrets([...keepOutputs, ...sendOutputs]);
    // Prepare inputs for mint
    inputs = this._prepareInputsForMint(inputs);

    // Sort ASC by amount for privacy, SIG_ALL included: its message is built from this same
    // ordering, so there is nothing left to fix in place.
    const {
      outputData: sortedOutputData,
      keepVector: sortedKeepVector,
      indices,
    } = orderOutputsForPayload(keepOutputs, sendOutputs);
    const outputs = outputsForWire(sortedOutputData);
    // this._logger.debug('createSwapTransaction:', {
    //   indices,
    //   sortedKeepVector,
    //   outputs,
    // });
    const payload: SwapRequest = {
      inputs,
      outputs,
    };
    return {
      payload,
      outputData: sortedOutputData,
      keepVector: sortedKeepVector,
      sortedIndices: indices,
    };
  }

  // -----------------------------------------------------------------
  // Section: Send and Receive
  // -----------------------------------------------------------------

  /**
   * Receive a token (swaps with mint for new proofs)
   *
   * @remarks
   * The swap is the sweep (NUT-10): received proofs become the wallet's own seed-derived secrets,
   * which matters whatever the spend info says. A bearer `k` leaves the sender holding the same
   * scalar, and a bearer scalar can conceal a tweaked tree. A receiver-keyed `E` is wallet data and
   * not seed-derivable, so the proof is unrecoverable from the seed alone until swept. A disclosed
   * tree with neither leaves the key-path holder able to spend at any time, unless `K` is a NUMS
   * offset. Spending a locked proof needs its key: pass `config.privkey` for a receiver-keyed
   * proof, or `config.scriptPath` to take a leaf.
   * @example
   *
   * ```typescript
   * const result = await wallet.receive(
   *   token,
   *   { requireDleq: true },
   *   { type: 'deterministic', counter: 0 },
   * );
   * ```
   *
   * @param token Token string, decoded token, or raw proof array.
   * @param config Optional receive config.
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns Newly minted proofs.
   */
  async receive(
    token: Token | string | ProofLike[],
    config?: ReceiveConfig,
    outputType?: OutputType,
  ): Promise<Proof[]> {
    // Prepare and complete the send
    const txn = await this.prepareSwapToReceive(token, config, outputType);
    // no abort
    const { keep } = await this.completeSwap(txn, completeSwapOptionsFrom(config));
    return keep;
  }

  /**
   * Prepare A Receive Transaction.
   *
   * @remarks
   * Allows you to preview fees for a receive, get concrete outputs for P2PK SIG_ALL transactions,
   * and do any pre-swap tasks (such as marking proofs in-flight etc). Sign it (`signSwapPreview`)
   * then persist it (`serializeSwapPreview`) to support NUT-19 replay safety.
   * @example
   *
   * ```typescript
   * // Prepare transaction
   * const txn = await wallet.prepareSwapToReceive(token, { requireDleq: true });
   * const fees = txn.fees;
   *
   * // Complete transaction
   * const { keep } = await wallet.completeSwap(txn);
   * ```
   *
   * @param token Token string, decoded token, or raw proof array.
   * @param config Optional receive config.
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns SwapPreview with metadata for swap transaction.
   */
  async prepareSwapToReceive(
    token: Token | string | ProofLike[],
    config?: ReceiveConfig,
    outputType?: OutputType,
  ): Promise<SwapPreview> {
    this.throwIfAborted(config?.signal);
    const { keysetId, requireDleq, proofsWeHave, onCountersReserved, preimage } = config || {};
    outputType = outputType ?? this.defaultOutputType(); // Fallback to policy

    // Extract proofs — either directly or by decoding the token
    let proofs: Proof[];
    if (Array.isArray(token)) {
      proofs = normalizeProofAmounts(token);
    } else {
      const decodedToken: Token = typeof token === 'string' ? this.decodeToken(token) : token;
      const tokenMintUrl = normalizeMintUrl(decodedToken.mint);
      this.failIf(tokenMintUrl !== this.mint.mintUrl, 'Token belongs to a different mint', {
        token: tokenMintUrl,
        wallet: this.mint.mintUrl,
      });
      this.failIf(decodedToken.unit !== this._unit, 'Token is not in wallet unit', {
        token: decodedToken.unit,
        wallet: this._unit,
      });
      // Token object may come from JSON.parse/localStorage and need runtime rehydration.
      proofs = normalizeProofAmounts(decodedToken.proofs);
    }
    // Bounded before the per-proof work below (witness stripping, keyset repair, duplicate scan).
    this.failIf(
      proofs.length > ABSOLUTE_MAX_ARRAY_LENGTH,
      `Token contains too many proofs: ${proofs.length}, maximum is ${ABSOLUTE_MAX_ARRAY_LENGTH}`,
    );

    // An incoming proof cannot already carry a witness for the outputs created below. A
    // script-path package for this swap is merged into the completed preview later, so survives.
    proofs = dropTransactionWitnesses(proofs);

    // Rotation evidence check: repair the snapshot and load any missing keys before
    // any assertion or fee math relies on it.
    await this._ensureOperableKeysets(
      proofs.map((p) => p.id),
      { implicit: true },
    );

    // Validate all proof keyset IDs use this wallet's unit
    this.assertProofsInWalletUnit(proofs);
    this.assertNoDuplicateProofs(proofs);

    // Check total amount
    const totalAmount = this.parseAmount(sumProofs(proofs), 'prepareSwapToReceive', true);
    this.failIf(totalAmount.isZero(), 'Token contains no proofs');

    // NUT-12: wallets MUST verify any DLEQ on a received proof (the spec default).
    // `requireDleq: true` opts into the stricter "DLEQ must also be present" policy.
    // For v3 (BLS) proofs the single multi-pairing replaces per-proof DLEQ verification.
    const verified = await verifyReceivedProofs(proofs, (id) => this._keyChain.getKeyset(id), {
      requireDleq,
      signal: config?.signal,
    });
    if (verified.invalid.length > 0) throw verified.invalid[0].error;

    // Shape receive output type and denominations
    const keyset = this.getOutputKeyset(keysetId); // specified or wallet keyset
    const swapFee = this.getFeesForProofs(proofs);
    this.failIf(
      !totalAmount.greaterThan(swapFee),
      `Nothing left to receive after fees: the token holds ${totalAmount.toString()}, the input fee is ${swapFee.toString()}`,
    );
    const receiveAmount = totalAmount.subtract(swapFee);
    let receiveOT = this.configureOutputs(
      receiveAmount,
      keyset,
      outputType,
      false, // includeFees is not applicable for receive
      proofsWeHave,
    );

    // Assign counter atomically if OutputType is deterministic
    // and the counter is zero (auto-assign)
    const autoCounters = await this.addCountersToOutputTypes(keyset.id, receiveOT);
    [receiveOT] = autoCounters.outputTypes;
    if (autoCounters.used) {
      this.safeCallback(onCountersReserved, autoCounters.used, { op: 'receive' });
    }
    this._logger.debug('receive counter', {
      counter: autoCounters.used,
      receiveOT: stringifyOutputTypeForLog(receiveOT),
    });

    // Create outputs and execute swap
    const outputs = this.createOutputData(this.preparedTotal(receiveOT), keyset, receiveOT);

    // Return SwapPreview
    this.throwIfAborted(config?.signal);
    return {
      amount: receiveAmount,
      fees: swapFee,
      sendTotal: Amount.zero(),
      inputs: preimage === undefined ? proofs : attachHTLCPreimage(proofs, preimage),
      keepOutputs: outputs,
      ...this.previewMint(),
    };
  }

  /**
   * Sends proofs of a given amount from provided proofs.
   *
   * @remarks
   * If proofs are P2PK-locked to your public key, call signP2PKProofs first to sign them. The
   * default config uses exact match selection, and does not includeFees or requireDleq. Because the
   * send is offline, the user will unlock the signed proofs when they receive them online.
   *
   * A proof's DLEQ is kept so the receiver can verify offline (NUT-12); `requireDleq` limits
   * selection to proofs with one. Pass `removeDleq` to `getEncodedToken` to save space.
   * @param amount Amount to send.
   * @param proofs Array of proofs (must sum >= amount; pre-sign if P2PK-locked).
   * @param config Optional parameters for the send.
   * @returns SendResponse with keep/send proofs.
   * @throws If funds are insufficient, or no offline selection matches the amount.
   */
  sendOffline(amount: AmountLike, proofs: ProofLike[], config?: SendOfflineConfig): SendResponse {
    const sendAmount = this.parseAmount(amount, 'sendOffline');
    let normalizedProofs = normalizeProofAmounts(proofs);
    this.assertNoDuplicateProofs(normalizedProofs);
    const { requireDleq = false, includeFees = false, exactMatch = true } = config || {};
    let skipped: Proof[] = [];
    if (requireDleq) {
      // v3 (BLS, `02…`) proofs satisfy `requireDleq` via the pairing check rather than a DLEQ,
      // the same split `verifyReceivedProofs` makes on receive.
      const all = normalizedProofs;
      normalizedProofs = all.filter((p) => isBlsKeyset(p.id) || hasCompleteDleq(p));
      skipped = all.filter((p) => !normalizedProofs.includes(p));
    }
    this.failIf(
      sumProofs(normalizedProofs).lessThan(sendAmount),
      'Not enough funds available to send',
    );

    const { keep, send } = this.selectProofsToSend(
      normalizedProofs,
      sendAmount,
      includeFees,
      exactMatch,
    );
    // No selection covers the amount: throw rather than return an empty send. send() falls back to
    // a swap, so this is not logged as an error; direct callers get a clear failure.
    if (!sendAmount.isZero() && send.length === 0) {
      throw new CTSError('Send cannot be completed offline for the requested amount');
    }
    // Keep NUT-11 witnesses, but never transfer a NUT-10 transaction witness: it signs only the
    // sender's old transcript and would prevent the receiver from attaching a current one.
    const sendPrepared = dropTransactionWitnesses(
      this._prepareInputsForMint(send, true, true, true),
    );
    return { keep: [...keep, ...skipped], send: sendPrepared };
  }

  /**
   * Send proofs with online swap if necessary.
   *
   * @example
   *
   * ```typescript
   * // Simple send
   * const result = await wallet.send(5, proofs);
   *
   * // With a SendConfig
   * const result = await wallet.send(5, proofs, { includeFees: true });
   *
   * // With Custom output configuration
   * const customConfig: OutputConfig = {
   *   send: { type: 'lock', options: { mainKeys: ['02...'] } },
   *   keep: { type: 'deterministic', counter: 0 },
   * };
   * const customResult = await wallet.send(5, proofs, { includeFees: true }, customConfig);
   * ```
   *
   * @param amount Amount to send (receiver gets this net amount).
   * @param proofs Array of proofs to split.
   * @param config Optional parameters for the swap.
   * @returns SendResponse with keep/send proofs.
   * @throws Throws if the send cannot be completed offline or if funds are insufficient.
   */
  async send(
    amount: AmountLike,
    proofs: ProofLike[],
    config?: SendConfig,
    outputConfig?: OutputConfig,
  ): Promise<SendResponse> {
    this.throwIfAborted(config?.signal);
    const sendAmount = this.parseAmount(amount, 'send');
    const { keysetId, includeFees = false } = config || {};
    // Fallback to policy defaults if no outputConfig
    outputConfig = outputConfig ?? {
      send: this.defaultOutputType(),
      keep: this.defaultOutputType(),
    };

    // First, let's see if we can avoid a swap (and fees)
    // by trying an exact match offline selection, including fees if
    // we are giving the receiver the amount + their fee to receive
    try {
      // Offline exact-match only allowed for plain-random defaults; deterministic implies swap.
      const wantsDeterministicByPolicy = this.defaultOutputType().type === 'deterministic';
      const isPlainRandom = (ot?: OutputType) =>
        !ot || (ot.type === 'random' && (!ot.denominations || ot.denominations.length === 0));

      if (
        keysetId ||
        config?.scriptPath?.length ||
        config?.preimage !== undefined ||
        wantsDeterministicByPolicy ||
        !isPlainRandom(outputConfig.send) ||
        (outputConfig.keep && !isPlainRandom(outputConfig.keep))
      ) {
        // Explain why we must fall back to swap
        const reasons: string[] = [];
        if (keysetId) reasons.push('keysetId override');
        if (config?.scriptPath?.length) reasons.push('script-path spend');
        if (config?.preimage !== undefined) reasons.push('HTLC preimage');
        if (wantsDeterministicByPolicy) reasons.push('wallet default is deterministic');
        if (!isPlainRandom(outputConfig.send)) reasons.push('non-default send output type');
        if (outputConfig.keep && !isPlainRandom(outputConfig.keep))
          reasons.push('non-default keep output type');

        throw new CTSError(`Options require a swap: ${reasons.join(', ')}`);
      }

      // Proceed with offline exact-match attempt
      const { keep, send } = this.sendOffline(sendAmount, proofs, {
        includeFees,
        exactMatch: true,
        requireDleq: false, // safety
      });
      // Plain throws: the catch below falls back to a swap, so none of these is an error.
      const legacy = send.filter((p) => !isBlsKeyset(p.id));
      if (this.spendOptions(legacy).some((o) => !o.canSpendKeyPath)) {
        throw new CTSError('A locked legacy proof requires a swap');
      }
      // Only bearer material can be forwarded to a new holder without a v3 swap.
      const v3 = send.filter((p) => isBlsKeyset(p.id));
      const bearerKeys = collectSpendInfoKeys(v3, undefined, this._logger);
      for (const proof of v3) {
        if (!bearerKeys.has(proof.secret)) {
          throw new CTSError('A non-bearer v3 proof requires a swap');
        }
        verifyNutrootSpendInfo(proof.secret, proof.spend_info!);
      }
      const expectedFee = includeFees ? this.getFeesForProofs(send) : Amount.zero();

      if (sumProofs(send).equals(sendAmount.add(expectedFee))) {
        this._logger.info('Successful exactMatch offline selection!');
        return { keep, send };
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Unknown error';
      this._logger.debug('ExactMatch offline selection failed.', { e: message });
    }

    // Prepare and complete the send
    const { preview, unselected } = await this.prepareSwapToSend(
      sendAmount,
      proofs,
      config,
      outputConfig,
    );
    // no abort
    const result = await this.completeSwap(preview, completeSwapOptionsFrom(config));
    // One-shot callers never see the split, so keep is the full remainder.
    return { ...result, keep: [...result.keep, ...unselected] };
  }

  /**
   * Prepare A Send Transaction.
   *
   * @remarks
   * Allows you to preview fees for a send, get concrete outputs for P2PK SIG_ALL transactions, and
   * do any pre-swap tasks (such as marking proofs in-flight etc). Sign it (`signSwapPreview`) then
   * persist it (`serializeSwapPreview`) to support NUT-19 replay safety.
   * @example
   *
   * ```typescript
   * // Prepare transaction
   * const { preview, unselected } = await wallet.prepareSwapToSend(5, proofs, {
   *   includeFees: true,
   * });
   * returnToStore(unselected); // the swap does not touch these
   * const fees = preview.fees;
   *
   * // Complete transaction; keep is the change only, unselected went back to storage
   * const { keep, send } = await wallet.completeSwap(preview);
   * ```
   *
   * @param amount Amount to send (receiver gets this net amount).
   * @param proofs Array of proofs to split.
   * @param config Optional parameters for the swap.
   * @returns The swap preview, and the proofs it did not select. `unselected` take no part in the
   *   swap: return them to storage, they are not in `completeSwap`'s `keep`.
   * @throws If funds are insufficient.
   */
  async prepareSwapToSend(
    amount: AmountLike,
    proofs: ProofLike[],
    config?: SendConfig,
    outputConfig?: OutputConfig,
  ): Promise<{ preview: SwapPreview; unselected: Proof[] }> {
    this.throwIfAborted(config?.signal);
    const sendAmountTarget = this.parseAmount(amount, 'prepareSwapToSend');
    const normalizedProofs = dropTransactionWitnesses(normalizeProofAmounts(proofs));
    const { keysetId, includeFees = false, onCountersReserved, preimage } = config || {};

    // Rotation evidence check: repair the snapshot before any assertion or fee math
    // relies on it. Inputs are priced from keyset metadata, so keys are not fetched.
    await this._ensureOperableKeysets(
      normalizedProofs.map((p) => p.id),
      { implicit: true, fetchKeys: false },
    );

    // Fallback to policy defaults if no outputConfig
    outputConfig = outputConfig ?? {
      send: this.defaultOutputType(),
      keep: this.defaultOutputType(),
    };

    // Fetch keys
    const keyset = this.getOutputKeyset(keysetId); // specified or wallet keyset

    // Shape SEND output type and denominations
    let sendOT = this.configureOutputs(
      sendAmountTarget,
      keyset,
      outputConfig.send ?? this.defaultOutputType(),
      includeFees,
    );
    const sendAmount = this.preparedTotal(sendOT);

    // Select the subset of proofs needed to cover the swap (sendTarget + swap fee)
    const { keep: unselectedProofs, send: selectedProofs } = this.selectProofsToSend(
      normalizedProofs,
      sendAmount,
      true, // Include fees to cover swap fee
    );
    // this._logger.debug('PROOFS SELECTED', {
    // 	unselectedProofs: unselectedProofs.map(p=>p.amount.toString()),
    // 	selectedProofs: selectedProofs.map(p=>p.amount.toString()),
    // });
    // A balance equal to the amount still fails once the input fee is added, so name the fee.
    if (selectedProofs.length === 0) {
      const available = sumProofs(normalizedProofs).toString();
      const inputFee = this.getFeesForProofs(normalizedProofs).toString();
      this.fail(
        `Not enough funds available to send: ${available} available, ${sendAmount.toString()} required plus up to ${inputFee} input fee`,
      );
    }

    // Calculate our expected change from the swap (and sanity check!)
    const selectedSum = sumProofs(selectedProofs);
    const swapFee = this.getFeesForProofs(selectedProofs);
    const required = sendAmount.add(swapFee);
    if (selectedSum.lessThan(required)) {
      this.failIf(true, 'Not enough funds available for swap', {
        selectedSum: selectedSum.toString(),
        required: required.toString(),
      });
    }
    const changeAmount = selectedSum.subtract(required);

    // Shape KEEP (change) output type and denominations
    // No includeFees, as we are the receiver of the change
    let keepOT = this.configureOutputs(
      changeAmount,
      keyset,
      outputConfig.keep ?? this.defaultOutputType(),
      false,
      config?.proofsWeHave,
    );
    const keepAmount = this.preparedTotal(keepOT);

    // Assign counters atomically if either/both OutputTypes are deterministic
    // and the counter is zero (auto-assign)
    const autoCounters = await this.addCountersToOutputTypes(keyset.id, sendOT, keepOT);
    [sendOT, keepOT] = autoCounters.outputTypes;
    if (autoCounters.used) {
      this.safeCallback(onCountersReserved, autoCounters.used, { op: 'send' });
    }
    this._logger.debug('send counters', {
      counter: autoCounters.used,
      sendOT: stringifyOutputTypeForLog(sendOT),
      keepOT: stringifyOutputTypeForLog(keepOT),
    });

    // Create the output data
    const sendOutputs = this.createOutputData(sendAmount, keyset, sendOT);
    const keepOutputs = this.createOutputData(keepAmount, keyset, keepOT);

    // Return SwapPreview
    this.throwIfAborted(config?.signal);
    return {
      preview: {
        amount: sendAmountTarget,
        fees: swapFee,
        sendTotal: sendAmount,
        inputs:
          preimage === undefined ? selectedProofs : attachHTLCPreimage(selectedProofs, preimage),
        sendOutputs,
        keepOutputs,
        ...this.previewMint(),
      },
      unselected: unselectedProofs,
    };
  }

  /**
   * Complete a prepared swap transaction.
   *
   * @example
   *
   * ```typescript
   * // Prepare transaction
   * const { preview, unselected } = await wallet.prepareSwapToSend(5, proofs, {
   *   includeFees: true,
   * });
   * returnToStore(unselected); // the swap does not touch these
   *
   * // Complete transaction; keep is the change only
   * const result = await wallet.completeSwap(preview);
   * ```
   *
   * @param swapPreview With metadata for swap transaction.
   * @param options The `privkey`, script path plans or preimage to sign with, and `signal`.
   * @returns SendResponse with keep/send proofs. `keep` is only what the swap produced.
   * @throws {@link StaleKeysetError} If the mint rejects the outputs' keyset.
   */
  async completeSwap(
    swapPreview: SwapPreview,
    options?: CompleteSwapOptions,
  ): Promise<SendResponse> {
    this.failIfPositionalKey(options, arguments.length);
    this.assertPreviewMint(swapPreview);
    const keepOutputs: OutputDataLike[] = swapPreview?.keepOutputs ? swapPreview.keepOutputs : [];
    const sendOutputs: OutputDataLike[] = swapPreview.sendOutputs ? swapPreview.sendOutputs : [];

    // Witnesses stay on the preview, so a retry of this object replays the same signatures.
    const { inputs } = await this.signSwapPreview(swapPreview, options);
    if (!Object.isFrozen(swapPreview)) swapPreview.inputs = inputs;

    // Create swap transaction
    const swapTransaction = this.createSwapTransaction(inputs, keepOutputs, sendOutputs);

    // Execute swap and validate result
    const { signatures } = await this.withStaleKeysetRepair(() =>
      this.mint.swap(swapTransaction.payload, { signal: options?.signal }),
    );
    this.failIf(
      signatures.length !== swapTransaction.outputData.length,
      `Mint returned ${signatures.length} signatures, expected ${swapTransaction.outputData.length}. Inputs may already be spent; if the wallet is seeded, try restoring (NUT-09) to recover.`,
    );
    this.validateReturnedSignatures(signatures, swapTransaction.outputData);

    // Construct proofs. Each signature names the keyset it was made under, which custom outputs
    // may have chosen per output; unblinding must use that one.
    await this._ensureKeysetsForSignatures(signatures);
    // Unblinding pairing-verifies each v3 signature, so it yields. No signal: the mint has
    // signed, and stopping now would strand the proofs.
    const swapProofs = await mapInChunks(swapTransaction.outputData, (d, i) =>
      d.toProof(signatures[i], this.keysetForSignature(signatures[i].id)),
    );
    const reorderedProofs = Array(swapProofs.length);
    const reorderedKeepVector = Array(swapTransaction.keepVector.length);
    swapTransaction.sortedIndices.forEach((s, i) => {
      reorderedKeepVector[s] = swapTransaction.keepVector[i];
      reorderedProofs[s] = swapProofs[i];
    });
    const keepProofs: Proof[] = [];
    const sendProofs: Proof[] = [];
    reorderedProofs.forEach((p: Proof, i) => {
      if (reorderedKeepVector[i]) {
        keepProofs.push(p);
      } else {
        sendProofs.push(p);
      }
    });
    this._logger.debug('SEND COMPLETED', {
      keepProofs: keepProofs.map((p) => p.amount.toString()),
      sendProofs: sendProofs.map((p) => p.amount.toString()),
    });
    return {
      keep: keepProofs,
      send: sendProofs,
    };
  }

  /**
   * Signs a swap preview's inputs ahead of `completeSwap`, returning a signed copy.
   *
   * @remarks
   * Signatures are random, so a preview persisted unsigned signs afresh on replay and misses the
   * mint's NUT-19 cache. Persist the signed copy. Inputs that are already signed are left alone.
   * @param swapPreview The preview to sign.
   * @param options The `privkey`, script path plans or preimage to sign with. A bearer v3 input
   *   needs none.
   * @returns The preview with its input witnesses attached.
   */
  async signSwapPreview(
    swapPreview: SwapPreview,
    options?: CompleteSwapOptions,
  ): Promise<SwapPreview> {
    this.failIfPositionalKey(options, arguments.length);
    const privkey = options?.privkey;
    this.throwIfAborted(options?.signal);
    this.failIf(!Array.isArray(swapPreview?.inputs), 'signSwapPreview: preview has no inputs');
    const keepOutputs: OutputDataLike[] = swapPreview.keepOutputs ?? [];
    const sendOutputs: OutputDataLike[] = swapPreview.sendOutputs ?? [];

    // Pre-v3 inputs first: an HTLC takes the preimage on its witness, then any signatures.
    const preimage = options?.preimage;
    let inputs = swapPreview.inputs;
    if (preimage !== undefined) inputs = attachHTLCPreimage(inputs, preimage);
    if (privkey) {
      // SIG_ALL covers the outputs, so it must see them in the order the payload will carry.
      const { outputData } = orderOutputsForPayload(keepOutputs, sendOutputs);
      inputs = this.signP2PKProofs(inputs, privkey, outputData);
    }

    // A signed script path input keeps its witness: planning it again would re-sign, and call any
    // co-signer a second time.
    const scriptPath = (options?.scriptPath ?? []).filter(
      (plan) => !inputs.find((p) => p.secret === plan.secret && isBlsKeyset(p.id))?.witness,
    );
    const { payload } = this.createSwapTransaction(inputs, keepOutputs, sendOutputs);
    const privkeys = privkey === undefined ? [] : [privkey].flat();
    const cache = keyTrialCache();
    const keyPathKeys = collectSpendInfoKeys(inputs, privkey, this._logger, cache);
    if (preimage !== undefined) {
      // Inputs that already have a way to sign, by secret: a caller's plan or a key path key.
      const planned = scriptPath.map((plan) => plan.secret);
      const keyed = keyPathKeys.keys();
      const skip = new Set([...planned, ...keyed]);
      scriptPath.push(
        ...planHashlockLeaves(inputs, preimage, privkeys, skip, this._nutrootState(), cache),
      );
    }
    await attachTransactionWitnesses(
      payload,
      undefined,
      keyPathKeys,
      scriptPath.length
        ? prepareScriptPathSpends(inputs, scriptPath, privkeys, {
            cache,
            listed: this._mintInfo?.nutrootLeafTypes,
          })
        : undefined,
      this._nutrootState(),
      options?.signal,
    );
    return {
      ...swapPreview,
      inputs: inputs.map((p, i) => ({ ...p, witness: payload.inputs[i].witness })),
    };
  }

  // -----------------------------------------------------------------
  // Section: Transaction Helpers
  // -----------------------------------------------------------------

  /**
   * Selects proofs to send based on amount and fee inclusion.
   *
   * @remarks
   * Uses an adapted Randomized Greedy with Local Improvement (RGLI) algorithm, which has a time
   * complexity O(n log n) and space complexity O(n). The default selector prefers stale keysets
   * (base64, older versions, inactive) so balances rotate onto the current keyset; pass
   * `selectProofs: selectProofsRGLI` in the Wallet options for keyset-neutral selection.
   * @param proofs Array of proofs available to select from. Accepts {@link ProofLike} so proofs
   *   loaded from storage (with `amount: number`) work without manual conversion.
   * @param amountToSend The target amount to send.
   * @param includeFees Optional boolean to include fees; Default: false.
   * @param exactMatch Optional boolean to require exact match; Default: false.
   * @returns SendResponse containing proofs to keep and proofs to send.
   * @throws Throws an error if an exact match cannot be found within MAX_TIMEMS.
   * @see https://crypto.ethz.ch/publications/files/Przyda02.pdf
   */
  selectProofsToSend(
    proofs: ProofLike[],
    amountToSend: AmountLike,
    includeFees = false,
    exactMatch = false,
  ): SendResponse {
    const parsedAmountToSend = this.parseAmount(amountToSend, 'selectProofsToSend');
    const { keep, send } = this._selectProofs(
      proofs,
      parsedAmountToSend,
      this._keyChain,
      includeFees,
      exactMatch,
    );
    return { keep, send };
  }

  /**
   * Prepares proofs for sending by signing P2PK-locked proofs.
   *
   * @remarks
   * Call this method before operations like send if the proofs are P2PK-locked and need unlocking.
   * This is a public wrapper for signing.
   * @param proofs The proofs to sign.
   * @param privkey The private key(s) for signing.
   * @param outputData Optional. For signing of SIG_ALL transactions.
   * @param quoteId Optional. For signing SIG_ALL melt transactions.
   * @returns Signed proofs.
   */
  signP2PKProofs(
    proofs: ProofLike[],
    privkey: string | string[],
    outputData?: OutputDataLike[],
    quoteId?: string,
  ): Proof[] {
    const normalizedProofs = normalizeProofAmounts(proofs);
    // Normal case, sign everything as usual
    if (!isP2PKSigAll(normalizedProofs)) {
      return cryptoSignP2PKProofs(normalizedProofs, privkey, this._logger);
    }

    // Ensure SIG_ALL conditions are met
    this.failIfNullish(outputData, 'OutputData is required for SIG_ALL proof signing.');
    assertSigAllInputs(normalizedProofs);

    // SIG_ALL is in flux currently, so sign the first proof only against each
    // supported message format...
    const [first, ...rest] = normalizedProofs;
    let signedFirst = first;
    const digests = [
      computeMessageDigest(
        buildP2PKSigAllMessageV0(
          normalizedProofs,
          outputsForWire(outputData).map((blindedMessage) => ({ blindedMessage })),
          quoteId,
        ),
      ),
    ];
    for (const digest of digests) {
      signedFirst = cryptoSignP2PKProofs([signedFirst], privkey, this._logger, digest)[0];
    }

    // Return the proofs in same order as before
    return [signedFirst, ...rest];
  }

  /**
   * Calculates the fees based on inputs (proofs)
   *
   * @param proofs Input proofs to calculate fees for.
   * @returns Fee amount.
   * @throws Throws an error if the proofs keyset is unknown.
   */
  getFeesForProofs(proofs: Array<Pick<Proof, 'id'>>): Amount {
    const sumPPK = Amount.sum(proofs.map((proof) => this.getProofFeePPK(proof))).toBigInt();
    return Amount.from((sumPPK + 999n) / 1000n);
  }

  /**
   * Payee-side NUT-18 check: throws unless these received proofs pay the request.
   *
   * @remarks
   * Checks the net amount (after fees), the requested lock, and that this mint may settle the
   * request; the rules are in `docs-src/usage/payment_requests.md`. Passing is not final: receive
   * the proofs before treating the payment as settled.
   * @param options.expectedAmount - For an amountless request; ignored when the request sets `a`.
   * @param options.privkey - The payee's key(s). Required when the request keys anything to them.
   * @throws If the proofs fall short of the amount, the request is invalid, this mint cannot settle
   *   it or enforce its lock, or a proof does not carry the requested lock or cannot be spent by
   *   the payee.
   */
  assertPaymentRequestSatisfied(
    pr: PaymentRequest,
    proofs: Array<Pick<ProofLike, 'id' | 'amount' | 'secret' | 'spend_info' | 'p2pk_e'>>,
    options?: { expectedAmount?: AmountLike; privkey?: string | string[] },
  ): void {
    // v4 took the amount third and the key fourth; an `Amount` is an object with a `value`.
    this.failIf(
      arguments.length > 3 ||
        (options != null && (typeof options !== 'object' || 'value' in options)),
      'expectedAmount is now passed in options: { expectedAmount } (see the v5 migration guide)',
    );
    const expectedAmount = options?.expectedAmount;
    const expected =
      pr.amount ?? (expectedAmount !== undefined ? Amount.from(expectedAmount) : undefined);
    if (!expected) {
      throw new CTSError('amountless payment request: pass the expected amount to check against');
    }
    // NUT-18: u MUST be set if a or sm is set.
    if (!pr.unit && (pr.amount !== undefined || pr.supportedMethods?.length)) {
      throw new CTSError(
        'invalid payment request: unit (u) is required when an amount (a) or supported methods (sm) are set',
      );
    }
    if (pr.unit && pr.unit !== this._unit) {
      throw new CTSError(`request unit '${pr.unit}' does not match wallet unit '${this._unit}'`);
    }
    this.assertProofsInWalletUnit(proofs);
    this.assertNoDuplicateProofs(proofs);
    // NUT-18: a payer MUST NOT send proofs from a keyset above `kv`.
    const maxVersion = pr.maxKeysetVersionByte;
    this.failIf(
      proofs.some((p) => keysetVersionByteOf(p.id) > maxVersion),
      `a proof is from a newer keyset than the request accepts (version byte ${maxVersion})`,
    );
    // A locked request is satisfied only by proofs carrying the lock that was asked for. Spend
    // power the payee never requested is a payer clawback (NUT-18): an extra nutroot leaf, or the
    // legacy twin, a `refund`/`locktime` tag. A both-encoded request accepts either family, each
    // checked against its own option.
    const nutrootOption = pr.toNutrootOptions();
    if (nutrootOption || pr.nut10) {
      const privkeys = this.receiverKeysFor(nutrootOption, options?.privkey);
      // NUT-18: each proof follows the option for its keyset, so nut10 is read for a pre-v3 proof.
      const nut10Lock =
        pr.nut10 && proofs.some((p) => !isBlsKeyset(p.id)) ? pr.toP2PKOptions() : undefined;
      this.failIf(
        !!pr.nut10 && proofs.some((p) => !isBlsKeyset(p.id)) && !nut10Lock,
        `cannot check the request's nut10 lock kind '${pr.nut10?.kind}'`,
      );
      const cache = keyTrialCache();
      for (const p of proofs) {
        // The keyset alone picks the family: a v3 keyset spends only point secrets.
        if (isBlsKeyset(p.id)) {
          this.failIf(!isNutrootSecret(p.secret), 'v3 proof: the secret is not a nutroot secret');
          this.failIfNullish(nutrootOption, 'v3 proof: the request carries no nutroot option');
          verifyNutrootRequestTree(nutrootOption, p.spend_info, privkeys, cache);
          verifyNutrootSpendInfo(p.secret, p.spend_info!);
          this.assertKeyedToReceiver(nutrootOption, p, privkeys, cache);
          continue;
        }
        this.failIfNullish(nut10Lock, 'legacy proof: the request is for v3 proofs only');
        assertSecretIsLock(nut10Lock, p.secret, 'nut10 request', this._logger);
        // The payee holds the lock only if this mint enforces its kind (NUT-11; HTLC also NUT-14).
        const [refusal] = this.lockMintRefusals(p2pkToLockOptions(nut10Lock), p.id);
        this.failIf(refusal !== undefined, refusal);
      }
    } else {
      // An unlocked request asks only for value the payee can spend: proofs locked to the payer sum
      // to the amount and transfer nothing, while proofs locked to a key the payee holds still pay.
      // `spendOptions` reads only the fields the Pick carries; the cast keeps its signature.
      for (const { spendable, blockedBy } of this.spendOptions(proofs as ProofLike[], {
        privkey: options?.privkey,
      })) {
        this.failIf(!spendable, `unlocked request: the payee cannot spend a proof (${blockedBy})`);
      }
    }
    // Admissibility, as the payer side checks it (NUT-18): a strict list binds the issuer, and the
    // proofs must be redeemable through a method the request accepts.
    const listed = pr.includesMint(this.mint.mintUrl);
    this.failIf(
      pr.isMintListStrict === true && !listed,
      "this wallet's mint is not in the request's strict mint list",
    );
    // mf applies only when this mint is outside the request's mint list (NUT-18).
    let mf = Amount.zero();
    if (pr.supportedMethods?.length) {
      const meltMethods = this.getMintInfo()
        .supportedMethods('melt')
        .filter((m) => m.unit === this._unit)
        .map((m) => m.method);
      this.failIf(
        !pr.supportedMethods.some((m) => meltMethods.includes(m.method)),
        `mint cannot melt ${this._unit} via any method the request accepts`,
      );
      mf = listed ? Amount.zero() : pr.feesFor(this.mint.mintUrl, meltMethods);
    }
    const needed = expected.add(mf).add(this.getFeesForProofs(proofs));
    const received = sumProofs(proofs);
    this.failIf(
      received.compareTo(needed) < 0,
      `payment falls short: ${received.toString()} received, ${needed.toString()} needed after fees`,
      { received: received.toString(), needed: needed.toString() },
    );
  }

  /**
   * What the mint's info rules out for a lock on a keyset, beyond the encoder's own checks.
   *
   * @remarks
   * A pre-v3 mint signs a lock blind and reads it only at spend time, so a kind it does not support
   * spends as a bearer proof (NUT-10). A v3 mint treats an unlisted leaf type as unsatisfiable.
   * @throws If the lock does not encode for a v3 keyset.
   */
  private lockMintRefusals(lock: CashuLockOptions, keysetId: string): string[] {
    const info = this.getMintInfo();
    if (!isBlsKeyset(keysetId)) {
      const refusals: string[] = [];
      if (!info.isSupported(11).supported) {
        refusals.push('Mint does not support NUT-11: the lock would be spendable by anyone');
      }
      if (lock.hashlock !== undefined && !info.isSupported(14).supported) {
        refusals.push('Mint does not support NUT-14: the hashlock would be spendable by anyone');
      }
      return refusals;
    }
    // NUT-10: a wallet MUST only build a lock from leaf types the mint lists.
    const types = new Set((lockToNutrootOptions(lock).leaves ?? []).map((leaf) => leaf.type));
    return [...types]
      .filter((type) => !info.supportsNutrootLeaf(type))
      .map(
        (type) =>
          `Mint does not list the ${type} leaf type (NUT-10): that path of the lock could not be spent`,
      );
  }

  /**
   * Throws if this wallet would refuse to build a lock.
   *
   * @remarks
   * Offline. Runs the build's own checks in the build's order, so it throws the error a build
   * would: the builder's own checks, the keyset, the mint's info (an unlisted leaf type, or NUT-11
   * or NUT-14 missing on a pre-v3 keyset), then the keyset's lock encoder.
   * @param keysetId Defaults to the wallet's keyset.
   * @throws {@link CTSError} The first refusal, or if the wallet has no mint info.
   */
  validateLock(lock: CashuLockOptions | LockBuilder, keysetId?: string): void {
    this.getMintInfo();
    const options = lockOptionsOf(lock);
    const { id } = this.getOutputKeyset(keysetId);
    const [refusal] = this.lockMintRefusals(options, id);
    if (refusal) throw new CTSError(refusal);
    const issue = lockEncodeIssue(options, isBlsKeyset(id) ? 'nutroot' : 'p2pk');
    if (issue) throw issue;
  }

  /**
   * The payee private keys a locked request must be checked against, validated.
   *
   * @remarks
   * A receiver-keyed request needs them: `K = P_receiver + r0*G` is an ECDH trial-match no observer
   * can do (NUT-28), so without the key there is nothing to check. So does a blind-me leaf key, for
   * the same reason. A NUMS request with no blind-me keys needs none: the offset pins its key.
   * @throws If a receiver-keyed request is checked with no key, or a key is not a 32-byte scalar.
   */
  private receiverKeysFor(
    option: NutrootOptions | undefined,
    privkeys: string | string[] | undefined,
  ): string[] {
    if (!option) return [];
    const keyed = option.receiverKey.toLowerCase() !== NUTROOT_NUMS_KEY;
    if (!keyed && !option.blindKeys?.length) return [];
    const keys = privkeys === undefined ? [] : [privkeys].flat();
    this.failIf(
      keys.length === 0,
      `${keyed ? 'receiver-keyed' : 'blind-me'} nutroot request: pass the requested key(s) as options.privkey, the proofs cannot be checked without them`,
    );
    const bad = keys.find((k) => {
      if (!/^[0-9a-f]{64}$/i.test(k)) return true;
      try {
        getPubKeyFromPrivKey(hexToBytes(k)); // range check: zero or >= n throws
        return false;
      } catch {
        return true;
      }
    });
    this.failIf(bad !== undefined, 'options.privkey must be valid 32-byte hex private keys');
    return keys;
  }

  /**
   * Asserts a receiver-keyed v3 proof (NUT-00: internal key derived from `E`) is keyed to the
   * request's receiver key.
   *
   * @remarks
   * No-op for a NUMS request, which has no key path. Only private keys whose pubkey shares the
   * receiver key's x-coordinate are tried, as recovery accepts either parity (NUT-28).
   * @param privkeys - The validated output of `receiverKeysFor`, so each is a valid scalar.
   * @throws If no private key is the receiver key, or none reproduces the proof's secret.
   */
  private assertKeyedToReceiver(
    option: NutrootOptions,
    proof: Pick<Proof, 'secret' | 'spend_info'>,
    privkeys: string[],
    cache: KeyTrialCache,
  ): void {
    if (privkeys.length === 0 || option.receiverKey.toLowerCase() === NUTROOT_NUMS_KEY) return;
    const receiverX = option.receiverKey.slice(2).toLowerCase();
    const receiverPrivs = privkeys.filter((priv) => cache.pubkey(priv).slice(2) === receiverX);
    this.failIf(
      receiverPrivs.length === 0,
      'Nutroot request: none of the given keys is the receiver key',
    );
    // `E` is present: verifyNutrootRequestTree rejects a receiver-keyed proof without one.
    const E = proof.spend_info?.E as string;
    const tree = proof.spend_info?.tree;
    this.failIf(
      !receiverPrivs.some((priv) =>
        recoverReceiverKeyedSecretKey(proof.secret, E, priv, tree, cache),
      ),
      'Nutroot request: proof is not keyed to the requested receiver key',
    );
  }

  /**
   * Asserts every proof belongs to a keyset of the wallet's unit.
   *
   * @remarks
   * Amounts are unit-less numbers, so a foreign-unit proof would otherwise count toward a total.
   * @throws If any proof's keyset is unknown or belongs to another unit of this mint.
   */
  private assertProofsInWalletUnit(proofs: Array<Pick<Proof, 'id'>>): void {
    const badProof = proofs.find((p) => !this._keyChain.isUnitKeyset(p.id));
    this.failIf(
      !!badProof,
      `Proof has unrecognised keyset. '${badProof?.id}' is not a ${this._unit} keyset from this mint`,
      { id: badProof?.id },
    );
  }

  /**
   * Asserts no proof appears twice.
   *
   * @remarks
   * A proof is bearer value redeemable once: the mint keys spent state on `Y =
   * hash_to_curve(secret)` (NUT-07), so copies sharing a secret are one proof, not two.
   * @throws If a secret is ill-formed or two proofs share a secret.
   */
  private assertNoDuplicateProofs(proofs: Array<Pick<Proof, 'secret'>>): void {
    const seen = new Set<string>();
    for (const [i, p] of proofs.entries()) {
      // Report the position, never the secret: it is the spending material.
      this.failIf(typeof p?.secret !== 'string', `Proof at index ${i} needs a secret`, {
        index: i,
      });
      this.failIf(
        hasLoneSurrogate(p.secret),
        `Proof secret at index ${i} must be well-formed UTF-16`,
        { index: i },
      );
      this.failIf(
        seen.has(p.secret),
        `Duplicate proof at index ${i}: each proof may appear only once`,
        { index: i },
      );
      seen.add(p.secret);
    }
  }

  /**
   * Returns the current fee PPK for a proof according to the cached keyset.
   *
   * @param proof {Proof} A single proof.
   * @returns FeePPK {number} The feePPK for the selected proof.
   * @throws Throws an error if the proofs keyset is unknown.
   */
  private getProofFeePPK(proof: Pick<Proof, 'id'>): number {
    try {
      // We need the proof's keyset so use keyChain here
      // We must NOT fallback to wallet's keyset
      return this._keyChain.getKeyset(proof.id).fee;
    } catch (e) {
      const message = `Could not get fee. No keyset found for keyset id: ${proof.id}`;
      this._logger.error(message, {
        e,
        keychain: this._keyChain.getKeysets(),
      });
      throw new CTSError(message, { cause: e });
    }
  }

  /**
   * Calculates the fees based on inputs for a given keyset.
   *
   * @param nInputs Number of inputs.
   * @param keysetId KeysetId used to lookup `input_fee_ppk`
   * @returns Fee amount.
   */
  getFeesForKeyset(nInputs: number, keysetId: string): Amount {
    let feePPK: number;
    try {
      // We must NOT fallback to wallet's keyset
      feePPK = this._keyChain.getKeyset(keysetId).fee;
    } catch (e) {
      const message = `No keyset found with ID ${keysetId}`;
      this._logger.error(message, { e });
      throw new CTSError(message, { cause: e });
    }
    // fee = ceil(nInputs * feePPK / 1000). ceilPercent keeps the product in bigint, so a large
    // (ingest-bounded) fee cannot lose integer precision the way number math would.
    return Amount.from(nInputs).ceilPercent(feePPK, 1000);
  }

  /**
   * Fee to add on top of `amount` so the resulting outputs can later be spent at no cost to the
   * receiver (ie sender pays fees). This is the amount `includeFees` adds.
   *
   * @remarks
   * The fee depends on the output count, taken from the default denomination split of `amount`.
   * Pass `nOutputs` when pricing up custom denomination sets.
   * @param amount The amount the receiver should net after swap fees.
   * @param opts.keysetId Optional `keysetId` to price against (default: the wallet's bound keyset)
   * @param opts.nOutputs Optional Override the output count for custom denoms (default: optimal
   *   split).
   * @returns The fee, zero when the keyset charges no input fees.
   */
  getFeesToInclude(amount: AmountLike, opts?: { keysetId?: string; nOutputs?: number }): Amount {
    const keyset = this.getKeyset(opts?.keysetId);
    const parsed = this.parseAmount(amount, 'getFeesToInclude', true);
    const nOutputs = opts?.nOutputs ?? splitAmount(parsed, keyset.keys).length;
    return Amount.sum(this.receiveFeeAmounts(nOutputs, keyset));
  }

  /**
   * Largest spendable amount from a proof set after subtracting the per-proof input fees the mint
   * charges and optionally a melt quote's `fee_reserve`.
   *
   * @remarks
   * Single step of a "melt all" iteration: fetch a melt quote, call this with the quote's
   * `fee_reserve` to get the largest amount that fits, then re-quote for that amount (since
   * `fee_reserve` may shrink with the smaller amount). Repeat until the result stabilises.
   * @param proofs Proofs the caller intends to spend.
   * @param feeReserve Optional. `fee_reserve` from a related melt quote (default: 0)
   * @returns The largest spendable amount, or zero if fees exceed the available total.
   */
  maxSpendableAfterFees(proofs: ProofLike[], feeReserve: AmountLike = 0): Amount {
    const total = sumProofs(proofs);
    const overhead = this.getFeesForProofs(proofs).add(feeReserve);
    return overhead.greaterThanOrEqual(total) ? Amount.zero() : total.subtract(overhead);
  }

  /**
   * Prepares inputs for a mint operation.
   *
   * @remarks
   * Internal method; strips DLEQ (NUT-12), p2pk_e (NUT-28) and spend_info for privacy and
   * serializes witnesses. Returns an array of new proof objects - does not mutate the originals.
   * @param proofs The proofs to prepare.
   * @param keepDleq Optional boolean to keep DLEQ (default: false, strips for privacy).
   * @param keepP2pkE Optional boolean to keep NUT-28 "E" (default: false, strips for privacy).
   * @param keepSpendInfo Optional boolean to keep spend_info (default: false, never for a mint
   *   payload; offline sends keep it because those proofs travel to the receiver, and for a v3
   *   proof spend_info is the only thing that can spend it).
   * @returns Prepared proofs for mint payload.
   */
  private _prepareInputsForMint(
    proofs: Proof[],
    keepDleq: boolean = false,
    keepP2pkE: boolean = false,
    keepSpendInfo: boolean = false,
  ): Proof[] {
    return proofs.map((p) => {
      const witness = this._normalizeWitness(p);
      const { dleq, p2pk_e, spend_info, ...rest } = p; // isolate the wallet-side fields
      let newProof: Proof = { ...rest, witness }; // add back normalized witness
      // Legacy SIG_ALL signs C as text, lowercase; send the spelling that was signed.
      if (typeof rest.C === 'string') newProof.C = rest.C.toLowerCase();
      if (keepP2pkE && p2pk_e) newProof = { ...newProof, p2pk_e };
      if (keepDleq && hasCompleteDleq(p)) newProof = { ...newProof, dleq };
      if (keepSpendInfo && spend_info) newProof = { ...newProof, spend_info };
      return newProof;
    });
  }

  /**
   * The wallet state slice the nutroot signing rules in `wallet/nutroot.ts` read.
   */
  private _nutrootState(): NutrootWalletState {
    return {
      seed: this._seed,
      counters: this.counters,
      logger: this._logger,
      ...(this._mintInfo && { listedLeafTypes: this._mintInfo.nutrootLeafTypes }),
    };
  }

  /**
   * Reports how this wallet can spend each proof: the key path, the script path, or neither.
   *
   * @remarks
   * Offline, and it changes nothing; one result per proof, in input order. It fails closed: a proof
   * or leaf it cannot read throws. `spendable` is not sole control (see `noOtherSpenderUntil`). The
   * full contract is in `docs-src/wallet_ops/spend_locked.md`.
   * @param opts.privkey Static keys to trial-match, for receiver-keyed proofs and leaf keys.
   * @param opts.now Unix seconds to judge locktimes against. Defaults to the current time.
   * @param opts.preimage 64 hex characters. A hashlock leaf it opens is satisfiable once its keys
   *   are covered, on a pre-v3 HTLC as well.
   * @throws If `proofs` is not an array, `opts.preimage` is malformed, or a proof, its lock or a
   *   disclosed leaf cannot be read.
   */
  spendOptions(
    proofs: ProofLike[],
    opts?: { privkey?: string | string[]; now?: number; preimage?: string },
  ): ProofSpendOptions[] {
    this.failIf(!Array.isArray(proofs), 'spendOptions takes an array of proofs');
    this.failIf(
      opts?.preimage !== undefined && !/^[0-9a-f]{64}$/i.test(opts.preimage),
      'spendOptions: preimage must be 64 hex characters',
    );
    return proofSpendOptions(normalizeProofAmounts(proofs), opts, this._nutrootState());
  }

  /**
   * Builds script path plans for the v3 proofs the key path cannot spend: first satisfiable leaf
   * each, else the hashlock leaf a supplied preimage opens, for the `scriptPath` of a send, receive
   * or melt.
   *
   * @remarks
   * Skips non-v3 proofs (they sign in receive, not by plan), proofs the key path spends, and proofs
   * with no plannable leaf; ask {@link Wallet.spendOptions | spendOptions} why a missing proof is
   * stuck. A hashlock leaf is never satisfiable on its own: with `opts.preimage` it is planned when
   * its keys are covered and the preimage opens its hash. An `after` leaf that opened within the
   * last minute is used only when no other leaf is satisfiable. Leaf choice is policy: name plans
   * yourself when a later leaf is preferable (eg a cheaper key roster).
   * @throws If `proofs` is not an array, or `opts.preimage` is not 64 hex characters.
   */
  planScriptPaths(
    proofs: ProofLike[],
    opts?: { privkey?: string | string[]; now?: number; preimage?: string },
  ): ScriptPathPlan[] {
    this.failIf(!Array.isArray(proofs), 'planScriptPaths takes an array of proofs');
    const preimage = opts?.preimage;
    this.failIf(
      preimage !== undefined && !/^[0-9a-f]{64}$/i.test(preimage),
      'planScriptPaths: preimage must be 64 hex characters',
    );
    const plans: ScriptPathPlan[] = [];
    const now = opts?.now ?? Math.floor(Date.now() / 1000);
    const justOpened = (leaf: LeafSpendOption['leaf']) =>
      leaf.type === 'after' && leaf.time > now - AFTER_LEAF_CLOCK_MARGIN_S;
    // Lower is better: a hashlock reveals its preimage; a just-opened leaf may still be shut at the mint
    const cost = (o: LeafSpendOption) =>
      o.leaf.type === 'hashlock' ? 2 : justOpened(o.leaf) ? 1 : 0;
    const blsProofs = normalizeProofAmounts(
      proofs.filter((p) => isBlsKeyset(p.id) && isNutrootSecret(p.secret)),
    );
    const spends = proofSpendOptions(blsProofs, opts, this._nutrootState());
    for (const [i, proof] of blsProofs.entries()) {
      const spend = spends[i];
      if (spend.canSpendKeyPath) continue;
      const open = spend.script.filter((o) => o.satisfiable).sort((a, b) => cost(a) - cost(b))[0];
      if (!open) continue;
      const hashlock = open.leaf.type === 'hashlock';
      plans.push({
        secret: proof.secret,
        leafIndex: open.leafIndex,
        ...(hashlock && { preimage }),
      });
    }
    return plans;
  }

  /**
   * Normalizes a proof's witness for the mint payload.
   *
   * Serializes object witnesses to JSON, strips witnesses from non-NUT-10 secrets (plain secrets
   * with a witness field are rejected by mints), and rebuilds a P2PK or HTLC witness from its
   * defined fields.
   */
  private _normalizeWitness(proof: Proof): string | undefined {
    if (!proof.witness) return undefined;
    // Nutroot (v3) point secrets carry transaction witnesses (key or script path): keep them.
    if (isBlsKeyset(proof.id) && isNutrootSecret(proof.secret)) {
      return typeof proof.witness !== 'string' ? JSON.stringify(proof.witness) : proof.witness;
    }
    const witness =
      typeof proof.witness !== 'string' ? JSON.stringify(proof.witness) : proof.witness;
    let kind: string | undefined;
    try {
      [kind] = parseSecret(proof.secret);
    } catch {
      // Over our length limit a lock still binds at a mint that allows longer secrets: keep it.
      const longLock =
        proof.secret.length > MAX_SECRET_LENGTH && proof.secret.trimStart().startsWith('[');
      if (!longLock) return undefined; // plain secret: strip stray witness
      // Too long to parse here, so the kind is read off the front, as the JSON string it is.
      const first = /^\s*\[\s*("(?:[^"\\]|\\.)*")/.exec(proof.secret)?.[1] ?? 'null';
      try {
        const parsed: unknown = JSON.parse(first);
        kind = typeof parsed === 'string' ? parsed : undefined;
      } catch {
        kind = undefined;
      }
    }
    // A P2PK or HTLC witness goes out as its defined fields only (NUT-11, NUT-14).
    return kind === 'P2PK' || kind === 'HTLC' ? serializeWitnessForMint(witness) : witness;
  }

  /**
   * Decodes a string (`cashuB...`) or raw binary (`craw` + `B`) token.
   *
   * @remarks
   * Rehydrates a token from the space-saving CBOR format, including mapping short keyset ids to
   * their full representation.
   * @param token The token as a string or as binary bytes.
   * @returns Token object.
   */
  public decodeToken(token: string | Uint8Array): Token {
    const keysetIds = this._keyChain.getAllKeysetIds();
    return typeof token === 'string'
      ? getDecodedToken(token, keysetIds)
      : getDecodedTokenBinary(token, keysetIds);
  }

  /**
   * Decodes a NUT-18 payment payload paid at this wallet's mint and unit, with full keyset ids.
   *
   * @remarks
   * Reads the token and legacy forms. Pick the wallet with `PaymentRequest.getPayloadMetadata`
   * first; it must be loaded (`loadMint`), as short keyset ids resolve against its keysets.
   * @param json - Raw payload text (POST body or Nostr DM content).
   * @throws If the payload is malformed, its mint or unit is not this wallet's, or a short keyset
   *   id is unknown or ambiguous.
   */
  decodePaymentPayload(json: string): PaymentRequestPayload {
    // NUT-00: decodeToken resolves short keyset ids before the proofs are used.
    const payload = decodePaymentPayload(json, (token) => this.decodeToken(token));
    const mint = normalizeMintUrl(payload.mint);
    this.failIf(mint !== this.mint.mintUrl, 'Payment payload belongs to a different mint', {
      payload: mint,
      wallet: this.mint.mintUrl,
    });
    this.failIf(payload.unit !== this._unit, 'Payment payload is not in wallet unit', {
      payload: payload.unit,
      wallet: this._unit,
    });
    return payload;
  }

  // -----------------------------------------------------------------
  // Section: Restore
  // -----------------------------------------------------------------

  /**
   * Restores a keyset's deterministic proofs, scanning counters until the gap limit closes.
   *
   * @remarks
   * Each batch is state checked first and only unspent counters are restored, so spent proofs are
   * dropped without ever being blinded; pending ones are kept. `lastCounterWithSignature` covers
   * every issued counter found, spent included. The scan ends only when the gap closes, at
   * `maxCounter` or on `signal`, so set one of those when the mint is not trusted to report
   * honestly. For a raw NUT-09 replay use {@link Wallet.restore}.
   */
  async batchRestore(
    config?: BatchRestoreConfig,
  ): Promise<{ proofs: Proof[]; lastCounterWithSignature?: number }> {
    // v4 took positional numbers; read as options they would silently scan with the defaults.
    this.failIf(
      arguments.length > 1 || (config !== undefined && !isRecord(config)),
      'batchRestore takes one options object (see the v5 migration guide)',
    );
    const keysetId = config?.keysetId ?? this.keysetId;
    const profile = scanProfile(keysetId);
    // Batches in flight each yield on their own budget, so share one frame budget between them:
    // otherwise the thread can go a full budget per batch without a break.
    const budgetMs = YIELD_BUDGET_MS / profile.poolSize;
    const { gapLimit = 300, batchSize = Math.min(this.maxArrayLength, profile.batchSize) } =
      config ?? {};
    let counter = config?.counter ?? 0;
    const bound = config?.maxCounter ?? Number.MAX_SAFE_INTEGER;
    this.failIf(
      !Number.isSafeInteger(counter) || counter < 0 || !Number.isSafeInteger(bound) || bound < 0,
      'counter and maxCounter must be non-negative safe integers',
    );
    // A zero batch would never advance the counter; gapLimit may be Infinity for a bounded scan,
    // but a fractional one would leave the probe width and gap count fractional.
    this.failIf(
      !Number.isSafeInteger(batchSize) ||
        batchSize < 1 ||
        batchSize > this.maxArrayLength ||
        !(Number.isSafeInteger(gapLimit) || gapLimit === Infinity) ||
        gapLimit < 1,
      `batchSize must be a positive integer up to ${this.maxArrayLength} and gapLimit a positive integer or Infinity`,
    );
    // With the gap rule off, only maxCounter can end the scan.
    this.failIf(
      gapLimit === Infinity && config?.maxCounter == null,
      'gapLimit: Infinity needs a maxCounter to end the scan',
    );
    const probeSize = Math.min(gapLimit, this.maxArrayLength);
    const restoredProofs: Proof[] = [];

    let probe = Number.isFinite(gapLimit);
    let lastCounterWithSignature: undefined | number;
    let gapCount = 0; // consecutive never-used counters since the last used one
    let ramp = 1; // batches per wave: doubles while batches keep coming back used, up to the pool

    // Build restore batches in counter order
    while (gapCount < gapLimit && counter <= bound) {
      const batches: Array<{ start: number; count: number }> = [];
      // The one-time probe covers the gapLimit in one request (within the mint's array cap)
      // to save doing a full pool wave scan on unused keysets.
      if (probe) {
        probe = false;
        batches.push({ start: counter, count: Math.min(probeSize, bound - counter + 1) });
      } else {
        // Add enough batches to close the gapLimit from here, or the ramp's speculation if wider
        const needed = Math.ceil((gapLimit - gapCount) / batchSize);
        const width = Math.min(profile.poolSize, Math.max(needed, ramp));
        for (let i = 0; i < width; i++) {
          const start = counter + i * batchSize;
          if (start > bound) break;
          batches.push({ start, count: Math.min(batchSize, bound - start + 1) });
        }
      }
      // Restore the batches via a pool, keeping results in counter order
      const wave = await runPool(batches, profile.poolSize, ({ start, count }) =>
        this.restoreUnspent(start, count, keysetId, { signal: config?.signal, budgetMs }),
      );
      const last = batches[batches.length - 1];
      counter = last.start + last.count;
      // Walk the results in counter order. A fully ramped up wave will likely overshoot
      // a valid gap, but the mint has seen those batches regardless, so check all batches
      // and reset the gapCount if we found anything after the gap.
      wave.forEach((res, i) => {
        const { start, count } = batches[i];
        // Unused batch: adds to gapCount
        if (!res.used) {
          gapCount += count;
          return;
        }
        // Used batch: the gap restarts after its last issued counter
        gapCount = start + count - 1 - res.lastCounterWithSignature;
        ramp = Math.min(ramp * 2, profile.poolSize);
        // push singly: a caller-set batchSize can exceed V8's ~65k spread-argument limit
        for (const p of res.proofs) {
          restoredProofs.push(p);
        }
        lastCounterWithSignature = res.lastCounterWithSignature;
      });
      this.safeCallback(
        config?.onProgress,
        { keysetId, counter, proofs: restoredProofs.length },
        { op: 'batchRestore' },
      );
    }

    return { proofs: restoredProofs, lastCounterWithSignature };
  }

  /**
   * Restores deterministic proofs for every keyset in the wallet's unit.
   *
   * @remarks
   * Runs `batchRestore` per keyset, inactive keysets included, and merges the results. After
   * restoring, advance each keyset's counter from `lastCounters`.
   */
  async restoreAll(
    config?: RestoreAllConfig,
  ): Promise<{ proofs: Proof[]; lastCounters: Record<string, number> }> {
    const keysetIds = this._keyChain.getAllKeysetIds().filter((id) => {
      const ks = this._keyChain.getKeyset(id);
      if (ks.unit !== this.unit) return false;
      // Recover everything this build can read. One keyset from a newer mint must not cost the
      // caller the proofs held on every older one.
      if (ks.version > MAX_SUPPORTED_KEYSET_VERSION_BYTE) {
        this._logger.warn(
          'Skipping keyset during restore: id version byte is newer than this build',
          {
            keysetId: id,
            versionByte: ks.version,
            supported: MAX_SUPPORTED_KEYSET_VERSION_BYTE,
          },
        );
        return false;
      }
      return true;
    });
    let proofs: Proof[] = [];
    const lastCounters: Record<string, number> = {};
    for (const keysetId of keysetIds) {
      const res = await this.batchRestore({ ...config, keysetId });
      // concat, not push-spread: a keyset's result is unbounded and spread
      // arguments hit V8's call-size limit around ~65k elements.
      proofs = proofs.concat(res.proofs);
      if (res.lastCounterWithSignature !== undefined) {
        lastCounters[keysetId] = res.lastCounterWithSignature;
      }
    }
    return { proofs, lastCounters };
  }

  /**
   * Regenerates.
   *
   * @remarks
   * Sends one request per `max_array_length` outputs (the mint's, or 500 when unadvertised).
   * @param start Set starting point for count (first cycle for each keyset should usually be 0)
   * @param count Set number of blinded messages that should be generated.
   * @param options.keysetId Set a custom keysetId to restore from. @see `keyChain)`
   */
  async restore(
    start: number,
    count: number,
    config?: RestoreConfig,
  ): Promise<{ proofs: Proof[]; lastCounterWithSignature?: number }> {
    this.failIfNullish(this._seed, 'Cashu Wallet must be initialized with a seed to use restore');
    assertCounterRange(start, count, this._logger);
    const { keysetId } = config || {};

    // Ensure we have keys - wallet only loads active keysets by default.
    // Under strictCachedKeysets, skip the fetch: getKeyset below reports a keyless keyset.
    // Resolve once: an auto-bound wallet can rebind during the awaits below
    const scanId = keysetId ?? this.keysetId;
    if (!this._strictCachedKeysets) {
      await this._keyChain.ensureKeysetKeys(scanId);
    }
    const keyset = this.getKeyset(scanId);
    const seed = this._seed;

    // create deterministic blank outputs for unknown restore amounts, a chunk at a time so a
    // BLS range does not hold the thread. Zero amount + zero denomination passes splitAmount.
    const outputData: OutputDataLike[] = [];
    for (let offset = 0; offset < count; offset += YIELD_CHUNK_SIZE) {
      this.throwIfAborted(config?.signal);
      if (offset > 0) await yieldToEventLoop();
      this.throwIfAborted(config?.signal);
      const zeros = Array<number>(Math.min(YIELD_CHUNK_SIZE, count - offset)).fill(0);
      const chunk = this._outputDataCreator.createDeterministicData(
        0,
        seed,
        start + offset,
        keyset,
        zeros,
      );
      // One output per counter: the response is mapped back to counters by position.
      assertCreatorOutputs('createDeterministicData', keyset.id, zeros, chunk, this._logger);
      for (const d of chunk) outputData.push(d);
    }

    // One request per maxArrayLength outputs, merged so pairing by B_ still covers the whole range
    const messages = outputsForWire(outputData);
    let outputs: SerializedBlindedMessage[] = [];
    let signatures: SerializedBlindedSignature[] = [];
    const limit = this.maxArrayLength;
    for (let i = 0; i < messages.length; i += limit) {
      const part = await this.mint.restore(
        { outputs: messages.slice(i, i + limit) },
        { signal: config?.signal },
      );
      outputs = outputs.concat(part.outputs);
      signatures = signatures.concat(part.signatures);
    }
    const response = { outputs, signatures };
    await this._ensureKeysetsForSignatures(response.signatures);
    // counters here are contiguous from `start`, so the index maps straight onto one
    const { proofs, lastIndex } = await proofsFromRestoreResponse(
      outputData,
      response,
      (id) => this.keysetForSignature(id),
      { signal: config?.signal },
    );

    return {
      proofs,
      lastCounterWithSignature: lastIndex < 0 ? undefined : start + lastIndex,
    };
  }

  /**
   * Recovers the proofs a swap produced from its preview (NUT-09), for a swap whose response was
   * lost.
   *
   * @remarks
   * Needs no seed: the preview holds every output, random or locked. Outputs the mint has not
   * signed are left out, but empty results do not prove the swap failed, as it may still be in
   * flight: check `groupProofsByState(preview.inputs)` before discarding the preview.
   */
  async restoreSwapPreview(swapPreview: SwapPreview, opts?: AbortOptions): Promise<SendResponse> {
    this.throwIfAborted(opts?.signal);
    this.assertPreviewMint(swapPreview);
    const keepOutputs: OutputDataLike[] = swapPreview?.keepOutputs ?? [];
    const sendOutputs: OutputDataLike[] = swapPreview?.sendOutputs ?? [];
    const outputData = [...keepOutputs, ...sendOutputs];
    this.failIf(outputData.length === 0, 'restoreSwapPreview: preview has no outputs');
    this.assertUniqueOutputSecrets(outputData);

    const response = await this.mint.restore(
      { outputs: outputsForWire(outputData) },
      { signal: opts?.signal },
    );
    // The mint replies only for outputs it signed, in any order, so match them back by B_.
    const signatureByB_ = new Map(response.outputs.map((o, i) => [o.B_, response.signatures[i]]));
    const signed = outputData.filter((d) => signatureByB_.has(d.blindedMessage.B_));
    const signatures = signed.map((d) => signatureByB_.get(d.blindedMessage.B_)!);
    this.validateReturnedSignatures(signatures, signed);

    await this._ensureKeysetsForSignatures(signatures);
    const proofs = await mapInChunks(signed, (d, i) =>
      d.toProof(signatures[i], this.keysetForSignature(signatures[i].id)),
    );
    const keepSet = new Set(keepOutputs);
    return {
      keep: proofs.filter((_, i) => keepSet.has(signed[i])),
      send: proofs.filter((_, i) => !keepSet.has(signed[i])),
    };
  }

  /**
   * State checks a counter range, then restores only the counters that are not spent.
   *
   * @remarks
   * `Y = hash_to_curve(secret)` needs no blinding factor and no unblinding, so the whole range
   * costs one hash per counter. Spent counters are then dropped without ever revealing their `B_`,
   * which shrinks the restore and keeps a passive mint from pairing an issuance with its spend; a
   * mint answering state checks dishonestly can narrow a batch.
   *
   * `used` reports whether the range was ever issued into, which is what ends a scan: a range can
   * be fully spent, so "no proofs returned" does not mean "never used" here.
   */
  private async restoreUnspent(
    start: number,
    count: number,
    keysetId?: string,
    opts?: { signal?: AbortSignal; budgetMs?: number },
  ): Promise<ScanResult> {
    const signal = opts?.signal;
    this.failIfNullish(this._seed, 'Cashu Wallet must be initialized with a seed to use restore');
    const seed = this._seed;
    // Resolve once: an auto-bound wallet can rebind during the awaits below
    const scanId = keysetId ?? this.keysetId;
    // Under strictCachedKeysets, skip the fetch: getKeyset below reports a keyless keyset.
    if (!this._strictCachedKeysets) {
      await this._keyChain.ensureKeysetKeys(scanId);
    }
    const keyset = this.getKeyset(scanId);
    const derive = createSecretAndBlindingFactorDeriver(seed, keyset.id);

    // NUT-07 state check: needs only the secrets, so nothing is blinded until the spent counters have
    // dropped out below. An invalid-scalar counter failed at issuance too, so it holds nothing.
    const counters: number[] = [];
    const secrets: string[] = [];
    const range = Array.from({ length: count }, (_, i) => start + i);
    await mapInChunks(
      range,
      (c) => {
        try {
          secrets.push(bytesToHex(derive(c).secret));
          counters.push(c);
        } catch (e) {
          if (!(e instanceof InvalidScalarError)) throw e;
        }
      },
      opts,
    );
    if (counters.length === 0) return { proofs: [], used: false };
    const states = await this.checkProofsStates(
      secrets.map((secret) => ({ secret, id: keyset.id })),
      opts,
    );

    // Spent counters drop out here, so their B_ is never built or sent. The rest are blinded
    // through the output creator, so a custom crypto backend is honoured here as it is in a swap.
    let lastIssued = -1;
    const outputCounters: number[] = [];
    const secretOf = new Map<number, string>();
    states.forEach((state, i) => {
      if (state.state === CheckStateEnum.SPENT) {
        lastIssued = Math.max(lastIssued, counters[i]);
        return;
      }
      outputCounters.push(counters[i]);
      secretOf.set(counters[i], secrets[i]);
    });
    // Every counter spent: the range is used but holds nothing, so skip the restore entirely.
    if (outputCounters.length === 0) {
      return { proofs: [], lastCounterWithSignature: lastIssued, used: true };
    }
    const outputs = await mapInChunks(
      outputCounters,
      (c) => {
        const method = 'createSingleDeterministicData';
        const output = this._outputDataCreator[method](0, seed, c, keyset.id);
        assertCreatorOutputs(method, keyset.id, [0], [output], this._logger);
        // The response maps back to counters by position, so each output must be its counter's.
        this.failIf(
          decodeUtf8Field(output.secret) !== secretOf.get(c),
          `${method} output for counter ${c} does not carry that counter's secret`,
        );
        return output;
      },
      opts,
    );

    const response = await this.mint.restore({ outputs: outputsForWire(outputs) }, { signal });
    await this._ensureKeysetsForSignatures(response.signatures);
    // outputCounters is ascending, so the last signed index carries the highest live counter
    const { proofs, lastIndex } = await proofsFromRestoreResponse(
      outputs,
      response,
      (id) => this.keysetForSignature(id),
      opts,
    );
    if (lastIndex >= 0) lastIssued = Math.max(lastIssued, outputCounters[lastIndex]);

    if (lastIssued < 0) return { proofs, used: false };
    return { proofs, lastCounterWithSignature: lastIssued, used: true };
  }

  // -----------------------------------------------------------------
  // Section: Create Mint Quote
  // -----------------------------------------------------------------

  /**
   * Creates a mint quote for any payment method.
   *
   * @remarks
   * Generic method for requesting a mint quote. The payload is method-specific but must at minimum
   * include the fields required by the mint for the given method. An optional `normalize` callback
   * can be used to coerce method-specific response fields.
   *
   * For first-class methods, prefer the typed helpers: `createMintQuoteBolt11()`,
   * `createMintQuoteBolt12()`.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', 'bacs', 'swift').
   * @param payload The request body to POST. `unit` is always set to the wallet's unit.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The mint quote response.
   */
  async createMintQuote<TRes extends MintQuoteBaseResponse = MintQuoteGenericResponse>(
    method: string,
    payload: Record<string, unknown>,
    options?: AbortOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes> {
    // Custom methods are fine, but NUT-04 requires the mint to advertise them
    this.requireSupport('mint', method);
    this.requireMintableKeyset('createMintQuote');
    // When the caller locks the quote (NUT-20), validate and normalize the pubkey.
    const rawPubkey = payload.pubkey;
    const normPubkey =
      rawPubkey !== undefined ? normalizeSecpPubkey(rawPubkey as string) : undefined;
    this.checkMintQuoteExpirySeconds(method, payload.expiry_seconds);
    const body = { ...payload, unit: this._unit, ...(normPubkey ? { pubkey: normPubkey } : {}) };
    const res = await this.mint.createMintQuote<TRes>(method, body, {
      normalize: options?.normalize,
      signal: options?.signal,
    });
    assertQuoteUnit(res, this.unit, this._logger);
    return res;
  }

  /**
   * Refuses a requested mint quote lifetime that is not a positive integer or exceeds the mint's
   * advertised maximum. With no maximum advertised the mint decides.
   */
  private checkMintQuoteExpirySeconds(method: string, expirySeconds: unknown): void {
    if (expirySeconds === undefined) return;
    this.failIf(
      !Number.isSafeInteger(expirySeconds) || (expirySeconds as number) <= 0,
      'expirySeconds must be a positive integer',
    );
    const max = this.getMintInfo().maxMintQuoteExpirySeconds(method, this._unit);
    this.failIf(
      max !== undefined && (expirySeconds as number) > max,
      'expirySeconds exceeds the maximum the mint accepts',
      { expirySeconds, max },
    );
  }

  /**
   * Asserts a bolt11 mint quote matches the amount the caller asked for.
   *
   * @remarks
   * For sat and msat quotes the invoice HRP amount is compared too; other units are not directly
   * comparable to the invoice, so only the quoted amount is checked.
   */
  private assertBolt11MintQuoteAmount(res: MintQuoteBolt11Response, expected: Amount): void {
    this.failIf(!res.amount.equals(expected), 'Mint quote amount does not match', {
      expected: expected.toString(),
      quoted: res.amount.toString(),
    });
    if (this._unit !== 'sat' && this._unit !== 'msat') return;
    let msat: bigint | null = null;
    try {
      msat = bolt11AmountMsat(res.request);
    } catch {
      // fall through: an unreadable invoice fails the comparison below
    }
    // Compare the invoice against the requested amount expressed in millisatoshis.
    const expectedMsat = this._unit === 'sat' ? expected.multiplyBy(1000) : expected;
    const matches = msat !== null && expectedMsat.equals(msat);
    this.failIf(!matches, 'Mint quote invoice amount does not match the quote', {
      expected: expected.toString(),
      invoiceMsat: msat,
    });
  }

  /**
   * Requests a bolt11 mint quote locked to `pubkey`. You hold its private key: minting signs with
   * it (`config.privkey`), and a lost key means an unredeemable quote.
   *
   * @remarks
   * Every new quote is locked: {@link Wallet.createQuoteLockKey | createQuoteLockKey} makes a
   * keypair, and a seeded wallet can re-derive a lost one
   * ({@link Wallet.recoverQuoteLockKey | recoverQuoteLockKey}). A mint that cannot lock (no NUT-20)
   * fails the lock echo check before the quote id is returned, so nothing is payable. For an
   * unlocked legacy quote, drop to the generic `createMintQuote()`.
   * @param amount Amount requesting for mint.
   * @param pubkey Public key to lock the quote to.
   * @param options.description Optional description for the mint quote.
   * @param options.expirySeconds Requested quote lifetime in seconds. A mint that predates the
   *   option ignores it, so read the returned `expiry`.
   * @param options.signal Aborts the request.
   */
  async createMintQuoteBolt11(
    amount: AmountLike,
    pubkey: string,
    options?: AbortOptions & { description?: string; expirySeconds?: number },
  ): Promise<MintQuoteBolt11Response> {
    this.requireSupport('mint', 'bolt11');
    this.requireMintableKeyset('createMintQuoteBolt11');
    this.failIf(typeof pubkey !== 'string', 'A pubkey is required to lock the mint quote');
    this.failIf(
      typeof options === 'string',
      'The description is now passed in options: { description } (see the v5 migration guide)',
    );
    const description = options?.description;
    this.failIf(
      description !== undefined && typeof description !== 'string',
      'description must be a string',
    );
    const normPubkey = normalizeSecpPubkey(pubkey);
    const mintAmount = this.parseAmount(amount, 'createMintQuoteBolt11');
    this.checkMintQuoteExpirySeconds('bolt11', options?.expirySeconds);
    // Check if mint supports description for bolt11
    if (description) {
      const mintInfo = this.getMintInfo();
      if (!mintInfo.supportsNut04Description('bolt11', this._unit)) {
        this.fail('Mint does not support description for bolt11');
      }
    }
    const mintQuotePayload: MintQuoteBolt11Request = {
      unit: this._unit,
      amount: mintAmount,
      description: description,
      pubkey: normPubkey,
      expiry_seconds: options?.expirySeconds,
    };
    const res = await this.mint.createMintQuoteBolt11(mintQuotePayload, options);
    assertQuoteUnit(res, this.unit, this._logger);
    this.assertBolt11MintQuoteAmount(res, mintAmount);
    return res;
  }

  /**
   * Creates a quote lock keypair: seed-derived under the mint identity (consuming this mint's quote
   * counter) when seeded, random otherwise.
   *
   * @remarks
   * Derived keys are recoverable via {@link Wallet.recoverQuoteLockKey | recoverQuoteLockKey};
   * random ones exist only in the returned object, so persist the key with its quote. `{ random:
   * true }` forces a random key on a seeded wallet, consuming no counter: for throwaway quotes (eg
   * estimation) that must not pollute the recovery scan, or for a mint that publishes no NUT-06
   * `pubkey` to scope the derivation to.
   * @throws {@link CTSError} On a seeded wallet whose mint publishes no `pubkey`, unless `random`.
   */
  async createQuoteLockKey(opts?: {
    random?: boolean;
  }): Promise<{ pubkey: string; privkey: string }> {
    const seed = opts?.random ? undefined : this._seed;
    const mintPubkey = seed ? this.requireMintIdentity('createQuoteLockKey') : undefined;
    return createQuoteLockKeyPair(seed, mintPubkey, async () => {
      const counterKey = quoteCounterKey(mintPubkey!);
      const range = await this._counterSource.reserve(counterKey, 1);
      // Event-persisted sources must see the quote cursor move too, or a restart
      // re-derives keys already handed out.
      this.on._emitCountersReserved({
        counterKey,
        start: range.start,
        count: range.count,
        next: range.start + range.count,
      });
      return range.start;
    });
  }

  /**
   * Recovers a seed-derived quote lock key from the quote's lock pubkey by scanning the quote
   * counter. Returns undefined for a pubkey this seed never derived.
   *
   * @remarks
   * Offline disaster recovery for a lost quote `privkey`; the happy path is persisting the
   * `privkey` that `createQuoteLockKey` returns, beside the quote. Targeted, not discovery: one
   * HMAC and one point multiply per counter. Keys are scoped to the mint identity, not a keyset
   * (NUT-13 type `0x04`), so a rotation cannot strand the key but only this mint's quotes are
   * found. A key found at or past the quote counter moves the counter past it, reported through
   * `countersReserved`. The scan yields every few frames; `signal` stops it with
   * `CallerAbortError`.
   * @param options.mintPubkey - Scan under this NUT-06 identity key instead of the mint's current
   *   one, for a quote created before the mint changed it.
   * @param options.derivation - `'bip32'` scans the NUT-20 BIP-32 path instead, for a quote locked
   *   by another wallet on the same seed. This wallet never issues on that path and keeps no
   *   counter for it.
   * @param options.minCounter - First counter scanned. Default 0.
   * @param options.maxCounter - Last counter scanned (inclusive). Defaults to 1024 counters from
   *   `minCounter`, or 128 past the quote counter if that is further.
   * @throws {@link CTSError} On a seedless wallet, which has nothing to scan, or a mint with no
   *   NUT-06 `pubkey` when no `mintPubkey` is given.
   */
  async recoverQuoteLockKey(
    pubkey: string,
    options?: AbortOptions & {
      mintPubkey?: string;
      derivation?: 'hmac' | 'bip32';
      minCounter?: number;
      maxCounter?: number;
    },
  ): Promise<string | undefined> {
    this.failIf(!this._seed, 'recoverQuoteLockKey requires a seeded wallet');
    const published = this.getMintInfo().pubkey;
    const found = await scanQuoteLockKey(pubkey, published, this._nutrootState(), options);
    if (!found?.counterKey) return found?.privkey;
    const { counterKey } = found;
    const before = await this.counters.peekNext(counterKey);
    if (found.counter >= before) {
      // The key was handed out before, so the cursor must not hand it out again.
      await this._counterSource.advanceToAtLeast(counterKey, found.counter + 1);
      const next = await this.counters.peekNext(counterKey);
      this.on._emitCountersReserved({ counterKey, start: before, count: next - before, next });
    }
    return found.privkey;
  }

  /**
   * The mint's NUT-06 identity `pubkey`, which scopes quote lock derivation.
   */
  private requireMintIdentity(what: string): string {
    // The pubkey is taken as published until mint info signatures are verified.
    const pubkey = this.getMintInfo().pubkey;
    this.failIf(
      !pubkey,
      `${what}: the mint publishes no NUT-06 pubkey to scope quote lock keys to`,
    );
    return normalizeSecpPubkey(pubkey);
  }

  /**
   * The `mintPubkey` field for a new preview: the mint's NUT-06 `pubkey` if it publishes a valid
   * one.
   */
  private previewMint(): { mintPubkey?: string } {
    const pubkey = this._mintInfo?.pubkey ?? '';
    return isValidSecpPubkey(pubkey) ? { mintPubkey: pubkey.toLowerCase() } : {};
  }

  /**
   * Refuses a preview that records a different mint than this wallet's, before anything is sent.
   *
   * @remarks
   * A preview that records no mint is not checked.
   */
  private assertPreviewMint(preview: { mintPubkey?: string }): void {
    if (preview?.mintPubkey == null) return;
    this.getMintInfo(); // throws on a wallet that has not loaded
    const { mintPubkey } = this.previewMint();
    this.failIf(mintPubkey !== preview.mintPubkey, 'Preview was prepared at a different mint', {
      preview: preview.mintPubkey,
      wallet: mintPubkey,
    });
  }

  /**
   * Requests a mint quote from the mint. Response returns a Lightning BOLT12 offer for the
   * requested given amount and unit.
   *
   * @param pubkey Public key to lock the quote to.
   * @param options.amount BOLT12 offer amount requesting for mint. If not specified, the offer will
   *   be amountless.
   * @param options.description Description for the mint quote.
   * @param options.expirySeconds Requested quote lifetime in seconds. A mint that predates the
   *   option returns an offer with no expiry, which fails here.
   * @param options.signal Aborts the request.
   * @returns The mint will return a mint quote with a BOLT12 offer for minting tokens of the
   *   specified amount and unit.
   */
  async createMintQuoteBolt12(
    pubkey: string,
    options?: AbortOptions & { amount?: AmountLike; description?: string; expirySeconds?: number },
  ): Promise<MintQuoteBolt12Response> {
    this.requireSupport('mint', 'bolt12');
    this.requireMintableKeyset('createMintQuoteBolt12');
    this.failIf(typeof pubkey !== 'string', 'A pubkey is required to lock the mint quote');
    const normPubkey = normalizeSecpPubkey(pubkey);
    // Check if mint supports description for bolt12
    const mintInfo = this.getMintInfo();
    if (options?.description && !mintInfo.supportsNut04Description('bolt12', this._unit)) {
      this.fail('Mint does not support description for bolt12');
    }
    this.checkMintQuoteExpirySeconds('bolt12', options?.expirySeconds);

    const amount =
      options?.amount !== undefined
        ? this.parseAmount(options.amount, 'createMintQuoteBolt12')
        : undefined;

    const mintQuotePayload: MintQuoteBolt12Request = {
      pubkey: normPubkey,
      unit: this._unit,
      amount,
      description: options?.description,
      expiry_seconds: options?.expirySeconds,
    };

    const res = await this.mint.createMintQuoteBolt12(mintQuotePayload, {
      signal: options?.signal,
    });
    assertQuoteUnit(res, this.unit, this._logger);
    // The offer itself is opaque here, so the quoted amount is the only thing to hold the mint to.
    const amountMatches =
      amount === undefined ? res.amount === null : res.amount !== null && res.amount.equals(amount);
    this.failIf(!amountMatches, 'Mint quote amount does not match', {
      expected: amount?.toString() ?? null,
      quoted: res.amount?.toString() ?? null,
    });
    return res;
  }

  /**
   * Requests an onchain mint quote from the mint. Response returns a Bitcoin address for the
   * requested unit.
   *
   * @param pubkey Public key to lock the quote to. Required for onchain minting.
   * @param options.expirySeconds Requested quote lifetime in seconds; omitted, the quote does not
   *   expire. A mint that predates the option returns no expiry, which fails here.
   * @param options.signal Aborts the request.
   * @returns The mint will return a mint quote with a Bitcoin address for minting tokens.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async createMintQuoteOnchain(
    pubkey: string,
    options?: AbortOptions & { expirySeconds?: number },
  ): Promise<MintQuoteOnchainResponse> {
    this.requireSupport('mint', 'onchain');
    this.requireMintableKeyset('createMintQuoteOnchain');
    this.failIf(typeof pubkey !== 'string', 'A pubkey is required to lock the mint quote');
    const normPubkey = normalizeSecpPubkey(pubkey);
    this.checkMintQuoteExpirySeconds('onchain', options?.expirySeconds);
    const res = await this.mint.createMintQuoteOnchain(
      { unit: this._unit, pubkey: normPubkey, expiry_seconds: options?.expirySeconds },
      { signal: options?.signal },
    );
    assertQuoteUnit(res, this.unit, this._logger);
    return res;
  }

  // -----------------------------------------------------------------
  // Section: Check Mint Quote
  // -----------------------------------------------------------------

  /**
   * Checks an existing mint quote for any payment method.
   *
   * @remarks
   * Generic method for checking a mint quote status. An optional `normalize` callback can be used
   * to coerce method-specific response fields.
   *
   * For first-class methods, prefer the typed helpers: `checkMintQuoteBolt11()`,
   * `checkMintQuoteBolt12()`.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', 'bacs', 'swift').
   * @param quote Quote ID or quote object (must have a `quote` field).
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The mint quote response.
   */
  async checkMintQuote<TRes extends MintQuoteBaseResponse = MintQuoteGenericResponse>(
    method: string,
    quote: string | Pick<TRes, 'quote'>,
    options?: AbortOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes> {
    const quoteId = typeof quote === 'string' ? quote : (quote as { quote: string }).quote;
    return this.mint.checkMintQuote<TRes>(method, quoteId, {
      normalize: options?.normalize,
      signal: options?.signal,
    });
  }

  /**
   * Gets an existing mint quote from the mint.
   *
   * @param quote Quote ID.
   * @returns The mint will create and return a Lightning invoice for the specified amount.
   */
  async checkMintQuoteBolt11(
    quote: string | MintQuoteBolt11Response,
    opts?: AbortOptions,
  ): Promise<MintQuoteBolt11Response> {
    const quoteId = typeof quote === 'string' ? quote : quote.quote;
    const res = await this.mint.checkMintQuoteBolt11(quoteId, opts);
    // No caller-side expectation here, so check the invoice against the quote's own amount.
    this.assertBolt11MintQuoteAmount(res, res.amount);
    return res;
  }

  /**
   * Gets an existing BOLT12 mint quote from the mint.
   *
   * @param quote Quote ID.
   * @returns The latest mint quote for the given quote ID.
   */
  async checkMintQuoteBolt12(quote: string, opts?: AbortOptions): Promise<MintQuoteBolt12Response> {
    return this.mint.checkMintQuoteBolt12(quote, opts);
  }

  /**
   * Gets an existing onchain mint quote from the mint.
   *
   * @param quote Quote ID.
   * @returns The latest mint quote for the given quote ID.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async checkMintQuoteOnchain(
    quote: string,
    opts?: AbortOptions,
  ): Promise<MintQuoteOnchainResponse> {
    return this.mint.checkMintQuoteOnchain(quote, opts);
  }

  /**
   * Checks existing mint quotes for any payment method in one batched request.
   *
   * @remarks
   * Generic method for checking multiple mint quote statuses. An optional `normalize` callback can
   * be used to coerce method-specific response fields. Mints that predate this endpoint return an
   * error; callers can fall back to `checkMintQuote()` per quote id when needed.
   *
   * For first-class methods, prefer the typed helpers: `checkMintQuoteBatchBolt11()`,
   * `checkMintQuoteBatchBolt12()`.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', 'bacs', 'swift').
   * @param quotes Quote IDs or quote objects (each object must have a `quote` field).
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns Mint quote responses in request order.
   * @experimental only supported by CDK mint >= 0.16.0
   */
  async checkMintQuoteBatch<TRes extends MintQuoteBaseResponse = MintQuoteGenericResponse>(
    method: string,
    quotes: Array<string | Pick<TRes, 'quote'>>,
    options?: AbortOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes[]> {
    const nut29 = this.requireNut29(method, 'checkMintQuoteBatch', 'checkMintQuote');
    this.assertBatchSize(quotes.length, nut29, 'checkMintQuoteBatch');
    const quoteIds = quotes.map((quote) => (typeof quote === 'string' ? quote : quote.quote));
    return this.mint.checkMintQuoteBatch<TRes>(method, quoteIds, {
      normalize: options?.normalize,
      signal: options?.signal,
    });
  }

  /**
   * Checks existing BOLT11 mint quotes in one batched request.
   *
   * @remarks
   * Mints that predate this endpoint return an error; callers can fall back to
   * `checkMintQuoteBolt11()` per quote id when needed.
   * @param quotes Quote IDs or quote objects.
   * @returns Updated BOLT11 mint quotes in request order.
   * @experimental only supported by CDK mint >= 0.16.0
   */
  async checkMintQuoteBatchBolt11(
    quotes: Array<string | MintQuoteBolt11Response>,
    opts?: AbortOptions,
  ): Promise<MintQuoteBolt11Response[]> {
    const nut29 = this.requireNut29('bolt11', 'checkMintQuoteBatchBolt11', 'checkMintQuoteBolt11');
    this.assertBatchSize(quotes.length, nut29, 'checkMintQuoteBatchBolt11');
    const quoteIds = quotes.map((quote) => (typeof quote === 'string' ? quote : quote.quote));
    const res = await this.mint.checkMintQuoteBatchBolt11(quoteIds, opts);
    for (const quote of res) this.assertBolt11MintQuoteAmount(quote, quote.amount);
    return res;
  }

  /**
   * Checks existing BOLT12 mint quotes in one batched request.
   *
   * @remarks
   * Mints that predate this endpoint return an error; callers can fall back to
   * `checkMintQuoteBolt12()` per quote id when needed.
   * @param quotes Quote IDs or quote objects.
   * @returns Updated BOLT12 mint quotes in request order.
   * @experimental only supported by CDK mint >= 0.16.0
   */
  async checkMintQuoteBatchBolt12(
    quotes: Array<string | MintQuoteBolt12Response>,
    opts?: AbortOptions,
  ): Promise<MintQuoteBolt12Response[]> {
    const nut29 = this.requireNut29('bolt12', 'checkMintQuoteBatchBolt12', 'checkMintQuoteBolt12');
    this.assertBatchSize(quotes.length, nut29, 'checkMintQuoteBatchBolt12');
    const quoteIds = quotes.map((quote) => (typeof quote === 'string' ? quote : quote.quote));
    return this.mint.checkMintQuoteBatchBolt12(quoteIds, opts);
  }

  // -----------------------------------------------------------------
  // Section: Mint Proofs
  // -----------------------------------------------------------------

  private validateReturnedSignatures(
    signatures: SerializedBlindedSignature[],
    outputData: OutputDataLike[],
  ): void {
    // With DLEQ we can verify the returned blinded signature is paired to the original B_.
    // Without DLEQ, equal-denomination reordering is a protocol trust assumption.
    const requiresDleq =
      this._requireSigDleq && (this._mintInfo?.isSupported(12).supported ?? false);

    for (let i = 0; i < signatures.length; i++) {
      this.failIf(
        signatures[i] == undefined,
        `Mint response is missing a signature at index ${i}. Inputs may already be spent; if the wallet is seeded, try restoring (NUT-09) to recover.`,
      );
      // amount=0 marks a blank (NUT-08 fee change, NUT-09 restore): the mint chooses the amount
      // and, after a rotation, the keyset. Otherwise the mint must return exactly what was asked,
      // or it's a downgrade attack.
      const blank = outputData[i].blindedMessage.amount.isZero();
      // A zero-value signature on a blank carries no ecash and is dropped by the caller (NUT-08),
      // so nothing here applies to it, the DLEQ requirement included.
      if (blank && signatures[i].amount.isZero()) continue;
      this.failIf(
        !blank && signatures[i].id !== outputData[i].blindedMessage.id,
        `Mint signature keyset id at index ${i} does not match output: expected ${outputData[i].blindedMessage.id}, got ${signatures[i].id}. Inputs may already be spent; if the wallet is seeded, try restoring (NUT-09) to recover.`,
      );
      this.failIf(
        !blank && !signatures[i].amount.equals(outputData[i].blindedMessage.amount),
        `Mint returned signature with wrong amount at index ${i}: expected ${outputData[i].blindedMessage.amount.toString()}, got ${signatures[i].amount.toString()}. Inputs may already be spent; if the wallet is seeded, try restoring (NUT-09) to recover.`,
      );
      // v3 (BLS) signatures intentionally omit DLEQ — pairing verification replaces it.
      const isV3 = isBlsKeyset(signatures[i].id);
      this.failIf(
        requiresDleq && !isV3 && !signatures[i].dleq,
        `Mint supports NUT-12, but returned a signature without DLEQ proof at index ${i}. Inputs may already be spent; if the wallet is seeded, try restoring (NUT-09) to recover.`,
      );
    }
  }

  private validateMintQuoteAvailableAmount(
    method: string,
    paid: AmountLike,
    issued: AmountLike,
    requestedAmount: Amount,
  ): void {
    const amountPaid = Amount.from(paid);
    const amountIssued = Amount.from(issued);
    // A 0/0 snapshot may simply have been fetched before the payment was made (create -> pay
    // externally -> mint with the original object); the mint is the source of truth.
    if (amountPaid.isZero() && amountIssued.isZero()) {
      return;
    }
    const availableAmount = amountPaid.subtract(amountIssued);
    this.failIf(
      requestedAmount.greaterThan(availableAmount),
      `Mint quote has only ${availableAmount.toString()} available to mint; requested ${requestedAmount.toString()}`,
      {
        method,
        amount_paid: amountPaid.toString(),
        amount_issued: amountIssued.toString(),
        requestedAmount: requestedAmount.toString(),
      },
    );
  }

  /**
   * @internal
   */
  computeY(secret: string, keysetId: string): string {
    assertSpendableVersion(keysetId, this._logger);
    return this._hashToCurve(secret, keysetId);
  }

  /**
   * Mints proofs for any payment method.
   *
   * @remarks
   * Generic convenience method that calls `prepareMint(method, …)` followed by `completeMint()`.
   *
   * Intended primarily for custom payment methods. For first-class methods, prefer
   * `mintProofsBolt11()` or `mintProofsBolt12()`, which keep the method-specific wallet ergonomics
   * and validation.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', 'bacs', 'swift').
   * @param amount Amount to mint.
   * @param quote The mint quote object (must have at least a `quote` field).
   * @param config Optional parameters (e.g. privkey for locked quotes).
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns Minted proofs.
   */
  async mintProofs<TQuote extends Pick<MintQuoteBaseResponse, 'quote'>>(
    method: string,
    amount: AmountLike,
    quote: TQuote,
    config?: MintProofsConfig,
    outputType?: OutputType,
  ): Promise<Proof[]> {
    const preview = await this.prepareMint(method, amount, quote, config, outputType);
    return this.completeMint(preview); // no abort
  }

  /**
   * Mint proofs for a bolt11 quote.
   *
   * @remarks
   * Convenience helper for the common BOLT11 flow. Internally this uses `prepareMint('bolt11',…)`
   * followed by `completeMint()`. Use `prepareMint()` directly when you need the generic method
   * based API or want to persist a replay-safe preview before completion. A quote ID is fetched
   * before minting; pass a full quote object to avoid that request.
   * @param amount Amount to mint.
   * @param quote Mint quote ID or object (bolt11).
   * @param config Optional parameters (e.g. privkey for locked quotes).
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns Minted proofs.
   */
  async mintProofsBolt11(
    amount: AmountLike,
    quote: string | MintQuoteBolt11Response,
    config?: MintProofsConfig,
    outputType?: OutputType,
  ): Promise<Proof[]> {
    this.requireSupport('mint', 'bolt11');
    if (typeof quote === 'string') {
      quote = await this.checkMintQuoteBolt11(quote, { signal: config?.signal });
    }
    assertQuoteUnit(quote, this.unit, this._logger);
    const preview = await this.prepareMint('bolt11', amount, quote, config, outputType);
    return this.completeMint(preview); // no abort
  }

  /**
   * Mints proofs for a bolt12 quote.
   *
   * @remarks
   * Convenience helper for the common BOLT12 flow. Internally this uses `prepareMint('bolt12',…)`
   * followed by `completeMint()`. Use `prepareMint()` directly when you need the generic method
   * based API or want to persist a replay-safe preview before completion.
   * @param amount Amount to mint.
   * @param quote Bolt12 mint quote.
   * @param config The quote's `privkey` or a `sign` callback, plus optional parameters (e.g.
   *   keysetId).
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns Minted proofs.
   */
  async mintProofsBolt12(
    amount: AmountLike,
    quote: MintQuoteBolt12Response,
    config: MintProofsConfig,
    outputType?: OutputType,
  ): Promise<Proof[]> {
    this.failIfPositionalPrivkey(config);
    this.requireSupport('mint', 'bolt12');
    const preview = await this.prepareMint('bolt12', amount, quote, config, outputType);
    return this.completeMint(preview); // no abort
  }

  /**
   * Mints proofs using an onchain quote.
   *
   * @remarks
   * Convenience helper for the onchain flow. Pubkey is always required for onchain mint quotes, so
   * `privkey` or `sign` is always needed. Use `prepareMint()` directly when you need the generic
   * method based API or want to persist a replay-safe preview before completion.
   * @param amount Amount to mint.
   * @param quote Onchain mint quote.
   * @param config The `privkey` for the pubkey the quote is locked to, or a `sign` callback, plus
   *   optional parameters (e.g. keysetId).
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns Minted proofs.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async mintProofsOnchain(
    amount: AmountLike,
    quote: MintQuoteOnchainResponse,
    config: MintProofsConfig,
    outputType?: OutputType,
  ): Promise<Proof[]> {
    this.failIfPositionalPrivkey(config);
    this.requireSupport('mint', 'onchain');
    const preview = await this.prepareMint('onchain', amount, quote, config, outputType);
    return this.completeMint(preview); // no abort
  }

  /**
   * Refuses a key in the config slot, which is where v4 took it positionally.
   */
  private failIfPositionalPrivkey(config: unknown): void {
    this.failIf(
      typeof config === 'string',
      'The quote key is now passed in config: { privkey } (see the v5 migration guide)',
    );
  }

  /**
   * Prepare a mint transaction for replay and later completion.
   *
   * @remarks
   * Generic method-oriented mint API. This supports current methods such as `bolt11` and `bolt12`
   * as well as future custom methods exposed by the mint. For first-class typed ergonomics with the
   * built-in methods, prefer `mintProofsBolt11()`, `mintProofsBolt12()`, or
   * `wallet.ops.mintBolt11()/mintBolt12()`.
   *
   * Returns a `MintPreview` with the quote, output data and NUT-20 signature that `completeMint`
   * sends. Persist this preview to support NUT-19 replay safety.
   * @param quote The mint quote for this method. A mint response is used as given; anything short
   *   of one, such as `{ quote: string }`, is read from the mint and merged over what you passed,
   *   so the unit and accounting checks run against the mint's values. Pass `config.privkey` to
   *   produce a NUT-20 signature regardless of whether the quote carries a `pubkey` field. On a v3
   *   keyset the signature binds the quote's `amount_issued`, so a stored quote another draw has
   *   moved fails with 20008: pass `{ quote: id }` to read it fresh.
   */
  async prepareMint<TQuote extends Pick<MintQuoteBaseResponse, 'quote'>>(
    method: string,
    amount: AmountLike,
    quote: TQuote,
    config?: MintProofsConfig,
    outputType?: OutputType,
  ): Promise<MintPreview<TQuote>> {
    this.throwIfAborted(config?.signal);
    this.failIf(
      typeof quote === 'string',
      `prepareMint: expected a quote object, not a string ID. Pass { quote: id } and the wallet reads it from the mint.`,
    );
    this.failIf(
      typeof quote.quote !== 'string' || quote.quote.length === 0,
      'prepareMint: the quote needs its id',
    );
    // Keep the caller's quote type while reading optional protocol fields. Stored accounting
    // may still be AmountLike; validateMintQuoteAvailableAmount normalizes it before use.
    let resolvedQuote: TQuote & Partial<MintQuoteBaseResponse> = quote;
    // Mint fills the unit and accounting on every response; fetch any missing fields first.
    // Merge rather than swap: the mint's values win on every field it sends, and anything the
    // caller carries on its own quote type survives into the request, transcript and preview.
    if (
      resolvedQuote.unit == null ||
      resolvedQuote.amount_paid == null ||
      resolvedQuote.amount_issued == null
    ) {
      const fetched = await this.checkMintQuote<MintQuoteBaseResponse>(method, quote.quote, {
        signal: config?.signal,
      });
      resolvedQuote = { ...quote, ...definedOnly(fetched) };
    }
    assertQuoteUnit(resolvedQuote, this.unit, this._logger);
    const requestedAmount = this.parseAmount(amount, `prepareMint: ${method}`);
    // Resolution above guarantees both, so a gap here is this wallet's bug, not the mint's.
    this.failIfNullish(resolvedQuote.amount_paid, 'prepareMint: quote accounting is unavailable');
    this.failIfNullish(resolvedQuote.amount_issued, 'prepareMint: quote accounting is unavailable');
    this.validateMintQuoteAvailableAmount(
      method,
      resolvedQuote.amount_paid,
      resolvedQuote.amount_issued,
      requestedAmount,
    );
    outputType = outputType ?? this.defaultOutputType(); // Fallback to policy
    const { keysetId, proofsWeHave, onCountersReserved } = config ?? {};
    const privkey = config?.privkey;

    // Shape output type and denominations for our proofs
    // we are receiving, so no includeFees.
    const keyset = this.getOutputKeyset(keysetId); // specified or wallet keyset
    let mintOT = this.configureOutputs(
      requestedAmount,
      keyset,
      outputType,
      false, // no fees
      proofsWeHave,
    );
    const mintAmount = this.preparedTotal(mintOT);

    // Assign counters atomically if OutputType is deterministic
    // and the counter is zero (auto-assign)
    const autoCounters = await this.addCountersToOutputTypes(keyset.id, mintOT);
    [mintOT] = autoCounters.outputTypes;
    if (autoCounters.used) {
      this.safeCallback(onCountersReserved, autoCounters.used, { op: 'mintProofs' });
    }
    this._logger.debug('mint counter', {
      counter: autoCounters.used,
      mintOT: stringifyOutputTypeForLog(mintOT),
    });

    const outputs = this.createOutputData(mintAmount, keyset, mintOT);
    const blindedMessages = outputsForWire(outputs);
    const v3 = this.mintsOntoV3(blindedMessages);

    // Sign whenever a privkey or sign callback is provided — quote.pubkey may be absent if only
    // the quote ID was stored, but the caller still needs to produce a NUT-20 signature
    let signature: string | undefined;
    // The key is caller state, passed in config; nothing is recovered implicitly
    // (recoverQuoteLockKey is the explicit tool for a seeded wallet that lost it).
    const sign = config?.sign;
    const quotePubkey = resolvedQuote.pubkey;
    if (quotePubkey && !(v3 && config?.deferQuoteSignatures)) {
      this.failIf(
        !privkey && !sign,
        'Can not sign locked quote without private key or sign callback (see recoverQuoteLockKey)',
      );
    }
    if (privkey || sign) {
      let signingKey: string | undefined;
      if (privkey) {
        this.failIf(
          !quotePubkey && Array.isArray(privkey),
          `prepareMint: multiple privkeys supplied for a quote without pubkey`,
        );
        signingKey = quotePubkey
          ? this.quoteSigningKey(quotePubkey, privkey, !!sign)
          : Array.isArray(privkey)
            ? privkey[0]
            : privkey;
        this.failIf(
          !signingKey && !sign,
          'prepareMint: privkey is empty or correct privkey not provided',
        );
      }
      const request: MintQuoteSignRequest = {
        digest: new Uint8Array(),
        quoteId: resolvedQuote.quote,
        outputs: blindedMessages,
      };
      if (v3) {
        // V3 (nutroot secrets): the quote is a transaction input; its lock key signs the
        // quote input digest (NUT-10). No legacy fallback on v3 keysets.
        // The quote input commits the amount this request issues and its lock key (NUT-04).
        this.failIf(!quotePubkey, 'prepareMint: a v3 mint needs the quote lock pubkey');
        const tx = inputsForPayload({
          mintQuotes: [
            {
              quoteId: resolvedQuote.quote,
              amount: mintAmount,
              lockKey: quotePubkey!,
              issued: resolvedQuote.amount_issued,
            },
          ],
          outputs: blindedMessages,
        });
        const { digest, inputContainer } = tx.quotes.get(resolvedQuote.quote)!;
        Object.assign(request, {
          digest,
          transactionMessage: tx.transactionMessage,
          inputContainer,
        });
      } else {
        request.digest = mintQuoteDigest(resolvedQuote.quote, blindedMessages);
      }
      if (signingKey) {
        signature = schnorrSignDigest(request.digest, signingKey);
      } else {
        signature = await sign!(request);
        // A wrong signer fails here, not at the mint; without a quote pubkey there is nothing
        // to check against, as with a bare privkey.
        this.failIf(
          !!quotePubkey && !schnorrVerifyDigest(signature, request.digest, quotePubkey),
          'prepareMint: the sign callback returned a signature the quote pubkey does not verify',
        );
      }
    }

    this.throwIfAborted(config?.signal);
    return {
      method,
      quote: resolvedQuote,
      outputData: outputs,
      signature,
      ...this.previewMint(),
    };
  }

  /**
   * Runs a mint request, logging the likely cause when the mint refuses the quote signature.
   */
  private async withQuoteSignatureHint(
    attempt: () => Promise<MintResponse>,
  ): Promise<MintResponse> {
    try {
      return await attempt();
    } catch (e) {
      if (isMintOperationError(e) && e.code === MINT_QUOTE_SIGNATURE_INVALID_CODE) {
        this._logger.warn(
          'Mint rejected the NUT-20 quote signature (20008). A mint older than Nutshell 0.20.3 or CDK 0.18.0 expects a message cashu-ts no longer signs.',
        );
      }
      throw e;
    }
  }

  /**
   * Complete a prepared mint transaction.
   *
   * @remarks
   * Use with a `MintPreview` returned by `prepareMint()`. This is the second step of the generic
   * mint flow and is also what the named convenience helpers use internally.
   * @param mintPreview Preview returned by prepareMint.
   * @returns Minted proofs.
   * @throws {@link StaleKeysetError} If the mint rejects the outputs' keyset.
   */
  async completeMint(
    mintPreview: MintPreview<Pick<MintQuoteBaseResponse, 'quote'>>,
    opts?: CompleteMintOptions,
  ): Promise<Proof[]> {
    this.assertPreviewMint(mintPreview);
    const { quote, outputData, method, signature } = mintPreview;
    this.assertUniqueOutputSecrets(outputData);
    const request: MintRequest = {
      quote: quote.quote,
      outputs: outputsForWire(outputData),
      ...(signature !== undefined ? { signature } : {}),
    };
    const { signatures } = await this.withStaleKeysetRepair(() =>
      this.withQuoteSignatureHint(() => this.mint.mint(method, request, opts)),
    );
    this.failIf(
      signatures.length !== outputData.length,
      `Mint returned ${signatures.length} signatures, expected ${outputData.length}. The mint quote may already be marked issued; if the wallet is seeded, try restoring (NUT-09) to recover.`,
    );
    this.validateReturnedSignatures(signatures, outputData);

    // Unblind under the keyset each signature names, as custom outputs may pick their own.
    await this._ensureKeysetsForSignatures(signatures);
    this._logger.debug('MINT COMPLETED', {
      amounts: outputData.map((o) => o.blindedMessage.amount.toString()),
    });
    return mapInChunks(outputData, (d, i) =>
      d.toProof(signatures[i], this.keysetForSignature(signatures[i].id)),
    );
  }

  /**
   * Validates a batch's quotes and reads back, in one request, those that are not a full mint
   * response (as `prepareMint` does for one quote).
   */
  private async resolveBatchMintQuotes<TQuote extends Pick<MintQuoteBaseResponse, 'quote'>>(
    method: string,
    entries: Array<{ amount: AmountLike; quote: TQuote & Partial<MintQuoteBaseResponse> }>,
    signal?: AbortSignal,
  ): Promise<Array<{ amount: AmountLike; quote: TQuote & Partial<MintQuoteBaseResponse> }>> {
    const unresolved: string[] = [];
    for (const entry of entries) {
      this.failIf(
        typeof entry.quote !== 'object' || entry.quote === null,
        `prepareBatchMint: expected a quote object, not a string ID. Pass { quote: id } and the wallet reads it from the mint.`,
      );
      this.failIf(
        typeof entry.quote.quote !== 'string' || entry.quote.quote.length === 0,
        'prepareBatchMint: every quote needs its id',
      );
      if (
        entry.quote.unit != null &&
        entry.quote.amount_paid != null &&
        entry.quote.amount_issued != null
      ) {
        assertQuoteUnit(entry.quote, this.unit, this._logger);
      } else {
        unresolved.push(entry.quote.quote);
      }
    }
    if (unresolved.length === 0) return entries;
    const fetched = new Map<string, MintQuoteBaseResponse>();
    for (const quote of await this.checkMintQuoteBatch<MintQuoteBaseResponse>(
      method,
      [...new Set(unresolved)],
      { signal },
    )) {
      assertQuoteUnit(quote, this.unit, this._logger);
      fetched.set(quote.quote, quote);
    }
    // As in prepareMint, the mint's values win and the caller's own fields survive.
    return entries.map((entry) => {
      const resolved = fetched.get(entry.quote.quote);
      return resolved ? { ...entry, quote: { ...entry.quote, ...definedOnly(resolved) } } : entry;
    });
  }

  /**
   * Signs a batch's locked quotes over all its outputs (NUT-29), in quote order.
   *
   * @remarks
   * A quote is signed by the `privkey` that matches its lock key, else by the `sign` callback. An
   * entry is `null` for an unlocked quote, and for a v3 quote left to a signing package
   * (`deferQuoteSignatures`).
   */
  private async signBatchMintQuotes(
    quotes: Array<Pick<MintQuoteBaseResponse, 'quote'> & Partial<MintQuoteBaseResponse>>,
    amounts: Amount[],
    outputs: SerializedBlindedMessage[],
    config?: MintProofsConfig,
  ): Promise<Array<string | null>> {
    const privkeys = config?.privkey ? [config.privkey].flat() : [];
    const sign = config?.sign;
    const v3 = this.mintsOntoV3(outputs);
    // Only a v3 quote has a signing package to wait for.
    const defer = v3 && !!config?.deferQuoteSignatures;
    this.failIf(
      !defer && privkeys.length === 0 && !sign && quotes.some((q) => q.pubkey),
      BATCH_QUOTES_UNSIGNABLE,
    );

    // NUT-10: a v3 batch is one transaction, and each quote signs its own input digest.
    let transaction: ReturnType<typeof inputsForPayload> | undefined;
    if (v3) {
      // NUT-29: every quote of a v3 batch is a signing input, so none may be unlocked.
      const unlocked = quotes.findIndex((q) => !q.pubkey);
      this.failIf(
        unlocked >= 0,
        `prepareBatchMint: quote #${unlocked + 1} is unlocked; every quote minting onto a v3 keyset must be locked`,
      );
      transaction = inputsForPayload({
        mintQuotes: quotes.map((q, i) => ({
          quoteId: q.quote,
          amount: amounts[i],
          lockKey: q.pubkey!,
          issued: q.amount_issued!,
        })),
        outputs,
      });
    }

    const signatures: Array<string | null> = [];
    for (const [i, quote] of quotes.entries()) {
      if (!quote.pubkey) {
        if (privkeys.length > 0) {
          this._logger.warn(
            `prepareBatchMint: privkey supplied but quote #${i + 1} has no pubkey; treating as unlocked`,
          );
        }
        signatures.push(null);
        continue;
      }
      const input = transaction?.quotes.get(quote.quote);
      const request: MintQuoteSignRequest = {
        digest: input?.digest ?? mintQuoteDigest(quote.quote, outputs),
        quoteId: quote.quote,
        outputs,
        ...(input && {
          transactionMessage: transaction!.transactionMessage,
          inputContainer: input.inputContainer,
        }),
      };
      // With nothing else to sign the quote, a key that matches no quote is an error.
      const key =
        privkeys.length > 0
          ? this.quoteSigningKey(quote.pubkey, privkeys, defer || !!sign)
          : undefined;
      if (key) {
        signatures.push(schnorrSignDigest(request.digest, key));
      } else if (sign) {
        const signature = await sign(request);
        this.failIf(
          !schnorrVerifyDigest(signature, request.digest, quote.pubkey),
          `prepareBatchMint: the sign callback returned a signature quote #${i + 1}'s pubkey does not verify`,
        );
        signatures.push(signature);
      } else {
        signatures.push(null);
      }
    }
    return signatures;
  }

  /**
   * Prepare a batched mint transaction (NUT-29).
   *
   * @remarks
   * Creates a single consolidated set of outputs for all quotes. Each requested amount is checked
   * against its quote's available balance before outputs or counters are allocated. A 0/0
   * accounting snapshot defers to the mint, as in prepareMint.
   *
   * NOTE:
   *
   * - Any quote without a pubkey is considered unlocked. Pass `pubkey` for locked quotes.
   * - With `config.deferQuoteSignatures` on a v3 keyset, a locked quote no `privkey` matches gets
   *   `null`, for `ScriptPath.createMintPackage` to fill.
   * - Check all quotes are in the PAID state. If any quote is unpaid, the entire batch will fail.
   *
   * @param method Payment method identifier (e.g., 'bolt11', 'bolt12').
   * @param entries Array of per-quote parameters: `{ amount, quote }`. Quotes missing a unit or
   *   accounting are fetched in one batched lookup and merged over the supplied objects. The mint's
   *   values, including nulls, win; caller-only fields survive in the preview.
   * @param config Optional config applied to the entire batch (keysetId, privkey, counters, etc.).
   * @param outputType Optional output type override applied to the consolidated outputs.
   * @returns A `BatchMintPreview` ready to pass to `completeBatchMint`.
   * @experimental only supported by CDK mint >= 0.16.0
   */
  async prepareBatchMint<TQuote extends Pick<MintQuoteBaseResponse, 'quote' | 'pubkey'>>(
    method: string,
    entries: Array<{
      amount: AmountLike;
      quote: TQuote;
    }>,
    config?: MintProofsConfig,
    outputType?: OutputType,
  ): Promise<BatchMintPreview<TQuote>> {
    this.throwIfAborted(config?.signal);
    this.failIf(entries.length === 0, 'prepareBatchMint: no entries provided');
    const nut29Params = this.requireNut29(method, 'prepareBatchMint', 'prepareMint');
    this.assertBatchSize(entries.length, nut29Params, 'prepareBatchMint');

    const { privkey, keysetId, proofsWeHave, onCountersReserved } = config ?? {};

    const resolvedEntries = await this.resolveBatchMintQuotes(method, entries, config?.signal);

    const keyset = this.getOutputKeyset(keysetId);
    // Fail before any counter is reserved. With `deferQuoteSignatures` the check waits for the
    // outputs, which show whether the batch is v3 (signBatchMintQuotes).
    this.failIf(
      !config?.deferQuoteSignatures &&
        [privkey ?? []].flat().length === 0 &&
        !config?.sign &&
        resolvedEntries.some((e) => e.quote.pubkey),
      BATCH_QUOTES_UNSIGNABLE,
    );

    const amounts = resolvedEntries.map(({ amount, quote }) => {
      const requestedAmount = this.parseAmount(amount, `prepareBatchMint: ${method}`);
      this.failIfNullish(quote.amount_paid, 'prepareBatchMint: quote accounting is unavailable');
      this.failIfNullish(quote.amount_issued, 'prepareBatchMint: quote accounting is unavailable');
      this.validateMintQuoteAvailableAmount(
        method,
        quote.amount_paid,
        quote.amount_issued,
        requestedAmount,
      );
      return requestedAmount;
    });
    const totalAmount = Amount.sum(amounts);

    // Shape consolidated outputs over the total amount
    outputType = outputType ?? this.defaultOutputType();
    let mintOT = this.configureOutputs(
      totalAmount,
      keyset,
      outputType,
      false, // no fees
      proofsWeHave,
    );

    // Assign counters atomically if deterministic
    const autoCounters = await this.addCountersToOutputTypes(keyset.id, mintOT);
    [mintOT] = autoCounters.outputTypes;
    if (autoCounters.used) {
      this.safeCallback(onCountersReserved, autoCounters.used, { op: 'mintProofs' });
    }

    // Create consolidated output data
    const outputs = this.createOutputData(totalAmount, keyset, mintOT);
    const blindedMessages = outputsForWire(outputs);
    const signatures = await this.signBatchMintQuotes(
      resolvedEntries.map((e) => e.quote),
      amounts,
      blindedMessages,
      config,
    );

    this.throwIfAborted(config?.signal);
    return {
      method,
      quotes: resolvedEntries.map((e) => e.quote),
      amounts,
      outputData: outputs,
      // Omitted when no quote is signed here.
      ...(signatures.some((sig) => sig !== null) && { signatures }),
      ...this.previewMint(),
    };
  }

  /**
   * Complete a prepared batch mint transaction.
   *
   * @remarks
   * Use with a `BatchMintPreview` returned by `prepareBatchMint()`.
   * @param batchPreview Preview returned by prepareBatchMint.
   * @returns Minted proofs.
   * @throws {@link StaleKeysetError} If the mint rejects the outputs' keyset.
   * @experimental only supported by CDK mint >= 0.16.0
   */
  async completeBatchMint(
    batchPreview: BatchMintPreview<Pick<MintQuoteBaseResponse, 'quote'>>,
    opts?: CompleteMintOptions,
  ): Promise<Proof[]> {
    this.assertPreviewMint(batchPreview);
    const { method, quotes, amounts, outputData, signatures } = batchPreview;
    this.assertUniqueOutputSecrets(outputData);
    const request: BatchMintRequest = {
      quotes: quotes.map((q) => q.quote),
      quote_amounts: amounts,
      outputs: outputsForWire(outputData),
      ...(signatures ? { signatures } : {}),
    };
    const { signatures: sigs } = await this.withStaleKeysetRepair(() =>
      this.withQuoteSignatureHint(() => this.mint.mintBatch(method, request, opts)),
    );
    this.failIf(
      sigs.length !== outputData.length,
      `Mint returned ${sigs.length} signatures, expected ${outputData.length}. The mint quote may already be marked issued; if the wallet is seeded, try restoring (NUT-09) to recover.`,
    );
    this.validateReturnedSignatures(sigs, outputData);

    // Unblind under the keyset each signature names, as custom outputs may pick their own.
    await this._ensureKeysetsForSignatures(sigs);
    this._logger.debug('BATCH MINT COMPLETED', {
      quotes: quotes.length,
      amounts: outputData.map((o) => o.blindedMessage.amount.toString()),
    });
    return mapInChunks(outputData, (d, i) =>
      d.toProof(sigs[i], this.keysetForSignature(sigs[i].id)),
    );
  }

  // -----------------------------------------------------------------
  // Section: Create Melt Quote
  // -----------------------------------------------------------------

  /**
   * Creates a melt quote for any payment method.
   *
   * @remarks
   * Generic method for requesting a melt quote. The payload is method-specific but must at minimum
   * include the fields required by the mint for the given method. An optional `normalize` callback
   * can be used to coerce method-specific response fields.
   *
   * For first-class methods, prefer the typed helpers: `createMeltQuoteBolt11()`,
   * `createMeltQuoteBolt12()`.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', 'bacs', 'swift').
   * @param payload The request body to POST. `unit` is always set to the wallet's unit.
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The melt quote response.
   */
  async createMeltQuote<TRes extends MeltQuoteBaseResponse = MeltQuoteGenericResponse>(
    method: string,
    payload: Record<string, unknown>,
    options?: AbortOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes> {
    // Custom methods are fine, but NUT-05 requires the mint to advertise them
    this.requireSupport('melt', method);
    const body = { ...payload, unit: this._unit };
    const res = await this.mint.createMeltQuote<TRes>(method, body, {
      normalize: options?.normalize,
      signal: options?.signal,
    });
    assertQuoteUnit(res, this.unit, this._logger);
    return res;
  }

  /**
   * Asserts a lightning melt quote does not charge more than the millisat request asks for.
   *
   * @remarks
   * Sat and msat quotes only; other units need a conversion policy. One-sided by design: a quote
   * may round a sub-sat request up to the next sat, and undercharging is the mint's loss. Pass
   * `null` when there is no millisat expectation to compare against.
   */
  private assertBolt11MeltQuoteAmount(
    res: MeltQuoteBolt11Response,
    expectedMsat: AmountLike | null,
  ): void {
    if ((this._unit !== 'sat' && this._unit !== 'msat') || expectedMsat === null) return;
    const msat = Amount.from(expectedMsat);
    const maxAmount = this._unit === 'sat' ? msat.ceilPercent(1, 1000) : msat;
    this.failIf(
      res.amount.greaterThan(maxAmount),
      'Melt quote amount exceeds the requested amount',
      {
        quoted: res.amount.toString(),
        requestedMsat: msat.toString(),
      },
    );
  }

  /**
   * Bolt11 only: puts the caller's own invoice back on `res` and rechecks the preimage against it.
   */
  private bindHeldInvoice(method: string, held: object, res: MeltQuoteBaseResponse): void {
    const request = (held as { request?: unknown }).request;
    if (method !== 'bolt11' || typeof request !== 'string') return;
    res.request = request;
    normalizeMeltPreimage(res, method, this._logger, `${method} melt quote`);
  }

  /**
   * Refuses the v4 call shape, where the millisat amount was the second argument.
   *
   * @remarks
   * An `Amount`, or a structured clone of one, is an object with a `value`.
   */
  private requireMeltQuoteOptions(options: unknown): void {
    this.failIf(
      options != null && (typeof options !== 'object' || 'value' in options),
      'amountMsat is now passed in options: { amountMsat } (see the v5 migration guide)',
    );
  }

  /**
   * Requests a melt quote from the mint. Response returns amount and fees for a given unit in order
   * to pay a Lightning invoice.
   *
   * @param invoice LN invoice that needs to get a fee estimate.
   * @param options.amountMsat Amount in millisatoshis. Required for an amountless invoice, which
   *   needs a mint that supports amountless melts. Omit it for an invoice that encodes an amount.
   * @param options.signal Aborts the request.
   * @returns The mint will create and return a melt quote for the invoice with an amount and fee
   *   reserve.
   */
  async createMeltQuoteBolt11(
    invoice: string,
    options?: AbortOptions & { amountMsat?: AmountLike },
  ): Promise<MeltQuoteBolt11Response> {
    this.requireSupport('melt', 'bolt11');
    this.requireMeltQuoteOptions(options);
    const amountMsat = options?.amountMsat;
    const normalizedAmountMsat =
      amountMsat !== undefined ? this.parseAmount(amountMsat, 'createMeltQuoteBolt11') : undefined;

    if (amountMsat !== undefined) {
      this.failIf(
        invoiceHasAmountInHRP(invoice),
        'amountMsat supplied but invoice already contains an amount. Leave amountMsat undefined for non-zero invoices.',
      );
    }

    const supportsAmountless = this._mintInfo?.supportsAmountless?.('bolt11', this._unit) ?? false;
    this.failIf(
      normalizedAmountMsat !== undefined && !supportsAmountless,
      `Mint does not support amountless bolt11 melts for unit '${this._unit}'`,
    );

    const meltQuotePayload: MeltQuoteBolt11Request = {
      unit: this._unit,
      request: invoice,

      ...(normalizedAmountMsat !== undefined
        ? {
            options: {
              amountless: {
                amount_msat: normalizedAmountMsat,
              },
            },
          }
        : {}),
    };
    const meltQuote = await this.mint.createMeltQuoteBolt11(meltQuotePayload, options);
    assertQuoteUnit(meltQuote, this.unit, this._logger);
    let expectedMsat: AmountLike | null = null;
    try {
      expectedMsat = bolt11AmountMsat(invoice);
    } catch {
      // Unreadable caller invoice: the mint validates it; nothing to compare against.
    }
    if (expectedMsat === null && normalizedAmountMsat !== undefined) {
      expectedMsat = normalizedAmountMsat;
    }
    this.assertBolt11MeltQuoteAmount(meltQuote, expectedMsat);
    return meltQuote;
  }

  /**
   * Requests a melt quote from the mint. Response returns amount and fees for a given unit in order
   * to pay a BOLT12 offer.
   *
   * @param offer BOLT12 offer that needs to get a fee estimate.
   * @param options.amountMsat Amount in millisatoshis for an amount-less offer. A quote above it,
   *   after rounding up to the wallet unit, is refused.
   * @param options.signal Aborts the request.
   * @returns The mint will create and return a melt quote for the offer with an amount and fee
   *   reserve.
   */
  async createMeltQuoteBolt12(
    offer: string,
    options?: AbortOptions & { amountMsat?: AmountLike },
  ): Promise<MeltQuoteBolt12Response> {
    this.requireSupport('melt', 'bolt12');
    this.requireMeltQuoteOptions(options);
    const amountMsat = options?.amountMsat;
    const normalizedAmountMsat =
      amountMsat !== undefined ? this.parseAmount(amountMsat, 'createMeltQuoteBolt12') : undefined;
    const meltQuote = await this.mint.createMeltQuoteBolt12(
      {
        unit: this._unit,
        request: offer,
        options: normalizedAmountMsat
          ? {
              amountless: {
                amount_msat: normalizedAmountMsat,
              },
            }
          : undefined,
      },
      options,
    );
    assertQuoteUnit(meltQuote, this.unit, this._logger);
    // The offer itself is opaque here, so only an explicit caller amount bounds the quote.
    this.assertBolt11MeltQuoteAmount(meltQuote, normalizedAmountMsat ?? null);
    return meltQuote;
  }

  /**
   * Requests an onchain melt quote from the mint.
   *
   * @param address Bitcoin address to send to.
   * @param amount Amount to melt.
   * @param options.signal Aborts the request.
   * @returns Melt quote with fee options.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async createMeltQuoteOnchain(
    address: string,
    amount: AmountLike,
    options?: AbortOptions,
  ): Promise<MeltQuoteOnchainResponse> {
    this.requireSupport('melt', 'onchain');
    const normalizedAmount = this.parseAmount(amount, 'createMeltQuoteOnchain');
    const quote = await this.mint.createMeltQuoteOnchain(
      {
        unit: this._unit,
        request: address,
        amount: normalizedAmount,
      },
      options,
    );
    assertQuoteUnit(quote, this.unit, this._logger);
    // Onchain amounts are already in the wallet unit, so the quote must match exactly.
    this.failIf(!quote.amount.equals(normalizedAmount), 'Melt quote amount does not match', {
      expected: normalizedAmount.toString(),
      quoted: quote.amount.toString(),
    });
    return quote;
  }

  /**
   * Requests a multi path melt quote from the mint.
   *
   * @remarks
   * Uses NUT-15 Partial multi-path payments for BOLT11.
   * @param invoice LN invoice that needs to get a fee estimate.
   * @param millisatPartialAmount The partial amount of the invoice's total to be paid by this
   *   instance, in millisatoshis.
   * @param options.signal Aborts the request.
   * @returns The mint will create and return a melt quote for the invoice with an amount and fee
   *   reserve.
   * @see https://github.com/cashubtc/nuts/blob/main/15.md
   */
  async createMultiPathMeltQuote(
    invoice: string,
    millisatPartialAmount: AmountLike,
    options?: AbortOptions,
  ): Promise<MeltQuoteBolt11Response> {
    const normalizedMillisatPartialAmount = this.parseAmount(
      millisatPartialAmount,
      'createMultiPathMeltQuote',
    );
    const { supported, params } = this.getMintInfo().isSupported(15);
    this.failIf(!supported, 'Mint does not support NUT-15');
    this.failIf(
      !params?.some((p) => p.method === 'bolt11' && p.unit === this._unit),
      `Mint does not support MPP for bolt11 and ${this._unit}`,
    );
    const meltQuotePayload: MeltQuoteBolt11Request = {
      unit: this._unit,
      request: invoice,
      options: { mpp: { amount: normalizedMillisatPartialAmount } },
    };
    const meltQuote = await this.mint.createMeltQuoteBolt11(meltQuotePayload, options);
    assertQuoteUnit(meltQuote, this.unit, this._logger);
    // A partial quote is bounded by the caller's own millisat share, not the invoice total.
    this.assertBolt11MeltQuoteAmount(meltQuote, normalizedMillisatPartialAmount);
    return meltQuote;
  }

  // -----------------------------------------------------------------
  // Section: Check Melt Quote
  // -----------------------------------------------------------------

  /**
   * Checks an existing melt quote for any payment method.
   *
   * @remarks
   * Generic method for checking a melt quote status. An optional `normalize` callback can be used
   * to coerce method-specific response fields.
   *
   * For first-class methods, prefer the typed helpers: `checkMeltQuoteBolt11()`,
   * `checkMeltQuoteBolt12()`.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', 'bacs', 'swift').
   * @param quote Quote ID or quote object (must have a `quote` field).
   * @param options.normalize Optional callback to normalize method-specific response fields.
   * @returns The melt quote response.
   */
  async checkMeltQuote<TRes extends MeltQuoteBaseResponse = MeltQuoteGenericResponse>(
    method: string,
    quote: string | Pick<TRes, 'quote'>,
    options?: AbortOptions & { normalize?: (raw: Record<string, unknown>) => TRes },
  ): Promise<TRes> {
    const quoteId = typeof quote === 'string' ? quote : (quote as { quote: string }).quote;
    const res = await this.mint.checkMeltQuote<TRes>(method, quoteId, {
      normalize: options?.normalize,
      signal: options?.signal,
    });
    if (typeof quote !== 'string') this.bindHeldInvoice(method, quote, res);
    return res;
  }

  /**
   * Returns an existing bolt11 melt quote from the mint.
   *
   * @remarks
   * Pass the quote object to have the preimage checked against your own invoice.
   * @param quote ID of the melt quote, or the quote object.
   * @returns The mint will return an existing melt quote.
   */
  async checkMeltQuoteBolt11(
    quote: string | MeltQuoteBolt11Response,
    opts?: AbortOptions,
  ): Promise<MeltQuoteBolt11Response> {
    const quoteId = typeof quote === 'string' ? quote : quote.quote;
    const res = await this.mint.checkMeltQuoteBolt11(quoteId, opts);
    if (typeof quote !== 'string') this.bindHeldInvoice('bolt11', quote, res);
    // Check the amount against the caller's invoice when given a quote, else the quote's own.
    if (this._unit === 'sat' || this._unit === 'msat') {
      let expectedMsat: bigint | null = null;
      try {
        expectedMsat = bolt11AmountMsat(res.request);
      } catch {
        this.fail('Melt quote request is not a valid bolt11 invoice');
      }
      this.assertBolt11MeltQuoteAmount(res, expectedMsat);
    }
    return res;
  }

  /**
   * Returns an existing bolt12 melt quote from the mint.
   *
   * @param quote ID of the melt quote.
   * @returns The mint will return an existing melt quote.
   */
  async checkMeltQuoteBolt12(quote: string, opts?: AbortOptions): Promise<MeltQuoteBolt12Response> {
    return this.mint.checkMeltQuoteBolt12(quote, opts);
  }

  /**
   * Returns an existing onchain melt quote from the mint.
   *
   * @param quote ID of the melt quote.
   * @returns The mint will return an existing melt quote.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async checkMeltQuoteOnchain(
    quote: string,
    opts?: AbortOptions,
  ): Promise<MeltQuoteOnchainResponse> {
    return this.mint.checkMeltQuoteOnchain(quote, opts);
  }

  // -----------------------------------------------------------------
  // Section: Melt Proofs
  // -----------------------------------------------------------------

  /**
   * Melts proofs for any payment method.
   *
   * @remarks
   * Generic convenience method that calls `prepareMelt(method, …)` followed by `completeMelt()`.
   *
   * Intended primarily for custom payment methods. For first-class methods, prefer
   * `meltProofsBolt11()` or `meltProofsBolt12()`, which keep the method-specific wallet
   * ergonomics.
   * @param method The payment method (e.g., 'bolt11', 'bolt12', 'bacs', 'swift').
   * @param meltQuote The melt quote object (must have at least `quote` and `amount` fields).
   * @param proofsToSend Proofs to melt.
   * @param config Optional parameters.
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns MeltProofsResponse with quote and change proofs.
   */
  async meltProofs<TQuote extends Pick<MeltQuoteBaseResponse, 'amount' | 'quote'>>(
    method: string,
    meltQuote: TQuote,
    proofsToSend: ProofLike[],
    config?: MeltProofsConfig,
    outputType?: OutputType,
  ): Promise<MeltProofsResponse<TQuote>> {
    const meltTxn = await this.prepareMelt(method, meltQuote, proofsToSend, config, outputType);
    // no abort
    return this.completeMelt<TQuote>(meltTxn, completeMeltOptionsFrom(config));
  }

  /**
   * Melt proofs for a bolt11 melt quote.
   *
   * @remarks
   * ProofsToSend must be at least amount+fee_reserve from the melt quote. This function does not
   * perform coin selection!.
   * @param meltQuote ID of the melt quote.
   * @param proofsToSend Proofs to melt.
   * @param config Optional parameters.
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns MeltProofsResponse with quote and change proofs.
   */
  async meltProofsBolt11(
    meltQuote: MeltQuoteBolt11Response,
    proofsToSend: ProofLike[],
    config?: MeltProofsConfig,
    outputType?: OutputType,
  ): Promise<MeltProofsResponse<MeltQuoteBolt11Response>> {
    this.requireSupport('melt', 'bolt11');
    const meltTxn = await this.prepareMelt('bolt11', meltQuote, proofsToSend, config, outputType);
    // no abort
    return this.completeMelt<MeltQuoteBolt11Response>(meltTxn, completeMeltOptionsFrom(config));
  }

  /**
   * Melt proofs for a bolt12 melt quote, returns change proofs using specified outputType.
   *
   * @remarks
   * ProofsToSend must be at least amount+fee_reserve from the melt quote. This function does not
   * perform coin selection!.
   * @param meltQuote ID of the melt quote.
   * @param proofsToSend Proofs to melt.
   * @param config Optional parameters.
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns MeltProofsResponse with quote and change proofs.
   */
  async meltProofsBolt12(
    meltQuote: MeltQuoteBolt12Response,
    proofsToSend: ProofLike[],
    config?: MeltProofsConfig,
    outputType?: OutputType,
  ): Promise<MeltProofsResponse<MeltQuoteBolt12Response>> {
    this.requireSupport('melt', 'bolt12');
    const meltTxn = await this.prepareMelt('bolt12', meltQuote, proofsToSend, config, outputType);
    // no abort
    return this.completeMelt<MeltQuoteBolt12Response>(meltTxn, completeMeltOptionsFrom(config));
  }

  /**
   * Melt proofs via an onchain Bitcoin transaction.
   *
   * @remarks
   * ProofsToSend must cover `quote.amount + selected fee + input fee`. Any additional amount is
   * offered as NUT-08 change. This function does not perform coin selection!
   *
   * Any `change` is only returned once the quote is `PAID` (mined and confirmed). Poll the quote
   * until broadcast, then unblind change with the returned `outputData` via
   * `wallet.createMeltChangeProofs()`.
   * @param meltQuote The onchain melt quote.
   * @param proofsToSend Proofs to melt.
   * @param feeIndex Selected `fee_index` value from `meltQuote.fee_options`.
   * @param config Optional parameters (e.g. privkey for P2PK proofs, keysetId). The `feeIndex`
   *   argument is the one used.
   * @returns MeltProofsResponse with quote, any immediate change, and `outputData` for
   *   deferred-change reconstruction.
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  async meltProofsOnchain(
    meltQuote: MeltQuoteOnchainResponse,
    proofsToSend: ProofLike[],
    feeIndex: number,
    config?: Omit<MeltProofsConfig, 'feeIndex'>,
  ): Promise<MeltProofsResponse<MeltQuoteOnchainResponse>> {
    this.requireSupport('melt', 'onchain');
    assertQuoteUnit(meltQuote, this.unit, this._logger);
    // Validate fee_option selection
    const feeOption = meltQuote.fee_options.find((o) => o.fee_index === feeIndex);
    this.failIfNullish(feeOption, 'feeIndex must match an onchain melt quote fee option', {
      feeIndex,
      feeOptions: meltQuote.fee_options.map((o) => o.fee_index),
    });
    const normalizedProofs = normalizeProofAmounts(proofsToSend);

    // Rotation evidence check: repair the snapshot before the input fee lookup relies on
    // it. Inputs are priced from keyset metadata, so keys are not fetched. prepareMelt
    // checks again below, a no-op by then.
    await this._ensureOperableKeysets(
      normalizedProofs.map((p) => p.id),
      { implicit: true, fetchKeys: false },
    );

    // Ensure we have enough proofs
    const inputFee = this.getFeesForProofs(normalizedProofs);
    const sendAmount = sumProofs(normalizedProofs);
    // A quote revived from JSON carries its amounts as strings.
    const totalRequired = Amount.from(meltQuote.amount).add(feeOption.fee_reserve).add(inputFee);
    this.failIf(sendAmount.lessThan(totalRequired), 'Not enough proofs to cover amount + fee', {
      sendAmount: sendAmount.toString(),
      totalRequired: totalRequired.toString(),
      amount: meltQuote.amount.toString(),
      fee_reserve: feeOption.fee_reserve.toString(),
      inputFee: inputFee.toString(),
    });
    // Perform melt
    const meltTxn = await this.prepareMelt('onchain', meltQuote, normalizedProofs, {
      ...config,
      feeIndex,
    });
    // no abort
    const response = await this.completeMelt<MeltQuoteOnchainResponse>(
      meltTxn,
      completeMeltOptionsFrom(config),
    );
    return response;
  }

  /**
   * Prepare A Melt Transaction.
   *
   * @remarks
   * Allows you to preview fees for a melt, get concrete outputs for P2PK SIG_ALL melts, and do any
   * pre-melt tasks (such as marking proofs in-flight etc). Creates NUT-08 blanks (amount 0) for
   * melt change and returns a MeltPreview, which you can melt using completeMelt.
   * @param method Payment method of the quote.
   * @param meltQuote The melt quote for this method. A mint response is used as given. Anything
   *   short of one, such as `{ quote: string, amount: Amount }`, is read from the mint and merged
   *   over what you passed, so an `amount` you supply is replaced by the mint's and is not compared
   *   against it; pass the response from `createMeltQuote*` or `checkMeltQuote*` to melt the amount
   *   you hold.
   * @param proofsToSend Proofs to melt.
   * @param config Optional configuration (keysetId, privkey, etc.).
   * @param outputType Configuration for proof generation. Defaults to wallet.defaultOutputType().
   * @returns MeltPreview.
   * @throws If params are invalid, or the quote is not in the wallet's unit.
   * @see https://github.com/cashubtc/nuts/blob/main/08.md.
   */
  async prepareMelt<TQuote extends Pick<MeltQuoteBaseResponse, 'amount' | 'quote'>>(
    method: string,
    meltQuote: TQuote,
    proofsToSend: ProofLike[],
    config?: MeltProofsConfig,
    outputType?: OutputType,
  ): Promise<MeltPreview<TQuote>> {
    this.throwIfAborted(config?.signal);
    this.failIf(
      typeof meltQuote.quote !== 'string' || meltQuote.quote.length === 0,
      'prepareMelt: the quote needs its id',
    );
    this.failIfMeltRevealsPreimage(proofsToSend, config);
    this.getMintInfo(); // throws on a wallet that has not loaded
    let resolvedQuote: TQuote & Partial<MeltQuoteBaseResponse> = meltQuote;
    // As in prepareMint, fetch any missing fields required on a mint response (NUT-05).
    if (resolvedQuote.unit == null || resolvedQuote.state == null) {
      // Pass the quote, not its id, so a bolt11 invoice the caller holds survives the merge.
      const fetched = await this.checkMeltQuote<MeltQuoteBaseResponse>(method, meltQuote, {
        signal: config?.signal,
      });
      resolvedQuote = { ...meltQuote, ...definedOnly(fetched) };
    }
    assertQuoteUnit(resolvedQuote, this.unit, this._logger);
    outputType = outputType ?? this.defaultOutputType(); // Fallback to policy
    const { keysetId, onCountersReserved, nut08Change = true, feeIndex } = config || {};
    // NUT-30: a quote with fee options needs the chosen fee_index, and only such a quote takes one.
    const feeOptions = (resolvedQuote as Partial<MeltQuoteOnchainResponse>).fee_options;
    if (feeOptions?.length || feeIndex !== undefined) {
      this.failIf(
        !feeOptions?.some((o) => o.fee_index === feeIndex),
        'feeIndex must match a fee option of the melt quote',
        { feeIndex, feeOptions: feeOptions?.map((o) => o.fee_index) },
      );
    }

    // Rotation evidence check: repair the snapshot so the output binding is current.
    // Whatever the method, nothing here consults the input keyset (no keys, no fee metadata),
    // so an id the mint delisted but still honors must not block the withdrawal: proceed and
    // let the mint judge. Strict mode still refuses; so do non-keyset errors.
    try {
      await this._ensureOperableKeysets(
        proofsToSend.map((p) => p.id),
        { implicit: true, fetchKeys: false },
      );
    } catch (e) {
      if (this._strictCachedKeysets || !(e instanceof UnknownKeysetError)) {
        throw e;
      }
      this._logger.warn('Melt input keyset is not listed by the mint; proceeding anyway', {
        keyset: e.keysetId,
      });
    }

    const normalizedProofs = dropTransactionWitnesses(normalizeProofAmounts(proofsToSend));
    const sendAmount = sumProofs(normalizedProofs);
    let outputData: OutputDataLike[] = [];

    // feeReserve is the overage above the invoice/offer amount.
    // In the common case where selected proofs = amount + fee_reserve,
    // this equals the quote’s fee_reserve. If you overshoot more,
    // the extra also becomes NUT-08 change, if melt method allows.
    this.failIf(
      sendAmount.lessThan(resolvedQuote.amount),
      'Not enough proofs to cover amount + fee reserve',
      {
        sendAmount: sendAmount.toString(),
        quoteAmount: resolvedQuote.amount.toString(),
      },
    );
    const feeReserve = sendAmount.subtract(resolvedQuote.amount);

    // Custom OT is definitive (no extra NUT-08 blanks)
    if (outputType.type === 'custom') {
      outputData = outputType.data;
      outputsForWire(outputData); // refuse a bad B_ before the preview exists, as createOutputData does
      assertSuppliedOutputs('custom', outputData, this._logger);
    }

    // Create NUT-08 blanks for return of melt change (if supported)
    // Note: zero amount + zero denomination passes splitAmount validation
    else if (nut08Change && feeReserve.greaterThan(0)) {
      // A mint can retire a unit while still accepting its proofs for withdrawal.
      let keyset: Keyset;
      try {
        keyset = this.getOutputKeyset(keysetId);
      } catch (cause) {
        if (!(cause instanceof CTSError)) throw cause;
        throw new CTSError(`${cause.message} (set nut08Change: false to forfeit melt change)`, {
          cause,
        });
      }
      // NUT-08 blank outputs: ceil(log2(feeReserve)) blinded messages, at least one.
      // Computed on bigint so a u64-scale reserve cannot lose precision to a float.
      const count = Math.max(ceilLog2(feeReserve.toBigInt()), 1);
      const denominations: number[] = new Array<number>(count).fill(0);
      this._logger.debug('Creating NUT-08 blanks for fee reserve', {
        feeReserve: feeReserve,
        denominations,
      });

      let meltOT: OutputType = { ...outputType, denominations };
      // Assign counter atomically if OutputType is deterministic
      // and the counter is zero (auto-assign)
      const autoCounters = await this.addCountersToOutputTypes(keyset.id, meltOT);
      [meltOT] = autoCounters.outputTypes;
      if (autoCounters.used) {
        this.safeCallback(onCountersReserved, autoCounters.used, { op: 'meltProofs' });
      }
      this._logger.debug('melt counter', {
        counter: autoCounters.used,
        meltOT: stringifyOutputTypeForLog(meltOT),
      });
      // Generate the blank outputs (no fees as we are receiving change)
      // Remember, zero amount + zero denomination passes splitAmount validation
      outputData = this.createOutputData(0, keyset, meltOT);
    }

    // Create melt preview
    const meltPreview: MeltPreview<TQuote> = {
      method,
      inputs: normalizedProofs,
      outputData,
      quote: resolvedQuote,
      ...(feeIndex !== undefined && { feeIndex }),
      ...this.previewMint(),
    };

    this.throwIfAborted(config?.signal);
    return meltPreview;
  }

  /**
   * The private key that signs for a quote's lock key. With `optional`, undefined when none
   * matches, so a `sign` callback can take the quote.
   */
  private quoteSigningKey(
    pubkey: string,
    privkeys: string | string[],
    optional: boolean,
  ): string | undefined {
    try {
      return findSigningKey(pubkey, privkeys);
    } catch (e) {
      // findSigningKey reports no match as a CTSError; a malformed key still throws.
      if (!optional || !(e instanceof CTSError)) throw e;
      return undefined;
    }
  }

  /**
   * Refuses a key in the options slot, which is where v4 took it positionally, and anything after
   * the options, which would be ignored.
   */
  private failIfPositionalKey(options: unknown, argCount: number): void {
    this.failIf(
      typeof options === 'string' || Array.isArray(options) || argCount > 2,
      'The signing key is now passed in options: { privkey } (see the v5 migration guide)',
    );
  }

  /**
   * Refuses a melt that would spend through a hashlock.
   *
   * @remarks
   * NUT-05: A wallet SHOULD swap a proof it spends through a `hashlock` leaf before melting.
   */
  private failIfMeltRevealsPreimage(
    inputs: Array<Pick<ProofLike, 'witness'>>,
    config?: { scriptPath?: ScriptPathPlan[] },
  ): void {
    // The melt config takes no `preimage`; a plain JS caller may still pass one.
    const stray = config !== undefined && 'preimage' in config && config.preimage !== undefined;
    this.failIf(
      stray ||
        config?.scriptPath?.some((plan) => plan.preimage !== undefined) ||
        inputs.some((p) => getHTLCWitnessPreimage(p.witness) !== undefined),
      'Melt would reveal a hashlock preimage: swap the proof first, then melt the result',
    );
  }

  /**
   * Completes a pending melt by calling the melt endpoint and constructing change proofs.
   *
   * @remarks
   * Use with a `MeltPreview` returned from `prepareMelt()`. This method lets you sign P2PK locked
   * proofs before melting. If the payment is pending or unpaid, the change array will be empty.
   * @param meltPreview The preview from prepareMelt().
   * @param options The `privkey` or script path plans to sign with, plus NUT-06 asynchronous melt
   *   and method-specific fields.
   * @returns Updated MeltProofsResponse.
   * @throws If melt fails or signatures don't match output count.
   * @throws {@link StaleKeysetError} If the mint rejects the outputs' keyset.
   * @throws {@link MeltChangeError} If the melt went through but its change could not be built.
   *   Carries the `outputData` and quote needed to recover the change later.
   */
  async completeMelt<TQuote extends Pick<MeltQuoteBaseResponse, 'quote'> = MeltQuoteBaseResponse>(
    meltPreview: MeltPreview<TQuote>,
    options?: CompleteMeltOptions,
  ): Promise<MeltProofsResponse<TQuote>> {
    this.failIfPositionalKey(options, arguments.length);
    const completeOptions: CompleteMeltOptions = options ?? {};
    const privkey = completeOptions.privkey;
    this.failIfMeltRevealsPreimage(meltPreview.inputs, completeOptions);

    this.assertPreviewMint(meltPreview);
    this.assertUniqueOutputSecrets(meltPreview.outputData);

    // Extract vars from MeltPreview
    let inputs = meltPreview.inputs;
    const outputs = outputsForWire(meltPreview.outputData);
    const quote = meltPreview.quote.quote;

    // Sign proofs if needed
    if (privkey) {
      inputs = this.signP2PKProofs(inputs, privkey, meltPreview.outputData, quote);
    }

    // Prepare proofs for mint
    inputs = this._prepareInputsForMint(inputs);

    // Construct melt payload. Extension fields must not clobber the prepared request.
    const extra = completeOptions.extraPayload;
    if (extra) {
      // Object.keys mirrors what the spread below copies (own enumerable keys).
      const owned = ['quote', 'inputs', 'outputs', 'prefer_async', 'fee_index'];
      const reserved = Object.keys(extra).filter((k) => owned.includes(k));
      this.failIf(reserved.length > 0, 'extraPayload cannot override reserved melt fields', {
        reserved,
      });
    }
    const meltPayload: MeltRequest = {
      quote,
      inputs,
      outputs,
      ...(completeOptions.preferAsync ? { prefer_async: true } : {}),
      ...(meltPreview.feeIndex !== undefined && { fee_index: meltPreview.feeIndex }),
      ...extra,
    };

    // Attach nutroot transaction witnesses (v3 keysets). The digest binds the melt output's
    // amount (quote amount plus the selected fee reserve) and any selected fee index, so a slim
    // quote object cannot sign v3 inputs: fail fast rather than send them unsigned.
    if (inputs.some((p) => isBlsKeyset(p.id) && isNutrootSecret(p.secret))) {
      const quoteAmount =
        'amount' in meltPreview.quote ? (meltPreview.quote.amount as AmountLike) : undefined;
      this.failIfNullish(
        quoteAmount,
        'melting v3 inputs needs the melt quote amount; pass the full quote object',
      );
      const feeIndex = meltPreview.feeIndex;
      const cache = keyTrialCache();
      await attachTransactionWitnesses(
        meltPayload,
        {
          quoteId: quote,
          ...meltQuoteOutput({ ...meltPreview.quote, amount: quoteAmount }, feeIndex),
        },
        collectSpendInfoKeys(meltPreview.inputs, privkey, this._logger, cache),
        completeOptions.scriptPath?.length
          ? prepareScriptPathSpends(
              meltPreview.inputs,
              completeOptions.scriptPath,
              privkey === undefined ? [] : [privkey].flat(),
              { cache, listed: this._mintInfo?.nutrootLeafTypes },
            )
          : undefined,
        this._nutrootState(),
        completeOptions.signal,
      );
    }

    // Execute melt and validate result
    const meltResponse: MeltQuoteBaseResponse = await this.withStaleKeysetRepair(() =>
      this.mint.melt<TQuote>(meltPreview.method, meltPayload, {
        signal: completeOptions.signal,
        requestTimeout: completeOptions.requestTimeout,
      }),
    );

    // Merge preview quote with response to protect against incomplete response.
    const mergedQuote = { ...meltPreview.quote, ...meltResponse };
    this.bindHeldInvoice(meltPreview.method, meltPreview.quote, mergedQuote);

    // Create any change Proofs. The spec is silent on which keyset settles change after a
    // rotation, so take the keyset each signature names. The inputs are spent by now, so a
    // failure here must hand back what recovery needs. Surplus signatures fail on count below,
    // before any keyset they name is fetched.
    const changeSigs = meltResponse.change ?? [];
    let change: Proof[];
    try {
      if (changeSigs.length > 0 && changeSigs.length <= meltPreview.outputData.length) {
        await this._ensureOperableKeysets(
          changeSigs.filter((s) => !s.amount.isZero()).map((s) => s.id),
          { implicit: true },
        );
      }
      change = this.createMeltChangeProofs(meltPreview.outputData, changeSigs);
    } catch (e) {
      throw new MeltChangeError(meltPreview.outputData, mergedQuote, { cause: e });
    }

    const changeAmounts = change.map((p) => p.amount.toString());
    if (completeOptions.preferAsync) {
      this._logger.debug('ASYNC MELT REQUESTED', { state: meltResponse.state, changeAmounts });
    } else {
      this._logger.debug('MELT COMPLETED', { changeAmounts });
    }

    // Retain outputData if no change was returned, so async/onchain can recover it later.
    return {
      quote: mergedQuote,
      change,
      outputData: change.length > 0 ? [] : meltPreview.outputData,
    };
  }

  /**
   * Constructs melt change proofs from prepared OutputData and mint returned Change Signatures.
   *
   * @remarks
   * Synchronous by design and called internally by `completeMelt` (which ensures keys first);
   * direct callers deferring change construction (NUT-06 async melts, crash recovery) should `await
   * wallet.ensureOperableKeysets(ids)` first for the ids of the value-bearing signatures, which
   * also picks up a keyset rotated in while the melt was pending.
   * @param outputData Outputs from `prepareMelt()`, or deserialised persisted OutputData.
   * @param changeSigs The optional `change` signatures from the melt response or paid quote.
   * @returns Spendable change proofs (possibly empty).
   * @throws {@link CTSError} If signature count exceeds output count, a signature names a keyset
   *   that is not loaded or not in the wallet's unit, or signatures cannot be verified.
   * @see {@link OutputData.serialize} for the persist/restore lifecycle example.
   */
  createMeltChangeProofs(
    outputData: OutputDataLike[],
    changeSigs: SerializedBlindedSignature[],
  ): Proof[] {
    // Change may not use all outputs (shorter is ok)
    this.failIf(
      changeSigs.length > outputData.length,
      `Mint returned ${changeSigs.length} signatures, but only ${outputData.length} blanks were provided. Inputs may already be spent; if the wallet is seeded, try restoring (NUT-09) to recover.`,
    );
    // A paid quote from a WebSocket update or rehydrated from storage carries raw JSON amounts,
    // so normalise here rather than trust the type at this public boundary.
    const sigs = changeSigs.map((s) => (s ? { ...s, amount: Amount.from(s.amount) } : s));
    this.validateReturnedSignatures(sigs, outputData);
    // NUT-08 requires the mint to omit zero-value signatures; they carry no ecash, so drop them
    // rather than fail a settled melt, but make the conformance slip visible.
    const zeroSigs = sigs.filter((s) => s.amount.isZero()).length;
    if (zeroSigs > 0) {
      this._logger.warn(
        'Mint returned zero-value change signatures, which NUT-08 requires it to omit',
        {
          mintUrl: this.mint.mintUrl,
          count: zeroSigs,
        },
      );
    }
    const change: Proof[] = [];
    sigs.forEach((s, i) => {
      // NUT-08 pairs signatures to blanks by index
      if (s.amount.isZero()) return;
      change.push(outputData[i].toProof(s, this.keysetForSignature(s.id)));
    });
    return change;
  }

  /**
   * Loads the keysets a mint response was signed under.
   *
   * @remarks
   * Each signature names its own keyset, which need not be the one the preview or scan used.
   * Zero-value entries are dropped by the caller and need no keys.
   */
  private _ensureKeysetsForSignatures(signatures: SerializedBlindedSignature[]): Promise<void> {
    return this._ensureOperableKeysets(
      signatures.map((s) => (s?.amount.isZero() ? undefined : s?.id)),
      { implicit: true },
    );
  }

  /**
   * Keyset a signature was issued under, for unblinding.
   *
   * @remarks
   * Must already be loaded (see `_ensureOperableKeysets`); `getKeyset` also rejects a keyset from
   * another unit, which the signature cannot vouch for itself.
   */
  private keysetForSignature(id: string): Keyset {
    try {
      return this.getKeyset(id);
    } catch (e) {
      throw new CTSError(
        `Cannot reconstruct proof: keyset ${id} is not loaded in this wallet (may be inactive after rotation). If the wallet is seeded, try restoring (NUT-09) to recover.`,
        { cause: e },
      );
    }
  }

  // -----------------------------------------------------------------
  // Section: Proof States
  // -----------------------------------------------------------------

  /**
   * Get an array of the states of proofs from the mint (as an array of CheckStateEnum's)
   *
   * @param proofs Each proof must carry `id` and `secret`. The keyset id selects the hash-to-curve
   *   variant: v0/v1/v2 use secp256k1; v3 (`02…`) uses BLS12-381 G1.
   * @param opts.budgetMs Milliseconds of hashing between yields to the event loop. Default 50;
   *   lower it when running several checks at once so together they stay within a frame budget.
   * @returns NUT-07 state for each proof, in same order.
   */
  async checkProofsStates(
    proofs: Array<Pick<ProofLike, 'secret' | 'id'>>,
    opts?: AbortOptions & { budgetMs?: number },
  ): Promise<ProofState[]> {
    this.failIf(!Array.isArray(proofs), 'checkProofsStates takes an array of proofs');
    proofs.forEach((p, i) => {
      this.failIf(
        typeof p?.secret !== 'string' || typeof p.id !== 'string',
        `Proof at index ${i} needs its secret and keyset id`,
        { index: i },
      );
    });
    const Ys = await mapInChunks(proofs, (p) => this.computeY(p.secret, p.id), {
      signal: opts?.signal,
      budgetMs: opts?.budgetMs,
    });
    // Shuffle the wire order to reduce linkability with B_'s (eg when coupled with a restore scan).
    // Indices travel with the request, so callers still get their original order back.
    const order = Ys.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      // Stryker disable next-line ArithmeticOperator: any in-range index yields a valid permutation; the shuffle need not be uniform
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const batchSize = this.maxArrayLength;
    const slices: number[][] = [];
    for (let i = 0; i < order.length; i += batchSize) {
      slices.push(order.slice(i, i + batchSize));
    }
    const states = new Array<ProofState>(Ys.length);
    // Slices are independent, so run them through the bounded pool.
    await runPool(slices, BATCH_POOL_SIZE, async (slice) => {
      const { states: batchStates } = await this.mint.check({ Ys: slice.map((i) => Ys[i]) }, opts);
      // don't trust the mint's ordering: map results onto the request slice so order is
      // guaranteed and any omitted Y fails loudly instead of misaligning states
      const proofStatesByY: { [y: string]: ProofState } = {};
      batchStates.forEach((s) => {
        proofStatesByY[s.Y] = s;
      });
      slice.forEach((i) => {
        const state = proofStatesByY[Ys[i]];
        this.failIfNullish(state, 'Could not find state for proof with Y: ' + Ys[i]);
        states[i] = state;
      });
    });
    return states;
  }

  /**
   * Checks that the mint signed each proof (DLEQ, or pairing on v3), loading keys as needed.
   *
   * @remarks
   * `verifyMintSignatures` with this wallet's keysets: chunked, yielding, never throwing per proof.
   * Says nothing about spendability; a token from outside goes through `receive`.
   */
  async verifyMintSignatures<T extends ProofLike = Proof>(
    proofs: T[],
    opts?: VerifyProofsOptions,
  ): Promise<ProofVerification<T>> {
    this.throwIfAborted(opts?.signal);
    this.failIf(
      proofs.length > ABSOLUTE_MAX_ARRAY_LENGTH,
      `Token contains too many proofs: ${proofs.length}, maximum is ${ABSOLUTE_MAX_ARRAY_LENGTH}`,
    );
    if (!this._strictCachedKeysets) {
      for (const id of new Set(proofs.map((p) => p.id))) {
        this.throwIfAborted(opts?.signal);
        try {
          await this._keyChain.ensureKeysetKeys(id);
        } catch {
          // Unknown keyset: its proofs are reported invalid.
        }
      }
    }
    return verifyMintSignatures(proofs, (id) => this._keyChain.getKeyset(id), opts);
  }

  /**
   * Groups proofs by their corresponding state, preserving order within each group.
   *
   * @remarks
   * Returns the same type you supply, eg: pass `MyProof[]` in, get `MyProof[]` back.
   * @param proofs Proofs from storage work without conversion: only `secret` and `id` are used for
   *   the state check, and everything else is passed through as-is.
   * @returns An object with arrays of proofs grouped by CheckStateEnum state.
   */
  async groupProofsByState<T extends Pick<ProofLike, 'secret' | 'id'> = Proof>(
    proofs: T[],
  ): Promise<{ unspent: T[]; pending: T[]; spent: T[] }> {
    const states: ProofState[] = await this.checkProofsStates(proofs);
    const result = {
      unspent: [] as T[],
      pending: [] as T[],
      spent: [] as T[],
    };
    for (let i = 0; i < states.length; i++) {
      const proof = proofs[i];
      switch (states[i].state) {
        case CheckStateEnum.UNSPENT:
          result.unspent.push(proof);
          break;
        case CheckStateEnum.PENDING:
          result.pending.push(proof);
          break;
        case CheckStateEnum.SPENT:
          result.spent.push(proof);
          break;
      }
    }
    return result;
  }
}

export { Wallet };
