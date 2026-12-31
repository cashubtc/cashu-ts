import {
  assertValidTagKey,
  buildP2PKTags,
  dedupeP2PKPubkeys,
  normalizeHashlock,
  normalizeP2PKOptions,
  type P2PKTag,
} from '../crypto';
import { NUTROOT_MAX_TREE_LEAVES, serializeNutrootLeaf, type NutrootLeaf } from '../crypto/nutroot';
import { CTSError } from '../model/Errors';
import {
  assertLockOptionKeys,
  lockToNutrootOptions,
  lockToP2PKOptions,
  type CashuLockOptions,
} from '../model/lock';
import { MAX_SECRET_LENGTH } from '../utils/limits';

/**
 * Runs the real encoder's normalization, tag encoding, and secret-length checks, without its key
 * generation, blinding, or discarded allocations.
 */
function assertP2PKLockEncodes(lock: CashuLockOptions): void {
  const p2pk = normalizeP2PKOptions(lockToP2PKOptions(lock));
  const tags = buildP2PKTags({
    locktime: p2pk.locktime,
    pubkeys: p2pk.pubkeys ?? [],
    refundKeys: p2pk.refundKeys ?? [],
    requiredSignatures: p2pk.requiredSignatures ?? 1,
    requiredRefundSignatures: p2pk.requiredRefundSignatures ?? 1,
    sigFlag: p2pk.sigFlag,
    additionalTags: p2pk.additionalTags,
  });
  // Blinding swaps keys for same-length points and the nonce is always 64 hex chars, so this
  // layout has the real secret's length.
  const secret = JSON.stringify([p2pk.kind, { nonce: '0'.repeat(64), data: p2pk.data, tags }]);
  const byteCount = new TextEncoder().encode(secret).length;
  if (byteCount > MAX_SECRET_LENGTH) {
    throw new CTSError(`Secret too long (${byteCount} bytes), maximum is ${MAX_SECRET_LENGTH}`);
  }
}

/**
 * Runs the v3 encoder and serializes its leaves, so the leaf size limit is checked too.
 */
function assertNutrootLockEncodes(lock: CashuLockOptions): void {
  for (const leaf of lockToNutrootOptions(lock).leaves ?? []) serializeNutrootLeaf(leaf);
}

/**
 * The refusal of `family`'s encoder for a lock, or undefined when it encodes.
 */
export function lockEncodeIssue(lock: CashuLockOptions, family: LockFamily): CTSError | undefined {
  if (family !== 'nutroot' && family !== 'p2pk') {
    throw new CTSError(`Unknown lock family: expected 'nutroot' or 'p2pk'`);
  }
  try {
    if (family === 'nutroot') {
      assertNutrootLockEncodes(lock);
    } else {
      assertP2PKLockEncodes(lock);
    }
    return undefined;
  } catch (e) {
    return e instanceof CTSError ? e : new CTSError(String(e), { cause: e });
  }
}

function assertUnixSeconds(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new CTSError(`locktime must be a non-negative finite Unix time, got ${seconds}`);
  }
  return Math.floor(seconds);
}

/**
 * How a lock is encoded on the wire: `nutroot` for v3 (`02`) and v4 (`03`) keysets, `p2pk` (NUT-10
 * P2PK and HTLC secrets) for the keysets before them.
 */
export type LockFamily = 'nutroot' | 'p2pk';

/**
 * Builder for lock spending conditions, independent of keyset version.
 *
 * @remarks
 * Emits {@link CashuLockOptions}; the wallet encodes them for whichever keyset is active, so
 * consumers state the conditions and never the keyset version. `addLeaf` shapes are nutroot-only.
 */
export class LockBuilder {
  // Keys are deduplicated by x-only identity and first-seen order preserved.
  private mainKeys: string[] = [];
  private refundKeys: string[] = [];
  private locktime?: number;
  private nSigs?: number;
  private nSigsRefund?: number;
  private extraTags: P2PKTag[] = [];
  private _blindKeys?: boolean | string[];
  private _sigAll?: boolean;
  private _scriptOnly?: boolean;
  private hashlock?: string;
  private leaves: NutrootLeaf[] = [];

  /**
   * Adds main-path key(s), 33-byte compressed hex; for an x-only (Nostr) key prepend '02'.
   */
  addMainPubkey(pk: string | string[]) {
    const arr = Array.isArray(pk) ? pk : [pk];
    this.mainKeys = dedupeP2PKPubkeys([...this.mainKeys, ...arr]);
    return this;
  }

  /**
   * Adds refund-path key(s), active after the locktime; requires
   * {@link LockBuilder.lockUntil | lockUntil}.
   */
  addRefundPubkey(pk: string | string[]) {
    const arr = Array.isArray(pk) ? pk : [pk];
    this.refundKeys = dedupeP2PKPubkeys([...this.refundKeys, ...arr]);
    return this;
  }

