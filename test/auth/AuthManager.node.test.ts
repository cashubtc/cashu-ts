// 1) Mock FIRST, and define everything INSIDE the factory (no outer refs)
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import {
  vi,
  describe,
  test,
  expect,
  beforeEach,
  afterEach,
  type Mock,
  type MockInstance,
} from 'vitest';

vi.mock('../../src/wallet', () => {
  // Instance mock: getCheapestKeyset returns a stub keyset
  const KeyChainMock = vi.fn(function (this: any, _mintUrl: string, _unit: string) {
    this.getCheapestKeyset = vi.fn().mockReturnValue({
      id: '00authkeyset0001',
      unit: 'auth',
      keys: { 1: '02deadbeef', 2: '03cafebabe' },
    });
  }) as Mock & {
    mintToCacheDTO: Mock;
    fromCache: Mock;
  };

  // Static methods used by AuthManager.init
  KeyChainMock.mintToCacheDTO = vi.fn((_mintUrl: string, _keysets: any, _keys: any) => ({
    keysets: _keysets,
    mintUrl: _mintUrl,
  }));
  KeyChainMock.fromCache = vi.fn(
    (_mintUrl: string, _unit: string, _cache: any): any => new KeyChainMock(_mintUrl, _unit),
  );

  return {
    KeyChain: KeyChainMock,
  };
});

// 2) Now import everything else
import { Amount, CTSError, type RequestFn } from '../../src';
import { AuthManager } from '../../src/auth/AuthManager';
import { requestDigest, verifyTransactionInputWitness } from '../../src/crypto/transcript';
import type { Logger } from '../../src/logger';
import { OutputData } from '../../src/model/OutputData';
import type { Proof } from '../../src/model/types';
import * as utils from '../../src/utils';
import { bytesToHex, decodeBase64UrlToUint8, hexToBytes, MAX_KEYSET_LIST } from '../../src/utils';
import * as wallet from '../../src/wallet';

const mintUrl = 'http://mint.local';

function getKeyChainMock(): Mock & {
  mintToCacheDTO: Mock;
  fromCache: Mock;
} {
  return (
    wallet as unknown as {
      KeyChain: Mock & {
        mintToCacheDTO: Mock;
        fromCache: Mock;
      };
    }
  ).KeyChain;
}

/* --------------------------
 * Helpers
 * -------------------------- */

function decodeBAT(batHeader: string): { id: string; secret: string; C: string; witness?: string } {
  const base64url = batHeader.slice('authA'.length);
  return JSON.parse(new TextDecoder('utf-8').decode(decodeBase64UrlToUint8(base64url)));
}

/**
 * Minimal signature stub — toProof is mocked so only `amount` needs to be a valid AmountLike.
 */
const fakeSig = { amount: 1, id: 'k', C_: 'C_' };

function stubOutputs(n: number, keysetId = '00authkeyset0001') {
  return vi.spyOn(OutputData, 'createRandomData').mockImplementation((): any[] => {
    return Array.from({ length: n }, (_, i) => ({
      blindedMessage: { amount: 1, id: keysetId, B_: `b${i}` },
      toProof: () => ({
        id: keysetId,
        C: `C_${i}`,
        secret: `SECRET_${i}`,
        dleq: { e: 'e', s: 's' },
        amount: 1,
      }),
    }));
  });
}

function fakeInfo({
  batMax = 10,
  needCATForMint = false,
  blindProtected = true,
}: {
  batMax?: number;
  needCATForMint?: boolean;
  blindProtected?: boolean;
}) {
  return {
    nuts: { '22': { bat_max_mint: batMax } },
    requiresClearAuthToken: (method: string, path: string) =>
      needCATForMint && method === 'POST' && path === '/v1/auth/blind/mint',
    requiresBlindAuthToken: () => blindProtected,
  } as any;
}

