import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { bech32 } from '@scure/base';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { Amount, CheckStateEnum, CTSError, HttpResponseError } from '../../src';
import { hashToCurve, hashToCurveHexForKeyset, hashToCurveNutroot } from '../../src/crypto';
import type { Proof } from '../../src/model/types';
import type { KeyChainCache } from '../../src/model/types/keyset';
import { type OperationCounters } from '../../src/wallet';
import { WalletEvents } from '../../src/wallet/WalletEvents';

// Helper: flush microtasks (needed because cancelSafely runs them async)
const flushMicrotasks = async (n = 2) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

/**
 * Mock WS that WalletEvents talks to.
 */
class MockWS {
  public onClose = vi.fn(() => vi.fn());
  public createSubscription = vi.fn(
    (
      { kind, filters }: { kind: string; filters: string[] },
      cb: (p: any) => void,
      err: (e: Error) => void,
    ) => {
      const id = this.nextId++;
      this.subs.set(id, { kind, filters, cb, err });
      return id;
    },
  );

  public cancelSubscription = vi.fn((id: number, cb: (p: any) => void) => {
    const sub = this.subs.get(id);
    if (sub && sub.cb === cb) this.subs.delete(id);
  });

  /**
   * Deliver an update payload to matching subscribers for a kind.
   */
  emit(
    kind: 'bolt11_mint_quote' | 'bolt11_melt_quote',
    payload: { quote: string; [k: string]: any },
  ) {
    for (const { kind: k, filters, cb } of this.subs.values()) {
      if (k !== kind) continue;
      if (filters.includes(payload.quote)) cb(payload);
    }
  }

  /**
   * Deliver a proof_state payload (matches by Y)
   */
  emitProof(payload: { Y: string; [k: string]: any }) {
    for (const { kind: k, filters, cb } of this.subs.values()) {
      if (k !== 'proof_state') continue;
      if (filters.includes(payload.Y)) cb(payload);
    }
  }

  /**
   * Deliver a proof_state payload to every proof_state subscriber unconditionally, simulating a
   * misbehaving mint that sends a Y outside the subscribed filters.
   */
  emitProofRaw(payload: { Y: string; [k: string]: any }) {
    for (const { kind: k, cb } of this.subs.values()) {
      if (k !== 'proof_state') continue;
      cb(payload);
    }
  }

  /**
   * Invoke error callbacks for a kind.
   */
  fail(kind: string, error: any) {
    for (const { kind: k, err } of this.subs.values()) {
      if (k === kind) err(error);
    }
  }

  /**
   * First set of filters registered for a kind (for tests to craft payloads)
   */
  firstFilters(kind: string): string[] {
    for (const { kind: k, filters } of this.subs.values()) {
      if (k === kind) return filters;
    }
    return [];
  }

  /**
   * Count current subscriptions for a kind.
   */
  count(kind: string): number {
    let n = 0;
    for (const { kind: k } of this.subs.values()) if (k === kind) n++;
    return n;
  }

  private subs = new Map<
    number,
    { kind: string; filters: string[]; cb: (p: any) => void; err: (e: Error) => void }
  >();
  private nextId = 1;
}

/**
 * Minimal Mint surface for WalletEvents.
 */
class MockMint {
  public webSocketConnection: MockWS | undefined;
  public connectWebSocket = vi.fn(async () => {
    if (!this.webSocketConnection) this.webSocketConnection = new MockWS();
  });
}

// Wallet.computeY stand-in: the default hash, since no test overrides the hook here.
const computeY = hashToCurveHexForKeyset;

/**
 * Only what WalletEvents touches.
 */
class MockWallet {
  public mint = new MockMint();
  public computeY = computeY;
  public unit = 'sat';
  public getMintInfo = vi.fn((): { isSupported: (n: number) => any } => {
    throw new Error('Mint info not initialized');
  });
  public checkProofsStates = vi.fn(async (): Promise<any[]> => []);
  public checkMintQuote = vi.fn(async (_m: string, quote: string): Promise<any> => ({ quote }));
  public checkMintQuoteBatch = vi.fn(async (_m: string, quotes: string[]): Promise<any[]> =>
    quotes.map((quote) => ({ quote })),
  );
  public checkMeltQuote = vi.fn(async (_m: string, quote: string): Promise<any> => ({ quote }));
}

/**
 * Mint info advertising these NUT-17 commands.
 */
const nut17 = (commands: string[]) => ({
  isSupported: () => ({
    supported: true,
    params: [{ method: 'bolt11', unit: 'sat', commands }],
  }),
});

