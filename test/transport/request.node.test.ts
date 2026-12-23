import { HttpResponse, http, delay } from 'msw';
import { setupServer } from 'msw/node';
import { beforeAll, beforeEach, test, describe, expect, afterAll, afterEach, vi } from 'vitest';

import {
  Wallet,
  CallerAbortError,
  HttpResponseError,
  NetworkError,
  MintOperationError,
  RateLimitError,
  type ResponseMeta,
  type RequestFetch,
  setGlobalRequestOptions,
  type Nut19Policy,
} from '../../src';
import { NULL_LOGGER, type Logger } from '../../src/logger';
import request, { setRequestLogger } from '../../src/transport';
import {
  parseRetryAfter,
  detectBrowserLike,
  buildRequestHeaders,
  errorMessage,
  readBodyText,
} from '../../src/transport/request';
import { MAX_TIMER_DELAY_MS } from '../../src/utils/limits';
import { MINTCACHE } from '../consts';

// Setup mint cache for loadMint()
const mintUrl = MINTCACHE.mintUrl;
const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  setRequestLogger(NULL_LOGGER);
  setGlobalRequestOptions({});
});

afterAll(() => {
  server.close();
  setRequestLogger(NULL_LOGGER);
  setGlobalRequestOptions({});
});

beforeEach(() => {
  server.use(
    http.get(mintUrl + '/v1/info', () => {
      return HttpResponse.json(MINTCACHE.mintInfo);
    }),
  );
});

