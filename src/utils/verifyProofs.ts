import { hexToBytes } from '@noble/hashes/utils.js';

import {
  type G1Point,
  type G2Point,
  assertNutrootSecret,
  assertSpendableVersion,
  batchVerifyUnblindedSignatureBls,
  isBlsKeyset,
  isNutrootKeyset,
  pointFromHexG1,
  pointFromHexG2,
  secpHashToCurveForKeyset,
  secpPointForKeyset,
  verifyDLEQProofForY,
  verifyUnblindedSignatureBls,
} from '../crypto';
import { verifyNutrootSpendInfo } from '../crypto/nutroot';
import { safeCallback } from '../logger';
import { Amount } from '../model/Amount';
import { CallerAbortError, CTSError } from '../model/Errors';
import type { HasKeysetKeys, Proof, ProofLike } from '../model/types';

import { budgetOrThrow, chunkSizeOrThrow, mapInChunks, yieldToEventLoop } from './chunked';
import { hexToNumber, isRecord } from './core';
import { ABSOLUTE_MAX_ARRAY_LENGTH } from './limits';

/**
 * Result of a proof verification: the caller's own objects, split, order preserved.
 */
export type ProofVerification<T> = {
  valid: T[];
  invalid: Array<{ proof: T; error: CTSError }>;
};

export type VerifyProofsOptions = {
  /**
   * When true, a proof without a DLEQ is invalid. The default accepts it ("verify if present").
   */
  requireDleq?: boolean;
  /**
   * Most proofs checked between yields to the event loop. Default 32; the time budget usually
   * yields earlier.
   */
  chunkSize?: number;
  /**
   * Milliseconds of work between yields. Default 50, a few frames.
   */
  budgetMs?: number;
  /**
   * Checked between chunks; the call rejects with `CallerAbortError`.
   */
  signal?: AbortSignal;
  /**
   * Called after each chunk with proofs checked so far and the total.
   */
  onProgress?: (done: number, total: number) => void;
};

type Lookup = (id: string) => HasKeysetKeys;

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function show(v: unknown): string {
  try {
    return String(v);
  } catch {
    return typeof v;
  }
}

/**
 * Proofs from outside are untyped, so the fields every later step reads are checked first.
 */
function shapeError(p: unknown): Failure {
  if (
    isRecord(p) &&
    typeof p.id === 'string' &&
    typeof p.secret === 'string' &&
    typeof p.C === 'string'
  ) {
    return undefined;
  }
  return new CTSError('Proof must have a string id, secret and C');
}

function keyFor(p: Proof, getKeyset: Lookup): { key: string } | { error: CTSError } {
  let ks: HasKeysetKeys;
  try {
    ks = getKeyset(p.id);
  } catch (e) {
    return { error: new CTSError(messageOf(e), { cause: e }) };
  }
  // An empty keyset means keys were never loaded (eg rotated-out keyset per NUT-01), not that
  // the denomination is missing. Say so: the two failures have different fixes.
  if (Object.keys(ks.keys).length === 0) {
    return { error: new CTSError(`No keys loaded for keyset ${ks.id}`) };
  }
  const key = ks.keys[p.amount.toString()];
  if (!key) {
    return {
      error: new CTSError(`Undefined key for amount ${p.amount.toString()} in keyset ${ks.id}`),
    };
  }
  return { key };
}

function dleqHolds(p: Proof, key: string, require: boolean): boolean {
  if (p.dleq == undefined) return !require;
  // A DLEQ the wallet never completed with its own `r` is malformed, not absent: it cannot be
  // re-blinded, and a zero blinding factor would assert the message was never blinded at all.
  if (p.dleq.r == undefined) return false;
  // NUT-00: on a v3 keyset the carried blinding factor is 32 bytes.
  if (isNutrootKeyset(p.id) && p.dleq.r.length !== 64) return false;
  try {
    return verifyDLEQProofForY(
      secpHashToCurveForKeyset(new TextEncoder().encode(p.secret), p.id),
      { e: hexToBytes(p.dleq.e), s: hexToBytes(p.dleq.s), r: hexToNumber(p.dleq.r) },
      secpPointForKeyset(p.C, p.id),
      secpPointForKeyset(key, p.id),
    );
  } catch {
    return false;
  }
}

type Failure = CTSError | undefined;

/**
 * A keyset version this build does not read cannot be verified, so it is never valid.
 */
function versionError(keysetId: string): Failure {
  try {
    assertSpendableVersion(keysetId);
    return undefined;
  } catch (e) {
    return new CTSError(messageOf(e), { cause: e });
  }
}

