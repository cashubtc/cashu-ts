import { schnorr } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/curves/utils.js';
import { describe, it, expect } from 'vitest';

import {
  CTSError,
  LockBuilder,
  lockToP2PKOptions,
  p2pkToLockOptions,
  type CashuLockOptions,
  type LockFamily,
  type P2PKOptions,
} from '../../src/';
import { NUTROOT_MAX_TREE_LEAVES, type NutrootLeaf } from '../../src/crypto/nutroot';
import { NUTROOT_MAX_SLOTS } from '../../src/utils/limits';

// The original P2PKBuilder specs, preserved as end-to-end coverage of LockBuilder plus the two
// wire converters: build semantically, assert on the NUT-11 encoding exactly as before.
class P2PKBuilder extends LockBuilder {
  toOptions(): P2PKOptions {
    this.validate('p2pk');
    return lockToP2PKOptions(super.toOptions());
  }
  static fromOptions(p2pk: P2PKOptions): P2PKBuilder {
    const b = new P2PKBuilder();
    Object.assign(b, LockBuilder.fromOptions(p2pkToLockOptions(p2pk)));
    return b;
  }
}

// helpers to make valid on-curve keys, deterministically derived per label char
const X: Record<string, string> = {};
const xonly = (ch: string) =>
  (X[ch] ??= bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(ch.charCodeAt(0)))));
const comp = (ch: string, prefix: '02' | '03' = '02') => `${prefix}${xonly(ch)}`;
// a valid 64-char hex hashlock (SHA-256 output shape)
const hashlock = 'ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5';

describe('LockBuilder.toOptions() with an empty blindKeys list', () => {
  it('treats it as no blinding, so a pre-v3-only lock still builds', () => {
    const lock = { mainKeys: [comp('a')], locktime: 1_700_000_000, blindKeys: [] };
    expect(LockBuilder.fromOptions(lock).toOptions()).toMatchObject({
      mainKeys: [comp('a')],
      locktime: 1_700_000_000,
    });
  });
});

