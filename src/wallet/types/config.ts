import { type NutrootLeaf } from '../../crypto/nutroot';
import { type AmountLike } from '../../model/Amount';
import { type CashuLockOptions } from '../../model/lock';
import { type OutputDataFactory, type OutputDataLike } from '../../model/OutputData';
import type { SerializedBlindedMessage } from '../../model/types/blinded';
import type { ProofLike, SpendInfo } from '../../model/types/proof';
import { type OperationCounters } from '../CounterSource';

export type SecretsPolicy = 'auto' | 'deterministic' | 'random';

export type RestoreConfig = {
  keysetId?: string;
  /**
   * Aborts the requests this call makes; the call rejects with `CallerAbortError`.
   */
  signal?: AbortSignal;
};

/**
 * Configuration for `batchRestore`.
 */
export type BatchRestoreConfig = {
  /**
   * Consecutive empty counters that end the scan. A floor, not an exact ceiling: batches already in
   * flight past it are still processed. `Infinity` disables the gap rule and requires `maxCounter`.
   * Default is `300`
   */
  gapLimit?: number;
  /**
   * Inclusive scan ceiling: no counter above it is probed and the scan stops there even without a
   * gap. Combine with `gapLimit: Infinity` to fetch a known range wall to wall. Default is
   * unbounded.
   */
  maxCounter?: number;
  /**
   * Counters per restore request after the opening probe. Defaults by keyset kind (500 for HMAC,
   * 200 for BIP32, 300 for BLS), capped at the mint's advertised `max_array_length` (NUT-06).
   */
  batchSize?: number;
  /**
   * Starting counter. Default is `0`
   */
  counter?: number;
  /**
   * Keyset to restore; defaults to the wallet's.
   */
  keysetId?: string;
  /**
   * Aborts the scan; the call rejects with `CallerAbortError`. Checked between requests and between
   * chunks of local work.
   */
  signal?: AbortSignal;
  /**
   * Called after each wave of requests with the next counter to scan and the proofs found so far.
   */
  onProgress?: (progress: RestoreProgress) => void;
};

/**
 * One `batchRestore` progress report: the keyset being scanned, the next counter, live proofs so
 * far.
 */
export type RestoreProgress = { keysetId: string; counter: number; proofs: number };

/**
 * Configuration for `restoreAll`: `batchRestore` options minus the per-keyset fields.
 */
export type RestoreAllConfig = Omit<BatchRestoreConfig, 'counter' | 'keysetId'>;

/**
 * Shared properties for most `OutputType` variants (except 'custom').
 */
export interface SharedOutputTypeProps {
  /**
   * Optional custom amounts for splitting outputs.
   *
   * @default Uses basic splitAmount if omitted.
   */
  denominations?: AmountLike[];
}

/**
 * Configuration for generating blinded message outputs.
 *
 * @remarks
 * A discriminated union based on the `type` field. cashu-ts builds `random`, `deterministic` and
 * `lock` outputs, and their proofs come back with spend info. You build `factory` and `custom`
 * outputs: cashu-ts only sanity-checks them, so getting them right is up to you.
 * @example
 *
 *     // Random with custom splits
 *     const random: OutputType = { type: 'random', denominations: [1, 2, 4] };
 *     // Deterministic
 *     const deterministic: OutputType = { type: 'deterministic', counter: 0 };
 */
export type OutputType =
  | ({
      /**
       * Random blinding factors (default behavior).
       */
      type: 'random';
    } & SharedOutputTypeProps)
  | ({
      /**
       * Deterministic outputs based on a counter.
       *
       * @remarks
       * Counter: 0 means “auto-assign from wallet’s CounterSource”. Any positive value is used as
       * the exact starting counter, and the range is claimed from the CounterSource. Negative
       * values are invalid.
       */
      type: 'deterministic';
      counter: number;
    } & SharedOutputTypeProps)
  | ({
      /**
       * Locked outputs: semantic spending conditions the wallet encodes for the active keyset
       * (NUT-11/14 tags on pre-v3, a nutroot tree on v3).
       *
       * @see CashuLockOptions
       */
      type: 'lock';
      options: CashuLockOptions;
    } & SharedOutputTypeProps)
  | ({
      /**
       * Factory-generated OutputData.
       *
       * @remarks
       * Outputs count from denominations or basic split. Built by you: see {@link OutputType}.
       * @see OutputDataFactory
       */
      type: 'factory';
      factory: OutputDataFactory;
    } & SharedOutputTypeProps)
  | {
      /**
       * Pre-created OutputData, bypassing splitting. Built by you: see {@link OutputType}.
       */
      type: 'custom';
      data: OutputDataLike[];
    };