// Minimal provider fixture; real OIDC callback ordering is covered by createAuthWallet tests.
function providerStub(refresh: () => Promise<unknown> = vi.fn()) {
  type Listener = (t: unknown, origin: 'signin' | 'refresh') => void;
  const listeners: Listener[] = [];
  return {
    listeners,
    addTokenListener: (fn: Listener) => listeners.push(fn),
    removeTokenListener: (fn: Listener) => {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    refresh,
    // Simulate a delayed authorization/device-flow completion.
    fire: (t: unknown, origin: 'signin' | 'refresh' = 'signin') =>
      [...listeners].forEach((l) => l(t, origin)),
  };
}

/* --------------------------
 * Per-test state
 * -------------------------- */
let reqSpy: ReturnType<typeof vi.fn>;
let verifyReceivedProofsSpy: MockInstance;

beforeEach(() => {
  reqSpy = vi.fn();
  verifyReceivedProofsSpy = vi
    .spyOn(utils, 'verifyReceivedProofs')
    .mockImplementation(async () => ({ valid: [], invalid: [] }));

  const KeyChainMock = getKeyChainMock();
  if (vi.isMockFunction(KeyChainMock)) KeyChainMock.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* --------------------------
 * CAT lifecycle
 * -------------------------- */
describe('AuthManager: CAT lifecycle', () => {
  test('setCAT/getCAT/hasCAT + clearing refresh & expiry on unset', () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    expect(am.getCAT()).toBeUndefined();
    expect(am.hasCAT).toBe(false);

    am.setCAT('cat-token');
    expect(am.getCAT()).toBe('cat-token');
    expect(am.hasCAT).toBe(true);

    am['tokens'].refreshToken = 'r';
    am['tokens'].expiresAt = Date.now() + 10_000;
    am.setCAT(undefined);

    expect(am.getCAT()).toBeUndefined();
    expect(am['tokens'].refreshToken).toBeUndefined();
    expect(am['tokens'].expiresAt).toBeUndefined();
  });

  test('ensureCAT returns CAT when valid, else tries refresh via attached OIDC', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['tokens'] = {
      accessToken: 'old-cat',
      refreshToken: 'rrr',
      expiresAt: Date.now() + 1_000,
    };

    const refresh = vi.fn().mockResolvedValue({
      access_token: 'new-cat',
      refresh_token: 'new-refresh',
      expires_in: 300,
    });
    am['oidc'] = providerStub(refresh) as any;

    const cat = await am.ensureCAT(30);
    expect(refresh).toHaveBeenCalledWith('rrr');
    expect(cat).toBe('new-cat');
  });

  test('ensureCAT returns possibly expired CAT if no OIDC or refresh fails', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, logger: console });
    am['tokens'] = { accessToken: 'old-cat', expiresAt: Date.now() - 1000 };
    const cat = await am.ensureCAT(30);
    expect(cat).toBe('old-cat');
  });

  test('setCAT(undefined) is not undone by an in-flight refresh', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['tokens'] = { accessToken: 'old-cat', refreshToken: 'rrr', expiresAt: Date.now() - 1 };

    let resolveRefresh!: (value: {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    }) => void;
    const refresh = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    am['oidc'] = providerStub(refresh) as any;

    // Launch the refresh, then clear the session while it is still in flight.
    const pending = am.ensureCAT(30);
    am.setCAT(undefined);

    // The provider now answers the refresh that started before logout.
    resolveRefresh({ access_token: 'new-cat', refresh_token: 'new-r', expires_in: 300 });

    // The cleared session must stay cleared, not be resurrected by the late response.
    expect(await pending).toBeUndefined();
    expect(am.getCAT()).toBeUndefined();
    expect(am['tokens'].refreshToken).toBeUndefined();
  });

  test('setCAT with a new token drops the refresh state of the previous token', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['tokens'] = {
      accessToken: 'first-cat',
      refreshToken: 'first-refresh',
      expiresAt: Date.now() - 1,
    };
    const refresh = vi.fn().mockResolvedValue({
      access_token: 'refreshed-first-cat',
      refresh_token: 'refreshed-first-refresh',
      expires_in: 300,
    });
    am['oidc'] = providerStub(refresh) as any;

    am.setCAT('second-cat');
    expect(am['tokens'].refreshToken).toBeUndefined();
    expect(am['tokens'].expiresAt).toBeUndefined();

    // The stale expiry and refresh token must not drive a refresh of the previous session.
    const cat = await am.ensureCAT(30);
    expect(refresh).not.toHaveBeenCalled();
    expect(cat).toBe('second-cat');
  });

  test('a sign-in after logout installs even while the old refresh is still running', async () => {
    let finishRefresh!: (tokens: unknown) => void;
    const provider = providerStub(
      () =>
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
    );
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['tokens'] = { accessToken: 'old-cat', refreshToken: 'rrr', expiresAt: Date.now() - 1 };
    am.attachOIDC(provider as any);

    const pending = am.ensureCAT(30);
    am.setCAT(undefined);
    // The user signs in again before the old refresh answers.
    provider.fire({ access_token: 'login-cat', refresh_token: 'login-r', expires_in: 300 });
    finishRefresh({ access_token: 'new-cat', refresh_token: 'new-r', expires_in: 300 });

    // The sign-in stands, but a caller from before the logout does not receive its token.
    expect(await pending).toBeUndefined();
    expect(am.getCAT()).toBe('login-cat');
    expect(am['tokens'].refreshToken).toBe('login-r');
  });

  test('a login on the attached provider is kept over a refresh that started before it', async () => {
    let finishRefresh!: (tokens: unknown) => void;
    const provider = providerStub(
      () =>
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
    );
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['tokens'] = { accessToken: 'old-cat', refreshToken: 'rrr', expiresAt: Date.now() - 1 };
    am.attachOIDC(provider as any);

    const pending = am.ensureCAT(30);
    // A fresh login completes while the refresh is still in flight.
    provider.fire({ access_token: 'login-cat', refresh_token: 'login-r', expires_in: 300 });
    finishRefresh({ access_token: 'refreshed-cat', refresh_token: 'refreshed-r', expires_in: 300 });

    // The caller waited under the previous sign-in, so it is not handed the new one.
    expect(await pending).toBeUndefined();
    expect(am.getCAT()).toBe('login-cat');
    expect(am['tokens'].refreshToken).toBe('login-r');
  });

  test('replacing the provider discards a refresh still running on the previous one', async () => {
    let finishOldRefresh!: (tokens: unknown) => void;
    const first = providerStub(
      () =>
        new Promise((resolve) => {
          finishOldRefresh = resolve;
        }),
    );
    const second = providerStub();
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['tokens'] = { accessToken: 'old-cat', refreshToken: 'rrr', expiresAt: Date.now() - 1 };
    am.attachOIDC(first as any);
    am.attachOIDC(first as any); // Reattaching the same provider retains its credentials.
    expect(am.getCAT()).toBe('old-cat');

    const pending = am.ensureCAT(30);
    am.attachOIDC(second as any);
    await expect(am.ensureCAT(30)).resolves.toBeUndefined();
    expect(second.refresh).not.toHaveBeenCalled();
    finishOldRefresh({ access_token: 'p1-cat', refresh_token: 'p1-refresh', expires_in: 300 });

    expect(await pending).toBeUndefined();
    expect(am.getCAT()).toBeUndefined();
    expect(am['tokens']).toEqual({});
  });

  test('attachOIDC detaches the previous provider so its late token cannot install state', () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    const first = providerStub();
    const second = providerStub();

    am.attachOIDC(first as any);
    const [queuedListener] = first.listeners;
    am.attachOIDC(second as any);

    // The replaced provider must no longer hold a listener into this manager.
    expect(first.listeners).toHaveLength(0);

    // A delayed token from the detached provider must not install its credentials.
    first.fire({ access_token: 'p1-cat', refresh_token: 'p1-refresh', expires_in: 300 });
    queuedListener({ access_token: 'queued-cat' }, 'signin');
    expect(am.getCAT()).toBeUndefined();
    expect(am['tokens'].refreshToken).toBeUndefined();

    // The current provider still updates state.
    second.fire({ access_token: 'p2-cat', refresh_token: 'p2-refresh', expires_in: 300 });
    expect(am.getCAT()).toBe('p2-cat');
  });

  test('an app-driven refresh does not revive a session the caller cleared', async () => {
    const provider = providerStub();
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am.attachOIDC(provider as any);
    am['tokens'] = { accessToken: 'cat', refreshToken: 'r', expiresAt: Date.now() + 60_000 };

    const [listener] = provider.listeners;
    am.setCAT(undefined);
    listener({ access_token: 'late-cat', refresh_token: 'late-r', expires_in: 300 }, 'refresh');

    expect(am.getCAT()).toBeUndefined();
    // A sign-in is the caller's intent and still installs.
    provider.fire({ access_token: 'login-cat', refresh_token: 'login-r', expires_in: 300 });
    expect(am.getCAT()).toBe('login-cat');
  });

  test('a reissue of the same access token still rotates the refresh token and expiry', async () => {
    const provider = providerStub();
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am.attachOIDC(provider as never);
    am['tokens'] = { accessToken: 'cat', refreshToken: 'r1', expiresAt: Date.now() - 1 };
    provider.refresh = vi.fn(async () => ({
      access_token: 'cat',
      refresh_token: 'r2',
      expires_in: 300,
    }));

    await expect(am.ensureCAT(30)).resolves.toBe('cat');
    expect(am['tokens'].refreshToken).toBe('r2');
    expect(am['tokens'].expiresAt).toBeGreaterThan(Date.now());
  });

  test('an ordinary refresh does not report a session change', async () => {
    const logger: Logger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
    const provider = providerStub();
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, logger });
    am.attachOIDC(provider as never);
    am['tokens'] = { accessToken: 'old', refreshToken: 'r1', expiresAt: Date.now() - 1 };
    provider.refresh = vi.fn(async () => ({
      access_token: 'fresh',
      refresh_token: 'r2',
      expires_in: 300,
    }));

    await expect(am.ensureCAT(30)).resolves.toBe('fresh');
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('AuthManager: constructor limits', () => {
  test('clamps oversized desiredPoolSize and maxPerMint to internal cap and warns', () => {
    const logger: Logger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };

    const am = new AuthManager(mintUrl, {
      request: reqSpy as RequestFn,
      desiredPoolSize: 1_000,
      maxPerMint: 1_000,
      logger,
    });

    expect(am.poolTarget).toBe(100);
    expect(am['maxPerMint']).toBe(100);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});

test('ensureCAT warns when refresh throws', async () => {
  const am = new AuthManager('http://mint', { request: vi.fn(), logger: console });
  am['tokens'] = { accessToken: 'old', refreshToken: 'rr', expiresAt: Date.now() - 1 };
  const failing = vi.fn().mockRejectedValue(new CTSError('nope'));
  am['oidc'] = providerStub(failing) as any;
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const cat = await am.ensureCAT(30);
  expect(cat).toBeUndefined();
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

test('ensureCAT sets expiresAt from JWT exp when expires_in is missing', async () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  am['tokens'] = { accessToken: 'stale', refreshToken: 'rrr', expiresAt: Date.now() - 1 };
  const expSec = Math.floor(Date.now() / 1000) + 300;
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64');
  const payload = Buffer.from(JSON.stringify({ exp: expSec })).toString('base64');
  const jwt = `${header}.${payload}.sig`;
  const refresh = vi.fn().mockResolvedValue({ access_token: jwt });
  am['oidc'] = providerStub(refresh) as any;

  const cat = await am.ensureCAT(30);
  expect(cat).toBe(jwt);
  expect(refresh).toHaveBeenCalledWith('rrr');
});

test('ensureCAT treats token with unknown expiry as valid', async () => {
  const am = new AuthManager('http://mint', { request: vi.fn() });
  am['tokens'] = { accessToken: 'cat-without-expiry' };
  const cat = await am.ensureCAT(9999);
  expect(cat).toBe('cat-without-expiry');
});

test('updateFromOIDC leaves expiresAt undefined on malformed JWT', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  const bad = 'hdr.bad-base64.sig';
  am['updateFromOIDC']({ access_token: bad }, 'signin');
  expect(am['tokens'].expiresAt).toBeUndefined();
});

/* --------------------------
 * BAT pool minting/ensure/topUp
 * -------------------------- */
describe('AuthManager: BAT pool minting/topUp/ensure', () => {
  function seedKeychain(am: AuthManager, keysetId = '00authkeyset0001') {
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({
        id: keysetId,
        unit: 'auth',
        keys: { 1: '02deadbeef' },
      }),
    } as any;
  }

  test('topUp refuses redirects when a CAT accompanies the BAT mint', async () => {
    const am = new AuthManager(mintUrl, {
      request: reqSpy as RequestFn,
      desiredPoolSize: 5,
      maxPerMint: 99,
    });
    am['info'] = fakeInfo({ batMax: 2, needCATForMint: true });
    am.setCAT('cat-token');
    seedKeychain(am);

    stubOutputs(2);
    reqSpy.mockResolvedValueOnce({ signatures: [fakeSig, fakeSig] });
    await am.ensure(5);

    expect(reqSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: expect.stringContaining('/v1/auth/blind/mint'),
        redirect: 'error',
      }),
    );
  });

  test('a BAT mint that completes after setCAT(undefined) does not fill the pool', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, desiredPoolSize: 1 });
    am['info'] = fakeInfo({ batMax: 1, needCATForMint: true });
    am.setCAT('cat-token');
    seedKeychain(am);
    stubOutputs(1);

    let finishMint!: (value: { signatures: Array<typeof fakeSig> }) => void;
    reqSpy.mockReturnValueOnce(
      new Promise<{ signatures: Array<typeof fakeSig> }>((resolve) => {
        finishMint = resolve;
      }),
    );

    const pending = am.ensure(1);
    await vi.waitFor(() => expect(reqSpy).toHaveBeenCalledOnce());
    am.setCAT(undefined);
    finishMint({ signatures: [fakeSig] });
    await expect(pending).rejects.toThrow('session changed while obtaining BATs');

    expect(am.poolSize).toBe(0);
  });

  test.each([true, false])(
    'CAT acquisition observes a session change (protected: %s)',
    async (needsCAT) => {
      const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, desiredPoolSize: 1 });
      am['info'] = fakeInfo({ batMax: 1, needCATForMint: needsCAT });
      am.setCAT('old-cat');
      seedKeychain(am);
      stubOutputs(1);
      reqSpy.mockResolvedValueOnce({ signatures: [fakeSig] });

      const pending = am.ensure(1);
      queueMicrotask(() => am.setCAT(undefined));
      if (needsCAT) await expect(pending).rejects.toThrow('session changed while obtaining BATs');
      else await pending;

      expect(am.getCAT()).toBeUndefined();
      expect(reqSpy).toHaveBeenCalledTimes(needsCAT ? 0 : 1);
      expect(am.poolSize).toBe(needsCAT ? 0 : 1);
    },
  );

  test('a BAT mint that spans a CAT refresh still fills the pool', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, desiredPoolSize: 1 });
    am['info'] = fakeInfo({ batMax: 1, needCATForMint: true });
    const provider = providerStub();
    am.attachOIDC(provider as any);
    am.setCAT('cat-token');
    seedKeychain(am);
    stubOutputs(1);

    let finishMint!: (value: { signatures: Array<typeof fakeSig> }) => void;
    reqSpy.mockReturnValueOnce(
      new Promise<{ signatures: Array<typeof fakeSig> }>((resolve) => {
        finishMint = resolve;
      }),
    );

    const pending = am.ensure(1);
    await vi.waitFor(() => expect(reqSpy).toHaveBeenCalledOnce());
    // A refreshed CAT for the same account arrives while the mint is outstanding.
    provider.fire(
      { access_token: 'refreshed-cat', refresh_token: 'refreshed-r', expires_in: 300 },
      'refresh',
    );
    finishMint({ signatures: [fakeSig] });
    await pending;

    expect(am.getCAT()).toBe('refreshed-cat');
    expect(am.poolSize).toBe(1);
  });

  test('a BAT mint that spans a sign-in as another account does not fill the pool', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, desiredPoolSize: 1 });
    am['info'] = fakeInfo({ batMax: 1, needCATForMint: true });
    const provider = providerStub();
    am.attachOIDC(provider as any);
    am.setCAT('cat-token');
    seedKeychain(am);
    stubOutputs(1);

    let finishMint!: (value: { signatures: Array<typeof fakeSig> }) => void;
    reqSpy.mockReturnValueOnce(
      new Promise<{ signatures: Array<typeof fakeSig> }>((resolve) => {
        finishMint = resolve;
      }),
    );

    const pending = am.ensure(1);
    await vi.waitFor(() => expect(reqSpy).toHaveBeenCalledOnce());
    // A sign-in is a different account, so tokens minted under the old one are not this user's.
    provider.fire({ access_token: 'other-cat', refresh_token: 'other-r', expires_in: 300 });
    finishMint({ signatures: [fakeSig] });
    await expect(pending).rejects.toThrow('session changed while obtaining BATs');

    expect(am.getCAT()).toBe('other-cat');
    expect(am.poolSize).toBe(0);
  });

  test('ensure() mints up to desired target but not beyond bat_max_mint', async () => {
    const am = new AuthManager(mintUrl, {
      request: reqSpy as RequestFn,
      desiredPoolSize: 5,
      maxPerMint: 99,
    });
    am['info'] = fakeInfo({ batMax: 2 });
    seedKeychain(am);

    const outputsSpy = stubOutputs(2);
    reqSpy.mockResolvedValueOnce({ signatures: [fakeSig, fakeSig] });
    await am.ensure(5);

    expect(outputsSpy).toHaveBeenCalled();
    expect(am.poolSize).toBe(2);
  });

  test('ensure() normalizes bigint info and auth keyset fields during init', async () => {
    const am = new AuthManager(mintUrl, {
      request: reqSpy as RequestFn,
      desiredPoolSize: 5,
      maxPerMint: 99,
    });
    const outputsSpy = stubOutputs(2);
    reqSpy
      .mockResolvedValueOnce({
        name: 'mint',
        pubkey: '02abcd',
        version: 'test',
        contact: [],
        nuts: {
          '4': { disabled: false, methods: [] },
          '5': { disabled: false, methods: [] },
          '22': { bat_max_mint: 2n },
        },
      })
      .mockResolvedValueOnce({
        keysets: [{ id: '00k', unit: 'auth', active: true, input_fee_ppk: 250n }],
      })
      .mockResolvedValueOnce({
        keysets: [
          {
            id: '00k',
            unit: 'auth',
            input_fee_ppk: 250n,
            final_expiry: 1_754_296_607n,
            keys: { 1: '02aa' },
          },
        ],
      })
      .mockResolvedValueOnce({ signatures: [fakeSig, fakeSig] });

    await am.ensure(5);

    const KeyChainMock = getKeyChainMock();
    expect(KeyChainMock.mintToCacheDTO).toHaveBeenCalledWith(
      mintUrl,
      [{ id: '00k', unit: 'auth', active: true, input_fee_ppk: 250 }],
      [
        {
          id: '00k',
          unit: 'auth',
          input_fee_ppk: 250,
          final_expiry: 1_754_296_607,
          keys: { 1: '02aa' },
        },
      ],
    );
    expect(KeyChainMock.fromCache).toHaveBeenCalledWith(mintUrl, 'auth', expect.any(Object));
    expect(outputsSpy).toHaveBeenCalledWith(2, expect.any(Object));
    expect(am.poolSize).toBe(2);
  });

  test('ensure() rejects out-of-range auth keyset metadata during init', async () => {
    const am = new AuthManager(mintUrl, {
      request: reqSpy as RequestFn,
      desiredPoolSize: 5,
      maxPerMint: 99,
    });
    reqSpy
      .mockResolvedValueOnce({
        name: 'mint',
        pubkey: '02abcd',
        version: 'test',
        contact: [],
        nuts: {
          '4': { disabled: false, methods: [] },
          '5': { disabled: false, methods: [] },
          '22': { bat_max_mint: 2n },
        },
      })
      .mockResolvedValueOnce({
        keysets: [{ id: '00k', unit: 'auth', active: true, input_fee_ppk: 9007199254740993n }],
      })
      .mockResolvedValueOnce({
        keysets: [{ id: '00k', unit: 'auth', input_fee_ppk: 250n, keys: { 1: '02aa' } }],
      });

    await expect(am.ensure(5)).rejects.toThrow('keyset.input_fee_ppk');
  });

  test('topUp/end-to-end: creates proofs, validates DLEQ, pushes to pool', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['info'] = fakeInfo({ batMax: 3 });
    seedKeychain(am);

    const outputsSpy = stubOutputs(3);
    reqSpy.mockResolvedValueOnce({ signatures: [fakeSig, fakeSig, fakeSig] });
    await am.ensure(3);

    expect(am.poolSize).toBe(3);
    expect(outputsSpy).toHaveBeenCalledWith(3, expect.any(Object));
  });

  test('topUp threads the configured logger into the BAT mint request', async () => {
    const logger: Logger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, logger });
    am['info'] = fakeInfo({ batMax: 3 });
    seedKeychain(am);
    stubOutputs(3);
    reqSpy.mockResolvedValueOnce({ signatures: [fakeSig, fakeSig, fakeSig] });

    await am.ensure(3);

    expect(reqSpy).toHaveBeenCalledTimes(1);
    expect((reqSpy.mock.calls[0][0] as { logger?: Logger }).logger).toBe(logger);
  });
});

