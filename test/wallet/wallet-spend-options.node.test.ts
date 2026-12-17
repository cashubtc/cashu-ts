import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';
import { test, describe, expect } from 'vitest';

import {
  Amount,
  Wallet,
  createHTLCHash,
  createHTLCsecret,
  createP2PKsecret,
  signP2PKProof,
} from '../../src';
import { deriveP2BKBlindedPubkeys } from '../../src/crypto/NUT28';
import {
  buildNutrootSecret,
  numsOffsetKey,
  deriveReceiverKeyedSecret,
  isConditionLeaf,
  nutrootLeafHash,
  nutrootMerkleRoot,
  nutrootTweakPubkey,
  serializeNutrootLeaf,
  type NutrootLeaf,
} from '../../src/crypto/nutroot';
import type { Proof, SpendInfo } from '../../src/model/types';

import { mint, useTestServer } from './_setup';

useTestServer();

const V3_KEYSET = '02' + 'ab'.repeat(32);
const LEGACY_KEYSET = `00${'11'.repeat(16)}`;
const priv = (seed: number) => bytesToHex(new Uint8Array(32).fill(seed));
const pub = (seed: number) => bytesToHex(secp256k1.getPublicKey(hexToBytes(priv(seed)), true));

const ALICE = 1;
const BOB = 2;
const STRANGER = 9;

/**
 * A v3 proof with the given secret and spend info. `C` is never inspected here.
 */
const v3Proof = (secret: string, spend_info?: SpendInfo): Proof => ({
  id: V3_KEYSET,
  amount: Amount.from(8),
  secret,
  C: 'aa'.repeat(48),
  ...(spend_info && { spend_info }),
});

// spendOptions is offline, so nothing here needs a loaded mint.
const wallet = () => new Wallet(mint);
// Most tests here judge a single proof.
const spendOptions = (
  proof: Proof,
  opts?: { privkey?: string | string[]; now?: number; preimage?: string },
) => wallet().spendOptions([proof], opts)[0];

/**
 * A pre-v3 proof with the given secret.
 */
const legacy = (secret: string, extra?: Partial<Proof>): Proof => ({
  id: LEGACY_KEYSET,
  amount: Amount.from(8),
  secret,
  C: 'aa'.repeat(33),
  ...extra,
});

describe('wallet.spendOptions: the key path', () => {
  test('rejects anything that is not a v3 point secret', async () => {
    // On a v3 keyset the secret must be a point: anything else is not a proof this mint issued.
    expect(() => spendOptions(v3Proof('deadbeef'))).toThrow(/nutroot secrets/);
    expect(() =>
      spendOptions(v3Proof(JSON.stringify(['P2PK', { nonce: '', data: pub(1) }]))),
    ).toThrow(/nutroot secrets/);
    expect(() => spendOptions(v3Proof(`02${'ff'.repeat(32)}`))).toThrow(/nutroot secrets/);
  });

  test('finds a bearer key, and reports none when the spend info is empty', async () => {
    const k = priv(ALICE);
    const bare = v3Proof(pub(ALICE), { k });
    expect(spendOptions(bare)).toEqual({
      canSpendKeyPath: true,
      keyPathHeldBy: 'bearer',
      noOtherSpenderUntil: 0,
      script: [],
      spendable: true,
    });
    // Same proof with no spend info at all, and no seed to derive from: nothing to spend with.
    expect(spendOptions(v3Proof(pub(ALICE)))).toEqual({
      canSpendKeyPath: false,
      keyPathHeldBy: 'other',
      noOtherSpenderUntil: 0,
      script: [],
      spendable: false,
      blockedBy: 'not-keyed-to-you',
    });
    // A bearer key that does not match the secret is not a key path.
    expect(spendOptions(v3Proof(pub(BOB), { k }))).toEqual({
      canSpendKeyPath: false,
      keyPathHeldBy: 'other',
      noOtherSpenderUntil: 0,
      script: [],
      spendable: false,
      blockedBy: 'not-keyed-to-you',
    });
  });

  test('trial-matches a receiver-keyed proof against the keys supplied', async () => {
    const out = deriveReceiverKeyedSecret({ receiverKey: pub(BOB) });
    const proof = v3Proof(out.secret, { E: out.spendInfo.E });
    expect(spendOptions(proof, { privkey: priv(BOB) }).canSpendKeyPath).toBe(true);
    expect(spendOptions(proof, { privkey: priv(STRANGER) }).canSpendKeyPath).toBe(false);
    expect(spendOptions(proof).canSpendKeyPath).toBe(false);
  });
});

