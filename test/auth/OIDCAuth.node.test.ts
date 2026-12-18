import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { beforeAll, afterAll, beforeEach, afterEach, describe, test, expect, vi } from 'vitest';

import { OIDCAuth, type OIDCConfig, type TokenResponse } from '../../src/auth/OIDCAuth';
import { CTSError } from '../../src/model/Errors';
import { encodeUint8ToBase64Url } from '../../src/utils';

const ISSUER = 'http://idp.local/realms/cashu';
const OIDC_BASE = 'http://oidc.local';
const DISCOVERY = `${OIDC_BASE}/.well-known/openid-configuration`;
const DEVICE_EP = `${OIDC_BASE}/protocol/openid-connect/device`;
const TOKEN_EP = `${OIDC_BASE}/protocol/openid-connect/token`;
const AUTH_EP = `${OIDC_BASE}/protocol/openid-connect/auth`;

const goodDiscovery: OIDCConfig & { authorization_endpoint: string } = {
  issuer: ISSUER,
  token_endpoint: TOKEN_EP,
  device_authorization_endpoint: DEVICE_EP,
  authorization_endpoint: AUTH_EP,
};

const accessOk: TokenResponse = {
  access_token: 'access.ok',
  refresh_token: 'refresh.ok',
  expires_in: 300,
  token_type: 'Bearer',
  scope: 'openid',
};

const server = setupServer();

// msw 3 settles requests via setImmediate, so fake only the timers OIDCAuth sleeps on.
// Fetch keep-alive timers still share the fake clock: count timers relative, not absolute.
function useSleepFakeTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

type SleepSpy = { mock: { calls: unknown[][] } };

/**
 * Spies on the poll's sleep, so a test can wait for each one before advancing the clock.
 */
function spyOnSleep(oidc: OIDCAuth): SleepSpy {
  return vi.spyOn(oidc as unknown as { sleep: (ms: number) => Promise<void> }, 'sleep');
}

/**
 * Lets the mocked request finish until the poll has started its `n`th sleep.
 *
 * @remarks
 * The mock answers on real ticks, so advancing the fake clock alone can outrun it.
 */
async function untilSleep(spy: SleepSpy, n: number): Promise<void> {
  for (let i = 0; i < 1000 && spy.mock.calls.length < n; i++) {
    await new Promise((r) => setImmediate(r));
  }
  expect(spy.mock.calls.length).toBe(n);
}

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  // A timed-out test never reaches its own finally.
  vi.useRealTimers();
});
afterAll(() => server.close());

// ---------- fromMintInfo ----------
describe('OIDCAuth.fromMintInfo', () => {
  const baseNuts = {
    '4': { disabled: false, methods: [] },
    '5': { disabled: false, methods: [] },
  };
  const infoWithN21 = (client_id?: string) => {
    const n21 = { openid_discovery: DISCOVERY, protected_endpoints: [] };
    // The NUT-21 type requires client_id; the omitted case exercises the JS-only fallback.
    return {
      nuts: { ...baseNuts, '21': client_id === undefined ? n21 : { ...n21, client_id } },
    } as unknown as Parameters<typeof OIDCAuth.fromMintInfo>[0];
  };
  const clientIdOf = (oidc: object) => (oidc as { clientId?: string }).clientId;

  test('prefers the caller clientId over mint metadata', () => {
    expect(
      clientIdOf(OIDCAuth.fromMintInfo(infoWithN21('mint-client'), { clientId: 'my-client' })),
    ).toBe('my-client');
  });

  test('falls back to the mint client_id when no opts are given', () => {
    expect(clientIdOf(OIDCAuth.fromMintInfo(infoWithN21('mint-client')))).toBe('mint-client');
  });

  test('defaults to cashu-client when neither caller nor mint supply one', () => {
    expect(clientIdOf(OIDCAuth.fromMintInfo(infoWithN21()))).toBe('cashu-client');
  });

  test('throws when the mint does not advertise NUT-21 discovery metadata', () => {
    expect(() => OIDCAuth.fromMintInfo({ nuts: baseNuts })).toThrow(
      'OIDCAuth: mint does not advertise NUT-21 openid_discovery',
    );
  });
});

