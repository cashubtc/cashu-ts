import { describe, it, expect, vi } from 'vitest';

import { Amount } from '../../src/model/Amount';
import { MintInfo } from '../../src/model/MintInfo';
import {
  ABSOLUTE_MAX_ARRAY_LENGTH,
  DEFAULT_MAX_ARRAY_LENGTH,
  MAX_METHOD_LENGTH,
  MAX_MINT_INFO_LIST,
} from '../../src/utils/limits';
import { MINTINFORESP } from '../consts';

describe('MintInfo protected endpoint matching', () => {
  it('matches exact literal path', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        22: {
          bat_max_mint: 100,
          protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
        },
      },
    });
    expect(info.requiresBlindAuthToken('POST', '/v1/swap')).toBe(true);
    expect(info.requiresBlindAuthToken('POST', '/v1/swap/')).toBe(false);
    expect(info.requiresBlindAuthToken('POST', '/v1/swapx')).toBe(false);
    expect(info.requiresBlindAuthToken('GET', '/v1/swap')).toBe(false);
  });

  it('matches exact anchored path ^...$', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        22: {
          bat_max_mint: 100,
          protected_endpoints: [{ method: 'POST', path: '^/v1/mint/bolt11$' }],
        },
      },
    });
    expect(info.requiresBlindAuthToken('POST', '/v1/mint/bolt11')).toBe(true);
    expect(info.requiresBlindAuthToken('POST', '/v1/mint/bolt11/')).toBe(false);
    expect(info.requiresBlindAuthToken('POST', '/v1/mint/bolt11/extra')).toBe(false);
  });

  it('matches prefix pattern ^/path/.*', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        22: {
          bat_max_mint: 100,
          protected_endpoints: [{ method: 'GET', path: '^/v1/mint/quote/bolt11/.*' }],
        },
      },
    });
    expect(info.requiresBlindAuthToken('GET', '/v1/mint/quote/bolt11/')).toBe(true);
    expect(info.requiresBlindAuthToken('GET', '/v1/mint/quote/bolt11/abc123')).toBe(true);
    expect(info.requiresBlindAuthToken('GET', '/v1/mint/quote/bolt11')).toBe(false);
    expect(info.requiresBlindAuthToken('POST', '/v1/mint/quote/bolt11/abc')).toBe(false);
  });

  it('matches prefix pattern ^/path/.*$', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        22: {
          bat_max_mint: 100,
          protected_endpoints: [{ method: 'POST', path: '^/v1/melt/.*$' }],
        },
      },
    });
    expect(info.requiresBlindAuthToken('POST', '/v1/melt/')).toBe(true);
    expect(info.requiresBlindAuthToken('POST', '/v1/melt/quote/bolt11')).toBe(true);
    expect(info.requiresBlindAuthToken('POST', '/v1/melt')).toBe(false);
  });

  it('matches prefix pattern /path/*', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        22: {
          bat_max_mint: 100,
          protected_endpoints: [{ method: 'GET', path: '/v1/mint/quote/bolt*' }],
        },
      },
    });
    expect(info.requiresBlindAuthToken('GET', '/v1/mint/quote/bolt11/')).toBe(true);
    expect(info.requiresBlindAuthToken('GET', '/v1/mint/quote/bolt11/abc123')).toBe(true);
    expect(info.requiresBlindAuthToken('GET', '/v1/mint/quote/bolt12')).toBe(true);
    expect(info.requiresBlindAuthToken('GET', '/v1/melt/quote')).toBe(false);
    expect(info.requiresBlindAuthToken('POST', '/v1/mint/quote/bolt11/abc')).toBe(false);
    expect(info.requiresBlindAuthToken('GET', '/v1/melt/quote/bolt12')).toBe(false);
  });

  it('returns false for a non-GET/POST request method (runtime guard)', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        22: {
          bat_max_mint: 100,
          protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
        },
      },
    });
    expect(info.requiresBlindAuthToken('PUT' as any, '/v1/swap')).toBe(false);
  });

  it('skips malformed protected_endpoints entries and upcases the method', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        22: {
          bat_max_mint: 100,
          protected_endpoints: [
            null, // not an object
            { method: 123, path: '/v1/a' }, // non-string method
            { method: 'GET', path: 42 }, // non-string path
            { method: 'DELETE', path: '/v1/b' }, // unsupported verb
            { method: 'post', path: '/v1/swap' }, // lowercase verb -> upcased
          ] as any,
        },
      },
    });
    expect(info.requiresBlindAuthToken('POST', '/v1/swap')).toBe(true);
    expect(info.requiresBlindAuthToken('GET', '/v1/a')).toBe(false);
    expect(info.requiresBlindAuthToken('POST', '/v1/a')).toBe(false);
    expect(info.requiresBlindAuthToken('GET', '/v1/b')).toBe(false);
  });

  it('maps NUT-19 ttl null to Infinity', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        19: {
          ttl: null,
          cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
        },
      },
    });
    expect(info.isSupported(19)).toEqual({
      supported: true,
      params: {
        ttl: Infinity,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      },
    });
  });

  it('preserves AmountLike min/max amounts; normalizes metadata integers at construction', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [
            {
              method: 'bolt11',
              unit: 'sat',
              method_name: 'Lightning',
              min_amount: 1n,
              max_amount: 2n,
            },
          ],
        },
        5: {
          disabled: false,
          methods: [{ method: 'bolt11', unit: 'sat', min_amount: 3n, max_amount: 4n }],
        },
        19: {
          ttl: 30n,
          cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
        },
        22: {
          bat_max_mint: 5n,
          protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
        },
      },
    });

    // min/max amounts are AmountLike — wire bigint values pass through as-is
    expect(info.nuts['4'].methods[0].min_amount).toBe(1n);
    expect(info.nuts['4'].methods[0].max_amount).toBe(2n);
    expect(info.nuts['5'].methods[0].min_amount).toBe(3n);
    expect(info.nuts['5'].methods[0].max_amount).toBe(4n);
    // method_name (NUT-04/05) passes through; derived from `method` on mints that omit it
    expect(info.nuts['4'].methods[0].method_name).toBe('Lightning');
    expect(info.nuts['5'].methods[0].method_name).toBe('Bolt11');
    // metadata integers (ttl, bat_max_mint) are still normalized to safe numbers
    expect(info.nuts['19']?.ttl).toBe(30);
    expect(info.nuts['22']?.bat_max_mint).toBe(5);
    expect(info.isSupported(19)).toEqual({
      supported: true,
      params: {
        ttl: 30_000,
        cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
      },
    });
  });

  it('derives method_name from method per NUT-04/05 when null or omitted', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [
            // omitted -> derived
            { method: 'bolt11', unit: 'sat', min_amount: null, max_amount: null },
            // explicit null -> derived, hyphen split + title-case
            {
              method: 'apple-pay',
              unit: 'usd',
              method_name: null,
              min_amount: null,
              max_amount: null,
            },
            // explicit name -> passes through untouched
            {
              method: 'bolt12',
              unit: 'sat',
              method_name: 'Lightning Offers',
              min_amount: null,
              max_amount: null,
            },
          ],
        },
      },
    });

    const methods = info.nuts['4'].methods;
    expect(methods[0].method_name).toBe('Bolt11');
    expect(methods[1].method_name).toBe('Apple Pay');
    expect(methods[2].method_name).toBe('Lightning Offers');
  });

  it('leaves method_name null when method is malformed (non-string or delimiter-only)', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [
            // non-string method -> null (no bogus name)
            { method: 123, unit: 'sat', min_amount: null, max_amount: null },
            // delimiter-only method -> zero words -> null
            { method: '-_-', unit: 'sat', method_name: null, min_amount: null, max_amount: null },
          ],
        },
      },
    });

    const methods = info.nuts['4'].methods;
    expect(methods[0].method_name).toBeNull();
    expect(methods[1].method_name).toBeNull();
  });

  it('skips derivation for an over-long method (memory-exhaustion guard)', () => {
    // A hostile mint could send a multi-megabyte `method`; deriving from it would run unbounded
    // split/map/join. The length cap short-circuits before any string work.
    const hugeMethod = 'a-'.repeat(1_000_000); // 2M chars, well past MAX_METHOD_LENGTH
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [{ method: hugeMethod, unit: 'sat', min_amount: null, max_amount: null }],
        },
      },
    });

    expect(info.nuts['4'].methods[0].method_name).toBeNull();
  });

  it('derives method_name for a method of exactly MAX_METHOD_LENGTH chars', () => {
    const method = 'a'.repeat(MAX_METHOD_LENGTH);
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [{ method, unit: 'sat', min_amount: null, max_amount: null }],
        },
      },
    });
    expect(info.nuts['4'].methods[0].method_name).toBe('A' + 'a'.repeat(MAX_METHOD_LENGTH - 1));
  });

  it('supportedMethods lists usable methods and returns [] for disabled ops', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [
            { method: 'bolt11', unit: 'sat', min_amount: null, max_amount: null },
            { method: 'bolt12', unit: 'sat', min_amount: null, max_amount: null },
          ],
        },
        5: {
          disabled: true,
          methods: [{ method: 'bolt11', unit: 'sat', min_amount: null, max_amount: null }],
        },
      },
    });

    expect(info.supportedMethods('mint').map((m) => m.method)).toEqual(['bolt11', 'bolt12']);
    expect(info.supportedMethods('melt')).toEqual([]);
  });

  it('rejects out-of-range bigint info metadata at construction', () => {
    expect(
      () =>
        new MintInfo({
          ...MINTINFORESP,
          nuts: {
            19: {
              ttl: 9007199254740993n,
              cached_endpoints: [{ method: 'GET', path: '/v1/keys' }],
            },
          },
        }),
    ).toThrow('nuts.19.ttl');
  });
});

