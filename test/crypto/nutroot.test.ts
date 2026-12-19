import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { numberToBytesBE } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes, bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, test, expect } from 'vitest';

import { nutrootScriptDigest as rootScriptDigest, schnorrVerifyDigest } from '../../src';
import { taggedHash } from '../../src/crypto/core';
import { deriveP2BKBlindedPubkeyAtSlot } from '../../src/crypto/NUT28';
import {
  buildScriptPathWitness,
  buildNutrootSecret,
  countLeafSigners,
  deriveReceiverKeyedNutrootSecret,
  enumerateLeafKeySlots,
  keyTrialCache,
  recoverLeafKeySecretKeys,
  recoverReceiverKeyedSecretKey,
  slotKeysByBlindedPubkey,
  type NutrootLeaf,
  NUTROOT_NUMS_KEY,
  NUTROOT_MAX_LEAF_BYTES,
  NUTROOT_MAX_LEAF_TIME,
  NUTROOT_MAX_TREE_DEPTH,
  verifyNutrootSpendInfo,
  verifyNutrootRequestTree,
  tlvRecord,
  readTlvRecords,
  minimalBE,
  readMinimalBE,
  readDisclosedTree,
  serializeNutrootLeaf,
  serializeNutrootLeafHex,
  numsOffsetKey,
  parseNutrootLeaf,
  selectLeafSignatures,
  parseNutrootLeafHex,
  nutrootLeafHash,
  nutrootBranchHash,
  nutrootMerkleRoot,
  nutrootMerklePath,
  nutrootScriptDigest,
  nutrootRootFromPath,
  nutrootTweak,
  nutrootTweakPubkey,
  nutrootTweakSeckey,
  verifyNutrootCommitment,
  NUTROOT_LEAF_TAG,
  NUTROOT_BRANCH_TAG,
  NUTROOT_TWEAK_TAG,
  NUTROOT_SCRIPT_TAG,
  type NutrootConditionLeaf,
  selectRequiredLeafSignatures,
} from '../../src/crypto/nutroot';
import { verifyTransactionInputWitness } from '../../src/crypto/transcript';
import { compareBytes } from '../../src/utils/bytes';
import { NUTROOT_MAX_SLOTS } from '../../src/utils/limits';
import vectors from '../vectors/nutroot-v3.json';

const vRefund = vectors.receiver_keyed_refund;
const vCommit = vectors.commit_leaf;

// The scalar an x-only (nostr) import may hold: n - d, whose pubkey is the negated point.
const negate = (priv: string) =>
  bytesToHex(numberToBytesBE(secp256k1.Point.Fn.ORDER - BigInt('0x' + priv), 32));

describe('tagged hashes', () => {
  test('match the @noble/curves oracle for the Cashu tags', () => {
    const msg = utf8ToBytes('cross-check message');
    for (const tag of [
      NUTROOT_LEAF_TAG,
      NUTROOT_BRANCH_TAG,
      NUTROOT_TWEAK_TAG,
      NUTROOT_SCRIPT_TAG,
    ]) {
      expect(bytesToHex(taggedHash(tag, msg))).toBe(bytesToHex(schnorr.utils.taggedHash(tag, msg)));
    }
  });

  test('vector tags are the module tags', () => {
    expect(vectors.tags.leaf).toBe(NUTROOT_LEAF_TAG);
    expect(vectors.tags.branch).toBe(NUTROOT_BRANCH_TAG);
    expect(vectors.tags.tweak).toBe(NUTROOT_TWEAK_TAG);
    expect(vectors.tags.script).toBe(NUTROOT_SCRIPT_TAG);
  });
});

describe('TLV primitives', () => {
  test('record roundtrip and canonical stream rules', () => {
    const stream = new Uint8Array([
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x04, hexToBytes(vRefund.carol_pub)),
    ]);
    const records = readTlvRecords(stream, true);
    expect(records).toHaveLength(2);
    expect(records[0].type).toBe(0x02);
    expect(bytesToHex(records[1].value)).toBe(vRefund.carol_pub);
  });

  test('rejects descending and duplicate types in unique streams', () => {
    const descending = new Uint8Array([
      ...tlvRecord(0x04, new Uint8Array([1])),
      ...tlvRecord(0x02, new Uint8Array([1])),
    ]);
    expect(() => readTlvRecords(descending, true)).toThrow(/ascend/);
    const duplicate = new Uint8Array([
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x02, new Uint8Array([1])),
    ]);
    expect(() => readTlvRecords(duplicate, true)).toThrow(/ascend/);
  });

  test('rejects truncated records', () => {
    const rec = tlvRecord(0x02, new Uint8Array([1, 2, 3]));
    expect(() => readTlvRecords(rec.subarray(0, 2))).toThrow(/Truncated/);
    expect(() => readTlvRecords(rec.subarray(0, 5))).toThrow(/Truncated/);
  });

  test('minimal big-endian integers', () => {
    expect(minimalBE(0n)).toHaveLength(0);
    expect(bytesToHex(minimalBE(BigInt(vRefund.refund_time)))).toBe('68a3be80');
    expect(readMinimalBE(hexToBytes('68a3be80'))).toBe(BigInt(vRefund.refund_time));
    expect(() => readMinimalBE(new Uint8Array([0, 1]))).toThrow(/minimal/);
  });
});

describe('leaf serialization (vectors 6.1)', () => {
  test('after leaf serializes to the vector bytes', () => {
    const leaf = serializeNutrootLeaf({
      type: 'after',
      n: 1,
      keys: [vRefund.alice_refund_pub],
      time: vRefund.refund_time,
    });
    expect(bytesToHex(leaf)).toBe(vRefund.leaf_after);
  });

  test('after leaf parses back', () => {
    const parsed = parseNutrootLeaf(hexToBytes(vRefund.leaf_after));
    expect(parsed).toEqual({
      type: 'after',
      n: 1,
      keys: [vRefund.alice_refund_pub],
      time: vRefund.refund_time,
    });
  });

  test('leaf hash matches the vector root (single leaf tree)', () => {
    expect(bytesToHex(nutrootLeafHash(hexToBytes(vRefund.leaf_after)))).toBe(vRefund.merkle_root);
  });

  test('hex wrappers round-trip the wire form', () => {
    const leaf = parseNutrootLeafHex(vRefund.leaf_after);
    expect(leaf).toEqual({
      type: 'after',
      n: 1,
      keys: [vRefund.alice_refund_pub],
      time: vRefund.refund_time,
    });
    expect(serializeNutrootLeafHex(leaf)).toBe(vRefund.leaf_after);
  });
});

describe('commit leaf (vectors)', () => {
  const v = vectors.commit_leaf;

  test('serializes, parses and hashes to the vector', () => {
    expect(serializeNutrootLeafHex({ type: 'commit', hash: v.hash })).toBe(v.leaf_commit);
    expect(parseNutrootLeafHex(v.leaf_commit)).toEqual({ type: 'commit', hash: v.hash });
    expect(bytesToHex(nutrootLeafHash(hexToBytes(v.leaf_commit)))).toBe(v.leaf_hash_commit);
  });

  test('the tree reconstructs the secret and the commit leaf is one sibling hash', () => {
    const tree = [v.leaf_threshold, v.leaf_commit];
    const built = buildNutrootSecret(NUTROOT_NUMS_KEY, tree.map(parseNutrootLeafHex), {
      numsOffset: v.u,
    });
    expect(built.secret).toBe(v.secret);
    expect(built.spendInfo.K).toBe(v.K);
    expect(() => verifyNutrootSpendInfo(v.secret, { K: v.K, u: v.u, tree })).not.toThrow();
    const hashes = tree.map((leaf) => nutrootLeafHash(hexToBytes(leaf)));
    expect(bytesToHex(nutrootMerkleRoot(hashes))).toBe(v.merkle_root);
    expect(nutrootMerklePath(hashes, 0).map(bytesToHex)).toEqual([v.leaf_hash_commit]);
  });

  test('is never a spend path', () => {
    const tree = [v.leaf_threshold, v.leaf_commit];
    expect(() => buildScriptPathWitness(tree, 1, v.K, [])).toThrow(/not a spend path/);
    expect(() =>
      selectRequiredLeafSignatures({ type: 'commit', hash: v.hash }, new Uint8Array(32), []),
    ).toThrow(/not a spend path/);
    expect(enumerateLeafKeySlots(tree.map(parseNutrootLeafHex))).toHaveLength(1);
  });

  test('is inert wherever keys are walked', () => {
    const commit: NutrootLeaf = { type: 'commit', hash: v.hash };
    expect(countLeafSigners(commit, new Uint8Array(32), ['00'.repeat(64)])).toBe(0);
    // Blinding walks past it: the commit leaf travels verbatim and occupies no slot.
    const eBytes = hexToBytes(vRefund.ephemeral_priv);
    const carolPub = vRefund.carol_pub;
    const bobPriv = '0000000000000000000000000000000000000000000000000000000000000007';
    const bobPub = bytesToHex(secp256k1.getPublicKey(hexToBytes(bobPriv), true));
    const leaves: NutrootLeaf[] = [commit, { type: 'threshold', n: 1, keys: [bobPub] }];
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      eBytes,
    );
    expect(out.spendInfo.tree![0]).toBe(v.leaf_commit);
    expect(
      recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [bobPriv]).map((h) => h.slot),
    ).toEqual([1]);
    // A payee's request naming a commit leaf is matched on the digest.
    const option = { receiverKey: carolPub, leaves, blindKeys: [bobPub] };
    const si = { E: out.spendInfo.E, K: out.spendInfo.K, tree: out.spendInfo.tree };
    expect(() => verifyNutrootRequestTree(option, si)).not.toThrow();
    const other = deriveReceiverKeyedNutrootSecret(
      {
        receiverKey: carolPub,
        leaves: [{ type: 'commit', hash: 'ee'.repeat(32) }, leaves[1]],
        blindKeys: [bobPub],
      },
      eBytes,
    );
    expect(() =>
      verifyNutrootRequestTree(option, {
        E: other.spendInfo.E,
        K: other.spendInfo.K,
        tree: other.spendInfo.tree,
      }),
    ).toThrow();
  });

  test('carries exactly the hash', () => {
    expect(() => parseNutrootLeafHex('0004')).toThrow(/exactly a 32-byte hash/);
    expect(() => parseNutrootLeafHex('0004' + '0a000101')).toThrow(/exactly/);
    expect(() => parseNutrootLeafHex('0004' + '08001f' + 'aa'.repeat(31))).toThrow(/exactly/);
    expect(() => parseNutrootLeafHex(v.leaf_commit + '0a000101')).toThrow(/exactly/);
    expect(() => parseNutrootLeafHex('0004' + '02000101' + v.leaf_commit.slice(4))).toThrow(
      /exactly/,
    );
    expect(() => serializeNutrootLeaf({ type: 'commit', hash: 'ab' })).toThrow(/32-byte hash/);
  });
});

