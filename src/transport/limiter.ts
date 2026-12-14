import { CallerAbortError, CTSError } from '../model/Errors';
import { MAX_TIMER_DELAY_MS } from '../utils/limits';

import { type RequestLimiter } from './request';

/**
 * Options for {@link createRequestLimiter}.
 */
export type RequestLimiterOptions = {
  /**
   * Most requests per host in any `perMs` window.
   */
  max: number;
  /**
   * Window length in milliseconds.
   */
  perMs: number;
};

type HostState = {
  // When each counted request was answered; Infinity while it is still in flight.
  answeredAt: number[];
  // Waiters to wake when a slot may have freed.
  waiters: Set<() => void>;
};

/**
 * Creates a {@link RequestLimiter} that keeps each mint host under `max` requests per `perMs`.
 *
 * @remarks
 * Counts each request from before it is sent until `perMs` after its answer. A caller takes a free
 * slot, or sleeps until a release, an expiry or an abort, then checks again. Per process: one entry
 * per host for the limiter's life, at most `max` records each.
 * @throws If `max` is not a positive integer, or `perMs` is not positive or exceeds the platform
 *   timer limit (about 24.8 days).
 */
export function createRequestLimiter({ max, perMs }: RequestLimiterOptions): RequestLimiter {
  if (!Number.isSafeInteger(max) || max < 1) {
    throw new CTSError('createRequestLimiter: max must be a positive integer');
  }
  // A longer window would need a timer past the platform's limit, which fires at once instead.
  if (!Number.isFinite(perMs) || perMs <= 0 || perMs > MAX_TIMER_DELAY_MS) {
    throw new CTSError(
      `createRequestLimiter: perMs must be a positive number no greater than ${MAX_TIMER_DELAY_MS}`,
    );
  }
  const hosts = new Map<string, HostState>();

  const wake = (state: HostState) => {
    for (const waiter of state.waiters) waiter();
  };

  return async ({ host, signal }) => {
    const state = hosts.get(host) ?? { answeredAt: [], waiters: new Set() };
    hosts.set(host, state);
    // Never spins: each pass takes a slot, throws on abort, or sleeps until something changes.
    for (;;) {
      if (signal?.aborted) {
        throw new CallerAbortError('Request aborted by caller');
      }
      const now = performance.now(); // monotonic: a clock change cannot open or stall the window
      state.answeredAt = state.answeredAt.filter((at) => now - at < perMs);
      if (state.answeredAt.length < max) {
        state.answeredAt.push(Infinity);
        let released = false;
        return () => {
          if (released) return;
          released = true;
          // In-flight markers are interchangeable, and this pass's is still there: stamp one.
          state.answeredAt[state.answeredAt.indexOf(Infinity)] = performance.now();
          wake(state);
        };
      }
      await waitForRoom(state, perMs, now, signal);
    }
  };
}

/**
 * Waits until the oldest answered request leaves the window, a release frees a slot, or `signal`
 * aborts.
 */
function waitForRoom(
  state: HostState,
  perMs: number,
  now: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  const oldest = state.answeredAt.reduce((a, b) => Math.min(a, b), Infinity);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      state.waiters.delete(done);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    // All in flight: only a release frees a slot, so wait for one.
    const timer = Number.isFinite(oldest) ? setTimeout(done, oldest + perMs - now) : undefined;
    state.waiters.add(done);
    signal?.addEventListener('abort', done, { once: true });
  });
}