function failFor(require: boolean) {
  const failMsg = require
    ? 'Token contains proofs with invalid or missing DLEQ'
    : 'Token contains a proof with an invalid DLEQ';
  return (p: ProofLike) =>
    new CTSError(`${failMsg} (keyset ${p.id}, amount ${p.amount.toString()})`);
}

function normalize(raw: ProofLike): { p: Proof } | { error: CTSError } {
  try {
    return { p: { ...raw, amount: Amount.from(raw.amount) } };
  } catch (cause) {
    return {
      error: new CTSError(`Invalid amount ${show(raw.amount)} in keyset ${raw.id}`, { cause }),
    };
  }
}

/**
 * NUT-00 receive-time check 1: spend info that names a field must reconstruct the secret.
 */
function spendInfoError(p: Proof): Failure {
  const si = p.spend_info;
  // NUT-00: spend info naming none of the fields has nothing to reconstruct.
  if (!si || ![si.k, si.E, si.K, si.u, si.tree].some((v) => v !== undefined)) return undefined;
  try {
    verifyNutrootSpendInfo(p.secret, si);
    return undefined;
  } catch (e) {
    return new CTSError(`${messageOf(e)} (keyset ${p.id}, amount ${p.amount.toString()})`);
  }
}

/**
 * One secp256k1 proof (v0 to v3): optional spend-info cascade on v3, keyset, denomination, then the
 * DLEQ.
 */
function verifySecp(
  raw: ProofLike,
  getKeyset: Lookup,
  opts: { require: boolean; cascade: boolean },
): Failure {
  const n = normalize(raw);
  if ('error' in n) return n.error;
  const v3 = isNutrootKeyset(n.p.id);
  const cascadeError = v3 && opts.cascade ? spendInfoError(n.p) : undefined;
  if (cascadeError) return cascadeError;
  const found = keyFor(n.p, getKeyset);
  if ('error' in found) return found.error;
  if (v3) {
    const where = `(keyset ${n.p.id}, amount ${n.p.amount.toString()})`;
    try {
      assertNutrootSecret(n.p.secret);
    } catch {
      return new CTSError(`Token contains a v3 proof whose secret is not a point ${where}`);
    }
    // NUT-00: checked here too, so a proof with no DLEQ still has a well-formed signature.
    try {
      secpPointForKeyset(n.p.C, n.p.id);
    } catch {
      return new CTSError(`Token contains a v3 proof whose C is not a compressed point ${where}`);
    }
  }
  return dleqHolds(n.p, found.key, opts.require) ? undefined : failFor(opts.require)(n.p);
}

/**
 * One slice of v4 proofs: optional spend-info cascade, keyset, then one batched pairing.
 *
 * @remarks
 * The batch falls back to per-proof only when it fails, so a bad proof is named without paying a
 * pairing each on the happy path. With `cascade`, spend info must reconstruct the secret before
 * anything else is looked at.
 */
function verifyBlsSlice(
  slice: ProofLike[],
  getKeyset: Lookup,
  opts: { cascade: boolean },
): Failure[] {
  // fail helper: v4 proofs check pairing against the mint's signature itself.
  const fail = (p: ProofLike) =>
    new CTSError(
      `Token contains a proof with an invalid mint signature (keyset ${p.id}, amount ${p.amount.toString()})`,
    );
  const errors: Failure[] = new Array<Failure>(slice.length).fill(undefined);
  const items: Array<{ K2: G2Point; C: G1Point; secret: Uint8Array; index: number }> = [];
  slice.forEach((raw, index) => {
    const n = normalize(raw);
    if ('error' in n) {
      errors[index] = n.error;
      return;
    }
    const p = n.p;
    const cascadeError = opts.cascade ? spendInfoError(p) : undefined;
    if (cascadeError) {
      errors[index] = cascadeError;
      return;
    }
    const found = keyFor(p, getKeyset);
    if ('error' in found) {
      errors[index] = found.error;
      return;
    }
    try {
      assertNutrootSecret(p.secret);
      items.push({
        K2: pointFromHexG2(found.key),
        C: pointFromHexG1(p.C),
        secret: new TextEncoder().encode(p.secret),
        index,
      });
    } catch {
      // Malformed keyset hex, secret or C: invalid, never an unhandled throw.
      errors[index] = fail(p);
    }
  });
  if (items.length > 0) {
    // A single proof pairs directly; the batch wrapper would cost an extra multiplication.
    const batchOk = items.length > 1 && batchVerifyUnblindedSignatureBls(items);
    for (const it of items) {
      if (!batchOk && !verifyUnblindedSignatureBls(it.K2, it.C, it.secret)) {
        errors[it.index] = fail(slice[it.index]);
      }
    }
  }
  return errors;
}

