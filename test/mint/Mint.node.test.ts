import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { bech32 } from '@scure/base';
import { type Client, Server, WebSocket } from 'mock-socket';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  Mint,
  CallerAbortError,
  MintInfo,
  MeltQuoteState,
  WSConnection,
  injectWebSocketImpl,
  RateLimitError,
  Amount,
  CTSError,
  JSONInt,
  setGlobalRequestOptions,
} from '../../src';
import type {
  AuthProvider,
  Logger,
  MintCallOptions,
  MintQuoteBaseResponse,
  Proof,
  RequestFn,
  RequestLimiter,
} from '../../src';
import { NULL_LOGGER } from '../../src/logger';
import { setRequestLogger } from '../../src/transport/request';
import { MAX_KEYSET_LIST, MAX_MINT_INFO_LIST } from '../../src/utils/limits';
import { MINTINFORESP } from '../consts';

type ReqArgs = {
  endpoint: string;
  method?: string;
  requestBody?: unknown;
  headers?: Record<string, string>;
};

const mintUrl = 'https://localhost:3338';
const fakeWsUrl = 'wss://mint.example/cashu/v1/ws';

// Mint serializes the body before the transport; parse it back to assert on the wire form.
const sentBody = (body: unknown): unknown => JSONInt.parse(body as string);

const makeRequest = <T>(payload: T): RequestFn => {
  return (async (options: ReqArgs): Promise<T> => {
    void options;
    return payload;
  }) as RequestFn;
};

// Minimal wire-shaped fixtures: Mint checks response counts against the request.
const blankOutput = (amount = 1) => ({ amount: Amount.from(amount), id: '00', B_: '02blank' });
const blindSignature = (amount = 1) => ({ amount, C_: '02sig', id: '00' });

