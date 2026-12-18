import { bls12_381 } from '@noble/curves/bls12-381.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { describe, expect, test, vi } from 'vitest';

import { CTSError, LockBuilder, type Logger, Wallet } from '../../src';
import { getPubKeyFromPrivKey } from '../../src/crypto/curve_secp';
import { NUTROOT_NUMS_KEY, parseNutrootLeaf, serializeNutrootLeaf } from '../../src/crypto/nutroot';
import { NULL_LOGGER } from '../../src/logger';
import { Amount } from '../../src/model/Amount';
import {
  lockToNutrootOptions,
  lockToP2PKOptions,
  nutrootToLockOptions,
  p2pkToLockOptions,
  type CashuLockOptions,
} from '../../src/model/lock';
import type { OutputData } from '../../src/model/OutputData';
import { bytesToHex, deriveKeysetId, hexToBytes } from '../../src/utils';
import type { OutputType } from '../../src/wallet/types';

const PUB_A = bytesToHex(getPubKeyFromPrivKey(hexToBytes('11'.repeat(32))));
const PUB_B = bytesToHex(getPubKeyFromPrivKey(hexToBytes('22'.repeat(32))));
const PUB_C = bytesToHex(getPubKeyFromPrivKey(hexToBytes('33'.repeat(32))));
const PUB_R = bytesToHex(getPubKeyFromPrivKey(hexToBytes('44'.repeat(32))));
const HASH = 'ab'.repeat(32);
const TIME = 1_800_000_000;

