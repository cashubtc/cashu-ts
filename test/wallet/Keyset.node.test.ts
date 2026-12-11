import { test, describe, expect } from 'vitest';

import { bytesToHex, Keyset, type MintKeys, type Keys } from '../../src';
import { getG2PubKeyFromPrivKey } from '../../src/crypto';
import { deriveKeysetId } from '../../src/utils';
import { PUBKEYS } from '../consts';

// Genuine v0 keyset id for PUBKEYS (independent derivation).
const GENUINE_ID = deriveKeysetId(PUBKEYS, { versionByte: 0 });
// v0 id of an empty keyset — used to probe the empty-keys guard.
const EMPTY_ID = deriveKeysetId({}, { versionByte: 0 });

describe('Keyset.isActive', () => {
  const now = Math.floor(Date.now() / 1000);

  test('is false from final_expiry, whatever the mint reports', () => {
    expect(new Keyset(GENUINE_ID, 'sat', true, 0, now - 1).isActive).toBe(false);
    expect(new Keyset(GENUINE_ID, 'sat', true, 0, now + 60).isActive).toBe(true);
    expect(new Keyset(GENUINE_ID, 'sat', false, 0, now + 60).isActive).toBe(false);
  });

  test('treats a zero final_expiry as no expiry', () => {
    expect(new Keyset(GENUINE_ID, 'sat', true, 0, 0).isActive).toBe(true);
  });

  test('keeps the mint flag on the wire shape', () => {
    expect(new Keyset(GENUINE_ID, 'sat', true, 0, now - 1).toMintKeyset().active).toBe(true);
  });
});

describe('Keyset.verifyKeysetId', () => {
  test('returns true for a keyset whose id matches its keys', () => {
    const mk: MintKeys = { id: GENUINE_ID, unit: 'sat', active: true, keys: PUBKEYS };
    expect(Keyset.verifyKeysetId(mk)).toBe(true);
  });

  test('verifies a legacy base64 id containing only hex characters', () => {
    const keys = {
      1: '02692f48985d58bbfe3d215f6557ab9e108ddbb50e4fba5e27f607db4cd5da7ab3',
    };
    const mk: MintKeys = { id: 'dBaAe74DB218', unit: 'sat', active: true, keys };
    expect(deriveKeysetId(keys, { isDeprecatedBase64: true })).toBe(mk.id);
    expect(Keyset.verifyKeysetId(mk)).toBe(true);
    expect(Keyset.verifyKeysetId({ ...mk, keys: PUBKEYS })).toBe(false);
  });

  test('returns false for empty keys even when the id derives the empty keyset', () => {
    // The empty-keys guard must short-circuit before derivation; otherwise an
    // empty keyset would spuriously "verify" against its own empty-derived id.
    const mk: MintKeys = { id: EMPTY_ID, unit: 'sat', active: true, keys: {} };
    expect(Keyset.verifyKeysetId(mk)).toBe(false);
  });

  test('returns false (not undefined) when id derivation throws', () => {
    // Version byte 0x03 is unrecognized: deriveKeysetId throws and the catch
    // must yield false, not swallow the error into undefined.
    const badVersionId = '03' + 'a'.repeat(62);
    const mk: MintKeys = { id: badVersionId, unit: 'sat', active: true, keys: PUBKEYS };
    expect(Keyset.verifyKeysetId(mk)).toBe(false);
  });

  test('returns false when the keys field is missing entirely', () => {
    const mk = { id: GENUINE_ID, unit: 'sat', active: true } as MintKeys;
    expect(Keyset.verifyKeysetId(mk)).toBe(false);
  });

  test('returns false when one key serves two denominations, id notwithstanding', () => {
    // A keyset id selects one key per amount, so a key repeated across denominations is malformed.
    const shared = (PUBKEYS as Keys)[1];
    const duplicated: Keys = { 1: shared, 2: shared };
    const mk: MintKeys = {
      id: deriveKeysetId(duplicated, { versionByte: 1, unit: 'sat' }),
      unit: 'sat',
      active: true,
      keys: duplicated,
    };
    expect(Keyset.verifyKeysetId(mk)).toBe(false);
  });

  test('returns false for uppercase hex in a v3 key, which derives the same id', () => {
    const sk = new Uint8Array(32).fill(7);
    const keys = { 1: bytesToHex(getG2PubKeyFromPrivKey(sk)) };
    const id = deriveKeysetId(keys, { versionByte: 2, unit: 'sat' });
    const upper = { 1: keys[1].toUpperCase() };
    expect(upper[1]).not.toBe(keys[1]);
    expect(deriveKeysetId(upper, { versionByte: 2, unit: 'sat' })).toBe(id);

    expect(Keyset.verifyKeysetId({ id, unit: 'sat', active: true, keys })).toBe(true);
    expect(Keyset.verifyKeysetId({ id, unit: 'sat', active: true, keys: upper })).toBe(false);
  });

  test('returns false for a non-canonical denomination in a one-key v3 keyset', () => {
    const key = bytesToHex(getG2PubKeyFromPrivKey(new Uint8Array(32).fill(7)));
    const id = deriveKeysetId({ 1: key }, { versionByte: 2, unit: 'sat' });

    expect(Keyset.verifyKeysetId({ id, unit: 'sat', active: true, keys: { 1: key } })).toBe(true);
    for (const label of ['01', '+1', '0x1', ' 1']) {
      const mk: MintKeys = { id, unit: 'sat', active: true, keys: { [label]: key } };
      expect(Keyset.verifyKeysetId(mk)).toBe(false);
    }
  });

  test('accepts uppercase hex in a pre-v3 key', () => {
    const upper = Object.fromEntries(
      Object.entries(PUBKEYS).map(([amount, key]) => [amount, key.toUpperCase()]),
    );
    const mk: MintKeys = { id: GENUINE_ID, unit: 'sat', active: true, keys: upper };
    expect(Keyset.verifyKeysetId(mk)).toBe(true);
  });

  test('returns false when derived id does not match a tampered key', () => {
    const tampered: Keys = { ...(PUBKEYS as Keys), 1: (PUBKEYS as Keys)[2] };
    const mk: MintKeys = { id: GENUINE_ID, unit: 'sat', active: true, keys: tampered };
    expect(Keyset.verifyKeysetId(mk)).toBe(false);
  });
});

describe('Keyset.verify', () => {
  test('returns true for a genuine keyset and false once keys are cleared', () => {
    const meta = { id: GENUINE_ID, unit: 'sat', active: true };
    const ks = Keyset.fromMintApi(meta, { ...meta, keys: PUBKEYS });
    expect(ks.verify()).toBe(true);

    ks.keys = {};
    expect(ks.verify()).toBe(false);
  });
});
