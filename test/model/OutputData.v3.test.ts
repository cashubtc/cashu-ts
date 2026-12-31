import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { describe, expect, test } from 'vitest';

import {
  createBlindSignature,
  createDLEQProof,
  deriveSecretAndBlindingFactor,
  hashToCurve,
  pointFromHex,
} from '../../src/crypto';
import { verifyUnblindedSignature } from '../../src/crypto/NUT01';
import { buildNutrootSecret, type NutrootLeaf } from '../../src/crypto/nutroot';
import { Amount } from '../../src/model/Amount';
import { CTSError } from '../../src/model/Errors';
import { OutputData } from '../../src/model/OutputData';
import type { HasKeysetKeys, Proof, SerializedBlindedSignature } from '../../src/model/types';
import { deriveKeysetId, verifyMintSignatures, verifyReceivedProofs } from '../../src/utils';

// v3 round-trip through OutputData -> simulated mint sign -> toProof -> DLEQ verify. A v3 keyset is
// BDHKE on secp256k1 with nutroot secrets: the mint's DLEQ is the wallet's only check that `C_` is
// a real signature, so it is mandatory at unblinding (NUT-00).

const AMOUNTS = [1, 2, 4, 8];

function makeV3Keyset(): { keyset: HasKeysetKeys; privKeys: Record<string, Uint8Array> } {
  const privKeys: Record<string, Uint8Array> = {};
  const keys: Record<string, string> = {};
  AMOUNTS.forEach((amount, i) => {
    const a = new Uint8Array(32);
    a[31] = i + 1;
    privKeys[String(amount)] = a;
    keys[String(amount)] = bytesToHex(secp256k1.getPublicKey(a, true));
  });
  return { keyset: { id: deriveKeysetId(keys, { versionByte: 2, unit: 'sat' }), keys }, privKeys };
}

function signWithMint(
  output: OutputData,
  privKeys: Record<string, Uint8Array>,
  id: string,
): SerializedBlindedSignature & { dleq: { e: string; s: string } } {
  const amount = output.blindedMessage.amount;
  const a = privKeys[amount.toString()];
  const B_ = pointFromHex(output.blindedMessage.B_);
  const { e, s } = createDLEQProof(B_, a);
  return {
    id,
    amount,
    C_: createBlindSignature(B_, a, id).C_.toHex(true),
    dleq: { e: bytesToHex(e), s: bytesToHex(s) },
  };
}

const randomPoint = () => bytesToHex(secp256k1.getPublicKey(randomBytes(32), true));