// ---------- discovery & caching ----------
describe('OIDCAuth: discovery & caching', () => {
  test('loadConfig fetches and caches discovery', async () => {
    let calls = 0;
    server.use(
      http.get(DISCOVERY, () => {
        calls++;
        return HttpResponse.json(goodDiscovery);
      }),
    );

    const oidc = new OIDCAuth(DISCOVERY);
    const cfg1 = await oidc.loadConfig();
    const cfg2 = await oidc.loadConfig();
    expect(cfg1.token_endpoint).toBe(TOKEN_EP);
    expect(cfg2).toBe(cfg1);
    expect(calls).toBe(1);
  });

  test('loadConfig uses the injected fetch implementation', async () => {
    const calls: string[] = [];
    const customFetch = (async (input: Parameters<typeof fetch>[0]) => {
      calls.push(String(input));
      return new Response(JSON.stringify(goodDiscovery), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const oidc = new OIDCAuth(DISCOVERY, { fetch: customFetch });
    const cfg = await oidc.loadConfig();

    expect(cfg.token_endpoint).toBe(TOKEN_EP);
    expect(calls).toEqual([DISCOVERY]);
  });

  test('loadConfig throws on invalid discovery (no token_endpoint)', async () => {
    server.use(http.get(DISCOVERY, () => HttpResponse.json({ issuer: ISSUER })));
    const oidc = new OIDCAuth(DISCOVERY);
    await expect(oidc.loadConfig()).rejects.toThrow(
      'OIDCAuth: invalid discovery document, missing token_endpoint',
    );
  });

  test('loadConfig throws on non-JSON', async () => {
    server.use(http.get(DISCOVERY, () => HttpResponse.text('not-json', { status: 200 })));
    const oidc = new OIDCAuth(DISCOVERY);
    await expect(oidc.loadConfig()).rejects.toThrow('OIDCAuth: invalid discovery document');
  });
});

// ---------- PKCE + auth code ----------
describe('OIDCAuth: PKCE + auth code', () => {
  beforeEach(() => {
    server.use(http.get(DISCOVERY, () => HttpResponse.json(goodDiscovery)));
  });

  test('generatePKCE returns RFC7636-compatible values', () => {
    const oidc = new OIDCAuth(DISCOVERY);
    const { verifier, challenge } = oidc.generatePKCE();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    const expectedChallenge = encodeUint8ToBase64Url(sha256(utf8ToBytes(verifier)));
    expect(challenge).toBe(expectedChallenge);
  });

  test('buildAuthCodeUrl constructs a correct URL', async () => {
    const oidc = new OIDCAuth(DISCOVERY, {
      clientId: 'cashu-client',
      scope: 'openid offline_access',
    });
    const { challenge } = oidc.generatePKCE();
    const url = await oidc.buildAuthCodeUrl({
      redirectUri: 'http://localhost:3388/callback',
      codeChallenge: challenge,
      state: 'abc123',
    });
    const u = new URL(url);
    const sp = u.searchParams;
    expect(u.origin + u.pathname).toBe(AUTH_EP);
    expect(sp.get('response_type')).toBe('code');
    expect(sp.get('client_id')).toBe('cashu-client');
    expect(sp.get('redirect_uri')).toBe('http://localhost:3388/callback');
    expect(sp.get('scope')).toBe('openid offline_access');
    expect(sp.get('code_challenge_method')).toBe('S256');
    expect(sp.get('code_challenge')).toBe(challenge);
    expect(sp.get('state')).toBe('abc123');
  });

  test('buildAuthCodeUrl keeps a query the authorization_endpoint already carries', async () => {
    server.use(
      http.get(DISCOVERY, () =>
        HttpResponse.json({ ...goodDiscovery, authorization_endpoint: `${AUTH_EP}?tenant=acme` }),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    const { challenge } = oidc.generatePKCE();
    const url = new URL(
      await oidc.buildAuthCodeUrl({ redirectUri: 'http://localhost/cb', codeChallenge: challenge }),
    );
    expect(url.origin + url.pathname).toBe(AUTH_EP);
    expect(url.searchParams.get('tenant')).toBe('acme');
    expect(url.searchParams.get('client_id')).toBe('cashu-client');
    expect(url.searchParams.get('code_challenge')).toBe(challenge);
  });

  test('buildAuthCodeUrl rejects a non-http(s) authorization_endpoint', async () => {
    server.use(
      http.get(DISCOVERY, () =>
        HttpResponse.json({ ...goodDiscovery, authorization_endpoint: 'javascript:alert(1)' }),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    const { challenge } = oidc.generatePKCE();
    await expect(
      oidc.buildAuthCodeUrl({ redirectUri: 'http://localhost/cb', codeChallenge: challenge }),
    ).rejects.toThrow(/authorization_endpoint/i);
  });

  test('buildAuthCodeUrl rejects an unparseable authorization_endpoint', async () => {
    server.use(
      http.get(DISCOVERY, () =>
        HttpResponse.json({ ...goodDiscovery, authorization_endpoint: 'not a url' }),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    const { challenge } = oidc.generatePKCE();
    await expect(
      oidc.buildAuthCodeUrl({ redirectUri: 'http://localhost/cb', codeChallenge: challenge }),
    ).rejects.toThrow(/not a valid URL/i);
  });

  test('exchangeAuthCode posts correct form and fires callbacks', async () => {
    const bodies: string[] = [];
    server.use(
      http.post(TOKEN_EP, async ({ request }) => {
        bodies.push(await request.text());
        return HttpResponse.json(accessOk);
      }),
    );

    const onTokens = vi.fn();
    const listener = vi.fn();
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client', onTokens });
    oidc.addTokenListener(listener);

    const tok = await oidc.exchangeAuthCode({
      code: 'auth_code_123',
      redirectUri: 'http://localhost:3388/callback',
      codeVerifier: 'verifier_123',
    });

    expect(tok.access_token).toBe('access.ok');
    expect(onTokens).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);

    expect(bodies[0]).toBe(
      'grant_type=authorization_code' +
        '&code=auth_code_123' +
        '&redirect_uri=http%3A%2F%2Flocalhost%3A3388%2Fcallback' +
        '&client_id=cashu-client' +
        '&code_verifier=verifier_123',
    );
  });

  test('changing client ID starts an independent refresh', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const clients: string[] = [];
    server.use(
      http.post(TOKEN_EP, async ({ request }) => {
        clients.push(new URLSearchParams(await request.text()).get('client_id')!);
        await gate;
        return HttpResponse.json(accessOk);
      }),
    );
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'first' });
    const first = oidc.refresh('saved-r');
    oidc.setClient('second');
    const second = oidc.refresh('saved-r');
    try {
      await vi.waitFor(() => expect(clients).toHaveLength(2));
      expect(clients).toEqual(['first', 'second']);
    } finally {
      release();
      await Promise.all([first, second]);
    }
  });

  test('completed refreshes can be retried after failure and success', async () => {
    let requests = 0;
    server.use(
      http.post(TOKEN_EP, () => {
        requests++;
        return requests === 1
          ? HttpResponse.json({ error: 'temporarily_unavailable' }, { status: 503 })
          : HttpResponse.json(accessOk);
      }),
    );
    const oidc = new OIDCAuth(DISCOVERY);
    await expect(oidc.refresh('saved-r')).rejects.toThrow('temporarily_unavailable');
    await expect(oidc.refresh('saved-r')).resolves.toEqual(accessOk);
    await expect(oidc.refresh('saved-r')).resolves.toEqual(accessOk);
    expect(requests).toBe(3);
  });

  test('refresh retains its starting listeners and honours removal while pending', async () => {
    let release!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const oidc = new OIDCAuth(DISCOVERY, {
      fetch: async (input, init) => {
        if (String(input) === TOKEN_EP) {
          markStarted();
          return response;
        }
        return fetch(input, init);
      },
    });
    const removed = vi.fn();
    const retained = vi.fn();
    const added = vi.fn();
    oidc.addTokenListener(removed);
    oidc.addTokenListener(retained);
    const pending = oidc.refresh('saved-r');
    await started;
    oidc.removeTokenListener(removed);
    oidc.addTokenListener(added);
    release(Response.json(accessOk));
    await pending;
    expect(removed).not.toHaveBeenCalled();
    expect(added).not.toHaveBeenCalled();
    expect(retained).toHaveBeenCalledWith(accessOk, 'refresh');
  });

  test('removeTokenListener stops a listener from firing', async () => {
    server.use(http.post(TOKEN_EP, () => HttpResponse.json(accessOk)));

    const kept = vi.fn();
    const removed = vi.fn();
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    oidc.addTokenListener(kept);
    oidc.addTokenListener(removed);
    oidc.removeTokenListener(removed);

    await oidc.exchangeAuthCode({
      code: 'auth_code_123',
      redirectUri: 'http://localhost:3388/callback',
      codeVerifier: 'verifier_123',
    });

    expect(kept).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
  });

  test('token requests use the injected fetch implementation', async () => {
    const calls: Array<{ endpoint: string; body?: string }> = [];
    const customFetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const endpoint = String(input);
      calls.push({ endpoint, body: init?.body?.toString() });
      if (endpoint === DISCOVERY) {
        return new Response(JSON.stringify(goodDiscovery), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(accessOk), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client', fetch: customFetch });
    const tok = await oidc.passwordGrant('user', 'pass');

    expect(tok.access_token).toBe('access.ok');
    expect(calls).toEqual([
      { endpoint: DISCOVERY, body: undefined },
      {
        endpoint: TOKEN_EP,
        body: 'grant_type=password&client_id=cashu-client&username=user&password=pass&scope=openid',
      },
    ]);
  });

  test('exchangeAuthCode throws if provider returns 400 (strict)', async () => {
    server.use(
      http.post(TOKEN_EP, () =>
        HttpResponse.json(
          { error: 'invalid_grant', error_description: 'code expired' },
          { status: 400 },
        ),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY);
    await expect(
      oidc.exchangeAuthCode({ code: 'bad', redirectUri: 'http://cb', codeVerifier: 'v' }),
    ).rejects.toThrow('OIDCAuth: code expired');
  });

  test('handleTokens throws if access_token missing', async () => {
    server.use(
      http.post(TOKEN_EP, () => HttpResponse.json({ token_type: 'Bearer' } as TokenResponse)),
    );
    const oidc = new OIDCAuth(DISCOVERY);
    await expect(
      oidc.exchangeAuthCode({ code: 'ok', redirectUri: 'http://cb', codeVerifier: 'v' }),
    ).rejects.toThrow('token response missing access_token');
  });
});

// ---------- device flow ----------
describe('OIDCAuth: device flow', () => {
  beforeEach(() => {
    server.use(
      http.get(DISCOVERY, () => HttpResponse.json(goodDiscovery)),
      http.post(DEVICE_EP, () =>
        HttpResponse.json({
          device_code: 'dev-123',
          user_code: 'UCODE-123',
          verification_uri: `${ISSUER}/device`,
          verification_uri_complete: `${ISSUER}/device?user_code=UCODE-123`,
          interval: 2,
          expires_in: 600,
        }),
      ),
    );
  });

  test('deviceStart returns device metadata', async () => {
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    const start = await oidc.deviceStart();
    expect(start.device_code).toBe('dev-123');
    expect(start.user_code).toBe('UCODE-123');
  });

  test('deviceStart rejects a non-http(s) verification_uri', async () => {
    server.use(
      http.post(DEVICE_EP, () =>
        HttpResponse.json({
          device_code: 'dev-123',
          user_code: 'UCODE-123',
          verification_uri: 'javascript:alert(1)',
          interval: 2,
          expires_in: 600,
        }),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    await expect(oidc.deviceStart()).rejects.toThrow(/verification_uri/i);
  });

  test('deviceStart rejects a non-http(s) verification_uri_complete', async () => {
    server.use(
      http.post(DEVICE_EP, () =>
        HttpResponse.json({
          device_code: 'dev-123',
          user_code: 'UCODE-123',
          verification_uri: `${ISSUER}/device`,
          verification_uri_complete: 'javascript:alert(1)',
          interval: 2,
          expires_in: 600,
        }),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    await expect(oidc.deviceStart()).rejects.toThrow(/verification_uri_complete/i);
  });

  test('startDeviceAuth clamps a non-numeric provider interval instead of hot-looping', async () => {
    server.use(
      http.post(DEVICE_EP, () =>
        HttpResponse.json({
          device_code: 'dev-123',
          user_code: 'UCODE-123',
          verification_uri: `${ISSUER}/device`,
          interval: 'not-a-number', // hostile provider: non-numeric interval
          expires_in: 600,
        }),
      ),
      http.post(TOKEN_EP, () =>
        HttpResponse.json({ access_token: 'ok', token_type: 'Bearer', expires_in: 300 }),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });

    // Capture the delay the loop would sleep for without actually waiting.
    const delays: number[] = [];
    const sleepSpy = vi
      .spyOn(oidc as unknown as { sleep: (ms: number) => Promise<void> }, 'sleep')
      .mockImplementation((ms: number) => {
        delays.push(ms);
        return Promise.resolve();
      });

    const start = await oidc.startDeviceAuth(5);
    await start.poll();

    expect(sleepSpy).toHaveBeenCalled();
    // A malformed interval must not produce a NaN (immediate) sleep.
    for (const ms of delays) {
      expect(Number.isFinite(ms)).toBe(true);
      expect(ms).toBeGreaterThanOrEqual(1000);
    }
  });

  test('startDeviceAuth: cancel() aborts polling', async () => {
    const oidc = new OIDCAuth(DISCOVERY, {
      clientId: 'cashu-client',
      scope: 'openid offline_access',
    });
    // (DEVICE_EP already stubbed in beforeEach)
    const start = await oidc.startDeviceAuth(5);
    const promise = start.poll();
    start.cancel();
    // loop checks "aborted" before sleeping, no timers needed
    await expect(promise).rejects.toThrow('device polling cancelled');
  });

  test('startDeviceAuth: cancel() ends a pending poll delay instead of waiting it out', async () => {
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    const start = await oidc.startDeviceAuth(600);
    useSleepFakeTimers();
    try {
      const promise = start.poll();
      // Let poll() reach the delay (discovery is already cached by startDeviceAuth).
      await vi.advanceTimersByTimeAsync(0);
      const timers = vi.getTimerCount();

      start.cancel();

      expect(vi.getTimerCount()).toBe(timers - 1);
      await expect(promise).rejects.toThrow('device polling cancelled');
    } finally {
      vi.useRealTimers();
    }
  });

  test('startDeviceAuth: cancel() releases a token response body that never finishes', async () => {
    // A hand-rolled stalled body (the ReadableStream global is above the declared Node floor).
    let stalled: ((r: { done: boolean }) => void) | undefined;
    const release = vi.fn(() => {
      stalled?.({ done: true });
      return Promise.resolve();
    });
    const reader = { read: () => new Promise((resolve) => (stalled = resolve)), cancel: release };
    const hung = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: () => reader, cancel: release },
    } as unknown as Response;
    const oidc = new OIDCAuth(DISCOVERY, {
      clientId: 'cashu-client',
      fetch: async (input, init) => (String(input) === TOKEN_EP ? hung : fetch(input, init)),
    });
    vi.spyOn(
      oidc as unknown as { sleep: (ms: number) => Promise<void> },
      'sleep',
    ).mockResolvedValue(undefined);

    const start = await oidc.startDeviceAuth(1);
    const promise = start.poll();
    await vi.waitFor(() => expect(stalled).toBeDefined());
    start.cancel();

    await expect(promise).rejects.toThrow('device polling cancelled');
    expect(release).toHaveBeenCalled();
  });

  test('startDeviceAuth: cancel() during the poll delay drops a token that arrives after it', async () => {
    let tokenRequests = 0;
    const onTokens = vi.fn();
    const oidc = new OIDCAuth(DISCOVERY, {
      clientId: 'cashu-client',
      onTokens,
      fetch: async (input, init) => {
        if (String(input) === TOKEN_EP) {
          tokenRequests++;
          return Response.json(accessOk);
        }
        return fetch(input, init);
      },
    });
    let wake!: () => void;
    const sleepSpy = vi
      .spyOn(oidc as unknown as { sleep: (ms: number) => Promise<void> }, 'sleep')
      .mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            wake = resolve;
          }),
      );

    const start = await oidc.startDeviceAuth(1);
    const promise = start.poll();
    // Let poll() load config and enter the pending sleep.
    await vi.waitFor(() => expect(sleepSpy).toHaveBeenCalled());

    start.cancel();
    wake();

    await expect(promise).rejects.toThrow('device polling cancelled');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onTokens).not.toHaveBeenCalled();
    // The cancelled flow stops before asking for the token at all.
    expect(tokenRequests).toBe(0);
  });

  test('startDeviceAuth: cancel() during the token request drops the token it returns', async () => {
    let releaseToken!: () => void;
    const tokenGate = new Promise<void>((resolve) => {
      releaseToken = resolve;
    });
    let tokenRequests = 0;
    server.use(
      http.post(TOKEN_EP, async () => {
        tokenRequests++;
        await tokenGate;
        return HttpResponse.json(accessOk);
      }),
    );
    const onTokens = vi.fn();
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client', onTokens });
    vi.spyOn(
      oidc as unknown as { sleep: (ms: number) => Promise<void> },
      'sleep',
    ).mockResolvedValue(undefined);

    const start = await oidc.startDeviceAuth(1);
    const promise = start.poll();
    await vi.waitFor(() => expect(tokenRequests).toBe(1));

    start.cancel();
    releaseToken();

    await expect(promise).rejects.toThrow('device polling cancelled');
    await Promise.resolve();
    expect(onTokens).not.toHaveBeenCalled();
  });

  test('cancel settles a poll even when its fetch ignores cancellation', async () => {
    let release!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let markStarted!: () => void;
    const tokenStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let tokenSignal: AbortSignal | null | undefined;
    const onTokens = vi.fn();
    const oidc = new OIDCAuth(DISCOVERY, {
      onTokens,
      fetch: async (input, init) => {
        if (String(input) === TOKEN_EP) {
          tokenSignal = init?.signal;
          markStarted();
          return response;
        }
        return fetch(input, init);
      },
    });
    vi.spyOn(
      oidc as unknown as { sleep: (ms: number) => Promise<void> },
      'sleep',
    ).mockResolvedValue(undefined);
    const start = await oidc.startDeviceAuth(1);
    let outcome: unknown;
    const pending = start.poll().then(
      (t) => {
        outcome = t;
        return t;
      },
      (err: unknown) => {
        outcome = err;
      },
    );
    await tokenStarted;
    start.cancel();
    try {
      await vi.waitFor(() => expect(outcome).toBeInstanceOf(CTSError));
      expect(tokenSignal?.aborted).toBe(true);
    } finally {
      release(Response.json(accessOk));
      await pending;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(onTokens).not.toHaveBeenCalled();
  });

  test('cancel clears every concurrently sleeping poll', async () => {
    const oidc = new OIDCAuth(DISCOVERY);
    const start = await oidc.startDeviceAuth(600);
    useSleepFakeTimers();
    try {
      const pending = [start.poll(), start.poll()].map((p) => p.catch((err: unknown) => err));
      await vi.advanceTimersByTimeAsync(0);
      const timers = vi.getTimerCount();
      start.cancel();
      expect(vi.getTimerCount()).toBe(timers - 2);
      for (const result of await Promise.all(pending)) expect(result).toBeInstanceOf(CTSError);
    } finally {
      vi.useRealTimers();
    }
  });

  test('deviceStart throws if provider lacks device_authorization_endpoint', async () => {
    server.use(
      http.get(DISCOVERY, () =>
        HttpResponse.json({
          issuer: ISSUER,
          token_endpoint: TOKEN_EP,
          authorization_endpoint: AUTH_EP,
        }),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY);
    await expect(oidc.deviceStart()).rejects.toThrow(
      'provider lacks device_authorization_endpoint',
    );
  });
});

// ---------- misc ----------
describe('OIDCAuth: misc coverage', () => {
  test('toForm encodes spaces as +', async () => {
    const oidc = new OIDCAuth('http://fake/.well-known/openid-configuration');
    const out: string = oidc['toForm']({ a: 'has space', b: 'has+plus' });
    expect(out).toBe('a=has+space&b=has%2Bplus');
  });

  test('postFormLoose returns network_error on fetch failure', async () => {
    const DISCOVERY = 'http://oidc/.well-known/openid-configuration';
    const TOKEN = 'http://oidc/token';

    // Reuse the suite-level server. Do NOT call setupServer/listen here.
    server.use(
      // Discovery needed for loadConfig()
      http.get(DISCOVERY, () => HttpResponse.json({ token_endpoint: TOKEN })),
      // Simulate a network error at the token endpoint
      http.post(TOKEN, () => HttpResponse.error()),
    );

    const oidc = new OIDCAuth(DISCOVERY);
    await oidc.loadConfig();

    // Call the private method to hit the "loose" path
    const res = await oidc['postFormLoose'](TOKEN, 'grant_type=password');
    expect(res).toEqual({
      error: 'network_error',
      error_description: expect.any(String),
    });
  });

  test('loadConfig warns on bad JSON and throws for missing token_endpoint', async () => {
    const DISCOVERY = 'http://oidc/.well-known/openid-configuration';

    // Reuse global server; just override this route for this test
    server.use(http.get(DISCOVERY, () => new HttpResponse('{not-json', { status: 200 })));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const oidc = new OIDCAuth(DISCOVERY, { logger: console });

    await expect(oidc.loadConfig()).rejects.toThrow('OIDCAuth: invalid discovery document');
    expect(warn).toHaveBeenCalled(); // "OIDCAuth: bad discovery JSON"
    warn.mockRestore();
  });

  test('buildAuthCodeUrl throws if discovery lacks authorization_endpoint', async () => {
    const DISCOVERY = 'http://oidc/.well-known/openid-configuration';

    // Discovery without authorization_endpoint
    server.use(
      http.get(DISCOVERY, () => HttpResponse.json({ token_endpoint: 'http://oidc/token' })),
    );

    const oidc = new OIDCAuth(DISCOVERY);
    await expect(
      oidc.buildAuthCodeUrl({
        redirectUri: 'http://cb',
        codeChallenge: 'x',
      }),
    ).rejects.toThrow('discovery lacks authorization_endpoint');
  });
});

// --- setClient / setScope trivial branches
test('setClient + setScope update internals', async () => {
  const DISCOVERY = 'http://oidc/.well-known/openid-configuration';
  const TOKEN = 'http://oidc/token';
  server.use(http.get(DISCOVERY, () => HttpResponse.json({ token_endpoint: TOKEN })));
  const oidc = new OIDCAuth(DISCOVERY, { clientId: 'orig', scope: 'openid' });
  oidc.setClient('new-client');
  oidc.setScope('openid offline_access');
  const bodies: string[] = [];
  server.use(
    http.post(TOKEN, async ({ request }) => {
      bodies.push(await request.text());
      return HttpResponse.json({ access_token: 'ok' });
    }),
  );
  // trigger a call that uses client_id/scope
  await oidc.passwordGrant('u', 'p');
  expect(bodies[0]).toContain('client_id=new-client');
  expect(bodies[0]).toContain('scope=openid+offline_access');
});

// --- postFormStrict: 200 but bad JSON (warn path) returns {}
test('postFormStrict returns {} on 200 with bad JSON and logs warn', async () => {
  const DISCOVERY = 'http://oidc/.well-known/openid-configuration';
  const TOKEN = 'http://oidc/token';
  server.use(http.get(DISCOVERY, () => HttpResponse.json({ token_endpoint: TOKEN })));

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const oidc = new OIDCAuth(DISCOVERY, { logger: console });
  await oidc.loadConfig();

  server.use(http.post(TOKEN, () => new HttpResponse('{bad', { status: 200 })));
  const res = await oidc['postFormStrict'](TOKEN, 'grant_type=refresh_token');
  expect(res).toEqual({});
  expect(warn).toHaveBeenCalled(); // "bad JSON (strict)"

  warn.mockRestore();
});

test('postFormLoose logs warn on bad JSON and returns {}', async () => {
  const DISCOVERY = 'http://oidc/.well-known/openid-configuration';
  const TOKEN = 'http://oidc/token';
  const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
  server.use(
    http.get(DISCOVERY, () =>
      HttpResponse.json({ token_endpoint: TOKEN, authorization_endpoint: 'http://oidc/auth' }),
    ),
    // Return invalid JSON body to trigger warn path
    http.post(TOKEN, () => new HttpResponse('{not-json', { status: 200 })),
  );
  const o = new OIDCAuth(DISCOVERY, { logger });
  await o.loadConfig();
  const res = await o['postFormLoose'](TOKEN, 'grant_type=device_code');
  expect(logger.warn).toHaveBeenCalledWith('OIDCAuth: bad JSON (loose)', expect.any(Object));
  expect(res).toEqual({}); // parse failed → json is undefined → returns {}
});

test('startDeviceAuth.poll handles slow_down by increasing delay', async () => {
  useSleepFakeTimers();
  try {
    const DISCOVERY = 'http://oidc/.well-known/openid-configuration';
    const TOKEN = 'http://oidc/token';
    const DEVICE = 'http://oidc/device';
    let polls = 0;
    server.use(
      http.get(DISCOVERY, () =>
        HttpResponse.json({
          token_endpoint: TOKEN,
          device_authorization_endpoint: DEVICE,
          authorization_endpoint: 'http://oidc/auth',
        }),
      ),
      http.post(DEVICE, () =>
        HttpResponse.json({
          device_code: 'dev-xyz',
          user_code: 'UCODE-1',
          verification_uri: 'http://oidc/device',
          interval: 2, // start interval
          expires_in: 600,
        }),
      ),
      http.post(TOKEN, () => {
        polls++;
        if (polls === 1) {
          // first POST -> slow_down
          return HttpResponse.json({ error: 'slow_down', error_description: 'too fast' });
        }
        // second POST -> success
        return HttpResponse.json({ access_token: 'ok', token_type: 'Bearer', expires_in: 300 });
      }),
    );
    const o = new OIDCAuth(DISCOVERY);
    const sleep = spyOnSleep(o);
    const start = await o.startDeviceAuth(1); // max(2,1)=2 initial delay
    const p = start.poll();
    // 1st sleep: 2s → POST → slow_down
    await untilSleep(sleep, 1);
    await vi.advanceTimersByTimeAsync(2000);
    // slow_down bumps delay to max(2+5, 2*2) = 7s
    // 2nd sleep: 7s → POST → success
    await untilSleep(sleep, 2);
    await vi.advanceTimersByTimeAsync(7000);
    const tok = await p;
    expect(tok.access_token).toBe('ok');
    expect(polls).toBe(2);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([2000, 7000]);
  } finally {
    vi.useRealTimers();
  }
});

describe('OIDCAuth: startDeviceAuth.poll compact mix', () => {
  test('slow_down then pending then success with correct delay bump', async () => {
    useSleepFakeTimers();
    try {
      const DISC = 'http://oidc/.well-known/openid-configuration';
      const TOKEN = 'http://oidc/token';
      const DEVICE = 'http://oidc/device';
      let polls = 0;

      server.use(
        http.get(DISC, () =>
          HttpResponse.json({
            token_endpoint: TOKEN,
            device_authorization_endpoint: DEVICE,
            authorization_endpoint: 'http://oidc/auth',
          }),
        ),
        http.post(DEVICE, () =>
          HttpResponse.json({
            device_code: 'dev',
            user_code: 'UCODE',
            verification_uri: 'http://oidc/device',
            interval: 1, // initial delay
            expires_in: 600,
          }),
        ),
        http.post(TOKEN, () => {
          polls++;
          if (polls === 1)
            return HttpResponse.json({ error: 'slow_down', error_description: 'too fast' });
          if (polls === 2)
            return HttpResponse.json({ error: 'authorization_pending', error_description: 'wait' });
          return HttpResponse.json({ access_token: 'ok' });
        }),
      );

      const o = new OIDCAuth(DISC);
      const sleep = spyOnSleep(o);
      const start = await o.startDeviceAuth(1);
      const p = start.poll();

      await untilSleep(sleep, 1);
      await vi.advanceTimersByTimeAsync(1000); // slow_down → delay becomes max(1+5, 2)=6
      await untilSleep(sleep, 2);
      await vi.advanceTimersByTimeAsync(6000); // authorization_pending, keep 6
      await untilSleep(sleep, 3);
      await vi.advanceTimersByTimeAsync(6000); // success

      const tok = await p;
      expect(tok.access_token).toBe('ok');
      expect(polls).toBe(3);
      expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 6000, 6000]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('OIDCAuth: startDeviceAuth uses caller interval when provider omits it', () => {
  test('initial delay = caller interval if start.interval is undefined', async () => {
    useSleepFakeTimers();
    try {
      const DISC = 'http://oidc/.well-known/openid-configuration';
      const TOKEN = 'http://oidc/token';
      const DEVICE = 'http://oidc/device';

      server.use(
        http.get(DISC, () =>
          HttpResponse.json({
            token_endpoint: TOKEN,
            device_authorization_endpoint: DEVICE,
            authorization_endpoint: 'http://oidc/auth',
          }),
        ),
        http.post(DEVICE, () =>
          HttpResponse.json({
            device_code: 'dev-x',
            user_code: 'UCODE-X',
            verification_uri: 'http://oidc/device',
            // no interval here
            expires_in: 600,
          }),
        ),
        http.post(TOKEN, () => HttpResponse.json({ access_token: 'ok' })),
      );

      const o = new OIDCAuth(DISC);
      const start = await o.startDeviceAuth(2); // expect initial wait to be 2s
      const p = start.poll();

      await vi.advanceTimersByTimeAsync(2000);
      const tok = await p;
      expect(tok.access_token).toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('OIDCAuth: postFormLoose minimal success', () => {
  test('returns parsed JSON on 200 and logs debug', async () => {
    const DISC = 'http://oidc/.well-known/openid-configuration';
    const TOKEN = 'http://oidc/token';
    const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;

    server.use(
      http.get(DISC, () => HttpResponse.json({ token_endpoint: TOKEN })),
      http.post(TOKEN, () => HttpResponse.json({ ok: true })),
    );

    const o = new OIDCAuth(DISC, { logger });
    await o.loadConfig();
    const res = await o['postFormLoose'](TOKEN, 'grant_type=x');
    expect(res).toEqual({ ok: true });
    expect(logger.debug).toHaveBeenCalledWith('OIDCAuth Response', { status: 200 });
  });
});

// 1) setScope(undefined) resets to 'openid'  ,  covers the nullish-coalesce branch in setScope
test('setScope(undefined) resets scope to openid', async () => {
  const DISC = 'http://oidc/.well-known/openid-configuration';
  const TOKEN = 'http://oidc/token';
  server.use(http.get(DISC, () => HttpResponse.json({ token_endpoint: TOKEN })));
  const bodies: string[] = [];
  server.use(
    http.post(TOKEN, async ({ request }) => {
      bodies.push(await request.text());
      return HttpResponse.json({ access_token: 'ok' });
    }),
  );

  const o = new OIDCAuth(DISC, { scope: 'email profile' });
  o.setScope(undefined);
  await o.passwordGrant('u', 'p');

  expect(bodies[0]).toContain('scope=openid');
});

// 2) loadConfig, 200 with empty body  ,  covers the "text ? ... : undefined" parse branch
test('loadConfig throws on 200 with empty body', async () => {
  const DISC = 'http://oidc/.well-known/openid-configuration';
  server.use(http.get(DISC, () => new HttpResponse('', { status: 200 })));
  const o = new OIDCAuth(DISC);
  await expect(o.loadConfig()).rejects.toThrow('OIDCAuth: invalid discovery document');
});

// 4) postFormStrict, non 2xx with no JSON  ,  forces the "HTTP <status>" fallback message
test('postFormStrict throws HTTP <status> when non 2xx and no JSON', async () => {
  const DISC = 'http://oidc/.well-known/openid-configuration';
  const TOKEN = 'http://oidc/token';
  server.use(
    http.get(DISC, () => HttpResponse.json({ token_endpoint: TOKEN })),
    http.post(TOKEN, () => new HttpResponse('', { status: 502 })),
  );
  const o = new OIDCAuth(DISC);
  await o.loadConfig();
  await expect(o['postFormStrict'](TOKEN, 'grant_type=x')).rejects.toThrow('OIDCAuth: HTTP 502');
});

// ---------- request policy ----------
describe('OIDCAuth: request policy', () => {
  afterEach(() => vi.restoreAllMocks());
  const DISC = 'http://oidc/.well-known/openid-configuration';
  const TOKEN = 'http://oidc/token';
  const OVERSIZED = String(8_388_608 + 1);

  /**
   * Fetch stub that records each request init and answers with the given body per endpoint.
   */
  function captureFetch(
    bodies: Record<string, string>,
    headers: Record<string, string> = {},
  ): { fetch: typeof fetch; inits: Array<RequestInit | undefined> } {
    const inits: Array<RequestInit | undefined> = [];
    const stub = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      inits.push(init);
      return new Response(bodies[String(input)], {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...headers },
      });
    }) as typeof fetch;
    return { fetch: stub, inits };
  }

  test('token endpoint requests fail rather than follow a redirect', async () => {
    const DEVICE = 'http://oidc/device';
    const { fetch, inits } = captureFetch({
      [DISC]: JSON.stringify({ token_endpoint: TOKEN, device_authorization_endpoint: DEVICE }),
      [DEVICE]: JSON.stringify({
        device_code: 'dev',
        user_code: 'U',
        verification_uri: 'http://oidc/verify',
      }),
      [TOKEN]: JSON.stringify({ access_token: 'ok' }),
    });
    const oidc = new OIDCAuth(DISC, { fetch });
    vi.spyOn(oidc as unknown as { sleep: () => Promise<void> }, 'sleep').mockResolvedValue();

    await oidc.passwordGrant('user', 'pass'); // strict path
    await (await oidc.startDeviceAuth(0)).poll(); // strict start, loose poll

    const posts = inits.filter((i) => i?.method === 'POST');
    expect(posts).toHaveLength(3);
    for (const init of posts) expect(init?.redirect).toBe('error');
  });

  test('loadConfig rejects a discovery response larger than the body cap', async () => {
    const { fetch } = captureFetch(
      { [DISC]: JSON.stringify({ token_endpoint: TOKEN }) },
      { 'Content-Length': OVERSIZED },
    );
    const oidc = new OIDCAuth(DISC, { fetch });
    await expect(oidc.loadConfig()).rejects.toThrow('OIDCAuth: response body exceeds');
  });

  test.each([
    ['an Error', new Error('socket closed')],
    ['a non-Error value', 'socket closed'],
  ])('a body read that throws %s surfaces as a prefixed CTSError', async (_name, thrownByRead) => {
    const fetch = (async () => {
      const res = new Response('{}', { status: 200 });
      Object.defineProperty(res, 'body', {
        get() {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- the non-Error arm is the case under test
          throw thrownByRead;
        },
      });
      return res;
    }) as typeof globalThis.fetch;
    const oidc = new OIDCAuth(DISC, { fetch });
    const thrown = await oidc.loadConfig().catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(CTSError);
    expect((thrown as Error).message).toBe('OIDCAuth: socket closed');
  });

  test('postFormStrict rejects a token response larger than the body cap', async () => {
    const { fetch } = captureFetch(
      { [TOKEN]: JSON.stringify({ access_token: 'ok' }) },
      { 'Content-Length': OVERSIZED },
    );
    const oidc = new OIDCAuth(DISC, { fetch });
    await expect(oidc['postFormStrict'](TOKEN, 'grant_type=x')).rejects.toThrow(
      'OIDCAuth: response body exceeds',
    );
  });

  test('postFormLoose reports a response larger than the body cap as a network error', async () => {
    const { fetch } = captureFetch(
      { [TOKEN]: JSON.stringify({ access_token: 'ok' }) },
      { 'Content-Length': OVERSIZED },
    );
    const oidc = new OIDCAuth(DISC, { fetch });
    const res = await oidc['postFormLoose'](TOKEN, 'grant_type=x');
    expect(res).toMatchObject({ error: 'network_error' });
  });

  /**
   * Fetch stub whose request to `hang` never answers until its signal aborts.
   */
  function hangOn(hang: string, bodies: Record<string, string> = {}): typeof fetch {
    return async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input) !== hang) return new Response(bodies[String(input)], { status: 200 });
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    };
  }

  test('loadConfig times out when discovery never answers', async () => {
    const oidc = new OIDCAuth(DISC, { fetch: hangOn(DISC), requestTimeout: 20 });
    await expect(oidc.loadConfig()).rejects.toThrow('OIDCAuth: request timed out after 20ms');
  });

  test('a token request times out when its body never finishes', async () => {
    let stalled: ((r: { done: boolean }) => void) | undefined;
    const release = vi.fn(() => {
      stalled?.({ done: true });
      return Promise.resolve();
    });
    const reader = { read: () => new Promise((resolve) => (stalled = resolve)), cancel: release };
    const hung = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: () => reader, cancel: release },
    } as unknown as Response;
    const { fetch: answer } = captureFetch({ [DISC]: JSON.stringify({ token_endpoint: TOKEN }) });
    const oidc = new OIDCAuth(DISC, {
      fetch: async (input, init) => (String(input) === TOKEN ? hung : answer(input, init)),
      requestTimeout: 20,
    });

    await expect(oidc.passwordGrant('user', 'pass')).rejects.toThrow(
      'OIDCAuth: request timed out after 20ms',
    );
    expect(release).toHaveBeenCalled();
  });

  test('device polling fails once a token request times out', async () => {
    const DEVICE = 'http://oidc/device';
    const fetch = hangOn(TOKEN, {
      [DISC]: JSON.stringify({ token_endpoint: TOKEN, device_authorization_endpoint: DEVICE }),
      [DEVICE]: JSON.stringify({
        device_code: 'dev',
        user_code: 'U',
        verification_uri: 'http://oidc/verify',
      }),
    });
    const oidc = new OIDCAuth(DISC, { fetch, requestTimeout: 20 });
    vi.spyOn(oidc as unknown as { sleep: () => Promise<void> }, 'sleep').mockResolvedValue();

    const start = await oidc.startDeviceAuth(0);
    await expect(start.poll()).rejects.toThrow('request timed out after 20ms');
  });

  test('a token poll with an already-aborted signal is never sent', async () => {
    let sent = false;
    const fetch = (async (_input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      if (init?.signal?.aborted) throw new Error('aborted');
      sent = true;
      return new Response('{}', { status: 200 });
    }) as typeof globalThis.fetch;
    const oidc = new OIDCAuth(DISC, { fetch });
    const ac = new AbortController();
    ac.abort();

    const res = await oidc['postFormLoose'](TOKEN, 'grant_type=x', ac.signal);
    expect(res).toMatchObject({ error: 'network_error' });
    expect(sent).toBe(false);
  });

  test.each([0, -1, Number.NaN, '5' as unknown as number])(
    'rejects requestTimeout %s',
    (requestTimeout) => {
      expect(() => new OIDCAuth(DISC, { requestTimeout })).toThrow(
        'OIDCAuth: requestTimeout must be a positive number',
      );
    },
  );

  test('sleep keeps the scheduled delay within the timer range', async () => {
    const delays: number[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      cb();
      return 0;
    }) as unknown as typeof setTimeout);
    const oidc = new OIDCAuth(DISC);

    await oidc['sleep'](2_147_484 * 1000);
    await oidc['sleep'](1000);

    expect(delays).toEqual([2_147_483_647, 1000]);
  });

  test('startDeviceAuth keeps an oversized provider interval within the timer range', async () => {
    const DEVICE = 'http://oidc/device';
    const { fetch } = captureFetch({
      [DISC]: JSON.stringify({ token_endpoint: TOKEN, device_authorization_endpoint: DEVICE }),
      [DEVICE]: JSON.stringify({
        device_code: 'dev',
        user_code: 'UCODE',
        verification_uri: 'http://oidc/verify',
        interval: 2_147_484,
      }),
      [TOKEN]: JSON.stringify({ access_token: 'ok' }),
    });
    const delays: number[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      cb();
      return 0;
    }) as unknown as typeof setTimeout);
    // The stub fires every timer at once, so keep the request timeout out of it.
    const oidc = new OIDCAuth(DISC, { fetch, requestTimeout: Infinity });

    const start = await oidc.startDeviceAuth();
    await start.poll();

    expect(delays.length).toBeGreaterThan(0);
    for (const ms of delays) expect(ms).toBeLessThanOrEqual(2_147_483_647);
  });

  test.each([
    ['a non-numeric caller interval falls back to the default', 'abc' as unknown as number, 5000],
    ['a huge caller interval stays within the timer range', 2_147_484, 2_147_483_647],
  ])('startDeviceAuth: %s', async (_name, intervalSec, expectedMs) => {
    const DEVICE = 'http://oidc/device';
    const { fetch } = captureFetch({
      [DISC]: JSON.stringify({ token_endpoint: TOKEN, device_authorization_endpoint: DEVICE }),
      [DEVICE]: JSON.stringify({
        device_code: 'dev',
        user_code: 'U',
        verification_uri: 'http://oidc/verify',
      }),
      [TOKEN]: JSON.stringify({ access_token: 'ok' }),
    });
    const delays: number[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      cb();
      return 0;
    }) as unknown as typeof setTimeout);
    // The stub fires every timer at once, so keep the request timeout out of it.
    const oidc = new OIDCAuth(DISC, { fetch, requestTimeout: Infinity });

    await (await oidc.startDeviceAuth(intervalSec)).poll();

    expect(delays).toEqual([expectedMs]);
  });

  test('buildAuthCodeUrl rejects a PKCE method other than S256', async () => {
    const { fetch } = captureFetch({
      [DISC]: JSON.stringify({ token_endpoint: TOKEN, authorization_endpoint: 'http://oidc/auth' }),
    });
    const oidc = new OIDCAuth(DISC, { fetch });
    await expect(
      oidc.buildAuthCodeUrl({
        redirectUri: 'http://localhost/cb',
        codeChallenge: 'challenge',
        codeChallengeMethod: 'plain' as unknown as 'S256',
      }),
    ).rejects.toThrow('OIDCAuth: only the S256 PKCE method is supported');
  });
});

// ---------- endpoint schemes ----------
describe('OIDCAuth: endpoint schemes', () => {
  const SECURE_BASE = 'https://oidc.local';
  const SECURE_DISCOVERY = `${SECURE_BASE}/.well-known/openid-configuration`;
  const secureDiscovery: OIDCConfig = {
    issuer: ISSUER,
    token_endpoint: `${SECURE_BASE}/token`,
    device_authorization_endpoint: `${SECURE_BASE}/device`,
    authorization_endpoint: `${SECURE_BASE}/auth`,
  };

  test('loadConfig rejects a token_endpoint that is not http(s)', async () => {
    server.use(
      http.get(DISCOVERY, () =>
        HttpResponse.json({ ...goodDiscovery, token_endpoint: 'javascript:alert(1)' }),
      ),
    );
    await expect(new OIDCAuth(DISCOVERY).loadConfig()).rejects.toThrow(
      'OIDCAuth: token_endpoint must be an http(s) URL',
    );
  });

  test('only a plain http discovery URL lifts the https rule', () => {
    expect(new OIDCAuth(DISCOVERY)['secureDiscovery']).toBe(false);
    expect(new OIDCAuth(SECURE_DISCOVERY)['secureDiscovery']).toBe(true);
    expect(new OIDCAuth('not a url')['secureDiscovery']).toBe(true);
  });

  test('an https discovery document must not name an http token_endpoint', async () => {
    server.use(
      http.get(SECURE_DISCOVERY, () =>
        HttpResponse.json({ ...secureDiscovery, token_endpoint: TOKEN_EP }),
      ),
    );
    await expect(new OIDCAuth(SECURE_DISCOVERY).loadConfig()).rejects.toThrow(
      'OIDCAuth: token_endpoint must be https when discovery is https',
    );
    // The scheme is read as fetch reads it: any case, and without the whitespace a URL drops.
    for (const spelling of ['HTTPS:', ' https:', 'ht\ttps:']) {
      const url = SECURE_DISCOVERY.replace('https:', spelling);
      await expect(new OIDCAuth(url).loadConfig()).rejects.toThrow(
        'OIDCAuth: token_endpoint must be https when discovery is https',
      );
    }
  });

  test('an https discovery document with https endpoints loads', async () => {
    server.use(http.get(SECURE_DISCOVERY, () => HttpResponse.json(secureDiscovery)));
    const cfg = await new OIDCAuth(SECURE_DISCOVERY).loadConfig();
    expect(cfg.token_endpoint).toBe(`${SECURE_BASE}/token`);
  });

  test('deviceStart refuses an http device endpoint named by https discovery', async () => {
    server.use(
      http.get(SECURE_DISCOVERY, () =>
        HttpResponse.json({ ...secureDiscovery, device_authorization_endpoint: DEVICE_EP }),
      ),
    );
    const oidc = new OIDCAuth(SECURE_DISCOVERY, { clientId: 'cashu-client' });
    await expect(oidc.deviceStart()).rejects.toThrow(
      'OIDCAuth: device_authorization_endpoint must be https when discovery is https',
    );
  });

  test.each(['verification_uri', 'verification_uri_complete'] as const)(
    'deviceStart refuses an http %s from https discovery',
    async (field) => {
      const links = {
        verification_uri: `${SECURE_BASE}/verify`,
        verification_uri_complete: `${SECURE_BASE}/verify?user_code=UCODE-123`,
      };
      links[field] = links[field].replace('https:', 'http:');
      server.use(
        http.get(SECURE_DISCOVERY, () => HttpResponse.json(secureDiscovery)),
        http.post(`${SECURE_BASE}/device`, () =>
          HttpResponse.json({ device_code: 'dev-123', user_code: 'UCODE-123', ...links }),
        ),
      );
      const oidc = new OIDCAuth(SECURE_DISCOVERY, { clientId: 'cashu-client' });
      await expect(oidc.deviceStart()).rejects.toThrow(
        `OIDCAuth: ${field} must be https when discovery is https`,
      );
    },
  );

  test('deviceStart returns https verification links from https discovery', async () => {
    const links = {
      verification_uri: `${SECURE_BASE}/verify`,
      verification_uri_complete: `${SECURE_BASE}/verify?user_code=UCODE-123`,
    };
    server.use(
      http.get(SECURE_DISCOVERY, () => HttpResponse.json(secureDiscovery)),
      http.post(`${SECURE_BASE}/device`, () =>
        HttpResponse.json({ device_code: 'dev-123', user_code: 'UCODE-123', ...links }),
      ),
    );
    const start = await new OIDCAuth(SECURE_DISCOVERY, { clientId: 'cashu-client' }).deviceStart();
    expect(start.verification_uri).toBe(links.verification_uri);
    expect(start.verification_uri_complete).toBe(links.verification_uri_complete);
  });

  test('deviceStart refuses a device endpoint that is not http(s)', async () => {
    server.use(
      http.get(DISCOVERY, () =>
        HttpResponse.json({ ...goodDiscovery, device_authorization_endpoint: 'ftp://x' }),
      ),
    );
    const oidc = new OIDCAuth(DISCOVERY, { clientId: 'cashu-client' });
    await expect(oidc.deviceStart()).rejects.toThrow(
      'OIDCAuth: device_authorization_endpoint must be an http(s) URL',
    );
  });

  test('buildAuthCodeUrl refuses an http authorization endpoint named by https discovery', async () => {
    server.use(
      http.get(SECURE_DISCOVERY, () =>
        HttpResponse.json({ ...secureDiscovery, authorization_endpoint: AUTH_EP }),
      ),
    );
    const oidc = new OIDCAuth(SECURE_DISCOVERY, { clientId: 'cashu-client' });
    await expect(
      oidc.buildAuthCodeUrl({ redirectUri: 'http://localhost/cb', codeChallenge: 'c' }),
    ).rejects.toThrow('OIDCAuth: authorization_endpoint must be https when discovery is https');
  });
});