/* --------------------------
 * init behaviour
 * -------------------------- */
describe('AuthManager: init fetches info then builds KeyChain via wallet mock', () => {
  test('init fetches /v1/info, keysets, keys and constructs KeyChain once', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });

    reqSpy
      .mockResolvedValueOnce({
        name: 'mint',
        version: 'x',
        methods: {},
        nuts: { '22': { bat_max_mint: 7 }, '21': { client_id: 'cashu-client' } },
      })
      .mockResolvedValueOnce({
        keysets: [{ id: '00k', unit: 'auth', active: true, input_fee_ppk: 0 }],
      })
      .mockResolvedValueOnce({
        keysets: [{ id: '00k', unit: 'auth', keys: { 1: '02aa' } }],
      });

    await am['init']();

    expect(am['info']).toBeTruthy();

    const KeyChainMock = getKeyChainMock();
    expect(vi.isMockFunction(KeyChainMock)).toBe(true);
    // AuthManager now uses mintToCacheDTO + fromCache instead of the raw constructor
    expect(KeyChainMock.mintToCacheDTO).toHaveBeenCalledWith(
      mintUrl,
      [{ id: '00k', unit: 'auth', active: true, input_fee_ppk: 0 }],
      [{ id: '00k', unit: 'auth', keys: { 1: '02aa' } }],
    );
    expect(KeyChainMock.fromCache).toHaveBeenCalledWith(mintUrl, 'auth', expect.any(Object));

    expect(am.activeAuthKeysetId).toBe('00authkeyset0001');
  });

  test('threads the configured logger into every init request, not the process-global', async () => {
    const logger: Logger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, logger });

    reqSpy
      .mockResolvedValueOnce({
        name: 'mint',
        version: 'x',
        methods: {},
        nuts: { '22': { bat_max_mint: 7 }, '21': { client_id: 'cashu-client' } },
      })
      .mockResolvedValueOnce({
        keysets: [{ id: '00k', unit: 'auth', active: true, input_fee_ppk: 0 }],
      })
      .mockResolvedValueOnce({
        keysets: [{ id: '00k', unit: 'auth', keys: { 1: '02aa' } }],
      });

    await am['init']();

    expect(reqSpy).toHaveBeenCalledTimes(3);
    for (const call of reqSpy.mock.calls) {
      expect((call[0] as { logger?: Logger }).logger).toBe(logger);
    }
  });

  const oversized = Array.from({ length: MAX_KEYSET_LIST + 1 }, (_, i) => ({
    id: `00auth${i}`,
    unit: 'auth',
    active: true,
    input_fee_ppk: 0,
    keys: { 1: '02aa' },
  }));
  const single = [{ id: '00k', unit: 'auth', active: true, input_fee_ppk: 0, keys: { 1: '02aa' } }];

  test.each([
    ['keysets', {}, { keysets: single }],
    ['keys', { keysets: single }, {}],
  ])('init rejects a %s response that is not a list', async (_name, keysetsBody, keysBody) => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    reqSpy
      .mockResolvedValueOnce({ name: 'mint', version: 'x', nuts: {} })
      .mockResolvedValueOnce(keysetsBody)
      .mockResolvedValueOnce(keysBody);

    await expect(am['init']()).rejects.toThrow('malformed auth keysets');
  });

  test('init rejects a keyset list longer than the cap', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    reqSpy
      .mockResolvedValueOnce({ name: 'mint', version: 'x', nuts: {} })
      .mockResolvedValueOnce({ keysets: oversized })
      .mockResolvedValueOnce({ keysets: single });

    await expect(am['init']()).rejects.toThrow('mint returned more auth keysets');
  });

  test('init rejects a keys list longer than the cap', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    reqSpy
      .mockResolvedValueOnce({ name: 'mint', version: 'x', nuts: {} })
      .mockResolvedValueOnce({ keysets: single })
      .mockResolvedValueOnce({ keysets: oversized });

    await expect(am['init']()).rejects.toThrow('mint returned more auth keysets');
  });
});