describe('WalletEvents', () => {
  let mock: MockWallet;
  let events: WalletEvents;

  beforeEach(() => {
    vi.useRealTimers();
    mock = new MockWallet();
    // @ts-expect-error only the mocked subset is injected
    events = new WalletEvents(mock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe('basic subscriptions', () => {
    it('mintQuoteUpdates subscribes and receives updates', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      const canceller = await events.mintQuoteUpdates(['a', 'b'], cb, err);

      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'a', state: 'PAID', amount: 1 });

      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ quote: 'a' }));
      expect(typeof canceller).toBe('function');
    });

    it('reports the websocket mode on the first frame when pollMs is unset', async () => {
      const modes: string[] = [];
      await events.mintQuoteUpdates(['a'], vi.fn(), vi.fn(), { onMode: (m) => modes.push(m) });
      const ws = mock.mint.webSocketConnection!;
      expect(modes).toEqual([]);
      ws.emit('bolt11_mint_quote', { quote: 'a', state: 'PAID', amount: 1 });
      ws.emit('bolt11_mint_quote', { quote: 'a', state: 'ISSUED', amount: 1 });
      expect(modes).toEqual(['websocket']);
    });

    it.each([
      [undefined, 'abort'],
      [undefined, 'cancel'],
      [100, 'abort'],
      [100, 'cancel'],
    ] as const)('drops the first frame (pollMs %s, %s in onMode)', async (pollMs, stop) => {
      const ac = new AbortController();
      const cb = vi.fn();
      const cancel = await events.mintQuoteUpdates(['a'], cb, vi.fn(), {
        pollMs,
        signal: ac.signal,
        onMode: () => (stop === 'abort' ? ac.abort() : cancel()),
      });
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'a', state: 'PAID', amount: 1 });
      expect(ws.count('bolt11_mint_quote')).toBe(0);
      expect(cb).not.toHaveBeenCalled();
    });

    it('mintQuotePaid only forwards PAID', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      await events.mintQuotePaid('x', cb, err);

      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'x', state: 'UNPAID' });
      expect(cb).not.toHaveBeenCalled();

      ws.emit('bolt11_mint_quote', { quote: 'x', state: 'PAID', amount: 1 });
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ quote: 'x' }));
    });

    it.each([
      ['nothing paid', 0, 0],
      ['everything issued', 42, 42],
    ])('mintQuotePaid reads the accounting over a PAID state (%s)', async (_, paid, issued) => {
      const cb = vi.fn();
      await events.mintQuotePaid('acct', cb, vi.fn());
      const ws = mock.mint.webSocketConnection!;
      const frame = { quote: 'acct', state: 'PAID', amount: 42, amount_issued: issued };
      ws.emit('bolt11_mint_quote', { ...frame, amount_paid: paid });
      expect(cb).not.toHaveBeenCalled();

      ws.emit('bolt11_mint_quote', { ...frame, amount_paid: issued + 42 });
      expect(cb).toHaveBeenCalledTimes(1);
      const p = cb.mock.calls[0][0];
      expect(p.amount_paid.greaterThan(p.amount_issued)).toBe(true);
    });

    it('mintQuotePaid forwards a quote whose accounting is paid beyond issued, whatever its state', async () => {
      const cb = vi.fn();
      await events.mintQuotePaid('acct2', cb, vi.fn());
      mock.mint.webSocketConnection!.emit('bolt11_mint_quote', {
        quote: 'acct2',
        state: 'ISSUED',
        amount: 10,
        amount_paid: 20,
        amount_issued: 10,
      });
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ quote: 'acct2' }));
    });

    it('meltQuoteUpdates subscribes and receives updates', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      await events.meltQuoteUpdates(['m1'], cb, err);

      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_melt_quote', { quote: 'm1', state: 'PAID' });
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ quote: 'm1' }));
    });

    it('meltQuotePaid only forwards PAID', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      await events.meltQuotePaid('m2', cb, err);

      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_melt_quote', { quote: 'm2', state: 'UNPAID' });
      expect(cb).not.toHaveBeenCalled();

      ws.emit('bolt11_melt_quote', { quote: 'm2', state: 'PAID' });
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ quote: 'm2' }));
    });

    it('mintQuoteUpdates normalises amounts the way the HTTP path does', async () => {
      const cb = vi.fn();
      await events.mintQuoteUpdates(['n1'], cb, vi.fn());
      mock.mint.webSocketConnection!.emit('bolt11_mint_quote', {
        quote: 'n1',
        state: 'PAID',
        amount: 5,
        amount_paid: 5,
        amount_issued: 0,
      });
      const p = cb.mock.calls[0][0];
      expect(p.amount).toBeInstanceOf(Amount);
      expect(p.amount_paid.equals(5)).toBe(true);
      expect(p.amount_issued.isZero()).toBe(true);
    });

    it('mintQuoteUpdates fills the NUT-04 base fields a lean NUT-17 frame leaves out', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      await events.mintQuoteUpdates(['n3'], cb, err);
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'n3', state: 'PAID', amount: 64, unit: 'sat' });
      const p = cb.mock.calls[0][0];
      expect(p.method).toBe('bolt11');
      expect(p.amount_paid.equals(64)).toBe(true);
      expect(p.amount_issued.isZero()).toBe(true);
      expect(p.updated_at).toBeNull();

      ws.emit('bolt11_mint_quote', { quote: 'n3', state: 'PAID' });
      expect(cb).toHaveBeenCalledTimes(1);
      expect(err).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Invalid mint quote update' }),
      );
    });

    it('meltQuoteUpdates fills method, nulls an absent preimage and drops a mismatched one', async () => {
      const logger = {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        log: vi.fn(),
      };
      const ws = new MockWS();
      const wallet = {
        mint: { connectWebSocket: vi.fn(async () => {}), webSocketConnection: ws },
        computeY,
        logger,
      };
      const ev = new WalletEvents(wallet as any);
      const cb = vi.fn();
      await ev.meltQuoteUpdates(['n4'], cb, vi.fn());

      ws.emit('bolt11_melt_quote', {
        quote: 'n4',
        state: 'UNPAID',
        amount: 10,
        fee_reserve: 1,
        expiry: 5,
      });
      expect(cb.mock.calls[0][0]).toMatchObject({
        method: 'bolt11',
        payment_preimage: null,
        expiry: 5,
      });

      const preimage = 'ab'.repeat(32);
      const invoiceFor = (hashHex: string) =>
        bech32.encode(
          'lnbc',
          [
            ...new Array<number>(7).fill(0),
            1,
            1,
            20,
            ...bech32.toWords(hexToBytes(hashHex)),
          ].concat(new Array<number>(104).fill(0)),
          false,
        );
      const good = invoiceFor(bytesToHex(sha256(hexToBytes(preimage))));
      ws.emit('bolt11_melt_quote', {
        quote: 'n4',
        state: 'PAID',
        amount: 10,
        request: good,
        payment_preimage: preimage,
      });
      expect(cb.mock.calls[1][0].payment_preimage).toBe(preimage);

      const other = invoiceFor(bytesToHex(sha256(hexToBytes('00'.repeat(31) + '01'))));
      ws.emit('bolt11_melt_quote', {
        quote: 'n4',
        state: 'PAID',
        amount: 10,
        request: other,
        payment_preimage: preimage,
      });
      expect(cb.mock.calls[2][0].payment_preimage).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        'Mint returned a payment_preimage that does not match the invoice',
        { op: 'bolt11 melt quote update' },
      );

      ws.emit('bolt11_melt_quote', {
        quote: 'n4',
        state: 'PAID',
        amount: 10,
        request: good,
        payment_preimage: true,
      });
      expect(cb.mock.calls[3][0].payment_preimage).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        'Mint returned a payment_preimage that is not a string',
        { op: 'bolt11 melt quote update' },
      );
    });

    it('meltQuoteUpdates normalises amount, fee reserve and change signatures', async () => {
      const cb = vi.fn();
      await events.meltQuoteUpdates(['n2'], cb, vi.fn());
      mock.mint.webSocketConnection!.emit('bolt11_melt_quote', {
        quote: 'n2',
        state: 'PAID',
        amount: 10,
        fee_reserve: 2,
        change: [{ id: '00bd033559de27d0', amount: 1, C_: '02' + 'ab'.repeat(32) }],
      });
      const p = cb.mock.calls[0][0];
      expect(p.amount.equals(10)).toBe(true);
      expect(p.fee_reserve.equals(2)).toBe(true);
      expect(p.change[0].amount).toBeInstanceOf(Amount);
      expect(p.change[0].amount.isZero()).toBe(false);
    });

    it('a quote update with a malformed amount goes to the error callback', async () => {
      for (const kind of ['bolt11_mint_quote', 'bolt11_melt_quote'] as const) {
        const cb = vi.fn();
        const err = vi.fn();
        const subscribe =
          kind === 'bolt11_mint_quote' ? events.mintQuoteUpdates : events.meltQuoteUpdates;
        await subscribe.call(events, ['n3'], cb, err);
        mock.mint.webSocketConnection!.emit(kind, { quote: 'n3', amount: 'ten' });
        expect(cb).not.toHaveBeenCalled();
        expect(err).toHaveBeenCalledTimes(1);
        expect(err.mock.calls[0][0]).toBeInstanceOf(Error);
      }
    });

    it('proofStateUpdates subscribes and forwards payloads with proof attached', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's1', C: 'test' },
      ];
      await events.proofStateUpdates(proofs, cb, err);

      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state'); // use the Y that WalletEvents subscribed with
      ws.emitProof({ Y, state: 0 });

      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ Y, state: 0 }));
    });

    it('proofStateUpdates accepts ProofLike-shaped input and preserves its type', async () => {
      type StoredProof = {
        id: string;
        amount: number;
        secret: string;
        C: string;
        reserved: boolean;
      };
      const stored: StoredProof[] = [
        { amount: 2, id: '00bd033559de27d0', secret: 's1', C: 'test', reserved: false },
      ];
      const seen: Array<{ proof: StoredProof }> = [];
      const err = vi.fn();
      await events.proofStateUpdates<StoredProof>(stored, (p) => seen.push(p), err);

      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, state: 0 });

      expect(seen).toHaveLength(1);
      expect(seen[0].proof).toBe(stored[0]);
      // input shape (number amount, reserved field) is preserved
      expect(seen[0].proof.reserved).toBe(false);
      expect(typeof seen[0].proof.amount).toBe('number');
    });

    it('proofStateUpdates refuses a keyset version this build cannot read', async () => {
      // computeY gates the curve, so a subscription that could only ever watch the wrong Y must
      // be refused before any socket is opened.
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '04' + '11'.repeat(32), secret: 's1', C: 'test' },
      ];
      await expect(events.proofStateUpdates(proofs, vi.fn(), vi.fn())).rejects.toThrow(/Upgrade/);
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();
      expect(mock.mint.webSocketConnection).toBeUndefined();
    });

    it('proofStateUpdates rejects an aborted signal before opening a socket', async () => {
      const ac = new AbortController();
      ac.abort();
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's1', C: 'a' },
      ];
      await expect(
        events.proofStateUpdates(proofs, vi.fn(), vi.fn(), { signal: ac.signal }),
      ).rejects.toThrow(/aborted/);
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();
    });

    it('proofStateUpdates throws on duplicate proof secrets', async () => {
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 'same', C: 'a' },
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 'same', C: 'b' },
      ];
      await expect(events.proofStateUpdates(proofs, vi.fn(), vi.fn())).rejects.toThrow(
        /Duplicate proof secret/,
      );
    });

    it('proofStateUpdates ignores updates for an unsubscribed Y', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's1', C: 'test' },
      ];
      await events.proofStateUpdates(proofs, cb, err);

      const ws = mock.mint.webSocketConnection!;
      // Simulate a misbehaving mint sending a Y the wallet never subscribed to.
      ws.emitProofRaw({ Y: 'bogus_Y_from_malicious_mint', state: 0 });

      expect(cb).not.toHaveBeenCalled();
      expect(err).not.toHaveBeenCalled();
    });

    it('proofStateUpdates ignores prototype-key Ys (no pollution lookup)', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's1', C: 'test' },
      ];
      await events.proofStateUpdates(proofs, cb, err);

      const ws = mock.mint.webSocketConnection!;
      // A plain-object proofMap would resolve these to inherited values
      // (Object.prototype, the constructor, etc.) and bypass the unknown-Y guard.
      ws.emitProofRaw({ Y: '__proto__', state: 0 });
      ws.emitProofRaw({ Y: 'constructor', state: 0 });
      ws.emitProofRaw({ Y: 'hasOwnProperty', state: 0 });
      ws.emitProofRaw({ Y: 'toString', state: 0 });

      expect(cb).not.toHaveBeenCalled();
      expect(err).not.toHaveBeenCalled();
    });
  });

  describe('onceMintPaid', () => {
    it('resolves on PAID and unsubscribes (async canceller)', async () => {
      const p = events.onceMintPaid('q1');
      await flushMicrotasks(); // wait for subscription to be created
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'q1', state: 'PAID', amount: 123 });
      const res = await p;
      expect(res).toMatchObject({ quote: 'q1', amount: Amount.from(123) });
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalled();
    });

    it('rejects with AbortError', async () => {
      const ac = new AbortController();
      const p = events.onceMintPaid('q2', { signal: ac.signal });
      ac.abort();
      await expect(p).rejects.toMatchObject({ name: 'AbortError' });
      const ws = mock.mint.webSocketConnection!;
      await flushMicrotasks();
      // Aborted before the connect settled, so the filters were never sent.
      expect(ws.createSubscription).not.toHaveBeenCalled();
    });

    it('rejects on timeout and sends nothing once the connect settles', async () => {
      vi.useFakeTimers();
      const p = events.onceMintPaid('q3', { timeoutMs: 10 });
      vi.advanceTimersByTime(11);
      await expect(p).rejects.toThrow(/Timeout waiting for mint paid/);
      const ws = mock.mint.webSocketConnection!;
      await flushMicrotasks();
      expect(ws.createSubscription).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('propagates underlying error and unsubscribes', async () => {
      const p = events.onceMintPaid('q4');
      await flushMicrotasks(); // wait for subscription
      const ws = mock.mint.webSocketConnection!;
      ws.fail('bolt11_mint_quote', new Error('boom'));
      await expect(p).rejects.toThrow('boom');
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalled();
    });
  });

  describe('onceAnyMintPaid', () => {
    it.each([1, 2])('cleans up when onMode aborts during registration %i', async (at) => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      const ac = new AbortController();
      let modes = 0;
      const pending = events.onceAnyMintPaid(['a', 'b'], {
        pollMs: 10,
        signal: ac.signal,
        onMode: () => {
          if (++modes === at) ac.abort();
        },
      });
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(30);
      expect(modes).toBe(at);
      // Only a watch registered before the abort may have polled
      const checked = mock.checkMintQuote.mock.calls.map(([, id]) => id);
      expect(checked).toEqual(at === 1 ? [] : ['a']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('resolves when the first is PAID and cancels the rest', async () => {
      const p = events.onceAnyMintPaid(['a', 'b', 'c']);
      await flushMicrotasks(); // subs ready
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'b', state: 'PAID', amount: 42 });
      const res = await p;
      expect(res).toMatchObject({
        id: 'b',
        quote: expect.objectContaining({ amount: Amount.from(42) }),
      });
      await flushMicrotasks();
      expect(ws.cancelSubscription.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it('honours AbortSignal', async () => {
      const ac = new AbortController();
      const p = events.onceAnyMintPaid(['x', 'y'], { signal: ac.signal });
      await flushMicrotasks(); // subs ready
      ac.abort();
      await expect(p).rejects.toMatchObject({ name: 'AbortError' });
      const ws = mock.mint.webSocketConnection!;
      expect(ws.cancelSubscription).toHaveBeenCalledTimes(2);
      expect(ws.count('bolt11_mint_quote')).toBe(0);
    });

    it('times out if none paid', async () => {
      vi.useFakeTimers();
      const p = events.onceAnyMintPaid(['x1', 'x2'], { timeoutMs: 5 });
      vi.advanceTimersByTime(6);
      await expect(p).rejects.toThrow(/Timeout waiting for any mint paid/);
      const ws = mock.mint.webSocketConnection!;
      await flushMicrotasks();
      // Timed out before the socket connected, so the ids never reach the wire
      expect(ws.createSubscription).not.toHaveBeenCalled();
      expect(ws.count('bolt11_mint_quote')).toBe(0);
      vi.useRealTimers();
    });

    it('rejects when ids is empty', async () => {
      await expect(events.onceAnyMintPaid([])).rejects.toThrow(/No quote ids provided/);
    });

    it('failOnError=true rejects on first error and cancels the rest', async () => {
      const p = events.onceAnyMintPaid(['f1', 'f2', 'f3'], { failOnError: true });
      await flushMicrotasks(); // subs ready
      const ws = mock.mint.webSocketConnection!;
      ws.fail('bolt11_mint_quote', new Error('bad'));
      await expect(p).rejects.toThrow(/bad/);
      await flushMicrotasks();
      expect(ws.cancelSubscription.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it('dedupes ids, resolves on first unique winner', async () => {
      const p = events.onceAnyMintPaid(['dup', 'dup', 'other']);
      await flushMicrotasks(); // subs ready
      const ws = mock.mint.webSocketConnection!;
      expect(ws.count('bolt11_mint_quote')).toBe(2); // dup + other
      ws.emit('bolt11_mint_quote', { quote: 'dup', state: 'PAID', amount: 1 });
      const res = await p;
      expect(res.id).toBe('dup');
    });

    it('normalizes non-Error objects when subs error (stringified JSON)', async () => {
      const p = events.onceAnyMintPaid(['e1', 'e2']);
      await flushMicrotasks(); // subs ready

      const ws = mock.mint.webSocketConnection!;
      // Our WS mock broadcasts the same error to all subs per call; the first call
      // already empties the set. So assert we get *a* JSON-stringified object.
      ws.fail('bolt11_mint_quote', { code: 1, msg: 'x' } as any);
      ws.fail('bolt11_mint_quote', { code: 2, msg: 'y' } as any);

      await expect(p).rejects.toThrow(/"code":\s*\d/);
    });

    it('safeStringify fallback path via object containing BigInt', async () => {
      const p = events.onceMintPaid('bigobj');
      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      ws.fail('bolt11_mint_quote', { n: 10n } as any);
      await expect(p).rejects.toThrow(/\[object Object\]/);
    });

    it('primitive BigInt errors normalize to the object tag', async () => {
      const p = events.onceMintPaid('big-prim');
      await flushMicrotasks(); // sub ready

      const ws = mock.mint.webSocketConnection!;
      ws.fail('bolt11_mint_quote', 10n);

      // With current normalizeError/safeStringify, primitives fall back to
      // Object.prototype.toString => "[object BigInt]".
      await expect(p).rejects.toThrow(/\[object BigInt\]/);
    });
  });

  describe('onceMeltPaid', () => {
    it('resolves when melt is PAID and auto-unsubscribes', async () => {
      const p = events.onceMeltPaid('m1');
      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_melt_quote', { quote: 'm1', state: 'PAID', amount: 7 });
      const res = await p;
      expect(res).toMatchObject({ quote: 'm1', amount: Amount.from(7) });
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalled();
    });
  });

  describe('onceMeltPaid extra branches', () => {
    it('rejects with AbortError and unsubscribes', async () => {
      const ac = new AbortController();
      const rmSpy = vi.spyOn(ac.signal, 'removeEventListener');
      const p = events.onceMeltPaid('m-abort', { signal: ac.signal });
      ac.abort();
      await expect(p).rejects.toMatchObject({ name: 'AbortError' });
      const ws = mock.mint.webSocketConnection!;
      await flushMicrotasks();
      // Aborted before the connect settled, so the filters were never sent.
      expect(ws.createSubscription).not.toHaveBeenCalled();
      expect(rmSpy).toHaveBeenCalled();
    });

    it('rejects on timeout and sends nothing once the connect settles', async () => {
      vi.useFakeTimers();
      const p = events.onceMeltPaid('m-timeout', { timeoutMs: 10 });
      vi.advanceTimersByTime(11);
      await expect(p).rejects.toThrow(/Timeout waiting for melt paid/);
      const ws = mock.mint.webSocketConnection!;
      await flushMicrotasks();
      expect(ws.createSubscription).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('unsubscribes a live subscription on timeout', async () => {
      vi.useFakeTimers();
      const p = events.onceMeltPaid('m-live', { timeoutMs: 10 });
      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      expect(ws.createSubscription).toHaveBeenCalled();
      vi.advanceTimersByTime(11);
      await expect(p).rejects.toThrow(/Timeout waiting for melt paid/);
      expect(ws.cancelSubscription).toHaveBeenCalled();
      expect(ws.count('bolt11_melt_quote')).toBe(0);
      vi.useRealTimers();
    });

    it('propagates underlying error and unsubscribes', async () => {
      const p = events.onceMeltPaid('m-error');
      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      ws.fail('bolt11_melt_quote', new Error('melt-boom'));
      await expect(p).rejects.toThrow('melt-boom');
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalled();
    });

    it('resolves and removes listener when a signal was provided', async () => {
      const ac = new AbortController();
      const rmSpy = vi.spyOn(ac.signal, 'removeEventListener');
      const p = events.onceMeltPaid('m-ok', { signal: ac.signal });
      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_melt_quote', { quote: 'm-ok', state: 'PAID', amount: 1 });
      await expect(p).resolves.toMatchObject({ quote: 'm-ok' });
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalled();
      expect(rmSpy).toHaveBeenCalled();
    });
  });

  describe('proofStatesStream', () => {
    it('surfaces setup errors via the consumer (no hang, no unhandled rejection)', async () => {
      // Vitest fails the test on any unhandled rejection, so reaching the
      // explicit rejection assertion below also proves cancelP did not leak.
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 'dup', C: 'a' },
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 'dup', C: 'b' },
      ];
      const iter = events.proofStatesStream(proofs);
      await expect(
        (async () => {
          for await (const _ of iter) {
            // should never yield
          }
        })(),
      ).rejects.toThrow(/Duplicate proof secret/);
    });

    it('yields buffered payloads, then throws the wallet error and cancels', async () => {
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's1', C: 'test' },
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's2', C: 'test2' },
      ];
      const iter = events.proofStatesStream(proofs);

      const out: unknown[] = [];
      const consumer = (async () => {
        for await (const item of iter) out.push(item);
        return out;
      })();

      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      const [y1, y2] = ws.firstFilters('proof_state');
      ws.emitProof({ Y: y1, state: 0 });
      ws.emitProof({ Y: y2, state: 1 });
      ws.fail('proof_state', new Error('ws-down'));

      await expect(consumer).rejects.toThrow('ws-down');
      expect(out).toEqual([
        expect.objectContaining({ Y: y1, state: 0 }),
        expect.objectContaining({ Y: y2, state: 1 }),
      ]);

      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalled();
    });

    it('aborts the stream and cancels subscription', async () => {
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's1', C: 'test' },
      ];

      const ac = new AbortController();
      const iter = events.proofStatesStream(proofs, { signal: ac.signal });

      const consumed: unknown[] = [];
      const consumer = (async () => {
        for await (const x of iter) consumed.push(x);
        return consumed;
      })();

      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, state: 0 });
      ac.abort();

      const result = await consumer;
      expect(result).toEqual([expect.objectContaining({ Y, state: 0 })]);

      // The abort hook and the stream's own cleanup both reach the canceller
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalledTimes(1);
    });

    it('buffers with maxBuffer, drops oldest by default, calls onDrop', async () => {
      const proofs: Proof[] = [{ amount: Amount.from(1), id: 'i', secret: 's', C: 'c' }];
      const dropped: any[] = [];
      const ac = new AbortController();
      const iter = events.proofStatesStream(proofs, {
        maxBuffer: 2,
        signal: ac.signal,
        onDrop: (p) => dropped.push(p),
      });

      const out: any[] = [];
      const consumer = (async () => {
        for await (const x of iter) out.push(x);
        return out;
      })();

      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, n: 1 });
      ws.emitProof({ Y, n: 2 });
      ws.emitProof({ Y, n: 3 }); // drop {n:1}
      ac.abort();

      const result = await consumer;
      expect(dropped).toEqual([expect.objectContaining({ n: 1 })]);
      expect(result).toEqual([
        expect.objectContaining({ n: 2 }),
        expect.objectContaining({ n: 3 }),
      ]);
    });

    it('drop:newest discards incoming payload and reports it via onDrop', async () => {
      const proofs: Proof[] = [{ amount: Amount.from(1), id: 'i', secret: 's', C: 'c' }];
      const dropped: any[] = [];
      const ac = new AbortController();
      const iter = events.proofStatesStream(proofs, {
        maxBuffer: 2,
        drop: 'newest',
        signal: ac.signal,
        onDrop: (p) => dropped.push(p),
      });

      const out: any[] = [];
      const consumer = (async () => {
        for await (const x of iter) out.push(x);
        return out;
      })();

      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, n: 1 });
      ws.emitProof({ Y, n: 2 });
      ws.emitProof({ Y, n: 3 }); // dropped
      ac.abort();

      const result = await consumer;
      expect(dropped).toEqual([expect.objectContaining({ n: 3 })]);
      expect(result).toEqual([
        expect.objectContaining({ n: 1 }),
        expect.objectContaining({ n: 2 }),
      ]);
    });

    it.each([
      ['throwing', 'oldest', 2],
      ['throwing', 'newest', 1],
      ['rejecting', 'oldest', 2],
      ['rejecting', 'newest', 1],
    ] as const)('%s onDrop is contained (drop: %s)', async (mode, drop, kept) => {
      const fail = () => {
        throw new Error('ignore');
      };
      const proofs: Proof[] = [{ amount: Amount.from(1), id: 'i', secret: 's', C: 'c' }];
      const ac = new AbortController();
      const iter = events.proofStatesStream(proofs, {
        maxBuffer: 1,
        drop,
        signal: ac.signal,
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
        onDrop: mode === 'throwing' ? fail : async () => fail(),
      });

      const out: any[] = [];
      const consumer = (async () => {
        for await (const x of iter) out.push(x);
        return out;
      })();

      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, n: 1 });
      ws.emitProof({ Y, n: 2 }); // buffer full: onDrop fails (contained)
      ac.abort();

      const result = await consumer;
      await flushMicrotasks();
      expect(result).toEqual([expect.objectContaining({ n: kept })]);
    });
  });

  describe('proofStatesStream polling fallback', () => {
    const proofs: Proof[] = [
      { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's1', C: 'test' },
    ];
    const state = (state: CheckStateEnum) => ({ Y: 'y1', state, witness: null });

    it('rejects a pollMs that is not a positive number', async () => {
      await expect(
        events.proofStateUpdates(proofs, vi.fn(), vi.fn(), { pollMs: 0 }),
      ).rejects.toThrow(/positive/);
      await expect(
        (async () => {
          for await (const _ of events.proofStatesStream(proofs, { pollMs: 0 })) {
            // never yields
          }
        })(),
      ).rejects.toThrow(/positive/);
    });

    it('polls when the mint does not push proof states', async () => {
      mock.getMintInfo.mockReturnValue(nut17(['bolt11_mint_quote']));
      mock.checkProofsStates.mockResolvedValue([state(CheckStateEnum.UNSPENT)]);
      const modes: string[] = [];
      const ac = new AbortController();
      const out: unknown[] = [];
      for await (const u of events.proofStatesStream(proofs, {
        signal: ac.signal,
        pollMs: 1000,
        onMode: (m) => modes.push(m),
      })) {
        out.push(u);
        ac.abort();
      }
      expect(modes).toEqual(['polling']);
      expect(out).toEqual([
        expect.objectContaining({ state: CheckStateEnum.UNSPENT, proof: proofs[0] }),
      ]);
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();
    });

    it('stays on the websocket when the replay arrives', async () => {
      const modes: string[] = [];
      const ac = new AbortController();
      const out: unknown[] = [];
      const consumer = (async () => {
        for await (const u of events.proofStatesStream(proofs, {
          signal: ac.signal,
          pollMs: 1000,
          onMode: (m) => modes.push(m),
        })) {
          out.push(u);
          ac.abort();
        }
      })();
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, state: CheckStateEnum.UNSPENT });
      await consumer;
      expect(modes).toEqual(['websocket']);
      expect(out).toEqual([expect.objectContaining({ Y, state: CheckStateEnum.UNSPENT })]);
      expect(mock.checkProofsStates).not.toHaveBeenCalled();
    });

    it('falls back to polling when the replay never arrives', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17(['proof_state']));
      mock.checkProofsStates.mockResolvedValue([state(CheckStateEnum.UNSPENT)]);
      const modes: string[] = [];
      const ac = new AbortController();
      const out: unknown[] = [];
      const consumer = (async () => {
        for await (const u of events.proofStatesStream(proofs, {
          signal: ac.signal,
          pollMs: 1000,
          replayTimeoutMs: 50,
          onMode: (m) => modes.push(m),
        })) {
          out.push(u);
          ac.abort();
        }
      })();
      await vi.advanceTimersByTimeAsync(60);
      await consumer;
      expect(modes).toEqual(['polling']);
      expect(out).toEqual([expect.objectContaining({ state: CheckStateEnum.UNSPENT })]);
      expect(mock.mint.webSocketConnection!.cancelSubscription).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it('falls back to polling after a websocket error', async () => {
      mock.checkProofsStates.mockResolvedValue([state(CheckStateEnum.SPENT)]);
      const modes: string[] = [];
      const ac = new AbortController();
      const out: any[] = [];
      const consumer = (async () => {
        for await (const u of events.proofStatesStream(proofs, {
          signal: ac.signal,
          pollMs: 1000,
          onMode: (m) => modes.push(m),
        })) {
          out.push(u);
          if (u.state === CheckStateEnum.SPENT) ac.abort();
        }
      })();
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, state: CheckStateEnum.UNSPENT });
      await flushMicrotasks();
      ws.fail('proof_state', new Error('ws-down'));
      await consumer;
      expect(modes).toEqual(['websocket', 'polling']);
      expect(out.map((u) => u.state)).toEqual([CheckStateEnum.UNSPENT, CheckStateEnum.SPENT]);
    });

    it.each([CheckStateEnum.UNSPENT, CheckStateEnum.SPENT])(
      'polls the same secret on keysets that hash it differently independently (second proof %s)',
      async (secondState) => {
        vi.useFakeTimers();
        mock.getMintInfo.mockReturnValue(nut17([]));
        // A point secret hashes as text before v3 and as its raw 33 bytes on v3.
        const shared = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
        const refs = [
          { id: '00bd033559de27d0', secret: shared },
          { id: '02' + '11'.repeat(32), secret: shared },
        ];
        mock.checkProofsStates.mockResolvedValue(
          refs.map(({ secret, id }, i) => ({
            Y: computeY(secret, id),
            state: i === 0 ? CheckStateEnum.UNSPENT : secondState,
            witness: null,
          })),
        );
        const seen: string[] = [];
        const cancel = await events.proofStateUpdates(
          refs,
          ({ proof }) => seen.push(proof.id),
          vi.fn(),
          { pollMs: 10 },
        );
        await vi.advanceTimersByTimeAsync(10);
        cancel();
        expect(mock.checkProofsStates).toHaveBeenCalledTimes(2);
        expect(seen).toEqual(refs.map((p) => p.id));
      },
    );

    it('polling yields state changes only', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      mock.checkProofsStates
        .mockResolvedValueOnce([state(CheckStateEnum.UNSPENT)])
        .mockResolvedValueOnce([state(CheckStateEnum.UNSPENT)])
        .mockResolvedValue([state(CheckStateEnum.SPENT)]);
      const ac = new AbortController();
      const out: any[] = [];
      const consumer = (async () => {
        for await (const u of events.proofStatesStream(proofs, { signal: ac.signal, pollMs: 10 })) {
          out.push(u);
          if (u.state === CheckStateEnum.SPENT) ac.abort();
        }
      })();
      await vi.advanceTimersByTimeAsync(35);
      await consumer;
      expect(out.map((u) => u.state)).toEqual([CheckStateEnum.UNSPENT, CheckStateEnum.SPENT]);
      expect(mock.checkProofsStates).toHaveBeenCalledTimes(3);
      vi.useRealTimers();
    });

    it('polling throws after repeated failures', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      mock.checkProofsStates.mockRejectedValue(new Error('429'));
      const consumer = (async () => {
        for await (const _ of events.proofStatesStream(proofs, { pollMs: 10 })) {
          // never yields
        }
      })();
      const settled = expect(consumer).rejects.toThrow('429');
      await vi.advanceTimersByTimeAsync(65); // polls at 0, 20 and 60 ms with backoff
      await settled;
      expect(mock.checkProofsStates).toHaveBeenCalledTimes(3);
      vi.useRealTimers();
    });
  });

  describe('quote subscriptions polling fallback', () => {
    it('skips the first poll when onMode aborts during setup', async () => {
      mock.getMintInfo.mockReturnValue(nut17([]));
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a'], vi.fn(), vi.fn(), {
        pollMs: 10,
        signal: ac.signal,
        onMode: () => ac.abort(),
      });
      expect(mock.checkMintQuote).not.toHaveBeenCalled();
    });

    it('a watch started already aborted sends nothing', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      const ac = new AbortController();
      ac.abort();
      await events.mintQuoteUpdates(['a'], vi.fn(), vi.fn(), { pollMs: 10, signal: ac.signal });
      await events.meltQuoteUpdates(['a'], vi.fn(), vi.fn(), { pollMs: 10, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(25);
      expect(mock.checkMintQuote).not.toHaveBeenCalled();
      expect(mock.checkMeltQuote).not.toHaveBeenCalled();
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('stops between quote checks once aborted mid-poll', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      const ac = new AbortController();
      mock.checkMeltQuote.mockImplementation(async (_m: string, id: string) => {
        ac.abort();
        return { quote: id, state: 'UNPAID' };
      });
      await events.meltQuoteUpdates(['a', 'b'], vi.fn(), vi.fn(), {
        pollMs: 10,
        signal: ac.signal,
      });
      await vi.advanceTimersByTimeAsync(25);
      expect(mock.checkMeltQuote).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it('stops delivering a poll when the first update aborts the watch', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      mock.checkMeltQuote.mockImplementation(async (_method, quote) => ({
        quote,
        state: 'UNPAID',
      }));
      const ac = new AbortController();
      const cb = vi.fn(() => ac.abort());
      await events.meltQuoteUpdates(['a', 'b'], cb, vi.fn(), { pollMs: 10, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(0);
      expect(mock.checkMeltQuote).toHaveBeenCalledTimes(2);
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('an abort on the last allowed failure ends the poll without an error', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      const ac = new AbortController();
      mock.checkMeltQuote
        .mockRejectedValueOnce(new Error('rate limited'))
        .mockRejectedValueOnce(new Error('rate limited'))
        .mockImplementationOnce(async () => {
          ac.abort();
          throw new Error('aborted mid-request');
        });
      const err = vi.fn();
      await events.meltQuoteUpdates(['a'], vi.fn(), err, { pollMs: 10, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(200);
      expect(mock.checkMeltQuote).toHaveBeenCalledTimes(3);
      expect(err).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('passes the watch signal to the proof-state check', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      const proofs: Proof[] = [
        { amount: Amount.from(2), id: '00bd033559de27d0', secret: 's1', C: 'a' },
      ];
      const ac = new AbortController();
      await events.proofStateUpdates(proofs, vi.fn(), vi.fn(), { pollMs: 10, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(5);
      ac.abort();
      expect(mock.checkProofsStates).toHaveBeenCalledWith(proofs, {
        signal: expect.any(AbortSignal),
      });
      vi.useRealTimers();
    });

    it('onceMintPaid polls until PAID when the mint cannot push quotes', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17(['proof_state']));
      mock.checkMintQuote
        .mockResolvedValueOnce({ quote: 'q', state: 'UNPAID' })
        .mockResolvedValue({ quote: 'q', state: 'PAID' });
      const modes: string[] = [];
      const p = events.onceMintPaid('q', { pollMs: 10, onMode: (m) => modes.push(m) });
      await vi.advanceTimersByTimeAsync(15);
      await expect(p).resolves.toMatchObject({ quote: 'q', state: 'PAID' });
      expect(modes).toEqual(['polling']);
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();
      // resolution cancels the watch: no further polls
      await vi.advanceTimersByTimeAsync(50);
      expect(mock.checkMintQuote).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it('mintQuoteUpdates stays on the websocket when the replay arrives, then survives its error', async () => {
      const cb = vi.fn();
      const err = vi.fn();
      const modes: string[] = [];
      mock.checkMintQuote.mockResolvedValue({ quote: 'a', state: 'PAID' });
      const cancel = await events.mintQuoteUpdates(['a'], cb, err, {
        pollMs: 1000,
        onMode: (m) => modes.push(m),
      });
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'a', state: 'UNPAID' });
      expect(modes).toEqual(['websocket']);
      ws.fail('bolt11_mint_quote', new Error('ws-down'));
      await flushMicrotasks(4);
      expect(modes).toEqual(['websocket', 'polling']);
      expect(err).not.toHaveBeenCalled();
      expect(cb).toHaveBeenLastCalledWith(expect.objectContaining({ quote: 'a', state: 'PAID' }));
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalledTimes(1);
      cancel();
    });

    it('meltQuotePaid polls each quote and reports changes only', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      mock.checkMeltQuote
        .mockResolvedValueOnce({ quote: 'm', state: 'PENDING' })
        .mockResolvedValueOnce({ quote: 'm', state: 'PENDING' })
        .mockResolvedValue({ quote: 'm', state: 'PAID' });
      const cb = vi.fn();
      const err = vi.fn();
      const ac = new AbortController();
      await events.meltQuotePaid('m', cb, err, { pollMs: 10, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(25);
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ state: 'PAID' }));
      expect(mock.checkMeltQuote).toHaveBeenCalledTimes(3);
      ac.abort();
      await vi.advanceTimersByTimeAsync(50);
      expect(mock.checkMeltQuote).toHaveBeenCalledTimes(3);
      expect(err).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('another method names its own kind and check endpoint', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17(['bolt11_mint_quote']));
      const zero = { amount_paid: Amount.from(0), amount_issued: Amount.from(0), updated_at: null };
      mock.checkMintQuote
        .mockResolvedValueOnce({ quote: 'b12', ...zero })
        .mockResolvedValue({ quote: 'b12', ...zero, amount_paid: Amount.from(5) });
      // bolt12 is not listed, so this polls; paid is read off the amounts, there is no state
      const p = events.onceMintPaid('b12', { method: 'bolt12', pollMs: 10 });
      await vi.advanceTimersByTimeAsync(15);
      await expect(p).resolves.toMatchObject({ quote: 'b12' });
      expect(mock.checkMintQuote).toHaveBeenCalledWith('bolt12', 'b12', {
        signal: expect.any(AbortSignal),
      });
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();

      // listed, so the socket is used under its own kind
      mock.getMintInfo.mockReturnValue(nut17(['bolt12_melt_quote']));
      const cb = vi.fn();
      await events.meltQuotePaid('m12', cb, vi.fn(), { method: 'bolt12', pollMs: 10 });
      const ws = mock.mint.webSocketConnection!;
      expect(ws.firstFilters('bolt12_melt_quote')).toEqual(['m12']);
      vi.useRealTimers();
    });

    it('polling failures back off, then reach the error callback after the limit', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      mock.checkMintQuote.mockRejectedValue(new Error('429'));
      const err = vi.fn();
      await events.mintQuoteUpdates(['a'], vi.fn(), err, { pollMs: 10 });
      // polls at 0, 20 and 60 ms: each failure doubles the wait
      await vi.advanceTimersByTimeAsync(35);
      expect(mock.checkMintQuote).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(30);
      expect(mock.checkMintQuote).toHaveBeenCalledTimes(3);
      expect(err).toHaveBeenCalledWith(expect.objectContaining({ message: '429' }));
      vi.useRealTimers();
    });

    it('several mint quotes poll through the batch check', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      mock.checkMintQuoteBatch.mockResolvedValue([
        { quote: 'a', state: 'UNPAID' },
        { quote: 'b', state: 'PAID' },
      ]);
      const cb = vi.fn();
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a', 'b', 'a'], cb, vi.fn(), {
        pollMs: 10,
        signal: ac.signal,
      });
      await vi.advanceTimersByTimeAsync(15);
      ac.abort();
      expect(mock.checkMintQuoteBatch).toHaveBeenCalledWith('bolt11', ['a', 'b'], {
        signal: expect.any(AbortSignal),
      });
      expect(mock.checkMintQuote).not.toHaveBeenCalled();
      expect(cb).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it('batched polls stay within the mint max_batch_size', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue({
        isSupported: (n: number) =>
          n === 29
            ? { supported: true, params: { max_batch_size: 2 } }
            : { supported: true, params: [{ method: 'bolt11', unit: 'sat', commands: [] }] },
      });
      // A mint enforcing its limit refuses anything larger
      mock.checkMintQuoteBatch.mockImplementation(async (_m: string, quotes: string[]) => {
        if (quotes.length > 2) throw new HttpResponseError('batch too large', 400);
        return quotes.map((quote) => ({ quote, state: 'UNPAID' }));
      });
      const cb = vi.fn();
      const err = vi.fn();
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a', 'b', 'c', 'd', 'e'], cb, err, {
        pollMs: 10,
        signal: ac.signal,
      });
      await vi.advanceTimersByTimeAsync(5);
      ac.abort();
      expect(mock.checkMintQuoteBatch.mock.calls.map(([, quotes]) => quotes)).toEqual([
        ['a', 'b'],
        ['c', 'd'],
        ['e'],
      ]);
      expect(cb.mock.calls.map(([q]) => (q as { quote: string }).quote)).toEqual([
        'a',
        'b',
        'c',
        'd',
        'e',
      ]);
      expect(err).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    // Loaded info with no NUT-17 push, so the watch polls; `nut29` is what the mint advertises now
    const pollingInfo = (nut29: () => { supported: boolean; params?: object }) => ({
      isSupported: (n: number) =>
        n === 29
          ? nut29()
          : { supported: true, params: [{ method: 'bolt11', unit: 'sat', commands: [] }] },
    });

    it('batched polls follow a max_batch_size lowered after the watch starts', async () => {
      vi.useFakeTimers();
      let limit = 3;
      mock.getMintInfo.mockReturnValue(
        pollingInfo(() => ({ supported: true, params: { max_batch_size: limit } })),
      );
      // Like the wallet, refuse a batch over the current limit
      mock.checkMintQuoteBatch.mockImplementation(async (_m: string, quotes: string[]) => {
        if (quotes.length > limit) throw new CTSError('batch too large');
        return quotes.map((quote) => ({ quote, state: 'UNPAID' }));
      });
      const err = vi.fn();
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a', 'b', 'c'], vi.fn(), err, {
        pollMs: 10,
        signal: ac.signal,
      });
      await vi.advanceTimersByTimeAsync(5);
      limit = 2;
      await vi.advanceTimersByTimeAsync(10);
      ac.abort();
      expect(mock.checkMintQuoteBatch.mock.calls.map(([, quotes]) => quotes)).toEqual([
        ['a', 'b', 'c'],
        ['a', 'b'],
        ['c'],
      ]);
      expect(err).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('polls per quote once refreshed mint info drops NUT-29', async () => {
      vi.useFakeTimers();
      let nut29 = true;
      mock.getMintInfo.mockReturnValue(pollingInfo(() => ({ supported: nut29 })));
      mock.checkMintQuoteBatch.mockImplementation(async (_m: string, quotes: string[]) => {
        if (!nut29) throw new CTSError('mint does not advertise NUT-29');
        return quotes.map((quote) => ({ quote, state: 'UNPAID' }));
      });
      const err = vi.fn();
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a', 'b'], vi.fn(), err, { pollMs: 10, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(5);
      nut29 = false;
      await vi.advanceTimersByTimeAsync(10);
      ac.abort();
      expect(mock.checkMintQuoteBatch).toHaveBeenCalledTimes(1);
      expect(mock.checkMintQuote.mock.calls.map(([, id]) => id)).toEqual(['a', 'b']);
      expect(err).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('a mint refusing the batch endpoint (405) drops to one request per quote', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      mock.checkMintQuoteBatch.mockRejectedValue(new HttpResponseError('method not allowed', 405));
      mock.checkMintQuote.mockImplementation(async (_m: string, quote: string) => ({
        quote,
        state: 'UNPAID',
      }));
      const err = vi.fn();
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a', 'b'], vi.fn(), err, { pollMs: 10, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(15);
      ac.abort();
      expect(mock.checkMintQuoteBatch).toHaveBeenCalledTimes(1);
      expect(mock.checkMintQuote).toHaveBeenCalledTimes(4);
      expect(err).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('a mint that does not advertise NUT-29 is never asked to batch', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue({
        isSupported: (n: number) => ({
          supported: n !== 29,
          params: [{ method: 'bolt11', unit: 'sat', commands: [] }],
        }),
      });
      mock.checkMintQuote.mockImplementation(async (_m: string, quote: string) => ({
        quote,
        state: 'UNPAID',
      }));
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a', 'b'], vi.fn(), vi.fn(), {
        pollMs: 10,
        signal: ac.signal,
      });
      await vi.advanceTimersByTimeAsync(15);
      ac.abort();
      expect(mock.checkMintQuoteBatch).not.toHaveBeenCalled();
      expect(mock.checkMintQuote).toHaveBeenCalledTimes(4);
      vi.useRealTimers();
    });

    it('a mint without the batch check drops to one request per quote', async () => {
      vi.useFakeTimers();
      mock.getMintInfo.mockReturnValue(nut17([]));
      mock.checkMintQuoteBatch.mockRejectedValue(new HttpResponseError('not found', 404));
      mock.checkMintQuote.mockImplementation(async (_m: string, quote: string) => ({
        quote,
        state: 'UNPAID',
      }));
      const cb = vi.fn();
      const err = vi.fn();
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a', 'b'], cb, err, { pollMs: 10, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(15);
      ac.abort();
      expect(mock.checkMintQuoteBatch).toHaveBeenCalledTimes(1);
      expect(mock.checkMintQuote).toHaveBeenCalledTimes(4); // two quotes, two polls
      expect(cb).toHaveBeenCalledTimes(2);
      expect(err).not.toHaveBeenCalled();
      vi.useRealTimers();
    });
  });

  describe('mint quote update ordering', () => {
    const quote = (id: string, updated_at: number | null, paid: number, issued: number) => ({
      quote: id,
      request: 'invoice',
      unit: 'sat',
      amount: 42,
      expiry: null,
      state: paid > issued ? 'PAID' : issued > 0 ? 'ISSUED' : 'UNPAID',
      amount_paid: paid,
      amount_issued: issued,
      updated_at,
    });
    const stamps = (cb: ReturnType<typeof vi.fn>) =>
      cb.mock.calls.map(([q]) => [q.quote, q.updated_at]);

    it.each(['websocket', 'polling'])(
      'mintQuotePaid ignores an older paid snapshot after a newer one (%s)',
      async (transport) => {
        vi.useFakeTimers();
        const snapshots = [quote('q', 20, 42, 42), quote('q', 10, 42, 0), quote('q', 30, 84, 42)];
        if (transport === 'polling') mock.getMintInfo.mockReturnValue(nut17([]));
        let next = 0;
        // checkMintQuote returns normalized amounts, as Mint does
        mock.checkMintQuote.mockImplementation(async () => {
          const s = snapshots[Math.min(next++, 2)];
          return {
            ...s,
            amount: Amount.from(s.amount),
            amount_paid: Amount.from(s.amount_paid),
            amount_issued: Amount.from(s.amount_issued),
          };
        });
        const cb = vi.fn();
        const err = vi.fn();
        const cancel = await events.mintQuotePaid(
          'q',
          cb,
          err,
          transport === 'polling' ? { pollMs: 10 } : undefined,
        );
        if (transport === 'websocket') {
          for (const s of snapshots) mock.mint.webSocketConnection!.emit('bolt11_mint_quote', s);
        } else {
          await vi.advanceTimersByTimeAsync(25);
        }
        expect(stamps(cb)).toEqual([['q', 30]]);
        expect(err).not.toHaveBeenCalled();
        cancel();
        vi.useRealTimers();
      },
    );

    it('delivers equal and missing timestamps, and tracks each quote separately', async () => {
      const cb = vi.fn();
      await events.mintQuoteUpdates(['a', 'b'], cb, vi.fn());
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', quote('a', 20, 0, 0));
      ws.emit('bolt11_mint_quote', quote('a', 19, 0, 0));
      ws.emit('bolt11_mint_quote', quote('a', 20, 42, 0));
      ws.emit('bolt11_mint_quote', quote('a', null, 42, 42));
      ws.emit('bolt11_mint_quote', quote('a', 15, 42, 0));
      ws.emit('bolt11_mint_quote', quote('b', 5, 0, 0));
      expect(stamps(cb)).toEqual([
        ['a', 20],
        ['a', 20],
        ['a', null],
        ['b', 5],
      ]);
    });

    it('keeps the newest timestamp across the fallback to polling', async () => {
      vi.useFakeTimers();
      mock.checkMintQuote
        .mockResolvedValueOnce(quote('a', 10, 42, 0))
        .mockResolvedValue(quote('a', 30, 42, 42));
      const cb = vi.fn();
      const cancel = await events.mintQuoteUpdates(['a'], cb, vi.fn(), { pollMs: 10 });
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', quote('a', 20, 42, 42));
      ws.fail('bolt11_mint_quote', new Error('ws-down'));
      await vi.advanceTimersByTimeAsync(15);
      expect(mock.checkMintQuote).toHaveBeenCalledTimes(2);
      expect(stamps(cb)).toEqual([
        ['a', 20],
        ['a', 30],
      ]);
      cancel();
      vi.useRealTimers();
    });
  });

  describe('group()', () => {
    it('collects multiple cancellers and cancels all safely (async-safe)', async () => {
      const g = events.group();

      const c1 = vi.fn();
      const c2 = vi.fn(() => {
        throw new Error('ignore me');
      });
      const c3 = Promise.resolve(vi.fn());

      void g.add(c1);
      void g.add(c2);
      void g.add(c3);

      g(); // invoke the composite canceller directly
      expect(g.cancelled).toBe(true);
      await flushMicrotasks();

      expect(c1).toHaveBeenCalled();
      expect(c2).toHaveBeenCalled();
      await expect(c3).resolves.toBeTypeOf('function');
      const inner = await c3;
      expect(inner).toHaveBeenCalled();

      const postCancel = vi.fn();
      void g.add(postCancel);
      await flushMicrotasks();
      expect(postCancel).toHaveBeenCalled();
    });

    it('group canceller is idempotent, only cancels once', async () => {
      const g = events.group();
      const c = vi.fn();
      void g.add(c);
      g();
      g(); // second call no-op
      await flushMicrotasks();
      expect(c).toHaveBeenCalledTimes(1);
    });

    it('group handles rejected Promise<SubscriptionCanceller> without throwing', async () => {
      const g = events.group();
      void g.add(Promise.reject(new Error('reject-me')));
      g();
      await flushMicrotasks();
      expect(g.cancelled).toBe(true);
    });

    it('adding after cancelled cancels immediately, even if canceller throws', async () => {
      const g = events.group();
      g();
      const throws = vi.fn(() => {
        throw new Error('boom');
      });
      void g.add(throws);
      await flushMicrotasks();
      expect(throws).toHaveBeenCalled();
    });

    it('group exposes .cancelled as enumerable', () => {
      const g = events.group();
      const keys = Object.keys(g);
      expect(keys).toContain('cancelled');
    });
  });

  describe('proofStatesStream immediate abort', () => {
    it('does not emit and cancels immediately when signal is already aborted', async () => {
      const proofs: Proof[] = [{ amount: Amount.from(1), id: 'z', secret: 's', C: 'c' }];
      const ac = new AbortController();
      ac.abort(); // aborted before creating the stream

      const iter = events.proofStatesStream(proofs, { signal: ac.signal });

      const out: unknown[] = [];
      for await (const x of iter) out.push(x);

      expect(out).toEqual([]);
      await flushMicrotasks();
      // Already aborted before the stream started, so the WebSocket connect was never attempted.
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();
    });
  });

  describe("proofStatesStream drop:'newest' without onDrop", () => {
    it('drops the incoming payload and does not enqueue it (no onDrop provided)', async () => {
      const proofs: Proof[] = [{ amount: Amount.from(1), id: 'd', secret: 's', C: 'c' }];
      const ac = new AbortController();
      const iter = events.proofStatesStream(proofs, {
        maxBuffer: 1,
        drop: 'newest',
        signal: ac.signal,
      });

      const out: any[] = [];
      const consumer = (async () => {
        for await (const x of iter) out.push(x);
        return out;
      })();

      await flushMicrotasks(); // sub ready
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, n: 1 }); // queued
      ws.emitProof({ Y, n: 2 }); // dropped
      ac.abort();

      const collected = await consumer;
      expect(collected).toEqual([expect.objectContaining({ n: 1 })]);
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalled();
    });

    it('drops incoming payload silently when buffer full and no onDrop provided', async () => {
      const proofs: Proof[] = [
        { amount: Amount.from(1), id: '009a1f293253e41e', secret: 's', C: 'c' },
      ];
      const ac = new AbortController();
      const iter = events.proofStatesStream(proofs, {
        maxBuffer: 1,
        drop: 'newest',
        signal: ac.signal,
      });

      const out: any[] = [];
      const consumer = (async () => {
        for await (const x of iter) out.push(x);
        return out;
      })();

      // Ensure the subscription is installed before emitting
      await flushMicrotasks();

      const ws = mock.mint.webSocketConnection!;
      const enc = new TextEncoder();
      const Y = hashToCurve(enc.encode(proofs[0].secret), proofs[0].id).toHex(true);

      ws.emitProof({ Y, n: 1 }); // queued
      ws.emitProof({ Y, n: 2 }); // silently dropped (newest)
      ws.emitProof({ Y, n: 3 }); // silently dropped (newest)
      ac.abort();

      const result = await consumer;
      expect(result).toEqual([{ Y, n: 1, proof: proofs[0] }]);
    });
  });

  describe('group() add after cancellation, rejected promise canceller', () => {
    it('immediately attempts to cancel and ignores rejection', async () => {
      const g = events.group();
      g(); // cancel first
      const rejected = Promise.reject(new Error('nope'));
      void g.add(rejected);
      await flushMicrotasks();
      expect(g.cancelled).toBe(true);
    });
  });

  describe('WalletEvents.countersReserved', () => {
    it('invokes handler with payload and supports unsubscribe', () => {
      const we = new WalletEvents({} as any);

      const payload: OperationCounters = { counterKey: 'K', start: 10, count: 3, next: 13 };
      let seen: OperationCounters | null = null;

      const cancel = we.countersReserved((p) => {
        // should not throw if handler throws later; we test that after
        seen = p;
      });

      (we as any)._emitCountersReserved(payload);
      expect(seen).toEqual(payload);

      // unsubscribe and ensure no further calls
      seen = null;
      cancel();
      (we as any)._emitCountersReserved(payload);
      expect(seen).toBeNull();
    });

    it('swallows handler errors (does not throw from _emitCountersReserved)', () => {
      const we = new WalletEvents({} as any);

      we.countersReserved(() => {
        throw new Error('boom');
      });

      expect(() =>
        (we as any)._emitCountersReserved({ keysetId: 'K', start: 0, count: 1 }),
      ).not.toThrow();
    });
  });

  // A wallet whose connectWebSocket resolves but never populates webSocketConnection.
  const makeNullWsWallet = () => ({
    mint: { connectWebSocket: vi.fn(async () => {}), webSocketConnection: undefined },
    computeY,
  });

  // A fully controllable mint WS: deliver a PAID to one quote id, or error one id in isolation.
  // setupFailIds makes createSubscription throw synchronously for those ids (setup rejection).
  const makeControllableWallet = (setupFailIds: string[] = []) => {
    const subs = new Map<
      number,
      { filters: string[]; cb: (p: any) => void; err: (e: any) => void }
    >();
    let nextId = 1;
    const createSubscription = vi.fn(
      (sub: { kind: string; filters: string[] }, cb: (p: any) => void, err: (e: any) => void) => {
        if (sub.filters.some((f) => setupFailIds.includes(f))) {
          throw new Error(`setup-failed:${sub.filters.join(',')}`);
        }
        const id = nextId++;
        subs.set(id, { filters: sub.filters, cb, err });
        return id;
      },
    );
    const cancelSubscription = vi.fn((id: number) => {
      subs.delete(id);
    });
    const ws = {
      createSubscription,
      cancelSubscription,
      emitPaid: (quote: string) => {
        for (const s of subs.values())
          if (s.filters.includes(quote)) s.cb({ quote, state: 'PAID', amount: 1 });
      },
      failFor: (quote: string, error: any) => {
        for (const s of subs.values()) if (s.filters.includes(quote)) s.err(error);
      },
    };
    const wallet = {
      mint: { connectWebSocket: vi.fn(async () => {}), webSocketConnection: ws },
      computeY,
    };
    return { wallet, ws };
  };

  describe('error normalization', () => {
    it('serializes circular error objects without throwing (keeps [Circular])', async () => {
      const p = events.onceMintPaid('circ');
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      const circular: any = { name: 'loop' };
      circular.self = circular;
      ws.fail('bolt11_mint_quote', circular);
      const err = (await p.catch((e) => e)) as Error;
      // Circular detection must produce a [Circular] marker, not the toString fallback.
      expect(err.message).toContain('[Circular]');
      expect(err.message).not.toBe('[object Object]');
    });

    it('serializes objects with null-valued properties as JSON null', async () => {
      const p = events.onceMintPaid('nullprop');
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      ws.fail('bolt11_mint_quote', { a: null, b: 2 });
      const err = (await p.catch((e) => e)) as Error;
      expect(err.message).toContain('"a":null');
      expect(err.message).not.toBe('[object Object]');
    });

    it('keeps string errors verbatim (no JSON quoting)', async () => {
      const p = events.onceMintPaid('strerr');
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      ws.fail('bolt11_mint_quote', 'plain-string-error');
      const err = (await p.catch((e) => e)) as Error;
      expect(err.message).toBe('plain-string-error');
    });

    it('attaches the original value as error cause', async () => {
      const p = events.onceMintPaid('causeerr');
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      const original = { code: 7, msg: 'z' };
      ws.fail('bolt11_mint_quote', original);
      const err = (await p.catch((e) => e)) as Error & { cause?: unknown };
      expect(err.cause).toEqual(original);
    });

    it('abort error carries name AbortError and message Aborted', async () => {
      const ac = new AbortController();
      const p = events.onceMintPaid('abmsg', { signal: ac.signal });
      ac.abort();
      await expect(p).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' });
    });
  });

  describe('withAbort wiring', () => {
    it('aborting the signal after subscribing cancels the subscription', async () => {
      const ac = new AbortController();
      await events.mintQuoteUpdates(['a'], vi.fn(), vi.fn(), { signal: ac.signal });
      const ws = mock.mint.webSocketConnection!;
      expect(ws.cancelSubscription).not.toHaveBeenCalled();
      ac.abort();
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalled();
    });

    it('an already-aborted signal skips the subscription setup entirely', async () => {
      const ac = new AbortController();
      ac.abort();
      await events.mintQuoteUpdates(['a'], vi.fn(), vi.fn(), { signal: ac.signal });
      await flushMicrotasks();
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();
      expect(mock.mint.webSocketConnection).toBeUndefined();
    });

    it('the returned canceller detaches the abort listener (no double cancel on later abort)', async () => {
      const ac = new AbortController();
      const cancel = await events.mintQuoteUpdates(['a'], vi.fn(), vi.fn(), { signal: ac.signal });
      const ws = mock.mint.webSocketConnection!;
      cancel();
      expect(ws.cancelSubscription).toHaveBeenCalledTimes(1);
      ac.abort();
      await flushMicrotasks();
      expect(ws.cancelSubscription).toHaveBeenCalledTimes(1);
    });

    it('does not send proof filters when aborted while the WebSocket connects', async () => {
      let finishConnect!: () => void;
      const connecting = new Promise<void>((resolve) => {
        finishConnect = resolve;
      });
      const ws = new MockWS();
      const wallet = {
        mint: {
          connectWebSocket: vi.fn(() => connecting),
          webSocketConnection: ws,
        },
        computeY,
      };
      const ev = new WalletEvents(wallet as any);
      const ac = new AbortController();
      const proofs: Proof[] = [
        { amount: Amount.from(1), id: '00bd033559de27d0', secret: 'private-secret', C: 'c' },
      ];

      const pending = ev.proofStateUpdates(proofs, vi.fn(), vi.fn(), { signal: ac.signal });
      ac.abort();
      finishConnect();
      await pending;

      expect(ws.createSubscription).not.toHaveBeenCalled();
    });

    it('a polling fallback does not subscribe when aborted while the WebSocket connects', async () => {
      let finishConnect!: () => void;
      const connecting = new Promise<void>((resolve) => {
        finishConnect = resolve;
      });
      const ws = new MockWS();
      const wallet = {
        mint: {
          connectWebSocket: vi.fn(() => connecting),
          webSocketConnection: ws,
        },
        computeY,
        unit: 'sat',
        getMintInfo: () => nut17(['proof_state']),
        checkProofsStates: vi.fn(async () => []),
      };
      const ev = new WalletEvents(wallet as any);
      const ac = new AbortController();
      const proofs: Proof[] = [
        { amount: Amount.from(1), id: '00bd033559de27d0', secret: 'poll-secret', C: 'c' },
      ];

      const pending = ev.proofStateUpdates(proofs, vi.fn(), vi.fn(), {
        signal: ac.signal,
        pollMs: 1000,
      });
      ac.abort();
      finishConnect();
      await pending;
      await flushMicrotasks();

      expect(ws.createSubscription).not.toHaveBeenCalled();
      expect(wallet.checkProofsStates).not.toHaveBeenCalled();
    });
  });

  describe('null WebSocket connection', () => {
    it('mintQuoteUpdates throws a descriptive error when no WS is established', async () => {
      const ev = new WalletEvents(makeNullWsWallet() as any);
      await expect(ev.mintQuoteUpdates(['a'], vi.fn(), vi.fn())).rejects.toThrow(
        'Failed to establish WebSocket connection.',
      );
    });

    it('meltQuoteUpdates throws a descriptive error when no WS is established', async () => {
      const ev = new WalletEvents(makeNullWsWallet() as any);
      await expect(ev.meltQuoteUpdates(['a'], vi.fn(), vi.fn())).rejects.toThrow(
        'Failed to establish WebSocket connection.',
      );
    });

    it('proofStateUpdates throws a descriptive error when no WS is established', async () => {
      const ev = new WalletEvents(makeNullWsWallet() as any);
      const proofs: Proof[] = [
        { amount: Amount.from(1), id: '00bd033559de27d0', secret: 's', C: 'c' },
      ];
      await expect(ev.proofStateUpdates(proofs, vi.fn(), vi.fn())).rejects.toThrow(
        'Failed to establish WebSocket connection.',
      );
    });

    it('onceMintPaid rejects (does not hang) when subscription setup fails', async () => {
      const ev = new WalletEvents(makeNullWsWallet() as any);
      await expect(ev.onceMintPaid('q')).rejects.toThrow(
        'Failed to establish WebSocket connection.',
      );
    });
  });

  describe('v3 keyset proofs', () => {
    it('derives the subscription filter from the raw secret bytes', async () => {
      const secret = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
      const proofs: Proof[] = [{ amount: Amount.from(1), id: '0200000000000000', secret, C: 'c' }];
      const cb = vi.fn();
      await events.proofStateUpdates(proofs, cb, vi.fn());

      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      const expected = hashToCurveNutroot(hexToBytes(secret)).toHex(true);
      expect(Y).toBe(expected);

      ws.emitProof({ Y, state: 0 });
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ Y }));
    });
  });

  describe('waitUntilPaid timeout handling', () => {
    it('treats a timeout past the timer range as long, not immediate', async () => {
      // Real timers: setTimeout runs an out-of-range delay at once, which is the case under test.
      const p = events.onceMintPaid('inf', { timeoutMs: Infinity });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'inf', state: 'PAID', amount: 1 });
      await expect(p).resolves.toMatchObject({ quote: 'inf' });
    });

    it('does not arm a timeout when timeoutMs is non-positive', async () => {
      vi.useFakeTimers();
      const p = events.onceMintPaid('neg', { timeoutMs: -1 });
      await flushMicrotasks();
      vi.advanceTimersByTime(50);
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'neg', state: 'PAID', amount: 1 });
      await expect(p).resolves.toMatchObject({ quote: 'neg' });
      vi.useRealTimers();
    });

    it('clears the timeout timer on resolution', async () => {
      vi.useFakeTimers();
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
      const p = events.onceMintPaid('ct', { timeoutMs: 10000 });
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'ct', state: 'PAID', amount: 1 });
      await p;
      expect(clearSpy).toHaveBeenCalled();
      clearSpy.mockRestore();
      vi.useRealTimers();
    });

    it('does not call clearTimeout when no timeout was armed', async () => {
      vi.useFakeTimers();
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
      const p = events.onceMintPaid('noct');
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'noct', state: 'PAID', amount: 1 });
      await p;
      expect(clearSpy).not.toHaveBeenCalled();
      clearSpy.mockRestore();
      vi.useRealTimers();
    });

    it('removes the abort listener (by name) on resolution', async () => {
      const ac = new AbortController();
      const rmSpy = vi.spyOn(ac.signal, 'removeEventListener');
      const p = events.onceMintPaid('rmabort', { signal: ac.signal });
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'rmabort', state: 'PAID', amount: 1 });
      await p;
      expect(rmSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    });

    it('a pre-aborted signal rejects before any subscription is attempted', async () => {
      const ac = new AbortController();
      ac.abort();
      const p = events.onceMintPaid('preab', { signal: ac.signal });
      await flushMicrotasks();
      expect(mock.mint.connectWebSocket).not.toHaveBeenCalled();
      await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('cleans up exactly once (a late error after resolution does not re-cancel)', async () => {
      const p = events.onceMintPaid('once');
      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      ws.emit('bolt11_mint_quote', { quote: 'once', state: 'PAID', amount: 1 });
      ws.fail('bolt11_mint_quote', new Error('late'));
      await p;
      await flushMicrotasks(4);
      expect(ws.cancelSubscription).toHaveBeenCalledTimes(1);
    });
  });

  describe('onceAnyMintPaid resource handling', () => {
    it('does not arm a timeout when timeoutMs is non-positive', async () => {
      vi.useFakeTimers();
      const { wallet, ws } = makeControllableWallet();
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['a'], { timeoutMs: -1 });
      await flushMicrotasks(4);
      vi.advanceTimersByTime(50);
      ws.emitPaid('a');
      await expect(p).resolves.toMatchObject({ id: 'a' });
      vi.useRealTimers();
    });

    it('clears the timeout timer on resolution', async () => {
      vi.useFakeTimers();
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
      const { wallet, ws } = makeControllableWallet();
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['a'], { timeoutMs: 10000 });
      await flushMicrotasks(4);
      ws.emitPaid('a');
      await p;
      expect(clearSpy).toHaveBeenCalled();
      clearSpy.mockRestore();
      vi.useRealTimers();
    });

    it('does not call clearTimeout when no timeout was armed', async () => {
      vi.useFakeTimers();
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
      const { wallet, ws } = makeControllableWallet();
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['a']);
      await flushMicrotasks(4);
      ws.emitPaid('a');
      await p;
      expect(clearSpy).not.toHaveBeenCalled();
      clearSpy.mockRestore();
      vi.useRealTimers();
    });

    it('removes the abort listener (by name) on resolution', async () => {
      const ac = new AbortController();
      const rmSpy = vi.spyOn(ac.signal, 'removeEventListener');
      const { wallet, ws } = makeControllableWallet();
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['a', 'b'], { signal: ac.signal });
      await flushMicrotasks(4);
      ws.emitPaid('a');
      await expect(p).resolves.toMatchObject({ id: 'a' });
      expect(rmSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    });

    it('a pre-aborted signal rejects before any subscription is attempted', async () => {
      const ac = new AbortController();
      ac.abort();
      const { wallet } = makeControllableWallet();
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['a', 'b'], { signal: ac.signal });
      await flushMicrotasks();
      expect(wallet.mint.connectWebSocket).not.toHaveBeenCalled();
      await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    });
  });

  describe('onceAnyMintPaid error semantics', () => {
    it('by default ignores a single erroring stream and still resolves on another PAID', async () => {
      const { wallet, ws } = makeControllableWallet();
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['a', 'b']);
      await flushMicrotasks(4);
      ws.failFor('a', new Error('a-err'));
      ws.emitPaid('b');
      await expect(p).resolves.toMatchObject({ id: 'b' });
    });

    it('failOnError rejects on the first stream error even if another could pay', async () => {
      const { wallet, ws } = makeControllableWallet();
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['a', 'b'], { failOnError: true });
      await flushMicrotasks(4);
      ws.failFor('a', new Error('a-err'));
      ws.emitPaid('b');
      await expect(p).rejects.toThrow('a-err');
    });

    it('rejects with a descriptive error when every stream errors (undefined reasons)', async () => {
      const { wallet, ws } = makeControllableWallet();
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['a', 'b']);
      await flushMicrotasks(4);
      ws.failFor('a', undefined);
      ws.failFor('b', undefined);
      await expect(p).rejects.toThrow('No subscriptions remaining');
    });

    it('by default tolerates a setup failure on one id and resolves when another pays', async () => {
      const { wallet, ws } = makeControllableWallet(['boom']);
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['boom', 'ok']);
      await flushMicrotasks(4);
      ws.emitPaid('ok');
      await expect(p).resolves.toMatchObject({ id: 'ok' });
    });

    it('rejects with the last setup error when every subscription fails to register', async () => {
      const { wallet } = makeControllableWallet(['x', 'y']);
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['x', 'y']);
      await expect(p).rejects.toThrow(/setup-failed/);
    });

    it('failOnError rejects immediately on a setup failure, ignoring a pending payer', async () => {
      const { wallet, ws } = makeControllableWallet(['boom']);
      const ev = new WalletEvents(wallet as any);
      const p = ev.onceAnyMintPaid(['boom', 'ok'], { failOnError: true });
      await flushMicrotasks(4);
      ws.emitPaid('ok');
      await expect(p).rejects.toThrow(/setup-failed/);
    });
  });

  describe('proofStatesStream buffering edges', () => {
    it('treats a non-positive maxBuffer as unbounded', async () => {
      const proofs: Proof[] = [{ amount: Amount.from(1), id: 'i', secret: 's', C: 'c' }];
      const dropped: any[] = [];
      const ac = new AbortController();
      const iter = events.proofStatesStream(proofs, {
        maxBuffer: -1,
        signal: ac.signal,
        onDrop: (d) => dropped.push(d),
      });
      const out: any[] = [];
      const consumer = (async () => {
        for await (const x of iter) out.push(x);
        return out;
      })();

      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, n: 1 });
      ws.emitProof({ Y, n: 2 });
      ac.abort();

      const result = await consumer;
      expect(dropped).toEqual([]);
      expect(result).toEqual([
        expect.objectContaining({ n: 1 }),
        expect.objectContaining({ n: 2 }),
      ]);
    });

    it("drop:'newest' keeps the buffered head, not the tail", async () => {
      const proofs: Proof[] = [{ amount: Amount.from(1), id: 'i', secret: 's', C: 'c' }];
      const dropped: any[] = [];
      const ac = new AbortController();
      const iter = events.proofStatesStream(proofs, {
        maxBuffer: 2,
        drop: 'newest',
        signal: ac.signal,
        onDrop: (d) => dropped.push(d),
      });
      const out: any[] = [];
      const consumer = (async () => {
        for await (const x of iter) out.push(x);
        return out;
      })();

      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, n: 1 });
      ws.emitProof({ Y, n: 2 });
      ws.emitProof({ Y, n: 3 });
      ac.abort();

      const result = await consumer;
      expect(dropped).toEqual([expect.objectContaining({ n: 3 })]);
      expect(result).toEqual([
        expect.objectContaining({ n: 1 }),
        expect.objectContaining({ n: 2 }),
      ]);
    });

    it('removes the abort listener (by name) when the stream completes', async () => {
      const proofs: Proof[] = [{ amount: Amount.from(1), id: 'i', secret: 's', C: 'c' }];
      const ac = new AbortController();
      const rmSpy = vi.spyOn(ac.signal, 'removeEventListener');
      const iter = events.proofStatesStream(proofs, { signal: ac.signal });
      const consumer = (async () => {
        for await (const _ of iter) break;
      })();

      await flushMicrotasks();
      const ws = mock.mint.webSocketConnection!;
      const [Y] = ws.firstFilters('proof_state');
      ws.emitProof({ Y, state: 0 });
      await consumer;
      await flushMicrotasks();
      expect(rmSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    });
  });

  describe('group() lifecycle', () => {
    it('a fresh group is not cancelled', () => {
      const g = events.group();
      expect(g.cancelled).toBe(false);
    });

    it('added cancellers are held until the group is invoked', async () => {
      const g = events.group();
      const c = vi.fn();
      void g.add(c);
      await flushMicrotasks();
      expect(c).not.toHaveBeenCalled();
      g();
      await flushMicrotasks();
      expect(c).toHaveBeenCalledTimes(1);
    });

    it('contains a failed subscription setup while the group is still live', async () => {
      const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
      const setupError = new Error('handshake refused');
      const wallet = {
        mint: { connectWebSocket: vi.fn().mockRejectedValue(setupError) },
        logger,
      };
      const ev = new WalletEvents(wallet as any);
      const g = ev.group();

      void g.add(ev.mintQuoteUpdates(['q1'], vi.fn(), vi.fn()));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(g.cancelled).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(
        'callback failed',
        expect.objectContaining({
          event: 'group.add',
          reason: 'subscription setup failed',
          error: setupError,
        }),
      );
    });

    it('still hands a failed setup back to a caller of add', async () => {
      const g = events.group();
      await expect(g.add(Promise.reject(new Error('setup failed')))).rejects.toThrow(
        'setup failed',
      );
    });
  });

  describe('waitUntilPaid default timeout message', () => {
    // The public onceMint/MeltPaid wrappers always pass a message, so the internal default is only
    // reachable directly. Assert the fallback text used when a caller omits it.
    it('rejects with the built-in default message when no timeoutMsg is given', async () => {
      vi.useFakeTimers();
      const subscribeFn = () => Promise.resolve(() => {}); // never resolves the paid callback
      const p = (events as any).waitUntilPaid(subscribeFn, 'id', { timeoutMs: 5 });
      await flushMicrotasks();
      vi.advanceTimersByTime(6);
      await expect(p).rejects.toThrow('Timeout waiting for paid');
      vi.useRealTimers();
    });
  });

  describe('onceAnyMintPaid all-setup-fail fallback', () => {
    // Every subscription rejects with no error value, so lastError stays nullish and the descriptive
    // fallback message must surface instead of an undefined rejection.
    it('rejects with "No subscriptions remaining" when all setups fail without an error', async () => {
      // connectWebSocket rejects with a nullish reason, so each subscription setup rejects with no
      // usable error and lastError stays nullish.
      const wallet = {
        mint: {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- nullish reason is the case under test
          connectWebSocket: vi.fn(() => Promise.reject(undefined)),
          webSocketConnection: undefined,
        },
      };
      const ev = new WalletEvents(wallet as any);
      await expect(ev.onceAnyMintPaid(['a', 'b'])).rejects.toThrow('No subscriptions remaining');
    });
  });

  describe('async consumer callback containment', () => {
    // A rejecting async consumer callback must not escape as an unhandled rejection; safeCallback
    // is the local pattern already used for onMode/countersReserved/keychainUpdated.
    it('contains and logs a rejecting websocket delivery callback', async () => {
      const logger = {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        log: vi.fn(),
      };
      const ws = new MockWS();
      const wallet = {
        mint: { connectWebSocket: vi.fn(async () => {}), webSocketConnection: ws },
        computeY,
        logger,
      };
      const ev = new WalletEvents(wallet as any);

      await ev.mintQuoteUpdates(
        ['q1'],
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
        async () => {
          throw new Error('deliver boom');
        },
        vi.fn(),
      );
      ws.emit('bolt11_mint_quote', { quote: 'q1', state: 'PAID', amount: 1 });
      await flushMicrotasks(4);

      expect(logger.warn).toHaveBeenCalledWith(
        'callback failed',
        expect.objectContaining({
          event: 'bolt11_mint_quote',
          error: expect.objectContaining({ message: 'deliver boom' }),
        }),
      );
    });

    it('contains and logs a rejecting polling-fallback callback', async () => {
      const logger = {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        log: vi.fn(),
      };
      const wallet = {
        mint: new MockMint(),
        computeY,
        unit: 'sat',
        // Mint does not push mint-quote updates, so _watch falls straight to polling.
        getMintInfo: () => nut17([]),
        checkMintQuote: vi.fn(async (_m: string, quote: string) => ({
          quote,
          amount_paid: Amount.from(1),
          amount_issued: Amount.from(0),
        })),
        logger,
      };
      const ev = new WalletEvents(wallet as any);
      const ac = new AbortController();

      await ev.mintQuoteUpdates(
        ['q1'],
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
        async () => {
          throw new Error('poll boom');
        },
        vi.fn(),
        { pollMs: 5, signal: ac.signal },
      );
      await flushMicrotasks(4);
      ac.abort();

      expect(logger.warn).toHaveBeenCalledWith(
        'callback failed',
        expect.objectContaining({ error: expect.objectContaining({ message: 'poll boom' }) }),
      );
    });

    it.each(['throwing', 'rejecting'])(
      'contains and logs a %s polling-fallback error callback',
      async (mode) => {
        const logger = {
          warn: vi.fn(),
          error: vi.fn(),
          info: vi.fn(),
          debug: vi.fn(),
          trace: vi.fn(),
          log: vi.fn(),
        };
        const wallet = {
          mint: new MockMint(),
          computeY,
          unit: 'sat',
          getMintInfo: () => nut17([]),
          // Every status request fails, so the poll gives up and reports through err
          checkMintQuote: vi.fn(async () => {
            throw new Error('mint down');
          }),
          logger,
        };
        const ev = new WalletEvents(wallet as any);
        const ac = new AbortController();
        const err =
          mode === 'throwing'
            ? () => {
                throw new Error('err boom');
              }
            : async () => {
                throw new Error('err boom');
              };

        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
        await ev.mintQuoteUpdates(['q1'], vi.fn(), err, { pollMs: 1, signal: ac.signal });
        await vi.waitFor(() =>
          expect(logger.warn).toHaveBeenCalledWith(
            'callback failed',
            expect.objectContaining({
              event: 'bolt11_mint_quote',
              error: expect.objectContaining({ message: 'err boom' }),
            }),
          ),
        );
        ac.abort();
      },
    );

    describe('rejecting websocket callbacks', () => {
      function setup() {
        const logger = {
          warn: vi.fn(),
          error: vi.fn(),
          info: vi.fn(),
          debug: vi.fn(),
          trace: vi.fn(),
          log: vi.fn(),
        };
        const ws = new MockWS();
        const wallet = {
          mint: { connectWebSocket: vi.fn(async () => {}), webSocketConnection: ws },
          computeY,
          logger,
        };
        return { logger, ws, ev: new WalletEvents(wallet as any) };
      }
      const reject = async () => {
        throw new Error('boom');
      };
      const loggedBoom = expect.objectContaining({
        error: expect.objectContaining({ message: 'boom' }),
      });

      it.each(['bolt11_mint_quote', 'bolt11_melt_quote'] as const)(
        'contains a rejecting paid callback (%s)',
        async (kind) => {
          const { logger, ws, ev } = setup();
          // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
          if (kind === 'bolt11_mint_quote') await ev.mintQuotePaid('q1', reject, vi.fn());
          // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
          else await ev.meltQuotePaid('q1', reject, vi.fn());
          ws.emit(kind, { quote: 'q1', state: 'PAID', amount: 1 });
          await flushMicrotasks(4);

          expect(logger.warn).toHaveBeenCalledWith('callback failed', loggedBoom);
        },
      );

      it.each(['bolt11_mint_quote', 'bolt11_melt_quote'] as const)(
        'contains a rejecting error callback for a malformed update (%s)',
        async (kind) => {
          const { logger, ws, ev } = setup();
          const subscribe =
            kind === 'bolt11_mint_quote' ? ev.mintQuoteUpdates : ev.meltQuoteUpdates;

          await subscribe.call(ev, ['q1'], vi.fn(), reject);
          ws.emit(kind, { quote: 'q1', amount: 'ten' });
          await flushMicrotasks(4);

          expect(logger.warn).toHaveBeenCalledWith('callback failed', loggedBoom);
        },
      );
    });
  });

  describe('countersReserved error logging', () => {
    // A throwing handler is swallowed, but the failure must be logged with the event name so callers
    // can tell which hook failed.
    it('logs the failure with the countersReserved event tag when a handler throws', () => {
      const logger = {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        log: vi.fn(),
      };
      const we = new WalletEvents({ logger } as any);
      we.countersReserved(() => {
        throw new Error('boom');
      });

      (we as any)._emitCountersReserved({ keysetId: 'K', start: 0, count: 1, next: 1 });

      expect(logger.warn).toHaveBeenCalledWith(
        'callback failed',
        expect.objectContaining({ event: 'countersReserved' }),
      );
    });
  });

  describe('WalletEvents.keychainUpdated', () => {
    it('keychainUpdated delivers the current cache and unsubscribes cleanly', () => {
      const we = new WalletEvents({} as any);

      const cache: KeyChainCache = {
        keysets: [
          {
            id: '00bd033559de27d0',
            unit: 'sat',
            active: true,
            keys: { '1': 'key1', '2': 'key2' },
          },
        ],
        mintUrl: 'https://example.com',
        savedAt: Date.now(),
      };

      // Mock the wallet's keyChain.cache property
      Object.defineProperty(we['wallet'], 'keyChain', {
        value: { cache },
        writable: true,
      });

      const seen: KeyChainCache[] = [];
      const cancel = we.keychainUpdated(({ cache: c }) => seen.push(c));

      (we as any)._emitKeychainUpdated();
      expect(seen).toHaveLength(1);
      expect(seen[0].keysets.map((k) => k.id)).toContain('00bd033559de27d0');

      cancel();
      (we as any)._emitKeychainUpdated();
      expect(seen).toHaveLength(1);
    });
  });
});
