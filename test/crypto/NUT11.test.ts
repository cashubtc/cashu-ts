import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes, bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { Amount, type OutputDataLike } from '../../src';
import {
  createHTLCHash,
  createHTLCsecret,
  createP2PKsecret,
  signP2PKProof,
  signP2PKProofs,
  parseP2PKSecret,
  getP2PKExpectedWitnessPubkeys,
  getP2PKSigFlag,
  getP2PKWitnessSignatures,
  serializeWitnessForMint,
  type Secret,
  isP2PKSpendAuthorised,
  getPubKeyFromPrivKey,
  createRandomSecretKey,
  hasP2PKSignedProof,
  schnorrSignMessage,
  computeMessageDigest,
  schnorrVerifyDigest,
  schnorrSignDigest,
  schnorrVerifyMessage,
  deriveP2BKBlindedPubkeys,
  buildP2PKSigAllMessageV0,
  assertSigAllInputs,
  createSecret,
  dedupeP2PKPubkeys,
  isHTLCSpendAuthorised,
  isP2PKSigAll,
  maybeDeriveP2BKPrivateKeys,
  normalizeHashlock,
  normalizeP2PKOptions,
  p2pkToSpendLeaves,
  parseWitnessData,
  verifyHTLCSpendingConditions,
  verifyP2PKSpendingConditions,
} from '../../src/crypto';
import { ConsoleLogger, type Logger, NULL_LOGGER } from '../../src/logger';
import { type Proof, type P2PKWitness } from '../../src/model/types';
import { NUTROOT_MAX_SLOTS } from '../../src/utils/limits';

const PRIVKEY = schnorr.utils.randomSecretKey();
const PUBKEY = bytesToHex(getPubKeyFromPrivKey(PRIVKEY));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('test create p2pk secret', () => {
  test('createP2PKsecret refuses a key that is not a compressed point', () => {
    expect(() => createP2PKsecret(PUBKEY.slice(2))).toThrow(/33-byte compressed/);
    expect(() => createP2PKsecret(`02${'00'.repeat(32)}`)).toThrow(/not a valid secp256k1 point/);
    // The key is written in its canonical lowercase form.
    expect(parseP2PKSecret(createP2PKsecret(PUBKEY.toUpperCase()))[1].data).toBe(PUBKEY);
  });

  test.each(['pubkeys', 'refund'])('secret creators refuse an x-only key in a %s tag', (key) => {
    const xOnly = [[key, PUBKEY.slice(2)]];
    expect(() => createP2PKsecret(PUBKEY, xOnly)).toThrow(/33-byte compressed/);
    expect(() => createHTLCsecret('ab'.repeat(32), xOnly)).toThrow(/33-byte compressed/);
    // Other tags pass through as written, and a listed key is lowercased.
    const tags = [
      [key, PUBKEY.toUpperCase()],
      ['memo', 'ABC'],
    ];
    expect(parseP2PKSecret(createP2PKsecret(PUBKEY, tags))[1].tags).toEqual([
      [key, PUBKEY],
      ['memo', 'ABC'],
    ]);
  });

  test('create from key', async () => {
    const secret = createP2PKsecret(PUBKEY);
    const decodedSecret = parseP2PKSecret(secret);
    expect(decodedSecret[0]).toBe('P2PK');
    // console.log(JSON.stringify(decodedSecret))
    expect(Object.keys(decodedSecret[1]).includes('nonce')).toBe(true);
    expect(Object.keys(decodedSecret[1]).includes('data')).toBe(true);
    const decodedSecret2 = parseP2PKSecret(secret);
    expect(decodedSecret2[0]).toBe('P2PK');
  });
  test('sign and verify proof', async () => {
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };
    const signedProof = signP2PKProof(proof, bytesToHex(PRIVKEY));
    const verify = isP2PKSpendAuthorised(signedProof);
    expect(verify).toBe(true);
  });

  test('rejects an oversized serialized secret before parsing it', () => {
    const padding = 'a'.repeat(2048);
    const oversized = `["P2PK",{"nonce":"a","data":"${PUBKEY}","tags":[["padding","${padding}"]]}]`;
    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      expect(() => parseP2PKSecret(oversized)).toThrow(/Secret too long/);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }
  });

  test('rejects an oversized serialized witness before parsing it', () => {
    const oversized = `{"padding":"${'a'.repeat(65_536)}","signatures":[]}`;
    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      expect(() => getP2PKWitnessSignatures(oversized)).toThrow(/Witness too long/);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }
  });

  test('SIG_INPUTS signatures are always checked against the proof secret', () => {
    const secret = createP2PKsecret(PUBKEY);
    const other = computeMessageDigest('some other message');
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret,
      witness: { signatures: [schnorrSignDigest(other, bytesToHex(PRIVKEY))] },
    };
    // A signature over anything but the secret never authorises a SIG_INPUTS spend,
    // whatever message the caller passes along.
    expect(isP2PKSpendAuthorised(proof)).toBe(false);
    expect(isP2PKSpendAuthorised(proof, NULL_LOGGER, other)).toBe(false);
    expect(hasP2PKSignedProof(PUBKEY, proof, other)).toBe(false);
    // ...and a signature over the secret still verifies when a message is passed.
    const signed = signP2PKProof({ ...proof, witness: undefined }, bytesToHex(PRIVKEY));
    expect(isP2PKSpendAuthorised(signed, NULL_LOGGER, other)).toBe(true);
    expect(hasP2PKSignedProof(PUBKEY, signed, other)).toBe(true);
  });

  test('non-array witness signatures verify as false, not a thrown TypeError', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: `["P2PK",{"nonce":"a","data":"${PUBKEY}"}]`,
      witness: JSON.stringify({ signatures: 'not-an-array' }),
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(false);
  });

  test('a JSON-primitive witness (eg "null") verifies as false, not a thrown TypeError', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: `["P2PK",{"nonce":"a","data":"${PUBKEY}"}]`,
      witness: 'null', // JSON.parse("null") === null, not an object
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(false);
    expect(parseWitnessData('null')).toBeUndefined();
    expect(parseWitnessData('1')).toBeUndefined();
  });

  test('accepts a SIG_ALL-sized witness (multiple signatures per signer)', () => {
    // SIG_ALL signs each message variant per signer, so a legitimate witness carries well over
    // the 11-slot lock size; the cap must not reject it.
    const sigAll = JSON.stringify({
      signatures: Array.from({ length: 33 }, () => 'ab'.repeat(64)),
    });
    expect(getP2PKWitnessSignatures(sigAll)).toHaveLength(33);
  });

  test('a witness with too many signatures is rejected with a CTSError', () => {
    const many = JSON.stringify({ signatures: Array.from({ length: 65 }, () => 'ab'.repeat(64)) });
    expect(() => getP2PKWitnessSignatures(many)).toThrow(/Too many witness signatures/);
  });

  test('signing a witness already at the cap never produces an over-cap proof', () => {
    // A hostile proof arrives locked to our key with the maximum witness signatures already set.
    // A SIG_ALL witness is kept whole, so appending would take it past the cap verify enforces.
    const witness = JSON.stringify({
      signatures: Array.from({ length: 64 }, () => 'ab'.repeat(64)),
    });
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: `["P2PK",{"nonce":"a","data":"${PUBKEY}","tags":[["sigflag","SIG_ALL"]]}]`,
      witness,
    };
    const digest = computeMessageDigest('a SIG_ALL message');
    expect(() => signP2PKProof(proof, bytesToHex(PRIVKEY), digest)).toThrow(/signature limit/);
    // A SIG_INPUTS witness has the entries no listed key made left out instead.
    const inputs = { ...proof, secret: `["P2PK",{"nonce":"a","data":"${PUBKEY}"}]` };
    const signed = signP2PKProof(inputs, bytesToHex(PRIVKEY));
    expect(getP2PKWitnessSignatures(signed.witness)).toHaveLength(1);
    expect(isP2PKSpendAuthorised(signed)).toBe(true);
  });

  test('a secret with too many pubkeys is rejected before per-key work', () => {
    const keys = Array.from({ length: 65 }, () => PUBKEY);
    const tag = keys.map((k) => `"${k}"`).join(',');
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: `["P2PK",{"nonce":"a","data":"${PUBKEY}","tags":[["pubkeys",${tag}]]}]`,
    };
    // As a string the secret trips the length cap first; a pre-parsed Secret reaches the key cap.
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/Secret too long/);
    const secret: Secret = ['P2PK', { nonce: 'a', data: PUBKEY, tags: [['pubkeys', ...keys]] }];
    expect(() => getP2PKExpectedWitnessPubkeys(secret)).toThrow(/Too many pubkeys/);
  });

  test('a secret with too many refund pubkeys is rejected before per-key work', () => {
    const keys = Array.from({ length: 65 }, () => PUBKEY);
    const tag = keys.map((k) => `"${k}"`).join(',');
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      // A normal main key passes its cap; the oversized refund tag trips the refund cap.
      secret: `["P2PK",{"nonce":"a","data":"${PUBKEY}","tags":[["refund",${tag}]]}]`,
    };
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/Secret too long/);
    const secret: Secret = [
      'P2PK',
      {
        nonce: 'a',
        data: PUBKEY,
        tags: [
          ['locktime', '1'],
          ['refund', ...keys],
        ],
      },
    ];
    expect(() => getP2PKExpectedWitnessPubkeys(secret)).toThrow(/Too many refund pubkeys/);
  });

  test('sign and verify proofs', async () => {
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    const proof1: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };

    const proof2: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };

    const proofs = [proof1, proof2];

    const signedProofs = signP2PKProofs(proofs, bytesToHex(PRIVKEY));
    const verify0 = isP2PKSpendAuthorised(signedProofs[0]);
    const verify1 = isP2PKSpendAuthorised(signedProofs[1]);
    expect(verify0).toBe(true);
    expect(verify1).toBe(true);
  });

  test('leaves v3 point secrets untouched and unlogged', async () => {
    // Mixed inputs reach this pass whenever a melt or send carries a privkey.
    // The v3 proof signs the transaction elsewhere, so it must not be parsed here.
    const warn = vi.fn();
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    const p2pkProof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };
    const v3Proof: Proof = {
      amount: Amount.from(1),
      C: 'b7a4881059133fd91a8753600d9a5e524c65d6224f6fe2d5aef9e59f1507fdad90b3b4d48ee46da5c8dfaa0b88e28b69',
      id: '02ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d',
      secret: '02' + 'ab'.repeat(32),
    };

    const signedProofs = signP2PKProofs([p2pkProof, v3Proof], bytesToHex(PRIVKEY), {
      warn,
    } as never);

    expect(isP2PKSpendAuthorised(signedProofs[0])).toBe(true);
    expect(signedProofs[1]).toBe(v3Proof); // untouched, no witness added
    expect(warn).not.toHaveBeenCalled();
  });

  test('sign and verify proofs, different keys', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    const secretStr2 = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY2}"}]`;
    const proof1: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };

    const proof2: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr2,
    };

    const proofs = [proof1, proof2];

    const signedProofs = signP2PKProofs(proofs, [bytesToHex(PRIVKEY), bytesToHex(PRIVKEY2)]);
    const verify0 = isP2PKSpendAuthorised(signedProofs[0]);
    const verify1 = isP2PKSpendAuthorised(signedProofs[1]);
    expect(verify0).toBe(true);
    expect(verify1).toBe(true);
  });

  test('sign and verify proofs, multiple keys', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["n_sigs","2"],["pubkeys","${PUBKEY2}"]]}]`;
    const secretStr2 = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["n_sigs","1"],["pubkeys","${PUBKEY2}"]]}]`;
    const proof1: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };

    const proof2: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr2,
    };

    const proofs = [proof1, proof2];
    expect(hasP2PKSignedProof(PUBKEY, proof1)).toBe(false);
    const signedProofs = signP2PKProofs(proofs, [bytesToHex(PRIVKEY), bytesToHex(PRIVKEY2)]);
    const verify0 = isP2PKSpendAuthorised(signedProofs[0]);
    const verify1 = isP2PKSpendAuthorised(signedProofs[1]);
    expect(verify0).toBe(true);
    expect(verify1).toBe(true);
  });

  test('sign and verify proofs, insufficient and incorrect keys', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["n_sigs","2"],["pubkeys","${PUBKEY2}"]]}]`;
    const secretStr2 = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY2}","tags":[["n_sigs","1"]]}]`;
    const proof1: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };

    const proof2: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr2,
    };

    const proofs = [proof1, proof2];

    const signedProofs = signP2PKProofs(proofs, [bytesToHex(PRIVKEY)]);
    const verify0 = isP2PKSpendAuthorised(signedProofs[0]);
    expect(verify0).toBe(false); // 2 required, 1 given
    const verify1 = isP2PKSpendAuthorised(signedProofs[1]);
    expect(verify1).toBe(false); // 1 required, wrong one given
  });

  test('sign and verify proofs, expired lock, 2 n_sigs, 2 refund keys, unspecified n_sigs_refund', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));
    const PRIVKEY3 = schnorr.utils.randomSecretKey();
    const PUBKEY3 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY3));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["n_sigs","2"],["locktime","212"],["pubkeys","${PUBKEY2}"],["refund","${PUBKEY2}","${PUBKEY3}"]]}]`;
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(false); // not signed
    const signedProofs = signP2PKProofs([proof], [bytesToHex(PRIVKEY2)]);
    expect(isP2PKSpendAuthorised(signedProofs[0])).toBe(true); // signed
  });

  test('verify unlocked proofs and bad witness', async () => {
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["locktime","123"]]}]`;
    const proof1: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
      witness: { signatures: ['foo'] },
    };
    // const signedProofs = signP2PKProofs([proof1], [bytesToHex(PRIVKEY)]);
    expect(isP2PKSpendAuthorised(proof1, new ConsoleLogger('debug'))).toBe(true);
    expect(hasP2PKSignedProof(PUBKEY, proof1)).toBe(false);
  });
});

describe('test getP2PKSigFlag', () => {
  test('non-p2pk secret', async () => {
    const secretStr = `["BAD",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    expect(() => getP2PKSigFlag(secretStr)).toThrow(/Invalid secret kind/);
  });
  test('unspecified sigflag', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["pubkeys","${PUBKEY2}"]]}]`;
    const parsed: Secret = parseP2PKSecret(secretStr);
    const result = getP2PKSigFlag(parsed);
    expect(result).toBe('SIG_INPUTS'); // default
    expect(getP2PKSigFlag(secretStr)).toBe('SIG_INPUTS'); // default
  });
  test('SIG_INPUTS sigflag', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["sigflag","SIG_INPUTS"],["pubkeys","${PUBKEY2}"]]}]`;
    const parsed: Secret = parseP2PKSecret(secretStr);
    const result = getP2PKSigFlag(parsed);
    expect(result).toBe('SIG_INPUTS'); // default
    expect(getP2PKSigFlag(secretStr)).toBe('SIG_INPUTS'); // default
  });
  test('SIG_ALL sigflag', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["sigflag","SIG_ALL"],["pubkeys","${PUBKEY2}"]]}]`;
    const parsed: Secret = parseP2PKSecret(secretStr);
    const result = getP2PKSigFlag(parsed);
    expect(result).toBe('SIG_ALL');
    expect(getP2PKSigFlag(secretStr)).toBe('SIG_ALL');
  });
  test('invalid sigflag throws', () => {
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["sigflag","FOOBAR"]]}]`;
    expect(() => getP2PKSigFlag(secretStr)).toThrow(
      'Invalid sigflag "FOOBAR": must be "SIG_INPUTS" or "SIG_ALL"',
    );
  });
  test('parseP2PKSecret rejects inherited object keys as sigflag values', () => {
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["sigflag","toString"]]}]`;
    expect(() => parseP2PKSecret(secretStr)).toThrow(
      'Invalid sigflag "toString": must be "SIG_INPUTS" or "SIG_ALL"',
    );
  });
});

