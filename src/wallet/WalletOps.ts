import { attachHTLCPreimage, isNutrootKeyset } from '../crypto';
import { Amount, type AmountLike } from '../model/Amount';
import { CTSError } from '../model/Errors';
import {
  lockOptionsOf,
  nutrootToLockOptions,
  p2pkToLockOptions,
  type CashuLockOptions,
} from '../model/lock';
import { type OutputDataLike, type OutputDataFactory } from '../model/OutputData';
import { keysetVersionByteOf, type PaymentRequest } from '../model/PaymentRequest';
import {
  type MeltQuoteBolt11Response,
  type MeltQuoteBolt12Response,
  type MeltQuoteBaseResponse,
  type MeltQuoteOnchainResponse,
  type MintQuoteBolt12Response,
  type MintQuoteBolt11Response,
  type MintQuoteOnchainResponse,
} from '../model/types';
import type { ProofLike } from '../model/types/proof';
import type { Token } from '../model/types/token';

import { assertQuoteUnit } from './_internal';
import { type LockBuilder, type LockFamily } from './LockBuilder';
import {
  type OutputType,
  type OutputConfig,
  type SendConfig,
  type ReceiveConfig,
  type MintProofsConfig,
  type OnCountersReserved,
  type MeltProofsConfig,
  type MeltProofsResponse,
  type ScriptPathPlan,
  type MeltPreview,
  type MintPreview,
} from './types';
import type { Wallet } from './Wallet';

export type MintMethod = 'bolt11' | 'bolt12' | 'onchain';

export type MintQuoteFor<M extends MintMethod> = M extends 'bolt11'
  ? string | MintQuoteBolt11Response
  : M extends 'bolt12'
    ? MintQuoteBolt12Response
    : MintQuoteOnchainResponse;

/**
 * Fluent operations builder for a Wallet instance.
 *
 * @remarks
 * Provides chainable builders for sending, receiving, and minting. Each builder is single use. If
 * you do not customise an output side, the wallet’s policy defaults apply.
 */
export class WalletOps {
  constructor(private wallet: Wallet) {}
  send(amount: AmountLike, proofs: ProofLike[]) {
    return new SendBuilder(this.wallet, amount, proofs);
  }
  /**
   * Builds a send that satisfies a NUT-18 payment request from this wallet's mint.
   *
   * @remarks
   * Enforces the payer-side MUSTs: strict mint list, unit rule, NUT-05 melt-method support
   * (resolved from this wallet's MintInfo), the applicable per-method fee (`mf`), the request's
   * keyset version (`kv`) and lock, and net-of-input-fees selection (`includeFees(true)`). Requires
   * a loaded mint.
   * @param pr - The decoded payment request.
   * @param proofs - Proofs to select from.
   * @param amount - Payer-chosen amount for amountless requests; forbidden when the request sets
   *   `a`.
   * @returns A preconfigured {@link SendBuilder}; chain further options and `.run()`. The terms the
   *   request set are fixed: chaining cannot replace its lock or disable `includeFees`.
   * @throws If the wallet's mint, unit, or melt methods are unacceptable to the request, the
   *   request's lock cannot be honoured, or the request is invalid per NUT-18.
   */
  sendToRequest(pr: PaymentRequest, proofs: ProofLike[], amount?: AmountLike) {
    const wallet = this.wallet;
    if (pr.amount && amount !== undefined) {
      throw new CTSError('the request specifies its amount; omit the amount argument');
    }
    const base = pr.amount ?? (amount !== undefined ? Amount.from(amount) : undefined);
    if (!base) {
      throw new CTSError('amountless payment request: pass the chosen amount');
    }
    // NUT-18: u MUST be set if a or sm is set, since mf is denominated in the request unit.
    if (!pr.unit && (pr.amount !== undefined || pr.supportedMethods?.length)) {
      throw new CTSError(
        'invalid payment request: unit (u) is required when an amount (a) or supported methods (sm) are set',
      );
    }
    if (pr.unit && pr.unit !== wallet.unit) {
      throw new CTSError(`request unit '${pr.unit}' does not match wallet unit '${wallet.unit}'`);
    }
    // Strict mint list: the payer MUST only send proofs from listed mints (NUT-18).
    const listed = pr.includesMint(wallet.mint.mintUrl);
    if (pr.isMintListStrict && !listed) {
      throw new CTSError("this wallet's mint is not in the request's strict mint list");
    }
    // Melt-method support and per-method fee (sm/mf): the mint MUST be able to melt the request
    // unit via at least one listed method; the fee applies only from non-listed mints.
    let fee = Amount.zero();
    if (pr.supportedMethods?.length) {
      const meltMethods = wallet
        .getMintInfo()
        .supportedMethods('melt')
        .filter((m) => m.unit === wallet.unit)
        .map((m) => m.method);
      if (!pr.supportedMethods.some((m) => meltMethods.includes(m.method))) {
        throw new CTSError(`mint cannot melt ${wallet.unit} via any method the request accepts`);
      }
      fee = listed ? Amount.zero() : pr.feesFor(wallet.mint.mintUrl, meltMethods);
    }
    const maxKeysetVersionByte = pr.maxKeysetVersionByte;
    // A wallet bound above `kv` pays from the mint's cheapest active keyset the payee accepts.
    let keysetId = wallet.keysetId;
    let tooNew = keysetVersionByteOf(keysetId) > maxKeysetVersionByte;
    if (tooNew) {
      try {
        keysetId = wallet.keyChain.getCheapestKeyset(maxKeysetVersionByte).id;
        tooNew = false;
      } catch {
        // The mint has none: refused below for a lock, and at run() for an unlocked send.
      }
    }
    // A locked request is tied to one keyset. An unlocked one may forward held proofs, unless one
    // is from a keyset the payee does not accept: then it swaps.
    const send = (family?: LockFamily) => {
      const builder = new SendBuilder(wallet, base.add(fee), proofs);
      requestTerms.set(builder, { lockFamily: family, maxKeysetVersionByte });
      if (
        family ||
        (!tooNew &&
          (keysetId !== wallet.keysetId ||
            proofs.some((p) => keysetVersionByteOf(p.id) > maxKeysetVersionByte)))
      ) {
        builder.keyset(keysetId);
      }
      return builder.includeFees(true);
    };
    const nutroot = pr.toNutrootOptions();

    // NUT-18: each proof follows the option for its keyset.
    if (isNutrootKeyset(keysetId)) {
      if (nutroot) return send('nutroot').asLocked(nutrootToLockOptions(nutroot));
      if (pr.nut10) {
        throw new CTSError(
          "the request's nut10 lock is pre-v3 only; this wallet's v3 keyset needs a nutroot option",
        );
      }
      return send();
    }
    if (pr.nut10) {
      const nut10Lock = pr.toP2PKOptions();
      if (!nut10Lock) {
        throw new CTSError(`cannot honour the request's nut10 lock kind '${pr.nut10.kind}'`);
      }
      return send('p2pk').asLocked(p2pkToLockOptions(nut10Lock));
    }
    if (nutroot) {
      throw new CTSError("the request's nutroot lock needs a v3 keyset this wallet does not use");
    }
    return send();
  }
  receive(token: Token | string | ProofLike[]) {
    return new ReceiveBuilder(this.wallet, token);
  }
  /**
   * @param quote Full `MintQuoteBolt11Response` or a bare quote ID string. Passing a string fetches
   *   the latest quote state from the mint (unit/expiry validation included). Pass the full object
   *   if you already have it to avoid the extra round-trip.
   */
  mintBolt11(amount: AmountLike, quote: MintQuoteFor<'bolt11'>) {
    return new MintBuilder<'bolt11'>(this.wallet, 'bolt11', amount, quote);
  }
  mintBolt12(amount: AmountLike, quote: MintQuoteFor<'bolt12'>) {
    return new MintBuilder<'bolt12'>(this.wallet, 'bolt12', amount, quote);
  }
  /**
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  mintOnchain(amount: AmountLike, quote: MintQuoteFor<'onchain'>) {
    return new MintBuilder<'onchain'>(this.wallet, 'onchain', amount, quote);
  }
  meltBolt11(quote: MeltQuoteBolt11Response, proofs: ProofLike[]) {
    return new MeltBuilder<MeltQuoteBolt11Response>(this.wallet, 'bolt11', quote, proofs);
  }
  meltBolt12(quote: MeltQuoteBolt12Response, proofs: ProofLike[]) {
    return new MeltBuilder<MeltQuoteBolt12Response>(this.wallet, 'bolt12', quote, proofs);
  }
  /**
   * @experimental Onchain support follows NUT-30 semantics and may change.
   */
  meltOnchain(quote: MeltQuoteOnchainResponse, proofs: ProofLike[]) {
    return new MeltOnchainBuilder(this.wallet, quote, proofs);
  }
}