describe('MintInfo NUT-29 batch minting info', () => {
  function mockLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  it('returns supported:false when nuts["29"] is absent', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
      },
    });
    expect(info.isSupported(29)).toEqual({ supported: false });
  });

  it('returns supported:true with correct params when both max_batch_size and methods are present', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        29: { max_batch_size: 100, methods: ['bolt11', 'bolt12'] },
      },
    });
    expect(info.isSupported(29)).toEqual({
      supported: true,
      params: { max_batch_size: 100, methods: ['bolt11', 'bolt12'] },
    });
  });

  it('defaults max_batch_size to internal cap when omitted', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        29: { methods: ['bolt11'] },
      },
    });
    const result = info.isSupported(29);
    expect(result.supported).toBe(true);
    expect(result.params).toEqual({ methods: ['bolt11'], max_batch_size: 100 });
  });

  it('returns supported:true with params when methods is omitted', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        29: { max_batch_size: 50 },
      },
    });
    const result = info.isSupported(29);
    expect(result.supported).toBe(true);
    expect(result.params).toEqual({ max_batch_size: 50 });
  });

  it('normalizes non-integer max_batch_size to integer', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        29: { max_batch_size: '100' as any },
      },
    });
    const result = info.isSupported(29);
    expect(result.supported).toBe(true);
    expect(result.params?.max_batch_size).toBe(100);
  });

  it('does not throw when max_batch_size is a float — defaults to internal cap', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          29: { max_batch_size: 2.5, methods: ['bolt11'] },
        },
      },
      logger,
    );
    const result = info.isSupported(29);
    expect(result.supported).toBe(true);
    expect(result.params?.max_batch_size).toBe(100);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('malformed'),
      expect.objectContaining({ value: 2.5 }),
    );
  });

  it('does not throw when max_batch_size is NaN — defaults to internal cap', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          29: { max_batch_size: NaN },
        },
      },
      logger,
    );
    const result = info.isSupported(29);
    expect(result.supported).toBe(true);
    expect(result.params?.max_batch_size).toBe(100);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('malformed'),
      expect.objectContaining({ value: NaN }),
    );
  });

  it('does not throw when max_batch_size is negative — defaults to internal cap', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          29: { max_batch_size: -1 },
        },
      },
      logger,
    );
    const result = info.isSupported(29);
    expect(result.supported).toBe(true);
    expect(result.params?.max_batch_size).toBe(100);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('malformed'),
      expect.objectContaining({ value: -1 }),
    );
  });

  it('clamps max_batch_size above 100 to 100', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          29: { max_batch_size: 500 },
        },
      },
      logger,
    );
    const result = info.isSupported(29);
    expect(result.supported).toBe(true);
    expect(result.params?.max_batch_size).toBe(100);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('clamped'),
      expect.objectContaining({ advertised: 500, clampedTo: 100 }),
    );
  });

  it('does not clamp max_batch_size of exactly 100', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          29: { max_batch_size: 100 },
        },
      },
      logger,
    );
    const result = info.isSupported(29);
    expect(result.supported).toBe(true);
    expect(result.params?.max_batch_size).toBe(100);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('MintInfo NUT-22 bat_max_mint normalization', () => {
  function mockLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  it('defaults bat_max_mint to internal cap when malformed (float)', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          22: {
            bat_max_mint: 2.5,
            protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
          },
        },
      },
      logger,
    );
    expect(info.nuts['22']?.bat_max_mint).toBe(100);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('malformed'),
      expect.objectContaining({ value: 2.5 }),
    );
  });

  it('clamps bat_max_mint above 100 to 100', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          22: {
            bat_max_mint: 500,
            protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
          },
        },
      },
      logger,
    );
    expect(info.nuts['22']?.bat_max_mint).toBe(100);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('clamped'),
      expect.objectContaining({ advertised: 500, clampedTo: 100 }),
    );
  });

  it('does not clamp bat_max_mint at or below 100', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          22: {
            bat_max_mint: 50,
            protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
          },
        },
      },
      logger,
    );
    expect(info.nuts['22']?.bat_max_mint).toBe(50);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('does not clamp bat_max_mint of exactly 100', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          22: {
            bat_max_mint: 100,
            protected_endpoints: [{ method: 'POST', path: '/v1/swap' }],
          },
        },
      },
      logger,
    );
    expect(info.nuts['22']?.bat_max_mint).toBe(100);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('skips normalization when nuts["22"] is absent', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
      },
    });
    expect(info.nuts['22']).toBeUndefined();
  });

  it('skips NUT-29 normalization when nuts["29"] is absent', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
      },
    });
    expect(info.nuts['29']).toBeUndefined();
    expect(info.isSupported(29)).toEqual({ supported: false });
  });
});