/* --------------------------
 * misc guards
 * -------------------------- */
test('getBatMaxMint returns lower of manager maxPerMint and mint n22.bat_max_mint', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, maxPerMint: 3 });
  am['info'] = fakeInfo({ batMax: 7 });
  expect(am['getBatMaxMint']()).toBe(3);
});

/* ---------- activeAuthKeysetId error path ---------- */

test('activeAuthKeysetId returns undefined when keychain.getCheapestKeyset throws', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  am['keychain'] = {
    getCheapestKeyset: vi.fn(() => {
      throw new Error('boom');
    }),
  } as any;
  expect(am.activeAuthKeysetId).toBeUndefined();
});

/* ---------- validForAtLeast: no access token ---------- */

test('ensureCAT returns undefined when no CAT and no OIDC, hitting validForAtLeast no-token path', async () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  // no tokens at all
  const cat = await am.ensureCAT(30);
  expect(cat).toBeUndefined();
});

/* ---------- updateFromOIDC early return ---------- */

test('updateFromOIDC early-returns when access_token missing', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  am['tokens'] = { accessToken: 'keep-me', refreshToken: 'r', expiresAt: 123 };
  am['updateFromOIDC']({}, 'signin');
  expect(am.getCAT()).toBe('keep-me');
  expect(am['tokens'].refreshToken).toBe('r');
  expect(am['tokens'].expiresAt).toBe(123);
});