// Terms a NUT-18 payment request fixed on its builder; set by `sendToRequest` only.
const requestTerms = new WeakMap<
  SendBuilder,
  { lockFamily?: LockFamily; maxKeysetVersionByte: number }
>();

/**
 * The `requireDleq` flag of an offline send, from its options object or the v4 bare boolean.
 */
function readRequireDleq(options: boolean | { requireDleq?: boolean }): boolean {
  return typeof options === 'boolean' ? options : options?.requireDleq === true;
}

/**
 * Builder for composing a send or swap.
 *
 * @remarks
 * If you only customise the send side, keep is omitted so the wallet may still attempt an offline
 * exact match selection where possible.
 * @example
 *
 *     const { keep, send } = await wallet.ops
 *       .send(5, proofs)
 *       .asDeterministic() // counter 0 means auto reserve via CounterSource
 *       .keepAsRandom()
 *       .includeFees(true) // sender pays receiver’s future spend fee
 *       .run();
 */
export class SendBuilder {
  private sendOT?: OutputType;
  private keepOT?: OutputType;
  private config: SendConfig = {};

  /**
   * Aborts the requests made while preparing. `run()` still sends the commit request to completion;
   * to cancel that too, `prepare()` then pass the signal to the wallet's complete step.
   */
  signal(signal: AbortSignal) {
    this.config.signal = signal;
    return this;
  }
  private offlineExact?: { requireDleq: boolean };
  private offlineClose?: { requireDleq: boolean };
  private amount: Amount;

  constructor(
    private wallet: Wallet,
    amount: AmountLike,
    private proofs: ProofLike[],
  ) {
    this.amount = Amount.from(amount);
  }

  /**
   * Guards a send output the payment request itself asked for (NUT-18).
   */
  private assertSendOutputMutable(): void {
    if (requestTerms.has(this) && this.sendOT) {
      throw new CTSError(
        'the payment request mandates this send output; it cannot be replaced by chaining',
      );
    }
  }

