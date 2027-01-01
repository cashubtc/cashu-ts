import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { describe, expect, test } from 'vitest';

import {
  blindMessage,
  blindPoint,
  createBlindSignature,
  createDLEQProof,
  createRandomRawBlindedMessage,
  deriveSecretAndBlindingFactor,
  hashToCurve,
  hashToCurveNutroot,
  pointFromHex,
  verifyDLEQProof_reblind,
  verifyDLEQProofForY,
} from '../../src/crypto';
import { verifyUnblindedSignature } from '../../src/crypto/NUT01';
import {
  buildNutrootSecret,
  parseNutrootLeaf,
  recoverLeafKeySecretKeys,
  recoverReceiverKeyedSecretKey,
  type NutrootConditionLeaf,
  type NutrootLeaf,
} from '../../src/crypto/nutroot';
import { Amount } from '../../src/model/Amount';
import { CTSError } from '../../src/model/Errors';
import { OutputData } from '../../src/model/OutputData';
import type { HasKeysetKeys, Proof, SerializedBlindedSignature } from '../../src/model/types';
import {
  deriveKeysetId,
  getDecodedToken,
  verifyMintSignatures,
  verifyReceivedProofs,
} from '../../src/utils';
import { V4_ENABLED } from '../consts';

// v3 round-trip through OutputData -> simulated mint sign -> toProof -> DLEQ verify. A v3 keyset is
// BDHKE on secp256k1 with nutroot secrets: the mint's DLEQ is the wallet's only check that `C_` is
// a real signature (NUT-00).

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

  test('a v3 output blinds the nutroot hash of its raw 33 secret bytes', () => {
    const secret = randomPoint();
    const out = v3Output(1, secret);
    expect(out.blindedMessage.B_).toMatch(/^0[23][0-9a-f]{64}$/);
    const rG = secp256k1.Point.BASE.multiply(out.blindingFactor);
    const Y = pointFromHex(out.blindedMessage.B_).subtract(rG);
    expect(Y.toHex(true)).toBe(hashToCurveNutroot(hexToBytes(secret)).toHex(true));
    // Neither pre-v3 reading of the secret, as text or as the same raw bytes, gives this Y.
    expect(Y.toHex(true)).not.toBe(
      hashToCurve(new TextEncoder().encode(secret), '009a1f293253e41e').toHex(true),
    );
    expect(Y.toHex(true)).not.toBe(hashToCurve(hexToBytes(secret), '009a1f293253e41e').toHex(true));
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

  test.each([
    ['a zero challenge', { e: '00'.repeat(32) }],
    ['a short response', { s: 'ab'.repeat(31) }],
    ['a response above the curve order', { s: 'ff'.repeat(32) }],
  ])('toProof reports %s as a failed DLEQ, not a raw error', (_, bad) => {
    const out = v3Output(2);
    const sig = signWithMint(out, privKeys, keyset.id);
    expect(() => out.toProof({ ...sig, dleq: { ...sig.dleq, ...bad } }, keyset)).toThrow(
      new CTSError('DLEQ verification failed on mint response'),
    );
  });

  test('toProof refuses a v3 signature that is uppercase or uncompressed', () => {
    const out = v3Output(2);
    const sig = signWithMint(out, privKeys, keyset.id);
    const uncompressed = pointFromHex(sig.C_).toHex(false);
    for (const C_ of [sig.C_.toUpperCase(), uncompressed]) {
      expect(() => out.toProof({ ...sig, C_ }, keyset)).toThrow(/invalid signature or amount/);
    }
  });

  test('toProof refuses a v3 output whose B_ is not a secp256k1 point', () => {
    const out = v3Output(2);
    const sig = signWithMint(out, privKeys, keyset.id);
    const foreign = new OutputData(
      // A valid BLS12-381 G1 point: it decodes, so the refusal is for the curve.
      {
        ...out.blindedMessage,
        B_: '8e88c5f6a93f653784a66b033a00e52128499e18b095c2a56f080d1c2a937ffc9ef4600804a48d087bbd1f662f6b068f',
      },
      out.blindingFactor,
      out.secret,
    );
    expect(() => foreign.toProof(sig, keyset)).toThrow(/DLEQ verification failed/);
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

  test('refuses a NUT-10 P2PK output on a v3 keyset', () => {
    // P2PK is a NUT-10 well-known secret, which belongs to legacy/v1/v2 keysets.
    // The v3 way to lock to a key is a point secret, tweaked or bare.
    const secpPubkey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    expect(() =>
      OutputData.createSingleP2PKData(
        { kind: 'P2PK', data: secpPubkey, blindKeys: true },
        1,
        keyset.id,
      ),
    ).toThrow(CTSError);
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

    test('a C that is uppercase or uncompressed is refused, with or without a DLEQ', async () => {
      const proof = minted(1);
      const { dleq, ...bare } = proof;
      expect(dleq).toBeDefined();
      const uncompressed = pointFromHex(proof.C).toHex(false);
      for (const C of [proof.C.toUpperCase(), uncompressed]) {
        for (const p of [
          { ...proof, C },
          { ...bare, C },
        ]) {
          const { invalid } = await verifyReceivedProofs([p], lookup);
          expect(invalid[0].error.message).toMatch(/C is not a compressed point/);
        }
      }
    });

    test.skipIf(V4_ENABLED)(
      'a proof on a v4 keyset is never valid: the version is held back',
      async () => {
        const proof = { ...minted(1), id: '03' + keyset.id.slice(2) };
        const { valid, invalid } = await verifyReceivedProofs([proof], () => ({
          ...keyset,
          id: proof.id,
        }));
        expect(valid).toHaveLength(0);
        expect(invalid[0].error.message).toMatch(/Upgrade/);
      },
    );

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

describe('OutputData.createNutrootData (receiver-keyed, NUT-28)', () => {
  const { keyset, privKeys } = makeV3Keyset();
  const bobPriv = bytesToHex(randomBytes(32));
  const bobPub = bytesToHex(secp256k1.getPublicKey(hexToBytes(bobPriv), true));

  test('one fresh ephemeral per output, and the payee recovers each key', () => {
    const outputs = OutputData.createNutrootData({ receiverKey: bobPub }, 7, keyset);
    expect(outputs.map((o) => o.blindedMessage.amount.toString()).sort()).toEqual(['1', '2', '4']);
    // Fresh e per output (NUT-28): distinct ephemerals, so distinct secrets.
    const ephemerals = outputs.map((o) => o.spendInfo?.E);
    expect(new Set(ephemerals).size).toBe(3);
    expect(new Set(outputs.map((o) => new TextDecoder().decode(o.secret))).size).toBe(3);
    for (const out of outputs) {
      const proof = out.toProof(signWithMint(out, privKeys, keyset.id), keyset);
      // Spend info travels onto the proof, and Bob trial-matches it.
      expect(proof.spend_info?.E).toBe(out.spendInfo?.E);
      expect(proof.spend_info?.tree).toBeUndefined();
      const hit = recoverReceiverKeyedSecretKey(proof.secret, proof.spend_info!.E!, bobPriv);
      expect(hit).toBeDefined();
      expect(bytesToHex(secp256k1.getPublicKey(hexToBytes(hit!.secretKey), true))).toBe(
        proof.secret,
      );
    }
  });

  test('a requested tree travels with each output, with blind-me keys blinded', () => {
    const alicePriv = bytesToHex(randomBytes(32));
    const alicePub = bytesToHex(secp256k1.getPublicKey(hexToBytes(alicePriv), true));
    const leaves: NutrootLeaf[] = [{ type: 'after', n: 1, keys: [alicePub], time: 4102444800 }];
    const [out] = OutputData.createNutrootData(
      { receiverKey: bobPub, leaves, blindKeys: [alicePub] },
      1,
      keyset,
    );
    const proof = out.toProof(signWithMint(out, privKeys, keyset.id), keyset);
    const tree = proof.spend_info!.tree!;
    expect(tree).toHaveLength(1);
    // The leaf key is not Alice's key verbatim, but Alice still finds it at slot 1.
    expect((parseNutrootLeaf(hexToBytes(tree[0])) as NutrootConditionLeaf).keys[0]).not.toBe(
      alicePub,
    );
    expect(recoverLeafKeySecretKeys(tree, proof.spend_info!.E, [alicePriv])).toEqual([
      { leafIndex: 0, keyIndex: 0, slot: 1, secretKey: expect.any(String), blinded: true },
    ]);
    // And Bob's key path still reconstructs the tweaked secret over that tree.
    const hit = recoverReceiverKeyedSecretKey(proof.secret, proof.spend_info!.E!, bobPriv, tree);
    expect(hit).toBeDefined();
  });

  test('createLockedData encodes for the keyset and refuses what it cannot express', () => {
    const secpKeyset = { id: '00ad268c4d1f5826', keys: { '1': '02'.padEnd(66, 'a') } };
    const [v3] = OutputData.createLockedData({ mainKeys: [bobPub] }, 1, keyset);
    expect(v3.spendInfo?.E).toBeDefined();
    const [legacy] = OutputData.createLockedData({ mainKeys: [bobPub] }, 1, secpKeyset);
    expect(new TextDecoder().decode(legacy.secret)).toMatch(/^\["P2PK"/);
    expect(() =>
      OutputData.createLockedData(
        { mainKeys: [bobPub], additionalTags: [['memo', 'x']] },
        1,
        keyset,
      ),
    ).toThrow(/Extra tags do not fit a nutroot lock/);
    const leaves: NutrootLeaf[] = [{ type: 'threshold', n: 1, keys: [bobPub] }];
    expect(() => OutputData.createLockedData({ leaves }, 1, secpKeyset)).toThrow(
      /Leaf locks need a v3 keyset/,
    );
  });

  test('nutroot outputs are refused on a pre-v3 keyset', () => {
    const secpKeyset = { id: '00ad268c4d1f5826', keys: { '1': '02'.padEnd(66, 'a') } };
    expect(() => OutputData.createNutrootData({ receiverKey: bobPub }, 1, secpKeyset)).toThrow(
      /v3 keyset/,
    );
  });
});

// nuts tests/00-tests.md "BDHKE round-trip": the cross-implementation pin for the nutroot hash,
// the blinding, the DLEQ hash and its deterministic nonce, and the token form of a carried DLEQ.
describe('NUT-00 BDHKE round-trip vector', () => {
  const V = {
    keysetId: '02ae658de850edb6c577cabf95bcada9c75094b60ffde4b10b8424fda9a8f40871',
    secret: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    a: '0000000000000000000000000000000000000000000000000000000000000007',
    Y: '0230848d48aa8bbcd7d53e73b242a52d9471cfcd012da717dcfbecb23b07a5a0ab',
    K: '025cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc',
    B_: '03d2a30953470794b541adb5a82e0d927c3bb3347d9f3a06e5805e8262081ef32e',
    C_: '03db343b2009605aed9b93af919b3f30b9f718fbb31ce3986e3ed3e45a09262ad7',
    e: 'd408ad5f48e6e7a062231ea6d099507fd4d9d15d28004e7b432916b4426fbaa7',
    s: '3d95314be677c1edc8f1b9a8777ff4982d237991e08354cf5f301ec7fd665b46',
    C: '023365d35f92bb9b860f6e9cb2c8c86e05c4ebb47656445d41f3430e0b10bb1dc4',
    token:
      'cashuBo2FtcWh0dHBzOi8vbWludC50ZXN0YXVjc2F0YXSBomFpSAKuZY3oUO22YXCBpWFhAWFzeEIwMjc5YmU2NjdlZjlkY2JiYWM1NWEwNjI5NWNlODcwYjA3MDI5YmZjZGIyZGNlMjhkOTU5ZjI4MTViMTZmODE3OThhY1ghAjNl01-Su5uGD26cssjIbgXE67R2VkRdQfNDDgsQux3EYWSjYWVYINQIrV9I5uegYiMeptCZUH_U2dFdKABOe0MpFrRCb7qnYXNYID2VMUvmd8HtyPG5qHd_9JgtI3mR4INUz18wHsf9ZltGYXJYIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADYnNpoWFrWCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ',
    badToken:
      'cashuBo2FtcWh0dHBzOi8vbWludC50ZXN0YXVjc2F0YXSBomFpSAKuZY3oUO22YXCBpWFhAWFzeEIwMjc5YmU2NjdlZjlkY2JiYWM1NWEwNjI5NWNlODcwYjA3MDI5YmZjZGIyZGNlMjhkOTU5ZjI4MTViMTZmODE3OThhY1ghAjNl01-Su5uGD26cssjIbgXE67R2VkRdQfNDDgsQux3EYWSjYWVYINQIrV9I5uegYiMeptCZUH_U2dFdKABOe0MpFrRCb7qnYXNYID2VMUvmd8HtyPG5qHd_9JgtI3mR4INUz18wHsf9ZltHYXJYIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADYnNpoWFrWCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ',
    badRToken:
      'cashuBo2FtcWh0dHBzOi8vbWludC50ZXN0YXVjc2F0YXSBomFpSAKuZY3oUO22YXCBpWFhAWFzeEIwMjc5YmU2NjdlZjlkY2JiYWM1NWEwNjI5NWNlODcwYjA3MDI5YmZjZGIyZGNlMjhkOTU5ZjI4MTViMTZmODE3OThhY1ghAjNl01-Su5uGD26cssjIbgXE67R2VkRdQfNDDgsQux3EYWSjYWVYINQIrV9I5uegYiMeptCZUH_U2dFdKABOe0MpFrRCb7qnYXNYID2VMUvmd8HtyPG5qHd_9JgtI3mR4INUz18wHsf9ZltGYXJYIP____________________66rtzmr0igO7_SXozQNkFEYnNpoWFrWCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ',
  };
  const keyset = { id: V.keysetId, keys: { '1': V.K } };

  test('hash, blinding, signature and DLEQ reproduce the vector', () => {
    const Y = hashToCurveNutroot(hexToBytes(V.secret));
    expect(Y.toHex(true)).toBe(V.Y);
    const { B_ } = blindPoint(Y, 3n);
    expect(B_.toHex(true)).toBe(V.B_);
    const a = hexToBytes(V.a);
    expect(createBlindSignature(B_, a, V.keysetId).C_.toHex(true)).toBe(V.C_);
    const dleq = createDLEQProof(B_, a);
    expect(bytesToHex(dleq.e)).toBe(V.e);
    expect(bytesToHex(dleq.s)).toBe(V.s);
  });

  test('toProof unblinds the vector signature to its C', () => {
    const out = new OutputData(
      { amount: Amount.from(1), id: V.keysetId, B_: V.B_ },
      3n,
      new TextEncoder().encode(V.secret),
    );
    const sig = { id: V.keysetId, amount: Amount.from(1), C_: V.C_, dleq: { e: V.e, s: V.s } };
    expect(out.toProof(sig, keyset).C).toBe(V.C);
  });

  test('the token carrying the DLEQ verifies, and the one with a flipped bit does not', async () => {
    const good = getDecodedToken(V.token, [V.keysetId]).proofs;
    expect(good[0].dleq).toEqual({ e: V.e, s: V.s, r: '00'.repeat(31) + '03' });
    const ok = await verifyReceivedProofs(good, () => keyset, { requireDleq: true });
    expect(ok.invalid).toHaveLength(0);
    const bad = getDecodedToken(V.badToken, [V.keysetId]).proofs;
    const res = await verifyReceivedProofs(bad, () => keyset);
    expect(res.invalid).toHaveLength(1);
  });

  test('the keyset id selects the hash rule in the keyset-taking primitives', () => {
    const utf8 = new TextEncoder().encode(V.secret);
    expect(hashToCurve(utf8, V.keysetId).toHex(true)).toBe(V.Y);
    expect(blindMessage(utf8, V.keysetId, 3n).B_.toHex(true)).toBe(V.B_);
    const dleq = { e: hexToBytes(V.e), s: hexToBytes(V.s), r: 3n };
    const [C, K] = [pointFromHex(V.C), pointFromHex(V.K)];
    expect(verifyDLEQProof_reblind(utf8, dleq, C, K, V.keysetId)).toBe(true);
    // The same proof read under a pre-v3 keyset hashes to another Y.
    expect(verifyDLEQProof_reblind(utf8, dleq, C, K, '009a1f293253e41e')).toBe(false);
  });

  test('the primitives refuse a missing keyset id and a v3 secret that is not a point', () => {
    const utf8 = new TextEncoder().encode(V.secret);
    // The pre-v5 call shapes, as a plain-JS caller would still write them.
    const keysetFree = hashToCurve as unknown as (s: Uint8Array) => unknown;
    expect(() => keysetFree(utf8)).toThrow(/keyset id required/);
    const oldBlind = blindMessage as unknown as (s: Uint8Array, r: bigint) => unknown;
    expect(() => oldBlind(utf8, 3n)).toThrow(/keyset id required/);
    expect(() => hashToCurve(utf8, '03' + '11'.repeat(32))).toThrow(/Upgrade/);
    // A malformed id would otherwise hash by the pre-v3 rule.
    expect(() => hashToCurve(utf8, '')).toThrow(/invalid keyset id/);
    expect(() => blindMessage(utf8, V.keysetId.slice(0, 64))).toThrow(/invalid keyset id/);
    expect(() => blindMessage(new TextEncoder().encode('text'), V.keysetId)).toThrow(CTSError);
    expect(() => createRandomRawBlindedMessage(V.keysetId)).toThrow(CTSError);
  });

  test('verifyDLEQProof_reblind refuses a signed v3 secret that is not a point', () => {
    const utf8 = new TextEncoder().encode('not-a-point');
    const a = hexToBytes(V.a);
    const Y = hashToCurve(utf8, V.keysetId);
    const { B_, r } = blindPoint(Y, 3n);
    const dleq = { ...createDLEQProof(B_, a), r };
    const [C, K] = [Y.multiply(7n), pointFromHex(V.K)];
    // The signature and its DLEQ are real, so only the secret's form refuses it.
    expect(verifyDLEQProofForY(Y, dleq, C, K)).toBe(true);
    expect(verifyDLEQProof_reblind(utf8, dleq, C, K, V.keysetId)).toBe(false);
  });

  test('a carried r that is short, zero or not below n fails the DLEQ', async () => {
    const [good] = getDecodedToken(V.token, [V.keysetId]).proofs;
    // The vector's r + n: the true blinding factor modulo n, so only a range check refuses it.
    const outOfRange = getDecodedToken(V.badRToken, [V.keysetId]).proofs;
    expect(outOfRange[0].dleq?.r).toBe(
      'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364144',
    );
    expect((await verifyReceivedProofs(outOfRange, () => keyset)).invalid).toHaveLength(1);
    for (const r of ['03', '00'.repeat(32)]) {
      const p = { ...good, dleq: { ...good.dleq!, r } };
      const res = await verifyReceivedProofs([p], () => keyset);
      expect(res.invalid).toHaveLength(1);
    }
  });
});
