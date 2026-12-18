import { HttpResponse, http } from 'msw';
import { test, describe, expect, vi } from 'vitest';

import {
  CallerAbortError,
  Mint,
  Wallet,
  KeyChain,
  CheckStateEnum,
  type MeltQuoteBolt11Response,
  MintQuoteState,
  MintInfo,
  Amount,
  deriveKeysetId,
  setGlobalRequestOptions,
  type RequestFetch,
  type RequestFn,
} from '../../src';
import { NULL_LOGGER } from '../../src/logger';
import { MINTCACHE, PUBKEYS } from '../consts';

import {
  mintUrl,
  mint,
  unit,
  invoice,
  mintInfoResp,
  dummyKeysResp,
  dummyKeysetResp,
  useTestServer,
} from './_setup';

const server = useTestServer();

describe('test wallet init', () => {
  test('should initialize with mint instance and load mint info, keys, and keysets', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // Verify mint info
    const info = wallet.getMintInfo();
    expect(info.contact).toEqual([
      { method: 'email', info: 'contact@me.com' },
      { method: 'twitter', info: '@me' },
      { method: 'nostr', info: 'npub1337' },
    ]);
    expect(info.name).toBe('Testnut mint');
    expect(info.pubkey).toBe('0296d0aa13b6a31cf0cd974249f28c7b7176d7274712c95a41c7d8066d3f29d679');

    // Verify keysets
    const keysets = wallet.keyChain.getKeysets();
    expect(keysets.map((k) => k.toMintKeyset())).toEqual(dummyKeysetResp.keysets);
    expect(keysets).toHaveLength(1);
    expect(keysets[0].toMintKeyset()).toEqual(dummyKeysetResp.keysets[0]);

    // Verify keys
    const keys = wallet.keyChain.getAllKeys();
    expect(keys).toEqual(dummyKeysResp.keysets);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toEqual(dummyKeysResp.keysets[0]);

    // Verify active keyset ID
    const keysetId = wallet.keyChain.getCheapestKeyset().id;
    expect(keysetId).toBe('00bd033559de27d0');

    // Verify specific keyset retrieval
    const specificKeys = wallet.keyChain.getKeyset('00bd033559de27d0').keys;
    expect(specificKeys).toEqual(dummyKeysResp.keysets[0].keys);
  });

  test('should initialize with mint URL string and load mint info, keys, and keysets', async () => {
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    // Verify mint info
    const info = wallet.getMintInfo();
    expect(info.contact).toEqual([
      { method: 'email', info: 'contact@me.com' },
      { method: 'twitter', info: '@me' },
      { method: 'nostr', info: 'npub1337' },
    ]);
    expect(info.name).toBe('Testnut mint');
    expect(info.pubkey).toBe('0296d0aa13b6a31cf0cd974249f28c7b7176d7274712c95a41c7d8066d3f29d679');

    // Verify keysets
    const keysets = wallet.keyChain.getKeysets();
    expect(keysets.map((k) => k.toMintKeyset())).toEqual(dummyKeysetResp.keysets);
    expect(keysets).toHaveLength(1);
    expect(keysets[0].toMintKeyset()).toEqual({
      id: '00bd033559de27d0',
      unit: 'sat',
      active: true,
      input_fee_ppk: 0,
      final_expiry: 1754296607,
    });

    // Verify keys
    const keys = wallet.keyChain.getAllKeys();
    expect(keys).toEqual(dummyKeysResp.keysets);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toEqual(dummyKeysResp.keysets[0]);

    // Verify active keyset ID
    const keysetId = wallet.keyChain.getCheapestKeyset().id;
    expect(keysetId).toBe('00bd033559de27d0');

    // Verify specific keyset retrieval
    const specificKeys = wallet.keyChain.getKeyset('00bd033559de27d0').keys;
    expect(specificKeys).toEqual(dummyKeysResp.keysets[0].keys);
  });

  test('should pass customRequest from wallet URL options to the mint', async () => {
    const endpoints: string[] = [];
    const customRequest = (async <T>({ endpoint }: Parameters<RequestFn>[0]): Promise<T> => {
      endpoints.push(endpoint);
      let payload: unknown;
      if (endpoint.endsWith('/v1/info')) {
        payload = mintInfoResp;
      } else if (endpoint.endsWith('/v1/keysets')) {
        payload = dummyKeysetResp;
      } else if (endpoint.endsWith('/v1/keys')) {
        payload = dummyKeysResp;
      } else {
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }
      return payload as T;
    }) as RequestFn;

    const wallet = new Wallet(mintUrl, { unit, customRequest });
    await wallet.loadMint();

    expect(wallet.mint.mintUrl).toBe(mintUrl);
    expect(endpoints).toEqual([
      `${mintUrl}/v1/info`,
      `${mintUrl}/v1/keysets`,
      `${mintUrl}/v1/keys`,
    ]);
  });

  describe('loadMint and a shared Mint', () => {
    const countingMint = () => {
      let infoFetches = 0;
      const customRequest = (async <T>({ endpoint }: Parameters<RequestFn>[0]): Promise<T> => {
        if (endpoint.endsWith('/v1/info')) {
          infoFetches++;
          return mintInfoResp as T;
        }
        if (endpoint.endsWith('/v1/keysets')) return dummyKeysetResp as T;
        if (endpoint.endsWith('/v1/keys')) return dummyKeysResp as T;
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }) as RequestFn;
      return { mint: new Mint(mintUrl, { customRequest }), infoFetches: () => infoFetches };
    };

    test('reuses the info a shared Mint holds until forceRefresh', async () => {
      const { mint, infoFetches } = countingMint();
      const held = await mint.fetchMintInfo();
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      expect(wallet.getMintInfo()).toBe(held);
      expect(infoFetches()).toBe(1);

      await wallet.loadMint(true);
      expect(infoFetches()).toBe(2);
      expect(wallet.getMintInfo()).not.toBe(held);
      expect(await mint.fetchMintInfo()).toBe(wallet.getMintInfo());
    });

    test.each(['network', 'cache'])(
      'a slow refresh cannot replace newer %s data',
      async (source) => {
        const { mint } = countingMint();
        const wallet = new Wallet(mint, { unit });
        await wallet.loadMint();
        const newer = { ...mintInfoResp, pubkey: PUBKEYS[1] };
        let release!: (response: typeof dummyKeysetResp) => void;
        const pending = new Promise<typeof dummyKeysetResp>((resolve) => {
          release = resolve;
        });
        vi.spyOn(mint, 'getKeySets').mockReturnValueOnce(pending);
        vi.spyOn(mint, 'getInfo').mockResolvedValueOnce(mintInfoResp).mockResolvedValueOnce(newer);

        const older = wallet.loadMint(true);
        await Promise.resolve(); // /info arrives while the first /keysets is still pending
        if (source === 'cache') wallet.loadMintFromCache(newer, wallet.keyChain.cache);
        else await wallet.loadMint(true);
        const latest = wallet.getMintInfo();
        expect(latest.pubkey).toBe(PUBKEYS[1]);
        release({ keysets: [] });
        await older;
        expect(wallet.getMintInfo()).toBe(latest);
        expect(await mint.fetchMintInfo()).toBe(latest);
        expect(wallet.getKeyset().id).toBe(dummyKeysetResp.keysets[0].id);
      },
    );

    test('state checks respect the mint limit even when the initial pin is missing', async () => {
      const { mint } = countingMint();
      const wallet = new Wallet(mint, { unit, keysetId: '00ffffffffffffff' });
      vi.spyOn(mint, 'getInfo').mockResolvedValueOnce({ ...mintInfoResp, max_array_length: 1 });
      await expect(wallet.loadMint()).rejects.toThrow(/not found/);

      const check = vi.spyOn(mint, 'check').mockImplementation(async ({ Ys }) => ({
        states: Ys.map((Y) => ({ Y, state: CheckStateEnum.UNSPENT, witness: null })),
      }));
      const id = dummyKeysetResp.keysets[0].id;
      await wallet.checkProofsStates([
        { id, secret: 'a' },
        { id, secret: 'b' },
      ]);
      expect(check).toHaveBeenCalledTimes(2);
    });

    test('overlapping first loads keep the latest limits but wait for successful startup', async () => {
      const { mint } = countingMint();
      const wallet = new Wallet(mint, { unit });
      let release!: (response: typeof dummyKeysetResp) => void;
      vi.spyOn(mint, 'getKeySets')
        .mockImplementationOnce(async () => {
          await new Promise<void>((resolve) => setImmediate(resolve));
          throw new Error('keysets unavailable');
        })
        .mockReturnValueOnce(
          new Promise((resolve) => {
            release = resolve;
          }),
        );
      vi.spyOn(mint, 'getInfo')
        .mockImplementationOnce(async () => {
          await Promise.resolve(); // this response arrives after the second call's info
          return { ...mintInfoResp, max_array_length: 50 };
        })
        .mockResolvedValueOnce({ ...mintInfoResp, max_array_length: 100 });

      const failed = wallet.loadMint(true);
      const pending = wallet.loadMint(true);
      await expect(failed).rejects.toThrow('keysets unavailable');
      expect(() => wallet.getMintInfo()).toThrow('Mint info not initialized');
      release(dummyKeysetResp);
      await pending;
      expect(wallet.getMintInfo().maxArrayLength).toBe(50);
    });

    test('a cached read cannot undo a later cache import', async () => {
      const { mint } = countingMint();
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const read = wallet.loadMint();
      await Promise.resolve();
      wallet.loadMintFromCache({ ...mintInfoResp, pubkey: PUBKEYS[1] }, wallet.keyChain.cache);
      await read;
      expect(wallet.getMintInfo().pubkey).toBe(PUBKEYS[1]);
    });

    test('a slow key request cannot undo newer info from a shared Mint', async () => {
      const { mint } = countingMint();
      await mint.fetchMintInfo();
      const wallet = new Wallet(mint, { unit });
      let release!: (response: typeof dummyKeysetResp) => void;
      vi.spyOn(mint, 'getKeySets').mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const older = wallet.loadMint();
      await new Promise<void>((resolve) => setImmediate(resolve));
      vi.spyOn(mint, 'getInfo').mockResolvedValueOnce({ ...mintInfoResp, pubkey: PUBKEYS[1] });
      await new Wallet(mint, { unit }).loadMint(true);
      await wallet.loadMint();
      const latest = wallet.getMintInfo();
      expect(latest.pubkey).toBe(PUBKEYS[1]);
      release(dummyKeysetResp);
      await older;
      expect(wallet.getMintInfo()).toBe(latest);
    });

    test('a cached read cannot hide a forced refresh on a fresh wallet', async () => {
      const { mint } = countingMint();
      const cached = await mint.fetchMintInfo();
      const wallet = new Wallet(mint, { unit });
      let release!: (info: typeof mintInfoResp) => void;
      vi.spyOn(mint, 'getInfo').mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const init = vi.spyOn(wallet.keyChain, 'init');
      const refresh = wallet.loadMint(true);
      await init.mock.results[0].value;
      await wallet.loadMint();
      expect(wallet.getMintInfo()).toBe(cached);
      release({ ...mintInfoResp, pubkey: PUBKEYS[1] });
      await refresh;
      expect(wallet.getMintInfo().pubkey).toBe(PUBKEYS[1]);
      expect(wallet.getMintInfo()).toBe(await mint.fetchMintInfo());
    });

    test('a separate Mint refresh cannot hide a wallet response still waiting for keys', async () => {
      const { mint } = countingMint();
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      mint.setMintInfo({ ...mintInfoResp, max_array_length: 100 });

      let release!: (response: typeof dummyKeysetResp) => void;
      vi.spyOn(mint, 'getKeySets').mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      vi.spyOn(mint, 'getInfo').mockImplementation(async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { ...mintInfoResp, max_array_length: 50 };
      });

      const refresh = wallet.loadMint(true);
      await wallet.loadMint(); // The shared Mint still holds the old limit.
      expect(wallet.getMintInfo().maxArrayLength).toBe(100);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const response = await mint.fetchMintInfo();
      expect(response.maxArrayLength).toBe(50);
      // Another consumer fetches the same data while this wallet is still waiting for keys.
      expect(await mint.fetchMintInfo({ forceRefresh: true })).not.toBe(response);
      release(dummyKeysetResp);
      await refresh;
      expect(wallet.getMintInfo()).toBe(response);
    });

    test('a discarded key request cannot fail an earlier load after cache recovery', async () => {
      const { mint } = countingMint();
      const wallet = new Wallet(mint, { unit });
      let fail!: (e: Error) => void;
      vi.spyOn(mint, 'getKeySets')
        .mockResolvedValueOnce(dummyKeysetResp)
        .mockReturnValueOnce(
          new Promise((_, reject) => {
            fail = reject;
          }),
        );
      const first = wallet.loadMint();
      const second = wallet.loadMint(true);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const cache = KeyChain.mintToCacheDTO(
        mintUrl,
        dummyKeysetResp.keysets,
        dummyKeysResp.keysets,
      );
      wallet.loadMintFromCache({ ...mintInfoResp, pubkey: PUBKEYS[1] }, cache);
      const check = expect(first).resolves.toBeUndefined();
      fail(new Error('failed late'));
      await expect(second).rejects.toThrow('failed late');
      await check;
      expect(wallet.getMintInfo().pubkey).toBe(PUBKEYS[1]);
    });

    test.each([false, true])(
      'aborting a second load does not cancel the first (forceRefresh: %s)',
      async (forceRefresh) => {
        const { mint } = countingMint();
        const wallet = new Wallet(mint, { unit });
        if (forceRefresh) await wallet.loadMint();
        const ac = new AbortController();
        vi.spyOn(mint, 'getInfo')
          .mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => setImmediate(resolve));
            return { ...mintInfoResp, pubkey: PUBKEYS[1] };
          })
          .mockImplementationOnce(
            (opts) =>
              new Promise((_, reject) => {
                opts?.signal?.addEventListener('abort', () =>
                  reject(new CallerAbortError('aborted')),
                );
              }),
          );
        const init = vi.spyOn(wallet.keyChain, 'init');
        const first = wallet.loadMint(forceRefresh);
        await init.mock.results[0].value; // the first call has keys but is still waiting for info
        const second = wallet.loadMint({ forceRefresh, signal: ac.signal });
        ac.abort();
        await expect(second).rejects.toBeInstanceOf(CallerAbortError);
        await expect(first).resolves.toBeUndefined();
        expect(wallet.getKeyset().id).toBe(dummyKeysetResp.keysets[0].id);
        expect(wallet.getMintInfo().pubkey).toBe(PUBKEYS[1]);
      },
    );

    test('withKeyset shares the MintInfo and leaves the shared Mint copy alone', async () => {
      const { mint } = countingMint();
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const derived = wallet.withKeyset(wallet.keysetId);
      expect(derived.getMintInfo()).toBe(wallet.getMintInfo());
      expect(await mint.fetchMintInfo()).toBe(wallet.getMintInfo());
    });
  });

  test('should pass requestFetch from wallet URL options through the default request pipeline', async () => {
    const endpoints: string[] = [];
    const requestFetch = (async (input: Parameters<RequestFetch>[0]) => {
      const endpoint = String(input);
      endpoints.push(endpoint);
      let payload: unknown;
      if (endpoint.endsWith('/v1/info')) {
        payload = mintInfoResp;
      } else if (endpoint.endsWith('/v1/keysets')) {
        payload = dummyKeysetResp;
      } else if (endpoint.endsWith('/v1/keys')) {
        payload = dummyKeysResp;
      } else {
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as RequestFetch;

    const wallet = new Wallet(mintUrl, { unit, requestFetch });
    await wallet.loadMint();

    expect(wallet.mint.mintUrl).toBe(mintUrl);
    expect(endpoints).toEqual([
      `${mintUrl}/v1/info`,
      `${mintUrl}/v1/keysets`,
      `${mintUrl}/v1/keys`,
    ]);
  });

  test('should resolve NUT-19 support lazily from mint info when unsupported', async () => {
    const wallet = new Wallet(new Mint(mintUrl), { unit });
    await wallet.loadMint();

    const mintInfo = await wallet.mint.fetchMintInfo();
    expect(mintInfo.isSupported(19)).toEqual({ supported: false });
  });

  test('should wire NUT-19 policy from mint info during init', async () => {
    const mintInfoWithNut19 = JSON.parse(JSON.stringify(mintInfoResp));
    mintInfoWithNut19.nuts[19] = {
      ttl: 30,
      cached_endpoints: [{ method: 'POST', path: '/v1/checkstate' }],
    };

    server.use(
      http.get(mintUrl + '/v1/info', () => {
        return HttpResponse.json(mintInfoWithNut19);
      }),
    );

    const wallet = new Wallet(new Mint(mintUrl), { unit });
    await wallet.loadMint();

    const mintInfo = await wallet.mint.fetchMintInfo();
    expect(mintInfo.isSupported(19)).toEqual({
      supported: true,
      params: {
        ttl: 30000,
        cached_endpoints: [{ method: 'POST', path: '/v1/checkstate' }],
      },
    });
  });

  test('should retry timed out NUT-19 cached endpoint through wallet API', async () => {
    const mintInfoWithNut19 = JSON.parse(JSON.stringify(mintInfoResp));
    mintInfoWithNut19.nuts[19] = {
      ttl: 60,
      cached_endpoints: [{ method: 'POST', path: '/v1/checkstate' }],
    };

    server.use(
      http.get(mintUrl + '/v1/info', () => {
        return HttpResponse.json(mintInfoWithNut19);
      }),
    );

    let requestCount = 0;
    server.use(
      http.post(mintUrl + '/v1/checkstate', async () => {
        requestCount++;
        if (requestCount === 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return HttpResponse.json({
          states: [
            {
              Y: '02d5dd71f59d917da3f73defe997928e9459e9d67d8bdb771e4989c2b5f50b2fff',
              state: 'UNSPENT',
            },
          ],
        });
      }),
    );

    setGlobalRequestOptions({ requestTimeout: 10 });
    try {
      const wallet = new Wallet(new Mint(mintUrl), { unit });
      await wallet.loadMint();
      const states = await wallet.checkProofsStates([
        {
          id: '00bd033559de27d0',
          secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        },
      ]);

      expect(requestCount).toBe(2);
      expect(states).toHaveLength(1);
      expect(states[0].state).toBe(CheckStateEnum.UNSPENT);
    } finally {
      setGlobalRequestOptions({});
    }
  });

  test('a rejected cache leaves the wallet uninitialized', () => {
    const wallet = new Wallet(mintUrl, { unit });
    const foreign = KeyChain.mintToCacheDTO(
      'https://other-mint.example',
      dummyKeysetResp.keysets,
      dummyKeysResp.keysets,
    );
    expect(() => wallet.loadMintFromCache(mintInfoResp, foreign)).toThrow(/different mint/);
    expect(() => wallet.getMintInfo()).toThrow();
  });

  test('a cache missing the wallet pin does not block a subsequent loadMint', async () => {
    const pin = dummyKeysetResp.keysets[0].id;
    const wallet = new Wallet(mintUrl, { unit, keysetId: pin });
    const usdOnly = { ...MINTCACHE.keychainCache, keysets: [MINTCACHE.keychainCache.keysets[1]] };

    expect(() => wallet.loadMintFromCache(mintInfoResp, usdOnly)).toThrow(/not found/);
    expect(() => wallet.getMintInfo()).toThrow('Mint info not initialized');
    await wallet.loadMint();
    expect(wallet.getKeyset().id).toBe(pin);
  });

  test('a rejected cache cannot supply keys to an initialized wallet', () => {
    const active = dummyKeysetResp.keysets[0];
    const pin = { ...active, id: '00aaaaaaaaaaaaaa', active: false };
    const wallet = new Wallet(mintUrl, { keysetId: pin.id, strictCachedKeysets: true });
    wallet.loadMintFromCache(mintInfoResp, { mintUrl, savedAt: 1, keysets: [pin, active] });
    const prior = wallet.keyChain.cache;
    const info = wallet.getMintInfo();
    expect(wallet.keyChain.getKeyset(active.id).hasKeys).toBe(false);

    const missingPin = KeyChain.mintToCacheDTO(mintUrl, [active], dummyKeysResp.keysets);
    expect(() => wallet.loadMintFromCache(mintInfoResp, missingPin)).toThrow(/not found/);
    expect(wallet.keyChain.cache).toEqual(prior);
    expect(wallet.getMintInfo()).toBe(info);
  });

  test('should initialize with preloaded mint info, keys, and keysets without fetching', async () => {
    const wallet = new Wallet(mintUrl, { unit });
    const cache = KeyChain.mintToCacheDTO(mintUrl, dummyKeysetResp.keysets, dummyKeysResp.keysets);
    wallet.loadMintFromCache(mintInfoResp, cache);
    const spyMintInfo = vi.spyOn((wallet as any).mint, 'getInfo');
    const spyKeySets = vi.spyOn((wallet as any).mint, 'getKeySets');
    const spyKeys = vi.spyOn((wallet as any).mint, 'getKeys');
    await wallet.loadMint();

    // Verify mint info
    const info = wallet.getMintInfo();
    expect(info.contact).toEqual([
      { method: 'email', info: 'contact@me.com' },
      { method: 'twitter', info: '@me' },
      { method: 'nostr', info: 'npub1337' },
    ]);
    expect(info.name).toBe('Testnut mint');
    expect(info.pubkey).toBe('0296d0aa13b6a31cf0cd974249f28c7b7176d7274712c95a41c7d8066d3f29d679');

    // Verify keysets
    const keysets = wallet.keyChain.getKeysets();
    expect(keysets.map((k) => k.toMintKeyset())).toEqual(dummyKeysetResp.keysets);
    expect(keysets).toHaveLength(1);
    expect(keysets[0].toMintKeyset()).toEqual({
      id: '00bd033559de27d0',
      unit: 'sat',
      active: true,
      input_fee_ppk: 0,
      final_expiry: 1754296607,
    });

    // Verify keys
    const keys = wallet.keyChain.getAllKeys();
    expect(keys).toEqual(dummyKeysResp.keysets);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toEqual(dummyKeysResp.keysets[0]);

    // Verify active keyset ID
    const keysetId = wallet.keyChain.getCheapestKeyset().id;
    expect(keysetId).toBe('00bd033559de27d0');

    // Verify specific keyset retrieval
    const specificKeys = wallet.keyChain.getKeyset('00bd033559de27d0').keys;
    expect(specificKeys).toEqual(dummyKeysResp.keysets[0].keys);

    // Verify no network calls were made
    expect(spyMintInfo).toHaveBeenCalledTimes(0);
    expect(spyKeySets).toHaveBeenCalledTimes(0);
    expect(spyKeys).toHaveBeenCalledTimes(0);

    spyMintInfo.mockRestore();
    spyKeySets.mockRestore();
    spyKeys.mockRestore();
  });

  test('should throw when retrieving an invalid keyset ID', async () => {
    const wallet = new Wallet(mintUrl, { unit });
    await expect(wallet.loadMint()).resolves.toBeUndefined(); // no throw on load

    expect(() => wallet.keyChain.getKeyset('invalid-keyset-id')).toThrow(
      "Keyset 'invalid-keyset-id' not found",
    );
  });

  test('should throw when accessing getters before loadMint', () => {
    const wallet = new Wallet(mintUrl, { unit });
    expect(() => wallet.getMintInfo()).toThrow(/Mint info not initialized; call loadMint/);
    expect(() => wallet.keyChain.getKeysets()).toThrow('KeyChain not initialized');
    expect(() => wallet.keyChain.getCheapestKeyset().id).toThrow('KeyChain not initialized');
  });

  test('should return getters', async () => {
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();
    expect(wallet.logger).toBe(NULL_LOGGER);
    expect(wallet.unit).toBe('sat');
  });

  test('should force refresh mint info, keys, and keysets when forceRefresh is true', async () => {
    const wallet = new Wallet(mintUrl, { unit });
    const spyMintInfo = vi.spyOn((wallet as any).mint, 'getInfo');
    const spyKeySets = vi.spyOn((wallet as any).mint, 'getKeySets');
    const spyKeys = vi.spyOn((wallet as any).mint, 'getKeys');
    await wallet.loadMint(true); // Force refresh

    // Verify network calls were made despite preloaded data
    expect(spyMintInfo).toHaveBeenCalledTimes(1);
    expect(spyKeySets).toHaveBeenCalledTimes(1);
    expect(spyKeys).toHaveBeenCalledTimes(1);

    // Verify data
    const info = wallet.getMintInfo();
    expect(info.contact).toEqual([
      { method: 'email', info: 'contact@me.com' },
      { method: 'twitter', info: '@me' },
      { method: 'nostr', info: 'npub1337' },
    ]);
    const keysets = wallet.keyChain.getKeysets();
    expect(keysets.map((k) => k.toMintKeyset())).toEqual(dummyKeysetResp.keysets);
    const keys = wallet.keyChain.getAllKeys();
    expect(keys).toEqual(dummyKeysResp.keysets);
    const keysetId = wallet.keyChain.getCheapestKeyset().id;
    expect(keysetId).toBe('00bd033559de27d0');

    spyMintInfo.mockRestore();
    spyKeySets.mockRestore();
    spyKeys.mockRestore();
  });
});

describe('test info', () => {
  test('test info', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const info = wallet.getMintInfo();
    expect(info.contact).toEqual([
      { method: 'email', info: 'contact@me.com' },
      { method: 'twitter', info: '@me' },
      { method: 'nostr', info: 'npub1337' },
    ]);
    expect(info.isSupported(10)).toEqual({ supported: true });
    expect(info.isSupported(5)).toEqual({
      disabled: false,
      params: [
        {
          method: 'bolt11',
          unit: 'sat',
          method_name: 'Bolt11',
          min_amount: null,
          max_amount: null,
        },
        {
          method: 'bolt11',
          unit: 'usd',
          method_name: 'Bolt11',
          min_amount: null,
          max_amount: null,
        },
        {
          method: 'bolt11',
          unit: 'eur',
          method_name: 'Bolt11',
          min_amount: null,
          max_amount: null,
        },
        {
          method: 'bolt12',
          unit: 'sat',
          method_name: 'Bolt12',
          min_amount: null,
          max_amount: null,
        },
        {
          method: 'onchain',
          unit: 'sat',
          method_name: 'Onchain',
          min_amount: null,
          max_amount: null,
        },
      ],
    });
    expect(info.isSupported(17)).toEqual({
      supported: true,
      params: [
        {
          method: 'bolt11',
          unit: 'sat',
          commands: ['bolt11_melt_quote', 'proof_state', 'bolt11_mint_quote'],
        },
        {
          method: 'bolt11',
          unit: 'usd',
          commands: ['bolt11_melt_quote', 'proof_state', 'bolt11_mint_quote'],
        },
        {
          method: 'bolt11',
          unit: 'eur',
          commands: ['bolt11_melt_quote', 'proof_state', 'bolt11_mint_quote'],
        },
      ],
    });
    expect(info).toEqual(new MintInfo(mintInfoResp));
    // info.cache exposes the *normalized* response, not the raw wire payload —
    // compare to MintInfo.normalizeInfo() so the assertion stays honest as
    // normalization (e.g. nullIfUndefined on min/max_amount) evolves.
    const normalized = MintInfo.normalizeInfo(mintInfoResp);
    expect(info.cache).toEqual(normalized);
    expect(info.contact).toEqual(mintInfoResp.contact);
    expect(info.description).toEqual(mintInfoResp.description);
    expect(info.description_long).toEqual(mintInfoResp.description_long);
    expect(info.name).toEqual(mintInfoResp.name);
    expect(info.pubkey).toEqual(mintInfoResp.pubkey);
    expect(info.nuts).toEqual(normalized.nuts);
    expect(info.version).toEqual(mintInfoResp.version);
    expect(info.motd).toEqual(mintInfoResp.motd);
    expect(info.supportsNut04Description('bolt12', 'sat')).toBeFalsy();
    expect(() => {
      info.isSupported(1 as any);
    }).toThrow(/nut is not supported/);
  });
  test('test info with deprecated contact field (passed through as-is in v4)', async () => {
    // mintInfoRespDeprecated uses the old array-of-arrays contact format
    // v4 no longer normalizes this — it is passed through from the wire
    const mintInfoRespDeprecated = JSON.parse(
      '{"name":"Testnut mint","pubkey":"0296d0aa13b6a31cf0cd974249f28c7b7176d7274712c95a41c7d8066d3f29d679","version":"Nutshell/0.16.3","description":"Mint for testing Cashu wallets","description_long":"This mint usually runs the latest main branch of the nutshell repository. All your Lightning invoices will always be marked paid so that you can test minting and melting ecash via Lightning.","contact":[["email","contact@me.com"],["twitter","@me"],["nostr","npub1337"]],"motd":"This is a message of the day field. You should display this field to your users if the content changes!","nuts":{"4":{"methods":[{"method":"bolt11","unit":"sat"},{"method":"bolt11","unit":"usd"}],"disabled":false},"5":{"methods":[{"method":"bolt11","unit":"sat"},{"method":"bolt11","unit":"usd"}],"disabled":false},"7":{"supported":true},"8":{"supported":true},"9":{"supported":true},"10":{"supported":true},"11":{"supported":true},"12":{"supported":true},"17":[{"method":"bolt11","unit":"sat","commands":["bolt11_melt_quote","proof_state","bolt11_mint_quote"]},{"method":"bolt11","unit":"usd","commands":["bolt11_melt_quote","proof_state","bolt11_mint_quote"]}]}}',
    );
    server.use(
      http.get(mintUrl + '/v1/info', () => {
        return HttpResponse.json(mintInfoRespDeprecated);
      }),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();
    const info = wallet.getMintInfo();
    // Wire format array-of-arrays is passed through unchanged in v4
    expect(info.contact).toEqual([
      ['email', 'contact@me.com'],
      ['twitter', '@me'],
      ['nostr', 'npub1337'],
    ]);
  });
  test('supportsNut04Description respects per-unit description support', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () => {
        return HttpResponse.json(mintInfoResp);
      }),
    );
    const wallet = new Wallet(mintUrl, { unit: 'sat' });
    await wallet.loadMint();
    const info = wallet.getMintInfo();

    expect(info.supportsNut04Description('bolt11', 'sat')).toBe(true);
    expect(info.supportsNut04Description('bolt11', 'usd')).toBe(true);
    expect(info.supportsNut04Description('bolt12', 'sat')).toBe(false);

    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'sat-quote',
          request: 'lnbc10u1pfake', // HRP encodes the quoted 1,000 sat
          unit: 'sat',
          amount: 1000,
          state: MintQuoteState.UNPAID,
          expiry: null,
          pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        }),
      ),
    );
    await expect(
      wallet.createMintQuoteBolt11(
        1000,
        '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        { description: 'sat description' },
      ),
    ).resolves.toHaveProperty('quote', 'sat-quote');

    const usdWallet = new Wallet(mintUrl, { unit: 'usd' });
    const usdKeychainCache = { ...MINTCACHE.keychainCache, unit: 'usd' };
    usdWallet.loadMintFromCache(MINTCACHE.mintInfo, usdKeychainCache);
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'usd-quote',
          request: 'lnbc10u1pfake',
          unit: 'usd',
          amount: 1000,
          state: MintQuoteState.UNPAID,
          expiry: null,
          pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        }),
      ),
    );
    await expect(
      usdWallet.createMintQuoteBolt11(
        1000,
        '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        { description: 'usd description' },
      ),
    ).resolves.toBeDefined();
  });
  test('supportsAmountless() correctly detects amountless option in melt methods', async () => {
    const info = new MintInfo({
      name: 'Test Mint',
      pubkey: '0296d0aa13b6a31cf0cd974249f28c7b7176d7274712c95a41c7d8066d3f29d679',
      version: 'Nutshell/0.16.3',
      contact: [
        { method: 'email', info: 'contact@me.com' },
        { method: 'twitter', info: '@me' },
        { method: 'nostr', info: 'npub1337' },
      ],
      nuts: {
        4: {
          disabled: false,
          methods: [
            {
              method: 'bolt11',
              unit: 'sat',
              min_amount: 0,
              max_amount: 0,
            },
          ],
        },
        5: {
          disabled: false,
          methods: [
            {
              method: 'bolt11',
              unit: 'sat',
              min_amount: 100,
              max_amount: 10000,
              options: { amountless: true },
            },
            {
              method: 'bolt11',
              unit: 'sat',
              min_amount: 100,
              max_amount: 10000,
              options: { description: true },
            },
          ],
        },
      },
    });

    expect(info.supportsAmountless('bolt11', 'sat')).toBe(true);

    // method/unit not matching any amountless option → false
    expect(info.supportsAmountless('onchain', 'sat')).toBe(false);

    // same method/unit but missing options.amountless → false
    const info2 = new MintInfo({
      name: 'Test Mint',
      pubkey: '0296d0aa13b6a31cf0cd974249f28c7b7176d7274712c95a41c7d8066d3f29d679',
      version: 'Nutshell/0.16.3',
      contact: [
        { method: 'email', info: 'contact@me.com' },
        { method: 'twitter', info: '@me' },
        { method: 'nostr', info: 'npub1337' },
      ],
      nuts: {
        4: {
          disabled: false,
          methods: [{ method: 'bolt11', unit: 'sat', min_amount: 0, max_amount: 0 }],
        },
        5: {
          disabled: false,
          methods: [
            { method: 'bolt11', unit: 'sat', min_amount: 0, max_amount: 0 }, // no options.amountless
          ],
        },
      },
    });

    expect(info2.supportsAmountless('bolt11', 'sat')).toBe(false);
  });
});

