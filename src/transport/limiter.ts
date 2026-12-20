import { CallerAbortError, CTSError, RateLimitError } from '../model/Errors';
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
  // One entry per request counted against `max`: Infinity while in flight, else its answer time.
  // An entry stops counting `perMs` after its answer, so in-flight entries never expire.
  slots: number[];
  // Waiters to wake on a release, so they can recheck and time the new expiry.
  waiters: Set<() => void>;
  // Monotonic time until which the host's last 429 holds requests back.
  pausedUntil: number;
};

/**
 * Creates a {@link RequestLimiter} that keeps each mint host under `max` requests per `perMs`.
 *
 * @remarks
 * Counts each request from before it is sent until `perMs` after its answer. A caller takes a free
 * slot, or sleeps until a release, an expiry or an abort, then checks again. Per process: one entry
 * per host for the limiter's life, at most `max` records each. After a 429 it refuses that host's
 * requests with {@link RateLimitError} until `Retry-After` passes, or `perMs` without one.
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
    const state = hosts.get(host) ?? { slots: [], waiters: new Set(), pausedUntil: 0 };
    hosts.set(host, state);
    // Never spins: each pass takes a slot, throws on abort, or sleeps until something changes.
    for (;;) {
      if (signal?.aborted) {
        throw new CallerAbortError('Request aborted by caller');
      }
      const now = performance.now(); // monotonic: a clock change cannot open or stall the window
      // Refused rather than held, so a paused mint shows as an error instead of a hang.
      if (now < state.pausedUntil) {
        throw new RateLimitError('429 Too Many Requests', Math.ceil(state.pausedUntil - now));
      }
      // Drop requests answered over `perMs` ago; in-flight entries (Infinity) always stay.
      state.slots = state.slots.filter((at) => now - at < perMs);
      if (state.slots.length < max) {
        // Take the slot, counted as in flight until the caller releases it.
        state.slots.push(Infinity);
        let released = false;
        return (meta) => {
          if (released) return;
          released = true;
          if (meta?.status === 429) {
            const until = performance.now() + (meta.retryAfterMs ?? perMs);
            state.pausedUntil = Math.max(state.pausedUntil, until);
          }
          // Answered: the slot now expires `perMs` from here. In-flight markers are
          // interchangeable, and this pass's is still there, so stamp any one.
          state.slots[state.slots.indexOf(Infinity)] = performance.now();
          wake(state);
        };
      }
      // Full: sleep, then recheck from the top.
      await waitForSlot(state, perMs, now, signal);
    }
  };
}

/**
 * Waits until the earliest-answered slot expires, a release starts a new expiry, or `signal`
 * aborts.
 *
 * @remarks
 * Resolves in every case, abort included: the caller rechecks and throws on abort.
 */
function waitForSlot(
  state: HostState,
  perMs: number,
  now: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  // The next answer to expire; Infinity when all are in flight.
  const oldest = state.slots.reduce((a, b) => Math.min(a, b), Infinity);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      state.waiters.delete(done);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    // All in flight: nothing can expire until a release starts a countdown, so no timer.
    const timer = Number.isFinite(oldest) ? setTimeout(done, oldest + perMs - now) : undefined;
    state.waiters.add(done);
    signal?.addEventListener('abort', done, { once: true });
  });
}