describe('verifyP2PKSpendingConditions metadata', () => {
  test('non-p2pk secret', async () => {
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: `["BAD",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`,
    };
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/Invalid secret kind/);
  });

  test('surfaces default permanent locktime and main signer set', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["pubkeys","${PUBKEY2}"]]}]`,
    };

    const result = verifyP2PKSpendingConditions(proof);
    expect(result).toMatchObject({
      success: false,
      path: 'FAILED',
      locktime: Infinity,
      lockState: 'PERMANENT',
      main: { requiredSigners: 1, receivedSigners: [] },
    });
    expect(result.main.pubkeys).toHaveLength(2);
  });

  test('surfaces explicit expired locktime and unlocked path without refund keys', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["n_sigs","2"],["locktime","212"],["pubkeys","${PUBKEY2}"]]}]`,
    };

    const result = verifyP2PKSpendingConditions(proof);
    expect(result).toMatchObject({
      success: true,
      path: 'UNLOCKED',
      locktime: 212,
      lockState: 'EXPIRED',
      main: { requiredSigners: 0, receivedSigners: [] },
    });
    expect(result.main.pubkeys).toHaveLength(2);
  });

  test('surfaces refund signer set when refund path is active', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));
    const PRIVKEY3 = schnorr.utils.randomSecretKey();
    const PUBKEY3 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY3));
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["n_sigs","2"],["locktime","212"],["pubkeys","${PUBKEY2}"],["refund","${PUBKEY2}","${PUBKEY3}"]]}]`,
    };

    const [signed] = signP2PKProofs([proof], [bytesToHex(PRIVKEY2)]);
    const result = verifyP2PKSpendingConditions(signed);
    expect(result).toMatchObject({
      success: true,
      path: 'REFUND',
      locktime: 212,
      lockState: 'EXPIRED',
      refund: { requiredSigners: 1, receivedSigners: [PUBKEY2] },
    });
    expect(result.refund.pubkeys).toHaveLength(2);
  });
});

describe('test getP2PKExpectedWitnessPubkeys', () => {
  test('plain secret', async () => {
    const secretStr = `"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06"`;
    expect(() => getP2PKExpectedWitnessPubkeys(secretStr)).toThrow(/Invalid NUT-10 secret/);
  });
  test('unknown nut10 kind', async () => {
    const secretStr = `["BAD",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    expect(() => getP2PKExpectedWitnessPubkeys(secretStr)).toThrow(/Invalid secret kind/);
  });
  test('permanent lock, 1 pubkey', async () => {
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    const parsed: Secret = parseP2PKSecret(secretStr);
    const result = getP2PKExpectedWitnessPubkeys(parsed);
    expect(result).toStrictEqual([PUBKEY]);
    expect(getP2PKExpectedWitnessPubkeys(secretStr)).toEqual([PUBKEY]);
  });
  test('permanent lock, 2 pubkeys', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["pubkeys","${PUBKEY2}"]]}]`;
    const parsed: Secret = parseP2PKSecret(secretStr);
    const result = getP2PKExpectedWitnessPubkeys(parsed);
    expect(result).toStrictEqual([PUBKEY, PUBKEY2]);
    expect(getP2PKExpectedWitnessPubkeys(secretStr)).toEqual([PUBKEY, PUBKEY2]);
  });
  test('expired lock, 2 pubkeys, no refund keys', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["n_sigs","2"],["locktime","212"],["pubkeys","${PUBKEY2}"]]}]`;
    const parsed: Secret = parseP2PKSecret(secretStr);
    const result = getP2PKExpectedWitnessPubkeys(parsed);
    expect(result).toStrictEqual([]);
    expect(getP2PKExpectedWitnessPubkeys(secretStr)).toEqual([]);
  });
  test('expired lock, 2 pubkeys, 2 refund keys', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));
    const PRIVKEY3 = schnorr.utils.randomSecretKey();
    const PUBKEY3 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY3));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}","tags":[["n_sigs","2"],["locktime","212"],["pubkeys","${PUBKEY2}"],["refund","${PUBKEY2}","${PUBKEY3}"]]}]`;
    const parsed: Secret = parseP2PKSecret(secretStr);
    const result = getP2PKExpectedWitnessPubkeys(parsed);
    expect(result).toStrictEqual([PUBKEY, PUBKEY2, PUBKEY3]);
    expect(getP2PKExpectedWitnessPubkeys(secretStr)).toEqual([PUBKEY, PUBKEY2, PUBKEY3]);
  });
});

describe('test signP2PKProof', () => {
  test('non-p2pk secret', async () => {
    const secretStr = `["BAD",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
    };
    expect(() => signP2PKProof(proof, bytesToHex(PRIVKEY))).toThrow(/Invalid secret kind/);
  });
  test('can only sign and verify once', async () => {
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
      witness:
        '{"signatures":["60f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383"]}',
    };
    // first signing
    const signedProof = signP2PKProof(proof, bytesToHex(PRIVKEY));
    const verify = isP2PKSpendAuthorised(signedProof);
    expect(verify).toBe(true);
    // The entry no listed key made is left out.
    expect((signedProof.witness as P2PKWitness).signatures).toHaveLength(1);
    // try signing again
    expect(() => signP2PKProof(signedProof, bytesToHex(PRIVKEY))).toThrow(
      `Proof already signed by [02|03]${PUBKEY.slice(2)}`,
    );
  });
  test('not eligible to sign', async () => {
    const PRIVKEY2 = schnorr.utils.randomSecretKey();
    const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));

    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`;
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
      witness:
        '{"signatures":["60f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383"]}',
    };
    expect(() => signP2PKProof(proof, bytesToHex(PRIVKEY2))).toThrow(
      `Signature not required from [02|03]${PUBKEY2.slice(2)}`,
    );
  });
  test('refuses a message override on a SIG_INPUTS proof', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: createP2PKsecret(PUBKEY),
    };
    // SIG_INPUTS signs the secret and nothing else.
    const other = computeMessageDigest('other message');
    expect(() => signP2PKProof(proof, bytesToHex(PRIVKEY), other)).toThrow(/SIG_ALL/);
    // The batch signer logs and leaves the proof unsigned rather than throwing.
    const logger: Logger = { ...NULL_LOGGER, warn: vi.fn() };
    const [unsigned] = signP2PKProofs([proof], bytesToHex(PRIVKEY), logger, other);
    expect(unsigned.witness).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/SIG_ALL/));
  });
  test('refuses to sign a SIG_ALL proof without the digest to sign', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: createP2PKsecret(PUBKEY, [['sigflag', 'SIG_ALL']]),
    };
    // A SIG_ALL witness must sign the transaction message, never the bare secret.
    expect(() => signP2PKProof(proof, bytesToHex(PRIVKEY))).toThrow(/digest to sign/);
    // The batch signer logs and leaves the proof unsigned rather than throwing.
    const logger: Logger = { ...NULL_LOGGER, warn: vi.fn() };
    const [unsigned] = signP2PKProofs([proof], bytesToHex(PRIVKEY), logger);
    expect(unsigned.witness).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/digest to sign/));
  });
  test('sign with 02-prepended Nostr key', async () => {
    const PRIVKEY2 = '622320785910d6aac0d5406ce1b6ef1640ab97c2acdea6a246eb6859decd6230'; // produces an Odd Y-parity pubkey
    const PUBKEY2 = '02' + bytesToHex(schnorr.getPublicKey(hexToBytes(PRIVKEY2))); // Prepended x-only pubkey
    const PUBKEY3 = bytesToHex(getPubKeyFromPrivKey(hexToBytes(PRIVKEY2))); // full 33-byte pubkey
    expect(PUBKEY3).toMatch(/^03/); // Verify it really is an odd Y-parity key
    const secretStr = `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY2}"}]`;
    const proof: Proof = {
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      id: '00000000000',
      secret: secretStr,
      witness:
        '{"signatures":["60f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383"]}',
    };
    const signedProof = signP2PKProof(proof, PRIVKEY2);
    const verify = isP2PKSpendAuthorised(signedProof);
    expect(verify).toBe(true);
    expect((signedProof.witness as P2PKWitness).signatures).toHaveLength(1);
  });
});

describe('test getP2PKWitnessSignatures', () => {
  test('undefined witness', async () => {
    const witness = undefined;
    const result = getP2PKWitnessSignatures(witness);
    expect(result).toStrictEqual([]);
  });
  test('malformed witness is treated as absent without console output', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = getP2PKWitnessSignatures('malformed');
    expect(result).toStrictEqual([]);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });
  test('string witness', async () => {
    const witness =
      '{"signatures":["60f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383"]}';
    const result = getP2PKWitnessSignatures(witness);
    expect(result).toStrictEqual([
      '60f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383',
    ]);
  });
  test('P2PKWitness witness', async () => {
    const witness: P2PKWitness = {
      signatures: [
        '60f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383',
        '70f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383',
      ],
    };
    const result = getP2PKWitnessSignatures(witness);
    expect(result).toStrictEqual([
      '60f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383',
      '70f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383',
    ]);
  });
});

describe('test p2pk verify', () => {
  test('test no witness', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      id: '00000000',
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      secret: `["P2PK",{"nonce":"76f5bf3e36273bf1a09006ef32d4551c07a34e218c2fc84958425ad00abdfe06","data":"${PUBKEY}"}]`,
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(false);
  });
});

describe('P2BK fixed-vector ECDH tweak', () => {
  test('recomputes r and signs with derived k', () => {
    // From your stdout (integration)
    // const pubKeyAlice = '02201ced66da54f918074abb60ccd55aa51b3c917d268ddebb392f1fb7737e73c2';
    const pubKeyBob = '02afe83b2e52fb6a8e812e345252ef93cef8ca9f3267e64a5779da0c20a8d19aaf';
    // const privKeyAlice = '8e41503e855ba9b08dd0883ab2f70ac2f66147489002e0c933d9e6f6db79505a';
    const privKeyBob = '834b0304b83bb285b99982a83a3c1b6ebe0257171c3998a99fb5c7973164fa5d';

    // Setup the Proof
    const idHex = '009a1f293253e41e';
    const p2pk_e = '02909b0298835a72f5bd08c478a36ead7e3d7594df1148a70fd146a99bd5368772';
    const secretStr =
      '["P2PK",{"nonce":"99ee92f310d92932019827217ba1ed9a902529186d7e5ae12f1fd85df5a13ef0","data":"03a0b460e6099f87751c1ca38887aed0586a2a59cb09334f3b4b401c7a2096384f","tags":[]}]';
    const secret = JSON.parse(secretStr) as ['P2PK', { data: string; tags?: string[][] }];

    // Base pubkey P (Bob) and blinded P′ from secret.data (slot i = 0)
    const P = secp256k1.Point.fromHex(pubKeyBob);
    const Pblnd = secp256k1.Point.fromHex(secret[1].data);

    // ECDH: Z = p*E, r0 = H(DST||X(Z)||kid||i) mod n
    const E = secp256k1.Point.fromHex(p2pk_e);
    const pBig = secp256k1.Point.Fn.fromBytes(hexToBytes(privKeyBob));
    const Z = E.multiply(pBig);
    const Zx = Z.toBytes(false).slice(1, 33); // 32B X from uncompressed SEC1
    const i0 = new Uint8Array([0x00]);
    const r = secp256k1.Point.Fn.fromBytes(
      sha256(new Uint8Array([...utf8ToBytes('Cashu_P2BK_v1'), ...Zx, ...i0])),
    );

    // Check blinded point matches P + r·G
    const expectPprime = P.add(secp256k1.Point.BASE.multiply(r));
    expect(Pblnd.toHex(true)).toBe(expectPprime.toHex(true));

    // Now exercise signing end-to-end
    const proof = {
      amount: Amount.from(64),
      id: idHex,
      C: '03657c5d884350d232dd219cfd68b1f19bc844c324d08d66e1f1db64106410de39', // any point is fine here
      secret: secretStr,
      p2pk_e,
    };

    const [signed] = signP2PKProofs([proof], privKeyBob);
    expect(isP2PKSpendAuthorised(signed as any)).toBe(true);
    // Also assert witness actually got added
    expect((signed as any).witness?.signatures?.length).toBeGreaterThan(0);
  });
});

describe('P2BK roundtrips (deriveP2BKBlindedPubkeys in secret -> signP2PKProofs)', () => {
  const pAlice = bytesToHex(createRandomSecretKey());
  const pBob = bytesToHex(createRandomSecretKey());
  const PAlice = bytesToHex(getPubKeyFromPrivKey(hexToBytes(pAlice))); // 33-byte SEC1 hex
  const PBob = bytesToHex(getPubKeyFromPrivKey(hexToBytes(pBob)));
  const kidHex = '009a1f293253e41e'; // keyset id (hex)
  test('single key: derived k signs (ECDH path via p2pk_e)', () => {
    // Create blinded key for Bob, along with ephemeral pubkey "E"
    const {
      blinded: [P0_],
      Ehex: E,
    } = deriveP2BKBlindedPubkeys([PBob]);

    // Minimal P2PK secret with the blinded data key
    const secret = createP2PKsecret(P0_, []);

    // Proof-like object handed to signer
    const proof = {
      amount: Amount.from(1),
      id: kidHex,
      C: '03'.padEnd(66, '0'),
      secret,
      p2pk_e: E,
    } as any;

    // Bob signs using derived k; verify succeeds and witness is present
    const [signed] = signP2PKProofs([proof], pBob);
    expect(isP2PKSpendAuthorised(signed)).toBe(true);
    expect(getP2PKWitnessSignatures((signed as any).witness).length).toBeGreaterThan(0);
  });

  test('multi-key 2-of-2: one signature insufficient, two succeed', () => {
    // Create blinded keys for Alice and Bob, along with ephemeral pubkey "E"
    const {
      blinded: [P0_, P1_],
      Ehex: E,
    } = deriveP2BKBlindedPubkeys([PAlice, PBob]);

    // P2PK secret: lock requires 2 signatures across [P0_, P1_]
    const secret = createP2PKsecret(P0_, [
      ['pubkeys', P1_],
      ['n_sigs', '2'],
    ]);
    // Proof-like object handed to signer
    const base = {
      amount: Amount.from(1),
      id: kidHex,
      C: '03'.padEnd(66, '0'),
      secret,
      p2pk_e: E,
    } as any;

    // Only Alice signs -> insufficient (witness added, but verify = false)
    const [oneSigned] = signP2PKProofs([structuredClone(base)], pAlice);
    expect(isP2PKSpendAuthorised(oneSigned)).toBe(false);
    expect(getP2PKWitnessSignatures(oneSigned.witness).length).toBe(1);

    // Both Alice & Bob sign -> satisfies 2-of-2
    const [twoSigned] = signP2PKProofs([structuredClone(base)], [pAlice, pBob]);
    expect(isP2PKSpendAuthorised(twoSigned)).toBe(true);
    expect(getP2PKWitnessSignatures(twoSigned.witness).length).toBe(2);
  });
});

