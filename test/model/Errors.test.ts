import { describe, expect, test } from 'vitest';

import {
  hasMintErrorCode,
  isAlreadyIssuedError,
  isAuthError,
  isPaymentFailedError,
  isPendingError,
  isProofsAlreadySpentError,
  isQuoteExpiredError,
  isQuoteNotPaidError,
  MintErrorCode,
} from '../../src/index';
import { Amount } from '../../src/model/Amount';
import {
  CTSError,
  HttpResponseError,
  isMintOperationError,
  MeltChangeError,
  MintOperationError,
  NetworkError,
  RateLimitError,
  StaleKeysetError,
  UnknownKeysetError,
} from '../../src/model/Errors';
import type { OutputDataLike } from '../../src/model/OutputData';
import type { MeltQuoteBaseResponse } from '../../src/model/types';

describe('CTSError', () => {
  test('sets name and message', () => {
    const err = new CTSError('boom');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(CTSError);
    expect(err.name).toBe('CTSError');
    expect(err.message).toBe('boom');
  });

  test('omits cause property when no cause given', () => {
    const err = new CTSError('boom');
    expect(err.cause).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(err, 'cause')).toBe(false);
  });

  test('attaches cause as a non-enumerable, configurable, writable property', () => {
    const root = new Error('root');
    const err = new CTSError('boom', { cause: root });
    expect(err.cause).toBe(root);

    const descriptor = Object.getOwnPropertyDescriptor(err, 'cause');
    expect(descriptor).toBeDefined();
    // Non-enumerable: cause must not leak into JSON.stringify / Object.keys output.
    expect(descriptor?.enumerable).toBe(false);
    expect(Object.keys(err)).not.toContain('cause');
    // Writable: the chain can be reassigned after construction.
    expect(descriptor?.writable).toBe(true);
    // Configurable: the descriptor can be redefined/deleted.
    expect(descriptor?.configurable).toBe(true);
  });

  test('cause is writable and reassignable', () => {
    const err = new CTSError('boom', { cause: new Error('first') });
    const replacement = new Error('second');
    // `cause` is declared readonly, but the descriptor is writable at runtime.
    (err as { cause?: unknown }).cause = replacement;
    expect(err.cause).toBe(replacement);
  });

  test('cause is redefinable because it is configurable', () => {
    const err = new CTSError('boom', { cause: new Error('first') });
    expect(() => Object.defineProperty(err, 'cause', { value: 'redefined' })).not.toThrow();
    expect(err.cause).toBe('redefined');
  });
});

describe('MeltChangeError', () => {
  const outputData: OutputDataLike[] = [
    {
      blindedMessage: { amount: Amount.zero(), B_: '02' + '11'.repeat(32), id: '00deadbeefdeadbe' },
      blindingFactor: 123456789n,
      secret: Uint8Array.from([0xde, 0xad, 0xbe, 0xef]),
      toProof: () => {
        throw new Error('unused');
      },
    },
  ];
  const quote: MeltQuoteBaseResponse = {
    quote: 'quote-id',
    request: 'lnbc-payment-request',
    amount: Amount.from(1),
    method: 'bolt11',
    unit: 'sat',
    state: 'PAID',
    expiry: 0,
  };

  test('exposes outputData and quote directly but not enumerably', () => {
    const err = new MeltChangeError(outputData, quote);
    expect(err.outputData).toBe(outputData);
    expect(err.quote).toBe(quote);

    // Non-enumerable: a spread/JSON.stringify of the error must not carry the recovery material.
    expect(Object.keys(err)).not.toContain('outputData');
    expect(Object.keys(err)).not.toContain('quote');
    expect({ ...err }).not.toHaveProperty('outputData');
    expect({ ...err }).not.toHaveProperty('quote');
  });
});

describe('HttpResponseError', () => {
  test('carries status and chains cause through CTSError', () => {
    const root = new Error('root');
    const err = new HttpResponseError('bad response', 503, { cause: root });
    expect(err).toBeInstanceOf(CTSError);
    expect(err).toBeInstanceOf(HttpResponseError);
    expect(err.name).toBe('HttpResponseError');
    expect(err.message).toBe('bad response');
    expect(err.status).toBe(503);
    expect(err.cause).toBe(root);
  });
});

describe('NetworkError', () => {
  test('sets name and chains cause', () => {
    const root = new Error('offline');
    const err = new NetworkError('request failed', { cause: root });
    expect(err).toBeInstanceOf(CTSError);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.name).toBe('NetworkError');
    expect(err.message).toBe('request failed');
    expect(err.cause).toBe(root);
  });
});

