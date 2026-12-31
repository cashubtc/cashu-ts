import { bls12_381 } from '@noble/curves/bls12-381.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToNumberBE } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes, bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, test, vi } from 'vitest';

import {
  asBlsG1Point,
  asSecpPoint,
  hashToCurve,
  hashToCurveNutroot,
  hashToCurveHexForKeyset,
  pointFromHex,
  pointFromHexAuto,
  pointToHex,
  blindMessage,
  unblindSignature,
  computeMessageDigest,
  createBlindSignature,
  constructUnblindedSignature,
  createRandomRawBlindedMessage,
  getKeysetIdInt,
  getValidSigners,
  hash_e,
  isBlsKeyset,
  isNutrootKeyset,
  meetsSignerThreshold,
  pointFromBytes,
  schnorrSignDigest,
  schnorrVerifyDigest,
  schnorrVerifyMessage,
  sha256 as sha256Export,
  taggedHash,
  findSigningKey,
} from '../../src/crypto';
import { verifyUnblindedSignature } from '../../src/crypto/NUT01';
import { decodeBase64ToUint8Legacy } from '../../src/utils';
import { V4_ENABLED } from '../consts';

// Any pre-v3 keyset id: these exercise the original hash_to_curve.
const PRE_V3_ID = '009a1f293253e41e';

const SECRET_MESSAGE = 'test_message';

describe('test crypto scheme', () => {
  test('Test crypto scheme', async () => {
    const mintPrivKey = secp256k1.utils.randomSecretKey();
    const mintPubKey = secp256k1.getPublicKey(mintPrivKey, true);

    //Wallet(Bob)
    const blindMessage = createRandomRawBlindedMessage(PRE_V3_ID);

    //Mint
    const blindSignature = createBlindSignature(blindMessage.B_, mintPrivKey, '');

    //Wallet
    const proof = constructUnblindedSignature(
      blindSignature,
      blindMessage.r,
      blindMessage.secret,
      pointFromHex(bytesToHex(mintPubKey)),
    );

    //Mint
    const isValid = verifyUnblindedSignature(proof, mintPrivKey);
    expect(isValid).toBeTruthy();
  });
});

