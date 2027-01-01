import { WebSocket } from 'mock-socket';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import {
  Amount,
  JSONInt,
  MeltQuoteState,
  Mint,
  WSConnection,
  type Logger,
  type AuthProvider,
  type MintQuoteOnchainRequest,
  type RequestFn,
} from '../../src';
import { NULL_LOGGER } from '../../src/logger';
import { injectMockWebSocket } from '../_mock-websocket';

type ReqArgs = {
  endpoint: string;
  method?: string;
  requestBody?: unknown;
  headers?: Record<string, string>;
  ttl?: number;
  cached_endpoints?: unknown;
};

const mintUrl = 'https://localhost:3338';

// Mint serializes the body before the transport; parse it back to assert on the wire form.
const sentBody = (body: unknown): unknown => JSONInt.parse(body as string);

const makeRequest = <T>(payload: T): RequestFn => {
  return (async (options: ReqArgs): Promise<T> => {
    void options;
    return payload;
  }) as RequestFn;
};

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

const baseInfo = {
  name: 'mint',
  pubkey: '02abcd',
  version: 'test',
  contact: [],
};

const meltBaseResp = {
  quote: 'q1',
  request: 'pay-me',
  amount: 2,
  unit: 'sat',
  state: MeltQuoteState.UNPAID,
  expiry: 3,
};

const meltBoltResp = { ...meltBaseResp, request: 'lnbc10n1...', fee_reserve: 1 };

const meltOnchainResp = {
  ...meltBaseResp,
  request: 'bc1qrecipient',
  fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
  selected_fee_index: null,
  outpoint: null,
};

const mintQuoteBolt11Resp = {
  quote: 'q1',
  request: 'lnbc1...',
  unit: 'sat',
  state: 'UNPAID',
  amount: 1,
  expiry: 1,
};

const mintQuoteBolt12Resp = {
  quote: 'q1',
  request: 'lno1...',
  unit: 'sat',
  state: 'UNPAID',
  amount: null,
  expiry: 1,
  amount_paid: 0,
  amount_issued: 0,
  pubkey: '02abcd',
};

const mintQuoteOnchainResp = {
  quote: 'q1',
  request: 'bc1qdeposit',
  unit: 'sat',
  state: 'UNPAID',
  expiry: 1,
  pubkey: '02abcd',
  amount_paid: 0,
  amount_issued: 0,
};

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  injectMockWebSocket(WebSocket);
});

