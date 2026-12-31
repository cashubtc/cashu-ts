import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { HDKey } from '@scure/bip32';
import { describe, expect, test, vi } from 'vitest';

import {
  BLS_FR_ORDER,
  blindMessage,
  createBlindSignature,
  createNewMintKeys,
  hashToCurveNutroot,
  hashToCurveBls,
  serializeMintKeys,
  deserializeMintKeys,
  verifyUnblindedSignature,
  type SerializedMintKeys,
} from '../../src/crypto';
import { CTSError } from '../../src/model/Errors';
import { hexToNumber } from '../../src/utils';
import { PUBKEYS, TEST_PRIV_KEY_PUBS, V4_ENABLED } from '../consts';

// Any pre-v3 keyset id: these exercise the original hash_to_curve.
const PRE_V3_ID = '009a1f293253e41e';

describe('test blind sig', () => {
  test('blind sig', async () => {
    const privKey = hexToBytes('0000000000000000000000000000000000000000000000000000000000000001');
    const { B_ } = blindMessage(
      new TextEncoder().encode('test_message'),
      PRE_V3_ID,
      hexToNumber('0000000000000000000000000000000000000000000000000000000000000001'),
    );
    const { C_ } = createBlindSignature(B_, privKey, '0000000');
    expect(C_.toHex(true)).toBe(
      '025cc16fe33b953e2ace39653efb3e7a7049711ae1d8a2f7a9108753f1cdea742b',
    );
  });
});
describe('new mint keys', () => {
  test('mint keys from seed', async () => {
    const keys = createNewMintKeys(64, new TextEncoder().encode('TEST_PRIVATE_KEY'));
    const serialized = serializeMintKeys(keys.pubKeys);
    // console.log(serialized);
    expect(keys.keysetId).toBe(
      '01b705798f95060bade4eb73f65aa3020fc51be05ba85dcb74b97b93c03b9c65f9',
    );
    expect(serialized).toEqual(TEST_PRIV_KEY_PUBS);

    const randomkeys = createNewMintKeys(64);
    const serializedRandom = serializeMintKeys(randomkeys.pubKeys);
    expect(serializedRandom).not.toEqual(PUBKEYS);
    expect(serializedRandom).toHaveProperty('288230376151711744');
  });

  test.each([
    { versionByte: 1, path: "m/0'/0'/0'/0" },
    { versionByte: 2, path: "m/0'/0'/0'/102'/0'" },
    ...(V4_ENABLED ? [{ versionByte: 3, path: "m/0'/0'/0'/0'/0'" }] : []),
  ])('reports the missing private key at $path', ({ versionByte, path }) => {
    const seed = new Uint8Array(32);
    const publicOnly = HDKey.fromMasterSeed(seed).wipePrivateData();
    const derive = vi.spyOn(HDKey.prototype, 'derive').mockReturnValueOnce(publicOnly);
    try {
      expect(() => createNewMintKeys(1, seed, { versionByte })).toThrow(
        new CTSError(`Could not derive Private key from: ${path}`),
      );
    } finally {
      derive.mockRestore();
    }
  });

  test('rejects an out-of-range or non-integer pow2height before generating keys', () => {
    // Type is erased at runtime; a JS/JSON caller can pass anything.
    for (const bad of [65, 1e6, Infinity, -1, 1.5, NaN]) {
      expect(() => createNewMintKeys(bad as Parameters<typeof createNewMintKeys>[0])).toThrow(
        /pow2height/i,
      );
    }
  });
});
describe('serialize mint keys', () => {
  test('derive', () => {
    const keys: SerializedMintKeys = PUBKEYS;
    const deserializedKeys = deserializeMintKeys(keys);
    const serializedKeys = serializeMintKeys(deserializedKeys);
    expect(serializedKeys).toEqual(keys);
  });
});

describe('v3 mint keys', () => {
  test('versionByte=2 produces 33-byte secp256k1 pubkeys and a 02-prefixed id', () => {
    const seed = new TextEncoder().encode('TEST_PRIVATE_KEY');
    const { pubKeys, keysetId } = createNewMintKeys(4, seed, { versionByte: 2 });
    expect(keysetId).toMatch(/^02[0-9a-f]{64}$/);
    // A hardened branch of its own: no key is shared with another version over the same seed.
    const v3Keys = Object.values(pubKeys).map((k) => bytesToHex(k));
    for (const versionByte of V4_ENABLED ? [1, 3] : [1]) {
      const other = Object.values(createNewMintKeys(4, seed, { versionByte }).pubKeys);
      for (const key of other) expect(v3Keys).not.toContain(bytesToHex(key));
    }
    for (const key of Object.values(pubKeys)) expect(key.length).toBe(33);
  });
});