describe('MintInfo isSupported branches', () => {
  it.each<[unknown, boolean]>([
    [true, true],
    [false, false],
    ['true', false],
    ['false', false],
    [1, false],
    [0, false],
    [{}, false],
    [[], false],
    [null, false],
    [undefined, false],
  ])('requires boolean true for generic NUT support (%j)', (supported, expected) => {
    for (const nut of [7, 8, 9, 10, 11, 12, 14, 20] as const) {
      const info = new MintInfo({
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          [nut]: { supported: supported as boolean },
        },
      });
      expect(info.isSupported(nut)).toEqual({ supported: expected });
    }
  });

  it('reports generic nuts as unsupported when absent', () => {
    const info = new MintInfo({ ...MINTINFORESP, nuts: {} });
    expect(info.isSupported(7)).toEqual({ supported: false });
    expect(info.isSupported(20)).toEqual({ supported: false });
  });

  it('reports mint/melt disabled with empty params when the nut is absent', () => {
    const info = new MintInfo({ ...MINTINFORESP, nuts: {} });
    expect(info.isSupported(4)).toEqual({ disabled: true, params: [] });
    expect(info.isSupported(5)).toEqual({ disabled: true, params: [] });
  });

  it('reports mint disabled when the method list is empty', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: { 4: { disabled: false, methods: [] } },
    });
    expect(info.isSupported(4)).toEqual({ disabled: true, params: [] });
  });

  it('keeps advertised methods in params when the mint disables the operation', () => {
    const method = {
      method: 'bolt11',
      unit: 'sat',
      method_name: 'Lightning',
      min_amount: null,
      max_amount: null,
    };
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: { 4: { disabled: true, methods: [method] } },
    });
    expect(info.isSupported(4)).toEqual({ disabled: true, params: [method] });
  });

  it('reports NUT-17 unsupported when absent or empty, supported with params otherwise', () => {
    const absent = new MintInfo({ ...MINTINFORESP, nuts: {} });
    expect(absent.isSupported(17)).toEqual({ supported: false });

    const empty = new MintInfo({ ...MINTINFORESP, nuts: { 17: { supported: [] } } });
    expect(empty.isSupported(17)).toEqual({ supported: false });

    const ws = { method: 'bolt11', unit: 'sat', commands: ['proof_state'] };
    const present = new MintInfo({ ...MINTINFORESP, nuts: { 17: { supported: [ws] } } });
    expect(present.isSupported(17)).toEqual({ supported: true, params: [ws] });
  });

  it('reports NUT-15 unsupported when absent or empty, supported with params otherwise', () => {
    const absent = new MintInfo({ ...MINTINFORESP, nuts: {} });
    expect(absent.isSupported(15)).toEqual({ supported: false });

    const empty = new MintInfo({ ...MINTINFORESP, nuts: { 15: { methods: [] } } });
    expect(empty.isSupported(15)).toEqual({ supported: false });

    const mpp = { method: 'bolt11', unit: 'sat' };
    const present = new MintInfo({ ...MINTINFORESP, nuts: { 15: { methods: [mpp] } } });
    expect(present.isSupported(15)).toEqual({ supported: true, params: [mpp] });
  });

  it('reports NUT-19 unsupported when cached_endpoints is empty or missing', () => {
    const empty = new MintInfo({
      ...MINTINFORESP,
      nuts: { 19: { ttl: 60, cached_endpoints: [] } },
    });
    expect(empty.isSupported(19)).toEqual({ supported: false });

    const missing = new MintInfo({
      ...MINTINFORESP,
      nuts: { 19: { ttl: 60 } as any },
    });
    expect(missing.isSupported(19)).toEqual({ supported: false });
  });
});

