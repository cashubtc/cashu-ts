import { Amount, type AmountLike } from '../model/Amount';
import { CTSError } from '../model/Errors';
import {
  MintQuoteState,
  type MintKeys,
  type MintKeyset,
  type MintQuoteBaseResponse,
} from '../model/types';

import { isRecord } from './core';

/**
 * Normalize metadata-like numeric fields that must remain safe JS numbers, such as timestamps,
 * TTLs, fee metadata, limits/counters.
 *
 * @throws On Out-or-range numbers unless a fallback is explicitly provided.
 * @internal
 */
export function normalizeSafeIntegerMetadata(value: AmountLike, context: string): number;
export function normalizeSafeIntegerMetadata<TFallback extends number | null | undefined>(
  value: AmountLike | null | undefined,
  context: string,
  fallback: TFallback,
): number | TFallback;
export function normalizeSafeIntegerMetadata<TFallback extends number | null | undefined>(
  value: AmountLike | null | undefined,
  context: string,
  fallback?: TFallback,
): number | TFallback {
  if (value === null || value === undefined) {
    if (arguments.length >= 3) {
      return fallback as TFallback;
    }
    throw new CTSError(`Invalid ${context}: missing value`);
  }
  try {
    return Amount.from(value).toNumber();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new CTSError(`Invalid ${context}: ${message}`, { cause: e });
  }
}

export function normalizeMintKeyset(keyset: MintKeyset): MintKeyset {
  return {
    ...keyset,
    input_fee_ppk: normalizeSafeIntegerMetadata(
      keyset.input_fee_ppk,
      'keyset.input_fee_ppk',
      undefined,
    ),
    final_expiry: normalizeSafeIntegerMetadata(
      keyset.final_expiry,
      'keyset.final_expiry',
      undefined,
    ),
  };
}

export function normalizeMintKeys(keys: MintKeys): MintKeys {
  return {
    ...keys,
    input_fee_ppk: normalizeSafeIntegerMetadata(
      keys.input_fee_ppk,
      'keys.input_fee_ppk',
      undefined,
    ),
    final_expiry: normalizeSafeIntegerMetadata(keys.final_expiry, 'keys.final_expiry', undefined),
  };
}

/**
 * Derives `[amount_paid, amount_issued]` from the legacy single-use `state` and quote `amount`, or
 * returns null when underivable. Shared by the HTTP and NUT-17 mint quote paths.
 */
export function deriveMintQuoteAccounting(data: Record<string, unknown>): [Amount, Amount] | null {
  if (
    typeof data.state !== 'string' ||
    !Object.values(MintQuoteState).includes(data.state as MintQuoteState)
  ) {
    return null;
  }
  if (data.state === MintQuoteState.UNPAID) {
    return [Amount.from(0), Amount.from(0)];
  }
  let amount: Amount;
  try {
    amount = Amount.from(data.amount as AmountLike);
  } catch {
    return null;
  }
  return data.state === MintQuoteState.PAID ? [amount, Amount.from(0)] : [amount, amount];
}

/**
 * Normalizes a raw NUT-17 mint quote update to the amounts and accounting a quote check returns.
 *
 * @remarks
 * Fills an absent `method`, makes amounts `Amount`, and derives `amount_paid`/`amount_issued` from
 * a legacy `state` when absent. Other fields are as the mint sent them, whatever their declared
 * type.
 * @throws If `payload` is not an object, `quote` is not a string, or an amount is invalid or
 *   underivable.
 */
export function normalizeMintQuoteUpdate<T extends MintQuoteBaseResponse = MintQuoteBaseResponse>(
  payload: unknown,
  method: string,
): T {
  if (!isRecord(payload) || typeof payload.quote !== 'string') {
    throw new CTSError('Invalid mint quote update');
  }
  const data: Record<string, unknown> = { ...payload };
  if (data.method === undefined) data.method = method;
  if (data.amount != null) data.amount = Amount.from(data.amount as AmountLike);
  const accounting =
    data.amount_paid != null && data.amount_issued != null
      ? [Amount.from(data.amount_paid as AmountLike), Amount.from(data.amount_issued as AmountLike)]
      : deriveMintQuoteAccounting(data);
  if (!accounting) throw new CTSError('Invalid mint quote update');
  [data.amount_paid, data.amount_issued] = accounting;
  data.updated_at = normalizeSafeIntegerMetadata(
    data.updated_at as number | undefined,
    'mintQuote.updated_at',
    null,
  );
  return data as T;
}