  /**
   * Sets the locktime: Unix seconds, epoch milliseconds, or a Date. A second call replaces the
   * first.
   */
  lockUntil(when: Date | number) {
    let seconds: number;
    if (when instanceof Date) {
      seconds = when.getTime() / 1000;
    } else {
      // A value that looks like epoch milliseconds (>= 1e12) is read as ms so
      // lockUntil(Date.now()) works; smaller values are treated as Unix seconds.
      seconds = when < 1e12 ? when : when / 1000;
    }
    this.locktime = assertUnixSeconds(seconds);
    return this;
  }

  /**
   * Requires n-of-m signatures from the main keys (default 1).
   */
  requireMainSignatures(n: number) {
    if (!Number.isInteger(n) || n < 1)
      throw new CTSError(`requiredMainSignatures must be a positive integer, got ${n}`);
    this.nSigs = n;
    return this;
  }

  /**
   * Requires n-of-m signatures from the refund keys (default 1).
   */
  requireRefundSignatures(n: number) {
    if (!Number.isInteger(n) || n < 1)
      throw new CTSError(`requiredRefundSignatures must be a positive integer, got ${n}`);
    this.nSigsRefund = n;
    return this;
  }

  /**
   * Adds an extra NUT-11 secret tag. Pre-v3 keysets only: nutroot secrets carry no tags.
   */
  addTag(key: string, values?: string[] | string) {
    assertValidTagKey(key); //  Validate key
    const vals = values === undefined ? [] : Array.isArray(values) ? values : [values];
    const stringVals = vals.map(String); // all to strings
    // NUT-10 tag values must be non-empty strings; reject at the setter so an empty
    // value fails here rather than producing a secret parseSecret later rejects.
    if (stringVals.some((v) => v.length === 0)) {
      throw new CTSError(`tag "${key}" values must be non-empty strings`);
    }
    this.extraTags.push([key, ...stringVals]);
    return this;
  }

  /**
   * Adds multiple NUT-11 tags at once; see {@link LockBuilder.addTag | addTag}.
   */
  addTags(tags: P2PKTag[]) {
    for (const [k, ...vals] of tags) this.addTag(k, vals);
    return this;
  }

  /**
   * Blinds every key, or exactly the listed keys (a list is v3-only: NUT-11 blinds all or none).
   */
  blindKeys(keys?: string | string[]) {
    this._blindKeys = keys === undefined ? true : dedupeP2PKPubkeys([keys].flat());
    return this;
  }

  /**
   * Sets NUT-11 SIG_ALL; on v3 keysets this is the default and only behavior.
   */
  sigAll() {
    this._sigAll = true;
    return this;
  }

  /**
   * Forces the main key into a leaf on a v3 keyset, instead of using the key path, eg for an
   * external signer or a key third parties must read. No effect on pre-v3.
   */
  scriptOnly() {
    this._scriptOnly = true;
    return this;
  }

  /**
   * Adds a SHA-256 hashlock (NUT-14 HTLC semantics): a preimage is required alongside signatures. A
   * lock holds one hashlock, so a second call replaces the first.
   *
   * @throws If the hashlock is not a 64-character hex string (SHA-256).
   */
  addHashlock(hashlock: string) {
    // Validate at the setter (like addMainPubkey) so a bad hashlock fails here, not
    // silently: an empty/invalid value must never be mistaken for "no hashlock" and
    // degrade the intended HTLC into a plain signature lock.
    this.hashlock = normalizeHashlock(hashlock);
    return this;
  }

  /**
   * Adds an explicit tree leaf beyond what the other methods express (eg staged reclaim windows).
   * v3 keysets only.
   *
   * @throws If the leaf does not serialize (unknown type, unattainable threshold, no keys), or the
   *   tree is full.
   */
  addLeaf(leaf: NutrootLeaf) {
    if (this.leaves.length >= NUTROOT_MAX_TREE_LEAVES) {
      throw new CTSError(`nutroot tree exceeds ${NUTROOT_MAX_TREE_LEAVES} leaves`);
    }
    serializeNutrootLeaf(leaf); // validate at the setter, like the other inputs
    this.leaves.push(leaf.type === 'commit' ? { ...leaf } : { ...leaf, keys: [...leaf.keys] });
    return this;
  }

  /**
   * Binds the lock to 32 bytes of outside data (a NUT-10 `commit` leaf), eg the event a Nutzap pays
   * for, so the proof cannot be reused for another. Never a spend path. v3 keysets only.
   *
   * @throws If the hash is not a 64-character hex string.
   */
  addCommitment(hash: string) {
    return this.addLeaf({ type: 'commit', hash: normalizeHashlock(hash) });
  }

  /**
   * Builds the {@link CashuLockOptions}, failing here when neither lock family can encode them.
   *
   * @remarks
   * A lock only one family encodes passes: {@link LockBuilder.validate | validate} checks a specific
   * family.
   */
  toOptions(): CashuLockOptions {
    const lock = this.build();
    // An empty list blinds nothing, so it does not force the nutroot family.
    if (lock.leaves || (Array.isArray(lock.blindKeys) && lock.blindKeys.length > 0)) {
      assertNutrootLockEncodes(lock);
      return lock;
    }
    try {
      assertP2PKLockEncodes(lock);
    } catch (e) {
      try {
        assertNutrootLockEncodes(lock);
      } catch {
        throw e;
      }
    }
    return lock;
  }