describe('MintInfo method/unit capability checks', () => {
  it('supportsNut04Description matches on unit when given, any unit otherwise', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [
            {
              method: 'bolt11',
              unit: 'usd',
              method_name: null,
              min_amount: null,
              max_amount: null,
              options: { description: true },
            },
          ],
        },
      },
    });
    expect(info.supportsNut04Description('bolt11')).toBe(true);
    expect(info.supportsNut04Description('bolt11', 'usd')).toBe(true);
    expect(info.supportsNut04Description('bolt11', 'sat')).toBe(false);
  });

  it.each([
    [86400, 86400],
    [undefined, undefined],
    [0, undefined],
    [-1, undefined],
    [1.5, undefined],
    ['86400', undefined],
  ])('maxMintQuoteExpirySeconds reads max_expiry_seconds %s as %s', (advertised, expected) => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [
            {
              method: 'bolt12',
              unit: 'sat',
              options: { max_expiry_seconds: advertised as number | undefined },
            },
          ],
        },
      },
    });
    expect(info.maxMintQuoteExpirySeconds('bolt12', 'sat')).toBe(expected);
    expect(info.maxMintQuoteExpirySeconds('bolt12', 'usd')).toBeUndefined();
    expect(info.maxMintQuoteExpirySeconds('bolt11', 'sat')).toBeUndefined();
  });

  it('supportsNut04Description is falsy when NUT-4 info is absent', () => {
    const info = new MintInfo({ ...MINTINFORESP, nuts: {} });
    expect(info.supportsNut04Description('bolt11')).toBeFalsy();
  });

  it('supportsMintMeltMethod returns false when the operation is disabled', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        5: {
          disabled: true,
          methods: [{ method: 'bolt11', unit: 'sat', min_amount: null, max_amount: null }],
        },
      },
    });
    expect(info.supportsMintMeltMethod('melt', 'bolt11', 'sat')).toBe(false);
  });

  it('getMintMeltMethod returns the matched settings, also after a JSON round-trip', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        5: {
          disabled: false,
          methods: [{ method: 'bolt11', unit: 'sat', min_amount: 1, max_amount: 10_000 }],
        },
      },
    });

    const rehydrated = new MintInfo(JSON.parse(JSON.stringify(info.cache)));
    for (const i of [info, rehydrated]) {
      expect(i.getMintMeltMethod('melt', 'bolt11', 'sat')).toMatchObject({
        min_amount: 1,
        max_amount: 10_000,
      });
      expect(i.getMintMeltMethod('melt', 'bolt11', 'usd')).toBeUndefined();
    }
  });

  it('getMintMeltMethod returns undefined when the operation is disabled', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        5: {
          disabled: true,
          methods: [{ method: 'bolt11', unit: 'sat', min_amount: null, max_amount: null }],
        },
      },
    });
    expect(info.getMintMeltMethod('melt', 'bolt11', 'sat')).toBeUndefined();
  });

  it('supportsAmountless defaults to bolt11/sat and requires an exact method/unit match', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        5: {
          disabled: false,
          methods: [
            {
              method: 'bolt11',
              unit: 'sat',
              min_amount: null,
              max_amount: null,
              options: { amountless: true },
            },
          ],
        },
      },
    });
    expect(info.supportsAmountless()).toBe(true);
    expect(info.supportsAmountless('bolt11', 'usd')).toBe(false);
    expect(info.supportsAmountless('bolt12')).toBe(false);
  });

  it('supportsAmountless returns false when NUT-5 info is absent', () => {
    const info = new MintInfo({ ...MINTINFORESP, nuts: {} });
    expect(info.supportsAmountless()).toBe(false);
  });
});