describe('P2PKBuilder.toOptions()', () => {
  it('returns single lock key as a string', () => {
    const opts = new P2PKBuilder().addMainPubkey(comp('a', '02')).toOptions();
    expect(typeof opts.data).toBe('string');
    expect(opts.data).toBe(comp('a', '02'));
  });

  it('splits multiple lock keys into a single data key + pubkeys tag, preserving order', () => {
    const k1 = comp('a', '02');
    const k2 = comp('b', '03');
    const k3 = comp('c', '02');

    const opts = new P2PKBuilder().addMainPubkey([k1, k2]).addMainPubkey(k3).toOptions();

    // First key is the NUT-10 data slot; the rest ride the optional pubkeys tag.
    expect(opts.data).toBe(k1);
    expect(opts.pubkeys).toEqual([k2, k3]);
  });

  it('rejects x-only lock keys with a prefix hint (NUT-11 requires compressed)', () => {
    const x = xonly('1'); // 32-byte X-only
    expect(() => new P2PKBuilder().addMainPubkey(x)).toThrow(/prepend '02'/);
    // the compressed form of the same key is accepted
    const opts = new P2PKBuilder().addMainPubkey(`02${x}`).toOptions();
    expect(opts.data).toBe(`02${x}`);
  });

  it('rejects x-only refund keys', () => {
    expect(() =>
      new P2PKBuilder()
        .addMainPubkey(comp('a', '02'))
        .lockUntil(Date.now() + 60) // required when refund keys exist
        .addRefundPubkey(xonly('2')),
    ).toThrow(/prepend '02'/);
  });

  it('rejects a hashlock passed as a lock pubkey (64-hex is only ever a hashlock)', () => {
    expect(() => new P2PKBuilder().addMainPubkey(hashlock)).toThrow(/prepend '02'/);
  });

  it('rejects a well-formed 66-hex key that is not on the curve', () => {
    // x = p (the field prime) has no valid point; decompression must fail.
    const offCurve = '02fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f';
    expect(() => new P2PKBuilder().addMainPubkey(offCurve)).toThrow(/secp256k1/i);
  });

  it('de-duplicates lock and refund keys silently', () => {
    const kA = comp('a', '02');
    const kB = comp('b', '03');

    const opts = new P2PKBuilder()
      .addMainPubkey([kA, kA, kB, kB])
      .lockUntil(Date.now() + 60)
      .addRefundPubkey([kA, kA, kB])
      .toOptions();

    // data slot holds the first key; the deduped remainder rides the pubkeys tag.
    expect(opts.data).toBe(kA);
    expect(opts.pubkeys).toEqual([kB]);
    expect(opts.refundKeys).toEqual([kA, kB]);
  });

  it('throws when building with no lock pubkeys', () => {
    expect(() => new P2PKBuilder().toOptions()).toThrow(/At least one main pubkey/i);
  });

  it('throws when an empty lock pubkey is added', () => {
    expect(() => new P2PKBuilder().addMainPubkey('')).toThrow(/invalid pubkey/i);
  });

  it('throws when an empty refund pubkey is added', () => {
    expect(() => new P2PKBuilder().addMainPubkey(comp('a', '02')).addRefundPubkey('')).toThrow(
      /invalid pubkey/i,
    );
  });

  it('throws if refund keys are provided without locktime', () => {
    expect(() =>
      new P2PKBuilder().addMainPubkey(comp('a', '02')).addRefundPubkey(comp('b', '02')).toOptions(),
    ).toThrow(/refund keys require a locktime/i);
  });

  it('accepts lockUntil as Date or number (unix seconds or ms)', () => {
    const nowSec = Math.floor(Date.now() / 1000) + 60;
    const nowMs = (nowSec + 60) * 1000;

    const o1 = new P2PKBuilder().addMainPubkey(comp('a', '02')).lockUntil(nowSec).toOptions();
    const o2 = new P2PKBuilder()
      .addMainPubkey(comp('b', '02'))
      .lockUntil(new Date(nowMs))
      .toOptions();

    expect(o1.locktime).toBeTypeOf('number');
    expect(o2.locktime).toBeTypeOf('number');
    expect(o2.locktime).toBe(nowSec + 60);
    expect(o2.sigFlag).toBe(undefined);
  });

  it('treats a Date by its getTime()/1000, not by numeric coercion', () => {
    // getTime() = 500_000 ms => 500 s. A Date under the ms threshold must still be read
    // as milliseconds via getTime(), never coerced to a raw number of seconds.
    const opts = new P2PKBuilder()
      .addMainPubkey(comp('a', '02'))
      .lockUntil(new Date(500_000))
      .toOptions();
    expect(opts.locktime).toBe(500);
  });

  it('treats a numeric locktime of exactly 1e12 as milliseconds', () => {
    // Boundary: values >= 1e12 are milliseconds, so 1e12 ms => 1e9 s.
    const opts = new P2PKBuilder().addMainPubkey(comp('a', '02')).lockUntil(1e12).toOptions();
    expect(opts.locktime).toBe(1e9);
  });

  it('keeps a numeric locktime below 1e12 as seconds', () => {
    const opts = new P2PKBuilder()
      .addMainPubkey(comp('a', '02'))
      .lockUntil(999_999_999_999)
      .toOptions();
    expect(opts.locktime).toBe(999_999_999_999);
  });

  it('rejects a non-finite, negative or invalid-Date locktime at the setter', () => {
    // A silently-dropped locktime with refund keys present yields an unspendable proof
    // (refund path needs a locktime), so an unusable value must fail here.
    const base = () =>
      new P2PKBuilder().addMainPubkey(comp('a', '02')).addRefundPubkey(comp('b', '02'));
    for (const bad of [NaN, Infinity, -Infinity, -1]) {
      expect(() => base().lockUntil(bad)).toThrow(/locktime/i);
    }
    expect(() => base().lockUntil(new Date(NaN))).toThrow(/locktime/i);
  });

  it.each(['mainKeys', 'refundKeys', 'blindKeys'] as const)(
    'fromOptions rejects an oversized %s list',
    (field) => {
      const lock: CashuLockOptions = {
        mainKeys: [comp('a')],
        refundKeys: [comp('b')],
        locktime: 4_102_444_800,
        [field]: Array<string>(NUTROOT_MAX_SLOTS + 1).fill(comp('c')),
      };
      expect(() => LockBuilder.fromOptions(lock)).toThrow(/Too many pubkeys/);
    },
  );

  it('fromOptions preserves a canonical seconds locktime >= 1e12 (no ms heuristic on replay)', () => {
    // A locktime already in seconds must round-trip exactly; lockUntil's ms heuristic
    // must not re-interpret it (dividing by 1000 would expire the lock).
    const src: P2PKOptions = {
      kind: 'P2PK',
      data: comp('a', '02'),
      locktime: 1_000_000_000_000, // 1e12 seconds: a valid far-future lock
      refundKeys: [comp('b', '02')],
    };
    expect(P2PKBuilder.fromOptions(src).toOptions().locktime).toBe(1_000_000_000_000);
  });

  it('returns a defensive copy of additionalTags, isolated from later mutations', () => {
    const b = new P2PKBuilder().addMainPubkey(comp('a', '02')).addTag('foo', ['bar']);
    const opts = b.toOptions();
    b.addTag('baz', ['qux']); // must not leak into the already-returned options
    expect(opts.additionalTags).toEqual([['foo', 'bar']]);
  });

  it('returns copies of nested arrays, so editing the options cannot change the builder', () => {
    const v3 = new LockBuilder()
      .addLeaf({ type: 'after', n: 1, time: 4102444800, keys: [comp('a', '02'), comp('b', '02')] })
      .blindKeys([comp('b', '02')]);
    const first = v3.toOptions();
    (first.leaves?.[0] as { keys: string[] }).keys[0] = comp('c', '02');
    (first.blindKeys as string[])[0] = comp('c', '02');
    const second = v3.toOptions();
    expect((second.leaves?.[0] as { keys: string[] }).keys).toEqual([
      comp('a', '02'),
      comp('b', '02'),
    ]);
    expect(second.blindKeys).toEqual([comp('b', '02')]);

    const p2pk = new LockBuilder().addMainPubkey(comp('a', '02')).addTag('foo', ['bar']);
    p2pk.toOptions().additionalTags![0][1] = 'changed';
    expect(p2pk.toOptions().additionalTags).toEqual([['foo', 'bar']]);
  });

  it('rejects an empty tag value (parseSecret refuses empty tag strings)', () => {
    const b = () => new P2PKBuilder().addMainPubkey(comp('a', '02'));
    expect(() => b().addTag('memo', '')).toThrow(/non-empty/i);
    expect(() => b().addTag('memo', ['ok', ''])).toThrow(/non-empty/i);
  });

  it('requireMainSignatures throws on non-integer and values less than 1', () => {
    expect(() => new P2PKBuilder().requireMainSignatures(1.5)).toThrow(
      /requiredMainSignatures must be a positive integer/i,
    );
    expect(() => new P2PKBuilder().requireMainSignatures(0)).toThrow(
      /requiredMainSignatures must be a positive integer/i,
    );
  });

  it('requireRefundSignatures throws on non-integer and values less than 1', () => {
    expect(() => new P2PKBuilder().requireRefundSignatures(1.5)).toThrow(
      /requiredRefundSignatures must be a positive integer/i,
    );
    expect(() => new P2PKBuilder().requireRefundSignatures(0)).toThrow(
      /requiredRefundSignatures must be a positive integer/i,
    );
  });

  it('throws when requiredSignatures exceeds available lock keys and omits when <= 1', () => {
    const k1 = comp('a', '02');
    const k2 = comp('b', '02');

    expect(() =>
      new P2PKBuilder().addMainPubkey([k1, k2]).requireMainSignatures(5).toOptions(),
    ).toThrow(/requiredSignatures \(n_sigs\) \(5\) exceeds available pubkeys \(2\)/i);

    // ask for 1 => property omitted (default 1)
    const o2 = new P2PKBuilder().addMainPubkey([k1, k2]).requireMainSignatures(1).toOptions();
    expect('requiredSignatures' in o2).toBe(false);
  });

  it('throws when requiredRefundSignatures exceeds available refund keys and omits when <= 1', () => {
    const r1 = comp('c', '02');
    const r2 = comp('d', '03');

    expect(() =>
      new P2PKBuilder()
        .addMainPubkey(comp('a', '02'))
        .lockUntil(Date.now() + 60)
        .addRefundPubkey([r1, r2])
        .requireRefundSignatures(5)
        .toOptions(),
    ).toThrow(
      /requiredRefundSignatures \(n_sigs_refund\) \(5\) exceeds available refund keys \(2\)/i,
    );

    const o2 = new P2PKBuilder()
      .addMainPubkey(comp('b', '02'))
      .lockUntil(Date.now() + 60)
      .addRefundPubkey([r1, r2])
      .requireRefundSignatures(1)
      .toOptions();

    expect('requiredRefundSignatures' in o2).toBe(false);
  });

  it('rejects an empty or malformed hashlock at addHashlock, not silently', () => {
    // An empty hashlock must NOT be treated as "no hashlock" and degrade the intended
    // HTLC into a plain P2PK lock (spendable with a signature, no preimage).
    expect(() => new P2PKBuilder().addHashlock('')).toThrow(
      /HTLC hashlock must be a 64-character hex string/i,
    );
    expect(() => new P2PKBuilder().addHashlock('not-a-hash')).toThrow(
      /HTLC hashlock must be a 64-character hex string/i,
    );
    // Regression: empty hashlock + a lock key previously yielded { kind: 'P2PK' }.
    expect(() =>
      new P2PKBuilder().addHashlock('').addMainPubkey(comp('a', '02')).toOptions(),
    ).toThrow(/HTLC hashlock must be a 64-character hex string/i);
  });

  it('lowercases the hashlock so it matches createHTLCHash output', () => {
    const opts = new P2PKBuilder().addHashlock(hashlock.toUpperCase()).toOptions();
    expect(opts).toEqual({ kind: 'HTLC', data: hashlock });
  });

  it('rejects an explicit n_sigs on a keyless HTLC (no lock keys to sign)', () => {
    // The <=1 omission above is a redundant default *when keys back it*. With zero
    // lock keys (hashlock-only HTLC) an explicit n_sigs=1 is contradictory and must
    // surface, not be dropped into a spendable preimage-only lock. n_sigs>1 already
    // survives the filter; n_sigs=1 is the value that previously slipped through.
    expect(() =>
      new P2PKBuilder().addHashlock(hashlock).requireMainSignatures(1).toOptions(),
    ).toThrow(/exceeds available pubkeys/i);
    expect(() =>
      new P2PKBuilder().addHashlock(hashlock).requireMainSignatures(2).toOptions(),
    ).toThrow(/exceeds available pubkeys/i);
    // No explicit threshold => keyless HTLC builds fine.
    const ok = new P2PKBuilder().addHashlock(hashlock).toOptions();
    expect('requiredSignatures' in ok).toBe(false);
  });

  it('rejects an explicit n_sigs_refund when there are no refund keys', () => {
    // Same defect, refund side: n_sigs_refund=1 with zero refund keys is impossible
    // and must throw rather than be silently dropped.
    expect(() =>
      new P2PKBuilder().addMainPubkey(comp('a', '02')).requireRefundSignatures(1).toOptions(),
    ).toThrow(/requires refund keys/i);
  });

  it('enforces the combined lock+refund slot limit of 11 (NUT-28)', () => {
    // 12 distinct keys; NUT-28 allows up to 11 slots ([data, ...pubkeys, ...refund]).
    const chars = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c'];
    const keys = chars.map((c, i) => comp(c as any, i % 2 === 0 ? '02' : '03'));

    // 8 locks + 3 refunds = 11 slots: allowed.
    expect(() =>
      new P2PKBuilder()
        .addMainPubkey(keys.slice(0, 8))
        .lockUntil(Date.now() + 60)
        .addRefundPubkey(keys.slice(8, 11))
        .toOptions(),
    ).not.toThrow();

    // 8 locks + 4 refunds = 12 slots: rejected.
    expect(() =>
      new P2PKBuilder()
        .addMainPubkey(keys.slice(0, 8))
        .lockUntil(Date.now() + 60)
        .addRefundPubkey(keys.slice(8))
        .toOptions(),
    ).toThrow(/Too many pubkeys/i);
  });

  it('round-trips via fromOptions', () => {
    const original = new P2PKBuilder()
      .addMainPubkey([comp('a', '02'), comp('b', '03')])
      .lockUntil(Date.now() + 3600)
      .addRefundPubkey([comp('c', '02')])
      .requireMainSignatures(2)
      .requireRefundSignatures(1)
      .sigAll()
      .addHashlock(hashlock)
      .toOptions();

    const rebuilt = P2PKBuilder.fromOptions(original).toOptions();
    expect(rebuilt).toEqual(original);
  });

  it('round-trips a keyless HTLC via fromOptions (no pubkeys)', () => {
    const lock = { kind: 'HTLC', data: hashlock } as const;
    expect(P2PKBuilder.fromOptions(lock).toOptions()).toEqual(lock);
  });

  it('fromOptions with minimal shape leaves required* undefined', () => {
    const minimal = { kind: 'P2PK', data: comp('b', '02') } as const;
    const round = P2PKBuilder.fromOptions(minimal).toOptions();
    expect(round).toEqual(minimal); // no extra props added
    expect('requiredSignatures' in round).toBe(false);
    expect('requiredRefundSignatures' in round).toBe(false);
    expect('locktime' in round).toBe(false);
    expect('refundKeys' in round).toBe(false);
    expect('sigFlag' in round).toBe(false);
  });

  it('fromOptions applies requiredRefundSignatures when provided', () => {
    const lock = comp('e', '02');
    const r1 = comp('f', '02');
    const r2 = comp('g', '03');
    const now = Math.floor(Date.now() / 1000) + 300;

    const src = {
      kind: 'P2PK',
      data: lock,
      locktime: now,
      refundKeys: [r1, r2] as string[],
      requiredRefundSignatures: 2,
    } as P2PKOptions;

    const out = P2PKBuilder.fromOptions(src).toOptions();
    expect(out.requiredRefundSignatures).toBe(2);
    expect(out.refundKeys).toEqual([r1, r2]);
    expect(out.locktime).toBe(now);
  });

  it('rejects invalid pubkey formats up front', () => {
    expect(() => new P2PKBuilder().addMainPubkey('zz')).toThrow(/Invalid pubkey/i);
  });
});