/* ---------- parseJwtExpSec edge cases ---------- */

test('parseJwtExpSec returns undefined when token is undefined', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  expect(am['parseJwtExpSec']()).toBeUndefined();
});

test('parseJwtExpSec returns undefined when JWT has wrong number of parts', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  expect(am['parseJwtExpSec']('abc.def')).toBeUndefined();
});

/* ---------- ensure early return when pool already sufficient ---------- */

test('ensure() returns early when pool already has >= minTokens (no network)', async () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, desiredPoolSize: 10 });
  am['info'] = fakeInfo({ batMax: 10 }); // so init() short-circuits if needed later
  am['keychain'] = {
    getCheapestKeyset: vi.fn().mockReturnValue({ id: 'k', keys: { 1: '02aa' } }),
  } as any;
  am['pool'] = [{ id: 'k', C: 'C', secret: 'S', amount: 1 } as any];

  await am.ensure(1);
  // should not mint
  expect(reqSpy).not.toHaveBeenCalled();
});

/* ---------- getBlindAuthToken: success, warn, and error paths ---------- */

describe('getBlindAuthToken coverage', () => {
  test('success path: mints if needed, serialises without dleq', async () => {
    const am = new AuthManager(mintUrl, {
      request: reqSpy as RequestFn,
      desiredPoolSize: 1,
      logger: console,
    });
    am['info'] = fakeInfo({ batMax: 1, blindProtected: true });
    am['keychain'] = {
      getCheapestKeyset: vi
        .fn()
        .mockReturnValue({ id: '00authkeyset0001', unit: 'auth', keys: { 1: '02aa' } }),
    } as any;

    stubOutputs(1);
    reqSpy.mockResolvedValueOnce({ signatures: [fakeSig] });

    const bat = await am.getBlindAuthToken({ method: 'POST', path: '/v1/swap' });
    const parsed = decodeBAT(bat);
    expect(parsed).toEqual({ id: '00authkeyset0001', secret: 'SECRET_0', C: 'C_0' });

    // CDK's URL_SAFE engine (general_purpose::URL_SAFE) requires padding.
    // Verify the base64url portion retains '=' padding so the mint can decode it.
    const b64part = bat.slice('authA'.length);
    expect(b64part.length % 4).toBe(0);
  });

  test('warn path: endpoint not protected by NUT-22', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const am = new AuthManager(mintUrl, {
      request: reqSpy as RequestFn,
      desiredPoolSize: 1,
      logger: console,
    });
    am['info'] = fakeInfo({ batMax: 1, blindProtected: false });
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({ id: 'k', unit: 'auth', keys: { 1: '02aa' } }),
    } as any;

    // seed pool to avoid mint
    am['pool'] = [{ id: 'k', C: 'C', secret: 'S', amount: 1 } as any];
    await am.getBlindAuthToken({ method: 'POST', path: '/not-protected' });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test.each([true, false])('logs omit the request path (protected: %s)', async (blindProtected) => {
    const logger = { warn: vi.fn(), debug: vi.fn() };
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, logger: logger as any });
    am['info'] = fakeInfo({ blindProtected });
    am['keychain'] = {} as any;
    am['pool'] = [{ id: 'k', C: 'C', secret: 'S', amount: 1 } as any];

    await am.getBlindAuthToken({ method: 'GET', path: '/v1/mint/quote/bolt11/quote-id-123' });
    expect(logger.debug).toHaveBeenCalled();
    expect(JSON.stringify([logger.warn.mock.calls, logger.debug.mock.calls])).not.toContain(
      'quote-id-123',
    );
  });

  test('error path: ensure completes but pool remains empty', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['info'] = fakeInfo({ batMax: 1, blindProtected: true });
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({ id: 'k', keys: { 1: '02aa' } }),
    } as any;

    const ensureSpy = vi.spyOn(am as any, 'ensure').mockResolvedValue(undefined);
    await expect(am.getBlindAuthToken({ method: 'POST', path: '/v1/anything' })).rejects.toThrow(
      'AuthManager: no BATs available and minting failed',
    );
    expect(ensureSpy).toHaveBeenCalledWith(1);
    ensureSpy.mockRestore();
  });

  test('version 02 BAT: witness verifies against the digest of the sent bytes', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['info'] = fakeInfo({ batMax: 1, blindProtected: true });
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({ id: '02aabbccddeeff00', keys: { 1: '02aa' } }),
    } as any;

    const k = '11'.repeat(32);
    const secret = bytesToHex(secp256k1.getPublicKey(hexToBytes(k), true));
    am['pool'] = [
      { id: '02aabbccddeeff00', C: 'C', secret, amount: Amount.from(1), spend_info: { k } },
    ];

    const body = '{"quote":"q","outputs":[]}';
    const path = '/v1/mint/bolt11?x=1';
    const bat = await am.getBlindAuthToken({ method: 'POST', path, body });
    const parsed = decodeBAT(bat);
    expect(parsed.witness).toBeDefined();
    const digest = requestDigest('POST', path, utf8ToBytes(body));
    expect(verifyTransactionInputWitness(digest, secret, parsed.witness!)).toBe(true);
    // a different body must not verify against the same witness
    const other = requestDigest('POST', path, utf8ToBytes(body + ' '));
    expect(verifyTransactionInputWitness(other, secret, parsed.witness!)).toBe(false);
  });

  test('version 02 BAT: a mint URL subpath is not part of the signed target', async () => {
    // The subpath itself holds a /v1/ segment: only the mint URL decides the cut.
    const am = new AuthManager('https://mint.test/v1/cashu', { request: reqSpy as RequestFn });
    am['info'] = fakeInfo({ batMax: 1, blindProtected: true });
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({ id: '02aabbccddeeff00', keys: { 1: '02aa' } }),
    } as any;

    const k = '22'.repeat(32);
    const secret = bytesToHex(secp256k1.getPublicKey(hexToBytes(k), true));
    am['pool'] = [
      { id: '02aabbccddeeff00', C: 'C', secret, amount: Amount.from(1), spend_info: { k } },
    ];

    const bat = await am.getBlindAuthToken({ method: 'POST', path: '/v1/swap', body: '{}' });
    const witness = decodeBAT(bat).witness!;
    const signed = requestDigest('POST', '/v1/swap', utf8ToBytes('{}'));
    expect(verifyTransactionInputWitness(signed, secret, witness)).toBe(true);
  });

  test('version 02 BATs missing their signing key are purged, not served', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['info'] = fakeInfo({ batMax: 1, blindProtected: true });
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({ id: '02aabbccddeeff00', keys: { 1: '02aa' } }),
    } as any;

    const k = '11'.repeat(32);
    const secret = bytesToHex(secp256k1.getPublicKey(hexToBytes(k), true));
    const keyed = { id: '02aabbccddeeff00', C: 'C', secret, amount: 1, spend_info: { k } } as any;
    const keyless = { id: '02aabbccddeeff00', C: 'C2', secret: '02aa', amount: 1 } as any;
    // keyless sits on top of the pool: it must be skimmed off, not served or wedged on
    am['pool'] = [keyed, keyless];

    const bat = await am.getBlindAuthToken({ method: 'POST', path: '/v1/swap' });
    expect(decodeBAT(bat).secret).toBe(secret);
    expect(am['pool']).toHaveLength(0);
  });
});