/**
 * Output config for send/swap operations.
 *
 * @remarks
 * Defines types for sent and kept proofs.
 *
 * - `send`: Required for recipient proofs.
 * - `keep`: Optional; defaults to wallet defaultOutputType policy.
 *
 * @example
 *
 *     const config: OutputConfig = {
 *       send: { type: 'random', denominations: [1, 2] },
 *       keep: { type: 'deterministic', counter: 0 },
 *     };
 *     await wallet.send(3, proofs, config, { includeFees: true });
 */
export interface OutputConfig {
  send: OutputType;
  keep?: OutputType;
}

export type OnCountersReserved = (info: OperationCounters) => void;

/**
 * A caller's choice to spend one v3 input through one leaf of its disclosed tree (NUT-10).
 *
 * @remarks
 * Keyed by `secret`, not by input index: selection decides the input order and the caller does not
 * see it before the transaction is built. The wallet signs with the leaf keys it matches from the
 * operation's `privkey`; a signer held elsewhere joins through `cosign`.
 */
export type ScriptPathPlan = {
  /**
   * The input to spend this way, by its 33-byte point secret hex.
   */
  secret: string;
  /**
   * Which leaf of the proof's disclosed tree, by its index in that list.
   */
  leafIndex: number;
  /**
   * Preimage for a hashlock leaf, hex.
   */
  preimage?: string;
  /**
   * Co-signer hook for a leaf whose other keys live elsewhere, called once the transaction is fixed
   * and its digest known.
   *
   * @remarks
   * Awaited inside the send, so it may reach a remote signer, but the transaction is in flight
   * while it runs: use it for ceremonies measured in seconds, not ones needing human approval
   * across days. Returns BIP-340 signature hex over `digest` by the leaf's keys.
   */
  cosign?: (request: CosignRequest) => Promise<string[]>;
};

/**
 * One locked mint quote to spend by a script path, for {@link ScriptPathApi.createMintPackage}.
 *
 * @remarks
 * A quote's lock key is a nutroot secret (NUT-04), but a quote carries no spend info, so the wallet
 * that chose the key supplies it. `buildNutrootSecret(K, leaves)` makes both: its `secret` is the
 * quote's lock key and its `spendInfo` goes here.
 * @experimental Follows the draft signing package NUT; may change in a minor release.
 */
export type ScriptPathQuotePlan = {
  /**
   * The quote id.
   */
  quote: string;
  /**
   * The lock key's spend info. A script path needs the serialized leaves the key commits to
   * (`tree`) and the internal key, read as for a proof: `k*G` for a bearer `k`, else `K`.
   */
  spendInfo: SpendInfo & Required<Pick<SpendInfo, 'tree'>>;
  /**
   * Which leaf of the tree to exercise.
   */
  leafIndex: number;
  /**
   * Preimage for a hashlock leaf, hex.
   */
  preimage?: string;
};

/**
 * What a {@link ScriptPathPlan.cosign} hook is handed.
 *
 * @remarks
 * `digest` is what gets signed: the leaf's script digest, `tagged_hash("Cashu_NutrootScript",
 * input_digest || leaf_hash)` (NUT-10). `transactionMessage` is the TLV transcript and
 * `inputContainer` the input's own TLV container record, which give the input digest, and `leaf`
 * gives the leaf hash, so a signer can recompute the digest and refuse anything it cannot verify.
 */
export type CosignRequest = {
  digest: Uint8Array;
  transactionMessage: Uint8Array;
  inputContainer: Uint8Array;
  leaf: NutrootLeaf;
};