  /**
   * Use random blinding for the sent outputs.
   *
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asRandom(denoms?: AmountLike[]) {
    this.assertSendOutputMutable();
    this.sendOT = { type: 'random', denominations: denoms };
    return this;
  }

  /**
   * Use deterministic outputs for the sent proofs.
   *
   * @param counter Starting counter. Zero means auto reserve using the wallet’s CounterSource.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asDeterministic(counter = 0, denoms?: AmountLike[]) {
    this.assertSendOutputMutable();
    this.sendOT = { type: 'deterministic', counter, denominations: denoms };
    return this;
  }

  /**
   * Lock the sent proofs to spending conditions; the wallet encodes them for the active keyset.
   *
   * @param lock Semantic {@link CashuLockOptions}, or a {@link LockBuilder} to take them from.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asLocked(lock: CashuLockOptions | LockBuilder, denoms?: AmountLike[]) {
    this.assertSendOutputMutable();
    const options = lockOptionsOf(lock);
    this.sendOT = { type: 'lock', options, denominations: denoms };
    return this;
  }

  /**
   * Use a factory to generate OutputData for the sent proofs.
   *
   * @param factory OutputDataFactory used to produce blinded messages.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asFactory(factory: OutputDataFactory, denoms?: AmountLike[]) {
    this.assertSendOutputMutable();
    this.sendOT = { type: 'factory', factory, denominations: denoms };
    return this;
  }

  /**
   * Provide pre created OutputData for the sent proofs.
   *
   * @param data Fully formed OutputData. Their amounts must sum to the send amount, otherwise the
   *   wallet will throw.
   */
  asCustom(data: OutputDataLike[]) {
    this.assertSendOutputMutable();
    this.sendOT = { type: 'custom', data };
    return this;
  }

  /**
   * Use random blinding for change outputs.
   *
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  keepAsRandom(denoms?: AmountLike[]) {
    this.keepOT = { type: 'random', denominations: denoms };
    return this;
  }

  /**
   * Use deterministic outputs for change.
   *
   * @param counter Starting counter. Zero means auto reserve using the wallet’s CounterSource.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  keepAsDeterministic(counter = 0, denoms?: AmountLike[]) {
    this.keepOT = { type: 'deterministic', counter, denominations: denoms };
    return this;
  }

  /**
   * Lock the change to spending conditions; the wallet encodes them for the active keyset.
   *
   * @param lock Semantic {@link CashuLockOptions}, or a {@link LockBuilder} to take them from.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  keepAsLocked(lock: CashuLockOptions | LockBuilder, denoms?: AmountLike[]) {
    const options = lockOptionsOf(lock);
    this.keepOT = { type: 'lock', options, denominations: denoms };
    return this;
  }

  /**
   * Use a factory to generate OutputData for change.
   *
   * @param factory OutputDataFactory used to produce blinded messages.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  keepAsFactory(factory: OutputDataFactory, denoms?: AmountLike[]) {
    this.keepOT = { type: 'factory', factory, denominations: denoms };
    return this;
  }

  /**
   * Provide pre created OutputData for change.
   *
   * @param data Fully formed OutputData for the keep (change) amount.
   */
  keepAsCustom(data: OutputDataLike[]) {
    this.keepOT = { type: 'custom', data };
    return this;
  }

  /**
   * Throws if a swap for a payment request would mint on a keyset above its `kv` (NUT-18).
   */
  private assertRequestKeyset(): void {
    const max = requestTerms.get(this)?.maxKeysetVersionByte;
    const id = this.config.keysetId ?? this.wallet.keysetId;
    if (max !== undefined && keysetVersionByteOf(id) > max) {
      throw new CTSError(
        `the payee accepts keyset version bytes up to ${max}; this wallet's keyset is newer: pick an older one with keyset(), or forward held proofs with an offline mode`,
      );
    }
  }

  /**
   * Throws if an offline selection for a payment request holds a proof above its `kv` (NUT-18).
   */
  private withinRequestKeysetVersionByte<T extends { send: Array<{ id: string }> }>(result: T): T {
    const max = requestTerms.get(this)?.maxKeysetVersionByte;
    if (max !== undefined && result.send.some((p) => keysetVersionByteOf(p.id) > max)) {
      throw new CTSError(
        'offline selection holds a proof from a newer keyset than the payee accepts; use an online swap',
      );
    }
    return result;
  }

  /**
   * Make the sender cover the receiver’s future spend fee.
   *
   * @param on When true, include fees in the sent amount. Default true if called.
   */
  includeFees(on = true) {
    // A payment request is settled net of input fees (NUT-18), so the payee nets the amount asked.
    if (requestTerms.has(this) && !on) {
      throw new CTSError(
        'a payment request is sent net of input fees; includeFees cannot be disabled',
      );
    }
    this.config.includeFees = on;
    return this;
  }

  /**
   * Use a specific keyset for the operation.
   *
   * @param id Keyset id to use for mint keys and fee lookup.
   */
  keyset(id: string) {
    // The lock encoding was negotiated for one family (NUT-18); the other would re-encode it.
    const terms = requestTerms.get(this);
    const family = terms?.lockFamily;
    if (family && (isNutrootKeyset(id) ? 'nutroot' : 'p2pk') !== family) {
      throw new CTSError(
        `keyset ${id} is not in the family this payment request was negotiated for`,
      );
    }
    // NUT-18: a payer MUST NOT send proofs from a keyset above `kv`.
    if (terms && keysetVersionByteOf(id) > terms.maxKeysetVersionByte) {
      throw new CTSError(
        `the payee accepts keyset version bytes up to ${terms.maxKeysetVersionByte}; keyset ${id} is newer`,
      );
    }
    this.config.keysetId = id;
    return this;
  }