describe('requests', { timeout: 7500 }, () => {
  test('request with body contains the correct headers', async () => {
    let headers: Headers;

    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', ({ request }) => {
        headers = request.headers;
        return HttpResponse.json({
          quote: 'test',
          amount: 2000,
          fee_reserve: 20,
          payment_preimage: null,
          state: 'UNPAID',
          unit: 'sat',
          expiry: 9999999999,
          request: 'lnbc20u1pfake',
        });
      }),
    );
    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    await wallet.checkMeltQuoteBolt11('test');

    expect(headers!).toBeDefined();
    // expect(request!['content-type']).toContain('application/json');
    expect(headers!.get('accept')).toContain('application/json, text/plain, */*');
  });

  test('global custom headers can be set', async () => {
    let headers: Headers;
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', ({ request }) => {
        headers = request.headers;
        return HttpResponse.json({
          quote: 'test',
          amount: 2000,
          fee_reserve: 20,
          payment_preimage: null,
          state: 'UNPAID',
          unit: 'sat',
          expiry: 9999999999,
          request: 'lnbc20u1pfake',
        });
      }),
    );

    try {
      const wallet = new Wallet(mintUrl);
      wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
      setGlobalRequestOptions({ headers: { 'x-cashu': 'xyz-123-abc' } });

      await wallet.checkMeltQuoteBolt11('test');

      expect(headers!).toBeDefined();
      expect(headers!.get('x-cashu')).toContain('xyz-123-abc');
    } finally {
      setGlobalRequestOptions({});
    }
  });

  test('global custom fetch can be set', async () => {
    const fetchCalls: Array<{ endpoint: string; method?: string }> = [];
    const customFetch = (async (
      input: Parameters<RequestFetch>[0],
      init?: Parameters<RequestFetch>[1],
    ) => {
      fetchCalls.push({ endpoint: String(input), method: init?.method });
      return new Response(
        JSON.stringify({
          quote: 'test',
          amount: 2000,
          fee_reserve: 20,
          payment_preimage: null,
          state: 'UNPAID',
          unit: 'sat',
          expiry: 9999999999,
          request: 'lnbc20u1pfake',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as RequestFetch;

    try {
      const wallet = new Wallet(mintUrl);
      wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
      setGlobalRequestOptions({ fetch: customFetch });

      await wallet.checkMeltQuoteBolt11('test');

      expect(fetchCalls).toEqual([
        { endpoint: `${mintUrl}/v1/melt/quote/bolt11/test`, method: 'GET' },
      ]);
    } finally {
      setGlobalRequestOptions({});
    }
  });

  test('request fetch overrides global custom fetch', async () => {
    const globalFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'global fetch should not run' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as RequestFetch;
    const localFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as RequestFetch;

    try {
      setGlobalRequestOptions({ fetch: globalFetch });

      const result = await request<{ ok: true }>({
        endpoint: `${mintUrl}/v1/info`,
        fetch: localFetch,
      });

      expect(result).toEqual({ ok: true });
      expect(localFetch).toHaveBeenCalledTimes(1);
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      setGlobalRequestOptions({});
    }
  });

  test('global RequestInit overrides the per-request value', async () => {
    let init: Parameters<RequestFetch>[1];
    const captureFetch = (async (
      _input: Parameters<RequestFetch>[0],
      requestInit?: Parameters<RequestFetch>[1],
    ) => {
      init = requestInit;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as RequestFetch;

    setGlobalRequestOptions({ redirect: 'follow', cache: 'default' });

    await request({ endpoint: `${mintUrl}/v1/info`, redirect: 'error', fetch: captureFetch });

    expect(init?.redirect).toBe('follow');
    expect(init?.cache).toBe('default');
  });

  test('redirect is error on requests carrying auth headers', async () => {
    let init: Parameters<RequestFetch>[1];
    const captureFetch = (async (
      _input: Parameters<RequestFetch>[0],
      requestInit?: Parameters<RequestFetch>[1],
    ) => {
      init = requestInit;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as RequestFetch;

    setGlobalRequestOptions({ redirect: 'follow' });

    await request({
      endpoint: `${mintUrl}/v1/info`,
      headers: { 'Blind-auth': 'authABC' },
      redirect: 'follow',
      fetch: captureFetch,
    });

    expect(init?.redirect).toBe('error');
  });

  test('redirect defaults to error on requests carrying a body, and stays overridable', async () => {
    let init: Parameters<RequestFetch>[1];
    const captureFetch = (async (
      _input: Parameters<RequestFetch>[0],
      requestInit?: Parameters<RequestFetch>[1],
    ) => {
      init = requestInit;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as RequestFetch;

    await request({
      endpoint: `${mintUrl}/v1/swap`,
      method: 'POST',
      requestBody: { inputs: [] },
      fetch: captureFetch,
    });
    expect(init?.redirect).toBe('error');

    await request({
      endpoint: `${mintUrl}/v1/swap`,
      method: 'POST',
      requestBody: { inputs: [] },
      redirect: 'follow',
      fetch: captureFetch,
    });
    expect(init?.redirect).toBe('follow');

    await request({ endpoint: `${mintUrl}/v1/info`, fetch: captureFetch });
    expect(init?.redirect).toBeUndefined();
  });

  test('per-request library options override the global default', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, async () => {
        await delay(3000);
        return HttpResponse.json({ keysets: [] });
      }),
    );

    setGlobalRequestOptions({ requestTimeout: 2000 });

    const thrown = await request({ endpoint, requestTimeout: 20, idempotent: false }).catch(
      (e) => e,
    );

    expect(thrown).toBeInstanceOf(NetworkError);
    expect((thrown as Error).message).toContain('Request timed out after 20ms');
  });

  test('global library options apply when the request does not set them', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, async () => {
        await delay(3000);
        return HttpResponse.json({ keysets: [] });
      }),
    );

    setGlobalRequestOptions({ requestTimeout: 20 });

    const thrown = await request({ endpoint, idempotent: false }).catch((e) => e);

    expect(thrown).toBeInstanceOf(NetworkError);
    expect((thrown as Error).message).toContain('Request timed out after 20ms');
  });

  test('global and per-request headers merge, per-request winning', async () => {
    let headers: Headers;
    server.use(
      http.get(mintUrl + '/v1/keys', ({ request }) => {
        headers = request.headers;
        return HttpResponse.json({ keysets: [] });
      }),
    );

    setGlobalRequestOptions({ headers: { 'x-app': 'global', 'x-both': 'global' } });

    await request({
      endpoint: mintUrl + '/v1/keys',
      headers: { 'x-call': 'per-request', 'x-both': 'per-request' },
    });

    expect(headers!.get('x-app')).toBe('global');
    expect(headers!.get('x-call')).toBe('per-request');
    expect(headers!.get('x-both')).toBe('per-request');
  });

  test('a per-request header overrides a global one differing only in case', async () => {
    let observed: Headers | undefined;
    const captureFetch = (async (
      _input: Parameters<RequestFetch>[0],
      init?: Parameters<RequestFetch>[1],
    ) => {
      observed = new Headers(init?.headers);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as RequestFetch;

    setGlobalRequestOptions({ headers: { Authorization: 'Bearer global' } });
    await request({
      endpoint: `${mintUrl}/v1/info`,
      headers: { authorization: 'Bearer per-request' },
      fetch: captureFetch,
    });

    // A combined value ("Bearer global, Bearer per-request") means both headers were sent;
    // Headers itself joins duplicates this way, so an exact match proves only one survived.
    expect(observed?.get('authorization')).toBe('Bearer per-request');
  });

  test('handles HttpResponseError on non-200 response', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        return new HttpResponse(JSON.stringify({ error: 'Not Found' }), { status: 404 });
      }),
    );

    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    await expect(wallet.checkMeltQuoteBolt11('test')).rejects.toThrow(HttpResponseError);
  });
  test('handles NetworkError on network failure', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        // This simulates a network failure at the fetch level
        return Response.error();
      }),
    );

    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    await expect(wallet.checkMeltQuoteBolt11('test')).rejects.toThrow(NetworkError);
  });

  test('handles MintOperationError on 400 response with code and detail', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        return new HttpResponse(JSON.stringify({ code: 20003, detail: 'Minting is disabled' }), {
          status: 400,
        });
      }),
    );

    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    const promise = wallet.checkMeltQuoteBolt11('test');
    await expect(promise).rejects.toThrow(MintOperationError);
    // assert that the error message is set correctly by the code
    await expect(promise).rejects.toThrow('Minting is disabled');
  });

  test('uses raw text response as HttpResponseError message', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        return new HttpResponse('plain text failure', { status: 404 });
      }),
    );

    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    await expect(wallet.checkMeltQuoteBolt11('test')).rejects.toThrow('plain text failure');
  });

  test('uses string detail field as HttpResponseError message', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        return new HttpResponse(JSON.stringify({ detail: 'mint detail error' }), { status: 404 });
      }),
    );

    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    await expect(wallet.checkMeltQuoteBolt11('test')).rejects.toThrow('mint detail error');
  });

  test('uses primitive JSON error body as HttpResponseError message', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        return new HttpResponse(JSON.stringify('primitive failure'), { status: 404 });
      }),
    );

    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    await expect(wallet.checkMeltQuoteBolt11('test')).rejects.toThrow('primitive failure');
  });

  test('falls back to raw text for an error body with a duplicate JSON key', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        return new HttpResponse('{"detail":"trusted","detail":"attacker"}', { status: 404 });
      }),
    );

    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    await expect(wallet.checkMeltQuoteBolt11('test')).rejects.toThrow(
      '{"detail":"trusted","detail":"attacker"}',
    );
  });

  test('maps empty error response body to bad response', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        return new HttpResponse('', { status: 400 });
      }),
    );

    const wallet = new Wallet(mintUrl);
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);
    await expect(wallet.checkMeltQuoteBolt11('test')).rejects.toThrow('bad response');
  });

  test('maps empty success response body to bad response', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return new HttpResponse('', { status: 200 });
      }),
    );

    const thrown = await request({ endpoint }).catch((e) => e);
    expect(thrown).toBeInstanceOf(HttpResponseError);
    expect(thrown).toMatchObject({ message: 'bad response', status: 200 });
    expect((thrown as HttpResponseError).cause).toMatchObject({ message: 'Empty response body' });
  });

  test('rejects a response body with a duplicate JSON key instead of taking the last value', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return new HttpResponse('{"id":"trusted","id":"attacker"}', { status: 200 });
      }),
    );

    const thrown = await request({ endpoint }).catch((e) => e);
    expect(thrown).toBeInstanceOf(HttpResponseError);
    expect(thrown).toMatchObject({ message: 'bad response', status: 200 });
  });

  test('maps malformed success JSON to bad response and logs parsing failure', async () => {
    const endpoint = mintUrl + '/v1/keys';
    const logger: Logger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };

    server.use(
      http.get(endpoint, () => {
        return new HttpResponse('{not-valid-json', { status: 200 });
      }),
    );

    setRequestLogger(logger);
    try {
      const thrown = await request({ endpoint }).catch((e) => e);
      expect(thrown).toBeInstanceOf(HttpResponseError);
      expect(thrown).toMatchObject({ message: 'bad response' });
      expect((thrown as HttpResponseError).cause).toBeInstanceOf(Error);
      expect(logger.error).toHaveBeenCalledWith(
        'Failed to parse HTTP response',
        expect.objectContaining({ err: expect.any(Error) }),
      );
    } finally {
      setRequestLogger(NULL_LOGGER);
    }
  });

  test('maps AbortError fetch failures to NetworkError without timeout policy', async () => {
    const endpoint = mintUrl + '/v1/keys';
    const abortError = new Error('aborted by runtime');
    abortError.name = 'AbortError';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw abortError;
    });

    try {
      const thrown = await request({ endpoint }).catch((e) => e);
      expect(thrown).toBeInstanceOf(NetworkError);
      expect(thrown).toMatchObject({ message: `aborted by runtime at ${mintUrl}` });
      expect((thrown as NetworkError).cause).toBe(abortError);
    } finally {
      fetchMock.mockRestore();
    }
  });

  test('names the innermost cause, its code and the mint origin in a NetworkError', async () => {
    const endpoint = mintUrl + '/v1/mint/quote/bolt11/quote-id-must-not-leak';
    const socketError = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: socketError });
    });

    try {
      const thrown = await request({ endpoint }).catch((e) => e);
      expect(thrown).toBeInstanceOf(NetworkError);
      expect((thrown as Error).message).toBe(
        `fetch failed (other side closed, UND_ERR_SOCKET) at ${mintUrl}`,
      );
    } finally {
      fetchMock.mockRestore();
    }
  });

  test('falls back to bad response when reading error body throws', async () => {
    const endpoint = mintUrl + '/v1/keys';
    const bodyReadError = new Error('body read failed');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 503,
      headers: new Headers(),
      text: vi.fn(async () => {
        throw bodyReadError;
      }),
    } as unknown as Response);

    try {
      const thrown = await request({ endpoint }).catch((e) => e);
      expect(thrown).toBeInstanceOf(HttpResponseError);
      expect(thrown).toMatchObject({ message: 'bad response', status: 503 });
      expect((thrown as HttpResponseError).cause).toBe(bodyReadError);
    } finally {
      fetchMock.mockRestore();
    }
  });

  describe('NUT-19 Cache retry logic', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });
    test('does not enter the NUT-19 backoff loop for non-cached endpoints', async () => {
      const endpoint = mintUrl + '/v1/mint/quote';

      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          return Response.error();
        }),
      );

      await expect(
        request({
          endpoint,
          // no cached_endpoints specified - should not enter the backoff loop
        }),
      ).rejects.toThrow(NetworkError);

      // one attempt plus the single idempotent GET retry, no backoff beyond that
      expect(requestCount).toBe(2);
    });

    test('handles relative endpoints with normal request behavior', async () => {
      const endpoint = '/v1/keys';
      const responseBody = { keysets: [] };
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(JSON.stringify(responseBody), { status: 200 }));

      const result = await request<typeof responseBody>({
        endpoint,
        ttl: 1000,
        cached_endpoints: [{ method: 'GET', path: '/not-matching' }],
      });

      expect(result).toEqual(responseBody);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        endpoint,
        expect.objectContaining({
          headers: expect.objectContaining({ Accept: 'application/json, text/plain, */*' }),
        }),
      );
    });

    test('matches relative endpoint with query and retries when path is cached', async () => {
      const endpoint = '/v1/keys?token=abc';
      const retryPolicy: Nut19Policy = {
        ttl: 1000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };

      let requestCount = 0;
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        requestCount++;
        if (requestCount === 1) {
          throw new TypeError('Network request failed');
        }
        return new Response(JSON.stringify({ keysets: [] }), { status: 200 });
      });

      const result = await request({ endpoint, ...retryPolicy });

      expect(result).toEqual({ keysets: [] });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    test('matches cached API path when endpoint includes mint URL subpath', async () => {
      const endpoint = 'https://mint.example/cashu/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 1000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };

      let requestCount = 0;
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        requestCount++;
        if (requestCount === 1) {
          throw new TypeError('Network request failed');
        }
        return new Response(JSON.stringify({ keysets: [] }), { status: 200 });
      });

      const result = await request({ endpoint, ...retryPolicy });

      expect(result).toEqual({ keysets: [] });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    test('skips retry matching when endpoint path cannot be derived', async () => {
      const endpoint = 'v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 1000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new TypeError('Failed to parse URL from v1/keys'));

      await expect(request({ endpoint, ...retryPolicy })).rejects.toThrow(NetworkError);
      // no NUT-19 backoff; just the single idempotent GET retry
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    test('retries cached endpoints on NetworkError', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 10000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          return Response.error();
        }),
      );

      await expect(
        request({
          endpoint,
          ...retryPolicy,
        }),
      ).rejects.toThrow(NetworkError);
      expect(requestCount).toBeGreaterThan(1); // should retry multiple times (exponential backoff)
    }, 10000);

    test('includes concrete delay value in retry log message', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 5000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      const logger: Logger = {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        log: vi.fn(),
      };
      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          return Response.error();
        }),
      );

      setRequestLogger(logger);
      // Jitter sits in the upper half of the 500 ms base cap: 250 + random * 250.
      const mockedRandom = 0.12345;
      const expectedDelay = 250 + mockedRandom * 250;
      vi.spyOn(Math, 'random').mockReturnValue(mockedRandom);

      try {
        await expect(request({ endpoint, ...retryPolicy })).rejects.toThrow(NetworkError);
        expect(requestCount).toBeGreaterThan(1);
        expect(logger.info).toHaveBeenCalledWith(
          `Network Error: attempting retry 1 in ${expectedDelay}ms`,
          expect.objectContaining({ retries: 1, delay: expectedDelay }),
        );
      } finally {
        setRequestLogger(NULL_LOGGER);
      }
    });

    test('logs a non-retryable failure on a cached endpoint at debug, not error', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 1000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      const logger = {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        log: vi.fn(),
      };
      server.use(http.get(endpoint, () => new HttpResponse('nope', { status: 400 })));

      setRequestLogger(logger);
      try {
        await expect(request({ endpoint, ...retryPolicy })).rejects.toThrow(HttpResponseError);
        expect(logger.error).not.toHaveBeenCalled();
        expect(logger.debug).toHaveBeenCalledWith(
          'Request failed and could not be retried',
          expect.anything(),
        );
      } finally {
        setRequestLogger(NULL_LOGGER);
      }
    });

    test('respects TTL limit during retries', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 1000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          return Response.error();
        }),
      );

      vi.spyOn(Math, 'random').mockReturnValue(1); // jitter off
      await expect(
        request({
          endpoint,
          ...retryPolicy,
        }),
      ).rejects.toThrow(NetworkError);
      // first request, then one after 500ms. The next is 1000ms later, past the 1000ms ttl
      expect(requestCount).toBe(2);
    });

    test.each(['backoff', 'limiter', 'a clock change'] as const)(
      'does not replay a cached POST when the TTL expires during %s',
      async (wait) => {
        vi.useFakeTimers();
        try {
          const fetchImpl = vi
            .fn<RequestFetch>()
            .mockRejectedValueOnce(new TypeError('socket hang up'))
            .mockResolvedValue(new Response('{}'));
          const release = vi.fn();
          const limiter = async () => {
            if (wait !== 'backoff' && fetchImpl.mock.calls.length) {
              await new Promise((resolve) => setTimeout(resolve, 1000));
            }
            return release;
          };
          const outcome = request({
            endpoint: mintUrl + '/v1/swap',
            method: 'POST',
            fetch: fetchImpl,
            limiter,
            ttl: 1000,
            cached_endpoints: [{ method: 'POST', path: '/v1/swap' }],
          }).catch((err: unknown) => err);

          // Let the first attempt fail and schedule its backoff before simulating a late timer.
          await vi.advanceTimersByTimeAsync(0);
          if (wait === 'backoff') vi.setSystemTime(Date.now() + 1000);
          // A backward step hides the limiter wait from the wall clock.
          if (wait === 'a clock change') vi.setSystemTime(Date.now() - 60_000);
          await vi.advanceTimersByTimeAsync(1500);
          expect(fetchImpl).toHaveBeenCalledTimes(1);
          expect(await outcome).toBeInstanceOf(NetworkError);
          expect(release).toHaveBeenCalledTimes(wait === 'backoff' ? 1 : 2);
          expect(release).toHaveBeenLastCalledWith(undefined);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    test('retries 502, 503 and 504 but not 500', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      vi.spyOn(Math, 'random').mockReturnValue(0); // shortest jitter
      for (const [status, attempts] of [
        [500, 1],
        [502, 2],
        [503, 2],
        [504, 2],
      ]) {
        let requestCount = 0;
        server.use(
          http.get(endpoint, () => {
            requestCount++;
            return requestCount === 1
              ? new HttpResponse(JSON.stringify({ error: 'down' }), { status })
              : HttpResponse.json({ keysets: [] });
          }),
        );
        const outcome = request({ endpoint, ...retryPolicy });
        if (status === 500) await expect(outcome).rejects.toBeInstanceOf(HttpResponseError);
        else await expect(outcome).resolves.toEqual({ keysets: [] });
        expect(requestCount).toBe(attempts);
      }
    });

    test('does not retry on 4xx HttpResponseError (e.g., 404 Not Found)', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          return new HttpResponse(JSON.stringify({ error: 'Not Found' }), { status: 404 });
        }),
      );

      await expect(
        request({
          endpoint,
          ...retryPolicy,
        }),
      ).rejects.toThrow(HttpResponseError);

      expect(requestCount).toBe(1);
    });

    test('does not retry on 429 Too Many Requests', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          return new HttpResponse(JSON.stringify({ error: 'Too Many Requests' }), { status: 429 });
        }),
      );

      await expect(request({ endpoint, ...retryPolicy })).rejects.toThrow(RateLimitError);
      expect(requestCount).toBe(1);
    });

    test('retries cached endpoints on 5xx HttpResponseError', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          if (requestCount < 3) {
            return new HttpResponse(JSON.stringify({ error: 'Service Unavailable' }), {
              status: 503,
            });
          }
          return HttpResponse.json({ keysets: [] });
        }),
      );

      const result = await request({ endpoint, ...retryPolicy });
      expect(requestCount).toBe(3);
      expect(result).toEqual({ keysets: [] });
    });

    test('aborts hung request after requestTimeout and retries', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      let requestCount = 0;
      server.use(
        http.get(endpoint, async () => {
          requestCount++;
          if (requestCount === 1) {
            await delay(5000); // hang longer than requestTimeout
          }
          return HttpResponse.json({ keysets: [] });
        }),
      );

      const result = await request({ endpoint, ...retryPolicy, requestTimeout: 100 });
      expect(requestCount).toBe(2); // first hung + aborted, second succeeded
      expect(result).toEqual({ keysets: [] });
    }, 5000);

    test('arms a 5 minute timeout by default and none for Infinity', async () => {
      const endpoint = mintUrl + '/v1/keys';
      server.use(http.get(endpoint, () => HttpResponse.json({ keysets: [] })));
      const spy = vi.spyOn(globalThis, 'setTimeout');
      try {
        expect(await request({ endpoint })).toEqual({ keysets: [] });
        expect(spy.mock.calls.some(([, ms]) => ms === 300_000)).toBe(true);
        spy.mockClear();
        expect(await request({ endpoint, requestTimeout: Infinity })).toEqual({ keysets: [] });
        expect(spy.mock.calls.some(([, ms]) => ms === 300_000 || ms === Infinity)).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });

    test('composes requestTimeout with already-aborted external signal', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();
      ac.abort();

      const startedAt = Date.now();
      let thrown: unknown;
      try {
        await request({ endpoint, signal: ac.signal, requestTimeout: 5000 });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(CallerAbortError);
      expect((thrown as Error).message).not.toContain('Request timed out');
      expect(Date.now() - startedAt).toBeLessThan(250);
    });

    test('composes already-aborted external signal with cached retry policy', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();
      ac.abort();
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };

      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          return HttpResponse.json({ keysets: [] });
        }),
      );

      const startedAt = Date.now();
      let thrown: unknown;
      try {
        await request({ endpoint, signal: ac.signal, requestTimeout: 5000, ...retryPolicy });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(CallerAbortError);
      expect((thrown as Error).name).toBe('CallerAbortError');
      expect((thrown as Error).message).not.toContain('Request timed out');
      expect(Date.now() - startedAt).toBeLessThan(250);
      expect(requestCount).toBe(0);
    });

    test('composes requestTimeout with external signal aborted in-flight', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();

      server.use(
        http.get(endpoint, async () => {
          await delay(5000);
          return HttpResponse.json({ keysets: [] });
        }),
      );

      setTimeout(() => ac.abort(), 25);

      let thrown: unknown;
      try {
        await request({ endpoint, signal: ac.signal, requestTimeout: 1000 });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(CallerAbortError);
      expect((thrown as Error).message).not.toContain('Request timed out');
    });

    test('does not retry cached endpoint when caller aborts in-flight', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };

      let requestCount = 0;
      server.use(
        http.get(endpoint, async () => {
          requestCount++;
          await delay(5000);
          return HttpResponse.json({ keysets: [] });
        }),
      );

      setTimeout(() => ac.abort(), 25);

      await expect(
        request({ endpoint, signal: ac.signal, requestTimeout: 1000, ...retryPolicy }),
      ).rejects.toThrow(CallerAbortError);

      expect(requestCount).toBe(1);
    }, 5000);

    test('aborts retry backoff delay when caller aborts', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };

      let requestCount = 0;
      vi.spyOn(Math, 'random').mockReturnValue(1); // first delay: 100ms
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        requestCount++;
        throw new TypeError('Network request failed');
      });

      const startedAt = Date.now();
      const req = request({ endpoint, signal: ac.signal, ...retryPolicy });
      setTimeout(() => ac.abort(), 10);

      let thrown: unknown;
      try {
        await req;
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(CallerAbortError);
      expect((thrown as Error).name).toBe('CallerAbortError');
      expect(Date.now() - startedAt).toBeLessThan(90);
      expect(requestCount).toBe(1);
    });

    test('handles already-aborted signal before retry delay starts', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      const logger: Logger = {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(() => ac.abort()),
        debug: vi.fn(),
        trace: vi.fn(),
        log: vi.fn(),
      };

      vi.spyOn(Math, 'random').mockReturnValue(1);
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        throw new TypeError('Network request failed');
      });

      setRequestLogger(logger);
      try {
        await expect(
          request({ endpoint, signal: ac.signal, ...retryPolicy }),
        ).rejects.toMatchObject({
          name: 'CallerAbortError',
        });
      } finally {
        setRequestLogger(NULL_LOGGER);
      }
    });

    test('waits through retry delay when caller signal remains active', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();
      const retryPolicy: Nut19Policy = {
        ttl: 5000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      let requestCount = 0;

      vi.spyOn(Math, 'random').mockReturnValue(0.01);
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        requestCount++;
        if (requestCount === 1) {
          throw new TypeError('Network request failed');
        }
        return new Response(JSON.stringify({ keysets: [] }), { status: 200 });
      });

      const result = await request({ endpoint, signal: ac.signal, ...retryPolicy });
      expect(result).toEqual({ keysets: [] });
      expect(requestCount).toBe(2);
    });

    test('caller abort during retry backoff rejects promptly and does not schedule another attempt', async () => {
      vi.useFakeTimers();
      try {
        const endpoint = mintUrl + '/v1/keys';
        const ac = new AbortController();
        const retryPolicy: Nut19Policy = {
          ttl: 60000,
          cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
        };

        let requestCount = 0;
        vi.spyOn(Math, 'random').mockReturnValue(1); // first delay: 100ms
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
          requestCount++;
          throw new TypeError('Network request failed');
        });

        const req = request({ endpoint, signal: ac.signal, ...retryPolicy });
        const rejection = req.catch((err) => err);
        setTimeout(() => ac.abort(), 10);

        await vi.advanceTimersByTimeAsync(10);
        const thrown = await rejection;
        expect(thrown).toMatchObject({ name: 'CallerAbortError' });

        expect(requestCount).toBe(1);
        expect(vi.getTimerCount()).toBe(0);

        await vi.advanceTimersByTimeAsync(500);
        expect(requestCount).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    test('preserves caller-abort classification before fetch when signal is pre-aborted', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();
      ac.abort();
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };

      const fetchMock = vi.spyOn(globalThis, 'fetch');

      let thrown: unknown;
      try {
        await request({ endpoint, signal: ac.signal, ...retryPolicy });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(CallerAbortError);
      expect((thrown as Error).name).toBe('CallerAbortError');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('keeps timeout abort mapped to NetworkError when both signals abort', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const ac = new AbortController();
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        await delay(30);
        const abortError = new Error('The operation was aborted');
        abortError.name = 'AbortError';
        throw abortError;
      });

      setTimeout(() => ac.abort(), 20);

      let thrown: unknown;
      try {
        // idempotent off: a retry would race the caller abort and blur which error surfaces
        await request({ endpoint, signal: ac.signal, requestTimeout: 10, idempotent: false });
      } catch (err) {
        thrown = err;
      } finally {
        fetchMock.mockRestore();
      }

      expect(thrown).toBeInstanceOf(NetworkError);
      expect((thrown as Error).message).toContain('Request timed out after 10ms');
    });

    test('only retries endpoints with matching method', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 1000,
        cached_endpoints: [{ method: 'POST', path: '/v1/keys' }],
      };

      let getRequestCount = 0;
      let postRequestCount = 0;

      server.use(
        http.get(endpoint, () => {
          getRequestCount++;
          return Response.error();
        }),
        http.post(endpoint, () => {
          postRequestCount++;
          return Response.error();
        }),
      );

      await expect(
        request({
          endpoint,
          method: 'GET',
          ...retryPolicy,
        }),
      ).rejects.toThrow(NetworkError);

      await expect(
        request({
          endpoint,
          method: 'POST',
          ...retryPolicy,
        }),
      ).rejects.toThrow(NetworkError);

      // the GET misses the POST-only cache entry: one attempt plus the idempotent retry
      expect(getRequestCount).toBe(2);
      expect(postRequestCount).toBeGreaterThan(1);
    });

    test('succeeds after retry on cached endpoint', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: 60000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };

      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          if (requestCount === 1) {
            return Response.error(); // fail only first attempt
          }
          return HttpResponse.json({ keysets: [] });
        }),
      );

      const result = await request({
        endpoint,
        ...retryPolicy,
      });

      expect(requestCount).toBe(2); // failed once, succeeded on retry
      expect(result).toEqual({ keysets: [] });
    });

    test('Respects null TTL (mapped to Infinity in MintInfo)', async () => {
      const endpoint = mintUrl + '/v1/keys';
      const retryPolicy: Nut19Policy = {
        ttl: Infinity,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      };
      // reduce jitter so we can make more requests in short time
      vi.spyOn(Math, 'random').mockReturnValue(0.1);

      let requestCount = 0;
      server.use(
        http.get(endpoint, () => {
          requestCount++;
          // MAX_CACHED_RETRIES
          return Response.error();
        }),
      );

      await expect(
        request({
          endpoint,
          ...retryPolicy,
        }),
      ).rejects.toThrow(NetworkError);

      expect(requestCount).toBe(4);
    });

    test('Worst time scenario stays within the capped backoff budget', async () => {
      vi.useFakeTimers();
      try {
        const endpoint = mintUrl + '/v1/keys';

        const retryPolicy: Nut19Policy = {
          ttl: Infinity,
          cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
        };
        // Maximum jitter yields the worst-case delay sequence: 500 + 1000 + 2000 = 3500ms total.
        vi.spyOn(Math, 'random').mockReturnValue(1);

        let requestCount = 0;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
          requestCount++;
          throw new TypeError('Network request failed');
        });

        const req = request({
          endpoint,
          ...retryPolicy,
        });
        const rejection = req.catch((err) => err);

        await vi.advanceTimersByTimeAsync(3499);
        expect(requestCount).toBeLessThan(4);

        await vi.advanceTimersByTimeAsync(1);
        const thrown = await rejection;
        expect(thrown).toBeInstanceOf(NetworkError);
        expect(requestCount).toBe(4);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('idempotent single retry (non-cached endpoints)', () => {
  test('GET retries once on NetworkError and succeeds', async () => {
    const endpoint = mintUrl + '/v1/keys';
    let requestCount = 0;
    server.use(
      http.get(endpoint, () => {
        requestCount++;
        return requestCount === 1 ? Response.error() : HttpResponse.json({ ok: true });
      }),
    );
    const data = await request<{ ok: boolean }>({ endpoint });
    expect(data.ok).toBe(true);
    expect(requestCount).toBe(2);
  });

  test('GET retries only once', async () => {
    const endpoint = mintUrl + '/v1/keys';
    let requestCount = 0;
    server.use(
      http.get(endpoint, () => {
        requestCount++;
        return Response.error();
      }),
    );
    await expect(request({ endpoint })).rejects.toThrow(NetworkError);
    expect(requestCount).toBe(2);
  });

  test('POST does not retry by default', async () => {
    const endpoint = mintUrl + '/v1/swap';
    let requestCount = 0;
    server.use(
      http.post(endpoint, () => {
        requestCount++;
        return Response.error();
      }),
    );
    await expect(request({ endpoint, method: 'POST', requestBody: {} })).rejects.toThrow(
      NetworkError,
    );
    expect(requestCount).toBe(1);
  });

  test('an idempotent POST retries once on NetworkError', async () => {
    const endpoint = mintUrl + '/v1/restore';
    let requestCount = 0;
    server.use(
      http.post(endpoint, () => {
        requestCount++;
        return requestCount === 1 ? Response.error() : HttpResponse.json({ ok: true });
      }),
    );
    const data = await request<{ ok: boolean }>({
      endpoint,
      method: 'POST',
      requestBody: {},
      idempotent: true,
    });
    expect(data.ok).toBe(true);
    expect(requestCount).toBe(2);
  });

  test('a request carrying a Blind-auth header is never retried', async () => {
    // The BAT is single-use: a replay would fail auth and hide the first attempt's outcome.
    const endpoint = mintUrl + '/v1/keys';
    let requestCount = 0;
    server.use(
      http.get(endpoint, () => {
        requestCount++;
        return Response.error();
      }),
    );
    await expect(request({ endpoint, headers: { 'Blind-auth': 'batoken' } })).rejects.toThrow(
      NetworkError,
    );
    expect(requestCount).toBe(1);
    // The NUT-19 backoff loop is skipped the same way.
    await expect(
      request({
        endpoint,
        headers: { 'blind-auth': 'batoken' },
        ttl: 1000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      }),
    ).rejects.toThrow(NetworkError);
    expect(requestCount).toBe(2);
  });

  test('HTTP errors are not retried, even when idempotent', async () => {
    const endpoint = mintUrl + '/v1/keys';
    let requestCount = 0;
    server.use(
      http.get(endpoint, () => {
        requestCount++;
        return new HttpResponse(JSON.stringify({ error: 'Service Unavailable' }), { status: 503 });
      }),
    );
    await expect(request({ endpoint })).rejects.toThrow(HttpResponseError);
    expect(requestCount).toBe(1);
  });
});

describe('response body size cap', () => {
  const endpoint = mintUrl + '/v1/keys';

  // A hand-rolled streamed Response: a plain reader so tests control chunk delivery and can
  // simulate a body that stalls mid-stream (never delivering `done`). Avoids the ReadableStream
  // global, which lint flags as unsupported on the declared Node floor.
  const streamResponse = (
    chunks: Uint8Array[],
    opts: { hangAfter?: boolean; status?: number; contentLength?: number } = {},
  ): Response => {
    const { hangAfter = false, status = 200, contentLength } = opts;
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (contentLength !== undefined) headers.set('Content-Length', String(contentLength));
    let i = 0;
    let stalled: ((r: { done: boolean; value?: Uint8Array }) => void) | undefined;
    const cancel = () => {
      stalled?.({ done: true, value: undefined });
      return Promise.resolve();
    };
    const reader = {
      read: () =>
        new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => {
          if (i < chunks.length) return resolve({ done: false, value: chunks[i++] });
          if (!hangAfter) return resolve({ done: true, value: undefined });
          stalled = resolve; // stalled mid-stream; cancel() unblocks it, as a real stream does
        }),
      cancel,
    };
    return {
      ok: status >= 200 && status < 300,
      status,
      headers,
      body: { getReader: () => reader, cancel },
      text: async () => new TextDecoder().decode(concatChunks(chunks)),
    } as unknown as Response;
  };

  const concatChunks = (chunks: Uint8Array[]): Uint8Array => {
    const total = chunks.reduce((n, c) => n + c.byteLength, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return out;
  };
  const enc = (s: string) => new TextEncoder().encode(s);

  afterEach(() => vi.restoreAllMocks());

  test('rejects a success body over the cap via Content-Length pre-check', async () => {
    const response = streamResponse([], { contentLength: 64 * 1024 * 1024 });
    const cancel = vi.spyOn(response.body!, 'cancel');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    const thrown = await request({ endpoint, maxResponseBytes: 1000 }).catch((e) => e);
    expect(thrown).toBeInstanceOf(HttpResponseError);
    expect((thrown as Error).message).toMatch(/exceeds 1000 bytes/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  test('rejects a streamed success body that exceeds the cap without Content-Length', async () => {
    const chunk = enc('y'.repeat(600));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(streamResponse([chunk, chunk]));
    const thrown = await request({ endpoint, maxResponseBytes: 1000 }).catch((e) => e);
    expect(thrown).toBeInstanceOf(HttpResponseError);
    expect((thrown as Error).message).toMatch(/exceeds 1000 bytes/);
  });

  test('accepts a streamed body within the cap', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      streamResponse([enc(JSON.stringify({ keysets: [] }))]),
    );
    const result = await request({ endpoint, maxResponseBytes: 1000 });
    expect(result).toEqual({ keysets: [] });
  });

  test('accepts a within-cap body split across many chunks', async () => {
    const chunks = new Array<Uint8Array>(150_000).fill(enc('x'));
    const text = await readBodyText(streamResponse(chunks), chunks.length);
    expect(text).toHaveLength(chunks.length);
  });

  test('reads a chunk before the transport reuses its buffer for the next one', async () => {
    const source = enc('abc');
    const scratch = new Uint8Array(1);
    let index = 0;
    const cancel = () => Promise.resolve();
    const reader = {
      read: async () => {
        if (index === source.length) return { done: true, value: undefined };
        // A transport may hand back the same view on the next call; the reader must not
        // keep this reference around expecting it to still hold this chunk's bytes.
        scratch[0] = source[index++];
        return { done: false, value: scratch };
      },
      cancel,
    };
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: () => reader, cancel },
      text: async () => '',
    } as unknown as Response;

    await expect(readBodyText(response, source.length)).resolves.toBe('abc');
  });

  test('rejects an oversized error body but still surfaces an HttpResponseError', async () => {
    const chunk = enc('z'.repeat(600));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      streamResponse([chunk, chunk], { status: 500 }),
    );
    const thrown = await request({ endpoint, maxResponseBytes: 1000, idempotent: false }).catch(
      (e) => e,
    );
    // The body read fails, but the status still drives a normal HttpResponseError.
    expect(thrown).toBeInstanceOf(HttpResponseError);
    expect((thrown as Error).message).toBe('bad response');
    expect((thrown as InstanceType<typeof HttpResponseError>).status).toBe(500);
  });

  test('rejects a non-positive maxResponseBytes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(streamResponse([]));
    await expect(request({ endpoint, maxResponseBytes: 0 })).rejects.toThrow(
      'maxResponseBytes must be a positive integer',
    );
  });

  test('does not retry a 429 response whose body stalls', async () => {
    let fetchCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      fetchCount++;
      return streamResponse([enc('{"error":')], { status: 429, hangAfter: true });
    });

    const thrown = await request({
      endpoint,
      requestTimeout: 50,
      ttl: 60_000,
      cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
    }).catch((e) => e);

    expect(thrown).toBeInstanceOf(RateLimitError);
    // The status is already known; a stalled optional body must not turn it into a retryable error.
    expect(fetchCount).toBe(1);
  });

  test('surfaces RateLimitError for a 429 whose body has no cancel method', async () => {
    const response = {
      ok: false,
      status: 429,
      headers: new Headers(),
      body: { getReader: () => ({ read: async () => ({ done: true, value: undefined }) }) },
      text: async () => '',
    } as unknown as Response;
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    const thrown = await request({ endpoint }).catch((e) => e);

    expect(thrown).toBeInstanceOf(RateLimitError);
  });

  test('timeout during a hung body read maps to NetworkError', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      streamResponse([enc('{"keysets":')], { hangAfter: true }),
    );
    const thrown = await request({ endpoint, requestTimeout: 100, idempotent: false }).catch(
      (e) => e,
    );
    expect(thrown).toBeInstanceOf(NetworkError);
    expect((thrown as Error).message).toContain('Request timed out after 100ms');
  });

  test('caller abort during a hung body read maps to CallerAbortError', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      streamResponse([enc('{"keysets":')], { hangAfter: true }),
    );
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 25);
    const thrown = await request({ endpoint, signal: ac.signal }).catch((e) => e);
    expect(thrown).toBeInstanceOf(CallerAbortError);
    expect((thrown as Error).name).toBe('CallerAbortError');
  });

  // No `body` stream (eg React Native / custom transports): forces the response.text() fallback.
  const noStreamResponse = (opts: {
    text: () => Promise<string>;
    status?: number;
    contentLength?: number;
  }): Response => {
    const { status = 200, contentLength } = opts;
    const headers = new Headers();
    if (contentLength !== undefined) headers.set('Content-Length', String(contentLength));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers,
      body: null,
      text: opts.text,
    } as unknown as Response;
  };

  test('returns a within-cap body on the no-stream fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      noStreamResponse({ text: async () => JSON.stringify({ keysets: [] }) }),
    );
    const result = await request({ endpoint, maxResponseBytes: 1000 });
    expect(result).toEqual({ keysets: [] });
  });

  test('returns a no-stream fallback body under a requestTimeout that does not fire', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      noStreamResponse({ text: async () => JSON.stringify({ ok: true }) }),
    );
    const result = await request({ endpoint, maxResponseBytes: 1000, requestTimeout: 1000 });
    expect(result).toEqual({ ok: true });
  });

  test('rejects an over-cap body on the no-stream fallback (no Content-Length)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      noStreamResponse({ text: async () => 'y'.repeat(1008) }),
    );
    const thrown = await request({ endpoint, maxResponseBytes: 10 }).catch((e) => e);
    expect(thrown).toBeInstanceOf(HttpResponseError);
    expect((thrown as Error).message).toMatch(/exceeds 10 bytes/);
  });

  test('a foreign stream-read error surfaces as the stable "bad response"', async () => {
    const reader = {
      read: () => Promise.reject(new Error('stream broke')),
      cancel: () => Promise.resolve(),
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: () => reader },
      text: async () => '',
    } as unknown as Response);
    const thrown = await request({ endpoint }).catch((e) => e);
    expect(thrown).toBeInstanceOf(HttpResponseError);
    expect((thrown as Error).message).toBe('bad response');
  });

  test('timeout stops a hung no-stream fallback body', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      noStreamResponse({ text: () => new Promise<string>(() => undefined) }),
    );
    const thrown = await request({ endpoint, requestTimeout: 100, idempotent: false }).catch(
      (e) => e,
    );
    expect(thrown).toBeInstanceOf(NetworkError);
    expect((thrown as Error).message).toContain('Request timed out after 100ms');
  }, 2000);

  test('does not start a no-stream body read after the caller aborts', async () => {
    let textCalls = 0;
    const ac = new AbortController();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      noStreamResponse({
        text: async () => {
          textCalls++;
          return '{}';
        },
      }),
    );
    const thrown = await request({
      endpoint,
      signal: ac.signal,
      onResponseMeta: () => ac.abort(),
    }).catch((e) => e);
    expect(thrown).toBeInstanceOf(CallerAbortError);
    expect((thrown as Error).name).toBe('CallerAbortError');
    expect(textCalls).toBe(0);
  });

  test('a timed-out uncancellable no-stream read is not retried on a non-cached endpoint', async () => {
    let fetchCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      fetchCount++;
      return noStreamResponse({ text: () => new Promise<string>(() => undefined) });
    });
    const thrown = await request({ endpoint, requestTimeout: 5 }).catch((e) => e);
    expect(thrown).toBeInstanceOf(NetworkError);
    expect(fetchCount).toBe(1);
  }, 2000);

  test('timeout during a hung error body maps to NetworkError, not a 5xx', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      noStreamResponse({ status: 500, text: () => new Promise<string>(() => undefined) }),
    );
    const thrown = await request({ endpoint, requestTimeout: 100, idempotent: false }).catch(
      (e) => e,
    );
    expect(thrown).toBeInstanceOf(NetworkError);
    expect((thrown as Error).message).toContain('Request timed out after 100ms');
  }, 2000);

  test('caller abort during a hung error body maps to CallerAbortError, not a 4xx', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      noStreamResponse({ status: 404, text: () => new Promise<string>(() => undefined) }),
    );
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 25);
    const thrown = await request({ endpoint, signal: ac.signal }).catch((e) => e);
    expect(thrown).toBeInstanceOf(CallerAbortError);
    expect((thrown as Error).name).toBe('CallerAbortError');
  }, 2000);

  test('a timed-out uncancellable no-stream read is not retried on a cached endpoint', async () => {
    // The read cannot be cancelled and may still be consuming the body; retrying would start a
    // second one. A cancellable read would retry up to 10x here, so assert exactly one fetch.
    let fetchCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      fetchCount++;
      return noStreamResponse({ text: () => new Promise<string>(() => undefined) });
    });
    const thrown = await request({
      endpoint,
      requestTimeout: 5,
      ttl: 60000,
      cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
    }).catch((e) => e);
    expect(thrown).toBeInstanceOf(NetworkError);
    expect(fetchCount).toBe(1);
  }, 2000);
});

