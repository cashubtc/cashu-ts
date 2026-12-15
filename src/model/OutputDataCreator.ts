import { type AmountLike } from './Amount';
import type { CashuLockOptions } from './lock';
import { OutputData, type OutputDataLike } from './OutputData';
import type { HasKeysetKeys } from './types';

/**
 * Injectable output-construction strategy used by {@link Wallet}.
 *
 * Allows a performance optimized NUT-13 implementation to be swapped in.
 *
 * @remarks
 * The canonical and maintained implementation is the Noble Curves based default exposed through
 * `OutputData.create*()` and adapted by DefaultOutputDataCreator. This interface provides an escape
 * hatch for runtime-specific needs, but compatibility and maintenance outside the default
 * implementation are the integrator's responsibility. The wallet refuses outputs that are not for
 * the keyset and amounts it asked for.
 */
export interface OutputDataCreator {
  /**
   * Outputs for a lock, encoded for the keyset; see `OutputData.createLockedData`, which an
   * implementation can delegate to.
   *
   * @remarks
   * Encode through `lockToNutrootOptions` / `lockToP2PKOptions` rather than reading the lock's
   * fields. The wallet refuses an output whose disclosed lock is not the one asked for, and a
   * blinded pre-v3 output without its ephemeral key, shared across a `sigAll` split (NUT-28). It
   * cannot check that blinded keys derive from the payee's: that is the implementation's.
   */
  createLockedData(
    lock: CashuLockOptions,
    amount: AmountLike,
    keyset: HasKeysetKeys,
    customSplit?: AmountLike[],
  ): OutputDataLike[];
  /**
   * Bearer outputs with fresh secrets.
   *
   * @remarks
   * On a v3 keyset the secret is a public key: carry its private key as `spendInfo.k`, or the
   * wallet refuses the output. The same holds for both deterministic methods.
   */
  createRandomData(
    amount: AmountLike,
    keyset: HasKeysetKeys,
    customSplit?: AmountLike[],
  ): OutputDataLike[];
  /**
   * Outputs for consecutive counters, in counter order: output `i` derives from `counter + i`.
   */
  createDeterministicData(
    amount: AmountLike,
    seed: Uint8Array,
    counter: number,
    keyset: HasKeysetKeys,
    customSplit?: AmountLike[],
  ): OutputDataLike[];
  createSingleDeterministicData(
    amount: AmountLike,
    seed: Uint8Array,
    counter: number,
    keysetId: string,
  ): OutputDataLike;
}

/**
 * Thin adapter exposing the canonical `OutputData.create*()` implementation via
 * {@link OutputDataCreator}.
 *
 * @internal
 */
export class DefaultOutputDataCreator implements OutputDataCreator {
  createLockedData(
    lock: CashuLockOptions,
    amount: AmountLike,
    keyset: HasKeysetKeys,
    customSplit?: AmountLike[],
  ): OutputDataLike[] {
    return OutputData.createLockedData(lock, amount, keyset, customSplit);
  }

  createRandomData(
    amount: AmountLike,
    keyset: HasKeysetKeys,
    customSplit?: AmountLike[],
  ): OutputDataLike[] {
    return OutputData.createRandomData(amount, keyset, customSplit);
  }

  createDeterministicData(
    amount: AmountLike,
    seed: Uint8Array,
    counter: number,
    keyset: HasKeysetKeys,
    customSplit?: AmountLike[],
  ): OutputDataLike[] {
    return OutputData.createDeterministicData(amount, seed, counter, keyset, customSplit);
  }

  /**
   * @throws May throw if blinding factor is out of range. Caller should catch, increment counter,
   *   and retry per BIP32-style derivation.
   */
  createSingleDeterministicData(
    amount: AmountLike,
    seed: Uint8Array,
    counter: number,
    keysetId: string,
  ): OutputDataLike {
    return OutputData.createSingleDeterministicData(amount, seed, counter, keysetId);
  }
}