  /**
   * Private key(s) used to sign P2PK locked proofs.
   *
   * @param k Single key or array of multisig keys.
   */
  privkey(k: string | string[]) {
    this.config.privkey = k;
    return this;
  }

  /**
   * Script-path spend plans for nutroot-locked inputs (NUT-10).
   */
  scriptPath(plans: ScriptPathPlan[]) {
    this.config.scriptPath = plans;
    return this;
  }

  /**
   * Hashlock preimage: opens the pre-v3 HTLC inputs and v3 hashlock leaves whose hash it matches.
   *
   * @remarks
   * A v3 input the key path or a `scriptPath` plan already spends does not reveal it.
   * @param preimage 64 hex characters.
   */
  preimage(preimage: string) {
    this.config.preimage = preimage;
    return this;
  }

  /**
   * Provide existing proofs to help optimise denomination selection.
   *
   * @remarks
   * Has no effect if denominations (custom split) was specified.
   * @param p Proofs currently held by the wallet, used to hit denomination targets.
   */
  proofsWeHave(p: Array<Pick<ProofLike, 'amount'>>) {
    this.config.proofsWeHave = p;
    return this;
  }

  /**
   * Receive a callback once counters are atomically reserved for deterministic outputs.
   *
   * @param cb Called with OperationCounters when counters are reserved.
   */
  onCountersReserved(cb: OnCountersReserved) {
    this.config.onCountersReserved = cb;
    return this;
  }

  /**
   * Force a pure offline, exact match selection. No mint calls are made. If an exact match cannot
   * be found, this throws.
   *
   * @param options `{ requireDleq: true }` considers only proofs with a DLEQ. A bare boolean is the
   *   same flag, as in v4.
   */
  offlineExactOnly(options: boolean | { requireDleq?: boolean } = false) {
    this.offlineExact = { requireDleq: readRequireDleq(options) };
    return this;
  }

  /**
   * Force a pure offline selection that allows a close match, overspend permitted per wallet RGLI.
   * No mint calls are made. Returns the best offline subset found, or throws if funds are
   * insufficient.
   *
   * @param options `{ requireDleq: true }` considers only proofs with a DLEQ. A bare boolean is the
   *   same flag, as in v4.
   */
  offlineCloseMatch(options: boolean | { requireDleq?: boolean } = false) {
    this.offlineClose = { requireDleq: readRequireDleq(options) };
    return this;
  }

  /**
   * Prepare the swap to send.
   *
   * @remarks
   * Call `wallet.completeSwap(preview, options)` to complete the send; `.privkey()` and
   * `.scriptPath()` set on this builder are not applied here, so pass them there, with any
   * `.preimage()`. `unselected` take no part in the swap and are not in its `keep`: return them to
   * storage.
   * @returns The swap preview (inputs, outputs, amount, fee) and the proofs not selected.
   * @throws If an offline mode is set: an offline selection has no swap to complete.
   */
  async prepare() {
    // An offline selection reuses existing proofs and never reaches the mint, so there is no
    // preview to hand to completeSwap.
    if (this.offlineExact || this.offlineClose) {
      throw new CTSError(
        'Offline selection has nothing to prepare; call run() instead, or drop the offline mode for an online swap.',
      );
    }

    this.assertRequestKeyset();
    // Construct an OutputConfig using default send if no customizations
    const outputConfig: OutputConfig = {
      send: this.sendOT ?? this.wallet.defaultOutputType(),
      ...(this.keepOT ? { keep: this.keepOT } : {}),
    };
    return this.wallet.prepareSwapToSend(this.amount, this.proofs, this.config, outputConfig);
  }

  /**
   * Execute the send.
   *
   * @returns The split result with kept and sent proofs.
   */
  async run() {
    // If an offline mode is requested, forbid custom OutputTypes,
    // because offline uses existing proofs and cannot honour new outputs.
    if ((this.offlineExact || this.offlineClose) && (this.sendOT || this.keepOT)) {
      throw new CTSError(
        'Offline selection cannot be combined with custom output types. Remove send/keep output configuration, or use an online swap.',
      );
    }

    if ((this.offlineExact || this.offlineClose) && this.config.scriptPath?.length) {
      throw new CTSError(
        'Offline selection cannot execute a script-path spend; use an online swap.',
      );
    }

    // Strict offline, exact match only
    if (this.offlineExact) {
      // Stamp and sign if needed
      if (this.config.preimage !== undefined) {
        this.proofs = attachHTLCPreimage(this.proofs, this.config.preimage);
      }
      if (this.config.privkey) {
        this.proofs = this.wallet.signP2PKProofs(this.proofs, this.config.privkey);
      }
      return this.withinRequestKeysetVersionByte(
        this.wallet.sendOffline(this.amount, this.proofs, {
          includeFees: this.config.includeFees,
          exactMatch: true,
          requireDleq: this.offlineExact.requireDleq,
        }),
      );
    }

    // Offline close match, may overshoot
    if (this.offlineClose) {
      // Stamp and sign if needed
      if (this.config.preimage !== undefined) {
        this.proofs = attachHTLCPreimage(this.proofs, this.config.preimage);
      }
      if (this.config.privkey) {
        this.proofs = this.wallet.signP2PKProofs(this.proofs, this.config.privkey);
      }
      return this.withinRequestKeysetVersionByte(
        this.wallet.sendOffline(this.amount, this.proofs, {
          includeFees: this.config.includeFees,
          exactMatch: false,
          requireDleq: this.offlineClose.requireDleq,
        }),
      );
    }

    this.assertRequestKeyset();
    // Construct an OutputConfig using default send if no customizations
    const outputConfig: OutputConfig = {
      send: this.sendOT ?? this.wallet.defaultOutputType(),
      ...(this.keepOT ? { keep: this.keepOT } : {}),
    };
    return this.wallet.send(this.amount, this.proofs, this.config, outputConfig);
  }
}