/* ---------- importPool / exportPool ---------- */

test('importPool dedupes by secret and exportPool deep-copies and preserves missing dleq', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });

  const a: Proof = {
    id: 'k',
    C: 'C1',
    secret: 'S',
    dleq: { e: 'e1', s: 's1', r: 'r1' },
    amount: Amount.from(1),
  };
  const b: Proof = {
    id: 'k',
    C: 'C2',
    secret: 'S',
    dleq: { e: 'e2', s: 's2', r: 'r2' },
    amount: Amount.from(1),
  }; // dup secret
  const c: Proof = { id: 'k', C: 'C3', secret: 'T', amount: 1 } as any; // no dleq

  am.importPool([a, b, c], 'replace');
  const snap = am.exportPool();
  expect(snap).toHaveLength(2);
  expect(snap.find((p) => p.secret === 'T')!.dleq).toBeUndefined();

  // deep copy check
  snap[0].secret = 'mut';
  const snap2 = am.exportPool();
  expect(snap2[0].secret).not.toBe('mut');
});

test('importPool skips a version 02 BAT missing its signing key', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  const keyless: Proof = { id: '02aabbccddeeff00', C: 'C1', secret: 'S1', amount: 1 } as any;
  const keyed: Proof = {
    id: '02aabbccddeeff00',
    C: 'C2',
    secret: 'S2',
    amount: 1,
    spend_info: { k: '11'.repeat(32) },
  } as any;

  am.importPool([keyless, keyed], 'replace');
  const snap = am.exportPool();
  expect(snap).toHaveLength(1);
  expect(snap[0].secret).toBe('S2');
});