/**
 * Configuration for send operations.
 */
export type SendConfig = {
  keysetId?: string;
  privkey?: string | string[];
  scriptPath?: ScriptPathPlan[];
  /**
   * Hashlock preimage, 64 hex characters: opens the pre-v3 HTLC inputs and v3 hashlock leaves whose
   * hash it matches. With prepare and complete, pass it to the complete step too.
   */
  preimage?: string;
  includeFees?: boolean;
  proofsWeHave?: Array<Pick<ProofLike, 'amount'>>;
  onCountersReserved?: OnCountersReserved;
  /**
   * Aborts the requests this call makes; the call rejects with `CallerAbortError`. A one-shot
   * operation honours it only until preparation finishes; to cancel a commit, prepare first and
   * pass the signal to the complete step, where the preview makes a retry safe.
   */
  signal?: AbortSignal;
};

/**
 * Configuration for offline send operations.
 */
export type SendOfflineConfig = {
  requireDleq?: boolean;
  includeFees?: boolean;
  exactMatch?: boolean;
};

/**
 * Configuration for receive operations.
 */
export type ReceiveConfig = {
  keysetId?: string;
  privkey?: string | string[];
  scriptPath?: ScriptPathPlan[];
  /**
   * Hashlock preimage, 64 hex characters: opens the pre-v3 HTLC inputs and v3 hashlock leaves whose
   * hash it matches. With prepare and complete, pass it to the complete step too.
   */
  preimage?: string;
  requireDleq?: boolean;
  proofsWeHave?: Array<Pick<ProofLike, 'amount'>>;
  onCountersReserved?: OnCountersReserved;
  /**
   * Aborts the requests this call makes; the call rejects with `CallerAbortError`. A one-shot
   * operation honours it only until preparation finishes; to cancel a commit, prepare first and
   * pass the signal to the complete step, where the preview makes a retry safe.
   */
  signal?: AbortSignal;
};

/**
 * What a {@link MintProofsConfig.sign} callback receives: the digest to sign and what it covers.
 *
 * @remarks
 * A v3 quote also carries the TLV `transactionMessage` and the quote's `inputContainer` (as
 * {@link CosignRequest}), so a NIP-60 `signTransaction` signer can derive the digest itself and
 * refuse anything else.
 */
export type MintQuoteSignRequest = {
  digest: Uint8Array;
  quoteId: string;
  outputs: SerializedBlindedMessage[];
  transactionMessage?: Uint8Array;
  inputContainer?: Uint8Array;
};

/**
 * What a {@link MintQuoteLookupConfig.sign} callback receives: the digest to sign and its source.
 *
 * @remarks
 * `lookupMessage` is the lookup's TLV container (NUT-00), so a signer can derive the digest itself,
 * `tagged_hash("Cashu_MintQuoteLookup", SHA256(lookupMessage))`, and refuse anything else.
 */
export type MintQuoteLookupSignRequest = {
  digest: Uint8Array;
  lookupMessage: Uint8Array;
  /**
   * The lock key to sign for, 33-byte compressed hex.
   */
  pubkey: string;
};

/**
 * Configuration for a mint quote lookup by public key.
 *
 * @experimental Implements a draft NUT; no released mint supports it yet.
 */
export type MintQuoteLookupConfig = {
  /**
   * Private keys for the lock keys the wallet signs itself. Keys that match no pubkey are ignored.
   */
  privkey?: string | string[];
  /**
   * Signs for each lock key that no `privkey` covers (eg a NIP-07 extension): BIP-340 signature hex
   * over `request.digest`. Unlike minting, it combines with `privkey`. Called again when a long
   * scan needs fresh signatures.
   */
  sign?: (request: MintQuoteLookupSignRequest) => Promise<string>;
  /**
   * Payment method to scan. Defaults to `bolt11`.
   */
  method?: string;
  /**
   * Only return quotes with `amount_paid > amount_issued`.
   */
  onlyMintable?: boolean;
  /**
   * Quotes per page; the mint applies its own maximum when omitted.
   */
  limit?: number;
  /**
   * Aborts the scan; the call rejects with `CallerAbortError`.
   */
  signal?: AbortSignal;
};