describe('wallet.spendOptions: the script path', () => {
  const threshold = (keys: string[], n = 1): NutrootLeaf => ({ type: 'threshold', n, keys });
  const after = (time: number, keys: string[]): NutrootLeaf => ({
    type: 'after',
    n: 1,
    keys,
    time,
  });
  const hashlock = (keys: string[]): NutrootLeaf => ({
    type: 'hashlock',
    n: 1,
    keys,
    hash: 'bb'.repeat(32),
  });

  /**
   * A locked proof over `leaves`, disclosed with its internal key.
   */
  const locked = (leaves: NutrootLeaf[], internalSeed = BOB) => {
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(pub(internalSeed), leaves);
    return v3Proof(secret, { K: pub(internalSeed), tree });
  };

  test('a leaf whose key the wallet holds is satisfiable', async () => {
    const proof = locked([threshold([pub(ALICE)])]);
    const { script } = spendOptions(proof, { privkey: priv(ALICE) });
    expect(script).toHaveLength(1);
    expect(script[0]).toMatchObject({ leafIndex: 0, satisfiable: true });
    expect(script[0].blockedBy).toBeUndefined();
    // The inspection surface reports which keys matched, never the scalars themselves.
    expect(script[0].heldKeys).toEqual([{ keyIndex: 0, pubkey: pub(ALICE), blinded: false }]);
    expect(script[0].leaf).toEqual(threshold([pub(ALICE)]));
  });

  test('a stranger holds no keys and the leaf is blocked on the threshold', async () => {
    const proof = locked([threshold([pub(ALICE)])]);
    const { script } = spendOptions(proof, { privkey: priv(STRANGER) });
    expect(script[0]).toMatchObject({ satisfiable: false, blockedBy: 'threshold', heldKeys: [] });
  });

  test('a 2-of-2 leaf with one key held is blocked on the threshold', async () => {
    const proof = locked([threshold([pub(ALICE), pub(BOB)], 2)]);
    const { script } = spendOptions(proof, { privkey: priv(ALICE) });
    expect(script[0]).toMatchObject({ satisfiable: false, blockedBy: 'threshold' });
    expect(script[0].heldKeys).toHaveLength(1);
    // Both keys held: the threshold is met.
    const both = spendOptions(proof, { privkey: [priv(ALICE), priv(BOB)] });
    expect(both.script[0].satisfiable).toBe(true);
  });

  test('duplicate copies of one private key count as one threshold signer', async () => {
    const proof = locked([threshold([pub(ALICE), pub(BOB)], 2)]);
    const { script } = spendOptions(proof, {
      privkey: [priv(ALICE), priv(ALICE)],
    });
    expect(script[0]).toMatchObject({ satisfiable: false, blockedBy: 'threshold' });
    expect(script[0].heldKeys).toEqual([{ keyIndex: 0, pubkey: pub(ALICE), blinded: false }]);
  });

  test('a locktime blocks until it passes, and reports when that is', async () => {
    const unlockAt = 4102444800; // 2100-01-01
    const proof = locked([after(unlockAt, [pub(ALICE)])]);
    const before = spendOptions(proof, { privkey: priv(ALICE), now: unlockAt - 1 });
    expect(before.script[0]).toMatchObject({
      satisfiable: false,
      blockedBy: 'locktime',
      availableAt: unlockAt,
    });
    const at = spendOptions(proof, { privkey: priv(ALICE), now: unlockAt });
    expect(at.script[0]).toMatchObject({ satisfiable: true, availableAt: unlockAt });
    // A locktime that has passed but whose key is missing falls through to the threshold.
    const stranger = spendOptions(proof, {
      privkey: priv(STRANGER),
      now: unlockAt,
    });
    expect(stranger.script[0].blockedBy).toBe('threshold');
  });

  test('a hashlock short on keys reports the threshold, not the preimage', async () => {
    // leaf.type already says a preimage is needed; the key shortfall is the
    // information the caller cannot read off the leaf itself.
    const proof = locked([hashlock([pub(ALICE)])]);
    const { script } = spendOptions(proof, { privkey: priv(STRANGER) });
    expect(script[0]).toMatchObject({ satisfiable: false, blockedBy: 'threshold' });
  });

  test('a hashlock always needs a preimage, even holding the key', async () => {
    const proof = locked([hashlock([pub(ALICE)])]);
    const { script } = spendOptions(proof, { privkey: priv(ALICE) });
    expect(script[0]).toMatchObject({ satisfiable: false, blockedBy: 'preimage' });
    expect(script[0].heldKeys).toHaveLength(1); // the key is still reported, for the caller's plan
  });

  test('a preimage opens the hashlock it matches, once the keys are covered', async () => {
    const { hash, preimage } = createHTLCHash();
    const proof = locked([{ type: 'hashlock', n: 1, keys: [pub(ALICE)], hash }]);
    const open = spendOptions(proof, { privkey: priv(ALICE), preimage });
    expect(open.spendable).toBe(true);
    expect(open.script[0]).toEqual(expect.objectContaining({ satisfiable: true }));
    expect(open.script[0].blockedBy).toBeUndefined();
    // The key shortfall still reports first, and a preimage for another hash opens nothing.
    const stranger = spendOptions(proof, { privkey: priv(STRANGER), preimage });
    expect(stranger.script[0]).toMatchObject({ satisfiable: false, blockedBy: 'threshold' });
    const wrong = spendOptions(proof, { privkey: priv(ALICE), preimage: 'ab'.repeat(32) });
    expect(wrong).toMatchObject({ spendable: false, blockedBy: 'preimage' });
    expect(() => spendOptions(proof, { preimage: 'not-hex' })).toThrow(/64 hex/);
  });

  test('leaves are reported in tree order, each judged on its own', async () => {
    const unlockAt = 4102444800;
    const proof = locked([
      threshold([pub(ALICE)]),
      after(unlockAt, [pub(BOB)]),
      hashlock([pub(ALICE)]),
    ]);
    const { script } = spendOptions(proof, {
      privkey: [priv(ALICE), priv(BOB)],
      now: unlockAt - 1,
    });
    expect(script.map((s) => s.leafIndex)).toEqual([0, 1, 2]);
    expect(script.map((s) => s.satisfiable)).toEqual([true, false, false]);
    expect(script.map((s) => s.blockedBy)).toEqual([undefined, 'locktime', 'preimage']);
  });

  test('a blinded leaf key is found at its slot and reported as blinded', async () => {
    const out = deriveReceiverKeyedSecret({
      receiverKey: pub(BOB),
      leaves: [threshold([pub(ALICE)])],
      blindKeys: [pub(ALICE)],
    });
    const proof = v3Proof(out.secret, { E: out.spendInfo.E, tree: out.spendInfo.tree });
    const { canSpendKeyPath, script } = spendOptions(proof, {
      privkey: [priv(ALICE), priv(BOB)],
    });
    expect(canSpendKeyPath).toBe(true); // Bob's key path, over the disclosed tree
    expect(script[0].satisfiable).toBe(true);
    expect(script[0].heldKeys[0].blinded).toBe(true);
    // The reported key is the on-tree blinded form, not Alice's verbatim pubkey.
    expect(script[0].heldKeys[0].pubkey).not.toBe(pub(ALICE));
  });

  test('keyed proofs in one call report as each would alone', async () => {
    const blindLeaf = (seed: number) => {
      const out = deriveReceiverKeyedSecret(
        { receiverKey: pub(BOB), leaves: [threshold([pub(ALICE)])], blindKeys: [pub(ALICE)] },
        new Uint8Array(32).fill(seed),
      );
      return v3Proof(out.secret, { E: out.spendInfo.E, tree: out.spendInfo.tree });
    };
    const keyed = deriveReceiverKeyedSecret({ receiverKey: pub(BOB) });
    const proofs = [
      blindLeaf(5),
      blindLeaf(6),
      v3Proof(keyed.secret, { E: keyed.spendInfo.E }),
      locked([threshold([pub(ALICE)])]),
      locked([threshold([pub(STRANGER)])]),
    ];
    const opts = { privkey: [priv(STRANGER + 1), priv(ALICE), priv(BOB)] };
    const batch = wallet().spendOptions(proofs, opts);
    expect(batch).toEqual(proofs.map((p) => spendOptions(p, opts)));
    expect(batch.map((o) => [o.canSpendKeyPath, o.spendable])).toEqual([
      [true, true],
      [true, true],
      [true, true],
      [false, true],
      [false, false],
    ]);
  });

  test('a commit leaf is reported as commit, satisfiable by no one', async () => {
    const commit: NutrootLeaf = { type: 'commit', hash: 'cc'.repeat(32) };
    const proof = locked([threshold([pub(ALICE)]), commit]);
    const alice = spendOptions(proof, { privkey: priv(ALICE) });
    expect(alice.spendable).toBe(true);
    expect(alice.script[1]).toEqual({
      leafIndex: 1,
      leaf: commit,
      heldKeys: [],
      satisfiable: false,
      blockedBy: 'commit',
    });
    expect(spendOptions(proof, { privkey: priv(STRANGER) })).toMatchObject({
      spendable: false,
      blockedBy: 'not-keyed-to-you',
    });
  });

  test('a leaf of an unknown type is reported, never as spendable', async () => {
    // Leaf type 0x7f is not in the registry. Its keys are ALICE's, which must count for nothing.
    const unknown = serializeNutrootLeaf(threshold([pub(ALICE)]));
    unknown[1] = 0x7f;
    const tree = [bytesToHex(unknown)];
    const root = nutrootMerkleRoot([nutrootLeafHash(unknown)]);
    const secret = bytesToHex(nutrootTweakPubkey(hexToBytes(pub(BOB)), root));
    const report = spendOptions(v3Proof(secret, { K: pub(BOB), tree }), { privkey: priv(ALICE) });
    expect(report).toMatchObject({ spendable: false, blockedBy: 'not-keyed-to-you' });
    expect(report.script).toEqual([
      {
        leafIndex: 0,
        leaf: { type: 'unknown', version: 0, leafType: 0x7f },
        heldKeys: [],
        satisfiable: false,
        blockedBy: 'unknown',
      },
    ]);
    // The guard narrows what spendOptions returns: an unknown leaf has no keys to read.
    expect(report.script.map((o) => o.leaf).filter(isConditionLeaf)).toEqual([]);
  });

  test('a malformed known leaf still throws', async () => {
    const bad = bytesToHex(serializeNutrootLeaf(threshold([pub(ALICE)]))).slice(0, -2);
    const proof = v3Proof(pub(BOB), { K: pub(BOB), tree: [bad] });
    expect(() => spendOptions(proof, { privkey: priv(ALICE) })).toThrow();
  });
});