describe('NUT-11 helper edge cases', () => {
  test('parseP2PKSecret: Uint8Array input and invalid JSON path', () => {
    const s = `["P2PK",{"nonce":"aa","data":"${PUBKEY}"}]`;
    const parsed = parseP2PKSecret(s);
    expect(parsed[0]).toBe('P2PK');
    expect(() => parseP2PKSecret('not-json')).toThrow("Can't parse secret");
  });

  test('getP2PKExpectedWitnessPubkeys: malformed secret throws', () => {
    expect(() => getP2PKExpectedWitnessPubkeys('not-json')).toThrow(/Can't parse secret/);
  });

  test('getP2PKWitnessPubkeys: duplicate normalized keys in proof are rejected', () => {
    const upper = '02' + _xonly('m').toUpperCase(); // same key, uppercase
    const lower = '02' + _xonly('m'); // canonical form
    // Hand-craft a secret with duplicate pubkeys that differ only in case
    const s = `["P2PK",{"nonce":"aa","data":"${upper}","tags":[["pubkeys","${lower}"]]}]`;
    expect(() => getP2PKExpectedWitnessPubkeys(s)).toThrow(
      'Duplicate main pubkeys are not allowed',
    );
  });

  test('getP2PKWitnessPubkeys: x-only key in a proof secret is rejected as non-compliant', () => {
    // A proof locked with an x-only key is unspendable on spec-conformant mints
    // (eg CDK rejects the swap), so parsing fails loudly instead of lifting the key.
    const s = `["P2PK",{"nonce":"aa","data":"${PUBKEY}","tags":[["pubkeys","${_xonly('m')}"]]}]`;
    expect(() => getP2PKExpectedWitnessPubkeys(s)).toThrow(/prepend '02'/);
  });

  test('getP2PKWitnessPubkeys: parity-distinct duplicates in proof are rejected', () => {
    const x = _xonly('n');
    const even = `02${x}`;
    const odd = `03${x}`;
    const s = `["P2PK",{"nonce":"aa","data":"${even}","tags":[["pubkeys","${odd}"]]}]`;
    expect(() => getP2PKExpectedWitnessPubkeys(s)).toThrow(
      'Duplicate main pubkeys are not allowed',
    );
  });

  test('getP2PKWitnessRefundkeys: duplicate normalized refund keys in proof are rejected', () => {
    const upper = '03' + _xonly('r').toUpperCase();
    const lower = '03' + _xonly('r');
    const s = `["P2PK",{"nonce":"aa","data":"${PUBKEY}","tags":[["locktime","1"],["refund","${upper}","${lower}"]]}]`;
    expect(() => getP2PKExpectedWitnessPubkeys(s)).toThrow(
      'Duplicate refund pubkeys are not allowed',
    );
  });

  test('getP2PKWitnessPubkeys: rejects secret with invalid pubkey in pubkeys tag', () => {
    const valid = '02' + 'bb'.repeat(32);
    const s = `["P2PK",{"nonce":"aa","data":"${valid}","tags":[["pubkeys","not-a-key"]]}]`;
    expect(() => getP2PKExpectedWitnessPubkeys(s)).toThrow(/Invalid pubkey/);
  });

  test('getP2PKWitnessRefundkeys: rejects secret with invalid pubkey in refund tag', () => {
    const valid = '03' + 'dd'.repeat(32);
    const s = `["P2PK",{"nonce":"aa","data":"${PUBKEY}","tags":[["locktime","1"],["refund","${valid}","bad"]]}]`;
    expect(() => getP2PKExpectedWitnessPubkeys(s)).toThrow(/Invalid pubkey/);
  });
});

describe('schnorrVerifyMessage & hasP2PKSignedProof', () => {
  test('direct verify works with 33-byte compressed pubkey and fails with wrong pubkey', () => {
    const priv = schnorr.utils.randomSecretKey();
    const pubCompressed = bytesToHex(getPubKeyFromPrivKey(priv)); // 33 bytes (66 hex)
    const secret = `["P2PK",{"nonce":"aa","data":"${pubCompressed}"}]`;
    const sig = schnorrSignMessage(secret, priv);

    expect(schnorrVerifyMessage(sig, secret, pubCompressed)).toBe(true);

    const wrongPriv = schnorr.utils.randomSecretKey();
    const wrongPubCompressed = bytesToHex(getPubKeyFromPrivKey(wrongPriv));
    expect(schnorrVerifyMessage(sig, secret, wrongPubCompressed)).toBe(false);
  });

  test('logs and returns false on invalid pubkey hex', () => {
    const secret = `["P2PK",{"nonce":"aa","data":"${PUBKEY}"}]`;
    const sig = schnorrSignMessage(secret, PRIVKEY);
    expect(schnorrVerifyMessage(sig, secret, 'nothex')).toBe(false);
  });

  test('returns false on invalid signature hex', () => {
    const secret = `["P2PK",{"nonce":"aa","data":"${PUBKEY}"}]`;
    expect(schnorrVerifyMessage('foo', secret, PUBKEY)).toBe(false);
  });

  test('hasP2PKSignedProof true/false/no-witness', () => {
    const priv = schnorr.utils.randomSecretKey();
    const pub = bytesToHex(getPubKeyFromPrivKey(priv));
    const secret = `["P2PK",{"nonce":"aa","data":"${pub}"}]`;
    const sig = schnorrSignMessage(secret, priv);

    const proofWithMatch: Proof = {
      amount: Amount.from(1),
      id: 'a',
      C: '03'.padEnd(66, '0'),
      secret,
      witness: { signatures: [sig] },
    };
    expect(hasP2PKSignedProof(pub, proofWithMatch)).toBe(true);

    const otherPriv = schnorr.utils.randomSecretKey();
    const otherPub = bytesToHex(getPubKeyFromPrivKey(otherPriv));
    expect(hasP2PKSignedProof(otherPub, proofWithMatch)).toBe(false);

    const noWitness: Proof = { amount: Amount.from(1), id: 'b', C: '03'.padEnd(66, '0'), secret };
    expect(hasP2PKSignedProof(pub, noWitness)).toBe(false);
  });
  test('returns false with non json witness string', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      id: 'mw',
      C: '03'.padEnd(66, '0'),
      secret: `["P2PK",{"nonce":"aa","data":"${PUBKEY}"}]`,
      witness: 'not-json',
    };
    expect(hasP2PKSignedProof(PUBKEY, proof)).toBe(false);
  });
  test('throws on SIG_ALL secret', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      id: 'mw',
      C: '03'.padEnd(66, '0'),
      secret: `["P2PK",{"nonce":"aa","data":"${PUBKEY}","tags":[["sigflag","SIG_ALL"]]}]`,
      witness: 'not-json',
    };
    expect(() => {
      hasP2PKSignedProof(PUBKEY, proof);
    }).toThrow(/Cannot verify a SIG_ALL proof/);
    expect(() => {
      isP2PKSpendAuthorised(proof);
    }).toThrow(/Cannot verify a SIG_ALL proof/);
  });
});

describe('buildP2PKSigAllMessageV0, SIG_ALL aggregation', () => {
  // Helpers
  const mkProof = (secret: string, C: string) => ({ secret, C }) as any; // keep minimal shape for this unit

  const mkOutput = (amount: number | string, B_: string) =>
    ({ blindedMessage: { amount, B_ } }) as any;

  test('concatenates inputs then outputs, no separators, in given order', () => {
    const inputs = [mkProof('sA', 'ca'), mkProof('sB', 'cb')];
    const outputs = [mkOutput(2, 'B2'), mkOutput(5, 'B5')];

    const msg = buildP2PKSigAllMessageV0(inputs, outputs);

    // manual expectation, inputs first, then outputs, no separators
    const expected = ['sA', 'ca', 'sB', 'cb', '2', 'B2', '5', 'B5'].join('');
    expect(msg).toBe(expected);
  });

  test('lowercases C and refuses one that is not a string', () => {
    expect(buildP2PKSigAllMessageV0([mkProof('s', 'CA')], [])).toBe('sca');
    expect(() => buildP2PKSigAllMessageV0([{ secret: 's' } as never], [])).toThrow(
      'SIG_ALL input C must be a hex string',
    );
  });

  test('appends quoteId at the end when provided', () => {
    const inputs = [mkProof('s1', 'C1')];
    const outputs = [mkOutput(1, 'B1')];

    const msgNoQuote = buildP2PKSigAllMessageV0(inputs, outputs);
    const msgWithQuote = buildP2PKSigAllMessageV0(inputs, outputs, 'quote-xyz');

    expect(msgWithQuote).toBe(msgNoQuote + 'quote-xyz');
    expect(msgWithQuote).not.toBe(msgNoQuote);
  });

  test('amounts are stringified consistently', () => {
    const inputs = [mkProof('s', 'C')];
    const outNum = [mkOutput(7, 'B7')];
    const outStr = [mkOutput('7', 'B7')];

    const mNum = buildP2PKSigAllMessageV0(inputs, outNum);
    const mStr = buildP2PKSigAllMessageV0(inputs, outStr);

    expect(mNum).toBe(mStr);
  });

  test('changing any input field changes the message', () => {
    const baseInputs = [mkProof('s1', 'C1')];
    const outputs = [mkOutput(3, 'B3')];

    const m1 = buildP2PKSigAllMessageV0(baseInputs, outputs);
    const m2 = buildP2PKSigAllMessageV0([mkProof('s2', 'C1')], outputs);
    const m3 = buildP2PKSigAllMessageV0([mkProof('s1', 'C2')], outputs);

    expect(m2).not.toBe(m1);
    expect(m3).not.toBe(m1);
  });

  test('changing any output field changes the message', () => {
    const inputs = [mkProof('s1', 'C1')];
    const m1 = buildP2PKSigAllMessageV0(inputs, [mkOutput(3, 'B3')]);
    const m2 = buildP2PKSigAllMessageV0(inputs, [mkOutput(4, 'B3')]); // amount changed
    const m3 = buildP2PKSigAllMessageV0(inputs, [mkOutput(3, 'B4')]); // B_ changed

    expect(m2).not.toBe(m1);
    expect(m3).not.toBe(m1);
  });

  test('order of inputs affects the message', () => {
    const inputsA = [mkProof('sA', 'CA'), mkProof('sB', 'CB')];
    const inputsB = [...inputsA].reverse();
    const outputs = [mkOutput(1, 'B1')];

    const mA = buildP2PKSigAllMessageV0(inputsA, outputs);
    const mB = buildP2PKSigAllMessageV0(inputsB, outputs);

    expect(mA).not.toBe(mB);
  });

  test('order of outputs affects the message', () => {
    const inputs = [mkProof('s', 'C')];
    const outputsA = [mkOutput(1, 'B1'), mkOutput(2, 'B2')];
    const outputsB = [...outputsA].reverse();

    const mA = buildP2PKSigAllMessageV0(inputs, outputsA);
    const mB = buildP2PKSigAllMessageV0(inputs, outputsB);

    expect(mA).not.toBe(mB);
  });

  test('empty arrays are allowed, quoteId only contributes when present', () => {
    const mNone = buildP2PKSigAllMessageV0([], []);
    const mQuoteOnly = buildP2PKSigAllMessageV0([], [], 'q123');

    expect(mNone).toBe('');
    expect(mQuoteOnly).toBe('q123');
  });

  test('is stable across repeated calls with identical data', () => {
    const inputs = [mkProof('s1', 'C1'), mkProof('s2', 'C2')];
    const outputs = [mkOutput(9, 'B9')];
    const q = 'q999';

    const m1 = buildP2PKSigAllMessageV0(inputs, outputs, q);
    const m2 = buildP2PKSigAllMessageV0(inputs, outputs, q);

    expect(m1).toBe(m2);
  });
});

describe('assertSigAllInputs, SIG_ALL validation', () => {
  // Helpers to keep tests short and readable
  // Raw NUT-10 secrets: these fixtures use placeholder data, which createP2PKsecret refuses.
  const mkSecret = (data: string, tags = [['sigflag', 'SIG_ALL']]) =>
    createSecret('P2PK', data, tags);

  const mkProof = (secret: string) => ({ secret }) as any;

  test('throws when no proofs are provided', () => {
    expect(() => assertSigAllInputs([])).toThrow('No proofs');
  });

  test('throws when first proof is not P2PK', () => {
    const badSecret = createSecret('OTHER', 'x', []);
    expect(() => assertSigAllInputs([mkProof(badSecret)])).toThrow(/Invalid secret kind/);
  });

  test('throws when first proof is not SIG_ALL', () => {
    const secret = mkSecret('x', [['sigflag', 'SIG_INPUTS']]);
    expect(() => assertSigAllInputs([mkProof(secret)])).toThrow('First proof is not SIG_ALL');
  });

  test('returns silently when one valid SIG_ALL proof is present', () => {
    const secret = mkSecret('pubkey');
    expect(() => assertSigAllInputs([mkProof(secret)])).not.toThrow();
  });

  test('throws when any subsequent proof is not P2PK', () => {
    const s1 = mkSecret('pubkey');
    const s2 = createSecret('WRONG', 'x', [['sigflag', 'SIG_ALL']]);
    expect(() => assertSigAllInputs([mkProof(s1), mkProof(s2)])).toThrow(/Invalid secret kind/);
  });

  test('throws when any subsequent proof is not SIG_ALL', () => {
    const s1 = mkSecret('pubkey');
    const s2 = mkSecret('pubkey', [['sigflag', 'SIG_INPUTS']]);
    expect(() => assertSigAllInputs([mkProof(s1), mkProof(s2)])).toThrow('not SIG_ALL');
  });

  test('throws when data fields differ across inputs', () => {
    const s1 = mkSecret('pkA');
    const s2 = mkSecret('pkB');
    expect(() => assertSigAllInputs([mkProof(s1), mkProof(s2)])).toThrow(
      'SIG_ALL inputs must share identical Secret.data',
    );
  });

  test('throws when tags differ across inputs', () => {
    const s1 = mkSecret('pk', [
      ['sigflag', 'SIG_ALL'],
      ['locktime', '123'],
    ]);
    const s2 = mkSecret('pk', [
      ['sigflag', 'SIG_ALL'],
      ['locktime', '456'],
    ]);
    expect(() => assertSigAllInputs([mkProof(s1), mkProof(s2)])).toThrow(
      'SIG_ALL inputs must share identical Secret.tags',
    );
  });

  test('passes when all inputs have identical data and tags', () => {
    const s1 = mkSecret('pk', [
      ['sigflag', 'SIG_ALL'],
      ['n_sigs', '2'],
    ]);
    const s2 = mkSecret('pk', [
      ['sigflag', 'SIG_ALL'],
      ['n_sigs', '2'],
    ]);
    expect(() => assertSigAllInputs([mkProof(s1), mkProof(s2)])).not.toThrow();
  });
});

describe('branch coverage helpers', () => {
  const mkSecret = (data: string, tags?: string[][]) => createSecret('P2PK', data, tags);

  const p = (secret: string): Proof => ({
    secret,
    C: 'C',
    amount: 1 as any, // satisfy type if needed by your model
    id: 'x',
    witness: undefined,
  });

  test('assertSigAllInputs, tags undefined on all inputs', () => {
    const s = mkSecret('PUB', [['sigflag', 'SIG_ALL']]);
    expect(() => assertSigAllInputs([p(s), p(s)])).not.toThrow();
  });

  test('assertSigAllInputs, tags present and identical on all inputs', () => {
    const tags: string[][] = [
      ['sigflag', 'SIG_ALL'],
      ['locktime', String(Math.floor(Date.now() / 1000) + 60)], // any extra tag is fine
      ['pubkeys', 'PUB'],
    ];
    const s = mkSecret('PUB', tags);
    expect(() => assertSigAllInputs([p(s), p(s)])).not.toThrow();
  });

  test('getP2PKWitnessSignatures, witness is string with no signatures field', () => {
    const sigs = getP2PKWitnessSignatures(JSON.stringify({}));
    expect(sigs).toEqual([]); // covers string path with fallback
  });

  test('getP2PKWitnessSignatures, witness object with signatures undefined', () => {
    const sigs = getP2PKWitnessSignatures({});
    expect(sigs).toEqual([]); // covers object path with fallback
  });
});

describe('SIG_ALL, the supported message format is actually signed', () => {
  test('first proof witness contains a signature for the v0 SIG_ALL message', () => {
    // 1. Set up a keypair and a SIG_ALL P2PK secret
    const privBytes = schnorr.utils.randomSecretKey();
    const privHex = bytesToHex(privBytes);
    const pubCompressed = bytesToHex(getPubKeyFromPrivKey(privBytes)); // 33-byte SEC1

    const secret = createP2PKsecret(pubCompressed, [['sigflag', 'SIG_ALL']]);

    // 2. Build a minimal SIG_ALL input set that passes assertSigAllInputs
    const proofs: Proof[] = [
      {
        amount: Amount.from(1),
        id: '00a1',
        C: '03'.padEnd(66, '1'),
        secret,
      },
      {
        amount: Amount.from(2),
        id: '00a2',
        C: '03'.padEnd(66, '2'),
        secret,
      },
    ];

    // 3. Minimal outputs satisfying OutputDataLike
    const outputs: OutputDataLike[] = [
      {
        blindedMessage: {
          amount: 3,
          id: 'out-1',
          B_: '03'.padEnd(66, '3'),
        },
      } as any,
    ];

    const quoteId = 'quote-xyz';

    // 4. Build the SIG_ALL messages the wallet is supposed to sign
    const messages = [computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs, quoteId))];

    // 5. Mimic the wallet SIG_ALL path: start from the first proof, then sign it
    //    once per message, threading the witness through on each call.
    let signedFirst: Proof = proofs[0];

    for (const msg of messages) {
      [signedFirst] = signP2PKProofs([signedFirst], privHex, NULL_LOGGER, msg);
    }

    const sigs = getP2PKWitnessSignatures(signedFirst.witness);

    // Sanity: we appended one signature per supported format
    expect(sigs.length).toBe(messages.length);

    // 6. For each message variant, there must be at least one signature that verifies
    //    against that specific message and this pubkey.
    for (const msg of messages) {
      const hasValid = sigs.some((sig) => schnorrVerifyDigest(sig, msg, pubCompressed));
      expect(hasValid).toBe(true);
    }

    // Optional extra: none of these signatures should verify against the bare secret,
    // which would indicate we mistakenly signed proof.secret instead of the message.
    const anyOnSecret = sigs.some((sig) => schnorrVerifyMessage(sig, secret, pubCompressed));
    expect(anyOnSecret).toBe(false);
  });
});