function createLogger(): Logger {
  return {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    log: vi.fn(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  injectWebSocketImpl(WebSocket);
});

describe('Mint normalization', () => {
  it('caches fetchMintInfo after the first request, and refetches on forceRefresh', async () => {
    const requestSpy = vi.fn(async () => ({
      name: 'mint',
      pubkey: '02abcd',
      version: 'test',
      contact: [],
      nuts: {
        '4': { disabled: false, methods: [] },
        '5': { disabled: false, methods: [] },
      },
    })) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const info1 = await mint.fetchMintInfo();
    const info2 = await mint.fetchMintInfo();

    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(info1).toBe(info2);

    const info3 = await mint.fetchMintInfo({ forceRefresh: true });
    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(info3).not.toBe(info1);
    expect(await mint.fetchMintInfo()).toBe(info3);
  });

  it('getInfo returns the response as received; MintInfo derives what it lacks', async () => {
    const wire = {
      name: 'mint',
      pubkey: '02abcd',
      version: 'test',
      contact: [],
      nuts: {
        '4': { disabled: false, methods: [{ method: 'bolt11', unit: 'sat' }] },
        '5': { disabled: false, methods: [] },
      },
    };
    const mint = new Mint(mintUrl, { customRequest: (async () => wire) as RequestFn });

    const raw = await mint.getInfo();
    expect(raw).toStrictEqual(wire);
    expect(raw.nuts['4'].methods[0].method_name).toBeUndefined();
    const [method] = (await mint.fetchMintInfo()).nuts['4'].methods;
    expect(method).toMatchObject({ method_name: 'Bolt11', min_amount: null, max_amount: null });
  });

  it('setMintInfo accepts raw info objects and seeds the cache', async () => {
    const mint = new Mint(mintUrl);

    mint.setMintInfo({
      name: 'mint',
      pubkey: '02abcd',
      version: 'test',
      contact: [],
      nuts: {
        '4': { disabled: false, methods: [] },
        '5': { disabled: false, methods: [] },
      },
    });

    const cached = await mint.fetchMintInfo();
    expect(cached).toBeInstanceOf(MintInfo);
    expect(cached.name).toBe('mint');
  });

  it('exposes the sanitized mintUrl', () => {
    const mint = new Mint('https://localhost:3338');
    expect(mint.mintUrl).toBe('https://localhost:3338');
  });

  it('keeps transport retry logs on the originating Mint logger', async () => {
    const victimLogger = createLogger();
    const otherLogger = createLogger();
    const failingFetch = vi.fn(async () => {
      throw new Error('transport detail');
    }) as typeof fetch;
    const victim = new Mint(mintUrl, {
      requestFetch: failingFetch,
      logger: victimLogger,
    });

    // Constructing an unrelated Mint afterwards must not redirect the victim's transport logs.
    new Mint('https://other.example', { logger: otherLogger });
    try {
      await expect(victim.getInfo()).rejects.toThrow();

      expect(otherLogger.info).not.toHaveBeenCalled();
      expect(victimLogger.info).toHaveBeenCalled();
    } finally {
      // The constructor above installed otherLogger process-wide; do not leak it into later tests.
      setRequestLogger(NULL_LOGGER);
    }
  });

  it('forwards a per-call signal to the request on both request paths', async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const customRequest = (async (args: { endpoint: string; signal?: AbortSignal }) => {
      seen.push(args.signal);
      if (args.endpoint.endsWith('/v1/info')) {
        return { name: 'mint', pubkey: '02abcd', version: 'test', contact: [], nuts: {} };
      }
      if (args.endpoint.endsWith('/v1/keysets')) return { keysets: [] };
      return { signatures: [] };
    }) as unknown as RequestFn;
    const mint = new Mint(mintUrl, { customRequest });
    const ac = new AbortController();

    await mint.getKeySets({ signal: ac.signal }); // raw request path
    await mint.swap({ inputs: [], outputs: [] }, { signal: ac.signal }); // requestWithAuth path
    await mint.getKeySets(); // no signal: nothing leaks between calls

    expect(seen).toEqual([ac.signal, ac.signal, undefined]);
  });

  it('passes through AmountLike min/max amounts from getInfo()', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        name: 'mint',
        pubkey: '02abcd',
        version: 'test',
        contact: [],
        nuts: {
          '4': {
            disabled: false,
            methods: [
              {
                method: 'bolt11',
                unit: 'sat',
                min_amount: 123n,
                max_amount: 456n,
              },
            ],
          },
          '5': {
            disabled: false,
            methods: [
              {
                method: 'bolt11',
                unit: 'sat',
                min_amount: 789n,
                max_amount: 999n,
              },
            ],
          },
          '19': { ttl: 120n, cached_endpoints: [] },
          '22': { bat_max_mint: 5n, protected_endpoints: [] },
        },
      } as any),
    });

    const info = await mint.getInfo();

    // min/max are AmountLike — wire bigint values pass through unchanged
    expect(info.nuts['4'].methods[0].min_amount).toBe(123n);
    expect(info.nuts['4'].methods[0].max_amount).toBe(456n);
    expect(info.nuts['5'].methods[0].min_amount).toBe(789n);
    expect(info.nuts['5'].methods[0].max_amount).toBe(999n);
    // metadata integers normalized by MintInfo construction
    const mintInfo = await mint.fetchMintInfo();
    expect(mintInfo.cache.nuts['19']?.ttl).toBe(120);
    expect(mintInfo.cache.nuts['22']?.bat_max_mint).toBe(5);
  });

  it('rejects out-of-range bigint info metadata in fetchMintInfo()', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        name: 'mint',
        pubkey: '02abcd',
        version: 'test',
        contact: [],
        nuts: {
          '4': { disabled: false, methods: [] },
          '5': { disabled: false, methods: [] },
          '19': { ttl: 9007199254740993n, cached_endpoints: [{ method: 'GET', path: '/v1/keys' }] },
        },
      } as any),
    });

    await expect(mint.fetchMintInfo()).rejects.toThrow('nuts.19.ttl');
  });

  it('normalizes bigint fields in getKeySets()', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        keysets: [
          {
            id: '00ks',
            unit: 'sat',
            active: true,
            input_fee_ppk: 250n,
            final_expiry: 1_754_296_607n,
          },
        ],
      } as any),
    });

    const response = await mint.getKeySets();

    expect(response.keysets[0].input_fee_ppk).toBe(250);
    expect(response.keysets[0].final_expiry).toBe(1_754_296_607);
  });

  it('rejects out-of-range bigint keyset metadata in getKeySets()', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        keysets: [
          {
            id: '00ks',
            unit: 'sat',
            active: true,
            input_fee_ppk: 9007199254740993n,
          },
        ],
      } as any),
    });

    await expect(mint.getKeySets()).rejects.toThrow('keyset.input_fee_ppk');
  });

  it('getKeys() refuses the v4 mintUrl argument', async () => {
    const mint = new Mint(mintUrl);
    const v4 = mint.getKeys as unknown as (...args: unknown[]) => Promise<unknown>;
    for (const args of [
      ['00ad268c4d1f5826', 'https://alt.example'],
      ['00ad268c4d1f5826', undefined, { signal: new AbortController().signal }],
    ]) {
      await expect(v4.apply(mint, args)).rejects.toThrow('getKeys no longer takes a mintUrl');
    }
  });

  it('getKeys() takes options second', async () => {
    const customRequest = vi.fn(async () => ({ keysets: [] })) as RequestFn;
    const mint = new Mint(mintUrl);
    await expect(mint.getKeys('00ad268c4d1f5826', { customRequest })).resolves.toEqual({
      keysets: [],
    });
    await expect(mint.getKeys(undefined, { customRequest })).resolves.toEqual({ keysets: [] });
    expect(customRequest).toHaveBeenCalledTimes(2);
  });

  it.each(['', null, 7])('getKeys() refuses the keyset id %j', async (id) => {
    const customRequest = vi.fn(async () => ({ keysets: [] })) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest });
    await expect(mint.getKeys(id as string)).rejects.toThrow(
      'getKeys: keysetId must be a non-empty string',
    );
    expect(customRequest).not.toHaveBeenCalled();
  });

  it('normalizes bigint fields in getKeys()', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        keysets: [
          {
            id: '00ks',
            unit: 'sat',
            input_fee_ppk: 250n,
            final_expiry: 1_754_296_607n,
            keys: { 1: '02abcd' },
          },
        ],
      } as any),
    });

    const response = await mint.getKeys();

    expect(response.keysets[0].input_fee_ppk).toBe(250);
    expect(response.keysets[0].final_expiry).toBe(1_754_296_607);
  });

  it('rejects out-of-range bigint key metadata in getKeys()', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        keysets: [
          {
            id: '00ks',
            unit: 'sat',
            input_fee_ppk: 9007199254740993n,
            keys: { 1: '02abcd' },
          },
        ],
      } as any),
    });

    await expect(mint.getKeys()).rejects.toThrow('keys.input_fee_ppk');
  });

  it('passes auth headers and NUT-19 retry policy through requestWithAuth', async () => {
    const requestSpy = vi.fn(
      async (options: ReqArgs & { ttl?: number; cached_endpoints?: unknown[] }) => {
        expect(options.endpoint).toBe(mintUrl + '/v1/swap');
        expect(options.method).toBe('POST');
        expect(options.headers?.['Blind-auth']).toBe('bat123');
        expect(options.headers?.['Clear-auth']).toBe('cat123');
        // MintInfo maps NUT-19 TTL seconds to request-layer milliseconds.
        expect(options.ttl).toBe(12_000);
        expect(options.cached_endpoints).toEqual([{ method: 'POST', path: '/v1/swap' }]);
        return { signatures: [{ amount: 1, C_: '02sig', id: '00' }] };
      },
    ) as RequestFn;
    const authProvider: AuthProvider = {
      getBlindAuthToken: vi.fn(async () => 'bat123'),
      getCAT: vi.fn(() => 'cat-fallback'),
      setCAT: vi.fn(),
      ensureCAT: vi.fn(async () => 'cat123'),
    };
    const mint = new Mint(mintUrl, { customRequest: requestSpy, authProvider });
    mint.setMintInfo({
      name: 'mint',
      pubkey: '02abcd',
      version: 'test',
      contact: [],
      nuts: {
        '4': { disabled: false, methods: [] },
        '5': { disabled: false, methods: [] },
        '19': { ttl: 12, cached_endpoints: [{ method: 'POST', path: '/v1/swap' }] },
        '21': {
          openid_discovery: 'https://auth.example/.well-known/openid-configuration',
          client_id: 'cashu-client',
          protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
        },
        '22': {
          bat_max_mint: 5,
          protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
        },
      },
    });

    const response = await mint.swap({ inputs: [], outputs: [blankOutput()] });

    expect(authProvider.ensureCAT).toHaveBeenCalled();
    expect(authProvider.getCAT).not.toHaveBeenCalled();
    expect(authProvider.getBlindAuthToken).toHaveBeenCalledWith({
      method: 'POST',
      path: '/v1/swap',
      body: '{"inputs":[],"outputs":[{"amount":1,"id":"00","B_":"02blank"}]}',
    });
    expect(response.signatures[0].amount.toBigInt()).toBe(1n);
  });

  it('falls back to getCAT when ensureCAT is unavailable', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.headers?.['Clear-auth']).toBe('cat-fallback');
      expect(options.headers?.['Blind-auth']).toBeUndefined();
      return { signatures: [{ amount: 1, C_: '02sig', id: '00' }] };
    }) as RequestFn;
    const authProvider: AuthProvider = {
      getBlindAuthToken: vi.fn(async () => 'unused'),
      getCAT: vi.fn(() => 'cat-fallback'),
      setCAT: vi.fn(),
    };
    const mint = new Mint(mintUrl, { customRequest: requestSpy, authProvider });
    mint.setMintInfo({
      name: 'mint',
      pubkey: '02abcd',
      version: 'test',
      contact: [],
      nuts: {
        '4': { disabled: false, methods: [] },
        '5': { disabled: false, methods: [] },
        '21': {
          openid_discovery: 'https://auth.example/.well-known/openid-configuration',
          client_id: 'cashu-client',
          protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
        },
      },
    });

    await mint.swap({ inputs: [], outputs: [blankOutput()] });

    expect(authProvider.getCAT).toHaveBeenCalled();
  });

  it('createMintQuoteBolt11 normalizes request and response amounts', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/mint/quote/bolt11');
      expect(options.method).toBe('POST');
      expect(sentBody(options.requestBody)).toMatchObject({
        amount: 21,
        unit: 'sat',
        description: 'mint me',
      });
      return {
        quote: 'q1',
        request: 'lnbc1...',
        unit: 'sat',
        state: 'UNPAID',
        expiry: null,
        amount: 21,
      };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.createMintQuoteBolt11({
      amount: '21',
      unit: 'sat',
      description: 'mint me',
    });

    expect(response.amount.toBigInt()).toBe(21n);
    expect(response.expiry).toBeNull();
  });

  it('createMintQuoteBolt12 coerces omitted amount to null and normalizes paid and issued amounts', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/mint/quote/bolt12');
      expect(options.method).toBe('POST');
      expect(sentBody(options.requestBody)).toEqual({
        unit: 'sat',
        pubkey: '02abcd',
        description: 'offer',
      });
      return {
        quote: 'q1',
        request: 'lno1...',
        unit: 'sat',
        expiry: 123,
        pubkey: '02abcd',
        amount_paid: 5,
        amount_issued: 4,
      };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.createMintQuoteBolt12({
      unit: 'sat',
      pubkey: '02abcd',
      description: 'offer',
    });

    expect(response.amount).toBeNull();
    expect(response.amount_paid.toBigInt()).toBe(5n);
    expect(response.amount_issued.toBigInt()).toBe(4n);
  });

  it('createMintQuoteBolt12 preserves explicit null amount (NUT-25 amountless)', async () => {
    // Per NUT-25 the amount is <int|null>; CDK emits explicit `null` for
    // amountless offers. The wallet type is `Amount | null`, so null passes
    // through unchanged (no Amount.from(null) coercion).
    const requestSpy = vi.fn(async () => ({
      quote: 'q1',
      request: 'lno1...',
      amount: null,
      unit: 'sat',
      expiry: 0,
      pubkey: '02abcd',
      amount_paid: 0,
      amount_issued: 0,
    })) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.createMintQuoteBolt12({ unit: 'sat', pubkey: '02abcd' });

    expect(response.amount).toBeNull();
    expect(response.amount_paid.toBigInt()).toBe(0n);
    expect(response.amount_issued.toBigInt()).toBe(0n);
  });

  it('mintBolt11 posts to the expected endpoint and normalizes signature amounts', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/mint/bolt11');
      expect(options.method).toBe('POST');
      return {
        signatures: [{ amount: 2, C_: '02sig', id: '00' }],
      };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.mintBolt11({ quote: 'q1', outputs: [blankOutput()] });

    expect(response.signatures[0].amount.toBigInt()).toBe(2n);
  });

  it.each([
    ['not an array', { amount: 3, C_: '02change', id: '00' }],
    [
      'oversized',
      Array.from({ length: MAX_MINT_INFO_LIST + 1 }, () => ({ amount: 1, C_: '02c', id: '00' })),
    ],
  ])('checkMeltQuoteBolt11 rejects a change list that is %s', async (_label, change) => {
    const requestSpy = vi.fn(async () => ({
      quote: 'q1',
      amount: 12,
      unit: 'sat',
      state: MeltQuoteState.PAID,
      expiry: 123,
      request: 'lnbc1...',
      fee_reserve: 1,
      change,
    })) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    await expect(mint.checkMeltQuoteBolt11('q1')).rejects.toThrow('Invalid response from mint');
  });

  it('checkMeltQuoteBolt11 normalizes amount, fee reserve, and change signatures', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/melt/quote/bolt11/q1');
      expect(options.method).toBe('GET');
      return {
        quote: 'q1',
        amount: 12,
        unit: 'sat',
        state: MeltQuoteState.PAID,
        expiry: 123,
        request: 'lnbc1...',
        fee_reserve: 1,
        change: [{ amount: 3, C_: '02change', id: '00' }],
      };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.checkMeltQuoteBolt11('q1');

    expect(response.amount.toBigInt()).toBe(12n);
    expect(response.fee_reserve.toBigInt()).toBe(1n);
    expect(response.change?.[0].amount.toBigInt()).toBe(3n);
  });

  it('supports custom quote methods with a normalize callback', async () => {
    const requestSpy = vi.fn(async () => ({
      quote: 'q1',
      request: 'acct:12345',
      unit: 'sat',
      amount_paid: 0,
      amount_issued: 0,
      expiry: 123,
      note: 'custom',
    })) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const mintQuote = await mint.createMintQuote(
      'custom-pay',
      { unit: 'sat' },
      {
        normalize: (raw) => ({ ...raw, tag: 'mint' }) as any,
      },
    );
    const meltQuote = await mint.checkMeltQuote('custom-pay', 'q1', {
      normalize: (raw) => ({ ...raw, tag: 'melt' }) as any,
      customRequest: (async () => ({
        quote: 'q1',
        request: 'acct:12345',
        amount: 1,
        unit: 'sat',
        state: MeltQuoteState.UNPAID,
        expiry: 123,
      })) as RequestFn,
    });

    expect(mintQuote).toMatchObject({ tag: 'mint', note: 'custom' });
    expect(meltQuote).toMatchObject({ tag: 'melt', quote: 'q1' });
  });

  it('checkMintQuoteBatchBolt11 posts to /v1/mint/quote/bolt11/check and normalizes amounts', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/mint/quote/bolt11/check');
      expect(options.method).toBe('POST');
      expect(sentBody(options.requestBody)).toEqual({ quotes: ['q1', 'q2'] });
      return [
        {
          quote: 'q1',
          request: 'lnbc100...',
          unit: 'sat',
          amount: 100,
          state: 'PAID',
          expiry: 123,
        },
        {
          quote: 'q2',
          request: 'lnbc50...',
          unit: 'sat',
          amount: 50,
          state: 'UNPAID',
          expiry: 456,
        },
      ];
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const quotes = await mint.checkMintQuoteBatchBolt11(['q1', 'q2']);

    expect(quotes).toHaveLength(2);
    expect(quotes[0].quote).toBe('q1');
    expect(quotes[0].amount).toBeInstanceOf(Amount);
    expect(quotes[0].amount.toBigInt()).toBe(100n);
    expect(quotes[1].amount.toBigInt()).toBe(50n);
  });

  it('checkMintQuoteBatchBolt12 posts to /v1/mint/quote/bolt12/check and normalizes amounts', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/mint/quote/bolt12/check');
      expect(options.method).toBe('POST');
      expect(sentBody(options.requestBody)).toEqual({ quotes: ['q1'] });
      return [
        {
          quote: 'q1',
          request: 'lno...',
          unit: 'sat',
          amount: null,
          amount_paid: 42,
          amount_issued: 0,
          state: 'PAID',
          expiry: 123,
          pubkey: '02abcd',
        },
      ];
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const quotes = await mint.checkMintQuoteBatchBolt12(['q1']);

    expect(quotes[0].amount).toBeNull();
    expect(quotes[0].amount_paid.toBigInt()).toBe(42n);
    expect(quotes[0].amount_issued.toBigInt()).toBe(0n);
  });

  it('checkMintQuoteBatch supports custom quote methods with a normalize callback', async () => {
    const requestSpy = vi.fn(async () => [
      {
        quote: 'q1',
        request: 'REF-1',
        unit: 'gbp',
        amount: 5000,
        amount_paid: 5000,
        amount_issued: 0,
        reference: 'ABC',
      },
    ]) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    type CustomQuote = MintQuoteBaseResponse & {
      amount: Amount;
      reference: string;
    };

    const quotes = await mint.checkMintQuoteBatch<CustomQuote>('custom-pay', ['q1'], {
      normalize: (raw) => ({
        ...(raw as CustomQuote),
        amount: Amount.from(raw.amount as number),
      }),
    });

    expect(quotes[0].reference).toBe('ABC');
    expect(quotes[0].amount.toBigInt()).toBe(5000n);
  });

  it('checkMintQuoteBatch rejects an object envelope response', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ quotes: [] }),
      logger,
    });

    await expect(mint.checkMintQuoteBatchBolt11(['q1'])).rejects.toThrow(
      'Invalid response from mint',
    );
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      expectedCount: 1,
      actualCount: undefined,
      op: 'checkMintQuoteBatch.bolt11',
    });
  });

  it('checkMintQuoteBatch rejects a null entry with a CTSError', async () => {
    const mint = new Mint(mintUrl, { customRequest: makeRequest([null]) });

    await expect(mint.checkMintQuoteBatchBolt11(['q1'])).rejects.toThrow(CTSError);
  });

  it('checkMintQuoteBatch accepts a top-level quote array response', async () => {
    const requestSpy = vi.fn(async () => [
      {
        quote: 'q1',
        request: 'lnbc100...',
        unit: 'sat',
        amount: 100,
        state: 'PAID',
        expiry: 123,
      },
    ]) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const quotes = await mint.checkMintQuoteBatchBolt11(['q1']);

    expect(quotes[0].quote).toBe('q1');
    expect(quotes[0].amount.toBigInt()).toBe(100n);
  });

  it('checkMintQuoteBatch rejects an empty quote list before requesting the mint', async () => {
    const requestSpy = vi.fn(async () => []) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    await expect(mint.checkMintQuoteBatchBolt11([])).rejects.toThrow(
      'checkMintQuoteBatch: no quote ids provided',
    );
    expect(requestSpy).not.toHaveBeenCalled();
  });

  it('checkMintQuoteBatch rejects duplicate quote IDs before requesting the mint', async () => {
    const requestSpy = vi.fn(async () => []) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    await expect(mint.checkMintQuoteBatchBolt11(['q1', 'q1'])).rejects.toThrow(
      'checkMintQuoteBatch: duplicate quote ids provided',
    );
    expect(requestSpy).not.toHaveBeenCalled();
  });

  it('checkMintQuoteBatch rejects response length mismatches', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest([
        {
          quote: 'q1',
          request: 'lnbc100...',
          unit: 'sat',
          amount: 100,
          state: 'PAID',
          expiry: 123,
        },
      ]),
    });

    await expect(mint.checkMintQuoteBatchBolt11(['q1', 'q2'])).rejects.toThrow(
      'Invalid response from mint',
    );
  });

  it('checkMintQuoteBatch rejects out-of-order quote responses', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest([
        {
          quote: 'q2',
          request: 'lnbc50...',
          unit: 'sat',
          amount: 50,
          state: 'PAID',
          expiry: 123,
        },
        {
          quote: 'q1',
          request: 'lnbc100...',
          unit: 'sat',
          amount: 100,
          state: 'PAID',
          expiry: 123,
        },
      ]),
    });

    await expect(mint.checkMintQuoteBatchBolt11(['q1', 'q2'])).rejects.toThrow(
      'Invalid response from mint',
    );
  });

  it('does not log quote ids from an out-of-order batch response', async () => {
    const logger = createLogger();
    const bearerQuote = 'unlocked-quote-id';
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest([
        {
          quote: 'q2',
          request: 'lnbc50...',
          unit: 'sat',
          amount: 50,
          state: 'PAID',
          expiry: 123,
        },
        {
          quote: bearerQuote,
          request: 'lnbc100...',
          unit: 'sat',
          amount: 100,
          state: 'PAID',
          expiry: 123,
        },
      ]),
      logger,
    });

    await expect(mint.checkMintQuoteBatchBolt11([bearerQuote, 'q2'])).rejects.toThrow();

    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(bearerQuote);
  });

  it('throws for invalid custom method strings', async () => {
    const mint = new Mint(mintUrl, { customRequest: makeRequest({}) });

    await expect(mint.createMintQuote('bad method', {})).rejects.toThrow(
      'Invalid mint quote method: bad method',
    );
    await expect(mint.checkMintQuote('bad method', 'q1')).rejects.toThrow(
      'Invalid mint quote method: bad method',
    );
    await expect(mint.checkMintQuoteBatch('bad method', ['q1'])).rejects.toThrow(
      'Invalid mint quote method: bad method',
    );
    await expect(mint.mint('bad method', { quote: 'q1', outputs: [] })).rejects.toThrow(
      'Invalid mint method: bad method',
    );
    await expect(mint.createMeltQuote('bad method', {})).rejects.toThrow(
      'Invalid melt quote method: bad method',
    );
    await expect(mint.checkMeltQuote('bad method', 'q1')).rejects.toThrow(
      'Invalid melt quote method: bad method',
    );
    await expect(mint.melt('bad method', { quote: 'q1', inputs: [] })).rejects.toThrow(
      'Invalid melt method: bad method',
    );
  });

  describe('mint quote accounting (NUT-04 amount_paid/amount_issued/updated_at)', () => {
    const baseBolt11 = {
      quote: 'q1',
      request: 'lnbc1...',
      unit: 'sat',
      amount: 21,
      expiry: 123,
    };

    it.each([
      ['UNPAID', 0n, 0n],
      ['PAID', 21n, 0n],
      ['ISSUED', 21n, 21n],
    ])('derives accounting from legacy bolt11 state %s', async (state, paid, issued) => {
      const mint = new Mint(mintUrl, { customRequest: makeRequest({ ...baseBolt11, state }) });

      const response = await mint.checkMintQuoteBolt11('q1');

      expect(response.amount_paid.toBigInt()).toBe(paid);
      expect(response.amount_issued.toBigInt()).toBe(issued);
      expect(response.updated_at).toBeNull();
      expect(response.state).toBe(state);
    });

    it.each([
      [21, 0, 'PAID'],
      [21, 10, 'PAID'],
      [21, 21, 'ISSUED'],
      [0, 0, 'UNPAID'],
    ])(
      'derives bolt11 state from accounting fields paid=%d issued=%d -> %s',
      async (paid, issued, state) => {
        const mint = new Mint(mintUrl, {
          customRequest: makeRequest({
            ...baseBolt11,
            amount_paid: paid,
            amount_issued: issued,
            updated_at: 1750000000,
          }),
        });

        const response = await mint.checkMintQuoteBolt11('q1');

        expect(response.state).toBe(state);
        expect(response.amount_paid.toBigInt()).toBe(BigInt(paid));
        expect(response.amount_issued.toBigInt()).toBe(BigInt(issued));
        expect(response.updated_at).toBe(1750000000);
      },
    );

    it('keeps the mint-provided state when both state and accounting fields are present', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          ...baseBolt11,
          state: 'PAID',
          amount_paid: 21,
          amount_issued: 0,
        }),
      });

      const response = await mint.checkMintQuoteBolt11('q1');

      expect(response.state).toBe('PAID');
    });

    it('normalizes updated_at on bolt12 responses and defaults it to null', async () => {
      const bolt12 = {
        quote: 'q1',
        request: 'lno1...',
        unit: 'sat',
        amount: null,
        expiry: 123,
        pubkey: '02abcd',
        amount_paid: 5,
        amount_issued: 4,
      };
      const withTimestamp = new Mint(mintUrl, {
        customRequest: makeRequest({ ...bolt12, updated_at: 1750000001 }),
      });
      const without = new Mint(mintUrl, { customRequest: makeRequest(bolt12) });

      expect((await withTimestamp.checkMintQuoteBolt12('q1')).updated_at).toBe(1750000001);
      expect((await without.checkMintQuoteBolt12('q1')).updated_at).toBeNull();
    });

    it('normalizes base accounting for custom methods and preserves unknown fields', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'q1',
          request: 'acct:12345',
          unit: 'usd',
          amount_paid: 100,
          amount_issued: 40,
          updated_at: 1750000002,
          processor_ref: 'px-77',
        }),
      });

      const response = await mint.checkMintQuote('paypal', 'q1');

      expect(response.amount_paid.toBigInt()).toBe(100n);
      expect(response.amount_issued.toBigInt()).toBe(40n);
      expect(response.updated_at).toBe(1750000002);
      expect((response as Record<string, unknown>).processor_ref).toBe('px-77');
    });

    it('throws when accounting fields are missing and underivable', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ quote: 'q1', request: 'acct:12345', unit: 'usd' }),
        logger,
      });

      await expect(mint.checkMintQuote('paypal', 'q1')).rejects.toThrow(
        'Invalid response from mint',
      );
      expect(logger.error).toHaveBeenCalled();
    });

    it('throws when a mint quote response lacks base fields', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ quote: 'q1', amount_paid: 1, amount_issued: 0 }),
      });

      await expect(mint.checkMintQuote('paypal', 'q1')).rejects.toThrow(
        'Invalid response from mint',
      );
    });

    it('throws when a mint quote pubkey is not a string', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'q1',
          request: 'acct:12345',
          unit: 'usd',
          amount_paid: 1,
          amount_issued: 0,
          pubkey: 1,
        }),
      });

      await expect(mint.checkMintQuote('paypal', 'q1')).rejects.toThrow(
        'Invalid response from mint',
      );
    });
  });

  describe('method field on quote responses', () => {
    const mintQuote = {
      quote: 'q1',
      request: 'lnbc1...',
      unit: 'sat',
      state: 'UNPAID',
      expiry: 123,
      amount: 21,
    };
    const meltQuote = {
      quote: 'm1',
      request: 'lnbc1...',
      amount: 9,
      unit: 'sat',
      state: 'UNPAID',
      expiry: 123,
      fee_reserve: 1,
    };

    it('injects method from the endpoint when the mint omits it', async () => {
      const mint = new Mint(mintUrl, { customRequest: makeRequest(mintQuote) });

      expect((await mint.checkMintQuoteBolt11('q1')).method).toBe('bolt11');
    });

    it('injects method on custom quotes and passes a matching method through', async () => {
      const custom = {
        quote: 'q1',
        request: 'acct:12345',
        unit: 'usd',
        amount_paid: 0,
        amount_issued: 0,
      };
      const omitted = new Mint(mintUrl, { customRequest: makeRequest(custom) });
      const matching = new Mint(mintUrl, {
        customRequest: makeRequest({ ...custom, method: 'paypal' }),
      });

      expect((await omitted.checkMintQuote('paypal', 'q1')).method).toBe('paypal');
      expect((await matching.checkMintQuote('paypal', 'q1')).method).toBe('paypal');
    });

    it('injects method on melt quotes when the mint omits it', async () => {
      const mint = new Mint(mintUrl, { customRequest: makeRequest(meltQuote) });

      expect((await mint.checkMeltQuoteBolt11('m1')).method).toBe('bolt11');
    });

    it('throws when the reported method disagrees with the endpoint', async () => {
      const logger = createLogger();
      const wrongMint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...mintQuote, method: 'bolt12' }),
        logger,
      });
      const wrongMelt = new Mint(mintUrl, {
        customRequest: makeRequest({ ...meltQuote, method: 'bolt12' }),
        logger,
      });

      await expect(wrongMint.checkMintQuoteBolt11('q1')).rejects.toThrow(
        'Invalid response from mint',
      );
      await expect(wrongMelt.checkMeltQuoteBolt11('m1')).rejects.toThrow(
        'Invalid response from mint',
      );
      expect(logger.error).toHaveBeenCalledTimes(2);
    });

    it('does not log the quote id when the reported method disagrees with the endpoint', async () => {
      const logger = createLogger();
      const bearerQuote = 'unlocked-quote-id';
      const wrongMint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...mintQuote, quote: bearerQuote, method: 'bolt12' }),
        logger,
      });

      await expect(wrongMint.checkMintQuoteBolt11(bearerQuote)).rejects.toThrow(
        'Invalid response from mint',
      );

      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(bearerQuote);
    });
  });

  describe('custom payment method base normalization (NUT-04/05 common formats)', () => {
    it('normalizes expiry on custom mint quotes and defaults it to null', async () => {
      const base = {
        quote: 'q1',
        request: 'acct:12345',
        unit: 'usd',
        amount_paid: 0,
        amount_issued: 0,
      };
      const withExpiry = new Mint(mintUrl, {
        customRequest: makeRequest({ ...base, expiry: 456 }),
      });
      const without = new Mint(mintUrl, { customRequest: makeRequest(base) });

      expect((await withExpiry.checkMintQuote('paypal', 'q1')).expiry).toBe(456);
      expect((await without.checkMintQuote('paypal', 'q1')).expiry).toBeNull();
    });

    it('normalizes melt base fields for custom methods and preserves unknown fields', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'm1',
          request: 'acct:12345',
          amount: 9,
          unit: 'usd',
          state: 'UNPAID',
          expiry: 123,
          fee_reserve: 2,
          processor_ref: 'px-77',
        }),
      });

      const response = await mint.checkMeltQuote('paypal', 'm1');

      expect(response.request).toBe('acct:12345');
      expect(response.fee_reserve?.toBigInt()).toBe(2n);
      expect((response as Record<string, unknown>).processor_ref).toBe('px-77');
    });

    it('leaves fee_reserve undefined for custom melt quotes when not provided', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'm1',
          request: 'acct:12345',
          amount: 9,
          unit: 'usd',
          state: 'UNPAID',
          expiry: 123,
        }),
      });

      const response = await mint.checkMeltQuote('paypal', 'm1');

      expect(response.fee_reserve).toBeUndefined();
    });

    it('throws when a custom melt quote lacks the payment request', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'm1',
          amount: 9,
          unit: 'usd',
          state: 'UNPAID',
          expiry: 123,
        }),
        logger,
      });

      await expect(mint.checkMeltQuote('paypal', 'm1')).rejects.toThrow(
        'Invalid response from mint',
      );
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('mint payloads (NUT-03/05 inputs)', () => {
    const makeProof = (): Proof => ({
      id: '00keyset',
      amount: Amount.from(1),
      secret: 'proof-secret',
      C: '02signature',
      witness: '{"signatures":["ff"]}',
      dleq: { e: 'dleq-challenge', s: 'dleq-response', r: 'blinding-factor' },
      p2pk_e: 'ephemeral-key',
      spend_info: { k: 'leaf-key', tree: { root: 'r' } } as unknown as Proof['spend_info'],
    });

    const captureInputs = (
      sink: { inputs?: Array<Record<string, unknown>> },
      response: unknown,
    ): RequestFn =>
      (async (options: ReqArgs) => {
        sink.inputs = (
          sentBody(options.requestBody) as { inputs: Array<Record<string, unknown>> }
        ).inputs;
        return response;
      }) as RequestFn;

    it('sends swap inputs without dleq and leaves the caller proofs alone', async () => {
      const sink: { inputs?: Array<Record<string, unknown>> } = {};
      const mint = new Mint(mintUrl, {
        customRequest: captureInputs(sink, { signatures: [] }),
      });
      const proof = makeProof();

      await mint.swap({ inputs: [proof], outputs: [] });

      expect(sink.inputs?.[0]).not.toHaveProperty('dleq');
      expect(sink.inputs?.[0]).not.toHaveProperty('p2pk_e');
      expect(sink.inputs?.[0]).not.toHaveProperty('spend_info');
      expect(sink.inputs?.[0]).toMatchObject({
        id: '00keyset',
        secret: 'proof-secret',
        C: '02signature',
        witness: '{"signatures":["ff"]}',
      });
      expect(sink.inputs?.[0].amount).toBeDefined();
      expect(proof.dleq).toBeDefined();
      expect(proof.p2pk_e).toBeDefined();
      expect(proof.spend_info).toBeDefined();
    });

    it('sends melt inputs without dleq and leaves the caller proofs alone', async () => {
      const sink: { inputs?: Array<Record<string, unknown>> } = {};
      const mint = new Mint(mintUrl, {
        customRequest: captureInputs(sink, {
          quote: 'q1',
          amount: 1,
          unit: 'sat',
          state: MeltQuoteState.PAID,
          expiry: 123,
          request: 'lnbc1...',
          fee_reserve: 0,
        }),
      });
      const proof = makeProof();

      await mint.meltBolt11({ quote: 'q1', inputs: [proof], outputs: [] });

      expect(sink.inputs?.[0]).not.toHaveProperty('dleq');
      expect(sink.inputs?.[0]).not.toHaveProperty('p2pk_e');
      expect(sink.inputs?.[0]).not.toHaveProperty('spend_info');
      expect(sink.inputs?.[0]).toMatchObject({
        id: '00keyset',
        secret: 'proof-secret',
        C: '02signature',
        witness: '{"signatures":["ff"]}',
      });
      expect(proof.dleq).toBeDefined();
      expect(proof.p2pk_e).toBeDefined();
      expect(proof.spend_info).toBeDefined();
    });

    it('throws when swap inputs are not an array', async () => {
      const mint = new Mint(mintUrl, { customRequest: makeRequest({ signatures: [] }) });

      await expect(
        mint.swap({ outputs: [] } as unknown as Parameters<Mint['swap']>[0]),
      ).rejects.toThrow('swap: inputs must be an array of proofs');
      await expect(mint.swap(undefined as unknown as Parameters<Mint['swap']>[0])).rejects.toThrow(
        'swap: inputs must be an array of proofs',
      );
    });

    it('throws when melt inputs are not an array', async () => {
      const mint = new Mint(mintUrl, { customRequest: makeRequest({ quote: 'q1' }) });

      await expect(
        mint.melt('bolt11', { quote: 'q1' } as unknown as Parameters<Mint['melt']>[1]),
      ).rejects.toThrow('melt: inputs must be an array of proofs');
      await expect(
        mint.melt('bolt11', undefined as unknown as Parameters<Mint['melt']>[1]),
      ).rejects.toThrow('melt: inputs must be an array of proofs');
    });
  });

  describe('melt responses (bolt11 payment preimage)', () => {
    const preimage = 'ab'.repeat(32);
    const paymentHash = bytesToHex(sha256(hexToBytes(preimage)));
    // Timestamp, one tagged field (p = payment hash, 52 words), and an unchecked signature.
    const invoiceFor = (hashHex: string) =>
      bech32.encode(
        'lnbc',
        [...new Array<number>(7).fill(0), 1, 1, 20, ...bech32.toWords(hexToBytes(hashHex))].concat(
          new Array<number>(104).fill(0),
        ),
        false,
      );
    const paidResponse = (request: string, payment_preimage: string | null) => ({
      quote: 'my-quote',
      amount: 12,
      unit: 'sat',
      state: MeltQuoteState.PAID,
      expiry: 123,
      request,
      fee_reserve: 1,
      payment_preimage,
    });
    const mintFor = (payload: unknown) => {
      const logger = createLogger();
      return { logger, mint: new Mint(mintUrl, { customRequest: makeRequest(payload), logger }) };
    };

    it('keeps a preimage that hashes to the invoice payment hash', async () => {
      const { mint, logger } = mintFor(paidResponse(invoiceFor(paymentHash), preimage));
      const res = await mint.checkMeltQuoteBolt11('my-quote');
      expect(res.payment_preimage).toBe(preimage);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('nulls a preimage that does not match the invoice and warns', async () => {
      const other = '00'.repeat(31) + '01';
      const { mint, logger } = mintFor(
        paidResponse(invoiceFor(bytesToHex(sha256(hexToBytes(other)))), preimage),
      );
      const res = await mint.checkMeltQuoteBolt11('my-quote');
      expect(res.payment_preimage).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        'Mint returned a payment_preimage that does not match the invoice',
        { op: 'bolt11 melt quote' },
      );
    });

    it('leaves the preimage alone when the invoice cannot be parsed', async () => {
      const { mint, logger } = mintFor(paidResponse('lnbc1notaninvoice', preimage));
      const res = await mint.checkMeltQuoteBolt11('my-quote');
      expect(res.payment_preimage).toBe(preimage);
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        'Melt quote request is not a parseable BOLT11 invoice',
        expect.objectContaining({ op: 'bolt11 melt quote' }),
      );
    });

    it.each([[true], [12345], [{ a: 'b' }], [['ab']]])(
      'nulls a non-string preimage (%j) and warns',
      async (junk) => {
        const { mint, logger } = mintFor({
          ...paidResponse(invoiceFor(paymentHash), null),
          payment_preimage: junk,
        });
        const res = await mint.checkMeltQuoteBolt11('my-quote');
        expect(res.payment_preimage).toBeNull();
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith(
          'Mint returned a payment_preimage that is not a string',
          { op: 'bolt11 melt quote' },
        );
      },
    );

    const guaranteeing = (unit: string) => ({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        5: {
          disabled: false,
          methods: [
            {
              method: 'bolt11',
              unit,
              min_amount: null,
              max_amount: null,
              options: { preimage_guaranteed: true },
            },
          ],
        },
      },
    });

    it('warns when a mint that guarantees the preimage returns none on a PAID quote', async () => {
      const { mint, logger } = mintFor(paidResponse(invoiceFor(paymentHash), null));
      mint.setMintInfo(guaranteeing('sat'));
      const res = await mint.checkMeltQuoteBolt11('my-quote');
      expect(res.payment_preimage).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        'Mint advertises preimage_guaranteed but returned no payment_preimage',
        { op: 'bolt11 melt quote' },
      );
    });

    it('stays quiet about a missing preimage when the guarantee is for another unit', async () => {
      const { mint, logger } = mintFor(paidResponse(invoiceFor(paymentHash), null));
      mint.setMintInfo(guaranteeing('usd'));
      await mint.checkMeltQuoteBolt11('my-quote');
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('warns once, for the mismatch, when a guaranteeing mint sends a wrong preimage', async () => {
      const other = bytesToHex(sha256(hexToBytes('00'.repeat(31) + '01')));
      const { mint, logger } = mintFor(paidResponse(invoiceFor(other), preimage));
      mint.setMintInfo(guaranteeing('sat'));
      const res = await mint.checkMeltQuoteBolt11('my-quote');
      expect(res.payment_preimage).toBeNull();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        'Mint returned a payment_preimage that does not match the invoice',
        { op: 'bolt11 melt quote' },
      );
    });

    it('warns once, for the type, when a guaranteeing mint sends a non-string preimage', async () => {
      const { mint, logger } = mintFor({
        ...paidResponse(invoiceFor(paymentHash), null),
        payment_preimage: true,
      });
      mint.setMintInfo(guaranteeing('sat'));
      const res = await mint.checkMeltQuoteBolt11('my-quote');
      expect(res.payment_preimage).toBeNull();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        'Mint returned a payment_preimage that is not a string',
        { op: 'bolt11 melt quote' },
      );
    });

    it('stays quiet when the guaranteed preimage is present', async () => {
      const { mint, logger } = mintFor(paidResponse(invoiceFor(paymentHash), preimage));
      mint.setMintInfo(guaranteeing('sat'));
      await mint.checkMeltQuoteBolt11('my-quote');
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('does not check bolt12 quotes, whose request is an offer', async () => {
      const { mint, logger } = mintFor({
        ...paidResponse('lno1offer', preimage),
        request: 'lno1offer',
      });
      const res = await mint.checkMeltQuoteBolt12('my-quote');
      expect(res.payment_preimage).toBe(preimage);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('leaves the preimage alone when an execution response omits the request', async () => {
      const { mint } = mintFor({ ...paidResponse('', preimage), request: undefined });
      const res = await mint.meltBolt11({ quote: 'my-quote', inputs: [], outputs: [] });
      expect(res.payment_preimage).toBe(preimage);
    });
  });

  describe('melt responses (NUT-05 quote binding)', () => {
    const meltResponse = (quote: string) => ({
      quote,
      amount: 12,
      unit: 'sat',
      state: MeltQuoteState.UNPAID,
      expiry: 123,
      request: 'lnbc1...',
      fee_reserve: 1,
      payment_preimage: null,
    });

    it('throws when a checked melt quote reports a different quote id', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest(meltResponse('019a2b3c-other-quote-id-9f8e')),
        logger,
      });

      await expect(mint.checkMeltQuoteBolt11('abcd1234-5678-90ab-cdef-1234')).rejects.toThrow(
        /different quote/,
      );
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'checkMeltQuote.bolt11',
        expected: 'abcd...1234',
        received: '019a...9f8e',
      });
    });

    it('throws when a checked mint quote reports a different quote id', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: '019a2b3c-other-quote-id-9f8e',
          request: 'lnbc1...',
          amount: 12,
          unit: 'sat',
          state: 'PAID',
          expiry: 123,
        }),
        logger,
      });

      await expect(mint.checkMintQuoteBolt11('abcd1234-5678-90ab-cdef-1234')).rejects.toThrow(
        /different quote/,
      );
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'checkMintQuote.bolt11',
        expected: 'abcd...1234',
        received: '019a...9f8e',
      });
    });

    it('keeps the requested quote id when a melt reports a different one', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest(meltResponse('other-quote')),
        logger,
      });

      const response = await mint.meltBolt11({ quote: 'my-quote', inputs: [], outputs: [] });

      expect(response.quote).toBe('my-quote');
      expect(logger.warn).toHaveBeenCalledWith('Melt response reports a different quote id', {
        op: 'melt.bolt11',
        expected: '(hidden)',
        received: '(hidden)',
      });
    });

    it('logs quote ids masked when a melt reports a different one', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest(meltResponse('019a2b3c-other-quote-id-9f8e')),
        logger,
      });

      await mint.meltBolt11({ quote: 'abcd1234-5678-90ab-cdef-1234', inputs: [], outputs: [] });

      expect(logger.warn).toHaveBeenCalledWith('Melt response reports a different quote id', {
        op: 'melt.bolt11',
        expected: 'abcd...1234',
        received: '019a...9f8e',
      });
    });

    it('keeps the melt response when a normalize hook drops the quote id', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest(meltResponse('my-quote')),
        logger,
      });

      const response = await mint.melt(
        'bolt11',
        { quote: 'my-quote', inputs: [], outputs: [] },
        { normalize: (raw) => ({ ...raw, quote: undefined }) as any },
      );

      expect(response.quote).toBe('my-quote');
      expect(logger.warn).toHaveBeenCalledWith('Melt response reports a different quote id', {
        op: 'melt.bolt11',
        expected: '(hidden)',
        received: '(hidden)',
      });
    });

    it('returns the request and fee reserve a melt response does carry', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest(meltResponse('q1')),
        logger,
      });

      const response = await mint.meltBolt11({ quote: 'q1', inputs: [], outputs: [] });

      expect(response.request).toBe('lnbc1...');
      expect(response.fee_reserve.toBigInt()).toBe(1n);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('accepts a melt response that omits the request and fee reserve', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'q1',
          amount: 1,
          unit: 'sat',
          method: 'bolt11',
          state: MeltQuoteState.PENDING,
          expiry: 123,
        }),
      });

      const response = await mint.meltBolt11({ quote: 'q1', inputs: [], outputs: [] });

      expect(response.state).toBe(MeltQuoteState.PENDING);
      expect(response.amount.toBigInt()).toBe(1n);
      expect(response).not.toHaveProperty('request');
      expect(response).not.toHaveProperty('fee_reserve');
    });

    it('drops an empty request from a melt response', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'q1',
          amount: 1,
          unit: 'sat',
          state: MeltQuoteState.PENDING,
          expiry: 123,
          request: '',
          fee_reserve: 0,
        }),
      });

      const response = await mint.meltBolt11({ quote: 'q1', inputs: [], outputs: [] });

      expect(response).not.toHaveProperty('request');
      expect(response.fee_reserve.toBigInt()).toBe(0n);
    });

    it('drops a null request and fee reserve from a melt response', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'q1',
          amount: 1,
          unit: 'sat',
          state: MeltQuoteState.PENDING,
          expiry: 123,
          request: null,
          fee_reserve: null,
        }),
      });

      const response = await mint.meltBolt11({ quote: 'q1', inputs: [], outputs: [] });

      expect(response).not.toHaveProperty('request');
      expect(response).not.toHaveProperty('fee_reserve');
    });

    it('throws when a melt response carries a non-string request', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'q1',
          amount: 1,
          unit: 'sat',
          state: MeltQuoteState.PENDING,
          expiry: 123,
          request: 42,
          fee_reserve: 1,
        }),
        logger,
      });

      await expect(mint.meltBolt11({ quote: 'q1', inputs: [], outputs: [] })).rejects.toThrow(
        'Invalid response from mint',
      );
      expect(logger.error).toHaveBeenCalled();
    });

    it('still requires the fee reserve when a bolt melt quote is checked', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'q1',
          amount: 1,
          unit: 'sat',
          state: MeltQuoteState.PENDING,
          expiry: 123,
          request: 'lnbc1...',
        }),
      });

      await expect(mint.checkMeltQuoteBolt11('q1')).rejects.toThrow('Invalid response from mint');
    });

    it('still requires the request when a melt quote is checked', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          quote: 'q1',
          amount: 1,
          unit: 'sat',
          state: MeltQuoteState.PENDING,
          expiry: 123,
        }),
      });

      await expect(mint.checkMeltQuoteBolt11('q1')).rejects.toThrow('Invalid response from mint');
    });
  });

  describe('createMeltQuoteBolt11 invoice binding', () => {
    const quoteResponse = (request: string) => ({
      quote: 'q1',
      amount: 12,
      unit: 'sat',
      state: MeltQuoteState.UNPAID,
      expiry: 123,
      request,
      fee_reserve: 1,
      payment_preimage: null,
    });

    it('throws when the quote names a different invoice', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest(quoteResponse('lnbc10n1other')),
      });

      await expect(
        mint.createMeltQuoteBolt11({ request: 'lnbc10n1mine', unit: 'sat' }),
      ).rejects.toThrow('Melt quote is for a different payment request');
    });

    it('accepts a quote that echoes the invoice in a different case', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest(quoteResponse('LNBC10N1MINE')),
      });

      const response = await mint.createMeltQuoteBolt11({ request: 'lnbc10n1mine', unit: 'sat' });

      expect(response.quote).toBe('q1');
    });

    it('rejects a quote that is not an object', async () => {
      const mint = new Mint(mintUrl, { customRequest: makeRequest(null) });

      await expect(
        mint.createMeltQuoteBolt11({ request: 'lnbc10n1mine', unit: 'sat' }),
      ).rejects.toThrow('Invalid response from mint');
    });

    it('rejects a quote that echoes no invoice', async () => {
      const mint = new Mint(mintUrl, { customRequest: makeRequest(quoteResponse('')) });

      // NUT-05 puts `request` on the quote response; only an execution response may omit it.
      await expect(
        mint.createMeltQuoteBolt11({ request: 'lnbc10n1mine', unit: 'sat' }),
      ).rejects.toThrow(/Invalid response from mint/i);
    });
  });

  describe('bolt11 melt quote for an amountless invoice', () => {
    const amountless = 'lnbc1pfake';
    const quoteRequest = () =>
      vi.fn(async () => ({
        quote: 'q1',
        amount: 5,
        unit: 'sat',
        state: MeltQuoteState.UNPAID,
        expiry: 123,
        request: amountless,
        fee_reserve: 1,
        payment_preimage: null,
      })) as RequestFn;

    it('throws before sending when no amount is given', async () => {
      const requestSpy = quoteRequest();
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      await expect(
        mint.createMeltQuoteBolt11({ request: amountless, unit: 'sat' }),
      ).rejects.toThrow('Amountless bolt11 invoice needs an amount');
      await expect(
        mint.createMeltQuote('bolt11', { request: amountless, unit: 'sat', options: {} }),
      ).rejects.toThrow('Amountless bolt11 invoice needs an amount');
      expect(requestSpy).not.toHaveBeenCalled();
    });

    it('sends the quote request with an amountless amount', async () => {
      const requestSpy = quoteRequest();
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      await mint.createMeltQuoteBolt11({
        request: amountless,
        unit: 'sat',
        options: { amountless: { amount_msat: 5000 } },
      });
      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it('sends the quote request with a multi-path amount', async () => {
      const requestSpy = quoteRequest();
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      await mint.createMeltQuoteBolt11({
        request: amountless,
        unit: 'sat',
        options: { mpp: { amount: 5000 } },
      });
      expect(requestSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('throws on invalid swap responses', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ not_signatures: true }),
      logger,
    });

    await expect(mint.swap({ inputs: [], outputs: [] })).rejects.toThrow(
      'Invalid response from mint',
    );
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      type: 'object',
      op: 'swap',
    });
  });

  it.each<[string, (mint: Mint) => Promise<unknown>]>([
    ['swap', (m) => m.swap({ inputs: [], outputs: [] })],
    ['mint', (m) => m.mintBolt11({ quote: 'q1', outputs: [] })],
    [
      'mintBatch',
      (m) =>
        m.mintBatch('bolt11', {
          quotes: ['q1'],
          quote_amounts: [Amount.from(1)] as any,
          outputs: [],
        }),
    ],
    ['check', (m) => m.check({ Ys: [] })],
    ['getKeys', (m) => m.getKeys()],
    ['getKeySets', (m) => m.getKeySets()],
    ['restore', (m) => m.restore({ outputs: [] })],
  ])('keeps a malformed %s response body out of the log', async (_op, call) => {
    const canary = 'CANARY-quote-or-secret';
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ quote: canary, proofs: [{ secret: canary }] }),
      logger,
    });

    await expect(call(mint)).rejects.toThrow('Invalid response from mint');
    expect(logger.error).toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(canary);
  });

  it('checkMintQuoteBatch throws on invalid response (not an array)', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ not_quotes: true }),
      logger,
    });

    await expect(mint.checkMintQuoteBatch('bolt11', ['q1'])).rejects.toThrow(
      'Invalid response from mint',
    );
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      expectedCount: 1,
      actualCount: undefined,
      op: 'checkMintQuoteBatch.bolt11',
    });
  });

  it('throws on invalid restore responses', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ outputs: [] }),
      logger,
    });

    await expect(mint.restore({ outputs: [] })).rejects.toThrow('Invalid response from mint');
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      type: 'object',
      op: 'restore',
    });
  });

  it('throws on invalid check responses', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ invalid: true }),
      logger,
    });

    await expect(mint.check({ Ys: [] })).rejects.toThrow('Invalid response from mint');
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      type: 'object',
      op: 'check',
    });
  });

  it('sanitizes base64 keyset ids in getKeys', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(`${mintUrl}/v1/keys/ab_c-d`);
      return { keysets: [] };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.getKeys('ab/c+d');

    expect(response).toEqual({ keysets: [] });
    expect(requestSpy).toHaveBeenCalledTimes(1);
  });

  it('throws on invalid getKeySets responses', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ invalid: true }),
      logger,
    });

    await expect(mint.getKeySets()).rejects.toThrow('Invalid response from mint');
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      type: 'object',
      op: 'getKeySets',
    });
  });

  it('normalizes melt quote request options for amountless and mpp values', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(sentBody(options.requestBody)).toMatchObject({
        request: 'ln-offer',
        unit: 'sat',
        options: {
          amountless: { amount_msat: 5000 },
        },
      });
      return {
        quote: 'q1',
        amount: 21,
        unit: 'sat',
        state: MeltQuoteState.UNPAID,
        expiry: 123,
        request: 'ln-offer',
        fee_reserve: 1,
      };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.createMeltQuoteBolt12({
      request: 'ln-offer',
      unit: 'sat',
      options: {
        amountless: { amount_msat: '5000' },
      },
    });

    expect(response.amount.toBigInt()).toBe(21n);
    expect(response.fee_reserve.toBigInt()).toBe(1n);
  });

  it('throws on invalid melt base responses', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        quote: 'q1',
        amount: 1,
        unit: 'sat',
        state: 'BROKEN',
        expiry: 123,
      }),
      logger,
    });

    await expect(mint.checkMeltQuoteBolt12('q1')).rejects.toThrow('Invalid response from mint');
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      op: 'bolt12 melt quote',
    });
  });

  it('throws on invalid bolt melt fields', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        quote: 'q1',
        amount: 1,
        unit: 'sat',
        state: MeltQuoteState.UNPAID,
        expiry: 123,
        fee_reserve: 1,
      }),
      logger,
    });

    await expect(mint.checkMeltQuoteBolt12('q1')).rejects.toThrow('Invalid response from mint');
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      op: 'bolt12 melt quote',
    });
  });

  describe('normalizeMeltOnchainFields', () => {
    const baseOnchainQuote = {
      quote: 'q1',
      amount: 10,
      unit: 'sat',
      state: MeltQuoteState.UNPAID,
      expiry: 123,
      request: 'bc1qrecipient',
      selected_fee_index: null,
      outpoint: null,
    };

    it('normalizes a valid onchain melt quote response', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          ...baseOnchainQuote,
          fee_options: [
            { fee_index: 0, fee_reserve: 5, estimated_blocks: 1 },
            { fee_index: 1, fee_reserve: 2, estimated_blocks: 6 },
          ],
        }),
      });

      const response = await mint.checkMeltQuoteOnchain('q1');

      expect(response.fee_options[0].fee_index).toBe(0);
      expect(response.fee_options[0].fee_reserve.toBigInt()).toBe(5n);
      expect(response.fee_options[0].estimated_blocks).toBe(1);
      expect(response.fee_options[1].fee_index).toBe(1);
      expect(response.fee_options[1].fee_reserve.toBigInt()).toBe(2n);
      expect(response.fee_options[1].estimated_blocks).toBe(6);
      expect(response.selected_fee_index).toBeNull();
      expect(response.outpoint).toBeNull();
    });

    it('accepts a string outpoint and a numeric selected_fee_index', async () => {
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          ...baseOnchainQuote,
          state: MeltQuoteState.PAID,
          fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
          selected_fee_index: 0,
          outpoint: 'txid:0',
        }),
      });

      const response = await mint.checkMeltQuoteOnchain('q1');
      expect(response.selected_fee_index).toBe(0);
      expect(response.outpoint).toBe('txid:0');
    });

    it('treats absent selected_fee_index and outpoint as null', async () => {
      // CDK omits nullable fields when they have no value; we accept that as null.
      const { selected_fee_index: _s, outpoint: _o, ...withoutNullables } = baseOnchainQuote;
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          ...withoutNullables,
          fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
        }),
      });
      const response = await mint.checkMeltQuoteOnchain('q1');
      expect(response.selected_fee_index).toBeNull();
      expect(response.outpoint).toBeNull();
    });

    it('throws when fee_options is not an array', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...baseOnchainQuote, fee_options: 'nope' }),
        logger,
      });

      await expect(mint.checkMeltQuoteOnchain('q1')).rejects.toThrow('Invalid response from mint');
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'onchain melt quote',
      });
    });

    it('throws when fee_options is empty', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...baseOnchainQuote, fee_options: [] }),
        logger,
      });

      await expect(mint.checkMeltQuoteOnchain('q1')).rejects.toThrow('Invalid response from mint');
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'onchain melt quote',
      });
    });

    it.each([
      ['missing', { fee_reserve: 2, estimated_blocks: 6 }],
      ['a non-integer', { fee_index: 1.5, fee_reserve: 2, estimated_blocks: 6 }],
      [
        'an unsafe integer',
        { fee_index: Number.MAX_SAFE_INTEGER + 1, fee_reserve: 2, estimated_blocks: 6 },
      ],
      ['a string', { fee_index: '0', fee_reserve: 2, estimated_blocks: 6 }],
    ])('throws when a fee_options entry has %s fee_index', async (_label, badOption) => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...baseOnchainQuote, fee_options: [badOption] }),
        logger,
      });

      await expect(mint.checkMeltQuoteOnchain('q1')).rejects.toThrow('Invalid response from mint');
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'onchain melt quote',
      });
    });

    it('throws when request is not a string', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          ...baseOnchainQuote,
          request: 42,
          fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
        }),
        logger,
      });

      await expect(mint.checkMeltQuoteOnchain('q1')).rejects.toThrow('Invalid response from mint');
      // The request-string check lives in the shared base-field normalizer, not the onchain one.
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'onchain melt quote',
      });
    });

    it('throws when selected_fee_index is non-null and not a safe integer', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          ...baseOnchainQuote,
          fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
          selected_fee_index: 1.5,
        }),
        logger,
      });

      await expect(mint.checkMeltQuoteOnchain('q1')).rejects.toThrow('Invalid response from mint');
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'onchain melt quote',
      });
    });

    it('throws when outpoint is non-null and not a string', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({
          ...baseOnchainQuote,
          fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
          outpoint: 12345,
        }),
        logger,
      });

      await expect(mint.checkMeltQuoteOnchain('q1')).rejects.toThrow('Invalid response from mint');
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'onchain melt quote',
      });
    });
  });

  it('mintOnchain posts to /v1/mint/onchain', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/mint/onchain');
      expect(options.method).toBe('POST');
      return { signatures: [{ amount: 4, C_: '02sig', id: '00' }] };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.mintOnchain({ quote: 'q1', outputs: [blankOutput()] });

    expect(response.signatures).toHaveLength(1);
    expect(response.signatures[0].amount.toBigInt()).toBe(4n);
  });

  it('meltOnchain accepts an execution response without fee_options', async () => {
    const requestSpy = vi.fn(async () => ({
      quote: 'q1',
      amount: 10,
      unit: 'sat',
      state: MeltQuoteState.PENDING,
      expiry: 123,
    })) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.meltOnchain({ quote: 'q1', inputs: [], outputs: [] });

    expect(response.quote).toBe('q1');
    expect(response.state).toBe(MeltQuoteState.PENDING);
    expect(response.fee_options).toBeUndefined();
    expect(response.selected_fee_index).toBeNull();
    expect(response.outpoint).toBeNull();
  });

  it('meltOnchain posts to /v1/melt/onchain and normalizes onchain fields', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/melt/onchain');
      expect(options.method).toBe('POST');
      return {
        quote: 'q1',
        amount: 10,
        unit: 'sat',
        state: MeltQuoteState.PAID,
        expiry: 123,
        request: 'bc1qrecipient',
        fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
        selected_fee_index: 0,
        outpoint: 'txid:0',
      };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.meltOnchain({ quote: 'q1', inputs: [], outputs: [] });

    expect(response.amount.toBigInt()).toBe(10n);
    expect(response.fee_options[0].fee_reserve.toBigInt()).toBe(2n);
    expect(response.selected_fee_index).toBe(0);
    expect(response.outpoint).toBe('txid:0');
  });

  it('mintBatchBolt11 posts to /v1/mint/bolt11/batch and normalizes signature amounts', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/mint/bolt11/batch');
      expect(options.method).toBe('POST');
      return {
        signatures: [
          { amount: 1, C_: '02sig1', id: '00' },
          { amount: 2, C_: '02sig2', id: '00' },
        ],
      };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.mintBatchBolt11({
      quotes: ['q1', 'q2'],
      quote_amounts: [Amount.from(1), Amount.from(2)],
      outputs: [blankOutput(1), blankOutput(2)],
    });

    expect(response.signatures).toHaveLength(2);
    expect(response.signatures[0].amount.toBigInt()).toBe(1n);
    expect(response.signatures[1].amount.toBigInt()).toBe(2n);
  });

  it('mintBatchBolt12 posts to /v1/mint/bolt12/batch and normalizes signature amounts', async () => {
    const requestSpy = vi.fn(async (options: ReqArgs) => {
      expect(options.endpoint).toBe(mintUrl + '/v1/mint/bolt12/batch');
      expect(options.method).toBe('POST');
      return {
        signatures: [{ amount: 4, C_: '02sig', id: '00' }],
      };
    }) as RequestFn;
    const mint = new Mint(mintUrl, { customRequest: requestSpy });

    const response = await mint.mintBatchBolt12({
      quotes: ['q1'],
      quote_amounts: [Amount.from(4)],
      outputs: [blankOutput(4)],
    });

    expect(response.signatures).toHaveLength(1);
    expect(response.signatures[0].amount.toBigInt()).toBe(4n);
  });

  it('mintBatch throws on invalid method string', async () => {
    const mint = new Mint(mintUrl, { customRequest: makeRequest({}) });

    await expect(
      mint.mintBatch('bad method', { quotes: [], quote_amounts: [], outputs: [] }),
    ).rejects.toThrow('Invalid mint method: bad method');
  });

  it('mintBatch throws on invalid response (missing signatures array)', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ not_signatures: true }),
      logger,
    });

    await expect(
      mint.mintBatch('bolt11', {
        quotes: ['q1'],
        quote_amounts: [Amount.from(1)] as any,
        outputs: [],
      }),
    ).rejects.toThrow('Invalid response from mint');
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      type: 'object',
      op: 'mintBatch.bolt11',
    });
  });

  it('mintBatch throws on invalid response (signatures is not an array)', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ signatures: {} }),
      logger,
    });

    await expect(
      mint.mintBatch('bolt11', {
        quotes: ['q1'],
        quote_amounts: [Amount.from(1)] as any,
        outputs: [],
      }),
    ).rejects.toThrow('Invalid response from mint');
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      type: 'object',
      op: 'mintBatch.bolt11',
    });
  });

  it('throws on invalid minted signatures responses', async () => {
    const logger = createLogger();
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ signatures: {} }),
      logger,
    });

    await expect(mint.mintBolt12({ quote: 'q1', outputs: [] })).rejects.toThrow(
      'Invalid response from mint',
    );
    expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
      type: 'object',
      op: 'mint.bolt12',
    });
  });

  it('connectWebSocket builds the expected URL and disconnectWebSocket closes the connection', async () => {
    injectWebSocketImpl(WebSocket);
    const server = new Server(fakeWsUrl, { mock: false });
    const mint = new Mint('https://mint.example/cashu');
    let serverSocket!: Client;

    try {
      await new Promise<void>((res) => {
        server.on('connection', (socket) => {
          serverSocket = socket;
          res();
        });
        void mint.connectWebSocket();
      });

      expect(mint.webSocketConnection?.url.toString()).toBe(fakeWsUrl);

      await new Promise<void>((res) => {
        mint.webSocketConnection?.onClose(() => res());
        mint.disconnectWebSocket();
      });

      expect(serverSocket.readyState).not.toBe(WebSocket.OPEN);
    } finally {
      server.close();
    }
  });

  it('connectWebSocket appends /v1/ws when mintUrl has no path suffix', async () => {
    injectWebSocketImpl(WebSocket);
    const wsUrl = 'ws://mint.example/v1/ws';
    const server = new Server(wsUrl, { mock: false });
    const mint = new Mint('http://mint.example');

    try {
      await new Promise<void>((res) => {
        server.on('connection', () => res());
        void mint.connectWebSocket();
      });
      expect(mint.webSocketConnection?.url.toString()).toBe(wsUrl);
    } finally {
      mint.disconnectWebSocket();
      server.close();
    }
  });

  it('connectWebSocket resets the connection when ensureConnection fails', async () => {
    injectWebSocketImpl(WebSocket);
    const ensureSpy = vi
      .spyOn(WSConnection.prototype, 'ensureConnection')
      .mockRejectedValue(new Error('boom'));
    const logger = createLogger();
    const mint = new Mint('https://mint.example/cashu', { logger });

    await expect(mint.connectWebSocket()).rejects.toThrow('Failed to connect to WebSocket...');
    expect(ensureSpy).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith('Failed to connect to WebSocket...', {
      e: expect.any(Error),
    });
    expect(mint.webSocketConnection).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// msw-based tests for lastResponseMetadata
// ---------------------------------------------------------------------------
const mswMintUrl = 'https://meta-test-mint.localhost:4444';
const mswServer = setupServer();

beforeAll(() => {
  mswServer.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  mswServer.resetHandlers();
});

afterAll(() => {
  mswServer.close();
});

describe('Mint.lastResponseMetadata', () => {
  it('is undefined before any request', () => {
    const mint = new Mint(mswMintUrl);
    expect(mint.lastResponseMetadata).toBeUndefined();
  });

  it('is populated after a successful request — status 200', async () => {
    mswServer.use(
      http.get(mswMintUrl + '/v1/info', () => {
        return HttpResponse.json(MINTINFORESP);
      }),
    );
    const mint = new Mint(mswMintUrl);
    await mint.getInfo();

    expect(mint.lastResponseMetadata).toBeDefined();
    expect(mint.lastResponseMetadata!.status).toBe(200);
  });

  it('updates to reflect the most recent response after multiple requests', async () => {
    mswServer.use(
      http.get(mswMintUrl + '/v1/info', () => {
        return HttpResponse.json(MINTINFORESP);
      }),
      http.get(mswMintUrl + '/v1/keys', () => {
        return HttpResponse.json(
          { keysets: [] },
          { headers: { RateLimit: 'limit=100, remaining=50, reset=30' } },
        );
      }),
    );
    const mint = new Mint(mswMintUrl);

    await mint.getInfo();
    expect(mint.lastResponseMetadata!.rateLimit).toBeUndefined();

    await mint.getKeys();
    expect(mint.lastResponseMetadata!.rateLimit).toBe('limit=100, remaining=50, reset=30');
  });

  it('rateLimit is populated when the RateLimit header is present', async () => {
    mswServer.use(
      http.get(mswMintUrl + '/v1/info', () => {
        return HttpResponse.json(MINTINFORESP, {
          headers: {
            RateLimit: 'limit=200, remaining=199, reset=60',
            'RateLimit-Policy': '200;w=60',
          },
        });
      }),
    );
    const mint = new Mint(mswMintUrl);
    await mint.getInfo();

    expect(mint.lastResponseMetadata).toBeDefined();
    expect(mint.lastResponseMetadata!.rateLimit).toBe('limit=200, remaining=199, reset=60');
    expect(mint.lastResponseMetadata!.rateLimitPolicy).toBe('200;w=60');
  });

  it('after a 429, lastResponseMetadata has status 429 and retryAfterMs even though RateLimitError was thrown', async () => {
    mswServer.use(
      http.get(mswMintUrl + '/v1/keys', () => {
        return new HttpResponse(JSON.stringify({ error: 'Too Many Requests' }), {
          status: 429,
          headers: { 'Retry-After': '30' },
        });
      }),
    );
    const mint = new Mint(mswMintUrl);

    await expect(mint.getKeys()).rejects.toThrow(RateLimitError);
    expect(mint.lastResponseMetadata).toBeDefined();
    expect(mint.lastResponseMetadata!.status).toBe(429);
    expect(mint.lastResponseMetadata!.retryAfterMs).toBe(30_000);
  });

  it('two separate Mint instances have independent lastResponseMetadata', async () => {
    const mintUrl2 = 'https://meta-test-mint2.localhost:5555';
    mswServer.use(
      http.get(mswMintUrl + '/v1/info', () => {
        return HttpResponse.json(MINTINFORESP, {
          headers: { RateLimit: 'limit=100, remaining=99, reset=60' },
        });
      }),
      http.get(mintUrl2 + '/v1/info', () => {
        return HttpResponse.json(MINTINFORESP, {
          headers: { RateLimit: 'limit=50, remaining=10, reset=30' },
        });
      }),
    );

    const mint1 = new Mint(mswMintUrl);
    const mint2 = new Mint(mintUrl2);

    await mint1.getInfo();
    await mint2.getInfo();

    expect(mint1.lastResponseMetadata!.rateLimit).toBe('limit=100, remaining=99, reset=60');
    expect(mint2.lastResponseMetadata!.rateLimit).toBe('limit=50, remaining=10, reset=30');
  });
});

describe('Mint response shape and cardinality', () => {
  // A response element the transport hands back may be any JSON value; a Proxy makes it observable
  // whether it is copied before the shape is checked.
  const watchedArray = (seen: { enumerated: boolean }) =>
    new Proxy([] as unknown[], {
      ownKeys(target) {
        seen.enumerated = true;
        return Reflect.ownKeys(target);
      },
    });

  it('rejects a mint quote response that is not a record', async () => {
    const seen = { enumerated: false };
    const mint = new Mint(mintUrl, { customRequest: makeRequest(watchedArray(seen)) });

    await expect(mint.checkMintQuote('bolt11', 'q1')).rejects.toThrow('Invalid response from mint');
    expect(seen.enumerated).toBe(false);
  });

  it('rejects a scalar mint quote response', async () => {
    const mint = new Mint(mintUrl, { customRequest: makeRequest('x'.repeat(64)) });

    await expect(mint.checkMintQuote('bolt11', 'q1')).rejects.toThrow('Invalid response from mint');
  });

  it('rejects a melt quote response that is not a record', async () => {
    const seen = { enumerated: false };
    const mint = new Mint(mintUrl, { customRequest: makeRequest(watchedArray(seen)) });

    await expect(mint.checkMeltQuote('bolt11', 'q1')).rejects.toThrow('Invalid response from mint');
    expect(seen.enumerated).toBe(false);
  });

  it('rejects a signature entry that is not a record', async () => {
    const seen = { enumerated: false };
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ signatures: [watchedArray(seen)] }),
    });

    await expect(mint.mintBolt11({ quote: 'q1', outputs: [blankOutput(1)] })).rejects.toThrow(
      'Invalid response from mint',
    );
    expect(seen.enumerated).toBe(false);
  });

  it('rejects a restored output entry that is not a record', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ outputs: ['not-an-output'], signatures: [blindSignature(1)] }),
    });

    await expect(mint.restore({ outputs: [blankOutput(1)] })).rejects.toThrow(
      'Invalid response from mint',
    );
  });

  it('rejects a keyset entry that is not a record in getKeys', async () => {
    const seen = { enumerated: false };
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ keysets: [watchedArray(seen)] }),
    });

    await expect(mint.getKeys()).rejects.toThrow('Invalid response from mint');
    expect(seen.enumerated).toBe(false);
  });

  it('rejects a keyset entry that is not a record in getKeySets', async () => {
    const mint = new Mint(mintUrl, { customRequest: makeRequest({ keysets: ['00'] }) });

    await expect(mint.getKeySets()).rejects.toThrow('Invalid response from mint');
  });

  it.each([
    ['getKeys', (mint: Mint) => mint.getKeys()],
    ['getKeySets', (mint: Mint) => mint.getKeySets()],
  ])('rejects an oversized keyset list in %s', async (_label, call) => {
    const keysets = Array.from({ length: MAX_KEYSET_LIST + 1 }, () => ({
      id: '00',
      unit: 'sat',
      active: true,
    }));
    const mint = new Mint(mintUrl, { customRequest: makeRequest({ keysets }) });

    await expect(call(mint)).rejects.toThrow('Invalid response from mint');
  });

  it('accepts a keyset list far larger than the mint info list cap', async () => {
    const keysets = Array.from({ length: MAX_MINT_INFO_LIST + 1 }, (_, i) => ({
      id: `00${i}`,
      unit: 'sat',
      active: false,
    }));
    const mint = new Mint(mintUrl, { customRequest: makeRequest({ keysets }) });

    const response = await mint.getKeySets();

    expect(response.keysets).toHaveLength(MAX_MINT_INFO_LIST + 1);
  });

  it('rejects an oversized onchain fee option list', async () => {
    const fee_options = Array.from({ length: MAX_MINT_INFO_LIST + 1 }, (_, i) => ({
      fee_index: i,
      fee_reserve: 2,
      estimated_blocks: 6,
    }));
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        quote: 'q1',
        amount: 10,
        unit: 'sat',
        state: MeltQuoteState.UNPAID,
        expiry: 123,
        request: 'bc1qrecipient',
        fee_options,
      }),
    });

    await expect(mint.checkMeltQuoteOnchain('q1')).rejects.toThrow('Invalid response from mint');
  });

  it('rejects more swap signatures than outputs and points at recovery', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ signatures: [blindSignature(1), blindSignature(2)] }),
    });

    await expect(mint.swap({ inputs: [], outputs: [blankOutput(1)] })).rejects.toThrow(
      /Invalid response from mint: 2 signatures, expected 1\..*NUT-09/,
    );
  });

  it('rejects more mint signatures than outputs', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ signatures: [blindSignature(1), blindSignature(2)] }),
    });

    await expect(mint.mintBolt11({ quote: 'q1', outputs: [blankOutput(1)] })).rejects.toThrow(
      'Invalid response from mint',
    );
  });

  it('rejects more batch mint signatures than outputs', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ signatures: [blindSignature(1), blindSignature(2)] }),
    });

    await expect(
      mint.mintBatchBolt11({
        quotes: ['q1'],
        quote_amounts: [Amount.from(1)],
        outputs: [blankOutput(1)],
      }),
    ).rejects.toThrow('Invalid response from mint');
  });

  it('returns restored outputs paired with their signatures', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ outputs: [blankOutput(1)], signatures: [blindSignature(1)] }),
    });

    const response = await mint.restore({ outputs: [blankOutput(1), blankOutput(2)] });

    expect(response.outputs).toHaveLength(1);
    expect(response.signatures[0].amount.toBigInt()).toBe(1n);
  });

  it('returns restored outputs with B_ in lowercase', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        outputs: [{ ...blankOutput(1), B_: '02ABCDEF' }],
        signatures: [blindSignature(1)],
      }),
    });

    const response = await mint.restore({ outputs: [blankOutput(1)] });

    expect(response.outputs[0].B_).toBe('02abcdef');
  });

  it('leaves a restored B_ that is not a string for pairing to miss', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        outputs: [{ ...blankOutput(1), B_: 7 }],
        signatures: [blindSignature(1)],
      }),
    });

    const response = await mint.restore({ outputs: [blankOutput(1)] });

    expect(response.outputs[0].B_).toBe(7);
  });

  it('rejects a restore response whose outputs and signatures do not pair up', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ outputs: [blankOutput(1)], signatures: [] }),
    });

    await expect(mint.restore({ outputs: [blankOutput(1)] })).rejects.toThrow(
      'Invalid response from mint',
    );
  });

  it('rejects a restore response with more entries than were requested', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({
        outputs: [blankOutput(1), blankOutput(2)],
        signatures: [blindSignature(1), blindSignature(2)],
      }),
    });

    await expect(mint.restore({ outputs: [blankOutput(1)] })).rejects.toThrow(
      'Invalid response from mint',
    );
  });

  it('rejects a proof state entry that is not a record', async () => {
    const mint = new Mint(mintUrl, { customRequest: makeRequest({ states: ['UNSPENT'] }) });

    await expect(mint.check({ Ys: ['02y'] })).rejects.toThrow('Invalid response from mint');
  });

  it.each([
    ['a state outside NUT-07', { Y: '02y', state: 'BURNED' }],
    ['a state that is not a string', { Y: '02y', state: 1 }],
    ['a missing state', { Y: '02y' }],
    ['a Y that is not a string', { Y: ['02y'], state: 'UNSPENT' }],
  ])('rejects a proof state entry with %s', async (_, entry) => {
    const mint = new Mint(mintUrl, { customRequest: makeRequest({ states: [entry] }) });

    await expect(mint.check({ Ys: ['02y'] })).rejects.toThrow('Invalid response from mint');
  });

  it.each(['UNSPENT', 'PENDING', 'SPENT'])('accepts the %s proof state', async (state) => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ states: [{ Y: '02y', state }] }),
    });

    const response = await mint.check({ Ys: ['02y'] });

    expect(response.states[0].state).toBe(state);
  });

  it('rejects more proof states than identifiers checked', async () => {
    const mint = new Mint(mintUrl, {
      customRequest: makeRequest({ states: [{ Y: '02y', state: 'UNSPENT' }] }),
    });

    await expect(mint.check({ Ys: [] })).rejects.toThrow('Invalid response from mint');
  });

  it('accepts fewer proof states than identifiers checked', async () => {
    const mint = new Mint(mintUrl, { customRequest: makeRequest({ states: [] }) });

    const response = await mint.check({ Ys: ['02y'] });

    expect(response.states).toHaveLength(0);
  });
});