describe('leaf parsing fails closed', () => {
  test('an unallocated leaf type fails closed', () => {
    expect(() => parseNutrootLeaf(hexToBytes(vectors.leaf_forms.leaf_unknown_type))).toThrow(
      /type/,
    );
  });

  test('unknown leaf version', () => {
    const bytes = hexToBytes(vRefund.leaf_after);
    const bad = new Uint8Array(bytes);
    bad[0] = 0x01;
    expect(() => parseNutrootLeaf(bad)).toThrow(/version/);
  });

  test('unknown leaf type', () => {
    const bytes = hexToBytes(vRefund.leaf_after);
    const bad = new Uint8Array(bytes);
    bad[1] = 0x7f;
    expect(() => parseNutrootLeaf(bad)).toThrow(/type/);
  });

  test.each([0x0a, 0x0c])('unknown even field rejects (type %i)', (type) => {
    const body = new Uint8Array([
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x04, hexToBytes(vRefund.carol_pub)),
      ...tlvRecord(type, new Uint8Array([1])),
    ]);
    const leaf = new Uint8Array([0x00, 0x01, ...body]);
    expect(() => parseNutrootLeaf(leaf)).toThrow(/field/);
  });

  test('unknown odd field rejects: odd types are reserved, not ignorable', () => {
    // The NUT-10 rejection vector (shared JSON): threshold_1of1_key3 with field 0x09 appended.
    const leaf = new Uint8Array([
      ...hexToBytes(vectors.leaf_forms.threshold_1of1),
      ...tlvRecord(0x09, hexToBytes('deadbeef')),
    ]);
    expect(bytesToHex(leaf)).toBe(vectors.leaf_forms.leaf_unknown_field);
    expect(() => parseNutrootLeaf(leaf)).toThrow(/field/);
  });

  test('the byte cap applies to the body, excluding the version byte', () => {
    const fields = new Uint8Array([
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x04, hexToBytes(vRefund.carol_pub)),
    ]);
    const atLimit = new Uint8Array([
      0x00,
      0x01,
      ...fields,
      ...tlvRecord(0x0d, new Uint8Array(NUTROOT_MAX_LEAF_BYTES - 1 - fields.length - 3)),
    ]);
    expect(atLimit).toHaveLength(NUTROOT_MAX_LEAF_BYTES + 1);
    // At the cap the length check passes and parsing reaches the padding field, which rejects as
    // unknown; one byte more and the length check itself fires first.
    expect(() => parseNutrootLeaf(atLimit)).toThrow(/Unknown leaf field/);

    const overLimit = new Uint8Array([
      0x00,
      0x01,
      ...fields,
      ...tlvRecord(0x0d, new Uint8Array(NUTROOT_MAX_LEAF_BYTES - fields.length - 3)),
    ]);
    expect(() => parseNutrootLeaf(overLimit)).toThrow(/body exceeds/);

    // Bounded so both implementations read the same leaf: unbounded here means a leaf a mint
    // commits and spends that a wallet cannot parse, which strands the proof with its holder.
    const hugeTime = new Uint8Array([
      0x00,
      0x02,
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x04, hexToBytes(vRefund.carol_pub)),
      ...tlvRecord(0x06, hexToBytes('0fffffffffffffff')),
    ]);
    expect(() => parseNutrootLeaf(hugeTime)).toThrow(/time out of range/);
    expect(() =>
      serializeNutrootLeaf({
        type: 'after',
        n: 1,
        keys: [vRefund.carol_pub],
        time: NUTROOT_MAX_LEAF_TIME + 2,
      }),
    ).toThrow(/time out of range/);
  });

  test('known fields not defined for the selected leaf type reject', () => {
    const thresholdWithTime = new Uint8Array([
      0x00,
      0x01,
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x04, hexToBytes(vRefund.carol_pub)),
      ...tlvRecord(0x06, new Uint8Array([1])),
    ]);
    expect(() => parseNutrootLeaf(thresholdWithTime)).toThrow(/must not carry a time/);

    const afterWithHash = new Uint8Array([
      0x00,
      0x02,
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x04, hexToBytes(vRefund.carol_pub)),
      ...tlvRecord(0x06, new Uint8Array([1])),
      ...tlvRecord(0x08, new Uint8Array(32)),
    ]);
    expect(() => parseNutrootLeaf(afterWithHash)).toThrow(/must not carry a hash/);
    expect(() =>
      serializeNutrootLeaf({
        type: 'threshold',
        n: 1,
        keys: [vRefund.carol_pub],
        // @ts-expect-error a threshold leaf has no time
        time: 1,
      }),
    ).toThrow(/must not carry a time/);
  });

  test('leaf keys must be actual compressed curve points', () => {
    const invalid = `02${'ff'.repeat(32)}`;
    const body = new Uint8Array([
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x04, hexToBytes(invalid)),
    ]);
    expect(() => parseNutrootLeaf(new Uint8Array([0x00, 0x01, ...body]))).toThrow(/valid/);
    expect(() => serializeNutrootLeaf({ type: 'threshold', n: 1, keys: [invalid] })).toThrow();
  });

  test('a key and its parity twin reject: one signature would satisfy both', () => {
    // Signatures verify against the x-only key, so listing both parities of one key would let an
    // n-of-m be satisfied by fewer signatures than it names.
    const key = vRefund.carol_pub;
    const twin = (key.startsWith('02') ? '03' : '02') + key.slice(2);
    const body = new Uint8Array([
      ...tlvRecord(0x02, new Uint8Array([2])),
      ...tlvRecord(0x04, new Uint8Array([...hexToBytes(key), ...hexToBytes(twin)])),
    ]);
    expect(() => parseNutrootLeaf(new Uint8Array([0x00, 0x01, ...body]))).toThrow(/distinct keys/);
    expect(() => serializeNutrootLeaf({ type: 'threshold', n: 2, keys: [key, twin] })).toThrow(
      /distinct/,
    );
  });

  test('keys length not a multiple of 33 rejects', () => {
    const body = new Uint8Array([
      ...tlvRecord(0x02, new Uint8Array([1])),
      ...tlvRecord(0x04, hexToBytes(vRefund.carol_pub).subarray(0, 32)),
    ]);
    expect(() => parseNutrootLeaf(new Uint8Array([0x00, 0x01, ...body]))).toThrow(/multiple of 33/);
  });

  test('threshold cannot exceed the key count', () => {
    const body = new Uint8Array([
      ...tlvRecord(0x02, new Uint8Array([2])),
      ...tlvRecord(0x04, hexToBytes(vRefund.carol_pub)),
    ]);
    expect(() => parseNutrootLeaf(new Uint8Array([0x00, 0x01, ...body]))).toThrow(/key count/);
    expect(() =>
      serializeNutrootLeaf({ type: 'threshold', n: 2, keys: [vRefund.carol_pub] }),
    ).toThrow(/key count/);
  });
});

describe('merkle tree (vectors 6.2)', () => {
  test('two-leaf root matches, pair sorted', () => {
    const hThreshold = hexToBytes(vCommit.leaf_hash_threshold);
    const hCommit = hexToBytes(vCommit.leaf_hash_commit);
    expect(bytesToHex(nutrootBranchHash(hThreshold, hCommit))).toBe(vCommit.merkle_root);
    expect(bytesToHex(nutrootBranchHash(hCommit, hThreshold))).toBe(vCommit.merkle_root);
    expect(bytesToHex(nutrootMerkleRoot([hThreshold, hCommit]))).toBe(vCommit.merkle_root);
  });

  test('merkle paths recompute the root', () => {
    const hThreshold = hexToBytes(vCommit.leaf_hash_threshold);
    const hCommit = hexToBytes(vCommit.leaf_hash_commit);
    const leaves = [hThreshold, hCommit];
    const pathThreshold = nutrootMerklePath(leaves, 0);
    expect(pathThreshold.map(bytesToHex)).toEqual([vCommit.leaf_hash_commit]);
    expect(bytesToHex(nutrootRootFromPath(hThreshold, pathThreshold))).toBe(vCommit.merkle_root);
    const pathCommit = nutrootMerklePath(leaves, 1);
    expect(pathCommit.map(bytesToHex)).toEqual([vCommit.leaf_hash_threshold]);
    expect(bytesToHex(nutrootRootFromPath(hCommit, pathCommit))).toBe(vCommit.merkle_root);
  });

  test('four leaves fold as the spec diagram and paths verify', () => {
    const hashes = [1, 2, 3, 4].map((i) => sha256(new Uint8Array([i])));
    // The fold sorts, so build the expected tree over the sorted list.
    const sorted = [...hashes].sort((a, b) => (bytesToHex(a) < bytesToHex(b) ? -1 : 1));
    const b12 = nutrootBranchHash(sorted[0], sorted[1]);
    const b34 = nutrootBranchHash(sorted[2], sorted[3]);
    const root = nutrootBranchHash(b12, b34);
    expect(bytesToHex(nutrootMerkleRoot(hashes))).toBe(bytesToHex(root));
    for (let i = 0; i < 4; i++) {
      const path = nutrootMerklePath(hashes, i);
      expect(path).toHaveLength(2);
      expect(bytesToHex(nutrootRootFromPath(hashes[i], path))).toBe(bytesToHex(root));
    }
  });

  test('three leaves: odd leaf promoted, single-sibling path', () => {
    const hashes = [1, 2, 3].map((i) => sha256(new Uint8Array([i])));
    const sorted = [...hashes].sort((a, b) => (bytesToHex(a) < bytesToHex(b) ? -1 : 1));
    const root = nutrootBranchHash(nutrootBranchHash(sorted[0], sorted[1]), sorted[2]);
    expect(bytesToHex(nutrootMerkleRoot(hashes))).toBe(bytesToHex(root));
    // The promoted (last sorted) leaf has the single-sibling path.
    const promoted = hashes.findIndex((h) => h === sorted[2]);
    const path = nutrootMerklePath(hashes, promoted);
    expect(path).toHaveLength(1);
    expect(bytesToHex(nutrootRootFromPath(hashes[promoted], path))).toBe(bytesToHex(root));
  });

  test('the root is a function of the leaf set: every permutation folds identically', () => {
    // Before the sorted fold, a 3-leaf tree had three distinct roots across its six orders; a
    // wallet reordering leaves in storage broke its own proofs. Every permutation must now fold
    // to one root, with every path still verifying.
    const hashes = [1, 2, 3].map((i) => sha256(new Uint8Array([i])));
    const root = bytesToHex(nutrootMerkleRoot(hashes));
    const perms = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const perm of perms) {
      const order = perm.map((i) => hashes[i]);
      expect(bytesToHex(nutrootMerkleRoot(order))).toBe(root);
      for (let i = 0; i < order.length; i++) {
        const path = nutrootMerklePath(order, i);
        expect(bytesToHex(nutrootRootFromPath(order[i], path))).toBe(root);
      }
    }
  });
});

describe('tweak math (vectors)', () => {
  test('6.1 tweak and P', () => {
    const K = hexToBytes(vRefund.internal_key);
    const root = hexToBytes(vRefund.merkle_root);
    expect(nutrootTweak(K, root).toString(16).padStart(64, '0')).toBe(vRefund.tweak);
    expect(bytesToHex(nutrootTweakPubkey(K, root))).toBe(vRefund.secret);
  });

  test('commit leaf tree tweak and P', () => {
    const K = hexToBytes(vCommit.K);
    const root = hexToBytes(vCommit.merkle_root);
    expect(nutrootTweak(K, root).toString(16).padStart(64, '0')).toBe(vCommit.tweak);
    expect(bytesToHex(nutrootTweakPubkey(K, root))).toBe(vCommit.secret);
  });

  test('6.1 tweaked seckey lands on P and signs for it', () => {
    const carolFull =
      (BigInt('0x' + vRefund.carol_priv) + BigInt('0x' + vRefund.p2bk_r)) %
      secp256k1.Point.Fn.ORDER;
    const internalSeckey = carolFull.toString(16).padStart(64, '0');
    const pPrime = nutrootTweakSeckey(hexToBytes(internalSeckey), hexToBytes(vRefund.merkle_root));
    expect(bytesToHex(pPrime)).toBe(vRefund.keypath_priv);
    expect(bytesToHex(secp256k1.getPublicKey(pPrime, true))).toBe(vRefund.secret);
    const sig = schnorr.sign(
      hexToBytes(vRefund.illustrative_input_digest),
      pPrime,
      new Uint8Array(32),
    );
    expect(bytesToHex(sig)).toBe(vRefund.keypath_signature);
    expect(
      schnorr.verify(
        sig,
        hexToBytes(vRefund.illustrative_input_digest),
        hexToBytes(vRefund.secret).subarray(1),
      ),
    ).toBe(true);
  });

  test('script-path witness signatures verify (vectors)', () => {
    const sig61 = hexToBytes(vRefund.scriptpath_witness.signatures[0]);
    const scriptDigest = nutrootScriptDigest(
      hexToBytes(vRefund.illustrative_input_digest),
      hexToBytes(vRefund.scriptpath_witness.leaf),
    );
    expect(bytesToHex(scriptDigest)).toBe(vRefund.illustrative_script_digest);
    expect(
      schnorr.verify(sig61, scriptDigest, hexToBytes(vRefund.alice_refund_pub).subarray(1)),
    ).toBe(true);
  });

  test('the package root exports the script digest, for checking a spent witness', () => {
    const digest = rootScriptDigest(
      hexToBytes(vRefund.illustrative_input_digest),
      hexToBytes(vRefund.scriptpath_witness.leaf),
    );
    expect(
      schnorrVerifyDigest(
        vRefund.scriptpath_witness.signatures[0],
        bytesToHex(digest),
        vRefund.alice_refund_pub,
      ),
    ).toBe(true);
  });
});

