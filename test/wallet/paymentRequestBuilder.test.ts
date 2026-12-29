import { test, describe, expect } from 'vitest';

import {
  LockBuilder,
  type CashuLockOptions,
  type LockFamily,
  lockToP2PKOptions,
  parseNutrootLeafHex,
  PaymentRequest,
  PaymentRequestBuilder,
  PaymentRequestTransportType,
  p2pkOptionsToPRNut10,
  type P2PKOptions,
} from '../../src/index';

const PUBKEY = '02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2';
// A real on-curve point (secp256k1 G): main now rejects non-point pubkeys in P2PK locks.
const PUBKEY2 = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const NPROFILE =
  'nprofile1qy28wumn8ghj7un9d3shjtnyv9kh2uewd9hsz9mhwden5te0wfjkccte9curxven9eehqctrv5hszrthwden5te0dehhxtnvdakqqgydaqy7curk439ykptkysv7udhdhu68sucm295akqefdehkf0d495cwunl5';

describe('PaymentRequestBuilder', () => {
  test('builds a full request that round-trips through creqA', () => {
    const pr = PaymentRequest.builder()
      .id('4840f51e')
      .amount(1000, 'sat')
      .description('test')
      .addMint('https://mint.com')
      .mintsPreferred()
      .addNostrTransport(NPROFILE)
      .addHttpPostTransport('https://pay.example/cb')
      .addSupportedMethod('bolt11')
      .addSupportedMethod('onchain', 50)
      .singleUse()
      .build();

    const decoded = PaymentRequest.fromEncodedRequest(pr.toEncodedRequest());
    expect(decoded.id).toBe('4840f51e');
    expect(decoded.amount?.equals(1000)).toBeTruthy();
    expect(decoded.unit).toBe('sat');
    expect(decoded.description).toBe('test');
    expect(decoded.mints).toEqual(['https://mint.com']);
    expect(decoded.mintsPreferred).toBe(true);
    expect(decoded.singleUse).toBe(true);
    expect(decoded.transport).toEqual([
      { type: PaymentRequestTransportType.NOSTR, target: NPROFILE, tags: [['n', '17']] },
      { type: PaymentRequestTransportType.POST, target: 'https://pay.example/cb' },
    ]);
    expect(decoded.supportedMethods?.[0].method).toBe('bolt11');
    expect(decoded.supportedMethods?.[0].fee).toBeUndefined();
    expect(decoded.supportedMethods?.[1].method).toBe('onchain');
    expect(decoded.supportedMethods?.[1].fee?.equals(50)).toBeTruthy();
  });

  test('empty builder produces a request with only its keyset version', () => {
    const pr = new PaymentRequestBuilder().build();
    expect(pr.toRawRequest()).toEqual({ kv: 2 });
  });

  test('amount() sets amount and unit together; unit() alone works for amountless', () => {
    const withAmount = new PaymentRequestBuilder().amount(21, 'usd').build();
    expect(withAmount.amount?.equals(21)).toBeTruthy();
    expect(withAmount.unit).toBe('usd');

    const amountless = new PaymentRequestBuilder().unit('sat').build();
    expect(amountless.amount).toBeUndefined();
    expect(amountless.unit).toBe('sat');
  });

  test('addMint normalizes URLs and dedupes with first-seen order', () => {
    const pr = new PaymentRequestBuilder()
      .addMint(['https://a.mint', 'https://b.mint'])
      .addMint('https://a.mint/') // normalizes to the same URL
      .build();
    expect(pr.mints).toEqual(['https://a.mint', 'https://b.mint']);

    expect(() => new PaymentRequestBuilder().addMint('not a url')).toThrowError(/mint URL/i);
  });

  test('mintsPreferred without mints throws at build(), in any call order', () => {
    expect(() => new PaymentRequestBuilder().mintsPreferred().build()).toThrowError(/mint list/);
    expect(() => new PaymentRequestBuilder().mintsPreferred(false).build()).toThrowError(
      /mint list/,
    );
    // setter order is free; only build() validates
    const pr = new PaymentRequestBuilder().mintsPreferred().addMint('https://a.mint').build();
    expect(pr.mintsPreferred).toBe(true);
  });

  test('amount() rejects an empty unit; addSupportedMethod() rejects an empty method', () => {
    expect(() => new PaymentRequestBuilder().amount(100, '')).toThrowError(/requires a unit/);
    expect(() => new PaymentRequestBuilder().addSupportedMethod('')).toThrowError(/non-empty/);
    expect(() => new PaymentRequestBuilder().unit('')).toThrowError(/non-empty/);
  });

  test('reusing the builder does not mutate an already-built request', () => {
    const builder = new PaymentRequestBuilder()
      .addMint('https://a.mint')
      .addHttpPostTransport('https://pay.example/cb');
    const first = builder.build();
    builder.addMint('https://b.mint').addHttpPostTransport('https://other.example');
    expect(first.mints).toEqual(['https://a.mint']);
    expect(first.transport).toHaveLength(1);
  });

  test('duplicate supported methods throw at build()', () => {
    expect(() =>
      new PaymentRequestBuilder()
        .unit('sat')
        .addSupportedMethod('bolt11')
        .addSupportedMethod('bolt11', 2)
        .build(),
    ).toThrowError(/duplicate supported method/);
  });

  test('supported methods without a unit throw at build(), in any call order', () => {
    // NUT-18: u MUST be set if sm is set (mf and the melt check are denominated in it).
    expect(() => new PaymentRequestBuilder().addSupportedMethod('bolt11').build()).toThrowError(
      /require a unit/,
    );
    // amount() supplies the unit, satisfying the rule.
    expect(() =>
      new PaymentRequestBuilder().amount(100, 'sat').addSupportedMethod('bolt11').build(),
    ).not.toThrow();
  });

  test('addNostrTransport validates target and nips', () => {
    expect(() => new PaymentRequestBuilder().addNostrTransport('npub1notaprofile')).toThrowError(
      /nprofile/,
    );
    expect(() => new PaymentRequestBuilder().addNostrTransport(NPROFILE, [])).toThrowError(
      /at least one NIP/,
    );
    const pr = new PaymentRequestBuilder().addNostrTransport(NPROFILE, ['17', '04']).build();
    expect(pr.getTransport(PaymentRequestTransportType.NOSTR)?.tags).toEqual([['n', '17', '04']]);
  });

  test('lock() accepts a LockBuilder and semantic CashuLockOptions directly', () => {
    const viaBuilder = new PaymentRequestBuilder()
      .lock(new LockBuilder().addMainPubkey(PUBKEY))
      .build();
    expect(viaBuilder.nutroot).toEqual({ receiverKey: PUBKEY });
    expect(viaBuilder.nut10).toEqual({ kind: 'P2PK', data: PUBKEY });

    const viaOptions = new PaymentRequestBuilder()
      .lock({ mainKeys: [PUBKEY, PUBKEY2], requiredMainSignatures: 2 })
      .build();
    expect(viaOptions.nut10?.data).toBe(PUBKEY);
    expect(viaOptions.nut10?.tags).toContainEqual(['pubkeys', PUBKEY2]);
    expect(viaOptions.nut10?.tags).toContainEqual(['n_sigs', '2']);
    expect(viaOptions.nutroot?.leaves).toHaveLength(1);
  });

  test('lock() writes both options by default, and one with only', () => {
    const lock = { mainKeys: [PUBKEY], locktime: 2085000000, refundKeys: [PUBKEY2] };
    const both = new PaymentRequestBuilder().lock(lock).build();
    expect(both.nutroot?.receiverKey).toBe(PUBKEY);
    expect(parseNutrootLeafHex(both.nutroot!.leaves![0])).toEqual({
      type: 'after',
      n: 1,
      time: 2085000001, // the leaf opens at its time, the tag after it
      keys: [PUBKEY2],
    });
    expect(both.nut10?.data).toBe(PUBKEY);
    expect(both.nut10?.tags).toContainEqual(['locktime', '2085000000']);
    expect(both.nut10?.tags).toContainEqual(['refund', PUBKEY2]);

    const modern = new PaymentRequestBuilder().lock(lock, { only: 'nutroot' }).build();
    expect(modern.nutroot).toEqual(both.nutroot);
    expect(modern.nut10).toBeUndefined();

    const legacy = new PaymentRequestBuilder().lock(lock, { only: 'p2pk' }).build();
    expect(legacy.nut10).toEqual(both.nut10);
    expect(legacy.nutroot).toBeUndefined();
  });

  test('lock() throws when an option it writes cannot express the lock, and changes nothing', () => {
    const tagged: CashuLockOptions = { mainKeys: [PUBKEY], additionalTags: [['e', 'abc']] };
    const treed: CashuLockOptions = {
      mainKeys: [PUBKEY],
      leaves: [{ type: 'after', n: 1, time: 2085000000, keys: [PUBKEY2] }],
    };
    const b = new PaymentRequestBuilder().lock({ mainKeys: [PUBKEY2] });
    const before = b.build();
    // Extra tags are pre-v3 only; a tree is v3 only. The default needs both to fit.
    expect(() => b.lock(tagged)).toThrow(/does not fit a nutroot request: Extra tags/);
    expect(() => b.lock(tagged, { only: 'nutroot' })).toThrow(/does not fit a nutroot request/);
    expect(() => b.lock(treed)).toThrow(/does not fit a nut10 request: Leaf locks/);
    expect(() => b.lock(treed, { only: 'p2pk' })).toThrow(/does not fit a nut10 request/);
    // The other one-family locks named in the docs.
    expect(() => b.lock({ mainKeys: [PUBKEY], blindKeys: true })).toThrow(/fit a nut10 request/);
    expect(() => b.lock({ mainKeys: [PUBKEY], locktime: 2085000000 })).toThrow(
      /fit a nutroot request/,
    );
    expect(() => b.lock({ hashlock: 'ab'.repeat(32) })).toThrow(/fit a nutroot request/);
    // Plain JS: a stray value must not pick an option.
    for (const only of ['nut10', null, true]) {
      expect(() => b.lock(treed, { only: only as unknown as LockFamily })).toThrow(
        /only must be 'nutroot' or 'p2pk'/,
      );
    }
    for (const opts of [false, 'p2pk', null]) {
      expect(() => b.lock(treed, opts as unknown as { only?: LockFamily })).toThrow(
        /options must be an object/,
      );
    }
    expect(b.build()).toEqual(before);

    // Named for the family that takes it, each builds, and replaces the other option.
    const legacyOnly = b.lock(tagged, { only: 'p2pk' }).build();
    expect(legacyOnly.nut10?.tags).toContainEqual(['e', 'abc']);
    expect(legacyOnly.nutroot).toBeUndefined();
    const modernOnly = b.lock(treed, { only: 'nutroot' }).build();
    expect(modernOnly.nutroot?.leaves).toHaveLength(1);
    expect(modernOnly.nut10).toBeUndefined();
  });

  test('wire P2PKOptions write nut10 alone, replacing an older lock', () => {
    for (const opts of [undefined, { only: 'p2pk' as const }]) {
      const pr = new PaymentRequestBuilder()
        .nutroot({ receiverKey: PUBKEY })
        .lock({ kind: 'P2PK', data: PUBKEY2 }, opts)
        .build();
      expect(pr.nut10?.data).toBe(PUBKEY2);
      expect(pr.nutroot).toBeUndefined();
    }
    // They are the legacy option, so asking for nutroot only is refused, and changes nothing.
    const b = new PaymentRequestBuilder().nutroot({ receiverKey: PUBKEY });
    const before = b.build();
    const wire: P2PKOptions = { kind: 'P2PK', data: PUBKEY2 };
    expect(() => b.lock(wire, { only: 'nutroot' })).toThrow(/only: 'nutroot' does not apply/);
    expect(() => b.lock(wire, { only: 'no' as unknown as LockFamily })).toThrow(
      /only must be 'nutroot' or 'p2pk'/,
    );
    expect(() => b.lock({ kind: 'P2PK', data: 'garbage' })).toThrow();
    expect(() => b.nutroot({ receiverKey: 'garbage' })).toThrow();
    expect(b.build()).toEqual(before);
  });

  test('nut10() and nutroot() each set one option and leave the other', () => {
    const custom = { kind: 'DLC', data: 'deadbeef', tags: [['x', 'y']] };
    const withNut10 = new PaymentRequestBuilder()
      .lock({ mainKeys: [PUBKEY] })
      .nut10(custom)
      .build();
    expect(withNut10.nutroot?.receiverKey).toBe(PUBKEY);
    expect(withNut10.nut10).toEqual(custom);

    const withNutroot = new PaymentRequestBuilder()
      .lock({ mainKeys: [PUBKEY] })
      .nutroot({ receiverKey: PUBKEY2 })
      .build();
    expect(withNutroot.nut10?.data).toBe(PUBKEY);
    expect(withNutroot.nutroot?.receiverKey).toBe(PUBKEY2);
  });

  test('nutroot() accepts semantic CashuLockOptions and serializes the tree', () => {
    const pr = new PaymentRequestBuilder()
      .nutroot({
        mainKeys: [PUBKEY],
        leaves: [{ type: 'after', n: 1, time: 2085000000, keys: [PUBKEY2] }],
        blindKeys: [PUBKEY2],
      })
      .build();
    expect(pr.nutroot?.receiverKey).toBe(PUBKEY);
    expect(pr.nutroot?.leaves).toHaveLength(1);
    expect(parseNutrootLeafHex(pr.nutroot!.leaves![0])).toEqual({
      type: 'after',
      n: 1,
      time: 2085000000,
      keys: [PUBKEY2],
    });
    expect(pr.nutroot?.blindKeys).toEqual([PUBKEY2]);
  });

  test('nutroot() writes a repeated blind-me key once, so the request still reads back', () => {
    const { leaves } = new PaymentRequestBuilder()
      .nutroot({ mainKeys: [PUBKEY], leaves: [{ type: 'threshold', n: 1, keys: [PUBKEY2] }] })
      .build().nutroot!;
    const pr = new PaymentRequestBuilder()
      .nutroot({ receiverKey: PUBKEY, leaves, blindKeys: [PUBKEY2, PUBKEY2.toUpperCase()] })
      .build();
    expect(pr.nutroot?.blindKeys).toEqual([PUBKEY2]);
    const read = PaymentRequest.fromEncodedRequest(pr.toEncodedRequest());
    expect(read.toNutrootOptions()?.blindKeys).toEqual([PUBKEY2]);
  });

  test('lock() accepts encoded LockBuilder output and round-trips via toP2PKOptions()', () => {
    const builder = new LockBuilder()
      .addMainPubkey([PUBKEY, PUBKEY2])
      .addRefundPubkey(PUBKEY)
      .lockUntil(2085000000)
      .requireMainSignatures(2);
    const options = lockToP2PKOptions(builder.toOptions());
    const pr = new PaymentRequestBuilder().lock(options).build();

    expect(pr.nut10?.kind).toBe('P2PK');
    expect(pr.nut10?.data).toBe(PUBKEY);
    expect(pr.nut10?.tags).toContainEqual(['pubkeys', PUBKEY2]);
    expect(pr.nut10?.tags).toContainEqual(['n_sigs', '2']);
    expect(pr.nut10?.tags).toContainEqual(['locktime', '2085000000']);
    expect(pr.nut10?.tags).toContainEqual(['refund', PUBKEY]);

    // the payer-side parser reconstructs the same lock
    const roundTripped = pr.toP2PKOptions();
    expect(roundTripped).toEqual(options);
  });

  test('lock() accepts raw P2PKOptions and validates them', () => {
    const pr = new PaymentRequestBuilder().lock({ kind: 'P2PK', data: PUBKEY }).build();
    expect(pr.nut10).toEqual({ kind: 'P2PK', data: PUBKEY });
    // A lock with no tags is written without `t`, and reads back as the same lock.
    expect(pr.toRawRequest().nut10).toEqual({ k: 'P2PK', d: PUBKEY });
    const read = PaymentRequest.fromEncodedRequest(pr.toEncodedRequest());
    expect(read.toP2PKOptions()).toEqual(pr.toP2PKOptions());

    expect(() =>
      new PaymentRequestBuilder().lock({ kind: 'P2PK', data: 'garbage' }),
    ).toThrowError();
  });

  test('lock() rejects blindKeys', () => {
    const blind: P2PKOptions = { kind: 'P2PK', data: PUBKEY, blindKeys: true };
    expect(() => new PaymentRequestBuilder().lock(blind)).toThrowError(/blindKeys/);
  });

  test('nut10() passes arbitrary kinds through verbatim; last lock write wins', () => {
    const custom = { kind: 'DLC', data: 'deadbeef', tags: [['x', 'y']] };
    const pr = new PaymentRequestBuilder()
      .lock({ kind: 'P2PK', data: PUBKEY })
      .nut10(custom)
      .build();
    expect(pr.nut10).toEqual(custom);
  });
});

describe('p2pkOptionsToPRNut10', () => {
  test('HTLC options serialize with the hashlock in data', () => {
    const hashlock = 'ab'.repeat(32);
    const nut10 = p2pkOptionsToPRNut10({ kind: 'HTLC', data: hashlock, pubkeys: [PUBKEY] });
    expect(nut10.kind).toBe('HTLC');
    expect(nut10.data).toBe(hashlock);
    expect(nut10.tags).toEqual([['pubkeys', PUBKEY]]);
  });

  test('additional tags are validated and appended', () => {
    const nut10 = p2pkOptionsToPRNut10({
      kind: 'P2PK',
      data: PUBKEY,
      additionalTags: [['memo', 'hi']],
    });
    expect(nut10.tags).toContainEqual(['memo', 'hi']);
    expect(() =>
      p2pkOptionsToPRNut10({ kind: 'P2PK', data: PUBKEY, additionalTags: [['pubkeys', 'x']] }),
    ).toThrowError(/reserved key/);
  });
});
