import { normalizeSecpPubkey } from '../crypto/curve_secp';
import {
  dedupeP2PKPubkeys,
  normalizeP2PKOptions,
  type P2PKOptions,
  type P2PKTag,
} from '../crypto/NUT11';
import {
  NUTROOT_MAX_TREE_LEAVES,
  NUTROOT_NUMS_KEY,
  isNutrootConditionLeaf,
  parseNutrootLeaf,
  serializeNutrootLeaf,
  type NutrootLeaf,
  type NutrootOptions,
} from '../crypto/nutroot';
import { hexToBytes, isRecord } from '../utils';

import { CTSError } from './Errors';

/**
 * Semantic spending conditions for locked outputs, independent of keyset version.
 *
 * @remarks
 * The wallet encodes these per keyset: NUT-11/14 tags on pre-v3, a nutroot tree on v3. `leaves` and
 * a `blindKeys` list are v3-only; `additionalTags` and `sigAll` are pre-v3 encoding features (v3
 * refuses tags and absorbs sigAll: every v3 input signs the whole transaction). On v3 a single main
 * key with no hashlock takes the key path; any other main keys go in a leaf, as `scriptOnly`
 * forces.
 *
 * The top-level fields use long names; `leaves` holds {@link NutrootLeaf} values, which keep the
 * spec's field names (`n`, `time`, `hash`).
 */
export type CashuLockOptions = {
  /**
   * Main-path keys; `requiredMainSignatures` of them must sign (default 1).
   */
  mainKeys?: string[];
  requiredMainSignatures?: number;
  /**
   * SHA-256 hashlock (NUT-14 HTLC semantics): a preimage is required alongside signatures.
   */
  hashlock?: string;
  /**
   * Unix seconds after which the refund path activates; the main path never expires. On v3 the
   * refund is an `after` leaf at `locktime + 1`, since that leaf opens at its time.
   */
  locktime?: number;
  /**
   * Refund-path keys; `requiredRefundSignatures` of them must sign (default 1).
   */
  refundKeys?: string[];
  requiredRefundSignatures?: number;
  /**
   * Explicit tree leaves beyond what the fields above express (eg staged reclaim). v3 only.
   */
  leaves?: NutrootLeaf[];
  /**
   * `true` blinds every key; a list blinds exactly those keys (v3 only).
   */
  blindKeys?: boolean | string[];
  /**
   * Extra NUT-11 secret tags. Pre-v3 only: nutroot secrets carry no tags.
   */
  additionalTags?: P2PKTag[];
  /**
   * NUT-11 SIG_ALL. On v3 this is the default and only behavior.
   */
  sigAll?: boolean;
  /**
   * Keeps the main keys off the key path on a v3 keyset: a single main key goes in a 1-of-1 leaf,
   * where an external signer can sign for it and anyone can read it. No effect on pre-v3.
   */
  scriptOnly?: boolean;
};

const lc = (k: string) => k.toLowerCase();

// Every key of CashuLockOptions; the Record type fails the build when one is missing.
const LOCK_OPTION_FIELDS: Record<keyof CashuLockOptions, true> = {
  mainKeys: true,
  requiredMainSignatures: true,
  hashlock: true,
  locktime: true,
  refundKeys: true,
  requiredRefundSignatures: true,
  leaves: true,
  blindKeys: true,
  additionalTags: true,
  sigAll: true,
  scriptOnly: true,
};
const LOCK_OPTION_KEYS = new Set(Object.keys(LOCK_OPTION_FIELDS));

/**
 * Refuses lock options that are not an object, or carry a key {@link CashuLockOptions} does not
 * define: the encoders would otherwise read them only in part.
 */
export function assertLockOptionKeys(lock: CashuLockOptions): void {
  if (!isRecord(lock)) throw new CTSError('Lock options must be an object');
  const unknown = Object.keys(lock).find((key) => !LOCK_OPTION_KEYS.has(key));
  if (unknown !== undefined) throw new CTSError(`Unknown lock option: ${unknown}`);
}

/**
 * Refuses a `blindKeys` that is neither a flag nor a list, which would otherwise blind nothing.
 */
function assertBlindKeysShape(lock: CashuLockOptions): void {
  const value: unknown = lock.blindKeys;
  if (value !== undefined && typeof value !== 'boolean' && !Array.isArray(value)) {
    throw new CTSError('blindKeys must be true or an array of pubkeys');
  }
}

/**
 * The lock options of either input form, with their keys checked.
 *
 * @remarks
 * A builder is recognised by its `toOptions` method, so one from another copy of this package works
 * too.
 */
export function lockOptionsOf(
  lock: CashuLockOptions | { toOptions(): CashuLockOptions },
): CashuLockOptions {
  if (isRecord(lock) && 'toOptions' in lock) return lock.toOptions();
  assertLockOptionKeys(lock);
  return lock;
}