/**
 * Configuration for minting operations.
 */
export type MintProofsConfig = {
  keysetId?: string;
  privkey?: string | string[];
  /**
   * Signs a locked quote whose key is not in the page (eg a NIP-07 extension): BIP-340 signature
   * hex over `request.digest`. Ignored when `privkey` is given. The quote's single signer, unlike a
   * script path `cosign`, which adds signatures beside the wallet's own. No legacy NUT-20 fallback
   * signature is produced this way, so the mint must accept the amended message.
   */
  sign?: (request: MintQuoteSignRequest) => Promise<string>;
  /**
   * By default, prepare throws if a locked quote has no signature. Set this to defer that check, so
   * cosigners can sign through a signing package (`ScriptPath.createMintPackage`) before you
   * complete.
   *
   * @experimental Follows the draft signing package NUT; may change in a minor release.
   */
  deferQuoteSignatures?: boolean;
  proofsWeHave?: Array<Pick<ProofLike, 'amount'>>;
  onCountersReserved?: OnCountersReserved;
  /**
   * Aborts the requests this call makes; the call rejects with `CallerAbortError`. A one-shot
   * operation honours it only until preparation finishes; to cancel a commit, prepare first and
   * pass the signal to the complete step, where the preview makes a retry safe.
   */
  signal?: AbortSignal;
};

/**
 * Configuration for melting operations.
 */
export type MeltProofsConfig = {
  keysetId?: string;
  privkey?: string | string[];
  /**
   * The `fee_index` of the chosen fee option, for a quote offering `fee_options` (NUT-30). The
   * preview carries it to the melt request and to the v3 input digests.
   */
  feeIndex?: number;
  scriptPath?: ScriptPathPlan[];
  onCountersReserved?: OnCountersReserved;
  /**
   * Request NUT-08 blank outputs so the mint can return unspent fee reserve. Defaults to true. Set
   * false to forfeit the change, which also permits melting on an inactive keyset.
   */
  nut08Change?: boolean;
  /**
   * Aborts the requests this call makes; the call rejects with `CallerAbortError`. A one-shot
   * operation honours it only until preparation finishes; to cancel a commit, prepare first and
   * pass the signal to the complete step, where the preview makes a retry safe.
   */
  signal?: AbortSignal;
};

export type CompleteSwapOptions = {
  /**
   * The private key(s) to sign locked inputs with.
   */
  privkey?: string | string[];
  /**
   * Script path spends for v3 inputs, evaluated when each transaction input digest exists.
   */
  scriptPath?: ScriptPathPlan[];
  /**
   * Hashlock preimage, 64 hex characters: goes on each pre-v3 HTLC input it opens, and plans the
   * hashlock leaf it opens on a v3 input with no plan and no key path key.
   */
  preimage?: string;
  /**
   * Aborts the requests this call makes; the call rejects with `CallerAbortError`.
   */
  signal?: AbortSignal;
};

export type CompleteMeltOptions = {
  /**
   * The private key(s) to sign locked inputs with.
   */
  privkey?: string | string[];
  preferAsync?: boolean;
  /**
   * Method-specific fields merged into the melt request. Keys that collide with the prepared
   * request (`quote`, `inputs`, `outputs`, `prefer_async`, `fee_index`) are rejected: pass
   * `feeIndex` to `prepareMelt`.
   */
  extraPayload?: Record<string, unknown>;
  /**
   * Script path spends for v3 inputs, evaluated when each transaction input digest exists.
   */
  scriptPath?: ScriptPathPlan[];
  /**
   * Aborts the requests this call makes; the call rejects with `CallerAbortError`.
   */
  signal?: AbortSignal;
  /**
   * Per-attempt timeout for the melt request in milliseconds, overriding any global value.
   */
  requestTimeout?: number;
};

/**
 * Per-call abort: the request rejects with `CallerAbortError` when `signal` fires.
 */
export type AbortOptions = { signal?: AbortSignal };

/**
 * Options for `completeMint` and `completeBatchMint`.
 */
export type CompleteMintOptions = AbortOptions;