/**
 * Builder for receiving a token.
 *
 * @remarks
 * If you do not call a type method, the wallet’s policy default is used.
 * @example
 *
 *     const proofs = await wallet.ops
 *       .receive(token) // or array of proofs
 *       .asDeterministic() // counter 0 auto reserves
 *       .requireDleq(true)
 *       .run();
 */
export class ReceiveBuilder {
  private outputType?: OutputType;
  private config: ReceiveConfig = {};

  /**
   * Aborts the requests made while preparing. `run()` still sends the commit request to completion;
   * to cancel that too, `prepare()` then pass the signal to the wallet's complete step.
   */
  signal(signal: AbortSignal) {
    this.config.signal = signal;
    return this;
  }

  constructor(
    private wallet: Wallet,
    private token: Token | string | ProofLike[],
  ) {}

  /**
   * Use random blinding for the received outputs.
   *
   * @remarks
   * If denoms specified, proofsWeHave() will have no effect.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asRandom(denoms?: AmountLike[]) {
    this.outputType = { type: 'random', denominations: denoms };
    return this;
  }

  /**
   * Use deterministic outputs for the received proofs.
   *
   * @remarks
   * If denoms specified, proofsWeHave() will have no effect.
   * @param counter Starting counter. Zero means auto reserve using the wallet’s CounterSource.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asDeterministic(counter = 0, denoms?: AmountLike[]) {
    this.outputType = { type: 'deterministic', counter, denominations: denoms };
    return this;
  }

  /**
   * Lock the received proofs to spending conditions; the wallet encodes them for the active keyset.
   *
   * @remarks
   * If `denoms` is specified, `proofsWeHave()` has no effect.
   * @param lock Semantic {@link CashuLockOptions}, or a {@link LockBuilder} to take them from.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asLocked(lock: CashuLockOptions | LockBuilder, denoms?: AmountLike[]) {
    const options = lockOptionsOf(lock);
    this.outputType = { type: 'lock', options, denominations: denoms };
    return this;
  }

  /**
   * Use a factory to generate OutputData for received proofs.
   *
   * @remarks
   * If denoms specified, proofsWeHave() will have no effect.
   * @param factory OutputDataFactory used to produce blinded messages.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asFactory(factory: OutputDataFactory, denoms?: AmountLike[]) {
    this.outputType = { type: 'factory', factory, denominations: denoms };
    return this;
  }

  /**
   * Provide pre created OutputData for received proofs.
   *
   * @param data Fully formed OutputData for the final amount.
   */
  asCustom(data: OutputDataLike[]) {
    this.outputType = { type: 'custom', data };
    return this;
  }

  /**
   * Use a specific keyset for the operation.
   *
   * @param id Keyset id to use for mint keys and fee lookup.
   */
  keyset(id: string) {
    this.config.keysetId = id;
    return this;
  }

  /**
   * Require all incoming proofs to have a valid DLEQ for the selected keyset.
   *
   * @param on When true, proofs without DLEQ are rejected.
   */
  requireDleq(on = true) {
    this.config.requireDleq = on;
    return this;
  }

  /**
   * Private key(s) used to sign P2PK locked incoming proofs.
   *
   * @param k Single key or array of multisig keys.
   */
  privkey(k: string | string[]) {
    this.config.privkey = k;
    return this;
  }

  /**
   * Script-path spend plans for nutroot-locked inputs (NUT-10).
   */
  scriptPath(plans: ScriptPathPlan[]) {
    this.config.scriptPath = plans;
    return this;
  }

  /**
   * Hashlock preimage: opens the pre-v3 HTLC inputs and v3 hashlock leaves whose hash it matches.
   *
   * @remarks
   * A v3 input the key path or a `scriptPath` plan already spends does not reveal it.
   * @param preimage 64 hex characters.
   */
  preimage(preimage: string) {
    this.config.preimage = preimage;
    return this;
  }

  /**
   * Provide existing proofs to help optimise denomination selection.
   *
   * @remarks
   * Has no effect if denominations (custom split) was specified.
   * @param p Proofs currently held by the wallet, used to hit denomination targets.
   */
  proofsWeHave(p: Array<Pick<ProofLike, 'amount'>>) {
    this.config.proofsWeHave = p;
    return this;
  }

  /**
   * Receive a callback once counters are atomically reserved for deterministic outputs.
   *
   * @param cb Called with OperationCounters when counters are reserved.
   */
  onCountersReserved(cb: OnCountersReserved) {
    this.config.onCountersReserved = cb;
    return this;
  }

  /**
   * Prepare the swap to receive.
   *
   * @remarks
   * Call `wallet.completeSwap(preview, options)` to complete the receive; `.privkey()` and
   * `.scriptPath()` set on this builder are not applied here, so pass them there, with any
   * `.preimage()`.
   * @returns A SwapPreview containing inputs, outputs, amount, and fee.
   */
  async prepare() {
    return this.wallet.prepareSwapToReceive(this.token, this.config, this.outputType);
  }