test('exportPool clones spend_info so mutation does not reach the pool', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  am['pool'] = [
    {
      id: '02aabbccddeeff00',
      C: 'C',
      secret: 'S',
      amount: 1,
      spend_info: { k: '11'.repeat(32) },
    } as any,
  ];

  const snap = am.exportPool();
  snap[0].spend_info!.k = 'mut';
  expect(am.exportPool()[0].spend_info!.k).toBe('11'.repeat(32));
});

test('exportPool copies a disclosed tree, not the pool array', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  am['pool'] = [
    {
      id: '02aabbccddeeff00',
      C: 'C',
      secret: 'S',
      amount: 1,
      spend_info: { K: '02'.repeat(33), tree: ['aa'] },
    } as any,
  ];

  am.exportPool()[0].spend_info!.tree!.push('bb');
  expect(am.exportPool()[0].spend_info!.tree).toEqual(['aa']);
});

/* ---------- topUp error branches ---------- */

describe('topUp error branches', () => {
  test('requires CAT when mint endpoint is Clear-auth protected', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['info'] = fakeInfo({ batMax: 1, needCATForMint: true });
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({ id: 'k', keys: { 1: '02aa' } }),
    } as any;

    stubOutputs(1);
    await expect(am.ensure(1)).rejects.toThrow('Clear-auth token required');
  });

  test('throws on bad BAT mint response length', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['info'] = fakeInfo({ batMax: 1 });
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({ id: 'k', keys: { 1: '02aa' } }),
    } as any;

    stubOutputs(1);
    reqSpy.mockResolvedValueOnce({ signatures: [] });
    await expect(am.ensure(1)).rejects.toThrow('bad BAT mint response');
  });

  test('throws when proof verification fails', async () => {
    const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
    am['info'] = fakeInfo({ batMax: 1 });
    am['keychain'] = {
      getCheapestKeyset: vi.fn().mockReturnValue({ id: 'k', keys: { 1: '02aa' } }),
    } as any;

    stubOutputs(1);
    verifyReceivedProofsSpy.mockImplementation(async (proofs) => ({
      valid: [],
      invalid: [
        {
          proof: proofs[0],
          error: new CTSError('Token contains proofs with invalid or missing DLEQ'),
        },
      ],
    }));
    reqSpy.mockResolvedValueOnce({ signatures: [fakeSig] });

    await expect(am.ensure(1)).rejects.toThrow('BAT that failed verification');
  });
});