describe('P2PKBuilder, simple fuzzish case', () => {
  // locks contain case variants and 02/03 prefix variants of the same x coordinate
  const cA_upper = '02' + xonly('a').toUpperCase(); // becomes 02 + a…
  const cB_upper = '02' + xonly('b').toUpperCase(); // becomes 02 + b…
  const cA_lower = '02' + xonly('a'); // duplicate of cA_upper (case)
  const cA_03 = '03' + xonly('a'); // duplicate by x-only identity
  // refunds: compressed 03 upper, plus 03-lower and 02 variants of the same x
  const r03C_upper = '03' + xonly('c').toUpperCase(); // becomes 03 + c…
  const r03c_lower = '03' + xonly('c'); // case duplicate
  const r02c_dup = '02' + xonly('c'); // same x-only identity, deduped
  const ms = (Math.floor(Date.now() / 1000) + 123) * 1000; // exercise ms branch

  it('normalizes mixed inputs, deduplicates, preserves insertion order, and round-trips', () => {
    const opts = new P2PKBuilder()
      .addMainPubkey([cA_upper, cB_upper, cA_lower, cA_03])
      .addRefundPubkey([r03C_upper, r03c_lower, r02c_dup])
      .lockUntil(ms)
      .requireMainSignatures(2) // exactly the two unique lock keys
      .sigAll()
      .toOptions();

    const expRefunds = ['03' + xonly('c')];

    // Two unique lock keys: first is the data slot, second rides the pubkeys tag.
    expect(opts.data).toBe('02' + xonly('a'));
    expect(opts.pubkeys).toEqual(['02' + xonly('b')]);
    expect(opts.refundKeys).toEqual(expRefunds);
    expect(opts.locktime).toBe(ms / 1000);
    expect(opts.sigFlag).toEqual('SIG_ALL');
    expect(opts.requiredSignatures).toBe(2);
    expect('requiredRefundSignatures' in opts).toBe(false);

    // round-trip stays identical
    const round = P2PKBuilder.fromOptions(opts).toOptions();
    expect(round).toEqual(opts);
  });

  it('rejects impossible thresholds after deduplication', () => {
    expect(() =>
      new P2PKBuilder()
        .addMainPubkey([cA_upper, cB_upper, cA_lower, cA_03])
        .addRefundPubkey([r03C_upper, r03c_lower, r02c_dup])
        .lockUntil(ms)
        .requireMainSignatures(5) // 5 > 2 unique lock keys
        .sigAll()
        .toOptions(),
    ).toThrow(/requiredSignatures \(n_sigs\) \(5\) exceeds available pubkeys \(2\)/i);
  });
});