describe('RateLimitError', () => {
  test('fixes status at 429 and records retryAfterMs', () => {
    const err = new RateLimitError('slow down', 1500);
    expect(err).toBeInstanceOf(HttpResponseError);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.name).toBe('RateLimitError');
    expect(err.message).toBe('slow down');
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(1500);
  });

  test('leaves retryAfterMs undefined when absent', () => {
    const err = new RateLimitError('slow down');
    expect(err.retryAfterMs).toBeUndefined();
    expect(err.status).toBe(429);
  });
});

describe('MintOperationError', () => {
  test('sets code, name and status 400', () => {
    const err = new MintOperationError(11000, 'Token already spent');
    expect(err).toBeInstanceOf(HttpResponseError);
    expect(err).toBeInstanceOf(MintOperationError);
    expect(err.name).toBe('MintOperationError');
    expect(err.code).toBe(11000);
    expect(err.status).toBe(400);
    expect(err.message).toBe('Token already spent');
  });

  test('falls back to a default message when detail is empty', () => {
    const err = new MintOperationError(20000, '');
    expect(err.message).toBe('Unknown mint operation error');
  });
});

describe('isMintOperationError', () => {
  test('accepts a real MintOperationError', () => {
    expect(isMintOperationError(new MintOperationError(20008, 'invalid signature'))).toBe(true);
  });

  test('accepts a look-alike by name + code', () => {
    const lookAlike = Object.assign(new Error('invalid signature'), {
      name: 'MintOperationError',
      code: 20008,
    });
    expect(isMintOperationError(lookAlike)).toBe(true);
  });

  test('accepts a StaleKeysetError, from this copy or another', () => {
    const cause = new MintOperationError(12002, 'Keyset is inactive');
    expect(isMintOperationError(new StaleKeysetError(false, cause))).toBe(true);
    const otherCopy = Object.assign(new Error('stale'), { name: 'StaleKeysetError', code: 12002 });
    expect(isMintOperationError(otherCopy)).toBe(true);
    expect(
      isMintOperationError(Object.assign(new Error('stale'), { name: 'StaleKeysetError' })),
    ).toBe(false);
  });

  test('rejects other errors and non-errors', () => {
    expect(isMintOperationError(new NetworkError('offline'))).toBe(false);
    expect(isMintOperationError(new Error('MintOperationError'))).toBe(false);
    expect(isMintOperationError({ name: 'MintOperationError', code: 20008 })).toBe(false);
    expect(isMintOperationError(undefined)).toBe(false);
  });
});

describe('hasMintErrorCode', () => {
  test('checks membership in a readonly code set', () => {
    const codes = [11002, 11004, 20005] as const;
    expect(hasMintErrorCode(new MintOperationError(20005, 'pending'), codes)).toBe(true);
    expect(hasMintErrorCode(new MintOperationError(20004, 'failed'), codes)).toBe(false);
    expect(hasMintErrorCode(new MintOperationError(20005, 'pending'), [])).toBe(false);
  });

  test('accepts an error from a custom request layer by name and code', () => {
    const lookAlike = Object.assign(new Error('mint-specific wording'), {
      name: 'MintOperationError',
      code: 11001,
    });
    expect(lookAlike).not.toBeInstanceOf(MintOperationError);
    expect(hasMintErrorCode(lookAlike, [11001])).toBe(true);
  });

  test('keeps unknown codes readable and allows callers to check them explicitly', () => {
    const err = new MintOperationError(99999, 'new mint error');
    expect(hasMintErrorCode(err, Object.values(MintErrorCode))).toBe(false);
    expect(err.code).toBe(99999);
    expect(hasMintErrorCode(err, [99999])).toBe(true);
  });

  test('rejects other errors and non-errors even when they carry a matching code', () => {
    for (const e of [
      Object.assign(new NetworkError('offline'), { code: 11001 }),
      Object.assign(new HttpResponseError('bad response', 400), { code: 11001 }),
      new Error('proofs already spent'),
      { name: 'MintOperationError', code: 11001 },
      null,
      undefined,
      11001,
    ]) {
      expect(hasMintErrorCode(e, [11001])).toBe(false);
    }
  });
});