describe('script-path commitment verification', () => {
  test('6.1 single-leaf witness verifies', () => {
    expect(
      verifyNutrootCommitment(
        hexToBytes(vRefund.secret),
        hexToBytes(vRefund.scriptpath_witness.control.K),
        hexToBytes(vRefund.scriptpath_witness.leaf),
        vRefund.scriptpath_witness.control.path.map(hexToBytes),
      ),
    ).toBe(true);
  });

  test('commit leaf tree threshold path verifies', () => {
    expect(
      verifyNutrootCommitment(
        hexToBytes(vCommit.secret),
        hexToBytes(vCommit.K),
        hexToBytes(vCommit.leaf_threshold),
        [hexToBytes(vCommit.leaf_hash_commit)],
      ),
    ).toBe(true);
  });

  test('wrong merkle path fails', () => {
    expect(
      verifyNutrootCommitment(
        hexToBytes(vCommit.secret),
        hexToBytes(vCommit.K),
        hexToBytes(vCommit.leaf_threshold),
        [hexToBytes(vCommit.leaf_hash_threshold)],
      ),
    ).toBe(false);
  });

  test('wrong internal key fails', () => {
    expect(
      verifyNutrootCommitment(
        hexToBytes(vCommit.secret),
        hexToBytes(vRefund.internal_key),
        hexToBytes(vCommit.leaf_threshold),
        [hexToBytes(vCommit.leaf_hash_commit)],
      ),
    ).toBe(false);
  });

  test('path deeper than the depth cap throws', () => {
    const filler = sha256(new Uint8Array([9]));
    expect(() =>
      nutrootRootFromPath(
        filler,
        new Array(NUTROOT_MAX_TREE_DEPTH + 1).fill(filler) as Uint8Array[],
      ),
    ).toThrow(/depth/);
  });

  test('path hashes must be exactly 32 bytes', () => {
    const filler = sha256(new Uint8Array([9]));
    expect(() => nutrootRootFromPath(filler, [filler.subarray(1)])).toThrow(/32 bytes/);
  });
});

describe('bearer contrast (vectors 6.1)', () => {
  test('bare secret is the untweaked pubkey of k', () => {
    expect(bytesToHex(secp256k1.getPublicKey(hexToBytes(vRefund.bearer_contrast.k), true))).toBe(
      vRefund.bearer_contrast.secret,
    );
  });
});

describe('locked secret construction and spend info cascade', () => {
  test('buildNutrootSecret reproduces the 6.1 locked secret', () => {
    const internalKey = vRefund.internal_key;
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(internalKey, [
      { type: 'after', n: 1, keys: [vRefund.alice_refund_pub], time: vRefund.refund_time },
    ]);
    expect(secret).toBe(vRefund.secret);
    expect(tree).toEqual([vRefund.leaf_after]);
  });

  test('buildScriptPathWitness reproduces the 6.1 witness shape', () => {
    const witness = JSON.parse(
      buildScriptPathWitness(
        [vRefund.leaf_after],
        0,
        vRefund.internal_key,
        vRefund.scriptpath_witness.signatures,
      ),
    ) as { leaf: string; control: { K: string; path: string[] }; signatures: string[] };
    expect(witness.leaf).toBe(vRefund.scriptpath_witness.leaf);
    expect(witness.control).toEqual(vRefund.scriptpath_witness.control);
    expect(witness.signatures).toEqual(vRefund.scriptpath_witness.signatures);
  });

  test('buildScriptPathWitness enforces the NUT-10 witness bounds', () => {
    const sig = vRefund.scriptpath_witness.signatures[0];
    // The 6.1 leaf lists one key: more signature entries than keys is a witness
    // every conforming mint rejects, so refuse to emit it.
    expect(() =>
      buildScriptPathWitness([vRefund.leaf_after], 0, vRefund.internal_key, [sig, sig]),
    ).toThrow(/signature/);
    // Only a hashlock leaf takes a preimage, even a well-formed one.
    expect(() =>
      buildScriptPathWitness([vRefund.leaf_after], 0, vRefund.internal_key, [sig], 'ab'.repeat(32)),
    ).toThrow(/after leaf takes no preimage/);
    // A hashlock takes exactly its own 32-byte preimage.
    const preimage = 'ab'.repeat(32);
    const hashlock = serializeNutrootLeafHex({
      type: 'hashlock',
      n: 1,
      keys: [vRefund.alice_refund_pub],
      hash: bytesToHex(sha256(hexToBytes(preimage))),
    });
    const witness = (p: string) =>
      buildScriptPathWitness([hashlock], 0, vRefund.internal_key, [], p);
    expect(JSON.parse(witness(preimage)).preimage).toBe(preimage);
    expect(() => witness('ab'.repeat(33))).toThrow(/not 32 bytes/);
    expect(() => witness('ab'.repeat(31))).toThrow(/not 32 bytes/);
    expect(() => witness('cd'.repeat(32))).toThrow(/does not open the hashlock leaf/);
  });

  test('selectLeafSignatures keeps one valid signature per key, dropping duplicates and extras', () => {
    const digest = hexToBytes(vRefund.illustrative_script_digest);
    const leaf: NutrootLeaf = {
      type: 'after',
      n: 1,
      keys: [vRefund.alice_refund_pub],
      time: vRefund.refund_time,
    };
    const valid = vRefund.scriptpath_witness.signatures[0];
    const garbage = '00'.repeat(64);
    expect(selectLeafSignatures(leaf, digest, [garbage, valid, valid])).toEqual([valid]);
    expect(selectLeafSignatures(leaf, digest, [garbage])).toEqual([]);
  });

  test('selectLeafSignatures refuses more than four distinct signatures per key', () => {
    const digest = hexToBytes(vRefund.illustrative_script_digest);
    const leaf: NutrootLeaf = {
      type: 'after',
      n: 1,
      keys: [vRefund.alice_refund_pub],
      time: vRefund.refund_time,
    };
    const valid = vRefund.scriptpath_witness.signatures[0];
    const junk = (n: number) => Array.from({ length: n }, (_, i) => `${i}`.padStart(128, '0'));
    expect(selectLeafSignatures(leaf, digest, [...junk(3), valid, valid])).toEqual([valid]);
    expect(() => selectLeafSignatures(leaf, digest, [...junk(4), valid])).toThrow(
      /Too many signatures/,
    );
  });

  test('cascade: bare key, tweaked with k, tweaked with K', () => {
    const n13 = vectors.nut13_v3.outputs[0];
    expect(() => verifyNutrootSpendInfo(n13.secret, { k: n13.secret_key })).not.toThrow();
    // 6.1: k = (carol + r) mod n, tree discloses the after leaf.
    const carolFull = (
      (BigInt('0x' + vRefund.carol_priv) + BigInt('0x' + vRefund.p2bk_r)) %
      secp256k1.Point.Fn.ORDER
    )
      .toString(16)
      .padStart(64, '0');
    expect(() =>
      verifyNutrootSpendInfo(vRefund.secret, { k: carolFull, tree: [vRefund.leaf_after] }),
    ).not.toThrow();
    // Script-only: explicit K.
    expect(() =>
      verifyNutrootSpendInfo(vRefund.secret, {
        K: vRefund.internal_key,
        tree: [vRefund.leaf_after],
      }),
    ).not.toThrow();
  });

  test('cascade rejects spend info carrying both k and E', () => {
    // NUT-10: k and E are mutually exclusive, and both-at-once is the shape a re-gifted
    // receiver-keyed scalar takes, which hands the receiver's static key back to the sender.
    const n13 = vectors.nut13_v3.outputs[0];
    expect(() =>
      verifyNutrootSpendInfo(n13.secret, { k: n13.secret_key, E: vRefund.ephemeral_pub }),
    ).toThrow(/both k and E/);
  });

  test('cascade rejects a redundant K that disagrees with k', () => {
    const n13 = vectors.nut13_v3.outputs[0];
    expect(() =>
      verifyNutrootSpendInfo(n13.secret, {
        k: n13.secret_key,
        K: vRefund.alice_refund_pub,
      }),
    ).toThrow(/does not match/);
  });

  test('the empty tweak: an aggregated key with no tree (NUT-10)', () => {
    const v = vectors.empty_tweak;
    expect(bytesToHex(nutrootTweakPubkey(hexToBytes(v.internal_key)))).toBe(v.secret);
    expect(nutrootTweak(hexToBytes(v.internal_key)).toString(16).padStart(64, '0')).toBe(v.tweak);
    // 2.5.1 inserts this step between the bare and tweaked branches, so both the disclosed-key
    // and bearer-scalar forms must reach it: an aggregate has no single holder of the scalar,
    // but a single-party key may use the same form.
    expect(() => verifyNutrootSpendInfo(v.secret, { K: v.internal_key })).not.toThrow();
    expect(() => verifyNutrootSpendInfo(v.secret, { k: vRefund.carol_priv })).not.toThrow();
    // The key that signs it is (k + t) mod n, which is the tweak with no root.
    expect(bytesToHex(nutrootTweakSeckey(hexToBytes(vRefund.carol_priv)))).toBe(v.keypath_priv);
    // A bare key is still bare: the empty tweak is only reached when the plain check fails.
    expect(() =>
      verifyNutrootSpendInfo(vRefund.carol_pub, { k: vRefund.carol_priv }),
    ).not.toThrow();
    // And a key that commits to neither is still refused.
    expect(() => verifyNutrootSpendInfo(v.secret, { K: vRefund.alice_refund_pub })).toThrow(
      /does not commit/,
    );
  });

  test('spend info shapes: an empty tree and a NUMS offset without a tree are malformed', () => {
    const v = vectors.empty_tweak;
    expect(() => verifyNutrootSpendInfo(v.secret, { K: v.internal_key, tree: [] })).toThrow(
      /at least one leaf/,
    );
    expect(() => verifyNutrootSpendInfo(v.secret, { k: vRefund.carol_priv, tree: [] })).toThrow(
      /at least one leaf/,
    );
    expect(() => verifyNutrootSpendInfo(vCommit.secret, { K: vCommit.K, u: vCommit.u })).toThrow(
      /without a tree/,
    );
  });

  test('cascade rejects partial disclosure, wrong keys, unknown leaves', () => {
    // Tree-only spend info: no key source.
    expect(() => verifyNutrootSpendInfo(vRefund.secret, { tree: [vRefund.leaf_after] })).toThrow(
      /incomplete/,
    );
    // Wrong bearer key.
    expect(() => verifyNutrootSpendInfo(vRefund.secret, { k: '11'.repeat(32) })).toThrow(/match/);
    // Partial (K without its tree): K alone would be complete only if the secret were its
    // empty tweak (NUT-10), and this secret is tweaked over a real tree instead.
    expect(() => verifyNutrootSpendInfo(vRefund.secret, { K: vRefund.internal_key })).toThrow(
      /does not commit/,
    );
    // Wrong tree does not reconstruct.
    expect(() =>
      verifyNutrootSpendInfo(vRefund.secret, {
        K: vRefund.internal_key,
        tree: [vCommit.leaf_threshold],
      }),
    ).toThrow(/reconstruct/);
    // An unknown leaf in place of the commit leaf is read, and the tree no longer reconstructs.
    expect(() =>
      verifyNutrootSpendInfo(vCommit.secret, {
        K: vCommit.K,
        u: vCommit.u,
        tree: [vCommit.leaf_threshold, vectors.leaf_forms.leaf_unknown_type],
      }),
    ).toThrow(/reconstruct/);
  });

  test('receiver-keyed disclosure parses every known leaf even without K', () => {
    const malformed = vCommit.leaf_threshold.slice(0, -2);
    expect(() =>
      verifyNutrootSpendInfo(vCommit.secret, {
        E: vRefund.ephemeral_pub,
        tree: [vectors.leaf_forms.leaf_unknown_type, malformed],
      }),
    ).toThrow();
  });

  test('a tree with a leaf of an unknown version or type still verifies', () => {
    const tree = [vCommit.leaf_threshold, vectors.leaf_forms.leaf_unknown_type, '0101beef'];
    const root = nutrootMerkleRoot(tree.map((leaf) => nutrootLeafHash(hexToBytes(leaf))));
    const secret = bytesToHex(nutrootTweakPubkey(hexToBytes(vRefund.internal_key), root));
    expect(() => verifyNutrootSpendInfo(secret, { K: vRefund.internal_key, tree })).not.toThrow();
  });

  test('an unknown leaf keeps its place in the slot map', () => {
    // A version 0x00 leaf of an unknown type lists its keys like any other; another version has
    // no slots (NUT-28).
    const unknownType = vectors.leaf_forms.leaf_unknown_type;
    const leaves = readDisclosedTree([unknownType, '0101beef', vCommit.leaf_threshold]);
    expect(leaves[0]).toEqual({
      type: 'unknown',
      version: 0,
      leafType: 0xff,
      keys: [unknownType.slice(-66)],
    });
    expect(leaves[1]).toEqual({ type: 'unknown', version: 1, leafType: 1, keys: [] });
    expect(enumerateLeafKeySlots(leaves).map((s) => [s.leafIndex, s.slot])).toEqual([
      [0, 1],
      [2, 2],
    ]);
    // A version 0x00 leaf is a field stream whatever its type.
    expect(() => readDisclosedTree(['00ffbeef'])).toThrow();
    expect(() => readDisclosedTree(['00ff040002beef'])).toThrow(/keys field length/);
    expect(readDisclosedTree(['00ff02000101'])[0]).toMatchObject({ type: 'unknown', keys: [] });
    // The leaf size bounds hold for any version.
    expect(() => readDisclosedTree(['01'])).toThrow(/too short/);
    expect(() => readDisclosedTree(['0101' + 'ab'.repeat(NUTROOT_MAX_LEAF_BYTES)])).toThrow(
      /exceeds/,
    );
  });

  test('an over-large tree is refused when building, receiving and spending', () => {
    const leaves: NutrootLeaf[] = Array.from({ length: 2 ** NUTROOT_MAX_TREE_DEPTH + 1 }, () => ({
      type: 'threshold' as const,
      n: 1,
      keys: [vRefund.carol_pub],
    }));
    expect(() => buildNutrootSecret(vRefund.internal_key, leaves)).toThrow(/depth/);

    // A sender who folded the root off-spec is still refused: the cap binds the tree, not a path.
    const tree = leaves.map((leaf) => bytesToHex(serializeNutrootLeaf(leaf)));
    expect(() => verifyNutrootSpendInfo(vRefund.secret, { K: vRefund.internal_key, tree })).toThrow(
      /depth/,
    );
    // Without K there is no root to fold, so the leaf count alone must refuse it.
    expect(() =>
      verifyNutrootSpendInfo(vRefund.secret, { E: vRefund.ephemeral_pub, tree }),
    ).toThrow(/depth/);
    // A stored tree past the cap never yields a witness: its path is one the mint refuses.
    expect(() => buildScriptPathWitness(tree, 0, vRefund.internal_key, [])).toThrow(/depth/);
  });

  test('NUMS base: H is lift_x(SHA256(G uncompressed))', () => {
    expect(NUTROOT_NUMS_KEY.slice(0, 2)).toBe('02');
    const G = secp256k1.Point.BASE.toBytes(false);
    expect(NUTROOT_NUMS_KEY.slice(2)).toBe(bytesToHex(sha256(G)));
  });

  test('a script-only secret offsets H per proof and discloses r', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [vRefund.carol_pub] }];
    const {
      secret,
      spendInfo: { tree, K, u },
    } = buildNutrootSecret(NUTROOT_NUMS_KEY, leaves);
    expect(u).toMatch(/^[0-9a-f]{64}$/);
    expect(K).not.toBe(NUTROOT_NUMS_KEY);
    // K - u*G == H: the offset is what proves there is no key path.
    expect(bytesToHex(numsOffsetKey(hexToBytes(u!)))).toBe(K);
    expect(() => verifyNutrootSpendInfo(secret, { K, u, tree })).not.toThrow();
    // Fresh r per proof, so the same tree yields a different secret every time.
    expect(buildNutrootSecret(NUTROOT_NUMS_KEY, leaves).secret).not.toBe(secret);
  });

  test('a claimed NUMS offset that does not reduce to H is refused', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [vRefund.carol_pub] }];
    const {
      secret,
      spendInfo: { tree, u },
    } = buildNutrootSecret(NUTROOT_NUMS_KEY, leaves);
    // Same secret, but K claimed as an offset of something else.
    expect(() => verifyNutrootSpendInfo(secret, { K: vRefund.internal_key, u, tree })).toThrow(
      /not the claimed NUMS offset/,
    );
    expect(() => verifyNutrootSpendInfo(secret, { u, tree })).toThrow(/without its internal key/);
    expect(() =>
      verifyNutrootSpendInfo(secret, { K: vRefund.internal_key, u: '00', tree }),
    ).toThrow(/32-byte scalar/);
  });

  test('the NUMS base is not reachable as a verbatim internal key', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [vRefund.carol_pub] }];
    const {
      spendInfo: { K },
    } = buildNutrootSecret(NUTROOT_NUMS_KEY, leaves);
    expect(K).not.toBe(NUTROOT_NUMS_KEY);
    // An offset only applies to the base; asking for one anywhere else is a mistake, not a no-op.
    expect(() =>
      buildNutrootSecret(vRefund.internal_key, leaves, { numsOffset: '01'.repeat(32) }),
    ).toThrow(/only to the NUMS base/);
  });
});

