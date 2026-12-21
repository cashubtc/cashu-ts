import { describe, expect, test, vi } from 'vitest';

import { Amount, CTSError, MintQuoteState, normalizeMintQuoteUpdate } from '../../src';
import { NULL_LOGGER } from '../../src/logger';

const frame = { quote: 'q1', request: 'lnbc1', unit: 'sat', expiry: 1700000000 };

describe('normalizeMintQuoteUpdate', () => {
  test('converts accounting the mint sent and fills method', () => {
    const update = normalizeMintQuoteUpdate(
      { ...frame, amount: 21, amount_paid: 21, amount_issued: 0 },
      'bolt11',
    );
    expect(update).toMatchObject({ ...frame, method: 'bolt11' });
    expect(update.amount_paid).toEqual(Amount.from(21));
    expect(update.amount_issued).toEqual(Amount.from(0));
    expect((update as { amount?: Amount }).amount).toEqual(Amount.from(21));
  });

  test.each([
    [MintQuoteState.UNPAID, 0, 0],
    [MintQuoteState.PAID, 21, 0],
    [MintQuoteState.ISSUED, 21, 21],
  ])('derives accounting from a legacy %s state', (state, paid, issued) => {
    const update = normalizeMintQuoteUpdate({ ...frame, amount: 21, state }, 'bolt11');
    expect(update.amount_paid).toEqual(Amount.from(paid));
    expect(update.amount_issued).toEqual(Amount.from(issued));
  });

  test('keeps a method the mint sent', () => {
    const update = normalizeMintQuoteUpdate(
      { ...frame, method: 'bolt12', amount_paid: 0, amount_issued: 0 },
      'bolt11',
    );
    expect(update.method).toBe('bolt12');
  });

  test.each(['x', 1.5, -1.5, 2 ** 60])('nulls an unusable updated_at or expiry (%s)', (bad) => {
    const warn = vi.fn();
    const update = normalizeMintQuoteUpdate(
      { ...frame, amount_paid: 21, amount_issued: 0, updated_at: bad, expiry: bad },
      'bolt11',
      { ...NULL_LOGGER, warn },
    );
    expect(update.amount_paid).toEqual(Amount.from(21));
    expect(update.updated_at).toBeNull();
    expect(update.expiry).toBeNull();
    expect(warn.mock.calls).toEqual([
      ['Ignoring invalid metadata from mint', { field: 'mintQuote.updated_at' }],
      ['Ignoring invalid metadata from mint', { field: 'mintQuote.expiry' }],
    ]);
  });

  test.each([
    ['a non-object', 'nope'],
    ['null', null],
    ['an array', []],
    ['no quote id', { amount_paid: 0, amount_issued: 0 }],
    ['no accounting and no state', { ...frame, amount: 21 }],
    ['a paid state without an amount', { ...frame, state: MintQuoteState.PAID }],
  ])('rejects %s', (_name, payload) => {
    expect(() => normalizeMintQuoteUpdate(payload, 'bolt11')).toThrow(CTSError);
  });
});