describe('Mint mutation coverage', () => {
  describe('generic quote methods without options', () => {
    it('createMintQuote works without an options argument', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        expect(options.endpoint).toBe(mintUrl + '/v1/mint/quote/custom-pay');
        expect(options.method).toBe('POST');
        expect(sentBody(options.requestBody)).toEqual({ unit: 'sat' });
        return { quote: 'q1', request: 'pay-req', unit: 'sat', state: 'UNPAID', expiry: 1 };
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      const res = await mint.createMintQuote('custom-pay', { unit: 'sat' });

      expect(res.quote).toBe('q1');
      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it('checkMintQuote works without an options argument and issues a GET', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        expect(options.endpoint).toBe(mintUrl + '/v1/mint/quote/custom-pay/q1');
        expect(options.method).toBe('GET');
        return { quote: 'q1', request: 'pay-req', unit: 'sat', state: 'UNPAID', expiry: 1 };
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      const res = await mint.checkMintQuote('custom-pay', 'q1');

      expect(res.quote).toBe('q1');
      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it('createMeltQuote works without an options argument', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        expect(options.endpoint).toBe(mintUrl + '/v1/melt/quote/custom-pay');
        expect(options.method).toBe('POST');
        return meltBaseResp;
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      const res = await mint.createMeltQuote('custom-pay', { unit: 'sat', request: 'pay-me' });

      expect(res.quote).toBe('q1');
      expect(res.amount.toBigInt()).toBe(2n);
    });

    it('checkMeltQuote works without an options argument and issues a GET', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        expect(options.endpoint).toBe(mintUrl + '/v1/melt/quote/custom-pay/q1');
        expect(options.method).toBe('GET');
        return meltBaseResp;
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      const res = await mint.checkMeltQuote('custom-pay', 'q1');

      expect(res.quote).toBe('q1');
      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects non-string methods at runtime', async () => {
      const mint = new Mint(mintUrl, { customRequest: makeRequest({}) });

      await expect(mint.createMintQuote(123 as any, {})).rejects.toThrow(
        'Invalid mint quote method: 123',
      );
    });
  });

  describe('wrapper methods forward their customRequest argument', () => {
    it.each([
      {
        name: 'createMintQuoteBolt11',
        response: mintQuoteBolt11Resp,
        invoke: (m: Mint, cr: RequestFn) =>
          m.createMintQuoteBolt11({ amount: 1, unit: 'sat' }, { customRequest: cr }),
      },
      {
        name: 'createMintQuoteOnchain',
        response: mintQuoteOnchainResp,
        invoke: (m: Mint, cr: RequestFn) =>
          m.createMintQuoteOnchain({ unit: 'sat', pubkey: '02abcd' }, { customRequest: cr }),
      },
      {
        name: 'checkMintQuoteBolt11',
        response: mintQuoteBolt11Resp,
        invoke: (m: Mint, cr: RequestFn) => m.checkMintQuoteBolt11('q1', { customRequest: cr }),
      },
      {
        name: 'checkMintQuoteBolt12',
        response: mintQuoteBolt12Resp,
        invoke: (m: Mint, cr: RequestFn) => m.checkMintQuoteBolt12('q1', { customRequest: cr }),
      },
      {
        name: 'checkMintQuoteOnchain',
        response: mintQuoteOnchainResp,
        invoke: (m: Mint, cr: RequestFn) => m.checkMintQuoteOnchain('q1', { customRequest: cr }),
      },
      {
        name: 'mintBolt11',
        response: { signatures: [] },
        invoke: (m: Mint, cr: RequestFn) =>
          m.mintBolt11({ quote: 'q1', outputs: [] }, { customRequest: cr }),
      },
      {
        name: 'mintBolt12',
        response: { signatures: [] },
        invoke: (m: Mint, cr: RequestFn) =>
          m.mintBolt12({ quote: 'q1', outputs: [] }, { customRequest: cr }),
      },
      {
        name: 'mintOnchain',
        response: { signatures: [] },
        invoke: (m: Mint, cr: RequestFn) =>
          m.mintOnchain({ quote: 'q1', outputs: [] }, { customRequest: cr }),
      },
      {
        name: 'mintBatchBolt11',
        response: { signatures: [] },
        invoke: (m: Mint, cr: RequestFn) =>
          m.mintBatchBolt11(
            { quotes: ['q1'], quote_amounts: [Amount.from(1)], outputs: [] },
            { customRequest: cr },
          ),
      },
      {
        name: 'mintBatchBolt12',
        response: { signatures: [] },
        invoke: (m: Mint, cr: RequestFn) =>
          m.mintBatchBolt12(
            { quotes: ['q1'], quote_amounts: [Amount.from(1)], outputs: [] },
            { customRequest: cr },
          ),
      },
      {
        name: 'createMeltQuoteBolt11',
        response: meltBoltResp,
        invoke: (m: Mint, cr: RequestFn) =>
          m.createMeltQuoteBolt11({ request: 'lnbc10n1...', unit: 'sat' }, { customRequest: cr }),
      },
      {
        name: 'createMeltQuoteBolt12',
        response: { ...meltBoltResp, request: 'lno1...' },
        invoke: (m: Mint, cr: RequestFn) =>
          m.createMeltQuoteBolt12({ request: 'lno1...', unit: 'sat' }, { customRequest: cr }),
      },
      {
        name: 'createMeltQuoteOnchain',
        response: meltOnchainResp,
        invoke: (m: Mint, cr: RequestFn) =>
          m.createMeltQuoteOnchain(
            { request: 'bc1qrecipient', unit: 'sat', amount: 10 },
            { customRequest: cr },
          ),
      },
      {
        name: 'checkMeltQuoteBolt11',
        response: meltBoltResp,
        invoke: (m: Mint, cr: RequestFn) => m.checkMeltQuoteBolt11('q1', { customRequest: cr }),
      },
      {
        name: 'checkMeltQuoteBolt12',
        response: meltBoltResp,
        invoke: (m: Mint, cr: RequestFn) => m.checkMeltQuoteBolt12('q1', { customRequest: cr }),
      },
      {
        name: 'checkMeltQuoteOnchain',
        response: meltOnchainResp,
        invoke: (m: Mint, cr: RequestFn) => m.checkMeltQuoteOnchain('q1', { customRequest: cr }),
      },
    ])('$name uses the passed customRequest, not the default', async ({ response, invoke }) => {
      const defaultSpy = vi.fn(async () => {
        throw new Error('default request used');
      }) as RequestFn;
      const override = vi.fn(async () => response) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: defaultSpy });

      await invoke(mint, override);

      expect(override).toHaveBeenCalledTimes(1);
      expect(defaultSpy).not.toHaveBeenCalled();
    });
  });

  describe('request payload shapes', () => {
    it('mintBatch serializes quote_amounts as bigints', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        expect(options.endpoint).toBe(mintUrl + '/v1/mint/custom-pay/batch');
        // JSON number tokens on the wire (a stringified Amount would parse back as '1')
        expect((sentBody(options.requestBody) as { quote_amounts: unknown }).quote_amounts).toEqual(
          [1, 2],
        );
        return { signatures: [] };
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      await mint.mintBatch('custom-pay', {
        quotes: ['q1', 'q2'],
        quote_amounts: [Amount.from(1), Amount.from(2)],
        outputs: [],
      });

      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it('check posts the payload to /v1/checkstate and coerces missing witness to null', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        expect(options.endpoint).toBe(mintUrl + '/v1/checkstate');
        expect(options.method).toBe('POST');
        expect(sentBody(options.requestBody)).toEqual({ Ys: ['02y'] });
        return { states: [{ Y: '02y', state: 'UNSPENT' }] };
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      const res = await mint.check({ Ys: ['02y'] });

      expect(res.states[0].witness).toBeNull();
    });

    it('forwards unknown melt quote option fields untouched', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        const body = sentBody(options.requestBody) as { options: Record<string, unknown> };
        expect(body.options.amountless).toEqual({ amount_msat: 1000 });
        expect(body.options.custom_hint).toBe('keep-me');
        return meltBoltResp;
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      await mint.createMeltQuoteBolt11({
        request: 'lnbc10n1...',
        unit: 'sat',
        options: { amountless: { amount_msat: '1000' }, custom_hint: 'keep-me' } as any,
      });

      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it('normalizes mpp amounts to bigints in melt quote requests', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        const body = sentBody(options.requestBody) as { options: { mpp: unknown } };
        expect(body.options.mpp).toEqual({ amount: 5000 });
        return meltBoltResp;
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      await mint.createMeltQuoteBolt11({
        request: 'lnbc10n1...',
        unit: 'sat',
        options: { mpp: { amount: '5000' } },
      });

      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it('tolerates an explicitly undefined mpp option', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        const body = sentBody(options.requestBody) as { options: { mpp?: unknown } };
        expect(body.options.mpp).toBeUndefined();
        return meltBoltResp;
      }) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest: requestSpy });

      const res = await mint.createMeltQuoteBolt11({
        request: 'lnbc10n1...',
        unit: 'sat',
        options: { mpp: undefined },
      });

      expect(res.quote).toBe('q1');
    });
  });

  describe('response validation', () => {
    it('throws on invalid getKeys responses', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ invalid: true }),
        logger,
      });

      await expect(mint.getKeys()).rejects.toThrow('Invalid response from mint');
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        type: 'object',
        op: 'getKeys',
      });
    });

    it('throws on restore responses that lack outputs', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ signatures: [] }),
        logger,
      });

      await expect(mint.restore({ outputs: [] })).rejects.toThrow('Invalid response from mint');
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        type: 'object',
        op: 'restore',
      });
    });

    it('rejects melt quote responses whose quote is not a string', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...meltBaseResp, quote: 123 }),
        logger,
      });

      await expect(mint.checkMeltQuote('custom-pay', 'q1')).rejects.toThrow(
        'Invalid response from mint',
      );
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'custom-pay melt quote',
      });
    });

    it('rejects melt quote responses whose unit is not a string', async () => {
      const logger = createLogger();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...meltBaseResp, unit: 42 }),
        logger,
      });

      await expect(mint.checkMeltQuote('custom-pay', 'q1')).rejects.toThrow(
        'Invalid response from mint',
      );
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'custom-pay melt quote',
      });
    });

    it('rejects melt quote responses whose expiry is not a number', async () => {
      const logger = createLogger();
      // A null expiry normalizes to undefined (not a throw), so the typeof guard is the
      // only thing that rejects it: the mint must supply a numeric expiry.
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...meltBaseResp, expiry: null }),
        logger,
      });

      await expect(mint.checkMeltQuote('custom-pay', 'q1')).rejects.toThrow(
        'Invalid response from mint',
      );
      expect(logger.error).toHaveBeenCalledWith('Invalid response from mint...', {
        op: 'custom-pay melt quote',
      });
    });

    it('drops an unusable mint quote updated_at instead of failing the quote', async () => {
      const warn = vi.fn();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...mintQuoteBolt11Resp, updated_at: 'x' }),
        logger: { ...NULL_LOGGER, warn },
      });

      await expect(mint.checkMintQuoteBolt11('q1')).resolves.toMatchObject({ updated_at: null });
      expect(warn).toHaveBeenCalledWith('Ignoring invalid metadata from mint', {
        field: 'mintQuote.updated_at',
      });
    });

    it('drops an out-of-range bolt11 mint quote expiry and reports the field', async () => {
      const warn = vi.fn();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...mintQuoteBolt11Resp, expiry: 9007199254740993n }),
        logger: { ...NULL_LOGGER, warn },
      });

      await expect(mint.checkMintQuoteBolt11('q1')).resolves.toMatchObject({ expiry: null });
      expect(warn).toHaveBeenCalledWith('Ignoring invalid metadata from mint', {
        field: 'mintQuote.expiry',
      });
    });

    it('drops an out-of-range onchain mint quote expiry and reports the field', async () => {
      const warn = vi.fn();
      const mint = new Mint(mintUrl, {
        customRequest: makeRequest({ ...mintQuoteOnchainResp, expiry: 9007199254740993n }),
        logger: { ...NULL_LOGGER, warn },
      });

      await expect(mint.checkMintQuoteOnchain('q1')).resolves.toMatchObject({ expiry: null });
      expect(warn).toHaveBeenCalledWith('Ignoring invalid metadata from mint', {
        field: 'mintQuote.expiry',
      });
    });
  });

  describe('requestWithAuth', () => {
    it('applies NUT-19 params when mint info is fetched during an authed request', async () => {
      const infoResp = {
        ...baseInfo,
        nuts: {
          '4': { disabled: false, methods: [] },
          '5': { disabled: false, methods: [] },
          '19': { ttl: 12, cached_endpoints: [{ method: 'POST', path: '/v1/swap' }] },
        },
      };
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        if (options.endpoint.endsWith('/v1/info')) return infoResp;
        expect(options.endpoint).toBe(mintUrl + '/v1/swap');
        // MintInfo maps NUT-19 TTL seconds to request-layer milliseconds.
        expect(options.ttl).toBe(12_000);
        expect(options.cached_endpoints).toEqual([{ method: 'POST', path: '/v1/swap' }]);
        return { signatures: [] };
      }) as RequestFn;
      const authProvider: AuthProvider = {
        getBlindAuthToken: vi.fn(async () => 'unused'),
        getCAT: vi.fn(() => 'unused'),
        setCAT: vi.fn(),
      };
      const mint = new Mint(mintUrl, { customRequest: requestSpy, authProvider });

      const res = await mint.swap({ inputs: [], outputs: [] });

      expect(res.signatures).toEqual([]);
      expect(requestSpy).toHaveBeenCalledTimes(2);
    });

    it('does not attach Clear-auth when the endpoint is not clear-protected', async () => {
      const requestSpy = vi.fn(async (options: ReqArgs) => {
        expect(options.headers?.['Clear-auth']).toBeUndefined();
        expect(options.headers?.['Blind-auth']).toBeUndefined();
        return { signatures: [] };
      }) as RequestFn;
      const authProvider: AuthProvider = {
        getBlindAuthToken: vi.fn(async () => 'bat123'),
        getCAT: vi.fn(() => 'cat123'),
        setCAT: vi.fn(),
        ensureCAT: vi.fn(async () => 'cat123'),
      };
      const mint = new Mint(mintUrl, { customRequest: requestSpy, authProvider });
      mint.setMintInfo({
        ...baseInfo,
        nuts: {
          '4': { disabled: false, methods: [] },
          '5': { disabled: false, methods: [] },
          '21': {
            openid_discovery: 'https://auth.example/.well-known/openid-configuration',
            client_id: 'cashu-client',
            protected_endpoints: [{ method: 'POST', path: '/v1/mint/bolt11' }],
          },
        },
      });

      await mint.swap({ inputs: [], outputs: [] });

      expect(authProvider.ensureCAT).not.toHaveBeenCalled();
      expect(authProvider.getCAT).not.toHaveBeenCalled();
    });
  });

  describe('websocket lifecycle', () => {
    it('reuses the existing WSConnection across connect calls', async () => {
      injectMockWebSocket(WebSocket);
      vi.spyOn(WSConnection.prototype, 'ensureConnection').mockResolvedValue(undefined);
      const mint = new Mint('https://mint.example/cashu');

      await mint.connectWebSocket();
      const first = mint.webSocketConnection;
      await mint.connectWebSocket();

      expect(first).toBeDefined();
      expect(mint.webSocketConnection).toBe(first);
    });

    it('closes and clears the socket when connection setup fails, keeping the cause', async () => {
      injectMockWebSocket(WebSocket);
      const boom = new Error('boom');
      vi.spyOn(WSConnection.prototype, 'ensureConnection').mockRejectedValue(boom);
      const closeSpy = vi.spyOn(WSConnection.prototype, 'close').mockImplementation(() => {});
      const mint = new Mint('https://mint.example/cashu');

      await expect(mint.connectWebSocket()).rejects.toMatchObject({
        message: 'Failed to connect to WebSocket...',
        cause: boom,
      });

      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(mint.webSocketConnection).toBeUndefined();
    });

    it('disconnectWebSocket is a no-op when never connected', () => {
      const mint = new Mint(mintUrl);

      expect(() => mint.disconnectWebSocket()).not.toThrow();
    });
  });
});