describe('parseRetryAfter', () => {
  test('returns undefined for null', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  test('returns undefined for empty string', () => {
    expect(parseRetryAfter('')).toBeUndefined();
  });

  test('parses delta-seconds to milliseconds', () => {
    expect(parseRetryAfter('30')).toBe(30_000);
  });

  test('parses zero delta-seconds', () => {
    expect(parseRetryAfter('0')).toBe(0);
  });

  test('returns undefined for non-integer delta-seconds', () => {
    expect(parseRetryAfter('3.5')).toBeUndefined();
  });

  test('returns undefined for negative delta-seconds string', () => {
    // Negative values like "-1" don't match /^\d+$/ and contain no letters so bypass HTTP-date parsing too, returning undefined directly
    expect(parseRetryAfter('-1')).toBeUndefined();
  });

  test('parses HTTP-date in the future', () => {
    const futureDate = new Date(Date.now() + 60_000).toUTCString();
    const result = parseRetryAfter(futureDate);
    expect(result).toBeGreaterThan(55_000);
    expect(result).toBeLessThanOrEqual(60_000);
  });

  test('clamps HTTP-date in the past to 0', () => {
    const pastDate = new Date(Date.now() - 10_000).toUTCString();
    expect(parseRetryAfter(pastDate)).toBe(0);
  });

  test('returns undefined for garbage string', () => {
    expect(parseRetryAfter('not-a-date-or-number')).toBeUndefined();
  });

  test('clamps a delay past the timer range', () => {
    expect(parseRetryAfter('9'.repeat(400))).toBe(MAX_TIMER_DELAY_MS);
    expect(parseRetryAfter('3000000')).toBe(MAX_TIMER_DELAY_MS);
    expect(parseRetryAfter('Fri, 01 Jan 9999 00:00:00 GMT')).toBe(MAX_TIMER_DELAY_MS);
  });
});

describe('detectBrowserLike', () => {
  test('true: browser main thread (window + document)', () => {
    expect(detectBrowserLike({ window: { document: {} } })).toBe(true);
  });

  test('true: classic worker (self instanceof WorkerGlobalScope)', () => {
    class WorkerGlobalScope {}
    const self = new WorkerGlobalScope();
    expect(detectBrowserLike({ self, WorkerGlobalScope })).toBe(true);
  });

  test('true: module worker (no importScripts, but WorkerGlobalScope present)', () => {
    // Module workers omit importScripts; the WorkerGlobalScope check still catches them.
    class WorkerGlobalScope {}
    const self = new WorkerGlobalScope();
    expect(detectBrowserLike({ self, WorkerGlobalScope })).toBe(true);
  });

  test('true: service worker (subclass of WorkerGlobalScope)', () => {
    class WorkerGlobalScope {}
    class ServiceWorkerGlobalScope extends WorkerGlobalScope {}
    const self = new ServiceWorkerGlobalScope();
    expect(detectBrowserLike({ self, WorkerGlobalScope })).toBe(true);
  });

  test('false: Node-like (no window, no WorkerGlobalScope)', () => {
    expect(detectBrowserLike({})).toBe(false);
  });

  test('false: self present but WorkerGlobalScope undefined (RN/Bun shape)', () => {
    expect(detectBrowserLike({ self: {} })).toBe(false);
  });

  test('false: window present but document undefined (partial polyfill)', () => {
    expect(detectBrowserLike({ window: {} })).toBe(false);
  });

  test('false: WorkerGlobalScope present but self is not an instance of it', () => {
    class WorkerGlobalScope {}
    expect(detectBrowserLike({ self: {}, WorkerGlobalScope })).toBe(false);
  });
});

describe('buildRequestHeaders', () => {
  test('non-browser runtimes get the Mozilla/5.0 User-Agent override', () => {
    expect(buildRequestHeaders(undefined, undefined, false)['User-Agent']).toBe('Mozilla/5.0');
  });

  test('browser-like runtimes omit the User-Agent override', () => {
    expect(buildRequestHeaders(undefined, undefined, true)['User-Agent']).toBeUndefined();
  });

  test('caller-supplied User-Agent always wins', () => {
    expect(buildRequestHeaders(undefined, { 'User-Agent': 'X' }, false)['User-Agent']).toBe('X');
    expect(buildRequestHeaders(undefined, { 'User-Agent': 'X' }, true)['User-Agent']).toBe('X');
  });

  test('caller-supplied header replaces a default differing only in case', () => {
    const headers = buildRequestHeaders(undefined, { 'user-agent': 'X' }, false);
    expect(headers['user-agent']).toBe('X');
    expect(Object.keys(headers).filter((k) => k.toLowerCase() === 'user-agent')).toHaveLength(1);
  });

  test('Content-Type is added only when body is present', () => {
    expect(buildRequestHeaders('{"x":1}', undefined, false)['Content-Type']).toBe(
      'application/json',
    );
    expect(buildRequestHeaders(undefined, undefined, false)['Content-Type']).toBeUndefined();
  });

  test('Accept is always present', () => {
    expect(buildRequestHeaders(undefined, undefined, true).Accept).toBe(
      'application/json, text/plain, */*',
    );
  });
});

describe('errorMessage', () => {
  test('returns err.message when err is an Error', () => {
    expect(errorMessage(new Error('boom'), 'fallback')).toBe('boom');
  });

  test('returns fallback when err is not an Error (string, null, undefined, plain object)', () => {
    expect(errorMessage('not an error', 'fallback')).toBe('fallback');
    expect(errorMessage(null, 'fallback')).toBe('fallback');
    expect(errorMessage(undefined, 'fallback')).toBe('fallback');
    expect(errorMessage({ message: 'looks like an error' }, 'fallback')).toBe('fallback');
  });
});

describe('RateLimitError', () => {
  test('is an instance of HttpResponseError', () => {
    const err = new RateLimitError('rate limited');
    expect(err).toBeInstanceOf(HttpResponseError);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err).toBeInstanceOf(Error);
  });

  test('has status 429', () => {
    const err = new RateLimitError('rate limited');
    expect(err.status).toBe(429);
  });

  test('has name RateLimitError', () => {
    const err = new RateLimitError('rate limited');
    expect(err.name).toBe('RateLimitError');
  });

  test('stores retryAfterMs when provided', () => {
    const err = new RateLimitError('rate limited', 5000);
    expect(err.retryAfterMs).toBe(5000);
  });

  test('retryAfterMs is undefined when omitted', () => {
    const err = new RateLimitError('rate limited');
    expect(err.retryAfterMs).toBeUndefined();
  });

  test('thrown on 429 with Retry-After header parsed', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return new HttpResponse(JSON.stringify({ error: 'Too Many Requests' }), {
          status: 429,
          headers: { 'Retry-After': '60' },
        });
      }),
    );

    try {
      await request({ endpoint });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(RateLimitError);
      const err = e as InstanceType<typeof RateLimitError>;
      expect(err.message).toBe('429 Too Many Requests');
      expect(err.status).toBe(429);
      expect(err.retryAfterMs).toBe(60_000);
    }
  });

  test('thrown on 429 without Retry-After header', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return new HttpResponse(JSON.stringify({ error: 'Too Many Requests' }), {
          status: 429,
        });
      }),
    );

    try {
      await request({ endpoint });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(RateLimitError);
      const err = e as InstanceType<typeof RateLimitError>;
      expect(err.retryAfterMs).toBeUndefined();
    }
  });
});