describe('lockToNutrootOptions (v3 encoder)', () => {
  test('single main key, no conditions: receiver-keyed bare secret', () => {
    expect(lockToNutrootOptions({ mainKeys: [PUB_A] })).toEqual({ receiverKey: PUB_A });
  });

  test('normalizes an uppercase key to lowercase', () => {
    expect(lockToNutrootOptions({ mainKeys: [PUB_A.toUpperCase()] })).toEqual({
      receiverKey: PUB_A,
    });
  });

  test('n-of-m: NUMS internal key plus threshold leaf, never a key path', () => {
    expect(
      lockToNutrootOptions({ mainKeys: [PUB_A, PUB_B, PUB_C], requiredMainSignatures: 2 }),
    ).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [{ type: 'threshold', n: 2, keys: [PUB_A, PUB_B, PUB_C] }],
    });
  });

  test('multiple keys with threshold 1 still map to NUMS + threshold leaf', () => {
    expect(lockToNutrootOptions({ mainKeys: [PUB_A, PUB_B] })).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [{ type: 'threshold', n: 1, keys: [PUB_A, PUB_B] }],
    });
  });

  test('locktime with refund keys: key path plus after leaf', () => {
    expect(
      lockToNutrootOptions({ mainKeys: [PUB_A], locktime: TIME, refundKeys: [PUB_R] }),
    ).toEqual({
      receiverKey: PUB_A,
      leaves: [{ type: 'after', n: 1, time: TIME + 1, keys: [PUB_R] }],
    });
  });

  test('refund threshold carries into the after leaf', () => {
    expect(
      lockToNutrootOptions({
        mainKeys: [PUB_A],
        locktime: TIME,
        refundKeys: [PUB_R, PUB_B],
        requiredRefundSignatures: 2,
      }),
    ).toEqual({
      receiverKey: PUB_A,
      leaves: [{ type: 'after', n: 2, time: TIME + 1, keys: [PUB_R, PUB_B] }],
    });
  });

  test('refund keys without a locktime are dropped: inert under NUT-11 too', () => {
    expect(lockToNutrootOptions({ mainKeys: [PUB_A], refundKeys: [PUB_R] })).toEqual({
      receiverKey: PUB_A,
    });
  });

  test('hashlock maps to NUMS + hashlock leaf even for a single key: a key path would bypass the preimage', () => {
    expect(lockToNutrootOptions({ hashlock: HASH, mainKeys: [PUB_A] })).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [{ type: 'hashlock', n: 1, hash: HASH, keys: [PUB_A] }],
    });
  });

  test('hashlock with refund path gets both leaves', () => {
    expect(
      lockToNutrootOptions({
        hashlock: HASH,
        mainKeys: [PUB_A, PUB_B],
        requiredMainSignatures: 2,
        locktime: TIME,
        refundKeys: [PUB_R],
      }),
    ).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [
        { type: 'hashlock', n: 2, hash: HASH, keys: [PUB_A, PUB_B] },
        { type: 'after', n: 1, time: TIME + 1, keys: [PUB_R] },
      ],
    });
  });

  test('explicit leaves ride alongside the sugar-derived ones', () => {
    expect(
      lockToNutrootOptions({
        mainKeys: [PUB_A],
        leaves: [
          { type: 'after', n: 1, time: TIME, keys: [PUB_R] },
          { type: 'after', n: 2, time: TIME + 100, keys: [PUB_B, PUB_C] },
        ],
      }),
    ).toEqual({
      receiverKey: PUB_A,
      leaves: [
        { type: 'after', n: 1, time: TIME, keys: [PUB_R] },
        { type: 'after', n: 2, time: TIME + 100, keys: [PUB_B, PUB_C] },
      ],
    });
  });

  test('explicit leaves with no main key: script-only NUMS lock', () => {
    expect(lockToNutrootOptions({ leaves: [{ type: 'threshold', n: 1, keys: [PUB_B] }] })).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [{ type: 'threshold', n: 1, keys: [PUB_B] }],
    });
  });

  test('blindKeys true tags every leaf key, deduplicated', () => {
    expect(
      lockToNutrootOptions({
        mainKeys: [PUB_A, PUB_B],
        locktime: TIME,
        refundKeys: [PUB_B, PUB_R],
        blindKeys: true,
      }),
    ).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [
        { type: 'threshold', n: 1, keys: [PUB_A, PUB_B] },
        { type: 'after', n: 1, time: TIME + 1, keys: [PUB_B, PUB_R] },
      ],
      blindKeys: [PUB_A, PUB_B, PUB_R],
    });
  });

  test('blindKeys as a list tags exactly those keys', () => {
    expect(
      lockToNutrootOptions({
        mainKeys: [PUB_A, PUB_B],
        blindKeys: [PUB_B.toUpperCase()],
      }),
    ).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [{ type: 'threshold', n: 1, keys: [PUB_A, PUB_B] }],
      blindKeys: [PUB_B],
    });
  });

  test('blindKeys true on a bare single-key lock adds nothing: derivation already blinds it', () => {
    expect(lockToNutrootOptions({ mainKeys: [PUB_A], blindKeys: true })).toEqual({
      receiverKey: PUB_A,
    });
  });

  test('a blind-me list drops the key path key: derivation already blinds it', () => {
    expect(lockToNutrootOptions({ mainKeys: [PUB_A], blindKeys: [PUB_A] })).toEqual({
      receiverKey: PUB_A,
    });
    const leaf = { type: 'after' as const, n: 1, time: TIME, keys: [PUB_R] };
    expect(
      lockToNutrootOptions({ mainKeys: [PUB_A], leaves: [leaf], blindKeys: [PUB_A, PUB_R] }),
    ).toEqual({ receiverKey: PUB_A, leaves: [leaf], blindKeys: [PUB_R] });
    // The same key in a leaf stays on the list, so that occurrence is blinded too.
    const own = { type: 'after' as const, n: 1, time: TIME, keys: [PUB_A] };
    expect(lockToNutrootOptions({ mainKeys: [PUB_A], leaves: [own], blindKeys: [PUB_A] })).toEqual({
      receiverKey: PUB_A,
      leaves: [own],
      blindKeys: [PUB_A],
    });
  });

  test('sigAll is absorbed: every v3 input signs the whole transaction', () => {
    expect(lockToNutrootOptions({ mainKeys: [PUB_A], sigAll: true })).toEqual({
      receiverKey: PUB_A,
    });
  });

  test('refuses extra tags: v3 has no tag surface', () => {
    expect(() =>
      lockToNutrootOptions({ mainKeys: [PUB_A], additionalTags: [['memo', 'hi']] }),
    ).toThrow(/tags/i);
  });

  test('refuses anyone-after-locktime: a keyless spend path is malleable in flight', () => {
    expect(() => lockToNutrootOptions({ mainKeys: [PUB_A], locktime: TIME })).toThrow(/refund/i);
  });

  test('refuses a keyless hashlock: v3 leaves require at least one key', () => {
    expect(() => lockToNutrootOptions({ hashlock: HASH })).toThrow(/key/i);
  });

  test('refuses an empty lock', () => {
    expect(() => lockToNutrootOptions({})).toThrow(/key|leaf/i);
  });

  test('a commit leaf rides along beside the key path', () => {
    const commit = { type: 'commit' as const, hash: HASH };
    expect(lockToNutrootOptions({ mainKeys: [PUB_A], leaves: [commit] })).toEqual({
      receiverKey: PUB_A,
      leaves: [commit],
    });
  });

  test('refuses a lock made only of commit leaves: nobody could spend it', () => {
    expect(() => lockToNutrootOptions({ leaves: [{ type: 'commit', hash: HASH }] })).toThrow(
      /spend path/,
    );
  });

  test('scriptOnly: a single main key goes in a 1-of-1 leaf under NUMS, verbatim', () => {
    expect(lockToNutrootOptions({ mainKeys: [PUB_A], scriptOnly: true })).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [{ type: 'threshold', n: 1, keys: [PUB_A] }],
    });
  });

  test('scriptOnly is independent of blindKeys: the leaf key is blinded only when named', () => {
    const leaves = [{ type: 'threshold', n: 1, keys: [PUB_A] }];
    for (const blindKeys of [true, [PUB_A]]) {
      expect(lockToNutrootOptions({ mainKeys: [PUB_A], scriptOnly: true, blindKeys })).toEqual({
        receiverKey: NUTROOT_NUMS_KEY,
        leaves,
        blindKeys: [PUB_A],
      });
    }
  });

  test('scriptOnly keeps the refund leaf beside the main leaf', () => {
    expect(
      lockToNutrootOptions({
        mainKeys: [PUB_A],
        scriptOnly: true,
        locktime: TIME,
        refundKeys: [PUB_R],
      }),
    ).toEqual({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [
        { type: 'threshold', n: 1, keys: [PUB_A] },
        { type: 'after', n: 1, time: TIME + 1, keys: [PUB_R] },
      ],
    });
  });

  test.each<CashuLockOptions>([
    { mainKeys: [PUB_A, PUB_B], requiredMainSignatures: 2 },
    { hashlock: HASH, mainKeys: [PUB_A] },
    { leaves: [{ type: 'threshold', n: 1, keys: [PUB_B] }] },
  ])('scriptOnly changes nothing for a lock already under NUMS', (lock) => {
    expect(lockToNutrootOptions({ ...lock, scriptOnly: true })).toEqual(lockToNutrootOptions(lock));
  });

  test('a scriptOnly lock decodes as its leaf and encodes back the same', () => {
    const encoded = lockToNutrootOptions({ mainKeys: [PUB_A], scriptOnly: true });
    const decoded = nutrootToLockOptions(encoded);
    expect(decoded).toEqual({ leaves: [{ type: 'threshold', n: 1, keys: [PUB_A] }] });
    expect(lockToNutrootOptions(decoded)).toEqual(encoded);
  });

  test('refuses a threshold above the key count', () => {
    expect(() =>
      lockToNutrootOptions({ mainKeys: [PUB_A, PUB_B], requiredMainSignatures: 3 }),
    ).toThrow();
  });
});

