import { isNutrootKeyset } from '../crypto';
import { isValidSecpPubkey } from '../crypto/curve_secp';
import { parseSecret } from '../crypto/NUT10';
import { type P2PKOptions, p2pkOptionsToPRNut10, p2pkToSpendLeaves } from '../crypto/NUT11';
import {
  type NutrootOptions,
  verifyNutrootRequestTree,
  verifyNutrootSpendInfo,
} from '../crypto/nutroot';
import { type Logger, fail, failIf, failIfNullish } from '../logger';
import { Amount, type AmountLike } from '../model/Amount';
import { type CashuLockOptions, lockToNutrootOptions, lockToP2PKOptions } from '../model/lock';
import type { OutputDataLike } from '../model/OutputData';
import type { OutputDataCreator } from '../model/OutputDataCreator';
import { nut10ToP2PKOptions } from '../model/PaymentRequest';
import { decodeUtf8Field } from '../utils/bytes';

type CreatorMethod = keyof OutputDataCreator;
// Where an output came from, for error messages: a creator method, or the caller's own outputs.
type OutputSource = CreatorMethod | 'factory' | 'custom';

/**
 * Checks a counter range is usable before a creator derives from it.
 *
 * @remarks
 * Past 2^53 - 1, `counter + i` stops being distinct, so two outputs would derive from one counter.
 * The built-in creator rejects this itself; a custom one may not.
 */
export function assertCounterRange(counter: number, count: number, logger: Logger): void {
  failIf(
    !Number.isSafeInteger(counter) ||
      counter < 0 ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Number.isSafeInteger(counter + Math.max(count - 1, 0)),
    'Counter must be an integer in the range 0 <= counter <= 2^53 - 1, for every output',
    logger,
    { counter, count },
  );
}

/**
 * Checks a creator returned the outputs asked for: the keyset, the amounts and, on a v3 keyset,
 * spend info consistent with each secret.
 *
 * @remarks
 * A nutroot secret is a key, so a proof without its spend info cannot be spent; a bearer output's
 * spend info is its key `k`. Amounts match as a set: output order is not checked.
 */
export function assertCreatorOutputs(
  method: CreatorMethod,
  keysetId: string,
  amounts: AmountLike[],
  outputs: OutputDataLike[],
  logger: Logger,
): void {
  failIf(
    outputs.length !== amounts.length,
    `${method} returned ${outputs.length} outputs for a split of ${amounts.length}`,
    logger,
  );
  const sorted = (list: AmountLike[]) =>
    list
      .map((a) => Amount.from(a).toBigInt())
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .join(',');
  failIf(
    sorted(outputs.map((o) => o.blindedMessage.amount)) !== sorted(amounts),
    `${method} returned amounts other than the split asked for`,
    logger,
  );
  const v3 = isNutrootKeyset(keysetId);
  for (const [i, o] of outputs.entries()) {
    failIf(
      o.blindedMessage.id !== keysetId,
      `${method} output ${i} is for keyset ${o.blindedMessage.id}, not ${keysetId}`,
      logger,
      { index: i },
    );
    if (!v3) continue;
    assertOutputSpendInfo(method, i, o, logger);
    failIf(
      method !== 'createLockedData' && o.spendInfo?.k === undefined,
      `${method} output ${i} carries no key`,
      logger,
      { index: i },
    );
  }
}

/**
 * Checks the spend info on outputs the caller built (a factory's, or custom data) commits to each
 * secret on a v3 keyset.
 *
 * @remarks
 * An output with no spend info passes: the caller may keep its key elsewhere, or derive it on
 * demand. Receiver-keyed spend info (`E`) without both `K` and a tree is checked for shape only:
 * binding it needs the receiver's key.
 */
export function assertSuppliedOutputs(
  source: Exclude<OutputSource, CreatorMethod>,
  outputs: OutputDataLike[],
  logger: Logger,
): void {
  for (const [i, o] of outputs.entries()) {
    if (o.spendInfo !== undefined && isNutrootKeyset(o.blindedMessage.id)) {
      assertOutputSpendInfo(source, i, o, logger);
    }
  }
}

/**
 * NUT-10: a nutroot secret is a key, so an output needs spend info that commits to its secret.
 */
function assertOutputSpendInfo(
  source: OutputSource,
  index: number,
  output: OutputDataLike,
  logger: Logger,
): void {
  const spendInfo = output.spendInfo;
  failIfNullish(spendInfo, `${source} output ${index} carries no spend info`, logger, { index });
  checkOutput(source, index, logger, () =>
    verifyNutrootSpendInfo(decodeUtf8Field(output.secret), spendInfo),
  );
}

/**
 * A lock as its keyset encodes it: what a creator's locked outputs are checked against.
 */
export type EncodedLock = { nutroot: NutrootOptions } | { p2pk: P2PKOptions };