  /**
   * Execute the receive.
   *
   * @returns The new proofs.
   */
  async run() {
    return this.wallet.receive(this.token, this.config, this.outputType);
  }
}

/**
 * Builder for minting proofs from a quote.
 *
 * @remarks
 * Bolt12 and onchain quotes need a signer: without `privkey()` or `sign()`, `run()` and `prepare()`
 * do not compile. A locked bolt11 quote needs one too, checked at runtime.
 *
 * Use this builder for the typed, first-class mint methods. For arbitrary or future mint methods,
 * use the generic `wallet.prepareMint(method, …)` / `wallet.completeMint()` flow.
 * @example
 *
 *     const proofs = await wallet.ops
 *       .mintBolt11(100, quote)
 *       .asDeterministic() // counter 0 auto reserves
 *       .onCountersReserved((info) => console.log(info))
 *       .privkey('sk')
 *       .run();
 */
export class MintBuilder<
  M extends MintMethod,
  HasSigner extends boolean = M extends 'bolt12' | 'onchain' ? false : true,
> {
  private outputType?: OutputType;
  private config: MintProofsConfig = {};

  /**
   * Aborts the requests made while preparing. `run()` still sends the commit request to completion;
   * to cancel that too, `prepare()` then pass the signal to the wallet's complete step.
   */
  signal(signal: AbortSignal) {
    this.config.signal = signal;
    return this;
  }
  private amount: Amount;

  // phantom field to satisfy linter (erased at emit)
  private readonly _hasSigner!: HasSigner;

  constructor(
    private wallet: Wallet,
    private method: M,
    amount: AmountLike,
    private quote: MintQuoteFor<M>,
  ) {
    this.amount = Amount.from(amount);
    void this._hasSigner; // intentionally unused (phantom field)
  }

  /**
   * Use random blinding for the minted proofs.
   *
   * @remarks
   * If denoms specified, proofsWeHave() will have no effect.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asRandom(denoms?: AmountLike[]) {
    this.outputType = { type: 'random', denominations: denoms };
    return this;
  }

  /**
   * Use deterministic outputs for the minted proofs.
   *
   * @remarks
   * If denoms specified, proofsWeHave() will have no effect.
   * @param counter Starting counter. Zero means auto reserve using the wallet’s CounterSource.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asDeterministic(counter = 0, denoms?: AmountLike[]) {
    this.outputType = { type: 'deterministic', counter, denominations: denoms };
    return this;
  }

  /**
   * Lock the minted proofs to spending conditions; the wallet encodes them for the active keyset.
   *
   * @remarks
   * If `denoms` is specified, `proofsWeHave()` has no effect.
   * @param lock Semantic {@link CashuLockOptions}, or a {@link LockBuilder} to take them from.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asLocked(lock: CashuLockOptions | LockBuilder, denoms?: AmountLike[]) {
    const options = lockOptionsOf(lock);
    this.outputType = { type: 'lock', options, denominations: denoms };
    return this;
  }

  /**
   * Use a factory to generate OutputData for minted proofs.
   *
   * @remarks
   * If denoms specified, proofsWeHave() will have no effect.
   * @param factory OutputDataFactory used to produce blinded messages.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asFactory(factory: OutputDataFactory, denoms?: AmountLike[]) {
    this.outputType = { type: 'factory', factory, denominations: denoms };
    return this;
  }

  /**
   * Provide pre created OutputData for minted proofs.
   *
   * @param data Fully formed OutputData for the final amount.
   */
  asCustom(data: OutputDataLike[]) {
    this.outputType = { type: 'custom', data };
    return this;
  }

  /**
   * Use a specific keyset for the operation.
   *
   * @param id Keyset id to use for mint keys and fee lookup.
   */
  keyset(id: string) {
    this.config.keysetId = id;
    return this;
  }

  /**
   * Private key to sign locked mint quotes.
   *
   * @param k Private key for locked quotes.
   */
  privkey(k: string): MintBuilder<M, true> {
    this.config.privkey = k;
    return this as MintBuilder<M, true>;
  }

  /**
   * Sign a locked mint quote through a callback that holds the key, eg a NIP-07 extension.
   *
   * @param fn See {@link MintProofsConfig.sign}; called only for a quote no `.privkey()` matches.
   */
  sign(fn: NonNullable<MintProofsConfig['sign']>): MintBuilder<M, true> {
    this.config.sign = fn;
    return this as MintBuilder<M, true>;
  }

  /**
   * Provide existing proofs to help optimise denomination selection.
   *
   * @remarks
   * Has no effect if denominations (custom split) was specified.
   * @param p Proofs currently held by the wallet, used to hit denomination targets.
   */
  proofsWeHave(p: Array<Pick<ProofLike, 'amount'>>) {
    this.config.proofsWeHave = p;
    return this;
  }

  /**
   * Receive a callback once counters are atomically reserved for deterministic outputs.
   *
   * @param cb Called with OperationCounters when counters are reserved.
   */
  onCountersReserved(cb: OnCountersReserved) {
    this.config.onCountersReserved = cb;
    return this;
  }

  /**
   * Prepare the mint.
   *
   * @remarks
   * Call `wallet.completeMint(MintPreview)` to complete the mint. This method can only be called
   * for bolt12 and onchain quotes when `.privkey()` or `.sign()` is set.
   * @returns A MintPreview containing the quote, output data and signature needed to complete the
   *   mint.
   */
  async prepare(
    this: MintBuilder<M, true>,
  ): Promise<
    M extends 'bolt11'
      ? MintPreview<MintQuoteBolt11Response>
      : M extends 'bolt12'
        ? MintPreview<MintQuoteBolt12Response>
        : MintPreview<MintQuoteOnchainResponse>
  > {
    type ReturnType = M extends 'bolt11'
      ? MintPreview<MintQuoteBolt11Response>
      : M extends 'bolt12'
        ? MintPreview<MintQuoteBolt12Response>
        : MintPreview<MintQuoteOnchainResponse>;

    // BOLT 11
    if (this.method === 'bolt11') {
      const raw = this.quote as string | MintQuoteBolt11Response;
      const quote =
        typeof raw === 'string'
          ? await this.wallet.checkMintQuoteBolt11(raw, { signal: this.config.signal })
          : raw;
      assertQuoteUnit(quote, this.wallet.unit, this.wallet.logger);
      return this.wallet.prepareMint(
        this.method,
        this.amount,
        quote,
        this.config,
        this.outputType,
      ) as Promise<ReturnType>;
    }

    // BOLT 12
    if (this.method === 'bolt12') {
      const bolt12 = this.quote as MintQuoteBolt12Response;
      assertQuoteUnit(bolt12, this.wallet.unit, this.wallet.logger);
      if (!this.config.privkey && !this.config.sign) {
        throw new CTSError('privkey or sign is required for BOLT12 mint quotes');
      }
      return this.wallet.prepareMint(
        this.method,
        this.amount,
        bolt12,
        this.config,
        this.outputType,
      ) as Promise<ReturnType>;
    }

    // Onchain
    const onchain = this.quote as MintQuoteOnchainResponse;
    assertQuoteUnit(onchain, this.wallet.unit, this.wallet.logger);
    if (!this.config.privkey && !this.config.sign) {
      throw new CTSError('privkey or sign is required for onchain mint quotes');
    }
    return this.wallet.prepareMint(
      this.method,
      this.amount,
      onchain,
      this.config,
      this.outputType,
    ) as Promise<ReturnType>;
  }

  /**
   * Execute minting against the quote.
   *
   * @remarks
   * This is equivalent to `const preview = await prepare(); await wallet.completeMint(preview)`.
   * This method can only be called for bolt12 and onchain quotes when `.privkey()` or `.sign()` is
   * set. Builders are single use: run a fresh one after a `StaleKeysetError` with `repaired` true.
   * @returns The newly minted proofs.
   */
  async run(this: MintBuilder<M, true>) {
    const preview = await this.prepare();
    return this.wallet.completeMint(preview); // no abort
  }
}