describe('lockToP2PKOptions (v2 encoder)', () => {
  test('single main key: data slot only', () => {
    expect(lockToP2PKOptions({ mainKeys: [PUB_A] })).toEqual({ kind: 'P2PK', data: PUB_A });
  });

  test('scriptOnly has no effect: NUT-11 has no key path', () => {
    expect(lockToP2PKOptions({ mainKeys: [PUB_A], scriptOnly: true })).toEqual({
      kind: 'P2PK',
      data: PUB_A,
    });
  });

  test('n-of-m: first key in data, rest in pubkeys, threshold kept', () => {
    expect(
      lockToP2PKOptions({ mainKeys: [PUB_A, PUB_B, PUB_C], requiredMainSignatures: 2 }),
    ).toEqual({
      kind: 'P2PK',
      data: PUB_A,
      pubkeys: [PUB_B, PUB_C],
      requiredSignatures: 2,
    });
  });

  test('hashlock: hash in data, every key in pubkeys', () => {
    expect(lockToP2PKOptions({ hashlock: HASH, mainKeys: [PUB_A, PUB_B] })).toEqual({
      kind: 'HTLC',
      data: HASH,
      pubkeys: [PUB_A, PUB_B],
    });
  });

  test('keyless hashlock is valid NUT-14: preimage alone spends', () => {
    expect(lockToP2PKOptions({ hashlock: HASH })).toEqual({ kind: 'HTLC', data: HASH });
  });

  test('locktime and refund path map to tags, thresholds only when above 1', () => {
    expect(
      lockToP2PKOptions({
        mainKeys: [PUB_A],
        locktime: TIME,
        refundKeys: [PUB_R, PUB_B],
        requiredRefundSignatures: 2,
      }),
    ).toEqual({
      kind: 'P2PK',
      data: PUB_A,
      locktime: TIME,
      refundKeys: [PUB_R, PUB_B],
      requiredRefundSignatures: 2,
    });
  });

  test('anyone-after-locktime is valid NUT-11 and passes through', () => {
    expect(lockToP2PKOptions({ mainKeys: [PUB_A], locktime: TIME })).toEqual({
      kind: 'P2PK',
      data: PUB_A,
      locktime: TIME,
    });
  });

  test('extra tags, blindKeys true and sigAll pass through', () => {
    expect(
      lockToP2PKOptions({
        mainKeys: [PUB_A],
        additionalTags: [['memo', 'hi']],
        blindKeys: true,
        sigAll: true,
      }),
    ).toEqual({
      kind: 'P2PK',
      data: PUB_A,
      additionalTags: [['memo', 'hi']],
      blindKeys: true,
      sigFlag: 'SIG_ALL',
    });
  });

  test('refuses leaves: trees are richer than tags', () => {
    expect(() =>
      lockToP2PKOptions({
        mainKeys: [PUB_A],
        leaves: [{ type: 'after', n: 1, time: TIME, keys: [PUB_R] }],
      }),
    ).toThrow(/v3|leaf|leaves/i);
  });

  test('fields that do nothing do not stop a lock encoding', () => {
    // An empty blind-me list blinds nothing, and refund settings are inert without a locktime.
    expect(lockToP2PKOptions({ mainKeys: [PUB_A], blindKeys: [] })).toEqual({
      kind: 'P2PK',
      data: PUB_A,
    });
    expect(
      lockToP2PKOptions({ mainKeys: [PUB_A], refundKeys: [PUB_R], requiredRefundSignatures: 2 }),
    ).toEqual({ kind: 'P2PK', data: PUB_A });
  });

  test('refuses a partial blind-me list: NUT-11 blinds all keys or none', () => {
    expect(() => lockToP2PKOptions({ mainKeys: [PUB_A, PUB_B], blindKeys: [PUB_B] })).toThrow(
      /blind/i,
    );
  });

  test('refuses an empty lock', () => {
    expect(() => lockToP2PKOptions({})).toThrow(/key/i);
  });
});