describe('Mint per-call cancellation through the default transport', () => {
  it.each(['raw', 'authenticated'] as const)(
    '%s path rejects before fetch and in flight without retrying',
    async (path) => {
      for (const preAborted of [true, false]) {
        const ac = new AbortController();
        const requestFetch = vi.fn<typeof fetch>(async (_input, init) => {
          ac.abort();
          init?.signal?.throwIfAborted();
          throw new Error('fetch should have been aborted');
        });
        const mint = new Mint(mintUrl, { requestFetch });
        if (preAborted) ac.abort();
        const pending =
          path === 'raw'
            ? mint.getKeySets({ signal: ac.signal })
            : mint.swap({ inputs: [], outputs: [] }, { signal: ac.signal });
        await expect(pending).rejects.toBeInstanceOf(CallerAbortError);
        expect(requestFetch).toHaveBeenCalledTimes(preAborted ? 0 : 1);
      }
    },
  );
});

describe('Mint limiter option', () => {
  const keysets = () => Response.json({ keysets: [] });

  it('runs the limiter before each request and releases it after', async () => {
    const events: string[] = [];
    const limiter = vi.fn<RequestLimiter>(() => {
      events.push('take');
      return () => events.push('release');
    });
    const requestFetch = vi.fn<typeof fetch>(async () => {
      events.push('fetch');
      return keysets();
    });
    const mint = new Mint(mintUrl, { requestFetch, limiter });

    await mint.getKeySets();

    expect(events).toEqual(['take', 'fetch', 'release']);
    expect(limiter).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'localhost:3338',
        endpoint: `${mintUrl}/v1/keysets`,
        method: 'GET',
      }),
    );
  });

  it('passes an error the limiter throws to the caller unchanged', async () => {
    const refusal = new Error('busy');
    const requestFetch = vi.fn<typeof fetch>(async () => keysets());
    const mint = new Mint(mintUrl, {
      requestFetch,
      limiter: () => {
        throw refusal;
      },
    });

    await expect(mint.getKeySets()).rejects.toBe(refusal);
    expect(requestFetch).not.toHaveBeenCalled();
  });

  it('is used in place of a global limiter', async () => {
    const global = vi.fn<RequestLimiter>();
    const limiter = vi.fn<RequestLimiter>();
    setGlobalRequestOptions({ limiter: global });
    try {
      const mint = new Mint(mintUrl, { requestFetch: async () => keysets(), limiter });
      await mint.getKeySets();
      expect(limiter).toHaveBeenCalledTimes(1);
      expect(global).not.toHaveBeenCalled();
    } finally {
      setGlobalRequestOptions({});
    }
  });

  it('leaves the global options in force when given alone', async () => {
    const limiter = vi.fn<RequestLimiter>();
    const fetchSpy = vi.fn<typeof fetch>(async () => keysets());
    setGlobalRequestOptions({ fetch: fetchSpy });
    try {
      await new Mint(mintUrl, { limiter }).getKeySets();
      expect(limiter).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      setGlobalRequestOptions({});
    }
  });
});