/**
 * Builder for melting proofs to pay a Lightning invoice or BOLT12 offer.
 *
 * @remarks
 * Uses the generic prepareMelt / completeMelt flow under the hood, so it works for any NUT-05 style
 * melt quote, not just BOLT11 / BOLT12.
 * @example
 *
 * ```typescript
 * // Basic BOLT11 melt
 * await wallet.ops.meltBolt11(quote, proofs).run();
 *
 * // BOLT12 melt with deterministic change and NUT-08 blanks callback
 * await wallet.ops
 *   .meltBolt12(quote12, proofs)
 *   .asDeterministic() // counter 0 auto reserves
 *   .onCountersReserved((info) => console.log('Reserved', info))
 *   .run();
 * ```
 */
export class MeltBuilder<
  TQuote extends Pick<MeltQuoteBaseResponse, 'amount' | 'quote'> = MeltQuoteBolt11Response,
> {
  private outputType?: OutputType;
  private config: MeltProofsConfig = {};

  /**
   * Aborts the requests made while preparing. `run()` still sends the commit request to completion;
   * to cancel that too, `prepare()` then pass the signal to the wallet's complete step.
   */
  signal(signal: AbortSignal) {
    this.config.signal = signal;
    return this;
  }

  constructor(
    private wallet: Wallet,
    private method: string,
    private quote: TQuote,
    private proofs: ProofLike[],
  ) {}

  /**
   * Use random blinding for change outputs.
   *
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asRandom(denoms?: AmountLike[]) {
    this.outputType = { type: 'random', denominations: denoms };
    return this;
  }

  /**
   * Use deterministic outputs for change.
   *
   * @param counter Starting counter. Zero means auto reserve using the wallet’s CounterSource.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asDeterministic(counter = 0, denoms?: AmountLike[]) {
    this.outputType = { type: 'deterministic', counter, denominations: denoms };
    return this;
  }

  /**
   * Lock the change to spending conditions; the wallet encodes them for the active keyset.
   *
   * @param lock Semantic {@link CashuLockOptions}, or a {@link LockBuilder} to take them from.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asLocked(lock: CashuLockOptions | LockBuilder, denoms?: AmountLike[]) {
    const options = lockOptionsOf(lock);
    this.outputType = { type: 'lock', options, denominations: denoms };
    return this;
  }

  /**
   * Use a factory to generate OutputData for change.
   *
   * @param factory Factory used to produce blinded messages.
   * @param denoms Optional custom split. Can be partial if you only need SOME specific amounts.
   */
  asFactory(factory: OutputDataFactory, denoms?: AmountLike[]) {
    this.outputType = { type: 'factory', factory, denominations: denoms };
    return this;
  }

  /**
   * Provide pre-created OutputData for change.
   *
   * @param data Fully formed OutputData for the change amount.
   */
  asCustom(data: OutputDataLike[]) {
    this.outputType = { type: 'custom', data };
    return this;
  }

  /**
   * Use a specific keyset for the melt operation.
   *
   * @param id Keyset id to use for mint keys and fee lookup.
   */
  keyset(id: string) {
    this.config.keysetId = id;
    return this;
  }

  /**
   * Private key(s) used to sign P2PK locked proofs.
   *
   * @param k Single key or array of multisig keys.
   */
  privkey(k: string | string[]) {
    this.config.privkey = k;
    return this;
  }

  /**
   * Script-path spend plans for nutroot-locked inputs (NUT-10).
   */
  scriptPath(plans: ScriptPathPlan[]) {
    this.config.scriptPath = plans;
    return this;
  }

  /**
   * Receive a callback once counters are atomically reserved for deterministic outputs.
   *
   * @param cb Called with OperationCounters when counters are reserved.
   */
  onCountersReserved(cb: OnCountersReserved) {
    this.config.onCountersReserved = cb;
    return this;
  }

  /**
   * Prepare the melt.
   *
   * @remarks
   * Call `wallet.completeMelt(preview, options)` to complete the melt; `.privkey()` and
   * `.scriptPath()` set on this builder are not applied here, so pass them there.
   * @returns A MeltPreview containing inputs, outputs, amount, and fee.
   */
  async prepare(): Promise<MeltPreview<TQuote>> {
    return await this.wallet.prepareMelt<TQuote>(
      this.method,
      this.quote,
      this.proofs,
      this.config,
      this.outputType,
    );
  }

  /**
   * Execute the melt against the quote.
   *
   * @remarks
   * Builders are single use: run a fresh one after a `StaleKeysetError` with `repaired` true.
   * @returns The melt result: `{ quote, change, outputData }`.
   */
  async run(): Promise<MeltProofsResponse<TQuote>> {
    // Step 1, preview and allocate NUT-08 blanks
    const preview = await this.wallet.prepareMelt<TQuote>(
      this.method,
      this.quote,
      this.proofs,
      this.config,
      this.outputType,
    );

    // Step 2, sign if needed and complete the melt
    // no abort
    return this.wallet.completeMelt(preview, {
      ...(this.config.privkey !== undefined && { privkey: this.config.privkey }),
      ...(this.config.scriptPath && { scriptPath: this.config.scriptPath }),
    });
  }
}

