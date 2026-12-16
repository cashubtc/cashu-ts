import { Amount } from '../model/Amount';
import { CTSError } from '../model/Errors';
import { OutputData, type SerializedOutputData } from '../model/OutputData';
import type { Proof } from '../model/types/proof';
import { ABSOLUTE_MAX_ARRAY_LENGTH, normalizeProofAmounts } from '../utils';

import {
  type BatchMintPreview,
  type MeltPreview,
  type MintPreview,
  type MintPreviewQuote,
  type SwapPreview,
} from './types/payloads';

/**
 * A {@link Proof} with its amount as a decimal string; JSON-safe.
 */
export type SerializedProof = Omit<Proof, 'amount'> & { amount: string };

/**
 * JSON-safe representation of a {@link SwapPreview}.
 */
export type SerializedSwapPreview = {
  amount: string;
  fees: string;
  inputs: SerializedProof[];
  sendOutputs?: SerializedOutputData[];
  keepOutputs?: SerializedOutputData[];
  mintPubkey?: string;
};

/**
 * JSON-safe representation of a {@link MintPreviewQuote}; `amountIssued` is a decimal string.
 */
export type SerializedMintQuote = {
  quote: string;
  pubkey?: string;
  amountIssued?: string;
};

/**
 * JSON-safe representation of a {@link MintPreview}.
 *
 * @remarks
 * `quote` is a bare id in previews stored by earlier versions.
 */
export type SerializedMintPreview = {
  method: string;
  quote: string | SerializedMintQuote;
  outputData: SerializedOutputData[];
  signature?: string;
  legacySignature?: string;
  mintPubkey?: string;
};

/**
 * JSON-safe representation of a {@link BatchMintPreview}.
 *
 * @remarks
 * `amounts` are decimal strings in `quotes` order. A quote is a bare id in previews stored by
 * earlier versions.
 */
export type SerializedBatchMintPreview = {
  method: string;
  quotes: Array<string | SerializedMintQuote>;
  amounts: string[];
  outputData: SerializedOutputData[];
  signatures?: Array<string | null>;
  legacySignatures?: Array<string | null>;
  mintPubkey?: string;
};

/**
 * JSON-safe representation of a {@link MeltPreview}.
 *
 * @remarks
 * Keeps the quote id and, where the quote states them, its amount and fee reserves as decimal
 * strings (v3 inputs sign over them in `completeMelt`) and its `request`, which `completeMelt`
 * checks a bolt11 preimage against. `inputs` are spendable bearer material.
 */
export type SerializedMeltPreview = {
  method: string;
  quote: string;
  amount?: string;
  fee_reserve?: string;
  fee_options?: Array<{ fee_index: number; fee_reserve: string }>;
  request?: string;
  feeIndex?: number;
  inputs: SerializedProof[];
  outputData: SerializedOutputData[];
  mintPubkey?: string;
};

function serializeProof(proof: Proof): SerializedProof {
  return { ...proof, amount: proof.amount.toString() };
}

function mintPubkeyOf(preview: { mintPubkey?: string }): { mintPubkey?: string } {
  return preview.mintPubkey == null ? {} : { mintPubkey: preview.mintPubkey };
}

/**
 * Refuses lists that together exceed what one request array can carry, before any per-entry work.
 */
function assertMaxEntries(field: string, ...lists: Array<unknown[] | undefined>): void {
  const count = lists.reduce((n, list) => n + (list?.length ?? 0), 0);
  if (count > ABSOLUTE_MAX_ARRAY_LENGTH) {
    throw new CTSError(`too many ${field}: ${count}, maximum is ${ABSOLUTE_MAX_ARRAY_LENGTH}`);
  }
}

/**
 * Converts a swap preview to a JSON-safe form for persistence.
 *
 * @remarks
 * Persist the result before `completeSwap` to support NUT-19 replay safety: a preview signed with
 * `wallet.signSwapPreview` first, then rehydrated with {@link deserializeSwapPreview}, replays a
 * byte-identical swap request.
 *
 * The result holds `inputs` in the clear, so it is spendable bearer material: store it as carefully
 * as the proof database.
 */
export function serializeSwapPreview(preview: SwapPreview): SerializedSwapPreview {
  return {
    amount: preview.amount.toString(),
    fees: preview.fees.toString(),
    inputs: preview.inputs.map(serializeProof),
    ...(preview.sendOutputs && {
      sendOutputs: preview.sendOutputs.map((o) => OutputData.serialize(o)),
    }),
    ...(preview.keepOutputs && {
      keepOutputs: preview.keepOutputs.map((o) => OutputData.serialize(o)),
    }),
    ...mintPubkeyOf(preview),
  };
}

/**
 * Reconstructs a {@link SwapPreview} from its JSON-safe representation.
 *
 * @throws {@link CTSError} If any field fails validation (malformed amounts, proofs, or output
 *   data).
 */