describe('MintInfo snapshot accessors', () => {
  it('mutating a getMintMeltMethod result cannot pollute the cache', () => {
    const info = new MintInfo(MINTINFORESP);
    const method = info.getMintMeltMethod('mint', 'bolt11', 'sat')!;

    method.min_amount = 10n; // type-legal via AmountLike; must not reach the cache
    method.options!.description = false;

    expect(() => JSON.stringify(info.cache)).not.toThrow();
    expect(info.getMintMeltMethod('mint', 'bolt11', 'sat')).toMatchObject({
      min_amount: null,
      options: { description: true },
    });
  });

  it('preserves Amount instances (AmountLike) through the snapshot', () => {
    // AmountLike admits Amount; a snapshot must not strip its prototype into {value}
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        4: {
          disabled: false,
          methods: [
            { method: 'bolt11', unit: 'sat', min_amount: Amount.from(100), max_amount: null },
          ],
        },
      },
    });

    const min = info.getMintMeltMethod('mint', 'bolt11', 'sat')!.min_amount;
    expect(min).toBeInstanceOf(Amount);
    expect(() => Amount.from(min!)).not.toThrow();
    expect(Amount.from(min!).toBigInt()).toBe(100n);
  });

  it('supportedMethods and isSupported(4).params return copies', () => {
    const info = new MintInfo(MINTINFORESP);

    info.supportedMethods('mint')[0].unit = 'zzz';
    info.isSupported(4).params[0].method = 'bogus';

    expect(info.supportsMintMeltMethod('mint', 'bolt11', 'sat')).toBe(true);
  });

  it('cache, nuts and contact return snapshots', () => {
    const info = new MintInfo(MINTINFORESP);

    (info.cache as any).nuts = {};
    (info.nuts as any)[4] = undefined;
    info.contact.length = 0;

    expect(info.isSupported(4).disabled).toBe(false);
    expect(info.cache.nuts?.[4]).toBeDefined();
    expect(info.contact).toHaveLength(3);
  });

  it('nut17 and nut29 params are copies', () => {
    const info = new MintInfo(MINTINFORESP);

    const ws = info.isSupported(17);
    if (ws.params) ws.params.length = 0;

    expect(info.isSupported(17).params).toHaveLength(6);
  });
});

