import { type Client, Server, WebSocket } from 'mock-socket';
import { vi, test, describe, expect, afterAll } from 'vitest';

import { WSConnection } from '../../src';
import type { Logger } from '../../src';
import { injectMockWebSocket } from '../_mock-websocket';

injectMockWebSocket(WebSocket);

const fakeUrl = 'ws://localhost:3338/v1/ws';
const server = new Server(fakeUrl, { mock: false });

function createLogger() {
  const logger: Logger = {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    log: vi.fn(),
  };
  return logger;
}

afterAll(() => {
  injectMockWebSocket(WebSocket);
});

async function waitForSubscription(
  conn: WSConnection,
  subId: string,
  timeoutMs = 200,
): Promise<void> {
  const startedAt = Date.now();

  while (!conn.activeSubscriptions.includes(subId)) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for subscription ${subId}`);
    }
    await new Promise((res) => setTimeout(res, 0));
  }
}

describe('testing WSConnection', () => {
  test('connecting...', async () => {
    const connectionSpy = vi.fn();
    server.on('connection', connectionSpy);
    const conn = new WSConnection(fakeUrl);
    await conn.connect();
    expect(connectionSpy).toHaveBeenCalled();
  });
  test('requesting subscription', async () => {
    const messagePromise = new Promise<string>((res) => {
      server.on('connection', (socket) => {
        socket.on('message', (m) => {
          res(m.toString());
        });
      });
    });
    const conn = new WSConnection(fakeUrl);
    await conn.connect();

    const callback = vi.fn();
    const errorCallback = vi.fn();
    conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: ['12345'] },
      callback,
      errorCallback,
    );
    const message = await messagePromise;
    expect(JSON.parse(message)).toMatchObject({
      jsonrpc: '2.0',
      method: 'subscribe',
      params: { kind: 'bolt11_mint_quote', filters: ['12345'] },
    });
  });
  test('throws if socket not open on createSubscription', async () => {
    const conn = new WSConnection(fakeUrl); // No connect() called
    const callback = vi.fn();
    const errorCallback = vi.fn();
    expect(() => {
      conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['123'] },
        callback,
        errorCallback,
      );
    }).toThrow('Socket is not open');
    expect(errorCallback).not.toHaveBeenCalled(); // No soft callback invocation
  });
  test('unsubscribing', async () => {
    let wsSocket: Client;
    const conn = new WSConnection(fakeUrl);
    const connected = new Promise<void>((res) => {
      server.on('connection', (socket) => {
        wsSocket = socket;
        res();
      });
    });
    await conn.connect();
    await connected;
    const callback = vi.fn();
    const errorCallback = vi.fn();
    const subId = conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: ['123'] },
      callback,
      errorCallback,
    );
    await new Promise<void>((res) => {
      wsSocket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          const message = `{"jsonrpc": "2.0", "result": {"status": "OK", "subId": "${parsed.params.subId}"}, "id": ${parsed.id}}`;
          wsSocket.send(message);
          res();
        }
      });
    });
    await waitForSubscription(conn, subId);

    const message = await new Promise((res) => {
      wsSocket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'unsubscribe') res(parsed);
      });
      conn.cancelSubscription(subId, callback);
    });
    expect(message).toMatchObject({ jsonrpc: '2.0', method: 'unsubscribe' });
  });
  test('handing a notification', async () => {
    server.on('connection', (socket) => {
      socket.on('message', (m) => {
        try {
          const parsed = JSON.parse(m.toString());
          if (parsed.method === 'subscribe') {
            const message = `{"jsonrpc": "2.0", "result": {"status": "OK", "subId": "${parsed.params.subId}"}, "id": ${parsed.id}}`;
            socket.send(message);
            setTimeout(() => {
              const message = `{"jsonrpc": "2.0", "method": "subscribe", "params": {"subId": "${parsed.params.subId}", "payload": {"quote": "123", "request": "456", "paid": true, "expiry": 123}}}`;
              socket.send(message);
            }, 500);
          }
        } catch {
          console.log('Server parsing failed...');
        }
      });
    });
    const conn = new WSConnection(fakeUrl);
    await conn.connect();

    const payload = await new Promise((res) => {
      const callback = vi.fn((p: any) => {
        res(p);
      });
      const errorCallback = vi.fn();
      conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['123'] },
        callback,
        errorCallback,
      );
    });
    expect(payload).toMatchObject({ quote: '123', request: '456', paid: true, expiry: 123 });
  });
  test('a notification carrying a u64 amount arrives without rounding', async () => {
    server.on('connection', (socket) => {
      socket.on('message', (m) => {
        try {
          const parsed = JSON.parse(m.toString());
          if (parsed.method === 'subscribe') {
            socket.send(
              `{"jsonrpc": "2.0", "result": {"status": "OK", "subId": "${parsed.params.subId}"}, "id": ${parsed.id}}`,
            );
            setTimeout(() => {
              socket.send(
                `{"jsonrpc": "2.0", "method": "subscribe", "params": {"subId": "${parsed.params.subId}", "payload": {"quote": "u64", "amount": 18446744073709551615}}}`,
              );
            }, 100);
          }
        } catch {
          console.log('Server parsing failed...');
        }
      });
    });
    const conn = new WSConnection(fakeUrl);
    await conn.connect();

    const payload = await new Promise<{ amount: unknown }>((res) => {
      conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['u64'] },
        (p: { amount: unknown }) => res(p),
        vi.fn(),
      );
    });
    expect(payload.amount).toBe(18446744073709551615n);
  });
});

describe('WSConnection – socket-not-open paths', () => {
  test('sendRequest unsubscribe returns silently when socket not open', () => {
    const conn = new WSConnection(fakeUrl);
    expect(() => conn.sendRequest('unsubscribe', { subId: 'test' })).not.toThrow();
  });

  test('sendRequest subscribe throws when socket not open', () => {
    const conn = new WSConnection(fakeUrl);
    expect(() =>
      conn.sendRequest('subscribe', { subId: 'test', kind: 'bolt11_mint_quote', filters: [] }),
    ).toThrow('Socket not open');
  });
});

describe('WSConnection – close and lifecycle', () => {
  test('setLogger replaces the active logger', () => {
    const logger = createLogger();
    const conn = new WSConnection(fakeUrl);

    conn.setLogger(logger);
    expect(() =>
      conn.sendRequest('subscribe', { subId: 'test', kind: 'bolt11_mint_quote', filters: [] }),
    ).toThrow('Socket not open');
    expect(logger.error).toHaveBeenCalledWith('Attempted sendRequest, but socket was not open');
  });

  test('connect can retry after the WebSocket constructor throws', async () => {
    let first = true;
    class FlakyWebSocket extends WebSocket {
      constructor(url: string | URL) {
        if (first) {
          first = false;
          throw new Error('ctor boom');
        }
        super(url);
      }
    }

    injectMockWebSocket(FlakyWebSocket);
    let conn: WSConnection | undefined;
    try {
      conn = new WSConnection(fakeUrl);
      await expect(conn.connect()).rejects.toThrow('ctor boom');
      await expect(conn.connect()).resolves.toBeUndefined();
    } finally {
      conn?.close();
      injectMockWebSocket(WebSocket);
    }
  });

  test('connect can retry when the constructor throws on a reconnect after a remote close', async () => {
    const url = 'ws://localhost:3354/v1/ws';
    const srv = new Server(url, { mock: false });
    let throwNext = false;
    class FlakyWebSocket extends WebSocket {
      constructor(wsUrl: string | URL) {
        if (throwNext) {
          throwNext = false;
          throw new Error('ctor boom');
        }
        super(wsUrl);
      }
    }

    injectMockWebSocket(FlakyWebSocket);
    let conn: WSConnection | undefined;
    try {
      conn = new WSConnection(url);
      const accepted = new Promise<Client>((res) => srv.on('connection', res));
      await conn.connect();
      const serverSocket = await accepted;
      const closed = new Promise<void>((res) => conn?.onClose(() => res()));
      serverSocket.close();
      await closed;

      throwNext = true;
      await expect(conn.connect()).rejects.toThrow('ctor boom');
      await expect(conn.connect()).resolves.toBeUndefined();
    } finally {
      conn?.close();
      injectMockWebSocket(WebSocket);
      srv.close();
    }
  });

  test('connect calls made while the socket is opening share one socket', async () => {
    let constructed = 0;
    class CountingWebSocket extends WebSocket {
      constructor(wsUrl: string | URL) {
        super(wsUrl);
        constructed++;
      }
    }

    injectMockWebSocket(CountingWebSocket);
    let conn: WSConnection | undefined;
    try {
      conn = new WSConnection(fakeUrl);
      const first = conn.connect();
      const second = conn.connect();
      expect(second).toBe(first);
      await first;
      expect(constructed).toBe(1);
    } finally {
      conn?.close();
      injectMockWebSocket(WebSocket);
    }
  });

  test('connect rejects on timeout when socket never opens', async () => {
    class NeverOpenWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = NeverOpenWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      onclose: ((e: CloseEvent) => void) | null = null;
      close() {
        this.readyState = 3;
      }
      send() {}
    }

    injectMockWebSocket(NeverOpenWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      await expect(conn.connect(20)).rejects.toThrow('WebSocket connect timeout after 20ms');
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('close() during a pending connect settles it and drops the timer', async () => {
    class NeverOpenWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = NeverOpenWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      onclose: ((e: CloseEvent) => void) | null = null;
      close() {
        this.readyState = 3;
      }
      send() {}
    }

    injectMockWebSocket(NeverOpenWebSocket as unknown as typeof WebSocket);
    vi.useFakeTimers();
    try {
      const conn = new WSConnection(fakeUrl);
      const pending = conn.connect(10_000);
      conn.close();
      await expect(pending).rejects.toThrow('WebSocket closed');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      injectMockWebSocket(WebSocket);
    }
  });

  test('close() fails a subscription still waiting for its acknowledgement', async () => {
    const conn = new WSConnection(fakeUrl);
    await conn.connect();
    const errorCallback = vi.fn();
    conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: ['unacked'] },
      vi.fn(),
      errorCallback,
    );

    conn.close();

    expect(errorCallback).toHaveBeenCalledTimes(1);
    expect(errorCallback.mock.calls[0][0]).toMatchObject({ message: 'WebSocket closed' });
  });

  test('close() contains and logs a rejecting subscription error callback', async () => {
    const logger = createLogger();
    const conn = new WSConnection(fakeUrl, logger);
    await conn.connect();
    conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: ['unacked'] },
      vi.fn(),
      // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
      async () => {
        throw new Error('err boom');
      },
    );

    conn.close();
    await new Promise((res) => setTimeout(res, 0));

    expect(logger.warn).toHaveBeenCalledWith(
      'callback failed',
      expect.objectContaining({ error: expect.objectContaining({ message: 'err boom' }) }),
    );
  });

  test('connect rejects when socket errors before opening', async () => {
    class ErrorBeforeOpenWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = ErrorBeforeOpenWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      onclose: ((e: CloseEvent) => void) | null = null;

      constructor() {
        setTimeout(() => this.onerror?.(new Event('error')), 0);
      }

      close() {
        this.readyState = 3;
      }

      send() {}
    }

    injectMockWebSocket(ErrorBeforeOpenWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      await expect(conn.connect()).rejects.toThrow('Failed to open WebSocket');
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('connect rejects when socket closes before opening', async () => {
    class CloseBeforeOpenWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = CloseBeforeOpenWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      onclose: ((e: CloseEvent) => void) | null = null;

      constructor() {
        setTimeout(
          () => this.onclose?.({ code: 4003, reason: 'rejected', wasClean: false } as CloseEvent),
          0,
        );
      }

      close() {
        this.readyState = 3;
      }

      send() {}
    }

    injectMockWebSocket(CloseBeforeOpenWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      await expect(conn.connect()).rejects.toThrow(
        'WebSocket closed before open (code 4003, rejected)',
      );
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('close() settles an abandoned connect and leaves the replacement socket alone', async () => {
    class TimeoutWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly instances: TimeoutWebSocket[] = [];

      readyState = TimeoutWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;

      constructor() {
        TimeoutWebSocket.instances.push(this);
      }

      open() {
        this.readyState = TimeoutWebSocket.OPEN;
        this.onopen?.();
      }

      send() {}

      close() {
        this.readyState = TimeoutWebSocket.CLOSING;
      }
    }

    injectMockWebSocket(TimeoutWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      const abandonedConnect = conn.connect(20);
      const abandoned = abandonedConnect.catch((e: unknown) => e);

      conn.close();

      const replacementConnect = conn.connect(200);
      const replacementSocket = TimeoutWebSocket.instances[1];
      replacementSocket.open();
      await replacementConnect;

      const abandonedResult = await abandoned;

      expect(abandonedResult).toBeInstanceOf(Error);
      expect((abandonedResult as Error).message).toBe('WebSocket closed');
      expect(replacementSocket.readyState).toBe(TimeoutWebSocket.OPEN);
      conn.close();
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('close() clears connectionPromise so reconnect works', async () => {
    const conn = new WSConnection(fakeUrl);
    await conn.connect();
    conn.close();
    await expect(conn.connect()).resolves.toBeUndefined();
  });

  test('ensureConnection is a no-op when socket is already open', async () => {
    const conn = new WSConnection(fakeUrl);
    await conn.connect();
    const connectSpy = vi.spyOn(conn, 'connect');
    await conn.ensureConnection();
    expect(connectSpy).not.toHaveBeenCalled();
    connectSpy.mockRestore();
  });

  test('ensureConnection calls connect when socket is not open', async () => {
    const conn = new WSConnection(fakeUrl);
    const connectSpy = vi.spyOn(conn, 'connect');

    await conn.ensureConnection();

    expect(connectSpy).toHaveBeenCalledTimes(1);
    connectSpy.mockRestore();
    conn.close();
  });

  test('onClose callbacks fire when server closes socket', async () => {
    const url = 'ws://localhost:3339/v1/ws';
    const srv = new Server(url, { mock: false });
    const conn = new WSConnection(url);
    let serverSocket!: Client;

    await new Promise<void>((res) => {
      srv.on('connection', (socket) => {
        serverSocket = socket;
        res();
      });
      // connection event (below) is the sync point; connect() result unused
      void conn.connect();
    });

    const closeCb = vi.fn();
    conn.onClose(closeCb);

    await new Promise<void>((res) => {
      conn.onClose(() => res());
      serverSocket.close();
    });

    expect(closeCb).toHaveBeenCalled();
    srv.close();
  });

  test('a throwing or rejecting onClose callback is contained and later ones still fire', async () => {
    const url = 'ws://localhost:3352/v1/ws';
    const srv = new Server(url, { mock: false });
    const logger = createLogger();
    const conn = new WSConnection(url, logger);
    let serverSocket!: Client;

    await new Promise<void>((res) => {
      srv.on('connection', (socket) => {
        serverSocket = socket;
        res();
      });
      void conn.connect();
    });

    conn.onClose(() => {
      throw new Error('sync boom');
    });
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
    conn.onClose(async () => {
      throw new Error('async boom');
    });
    await new Promise<void>((res) => {
      conn.onClose(() => res());
      serverSocket.close();
    });
    await new Promise((res) => setTimeout(res, 0));

    for (const message of ['sync boom', 'async boom']) {
      expect(logger.warn).toHaveBeenCalledWith(
        'callback failed',
        expect.objectContaining({ error: expect.objectContaining({ message }) }),
      );
    }
    srv.close();
  });

  test('abnormal close (non-1000 code) calls pending RPC errorCallbacks', async () => {
    const url = 'ws://localhost:3340/v1/ws';
    const srv = new Server(url, { mock: false });
    const conn = new WSConnection(url);
    let serverSocket!: Client;

    await new Promise<void>((res) => {
      srv.on('connection', (socket) => {
        serverSocket = socket;
        socket.on('message', () => {}); // absorb subscribe, leave RPC pending
        res();
      });
      // connection event (below) is the sync point; connect() result unused
      void conn.connect();
    });

    const errorCb = vi.fn();
    conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, vi.fn(), errorCb);

    await new Promise<void>((res) => {
      conn.onClose(() => setTimeout(res, 0));
      serverSocket.close({ wasClean: true, code: 4001, reason: 'abnormal' });
    });

    expect(errorCb).toHaveBeenCalledWith(expect.any(Error));
    srv.close();
  });

  test('clean close (code 1000) clears pending RPCs without calling errorCallbacks', async () => {
    const url = 'ws://localhost:3341/v1/ws';
    const srv = new Server(url, { mock: false });
    const conn = new WSConnection(url);
    let serverSocket!: Client;

    await new Promise<void>((res) => {
      srv.on('connection', (socket) => {
        serverSocket = socket;
        socket.on('message', () => {}); // leave RPC pending
        res();
      });
      // connection event (below) is the sync point; connect() result unused
      void conn.connect();
    });

    const errorCb = vi.fn();
    conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, vi.fn(), errorCb);

    await new Promise<void>((res) => {
      conn.onClose(() => setTimeout(res, 0));
      serverSocket.close(); // default = code 1000, wasClean = true
    });

    expect(errorCb).not.toHaveBeenCalled();
    srv.close();
  });

  test('error after open is logged and connection remains closeable', async () => {
    const url = 'ws://localhost:3347/v1/ws';
    const srv = new Server(url, { mock: false });
    const logger = createLogger();
    const conn = new WSConnection(url, logger);
    let serverSocket!: Client;

    await new Promise<void>((res) => {
      srv.on('connection', (socket) => {
        serverSocket = socket;
        res();
      });
      // connection event (below) is the sync point; connect() result unused
      void conn.connect();
    });

    serverSocket.dispatchEvent(new Event('error'));

    expect(logger.error).toHaveBeenCalledWith('WebSocket error after open', {
      ev: expect.any(Event),
    });

    expect(() => conn.close()).not.toThrow();
    srv.close();
  });
});

describe('WSConnection – established subscriptions on close', () => {
  // The subscribe is acknowledged, so the RPC listener is gone; the socket then drops.
  function ackingServer(url: string) {
    const srv = new Server(url, { mock: false });
    const sockets: Client[] = [];
    srv.on('connection', (socket) => {
      sockets.push(socket);
      socket.on('message', (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
        }
      });
    });
    return { srv, sockets };
  }

  async function established(url: string) {
    const { srv, sockets } = ackingServer(url);
    const conn = new WSConnection(url);
    await conn.connect();
    const callback = vi.fn();
    const errorCb = vi.fn();
    const subId = conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: ['q'] },
      callback,
      errorCb,
    );
    await waitForSubscription(conn, subId);
    return { srv, sockets, conn, callback, errorCb, subId };
  }

  const remoteCloses = [
    ['abnormal (1006)', { wasClean: false, code: 1006, reason: 'dropped' }],
    ['going away (1001, mint restart)', { wasClean: true, code: 1001, reason: 'restart' }],
    ['clean (1000)', undefined],
  ] as const;

  test.each(remoteCloses)('a %s remote close fails the subscription', async (_name, close) => {
    const { srv, sockets, conn, errorCb, subId } = await established('ws://localhost:3390/v1/ws');
    try {
      await new Promise<void>((res) => {
        conn.onClose(() => setTimeout(res, 0));
        if (close) sockets[0].close(close);
        else sockets[0].close();
      });
      expect(conn.activeSubscriptions).not.toContain(subId);
      expect(errorCb).toHaveBeenCalledTimes(1);
      expect(errorCb).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/^WebSocket closed \(code/) }),
      );
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('an explicit close() fails the subscription once', async () => {
    const { srv, conn, errorCb, subId } = await established('ws://localhost:3391/v1/ws');
    try {
      conn.close();
      // The socket's own close event follows; it must not notify a second time.
      await new Promise((res) => setTimeout(res, 20));
      expect(conn.activeSubscriptions).not.toContain(subId);
      expect(errorCb).toHaveBeenCalledTimes(1);
      expect(errorCb).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'WebSocket closed' }),
      );
    } finally {
      srv.close();
    }
  });

  test('a cancelled subscription is not failed by a later close', async () => {
    const { srv, sockets, conn, callback, errorCb, subId } = await established(
      'ws://localhost:3392/v1/ws',
    );
    try {
      conn.cancelSubscription(subId, callback);
      await new Promise<void>((res) => {
        conn.onClose(() => setTimeout(res, 0));
        sockets[0].close({ wasClean: false, code: 1006, reason: 'dropped' });
      });
      expect(errorCb).not.toHaveBeenCalled();
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('a throwing error callback does not stop the others or the teardown', async () => {
    const url = 'ws://localhost:3393/v1/ws';
    const { srv, sockets } = ackingServer(url);
    const conn = new WSConnection(url);
    try {
      await conn.connect();
      const first = vi.fn(() => {
        throw new Error('consumer bug');
      });
      const second = vi.fn();
      const a = conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['a'] },
        vi.fn(),
        first,
      );
      const b = conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['b'] },
        vi.fn(),
        second,
      );
      await waitForSubscription(conn, a);
      await waitForSubscription(conn, b);
      const closed = vi.fn();
      await new Promise<void>((res) => {
        conn.onClose(() => {
          closed();
          setTimeout(res, 0);
        });
        sockets[0].close({ wasClean: false, code: 1006, reason: 'dropped' });
      });
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
      expect(closed).toHaveBeenCalledTimes(1);
      expect(conn.activeSubscriptions).toEqual([]);
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('an error callback that reconnects and resubscribes sees a clean connection', async () => {
    const url = 'ws://localhost:3394/v1/ws';
    const { srv, sockets, conn, callback, errorCb } = await established(url);
    try {
      let resubscribed: string | undefined;
      errorCb.mockImplementation(() => {
        void conn.connect().then(() => {
          resubscribed = conn.createSubscription(
            { kind: 'bolt11_mint_quote', filters: ['q'] },
            callback,
            vi.fn(),
          );
          return resubscribed;
        });
      });
      sockets[0].close({ wasClean: false, code: 1006, reason: 'dropped' });
      await new Promise((res) => setTimeout(res, 30));
      expect(resubscribed).toBeDefined();
      await waitForSubscription(conn, resubscribed!);
      expect(sockets).toHaveLength(2);
      sockets[1].send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'subscribe',
          params: { subId: resubscribed, payload: { quote: 'q', state: 'PAID' } },
        }),
      );
      await new Promise((res) => setTimeout(res, 20));
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      conn.close();
      srv.close();
    }
  });
});

describe('WSConnection – keepalive', () => {
  // Acks subscribes; answers or ignores the keepalive probe per `answerProbes`.
  function probeServer(url: string, answerProbes: boolean) {
    const srv = new Server(url, { mock: false });
    const sockets: Client[] = [];
    const probes: number[] = []; // timestamps of probes received
    srv.on('connection', (socket) => {
      sockets.push(socket);
      socket.on('message', (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
        } else if (parsed.method === 'unsubscribe') {
          probes.push(Date.now());
          if (answerProbes) {
            // What cdk sends for an unknown subId; Nutshell sends a different error, same shape.
            socket.send(
              JSON.stringify({
                jsonrpc: '2.0',
                error: { code: -32602, message: 'Invalid params' },
                id: parsed.id,
              }),
            );
          }
        }
      });
    });
    return { srv, sockets, probes };
  }

  const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
  // Slow runners make timers and mock-socket delivery late; wait for the state, not the clock.
  async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
    const startedAt = Date.now();
    while (!condition()) {
      if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor timed out');
      await sleep(5);
    }
  }

  test.each([0, -1, 0.5, NaN, Infinity, 2_147_483_648, '30000', true, null])(
    'rejects an invalid interval: %s',
    (keepaliveMs) => {
      expect(
        () => new WSConnection(fakeUrl, undefined, { keepaliveMs: keepaliveMs as number }),
      ).toThrow('keepaliveMs must be a finite number between 1 and 2147483647');
    },
  );

  test.each([1, 30_000, 2_147_483_647])('accepts interval %s', (keepaliveMs) => {
    expect(() => new WSConnection(fakeUrl, undefined, { keepaliveMs })).not.toThrow();
  });

  test('a mint that answers the probe keeps the connection and its subscriptions', async () => {
    const url = 'ws://localhost:3395/v1/ws';
    const { srv, probes } = probeServer(url, true);
    // Probes are driven by hand: a 60 s interval keeps both the interval and the reply timeout
    // (10 s) out of the test, so a slow browser runner cannot turn a late reply into a drop.
    const conn = new WSConnection(url, undefined, { keepaliveMs: 60_000 });
    try {
      await conn.connect();
      const errorCb = vi.fn();
      const closeCb = vi.fn();
      conn.onClose(closeCb);
      const subId = conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['q'] },
        vi.fn(),
        errorCb,
      );
      await waitForSubscription(conn, subId);
      const internals = conn as unknown as { probe: () => void; probeTimer?: unknown };
      for (let i = 0; i < 2; i++) {
        internals.probe();
        await waitFor(() => internals.probeTimer === undefined); // the reply cleared the probe
      }
      expect(probes).toHaveLength(2);
      expect(conn.activeSubscriptions).toContain(subId);
      expect(errorCb).not.toHaveBeenCalled();
      expect(closeCb).not.toHaveBeenCalled();
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('a mint that goes silent is dropped as an abnormal close', async () => {
    const url = 'ws://localhost:3396/v1/ws';
    const { srv, sockets, probes } = probeServer(url, false);
    const logger = createLogger();
    const conn = new WSConnection(url, logger, { keepaliveMs: 20 });
    try {
      await conn.connect();
      const errorCb = vi.fn();
      const closeCb = vi.fn();
      conn.onClose(closeCb);
      const subId = conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['q'] },
        vi.fn(),
        errorCb,
      );
      await waitForSubscription(conn, subId);
      // The socket never closes on its own (the server is up and holding it open): only the
      // unanswered probe can end it.
      await waitFor(() => closeCb.mock.calls.length > 0);
      expect(probes.length).toBeGreaterThanOrEqual(1);
      expect(closeCb).toHaveBeenCalledTimes(1);
      expect(closeCb).toHaveBeenCalledWith(
        expect.objectContaining({ code: 1006, wasClean: false }),
      );
      expect(errorCb).toHaveBeenCalledTimes(1);
      expect(errorCb).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/keepalive probe unanswered/) }),
      );
      expect(conn.activeSubscriptions).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith(
        'WebSocket keepalive probe unanswered, dropping the connection',
        { timeoutMs: 20 },
      );
      // Only one drop: probing stopped with the socket.
      const probesAtDrop = probes.length;
      await sleep(60);
      expect(probes.length).toBe(probesAtDrop);
      // The connection is reusable, as after a real close.
      await conn.connect();
      expect(sockets).toHaveLength(2);
      const again = conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['q'] },
        vi.fn(),
        vi.fn(),
      );
      await waitForSubscription(conn, again);
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('a throwing onClose callback does not escape a keepalive drop', async () => {
    const url = 'ws://localhost:3399/v1/ws';
    const { srv } = probeServer(url, false);
    const logger = createLogger();
    const conn = new WSConnection(url, logger, { keepaliveMs: 20 });
    try {
      await conn.connect();
      const closeCb = vi.fn();
      conn.onClose(() => {
        throw new Error('close boom');
      });
      conn.onClose(closeCb);
      await waitFor(() => closeCb.mock.calls.length > 0);
      expect(logger.warn).toHaveBeenCalledWith(
        'callback failed',
        expect.objectContaining({ error: expect.objectContaining({ message: 'close boom' }) }),
      );
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('probes stop after close()', async () => {
    const url = 'ws://localhost:3397/v1/ws';
    const { srv, probes } = probeServer(url, true);
    const conn = new WSConnection(url, undefined, { keepaliveMs: 20 });
    try {
      await conn.connect();
      await waitFor(() => probes.length >= 1);
      conn.close();
      await sleep(30); // a probe already on the wire may still land
      const seen = probes.length;
      await sleep(80);
      expect(probes.length).toBe(seen);
    } finally {
      srv.close();
    }
  });

  type Internals = {
    probe: () => void;
    dropSocket: (err: Error) => void;
    rpcListeners: Record<string, unknown>;
  };

  test('a probe is not sent while one is still pending', async () => {
    const url = 'ws://localhost:3398/v1/ws';
    const { srv, probes } = probeServer(url, false);
    // Interval long enough that only the direct calls below can send a probe.
    const conn = new WSConnection(url, undefined, { keepaliveMs: 60_000 });
    try {
      await conn.connect();
      const internals = conn as unknown as Internals;
      internals.probe();
      internals.probe();
      await waitFor(() => probes.length >= 1);
      expect(probes).toHaveLength(1);
      expect(Object.keys(internals.rpcListeners)).toHaveLength(1);
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('a probe on a socket that is not open sends nothing', () => {
    const conn = new WSConnection(fakeUrl, undefined, { keepaliveMs: 60_000 });
    const internals = conn as unknown as Internals;
    internals.probe();
    expect(Object.keys(internals.rpcListeners)).toHaveLength(0);
  });

  test('dropping when there is no socket is a no-op', () => {
    const conn = new WSConnection(fakeUrl);
    const closeCb = vi.fn();
    conn.onClose(closeCb);
    (conn as unknown as Internals).dropSocket(new Error('nothing to drop'));
    expect(closeCb).not.toHaveBeenCalled();
  });
});

describe('WSConnection – message handling', () => {
  test('RPC error response calls errorCallback with the error message', async () => {
    const url = 'ws://localhost:3342/v1/ws';
    const srv = new Server(url, { mock: false });

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              error: { message: 'subscription rejected', code: -32000 },
              id: parsed.id,
            }),
          );
        }
      });
    });

    const conn = new WSConnection(url);
    await conn.connect();

    const errorCb = vi.fn();
    await new Promise<void>((res) => {
      conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, vi.fn(), (e) => {
        errorCb(e);
        res();
      });
    });

    expect(errorCb).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'subscription rejected' }),
    );
    srv.close();
  });

  test('a rejecting RPC errorCallback is contained and logged', async () => {
    const url = 'ws://localhost:3353/v1/ws';
    const srv = new Server(url, { mock: false });

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        socket.send(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { message: 'subscription rejected', code: -32000 },
            id: parsed.id,
          }),
        );
      });
    });

    const logger = createLogger();
    const conn = new WSConnection(url, logger);
    await conn.connect();

    conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: [] },
      vi.fn(),
      // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
      async () => {
        throw new Error('err boom');
      },
    );

    await vi.waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(
        'callback failed',
        expect.objectContaining({ error: expect.objectContaining({ message: 'err boom' }) }),
      ),
    );
    conn.close();
    srv.close();
  });

  test('a response with a duplicate JSON key is dropped rather than taking the last value', async () => {
    const url = 'ws://localhost:3346/v1/ws';
    const srv = new Server(url, { mock: false });

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            `{"jsonrpc":"2.0","error":{"message":"first"},"id":${parsed.id},"error":{"message":"second"}}`,
          );
          socket.send(`{"jsonrpc":"2.0","error":{"message":"after"},"id":${parsed.id}}`);
        }
      });
    });

    const conn = new WSConnection(url);
    await conn.connect();

    const errorCb = vi.fn();
    await new Promise<void>((res) => {
      conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, vi.fn(), errorCb);
      setTimeout(res, 100);
    });

    // The malformed frame is dropped and the connection keeps serving the same id.
    expect(errorCb).toHaveBeenCalledTimes(1);
    expect(errorCb.mock.calls[0][0]).toMatchObject({ message: 'after' });
    srv.close();
  });

  test('notification without subId is silently ignored', async () => {
    const url = 'ws://localhost:3343/v1/ws';
    const srv = new Server(url, { mock: false });

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
          setTimeout(() => {
            // notification missing subId
            socket.send(
              JSON.stringify({ jsonrpc: '2.0', method: 'subscribe', params: { payload: {} } }),
            );
          }, 50);
        }
      });
    });

    const conn = new WSConnection(url);
    await conn.connect();

    const callback = vi.fn();
    await new Promise<void>((res) => {
      conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, callback, vi.fn());
      setTimeout(res, 150);
    });

    expect(callback).not.toHaveBeenCalled();
    srv.close();
  });

  test('malformed JSON message is silently swallowed', async () => {
    const url = 'ws://localhost:3344/v1/ws';
    const srv = new Server(url, { mock: false });

    srv.on('connection', (socket) => {
      // send bad JSON immediately after connection
      setTimeout(() => socket.send('not {{ valid json'), 0);
    });

    const conn = new WSConnection(url);
    await conn.connect();
    await new Promise((res) => setTimeout(res, 50));
    // No unhandled error; connection still usable (close without throw)
    expect(() => conn.close()).not.toThrow();
    srv.close();
  });

  test('mint request with id field (method + id) is silently ignored', async () => {
    const url = 'ws://localhost:3345/v1/ws';
    const srv = new Server(url, { mock: false });

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
          setTimeout(() => {
            // mint erroneously sends a request (has method + id = do nothing branch)
            socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'ping', id: 999, params: {} }));
          }, 50);
        }
      });
    });

    const conn = new WSConnection(url);
    await conn.connect();

    const callback = vi.fn();
    await new Promise<void>((res) => {
      conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, callback, vi.fn());
      setTimeout(res, 150);
    });

    expect(callback).not.toHaveBeenCalled();
    srv.close();
  });

  test('subscription callback errors are logged and do not escape message handling', async () => {
    const url = 'ws://localhost:3348/v1/ws';
    const srv = new Server(url, { mock: false });
    const logger = createLogger();

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
          setTimeout(() => {
            socket.send(
              JSON.stringify({
                jsonrpc: '2.0',
                method: 'subscribe',
                params: { subId: parsed.params.subId, payload: { paid: true } },
              }),
            );
          }, 0);
        }
      });
    });

    const conn = new WSConnection(url, logger);
    await conn.connect();

    await new Promise<void>((res) => {
      conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: [] },
        () => {
          throw new Error('listener boom');
        },
        vi.fn(),
      );
      setTimeout(res, 100);
    });

    expect(logger.error).toHaveBeenCalledWith('Subscription handler threw', {
      e: expect.objectContaining({ message: 'listener boom' }),
    });
    srv.close();
  });

  test('a rejecting async subscription callback is contained and logged', async () => {
    const url = 'ws://localhost:3363/v1/ws';
    const srv = new Server(url, { mock: false });
    const logger = createLogger();

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
          setTimeout(() => {
            socket.send(
              JSON.stringify({
                jsonrpc: '2.0',
                method: 'subscribe',
                params: { subId: parsed.params.subId, payload: { paid: true } },
              }),
            );
          }, 0);
        }
      });
    });

    const conn = new WSConnection(url, logger);
    await conn.connect();

    await new Promise<void>((res) => {
      conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: [] },
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
        async () => {
          throw new Error('async listener boom');
        },
        vi.fn(),
      );
      setTimeout(res, 100);
    });

    expect(logger.error).toHaveBeenCalledWith('Subscription handler threw', {
      e: expect.objectContaining({ message: 'async listener boom' }),
    });
    srv.close();
  });

  test('a rejecting non-native thenable is contained and logged', async () => {
    const url = 'ws://localhost:3365/v1/ws';
    const srv = new Server(url, { mock: false });
    const logger = createLogger();

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
          setTimeout(() => {
            socket.send(
              JSON.stringify({
                jsonrpc: '2.0',
                method: 'subscribe',
                params: { subId: parsed.params.subId, payload: { paid: true } },
              }),
            );
          }, 0);
        }
      });
    });

    const conn = new WSConnection(url, logger);
    await conn.connect();

    await new Promise<void>((res) => {
      conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: [] },
        // Not a native Promise: instanceof Promise would miss this, unlike a duck-typed then check.
        () => ({
          then: (_res: unknown, rej: (e: unknown) => void) => rej(new Error('thenable boom')),
        }),
        vi.fn(),
      );
      setTimeout(res, 100);
    });

    expect(logger.error).toHaveBeenCalledWith('Subscription handler threw', {
      e: expect.objectContaining({ message: 'thenable boom' }),
    });
    srv.close();
  });
});

describe('WSConnection – listener management', () => {
  test('close drains queued messages', () => {
    const conn = new WSConnection(fakeUrl);
    const internals = conn as unknown as {
      messageQueue: { enqueue(message: string): boolean; size: number };
      stopMessageHandling: () => void;
    };

    internals.messageQueue.enqueue('one');
    internals.messageQueue.enqueue('two');

    conn.close();

    expect(internals.messageQueue.size).toBe(0);
  });

  test('close discards callbacks from subscriptions made on the old socket', async () => {
    const url = 'ws://localhost:3362/v1/ws';
    const srv = new Server(url, { mock: false });
    const sockets: Client[] = [];

    srv.on('connection', (socket) => {
      sockets.push(socket);
      socket.on('message', (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
        }
      });
    });

    const conn = new WSConnection(url);

    try {
      await conn.connect();
      const callback = vi.fn();
      const subId = conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['old-quote'] },
        callback,
        vi.fn(),
      );
      await waitForSubscription(conn, subId);

      conn.close();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await conn.connect();

      sockets[1].send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'subscribe',
          params: { subId, payload: { quote: 'old-quote', state: 'PAID' } },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(callback).not.toHaveBeenCalled();
      expect(conn.activeSubscriptions).not.toContain(subId);
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('a remote close discards callbacks from subscriptions made on the old socket', async () => {
    const url = 'ws://localhost:3364/v1/ws';
    const srv = new Server(url, { mock: false });
    const sockets: Client[] = [];

    srv.on('connection', (socket) => {
      sockets.push(socket);
      socket.on('message', (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
        }
      });
    });

    const conn = new WSConnection(url);

    try {
      await conn.connect();
      const callback = vi.fn();
      const subId = conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['old-quote'] },
        callback,
        vi.fn(),
      );
      await waitForSubscription(conn, subId);

      // The mint drops the connection: an abnormal remote close, not an app-driven conn.close().
      sockets[0].close({ wasClean: false, code: 1006, reason: 'dropped' });
      await new Promise((resolve) => setTimeout(resolve, 20));

      // Mint.ts reuses the same WSConnection instance on the next connectWebSocket() call.
      await conn.connect();

      sockets[1].send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'subscribe',
          params: { subId, payload: { quote: 'old-quote', state: 'PAID' } },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(callback).not.toHaveBeenCalled();
      expect(conn.activeSubscriptions).not.toContain(subId);
    } finally {
      conn.close();
      srv.close();
    }
  });

  test('activeSubscriptions returns all registered subIds', async () => {
    const conn = new WSConnection(fakeUrl);
    await conn.connect();

    conn.addSubListener('sub-a', vi.fn());
    conn.addSubListener('sub-b', vi.fn());

    expect(conn.activeSubscriptions).toEqual(expect.arrayContaining(['sub-a', 'sub-b']));
    expect(conn.activeSubscriptions).toHaveLength(2);
  });

  test('cancelSubscription with multiple callbacks removes only the specified one', async () => {
    const conn = new WSConnection(fakeUrl);
    await conn.connect();

    const cb1 = vi.fn();
    const cb2 = vi.fn();
    conn.addSubListener('multi-sub', cb1);
    conn.addSubListener('multi-sub', cb2);

    conn.cancelSubscription('multi-sub', cb1);

    expect(conn.activeSubscriptions).toContain('multi-sub'); // cb2 still registered
    conn.close();
  });

  test('cancelSubscription when socket is closed removes listener without throwing', async () => {
    const conn = new WSConnection(fakeUrl);
    await conn.connect();

    const cb = vi.fn();
    conn.addSubListener('close-sub', cb);
    conn.close();

    expect(() => conn.cancelSubscription('close-sub', cb)).not.toThrow();
    expect(conn.activeSubscriptions).not.toContain('close-sub');
  });

  test('cancelSubscription ignores unknown subscription ids', async () => {
    const conn = new WSConnection(fakeUrl);
    await conn.connect();

    expect(() => conn.cancelSubscription('missing-sub', vi.fn())).not.toThrow();
    expect(conn.activeSubscriptions).toEqual([]);
  });

  test('failPendingRpc calls all error callbacks even if one throws', async () => {
    const url = 'ws://localhost:3346/v1/ws';
    const srv = new Server(url, { mock: false });
    const conn = new WSConnection(url);
    let serverSocket!: Client;

    await new Promise<void>((res) => {
      srv.on('connection', (socket) => {
        serverSocket = socket;
        socket.on('message', () => {}); // keep RPCs pending
        res();
      });
      // connection event (below) is the sync point; connect() result unused
      void conn.connect();
    });

    const errorCb1 = vi.fn().mockImplementation(() => {
      throw new Error('cb1 threw');
    });
    const errorCb2 = vi.fn();

    conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, vi.fn(), errorCb1);
    conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, vi.fn(), errorCb2);

    await new Promise<void>((res) => {
      conn.onClose(() => setTimeout(res, 0));
      serverSocket.close({ wasClean: true, reason: 'foo', code: 4001 });
    });

    expect(errorCb1).toHaveBeenCalled();
    expect(errorCb2).toHaveBeenCalled();
    srv.close();
  });

  test('cancelSubscription logs successful unsubscribe acknowledgements', async () => {
    const url = 'ws://localhost:3349/v1/ws';
    const srv = new Server(url, { mock: false });
    const logger = createLogger();
    const conn = new WSConnection(url, logger);

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
          return;
        }

        if (parsed.method === 'unsubscribe') {
          socket.send(JSON.stringify({ jsonrpc: '2.0', result: { status: 'OK' }, id: parsed.id }));
        }
      });
    });

    await conn.connect();

    const callback = vi.fn();
    const subId = conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: [] },
      callback,
      vi.fn(),
    );
    await waitForSubscription(conn, subId);

    await new Promise<void>((res) => {
      conn.cancelSubscription(subId, callback);
      setTimeout(res, 50);
    });

    expect(logger.info).toHaveBeenCalledWith('Unsubscribed {subId}', { subId });
    srv.close();
  });

  test('cancelSubscription forwards unsubscribe RPC errors to the provided error callback', async () => {
    const url = 'ws://localhost:3350/v1/ws';
    const srv = new Server(url, { mock: false });
    const conn = new WSConnection(url);

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
          return;
        }

        if (parsed.method === 'unsubscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              error: { message: 'unsubscribe rejected', code: -32001 },
              id: parsed.id,
            }),
          );
        }
      });
    });

    await conn.connect();

    const callback = vi.fn();
    const subId = conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: [] },
      callback,
      vi.fn(),
    );
    await waitForSubscription(conn, subId);

    const errorCallback = vi.fn();
    await new Promise<void>((res) => {
      conn.cancelSubscription(subId, callback, (e) => {
        errorCallback(e);
        res();
      });
    });

    expect(errorCallback).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'unsubscribe rejected' }),
    );
    srv.close();
  });

  test('cancelSubscription logs unsubscribe RPC errors when no error callback is provided', async () => {
    const url = 'ws://localhost:3351/v1/ws';
    const srv = new Server(url, { mock: false });
    const logger = createLogger();
    const conn = new WSConnection(url, logger);

    srv.on('connection', (socket) => {
      socket.on('message', (m) => {
        const parsed = JSON.parse(m.toString());
        if (parsed.method === 'subscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { status: 'OK', subId: parsed.params.subId },
              id: parsed.id,
            }),
          );
          return;
        }

        if (parsed.method === 'unsubscribe') {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              error: { message: 'default unsubscribe failure', code: -32002 },
              id: parsed.id,
            }),
          );
        }
      });
    });

    await conn.connect();

    const callback = vi.fn();
    const subId = conn.createSubscription(
      { kind: 'bolt11_mint_quote', filters: [] },
      callback,
      vi.fn(),
    );
    await waitForSubscription(conn, subId);

    await new Promise<void>((res) => {
      conn.cancelSubscription(subId, callback);
      setTimeout(res, 50);
    });

    expect(logger.info).toHaveBeenCalledWith('Unsubscribe failed', {
      e: expect.objectContaining({ message: 'default unsubscribe failure' }),
    });
    srv.close();
  });

  test('createSubscription removes pending RPC listener when send fails', async () => {
    class SendFailWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = SendFailWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      onclose: ((e: CloseEvent) => void) | null = null;

      constructor() {
        setTimeout(() => {
          this.readyState = SendFailWebSocket.OPEN;
          this.onopen?.();
        }, 0);
      }

      send() {
        throw new Error('send boom');
      }

      close() {
        this.readyState = 3;
      }
    }

    injectMockWebSocket(SendFailWebSocket as unknown as typeof WebSocket);

    try {
      const logger = createLogger();
      const conn = new WSConnection(fakeUrl, logger);
      await conn.connect();

      expect(() =>
        conn.createSubscription({ kind: 'bolt11_mint_quote', filters: [] }, vi.fn(), vi.fn()),
      ).toThrow('send boom');
      expect(
        Object.keys((conn as unknown as { rpcListeners: Record<string, unknown> }).rpcListeners),
      ).toHaveLength(0);
      expect(logger.error).toHaveBeenCalledWith('WebSocket send failed', {
        e: expect.objectContaining({ message: 'send boom' }),
      });
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('cancelSubscription removes pending RPC listener when unsubscribe send fails', async () => {
    class SendFailWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      readyState = SendFailWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      onclose: ((e: CloseEvent) => void) | null = null;

      constructor() {
        setTimeout(() => {
          this.readyState = SendFailWebSocket.OPEN;
          this.onopen?.();
        }, 0);
      }

      send() {
        throw new Error('unsubscribe send boom');
      }

      close() {
        this.readyState = 3;
      }
    }

    injectMockWebSocket(SendFailWebSocket as unknown as typeof WebSocket);

    try {
      const logger = createLogger();
      const conn = new WSConnection(fakeUrl, logger);
      await conn.connect();
      const callback = vi.fn();

      conn.addSubListener('sub-fail', callback);

      expect(() => conn.cancelSubscription('sub-fail', callback)).toThrow('unsubscribe send boom');
      expect(
        Object.keys((conn as unknown as { rpcListeners: Record<string, unknown> }).rpcListeners),
      ).toHaveLength(0);
      expect(logger.error).toHaveBeenCalledWith('WebSocket send failed', {
        e: expect.objectContaining({ message: 'unsubscribe send boom' }),
      });
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('sendRpcMessage throws immediately when socket is not open', () => {
    const conn = new WSConnection(fakeUrl);
    const sendRpcMessage = (
      conn as unknown as {
        sendRpcMessage: (
          method: 'subscribe' | 'unsubscribe',
          params: Record<string, unknown>,
          id: number,
        ) => void;
      }
    ).sendRpcMessage.bind(conn);

    expect(() => sendRpcMessage('unsubscribe', { subId: 'missing' }, 1)).toThrow('Socket not open');
  });

  test('a stale close event cannot clear listeners on a replacement socket', async () => {
    class ControlledWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      static readonly instances: ControlledWebSocket[] = [];

      readyState = ControlledWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;
      readonly sent: string[] = [];

      constructor() {
        ControlledWebSocket.instances.push(this);
      }

      open() {
        this.readyState = ControlledWebSocket.OPEN;
        this.onopen?.();
      }

      send(message: string) {
        this.sent.push(message);
      }

      close() {
        this.readyState = ControlledWebSocket.CLOSING;
      }

      emitClose() {
        this.readyState = ControlledWebSocket.CLOSED;
        this.onclose?.({ code: 1000, reason: '', wasClean: true } as CloseEvent);
      }

      emitMessage(message: string) {
        this.onmessage?.({ data: message } as MessageEvent);
      }

      emitError() {
        this.onerror?.({} as Event);
      }
    }

    injectMockWebSocket(ControlledWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      const firstConnect = conn.connect();
      const firstSocket = ControlledWebSocket.instances[0];
      firstSocket.open();
      await firstConnect;

      conn.close();

      const secondConnect = conn.connect();
      const secondSocket = ControlledWebSocket.instances[1];
      secondSocket.open();
      await secondConnect;

      const payloads: unknown[] = [];
      const subId = conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['quote-id'] },
        (p) => payloads.push(p),
        vi.fn(),
      );
      const request = JSON.parse(secondSocket.sent[0]);

      // Every kind of late event from the superseded socket must be ignored: none may resolve the
      // connection, tear down listeners, or deliver a frame to the replacement.
      firstSocket.open(); // stale onopen
      firstSocket.emitError(); // stale onerror
      firstSocket.emitMessage(
        JSON.stringify({ jsonrpc: '2.0', method: 'x', params: { subId, payload: 'stale' } }),
      );
      firstSocket.emitClose(); // stale onclose

      secondSocket.emitMessage(
        JSON.stringify({ jsonrpc: '2.0', result: { status: 'OK', subId }, id: request.id }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(conn.activeSubscriptions).toContain(subId);
      // The stale frame must not have reached the replacement's subscriber.
      expect(payloads).not.toContain('stale');
      conn.close();
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('closes the connection instead of buffering an unbounded message burst', async () => {
    class BurstWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      static readonly instances: BurstWebSocket[] = [];

      readyState = BurstWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;

      constructor() {
        BurstWebSocket.instances.push(this);
      }

      open() {
        this.readyState = BurstWebSocket.OPEN;
        this.onopen?.();
      }

      send() {}

      close() {
        this.readyState = BurstWebSocket.CLOSING;
      }

      emitMessage(message: string) {
        this.onmessage?.({ data: message } as MessageEvent);
      }
    }

    injectMockWebSocket(BurstWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      const connecting = conn.connect();
      const socket = BurstWebSocket.instances[0];
      socket.open();
      await connecting;

      const notification = JSON.stringify({
        jsonrpc: '2.0',
        method: 'subscribe',
        params: { subId: 'sender', payload: null },
      });
      const burstSize = 20_000; // comfortably over MAX_WS_QUEUED_MESSAGES
      for (let i = 0; i < burstSize; i++) socket.emitMessage(notification);

      const messageQueue = (conn as unknown as { messageQueue: { size: number } }).messageQueue;
      expect(messageQueue.size).toBe(0); // torn down and drained, not merely capped
      expect(socket.readyState).not.toBe(BurstWebSocket.OPEN);

      // The connection is gone: a further frame from the superseded socket must not requeue.
      socket.emitMessage(notification);
      expect(messageQueue.size).toBe(0);

      conn.close();
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('an overflow close notifies onClose and rejects a pending RPC', async () => {
    class BurstWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      static readonly instances: BurstWebSocket[] = [];

      readyState = BurstWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;

      constructor() {
        BurstWebSocket.instances.push(this);
      }

      open() {
        this.readyState = BurstWebSocket.OPEN;
        this.onopen?.();
      }

      // Never acknowledged, so the subscribe RPC listener registered below stays pending.
      send() {}

      close() {
        this.readyState = BurstWebSocket.CLOSING;
      }

      emitMessage(message: string) {
        this.onmessage?.({ data: message } as MessageEvent);
      }
    }

    injectMockWebSocket(BurstWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      const connecting = conn.connect();
      const socket = BurstWebSocket.instances[0];
      socket.open();
      await connecting;

      const closeCb = vi.fn();
      conn.onClose(closeCb);

      const rpcErrorCb = vi.fn();
      conn.createSubscription(
        { kind: 'bolt11_mint_quote', filters: ['pending'] },
        vi.fn(),
        rpcErrorCb,
      );

      const notification = JSON.stringify({
        jsonrpc: '2.0',
        method: 'subscribe',
        params: { subId: 'sender', payload: null },
      });
      const burstSize = 20_000; // comfortably over MAX_WS_QUEUED_MESSAGES
      for (let i = 0; i < burstSize; i++) socket.emitMessage(notification);

      expect(closeCb).toHaveBeenCalledTimes(1);
      expect(rpcErrorCb).toHaveBeenCalledWith(expect.any(Error));
      conn.close();
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('a message burst that stays within the queue bound is buffered normally', async () => {
    class SmallBurstWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly instances: SmallBurstWebSocket[] = [];

      readyState = SmallBurstWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;

      constructor() {
        SmallBurstWebSocket.instances.push(this);
      }

      open() {
        this.readyState = SmallBurstWebSocket.OPEN;
        this.onopen?.();
      }

      send() {}

      close() {
        this.readyState = 3;
      }

      emitMessage(message: string) {
        this.onmessage?.({ data: message } as MessageEvent);
      }
    }

    injectMockWebSocket(SmallBurstWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      const connecting = conn.connect();
      const socket = SmallBurstWebSocket.instances[0];
      socket.open();
      await connecting;

      const notification = JSON.stringify({ jsonrpc: '2.0', method: 'subscribe', params: {} });
      for (let i = 0; i < 5; i++) socket.emitMessage(notification);

      expect(socket.readyState).toBe(SmallBurstWebSocket.OPEN);
      conn.close();
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });

  test('a burst under the queue cap is fully delivered after a single tick', async () => {
    class SmallBurstWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly instances: SmallBurstWebSocket[] = [];

      readyState = SmallBurstWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;

      constructor() {
        SmallBurstWebSocket.instances.push(this);
      }

      open() {
        this.readyState = SmallBurstWebSocket.OPEN;
        this.onopen?.();
      }

      send() {}

      close() {
        this.readyState = 3;
      }

      emitMessage(message: string) {
        this.onmessage?.({ data: message } as MessageEvent);
      }
    }

    injectMockWebSocket(SmallBurstWebSocket as unknown as typeof WebSocket);

    try {
      const conn = new WSConnection(fakeUrl);
      const connecting = conn.connect();
      const socket = SmallBurstWebSocket.instances[0];
      socket.open();
      await connecting;

      const callback = vi.fn();
      conn.addSubListener('burst-sub', callback);

      const burstSize = 500; // well under MAX_WS_QUEUED_MESSAGES, well above one-frame-per-tick
      const notification = JSON.stringify({
        jsonrpc: '2.0',
        method: 'subscribe',
        params: { subId: 'burst-sub', payload: {} },
      });
      for (let i = 0; i < burstSize; i++) socket.emitMessage(notification);

      // A single macrotask turn is enough for a whole-queue drain to clear the burst; a
      // one-frame-per-tick drain would still be far short of burstSize here.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(callback).toHaveBeenCalledTimes(burstSize);
      expect(socket.readyState).toBe(SmallBurstWebSocket.OPEN);
      conn.close();
    } finally {
      injectMockWebSocket(WebSocket);
    }
  });
});
