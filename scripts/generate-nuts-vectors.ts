// One-shot generator for nuts repo test vectors: the NUT-00 v3 round-trip with its DLEQ, the
// NUT-02 V3 keysets, and the v4 (BLS) round-trip, batch and keyset.
// Run from repo root: npx tsx scripts/generate-nuts-vectors.ts

import { bls12_381 } from '@noble/curves/bls12-381.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes, numberToBytesBE } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import {
  BLS_FR_ORDER,
  hashToCurveBls,
  blindMessageBls,
  createBlindSignatureBls,
  unblindSignatureBls,
  verifyUnblindedSignatureBls,
  type G1Point,
  type G2Point,
} from '../src/crypto/curve_bls';
import {
  blindPoint,
  createBlindSignature,
  hashToCurveNutroot,
  unblindSignature,
} from '../src/crypto/curve_secp';
import { createDLEQProof, verifyDLEQProof, verifyDLEQProofForY } from '../src/crypto/NUT12';
import { Amount } from '../src/model/Amount';
import { deriveKeysetId, getEncodedToken } from '../src/utils/core';

const G2 = bls12_381.G2.Point.BASE;

function g2PubFromScalar(a: bigint): G2Point {
  return G2.multiply(a);
}

function hex(p: { toBytes: (compressed: boolean) => Uint8Array }): string {
  return bytesToHex(p.toBytes(true));
}

// ---------------------------------------------------------------------------
// 1. NUT-00 v3 round-trip: BDHKE on secp256k1 over a point secret's raw 33 bytes, with the
//    mint's DLEQ. secret = 1*G, r=3, and a=7, the amount-1 key of NUT-02 V3 vector 1, so the
//    proof also travels as a token on that keyset.
// ---------------------------------------------------------------------------
function nut00V3RoundTrip(keysetId: string) {
  const k = numberToBytesBE(1n, 32);
  const secret = secp256k1.Point.BASE.toHex(true);
  const r = 3n;
  const a = numberToBytesBE(KEY_SCALARS[0], 32);

  const Y = hashToCurveNutroot(hexToBytes(secret));
  const K = secp256k1.Point.BASE.multiply(KEY_SCALARS[0]);
  const { B_ } = blindPoint(Y, r);
  const { C_ } = createBlindSignature(B_, a, keysetId);
  const dleq = createDLEQProof(B_, a);
  if (!verifyDLEQProof(dleq, B_, C_, K)) throw new Error('DLEQ verify failed');
  const C = unblindSignature(C_, r, K);
  if (!C.equals(Y.multiply(KEY_SCALARS[0]))) throw new Error('round-trip verify failed');

  const carried = {
    e: bytesToHex(dleq.e),
    s: bytesToHex(dleq.s),
    r: bytesToHex(numberToBytesBE(r, 32)),
  };
  // Carol's side: rebuild the blinded pair from C and r, and verify the same proof.
  if (!verifyDLEQProofForY(Y, { e: dleq.e, s: dleq.s, r }, C, K)) {
    throw new Error('carried DLEQ verify failed');
  }
  // One bit off in s: the same token must fail.
  const sBad = numberToBytesBE(BigInt('0x' + carried.s) ^ 1n, 32);
  if (verifyDLEQProofForY(Y, { e: dleq.e, s: sBad, r }, C, K)) {
    throw new Error('tampered DLEQ verified');
  }
  // r + n is the same blinding factor modulo n: a verifier must range-check it, not reduce it.
  const rBad = bytesToHex(numberToBytesBE(r + secp256k1.Point.CURVE().n, 32));
  let reduced = false;
  try {
    reduced = verifyDLEQProofForY(Y, { e: dleq.e, s: dleq.s, r: BigInt('0x' + rBad) }, C, K);
  } catch {
    // out of range
  }
  if (reduced) throw new Error('out-of-range r verified');
  const token = (s: string, rHex: string = carried.r) =>
    getEncodedToken({
      mint: 'https://mint.test',
      unit: 'sat',
      proofs: [
        {
          id: keysetId,
          amount: Amount.from(1),
          secret,
          C: C.toHex(true),
          dleq: { ...carried, s, r: rHex },
          spend_info: { k: bytesToHex(k) },
        },
      ],
    });

  return {
    secret,
    r: carried.r,
    a: bytesToHex(a),
    Y: Y.toHex(true),
    K: K.toHex(true),
    B_: B_.toHex(true),
    C_: C_.toHex(true),
    dleq: { e: carried.e, s: carried.s },
    C: C.toHex(true),
    k: bytesToHex(k),
    token: token(carried.s),
    bad_s: bytesToHex(sBad),
    bad_token: token(bytesToHex(sBad)),
    bad_r: rBad,
    bad_r_token: token(carried.s, rBad),
  };
}