describe('MintInfo list caps', () => {
  function spyLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  it('truncates an oversized NUT-04 method list and warns', () => {
    const logger = spyLogger();
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          4: {
            disabled: false,
            methods: Array.from({ length: MAX_MINT_INFO_LIST + 5 }, () => ({
              method: 'bolt11',
              unit: 'sat',
            })),
          },
        },
      },
      logger,
    );

    expect(info.nuts[4]?.methods).toHaveLength(MAX_MINT_INFO_LIST);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/methods/i),
      expect.objectContaining({ advertised: MAX_MINT_INFO_LIST + 5 }),
    );
  });

  it('truncates an oversized protected-endpoint list before indexing and warns', () => {
    const logger = spyLogger();
    const endpoints = Array.from({ length: MAX_MINT_INFO_LIST + 5 }, (_, i) => ({
      method: 'POST',
      path: `/v1/x${i}`,
    }));
    // The endpoint just past the cap must not be treated as protected.
    const info = new MintInfo(
      {
        ...MINTINFORESP,
        nuts: {
          ...MINTINFORESP.nuts,
          22: { bat_max_mint: 100, protected_endpoints: endpoints },
        },
      },
      logger,
    );

    expect(info.requiresBlindAuthToken('POST', '/v1/x0')).toBe(true);
    expect(info.requiresBlindAuthToken('POST', `/v1/x${MAX_MINT_INFO_LIST + 4}`)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/endpoint/i),
      expect.objectContaining({ advertised: MAX_MINT_INFO_LIST + 5 }),
    );
  });

  it('leaves a normal-sized method list untouched', () => {
    const logger = spyLogger();
    const info = new MintInfo(MINTINFORESP, logger);
    expect(info.nuts[4]?.methods?.length).toBeGreaterThan(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('MintInfo max_array_length (NUT-06)', () => {
  function mockLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  it('defaults to the library default when the mint advertises none', () => {
    const logger = mockLogger();
    const info = new MintInfo(MINTINFORESP, logger);
    expect(info.maxArrayLength).toBe(DEFAULT_MAX_ARRAY_LENGTH);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('uses an advertised value inside the allowed range', () => {
    const info = new MintInfo({ ...MINTINFORESP, max_array_length: 1000 });
    expect(info.maxArrayLength).toBe(1000);
  });

  it('clamps an advertised value above the internal cap', () => {
    const logger = mockLogger();
    const info = new MintInfo(
      { ...MINTINFORESP, max_array_length: ABSOLUTE_MAX_ARRAY_LENGTH + 1 },
      logger,
    );
    expect(info.maxArrayLength).toBe(ABSOLUTE_MAX_ARRAY_LENGTH);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('clamped'),
      expect.objectContaining({ clampedTo: ABSOLUTE_MAX_ARRAY_LENGTH }),
    );
  });

  it('raises a zero to 1 so batching still makes progress', () => {
    const logger = mockLogger();
    const info = new MintInfo({ ...MINTINFORESP, max_array_length: 0 }, logger);
    expect(info.maxArrayLength).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('clamped'),
      expect.objectContaining({ advertised: 0, clampedTo: 1 }),
    );
  });

  it.each([-1, 2.5, NaN, 'lots' as unknown as number])(
    'falls back to the default for a malformed value (%s)',
    (value) => {
      const logger = mockLogger();
      const info = new MintInfo({ ...MINTINFORESP, max_array_length: value }, logger);
      expect(info.maxArrayLength).toBe(DEFAULT_MAX_ARRAY_LENGTH);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('malformed'),
        expect.objectContaining({ value }),
      );
    },
  );
});

describe('MintInfo demo (NUT-06)', () => {
  function mockLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  it('reports a demo mint and warns', () => {
    const logger = mockLogger();
    const info = new MintInfo({ ...MINTINFORESP, demo: true }, logger);
    expect(info.demo).toBe(true);
    expect(info.cache.demo).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('not backed by real funds'));
  });

  it.each([undefined, false, 'true' as unknown as boolean, 1 as unknown as boolean])(
    'is false and silent unless the mint sends true (%s)',
    (demo) => {
      const logger = mockLogger();
      const info = new MintInfo({ ...MINTINFORESP, demo }, logger);
      expect(info.demo).toBe(false);
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );
});

describe('MintInfo NUT-06 informational fields', () => {
  it('exposes urls, time, tos_url and icon_url and preserves them in cache', () => {
    const urls = ['https://mint.host', 'http://mint.onion'];
    const info = new MintInfo({
      ...MINTINFORESP,
      icon_url: 'https://mint.host/icon.jpg',
      urls,
      time: 1725304480,
      tos_url: 'https://mint.host/tos',
    });
    expect(info.icon_url).toBe('https://mint.host/icon.jpg');
    expect(info.urls).toEqual(urls);
    expect(info.urls).not.toBe(urls);
    expect(info.time).toBe(1725304480);
    expect(info.tos_url).toBe('https://mint.host/tos');
    expect(info.cache.urls).toEqual(urls);
    expect(info.cache.tos_url).toBe('https://mint.host/tos');
  });

  it('returns undefined when the mint omits them', () => {
    // The fixture carries a real `time`; strip the optional fields for the omitted case.
    const { time: _time, urls: _urls, tos_url: _tos, ...rest } = MINTINFORESP;
    const info = new MintInfo(rest);
    expect(info.urls).toBeUndefined();
    expect(info.time).toBeUndefined();
    expect(info.tos_url).toBeUndefined();
  });
});

describe('MintInfo malformed sections', () => {
  function spyLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  it.each([
    ['an array response', [] as unknown],
    ['a string response', 'x'.repeat(64)],
    ['a response without nuts', { name: 'mint' }],
    ['a response whose nuts is an array', { name: 'mint', nuts: [] }],
  ])('rejects %s without enumerating it', (_label, response) => {
    expect(() => new MintInfo(response as never)).toThrow('Invalid response from mint');
  });

  it('does not enumerate the properties of a non-record response', () => {
    let enumerated = false;
    const malformed = new Proxy([] as unknown[], {
      ownKeys(target) {
        enumerated = true;
        return Reflect.ownKeys(target);
      },
    });

    expect(() => new MintInfo(malformed as never)).toThrow('Invalid response from mint');
    expect(enumerated).toBe(false);
  });

  it('rejects a NUT-04 section that is not a record', () => {
    expect(
      () => new MintInfo({ ...MINTINFORESP, nuts: { ...MINTINFORESP.nuts, 4: ['methods'] } }),
    ).toThrow('Invalid response from mint');
  });

  it('rejects a NUT-05 section that is not a record', () => {
    expect(
      () => new MintInfo({ ...MINTINFORESP, nuts: { ...MINTINFORESP.nuts, 5: 'x'.repeat(64) } }),
    ).toThrow('Invalid response from mint');
  });

  it('treats a NUT-04 section without a methods array as advertising none', () => {
    const logger = spyLogger();
    const info = new MintInfo(
      { ...MINTINFORESP, nuts: { ...MINTINFORESP.nuts, 4: { disabled: false, methods: 'all' } } },
      logger,
    );

    expect(info.nuts[4]?.methods).toEqual([]);
    expect(info.isSupported(4).disabled).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/methods/i));
  });

  it('drops method entries that are not records', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        4: {
          disabled: false,
          methods: ['x'.repeat(1_024), { method: 'bolt11', unit: 'sat' }],
        },
      },
    });

    const methods = info.nuts[4]?.methods;
    expect(methods).toHaveLength(1);
    expect(methods?.[0].method).toBe('bolt11');
  });

  it.each([15, 17, 19, 21, 22, 29])('omits a NUT-%s section that is not a record', (nut) => {
    const logger = spyLogger();
    const info = new MintInfo(
      { ...MINTINFORESP, nuts: { ...MINTINFORESP.nuts, [nut]: 'x'.repeat(1_024) } },
      logger,
    );

    expect(info.nuts[nut as 19]).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`nuts.${nut}`)));
  });
});