describe('p2pkToLockOptions (wire decoder)', () => {
  test('decodes the NUT-11 layout back to semantics', () => {
    expect(
      p2pkToLockOptions({
        kind: 'P2PK',
        data: PUB_A,
        pubkeys: [PUB_B],
        requiredSignatures: 2,
        locktime: TIME,
        refundKeys: [PUB_R],
        sigFlag: 'SIG_ALL',
      }),
    ).toEqual({
      mainKeys: [PUB_A, PUB_B],
      requiredMainSignatures: 2,
      locktime: TIME,
      refundKeys: [PUB_R],
      sigAll: true,
    });
  });

  test('decodes an HTLC: hash out of the data slot', () => {
    expect(p2pkToLockOptions({ kind: 'HTLC', data: HASH, pubkeys: [PUB_A] })).toEqual({
      hashlock: HASH,
      mainKeys: [PUB_A],
    });
  });

  test('round-trips through the v2 encoder', () => {
    const lock: CashuLockOptions = {
      mainKeys: [PUB_A, PUB_B],
      requiredMainSignatures: 2,
      locktime: TIME,
      refundKeys: [PUB_R],
      blindKeys: true,
    };
    expect(p2pkToLockOptions(lockToP2PKOptions(lock))).toEqual(lock);
  });

  test('rejects malformed input at the converter, not at encode time', () => {
    expect(() => p2pkToLockOptions({ kind: 'P2PK', data: 'not-a-key' })).toThrow(/pubkey/i);
    expect(() => p2pkToLockOptions({ kind: 'HTLC', data: 'not-a-hash' })).toThrow(/hashlock/i);
    expect(() => p2pkToLockOptions({ kind: 'P2PK', data: PUB_A, requiredSignatures: 5 })).toThrow(
      /exceeds/,
    );
  });
});

describe('nutrootToLockOptions (readable conditions)', () => {
  test('a receiver-keyed lock reads back faithfully, leaves and all', () => {
    const encoded = lockToNutrootOptions({
      mainKeys: [PUB_A],
      locktime: TIME,
      refundKeys: [PUB_R],
    });
    expect(nutrootToLockOptions(encoded)).toEqual({
      mainKeys: [PUB_A],
      leaves: [{ type: 'after', n: 1, time: TIME + 1, keys: [PUB_R] }],
    });
  });

  test('a NUMS lock reads back with no main keys', () => {
    const encoded = lockToNutrootOptions({ mainKeys: [PUB_A, PUB_B], blindKeys: [PUB_B] });
    expect(nutrootToLockOptions(encoded)).toEqual({
      leaves: [{ type: 'threshold', n: 1, keys: [PUB_A, PUB_B] }],
      blindKeys: [PUB_B],
    });
  });

  test('reads serialized leaf TLVs, the wire form a proof discloses', () => {
    const tree = [
      bytesToHex(serializeNutrootLeaf({ type: 'after', n: 1, time: TIME, keys: [PUB_R] })),
    ];
    expect(nutrootToLockOptions({ receiverKey: PUB_A, leaves: tree })).toEqual({
      mainKeys: [PUB_A],
      leaves: [{ type: 'after', n: 1, time: TIME, keys: [PUB_R] }],
    });
  });

  test('rejects malformed input at the converter, not at encode time', () => {
    expect(() => nutrootToLockOptions({ receiverKey: 'not-a-key' })).toThrow(/pubkey/i);
    expect(() => nutrootToLockOptions({ receiverKey: PUB_A, blindKeys: ['junk'] })).toThrow(
      /pubkey/i,
    );
    // A parsed-form leaf is validated like addLeaf; a threshold above its key count cannot spend.
    expect(() =>
      nutrootToLockOptions({
        receiverKey: PUB_A,
        leaves: [{ type: 'threshold', n: 2, keys: [PUB_B] }],
      }),
    ).toThrow(/exceeds/);
  });
});