describe('receiver-keyed derivation (NUT-28, vectors 6.1)', () => {
  const eBytes = (() => {
    const b = new Uint8Array(32);
    b[31] = 5;
    return b;
  })();

  test('sender derivation reproduces the 6.1 locked secret, E and tree', () => {
    const out = deriveReceiverKeyedNutrootSecret(
      {
        receiverKey: vRefund.carol_pub,
        leaves: [
          { type: 'after', n: 1, keys: [vRefund.alice_refund_pub], time: vRefund.refund_time },
        ],
      },
      eBytes,
    );
    expect(out.secret).toBe(vRefund.secret);
    expect(out.spendInfo.E).toBe(vRefund.ephemeral_pub);
    expect(out.spendInfo.tree).toEqual([vRefund.leaf_after]);
  });

  test('bare receiver-keyed secret is the internal key K', () => {
    const out = deriveReceiverKeyedNutrootSecret({ receiverKey: vRefund.carol_pub }, eBytes);
    expect(out.secret).toBe(vRefund.internal_key);
    expect(out.spendInfo.tree).toBeUndefined();
  });

  test('a NUMS receiver key is offset per proof and needs no blinded leaf', () => {
    const leaves: NutrootLeaf[] = [
      { type: 'after', n: 1, keys: [vRefund.alice_refund_pub], time: vRefund.refund_time },
    ];
    // The NUMS base is offset, not ECDH-blinded (NUT-10): nobody holds its scalar for the
    // receiver's half of the DH. Uniqueness comes from u, so the tree travels unchanged, and with
    // nothing blinded there is no ephemeral at all (NUT-18).
    const out = deriveReceiverKeyedNutrootSecret({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [...leaves],
    });
    expect(out.spendInfo.E).toBeUndefined();
    expect(out.spendInfo.K).not.toBe(NUTROOT_NUMS_KEY);
    expect(bytesToHex(numsOffsetKey(hexToBytes(out.spendInfo.u!)))).toBe(out.spendInfo.K);
    expect(out.spendInfo.tree).toEqual([vRefund.leaf_after]);
    expect(() =>
      verifyNutrootSpendInfo(out.secret, {
        K: out.spendInfo.K,
        u: out.spendInfo.u,
        tree: out.spendInfo.tree,
      }),
    ).not.toThrow();
    // Same tree, different proof: u is what makes the secret fresh.
    const again = deriveReceiverKeyedNutrootSecret({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [...leaves],
    });
    expect(again.secret).not.toBe(out.secret);
    // Leaves are still required: with no key path, nothing else could spend the proof.
    expect(() =>
      deriveReceiverKeyedNutrootSecret({ receiverKey: NUTROOT_NUMS_KEY }, eBytes),
    ).toThrow(/requires a spendable leaf/);
    // A commit leaf is no spend path, so a tree of only those is refused too (NUT-18).
    expect(() =>
      deriveReceiverKeyedNutrootSecret({
        receiverKey: NUTROOT_NUMS_KEY,
        leaves: [{ type: 'commit', hash: '11'.repeat(32) }],
      }),
    ).toThrow(/requires a spendable leaf/);
  });

  test('trial-match recovers the pinned key-path key', () => {
    const hit = recoverReceiverKeyedSecretKey(
      vRefund.secret,
      vRefund.ephemeral_pub,
      vRefund.carol_priv,
      [vRefund.leaf_after],
    );
    expect(hit).toBeDefined();
    expect(hit?.secretKey).toBe(vRefund.keypath_priv);
    expect(hit?.internalKey).toBe(vRefund.internal_key);
    // Bare form matches too.
    const bare = recoverReceiverKeyedSecretKey(
      vRefund.internal_key,
      vRefund.ephemeral_pub,
      vRefund.carol_priv,
    );
    expect(bare?.secretKey).toBeDefined();
    expect(bytesToHex(secp256k1.getPublicKey(hexToBytes(bare!.secretKey), true))).toBe(
      vRefund.internal_key,
    );
    // So does the empty tweak of the internal key (NUT-10), with the tweaked scalar returned.
    const tweakedSecret = bytesToHex(nutrootTweakPubkey(hexToBytes(vRefund.internal_key)));
    const tweaked = recoverReceiverKeyedSecretKey(
      tweakedSecret,
      vRefund.ephemeral_pub,
      vRefund.carol_priv,
    );
    expect(tweaked?.internalKey).toBe(vRefund.internal_key);
    expect(bytesToHex(secp256k1.getPublicKey(hexToBytes(tweaked!.secretKey), true))).toBe(
      tweakedSecret,
    );
    expect(
      recoverReceiverKeyedSecretKey(tweakedSecret, vRefund.ephemeral_pub, vRefund.ephemeral_priv),
    ).toBeUndefined();
  });

  test('an odd-parity import of the static key still trial-matches (NUT-28)', () => {
    const negCarol = negate(vRefund.carol_priv);
    expect(
      recoverReceiverKeyedSecretKey(vRefund.secret, vRefund.ephemeral_pub, negCarol, [
        vRefund.leaf_after,
      ]),
    ).toEqual(
      recoverReceiverKeyedSecretKey(vRefund.secret, vRefund.ephemeral_pub, vRefund.carol_priv, [
        vRefund.leaf_after,
      ]),
    );
    const bare = recoverReceiverKeyedSecretKey(
      vRefund.internal_key,
      vRefund.ephemeral_pub,
      negCarol,
    );
    expect(bare?.internalKey).toBe(vRefund.internal_key);
  });

  test('trial-match misses for a foreign static key', () => {
    expect(
      recoverReceiverKeyedSecretKey(
        vRefund.secret,
        vRefund.ephemeral_pub,
        vRefund.alice_refund_priv,
        [vRefund.leaf_after],
      ),
    ).toBeUndefined();
  });

  test('cascade defers E-carrying spend info with no K to trial-match', () => {
    expect(() =>
      verifyNutrootSpendInfo(vRefund.secret, {
        E: vRefund.ephemeral_pub,
        tree: [vRefund.leaf_after],
      }),
    ).not.toThrow();
    expect(() => verifyNutrootSpendInfo(vRefund.secret, { E: 'zz' })).toThrow(/ephemeral/);
  });
});