describe('test fees', () => {
  test('test melt quote fees', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test', () => {
        return HttpResponse.json({
          quote: 'test',
          amount: Amount.from(2000),
          unit: 'sat',
          request: 'lnbc20u1pfake', // HRP encodes the quoted 2,000 sat
          fee_reserve: Amount.from(20),
          payment_preimage: null,
          state: 'UNPAID',
          expiry: 123,
        } as MeltQuoteBolt11Response);
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const fee = await wallet.checkMeltQuoteBolt11('test');
    const amount = 2000;

    expect(fee.fee_reserve.add(amount).equals(2020)).toBeTruthy();
  });
});

describe('bindKeyset & withKeyset', () => {
  function ks(id: string, unitStr = unit, hasKeys = true, fee = 0) {
    return { id, unit: unitStr, hasKeys, fee } as any;
  }

  test('binds to a valid keyset id and updates defaults', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const otherId = '00aa000000000000';
    const spy = vi
      .spyOn(wallet.keyChain, 'getKeyset')
      .mockImplementation((id?: string) => (id === otherId ? ks(otherId) : ks('00bd033559de27d0')));

    wallet.bindKeyset(otherId);

    expect(wallet.keysetId).toBe(otherId);
    expect(wallet.getKeyset().id).toBe(otherId);
    expect(spy).toHaveBeenCalledWith(otherId);
  });

  test('throws if the keyset has no keys', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const badId = '00bb000000000000';
    const spy = vi.spyOn(wallet.keyChain, 'getKeyset').mockReturnValueOnce(ks(badId, unit, false));
    expect(() => wallet.bindKeyset(badId)).toThrow('Keyset has no keys loaded');
    expect(spy).toHaveBeenCalledWith(badId);
  });

  test('throws if the keyset unit differs from the wallet unit', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const eurId = '00cc000000000000';
    const spy = vi.spyOn(wallet.keyChain, 'getKeyset').mockReturnValueOnce(ks(eurId, 'eur', true));
    expect(() => wallet.bindKeyset(eurId)).toThrow('Keyset unit does not match wallet unit');
    expect(spy).toHaveBeenCalledWith(eurId);
  });

  test('withKeyset keeps the wallet unit and refuses a keyset of another unit', () => {
    const keysetFor = (u: string) => ({
      id: deriveKeysetId(PUBKEYS, { versionByte: 1, unit: u, input_fee_ppk: 0 }),
      unit: u,
      active: true,
      input_fee_ppk: 0,
      keys: PUBKEYS,
    });
    const usd = keysetFor('usd');
    const sat = keysetFor('sat');
    const wallet = new Wallet(mintUrl, { unit: 'usd' });
    wallet.loadMintFromCache(mintInfoResp, { mintUrl, savedAt: Date.now(), keysets: [usd, sat] });

    expect(wallet.withKeyset(usd.id).unit).toBe('usd');
    expect(() => wallet.withKeyset(sat.id)).toThrow('Keyset unit does not match wallet unit');
  });

  test('withKeyset carries the selector, hash-to-curve and denomination target', async () => {
    const selectProofs = vi.fn(() => ({ keep: [], send: [] }));
    const hashToCurve = vi.fn(() => 'custom-y');
    const wallet = new Wallet(mint, { unit, selectProofs, hashToCurve, denominationTarget: 1 });
    await wallet.loadMint();
    const child = wallet.withKeyset(wallet.keysetId);

    child.selectProofsToSend([], 1);
    expect(selectProofs).toHaveBeenCalledTimes(1);
    expect(child.computeY('secret', child.keysetId)).toBe('custom-y');

    // With a holding of one 1-sat proof, a target of 1 keeps no further 1s; the default 3 would.
    const proofs = ['a', 'b'].map((secret) => ({
      id: child.keysetId,
      amount: Amount.from(2),
      secret,
      C: PUBKEYS[1],
    }));
    const keepAmounts = async (w: Wallet) => {
      const preview = await w.prepareSwapToReceive(proofs, { proofsWeHave: [{ amount: 1 }] });
      return preview.keepOutputs!.map((o) => o.blindedMessage.amount.toString());
    };
    expect(await keepAmounts(child)).toStrictEqual(await keepAmounts(wallet));
    const fresh = new Wallet(mint, { unit });
    await fresh.loadMint();
    expect(await keepAmounts(child)).not.toStrictEqual(await keepAmounts(fresh));
  });

  test('withKeyset returns a new wallet without mutating the original', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const current = wallet.keysetId;
    const w2 = wallet.withKeyset(current);
    expect(w2).not.toBe(wallet); // new instance
    expect(w2.keysetId).toBe(current);
    expect(w2.getMintInfo()).toStrictEqual(wallet.getMintInfo()); // same mintinfo
    expect(w2.keyChain.cache).toStrictEqual(wallet.keyChain.cache); // same keychain data
    expect(() => {
      w2.keyChain.getCheapestKeyset();
    }).not.toThrow(); // smoke test

    // mutate original binding; w2 should remain unchanged
    const otherId = '00dd000000000000';
    vi.spyOn(wallet.keyChain, 'getKeyset').mockReturnValueOnce(ks(otherId));
    wallet.bindKeyset(otherId);

    expect(wallet.keysetId).toBe(otherId);
    expect(w2.keysetId).toBe(current);
  });

  test('getKeyset() without an id returns the bound keyset', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const bound = wallet.keysetId;
    const k = wallet.getKeyset();
    expect(k.id).toBe(bound);
  });
});

