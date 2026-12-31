import { type WeierstrassPoint } from '@noble/curves/abstract/weierstrass.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToNumberBE, equalBytes, numberToBytesBE } from '@noble/curves/utils.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import { CTSError } from '../model/Errors';

import { type ProofDLEQ, type DLEQ } from './core';
import { assertNutrootSecret } from './curve_bls';
import { assertSecpPoint, hash_e } from './curve_secp';
import { hashToCurve, isNutrootKeyset } from './curves';

const DST_R = utf8ToBytes('Cashu_DLEQ_R_v1');

function deriveDLEQNonce(
  a: Uint8Array,
  A: WeierstrassPoint<bigint>,
  B_: WeierstrassPoint<bigint>,
  C_: WeierstrassPoint<bigint>,
): bigint {
  const base = concatBytes(DST_R, A.toBytes(false), B_.toBytes(false), C_.toBytes(false));
  for (let ctr = 0; ctr < 256; ctr++) {
    const h = hmac(sha256, a, concatBytes(base, new Uint8Array([ctr])));
    const r = bytesToNumberBE(h);
    // Rejection sampling: accept r only if it is a valid scalar in [1, n-1].
    /* c8 ignore next */
    if (r > 0n && r < secp256k1.Point.CURVE().n) return r;
  }
  /* c8 ignore next */
  throw new CTSError('DLEQ nonce derivation failed');
}

export const verifyDLEQProof = (
  dleq: DLEQ,
  B_: WeierstrassPoint<bigint>,
  C_: WeierstrassPoint<bigint>,
  A: WeierstrassPoint<bigint>,
) => {
  const s = secp256k1.Point.Fn.fromBytes(dleq.s);
  const e = secp256k1.Point.Fn.fromBytes(dleq.e);
  const sG = secp256k1.Point.BASE.multiply(s);
  const eA = A.multiply(e);
  const sB_ = B_.multiply(s);
  const eC_ = C_.multiply(e);
  const R_1 = sG.subtract(eA); // R1 = sG - eA
  const R_2 = sB_.subtract(eC_); // R2 = sB' - eC'
  const hash = hash_e([R_1, R_2, A, C_]); // e == hash(R1, R2, A, C')
  return equalBytes(hash, dleq.e);
};

/**
 * Verify a proof's DLEQ from its secret and blinding factor, hashing by the rule of its keyset.
 */
export const verifyDLEQProof_reblind = (
  secret: Uint8Array, // secret
  dleq: ProofDLEQ,
  C: WeierstrassPoint<bigint>, // unblinded e-cash signature point
  A: WeierstrassPoint<bigint>, // mint public key point
  keysetId: string,
) => {
  // Exported, so a plain-JS caller can still omit `r` whatever the type says.
  if (dleq.r === undefined)
    throw new CTSError('verifyDLEQProof_reblind: Undefined blinding factor');
  const Y = hashToCurve(secret, keysetId);
  // NUT-00: a v3 keyset signs point secrets only, so no other secret form verifies.
  if (isNutrootKeyset(keysetId)) {
    try {
      assertNutrootSecret(secret);
    } catch {
      return false;
    }
  }
  return verifyDLEQProofForY(Y, dleq, C, A);
};

/**
 * As {@link verifyDLEQProof_reblind}, for a secret already hashed to the curve.
 *
 * @internal
 */
export const verifyDLEQProofForY = (
  Y: WeierstrassPoint<bigint>,
  dleq: ProofDLEQ,
  C: WeierstrassPoint<bigint>,
  A: WeierstrassPoint<bigint>,
) => {
  if (dleq.r === undefined)
    throw new CTSError('verifyDLEQProof_reblind: Undefined blinding factor');
  const C_ = C.add(A.multiply(dleq.r)); // Re-blind the e-cash signature
  const bG = secp256k1.Point.BASE.multiply(dleq.r);
  const B_ = Y.add(bG); // Re-blind the message
  return verifyDLEQProof(dleq, B_, C_, A);
};

/**
 * !!! WARNING !!! Not recommended for production use, due to non-constant time operations See:
 * https://github.com/cashubtc/cashu-crypto-ts/pull/2 for more details See:
 * https://en.wikipedia.org/wiki/Timing_attack for information about timing attacks.
 */
export const createDLEQProof = (B_: WeierstrassPoint<bigint>, a: Uint8Array): DLEQ => {
  B_ = assertSecpPoint(B_); // the point type is structural, so parse before multiplying
  const scalar_a = secp256k1.Point.Fn.fromBytes(a);
  const A = secp256k1.Point.BASE.multiply(scalar_a); // A  = aG
  const C_ = B_.multiply(scalar_a); // C_ = aB_
  const r = deriveDLEQNonce(a, A, B_, C_);
  const R_1 = secp256k1.Point.BASE.multiply(r); // R1 = rG
  const R_2 = B_.multiply(r); // R2 = rB_
  const e = hash_e([R_1, R_2, A, C_]); // e = hash(R1, R2, A, C_)
  const scalar_e = secp256k1.Point.Fn.fromBytes(e);
  // Use field operations for constant-time addition and multiplication
  const s_scalar = secp256k1.Point.Fn.add(r, secp256k1.Point.Fn.mul(scalar_e, scalar_a));
  const s = numberToBytesBE(s_scalar, 32); // s = (r + e * a) mod n
  return { s, e };
};