export function deserializeSwapPreview(serialized: SerializedSwapPreview): SwapPreview {
  try {
    assertMaxEntries('inputs', serialized.inputs);
    // Keep and send travel in one outputs array.
    assertMaxEntries('outputs', serialized.sendOutputs, serialized.keepOutputs);
    const sendOutputs = serialized.sendOutputs?.map((s) => OutputData.deserialize(s));
    return {
      amount: Amount.from(serialized.amount),
      fees: Amount.from(serialized.fees),
      sendTotal: Amount.sum((sendOutputs ?? []).map((o) => o.blindedMessage.amount)),
      inputs: normalizeProofAmounts(serialized.inputs),
      ...(sendOutputs && { sendOutputs }),
      ...(serialized.keepOutputs && {
        keepOutputs: serialized.keepOutputs.map((s) => OutputData.deserialize(s)),
      }),
      ...mintPubkeyOf(serialized),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new CTSError(`Invalid SerializedSwapPreview: ${message}`, { cause: e });
  }
}

function serializeMintQuote(quote: MintPreviewQuote): SerializedMintQuote {
  return {
    quote: quote.quote,
    ...(quote.pubkey != null && { pubkey: quote.pubkey }),
    ...(quote.amount_issued != null && { amountIssued: quote.amount_issued.toString() }),
  };
}

function deserializeMintQuote(serialized: string | SerializedMintQuote): MintPreviewQuote {
  const { quote, pubkey, amountIssued } =
    typeof serialized === 'string' ? { quote: serialized } : (serialized ?? {});
  if (typeof quote !== 'string') throw new CTSError('quote id must be a string');
  if (pubkey != null && typeof pubkey !== 'string') {
    throw new CTSError('quote pubkey must be a string');
  }
  return {
    quote,
    ...(pubkey != null && { pubkey }),
    ...(amountIssued != null && { amount_issued: Amount.from(amountIssued) }),
  };
}

function deserializeWith<T>(name: string, build: () => T): T {
  try {
    return build();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new CTSError(`Invalid ${name}: ${message}`, { cause: e });
  }
}

/**
 * Converts a mint preview to a JSON-safe form for persistence.
 *
 * @remarks
 * Persist the result before `completeMint` to support NUT-19 replay safety: a preview rehydrated
 * with {@link deserializeMintPreview} replays a byte-identical mint request. The quote keeps its
 * lock key and issued amount, so a deferred `ScriptPath` mint package can resume from it.
 */
export function serializeMintPreview(
  preview: MintPreview<MintPreviewQuote>,
): SerializedMintPreview {
  return {
    method: preview.method,
    quote: serializeMintQuote(preview.quote),
    outputData: preview.outputData.map((o) => OutputData.serialize(o)),
    ...(preview.signature !== undefined && { signature: preview.signature }),
    ...(preview.legacySignature !== undefined && { legacySignature: preview.legacySignature }),
    ...mintPubkeyOf(preview),
  };
}

/**
 * Reconstructs a {@link MintPreview} from its JSON-safe representation.
 *
 * @throws {@link CTSError} If any output data fails validation.
 */
export function deserializeMintPreview(
  serialized: SerializedMintPreview,
): MintPreview<MintPreviewQuote> {
  return deserializeWith('SerializedMintPreview', () => {
    assertMaxEntries('outputData', serialized.outputData);
    return {
      method: serialized.method,
      quote: deserializeMintQuote(serialized.quote),
      outputData: serialized.outputData.map((s) => OutputData.deserialize(s)),
      ...(serialized.signature !== undefined && { signature: serialized.signature }),
      ...(serialized.legacySignature !== undefined && {
        legacySignature: serialized.legacySignature,
      }),
      ...mintPubkeyOf(serialized),
    };
  });
}

/**
 * Converts a batch mint preview to a JSON-safe form for persistence.
 *
 * @remarks
 * Persist the result before `completeBatchMint` to support NUT-19 replay safety: a preview
 * rehydrated with {@link deserializeBatchMintPreview} replays a byte-identical request.
 */
export function serializeBatchMintPreview(
  preview: BatchMintPreview<MintPreviewQuote>,
): SerializedBatchMintPreview {
  return {
    method: preview.method,
    quotes: preview.quotes.map(serializeMintQuote),
    amounts: preview.amounts.map((a) => a.toString()),
    outputData: preview.outputData.map((o) => OutputData.serialize(o)),
    ...(preview.signatures && { signatures: preview.signatures }),
    ...(preview.legacySignatures && { legacySignatures: preview.legacySignatures }),
    ...mintPubkeyOf(preview),
  };
}

/**
 * Reconstructs a {@link BatchMintPreview} from its JSON-safe representation.
 *
 * @throws {@link CTSError} If any amount or output data fails validation.
 */
export function deserializeBatchMintPreview(
  serialized: SerializedBatchMintPreview,
): BatchMintPreview<MintPreviewQuote> {
  return deserializeWith('SerializedBatchMintPreview', () => {
    assertMaxEntries('quotes', serialized.quotes);
    assertMaxEntries('amounts', serialized.amounts);
    assertMaxEntries('outputData', serialized.outputData);
    assertMaxEntries('signatures', serialized.signatures);
    assertMaxEntries('legacySignatures', serialized.legacySignatures);
    // Each list is in `quotes` order, so a different length is a corrupt preview.
    const perQuote = {
      amounts: serialized.amounts,
      signatures: serialized.signatures,
      legacySignatures: serialized.legacySignatures,
    };
    for (const [field, list] of Object.entries(perQuote)) {
      if (list && list.length !== serialized.quotes.length) {
        throw new CTSError(`${field} must have one entry per quote`);
      }
    }
    return {
      method: serialized.method,
      quotes: serialized.quotes.map(deserializeMintQuote),
      amounts: serialized.amounts.map((a) => Amount.from(a)),
      outputData: serialized.outputData.map((s) => OutputData.deserialize(s)),
      ...(serialized.signatures && { signatures: serialized.signatures }),
      ...(serialized.legacySignatures && { legacySignatures: serialized.legacySignatures }),
      ...mintPubkeyOf(serialized),
    };
  });
}

/**
 * Converts a melt preview to a JSON-safe form for persistence.
 *
 * @remarks
 * Persist the result before `completeMelt` to support NUT-19 replay safety. A preview rehydrated
 * with {@link deserializeMeltPreview} replays the same melt request, except that `completeMelt`
 * signs v3 inputs (and P2PK inputs, given a key) afresh, so those replays miss the mint's cache.
 *
 * The result holds `inputs` in the clear, so it is spendable bearer material: store it as carefully
 * as the proof database.
 */
export function serializeMeltPreview(
  preview: MeltPreview<{
    quote: string;
    amount?: Amount;
    fee_reserve?: Amount;
    fee_options?: Array<{ fee_index: number; fee_reserve: Amount }>;
    request?: string;
  }>,
): SerializedMeltPreview {
  const { amount, fee_reserve, fee_options, request } = preview.quote;
  return {
    method: preview.method,
    quote: preview.quote.quote,
    ...(amount !== undefined && { amount: amount.toString() }),
    ...(fee_reserve !== undefined && { fee_reserve: fee_reserve.toString() }),
    ...(fee_options && {
      fee_options: fee_options.map((o) => ({
        fee_index: o.fee_index,
        fee_reserve: o.fee_reserve.toString(),
      })),
    }),
    ...(typeof request === 'string' && { request }),
    ...(preview.feeIndex !== undefined && { feeIndex: preview.feeIndex }),
    inputs: preview.inputs.map(serializeProof),
    outputData: preview.outputData.map((o) => OutputData.serialize(o)),
    ...mintPubkeyOf(preview),
  };
}

/**
 * Reconstructs a {@link MeltPreview} from its JSON-safe representation.
 *
 * @throws {@link CTSError} If any amount, proof or output data fails validation.
 */
export function deserializeMeltPreview(serialized: SerializedMeltPreview): MeltPreview<{
  quote: string;
  amount?: Amount;
  fee_reserve?: Amount;
  fee_options?: Array<{ fee_index: number; fee_reserve: Amount }>;
  request?: string;
}> {
  return deserializeWith('SerializedMeltPreview', () => {
    const { amount, fee_reserve, fee_options, request } = serialized;
    assertMaxEntries('inputs', serialized.inputs);
    assertMaxEntries('outputData', serialized.outputData);
    assertMaxEntries('fee_options', fee_options);
    if (serialized.feeIndex !== undefined && !Number.isSafeInteger(serialized.feeIndex)) {
      throw new CTSError('feeIndex must be an integer');
    }
    return {
      method: serialized.method,
      quote: {
        quote: serialized.quote,
        ...(amount !== undefined && { amount: Amount.from(amount) }),
        ...(fee_reserve !== undefined && { fee_reserve: Amount.from(fee_reserve) }),
        ...(fee_options && {
          fee_options: fee_options.map((o) => ({
            fee_index: o.fee_index,
            fee_reserve: Amount.from(o.fee_reserve),
          })),
        }),
        ...(typeof request === 'string' && { request }),
      },
      ...(serialized.feeIndex !== undefined && { feeIndex: serialized.feeIndex }),
      inputs: normalizeProofAmounts(serialized.inputs),
      outputData: serialized.outputData.map((s) => OutputData.deserialize(s)),
      ...mintPubkeyOf(serialized),
    };
  });
}