describe('quote responses answer the request', () => {
  const mintWith = (response: object) =>
    new Mint(mintUrl, { customRequest: (async () => response) as RequestFn });

  it.each([
    ['bolt12', (m: Mint) => m.createMeltQuoteBolt12({ request: 'lno1asked', unit: 'sat' })],
    [
      'onchain',
      (m: Mint) => m.createMeltQuoteOnchain({ request: 'bc1qasked', unit: 'sat', amount: 2 }),
    ],
    ['a custom method', (m: Mint) => m.createMeltQuote('bank', { request: 'acct-1', unit: 'sat' })],
  ])('rejects a %s melt quote for a different target', async (_name, call) => {
    await expect(
      call(mintWith({ ...meltOnchainResp, request: 'other', fee_reserve: 1 })),
    ).rejects.toThrow('Melt quote is for a different payment request');
  });

  it('checks nothing it was not asked for: no request sent', async () => {
    await expect(
      mintWith(meltBaseResp).createMeltQuote('bank', { unit: 'sat' }),
    ).resolves.toBeDefined();
  });

  it.each(['createMintQuoteBolt12', 'createMintQuoteOnchain'] as const)(
    '%s refuses a request with no lock key before sending it',
    async (op) => {
      const customRequest = vi.fn(async () => mintQuoteOnchainResp) as RequestFn;
      const mint = new Mint(mintUrl, { customRequest });
      for (const pubkey of [undefined, '', null]) {
        const payload = { unit: 'sat', pubkey } as unknown as MintQuoteOnchainRequest;
        await expect(mint[op](payload)).rejects.toThrow(`${op}: pubkey is required`);
      }
      expect(customRequest).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['checkMintQuoteBolt12', (m: Mint) => m.checkMintQuoteBolt12(mintQuoteOnchainResp.quote)],
    ['checkMintQuoteOnchain', (m: Mint) => m.checkMintQuoteOnchain(mintQuoteOnchainResp.quote)],
    [
      'checkMintQuoteBatchBolt12',
      (m: Mint) => m.checkMintQuoteBatchBolt12([mintQuoteOnchainResp.quote]),
    ],
  ])('%s rejects a quote with no lock key', async (name, call) => {
    const keyless = { ...mintQuoteOnchainResp, pubkey: null };
    const response = name.includes('Batch') ? [keyless] : keyless;
    await expect(call(mintWith(response))).rejects.toThrow('Mint returned unlocked mint quote');
  });

  it('compares a bech32 address without case, and a base58 one exactly', async () => {
    const onchain = (asked: string, echoed: string) =>
      mintWith({ ...meltOnchainResp, request: echoed }).createMeltQuoteOnchain({
        request: asked,
        unit: 'sat',
        amount: 2,
      });
    await expect(onchain('bc1qasked', 'BC1QASKED')).resolves.toBeDefined();
    await expect(
      onchain('1BoatSLRHtKNngkdXEeobR76b53LETtpyT', '1boatslrhtknngkdxeeobr76b53lettpyt'),
    ).rejects.toThrow('different payment request');
  });

  it.each([
    ['bolt12', (m: Mint) => m.createMintQuoteBolt12({ unit: 'sat', pubkey: '02abcd' })],
    ['onchain', (m: Mint) => m.createMintQuoteOnchain({ unit: 'sat', pubkey: '02abcd' })],
  ])('rejects a %s mint quote that is unlocked or locked to another key', async (_name, call) => {
    const { pubkey: _pubkey, ...unlocked } = mintQuoteOnchainResp;
    await expect(call(mintWith(unlocked))).rejects.toThrow('Mint returned unlocked mint quote');
    await expect(call(mintWith({ ...mintQuoteOnchainResp, pubkey: '02ffff' }))).rejects.toThrow(
      'not locked to the requested pubkey',
    );
    await expect(
      call(mintWith({ ...mintQuoteOnchainResp, pubkey: '02ABCD' })),
    ).resolves.toBeDefined();
  });

  it.each([
    [
      'createMintQuoteBolt11',
      (m: Mint) => m.createMintQuoteBolt11({ unit: 'sat', amount: 1, pubkey: '02abcd' }),
    ],
    [
      'createMintQuote bolt11',
      (m: Mint) => m.createMintQuote('bolt11', { unit: 'sat', amount: 1, pubkey: '02abcd' }),
    ],
    ['createMintQuote custom', (m: Mint) => m.createMintQuote('bank', { pubkey: '02abcd' })],
  ])('%s rejects a quote not locked to the requested key', async (_name, call) => {
    for (const pubkey of [undefined, null]) {
      await expect(call(mintWith({ ...mintQuoteBolt11Resp, pubkey }))).rejects.toThrow(
        'Mint returned unlocked mint quote',
      );
    }
    for (const pubkey of ['', '02ffff']) {
      await expect(call(mintWith({ ...mintQuoteBolt11Resp, pubkey }))).rejects.toThrow(
        'not locked to the requested pubkey',
      );
    }
    await expect(
      call(mintWith({ ...mintQuoteBolt11Resp, pubkey: '02ABCD' })),
    ).resolves.toBeDefined();
  });

  it('accepts an unlocked quote when no lock key was requested', async () => {
    const mint = mintWith(mintQuoteBolt11Resp);
    await expect(mint.createMintQuoteBolt11({ unit: 'sat', amount: 1 })).resolves.toBeDefined();
    await expect(mint.createMintQuote('bank', { unit: 'sat' })).resolves.toBeDefined();
  });
});

describe('malformed mint responses', () => {
  const mintWith = (response: object) =>
    new Mint(mintUrl, { customRequest: (async () => response) as RequestFn });

  it('rejects an onchain melt quote whose fee option is not a map', async () => {
    await expect(
      mintWith({ ...meltOnchainResp, fee_options: [null] }).createMeltQuoteOnchain({
        request: 'bc1qrecipient',
        unit: 'sat',
        amount: 2,
      }),
    ).rejects.toThrow('Invalid response from mint');
  });

  it('rejects a /v1/keys entry with no keys map, or no string id', async () => {
    await expect(mintWith({ keysets: [{ id: 'abc', unit: 'sat' }] }).getKeys()).rejects.toThrow(
      "Mint returned no keys for keyset 'abc'",
    );
    await expect(
      mintWith({ keysets: [{ id: 1, unit: 'sat', keys: {} }] }).getKeys(),
    ).rejects.toThrow('Invalid response from mint');
  });
});