describe('OutputData v3 round-trip (secp256k1 BDHKE)', () => {
  const { keyset, privKeys } = makeV3Keyset();
  const lookup = () => keyset;

  const v3Output = (amount: number, secret = randomPoint()): OutputData =>
    OutputData.createSingleNutrootData(secret, amount, keyset.id);

  test('keyset id is a v3 id over 33-byte secp256k1 keys', () => {
    expect(keyset.id).toMatch(/^02[0-9a-f]{64}$/);
    for (const key of Object.values(keyset.keys)) expect(key).toMatch(/^0[23][0-9a-f]{64}$/);
  });

  test('a v3 output blinds the hash of its raw 33 secret bytes', () => {
    const secret = randomPoint();
    const out = v3Output(1, secret);
    expect(out.blindedMessage.B_).toMatch(/^0[23][0-9a-f]{64}$/);
    const rG = secp256k1.Point.BASE.multiply(out.blindingFactor);
    const Y = pointFromHex(out.blindedMessage.B_).subtract(rG);
    expect(Y.toHex(true)).toBe(hashToCurve(hexToBytes(secret)).toHex(true));
    expect(Y.toHex(true)).not.toBe(hashToCurve(new TextEncoder().encode(secret)).toHex(true));
  });

  test('toProof verifies the DLEQ, unblinds, and keeps the DLEQ with its blinding factor', () => {
    const out = v3Output(4);
    const sig = signWithMint(out, privKeys, keyset.id);
    const proof = out.toProof(sig, keyset);
    expect(proof.C).toMatch(/^0[23][0-9a-f]{64}$/);
    expect(proof.dleq).toEqual({
      e: sig.dleq.e,
      s: sig.dleq.s,
      r: out.blindingFactor.toString(16).padStart(64, '0'),
    });
    // Mint-side check: C = a * hash_to_curve(raw secret bytes).
    expect(
      verifyUnblindedSignature(
        { id: proof.id, C: pointFromHex(proof.C), secret: new TextEncoder().encode(proof.secret) },
        privKeys['4'],
      ),
    ).toBe(true);
  });

  test('toProof keeps a v3 signature that comes without a DLEQ, unverified', () => {
    // The inputs are spent by now, so discarding the signature could only lose a good proof.
    const out = v3Output(2);
    const { dleq, ...bare } = signWithMint(out, privKeys, keyset.id);
    expect(dleq).toBeDefined();
    const proof = out.toProof(bare, keyset);
    expect(proof.dleq).toBeUndefined();
    expect(proof.C).toBe(out.toProof({ ...bare, dleq }, keyset).C);
  });

  test('toProof refuses a signature made with another key', () => {
    const out = v3Output(2);
    const wrongKeys = { ...privKeys, '2': privKeys['8'] };
    expect(() => out.toProof(signWithMint(out, wrongKeys, keyset.id), keyset)).toThrow(
      /DLEQ verification failed/,
    );
  });

  test('toProof refuses a DLEQ that does not belong to the returned C_', () => {
    const out = v3Output(2);
    const other = v3Output(2);
    const sig = signWithMint(out, privKeys, keyset.id);
    const forged = { ...sig, C_: signWithMint(other, privKeys, keyset.id).C_ };
    expect(() => out.toProof(forged, keyset)).toThrow(/DLEQ verification failed/);
  });

  test('toProof refuses a v3 output whose B_ is not a secp256k1 point', () => {
    const out = v3Output(2);
    const sig = signWithMint(out, privKeys, keyset.id);
    const foreign = new OutputData(
      { ...out.blindedMessage, B_: 'ab'.repeat(48) },
      out.blindingFactor,
      out.secret,
    );
    expect(() => foreign.toProof(sig, keyset)).toThrow(CTSError);
  });

  test('toProof refuses a blank answered on a keyset with another secret form', () => {
    const blank = OutputData.createSingleRandomData(0, keyset.id);
    const preV3 = { id: '01' + keyset.id.slice(2), keys: keyset.keys };
    const sig = signWithMint(
      new OutputData(
        { ...blank.blindedMessage, amount: Amount.from(1) },
        blank.blindingFactor,
        blank.secret,
      ),
      privKeys,
      preV3.id,
    );
    expect(() => blank.toProof(sig, preV3)).toThrow(/different secret form/);
    // The same blank answered on its own keyset is fine.
    const own = { ...sig, id: keyset.id };
    expect(blank.toProof(own, keyset).id).toBe(keyset.id);
  });

  test('createSingleRandomData gives a v3 output a real keypair', () => {
    const out = OutputData.createSingleRandomData(1, keyset.id);
    const secret = new TextDecoder().decode(out.secret);
    expect(bytesToHex(secp256k1.getPublicKey(hexToBytes(out.spendInfo!.k!), true))).toBe(secret);
    const proof = out.toProof(signWithMint(out, privKeys, keyset.id), keyset);
    expect(proof.spend_info).toEqual(out.spendInfo);
  });

  test('deterministic v3 outputs carry their derived key and unblind to verifiable proofs', async () => {
    const seed = hexToBytes('22'.repeat(64));
    const outputs = OutputData.createDeterministicData(7, seed, 5, keyset);
    expect(outputs).toHaveLength(3);
    const proofs = outputs.map((out, i) => {
      const derived = deriveSecretAndBlindingFactor(seed, keyset.id, 5 + i);
      expect(out.spendInfo).toEqual({ k: bytesToHex(derived.secretKey as Uint8Array) });
      expect(out.blindingFactor).toBe(BigInt('0x' + bytesToHex(derived.blindingFactor)));
      return out.toProof(signWithMint(out, privKeys, keyset.id), keyset);
    });
    const { valid, invalid } = await verifyMintSignatures(proofs, lookup, { requireDleq: true });
    expect(invalid).toHaveLength(0);
    expect(valid).toHaveLength(3);
  });

  test('deserialize round-trips a v3 output and refuses a secret that is not a point', () => {
    const out = OutputData.createSingleRandomData(8, keyset.id);
    const stored = OutputData.serialize(out);
    expect(OutputData.deserialize(stored)).toEqual(out);
    const text = bytesToHex(new TextEncoder().encode('ab'.repeat(32)));
    expect(() => OutputData.deserialize({ ...stored, secret: text })).toThrow(/nutroot secrets/);
  });

  test('a locked v3 output travels with its spend info', () => {
    const key = randomPoint();
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [key] }];
    const { secret, spendInfo } = buildNutrootSecret(key, leaves);
    const out = OutputData.createSingleNutrootData(secret, 1, keyset.id, spendInfo);
    const proof = out.toProof(signWithMint(out, privKeys, keyset.id), keyset);
    expect(proof.spend_info).toEqual(spendInfo);
    expect(proof.p2pk_e).toBeUndefined();
  });

  describe('verifyReceivedProofs on v3', () => {
    const minted = (amount = 1): Proof => {
      const out = OutputData.createSingleRandomData(amount, keyset.id);
      return out.toProof(signWithMint(out, privKeys, keyset.id), keyset);
    };

    test('a proof with its DLEQ is valid, with or without requireDleq', async () => {
      const proofs = [minted(1), minted(2)];
      for (const requireDleq of [false, true]) {
        const { valid, invalid } = await verifyReceivedProofs(proofs, lookup, { requireDleq });
        expect(invalid).toHaveLength(0);
        expect(valid).toEqual(proofs);
      }
    });

    test('a proof without a DLEQ passes "verify if present" and fails requireDleq', async () => {
      const { dleq, ...bare } = minted(1);
      expect(dleq).toBeDefined();
      expect((await verifyReceivedProofs([bare], lookup)).invalid).toHaveLength(0);
      const strict = await verifyReceivedProofs([bare], lookup, { requireDleq: true });
      expect(strict.invalid[0].error.message).toMatch(/invalid or missing DLEQ/);
    });

    test('a tampered C fails its DLEQ and names the offender', async () => {
      const good = minted(1);
      const bad = { ...minted(2), C: good.C };
      const { valid, invalid } = await verifyReceivedProofs([good, bad], lookup);
      expect(valid).toEqual([good]);
      expect(invalid[0].proof).toBe(bad);
      expect(invalid[0].error.message).toMatch(new RegExp(`invalid DLEQ \\(keyset ${keyset.id}`));
    });

    test('the DLEQ is checked against the raw secret bytes, so it fails on a pre-v3 keyset id', async () => {
      const proof = minted(1);
      const asV2 = { ...proof, id: '01' + keyset.id.slice(2) };
      const { invalid } = await verifyReceivedProofs([asV2], () => ({ ...keyset, id: asV2.id }));
      expect(invalid).toHaveLength(1);
    });

    test('spend info that does not reconstruct the secret is refused before the DLEQ', async () => {
      const proof = minted(1);
      const wrong = { ...proof, spend_info: { k: '11'.repeat(32) } };
      const received = await verifyReceivedProofs([wrong], lookup);
      expect(received.invalid).toHaveLength(1);
      expect(received.invalid[0].error.message).not.toMatch(/DLEQ/);
      // verifyMintSignatures looks at the signature only.
      expect((await verifyMintSignatures([wrong], lookup)).invalid).toHaveLength(0);
    });

    test('a secret that is not a point is refused on a v3 keyset', async () => {
      const { spend_info, ...bare } = minted(1);
      // With spend info the cascade names it; without, the secret form check does.
      const withInfo = { ...bare, spend_info, secret: 'ab'.repeat(32) };
      const received = await verifyReceivedProofs([withInfo], lookup);
      expect(received.invalid[0].error.message).toMatch(/not a 33-byte point/);
      const { invalid } = await verifyReceivedProofs(
        [{ ...bare, secret: 'ab'.repeat(32) }],
        lookup,
      );
      expect(invalid).toHaveLength(1);
      expect(invalid[0].error.message).toMatch(/secret is not a point/);
    });
  });
});