// The following tests replicate and confirm the test vectors at:
// https://github.com/cashubtc/nuts/blob/main/tests/11-test.md
describe('NUT-11 test vectors', () => {
  const mkOutput = (amount: number | string, B_: string) =>
    ({ blindedMessage: { amount, B_ } }) as any;

  test('Valid Locktime Multisig', async () => {
    const proof: Proof = {
      amount: Amount.from(64),
      C: '02d7cd858d866fca404b5cb1ffd813946e6d19efa1af00d654080fd20266bdc0b1',
      id: '001b6c716bf42c7e',
      secret:
        '["P2PK",{"nonce":"395162bf2d0add3c66aea9f22c45251dbee6e04bd9282addbb366a94cd4fb482","data":"03ab50a667926fac858bac540766254c14b2b0334d10e8ec766455310224bbecf4","tags":[["locktime","21"],["pubkeys","0229a91adec8dd9badb228c628a07fc1bf707a9b7d95dd505c490b1766fa7dc541","033281c37677ea273eb7183b783067f5244933ef78d8c3f15b1a77cb246099c26e"],["n_sigs","2"],["refund","03ab50a667926fac858bac540766254c14b2b0334d10e8ec766455310224bbecf4","033281c37677ea273eb7183b783067f5244933ef78d8c3f15b1a77cb246099c26e"]]}]',
      witness:
        '{"signatures":["6a4dd46f929b4747efe7380d655be5cfc0ea943c679a409ea16d4e40968ce89de885d995937d5b85f24fa33a25df10990c5e11d5397199d779d5cf87d42f6627","0c266fffe2ea2358fb93b5d30dfbcefe52a5bb53d6c85f37d54723613224a256165d20dd095768f168ab2e97bc5a879f7c2a84eee8963c9bcedcd39552dbe093"]}',
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(true);
  });

  test('Valid Refund Multisig', async () => {
    const proof: Proof = {
      amount: Amount.from(64),
      C: '02d7cd858d866fca404b5cb1ffd813946e6d19efa1af00d654080fd20266bdc0b1',
      id: '001b6c716bf42c7e',
      secret:
        '["P2PK",{"nonce":"395162bf2d0add3c66aea9f22c45251dbee6e04bd9282addbb366a94cd4fb482","data":"03ab50a667926fac858bac540766254c14b2b0334d10e8ec766455310224bbecf4","tags":[["locktime","21"],["pubkeys","0229a91adec8dd9badb228c628a07fc1bf707a9b7d95dd505c490b1766fa7dc541","033281c37677ea273eb7183b783067f5244933ef78d8c3f15b1a77cb246099c26e"],["n_sigs","2"],["refund","03ab50a667926fac858bac540766254c14b2b0334d10e8ec766455310224bbecf4","033281c37677ea273eb7183b783067f5244933ef78d8c3f15b1a77cb246099c26e"]]}]',
      witness:
        '{"signatures":["d39631363480adf30433ee25c7cec28237e02b4808d4143469d4f390d4eae6ec97d18ba3cc6494ab1d04372f0838426ea296f25cb4bd8bddb296adc292eeaa96"]}',
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(true);
  });

  test('SIG_INPUTS - valid signature', async () => {
    const proof: Proof = {
      amount: Amount.from(1),
      secret:
        '["P2PK",{"nonce":"859d4935c4907062a6297cf4e663e2835d90d97ecdd510745d32f6816323a41f","data":"0249098aa8b9d2fbec49ff8598feb17b592b986e62319a4fa488a3dc36387157a7","tags":[["sigflag","SIG_INPUTS"]]}]',
      C: '02698c4e2b5f9534cd0687d87513c759790cf829aa5739184a3e3735471fbda904',
      id: '009a1f293253e41e',
      witness:
        '{"signatures":["60f3c9b766770b46caac1d27e1ae6b77c8866ebaeba0b9489fe6a15a837eaa6fcd6eaa825499c72ac342983983fd3ba3a8a41f56677cc99ffd73da68b59e1383"]}',
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(true);
  });

  test('SIG_INPUTS - invalid signature', async () => {
    const proof: Proof = {
      amount: Amount.from(1),
      secret:
        '["P2PK",{"nonce":"859d4935c4907062a6297cf4e663e2835d90d97ecdd510745d32f6816323a41f","data":"0249098aa8b9d2fbec49ff8598feb17b592b986e62319a4fa488a3dc36387157a7","tags":[["sigflag","SIG_INPUTS"]]}]',
      C: '02698c4e2b5f9534cd0687d87513c759790cf829aa5739184a3e3735471fbda904',
      id: '009a1f293253e41e',
      witness:
        '{"signatures":["83564aca48c668f50d022a426ce0ed19d3a9bdcffeeaee0dc1e7ea7e98e9eff1840fcc821724f623468c94f72a8b0a7280fa9ef5a54a1b130ef3055217f467b3"]}',
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(false);
  });

  test('SIG_INPUTS - 2 signatures required to meet multi-signature', async () => {
    const proof: Proof = {
      amount: Amount.from(1),
      secret:
        '["P2PK",{"nonce":"0ed3fcb22c649dd7bbbdcca36e0c52d4f0187dd3b6a19efcc2bfbebb5f85b2a1","data":"0249098aa8b9d2fbec49ff8598feb17b592b986e62319a4fa488a3dc36387157a7","tags":[["pubkeys","0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798","02142715675faf8da1ecc4d51e0b9e539fa0d52fdd96ed60dbe99adb15d6b05ad9"],["n_sigs","2"],["sigflag","SIG_INPUTS"]]}]',
      C: '02698c4e2b5f9534cd0687d87513c759790cf829aa5739184a3e3735471fbda904',
      id: '009a1f293253e41e',
      witness:
        '{"signatures":["83564aca48c668f50d022a426ce0ed19d3a9bdcffeeaee0dc1e7ea7e98e9eff1840fcc821724f623468c94f72a8b0a7280fa9ef5a54a1b130ef3055217f467b3","9a72ca2d4d5075be5b511ee48dbc5e45f259bcf4a4e8bf18587f433098a9cd61ff9737dc6e8022de57c76560214c4568377792d4c2c6432886cc7050487a1f22"]}',
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(true);
  });

  test('SIG_INPUTS - one signature failing multi-signature', async () => {
    const proof: Proof = {
      amount: Amount.from(1),
      secret:
        '["P2PK",{"nonce":"0ed3fcb22c649dd7bbbdcca36e0c52d4f0187dd3b6a19efcc2bfbebb5f85b2a1","data":"0249098aa8b9d2fbec49ff8598feb17b592b986e62319a4fa488a3dc36387157a7","tags":[["pubkeys","0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798","02142715675faf8da1ecc4d51e0b9e539fa0d52fdd96ed60dbe99adb15d6b05ad9"],["n_sigs","2"],["sigflag","SIG_INPUTS"]]}]',
      C: '02698c4e2b5f9534cd0687d87513c759790cf829aa5739184a3e3735471fbda904',
      id: '009a1f293253e41e',
      witness:
        '{"signatures":["83564aca48c668f50d022a426ce0ed19d3a9bdcffeeaee0dc1e7ea7e98e9eff1840fcc821724f623468c94f72a8b0a7280fa9ef5a54a1b130ef3055217f467b3"]}',
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(false);
  });

  test('SIG_INPUTS - signature from refund key, spendable because locktime is in the past', async () => {
    const proof: Proof = {
      amount: Amount.from(64),
      C: '0257353051c02e2d650dede3159915c8be123ba4f47cf33183c7fedd20bd91a79b',
      id: '001b6c716bf42c7e',
      secret:
        '["P2PK",{"nonce":"4bc88ee09d1886c7461d45da205ca3274e1e3d9da2667c4865045cb18265a407","data":"03d5edeb839be873df2348785506d36565f3b8f390fb931709a422b5a247ddefb1","tags":[["locktime","21"],["refund","0234ad87e907e117db1590cc20a3942ffdfd5137aa563d36095d5cf5f96bada122"]]}]',
      witness:
        '{"signatures":["b316c2ff9c15f0c5c3d230e99ad94bc76a11dfccbdc820366a3db7210288f22ef6cedcded1152904ec31056d1d5176d83a2d96df5cd4ff86afdde1c90c63af5e"]}',
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(true);
  });

  test('SIG_INPUTS - signature from refund key, NOT spendable because locktime is in the future', async () => {
    const proof: Proof = {
      amount: Amount.from(64),
      C: '0215865e3b30bdf6f5cdc1ee2c33379d5629bdf2eff2595603d939ff8c65d80586',
      id: '001b6c716bf42c7e',
      secret:
        '["P2PK",{"nonce":"0c3d085898f1abf2b5521035f4d0f4ecf68c6a5109f6bc836833a1188f06be65","data":"03206e0d488387a816bbafd957be51b073432c6c7a403ec4c2a0b27647326c5150","tags":[["locktime","99999999999"],["refund","026acbcd0fff3a424499c83ec892d3155c9d1984438659f448d9d0f1af3e92276a"]]}]',
      witness:
        '{"signatures":["e5b10d7627ab39bd0cefa219c63752a0026aa5ae754b91a0c7ee2596222f87942c442aca2957166a6b468350c09c9968792784d2ae7c42fc91739b55689f4c7a"]}',
    };
    expect(isP2PKSpendAuthorised(proof)).toBe(false);
  });

  test('SIG_ALL - SwapRequest valid msg_to_sign', async () => {
    const proof: Proof[] = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["P2PK",{"nonce":"c7f280eb55c1e8564e03db06973e94bc9b666d9e1ca42ad278408fe625950303","data":"030d8acedfe072c9fa449a1efe0817157403fbec460d8e79f957966056e5dd76c1","tags":[["sigflag","SIG_ALL"]]}]',
        C: '02c97ee3d1db41cf0a3ddb601724be8711a032950811bf326f8219c50c4808d3cd',
        witness:
          '{"signatures":["ce017ca25b1b97df2f72e4b49f69ac26a240ce14b3690a8fe619d41ccc42d3c1282e073f85acd36dc50011638906f35b56615f24e4d03e8effe8257f6a808538"]}',
      },
    ];
    const outputs = mkOutput(
      2,
      '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39',
    );
    expect(buildP2PKSigAllMessageV0(proof, [outputs])).toEqual(
      '["P2PK",{"nonce":"c7f280eb55c1e8564e03db06973e94bc9b666d9e1ca42ad278408fe625950303","data":"030d8acedfe072c9fa449a1efe0817157403fbec460d8e79f957966056e5dd76c1","tags":[["sigflag","SIG_ALL"]]}]02c97ee3d1db41cf0a3ddb601724be8711a032950811bf326f8219c50c4808d3cd2038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39',
    );
  });

  test('SIG_ALL - SwapRequest with a valid sig_all signature', async () => {
    const proof: Proof = {
      amount: Amount.from(2),
      id: '00bfa73302d12ffd',
      secret:
        '["P2PK",{"nonce":"c7f280eb55c1e8564e03db06973e94bc9b666d9e1ca42ad278408fe625950303","data":"030d8acedfe072c9fa449a1efe0817157403fbec460d8e79f957966056e5dd76c1","tags":[["sigflag","SIG_ALL"]]}]',
      C: '02c97ee3d1db41cf0a3ddb601724be8711a032950811bf326f8219c50c4808d3cd',
      witness:
        '{"signatures":["ce017ca25b1b97df2f72e4b49f69ac26a240ce14b3690a8fe619d41ccc42d3c1282e073f85acd36dc50011638906f35b56615f24e4d03e8effe8257f6a808538"]}',
    };
    const outputs = mkOutput(
      2,
      '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39',
    );
    expect(() => assertSigAllInputs([proof])).not.toThrow();
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0([proof], [outputs]));
    expect(isP2PKSpendAuthorised(proof, NULL_LOGGER, mts)).toBe(true);
  });

  test('SIG_ALL - SwapRequest invalid as the spending conditions are not identical across inputs', async () => {
    const proofs: Proof[] = [
      {
        amount: Amount.from(1),
        id: '00bfa73302d12ffd',
        secret:
          '["P2PK",{"nonce":"fa6dd3fac9086c153878dec90b9e37163d38ff2ecf8b37db6470e9d185abbbae","data":"033b42b04e659fed13b669f8b16cdaffc3ee5738608810cf97a7631d09bd01399d","tags":[["sigflag","SIG_ALL"]]}]',
        C: '024d232312bab25af2e73f41d56864d378edca9109ae8f76e1030e02e585847786',
        witness:
          '{"signatures":["27b4d260a1186e3b62a26c0d14ffeab3b9f7c3889e78707b8fd3836b473a00601afbd53a2288ad20a624a8bbe3344453215ea075fc0ce479dd8666fd3d9162cc"]}',
      },
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["P2PK",{"nonce":"4007b21fc5f5b1d4920bc0a08b158d98fd0fb2b0b0262b57ff53c6c5d6c2ae8c","data":"033b42b04e659fed13b669f8b16cdaffc3ee5738608810cf97a7631d09bd01399d","tags":[["locktime","122222222222222"],["sigflag","SIG_ALL"]]}]',
        C: '02417400f2af09772219c831501afcbab4efb3b2e75175635d5474069608deb641',
      },
    ];
    const outputs = [
      mkOutput(1, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
      mkOutput(1, '03afe7c87e32d436f0957f1d70a2bca025822a84a8623e3a33aed0a167016e0ca5'),
      mkOutput(1, '02c0d4fce02a7a0f09e3f1bca952db910b17e81a7ebcbce62cd8dcfb127d21e37b'),
    ];
    // The assert catches the error. The signature would otherwise be valid
    expect(() => assertSigAllInputs(proofs)).toThrow(/must share identical Secret\.tags/);
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs));
    expect(isP2PKSpendAuthorised(proofs[0], NULL_LOGGER, mts)).toBe(true);
  });

  test('SIG_ALL - SwapRequest where multiple valid signatures are required and provided', async () => {
    const proofs: Proof[] = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["P2PK",{"nonce":"04bfd885fc982d553711092d037fdceb7320fd8f96b0d4fd6d31a65b83b94272","data":"0275e78025b558dbe6cb8fdd032a2e7613ca14fda5c1f4c4e3427f5077a7bd90e4","tags":[["pubkeys","035163650bbd5ed4be7693f40f340346ba548b941074e9138b67ef6c42755f3449","02817d22a8edc44c4141e192995a7976647c335092199f9e076a170c7336e2f5cc"],["n_sigs","2"],["sigflag","SIG_ALL"]]}]',
        C: '03866a09946562482c576ca989d06371e412b221890804c7da8887d321380755be',
        witness:
          '{"signatures":["be1d72c5ca16a93c5a34f25ec63ce632ddc3176787dac363321af3fd0f55d1927e07451bc451ffe5c682d76688ea9925d7977dffbb15bd79763b527f474734b0","669d6d10d7ed35395009f222f6c7bdc28a378a1ebb72ee43117be5754648501da3bedf2fd6ff0c7849ac92683538c60af0af504102e40f2d8daca8e08b1ca16b"]}',
      },
    ];
    const outputs = [
      mkOutput(2, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
    ];
    // The assert catches the error. The signature would otherwise be valid
    expect(() => assertSigAllInputs(proofs)).not.toThrow();
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs));
    expect(isP2PKSpendAuthorised(proofs[0], NULL_LOGGER, mts)).toBe(true);
  });

  test('SIG_ALL - SwapRequest - locktime has passed and the refund key signatures are valid', async () => {
    const proofs: Proof[] = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["P2PK",{"nonce":"9ea35553beb18d553d0a53120d0175a0991ca6109370338406eed007b26eacd1","data":"02af21e09300af92e7b48c48afdb12e22933738cfb9bba67b27c00c679aae3ec25","tags":[["locktime","1"],["refund","02637c19143c58b2c58bd378400a7b82bdc91d6dedaeb803b28640ef7d28a887ac","0345c7fdf7ec7c8e746cca264bf27509eb4edb9ac421f8fbfab1dec64945a4d797"],["n_sigs_refund","2"],["sigflag","SIG_ALL"]]}]',
        C: '03dd83536fbbcbb74ccb3c87147df26753fd499cc2c095f74367fff0fb459c312e',
        witness:
          '{"signatures":["23b58ef28cd22f3dff421121240ddd621deee83a3bc229fd67019c2e338d91e2c61577e081e1375dbab369307bba265e887857110ca3b4bd949211a0a298805f","7e75948ef1513564fdcecfcbd389deac67c730f7004f8631ba90c0844d3e8c0cf470b656306877df5141f65fd3b7e85445a8452c3323ab273e6d0d44843817ed"]}',
      },
    ];
    const outputs = [
      mkOutput(2, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
    ];
    expect(() => assertSigAllInputs(proofs)).not.toThrow();
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs));
    expect(isP2PKSpendAuthorised(proofs[0], NULL_LOGGER, mts)).toBe(true);
  });

  test('SIG_ALL - SwapRequest - with an HTLC also locked to a public key', async () => {
    const proofs: Proof[] = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["HTLC",{"nonce":"d730dd70cd7ec6e687829857de8e70aab2b970712f4dbe288343eca20e63c28c","data":"ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5","tags":[["pubkeys","0350cda8a1d5257dbd6ba8401a9a27384b9ab699e636e986101172167799469b14"],["sigflag","SIG_ALL"]]}]',
        C: '03ff6567e2e6c31db5cb7189dab2b5121930086791c93899e4eff3dda61cb57273',
        witness:
          '{"preimage":"0000000000000000000000000000000000000000000000000000000000000001","signatures":["a4c00a9ad07f9936e404494fda99a9b935c82d7c053173b304b8663124c81d4b00f64a225f5acf41043ca52b06382722bd04ded0fbeb0fcc404eed3b24778b88"]}',
      },
    ];
    const outputs = [
      mkOutput(2, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
    ];
    expect(() => assertSigAllInputs(proofs)).not.toThrow();
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs));
    expect(isHTLCSpendAuthorised(proofs[0], NULL_LOGGER, mts)).toBe(true);
  });

  test('SIG_ALL - SwapRequest - with an HTLC, invalid, locktime not expired, but proof is signed with the refund key', async () => {
    const proofs: Proof[] = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["HTLC",{"nonce":"512c4045f12fdfd6f55059669c189e040c37c1ce2f8be104ed6aec296acce4e9","data":"ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5","tags":[["pubkeys","03ba83defd31c63f8841d188f0d41b5bb3af1bb3c08d0ba46f8f1d26a4d45e8cad"],["locktime","4854185133"],["refund","032f1008a79c722e93a1b4b853f85f38283f9ef74ee4c5c91293eb1cc3c5e46e34"],["sigflag","SIG_ALL"]]}]',
        C: '02207abeff828146f1fc3909c74613d5605bd057f16791994b3c91f045b39a6939',
        witness:
          '{"preimage":"0000000000000000000000000000000000000000000000000000000000000001","signatures":["7816d57871bde5be2e4281065dbe5b15f641d8f1ed9437a3ae556464d6f9b8a0a2e6660337a915f2c26dce1453a416daf682b8fb593b67a0750fce071e0759b9"]}',
      },
    ];
    const outputs = [
      mkOutput(1, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
      mkOutput(1, '03afe7c87e32d436f0957f1d70a2bca025822a84a8623e3a33aed0a167016e0ca5'),
    ];
    expect(() => assertSigAllInputs(proofs)).not.toThrow();
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs));
    expect(isHTLCSpendAuthorised(proofs[0], NULL_LOGGER, mts)).toBe(false);
  });

  test('SIG_ALL - SwapRequest - valid multisig HTLC also locked to locktime and refund keys', async () => {
    const proofs: Proof[] = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["HTLC",{"nonce":"c9b0fabb8007c0db4bef64d5d128cdcf3c79e8bb780c3294adf4c88e96c32647","data":"ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5","tags":[["pubkeys","039e6ec7e922abb4162235b3a42965eb11510b07b7461f6b1a17478b1c9c64d100"],["locktime","1"],["refund","02ce1bbd2c9a4be8029c9a6435ad601c45677f5cde81f8a7f0ed535e0039d0eb6c","03c43c00ff57f63cfa9e732f0520c342123e21331d0121139f1b636921eeec095f"],["n_sigs_refund","2"],["sigflag","SIG_ALL"]]}]',
        C: '0344b6f1471cf18a8cbae0e624018c816be5e3a9b04dcb7689f64173c1ae90a3a5',
        witness:
          '{"preimage":"0000000000000000000000000000000000000000000000000000000000000001","signatures":["98e21672d409cc782c720f203d8284f0af0c8713f18167499f9f101b7050c3e657fb0e57478ebd8bd561c31aa6c30f4cd20ec38c73f5755b7b4ddee693bca5a5","693f40129dbf905ed9c8008081c694f72a36de354f9f4fa7a61b389cf781f62a0ae0586612fb2eb504faaf897fefb6742309186117f4743bcebcb8e350e975e2"]}',
      },
    ];
    const outputs = [
      mkOutput(2, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
    ];
    expect(() => assertSigAllInputs(proofs)).not.toThrow();
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs));
    expect(isHTLCSpendAuthorised(proofs[0], NULL_LOGGER, mts)).toBe(true);
  });

  test('SIG_ALL - MeltRequest - valid msg_to_sign', () => {
    const quote = 'cF8911fzT88aEi1d-6boZZkq5lYxbUSVs-HbJxK0';
    const sig =
      '478224fbe715e34f78cb33451db6fcf8ab948afb8bd04ff1a952c92e562ac0f7c1cb5e61809410635be0aa94d0448f7f7959bd5762cc3802b0a00ff58b2da747';
    const pub = '029116d32e7da635c8feeb9f1f4559eb3d9b42d400f9d22a64834d89cde0eb6835';
    const inputs = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret: `["P2PK",{"nonce":"bbf9edf441d17097e39f5095a3313ba24d3055ab8a32f758ff41c10d45c4f3de","data":"${pub}","tags":[["sigflag","SIG_ALL"]]}]`,
        C: '02a9d461ff36448469dccf828fa143833ae71c689886ac51b62c8d61ddaa10028b',
        witness: `{"signatures":["${sig}"]}`,
      },
    ];
    const outputs = [
      mkOutput(0, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
    ];
    const message = buildP2PKSigAllMessageV0(inputs, outputs, quote);

    expect(message).toBe(
      '["P2PK",{"nonce":"bbf9edf441d17097e39f5095a3313ba24d3055ab8a32f758ff41c10d45c4f3de","data":"029116d32e7da635c8feeb9f1f4559eb3d9b42d400f9d22a64834d89cde0eb6835","tags":[["sigflag","SIG_ALL"]]}]02a9d461ff36448469dccf828fa143833ae71c689886ac51b62c8d61ddaa10028b0038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39cF8911fzT88aEi1d-6boZZkq5lYxbUSVs-HbJxK0',
    );
    expect(schnorrVerifyMessage(sig, message, pub)).toBeTruthy();
  });

  test('SIG_ALL - MeltRequest - valid request', async () => {
    const proofs: Proof[] = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["P2PK",{"nonce":"bbf9edf441d17097e39f5095a3313ba24d3055ab8a32f758ff41c10d45c4f3de","data":"029116d32e7da635c8feeb9f1f4559eb3d9b42d400f9d22a64834d89cde0eb6835","tags":[["sigflag","SIG_ALL"]]}]',
        C: '02a9d461ff36448469dccf828fa143833ae71c689886ac51b62c8d61ddaa10028b',
        witness:
          '{"signatures":["478224fbe715e34f78cb33451db6fcf8ab948afb8bd04ff1a952c92e562ac0f7c1cb5e61809410635be0aa94d0448f7f7959bd5762cc3802b0a00ff58b2da747"]}',
      },
    ];
    const outputs = [
      mkOutput(0, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
    ];
    const quote = 'cF8911fzT88aEi1d-6boZZkq5lYxbUSVs-HbJxK0';
    expect(() => assertSigAllInputs(proofs)).not.toThrow();
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs, quote));
    expect(isHTLCSpendAuthorised(proofs[0], NULL_LOGGER, mts)).toBe(true);
  });

  test('SIG_ALL - MeltRequest - valid multisig', async () => {
    const proofs: Proof[] = [
      {
        amount: Amount.from(2),
        id: '00bfa73302d12ffd',
        secret:
          '["P2PK",{"nonce":"68d7822538740e4f9c9ebf5183ef6c4501c7a9bca4e509ce2e41e1d62e7b8a99","data":"0394e841bd59aeadce16380df6174cb29c9fea83b0b65b226575e6d73cc5a1bd59","tags":[["pubkeys","033d892d7ad2a7d53708b7a5a2af101cbcef69522bd368eacf55fcb4f1b0494058"],["n_sigs","2"],["sigflag","SIG_ALL"]]}]',
        C: '03a70c42ec9d7192422c7f7a3ad017deda309fb4a2453fcf9357795ea706cc87a9',
        witness:
          '{"signatures":["ed739970d003f703da2f101a51767b63858f4894468cc334be04aa3befab1617a81e3eef093441afb499974152d279e59d9582a31dc68adbc17ffc22a2516086","f9efe1c70eb61e7ad8bd615c50ff850410a4135ea73ba5fd8e12a734743ad045e575e9e76ea5c52c8e7908d3ad5c0eaae93337e5c11109e52848dc328d6757a2"]}',
      },
    ];
    const outputs = [
      mkOutput(0, '038ec853d65ae1b79b5cdbc2774150b2cb288d6d26e12958a16fb33c32d9a86c39'),
    ];
    const quote = 'Db3qEMVwFN2tf_1JxbZp29aL5cVXpSMIwpYfyOVF';
    expect(() => assertSigAllInputs(proofs)).not.toThrow();
    const mts = computeMessageDigest(buildP2PKSigAllMessageV0(proofs, outputs, quote));
    expect(isHTLCSpendAuthorised(proofs[0], NULL_LOGGER, mts)).toBe(true);
  });
});