// ---------------------------------------------------------------------------
// 1b. v4 (BLS) round-trip: secret="test_message", r=3, a=2.
// ---------------------------------------------------------------------------
function nut00RoundTrip() {
  const secret = utf8ToBytes('test_message');
  const r = 3n;
  const a = 2n;

  const Y = hashToCurveBls(secret);
  const K = g2PubFromScalar(a);

  const { B_ } = blindMessageBls(secret, r);
  const { C_ } = createBlindSignatureBls(B_, numberToBytesBE(a, 32), 'test');
  const C = unblindSignatureBls(C_, r);

  const ok = verifyUnblindedSignatureBls(K, C, secret);
  if (!ok) throw new Error('round-trip verify failed');

  return {
    secret: 'test_message',
    r: bytesToHex(numberToBytesBE(r, 32)),
    a: bytesToHex(numberToBytesBE(a, 32)),
    Y: hex(Y),
    K: hex(K),
    B_: hex(B_),
    C_: hex(C_),
    C: hex(C),
  };
}

// ---------------------------------------------------------------------------
// 2. NUT-02 V3 keysets (secp256k1 keys) and the V4 keyset (G2 keys): distinct pubkeys per amount.
//    Test vectors exercise keyset ID derivation, not key derivation, so the keys are arbitrary
//    distinct points. Using small prime scalars keeps regeneration reproducible without
//    suggesting any protocol-level relationship between amount and key.
// ---------------------------------------------------------------------------
const KEY_SCALARS = [7n, 13n, 29n, 71n, 173n];

function nut02V3Keyset(
  amounts: number[],
  unit: string,
  input_fee_ppk?: number,
  final_expiry?: number,
  versionByte: 2 | 3 = 2,
  scalars: bigint[] = KEY_SCALARS,
) {
  if (amounts.length > scalars.length) {
    throw new Error(`extend KEY_SCALARS beyond ${KEY_SCALARS.length} entries`);
  }
  const keys: Record<string, string> = {};
  amounts.forEach((amt, i) => {
    keys[amt.toString()] =
      versionByte === 3
        ? hex(g2PubFromScalar(scalars[i]))
        : secp256k1.Point.BASE.multiply(scalars[i]).toHex(true);
  });
  const id = deriveKeysetId(keys, {
    versionByte,
    unit,
    input_fee_ppk,
    expiry: final_expiry,
  });
  return { id, unit, input_fee_ppk, final_expiry, keys };
}

// ---------------------------------------------------------------------------
// 3. Batch verification vector. Uses spec-correct rejection sampling
//    (u32 ctr, reject x >= BLS_FR_ORDER, reject x == 0).
// ---------------------------------------------------------------------------
const BLS_BATCH_DST = utf8ToBytes('Cashu_BLS_Batch_v1');

function deriveBatchWeightsSpec(items: Array<{ K2: G2Point; C: G1Point; secret: Uint8Array }>): {
  weights: bigint[];
  challenge: Uint8Array;
  transcript: Uint8Array;
} {
  const parts: Uint8Array[] = [BLS_BATCH_DST];
  for (const it of items) {
    parts.push(it.C.toBytes(true));
    parts.push(it.K2.toBytes(true));
    parts.push(numberToBytesBE(it.secret.length, 4));
    parts.push(it.secret);
  }
  const transcript = concatBytes(...parts);
  const challenge = sha256(transcript);

  const weights: bigint[] = [];
  for (let i = 0; i < items.length; i++) {
    let ri = 0n;
    for (let ctr = 0; ctr < 1 << 16; ctr++) {
      const h = sha256(concatBytes(challenge, numberToBytesBE(i, 4), numberToBytesBE(ctr, 4)));
      const x = BigInt('0x' + bytesToHex(h));
      if (x === 0n || x >= BLS_FR_ORDER) continue;
      ri = x;
      break;
    }
    if (ri === 0n) throw new Error('weight derivation failed (impossibly)');
    weights.push(ri);
  }
  return { weights, challenge, transcript };
}

