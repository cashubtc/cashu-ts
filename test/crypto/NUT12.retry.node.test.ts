import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { expect, test, vi } from 'vitest';

import * as secp from '../../src/crypto/curve_secp';
import { createDLEQProof, verifyDLEQProof } from '../../src/crypto/NUT12';

vi.mock('../../src/crypto/curve_secp', async (importOriginal) => {
  const actual = await importOriginal<typeof secp>();
  return { ...actual, hash_e: vi.fn(actual.hash_e) };
});

test('createDLEQProof moves to the next counter when e is outside [1, n-1]', () => {
  const a = hexToBytes('00'.repeat(31) + '02');
  const B_ = secp256k1.Point.BASE.multiply(7n);
  const [K, C_] = [secp256k1.Point.BASE.multiply(2n), B_.multiply(2n)];
  const first = createDLEQProof(B_, a);

  // No real input hashes out of range, so the challenge is forced for one attempt.
  for (const forced of [new Uint8Array(32).fill(0xff), new Uint8Array(32)]) {
    vi.mocked(secp.hash_e).mockReturnValueOnce(forced);
    const retried = createDLEQProof(B_, a);
    expect(bytesToHex(retried.e)).not.toBe(bytesToHex(first.e));
    expect(verifyDLEQProof(retried, B_, C_, K)).toBe(true);
  }
});
