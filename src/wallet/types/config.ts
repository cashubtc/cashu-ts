import { type P2PKOptions } from '../../crypto';
import { type AmountLike } from '../../model/Amount';
import { type OutputDataFactory, type OutputDataLike } from '../../model/OutputData';
import type { ProofLike } from '../../model/types/proof';
import { type OperationCounters } from '../CounterSource';

export type SecretsPolicy = 'auto' | 'deterministic' | 'random';

export type RestoreConfig = {
  keysetId?: string;
};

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
 * A discriminated union based on the `type` field.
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
       * Pay-to-public-key (P2PK) outputs.
       *
       * @see P2PKOptions
       */
      type: 'p2pk';
      options: P2PKOptions;
    } & SharedOutputTypeProps)
  | ({
      /**
       * Factory-generated OutputData.
       *
       * @remarks
       * Outputs count from denominations or basic split.
       * @see OutputDataFactory
       */
      type: 'factory';
      factory: OutputDataFactory;
    } & SharedOutputTypeProps)
  | {
      /**
       * Pre-created OutputData, bypassing splitting.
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
 * Configuration for send operations.
 */
export type SendConfig = {
  keysetId?: string;
  privkey?: string | string[];
  includeFees?: boolean;
  proofsWeHave?: Array<Pick<ProofLike, 'amount'>>;
  onCountersReserved?: OnCountersReserved;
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
  requireDleq?: boolean;
  proofsWeHave?: Array<Pick<ProofLike, 'amount'>>;
  onCountersReserved?: OnCountersReserved;
};

/**
 * Configuration for minting operations.
 */
export type MintProofsConfig = {
  keysetId?: string;
  privkey?: string | string[];
  proofsWeHave?: Array<Pick<ProofLike, 'amount'>>;
  onCountersReserved?: OnCountersReserved;
};

/**
 * Configuration for melting operations.
 */
export type MeltProofsConfig = {
  keysetId?: string;
  privkey?: string | string[];
  onCountersReserved?: OnCountersReserved;
  /**
   * Request NUT-08 blank outputs so the mint can return unspent fee reserve. Defaults to true. Set
   * false to forfeit the change, which also permits melting on an inactive keyset or when the mint
   * has no active keyset for the wallet's unit.
   */
  nut08Change?: boolean;
};

/**
 * @deprecated Use {@link MeltProofsConfig}, which now carries `nut08Change`. This alias is retained
 *   for compatibility and is removed in v5.
 */
export type PrepareMeltConfig = MeltProofsConfig;

export type CompleteMeltOptions = {
  preferAsync?: boolean;
  /**
   * Method-specific fields merged into the melt request. Keys that collide with the prepared
   * request (`quote`, `inputs`, `outputs`, `prefer_async`) are rejected.
   */
  extraPayload?: Record<string, unknown>;
};
