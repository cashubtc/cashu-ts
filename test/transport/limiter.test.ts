import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { CallerAbortError, RateLimitError, createRequestLimiter } from '../../src';

const info = (host: string, signal?: AbortSignal) => ({
  host,
  endpoint: `https://${host}/v1/info`,
  method: 'GET',
  signal,
});

describe('createRequestLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('admits max requests per host, then waits until an answer leaves the window', async () => {
    const limiter = createRequestLimiter({ max: 2, perMs: 1000 });
    const r1 = (await limiter(info('a')))!;
    const r2 = (await limiter(info('a')))!;
    let third = false;
    const pending = Promise.resolve(limiter(info('a'))).then((r) => {
      third = true;
      return r;
    });
    // Another host has its own count
    await expect(Promise.resolve(limiter(info('b')))).resolves.toBeTypeOf('function');

    await vi.advanceTimersByTimeAsync(5000);
    expect(third).toBe(false); // both still in flight
    r1();
    await vi.advanceTimersByTimeAsync(999);
    expect(third).toBe(false); // r1 counts for a full window after its answer
    await vi.advanceTimersByTimeAsync(1);
    expect(third).toBe(true);
    r2();
    (await pending)!();
  });

  test('a release twice frees one slot only', async () => {
    const limiter = createRequestLimiter({ max: 1, perMs: 1000 });
    const r1 = (await limiter(info('a')))!;
    r1();
    r1();
    let next = false;
    void Promise.resolve(limiter(info('a'))).then(() => (next = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(next).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(next).toBe(true);
  });

  test('an abort while waiting throws CallerAbortError', async () => {
    const limiter = createRequestLimiter({ max: 1, perMs: 1000 });
    await limiter(info('a'));
    const ac = new AbortController();
    const waiting = Promise.resolve(limiter(info('a', ac.signal)));
    const settled = waiting.catch((e: unknown) => e);
    ac.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await settled).toBeInstanceOf(CallerAbortError);
  });

  test('a 429 refuses that host until Retry-After passes', async () => {
    const limiter = createRequestLimiter({ max: 5, perMs: 1000 });
    const r1 = (await limiter(info('a')))!;
    r1({ endpoint: 'https://a/v1/info', status: 429, retryAfterMs: 3000, headers: new Headers() });

    const refused = await Promise.resolve(limiter(info('a'))).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(RateLimitError);
    expect((refused as RateLimitError).retryAfterMs).toBe(3000);
    // Another host is unaffected
    await expect(Promise.resolve(limiter(info('b')))).resolves.toBeTypeOf('function');

    await vi.advanceTimersByTimeAsync(3000);
    await expect(Promise.resolve(limiter(info('a')))).resolves.toBeTypeOf('function');
  });

  test('a 429 without Retry-After refuses for perMs, waiters included', async () => {
    const limiter = createRequestLimiter({ max: 1, perMs: 1000 });
    const r1 = (await limiter(info('a')))!;
    const waiting = Promise.resolve(limiter(info('a'))).catch((e: unknown) => e);
    r1({ endpoint: 'https://a/v1/info', status: 429, headers: new Headers() });
    expect(await waiting).toBeInstanceOf(RateLimitError);

    await vi.advanceTimersByTimeAsync(999);
    await expect(Promise.resolve(limiter(info('a')))).rejects.toBeInstanceOf(RateLimitError);
    await vi.advanceTimersByTimeAsync(1);
    await expect(Promise.resolve(limiter(info('a')))).resolves.toBeTypeOf('function');
  });

  test('refuses bad options', () => {
    expect(() => createRequestLimiter({ max: 0, perMs: 1000 })).toThrow('max');
    expect(() => createRequestLimiter({ max: 1.5, perMs: 1000 })).toThrow('max');
    expect(() => createRequestLimiter({ max: 1, perMs: 0 })).toThrow('perMs');
    expect(() => createRequestLimiter({ max: 1, perMs: Infinity })).toThrow('perMs');
    expect(() => createRequestLimiter({ max: 1, perMs: 2 ** 32 })).toThrow('perMs');
  });
});