// helpers to make valid on-curve keys, deterministically derived per label char
const _X: Record<string, string> = {};
const _xonly = (ch: string) =>
  (_X[ch] ??= bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(ch.charCodeAt(0)))));
const _comp = (ch: string, prefix: '02' | '03' = '02') => `${prefix}${_xonly(ch)}`;

describe('normalizeP2PKOptions', () => {
  const pk = _comp('a', '02');
  const pk2 = _comp('c', '02');
  const refundPk = _comp('b', '02');
  const hashlock = 'ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5';

  test('throws on an unknown lock kind', () => {
    expect(() => normalizeP2PKOptions({ kind: 'FOO', data: pk } as any)).toThrow(
      /unknown lock kind: FOO/i,
    );
  });

  test('P2PK: data pubkey counts as a slot, so 11 keys fill 11 slots and 12 overflow (NUT-28)', () => {
    // NUT-28 allows up to 11 slots in [data, ...pubkeys, ...refund] (i_byte 0x00..0x0A).
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c'].map((c) => _comp(c));
    const [data, ...rest] = keys; // rest has 11 distinct pubkeys
    expect(() =>
      normalizeP2PKOptions({ kind: 'P2PK', data, pubkeys: rest.slice(0, 10) }),
    ).not.toThrow(); // data + 10 pubkeys = 11 slots
    expect(() => normalizeP2PKOptions({ kind: 'P2PK', data, pubkeys: rest })).toThrow(
      /maximum allowed is 11/,
    ); // data + 11 pubkeys = 12 slots
  });

  test('HTLC: hashlock fills slot 0, so only 10 keys fit before overflowing 11 slots (NUT-28)', () => {
    // For HTLC the data slot is a hash, not a key, so signing keys max out one lower than P2PK.
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b'].map((c) => _comp(c));
    expect(() =>
      normalizeP2PKOptions({ kind: 'HTLC', data: hashlock, pubkeys: keys.slice(0, 10) }),
    ).not.toThrow(); // hash + 10 pubkeys = 11 slots
    expect(() => normalizeP2PKOptions({ kind: 'HTLC', data: hashlock, pubkeys: keys })).toThrow(
      /maximum allowed is 11/,
    ); // hash + 11 pubkeys = 12 slots
  });

  test('throws when P2PK data is missing or empty', () => {
    expect(() => normalizeP2PKOptions({ kind: 'P2PK', data: '' })).toThrow(
      /P2PK requires a pubkey in data/i,
    );
    expect(() => normalizeP2PKOptions({ kind: 'P2PK', data: undefined } as any)).toThrow(
      /P2PK requires a pubkey in data/i,
    );
  });

  test('throws when HTLC data is empty', () => {
    expect(() => normalizeP2PKOptions({ kind: 'HTLC', data: '' })).toThrow(
      /HTLC requires a hashlock in data/i,
    );
  });

  test('throws when HTLC hashlock is not 64-char hex', () => {
    // A malformed hashlock yields an unspendable lock (no preimage can hash to it),
    // so reject it at construction rather than minting a dead token.
    expect(() => normalizeP2PKOptions({ kind: 'HTLC', data: 'invalid_hashlock' })).toThrow(
      /HTLC hashlock must be a 64-character hex string/i,
    );
    // Right length, non-hex char.
    expect(() => normalizeP2PKOptions({ kind: 'HTLC', data: 'z'.repeat(64) })).toThrow(
      /HTLC hashlock must be a 64-character hex string/i,
    );
    // Valid hex, wrong length (32 bytes expected).
    expect(() => normalizeP2PKOptions({ kind: 'HTLC', data: 'ab'.repeat(20) })).toThrow(
      /HTLC hashlock must be a 64-character hex string/i,
    );
  });

  test('lowercases the HTLC hashlock so it matches createHTLCHash output', () => {
    // verifyHTLCHash compares against lowercase bytesToHex(sha256(preimage)); an
    // uppercase hashlock passes the hex check but must be canonicalised to match.
    expect(normalizeP2PKOptions({ kind: 'HTLC', data: hashlock.toUpperCase() })).toEqual({
      kind: 'HTLC',
      data: hashlock,
    });
  });

  test('splits a P2PK lock into canonical data slot + pubkeys tag', () => {
    // `data` is the NUT-10 data slot; extra keys ride the `pubkeys` tag. Empty key
    // sets are dropped from the canonical result.
    expect(
      normalizeP2PKOptions({ kind: 'P2PK', data: pk, pubkeys: [pk2], requiredSignatures: 2 }),
    ).toEqual({
      kind: 'P2PK',
      data: pk,
      pubkeys: [pk2],
      requiredSignatures: 2,
    });
  });

  test('allows a hashlock-only HTLC with no pubkeys (NUT-14)', () => {
    // An HTLC carries its lock in the hashlock, so a pubkeys list is optional.
    expect(normalizeP2PKOptions({ kind: 'HTLC', data: hashlock })).toEqual({
      kind: 'HTLC',
      data: hashlock,
    });
  });

  test('rejects an explicit n_sigs on a hashlock-only HTLC (no signers)', () => {
    // Skipping the *default* n_sigs is fine, but an explicit threshold with zero
    // signers is impossible and must fail loudly, not silently weaken the lock.
    expect(() =>
      normalizeP2PKOptions({ kind: 'HTLC', data: hashlock, requiredSignatures: 2 }),
    ).toThrow(/exceeds available pubkeys/i);
    expect(() =>
      normalizeP2PKOptions({ kind: 'HTLC', data: hashlock, requiredSignatures: 0 }),
    ).toThrow(/positive integer/i);
  });

  test('throws when a pubkeys-tag entry is an empty string', () => {
    expect(() => normalizeP2PKOptions({ kind: 'P2PK', data: pk, pubkeys: [''] })).toThrow(
      /invalid pubkey/i,
    );
  });

  test('throws when refundKeys contains an empty string', () => {
    expect(() =>
      normalizeP2PKOptions({ kind: 'P2PK', data: pk, locktime: 9999, refundKeys: [refundPk, ''] }),
    ).toThrow(/invalid pubkey/i);
  });

  test('throws when requiredSignatures is not an integer', () => {
    expect(() => normalizeP2PKOptions({ kind: 'P2PK', data: pk, requiredSignatures: 1.5 })).toThrow(
      /requiredSignatures \(n_sigs\) must be a positive integer/i,
    );
  });

  test('throws when requiredSignatures is less than 1', () => {
    expect(() => normalizeP2PKOptions({ kind: 'P2PK', data: pk, requiredSignatures: 0 })).toThrow(
      /requiredSignatures \(n_sigs\) must be a positive integer/i,
    );
  });

  test('throws when requiredRefundSignatures is set without refundKeys', () => {
    expect(() =>
      normalizeP2PKOptions({ kind: 'P2PK', data: pk, locktime: 9999, requiredRefundSignatures: 1 }),
    ).toThrow(/requiredRefundSignatures \(n_sigs_refund\) requires refund keys/i);
  });

  test('throws when requiredRefundSignatures is not an integer', () => {
    expect(() =>
      normalizeP2PKOptions({
        kind: 'P2PK',
        data: pk,
        locktime: 9999,
        refundKeys: [refundPk],
        requiredRefundSignatures: 1.5,
      }),
    ).toThrow(/requiredRefundSignatures \(n_sigs_refund\) must be a positive integer/i);
  });

  test('throws when requiredRefundSignatures is less than 1', () => {
    expect(() =>
      normalizeP2PKOptions({
        kind: 'P2PK',
        data: pk,
        locktime: 9999,
        refundKeys: [refundPk],
        requiredRefundSignatures: 0,
      }),
    ).toThrow(/requiredRefundSignatures \(n_sigs_refund\) must be a positive integer/i);
  });

  test('throws when sigFlag is not a valid SigFlag value', () => {
    expect(() =>
      normalizeP2PKOptions({ kind: 'P2PK', data: pk, sigFlag: 'FOOBAR' as any }),
    ).toThrow(/invalid sigflag/i);
  });
});