describe('wallet.spendOptions: the verdict', () => {
  const threshold = (keys: string[], n = 1): NutrootLeaf => ({ type: 'threshold', n, keys });
  const after = (time: number, keys: string[]): NutrootLeaf => ({
    type: 'after',
    n: 1,
    keys,
    time,
  });
  const locked = (leaves: NutrootLeaf[]) => {
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(pub(BOB), leaves);
    return v3Proof(secret, { K: pub(BOB), tree });
  };
  const unlockAt = 4102444800;

  test('a proof keyed to someone else is not-keyed-to-you, whatever its tree says', async () => {
    // The payer-clawback shape: derived to the payer's own key, presented as a payment.
    const out = deriveReceiverKeyedSecret({ receiverKey: pub(STRANGER) });
    const theirs = v3Proof(out.secret, { E: out.spendInfo.E });
    expect(spendOptions(theirs, { privkey: priv(ALICE) })).toMatchObject({
      spendable: false,
      blockedBy: 'not-keyed-to-you',
    });
    // A stranger's refund leaf is not "unlocks later" for a wallet holding none of its keys.
    const refundable = locked([threshold([pub(STRANGER)]), after(unlockAt, [pub(STRANGER)])]);
    const v = spendOptions(refundable, { privkey: priv(ALICE), now: unlockAt - 1 });
    expect(v).toMatchObject({ spendable: false, blockedBy: 'not-keyed-to-you' });
    expect(v.availableAt).toBeUndefined();
  });

  test('a covered leaf waiting on its locktime reports when', async () => {
    const proof = locked([threshold([pub(STRANGER)]), after(unlockAt, [pub(ALICE)])]);
    const before = spendOptions(proof, { privkey: priv(ALICE), now: unlockAt - 1 });
    expect(before).toMatchObject({
      spendable: false,
      blockedBy: 'locktime',
      availableAt: unlockAt,
    });
    const at = spendOptions(proof, { privkey: priv(ALICE), now: unlockAt });
    expect(at).toMatchObject({ spendable: true });
    expect(at.blockedBy).toBeUndefined();
  });

  test('a key shortfall is threshold, a covered hashlock is preimage', async () => {
    const short = locked([threshold([pub(ALICE), pub(STRANGER)], 2)]);
    expect(spendOptions(short, { privkey: priv(ALICE) })).toMatchObject({
      spendable: false,
      blockedBy: 'threshold',
    });
    const htlc = locked([{ type: 'hashlock', n: 1, keys: [pub(ALICE)], hash: 'bb'.repeat(32) }]);
    expect(spendOptions(htlc, { privkey: priv(ALICE) })).toMatchObject({
      spendable: false,
      blockedBy: 'preimage',
    });
  });
});