/**
 * Builder for melting proofs via an onchain Bitcoin transaction.
 *
 * @remarks
 * Any overage above the selected quote amount and fee option is offered as NUT-08 change.
 * @example
 *
 * ```typescript
 * // Basic onchain melt (1 fee option)
 * const result = await wallet.ops.meltOnchain(quote, proofs).privkey('sk').run();
 *
 * // with custom keyset ID and selected fee option
 * await wallet.ops
 *   .meltOnchain(quote, proofs)
 *   .keyset('01abc...')
 *   .privkey('sk')
 *   .feeIndex(0)
 *   .run();
 * ```
 *
 * @experimental Onchain support follows NUT-30 semantics and may change.
 */
export class MeltOnchainBuilder {
  private config: MeltProofsConfig = {};

  /**
   * Aborts the requests made while preparing. `run()` still sends the commit request to completion;
   * to cancel that too, use `wallet.prepareMelt('onchain', ...)` and pass the signal to
   * `completeMelt`.
   */
  signal(signal: AbortSignal) {
    this.config.signal = signal;
    return this;
  }
  private selectedFeeIndex?: number;

  constructor(
    private wallet: Wallet,
    private quote: MeltQuoteOnchainResponse,
    private proofs: ProofLike[],
  ) {}

  /**
   * Use a specific keyset for the melt operation.
   *
   * @param id Keyset id to use for mint keys and fee lookup.
   */
  keyset(id: string) {
    this.config.keysetId = id;
    return this;
  }

  /**
   * Private key(s) used to sign P2PK locked proofs.
   *
   * @param k Single key or array of multisig keys.
   */
  privkey(k: string | string[]) {
    this.config.privkey = k;
    return this;
  }

  /**
   * Script-path spend plans for nutroot-locked inputs (NUT-10).
   */
  scriptPath(plans: ScriptPathPlan[]) {
    this.config.scriptPath = plans;
    return this;
  }

  /**
   * Select a fee option by its `fee_index`.
   *
   * @param index `fee_index` value from the quote's fee_options.
   */
  feeIndex(index: number) {
    this.selectedFeeIndex = index;
    return this;
  }

  /**
   * Execute the onchain melt against the quote.
   *
   * @returns The melt result: `{ quote, change, outputData }`. Use `outputData` with the polled
   *   quote's `change` to unblind deferred change after broadcast.
   */
  async run(): Promise<MeltProofsResponse<MeltQuoteOnchainResponse>> {
    // Ensure fee_option is selected if there is only one
    if (this.selectedFeeIndex === undefined && this.quote.fee_options.length === 1) {
      this.selectedFeeIndex = this.quote.fee_options[0].fee_index;
    }

    if (this.selectedFeeIndex === undefined) {
      throw new CTSError(
        'feeIndex is required when an onchain melt quote has multiple fee options',
      );
    }

    return this.wallet.meltProofsOnchain(
      this.quote,
      this.proofs,
      this.selectedFeeIndex,
      this.config,
    );
  }
}