async function verify<T extends ProofLike>(
  proofs: T[],
  getKeyset: Lookup,
  opts: VerifyProofsOptions | undefined,
  cascade: boolean,
): Promise<ProofVerification<T>> {
  // Every proof costs curve work, so bound the batch before any of it: a token is untrusted
  // input and the cap is far above any real one.
  if (proofs.length > ABSOLUTE_MAX_ARRAY_LENGTH) {
    throw new CTSError(
      `Token contains too many proofs: ${proofs.length}, maximum is ${ABSOLUTE_MAX_ARRAY_LENGTH}`,
    );
  }
  if (opts && 'require' in opts) {
    throw new CTSError('The require option is now requireDleq (see the v5 migration guide)');
  }
  const requireDleq = opts?.requireDleq ?? false;
  const cap = chunkSizeOrThrow(opts?.chunkSize);
  const budget = budgetOrThrow(opts?.budgetMs);
  const total = proofs.length;
  const errors: Failure[] = new Array<Failure>(total).fill(undefined);
  let done = 0;
  const report = () => safeCallback(() => opts?.onProgress?.(done, total), undefined);

  // secp256k1 (v0 to v3): one DLEQ each, the helper yields on the time budget.
  const secp: number[] = [];
  const bls: number[] = [];
  proofs.forEach((p, i) => {
    errors[i] = shapeError(p) ?? versionError(p.id);
    if (!errors[i]) (isBlsKeyset(p.id) ? bls : secp).push(i);
  });
  const malformed = total - secp.length - bls.length;
  const secpOpts = { require: requireDleq, cascade };
  await mapInChunks(secp, (i) => (errors[i] = verifySecp(proofs[i], getKeyset, secpOpts)), {
    chunkSize: cap,
    budgetMs: budget,
    signal: opts?.signal,
    onProgress: (n) => {
      done = malformed + n;
      report();
    },
  });

  // v4: a batched pairing per slice. A slice is one synchronous call, so its size is set from
  // the measured cost of the previous slice to fit the budget, within the cap.
  let sliceSize = Math.min(4, cap);
  for (let at = 0; at < bls.length;) {
    if (at > 0) {
      report();
      await yieldToEventLoop();
    }
    if (opts?.signal?.aborted) throw new CallerAbortError('Operation aborted by caller');
    const idx = bls.slice(at, at + sliceSize);
    const t0 = performance.now();
    const found = verifyBlsSlice(
      idx.map((i) => proofs[i]),
      getKeyset,
      { cascade },
    );
    const perItem = (performance.now() - t0) / idx.length;
    idx.forEach((i, k) => (errors[i] = found[k]));
    at += idx.length;
    done = malformed + secp.length + at;
    sliceSize = Math.max(1, Math.min(cap, Math.floor(budget / Math.max(perItem, 0.01))));
  }
  if (bls.length > 0) report();

  const result: ProofVerification<T> = { valid: [], invalid: [] };
  errors.forEach((error, i) => {
    if (error) result.invalid.push({ proof: proofs[i], error });
    else result.valid.push(proofs[i]);
  });
  return result;
}

/**
 * Checks that the mint signed each proof, by its DLEQ.
 *
 * @remarks
 * For signatures the mint just returned, or a store audit. Runs in chunks that yield to the event
 * loop. Spend info and witnesses are not looked at: use {@link verifyReceivedProofs} for proofs that
 * arrived from outside. An unknown keyset or denomination is reported as invalid.
 * @param getKeyset Lookup callback (e.g. `(id) => keyChain.getKeyset(id)`).
 * @throws {@link CTSError} If more proofs than the batch cap are passed.
 */
export function verifyMintSignatures<T extends ProofLike>(
  proofs: T[],
  getKeyset: (id: string) => HasKeysetKeys,
  opts?: VerifyProofsOptions,
): Promise<ProofVerification<T>> {
  return verify(proofs, getKeyset, opts, false);
}

/**
 * Verifies proofs that arrived from outside: the mint signature where the proof carries the means
 * to check it, and the nutroot spend-info cascade on v3 proofs.
 *
 * @remarks
 * A secp256k1 proof (v0 to v3) with no DLEQ is not checked against the mint key unless
 * `requireDleq` is set: set it for any proof you will hold without swapping. Same engine and
 * options as {@link verifyMintSignatures}. A receive is all or nothing, so a caller typically throws
 * `invalid[0].error`, which names the offending keyset and amount.
 * @throws {@link CTSError} If more proofs than the batch cap are passed.
 */
export function verifyReceivedProofs<T extends ProofLike>(
  proofs: T[],
  getKeyset: (id: string) => HasKeysetKeys,
  opts?: VerifyProofsOptions,
): Promise<ProofVerification<T>> {
  return verify(proofs, getKeyset, opts, true);
}