describe('onResponseMeta callback', () => {
  test('fires on 200 response with full meta', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json(
          { keysets: [] },
          {
            headers: {
              RateLimit: 'limit=100, remaining=99, reset=60',
              'RateLimit-Policy': '100;w=60',
            },
          },
        );
      }),
    );

    let captured: ResponseMeta | undefined;
    await request({ endpoint, onResponseMeta: (m) => (captured = m) });

    expect(captured).toBeDefined();
    expect(captured!.endpoint).toBe(endpoint);
    expect(captured!.status).toBe(200);
    expect(captured!.rateLimit).toBe('limit=100, remaining=99, reset=60');
    expect(captured!.rateLimitPolicy).toBe('100;w=60');
    expect(captured!.retryAfterMs).toBeUndefined();
    expect(captured!.headers).toBeInstanceOf(Headers);
  });

  test('fires on 429 BEFORE RateLimitError is thrown', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return new HttpResponse(JSON.stringify({ error: 'Too Many Requests' }), {
          status: 429,
          headers: { 'Retry-After': '30' },
        });
      }),
    );

    let captured: ResponseMeta | undefined;
    try {
      await request({ endpoint, onResponseMeta: (m) => (captured = m) });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(RateLimitError);
    }
    expect(captured).toBeDefined();
    expect(captured!.endpoint).toBe(endpoint);
    expect(captured!.status).toBe(429);
    expect(captured!.retryAfterMs).toBe(30_000);
  });

  test('fires on other 4xx BEFORE HttpResponseError is thrown', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return new HttpResponse(JSON.stringify({ error: 'Not Found' }), { status: 404 });
      }),
    );

    let captured: ResponseMeta | undefined;
    try {
      await request({ endpoint, onResponseMeta: (m) => (captured = m) });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HttpResponseError);
    }
    expect(captured).toBeDefined();
    expect(captured!.endpoint).toBe(endpoint);
    expect(captured!.status).toBe(404);
  });

  test('fires on 5xx BEFORE HttpResponseError is thrown', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return new HttpResponse(JSON.stringify({ error: 'Internal Server Error' }), {
          status: 500,
        });
      }),
    );

    let captured: ResponseMeta | undefined;
    try {
      await request({ endpoint, onResponseMeta: (m) => (captured = m) });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HttpResponseError);
    }
    expect(captured).toBeDefined();
    expect(captured!.endpoint).toBe(endpoint);
    expect(captured!.status).toBe(500);
  });

  test('reads Cloudflare lowercase Ratelimit header variant', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json(
          { keysets: [] },
          {
            headers: {
              Ratelimit: 'limit=50, remaining=49, reset=30',
              'Ratelimit-Policy': '50;w=30',
            },
          },
        );
      }),
    );

    let captured: ResponseMeta | undefined;
    await request({ endpoint, onResponseMeta: (m) => (captured = m) });

    expect(captured).toBeDefined();
    expect(captured!.endpoint).toBe(endpoint);
    expect(captured!.rateLimit).toBe('limit=50, remaining=49, reset=30');
    expect(captured!.rateLimitPolicy).toBe('50;w=30');
  });

  test('no callback means no error and identical behaviour', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json({ keysets: [] });
      }),
    );

    // No onResponseMeta — should not throw
    const result = await request({ endpoint });
    expect(result).toEqual({ keysets: [] });
  });

  test('rateLimit and rateLimitPolicy are undefined when headers absent', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json({ keysets: [] });
      }),
    );

    let captured: ResponseMeta | undefined;
    await request({ endpoint, onResponseMeta: (m) => (captured = m) });

    expect(captured).toBeDefined();
    expect(captured!.endpoint).toBe(endpoint);
    expect(captured!.rateLimit).toBeUndefined();
    expect(captured!.rateLimitPolicy).toBeUndefined();
  });

  test('throwing callback is swallowed via safeCallback', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json({ keysets: [] });
      }),
    );

    const warnSpy = vi.fn();
    setRequestLogger({ ...NULL_LOGGER, warn: warnSpy });

    const result = await request({
      endpoint,
      onResponseMeta: () => {
        throw new Error('boom');
      },
    });

    setRequestLogger(NULL_LOGGER);

    expect(result).toEqual({ keysets: [] });
    expect(warnSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledWith(
      'callback failed',
      expect.objectContaining({
        op: 'request.onResponseMeta',
        endpoint: mintUrl,
        error: expect.any(Error),
      }),
    );
  });

  test('async rejection in callback does not produce unhandled rejection', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json({ keysets: [] });
      }),
    );

    const warnSpy = vi.fn();
    setRequestLogger({ ...NULL_LOGGER, warn: warnSpy });

    const result = await request({
      endpoint,
      // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
      onResponseMeta: async () => {
        throw new Error('async boom');
      },
    });

    // Give microtask queue time to flush so the .catch handler fires
    await new Promise((r) => setTimeout(r, 10));

    setRequestLogger(NULL_LOGGER);

    expect(result).toEqual({ keysets: [] });
    expect(warnSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledWith(
      'callback failed',
      expect.objectContaining({
        op: 'request.onResponseMeta',
        endpoint: mintUrl,
        error: expect.any(Error),
      }),
    );
  });

  test.each<[string, () => void]>([
    [
      'throw',
      () => {
        throw new Error('boom');
      },
    ],

    ['rejection', () => Promise.reject(new Error('boom'))],
  ])('a failing callback logs the mint origin, never the path: %s', async (_, hook) => {
    const endpoint = `${mintUrl}/v1/mint/quote/bolt11/quote-id-123`;
    server.use(http.get(endpoint, () => HttpResponse.json({})));

    const warnSpy = vi.fn();
    setRequestLogger({ ...NULL_LOGGER, warn: warnSpy });

    await request({ endpoint, onResponseMeta: hook }); // per-request alone
    setGlobalRequestOptions({ onResponseMeta: hook });
    await request({ endpoint }); // global alone
    await request({ endpoint, onResponseMeta: () => hook() }); // composed, so both fail

    // flush microtask queue for async .catch handler
    await new Promise((r) => setTimeout(r, 10));

    setGlobalRequestOptions({});
    setRequestLogger(NULL_LOGGER);

    expect(warnSpy).toHaveBeenCalledTimes(4);
    for (const [, context] of warnSpy.mock.calls) {
      expect(context.endpoint).toBe(mintUrl);
    }
  });

  test('composes per-request and global callbacks', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json({ keysets: [] });
      }),
    );

    const perRequestSpy = vi.fn();
    const globalSpy = vi.fn();

    setGlobalRequestOptions({ onResponseMeta: globalSpy });

    await request({ endpoint, onResponseMeta: perRequestSpy });

    setGlobalRequestOptions({});

    expect(perRequestSpy).toHaveBeenCalledOnce();
    expect(globalSpy).toHaveBeenCalledOnce();
    expect(perRequestSpy.mock.calls[0][0].endpoint).toBe(endpoint);
    expect(globalSpy.mock.calls[0][0].endpoint).toBe(endpoint);
  });

  test('global callback fires even when per-request callback throws sync', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json({ keysets: [] });
      }),
    );

    const globalSpy = vi.fn();
    const warnSpy = vi.fn();
    setRequestLogger({ ...NULL_LOGGER, warn: warnSpy });
    setGlobalRequestOptions({ onResponseMeta: globalSpy });

    const result = await request({
      endpoint,
      onResponseMeta: () => {
        throw new Error('per-request boom');
      },
    });

    setGlobalRequestOptions({});
    setRequestLogger(NULL_LOGGER);

    expect(result).toEqual({ keysets: [] });
    expect(globalSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledWith(
      'callback failed',
      expect.objectContaining({ scope: 'per-request' }),
    );
  });

  test('global callback fires even when per-request callback rejects async', async () => {
    const endpoint = mintUrl + '/v1/keys';
    server.use(
      http.get(endpoint, () => {
        return HttpResponse.json({ keysets: [] });
      }),
    );

    const globalSpy = vi.fn();
    const warnSpy = vi.fn();
    setRequestLogger({ ...NULL_LOGGER, warn: warnSpy });
    setGlobalRequestOptions({ onResponseMeta: globalSpy });

    const result = await request({
      endpoint,
      // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
      onResponseMeta: async () => {
        throw new Error('per-request async boom');
      },
    });

    // flush microtask queue for async .catch handler
    await new Promise((r) => setTimeout(r, 10));

    setGlobalRequestOptions({});
    setRequestLogger(NULL_LOGGER);

    expect(result).toEqual({ keysets: [] });
    expect(globalSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledWith(
      'callback failed',
      expect.objectContaining({ scope: 'per-request' }),
    );
  });
});