describe.skipIf(!V4_ENABLED)('v4 (BLS) mint keys', () => {
  test('versionByte=3 produces 96-byte G2 pubkeys and a 03-prefixed id', () => {
    const { pubKeys, privKeys, keysetId } = createNewMintKeys(
      4,
      new TextEncoder().encode('TEST_PRIVATE_KEY'),
      { versionByte: 3 },
    );
    expect(keysetId.startsWith('03')).toBe(true);
    for (const amount of Object.keys(pubKeys)) {
      // G2 compressed = 96 bytes
      expect(pubKeys[amount].length).toBe(96);
      const scalar = BigInt(`0x${bytesToHex(privKeys[amount])}`);
      expect(scalar > 0n && scalar < BLS_FR_ORDER).toBe(true);
    }
  });

  test('random v4 mint keys rejection-sample into Fr', () => {
    const { privKeys } = createNewMintKeys(8, undefined, { versionByte: 3 });
    for (const key of Object.values(privKeys)) {
      const scalar = BigInt(`0x${bytesToHex(key)}`);
      expect(scalar > 0n && scalar < BLS_FR_ORDER).toBe(true);
    }
  });

  // Locked Nutshell parity vector — regenerate via:
  //   /Users/robw/Library/Caches/pypoetry/virtualenvs/cashu-Ekz2CEo7-py3.10/bin/python -c "..."
  // (see PR description). Inputs: mnemonic='TEST_PRIVATE_KEY', path m/0'/0'/0', amounts [1,2,4,8], unit 'sat'.
  // The keys are the ones Nutshell derived for its BLS keysets; only the id's version byte moved.
  test('v4 mint keys match Nutshell derive_keys_v3 byte-for-byte', () => {
    const { pubKeys, keysetId } = createNewMintKeys(
      4,
      new TextEncoder().encode('TEST_PRIVATE_KEY'),
      { versionByte: 3, unit: 'sat' },
    );

    expect(keysetId).toBe('032e079d1620ca63ba9d659907716f5feb941715ad29bd4616f89f71ac00070547');

    const expected: Record<string, string> = {
      '1':
        'b8df0ca950067cb9c29002aa9d6a2218660f774dd36728bae916400b63d8d24bca8abe24c66581adc4a849ab8c4b2fe5' +
        '12334c6beeca1d05548d1663e7e04f6ed6c845eb3017030292e9779a9ee43bcb587b511afd0329a0faa927f50ec74ac4',
      '2':
        '82cf4f6979ae88f9d43e4fa8e62555bfff649266aab51dd912b70fede20058f005e210c84e89ae3fe0c456934698e7dc' +
        '05d40c2967535b4bc2a1a97149becbcb7ae33789d15ff1022d1821b3674988e72f1262e53d99211f9de6f33917df05c2',
      '4':
        '80f99027461b75d15a498628557919bd927a0db22455b586c429080c19dba400a982a30516393146d803d4234dd2763b0' +
        '8f82ae93acba168dd62a42def6117e2589bd2d6c206cd6f01943f070abc3371fdb04d054a2baefa93dd484471454362',
      '8':
        'a1640f644c494ce7988efb342b3a0efa7e63cda47c9fb6ceafb6c292e499289762468c444f6815e525dd637527db3779' +
        '0d1964339cba94375d46f80409a9c6203c8d9b891f5e18bd02c47706a6c2878282846095f3b1c36199fca9e77ed523db',
    };

    const serialized = serializeMintKeys(pubKeys);
    expect(serialized).toEqual(expected);
  });
});

describe.skipIf(!V4_ENABLED)('verifyUnblindedSignature: BLS scalar guards', () => {
  // A nutroot keyset signs point secrets only.
  const secret = new TextEncoder().encode(
    '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
  );
  const proof = { id: `03${'ab'.repeat(32)}`, secret, C: hashToCurveBls(secret) };

  test('accepts scalar one encoded in 32 bytes', () => {
    const key = new Uint8Array(32);
    key[31] = 1;
    expect(verifyUnblindedSignature(proof, key)).toBe(true);
  });

  test.each([31, 33])('rejects scalar one encoded in %i bytes', (length) => {
    const key = new Uint8Array(length);
    // Keep the scalar in range so only the encoding length is invalid.
    key[length - 1] = 1;
    expect(() => verifyUnblindedSignature(proof, key)).toThrow(/Fr\*/);
  });

  test('rejects a mint scalar outside Fr*', () => {
    // Wrong width, zero, and >= the Fr order are all outside the scalar field.
    expect(() => verifyUnblindedSignature(proof, new Uint8Array(31))).toThrow(/Fr\*/);
    expect(() => verifyUnblindedSignature(proof, new Uint8Array(32))).toThrow(/Fr\*/);
    expect(() => verifyUnblindedSignature(proof, new Uint8Array(32).fill(0xff))).toThrow(/Fr\*/);
  });
});

describe('verifyUnblindedSignature: v3 secret bytes', () => {
  const secret = '0240c186f3e19f6f8cd00db81c5266d5c74ddca48ff848efd0e3e125b2846f30d9';
  const key = new Uint8Array(32);
  key[31] = 7;
  const utf8 = new TextEncoder().encode(secret);

  test('a v3 proof verifies against the hash of its raw 33 secret bytes', () => {
    const C = hashToCurveNutroot(hexToBytes(secret)).multiply(7n);
    expect(verifyUnblindedSignature({ id: `02${'ab'.repeat(32)}`, secret: utf8, C }, key)).toBe(
      true,
    );
    expect(verifyUnblindedSignature({ id: `01${'ab'.repeat(32)}`, secret: utf8, C }, key)).toBe(
      false,
    );
  });

  test('the raw 33 bytes sent as the secret do not stand in for the point secret', () => {
    const raw = hexToBytes(secret);
    const C = hashToCurveNutroot(raw).multiply(7n);
    const proof = { id: `02${'ab'.repeat(32)}`, secret: raw, C };
    expect(verifyUnblindedSignature(proof, key)).toBe(false);
  });
});