describe('MintInfo retained list caps', () => {
  function spyLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  const oversized = <T>(entry: () => T) =>
    Array.from({ length: MAX_MINT_INFO_LIST + 5 }, () => entry());

  it('caps the contact list', () => {
    const logger = spyLogger();
    const info = new MintInfo(
      { ...MINTINFORESP, contact: oversized(() => ({ method: 'email', info: 'a@b.c' })) },
      logger,
    );

    expect(info.contact).toHaveLength(MAX_MINT_INFO_LIST);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/contact/i),
      expect.objectContaining({ advertised: MAX_MINT_INFO_LIST + 5 }),
    );
  });

  it('caps the urls list', () => {
    const logger = spyLogger();
    const info = new MintInfo(
      { ...MINTINFORESP, urls: oversized(() => 'https://mint.example') },
      logger,
    );

    expect(info.urls).toHaveLength(MAX_MINT_INFO_LIST);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/urls/i),
      expect.objectContaining({ advertised: MAX_MINT_INFO_LIST + 5 }),
    );
  });

  it('accepts info without a contact list', () => {
    const { contact: _contact, ...rest } = MINTINFORESP;
    const info = new MintInfo(rest);
    expect(info.contact).toBeUndefined();
  });

  it('caps the NUT-15 method list', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        15: { methods: oversized(() => ({ method: 'bolt11', unit: 'sat' })) },
      },
    });

    expect(info.nuts[15]?.methods).toHaveLength(MAX_MINT_INFO_LIST);
    expect(info.isSupported(15).params).toHaveLength(MAX_MINT_INFO_LIST);
  });

  it('caps the NUT-17 support list', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        17: { supported: oversized(() => ({ method: 'bolt11', unit: 'sat', commands: [] })) },
      },
    });

    expect(info.nuts[17]?.supported).toHaveLength(MAX_MINT_INFO_LIST);
    expect(info.isSupported(17).params).toHaveLength(MAX_MINT_INFO_LIST);
  });

  it('caps the NUT-19 cached endpoint list', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        19: { ttl: 60, cached_endpoints: oversized(() => ({ method: 'POST', path: '/v1/swap' })) },
      },
    });

    expect(info.nuts[19]?.cached_endpoints).toHaveLength(MAX_MINT_INFO_LIST);
    expect(info.isSupported(19).params?.cached_endpoints).toHaveLength(MAX_MINT_INFO_LIST);
  });

  it('caps the retained NUT-21 and NUT-22 endpoint lists', () => {
    const endpoints = oversized(() => ({ method: 'POST', path: '/v1/swap' }));
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        21: {
          openid_discovery: 'https://mint.host',
          client_id: 'cashu',
          protected_endpoints: endpoints,
        },
        22: { bat_max_mint: 100, protected_endpoints: endpoints },
      },
    });

    expect(info.nuts[21]?.protected_endpoints).toHaveLength(MAX_MINT_INFO_LIST);
    expect(info.nuts[22]?.protected_endpoints).toHaveLength(MAX_MINT_INFO_LIST);
  });

  it('leaves NUT-21 and NUT-22 sections without endpoint lists alone', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        21: { openid_discovery: 'https://mint.host', client_id: 'cashu' },
        22: { bat_max_mint: 100 },
      },
    });

    expect(info.nuts[21]?.protected_endpoints).toBeUndefined();
    expect(info.nuts[22]?.bat_max_mint).toBe(100);
  });

  it('leaves sections without their advertised lists alone', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        15: {},
        17: {},
        19: { ttl: 60 },
      },
    });

    expect(info.nuts[15]?.methods).toBeUndefined();
    expect(info.nuts[17]?.supported).toBeUndefined();
    expect(info.nuts[19]?.cached_endpoints).toBeUndefined();
    expect(info.nuts[19]?.ttl).toBe(60);
    expect(info.isSupported(15)).toEqual({ supported: false });
    expect(info.isSupported(17)).toEqual({ supported: false });
  });

  it('drops list entries that are not records', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        15: { methods: [null, { method: 'bolt11', unit: 'sat' }] },
        17: { supported: [7, { method: 'bolt11', unit: 'sat', commands: [] }] },
        19: {
          ttl: 60,
          cached_endpoints: [
            null,
            { method: 'POST', path: { toString: null, valueOf: null } },
            { method: 7, path: '/v1/melt' },
            { method: 'POST', path: '/v1/swap' },
          ],
        },
      },
    });

    expect(info.nuts[15]?.methods).toEqual([{ method: 'bolt11', unit: 'sat' }]);
    expect(info.nuts[17]?.supported).toHaveLength(1);
    expect(info.nuts[19]?.cached_endpoints).toEqual([{ method: 'POST', path: '/v1/swap' }]);

    const notAList = new MintInfo({
      ...MINTINFORESP,
      nuts: { ...MINTINFORESP.nuts, 19: { ttl: 60, cached_endpoints: { path: '/v1/swap' } } },
    });
    expect(notAList.nuts[19]?.cached_endpoints).toEqual([]);
  });

  it('caps the NUT-29 method list', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: {
        ...MINTINFORESP.nuts,
        29: { max_batch_size: 10, methods: oversized(() => 'bolt11') },
      },
    });

    expect(info.nuts[29]?.methods).toHaveLength(MAX_MINT_INFO_LIST);
  });

  it('leaves a NUT-29 section without a method list alone', () => {
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: { ...MINTINFORESP.nuts, 29: { max_batch_size: 10 } },
    });

    expect(info.nuts[29]?.methods).toBeUndefined();
  });

  it('rejects metadata nested past the snapshot depth limit', () => {
    let nested: Record<string, unknown> = { end: true };
    for (let i = 0; i < 128; i++) nested = { nested };
    const info = new MintInfo({
      ...MINTINFORESP,
      nuts: { ...MINTINFORESP.nuts, 7: { supported: true, extra: nested } },
    });

    expect(() => info.nuts).toThrow('nesting');
    expect(() => info.cache).toThrow('nesting');
  });
});