describe('request limiter', () => {
  const endpoint = 'https://mint.example:3338/cashu/v1/keys';
  const ok = () => new Response(JSON.stringify({ keysets: [] }), { status: 200 });

  test('runs before each attempt, retries included, and releases after each answer', async () => {
    const events: string[] = [];
    let attempts = 0;
    const fetchImpl = (async () => {
      events.push('fetch');
      attempts++;
      if (attempts === 1) throw new TypeError('socket hang up');
      return ok();
    }) as unknown as RequestFetch;
    const limiter = vi.fn(() => {
      events.push('limiter');
      return () => events.push('release');
    });
    await request({
      endpoint,
      fetch: fetchImpl,
      limiter,
      ttl: 1000,
      cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
    });
    expect(events).toEqual(['limiter', 'fetch', 'release', 'limiter', 'fetch', 'release']);
    expect(limiter).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'mint.example:3338', endpoint, method: 'GET' }),
    );
  });

  test('a refusal reaches the caller unchanged and is never retried, even as a NetworkError', async () => {
    const fetchImpl = vi.fn(async () => ok()) as unknown as RequestFetch;
    const refusal = new NetworkError('over the limit');
    const limiter = vi.fn(() => {
      throw refusal;
    });
    await expect(
      request({
        endpoint,
        fetch: fetchImpl,
        limiter,
        ttl: 1000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      }),
    ).rejects.toBe(refusal);
    await expect(request({ endpoint, fetch: fetchImpl, limiter })).rejects.toBe(refusal);
    expect(limiter).toHaveBeenCalledTimes(2);
    expect(fetchImpl).not.toHaveBeenCalled();
    // A thrown non-object passes through too
    await expect(
      request({
        endpoint,
        fetch: fetchImpl,
        limiter: () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- a limiter may throw anything
          throw 'busy';
        },
      }),
    ).rejects.toBe('busy');
  });

  test('time waiting at the limiter does not count against requestTimeout', async () => {
    const fetchImpl = (async () => ok()) as unknown as RequestFetch;
    const limiter = () => new Promise<void>((resolve) => setTimeout(resolve, 60));
    await expect(
      request({ endpoint, fetch: fetchImpl, limiter, requestTimeout: 30 }),
    ).resolves.toEqual({
      keysets: [],
    });
  });

  test('releases once on a failed attempt, and a throwing release is contained', async () => {
    const fetchImpl = (async () =>
      new Response('nope', { status: 404 })) as unknown as RequestFetch;
    const release = vi.fn(() => {
      throw new Error('release broke');
    });
    await expect(
      request({ endpoint, fetch: fetchImpl, limiter: () => release }),
    ).rejects.toBeInstanceOf(HttpResponseError);
    expect(release).toHaveBeenCalledTimes(1);
  });

  test('release gets the answer metadata, or undefined when there was no answer', async () => {
    const release = vi.fn();
    const onResponseMeta = vi.fn();
    const limited = (async () =>
      new Response('slow down', {
        status: 429,
        headers: { 'Retry-After': '2' },
      })) as unknown as RequestFetch;
    await expect(
      request({ endpoint, fetch: limited, limiter: () => release, onResponseMeta }),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(release).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint, status: 429, retryAfterMs: 2000 }),
    );
    expect(onResponseMeta).toHaveBeenCalledTimes(1);

    release.mockClear();
    const down = (async () => {
      throw new TypeError('socket hang up');
    }) as unknown as RequestFetch;
    await expect(
      request({ endpoint, fetch: down, limiter: () => release, idempotent: false }),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(release).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  test('an async onResponseMeta rejection is still contained', async () => {
    const warnSpy = vi.fn();
    setRequestLogger({ ...NULL_LOGGER, warn: warnSpy });
    try {
      await request({
        endpoint,
        fetch: async () => ok(),
        limiter: () => () => undefined,
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
        onResponseMeta: async () => {
          throw new Error('async boom');
        },
      });
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      setRequestLogger(NULL_LOGGER);
    }
    expect(warnSpy).toHaveBeenCalledExactlyOnceWith(
      'callback failed',
      expect.objectContaining({ op: 'request.onResponseMeta' }),
    );
  });

  test('a global limiter applies to every request, and a per-call limiter wins', async () => {
    const fetchImpl = (async () => ok()) as unknown as RequestFetch;
    const globalLimiter = vi.fn();
    const callLimiter = vi.fn();
    setGlobalRequestOptions({ limiter: globalLimiter });
    await request({ endpoint, fetch: fetchImpl });
    await request({ endpoint, fetch: fetchImpl, limiter: callLimiter });
    expect(globalLimiter).toHaveBeenCalledTimes(1);
    expect(callLimiter).toHaveBeenCalledTimes(1);
  });

  test('an already aborted request is neither limited nor sent', async () => {
    const fetchImpl = vi.fn(async () => ok()) as unknown as RequestFetch;
    const limiter = vi.fn();
    const ac = new AbortController();
    ac.abort();
    await expect(
      request({ endpoint, fetch: fetchImpl, limiter, signal: ac.signal }),
    ).rejects.toThrow('aborted');
    expect(limiter).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