/**
 * Encodes a lock for a v3 keyset: receiver key plus tree, in `createNutrootData` form.
 *
 * @remarks
 * The key path is used if there is one main key with no threshold, no hashlock and no `scriptOnly`.
 * @throws On a shape v3 cannot express: extra tags, anyone-after-locktime, a keyless hashlock, an
 *   unattainable threshold, an empty lock, a tree over the leaf limit, a key path key that is not a
 *   compressed pubkey, a NUMS key path with no spendable leaf, or a blind-me key no leaf holds.
 */
export function lockToNutrootOptions(lock: CashuLockOptions): NutrootOptions {
  assertLockOptionKeys(lock);
  assertBlindKeysShape(lock);
  if (lock.additionalTags?.length) {
    throw new CTSError('Extra tags do not fit a nutroot lock: nutroot secrets carry no tags');
  }
  const mainKeys = (lock.mainKeys ?? []).map(lc);
  const explicit = (lock.leaves ?? []).map((leaf) =>
    leaf.type === 'commit' ? leaf : { ...leaf, keys: leaf.keys.map(lc) },
  );
  if (mainKeys.length === 0 && lock.hashlock === undefined && explicit.length === 0) {
    throw new CTSError('A lock needs at least one main key, hashlock, or leaf');
  }
  if (lock.hashlock !== undefined && mainKeys.length === 0) {
    throw new CTSError(
      'A keyless hashlock does not fit a nutroot lock: leaves require at least one key',
    );
  }
  const n = lock.requiredMainSignatures ?? 1;
  if (n > mainKeys.length && (mainKeys.length > 0 || lock.requiredMainSignatures !== undefined)) {
    throw new CTSError(`Threshold ${n} exceeds the ${mainKeys.length} main keys`);
  }
  const leaves: NutrootLeaf[] = [];
  const keyPath =
    !lock.scriptOnly && lock.hashlock === undefined && mainKeys.length === 1 && n === 1;
  if (keyPath) normalizeSecpPubkey(mainKeys[0]);
  if (lock.hashlock !== undefined) {
    leaves.push({ type: 'hashlock', n, hash: lc(lock.hashlock), keys: mainKeys });
  } else if (!keyPath && mainKeys.length > 0) {
    leaves.push({ type: 'threshold', n, keys: mainKeys });
  }
  // Refund keys without a locktime are inert under NUT-11 too (the refund path never activates),
  // so dropping them preserves the semantics exactly.
  if (lock.locktime !== undefined) {
    const refundKeys = (lock.refundKeys ?? []).map(lc);
    if (refundKeys.length === 0) {
      throw new CTSError(
        'Anyone-after-locktime does not fit a nutroot lock: leaves require at least one key. Lock the timeout to your own refund key instead',
      );
    }
    const nRefund = lock.requiredRefundSignatures ?? 1;
    if (nRefund > refundKeys.length) {
      throw new CTSError(
        `Refund threshold ${nRefund} exceeds the ${refundKeys.length} refund keys`,
      );
    }
    // An `after` leaf opens at `time` and a locktime expires after it, so the leaf is a second on.
    leaves.push({ type: 'after', n: nRefund, time: lock.locktime + 1, keys: refundKeys });
  }
  leaves.push(...explicit);
  if (leaves.length > NUTROOT_MAX_TREE_LEAVES) {
    throw new CTSError(`nutroot tree exceeds ${NUTROOT_MAX_TREE_LEAVES} leaves`);
  }
  // A commit leaf is never a spend path, so a lock made only of them is a burn.
  if (!keyPath && !leaves.some((leaf) => leaf.type !== 'commit')) {
    throw new CTSError('A lock needs a spend path: a commit leaf alone is unspendable');
  }
  // Nobody signs for the NUMS key, so as the key path key it leaves only the leaves to spend.
  if (keyPath && mainKeys[0] === NUTROOT_NUMS_KEY && !leaves.some(isNutrootConditionLeaf)) {
    throw new CTSError('The NUMS key as the only main key needs a spendable leaf');
  }
  // sigAll is absorbed: every v3 input signs the whole transaction (NUT-10).
  // The key path key is blinded by derivation, so a blind-me list carries it only for a leaf.
  const leafKeys = new Set(leaves.filter(isNutrootConditionLeaf).flatMap((leaf) => leaf.keys));
  const blindKeys =
    lock.blindKeys === true
      ? [...leafKeys]
      : (Array.isArray(lock.blindKeys) ? lock.blindKeys : [])
          .map(lc)
          .filter((key) => !keyPath || key !== mainKeys[0] || leafKeys.has(key));
  const stray = blindKeys.find((key) => !leafKeys.has(key));
  if (stray !== undefined) {
    throw new CTSError(`Blind-me key is not in the lock's leaves: ${stray}`);
  }
  return {
    receiverKey: keyPath ? mainKeys[0] : NUTROOT_NUMS_KEY,
    ...(leaves.length > 0 && { leaves }),
    ...(blindKeys.length > 0 && { blindKeys }),
  };
}

/**
 * Encodes a lock for a pre-v3 keyset: NUT-11/14 well-known secret options.
 *
 * @throws On a shape NUT-11 cannot express: explicit leaves, or a partial blind-me list.
 */