describe('isSupported from a loop', () => {
  it('accepts a plain number and returns the union shape', () => {
    const info = new MintInfo(MINTINFORESP);
    const nuts: number[] = [4, 5, 7, 8, 9, 10, 11, 12, 14, 15, 17, 19, 20, 29];
    const supported = nuts.filter((n) => {
      const r = info.isSupported(n);
      return r.supported ?? !r.disabled;
    });
    expect(supported).toContain(4);
    expect(supported).toContain(7);
    expect(() => info.isSupported(99)).toThrow('nut is not supported by cashu-ts');
  });
});

describe('MintInfo nutroot leaf types (NUT-10)', () => {
  const withLeaves = (leaves: unknown) =>
    new MintInfo({
      ...MINTINFORESP,
      nuts: { ...MINTINFORESP.nuts, 10: { supported: true, leaves: leaves as string[] } },
    });

  it('reads the listed types, lowercased, dropping malformed entries', () => {
    expect(withLeaves(['0001', '0004', '00FF', 'zz', 7, '000102']).nutrootLeafTypes).toEqual([
      '0001',
      '0004',
      '00ff',
    ]);
  });

  it('answers for a leaf type by name', () => {
    const some = withLeaves(['0001', '0003']);
    expect(some.supportsNutrootLeaf('threshold')).toBe(true);
    expect(some.supportsNutrootLeaf('hashlock')).toBe(true);
    expect(some.supportsNutrootLeaf('after')).toBe(false);
    expect(some.supportsNutrootLeaf('bogus' as 'after')).toBe(false);
    expect(withLeaves(undefined).supportsNutrootLeaf('threshold')).toBe(false);
  });

  it('takes a mint with no list to understand no leaf type', () => {
    // NUT-10: leaf types are optional, and a mint that lists none accepts key-path witnesses only.
    expect(withLeaves(undefined).nutrootLeafTypes).toEqual([]);
    expect(withLeaves([]).nutrootLeafTypes).toEqual([]);
  });

  it('caps a hostile list', () => {
    const many = Array.from({ length: MAX_MINT_INFO_LIST + 10 }, () => '0001');
    expect(withLeaves(many).nutrootLeafTypes).toHaveLength(MAX_MINT_INFO_LIST);
  });
});