describe('Wallet.createOutputData lock chokepoint', () => {
  const mintUrl = 'http://localhost:3338';
  // Pre-v3 locks are refused unless the mint advertises the NUT that enforces them.
  const walletFor = (
    nuts: Record<string, { supported: boolean; leaves?: string[] }>,
    logger?: Logger,
  ) => {
    const w = new Wallet(mintUrl, { unit: 'sat', logger });
    w.loadMintFromCache(
      {
        name: 'lock mint',
        pubkey: PUB_B,
        version: 'test/1',
        contact: [],
        nuts: {
          '4': { methods: [], disabled: false },
          '5': { methods: [], disabled: false },
          ...nuts,
        },
      },
      { mintUrl, savedAt: Date.now(), keysets: [] },
    );
    return w;
  };
  // Leaf types are optional (NUT-10), so the v3 locks below need the mint to list them.
  let wallet = walletFor({
    '10': { supported: true, leaves: ['0001', '0002', '0003', '0004'] },
    '11': { supported: true },
    '14': { supported: true },
  });
  const V3_KEYSET = { id: `02${'ab'.repeat(32)}`, keys: { '1': 'x', '2': 'x' } };
  const LEGACY_KEYSET = { id: `00${'cd'.repeat(16)}`, keys: { '1': 'x', '2': 'x' } };
  const create = (keyset: { id: string; keys: Record<string, string> }, ot: OutputType) =>
    (
      wallet as unknown as {
        createOutputData(a: Amount, k: typeof keyset, ot: OutputType): OutputData[];
      }
    ).createOutputData(Amount.from(3), keyset, ot);

  test('a lock on a v3 keyset emits nutroot outputs', () => {
    const outputs = create(V3_KEYSET, { type: 'lock', options: { mainKeys: [PUB_A] } });
    expect(outputs).toHaveLength(2);
    for (const out of outputs) {
      // A v3 point secret with receiver-keyed spend info, not a NUT-11 JSON secret.
      expect(new TextDecoder().decode(out.secret)).toMatch(/^0[23][0-9a-f]{64}$/);
      expect(out.spendInfo?.E).toBeDefined();
    }
  });

  test('lock conditions arrive as the tree', () => {
    const [out] = create(V3_KEYSET, {
      type: 'lock',
      options: { mainKeys: [PUB_A], locktime: TIME, refundKeys: [PUB_R] },
    });
    const tree = out.spendInfo?.tree;
    expect(tree).toHaveLength(1);
    expect(parseNutrootLeaf(hexToBytes(tree![0]))).toEqual({
      type: 'after',
      n: 1,
      time: TIME + 1,
      keys: [PUB_R],
    });
  });

  test('the same lock on a legacy keyset emits NUT-11 secrets', () => {
    const outputs = create(LEGACY_KEYSET, { type: 'lock', options: { mainKeys: [PUB_A] } });
    for (const out of outputs) {
      const secret = JSON.parse(new TextDecoder().decode(out.secret));
      expect(secret[0]).toBe('P2PK');
      expect(secret[1].data).toBe(PUB_A);
    }
  });

  test('an inexpressible lock refuses at the chokepoint instead of reaching the mint', () => {
    expect(() =>
      create(V3_KEYSET, {
        type: 'lock',
        options: { mainKeys: [PUB_A], additionalTags: [['memo', 'hi']] },
      }),
    ).toThrow(/tags/i);
    expect(() =>
      create(LEGACY_KEYSET, {
        type: 'lock',
        options: { mainKeys: [PUB_A], leaves: [{ type: 'threshold', n: 1, keys: [PUB_B] }] },
      }),
    ).toThrow(/v3/i);
  });

  test('a pre-v3 lock refuses when the mint does not enforce it', () => {
    const lock: OutputType = { type: 'lock', options: { mainKeys: [PUB_A] } };
    const htlc: OutputType = { type: 'lock', options: { mainKeys: [PUB_A], hashlock: HASH } };
    wallet = walletFor({ '10': { supported: true } });
    expect(() => create(LEGACY_KEYSET, lock)).toThrow(/NUT-11/);
    wallet = walletFor({ '11': { supported: true } });
    expect(() => create(LEGACY_KEYSET, lock)).not.toThrow();
    expect(() => create(LEGACY_KEYSET, htlc)).toThrow(/NUT-14/);
  });

  test('a locktime that is not in the future warns but still encodes', () => {
    const warn = vi.fn();
    wallet = walletFor({ '11': { supported: true } }, { ...NULL_LOGGER, warn });
    const lock = (locktime: number): OutputType => ({
      type: 'lock',
      options: { mainKeys: [PUB_A], locktime },
    });
    const [out] = create(LEGACY_KEYSET, lock(0));
    expect(JSON.parse(new TextDecoder().decode(out.secret))[1].tags).toContainEqual([
      'locktime',
      '0',
    ]);
    expect(warn).toHaveBeenCalledWith('Lock locktime is not in the future', { locktime: 0 });
    warn.mockClear();
    create(LEGACY_KEYSET, lock(Math.floor(Date.now() / 1000) + 3600));
    expect(warn).not.toHaveBeenCalled();
  });

  test('a script-only v3 lock needs its leaf type listed, not a NUT-14 flag', () => {
    const hashlock = { type: 'lock' as const, options: { mainKeys: [PUB_A], hashlock: HASH } };
    // NUT-10: leaf types are optional, so a mint that lists none takes key-path spends only.
    wallet = walletFor({});
    expect(() => create(V3_KEYSET, hashlock)).toThrow(/does not list the hashlock leaf type/);
    wallet = walletFor({ '10': { supported: true, leaves: ['0003'] } });
    expect(() => create(V3_KEYSET, hashlock)).not.toThrow();
  });
});