describe('the leaf forms the worked examples never show', () => {
  const lf = vectors.leaf_forms;

  test('threshold and hashlock leaves serialize to the vector bytes', () => {
    expect(
      bytesToHex(serializeNutrootLeaf({ type: 'threshold', n: 1, keys: [vRefund.carol_pub] })),
    ).toBe(lf.threshold_1of1);
    expect(
      bytesToHex(
        serializeNutrootLeaf({
          type: 'threshold',
          n: 2,
          keys: [vRefund.carol_pub, vRefund.alice_refund_pub],
        }),
      ),
    ).toBe(lf.threshold_2of2);
    expect(
      bytesToHex(
        serializeNutrootLeaf({
          type: 'hashlock',
          n: 1,
          keys: [vRefund.carol_pub],
          hash: lf.hashlock_hash,
        }),
      ),
    ).toBe(lf.hashlock);
  });

  test('the odd-count fold: leaf 2 is promoted, so its path is one sibling', () => {
    const hashes = lf.three_leaf_tree.map((l) => nutrootLeafHash(hexToBytes(l)));
    expect(bytesToHex(nutrootMerkleRoot(hashes))).toBe(lf.three_leaf_root);
    expect(nutrootMerklePath(hashes, 2).map(bytesToHex)).toEqual(lf.three_leaf_path_index_2);
    // A promoted leaf still proves membership, which is what makes the fold shape safe to fix.
    expect(
      verifyNutrootCommitment(
        hexToBytes(lf.three_leaf_secret),
        hexToBytes(vRefund.internal_key),
        hexToBytes(lf.three_leaf_tree[2]),
        nutrootMerklePath(hashes, 2),
      ),
    ).toBe(true);
  });

  test('the five-leaf fold sorts once: upper levels keep the sorted order', () => {
    const v = vectors.five_leaf_fold;
    const hashes = v.leaves.map((l) => nutrootLeafHash(hexToBytes(l)));
    expect(hashes.map(bytesToHex)).toEqual(v.leaf_hashes);
    expect(bytesToHex(nutrootMerkleRoot(hashes))).toBe(v.merkle_root);
    v.paths.forEach((path, i) => {
      expect(nutrootMerklePath(hashes, i).map(bytesToHex)).toEqual(path);
    });
    // The vector must distinguish the normative fold from one that re-sorts each level.
    let level = [...hashes];
    while (level.length > 1) {
      level.sort(compareBytes);
      const next: Uint8Array[] = [];
      for (let i = 0; i + 1 < level.length; i += 2) {
        next.push(nutrootBranchHash(level[i], level[i + 1]));
      }
      if (level.length % 2 === 1) next.push(level[level.length - 1]);
      level = next;
    }
    expect(bytesToHex(level[0])).not.toBe(v.merkle_root);
  });

  test('duplicate leaves fold without deduplication and stay spendable', () => {
    // NUT-10 duplicate-pair vector (shared JSON): the fold commits the leaf multiset.
    const [leaf] = lf.duplicate_pair_tree;
    expect(lf.duplicate_pair_tree).toEqual([lf.threshold_1of1, lf.threshold_1of1]);
    const h = nutrootLeafHash(hexToBytes(leaf));
    expect(bytesToHex(h)).toBe(lf.duplicate_pair_leaf_hash);
    const dupRoot = nutrootMerkleRoot([h, h]);
    expect(bytesToHex(dupRoot)).toBe(lf.duplicate_pair_root);
    expect(bytesToHex(dupRoot)).not.toBe(bytesToHex(nutrootMerkleRoot([h])));
    const K6 = lf.duplicate_pair_internal_key;
    const secret = lf.duplicate_pair_secret;
    for (const index of [0, 1]) {
      const path = nutrootMerklePath([h, h], index);
      expect(path.map(bytesToHex)).toEqual([bytesToHex(h)]);
      expect(
        verifyNutrootCommitment(hexToBytes(secret), hexToBytes(K6), hexToBytes(leaf), path),
      ).toBe(true);
    }
    // Receive-time reconstruction accepts the duplicated disclosure.
    expect(() => verifyNutrootSpendInfo(secret, { K: K6, tree: [leaf, leaf] })).not.toThrow();
    // Promotion, not self-pairing: appending a duplicate always moves the root.
    const h2 = nutrootLeafHash(hexToBytes(lf.three_leaf_tree[1]));
    const h3 = nutrootLeafHash(hexToBytes(lf.three_leaf_tree[2]));
    expect(bytesToHex(nutrootMerkleRoot([h, h2, h3]))).not.toBe(
      bytesToHex(nutrootMerkleRoot([h, h2, h3, h3])),
    );
  });

  test('the NUMS key is BIP-341 H, and a blinded slot-1 key matches', () => {
    expect(NUTROOT_NUMS_KEY).toBe(lf.nums_key);
    expect(
      deriveP2BKBlindedPubkeyAtSlot(lf.blind_slot1_key, hexToBytes(vRefund.ephemeral_priv), 1),
    ).toBe(lf.blind_slot1_result);
  });
});

describe('leaf-key blinding: the positional slot map (NUT-28)', () => {
  const eBytes = hexToBytes(vRefund.ephemeral_priv);
  const carolPub = vRefund.carol_pub;
  const alicePub = vRefund.alice_refund_pub;
  // A third static key, to sit in a leaf beside the other two.
  const bobPriv = '0000000000000000000000000000000000000000000000000000000000000007';
  const bobPub = bytesToHex(secp256k1.getPublicKey(hexToBytes(bobPriv), true));

  test('slots number the internal key 0, then leaves in order, keys within a leaf in order', () => {
    const slots = enumerateLeafKeySlots([
      { type: 'threshold', n: 2, keys: [carolPub, alicePub] },
      { type: 'after', n: 1, keys: [bobPub], time: vRefund.refund_time },
    ]);
    expect(slots.map((s) => s.slot)).toEqual([1, 2, 3]);
    expect(slots.map((s) => s.key)).toEqual([carolPub, alicePub, bobPub]);
    expect(slots.map((s) => [s.leafIndex, s.keyIndex])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
    ]);
  });

  test('slot cap is NUT-10 tree capacity plus the internal key', () => {
    const keys = Array.from({ length: 120 }, (_, i) =>
      bytesToHex(secp256k1.getPublicKey(numberToBytesBE(BigInt(i + 2), 32), true)),
    );
    expect(enumerateLeafKeySlots([{ type: 'threshold', n: 1, keys }])).toHaveLength(120);
    expect(() =>
      enumerateLeafKeySlots([
        { type: 'threshold', n: 1, keys },
        { type: 'threshold', n: 1, keys: [carolPub] },
      ]),
    ).toThrow(/121 slots/);
  });

  test('sender blinds only the tagged keys, at their own slot', () => {
    const leaves: NutrootLeaf[] = [
      { type: 'threshold', n: 2, keys: [carolPub, alicePub] },
      { type: 'after', n: 1, keys: [bobPub], time: vRefund.refund_time },
    ];
    const verbatim = deriveReceiverKeyedNutrootSecret({ receiverKey: carolPub, leaves }, eBytes);
    const blinded = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      eBytes,
    );
    expect(blinded.spendInfo.E).toBe(verbatim.spendInfo.E);
    // Same slot 0, so the internal key is unchanged; the tree (hence the secret) is not.
    expect(blinded.spendInfo.tree).toHaveLength(2);
    expect(blinded.spendInfo.tree?.[0]).toBe(verbatim.spendInfo.tree?.[0]);
    expect(blinded.spendInfo.tree?.[1]).not.toBe(verbatim.spendInfo.tree?.[1]);
    expect(blinded.secret).not.toBe(verbatim.secret);
    // The blinded key is bob's key at slot 3, and the leaf is otherwise untouched.
    const leaf = parseNutrootLeaf(hexToBytes(blinded.spendInfo.tree![1])) as NutrootConditionLeaf;
    expect(leaf.keys).toEqual([deriveP2BKBlindedPubkeyAtSlot(bobPub, eBytes, 3)]);
    expect(leaf).toMatchObject({ type: 'after', time: vRefund.refund_time });
    // The caller's leaves are not mutated.
    expect((leaves[1] as NutrootConditionLeaf).keys).toEqual([bobPub]);
  });

  test('the same static key at two slots gets distinct tweaks', () => {
    const leaves: NutrootLeaf[] = [
      { type: 'threshold', n: 1, keys: [bobPub] },
      { type: 'after', n: 1, keys: [bobPub], time: vRefund.refund_time },
    ];
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      eBytes,
    );
    const cond = (hex: string) => parseNutrootLeaf(hexToBytes(hex)) as NutrootConditionLeaf;
    const first = cond(out.spendInfo.tree![0]).keys[0];
    const second = cond(out.spendInfo.tree![1]).keys[0];
    expect(first).not.toBe(second);
    expect(first).not.toBe(bobPub);
    // Both are recovered, one per occurrence, each with its own key.
    const hits = recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [bobPriv]);
    expect(hits.map((h) => h.slot)).toEqual([1, 2]);
    expect(hits[0].secretKey).not.toBe(hits[1].secretKey);
    for (const hit of hits) {
      expect(hit.blinded).toBe(true);
      const leafKey = cond(out.spendInfo.tree![hit.leafIndex]).keys[hit.keyIndex];
      expect(bytesToHex(secp256k1.getPublicKey(hexToBytes(hit.secretKey), true))).toBe(leafKey);
    }
  });

  test('receiver walk resolves a tree mixing blinded and verbatim keys of two owners', () => {
    const leaves: NutrootLeaf[] = [
      { type: 'threshold', n: 2, keys: [carolPub, alicePub] },
      { type: 'after', n: 1, keys: [bobPub], time: vRefund.refund_time },
    ];
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub, alicePub] },
      eBytes,
    );
    // Bob holds one blinded key; Alice holds the other; Carol's leaf key stayed verbatim.
    expect(recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [bobPriv])).toEqual([
      { leafIndex: 1, keyIndex: 0, slot: 3, secretKey: expect.any(String), blinded: true },
    ]);
    expect(
      recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [vRefund.alice_refund_priv]),
    ).toEqual([
      { leafIndex: 0, keyIndex: 1, slot: 2, secretKey: expect.any(String), blinded: true },
    ]);
    expect(
      recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [vRefund.carol_priv]),
    ).toEqual([
      { leafIndex: 0, keyIndex: 0, slot: 1, secretKey: vRefund.carol_priv, blinded: false },
    ]);
    // All three at once, in slot order per key held.
    expect(
      recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [
        vRefund.carol_priv,
        vRefund.alice_refund_priv,
        bobPriv,
      ]).length,
    ).toBe(3);
  });

  test('a stranger key matches nothing, and neither does the right key at the wrong slot', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [bobPub] }];
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      eBytes,
    );
    const strangerPriv = bytesToHex(secp256k1.utils.randomSecretKey());
    expect(recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [strangerPriv])).toEqual(
      [],
    );
    // Same key, wrong slot: the tweak is index-bound, so an off-by-one finds nothing.
    const shifted = buildNutrootSecret(vRefund.internal_key, [
      { type: 'threshold', n: 1, keys: [deriveP2BKBlindedPubkeyAtSlot(bobPub, eBytes, 2)] },
    ]).spendInfo.tree;
    expect(recoverLeafKeySecretKeys(shifted, out.spendInfo.E, [bobPriv])).toEqual([]);
    // Verbatim keys still resolve with no ephemeral in play.
    const plain = buildNutrootSecret(vRefund.internal_key, leaves).spendInfo.tree;
    expect(recoverLeafKeySecretKeys(plain, undefined, [bobPriv, strangerPriv])).toEqual([
      { leafIndex: 0, keyIndex: 0, slot: 1, secretKey: bobPriv, blinded: false },
    ]);
  });

  test('an unusable ephemeral or private key holds no blinded slot', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [bobPub] }];
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      eBytes,
    );
    const notAPoint = `02${'ff'.repeat(32)}`;
    expect(recoverLeafKeySecretKeys(out.spendInfo.tree!, notAPoint, [bobPriv])).toEqual([]);
    expect(slotKeysByBlindedPubkey(out.spendInfo.E!, '00'.repeat(32), 1).size).toBe(0);
    expect(slotKeysByBlindedPubkey(out.spendInfo.E!, bobPriv, 1).size).toBe(2); // both parity candidates
  });

  test('every slot shares one ECDH per key and ephemeral', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [bobPub] }];
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      eBytes,
    );
    const real = keyTrialCache();
    let ecdhs = 0;
    const counting = {
      ...real,
      sharedX: (E: string, priv: string) => {
        ecdhs++;
        return real.sharedX(E, priv);
      },
    };
    expect(slotKeysByBlindedPubkey(out.spendInfo.E!, bobPriv, 4, counting).size).toBe(8);
    expect(ecdhs).toBe(1);
    // No slots to try, so no ECDH at all.
    expect(slotKeysByBlindedPubkey(out.spendInfo.E!, bobPriv, 0, counting).size).toBe(0);
    expect(slotKeysByBlindedPubkey(out.spendInfo.E!, bobPriv, [], counting).size).toBe(0);
    expect(ecdhs).toBe(1);
  });

  test('a repeated receiver-keyed trial is worked out once', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [bobPub] }];
    const out = deriveReceiverKeyedNutrootSecret({ receiverKey: carolPub, leaves }, eBytes);
    const cache = keyTrialCache();
    const { receiverTrial } = cache;
    let runs = 0;
    cache.receiverTrial = (trial, run) => receiverTrial(trial, () => (runs++, run()));
    const trial = (priv: string, tree = out.spendInfo.tree) =>
      recoverReceiverKeyedSecretKey(out.secret, out.spendInfo.E!, priv, tree, cache);
    // A hit and a miss, each asked twice: one run apiece.
    expect(trial(vRefund.carol_priv)).toEqual(trial(vRefund.carol_priv));
    expect(trial(bobPriv)).toBeUndefined();
    expect(trial(bobPriv)).toBeUndefined();
    expect(runs).toBe(2);
    // A different tree is a different trial: without the tree the same key no longer matches.
    expect(trial(vRefund.carol_priv, [])).toBeUndefined();
    expect(runs).toBe(3);
  });

  test('a cache shared across proofs and keys changes no result', () => {
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [bobPub] }];
    const other = new Uint8Array(32).fill(7);
    const a = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      eBytes,
    );
    const b = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      other,
    );
    const strangerPriv = bytesToHex(secp256k1.utils.randomSecretKey());
    const privs = [strangerPriv, bobPriv, vRefund.carol_priv];
    const cache = keyTrialCache();
    // Visit `a` twice, so the second pass is served wholly from the cache.
    for (const out of [a, b, a]) {
      const leafHits = recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, privs, cache);
      expect(leafHits).toEqual(
        recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, privs),
      );
      expect(leafHits.map((h) => h.blinded)).toEqual([true]);
      for (const priv of privs) {
        const hit = recoverReceiverKeyedSecretKey(
          out.secret,
          out.spendInfo.E!,
          priv,
          out.spendInfo.tree,
          cache,
        );
        expect(hit).toEqual(
          recoverReceiverKeyedSecretKey(out.secret, out.spendInfo.E!, priv, out.spendInfo.tree),
        );
        expect(hit !== undefined).toBe(priv === vRefund.carol_priv);
      }
    }
  });

  test('an odd-parity import matches blinded and verbatim leaf keys alike (NUT-28)', () => {
    const leaves: NutrootLeaf[] = [
      { type: 'threshold', n: 2, keys: [carolPub, alicePub] },
      { type: 'after', n: 1, keys: [bobPub], time: vRefund.refund_time },
    ];
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [bobPub] },
      eBytes,
    );
    // Blinded (bob) and verbatim (carol) keys: the negated import yields the same hits.
    expect(
      recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [negate(bobPriv)]),
    ).toEqual(recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [bobPriv]));
    expect(
      recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [negate(vRefund.carol_priv)]),
    ).toEqual(recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [vRefund.carol_priv]));
    // A negated stranger is still a stranger.
    const strangerPriv = bytesToHex(secp256k1.utils.randomSecretKey());
    expect(
      recoverLeafKeySecretKeys(out.spendInfo.tree!, out.spendInfo.E, [negate(strangerPriv)]),
    ).toEqual([]);
  });

  test('a blind-me key that is nowhere in the tree is an error, not a silent no-op', () => {
    expect(() =>
      deriveReceiverKeyedNutrootSecret(
        {
          receiverKey: carolPub,
          leaves: [{ type: 'threshold', n: 1, keys: [bobPub] }],
          blindKeys: [alicePub],
        },
        eBytes,
      ),
    ).toThrow(/not in the tree/);
  });

  test('a blinded leaf key does not disturb key-path recovery for the internal key', () => {
    const leaves: NutrootLeaf[] = [
      { type: 'after', n: 1, keys: [alicePub], time: vRefund.refund_time },
    ];
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: carolPub, leaves, blindKeys: [alicePub] },
      eBytes,
    );
    const hit = recoverReceiverKeyedSecretKey(
      out.secret,
      out.spendInfo.E!,
      vRefund.carol_priv,
      out.spendInfo.tree,
    );
    expect(hit?.internalKey).toBe(vRefund.internal_key);
    expect(bytesToHex(secp256k1.getPublicKey(hexToBytes(hit!.secretKey), true))).toBe(out.secret);
  });
});