/**
 * Encodes a lock for the keyset. Call before handing the lock to a creator, so the check does not
 * depend on what the creator does with it.
 */
export function encodeLockFor(lock: CashuLockOptions, keysetId: string): EncodedLock {
  return isNutrootKeyset(keysetId)
    ? { nutroot: lockToNutrootOptions(lock) }
    : { p2pk: lockToP2PKOptions(lock) };
}

/**
 * Checks a creator's locked outputs are the lock asked for.
 *
 * @remarks
 * V3: the disclosed tree is the requested one. Pre-v3: the secret is the requested NUT-11/14 lock;
 * a blinded one is compared with its key slots emptied and carries its ephemeral key, shared across
 * a SIG_ALL split (NUT-28). Blinded keys cannot be tied to the payee without the ephemeral secret:
 * deriving them is the creator's.
 */
export function assertLockedOutputs(
  expected: EncodedLock,
  outputs: OutputDataLike[],
  logger: Logger,
): void {
  const method: CreatorMethod = 'createLockedData';
  if ('nutroot' in expected) {
    const option = expected.nutroot;
    for (const [i, o] of outputs.entries()) {
      // Without K the tree is not checked against the secret, and no leaf can be spent.
      failIf(
        o.spendInfo?.tree !== undefined && o.spendInfo.K === undefined,
        `${method} output ${i} discloses a tree without its internal key`,
        logger,
        { index: i },
      );
      checkOutput(method, i, logger, () => verifyNutrootRequestTree(option, o.spendInfo));
    }
    return;
  }
  const { p2pk } = expected;
  // A keyless HTLC has no key to blind, so it is built unblinded and carries no ephemeral.
  const keys = (p2pk.pubkeys?.length ?? 0) + (p2pk.refundKeys?.length ?? 0);
  const blinded = !!p2pk.blindKeys && !(p2pk.kind === 'HTLC' && keys === 0);
  const requested = { ...p2pk, blindKeys: undefined };
  for (const [i, o] of outputs.entries()) {
    const label = `${method} output ${i}`;
    assertSecretIsLock(requested, decodeUtf8Field(o.secret), label, logger, blinded);
  }
  if (!blinded) return;
  const missing = outputs.findIndex((o) => !o.ephemeralE || !isValidSecpPubkey(o.ephemeralE));
  failIf(missing !== -1, `${method} output ${missing} lacks its ephemeral key`, logger, {
    index: missing,
  });
  failIf(
    p2pk.sigFlag === 'SIG_ALL' && new Set(outputs.map((o) => o.ephemeralE)).size > 1,
    `${method} must share one ephemeral key across a blinded SIG_ALL split`,
    logger,
  );
}

/**
 * Asserts a pre-v3 secret is exactly the requested NUT-11/14 lock.
 *
 * @remarks
 * Both sides canonicalise through the same NUT-11 builder, so tag order and pubkey form do not
 * matter but content does: an unrequested `refund`/`locktime` pair is a payer clawback, and an
 * unlocked bearer secret is no lock at all. The held lock must first pass the spending verifier's
 * rules, as the builder would otherwise repair a malformed one (eg drop a repeated key).
 * @param blindedKeys The held lock's keys are blinded (NUT-28): compare all but the key values.
 * @throws If the secret is unlocked, or carries a condition other than the requested one.
 */
export function assertSecretIsLock(
  requested: P2PKOptions,
  secret: string,
  label: string,
  logger: Logger,
  blindedKeys = false,
): void {
  // NUT-28 blinds every key, so a blinded lock is compared with each key slot emptied.
  const canonical = (options: P2PKOptions) => {
    const lock = p2pkOptionsToPRNut10(options);
    if (!blindedKeys) return JSON.stringify(lock);
    return JSON.stringify({
      ...lock,
      ...(lock.kind === 'P2PK' && { data: '' }),
      tags: lock.tags?.map(([key, ...values]) =>
        key === 'pubkeys' || key === 'refund' ? [key, ...values.map(() => '')] : [key, ...values],
      ),
    });
  };
  let held: string | undefined;
  try {
    // Judge as the spending verifier would: canonicalising below repairs some malformed locks.
    p2pkToSpendLeaves(secret);
    const [kind, data] = parseSecret(secret);
    const options = nut10ToP2PKOptions({ kind, data: data.data, tags: data.tags });
    held = options && canonical(options);
  } catch {
    held = undefined;
  }
  failIfNullish(
    held,
    `${label}: proof does not carry a valid NUT-10 lock of the requested kind`,
    logger,
  );
  failIf(
    held !== canonical(requested),
    `${label}: proof lock is not the requested spending condition`,
    logger,
  );
}

/**
 * Runs a check on one output, naming its source and index when it fails.
 */
function checkOutput(source: OutputSource, index: number, logger: Logger, check: () => void) {
  try {
    check();
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    fail(`${source} output ${index}: ${reason}`, logger, { index });
  }
}