describe('parseP2PKSecret — duplicate tag rejection', () => {
  const makePk = () => bytesToHex(getPubKeyFromPrivKey(schnorr.utils.randomSecretKey()));
  const pk1 = makePk();
  const pk2 = makePk();

  function makeSecret(tags: string[][]): string {
    return JSON.stringify(['P2PK', { nonce: bytesToHex(randomBytes(32)), data: pk1, tags }]);
  }

  test('rejects duplicate locktime tags', () => {
    const secret = makeSecret([
      ['sigflag', 'SIG_INPUTS'],
      ['locktime', '99999999999'],
      ['locktime', '1'],
      ['refund', pk2],
    ]);
    expect(() => parseP2PKSecret(secret)).toThrow(/Duplicate P2PK tag "locktime"/);
  });

  test('rejects duplicate sigflag tags', () => {
    const secret = makeSecret([
      ['sigflag', 'SIG_INPUTS'],
      ['sigflag', 'SIG_ALL'],
    ]);
    expect(() => parseP2PKSecret(secret)).toThrow(/Duplicate P2PK tag "sigflag"/);
  });

  test('rejects duplicate n_sigs tags', () => {
    const secret = makeSecret([
      ['pubkeys', pk2],
      ['n_sigs', '1'],
      ['n_sigs', '2'],
    ]);
    expect(() => parseP2PKSecret(secret)).toThrow(/Duplicate P2PK tag "n_sigs"/);
  });

  test('rejects duplicate n_sigs_refund tags', () => {
    const secret = makeSecret([
      ['locktime', '1'],
      ['refund', pk2],
      ['n_sigs_refund', '1'],
      ['n_sigs_refund', '2'],
    ]);
    expect(() => parseP2PKSecret(secret)).toThrow(/Duplicate P2PK tag "n_sigs_refund"/);
  });

  test('rejects duplicate pubkeys tags', () => {
    const secret = makeSecret([
      ['pubkeys', pk2],
      ['pubkeys', makePk()],
    ]);
    expect(() => parseP2PKSecret(secret)).toThrow(/Duplicate P2PK tag "pubkeys"/);
  });

  test('rejects duplicate refund tags', () => {
    const secret = makeSecret([
      ['locktime', '1'],
      ['refund', pk2],
      ['refund', makePk()],
    ]);
    expect(() => parseP2PKSecret(secret)).toThrow(/Duplicate P2PK tag "refund"/);
  });

  test('allows unknown/custom tags (forward compatibility)', () => {
    const secret = makeSecret([
      ['sigflag', 'SIG_INPUTS'],
      ['custom_tag', 'value1'],
      ['custom_tag', 'value2'], // duplicate custom tag is fine
    ]);
    expect(() => parseP2PKSecret(secret)).not.toThrow();
  });

  test('allows valid secret with one of each tag', () => {
    const secret = makeSecret([
      ['sigflag', 'SIG_INPUTS'],
      ['locktime', '99999999999'],
      ['pubkeys', pk2],
      ['n_sigs', '2'],
      ['refund', makePk()],
      ['n_sigs_refund', '1'],
    ]);
    expect(() => parseP2PKSecret(secret)).not.toThrow();
  });

  test('applies to HTLC secrets too', () => {
    const htlcSecret = JSON.stringify([
      'HTLC',
      {
        nonce: bytesToHex(randomBytes(32)),
        data: bytesToHex(randomBytes(32)), // hash
        tags: [
          ['locktime', '99999999999'],
          ['locktime', '1'],
          ['pubkeys', pk1],
          ['refund', pk2],
        ],
      },
    ]);
    expect(() => parseP2PKSecret(htlcSecret)).toThrow(/Duplicate P2PK tag "locktime"/);
  });
});