describe('wallet.validateLock', () => {
  const mintUrl = 'http://localhost:3338';
  const blsKeys = { '1': bls12_381.G2.Point.BASE.multiply(5n).toHex(true) };
  const V3 = deriveKeysetId(blsKeys, { versionByte: 2, unit: 'sat', input_fee_ppk: 0 });
  const legacyKeys = { '1': PUB_C };
  const LEGACY = deriveKeysetId(legacyKeys, { versionByte: 0 });
  const retiredKeys = { '1': bls12_381.G2.Point.BASE.multiply(7n).toHex(true) };
  const RETIRED = deriveKeysetId(retiredKeys, { versionByte: 2, unit: 'sat', input_fee_ppk: 0 });
  const walletFor = (nuts: Record<string, { supported: boolean; leaves?: string[] }>) => {
    const w = new Wallet(mintUrl, { unit: 'sat', keysetId: V3 });
    w.loadMintFromCache(
      {
        name: 'lock mint',
        pubkey: PUB_B,
        version: 'test/1',
        contact: [],
        nuts: {
          '4': { methods: [], disabled: false },
          '5': { methods: [], disabled: false },
          ...nuts,
        },
      },
      {
        mintUrl,
        savedAt: Date.now(),
        keysets: [
          { id: V3, unit: 'sat', active: true, input_fee_ppk: 0, keys: blsKeys },
          { id: LEGACY, unit: 'sat', active: true, input_fee_ppk: 0, keys: legacyKeys },
          { id: RETIRED, unit: 'sat', active: false, input_fee_ppk: 0, keys: retiredKeys },
        ],
      },
    );
    return w;
  };
  const ALL = {
    '10': { supported: true, leaves: ['0001', '0002', '0003', '0004'] },
    '11': { supported: true },
    '14': { supported: true },
  };
  // What validateLock throws, as a list so a pass reads as empty.
  const messages = (w: Wallet, lock: CashuLockOptions | LockBuilder, id?: string): string[] => {
    try {
      w.validateLock(lock, id);
      return [];
    } catch (e) {
      expect(e).toBeInstanceOf(CTSError);
      return [(e as Error).message];
    }
  };
  /**
   * The error a real build of the lock on that keyset throws, if any: the builder's `toOptions`,
   * the output keyset policy, then the output build.
   */
  const buildError = (w: Wallet, lock: CashuLockOptions | LockBuilder, id: string) => {
    const build = w as unknown as {
      getOutputKeyset(id: string): unknown;
      createOutputData(a: Amount, k: unknown, ot: OutputType): OutputData[];
    };
    try {
      const options = lock instanceof LockBuilder ? lock.toOptions() : lock;
      build.createOutputData(Amount.from(1), build.getOutputKeyset(id), { type: 'lock', options });
      return undefined;
    } catch (e) {
      return (e as Error).message;
    }
  };

  test('throws the first mint refusal, and nothing once the mint lists the lock', () => {
    const htlc = new LockBuilder().addMainPubkey(PUB_A).addHashlock(HASH);
    const refundable = { mainKeys: [PUB_A, PUB_B], locktime: TIME, refundKeys: [PUB_R] };
    const bare = walletFor({});
    expect(messages(bare, htlc)).toEqual([expect.stringMatching(/hashlock leaf type/)]);
    expect(messages(bare, refundable, V3)).toEqual([expect.stringMatching(/threshold leaf type/)]);
    expect(messages(bare, { mainKeys: [PUB_A] })).toEqual([]);
    expect(messages(walletFor({ '10': { supported: true } }), htlc, LEGACY)).toEqual([
      expect.stringMatching(/NUT-11/),
    ]);
    expect(messages(walletFor({ '11': { supported: true } }), htlc, LEGACY)).toEqual([
      expect.stringMatching(/NUT-14/),
    ]);
    const full = walletFor(ALL);
    expect(messages(full, htlc)).toEqual([]);
    expect(messages(full, refundable)).toEqual([]);
    expect(messages(full, htlc, LEGACY)).toEqual([]);
  });

  test('agrees with a real build: same first error, on every keyset and mint', () => {
    const leaf = { type: 'after' as const, n: 1, time: TIME, keys: [PUB_R] };
    const uncompressed = bytesToHex(secp256k1.Point.fromHex(PUB_A).toBytes(false));
    const flipped = (PUB_B.startsWith('02') ? '03' : '02') + PUB_B.slice(2);
    const bareString = {
      mainKeys: [PUB_A, PUB_B],
      blindKeys: PUB_B,
    } as unknown as CashuLockOptions;
    // Each lock with the refusal expected on a v3 keyset whose mint lists every leaf type.
    const cases: Array<[CashuLockOptions | LockBuilder, RegExp | undefined]> = [
      [{ mainKeys: [PUB_A] }, undefined],
      [{ mainKeys: [PUB_A, PUB_B], blindKeys: [PUB_B] }, undefined],
      [{ mainKeys: [PUB_A], leaves: [leaf], blindKeys: [PUB_A, PUB_R] }, undefined],
      [{ mainKeys: [PUB_A], blindKeys: [PUB_A] }, undefined],
      [new LockBuilder().addMainPubkey([PUB_A, PUB_B]).blindKeys(PUB_B), undefined],
      [{ mainKeys: [PUB_A], locktime: TIME }, /anyone-after/i],
      // A blind-me key must be one a leaf holds, matched as written.
      [{ mainKeys: [PUB_A, PUB_B], blindKeys: [PUB_C] }, /Blind-me key is not in/],
      [{ mainKeys: [PUB_A, PUB_B], blindKeys: [flipped] }, /Blind-me key is not in/],
      [{ mainKeys: [PUB_A], leaves: [leaf], blindKeys: [PUB_C] }, /Blind-me key is not in/],
      [{ mainKeys: [PUB_A], blindKeys: [PUB_C] }, /Blind-me key is not in/],
      [new LockBuilder().addMainPubkey([PUB_A, PUB_B]).blindKeys(PUB_C), /Blind-me key is not in/],
      [bareString, /blindKeys must be true or an array/],
      // The key path key must be a compressed key, and somebody must be able to spend.
      [{ mainKeys: ['not-a-public-key'] }, /Invalid pubkey/],
      [{ mainKeys: [uncompressed] }, /Invalid pubkey/],
      [{ mainKeys: [NUTROOT_NUMS_KEY] }, /needs a spendable leaf/],
      [{ mainKeys: [NUTROOT_NUMS_KEY], leaves: [leaf] }, undefined],
      [{ mainKeys: [NUTROOT_NUMS_KEY], scriptOnly: true }, undefined],
      [{ mainKeys: ['not-a-public-key', PUB_B] }, /hex string/],
      [new LockBuilder().addMainPubkey(PUB_A).addRefundPubkey(PUB_R), /refund keys require/],
    ];
    const full = walletFor(ALL);
    for (const [lock, refusal] of cases) {
      const [issue] = messages(full, lock, V3);
      if (refusal) expect(issue).toMatch(refusal);
      else expect(issue).toBeUndefined();
    }
    // The first issue is the build's own error, whatever the mint lists and whichever keyset.
    const mints = [full, walletFor({}), walletFor({ '11': { supported: true } })];
    let refused = 0;
    for (const w of mints) {
      for (const id of [V3, LEGACY, RETIRED]) {
        for (const [lock] of cases) {
          const [issue] = messages(w, lock, id);
          expect(issue, `${JSON.stringify(lock)} on ${id}`).toBe(buildError(w, lock, id));
          if (issue !== undefined) refused++;
        }
      }
    }
    expect(refused).toBeGreaterThan(cases.length * 5);
  });

  test('reports a keyset the wallet cannot make outputs on', () => {
    const w = walletFor(ALL);
    expect(messages(w, { mainKeys: [PUB_A] }, RETIRED)).toEqual([
      expect.stringMatching(/Inactive keyset/),
    ]);
    expect(messages(w, { mainKeys: [PUB_A] }, `02${'ee'.repeat(32)}`)).toEqual([
      expect.stringMatching(/not found/),
    ]);
    // Pre-v3: the mint's refusal comes before the encoder's, as in a build.
    const leafLock = {
      mainKeys: [PUB_A],
      leaves: [{ type: 'after' as const, n: 1, time: TIME, keys: [PUB_R] }],
    };
    expect(messages(walletFor({}), leafLock, LEGACY)[0]).toMatch(/NUT-11/);
    expect(messages(w, leafLock, LEGACY)).toEqual([expect.stringMatching(/need a v3 keyset/)]);
  });

  test('refuses an option key it does not know, on either family', () => {
    const lock = { mainKeys: [PUB_A, PUB_B], requiredSignatures: 2 } as CashuLockOptions;
    const w = walletFor(ALL);
    expect(messages(w, lock)).toEqual(['Unknown lock option: requiredSignatures']);
    expect(messages(w, lock, LEGACY)).toEqual(['Unknown lock option: requiredSignatures']);
  });

  test('takes a builder from another copy of the package by its toOptions', () => {
    const builder = new LockBuilder().addMainPubkey([PUB_A, PUB_B]).requireMainSignatures(2);
    // Same fields, another class: what a second installed copy hands over.
    const foreign = Object.assign(Object.create({ toOptions: () => builder.toOptions() }), builder);
    expect(foreign).not.toBeInstanceOf(LockBuilder);
    const w = walletFor(ALL);
    expect(() => w.validateLock(foreign as LockBuilder)).not.toThrow();
    const sendOT = w.ops.send(1, []).asLocked(foreign as LockBuilder) as unknown as {
      sendOT: OutputType;
    };
    expect(sendOT.sendOT).toMatchObject({
      type: 'lock',
      options: { mainKeys: [PUB_A, PUB_B], requiredMainSignatures: 2 },
    });
  });

  test('ops builders refuse an unknown option key when the lock is set', () => {
    const lock = { mainKeys: [PUB_A], sigFlag: 'SIG_ALL' } as CashuLockOptions;
    const w = walletFor(ALL);
    expect(() => w.ops.send(1, []).asLocked(lock)).toThrow('Unknown lock option: sigFlag');
    expect(() => w.ops.send(1, []).keepAsLocked(lock)).toThrow('Unknown lock option: sigFlag');
  });
});