describe('wallet.spendOptions: legacy and bearer proofs', () => {
  const unlockAt = 4102444800;

  test('an unlocked bearer proof spends as it stands', async () => {
    expect(spendOptions(legacy('plain-secret'))).toEqual({
      canSpendKeyPath: true,
      keyPathHeldBy: 'bearer',
      noOtherSpenderUntil: 0,
      script: [],
      spendable: true,
    });
    // A legacy secret that happens to look like a point is still a plain secret.
    expect(spendOptions(legacy(pub(STRANGER))).spendable).toBe(true);
  });

  test('an unknown NUT-10 kind throws rather than being reported as spendable', async () => {
    const secret = JSON.stringify(['FOO', { nonce: 'ab', data: 'cd' }]);
    expect(() => spendOptions(legacy(secret))).toThrow(/kind/i);
  });

  test('a P2PK lock is one threshold leaf, matched across parity', async () => {
    const proof = legacy(createP2PKsecret(pub(ALICE)));
    const mine = spendOptions(proof, { privkey: priv(ALICE) });
    expect(mine).toMatchObject({ canSpendKeyPath: false, spendable: true });
    expect(mine.script).toEqual([
      {
        leafIndex: 0,
        leaf: { type: 'threshold', n: 1, keys: [pub(ALICE)] },
        heldKeys: [{ keyIndex: 0, pubkey: pub(ALICE), blinded: false }],
        satisfiable: true,
      },
    ]);
    expect(spendOptions(proof, { privkey: priv(STRANGER) })).toMatchObject({
      spendable: false,
      blockedBy: 'not-keyed-to-you',
    });
    // An x-only import (any nostr key) may hold the other parity's scalar for the published point.
    const flipped = (pub(ALICE).startsWith('02') ? '03' : '02') + pub(ALICE).slice(2);
    const twin = spendOptions(legacy(createP2PKsecret(flipped)), {
      privkey: priv(ALICE),
    });
    expect(twin.spendable).toBe(true);
    expect(twin.script[0].heldKeys[0].pubkey).toBe(flipped);
  });

  test('a locktime with refund keys is an after leaf at index 1', async () => {
    const secret = createP2PKsecret(pub(ALICE), [
      ['locktime', String(unlockAt)],
      ['refund', pub(BOB)],
    ]);
    const proof = legacy(secret);
    // NUT-11 expires after the locktime, so the refund leaf opens one second past it.
    const bob = spendOptions(proof, { privkey: priv(BOB), now: unlockAt });
    expect(bob.script.map((o) => o.leaf)).toEqual([
      { type: 'threshold', n: 1, keys: [pub(ALICE)] },
      { type: 'after', n: 1, keys: [pub(BOB)], time: unlockAt + 1 },
    ]);
    expect(bob).toMatchObject({
      spendable: false,
      blockedBy: 'locktime',
      availableAt: unlockAt + 1,
    });
    expect(spendOptions(proof, { privkey: priv(BOB), now: unlockAt + 1 }).spendable).toBe(true);
    // Alice's main path is live on both sides of the locktime.
    expect(spendOptions(proof, { privkey: priv(ALICE), now: unlockAt }).spendable).toBe(true);
  });

  test('a locktime with no refund keys unlocks for anyone', async () => {
    const proof = legacy(createP2PKsecret(pub(ALICE), [['locktime', String(unlockAt)]]));
    const before = spendOptions(proof, { privkey: priv(STRANGER), now: unlockAt });
    expect(before).toMatchObject({
      spendable: false,
      blockedBy: 'locktime',
      availableAt: unlockAt + 1,
    });
    expect(before.script[1].leaf).toEqual({ type: 'after', n: 0, keys: [], time: unlockAt + 1 });
    const after = spendOptions(proof, { now: unlockAt + 1 });
    expect(after).toMatchObject({ spendable: true });
    expect(after.script[1].satisfiable).toBe(true);
  });

  test('refund keys without a locktime are inert: only the main keys spend', async () => {
    const proof = legacy(createP2PKsecret(pub(ALICE), [['refund', pub(STRANGER)]]));
    const mine = spendOptions(proof, { privkey: priv(ALICE) });
    expect(mine.spendable).toBe(true);
    expect(mine.script).toHaveLength(1);
    expect(spendOptions(proof, { privkey: priv(STRANGER) })).toMatchObject({
      spendable: false,
      blockedBy: 'not-keyed-to-you',
    });
  });

  test('a multisig short on keys is threshold', async () => {
    const secret = createP2PKsecret(pub(ALICE), [
      ['pubkeys', pub(BOB)],
      ['n_sigs', '2'],
    ]);
    expect(spendOptions(legacy(secret), { privkey: priv(ALICE) })).toMatchObject({
      spendable: false,
      blockedBy: 'threshold',
    });
    const both = spendOptions(legacy(secret), {
      privkey: [priv(ALICE), priv(BOB)],
    });
    expect(both.spendable).toBe(true);
    expect(both.script[0].heldKeys.map((k) => k.keyIndex)).toEqual([0, 1]);
  });

  test('an HTLC is a hashlock leaf, keyed or not', async () => {
    const hash = 'cd'.repeat(32);
    const keyed = legacy(createHTLCsecret(hash, [['pubkeys', pub(ALICE)]]));
    const mine = spendOptions(keyed, { privkey: priv(ALICE) });
    expect(mine.script[0].leaf).toEqual({ type: 'hashlock', n: 1, keys: [pub(ALICE)], hash });
    expect(mine).toMatchObject({ spendable: false, blockedBy: 'preimage' });
    expect(spendOptions(keyed, { privkey: priv(STRANGER) })).toMatchObject({
      blockedBy: 'not-keyed-to-you',
    });
    // Keyless: the preimage alone spends it.
    const keyless = spendOptions(legacy(createHTLCsecret(hash)));
    expect(keyless.script[0].leaf).toEqual({ type: 'hashlock', n: 0, keys: [], hash });
    expect(keyless).toMatchObject({ spendable: false, blockedBy: 'preimage' });
  });

  test('a preimage opens the HTLC it matches', async () => {
    const { hash, preimage } = createHTLCHash();
    const keyed = legacy(createHTLCsecret(hash, [['pubkeys', pub(ALICE)]]));
    expect(spendOptions(keyed, { privkey: priv(ALICE), preimage }).spendable).toBe(true);
    expect(spendOptions(keyed, { privkey: priv(STRANGER), preimage }).spendable).toBe(false);
    expect(spendOptions(legacy(createHTLCsecret(hash)), { preimage }).spendable).toBe(true);
    const other = legacy(createHTLCsecret('cd'.repeat(32)));
    expect(spendOptions(other, { preimage })).toMatchObject({ blockedBy: 'preimage' });
  });

  test('a blinded (P2BK) key is recovered through p2pk_e and reported as blinded', async () => {
    const { blinded, Ehex } = deriveP2BKBlindedPubkeys([pub(ALICE)], new Uint8Array(32).fill(5));
    const proof = legacy(createP2PKsecret(blinded[0]), { p2pk_e: Ehex });
    const mine = spendOptions(proof, { privkey: priv(ALICE) });
    expect(mine.spendable).toBe(true);
    expect(mine.script[0].heldKeys).toEqual([{ keyIndex: 0, pubkey: blinded[0], blinded: true }]);
    expect(spendOptions(proof, { privkey: priv(STRANGER) })).toMatchObject({
      blockedBy: 'not-keyed-to-you',
    });
  });

  test('answers each proof in input order', async () => {
    const { blinded, Ehex } = deriveP2BKBlindedPubkeys([pub(ALICE)], new Uint8Array(32).fill(5));
    const proofs = [
      legacy('plain-secret'),
      legacy(createP2PKsecret(pub(ALICE))),
      legacy(createP2PKsecret(pub(STRANGER))),
      legacy(createP2PKsecret(blinded[0]), { p2pk_e: Ehex }),
      legacy(createP2PKsecret(pub(BOB))),
      v3Proof(pub(ALICE), { k: priv(ALICE) }),
    ];
    const opts = { privkey: [priv(ALICE), priv(BOB)], now: unlockAt };
    const batch = wallet().spendOptions(proofs, opts);
    expect(batch).toEqual(proofs.map((p) => spendOptions(p, opts)));
    expect(batch.map((o) => o.spendable)).toEqual([true, true, false, true, true, true]);
    expect(wallet().spendOptions([], opts)).toEqual([]);
  });

  test('throws on any proof it cannot read, and on anything but an array', async () => {
    const unknown = legacy(JSON.stringify(['FOO', { nonce: 'ab', data: 'cd' }]));
    expect(() => wallet().spendOptions([legacy('plain-secret'), unknown])).toThrow(/kind/i);
    expect(() => wallet().spendOptions(legacy('plain-secret') as any)).toThrow(/array of proofs/);
  });
});

