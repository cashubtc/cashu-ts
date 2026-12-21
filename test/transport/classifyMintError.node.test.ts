import { describe, expect, test } from 'vitest';

import {
  CallerAbortError,
  classifyMintError,
  CTSError,
  HttpResponseError,
  MintOperationError,
  NetworkError,
  RateLimitError,
  StaleKeysetError,
  type RequestFetch,
} from '../../src';
import request from '../../src/transport';

const endpoint = 'https://mint.example/v1/mint/quote/bolt11/q1';

// The error the request pipeline throws for this fetch.
async function failure(
  fetch: RequestFetch,
  options: { signal?: AbortSignal; maxResponseBytes?: number } = {},
): Promise<unknown> {
  return request({ endpoint, fetch, idempotent: false, ...options }).then(
    () => {
      throw new Error('request should have failed');
    },
    (e: unknown) => e,
  );
}

const answer =
  (body: string, status: number): RequestFetch =>
  async () =>
    new Response(body, { status });

describe('classifyMintError', () => {
  test.each([
    ['a NUT error', answer(JSON.stringify({ code: 11001, detail: 'spent' }), 400)],
    ['a 404 with a JSON body', answer(JSON.stringify({ detail: 'unknown quote' }), 404)],
    ['an error status with a non-JSON body', answer('<html>blocked</html>', 403)],
  ])('refused: %s', async (_name, fetch) => {
    expect(classifyMintError(await failure(fetch))).toBe('refused');
  });

  test.each([
    [
      'a network failure',
      async () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['a 429', answer('slow down', 429)],
    ['a 500', answer(JSON.stringify({ detail: 'oops' }), 500)],
    ['a 503', answer('', 503)],
    ['a 200 with an unparseable body', answer('not json', 200)],
    ['a 200 with an empty body', answer('', 200)],
  ])('unavailable: %s', async (_name, fetch) => {
    expect(classifyMintError(await failure(fetch))).toBe('unavailable');
  });

  test('a caller abort is neither', async () => {
    const ac = new AbortController();
    ac.abort();
    const e = await failure(answer('{}', 200), { signal: ac.signal });
    expect(e).toBeInstanceOf(CallerAbortError);
    expect(e).not.toBeInstanceOf(NetworkError);
    expect(classifyMintError(e)).toBeUndefined();
  });

  test('unavailable: an error body that cannot be read', async () => {
    const e = await failure(answer('x'.repeat(64), 403), { maxResponseBytes: 8 });
    expect(classifyMintError(e)).toBe('unavailable');
  });

  test('a mint error carrying a cause is still refused', () => {
    const stale = new StaleKeysetError(true, new MintOperationError(12001, 'keyset not known'));
    expect(classifyMintError(stale)).toBe('refused');
  });

  test('judges errors built outside the pipeline by type and status', () => {
    expect(classifyMintError(new RateLimitError('limited'))).toBe('unavailable');
    expect(classifyMintError(new HttpResponseError('gone', 410))).toBe('refused');
    expect(classifyMintError(new CTSError('local'))).toBeUndefined();
    expect(classifyMintError(new Error('other'))).toBeUndefined();
    expect(classifyMintError('nope')).toBeUndefined();
  });
});