describe('LockBuilder', () => {
  test('emits semantic CashuLockOptions', () => {
    const options = new LockBuilder()
      .addMainPubkey([PUB_A, PUB_B])
      .requireMainSignatures(2)
      .lockUntil(TIME)
      .addRefundPubkey(PUB_R)
      .toOptions();
    expect(options).toEqual({
      mainKeys: [PUB_A, PUB_B],
      requiredMainSignatures: 2,
      locktime: TIME,
      refundKeys: [PUB_R],
    });
  });

  test('addCommitment binds the lock to outside data', () => {
    const lock = new LockBuilder().addMainPubkey(PUB_A).addCommitment(HASH.toUpperCase());
    expect(lock.toOptions().leaves).toEqual([{ type: 'commit', hash: HASH }]);
    expect(() => new LockBuilder().addCommitment('abcd')).toThrow(/64-character hex/);
  });

  test('addLeaf makes trees NUT-11 cannot express', () => {
    const options = new LockBuilder()
      .addMainPubkey(PUB_A)
      .addLeaf({ type: 'after', n: 1, time: TIME, keys: [PUB_R] })
      .addLeaf({ type: 'after', n: 2, time: TIME + 100, keys: [PUB_B, PUB_C] })
      .toOptions();
    expect(options.leaves).toHaveLength(2);
    expect(() => lockToP2PKOptions(options)).toThrow(/v3/i);
    expect(lockToNutrootOptions(options).leaves).toHaveLength(2);
  });

  test('round-trips through fromOptions', () => {
    const options = new LockBuilder()
      .addHashlock(HASH)
      .addMainPubkey(PUB_A)
      .blindKeys()
      .toOptions();
    expect(LockBuilder.fromOptions(options).toOptions()).toEqual(options);
  });

  test('fromOptions takes key lists as arrays only', () => {
    const scalar = (field: 'mainKeys' | 'refundKeys' | 'blindKeys') =>
      ({ mainKeys: [PUB_A], [field]: PUB_A, locktime: 4102444800 }) as unknown as CashuLockOptions;
    for (const field of ['mainKeys', 'refundKeys', 'blindKeys'] as const) {
      expect(() => LockBuilder.fromOptions(scalar(field))).toThrow(
        new RegExp(`${field} must be an array`),
      );
    }
    const options = { mainKeys: [PUB_A], refundKeys: [PUB_B], locktime: 4102444800 };
    expect(LockBuilder.fromOptions(options).toOptions()).toEqual(options);
    // blindKeys doubles as a flag: a boolean and a key list are both accepted.
    expect(LockBuilder.fromOptions({ ...options, blindKeys: true }).toOptions().blindKeys).toBe(
      true,
    );
    expect(
      LockBuilder.fromOptions({ ...options, blindKeys: [PUB_A] }).toOptions().blindKeys,
    ).toEqual([PUB_A]);
  });

  test('P2PKBuilder is gone: the v5 break is clean', async () => {
    const api = (await import('../../src')) as Record<string, unknown>;
    expect(api.P2PKBuilder).toBeUndefined();
  });
});