describe('testing hash to curve', () => {
  test('testing string 0000....00', async () => {
    const secret = hexToBytes('0000000000000000000000000000000000000000000000000000000000000000');
    const Y = hashToCurve(secret, PRE_V3_ID);
    const hexY = Y.toHex(true);
    expect(hexY).toBe('024cce997d3b518f739663b757deaec95bcd9473c30a14ac2fd04023a739d1a725');
  });

  test('testing string 0000....01', async () => {
    const secret = hexToBytes('0000000000000000000000000000000000000000000000000000000000000001');
    const Y = hashToCurve(secret, PRE_V3_ID);
    const hexY = Y.toHex(true);
    expect(hexY).toBe('022e7158e11c9506f1aa4248bf531298daa7febd6194f003edcd9b93ade6253acf');
  });

  test('produces the same point regardless of host byte order', () => {
    const NativeUint32Array = globalThis.Uint32Array;
    // Simulates a big-endian host's typed-array backing store, so the counter encoding
    // must be pinned explicitly rather than following whatever the host happens to use.
    const BigEndianTypedArrays = new Proxy(NativeUint32Array, {
      construct(Target, args) {
        if (args.length !== 1 || args[0] !== 1) {
          return Reflect.construct(Target, args);
        }
        const buffer = new ArrayBuffer(4);
        const view = new DataView(buffer);
        return {
          buffer,
          get 0() {
            return view.getUint32(0, false);
          },
          set 0(value: number) {
            view.setUint32(0, value, false);
          },
        };
      },
    });

    vi.stubGlobal('Uint32Array', BigEndianTypedArrays);
    try {
      // This vector reaches counter 3 before finding a valid point.
      const secret = hexToBytes('0000000000000000000000000000000000000000000000000000000000000001');
      expect(hashToCurve(secret, PRE_V3_ID).toHex(true)).toBe(
        '022e7158e11c9506f1aa4248bf531298daa7febd6194f003edcd9b93ade6253acf',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('test blinding message', () => {
  test('testing string 0000....01', async () => {
    const enc = new TextEncoder();
    const secretUInt8 = enc.encode(SECRET_MESSAGE);
    const { B_ } = blindMessage(
      secretUInt8,
      PRE_V3_ID,
      bytesToNumberBE(
        hexToBytes('0000000000000000000000000000000000000000000000000000000000000001'),
      ),
    );
    expect(B_.toHex(true)).toBe(
      '025cc16fe33b953e2ace39653efb3e7a7049711ae1d8a2f7a9108753f1cdea742b',
    );
  });

  test('throws when r is zero', () => {
    const secretUInt8 = new TextEncoder().encode(SECRET_MESSAGE);
    expect(() => blindMessage(secretUInt8, PRE_V3_ID, 0n)).toThrow(
      'Blinding factor r must be non-zero',
    );
  });

  test('generates random r when none provided', () => {
    const secretUInt8 = new TextEncoder().encode(SECRET_MESSAGE);
    const { r } = blindMessage(secretUInt8, PRE_V3_ID);
    expect(r).toBeTypeOf('bigint');
    expect(r).not.toBe(0n);
  });
});

describe('test unblinding signature', () => {
  test('testing string 0000....01', async () => {
    const C_ = pointFromHex('02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2');
    const r = bytesToNumberBE(
      hexToBytes('0000000000000000000000000000000000000000000000000000000000000001'),
    );
    const A = pointFromHex('020000000000000000000000000000000000000000000000000000000000000001');
    const C = unblindSignature(C_, r, A);
    expect(C.toHex(true)).toBe(
      '03c724d7e6a5443b39ac8acf11f40420adc4f99a02e7cc1b57703d9391f6d129cd',
    );
  });
});

describe('point helpers and hash_e', () => {
  test('pointFromBytes round-trips a compressed pubkey', () => {
    const sk = secp256k1.utils.randomSecretKey();
    const hex = bytesToHex(secp256k1.getPublicKey(sk, true)); // compressed
    const bytes = hexToBytes(hex);
    const pt = pointFromBytes(bytes);
    expect(pt.toHex(true)).toBe(hex);
  });

  test('hash_e == sha256(concat(uncompressed points))', () => {
    const sk1 = secp256k1.utils.randomSecretKey();
    const sk2 = secp256k1.utils.randomSecretKey();
    const P1 = pointFromHex(bytesToHex(secp256k1.getPublicKey(sk1, true)));
    const P2 = pointFromHex(bytesToHex(secp256k1.getPublicKey(sk2, true)));

    const e = hash_e([P1, P2]);

    const concatUncompressed = P1.toHex(false) + P2.toHex(false);
    const expected = sha256(new TextEncoder().encode(concatUncompressed));
    expect(bytesToHex(e)).toBe(bytesToHex(expected));
  });
});

describe('CurvePoint helpers', () => {
  test('asSecpPoint tags a secp point with kind:secp', () => {
    const sk = secp256k1.utils.randomSecretKey();
    const pt = pointFromHex(bytesToHex(secp256k1.getPublicKey(sk, true)));
    const cp = asSecpPoint(pt);
    expect(cp.kind).toBe('secp');
    expect(cp.pt).toBe(pt);
  });

  test('asBlsG1Point tags a G1 point with kind:blsG1', () => {
    const G1 = bls12_381.G1.Point.BASE;
    const cp = asBlsG1Point(G1);
    expect(cp.kind).toBe('blsG1');
    expect(cp.pt).toBe(G1);
  });

  test('pointToHex round-trips through pointFromHexAuto for both curves', () => {
    const sk = secp256k1.utils.randomSecretKey();
    const secpHex = bytesToHex(secp256k1.getPublicKey(sk, true));
    const secpRound = pointToHex(pointFromHexAuto(secpHex));
    expect(secpRound).toBe(secpHex);

    const blsHex = bytesToHex(bls12_381.G1.Point.BASE.toBytes(true));
    const blsRound = pointToHex(pointFromHexAuto(blsHex));
    expect(blsRound).toBe(blsHex);
  });

  test('pointFromHexAuto throws on unexpected hex length', () => {
    expect(() => pointFromHexAuto('00'.repeat(40))).toThrow(/unexpected hex length/);
  });
});

describe('isBlsKeyset', () => {
  test.skipIf(!V4_ENABLED)('v4 (`03…`) full-form (66 char) is BLS', () => {
    expect(isBlsKeyset('03ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d')).toBe(
      true,
    );
  });
  test.skipIf(!V4_ENABLED)('v4 (`03…`) short-form (16 char) is BLS, the form tokens carry', () => {
    expect(isBlsKeyset('03ce4c47836fd0e6')).toBe(true);
  });
  test('v1 (`00…`), v2 (`01…`) and v3 (`02…`) hex keysets are not BLS', () => {
    expect(isBlsKeyset('00bd033559de27d0')).toBe(false);
    expect(isBlsKeyset('01ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d')).toBe(
      false,
    );
    expect(isBlsKeyset('02ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d')).toBe(
      false,
    );
    expect(isBlsKeyset('02ce4c47836fd0e6')).toBe(false);
  });
  test('strict: unknown version bytes (`04…`, `0a…`, `ff…`) return false', () => {
    // Fails closed on unknown versions. Must be widened deliberately alongside
    // `getDerivationKind` when a new BLS-based version lands.
    expect(isBlsKeyset('04abcdef01234567')).toBe(false);
    expect(isBlsKeyset('0abcdef012345678')).toBe(false); // v=0x0a
    expect(isBlsKeyset('1eabcdef01234567')).toBe(false); // v=0x1e
    expect(isBlsKeyset('ffabcdef01234567')).toBe(false); // v=0xff
    expect(
      isBlsKeyset('0a' + 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789'),
    ).toBe(false); // 66-char with letter version
  });
  test('legacy base64 ids return false regardless of shape or length', () => {
    expect(isBlsKeyset('AQID')).toBe(false);
    expect(isBlsKeyset('22aBcD+/eFgH')).toBe(false);
    expect(isBlsKeyset('99aaaaaaaaaa=')).toBe(false);
    // All-hex 12-char base64 — length disambiguates (modern hex ids are 16 or 66 only).
    expect(isBlsKeyset('22aabbccddee')).toBe(false);
    expect(isBlsKeyset('aabbccddeeff')).toBe(false);
  });
  test('non-canonical lengths (not 16 or 66) return false', () => {
    expect(isBlsKeyset('03')).toBe(false); // 2
    expect(isBlsKeyset('03abcdef')).toBe(false); // 8
    expect(isBlsKeyset('03abcdef0123456')).toBe(false); // 15 (length-16 boundary)
    expect(isBlsKeyset('03abcdef012345678')).toBe(false); // 17
  });
  test('empty / short / non-hex input returns false', () => {
    expect(isBlsKeyset('')).toBe(false);
    expect(isBlsKeyset('0')).toBe(false);
    expect(isBlsKeyset('zz')).toBe(false);
  });
});

describe('getKeysetIdInt', () => {
  test('hex keyset id is reduced mod (2^31-1)', () => {
    const MOD = BigInt(2 ** 31 - 1);
    const hexId = '01abcdef';
    const expected = BigInt('0x' + hexId) % MOD;
    expect(getKeysetIdInt(hexId)).toBe(expected);
  });

  test('legacy base64 keyset id path', () => {
    // 'AQID' base64 => bytes [0x01, 0x02, 0x03] => 0x010203
    const MOD = BigInt(2 ** 31 - 1);
    const b64Id = 'AQID';
    const expected = BigInt(0x010203) % MOD;
    expect(getKeysetIdInt(b64Id)).toBe(expected);
  });

  test('a 12-character id is legacy base64 even when every character is a hex digit', () => {
    // Same rule as getDerivationKind: length decides, since the base64 alphabet overlaps hex.
    const MOD = BigInt(2 ** 31 - 1);
    const id = 'abcdef012345';
    const expected = bytesToNumberBE(decodeBase64ToUint8Legacy(id)) % MOD;
    expect(getKeysetIdInt(id)).toBe(expected);
    expect(getKeysetIdInt(id)).not.toBe(BigInt('0x' + id) % MOD);
  });

  test('a URL-safe spelling of a legacy id derives the same path', () => {
    expect(getKeysetIdInt('22aBcD-_eFgH')).toBe(getKeysetIdInt('22aBcD+/eFgH'));
  });

  test('rejects an id that is neither hex nor base64', () => {
    expect(() => getKeysetIdInt('not-a-keyset!')).toThrow(/Invalid keyset id/);
  });
});

describe('schnorrVerifyDigest', () => {
  const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
  const pubkey = bytesToHex(secp256k1.getPublicKey(hexToBytes(privkey), true));
  const digest = sha256(new TextEncoder().encode('msg'));
  const signature = schnorrSignDigest(digest, privkey);

  test('accepts a hex-string digest', () => {
    expect(schnorrVerifyDigest(signature, bytesToHex(digest), pubkey)).toBe(true);
  });

  test('swallows malformed input by default and throws when asked', () => {
    expect(schnorrVerifyDigest('not-hex', digest, pubkey)).toBe(false);
    expect(() => schnorrVerifyDigest('not-hex', digest, pubkey, true)).toThrow();
  });

  test('rejects a 33-byte pubkey with a non-02/03 prefix', () => {
    expect(schnorrVerifyDigest(signature, digest, 'ff' + pubkey.slice(2))).toBe(false);
  });
});

describe('isNutrootKeyset', () => {
  test('v3 (`02…`) ids take nutroot rules, in either form', () => {
    expect(isNutrootKeyset('02ce4c47836fd0e6')).toBe(true);
    expect(isNutrootKeyset('02' + '11'.repeat(32))).toBe(true);
  });
  test('v4 (`03…`) ids do only while the version cap admits them', () => {
    expect(isNutrootKeyset('03ce4c47836fd0e6')).toBe(V4_ENABLED);
    expect(isBlsKeyset('03' + '11'.repeat(32))).toBe(V4_ENABLED);
  });
  test('pre-v3, unknown versions and non-canonical ids do not', () => {
    expect(isNutrootKeyset('00bd033559de27d0')).toBe(false);
    expect(isNutrootKeyset('01' + '11'.repeat(32))).toBe(false);
    expect(isNutrootKeyset('04abcdef01234567')).toBe(false);
    expect(isNutrootKeyset('02abcdef')).toBe(false);
    expect(isNutrootKeyset('22aabbccddee')).toBe(false);
  });
});

describe('hashToCurveHexForKeyset', () => {
  test.each(['\uD800', '\uDC00'])('rejects an unpaired surrogate %j on either curve', (secret) => {
    for (const id of ['00bd033559de27d0', '02' + '11'.repeat(32)]) {
      expect(() => hashToCurveHexForKeyset(secret, id)).toThrow(
        'Secret must be well-formed UTF-16',
      );
    }
  });

  test.each(['\uFFFD', '\uD83D\uDE00'])('hashes a well-formed Unicode secret %j', (secret) => {
    const bytes = new TextEncoder().encode(secret);
    expect(hashToCurveHexForKeyset(secret, '00bd033559de27d0')).toBe(
      hashToCurve(bytes, PRE_V3_ID).toHex(true),
    );
    expect(hashToCurveHexForKeyset(secret, '02' + '11'.repeat(32))).toBe(
      hashToCurveNutroot(bytes).toHex(true),
    );
  });

  test('refuses a v4 (BLS) keyset id: the version is held back', () => {
    expect(() => hashToCurveHexForKeyset('test', '03' + '11'.repeat(32))).toThrow(/Upgrade/);
  });

  test('a point secret hashes as its raw 33 bytes under the nutroot tag on v3, as text before', () => {
    const secret = '0240c186f3e19f6f8cd00db81c5266d5c74ddca48ff848efd0e3e125b2846f30d9';
    const raw = hexToBytes(secret);
    const text = new TextEncoder().encode(secret);
    expect(hashToCurveHexForKeyset(secret, '02' + '11'.repeat(32))).toBe(
      hashToCurveNutroot(raw).toHex(true),
    );
    // Its own tag: the same 33 bytes as a pre-v3 secret land on another Y.
    expect(hashToCurveNutroot(raw).toHex(true)).not.toBe(hashToCurve(raw, PRE_V3_ID).toHex(true));
    expect(hashToCurveHexForKeyset(secret, '01' + '11'.repeat(32))).toBe(
      hashToCurve(text, PRE_V3_ID).toHex(true),
    );
  });
});

describe('computeMessageDigest', () => {
  test('rejects unpaired UTF-16 surrogates instead of hashing colliding strings', () => {
    // Both strings encode to the same U+FFFD replacement bytes under a lenient TextEncoder.
    expect(() => computeMessageDigest('\ud800')).toThrow();
    expect(() => computeMessageDigest('\ud801')).toThrow();
  });

  test.each([['hello'], { toString: () => 'hello' }, 0, null, undefined])(
    'rejects %j, which is not a string',
    (message) => {
      expect(() => computeMessageDigest(message as unknown as string)).toThrow(
        'Message must be a string',
      );
    },
  );

  test('still digests well-formed strings, surrogate pairs included', () => {
    expect(() => computeMessageDigest('hello')).not.toThrow();
    expect(() => computeMessageDigest('🥜')).not.toThrow(); // U+1F95C, a valid pair
  });
});

describe('schnorrVerifyMessage', () => {
  test('fails closed rather than throwing when the message is ill-formed', () => {
    const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
    const pubkey = bytesToHex(secp256k1.getPublicKey(hexToBytes(privkey), true));
    expect(schnorrVerifyMessage('00'.repeat(64), '\ud800', pubkey)).toBe(false);
    expect(() => schnorrVerifyMessage('00'.repeat(64), '\ud800', pubkey, true)).toThrow();
  });
});

describe('getValidSigners / meetsSignerThreshold', () => {
  const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
  const compressed = bytesToHex(secp256k1.getPublicKey(hexToBytes(privkey), true)); // 02-prefixed
  const xOnly = compressed.slice(2);
  const message = computeMessageDigest('authorize-spend');
  const signature = schnorrSignDigest(message, privkey);

  test('one key listed under multiple encodings counts as a single signer', () => {
    const signers = getValidSigners([signature], message, [
      xOnly,
      compressed,
      '03' + xOnly,
      compressed.toUpperCase(),
    ]);
    expect(signers).toEqual([xOnly]);
  });

  test('one signature cannot meet a 2-of-2 threshold across 02/03 encodings', () => {
    expect(meetsSignerThreshold([signature], message, [compressed, '03' + xOnly], 2)).toBe(false);
  });

  test('a threshold below one is rejected instead of passing on no signatures', () => {
    expect(meetsSignerThreshold([], message, [compressed], 0)).toBe(false);
    expect(meetsSignerThreshold([], message, [compressed], -1)).toBe(false);
    expect(meetsSignerThreshold([signature], message, [compressed], 1.5)).toBe(false);
    expect(meetsSignerThreshold([signature], message, [compressed], 1)).toBe(true);
  });

  test('non-string pubkey entries fail closed without throwing', () => {
    const pubkeys = [42 as unknown as string, compressed];
    expect(getValidSigners([signature], message, pubkeys)).toEqual([compressed]);
  });

  test('repeated signatures count once, and each key is matched to its own', () => {
    const privkey2 = '0000000000000000000000000000000000000000000000000000000000000002';
    const compressed2 = bytesToHex(secp256k1.getPublicKey(hexToBytes(privkey2), true));
    const signature2 = schnorrSignDigest(message, privkey2);
    const signers = getValidSigners([signature, signature, signature, signature2], message, [
      compressed,
      compressed2,
    ]);
    expect(signers).toEqual([compressed, compressed2]);
    expect(getValidSigners([signature, signature], message, [compressed2, compressed])).toEqual([
      compressed,
    ]);
  });
});

describe('hash exports', () => {
  test('sha256 hashes raw bytes', () => {
    expect(bytesToHex(sha256Export(new Uint8Array(0)))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    const msg = new TextEncoder().encode('cashu');
    expect(bytesToHex(sha256Export(msg))).toBe(bytesToHex(sha256(msg)));
  });

  test('taggedHash matches the BIP340 construction', () => {
    const tag = 'Cashu_NutrootLeaf';
    const msg = hexToBytes(
      '00010200010104002102f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
    );
    const tagHash = sha256(new TextEncoder().encode(tag));
    expect(bytesToHex(taggedHash(tag, msg))).toBe(
      bytesToHex(sha256(new Uint8Array([...tagHash, ...tagHash, ...msg]))),
    );
  });

  test('taggedHash concatenates multiple messages', () => {
    const a = hexToBytes('aa'.repeat(32));
    const b = hexToBytes('bb'.repeat(32));
    expect(bytesToHex(taggedHash('t', a, b))).toBe(
      bytesToHex(taggedHash('t', hexToBytes('aa'.repeat(32) + 'bb'.repeat(32)))),
    );
  });
});

describe('findSigningKey', () => {
  const priv = (n: number) => n.toString(16).padStart(64, '0');
  const pub = (key: string) => bytesToHex(secp256k1.getPublicKey(hexToBytes(key), true));
  const flip = (pubkey: string) => (pubkey.startsWith('02') ? '03' : '02') + pubkey.slice(2);

  test('returns the candidate that derives the pubkey, case-insensitively', () => {
    expect(findSigningKey(pub(priv(2)), [priv(1), priv(2)])).toBe(priv(2));
    expect(findSigningKey(pub(priv(2)).toUpperCase(), priv(2))).toBe(priv(2));
  });

  test('an x-only import signs for the published parity through the negated scalar', () => {
    // A nostr key is published as 02||x whatever its y; the wallet may hold the scalar of the
    // other twin. The returned key must derive exactly the pubkey the quote names.
    for (const key of [priv(1), priv(2), priv(3), priv(0x1234)]) {
      const twin = flip(pub(key));
      const signing = findSigningKey(twin, key);
      expect(signing).not.toBe(key);
      expect(pub(signing)).toBe(twin);
    }
  });

  test('throws when no candidate matches on x', () => {
    expect(() => findSigningKey(pub(priv(9)), [priv(1), priv(2)])).toThrow(
      /No private key matches/,
    );
  });
});