describe('NUT-19 cached endpoint entries', () => {
  it('a cached endpoint with a non-string path does not break requests', async () => {
    mswServer.use(
      http.post(mswMintUrl + '/v1/swap', () =>
        HttpResponse.json({ signatures: [{ amount: 1, C_: '02sig', id: '00' }] }),
      ),
    );
    const mint = new Mint(mswMintUrl);
    mint.setMintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        // A path that cannot become a string threw from the request matcher on every call.
        '19': {
          ttl: 60,
          cached_endpoints: [
            { method: 'POST', path: { toString: null, valueOf: null } },
            { method: 'POST', path: '/v1/swap' },
          ],
        },
      },
    });

    const response = await mint.swap({ inputs: [], outputs: [blankOutput()] });
    expect(response.signatures).toHaveLength(1);
  });
});

describe('Mint call options', () => {
  it('refuses a bare customRequest function, the v4 positional form', async () => {
    const mint = new Mint(mintUrl);
    const v4 = (async () => ({ signatures: [] })) as unknown as MintCallOptions;
    await expect(mint.swap({ inputs: [], outputs: [] }, v4)).rejects.toThrow(
      /options must be an object/,
    );
    await expect(mint.getInfo(v4)).rejects.toThrow(/options must be an object/);
  });
});