  /**
   * The options as set, with the checks that hold for every lock family.
   */
  private build(): CashuLockOptions {
    if (this.mainKeys.length === 0 && this.hashlock === undefined && this.leaves.length === 0) {
      throw new CTSError('At least one main pubkey, hashlock, or leaf is required');
    }
    // Encoders drop inert refund keys quietly; the builder catches them as the user error they
    // almost certainly are (a forgotten lockUntil).
    if (this.refundKeys.length > 0 && this.locktime === undefined) {
      throw new CTSError('refund keys require a locktime');
    }
    if (this.nSigsRefund !== undefined && this.refundKeys.length === 0) {
      throw new CTSError('requiredRefundSignatures requires refund keys');
    }
    const lock: CashuLockOptions = {
      ...(this.mainKeys.length > 0 && { mainKeys: this.mainKeys.slice() }),
      // Drop a redundant threshold of 1, but keep an explicit one when its key set is empty so
      // encoding rejects the impossible lock rather than silently relaxing it.
      ...(this.nSigs !== undefined && (this.nSigs > 1 || this.mainKeys.length === 0)
        ? { requiredMainSignatures: this.nSigs }
        : {}),
      ...(this.hashlock !== undefined && { hashlock: this.hashlock }),
      ...(this.locktime !== undefined && { locktime: this.locktime }),
      ...(this.refundKeys.length > 0 && { refundKeys: this.refundKeys.slice() }),
      ...(this.nSigsRefund !== undefined && (this.nSigsRefund > 1 || this.refundKeys.length === 0)
        ? { requiredRefundSignatures: this.nSigsRefund }
        : {}),
      ...(this.leaves.length > 0 && {
        leaves: this.leaves.map((l) =>
          l.type === 'commit' ? { ...l } : { ...l, keys: [...l.keys] },
        ),
      }),
      ...(this._blindKeys !== undefined && {
        blindKeys: Array.isArray(this._blindKeys) ? [...this._blindKeys] : this._blindKeys,
      }),
      ...(this.extraTags.length > 0 && { additionalTags: this.extraTags.map((t) => [...t]) }),
      ...(this._sigAll && { sigAll: true }),
      ...(this._scriptOnly && { scriptOnly: true }),
    };
    return lock;
  }

  /**
   * Throws if this lock will not encode for the target lock family.
   *
   * @remarks
   * Runs the target family's own encoder checks, so a limit of the other family does not count. It
   * knows no mint: {@link Wallet.validateLock} picks the family from the keyset and adds what the
   * mint rules out.
   * @throws {@link CTSError} The first refusal.
   */
  validate(target: LockFamily): void {
    const issue = lockEncodeIssue(this.build(), target);
    if (issue) throw issue;
  }

  /**
   * Seeds a builder from existing {@link CashuLockOptions}, eg to amend a stored lock.
   */
  static fromOptions(lock: CashuLockOptions): LockBuilder {
    assertLockOptionKeys(lock);
    const b = new LockBuilder();
    // The setters take a key or a list; stored options are lists, so a bare string here is
    // malformed input rather than a shorthand. `blindKeys` doubles as a flag, so it also takes a
    // boolean.
    for (const field of ['mainKeys', 'refundKeys', 'blindKeys'] as const) {
      const value = lock[field];
      if (value === undefined || Array.isArray(value)) continue;
      if (field === 'blindKeys' && typeof value === 'boolean') continue;
      throw new CTSError(`${field} must be an array of pubkeys`);
    }
    if (lock.hashlock !== undefined) b.addHashlock(lock.hashlock);
    if (lock.mainKeys?.length) b.addMainPubkey(lock.mainKeys);
    // lock.locktime is already canonical Unix seconds; assign directly so lockUntil's
    // ms heuristic can't re-interpret a >= 1e12 second value and expire the lock.
    if (lock.locktime !== undefined) b.locktime = assertUnixSeconds(lock.locktime);
    if (lock.refundKeys?.length) b.addRefundPubkey(lock.refundKeys);
    if (lock.requiredMainSignatures !== undefined)
      b.requireMainSignatures(lock.requiredMainSignatures);
    if (lock.requiredRefundSignatures !== undefined)
      b.requireRefundSignatures(lock.requiredRefundSignatures);
    for (const leaf of lock.leaves ?? []) b.addLeaf(leaf);
    if (lock.blindKeys !== undefined && lock.blindKeys !== false) {
      b.blindKeys(lock.blindKeys === true ? undefined : lock.blindKeys);
    }
    if (lock.additionalTags?.length) b.addTags(lock.additionalTags);
    if (lock.sigAll) b.sigAll();
    if (lock.scriptOnly) b.scriptOnly();
    return b;
  }
}