describe('P2PKBuilder addTag and addTags', () => {
  it('omits additionalTags when unused', () => {
    const opts = new P2PKBuilder().addMainPubkey(comp('a', '02')).toOptions();
    expect('additionalTags' in opts).toBe(false);
  });

  it('adds a single tag with no values', () => {
    const opts = new P2PKBuilder().addMainPubkey(comp('a', '02')).addTag('memo').toOptions();

    expect(opts.additionalTags).toEqual([['memo']]);
  });

  it('adds a single tag with one value', () => {
    const opts = new P2PKBuilder()
      .addMainPubkey(comp('a', '02'))
      .addTag('memo', 'invoice-42')
      .toOptions();

    expect(opts.additionalTags).toEqual([['memo', 'invoice-42']]);
  });

  it('adds a single tag with multiple values and preserves order', () => {
    const opts = new P2PKBuilder()
      .addMainPubkey(comp('a', '02'))
      .addTag('meta', ['region=eu', 'channel=web', 'v=1'])
      .toOptions();

    expect(opts.additionalTags).toEqual([['meta', 'region=eu', 'channel=web', 'v=1']]);
  });

  it('accepts multiple calls to addTag and addTags, preserves insertion order', () => {
    const opts = new P2PKBuilder()
      .addMainPubkey(comp('a', '02'))
      .addTag('a', '1')
      .addTags([['b', '2'], ['c']])
      .addTag('d', ['3', '4'])
      .toOptions();

    expect(opts.additionalTags).toEqual([['a', '1'], ['b', '2'], ['c'], ['d', '3', '4']]);
  });

  it('allows duplicate non reserved keys, preserves both entries', () => {
    const opts = new P2PKBuilder()
      .addMainPubkey(comp('a', '02'))
      .addTag('note', 'x')
      .addTag('note', 'y')
      .toOptions();

    expect(opts.additionalTags).toEqual([
      ['note', 'x'],
      ['note', 'y'],
    ]);
  });

  it('rejects reserved keys in addTag', () => {
    const b = new P2PKBuilder().addMainPubkey(comp('a', '02'));
    expect(() => b.addTag('locktime', '123')).toThrow(/reserved/i);
    expect(() => b.addTag('pubkeys', ['x'])).toThrow(/reserved/i);
    expect(() => b.addTag('n_sigs', '2')).toThrow(/reserved/i);
    expect(() => b.addTag('refund', 'x')).toThrow(/reserved/i);
    expect(() => b.addTag('n_sigs_refund', '2')).toThrow(/reserved/i);
  });

  it('rejects reserved keys in addTags', () => {
    const b = new P2PKBuilder().addMainPubkey(comp('a', '02'));
    expect(() => b.addTags([['pubkeys', 'x']])).toThrow(/reserved/i);
  });

  it('rejects empty tag key', () => {
    const b = new P2PKBuilder().addMainPubkey(comp('a', '02'));
    expect(() => b.addTag('', 'v')).toThrow(/key must be a non empty string/i);
  });

  it('round trips additionalTags via fromOptions', () => {
    const original = new P2PKBuilder()
      .addMainPubkey([comp('a', '02'), comp('b', '03')])
      .addTag('memo', 'invoice-007')
      .addTags([
        ['purpose', 'donation'],
        ['meta', 'env=prod', 'ver=2'],
      ])
      .toOptions();

    const rebuilt = P2PKBuilder.fromOptions(original).toOptions();
    expect(rebuilt).toEqual(original);
  });

  it('fromOptions accepts options with additionalTags only and leaves shape untouched', () => {
    const minimalWithTags: P2PKOptions = {
      kind: 'P2PK',
      data: comp('a', '02'),
      additionalTags: [['x'], ['y', '1'], ['z', 'a', 'b']],
    };

    const round = P2PKBuilder.fromOptions(minimalWithTags).toOptions();
    expect(round).toEqual(minimalWithTags);
  });
  it('throws if a reserved key is set in additionalTags', () => {
    const b = new P2PKBuilder().addMainPubkey(comp('a', '02'));
    expect(() => b.addTag('refund', comp('b', '02'))).toThrow(/must not use reserved key/i);
  });
  it('throws if secret is too long', () => {
    const b = new P2PKBuilder().addMainPubkey(comp('a', '02'));
    // add 10
    for (let i = 0; i < 12; i++) {
      b.addTag(`k${i}`, comp('a', '02'));
    }
    expect(() => b.toOptions()).toThrow(/Secret too long/i);
  });
  it('measures the secret in bytes, not characters', () => {
    // 300 three-byte characters: well under the limit as characters, over it as bytes.
    const b = new P2PKBuilder().addMainPubkey(comp('a', '02')).addTag('x', '\u20ac'.repeat(300));
    expect(() => b.toOptions()).toThrow(/Secret too long \(\d+ bytes\), maximum is 1024/);
  });
});