describe('multi mint', async () => {
  const mintInfo = JSON.parse(
    '{"name":"Cashu mint","pubkey":"023ef9a3cda9945d5e784e478d3bd0c8d39726bcb3ca11098fe685a95d3f889d28","version":"Nutshell/0.16.4","contact":[],"time":1737973290,"nuts":{"4":{"methods":[{"method":"bolt11","unit":"sat","description":true}],"disabled":false},"5":{"methods":[{"method":"bolt11","unit":"sat"}],"disabled":false},"7":{"supported":true},"8":{"supported":true},"9":{"supported":true},"10":{"supported":true},"11":{"supported":true},"12":{"supported":true},"14":{"supported":true},"20":{"supported":true},"15":{"methods":[{"method":"bolt11","unit":"sat"}]},"17":{"supported":[{"method":"bolt11","unit":"sat","commands":["bolt11_melt_quote","proof_state","bolt11_mint_quote"]}]}}}',
  );
  test('multi path melt quotes', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () => {
        return HttpResponse.json(mintInfo);
      }),
    );
    server.use(
      http.post<any, { options: { mpp: number } }>(
        mintUrl + '/v1/melt/quote/bolt11',
        async ({ request }) => {
          const body = await request.json();
          if (!body?.options?.mpp) {
            return new HttpResponse('No MPP', { status: 400 });
          }
          return HttpResponse.json({
            quote: 'K-80Mo7xrtQRgaA1ifrxDKGQGZEGlo7zNDwTtf-D',
            amount: 1,
            fee_reserve: 2,
            unit: 'sat',
            request: invoice,
            paid: false,
            state: 'UNPAID',
            expiry: 1673972705,
            payment_preimage: null,
            change: null,
          });
        },
      ),
    );
    const mint = new Mint(mintUrl);
    const wallet = new Wallet(mint);
    await wallet.loadMint();

    const meltQuote = await wallet.createMultiPathMeltQuote(invoice, 1000);
    expect(meltQuote.amount).toEqual(Amount.from(1));
    expect(meltQuote.quote).toBe('K-80Mo7xrtQRgaA1ifrxDKGQGZEGlo7zNDwTtf-D');
    await expect(wallet.createMeltQuoteBolt11(invoice)).rejects.toThrow();
  });
});

describe('unsupported keyset diagnostics', () => {
  const future = { ...dummyKeysetResp.keysets[0], id: '03' + '11'.repeat(32) };

  test('an unbound wallet preserves the upgrade diagnosis and remains available for restore', async () => {
    const wallet = new Wallet(mint);
    wallet.loadMintFromCache(mintInfoResp, KeyChain.mintToCacheDTO(mintUrl, [future], []));
    expect(() => wallet.keysetId).toThrow(/Upgrade/);
    await expect(wallet.createMintQuoteBolt11(1, mintInfoResp.pubkey)).rejects.toThrow(/Upgrade/);
    await expect(wallet.restoreAll()).resolves.toEqual({ proofs: [], lastCounters: {} });
  });

  test('wallet lookup diagnoses future versions but keychain lookup remains available', () => {
    const wallet = new Wallet(mint, { strictCachedKeysets: true });
    wallet.loadMintFromCache(
      mintInfoResp,
      KeyChain.mintToCacheDTO(mintUrl, [...dummyKeysetResp.keysets, future], dummyKeysResp.keysets),
    );
    expect(wallet.keyChain.getKeyset(future.id).version).toBe(3);
    expect(() => wallet.getKeyset(future.id)).toThrow(/Upgrade/);
  });
});