describe('verifyP2PKSpendingConditions — semantic validation', () => {
  const makePk = () => bytesToHex(getPubKeyFromPrivKey(schnorr.utils.randomSecretKey()));
  const pk1 = makePk();
  const pk2 = makePk();
  const pk3 = makePk();

  function makeProof(tags: string[][], data?: string): Proof {
    return {
      amount: Amount.from(1),
      id: '00000000000',
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      secret: JSON.stringify([
        'P2PK',
        { nonce: bytesToHex(randomBytes(32)), data: data ?? pk1, tags },
      ]),
    };
  }

  test('rejects n_sigs=0', () => {
    const proof = makeProof([
      ['sigflag', 'SIG_INPUTS'],
      ['n_sigs', '0'],
      ['pubkeys', pk2],
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(
      /n_sigs\) must be a positive integer/,
    );
  });

  test('rejects negative n_sigs', () => {
    const proof = makeProof([
      ['n_sigs', '-1'],
      ['pubkeys', pk2],
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(
      /n_sigs\) must be a positive integer/,
    );
  });

  test('rejects a P2PK secret with empty data on every lock path', () => {
    const future = String(Math.floor(Date.now() / 1000) + 3600);
    const paths = [
      [],
      [['locktime', future]],
      [['locktime', '1']],
      [['pubkeys', pk2]],
      [
        ['locktime', '1'],
        ['refund', pk3],
      ],
    ];
    for (const tags of paths) {
      const proof = makeProof(tags, '');
      expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/Invalid pubkey/);
      expect(() => getP2PKExpectedWitnessPubkeys(proof.secret)).toThrow(/Invalid pubkey/);
      expect(() => p2pkToSpendLeaves(proof.secret)).toThrow(/Invalid pubkey/);
    }
  });

  test('rejects a malformed n_sigs instead of applying the default threshold', () => {
    // A present but unparseable threshold must not read as an absent tag.
    for (const bad of ['2oops', '2 ', '9007199254740992']) {
      const proof = makeProof(
        [
          ['n_sigs', bad],
          ['pubkeys', pk2],
        ],
        PUBKEY,
      );
      const signedProof = signP2PKProof(proof, bytesToHex(PRIVKEY));
      expect(() => verifyP2PKSpendingConditions(signedProof)).toThrow(
        /tag "n_sigs": must be an integer/,
      );
    }
  });

  test('rejects a malformed n_sigs_refund instead of ignoring it', () => {
    const badRefund = makeProof([
      ['locktime', '1'],
      ['refund', pk2],
      ['n_sigs_refund', '1.0'],
    ]);
    expect(() => verifyP2PKSpendingConditions(badRefund)).toThrow(
      /tag "n_sigs_refund": must be an integer/,
    );
  });

  test.each(['locktime', 'pubkeys', 'n_sigs', 'refund', 'n_sigs_refund', 'sigflag'])(
    'rejects a key-only %s tag',
    (tag) => {
      const proof = makeProof([[tag]]);
      const error = `P2PK tag "${tag}" has no value`;
      expect(() => parseP2PKSecret(proof.secret)).toThrow(error);
      expect(() => getP2PKExpectedWitnessPubkeys(proof.secret)).toThrow(error);
      expect(() => signP2PKProof(proof, bytesToHex(PRIVKEY))).toThrow(error);
      expect(() => verifyP2PKSpendingConditions(proof)).toThrow(error);
      expect(() => p2pkToSpendLeaves(proof.secret)).toThrow(error);
    },
  );

  test('rejects a key-only tag on an HTLC secret', () => {
    const htlc = JSON.stringify([
      'HTLC',
      { nonce: 'ab', data: '00'.repeat(32), tags: [['pubkeys']] },
    ]);
    expect(() => parseP2PKSecret(htlc)).toThrow('P2PK tag "pubkeys" has no value');
  });

  test('a malformed locktime reads as a permanent lock, not a rejection', () => {
    // NUT-11: a locktime that is not a valid unix time makes the lock permanent, so the refund
    // path never opens and only the main key can sign; the mint makes the final call.
    const proof = makeProof([
      ['locktime', 'never'],
      ['refund', pk2],
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).not.toThrow(/must be an integer/);
    expect(getP2PKExpectedWitnessPubkeys(proof.secret)).toEqual([pk1]);
  });

  test('rejects a scalar tag carrying more than one value', () => {
    const nSigs = makeProof([
      ['n_sigs', '1', '2'],
      ['pubkeys', pk2],
    ]);
    expect(() => verifyP2PKSpendingConditions(nSigs)).toThrow(
      /tag "n_sigs": must carry a single value/,
    );
    const sigflag = makeProof([['sigflag', 'SIG_INPUTS', 'SIG_ALL']]);
    expect(() => parseP2PKSecret(sigflag.secret)).toThrow(
      /tag "sigflag": must carry a single value/,
    );
  });

  test('rejects impossible n_sigs threshold (n_sigs > available keys)', () => {
    // 1 key in data, none in pubkeys, but n_sigs=3
    const proof = makeProof([['n_sigs', '3']]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(
      /n_sigs\) \(3\) exceeds available pubkeys \(1\)/,
    );
  });

  test('rejects n_sigs_refund=0', () => {
    const proof = makeProof([
      ['locktime', '1'],
      ['refund', pk2],
      ['n_sigs_refund', '0'],
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(
      /n_sigs_refund\) must be a positive integer/,
    );
  });

  test('rejects impossible n_sigs_refund threshold', () => {
    const proof = makeProof([
      ['locktime', '1'],
      ['refund', pk2],
      ['n_sigs_refund', '3'],
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(
      /n_sigs_refund\) \(3\) exceeds available refund keys \(1\)/,
    );
  });

  test('reads refund keys without a locktime as inert', () => {
    const sk = schnorr.utils.randomSecretKey();
    const refundSk = schnorr.utils.randomSecretKey();
    const main = bytesToHex(getPubKeyFromPrivKey(sk));
    const proof = makeProof([['refund', bytesToHex(getPubKeyFromPrivKey(refundSk))]], main);

    expect(p2pkToSpendLeaves(proof.secret)).toEqual([{ type: 'threshold', n: 1, keys: [main] }]);
    expect(verifyP2PKSpendingConditions(proof)).toMatchObject({
      success: false,
      lockState: 'PERMANENT',
    });
    expect(() => signP2PKProof(proof, bytesToHex(refundSk))).toThrow();
    expect(verifyP2PKSpendingConditions(signP2PKProof(proof, bytesToHex(sk))).path).toBe('MAIN');
  });

  test('the builder refuses refund keys without a locktime', () => {
    expect(() => normalizeP2PKOptions({ kind: 'P2PK', data: pk1, refundKeys: [pk2] })).toThrow(
      /refund keys require a locktime/,
    );
  });

  test('rejects data pubkey duplicated in pubkeys tag', () => {
    const proof = makeProof([
      ['pubkeys', pk1], // same as data field
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/duplicate main pubkeys/i);
  });

  test('rejects an x-only key in the pubkeys tag as non-compliant', () => {
    const xOnly = pk1.slice(2);
    const proof = makeProof([
      ['pubkeys', xOnly], // NUT-11 requires 33-byte compressed keys
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/prepend '02'/);
  });

  test('rejects the data pubkey repeated in the pubkeys tag with flipped parity', () => {
    const proof = makeProof([
      ['pubkeys', `03${pk1.slice(2)}`], // same key, different parity byte
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/duplicate main pubkeys/i);
  });

  test('rejects duplicate refund pubkeys', () => {
    const proof = makeProof([
      ['locktime', '1'],
      ['refund', pk2, pk2],
    ]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/duplicate refund pubkeys/i);
  });

  test('returns result for well-formed unsigned proof', () => {
    const proof = makeProof([
      ['sigflag', 'SIG_INPUTS'],
      ['locktime', '99999999999'],
      ['pubkeys', pk2],
      ['n_sigs', '2'],
      ['refund', pk3],
    ]);
    const result = verifyP2PKSpendingConditions(proof);
    expect(result.success).toBe(false);
    expect(result.path).toBe('FAILED');
    expect(result.main.requiredSigners).toBe(2);
    expect(result.main.pubkeys).toHaveLength(2);
    expect(result.main.receivedSigners).toEqual([]);
  });

  test('returns success for signed proof meeting threshold', () => {
    const privKey = schnorr.utils.randomSecretKey();
    const pubKey = bytesToHex(getPubKeyFromPrivKey(privKey));
    const proof = makeProof([], pubKey);
    const signedProof = signP2PKProof(proof, bytesToHex(privKey));
    const result = verifyP2PKSpendingConditions(signedProof);
    expect(result.success).toBe(true);
    expect(result.path).toBe('MAIN');
  });

  test('duplicate locktime attack blocked at parse level before reaching semantics', () => {
    // This is the exact attack from duplicate-tag-locktime.md
    const attackerPk = makePk();
    const victimPk = makePk();
    const proof: Proof = {
      amount: Amount.from(1),
      id: '00000000000',
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      secret: JSON.stringify([
        'P2PK',
        {
          nonce: bytesToHex(randomBytes(32)),
          data: victimPk,
          tags: [
            ['sigflag', 'SIG_INPUTS'],
            ['locktime', '99999999999'], // wallet would show this
            ['locktime', '1'], // mint (CDK HashMap) would see this
            ['refund', attackerPk],
          ],
        },
      ]),
    };
    // parseP2PKSecret catches this before any signature logic
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow(/Duplicate P2PK tag "locktime"/);
  });
});

describe('verifyP2PKSpendingConditions signer counts', () => {
  const makePk = () => bytesToHex(getPubKeyFromPrivKey(schnorr.utils.randomSecretKey()));
  const pk1 = makePk();

  test('defaults requiredSigners to 1 when n_sigs tag is absent', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      id: '00000000000',
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      secret: createP2PKsecret(pk1),
    };
    expect(verifyP2PKSpendingConditions(proof).main.requiredSigners).toBe(1);
  });

  test('uses n_sigs value when it is a valid positive integer', () => {
    const pk2 = makePk();
    const proof: Proof = {
      amount: Amount.from(1),
      id: '00000000000',
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      secret: JSON.stringify([
        'P2PK',
        {
          nonce: bytesToHex(randomBytes(32)),
          data: pk1,
          tags: [
            ['pubkeys', pk2],
            ['n_sigs', '2'],
          ],
        },
      ]),
    };
    expect(verifyP2PKSpendingConditions(proof).main.requiredSigners).toBe(2);
  });
});

describe('pubkey and hashlock format checks', () => {
  test('rejects a 66-char key with a prefix other than 02/03', () => {
    expect(() => dedupeP2PKPubkeys(['04' + 'aa'.repeat(32)])).toThrow(/Invalid pubkey/);
  });

  test('rejects an overlong key even when it starts with 02', () => {
    expect(() => dedupeP2PKPubkeys(['02' + 'aa'.repeat(33)])).toThrow(/got length 68/);
  });

  test('dedupes by full x-only portion, not just a shared suffix', () => {
    // Two distinct real keys sharing their last 2 hex chars (precomputed): the
    // regression guarded here is dedupe comparing slice(-64), not a shorter suffix.
    const k1 = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const k2 = '0220df196be60ba71ae617a6b144757e0e87fffb45d447d9dc0d5480a034351198';
    expect(dedupeP2PKPubkeys([k1, k2])).toStrictEqual([k1, k2]);
  });

  test('rejects x-only input and off-curve keys', () => {
    expect(() => dedupeP2PKPubkeys([_xonly('s')])).toThrow(/prepend '02'/);
    // x = field prime: well-formed but not a curve point
    const offCurve = '02fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f';
    expect(() => dedupeP2PKPubkeys([offCurve])).toThrow(/secp256k1/);
  });

  test('validated-key cache clears at capacity and keeps validating', () => {
    // Overflow the 1024-entry cache with distinct valid keys, generated by point
    // addition (microseconds each) rather than scalar derivation (milliseconds).
    let p = secp256k1.Point.BASE;
    for (let i = 0; i < 1100; i++) {
      dedupeP2PKPubkeys([p.toHex(true)]);
      p = p.add(secp256k1.Point.BASE);
    }
    // Post-clear the gate still validates and still rejects.
    expect(dedupeP2PKPubkeys([p.toHex(true)])).toHaveLength(1);
    expect(() => dedupeP2PKPubkeys([_xonly('s')])).toThrow(/prepend '02'/);
  });

  test('caps the list length, duplicates included, before reading any key', () => {
    const k = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    expect(dedupeP2PKPubkeys(Array<string>(NUTROOT_MAX_SLOTS).fill(k))).toStrictEqual([k]);
    expect(() => dedupeP2PKPubkeys(Array<string>(NUTROOT_MAX_SLOTS + 1).fill(k))).toThrow(
      /Too many pubkeys: 122/,
    );
    // Malformed entries past the cap are never parsed, so the cap is what throws.
    expect(() => dedupeP2PKPubkeys(Array<string>(NUTROOT_MAX_SLOTS + 1).fill('zz'))).toThrow(
      /Too many pubkeys/,
    );
  });

  test('normalizeHashlock rejects 65 hex chars (regex anchored both ends)', () => {
    expect(() => normalizeHashlock('a'.repeat(65))).toThrow(/64-character hex/);
  });

  test('normalizeHashlock rejects non-string input outright', () => {
    // A single-element array coerces to a 64-hex string, so only the typeof
    // check stands between it and .toLowerCase() blowing up.
    expect(() => normalizeHashlock(['e'.repeat(64)] as any)).toThrow(/64-character hex/);
  });
});

describe('normalizeP2PKOptions canonical output shape', () => {
  const pk = _comp('a');
  const refundPk = _comp('b');

  test('minimal P2PK options omit every optional key', () => {
    expect(normalizeP2PKOptions({ kind: 'P2PK', data: pk })).toStrictEqual({
      kind: 'P2PK',
      data: pk,
    });
  });

  test('keeps an explicit sigFlag', () => {
    expect(normalizeP2PKOptions({ kind: 'P2PK', data: pk, sigFlag: 'SIG_ALL' })).toStrictEqual({
      kind: 'P2PK',
      data: pk,
      sigFlag: 'SIG_ALL',
    });
  });

  test('drops a redundant requiredSignatures of 1', () => {
    expect(normalizeP2PKOptions({ kind: 'P2PK', data: pk, requiredSignatures: 1 })).toStrictEqual({
      kind: 'P2PK',
      data: pk,
    });
  });

  test('drops a redundant requiredRefundSignatures of 1', () => {
    expect(
      normalizeP2PKOptions({
        kind: 'P2PK',
        data: pk,
        locktime: 9999,
        refundKeys: [refundPk],
        requiredRefundSignatures: 1,
      }),
    ).toStrictEqual({ kind: 'P2PK', data: pk, locktime: 9999, refundKeys: [refundPk] });
  });

  test('accepts a multi-key P2PK secret within the slot limit', () => {
    // NUT-28 permits up to 11 locking slots ([data, ...pubkeys, ...refund]); a 10-slot
    // secret is comfortably valid. The exact upper bound is enforced in src separately.
    const labels = ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'];
    const [data, ...pubkeys] = labels.map((c) => _comp(c)); // data + 9 pubkeys = 10 slots
    expect(() => normalizeP2PKOptions({ kind: 'P2PK', data, pubkeys })).not.toThrow();
  });
});

describe('parseWitnessData preimage handling', () => {
  test('drops an empty-string preimage', () => {
    expect(parseWitnessData({ preimage: '', signatures: [] })).toStrictEqual({ signatures: [] });
  });

  test('keeps a non-empty preimage', () => {
    expect(parseWitnessData({ preimage: 'ab', signatures: [] })).toStrictEqual({
      preimage: 'ab',
      signatures: [],
    });
  });
});

describe('locktime boundaries', () => {
  const mkProof = (tags: string[][]): Proof => ({
    amount: Amount.from(1),
    id: '00000000000',
    C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
    secret: JSON.stringify(['P2PK', { nonce: bytesToHex(randomBytes(32)), data: PUBKEY, tags }]),
  });

  test('a lock is ACTIVE at its locktime and EXPIRED one second later (now > locktime)', () => {
    const locktime = 1_750_000_000;
    const proof = mkProof([['locktime', String(locktime)]]);
    vi.useFakeTimers();
    vi.setSystemTime(locktime * 1000);
    const at = verifyP2PKSpendingConditions(proof);
    expect(at.lockState).toBe('ACTIVE');
    expect(at.path).toBe('FAILED');
    vi.setSystemTime((locktime + 1) * 1000);
    const after = verifyP2PKSpendingConditions(proof);
    expect(after.lockState).toBe('EXPIRED');
    expect(after.path).toBe('UNLOCKED');
  });

  test('a future locktime reports ACTIVE and fails unsigned', () => {
    const future = String(Math.floor(Date.now() / 1000) + 3600);
    const result = verifyP2PKSpendingConditions(mkProof([['locktime', future]]));
    expect(result.lockState).toBe('ACTIVE');
    expect(result.path).toBe('FAILED');
    expect(result.success).toBe(false);
  });

  test('locktime 0 is a valid unix time, so the lock has expired', () => {
    const proof = mkProof([['locktime', '0']]);
    const result = verifyP2PKSpendingConditions(proof);
    expect(result.lockState).toBe('EXPIRED');
    expect(result.locktime).toBe(0);
    expect(result.path).toBe('UNLOCKED');
    expect(getP2PKExpectedWitnessPubkeys(proof.secret)).toStrictEqual([]);
  });

  test('locktime 0 with refund keys opens the refund path', () => {
    const refundHex = bytesToHex(getPubKeyFromPrivKey(schnorr.utils.randomSecretKey()));
    const proof = mkProof([
      ['locktime', '0'],
      ['refund', refundHex],
    ]);
    expect(verifyP2PKSpendingConditions(proof).lockState).toBe('EXPIRED');
    expect(getP2PKExpectedWitnessPubkeys(proof.secret)).toStrictEqual([PUBKEY, refundHex]);
  });

  test('a small positive past locktime is EXPIRED, not PERMANENT', () => {
    // 1 second after the epoch is a real, finite locktime firmly in the past.
    const result = verifyP2PKSpendingConditions(mkProof([['locktime', '1']]));
    expect(result.lockState).toBe('EXPIRED');
    expect(result.locktime).toBe(1);
  });

  test('an active locktime still exposes the main keys as expected witnesses', () => {
    const future = String(Math.floor(Date.now() / 1000) + 3600);
    const secretStr = `["P2PK",{"nonce":"aa","data":"${PUBKEY}","tags":[["locktime","${future}"]]}]`;
    expect(getP2PKExpectedWitnessPubkeys(secretStr)).toStrictEqual([PUBKEY]);
  });
});

describe('refund path thresholds', () => {
  const PRIVKEY2 = schnorr.utils.randomSecretKey();
  const PUBKEY2 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY2));
  const PRIVKEY3 = schnorr.utils.randomSecretKey();
  const PUBKEY3 = bytesToHex(getPubKeyFromPrivKey(PRIVKEY3));

  const mkProof = (tags: string[][]): Proof => ({
    amount: Amount.from(1),
    id: '00000000000',
    C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
    secret: JSON.stringify(['P2PK', { nonce: bytesToHex(randomBytes(32)), data: PUBKEY, tags }]),
  });

  test('no refund keys yields an empty, zero-threshold refund path', () => {
    const result = verifyP2PKSpendingConditions(mkProof([]));
    expect(result.refund).toStrictEqual({ pubkeys: [], requiredSigners: 0, receivedSigners: [] });
  });

  test('refund threshold is 0 while the lock is still active', () => {
    const future = String(Math.floor(Date.now() / 1000) + 3600);
    const result = verifyP2PKSpendingConditions(
      mkProof([
        ['locktime', future],
        ['refund', PUBKEY2],
      ]),
    );
    expect(result.lockState).toBe('ACTIVE');
    expect(result.refund.requiredSigners).toBe(0);
  });

  test('expired 2-of-2 refund multisig rejects a single refund signature', () => {
    const tags: string[][] = [
      ['locktime', '21'],
      ['refund', PUBKEY2, PUBKEY3],
      ['n_sigs_refund', '2'],
    ];
    const [oneSig] = signP2PKProofs([mkProof(tags)], [bytesToHex(PRIVKEY2)]);
    const partial = verifyP2PKSpendingConditions(oneSig);
    expect(partial.refund.requiredSigners).toBe(2);
    expect(partial.refund.receivedSigners).toStrictEqual([PUBKEY2]);
    expect(partial.success).toBe(false);
    expect(partial.path).toBe('FAILED');

    const [twoSigs] = signP2PKProofs([mkProof(tags)], [bytesToHex(PRIVKEY2), bytesToHex(PRIVKEY3)]);
    const full = verifyP2PKSpendingConditions(twoSigs);
    expect(full.success).toBe(true);
    expect(full.path).toBe('REFUND');
  });
});

describe('signing edge cases', () => {
  const mkProof = (secret: string, witness?: Proof['witness']): Proof => ({
    amount: Amount.from(1),
    id: '00000000000',
    C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
    secret,
    witness,
  });
  const secretStr = `["P2PK",{"nonce":"aa","data":"${PUBKEY}"}]`;

  test('signP2PKProof accepts a Uint8Array private key', () => {
    const signed = signP2PKProof(mkProof(secretStr), PRIVKEY);
    expect(isP2PKSpendAuthorised(signed)).toBe(true);
  });

  test('signP2PKProofs derives P2BK keys from a Uint8Array private key', () => {
    const privBytes = createRandomSecretKey();
    const pubHex = bytesToHex(getPubKeyFromPrivKey(privBytes));
    const {
      blinded: [P0_],
      Ehex,
    } = deriveP2BKBlindedPubkeys([pubHex]);
    const proof = { ...mkProof(createP2PKsecret(P0_, [])), p2pk_e: Ehex } as any;
    const [signed] = signP2PKProofs([proof], privBytes);
    expect(isP2PKSpendAuthorised(signed)).toBe(true);
  });

  test('signing does not add a preimage key when the witness has none', () => {
    const signed = signP2PKProof(mkProof(secretStr, { signatures: [] }), bytesToHex(PRIVKEY));
    expect(Object.keys(signed.witness as P2PKWitness)).toStrictEqual(['signatures']);
  });

  test('warns per proof when a key is not required, leaving the proof unsigned', () => {
    const otherPriv = schnorr.utils.randomSecretKey();
    const otherPubX = bytesToHex(schnorr.getPublicKey(otherPriv));
    const warn = vi.fn();
    const logger: Logger = {
      error: vi.fn(),
      warn,
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
    const [result] = signP2PKProofs([mkProof(secretStr)], bytesToHex(otherPriv), logger);
    expect(warn).toHaveBeenCalledWith(`Proof #1: Signature not required from [02|03]${otherPubX}`);
    expect(result.witness).toBeUndefined();
  });

  test('each proof is signed by the key it expects, out of many supplied', () => {
    const keys = Array.from({ length: 5 }, () => bytesToHex(createRandomSecretKey()));
    // Six proofs, each locked to one of the five keys.
    const proofs = Array.from({ length: 6 }, (_, i) =>
      mkProof(createP2PKsecret(bytesToHex(getPubKeyFromPrivKey(hexToBytes(keys[i % 5]))))),
    );
    const signed = signP2PKProofs(proofs, keys);
    expect(signed.every((p) => isP2PKSpendAuthorised(p))).toBe(true);
    expect(signed.every((p) => (p.witness as P2PKWitness).signatures?.length === 1)).toBe(true);
  });

  test('a lock that expires between two keys still takes the refund signature', () => {
    const [alice, bob, refund] = [0, 1, 2].map(() => createRandomSecretKey());
    const pub = (key: Uint8Array) => bytesToHex(getPubKeyFromPrivKey(key));
    const secret = createP2PKsecret(pub(alice), [
      ['pubkeys', pub(bob)],
      ['n_sigs', '2'],
      ['locktime', '100'],
      ['refund', pub(refund)],
    ]);
    // The clock reads the locktime for the first check and one second later from then on.
    vi.spyOn(Date, 'now').mockReturnValueOnce(100_000).mockReturnValue(101_000);
    const [signed] = signP2PKProofs([mkProof(secret)], [bytesToHex(alice), bytesToHex(refund)]);
    expect((signed.witness as P2PKWitness).signatures).toHaveLength(2);
    expect(verifyP2PKSpendingConditions(signed)).toMatchObject({ success: true, path: 'REFUND' });
  });

  test('signing carries over only well-formed witness signatures', () => {
    // A 2-of-2 lock: the co-signer's signature must survive for ours to complete it.
    const cosigner = createRandomSecretKey();
    const secret = createP2PKsecret(PUBKEY, [
      ['pubkeys', bytesToHex(getPubKeyFromPrivKey(cosigner))],
      ['n_sigs', '2'],
    ]);
    const [cosigned] = (signP2PKProof(mkProof(secret), cosigner).witness as P2PKWitness)
      .signatures!;
    for (const theirs of [cosigned, cosigned.toUpperCase()]) {
      const entries = ['junk', 'ab'.repeat(10), theirs, 7, [theirs], null, ` ${theirs}`];
      for (const witness of [{ signatures: entries }, JSON.stringify({ signatures: entries })]) {
        const signed = signP2PKProof(mkProof(secret, witness as Proof['witness']), PRIVKEY);
        const { signatures } = signed.witness as P2PKWitness;
        expect(signatures).toHaveLength(2);
        // Listed key order: ours is the lock's data key, theirs the additional pubkey.
        expect(signatures?.[1]).toBe(theirs);
        expect(isP2PKSpendAuthorised(signed)).toBe(true);
      }
    }
  });

  test('a witness object with more entries than a string could hold is refused', () => {
    const witness = { signatures: Array.from({ length: 16_385 }, () => 'junk') };
    expect(() =>
      signP2PKProof(mkProof(secretStr, witness as Proof['witness']), bytesToHex(PRIVKEY)),
    ).toThrow('Too many witness signatures: 16385');
  });

  test('entries that are not signatures do not count towards the signature limit', () => {
    const witness = JSON.stringify({ signatures: Array.from({ length: 64 }, () => 'junk') });
    const signed = signP2PKProof(mkProof(secretStr, witness), bytesToHex(PRIVKEY));
    expect((signed.witness as P2PKWitness).signatures).toHaveLength(1);
  });

  test('a preimage survives when malformed signatures are dropped', () => {
    const witness = JSON.stringify({ preimage: '11'.repeat(32), signatures: ['junk'] });
    const signed = signP2PKProof(mkProof(secretStr, witness), bytesToHex(PRIVKEY));
    expect(signed.witness).toMatchObject({ preimage: '11'.repeat(32) });
    expect((signed.witness as P2PKWitness).signatures).toHaveLength(1);
  });

  test('a malformed key is skipped without stopping the other keys', () => {
    const warn = vi.fn();
    const logger: Logger = { ...NULL_LOGGER, warn };
    const [signed] = signP2PKProofs([mkProof(secretStr)], ['zz', bytesToHex(PRIVKEY)], logger);
    expect(isP2PKSpendAuthorised(signed)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('maybeDeriveP2BKPrivateKeys falls back to legacy slot 0 indexing for HTLC proofs', () => {
    // Pre-fix senders blinded HTLC lock keys from slot 0; those proofs must stay spendable.
    const privBytes = createRandomSecretKey();
    const pubHex = bytesToHex(getPubKeyFromPrivKey(privBytes));
    const {
      blinded: [P0_],
      Ehex,
    } = deriveP2BKBlindedPubkeys([pubHex]); // legacy: first lock key at slot 0
    const secret = `["HTLC",{"nonce":"aa","data":"ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5","tags":[["pubkeys","${P0_}"]]}]`;
    const proof = { ...mkProof(secret), p2pk_e: Ehex };
    const derived = maybeDeriveP2BKPrivateKeys(bytesToHex(privBytes), proof);
    const derivedPubs = derived.map((k) => bytesToHex(getPubKeyFromPrivKey(hexToBytes(k))));
    expect(derivedPubs).toContain(P0_);
  });

  test('maybeDeriveP2BKPrivateKeys tolerates a missing proof', () => {
    const priv = bytesToHex(createRandomSecretKey());
    expect(maybeDeriveP2BKPrivateKeys(priv, undefined as unknown as Proof)).toStrictEqual([priv]);
  });
});

describe('signing stops once a path has its threshold', () => {
  const keys = (n: number) => Array.from({ length: n }, () => createRandomSecretKey());
  const pub = (key: Uint8Array) => bytesToHex(getPubKeyFromPrivKey(key));
  const hex = (ks: Uint8Array[]) => ks.map((key) => bytesToHex(key));
  const lock = (main: Uint8Array[], tags: string[][] = []): Proof => ({
    amount: Amount.from(1),
    id: '00000000000',
    C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
    secret: createP2PKsecret(pub(main[0]), [
      ...(main.length > 1 ? [['pubkeys', ...main.slice(1).map(pub)]] : []),
      ...tags,
    ]),
  });
  const signatures = (proof: Proof) => (proof.witness as P2PKWitness | undefined)?.signatures ?? [];

  test('holding every key of a 1-of-8 lock adds one signature', () => {
    const main = keys(8);
    const [signed] = signP2PKProofs([lock(main)], hex(main));
    expect(signatures(signed)).toHaveLength(1);
    expect(verifyP2PKSpendingConditions(signed)).toMatchObject({ success: true, path: 'MAIN' });
  });

  test('holding every key of a 2-of-3 lock adds two', () => {
    const main = keys(3);
    const [signed] = signP2PKProofs([lock(main, [['n_sigs', '2']])], hex(main));
    expect(signatures(signed)).toHaveLength(2);
    expect(verifyP2PKSpendingConditions(signed).success).toBe(true);
  });

  test('a signature already in the witness counts towards the threshold', () => {
    const main = keys(3);
    const [first] = signP2PKProofs([lock(main, [['n_sigs', '2']])], hex([main[0]]));
    expect(signatures(first)).toHaveLength(1);
    const [second] = signP2PKProofs([first], hex([main[1], main[2]]));
    expect(signatures(second)).toHaveLength(2);
    // Already met: a further key adds nothing.
    expect(signatures(signP2PKProofs([second], hex([main[2]]))[0])).toHaveLength(2);
  });

  test('after the locktime, a refund key that meets its path ends the signing', () => {
    const [main, refund] = [keys(2), keys(1)];
    const tags = [
      ['n_sigs', '2'],
      ['locktime', '100'],
      ['refund', pub(refund[0])],
    ];
    // The refund key alone is enough, so the lone main key is not asked.
    const [refundFirst] = signP2PKProofs([lock(main, tags)], hex([refund[0], main[0]]));
    expect(signatures(refundFirst)).toHaveLength(1);
    expect(verifyP2PKSpendingConditions(refundFirst).path).toBe('REFUND');
    // Tried in the other order, the main key signs first and the refund key still completes it.
    const [mainFirst] = signP2PKProofs([lock(main, tags)], hex([main[0], refund[0]]));
    expect(signatures(mainFirst)).toHaveLength(2);
    expect(verifyP2PKSpendingConditions(mainFirst).path).toBe('REFUND');
  });

  test('an HTLC main threshold does not end the signing: the refund key still signs', () => {
    const [receiver, refund] = keys(2);
    const { hash } = createHTLCHash();
    const secret = createHTLCsecret(hash, [
      ['pubkeys', pub(receiver)],
      ['locktime', '100'],
      ['refund', pub(refund)],
    ]);
    const proof: Proof = { ...lock([receiver]), secret };
    // No preimage is held, so only the refund path can spend this.
    const [both] = signP2PKProofs([proof], hex([receiver, refund]));
    expect(signatures(both)).toHaveLength(2);
    expect(verifyHTLCSpendingConditions(both)).toMatchObject({ success: true, path: 'REFUND' });
    // Arriving already signed by the receiver, the refund key still adds its signature.
    const [receiverOnly] = signP2PKProofs([proof], hex([receiver]));
    const [refunded] = signP2PKProofs([receiverOnly], hex([refund]));
    expect(verifyHTLCSpendingConditions(refunded)).toMatchObject({ success: true, path: 'REFUND' });
    // Once the refund path is met, a further key adds nothing.
    expect(signatures(signP2PKProofs([refunded], hex([receiver, refund]))[0])).toHaveLength(2);
  });

  test('a digest given for a SIG_INPUTS proof is still reported once a path is met', () => {
    const main = keys(1);
    const [signed] = signP2PKProofs([lock(main)], hex(main));
    const warn = vi.fn();
    const digest = computeMessageDigest('not a SIG_ALL digest');
    signP2PKProofs([signed], hex(main), { ...NULL_LOGGER, warn }, digest);
    expect(warn).toHaveBeenCalledWith(
      'Proof #1: A digest override is only valid for SIG_ALL proofs',
    );
  });

  test('signing a SIG_INPUTS witness leaves out entries no listed key made', () => {
    const main = keys(2);
    const proof = lock(main);
    // Three well-formed signatures that belong to no key on a two-key lock.
    const stuffed = {
      ...proof,
      witness: { signatures: ['aa', 'bb', 'cc'].map((b) => b.repeat(64)) },
    };
    const [signed] = signP2PKProofs([stuffed], hex(main));
    expect(signatures(signed)).toHaveLength(1);
    expect(verifyP2PKSpendingConditions(signed).success).toBe(true);
  });

  test('signing keeps a co-signer signature and one signature per key', () => {
    const main = keys(2);
    const proof = lock(main, [['n_sigs', '2']]);
    const [first] = signP2PKProofs([proof], hex([main[0]]));
    const again = signatures(signP2PKProof(proof, hex(main)[0]));
    const shared = {
      ...proof,
      witness: { signatures: ['aa'.repeat(64), ...signatures(first), ...again] },
    };
    const signed = signP2PKProof(shared, hex(main)[1]);
    expect(signatures(signed)).toEqual([...signatures(first), signatures(signed)[1]]);
    expect(verifyP2PKSpendingConditions(signed).success).toBe(true);
  });

  test('a signed SIG_INPUTS witness lists its signatures in the order of the lock keys', () => {
    const main = keys(3);
    const proof = lock(main, [['n_sigs', '3']]);
    const late = signP2PKProof(proof, hex(main)[2]);
    const [signed] = signP2PKProofs([late], hex([main[1], main[0]]));
    const signer = (sig: string) =>
      main.findIndex((key) =>
        hasP2PKSignedProof(pub(key), { ...proof, witness: { signatures: [sig] } }),
      );
    expect(signatures(signed).map(signer)).toEqual([0, 1, 2]);
  });

  test('signing cleans the witness of a proof its key has already signed', () => {
    const main = keys(2);
    const proof = lock(main);
    const [signed] = signP2PKProofs([proof], hex([main[0]]));
    const [mine] = signatures(signed);
    const [again] = signatures(signP2PKProof(proof, hex(main)[0]));
    const shared = { ...proof, witness: { signatures: ['aa'.repeat(64), mine, again] } };
    expect(() => verifyP2PKSpendingConditions(shared)).toThrow(
      /more than one signature by a listed key/,
    );
    const [cleaned] = signP2PKProofs([shared], hex([main[0]]));
    expect(signatures(cleaned)).toEqual([mine]);
    expect(verifyP2PKSpendingConditions(cleaned).success).toBe(true);
    // Nothing to leave out: the proof comes back as it was.
    expect(signP2PKProofs([signed], hex([main[0]]))[0]).toBe(signed);
  });

  test('cleaning keeps a preimage, and leaves a SIG_ALL witness whole', () => {
    const main = keys(1);
    const proof = lock(main);
    const [mine] = signatures(signP2PKProof(proof, hex(main)[0]));
    const stuffed = (p: Proof, sig: string) => ({
      ...p,
      witness: { preimage: 'ab'.repeat(32), signatures: ['aa'.repeat(64), sig] },
    });
    const [cleaned] = signP2PKProofs([stuffed(proof, mine)], hex(main));
    expect(cleaned.witness).toEqual({ preimage: 'ab'.repeat(32), signatures: [mine] });
    // The entry may be a signature over another SIG_ALL message format.
    const digest = computeMessageDigest('a SIG_ALL message');
    const sigAll = lock(main, [['sigflag', 'SIG_ALL']]);
    const [other] = signatures(signP2PKProof(sigAll, hex(main)[0], digest));
    const shared = stuffed(sigAll, other);
    expect(signP2PKProofs([shared], hex(main), NULL_LOGGER, digest)[0]).toBe(shared);
  });

  test('a witness in which one key signed twice is refused', () => {
    const main = keys(3);
    const proof = lock(main);
    const [first] = signatures(signP2PKProof(proof, hex(main)[0]));
    const [second] = signatures(signP2PKProof(proof, hex(main)[0]));
    const witness = (sigs: string[]) => ({ ...proof, witness: { signatures: sigs } });
    expect(verifyP2PKSpendingConditions(witness([first])).success).toBe(true);
    expect(() => verifyP2PKSpendingConditions(witness([first, second]))).toThrow(
      /more than one signature by a listed key/,
    );
    expect(() => verifyP2PKSpendingConditions(witness([first, first]))).toThrow(
      /more than one signature by a listed key/,
    );
  });

  test('verify passes over entries no listed key made, however many there are', () => {
    const main = keys(1);
    const [signed] = signP2PKProofs([lock(main)], hex(main));
    const junk = ['aa', 'bb', 'cc', 'dd'].map((b) => b.repeat(64));
    const stuffed = { ...signed, witness: { signatures: [...junk, ...signatures(signed)] } };
    expect(verifyP2PKSpendingConditions(stuffed).success).toBe(true);
  });

  test('a SIG_ALL witness may hold a signature per message format for each key', () => {
    const main = keys(1);
    const [first, second] = ['one format', 'another format'].map((m) => computeMessageDigest(m));
    const proof = lock(main, [['sigflag', 'SIG_ALL']]);
    const both = signP2PKProof(signP2PKProof(proof, hex(main)[0], first), hex(main)[0], second);
    expect(signatures(both)).toHaveLength(2);
    expect(verifyP2PKSpendingConditions(both, NULL_LOGGER, first).success).toBe(true);
    expect(verifyP2PKSpendingConditions(both, NULL_LOGGER, second).success).toBe(true);
  });

  test('a lock whose threshold cannot be judged is signed with every key, as before', () => {
    const main = keys(2);
    const proof = lock(main, [['n_sigs', '5']]);
    expect(() => verifyP2PKSpendingConditions(proof)).toThrow();
    expect(signatures(signP2PKProofs([proof], hex(main))[0])).toHaveLength(2);
  });
});

describe('witness entries that are not signatures', () => {
  const sig = 'ab'.repeat(64);

  test('getP2PKWitnessSignatures leaves them out', () => {
    const mixed = { signatures: ['junk', sig, sig.toUpperCase(), ` ${sig}`] };
    expect(getP2PKWitnessSignatures(mixed)).toEqual([sig, sig.toUpperCase()]);
    expect(getP2PKWitnessSignatures(JSON.stringify({ signatures: [7, null, [sig]] }))).toEqual([]);
  });

  test('a witness goes to the mint as its defined fields only', () => {
    const clean = `{"signatures":["${sig}"]}`;
    expect(serializeWitnessForMint(clean)).toBe(clean);
    expect(serializeWitnessForMint({ signatures: [sig] })).toBe(clean);
    // Odd spacing, an unknown field and entries that are not signatures all go.
    const untidy = `{ "extra": 1, "signatures" : ["junk", "${sig}", 7] }`;
    expect(serializeWitnessForMint(untidy)).toBe(clean);
    // The last of a repeated key is the one read, and only it is written.
    expect(serializeWitnessForMint(`{"signatures":["junk"],"signatures":["${sig}"]}`)).toBe(clean);
    expect(serializeWitnessForMint('{"signatures":["junk"]}')).toBe('{"signatures":[]}');
  });

  test('an HTLC preimage is kept, with no empty signature list beside it', () => {
    const withBoth = JSON.stringify({ signatures: ['junk', sig], preimage: 'aa' });
    expect(serializeWitnessForMint(withBoth)).toBe(`{"preimage":"aa","signatures":["${sig}"]}`);
    expect(serializeWitnessForMint('{"preimage":"aa"}')).toBe('{"preimage":"aa"}');
    expect(serializeWitnessForMint('{"preimage":"aa","signatures":["junk"]}')).toBe(
      '{"preimage":"aa"}',
    );
  });

  test('a deeply nested unknown field is dropped without being walked', () => {
    const nested = `${'['.repeat(7000)}0${']'.repeat(7000)}`;
    const witness = `{"signatures":["junk","${sig}"],"nested":${nested}}`;
    expect(serializeWitnessForMint(witness)).toBe(`{"signatures":["${sig}"]}`);
  });

  test('a witness that cannot be read is left as it is', () => {
    for (const unreadable of ['not json', '7', 'null']) {
      expect(serializeWitnessForMint(unreadable)).toBe(unreadable);
    }
  });

  test('an oversized witness is left for the mint to judge', () => {
    const oversized = JSON.stringify({ signatures: Array.from({ length: 4000 }, () => 'junk') });
    expect(serializeWitnessForMint(oversized)).toBe(oversized);
  });
});

describe('SIG_ALL edge cases', () => {
  test('hasP2PKSignedProof throws for a SIG_ALL proof when no message is supplied', () => {
    // A witness (even with empty signatures) is needed to clear the no-witness guard and
    // reach the SIG_ALL branch, which cannot verify without the message to sign.
    const proof: Proof = {
      amount: Amount.from(1),
      id: '00000000000',
      C: '03'.padEnd(66, '0'),
      secret: createP2PKsecret(PUBKEY, [['sigflag', 'SIG_ALL']]),
      witness: { signatures: [] },
    };
    expect(() => hasP2PKSignedProof(PUBKEY, proof)).toThrow(/Cannot verify a SIG_ALL proof/);
  });

  test('hasP2PKSignedProof verifies a SIG_ALL proof against the supplied digest', () => {
    const proof: Proof = {
      amount: Amount.from(1),
      id: '00000000000',
      C: '03'.padEnd(66, '0'),
      secret: createP2PKsecret(PUBKEY, [['sigflag', 'SIG_ALL']]),
    };
    const digest = computeMessageDigest('sig-all transaction');
    const signed = signP2PKProof(proof, bytesToHex(PRIVKEY), digest);
    expect(hasP2PKSignedProof(PUBKEY, signed, digest)).toBe(true);
    // The witness signs the digest, not the secret, so another digest does not match.
    expect(hasP2PKSignedProof(PUBKEY, signed, computeMessageDigest('other'))).toBe(false);
  });

  test('hasP2PKSignedProof returns false for a witness-less SIG_ALL proof (no early throw)', () => {
    // The no-witness guard must short-circuit before the SIG_ALL/message check: a SIG_ALL
    // proof with no witness reports "not signed" rather than throwing for a missing message.
    const proof: Proof = {
      amount: Amount.from(1),
      id: '00000000000',
      C: '03'.padEnd(66, '0'),
      secret: createP2PKsecret(PUBKEY, [['sigflag', 'SIG_ALL']]),
    };
    expect(hasP2PKSignedProof(PUBKEY, proof)).toBe(false);
  });

  test('assertSigAllInputs names the proof whose kind differs from the first', () => {
    const data = 'ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5';
    const tags = [['sigflag', 'SIG_ALL']];
    const s1 = createSecret('HTLC', data, tags);
    const s2 = createSecret('P2PK', data, tags);
    expect(() => assertSigAllInputs([{ secret: s1 } as any, { secret: s2 } as any])).toThrow(
      'Proof #2 is not HTLC',
    );
  });

  test('assertSigAllInputs names the proof that is not SIG_ALL', () => {
    const s1 = createP2PKsecret(PUBKEY, [['sigflag', 'SIG_ALL']]);
    const s2 = createP2PKsecret(PUBKEY, [['sigflag', 'SIG_INPUTS']]);
    expect(() => assertSigAllInputs([{ secret: s1 } as any, { secret: s2 } as any])).toThrow(
      'Proof #2 is not SIG_ALL',
    );
  });

  test('isP2PKSigAll is true when any input is SIG_ALL, false when none is', () => {
    const sigAll = { secret: createP2PKsecret(PUBKEY, [['sigflag', 'SIG_ALL']]) } as any;
    const sigInputs = { secret: createP2PKsecret(PUBKEY) } as any;
    expect(isP2PKSigAll([sigInputs, sigAll])).toBe(true);
    expect(isP2PKSigAll([sigInputs])).toBe(false);
    expect(isP2PKSigAll([])).toBe(false);
  });
});