describe('wallet.spendOptions: who else can spend', () => {
  const threshold = (keys: string[], n = 1): NutrootLeaf => ({ type: 'threshold', n, keys });
  const after = (time: number, keys: string[]): NutrootLeaf => ({
    type: 'after',
    n: 1,
    keys,
    time,
  });
  const commit: NutrootLeaf = { type: 'commit', hash: 'cc'.repeat(32) };
  const now = 1_000_000;

  /**
   * A script-only proof over `leaves`: the internal key is a NUMS offset nobody can sign for.
   */
  const nums = (leaves: NutrootLeaf[]) => {
    const u = 'ab'.repeat(32);
    const K = bytesToHex(numsOffsetKey(hexToBytes(u)));
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(K, leaves);
    return v3Proof(secret, { K, u, tree });
  };
  const mine = { privkey: priv(BOB), now };

  test('a bearer key is held by whoever has the token', async () => {
    const bearer = spendOptions(v3Proof(pub(ALICE), { k: priv(ALICE) }));
    expect(bearer.keyPathHeldBy).toBe('bearer');
    // Whether anyone else knows `k` depends on where the proof came from: the caller's to judge.
    expect(bearer.noOtherSpenderUntil).toBe(0);
    expect(spendOptions(legacy('plain-secret')).keyPathHeldBy).toBe('bearer');
  });

  test('a receiver-keyed proof is held by this wallet alone', async () => {
    const out = deriveReceiverKeyedSecret({ receiverKey: pub(BOB) });
    const proof = v3Proof(out.secret, { E: out.spendInfo.E });
    expect(spendOptions(proof, mine).keyPathHeldBy).toBe('you');
    // Without the receiver's key the ephemeral proves nothing: the key is someone else's.
    expect(spendOptions(proof, { privkey: priv(STRANGER) }).keyPathHeldBy).toBe('other');
  });

  test('a disclosed internal key this wallet cannot derive is held by another party', async () => {
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(pub(ALICE), [threshold([pub(BOB)])]);
    const options = spendOptions(v3Proof(secret, { K: pub(ALICE), tree }), mine);
    expect(options).toMatchObject({
      spendable: true,
      canSpendKeyPath: false,
      keyPathHeldBy: 'other',
    });
    // Its holder can spend at any time, whatever the leaves say.
    expect(options.noOtherSpenderUntil).toBe(0);
    // A proof with no spend info is keyed to whoever made it.
    expect(spendOptions(v3Proof(pub(ALICE)))).toMatchObject({
      keyPathHeldBy: 'other',
      noOtherSpenderUntil: 0,
    });
  });

  test('nobody holds a NUMS key path or a legacy lock', async () => {
    expect(spendOptions(nums([threshold([pub(BOB)])]), mine).keyPathHeldBy).toBe('nobody');
    const p2pk = legacy(createP2PKsecret(pub(BOB)));
    expect(spendOptions(p2pk, mine).keyPathHeldBy).toBe('nobody');
  });

  test('no other party can spend through a leaf that needs this wallet', async () => {
    expect(spendOptions(nums([threshold([pub(BOB)])]), mine).noOtherSpenderUntil).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    // One key of a 2-of-2: the other signer cannot move it alone.
    const shared = nums([threshold([pub(BOB), pub(STRANGER)], 2)]);
    expect(spendOptions(shared, mine).noOtherSpenderUntil).toBe(Number.MAX_SAFE_INTEGER);
    // A commit leaf is no spend path.
    expect(spendOptions(nums([threshold([pub(BOB)]), commit]), mine).noOtherSpenderUntil).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  test('a leaf others can satisfy without this wallet reports when it opens', async () => {
    const refund = nums([threshold([pub(BOB)]), after(now + 90, [pub(STRANGER)])]);
    expect(spendOptions(refund, mine)).toMatchObject({
      spendable: true,
      noOtherSpenderUntil: now + 90,
    });
    // A threshold leaf has no clock: open now.
    const open = nums([threshold([pub(BOB)]), threshold([pub(STRANGER)])]);
    expect(spendOptions(open, mine).noOtherSpenderUntil).toBe(0);
    // 1-of-2 with a stranger: the stranger needs no one.
    const either = nums([threshold([pub(BOB), pub(STRANGER)])]);
    expect(spendOptions(either, mine).noOtherSpenderUntil).toBe(0);
    // The earliest foreign leaf wins.
    const two = nums([after(now + 500, [pub(STRANGER)]), after(now + 90, [pub(ALICE)])]);
    expect(spendOptions(two, mine).noOtherSpenderUntil).toBe(now + 90);
  });

  test('a NUMS offset without a tree is malformed and throws', async () => {
    // NUT-00: `u` without a `tree` is malformed, so it is not reported as anyone's key.
    const u = 'ab'.repeat(32);
    const K = bytesToHex(numsOffsetKey(hexToBytes(u)));
    expect(() => spendOptions(v3Proof(K, { K, u }))).toThrow(/NUMS offset without a tree/);
  });

  test('a key path of this wallet still reports a leaf open to others', async () => {
    const out = deriveReceiverKeyedSecret({ receiverKey: pub(BOB) });
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(out.secret, [after(now + 90, [pub(STRANGER)])]);
    const options = spendOptions(v3Proof(secret, { E: out.spendInfo.E, tree }), mine);
    expect(options).toMatchObject({ keyPathHeldBy: 'you', noOtherSpenderUntil: now + 90 });
  });

  test('a hashlock or an expired after leaf held by others counts as open', async () => {
    const hashlock: NutrootLeaf = {
      type: 'hashlock',
      n: 1,
      keys: [pub(STRANGER)],
      hash: 'bb'.repeat(32),
    };
    // The preimage may already be known, so a hashlock has no clock.
    expect(spendOptions(nums([threshold([pub(BOB)]), hashlock]), mine).noOtherSpenderUntil).toBe(0);
    // A locktime in the past reports its own time, which is at or before now.
    const expired = nums([threshold([pub(BOB)]), after(now - 10, [pub(STRANGER)])]);
    expect(spendOptions(expired, mine).noOtherSpenderUntil).toBe(now - 10);
  });

  test('a legacy path with no keys is open to anyone', async () => {
    // A locktime with no refund keys: anyone spends the second after it.
    const timed = legacy(createP2PKsecret(pub(BOB), [['locktime', String(now + 3600)]]));
    expect(spendOptions(timed, mine).noOtherSpenderUntil).toBe(now + 3601);
    // A keyless HTLC: anyone with the preimage spends now.
    const { hash } = createHTLCHash();
    expect(spendOptions(legacy(createHTLCsecret(hash)), mine).noOtherSpenderUntil).toBe(0);
  });

  test('a legacy refund path reports its locktime', async () => {
    const secret = createP2PKsecret(pub(BOB), [
      ['locktime', String(now + 3600)],
      ['refund', pub(STRANGER)],
    ]);
    // NUT-11 opens the refund path the second after the locktime.
    expect(spendOptions(legacy(secret), mine).noOtherSpenderUntil).toBe(now + 3601);
  });

  test('a signature carried by a legacy proof counts for the other parties', async () => {
    const twoOfThree = createP2PKsecret(pub(ALICE), [
      ['pubkeys', pub(BOB), pub(STRANGER)],
      ['n_sigs', '2'],
    ]);
    const held = { privkey: [priv(ALICE), priv(BOB)] };
    const proof = legacy(twoOfThree);
    expect(spendOptions(proof, held).noOtherSpenderUntil).toBe(Number.MAX_SAFE_INTEGER);
    // NUT-11: a SIG_INPUTS signature covers the secret alone, so the third key needs no more.
    const signed = signP2PKProof(proof, priv(ALICE));
    expect(spendOptions(signed, held)).toMatchObject({ spendable: true, noOtherSpenderUntil: 0 });
    // One signature of a 3-of-3 leaves the others short.
    const allThree = legacy(
      createP2PKsecret(pub(ALICE), [
        ['pubkeys', pub(BOB), pub(STRANGER)],
        ['n_sigs', '3'],
      ]),
    );
    expect(spendOptions(signP2PKProof(allThree, priv(ALICE)), held).noOtherSpenderUntil).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    // A SIG_ALL signature cannot be checked without its transaction, so any one counts.
    const sigAll = legacy(createP2PKsecret(pub(ALICE), [['sigflag', 'SIG_ALL']]));
    const single = { privkey: priv(ALICE) };
    expect(spendOptions(sigAll, single).noOtherSpenderUntil).toBe(Number.MAX_SAFE_INTEGER);
    const witness = JSON.stringify({ signatures: ['ab'.repeat(64)] });
    expect(spendOptions({ ...sigAll, witness }, single).noOtherSpenderUntil).toBe(0);
  });
});

describe('wallet.planScriptPaths', () => {
  test('plans the first satisfiable leaf per key-path-less proof, skipping the rest', async () => {
    const threshold = (keys: string[]): NutrootLeaf => ({ type: 'threshold', n: 1, keys });
    const locked = (leaves: NutrootLeaf[]) => {
      const {
        secret,
        spendInfo: { tree },
      } = buildNutrootSecret(pub(BOB), leaves);
      return v3Proof(secret, { K: pub(BOB), tree });
    };
    const plain: Proof = {
      id: `00${'11'.repeat(16)}`,
      amount: Amount.from(1),
      secret: 'plain-secret',
      C: 'aa'.repeat(33),
    };
    const bearer = v3Proof(pub(ALICE), { k: priv(ALICE) });
    const claimable = locked([threshold([pub(STRANGER)]), threshold([pub(ALICE)])]);
    const stuck = locked([threshold([pub(STRANGER)])]);
    const plans = wallet().planScriptPaths([plain, bearer, claimable, stuck], {
      privkey: priv(ALICE),
    });
    // plain (not v3) and bearer (key path) are skipped without throwing; the
    // stuck proof yields no plan; the claimable one names its second leaf.
    expect(plans).toEqual([{ secret: claimable.secret, leafIndex: 1 }]);
    // Proofs straight from storage, with plain-number amounts, triage the same way.
    const stored = [plain, bearer, claimable, stuck].map((p) => ({ ...p, amount: 1 }));
    expect(wallet().planScriptPaths(stored, { privkey: priv(ALICE) })).toEqual(plans);
    expect(wallet().spendOptions(stored, { privkey: priv(ALICE) })).toEqual(
      wallet().spendOptions([plain, bearer, claimable, stuck], { privkey: priv(ALICE) }),
    );
  });

  test('skips an after leaf that opened within the last minute while another leaf is open', async () => {
    const now = 1_700_000_000;
    const threshold = (keys: string[]): NutrootLeaf => ({ type: 'threshold', n: 1, keys });
    const after = (time: number): NutrootLeaf => ({
      type: 'after',
      n: 1,
      keys: [pub(ALICE)],
      time,
    });
    const locked = (leaves: NutrootLeaf[]) => {
      const {
        secret,
        spendInfo: { tree },
      } = buildNutrootSecret(pub(BOB), leaves);
      return v3Proof(secret, { K: pub(BOB), tree });
    };
    const fresh = locked([after(now - 30), threshold([pub(ALICE)])]);
    const settled = locked([after(now - 90), threshold([pub(ALICE)])]);
    const onlyFresh = locked([after(now - 30)]);
    expect(
      wallet().planScriptPaths([fresh, settled, onlyFresh], { privkey: priv(ALICE), now }),
    ).toEqual([
      { secret: fresh.secret, leafIndex: 1 },
      { secret: settled.secret, leafIndex: 0 },
      { secret: onlyFresh.secret, leafIndex: 0 },
    ]);
  });

  test('a preimage plans the hashlock leaf it opens, after any satisfiable leaf', async () => {
    const { hash, preimage } = createHTLCHash();
    const threshold = (keys: string[]): NutrootLeaf => ({ type: 'threshold', n: 1, keys });
    const hashlock = (keys: string[], h = hash): NutrootLeaf => ({
      type: 'hashlock',
      n: 1,
      keys,
      hash: h,
    });
    const locked = (leaves: NutrootLeaf[]) => {
      const {
        secret,
        spendInfo: { tree },
      } = buildNutrootSecret(pub(BOB), leaves);
      return v3Proof(secret, { K: pub(BOB), tree });
    };
    const opens = locked([hashlock([pub(ALICE)])]);
    const otherHash = locked([hashlock([pub(ALICE)], 'cc'.repeat(32))]);
    const alsoOpen = locked([hashlock([pub(ALICE)]), threshold([pub(ALICE)])]);
    const unkeyed = locked([hashlock([pub(STRANGER)])]);
    const proofs = [opens, otherHash, alsoOpen, unkeyed];
    // The satisfiable leaf wins without revealing anything; the preimage only
    // plans a hashlock it opens whose keys are held.
    expect(wallet().planScriptPaths(proofs, { privkey: priv(ALICE), preimage })).toEqual([
      { secret: opens.secret, leafIndex: 0, preimage },
      { secret: alsoOpen.secret, leafIndex: 1 },
    ]);
    expect(wallet().planScriptPaths([opens], { privkey: priv(ALICE) })).toEqual([]);
    expect(() =>
      wallet().planScriptPaths([opens], { privkey: priv(ALICE), preimage: 'not-hex' }),
    ).toThrow(/64 hex/);
  });

  test('refuses a non-array of proofs and a clock that is not finite', () => {
    const proof = v3Proof(pub(1), { k: priv(1) });
    expect(() => wallet().planScriptPaths(proof as unknown as Proof[])).toThrow(/array of proofs/);
    for (const now of [NaN, Infinity, '1700000000' as unknown as number]) {
      expect(() => wallet().planScriptPaths([proof], { now })).toThrow(/finite/);
      expect(() => wallet().spendOptions([proof], { now })).toThrow(/finite/);
    }
    expect(wallet().spendOptions([proof], { now: 1_700_000_000 })).toHaveLength(1);
  });
});