/* ---------- getBatMaxMint & getActiveKeys guards ---------- */

test('getBatMaxMint throws if mint info not loaded', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  expect(() => am['getBatMaxMint']()).toThrow('mint info not loaded');
});

test('getActiveKeys throws if keychain not initialised', () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  expect(() => am['getActiveKeys']()).toThrow('keyset not loaded');
});

/* ---------- withLock via concurrent getBlindAuthToken ---------- */

test('withLock serialises concurrent BAT pops', async () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn, logger: console });
  am['info'] = fakeInfo({ batMax: 1, blindProtected: true });
  am['keychain'] = {
    getCheapestKeyset: vi.fn().mockReturnValue({ id: 'k', keys: { 1: '02aa' } }),
  } as any;

  // seed pool with two
  am['pool'] = [
    { id: 'k', C: 'C1', secret: 'S1', amount: 1 } as any,
    { id: 'k', C: 'C2', secret: 'S2', amount: 1 } as any,
  ];

  const [b1, b2] = await Promise.all([
    am.getBlindAuthToken({ method: 'POST', path: '/x' }),
    am.getBlindAuthToken({ method: 'POST', path: '/x' }),
  ]);

  const s1 = decodeBAT(b1).secret;
  const s2 = decodeBAT(b2).secret;
  expect(s1).not.toBe(s2);
  expect(am.poolSize).toBe(0);
});

test('topUp sets Clear-auth header when mint endpoint requires CAT', async () => {
  const am = new AuthManager(mintUrl, { request: reqSpy as RequestFn });
  // Mint requires CAT on /v1/auth/blind/mint
  am['info'] = (function () {
    return {
      nuts: { '22': { bat_max_mint: 1 } },
      requiresClearAuthToken: (m: string, p: string) => m === 'POST' && p === '/v1/auth/blind/mint',
      requiresBlindAuthToken: () => true,
    } as any;
  })();

  // Keychain stub
  am['keychain'] = {
    getCheapestKeyset: vi.fn().mockReturnValue({
      id: 'k',
      unit: 'auth',
      keys: { 1: '02aa' },
    }),
  } as any;

  // Have a valid CAT available so ensureCAT succeeds
  am['tokens'] = { accessToken: 'cat123' }; // no expiresAt means treated as valid

  // Mint one BAT
  vi.spyOn(OutputData, 'createRandomData').mockImplementation((): any[] => [
    {
      blindedMessage: { amount: 1, id: 'k', B_: 'b0' },
      toProof: () => ({
        id: 'k',
        C: 'C',
        secret: 'S',
        amount: 1,
        dleq: { e: 'e', s: 's' },
      }),
    },
  ]);
  reqSpy.mockResolvedValueOnce({ signatures: [fakeSig] });

  await am.ensure(1);

  // Assert the Clear-auth header was set
  expect(reqSpy).toHaveBeenCalledTimes(1);
  const callArg = reqSpy.mock.calls[0][0];
  expect(callArg.endpoint).toBe('http://mint.local/v1/auth/blind/mint');
  expect(callArg.method).toBe('POST');
  expect(callArg.headers?.['Clear-auth']).toBe('cat123');
});