describe('tree caps are enforced on a disclosed tree, not only on a witness path', () => {
  const key = (i: number) =>
    bytesToHex(secp256k1.getPublicKey(hexToBytes(i.toString(16).padStart(64, '0')), true));

  test('a tree deeper than the cap has no usable script path, so it is refused', () => {
    // Past 2^8 leaves every merkle path is longer than a verifier accepts, so the fallbacks a
    // holder was told they had do not exist. NUT-10 makes the cap normative when verifying a
    // disclosed tree, not only when building one.
    const hashes = Array.from({ length: 2 ** NUTROOT_MAX_TREE_DEPTH }, (_, i) =>
      nutrootLeafHash(hexToBytes(i.toString(16).padStart(64, '0'))),
    );
    expect(() => nutrootMerkleRoot(hashes)).not.toThrow();
    expect(() => nutrootMerkleRoot([...hashes, hashes[0]])).toThrow(/depth/);
  });

  test('the depth cap keeps a full build inside the slot cap', () => {
    // The deepest tree allowed, every leaf at the maximum current key count: the slot cap is unreachable
    // through a tree a verifier accepts, so an over-large tree is refused on depth alone.
    const perLeaf = 15;
    const leaves: NutrootLeaf[] = Array.from({ length: 2 ** NUTROOT_MAX_TREE_DEPTH }, (_, i) => ({
      type: 'threshold' as const,
      n: 1,
      keys: Array.from({ length: perLeaf }, (_, j) => key(i * perLeaf + j + 1)),
    }));
    expect(() => serializeNutrootLeaf(leaves[0])).not.toThrow();
    expect(enumerateLeafKeySlots(leaves)).toHaveLength(120);
    expect(enumerateLeafKeySlots(leaves).length + 1).toBeLessThanOrEqual(NUTROOT_MAX_SLOTS);
    const ok = buildNutrootSecret(NUTROOT_NUMS_KEY, leaves);
    expect(
      nutrootMerklePath(
        ok.spendInfo.tree.map((leaf) => nutrootLeafHash(hexToBytes(leaf))),
        0,
      ).length,
    ).toBeLessThanOrEqual(NUTROOT_MAX_TREE_DEPTH);
  });
});

describe('leaf key recovery does not depend on the transmitted tree order', () => {
  const priv = (i: number) => i.toString(16).padStart(64, '0');
  const pub = (i: number) => bytesToHex(secp256k1.getPublicKey(hexToBytes(priv(i)), true));

  test('a reordered tree still resolves every blinded leaf key', () => {
    // The root commits the leaf set, not an arrangement: the fold sorts, so a reordered list
    // still reconstructs `P` and still passes the 2.5.1 completeness check. Slots are assigned by
    // walking the transmitted order, so matching a key by its position would put every blinded key
    // on the wrong slot and its owner would quietly lose the leaf. Match by value instead. Sorting
    // the transmitted list to assign slots is not an option: blinding rewrites the leaf bytes, so
    // a canonical order over them is only known after the slots it would decide have been assigned
    // (the fold's sort is over the leaf HASHES, after blinding, which is why it is not circular).
    const leaves: NutrootLeaf[] = [
      { type: 'threshold', n: 1, keys: [pub(3)] },
      { type: 'after', n: 1, keys: [pub(4)], time: 1755561600 },
      { type: 'hashlock', n: 1, keys: [pub(5)], hash: 'a1'.repeat(32) },
    ];
    const sent = deriveReceiverKeyedNutrootSecret({
      receiverKey: pub(9),
      leaves,
      blindKeys: [pub(3), pub(4), pub(5)],
    });
    const tree = sent.spendInfo.tree as string[];
    // Reversing three leaves changes which leaves pair, so the old transmitted-order fold
    // produced a different root here: this is a permutation the sort has to absorb.
    const reordered = [...tree].reverse();

    // Both orders reconstruct the secret: the fold sorts, so order carries no meaning.
    expect(() =>
      verifyNutrootSpendInfo(sent.secret, { E: sent.spendInfo.E, K: sent.spendInfo.K, tree }),
    ).not.toThrow();
    expect(() =>
      verifyNutrootSpendInfo(sent.secret, {
        E: sent.spendInfo.E,
        K: sent.spendInfo.K,
        tree: reordered,
      }),
    ).not.toThrow();

    for (const order of [tree, reordered]) {
      for (const i of [3, 4, 5]) {
        const hits = recoverLeafKeySecretKeys(order, sent.spendInfo.E, [priv(i)]);
        expect(hits).toHaveLength(1);
        expect(hits[0].blinded).toBe(true);
        // The recovered key is the one the leaf actually names, wherever it sits.
        const leaf = parseNutrootLeaf(hexToBytes(order[hits[0].leafIndex]));
        expect(bytesToHex(secp256k1.getPublicKey(hexToBytes(hits[0].secretKey), true))).toBe(
          (leaf as NutrootConditionLeaf).keys[hits[0].keyIndex],
        );
      }
    }
  });

  test('a stranger still matches nothing, in either order', () => {
    const leaves: NutrootLeaf[] = [
      { type: 'threshold', n: 1, keys: [pub(3)] },
      { type: 'after', n: 1, keys: [pub(4)], time: 1755561600 },
    ];
    const sent = deriveReceiverKeyedNutrootSecret({
      receiverKey: pub(9),
      leaves,
      blindKeys: [pub(3), pub(4)],
    });
    const tree = sent.spendInfo.tree as string[];
    expect(recoverLeafKeySecretKeys(tree, sent.spendInfo.E, [priv(7)])).toHaveLength(0);
    expect(recoverLeafKeySecretKeys([...tree].reverse(), sent.spendInfo.E, [priv(7)])).toHaveLength(
      0,
    );
  });
});

