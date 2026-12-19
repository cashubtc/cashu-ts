import { type Amount } from '../../model/Amount';
import { type OutputDataLike } from '../../model/OutputData';
import {
  type MeltQuoteBaseResponse,
  type MintQuoteBaseResponse,
  type SwapRequest,
  type MintRequest,
  type BatchMintRequest,
} from '../../model/types';
import { type Proof } from '../../model/types/proof';

/**
 * Preview of a mint transaction created by prepareMint.
 *
 * @remarks
 * Contains JSON-unsafe values (`bigint`, `Uint8Array`). Not intended for direct serialization.
 */
export interface MintPreview<
  TQuote extends Pick<MintQuoteBaseResponse, 'quote'> = MintQuoteBaseResponse,
> {
  method: string;
  /**
   * Mint payload to be sent to the mint.
   */
  payload: MintRequest;
  /**
   * Blinding data required to construct proofs.
   */
  outputData: OutputDataLike[];
  /**
   * Keyset the wallet prepared generated outputs under. Custom outputs name their own keyset per
   * output.
   *
   * @deprecated Read `outputData[i].blindedMessage.id` instead. Removed in v5.
   */
  keysetId: string;
  /**
   * Mint Quote object.
   */
  quote: TQuote;
  /**
   * @deprecated Temporary compatibility for legacy mints.
   */
  legacySignature?: string;
}

/**
 * Preview of a batched mint transaction created by prepareBatchMint.
 *
 * @remarks
 * Contains JSON-unsafe values (`bigint`, `Uint8Array`). Not intended for direct serialization.
 */
export interface BatchMintPreview<
  TQuote extends Pick<MintQuoteBaseResponse, 'quote' | 'pubkey'> = MintQuoteBaseResponse,
> {
  method: string;
  /**
   * Batch mint payload to be sent to the mint.
   */
  payload: BatchMintRequest;
  /**
   * Blinding data required to construct proofs (consolidated across all quotes).
   */
  outputData: OutputDataLike[];
  /**
   * Keyset the wallet prepared generated outputs under. Custom outputs name their own keyset per
   * output.
   *
   * @deprecated Read `outputData[i].blindedMessage.id` instead. Removed in v5.
   */
  keysetId: string;
  /**
   * Mint Quote objects included in this batch.
   */
  quotes: TQuote[];
  /**
   * @deprecated Temporary compatibility for legacy mints.
   */
  legacySignatures?: Array<string | null>;
}

/**
 * Preview of a Melt transaction created by prepareMelt.
 *
 * @remarks
 * Contains JSON-unsafe values (`bigint`, `Uint8Array`). Not intended for direct serialization.
 */
export interface MeltPreview<
  TQuote extends Pick<MeltQuoteBaseResponse, 'quote'> = MeltQuoteBaseResponse,
> {
  method: string;
  /**
   * Inputs (Proofs) to be melted.
   */
  inputs: Proof[];
  /**
   * Outputs (blinded messages) that can be filled by the mint to return overpaid fees.
   */
  outputData: OutputDataLike[];
  /**
   * Keyset the wallet prepared generated outputs under. Custom outputs name their own keyset per
   * output. Empty when an unbound wallet made no outputs.
   *
   * @deprecated Read `outputData[i].blindedMessage.id` instead. Removed in v5.
   */
  keysetId: string;
  /**
   * Melt Quote object.
   */
  quote: TQuote;
}

/**
 * Includes all data required to swap inputs for outputs and construct proofs from them.
 *
 * @remarks
 * Contains JSON-unsafe values (`bigint`, `Uint8Array`). Not intended for direct serialization.
 */
export type SwapTransaction = {
  /**
   * Payload that will be sent to the mint for a swap.
   */
  payload: SwapRequest;
  /**
   * Blinding data required to construct proofs.
   */
  outputData: OutputDataLike[];
  /**
   * List of booleans to determine which proofs to keep.
   */
  keepVector: boolean[];
  /**
   * Indices that can be used to restore original output data.
   */
  sortedIndices: number[];
};

/**
 * Preview of a swap transaction created by prepareSend / prepareReceive.
 *
 * @remarks
 * Contains JSON-unsafe values (`bigint`, `Uint8Array`); persist via `serializeSwapPreview` and
 * rehydrate with `deserializeSwapPreview`.
 */
export type SwapPreview = {
  /**
   * Amount being sent or received (excluding fees).
   */
  amount: Amount;
  /**
   * Total fees for the swap (inc receiver's fees if applicable)
   */
  fees: Amount;
  /**
   * Keyset the wallet prepared generated outputs under. Custom outputs name their own keyset per
   * output.
   *
   * @deprecated Read `outputData[i].blindedMessage.id` instead. Removed in v5.
   */
  keysetId: string;
  /**
   * Input Proofs for this transaction.
   */
  inputs: Proof[];
  /**
   * Blinding data to construct proofs to send.
   */
  sendOutputs?: OutputDataLike[];
  /**
   * Blinding data to construct proofs to keep.
   */
  keepOutputs?: OutputDataLike[];
  /**
   * Proofs not selected for this transaction (can be returned to storage).
   */
  unselectedProofs?: Proof[];
};