describe.each([
  { name: 'isProofsAlreadySpentError', check: isProofsAlreadySpentError, codes: [11001] },
  { name: 'isPendingError', check: isPendingError, codes: [11002, 11004, 20005] },
  { name: 'isAlreadyIssuedError', check: isAlreadyIssuedError, codes: [11003, 20002] },
  { name: 'isQuoteNotPaidError', check: isQuoteNotPaidError, codes: [20001] },
  { name: 'isQuoteExpiredError', check: isQuoteExpiredError, codes: [20007] },
  { name: 'isPaymentFailedError', check: isPaymentFailedError, codes: [20004] },
  { name: 'isAuthError', check: isAuthError, codes: [30001, 30002, 31001, 31002, 31003, 31004] },
])('$name', ({ check, codes }) => {
  test('matches exactly its documented codes regardless of message wording', () => {
    for (const code of [
      ...Object.values(MintErrorCode),
      11000,
      80001,
      80002,
      81001,
      81002,
      81003,
      81004,
      99999,
    ]) {
      for (const message of ['', 'different mint wording', 'quote is pending; quote is expired']) {
        expect(check(new MintOperationError(code, message))).toBe(codes.includes(code));
      }
    }
  });

  test('accepts matching look-alikes from another package copy or request layer', () => {
    for (const code of codes) {
      const lookAlike = Object.assign(new Error('custom request layer'), {
        name: 'MintOperationError',
        code,
      });
      expect(check(lookAlike)).toBe(true);
    }
  });

  test('rejects other errors and non-errors', () => {
    for (const e of [
      Object.assign(new Error('mint error'), { code: codes[0] }),
      { name: 'MintOperationError', code: codes[0] },
      new NetworkError('offline'),
      null,
      undefined,
    ]) {
      expect(check(e)).toBe(false);
    }
  });
});

test('predicates narrow to their codes and keep other mint errors on false', () => {
  const e: unknown = new MintOperationError(11002, 'pending');
  if (isPendingError(e)) {
    const code: 11002 | 11004 | 20005 = e.code;
    expect(code).toBe(11002);
  }
  const other: MintOperationError | string = new MintOperationError(11001, 'spent');
  if (!isPendingError(other)) {
    // @ts-expect-error a non-pending MintOperationError must survive the false branch
    const s: string = other;
    expect(s).toBeInstanceOf(MintOperationError);
  }
});

describe('UnknownKeysetError', () => {
  test('says the wallet never checked when no refresh ran', () => {
    const e = new UnknownKeysetError('00deadbeefdeadbe');
    expect(e).toBeInstanceOf(CTSError);
    expect(e.name).toBe('UnknownKeysetError');
    expect(e.keysetId).toBe('00deadbeefdeadbe');
    expect(e.refreshed).toBe(false);
    expect(e.message).toBe(
      "Keyset '00deadbeefdeadbe' is not in the wallet snapshot and no refresh was attempted; " +
        'call loadMint(true), or retry once the repair cooldown clears',
    );
    expect(e.message).not.toContain('not a keyset of this mint');
    expect(e.cause).toBeUndefined();
  });

  test('blames the mint only once a refresh has run', () => {
    const e = new UnknownKeysetError('00deadbeefdeadbe', { refreshed: true });
    expect(e.refreshed).toBe(true);
    expect(e.message).toBe("Keyset '00deadbeefdeadbe' is not a keyset of this mint");
    expect(e.cause).toBeUndefined();
  });

  test('names the refresh failure when a cause is given', () => {
    const cause = new Error('offline');
    const e = new UnknownKeysetError('00deadbeefdeadbe', { cause });
    expect(e.message).toBe(
      "Could not resolve unknown keyset '00deadbeefdeadbe': mint refresh failed",
    );
    expect(e.refreshed).toBe(false); // the refresh was attempted, but told us nothing
    expect(e.cause).toBe(cause);
  });
});

describe('StaleKeysetError', () => {
  const cause = new MintOperationError(12002, 'Keyset is inactive, cannot sign messages');

  test('reports a repaired snapshot as a MintOperationError with the mint code', () => {
    const e = new StaleKeysetError(true, cause);
    expect(e).toBeInstanceOf(MintOperationError);
    expect(e).toBeInstanceOf(CTSError);
    expect(e.name).toBe('StaleKeysetError');
    expect(e.code).toBe(12002);
    expect(e.status).toBe(400);
    expect(e.repaired).toBe(true);
    expect(e.message).toBe(
      'Mint rejected a stale keyset; the snapshot has been refreshed, re-prepare the operation',
    );
    expect(e.cause).toBe(cause);
    expect(hasMintErrorCode(e, [MintErrorCode.KEYSET_INACTIVE])).toBe(true);
  });

  test('tells the caller to refresh when nothing was repaired', () => {
    const e = new StaleKeysetError(false, cause);
    expect(e.repaired).toBe(false);
    expect(e.message).toBe(
      'Mint rejected a stale keyset; refresh the snapshot (loadMint(true)) and re-prepare',
    );
    expect(e.cause).toBe(cause);
  });
});