describe('verifyNutrootRequestTree (NUT-18 exact match)', () => {
  const eBytes = numberToBytesBE(5n, 32);
  const reqLeaves: NutrootLeaf[] = [
    { type: 'after', n: 1, keys: [vRefund.alice_refund_pub], time: vRefund.refund_time },
    { type: 'threshold', n: 1, keys: [vRefund.carol_pub] },
  ];
  const option = {
    receiverKey: vRefund.carol_pub,
    leaves: reqLeaves,
    blindKeys: [vRefund.carol_pub],
  };
  const derive = () =>
    deriveReceiverKeyedNutrootSecret(
      { receiverKey: vRefund.carol_pub, leaves: reqLeaves, blindKeys: [vRefund.carol_pub] },
      eBytes,
    );

  test('NUMS payment proofs reproduce the NUT-18 vectors', () => {
    // tests/18-tests.md "NUMS (leaves-only) request": leaf keyed to test key 4,
    // paid with ephemeral 5 / u = 7 (blind-me set), then with u = 9 and no blinding.
    const requestedLeaf =
      '00020200010104002102e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd1306000468a3be80';
    const blindedLeaf =
      '000202000101040021039ca57991c48db95252bff61e02c31cf9b1e9ec2ef27d9dee33db6f0324e6ca8106000468a3be80';
    const numsOption = {
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [parseNutrootLeafHex(requestedLeaf)],
      blindKeys: ['02e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13'],
    };
    const blinded = buildNutrootSecret(NUTROOT_NUMS_KEY, [parseNutrootLeafHex(blindedLeaf)], {
      numsOffset: bytesToHex(numberToBytesBE(7n, 32)),
    });
    expect(blinded.secret).toBe(
      '02fb23814e330739413a6e3982a21916002962002bc101ac105a28e0cf3bcb46d1',
    );
    expect(blinded.spendInfo.K).toBe(
      '028edfebd6fdea3e1d89359af20868a2e76315b36cdb1a79de497a1757ca7bd407',
    );
    const siBlinded = {
      E: '022f8bde4d1a07209355b4a7250a5c5128e88b84bddc619ab7cba8d569b240efe4',
      K: blinded.spendInfo.K,
      u: blinded.spendInfo.u,
      tree: blinded.spendInfo.tree,
    };
    expect(() => verifyNutrootRequestTree(numsOption, siBlinded)).not.toThrow();
    expect(() => verifyNutrootSpendInfo(blinded.secret, siBlinded)).not.toThrow();

    // Without the blind-me entry: verbatim leaf, no ephemeral travels.
    const plain = buildNutrootSecret(NUTROOT_NUMS_KEY, [parseNutrootLeafHex(requestedLeaf)], {
      numsOffset: bytesToHex(numberToBytesBE(9n, 32)),
    });
    expect(plain.secret).toBe('030b5dc180dd2ef76be0f0319fc5c254511fede8c8563a823d3b0fcd6f9012a0b2');
    expect(plain.spendInfo.K).toBe(
      '03b948fab26606a34380c4515ece4c27d25fcf53eb95d1041630ab44f2be4f7331',
    );
    const siPlain = { K: plain.spendInfo.K, u: plain.spendInfo.u, tree: plain.spendInfo.tree };
    expect(() =>
      verifyNutrootRequestTree({ ...numsOption, blindKeys: undefined }, siPlain),
    ).not.toThrow();
    expect(() => verifyNutrootSpendInfo(plain.secret, siPlain)).not.toThrow();
  });

  test('a faithful payment passes, in any leaf order', () => {
    const out = derive();
    const si = { E: out.spendInfo.E, K: out.spendInfo.K, tree: out.spendInfo.tree };
    expect(() => verifyNutrootRequestTree(option, si)).not.toThrow();
    expect(() =>
      verifyNutrootRequestTree(option, {
        ...si,
        tree: [...(out.spendInfo.tree as string[])].reverse(),
      }),
    ).not.toThrow();
  });

  test('an appended or missing leaf rejects', () => {
    const out = derive();
    const extra = bytesToHex(
      serializeNutrootLeaf({ type: 'after', n: 1, keys: [vRefund.alice_refund_pub], time: 1 }),
    );
    const tree = out.spendInfo.tree as string[];
    expect(() =>
      verifyNutrootRequestTree(option, {
        E: out.spendInfo.E,
        K: out.spendInfo.K,
        tree: [...tree, extra],
      }),
    ).toThrow(/expected 2 leaves/);
    expect(() =>
      verifyNutrootRequestTree(option, { E: out.spendInfo.E, K: out.spendInfo.K, tree: [tree[0]] }),
    ).toThrow(/expected 2 leaves/);
  });

  test.each<[string, NutrootLeaf, NutrootLeaf]>([
    [
      'time',
      { type: 'after', n: 1, keys: [vRefund.alice_refund_pub], time: 1 },
      { type: 'after', n: 1, keys: [vRefund.alice_refund_pub], time: 2 },
    ],
    [
      'hash',
      { type: 'hashlock', n: 1, keys: [vRefund.carol_pub], hash: 'aa'.repeat(32) },
      { type: 'hashlock', n: 1, keys: [vRefund.carol_pub], hash: 'bb'.repeat(32) },
    ],
    [
      'threshold',
      { type: 'threshold', n: 2, keys: [vRefund.carol_pub, vRefund.alice_refund_pub] },
      { type: 'threshold', n: 1, keys: [vRefund.carol_pub, vRefund.alice_refund_pub] },
    ],
    [
      'key count',
      { type: 'threshold', n: 1, keys: [vRefund.carol_pub] },
      { type: 'threshold', n: 1, keys: [vRefund.carol_pub, vRefund.alice_refund_pub] },
    ],
  ])('a disclosed leaf with a different %s rejects', (_field, requested, paid) => {
    expect(() =>
      verifyNutrootRequestTree(
        { receiverKey: vRefund.carol_pub, leaves: [requested] },
        { E: derive().spendInfo.E, K: vRefund.carol_pub, tree: [serializeNutrootLeafHex(paid)] },
      ),
    ).toThrow(/does not match/);
  });

  test('a tree the payee never requested rejects', () => {
    const out = derive();
    expect(() =>
      verifyNutrootRequestTree(
        { receiverKey: vRefund.carol_pub },
        { E: out.spendInfo.E, K: out.spendInfo.K, tree: out.spendInfo.tree },
      ),
    ).toThrow(/none was requested/);
  });

  test('a verbatim key where blind-me was tagged rejects', () => {
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: vRefund.carol_pub, leaves: reqLeaves },
      eBytes,
    );
    expect(() =>
      verifyNutrootRequestTree(option, {
        E: out.spendInfo.E,
        K: out.spendInfo.K,
        tree: out.spendInfo.tree,
      }),
    ).toThrow(/does not match/);
  });

  test('an ambiguous disclosure resolves at the maximum tree size', () => {
    // Every blind-me key matches any substituted value, so each disclosed leaf fits all but one
    // requested leaf: this exercises the most ambiguity a valid tree can carry.
    const n = 2 ** NUTROOT_MAX_TREE_DEPTH;
    const pub = (i: number) =>
      bytesToHex(secp256k1.getPublicKey(numberToBytesBE(BigInt(i), 32), true));
    const leaves: NutrootLeaf[] = Array.from({ length: n }, (_, i) => ({
      type: 'threshold' as const,
      n: 1,
      keys: [pub(i + 2)],
    }));
    const ambiguous = {
      receiverKey: vRefund.carol_pub,
      leaves,
      blindKeys: leaves.map((leaf) => (leaf as NutrootConditionLeaf).keys[0]),
    };
    const si = (tree: string[]) => ({ E: vRefund.ephemeral_pub, K: vRefund.carol_pub, tree });

    // n copies of the first requested leaf, verbatim: it matches every requested leaf but that
    // one, so there are only n - 1 destinations and no assignment exists.
    const verbatim = bytesToHex(serializeNutrootLeaf(leaves[0]));
    expect(() => verifyNutrootRequestTree(ambiguous, si(new Array(n).fill(verbatim)))).toThrow(
      /does not match/,
    );

    // The same graph with one substituted key is satisfiable, and must still be accepted.
    const substituted = leaves.map((_, i) =>
      bytesToHex(serializeNutrootLeaf({ type: 'threshold', n: 1, keys: [pub(i + n + 2)] })),
    );
    expect(() => verifyNutrootRequestTree(ambiguous, si(substituted))).not.toThrow();
  });

  test('exact-tree verification rejects more than eight leaves', () => {
    const leaf = { type: 'threshold' as const, n: 1, keys: [vRefund.carol_pub] };
    const leaves = new Array(2 ** NUTROOT_MAX_TREE_DEPTH + 1).fill(leaf);
    const tree = leaves.map((item) => bytesToHex(serializeNutrootLeaf(item)));
    expect(() =>
      verifyNutrootRequestTree(
        { receiverKey: vRefund.carol_pub, leaves },
        { E: vRefund.ephemeral_pub, K: vRefund.carol_pub, tree },
      ),
    ).toThrow(/exceeds 8 leaves/);
  });

  test('bearer and absent spend info reject', () => {
    const out = derive();
    expect(() => verifyNutrootRequestTree(option, undefined)).toThrow(/no spend info/);
    expect(() =>
      verifyNutrootRequestTree(option, { k: '11'.repeat(32), tree: out.spendInfo.tree }),
    ).toThrow(/bearer/);
  });

  test('a NUMS request requires an internal key that reduces to H', () => {
    // No blind-me tag: the offset supplies uniqueness, the requested tree comes back unchanged,
    // and no ephemeral travels (NUT-18: E is present iff it blinded something).
    const numsOpt = { receiverKey: NUTROOT_NUMS_KEY, leaves: reqLeaves };
    const out = deriveReceiverKeyedNutrootSecret({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: reqLeaves,
    });
    expect(() =>
      verifyNutrootRequestTree(numsOpt, {
        K: out.spendInfo.K,
        u: out.spendInfo.u,
        tree: out.spendInfo.tree,
      }),
    ).not.toThrow();
    // An ephemeral that blinded nothing is a signal the payee cannot act on.
    expect(() =>
      verifyNutrootRequestTree(numsOpt, {
        E: vRefund.ephemeral_pub,
        K: out.spendInfo.K,
        u: out.spendInfo.u,
        tree: out.spendInfo.tree,
      }),
    ).toThrow(/blinds nothing/);
    // K without its offset is just a point: the payee cannot tell a key path from none.
    expect(() =>
      verifyNutrootRequestTree(numsOpt, { K: out.spendInfo.K, tree: out.spendInfo.tree }),
    ).toThrow(/requires the internal key and its offset/);
    expect(() =>
      verifyNutrootRequestTree(numsOpt, {
        K: vRefund.internal_key,
        u: out.spendInfo.u,
        tree: out.spendInfo.tree,
      }),
    ).toThrow(/not the claimed NUMS offset/);
    // An offset where the request asked for a receiver-keyed send is a different lock entirely.
    expect(() =>
      verifyNutrootRequestTree(option, {
        E: vRefund.ephemeral_pub,
        K: out.spendInfo.K,
        u: out.spendInfo.u,
        tree: out.spendInfo.tree,
      }),
    ).toThrow(/NUMS offset on a receiver-keyed request/);
  });

  test('a NUMS request with blind-me keys keeps the ephemeral, both directions', () => {
    const numsOptB = {
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: reqLeaves,
      blindKeys: [vRefund.alice_refund_pub],
    };
    const out = deriveReceiverKeyedNutrootSecret(
      { receiverKey: NUTROOT_NUMS_KEY, leaves: reqLeaves, blindKeys: [vRefund.alice_refund_pub] },
      eBytes,
    );
    expect(out.spendInfo.E).toBeDefined();
    const si = {
      E: out.spendInfo.E,
      K: out.spendInfo.K,
      u: out.spendInfo.u,
      tree: out.spendInfo.tree,
    };
    expect(() => verifyNutrootRequestTree(numsOptB, si)).not.toThrow();
    expect(() => verifyNutrootRequestTree(numsOptB, { ...si, E: undefined })).toThrow(
      /missing the ephemeral/,
    );
  });
});