describe('P2PKBuilder.blindKeys()', () => {
  it('sets blindKeys flag and round-trips via fromOptions', () => {
    const k = comp('a', '02');
    const opts = new P2PKBuilder().addMainPubkey(k).blindKeys().toOptions();
    expect(opts.blindKeys).toBe(true);

    const round = P2PKBuilder.fromOptions(opts).toOptions();
    expect(round.blindKeys).toBe(true);
  });
});

describe('LockBuilder.scriptOnly()', () => {
  it('sets the flag and round-trips via fromOptions', () => {
    const k = comp('a', '02');
    const lock = new LockBuilder().addMainPubkey(k).scriptOnly().toOptions();
    expect(lock).toEqual({ mainKeys: [k], scriptOnly: true });
    expect(LockBuilder.fromOptions(lock).toOptions()).toEqual(lock);
  });

  it('is absent unless set', () => {
    const lock = new LockBuilder().addMainPubkey(comp('a', '02')).toOptions();
    expect(lock).not.toHaveProperty('scriptOnly');
  });
});

describe('LockBuilder tree size', () => {
  const afterLeaves = (count: number): NutrootLeaf[] =>
    Array.from({ length: count }, (_, i) => ({
      type: 'after',
      n: 1,
      time: 4_102_444_800 + i,
      keys: [comp('a')],
    }));

  it('fromOptions takes a full tree and refuses one leaf more', () => {
    const full = LockBuilder.fromOptions({ leaves: afterLeaves(NUTROOT_MAX_TREE_LEAVES) });
    expect(() => full.validate('nutroot')).not.toThrow();
    expect(() =>
      LockBuilder.fromOptions({ leaves: afterLeaves(NUTROOT_MAX_TREE_LEAVES + 1) }),
    ).toThrow(/exceeds 8 leaves/);
  });

  it('addLeaf refuses a leaf beyond the tree limit', () => {
    const [extra, ...leaves] = afterLeaves(NUTROOT_MAX_TREE_LEAVES + 1);
    const b = new LockBuilder();
    for (const leaf of leaves) b.addLeaf(leaf);
    expect(() => b.addLeaf(extra)).toThrow(/exceeds 8 leaves/);
  });

  it('validate counts the leaves the main and refund keys add', () => {
    const b = LockBuilder.fromOptions({ leaves: afterLeaves(NUTROOT_MAX_TREE_LEAVES - 1) })
      .addMainPubkey([comp('b'), comp('c')])
      .requireMainSignatures(2);
    expect(() => b.validate('nutroot')).not.toThrow();
    b.lockUntil(4_102_444_800).addRefundPubkey(comp('d'));
    expect(() => b.validate('nutroot')).toThrow(/exceeds 8 leaves/);
    expect(() => b.toOptions()).toThrow(/exceeds 8 leaves/);
  });
});