function batchVerifySpec(items: Array<{ K2: G2Point; C: G1Point; secret: Uint8Array }>): {
  ok: boolean;
  weights: bigint[];
  challenge: Uint8Array;
} {
  const { weights: rs, challenge } = deriveBatchWeightsSpec(items);

  let sumC = items[0].C.multiply(rs[0]);
  for (let i = 1; i < items.length; i++) sumC = sumC.add(items[i].C.multiply(rs[i]));

  const grouped = new Map<string, { K2: G2Point; sumY: G1Point }>();
  for (let i = 0; i < items.length; i++) {
    const Y = hashToCurveBls(items[i].secret);
    const term = Y.multiply(rs[i]);
    const key = bytesToHex(items[i].K2.toBytes(true));
    const ex = grouped.get(key);
    if (ex) ex.sumY = ex.sumY.add(term);
    else grouped.set(key, { K2: items[i].K2, sumY: term });
  }

  const pairs: Array<{ g1: G1Point; g2: G2Point }> = [{ g1: sumC.negate(), g2: G2 }];
  for (const g of grouped.values()) pairs.push({ g1: g.sumY, g2: g.K2 });

  const acc = bls12_381.pairingBatch(pairs);
  const ok = bls12_381.fields.Fp12.eql(acc, bls12_381.fields.Fp12.ONE);
  return { ok, weights: rs, challenge };
}

function nut00Batch() {
  // Two proofs under the same mint key a=2, two different secrets.
  const a = 2n;
  const K = g2PubFromScalar(a);
  const items: Array<{
    secret: string;
    secretBytes: Uint8Array;
    r: bigint;
    B_: G1Point;
    C_: G1Point;
    C: G1Point;
  }> = [];

  for (const [secStr, r] of [
    ['batch_proof_1', 5n],
    ['batch_proof_2', 7n],
  ] as Array<[string, bigint]>) {
    const secretBytes = utf8ToBytes(secStr);
    const { B_ } = blindMessageBls(secretBytes, r);
    const { C_ } = createBlindSignatureBls(B_, numberToBytesBE(a, 32), 'test');
    const C = unblindSignatureBls(C_, r);
    items.push({ secret: secStr, secretBytes, r, B_, C_, C });
  }

  const inputs = items.map((it) => ({ K2: K, C: it.C, secret: it.secretBytes }));
  const { ok, weights, challenge } = batchVerifySpec(inputs);
  if (!ok) throw new Error('batch verify failed');

  // Also confirm tamper detection: flipping one C makes the batch fail.
  const tampered = inputs.map((x, i) => (i === 0 ? { ...x, C: items[1].C } : x));
  const { ok: ok2 } = batchVerifySpec(tampered);
  if (ok2) throw new Error('batch verify did not reject tampered input');

  return {
    K: hex(K),
    proofs: items.map((it) => ({
      secret: it.secret,
      C: hex(it.C),
    })),
    challenge: bytesToHex(challenge),
    weights: weights.map((w) => bytesToHex(numberToBytesBE(w, 32))),
    verify: ok,
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
const nut02 = {
  vector_1: nut02V3Keyset([1, 2, 4, 8], 'sat'),
  vector_2: nut02V3Keyset([1, 2, 4, 8], 'sat', 100, 2000000000),
  vector_3: nut02V3Keyset([1, 2, 4, 8, 16], 'sat'),
  // Its own scalar: no key serves two keysets (NUT-01).
  vector_4: nut02V3Keyset([1], 'auth', undefined, undefined, 2, [419n]),
};
const out = {
  nut00_v3_round_trip: nut00V3RoundTrip(nut02.vector_1.id),
  nut02_v3: nut02,
  // v4 (BLS12-381) primitives, held back: no keyset vector while the version cap is 0x02.
  v4_round_trip: nut00RoundTrip(),
  v4_batch: nut00Batch(),
};
console.log(JSON.stringify(out, null, 2));