describe('validation fails closed (constructor and verifier guards)', () => {
  const pubOf = (n: number) =>
    bytesToHex(secp256k1.getPublicKey(numberToBytesBE(BigInt(n), 32), true));
  const P1 = pubOf(11);
  const P2 = pubOf(12);
  const K1 = numberToBytesBE(11n, 32);
  const ORDER = secp256k1.Point.Fn.ORDER;

  test('tlvRecord rejects invalid types and oversized values', () => {
    expect(() => tlvRecord(-1, new Uint8Array(1))).toThrow(/Invalid TLV type/);
    expect(() => tlvRecord(256, new Uint8Array(1))).toThrow(/Invalid TLV type/);
    expect(() => tlvRecord(1.5, new Uint8Array(1))).toThrow(/Invalid TLV type/);
    expect(() => tlvRecord(1, new Uint8Array(0x10000))).toThrow(/too long/);
  });

  test('serializeNutrootLeaf rejects malformed leaves', () => {
    const base: Extract<NutrootLeaf, { type: 'threshold' }> = {
      type: 'threshold',
      n: 1,
      keys: [P1],
    };
    // @ts-expect-error not a leaf type
    expect(() => serializeNutrootLeaf({ ...base, type: 'weird' })).toThrow(/Unknown leaf type/);
    expect(() => serializeNutrootLeaf({ ...base, n: 0 })).toThrow(/Invalid threshold/);
    expect(() => serializeNutrootLeaf({ ...base, n: 1.5 })).toThrow(/Invalid threshold/);
    expect(() => serializeNutrootLeaf({ ...base, n: 256 })).toThrow(/Invalid threshold/);
    expect(() => serializeNutrootLeaf({ ...base, keys: [] })).toThrow(/at least one key/);
    expect(() => serializeNutrootLeaf({ ...base, keys: ['aabb'] })).toThrow(/33 bytes/);
    expect(() => serializeNutrootLeaf({ type: 'after', n: 1, keys: [P1], time: -1 })).toThrow(
      /unix time/,
    );
    expect(() => serializeNutrootLeaf({ type: 'after', n: 1, keys: [P1], time: 1.5 })).toThrow(
      /unix time/,
    );
    expect(() =>
      serializeNutrootLeaf({ type: 'hashlock', n: 1, keys: [P1], hash: 'aabb' }),
    ).toThrow(/32-byte hash/);
    // A hash on a leaf type that has no hash semantics is a foreign field, not decoration.
    // @ts-expect-error a threshold leaf has no hash
    expect(() => serializeNutrootLeaf({ ...base, hash: '00'.repeat(32) })).toThrow(
      /must not carry a hash/,
    );
    // @ts-expect-error an after leaf needs its time
    expect(() => serializeNutrootLeaf({ type: 'after', n: 1, keys: [P1] })).toThrow(/unix time/);
  });

  test('serializeNutrootLeaf enforces the 512-byte body cap', () => {
    const keys = Array.from({ length: 16 }, (_, i) => pubOf(i + 1));
    expect(() => serializeNutrootLeaf({ type: 'threshold', n: 1, keys })).toThrow(/512 bytes/);
  });

  test('parseNutrootLeaf rejects structurally broken bodies', () => {
    expect(() => parseNutrootLeaf(new Uint8Array([0x00]))).toThrow(/too short/);
    const body = (fields: Uint8Array[]) =>
      new Uint8Array([0x00, 0x01, ...fields.flatMap((f) => [...f])]);
    const nRec = tlvRecord(0x02, new Uint8Array([1]));
    const keysRec = tlvRecord(0x04, hexToBytes(P1));
    // n must be exactly one nonzero byte.
    expect(() => parseNutrootLeaf(body([tlvRecord(0x02, new Uint8Array([0])), keysRec]))).toThrow(
      /Invalid threshold/,
    );
    expect(() =>
      parseNutrootLeaf(body([tlvRecord(0x02, new Uint8Array([0, 1])), keysRec])),
    ).toThrow(/Invalid threshold/);
    expect(() => parseNutrootLeaf(body([nRec]))).toThrow(/missing required n or keys/);
    expect(() => parseNutrootLeaf(body([keysRec]))).toThrow(/missing required n or keys/);
    // after (0x02) without time; hashlock (0x03) without hash; hash of the wrong width.
    const afterBody = new Uint8Array([0x00, 0x02, ...nRec, ...keysRec]);
    expect(() => parseNutrootLeaf(afterBody)).toThrow(/missing time/);
    const hashlockBody = new Uint8Array([0x00, 0x03, ...nRec, ...keysRec]);
    expect(() => parseNutrootLeaf(hashlockBody)).toThrow(/missing hash/);
    const shortHash = tlvRecord(0x08, new Uint8Array(31));
    expect(() =>
      parseNutrootLeaf(new Uint8Array([0x00, 0x03, ...nRec, ...keysRec, ...shortHash])),
    ).toThrow(/32 bytes/);
  });

  test('merkle helpers reject empty trees and out-of-range indices', () => {
    expect(() => nutrootMerkleRoot([])).toThrow(/zero leaves/);
    const hashes = [nutrootLeafHash(serializeNutrootLeaf({ type: 'threshold', n: 1, keys: [P1] }))];
    expect(() => nutrootMerklePath(hashes, 1)).toThrow(/out of range/);
    expect(() => nutrootMerklePath(hashes, -1)).toThrow(/out of range/);
  });

  test('tweak functions validate their key material', () => {
    expect(() => nutrootTweakPubkey(new Uint8Array(32))).toThrow(/33 bytes/);
    expect(() => nutrootTweakSeckey(new Uint8Array(31))).toThrow(/32 bytes/);
    expect(() => nutrootTweakSeckey(new Uint8Array(32))).toThrow(/Invalid secret key/);
    expect(() => nutrootTweakSeckey(numberToBytesBE(ORDER, 32))).toThrow(/Invalid secret key/);
  });

  test('verifyNutrootCommitment requires a 33-byte secret', () => {
    expect(() =>
      verifyNutrootCommitment(new Uint8Array(32), hexToBytes(P1), new Uint8Array(2), []),
    ).toThrow(/33 bytes/);
  });

  test('numsOffsetKey requires a valid scalar', () => {
    expect(() => numsOffsetKey(new Uint8Array(32))).toThrow(/valid scalar/);
    expect(() => numsOffsetKey(numberToBytesBE(ORDER, 32))).toThrow(/valid scalar/);
  });

  test('buildNutrootSecret requires at least one leaf', () => {
    expect(() => buildNutrootSecret(P1, [])).toThrow(/at least one leaf/);
  });

  test('selectLeafSignatures returns signatures in leaf key order', () => {
    const digest = sha256(utf8ToBytes('digest'));
    const leaf: NutrootLeaf = { type: 'threshold', n: 2, keys: [P1, P2] };
    const sig1 = bytesToHex(schnorr.sign(digest, K1));
    const sig2 = bytesToHex(schnorr.sign(digest, numberToBytesBE(12n, 32)));
    expect(selectLeafSignatures(leaf, digest, [sig2, sig1])).toEqual([sig1, sig2]);
    expect(selectRequiredLeafSignatures(leaf, digest, [sig2, '00'.repeat(64), sig1])).toEqual([
      sig1,
      sig2,
    ]);
  });

  test('countLeafSigners counts distinct satisfied keys, skipping garbage signatures', () => {
    const leaf: NutrootLeaf = { type: 'threshold', n: 1, keys: [P1] };
    const digest = sha256(utf8ToBytes('digest'));
    const sig = bytesToHex(schnorr.sign(digest, K1));
    expect(countLeafSigners(leaf, digest, ['not-hex!', sig])).toBe(1);
    expect(countLeafSigners(leaf, digest, ['not-hex!'])).toBe(0);
  });

  test('verifyNutrootSpendInfo rejects malformed secrets and key material', () => {
    const built = buildNutrootSecret(P1, [{ type: 'threshold', n: 1, keys: [P2] }]);
    expect(() => verifyNutrootSpendInfo('zz', {})).toThrow();
    expect(() => verifyNutrootSpendInfo('00'.repeat(33), {})).toThrow(/not a 33-byte point/);
    expect(() => verifyNutrootSpendInfo(built.secret, { k: 'zz' })).toThrow(
      /not a valid private key/,
    );
    expect(() =>
      verifyNutrootSpendInfo(built.secret, { k: bytesToHex(K1), K: '00'.repeat(33) }),
    ).toThrow(/33-byte point/);
    // K alone must be 33 bytes before any reconstruction is attempted.
    expect(() =>
      verifyNutrootSpendInfo(built.secret, { K: 'aabb', tree: built.spendInfo.tree }),
    ).toThrow(/33 bytes/);
  });

  test('verifyNutrootSpendInfo checks a receiver-keyed disclosure reconstructs the secret', () => {
    const keyed = deriveReceiverKeyedNutrootSecret({
      receiverKey: P1,
      leaves: [{ type: 'threshold', n: 1, keys: [P2] }],
    });
    // Faithful disclosure passes as receiver-keyed.
    expect(() =>
      verifyNutrootSpendInfo(keyed.secret, {
        E: keyed.spendInfo.E,
        K: keyed.spendInfo.K,
        tree: keyed.spendInfo.tree,
      }),
    ).not.toThrow();
    // A substituted internal key no longer reconstructs the secret.
    expect(() =>
      verifyNutrootSpendInfo(keyed.secret, {
        E: keyed.spendInfo.E,
        K: P2,
        tree: keyed.spendInfo.tree,
      }),
    ).toThrow(/does not reconstruct/);
    expect(() =>
      verifyNutrootSpendInfo(keyed.secret, {
        E: keyed.spendInfo.E,
        K: 'aabb',
        tree: keyed.spendInfo.tree,
      }),
    ).toThrow(/33 bytes/);
  });

  test('verifyNutrootSpendInfo checks a K disclosed beside E when no tree is sent', () => {
    const bare = deriveReceiverKeyedNutrootSecret({ receiverKey: P1 });
    const E = bare.spendInfo.E;
    // A bare receiver-keyed secret is its internal key.
    expect(() => verifyNutrootSpendInfo(bare.secret, { E, K: bare.secret })).not.toThrow();
    // A disclosed key may also commit by its empty tweak.
    const tweaked = bytesToHex(nutrootTweakPubkey(hexToBytes(P2)));
    expect(() => verifyNutrootSpendInfo(tweaked, { E, K: P2 })).not.toThrow();
    expect(() => verifyNutrootSpendInfo(bare.secret, { E, K: P2 })).toThrow(/does not commit/);
    expect(() => verifyNutrootSpendInfo(bare.secret, { E, K: 'aabb' })).toThrow(/33 bytes/);
    // Without K there is nothing to check until trial-match.
    expect(() => verifyNutrootSpendInfo(bare.secret, { E })).not.toThrow();
  });

  test('verifyNutrootRequestTree rejects malformed ephemerals, offsets and phantom trees', () => {
    const keyed = deriveReceiverKeyedNutrootSecret({ receiverKey: P1 });
    expect(() => verifyNutrootRequestTree({ receiverKey: P1 }, { E: 'zz' })).toThrow(
      /33-byte point/,
    );
    expect(() =>
      verifyNutrootRequestTree({ receiverKey: NUTROOT_NUMS_KEY }, { K: NUTROOT_NUMS_KEY, u: 'zz' }),
    ).toThrow(/32-byte scalar/);
    // A tree disclosed on a request that asked for none is extra spend power.
    expect(() =>
      verifyNutrootRequestTree(
        { receiverKey: P1 },
        { E: keyed.spendInfo.E, tree: ['00'.repeat(40)] },
      ),
    ).toThrow(/none was requested/);
    // The bare faithful payment: nothing requested, nothing disclosed.
    expect(() =>
      verifyNutrootRequestTree({ receiverKey: P1 }, { E: keyed.spendInfo.E }),
    ).not.toThrow();
  });

  test('recoverReceiverKeyedSecretKey returns undefined on undecodable inputs', () => {
    expect(recoverReceiverKeyedSecretKey(P1, 'zz', bytesToHex(K1))).toBeUndefined();
  });
});

describe('rejection vectors (NUT-00, NUT-10, NUT-18)', () => {
  const v = vectors.rejections;

  test.each(Object.entries(v.leaves))('leaf %s is malformed', (_name, leaf) => {
    expect(() => parseNutrootLeaf(hexToBytes(leaf))).toThrow();
  });

  test('a key-path witness with an unknown or null member is refused', () => {
    const { secret, input_digest, valid, unknown_member, null_member } = v.witnesses.key_path;
    const digest = hexToBytes(input_digest);
    expect(verifyTransactionInputWitness(digest, secret, valid)).toBe(true);
    expect(verifyTransactionInputWitness(digest, secret, unknown_member)).toBe(false);
    expect(verifyTransactionInputWitness(digest, secret, null_member)).toBe(false);
  });

  test('script-path signatures out of key order, repeating a key, or with an entry that does not verify, are refused', () => {
    const { input_digest, threshold_2of2, threshold_1of2 } = v.witnesses.script_path_signatures;
    const accepts = (c: { leaf: string; script_digest: string }, signatures: string[]) => {
      const leaf = parseNutrootLeaf(hexToBytes(c.leaf)) as NutrootConditionLeaf;
      const digest = nutrootScriptDigest(hexToBytes(input_digest), hexToBytes(c.leaf));
      expect(bytesToHex(digest)).toBe(c.script_digest);
      // NUT-10: every entry valid, one per listed key, in key order, and at least n of them.
      const selected = selectLeafSignatures(leaf, digest, signatures);
      return selected.length >= leaf.n && selected.join() === signatures.join();
    };
    expect(accepts(threshold_2of2, threshold_2of2.valid_keys3_4)).toBe(true);
    expect(accepts(threshold_2of2, threshold_2of2.invalid_out_of_order)).toBe(false);
    expect(accepts(threshold_2of2, threshold_2of2.invalid_repeated_key)).toBe(false);
    expect(accepts(threshold_1of2, threshold_1of2.valid_key3)).toBe(true);
    expect(accepts(threshold_1of2, threshold_1of2.valid_key4)).toBe(true);
    expect(accepts(threshold_1of2, threshold_1of2.invalid_entry_does_not_verify)).toBe(false);
  });

  test('a script-path signature over the input digest does not verify', () => {
    const { input_digest, script_digest, witness } = v.witnesses.script_path_signs_input_digest;
    const leaf = hexToBytes(witness.leaf);
    expect(bytesToHex(nutrootScriptDigest(hexToBytes(input_digest), leaf))).toBe(script_digest);
    const { keys } = parseNutrootLeaf(leaf) as NutrootConditionLeaf;
    const key = hexToBytes(keys[0]).subarray(1);
    const signature = hexToBytes(witness.signatures[0]);
    expect(schnorr.verify(signature, hexToBytes(input_digest), key)).toBe(true);
    expect(schnorr.verify(signature, hexToBytes(script_digest), key)).toBe(false);
  });

  test.each(Object.entries(v.spend_info))('spend info %s is refused', (_name, entry) => {
    expect(() => verifyNutrootSpendInfo(entry.secret, entry.spend_info)).toThrow();
  });

  test("a payer's own key in a blind-me slot is caught only by that key's owner", () => {
    const { request, owner_privkey, secret, spend_info } = v.nut18_substituted_key;
    const option = {
      receiverKey: request.k,
      leaves: request.l.map(parseNutrootLeafHex),
      blindKeys: request.b,
    };
    // The proof reconstructs and the tree matches one-to-one, so a checker without the key passes it.
    expect(() => verifyNutrootSpendInfo(secret, spend_info)).not.toThrow();
    expect(() => verifyNutrootRequestTree(option, spend_info)).not.toThrow();
    expect(() => verifyNutrootRequestTree(option, spend_info, [owner_privkey])).toThrow(
      /owned blind-me leaf keys/,
    );
  });
});