describe('LockBuilder.validate()', () => {
  it('passes a lock both versions encode', () => {
    const b = new LockBuilder()
      .addMainPubkey(comp('a', '02'))
      .lockUntil(4102444800)
      .addRefundPubkey(comp('b', '02'));
    expect(() => b.validate('nutroot')).not.toThrow();
    expect(() => b.validate('p2pk')).not.toThrow();
  });

  it('passes a bare single-key lock', () => {
    const b = new LockBuilder().addMainPubkey(comp('a', '02'));
    expect(() => b.validate('nutroot')).not.toThrow();
    expect(() => b.validate('p2pk')).not.toThrow();
  });

  it('flags anyone-after-locktime on v3 only', () => {
    const b = new LockBuilder().addMainPubkey(comp('a', '02')).lockUntil(4102444800);
    expect(() => b.validate('p2pk')).not.toThrow();
    expect(() => b.validate('nutroot')).toThrow(/anyone-after-locktime/i);
  });

  it('flags leaf locks on pre-v3 only', () => {
    const b = new LockBuilder().addLeaf({
      type: 'after',
      n: 1,
      time: 4102444800,
      keys: [comp('a', '02')],
    });
    expect(() => b.validate('nutroot')).not.toThrow();
    expect(() => b.validate('p2pk')).toThrow(/need a v3 keyset/i);
  });

  it('applies each family its own key limit', () => {
    const keys = (count: number) =>
      Array.from(
        { length: count },
        (_, i) => `02${bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(i + 1)))}`,
      );
    const b = new LockBuilder().addMainPubkey(keys(15)).requireMainSignatures(8);
    expect(() => b.validate('nutroot')).not.toThrow();
    expect(() => b.validate('p2pk')).toThrow(/Too many pubkeys, 15 slots/);
    expect(b.toOptions().mainKeys).toHaveLength(15);
    // One key more overflows a v3 leaf as well, so no family encodes it.
    const over = new LockBuilder().addMainPubkey(keys(16)).requireMainSignatures(8);
    expect(() => over.validate('nutroot')).toThrow(CTSError);
    expect(() => over.validate('p2pk')).toThrow(CTSError);
    expect(() => over.toOptions()).toThrow(/Too many pubkeys, 16 slots/);
  });

  it('toOptions passes a lock only one family encodes', () => {
    // Anyone-after-locktime is NUT-11 only; a leaf is v3 only.
    const p2pkOnly = new LockBuilder().addMainPubkey(comp('a')).lockUntil(4102444800);
    expect(() => p2pkOnly.validate('nutroot')).toThrow(CTSError);
    expect(() => p2pkOnly.toOptions()).not.toThrow();
    const impossible = new LockBuilder().addMainPubkey(comp('a')).requireMainSignatures(2);
    expect(() => impossible.toOptions()).toThrow();
    const noRefundKeys = new LockBuilder().addMainPubkey(comp('a')).requireRefundSignatures(1);
    expect(() => noRefundKeys.toOptions()).toThrow(/requires refund keys/);
  });

  it('throws builder-level refusals for both targets', () => {
    const b = new LockBuilder().addMainPubkey(comp('a', '02')).addRefundPubkey(comp('b', '02'));
    for (const target of ['nutroot', 'p2pk'] as const) {
      expect(() => b.validate(target)).toThrow(/refund keys require a locktime/i);
    }
  });
});

describe('LockBuilder.validate target', () => {
  it('refuses a family name it does not know', () => {
    const b = new LockBuilder().addMainPubkey(comp('a'));
    expect(() => b.validate('v3' as unknown as LockFamily)).toThrow(/Unknown lock family/);
  });
});