describe('lockToP2PKOptions thresholds', () => {
  test('an explicit zero threshold is kept for validation, not dropped to the default', () => {
    expect(lockToP2PKOptions({ mainKeys: [PUB_A], requiredMainSignatures: 0 })).toMatchObject({
      requiredSignatures: 0,
    });
  });
});

describe('lock option keys', () => {
  const misnamed = {
    mainKeys: [PUB_A, PUB_B],
    requiredSignatures: 2,
  } as CashuLockOptions;

  test('both encoders and fromOptions refuse a key CashuLockOptions does not define', () => {
    for (const read of [lockToNutrootOptions, lockToP2PKOptions, LockBuilder.fromOptions]) {
      expect(() => read(misnamed)).toThrow(new CTSError('Unknown lock option: requiredSignatures'));
    }
  });

  test('an unknown key is refused even when undefined', () => {
    const lock = { mainKeys: [PUB_A], sigFlag: undefined } as CashuLockOptions;
    expect(() => lockToP2PKOptions(lock)).toThrow('Unknown lock option: sigFlag');
  });

  test('refuses lock options that are not an object', () => {
    for (const bad of [null, undefined, 'lock', [PUB_A]]) {
      expect(() => lockToNutrootOptions(bad as unknown as CashuLockOptions)).toThrow(
        'Lock options must be an object',
      );
    }
  });

  test('every defined key passes', () => {
    const full: CashuLockOptions = {
      mainKeys: [PUB_A, PUB_B],
      requiredMainSignatures: 2,
      hashlock: HASH,
      locktime: TIME,
      refundKeys: [PUB_R],
      requiredRefundSignatures: 1,
      leaves: [],
      blindKeys: false,
      additionalTags: [],
      sigAll: true,
      scriptOnly: false,
    };
    expect(() => lockToNutrootOptions(full)).not.toThrow();
    expect(() => lockToP2PKOptions(full)).not.toThrow();
  });
});