export function lockToP2PKOptions(lock: CashuLockOptions): P2PKOptions {
  assertLockOptionKeys(lock);
  assertBlindKeysShape(lock);
  if (lock.leaves?.length) {
    throw new CTSError('Leaf locks need a v3 keyset: NUT-11 tags cannot express a tree');
  }
  if (Array.isArray(lock.blindKeys) && lock.blindKeys.length > 0) {
    throw new CTSError('NUT-11 blinds all keys or none: a partial blind-me list needs a v3 keyset');
  }
  const mainKeys = (lock.mainKeys ?? []).map(lc);
  if (mainKeys.length === 0 && lock.hashlock === undefined) {
    throw new CTSError('At least one lock pubkey is required');
  }
  const rs = lock.requiredMainSignatures;
  // Without a locktime the refund path never opens, so its threshold goes with its keys.
  const rrs = lock.locktime !== undefined ? lock.requiredRefundSignatures : undefined;
  const refundKeys = lock.locktime !== undefined ? (lock.refundKeys ?? []).map(lc) : [];
  const conditions = {
    ...(lock.locktime !== undefined && { locktime: lock.locktime }),
    ...(refundKeys.length > 0 && { refundKeys }),
    // Drop a redundant threshold of 1, but keep an explicit one when its key set is empty
    // (keyless HTLC / no refund keys) so downstream validation rejects the impossible lock.
    ...(rs !== undefined && (rs !== 1 || mainKeys.length === 0) && { requiredSignatures: rs }),
    ...(rrs !== undefined &&
      (rrs !== 1 || refundKeys.length === 0) && {
        requiredRefundSignatures: rrs,
      }),
    ...(lock.additionalTags?.length && { additionalTags: lock.additionalTags.slice() }),
    ...(lock.blindKeys === true && { blindKeys: true }),
    ...(lock.sigAll && { sigFlag: 'SIG_ALL' as const }),
  };
  // The first main key takes the NUT-10 data slot; for an HTLC the hashlock does, so every main
  // key rides the pubkeys tag.
  return lock.hashlock !== undefined
    ? {
        kind: 'HTLC',
        data: lc(lock.hashlock),
        ...(mainKeys.length > 0 && { pubkeys: mainKeys }),
        ...conditions,
      }
    : {
        kind: 'P2PK',
        data: mainKeys[0],
        ...(mainKeys.length > 1 && { pubkeys: mainKeys.slice(1) }),
        ...conditions,
      };
}

/**
 * Decodes NUT-11/14 options back to semantic lock options.
 *
 * @throws On malformed input (bad keys or hashlock, impossible thresholds).
 */
export function p2pkToLockOptions(p2pk: P2PKOptions): CashuLockOptions {
  p2pk = normalizeP2PKOptions(p2pk);
  const mainKeys =
    p2pk.kind === 'HTLC' ? (p2pk.pubkeys ?? []) : [p2pk.data, ...(p2pk.pubkeys ?? [])];
  return {
    ...(p2pk.kind === 'HTLC' && { hashlock: p2pk.data }),
    ...(mainKeys.length > 0 && { mainKeys }),
    ...(p2pk.requiredSignatures !== undefined && {
      requiredMainSignatures: p2pk.requiredSignatures,
    }),
    ...(p2pk.locktime !== undefined && { locktime: p2pk.locktime }),
    ...(p2pk.refundKeys?.length && { refundKeys: p2pk.refundKeys }),
    ...(p2pk.requiredRefundSignatures !== undefined && {
      requiredRefundSignatures: p2pk.requiredRefundSignatures,
    }),
    ...(p2pk.additionalTags?.length && { additionalTags: p2pk.additionalTags }),
    ...(p2pk.blindKeys && { blindKeys: true }),
    ...(p2pk.sigFlag === 'SIG_ALL' && { sigAll: true }),
  };
}

/**
 * Decodes a nutroot lock to readable lock options, faithfully.
 *
 * @remarks
 * Leaves may be parsed or serialized (the wire form a proof's spend info discloses), and always
 * decode as `leaves`, never back into `locktime`/`refundKeys`/`hashlock`.
 * @throws On malformed input (invalid receiver key, blind key, or leaf).
 */
export function nutrootToLockOptions(options: {
  receiverKey: string;
  leaves?: Array<NutrootLeaf | string>;
  blindKeys?: string[];
}): CashuLockOptions {
  const leaves = (options.leaves ?? []).map((leaf) => {
    if (typeof leaf === 'string') return parseNutrootLeaf(hexToBytes(leaf));
    serializeNutrootLeaf(leaf); // validate the parsed form the same way addLeaf does
    return leaf;
  });
  const receiverKey = normalizeSecpPubkey(options.receiverKey);
  const isNums = receiverKey === NUTROOT_NUMS_KEY;
  return {
    ...(!isNums && { mainKeys: [receiverKey] }),
    ...(leaves.length > 0 && { leaves }),
    ...(options.blindKeys?.length && { blindKeys: dedupeP2PKPubkeys(options.blindKeys) }),
  };
}
