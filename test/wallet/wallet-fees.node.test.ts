import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';
import { HttpResponse, http } from 'msw';
import { test, describe, expect } from 'vitest';

import { Wallet, Amount, CTSError, PaymentRequest, type Proof } from '../../src';
import { createP2PKsecret } from '../../src/crypto/NUT11';
import { verifyHTLCSpendingConditions } from '../../src/crypto/NUT14';
import { deriveP2BKBlindedPubkeys } from '../../src/crypto/NUT28';
import {
  NUTROOT_NUMS_KEY,
  deriveReceiverKeyedNutrootSecret,
  serializeNutrootLeafHex,
  type NutrootLeaf,
} from '../../src/crypto/nutroot';
import { deriveKeysetId } from '../../src/utils';
import { PUBKEYS } from '../consts';

import { mint, unit, mintUrl, mintInfoResp, useTestServer, dummyKeysetResp } from './_setup';

// Full power-of-two denomination set, a realistic set for fee convergence. A v0 keyset id hashes
// only the pubkeys (not the fee), so one id is valid for any advertised fee.
const FULL_DENOM_ID = deriveKeysetId(PUBKEYS, { versionByte: 0 });

// Advertise a full-denomination keyset with a given input fee, so fee convergence sees a realistic
// denomination set rather than the {1,2} default fixture.
const useKeysetWithFee = (server: ReturnType<typeof useTestServer>, input_fee_ppk: number) => {
  const id = FULL_DENOM_ID;
  const withKeys = { id, unit: 'sat', active: true, input_fee_ppk, keys: PUBKEYS };
  server.use(
    http.get(mintUrl + '/v1/keysets', () =>
      HttpResponse.json({ keysets: [{ id, unit: 'sat', active: true, input_fee_ppk }] }),
    ),
    http.get(mintUrl + '/v1/keys', () => HttpResponse.json({ keysets: [withKeys] })),
    http.get(mintUrl + '/v1/keys/' + id, () => HttpResponse.json({ keysets: [withKeys] })),
  );
};

const server = useTestServer();

const proofsTotalling = (amounts: number[]): Proof[] =>
  amounts.map((a, i) => ({
    id: '00bd033559de27d0',
    amount: Amount.from(a),
    secret: `secret-${i}`,
    C: `C-${i}`,
  }));

const V3_KEYSET = '02' + 'ab'.repeat(32);
const priv = (seed: number) => bytesToHex(new Uint8Array(32).fill(seed));
const pub = (seed: number) => bytesToHex(secp256k1.getPublicKey(hexToBytes(priv(seed)), true));

// Legacy proofs all under one lock; the secret carries the condition, so amounts are the only
// thing that varies.
const lockedProofs = (amounts: number[], secret: string): Proof[] =>
  amounts.map((a) => ({ id: '00bd033559de27d0', amount: Amount.from(a), secret, C: 'C' }));

const v3Proof = (
  amount: number,
  keyed: { secret: string; k?: string; spendInfo?: Proof['spend_info'] },
): Proof => {
  const { secret, spendInfo, ...bearer } = keyed;
  const spend_info = { ...bearer, ...spendInfo };
  return {
    id: V3_KEYSET,
    amount: Amount.from(amount),
    secret,
    C: '02' + 'aa'.repeat(32),
    spend_info,
  };
};

describe('wallet.maxSpendableAfterFees', () => {
  test('returns total minus feeReserve when input fees are zero', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = proofsTotalling([64, 32, 4]); // total = 100
    const result = wallet.maxSpendableAfterFees(proofs, 10);

    expect(result.equals(90)).toBe(true);
  });

  test('returns zero when feeReserve exactly consumes total', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = proofsTotalling([64, 32, 4]); // total = 100
    const result = wallet.maxSpendableAfterFees(proofs, 100);

    expect(result.isZero()).toBe(true);
  });

  test('clamps to zero when fees exceed total (no underflow)', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = proofsTotalling([10]);
    const result = wallet.maxSpendableAfterFees(proofs, 50);

    expect(result.isZero()).toBe(true);
  });

  test('returns total when feeReserve is omitted and input fees are zero', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = proofsTotalling([64, 32, 4]); // total = 100
    const result = wallet.maxSpendableAfterFees(proofs);

    expect(result.equals(100)).toBe(true);
  });

  test('subtracts per-proof input fees when keyset charges input_fee_ppk', async () => {
    // Override keyset metadata to advertise input_fee_ppk = 1000 (= 1 sat per proof).
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [
            {
              id: '00bd033559de27d0',
              unit: 'sat',
              active: true,
              input_fee_ppk: 1000,
              final_expiry: undefined,
            },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = proofsTotalling([64, 32, 4]); // total = 100, 3 proofs → inputFee = 3
    const result = wallet.maxSpendableAfterFees(proofs, 10);

    // 100 - 10 (feeReserve) - 3 (inputFee) = 87
    expect(result.equals(87)).toBe(true);
  });

  test('throws with cause when a proof keyset fee lookup fails', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const call = () =>
      wallet.maxSpendableAfterFees([
        {
          id: '00missingkeyset',
          amount: Amount.from(1),
          secret: 'secret',
          C: 'C',
        },
      ]);

    expect(call).toThrow(/Could not get fee\. No keyset found for keyset id: 00missingkeyset/);
    try {
      call();
    } catch (e) {
      expect(e).toBeInstanceOf(CTSError);
      expect((e as CTSError).cause).toBeInstanceOf(Error);
    }
  });

  test('computes an exact integer fee for a huge input_fee_ppk', async () => {
    // nInputs * feePPK + 999 lands past Number.MAX_SAFE_INTEGER; number math would round up 1 sat.
    useKeysetWithFee(server, 9007199254740000);
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // ceil(1 * 9007199254740000 / 1000) = 9007199254740, not ...741
    expect(wallet.getFeesForKeyset(1, FULL_DENOM_ID).toBigInt()).toBe(9007199254740n);
  });

  test('returns a zero fee for a zero-fee keyset', async () => {
    useKeysetWithFee(server, 0);
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    expect(wallet.getFeesForKeyset(5, FULL_DENOM_ID).isZero()).toBe(true);
  });

  test('throws with cause when a keyset fee lookup fails', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const call = () => wallet.getFeesForKeyset(1, '00missingkeyset');

    expect(call).toThrow(/No keyset found with ID 00missingkeyset/);
    try {
      call();
    } catch (e) {
      expect(e).toBeInstanceOf(CTSError);
      expect((e as CTSError).cause).toBeInstanceOf(Error);
    }
  });
});

describe('wallet.getFeesToInclude', () => {
  test('returns zero when the keyset charges no input fees', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    expect(wallet.getFeesToInclude(100).isZero()).toBe(true);
  });

  test('converges on the fee for the fee outputs themselves', async () => {
    // 1000 ppk = 1 sat per proof.
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 1000 }],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // Fixture keys are {1,2}. Amount 2 is one output (naive fee 1), but the fee
    // output itself incurs a fee: two inputs cost 2, so the converged fee is 2.
    expect(wallet.getFeesToInclude(2).toString()).toBe('2');
  });

  test('nOutputs overrides the count derived from the default split', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 1000 }],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // Caller plans 3 outputs (custom denominations): 3 fee outputs converge on 6.
    expect(wallet.getFeesToInclude(2, { nOutputs: 3 }).toString()).toBe('6');
  });

  test('throws when the keyset id is unknown', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    expect(() => wallet.getFeesToInclude(100, { keysetId: '00missingkeyset' })).toThrow(
      /not found/,
    );
  });

  test('converges on the minimal (fewest-output) fee, not an overshoot', async () => {
    // 3000 ppk = 3 sat per input. Spending 1 real output plus its fee outputs, a single 8 output
    // is minimal: it covers the two-input fee (fee(2) = 6) with the fewest outputs. A convergence
    // that jumps past the low-popcount value would settle on 9 (two outputs) instead.
    useKeysetWithFee(server, 3000);
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    expect(wallet.getFeesToInclude(1).toString()).toBe('8');
  });

  test('receive refuses a token its input fee uses up, before any request', async () => {
    useKeysetWithFee(server, 1000);
    let swaps = 0;
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        swaps++;
        return HttpResponse.json({ signatures: [] });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const proof = { id: FULL_DENOM_ID, amount: Amount.from(1), secret: 's1', C: 'C1' };

    await expect(wallet.receive([proof])).rejects.toThrow(
      'Nothing left to receive after fees: the token holds 1, the input fee is 1',
    );
    expect(swaps).toBe(0);
  });

  test('fails fast instead of hanging when input_fee_ppk is degenerately large', async () => {
    useKeysetWithFee(server, 10_000_000_000);
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    expect(() => wallet.getFeesToInclude(1)).toThrow(/did not converge/);
  });
});

describe('wallet.assertPaymentRequestSatisfied', () => {
  test('refuses the v4 positional amount and key', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const pr = new PaymentRequest({ id: 'v4', unit });
    const v4 = wallet.assertPaymentRequestSatisfied.bind(wallet) as unknown as (
      ...args: unknown[]
    ) => boolean;
    const proofs = proofsTotalling([100]);
    for (const args of [
      [pr, proofs, 100],
      [pr, proofs, '100'],
      [pr, proofs, Amount.from(100)],
      [pr, proofs, undefined, { privkey: '11'.repeat(32) }],
    ]) {
      expect(() => v4(...args)).toThrow('expectedAmount is now passed in options');
    }
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, proofs, { expectedAmount: 100 }),
    ).not.toThrow();
  });

  test('names a proof without a secret, rather than calling it a duplicate', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const pr = new PaymentRequest({ id: 'no-secret', unit, amount: 100 });
    const proofs = proofsTotalling([50, 50]).map(({ secret: _secret, ...rest }) => rest);
    expect(() => wallet.assertPaymentRequestSatisfied(pr, proofs as unknown as Proof[])).toThrow(
      'Proof at index 0 needs a secret',
    );
  });

  test('refuses an amount without a unit (NUT-18)', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const pr = new PaymentRequest({ id: 'no-unit', amount: 100 });
    expect(() => wallet.assertPaymentRequestSatisfied(pr, proofsTotalling([100]))).toThrow(
      /unit \(u\) is required/,
    );
    const methodsOnly = new PaymentRequest({ id: 'sm', supportedMethods: [{ method: 'bolt11' }] });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(methodsOnly, proofsTotalling([100]), {
        expectedAmount: 100,
      }),
    ).toThrow(/unit \(u\) is required/);
  });

  test('matches and verifies an HTLC hash independently of hexadecimal case', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const hash = 'ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5';
    const pr = new PaymentRequest({
      id: 'htlc',
      amount: 100,
      unit: 'sat',
      nut10: { kind: 'HTLC', data: hash },
    });
    const secret = JSON.stringify(['HTLC', { nonce: 'ab', data: hash.toUpperCase(), tags: [] }]);
    const [proof] = lockedProofs([100], secret);
    proof.witness = { preimage: '00'.repeat(31) + '01' };

    expect(() => wallet.assertPaymentRequestSatisfied(pr, [proof])).not.toThrow();
    expect(verifyHTLCSpendingConditions(proof).success).toBe(true);
  });

  test('a nut10 request settles only on a mint that supports its lock kind', async () => {
    const carol = pub(1);
    const hash = 'ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5';
    const p2pk = new PaymentRequest({
      id: 'p2pk',
      amount: 100,
      unit: 'sat',
      nut10: { kind: 'P2PK', data: carol },
    });
    const htlc = new PaymentRequest({
      id: 'htlc',
      amount: 100,
      unit: 'sat',
      nut10: { kind: 'HTLC', data: hash },
    });
    const p2pkProofs = lockedProofs([100], createP2PKsecret(carol));
    const htlcProofs = lockedProofs([100], JSON.stringify(['HTLC', { nonce: 'ab', data: hash }]));
    const walletWith = async (nuts: Record<string, unknown>) => {
      server.use(
        http.get(mintUrl + '/v1/info', () =>
          HttpResponse.json({ ...mintInfoResp, nuts: { ...mintInfoResp.nuts, ...nuts } }),
        ),
      );
      // A fresh Mint: the shared fixture caches its info.
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      return wallet;
    };

    const no11 = await walletWith({ '11': { supported: false } });
    expect(() => no11.assertPaymentRequestSatisfied(p2pk, p2pkProofs)).toThrow(/NUT-11/);
    expect(() => no11.assertPaymentRequestSatisfied(htlc, htlcProofs)).toThrow(/NUT-11/);

    const no14 = await walletWith({ '14': { supported: false } });
    expect(() => no14.assertPaymentRequestSatisfied(p2pk, p2pkProofs)).not.toThrow();
    expect(() => no14.assertPaymentRequestSatisfied(htlc, htlcProofs)).toThrow(/NUT-14/);

    const both = await walletWith({});
    expect(() => both.assertPaymentRequestSatisfied(htlc, htlcProofs)).not.toThrow();
  });

  test('enforces the net-of-input-fees formula (NUT-18)', async () => {
    // Keyset charges 1 sat per proof (1000 ppk), the spec's dust-protection scenario.
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 1000 }],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const pr = new PaymentRequest({ id: 'net', amount: 100, unit: 'sat' });
    // 3 proofs cost 3 sats to swap: 103 - 3 >= 100 nets the amount, 102 - 3 does not.
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, proofsTotalling([50, 50, 3])),
    ).not.toThrow();
    expect(() => wallet.assertPaymentRequestSatisfied(pr, proofsTotalling([50, 50, 2]))).toThrow(
      /falls short/,
    );
  });

  test('adds mf when this mint is outside the request mint list', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const outside = new PaymentRequest({
      id: 'mf',
      amount: 100,
      unit: 'sat',
      mints: ['https://other.mint'],
      mintsPreferred: true,
      supportedMethods: [{ method: 'bolt11', fee: 5 }], // fixture mint melts bolt11/sat
    });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(outside, proofsTotalling([105])),
    ).not.toThrow();
    expect(() => wallet.assertPaymentRequestSatisfied(outside, proofsTotalling([104]))).toThrow(
      /falls short/,
    );

    // Listed mint (normalized match) owes no mf.
    const listed = new PaymentRequest({
      id: 'listed',
      amount: 100,
      unit: 'sat',
      mints: [mintUrl + '/'],
      supportedMethods: [{ method: 'bolt11', fee: 5 }],
    });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(listed, proofsTotalling([100])),
    ).not.toThrow();
  });

  test('does not settle a request this mint is not admissible for', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // Strict list (mp absent) naming another mint.
    const strict = new PaymentRequest({
      id: 'strict',
      amount: 100,
      unit: 'sat',
      mints: ['https://other.mint'],
    });
    expect(() => wallet.assertPaymentRequestSatisfied(strict, proofsTotalling([100]))).toThrow(
      /strict mint list/,
    );

    // The fixture mint melts sat via bolt11 only, so a swift-only request is unsettleable here.
    const unsupported = new PaymentRequest({
      id: 'method',
      amount: 100,
      unit: 'sat',
      supportedMethods: [{ method: 'swift' }],
    });
    expect(() => wallet.assertPaymentRequestSatisfied(unsupported, proofsTotalling([100]))).toThrow(
      /cannot melt/,
    );

    // A listed mint that melts an accepted method still settles.
    const ok = new PaymentRequest({
      id: 'ok',
      amount: 100,
      unit: 'sat',
      mints: [mintUrl],
      supportedMethods: [{ method: 'bolt11', fee: 5 }],
    });
    expect(() => wallet.assertPaymentRequestSatisfied(ok, proofsTotalling([100]))).not.toThrow();
  });

  test('a both-encoded request settles only legacy proofs carrying the requested lock', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const carol = '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';

    const both = new PaymentRequest({
      id: 'both',
      amount: 100,
      unit: 'sat',
      nut10: { kind: 'P2PK', data: carol },
      nutroot: { receiverKey: carol },
    });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(both, lockedProofs([100], createP2PKsecret(carol)), {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).not.toThrow();

    // Plain bearer proofs carry no lock at all.
    expect(() =>
      wallet.assertPaymentRequestSatisfied(both, proofsTotalling([100]), {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/does not carry a valid NUT-10 lock/);

    // A repeated key makes the lock unspendable, though the builder would dedupe it to carol's.
    const evenCarol = '02' + carol.slice(2);
    const oddCarol = '03' + carol.slice(2);
    for (const tags of [[['pubkeys', carol]], [['pubkeys', oddCarol]]]) {
      const repeated = JSON.stringify(['P2PK', { nonce: 'ab', data: evenCarol, tags }]);
      expect(() =>
        wallet.assertPaymentRequestSatisfied(both, lockedProofs([100], repeated), {
          expectedAmount: 100,
          privkey: priv(1),
        }),
      ).toThrow(/does not carry a valid NUT-10 lock/);
    }
    // A key-only tag is malformed too.
    for (const key of ['refund', 'sigflag', 'pubkeys']) {
      const keyOnly = JSON.stringify(['P2PK', { nonce: 'ab', data: carol, tags: [[key]] }]);
      expect(() =>
        wallet.assertPaymentRequestSatisfied(both, lockedProofs([100], keyOnly), {
          expectedAmount: 100,
          privkey: priv(1),
        }),
      ).toThrow(/does not carry a valid NUT-10 lock/);
    }
    // An inert refund key was still not asked for.
    const inertRefund = createP2PKsecret(carol, [['refund', pub(9)]]);
    expect(() =>
      wallet.assertPaymentRequestSatisfied(both, lockedProofs([100], inertRefund), {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/does not carry a valid NUT-10 lock/);
    const badHash = JSON.stringify([
      'HTLC',
      { nonce: 'ab', data: 'zz', tags: [['pubkeys', carol]] },
    ]);
    expect(() =>
      wallet.assertPaymentRequestSatisfied(both, lockedProofs([100], badHash), {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/does not carry a valid NUT-10 lock/);
    const refundTags = [
      ['locktime', '4102444800'],
      ['refund', pub(9)],
    ];
    const withRefund = new PaymentRequest({
      id: 'refund',
      amount: 100,
      unit: 'sat',
      nut10: { kind: 'P2PK', data: carol, tags: refundTags },
    });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(
        withRefund,
        lockedProofs([100], createP2PKsecret(carol, refundTags)),
      ),
    ).not.toThrow();
    const repeatedRefund = JSON.stringify([
      'P2PK',
      {
        nonce: 'ab',
        data: carol,
        tags: [
          ['locktime', '4102444800'],
          ['refund', pub(9), pub(9)],
        ],
      },
    ]);
    expect(() =>
      wallet.assertPaymentRequestSatisfied(withRefund, lockedProofs([100], repeatedRefund)),
    ).toThrow(/does not carry a valid NUT-10 lock/);

    // An expired refund path is the legacy clawback: locked to carol, spendable by the payer.
    const clawback = createP2PKsecret(carol, [
      ['locktime', '1'],
      ['refund', pub(9)],
    ]);
    expect(() =>
      wallet.assertPaymentRequestSatisfied(both, lockedProofs([100], clawback), {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/not the requested spending condition/);

    // nutroot alone is a request for v3 outputs only: legacy proofs cannot settle it.
    const v3only = new PaymentRequest({
      id: 'v3only',
      amount: 100,
      unit: 'sat',
      nutroot: { receiverKey: carol },
    });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(v3only, proofsTotalling([100]), {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/v3 proofs only/);
  });

  test('an unlocked request settles only proofs the payee can spend', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [
            { id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 0 },
            { id: V3_KEYSET, unit: 'sat', active: true, input_fee_ppk: 0 },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const pr = new PaymentRequest({ id: 'open', amount: 100, unit: 'sat' });
    const [bearer] = proofsTotalling([100]);

    expect(() => wallet.assertPaymentRequestSatisfied(pr, [bearer])).not.toThrow();

    // Locked to the payer's own key: sums to the amount, transfers nothing.
    const toPayer = lockedProofs([100], createP2PKsecret(pub(9)));
    expect(() => wallet.assertPaymentRequestSatisfied(pr, toPayer)).toThrow(
      /unlocked request: the payee cannot spend a proof \(not-keyed-to-you\)/,
    );

    // One unspendable proof sinks the payment, however much the rest covers.
    expect(() => wallet.assertPaymentRequestSatisfied(pr, [bearer, ...toPayer])).toThrow(
      /the payee cannot spend/,
    );

    // A lock this wallet cannot read is not a bearer secret: a laxer mint may still enforce it.
    const unreadable = JSON.stringify([
      'P2PK',
      { nonce: 'ab', data: pub(9), tags: [['memo', '']] },
    ]);
    expect(() => wallet.assertPaymentRequestSatisfied(pr, lockedProofs([100], unreadable))).toThrow(
      /Invalid NUT-10 tag/,
    );

    // Locked to the payee is still a payment, once the payee says which key is theirs.
    const toPayee = lockedProofs([100], createP2PKsecret(pub(1)));
    expect(() => wallet.assertPaymentRequestSatisfied(pr, toPayee)).toThrow(
      /the payee cannot spend/,
    );
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, toPayee, { privkey: priv(1) }),
    ).not.toThrow();

    // Blinded to the payee (NUT-28): the held key matches only through the proof's `p2pk_e`.
    const { blinded, Ehex } = deriveP2BKBlindedPubkeys([pub(1)]);
    const [toBlindedPayee] = lockedProofs([100], createP2PKsecret(blinded[0]));
    const blindedProof = { ...toBlindedPayee, p2pk_e: Ehex };
    expect(() => wallet.assertPaymentRequestSatisfied(pr, [blindedProof])).toThrow(
      /the payee cannot spend/,
    );
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [blindedProof], { privkey: priv(1) }),
    ).not.toThrow();

    // The v3 twins: a bearer proof hands over its key, a keyed one spends only for its receiver.
    const keyedTo = (seed: number) => [
      v3Proof(100, deriveReceiverKeyedNutrootSecret({ receiverKey: pub(seed) })),
    ];
    const bearerV3 = [v3Proof(100, { secret: pub(4), k: priv(4) })];
    // Without kv the request takes pre-v3 proofs only (NUT-18).
    expect(() => wallet.assertPaymentRequestSatisfied(pr, bearerV3)).toThrow(
      /newer keyset than the request accepts \(version byte 1\)/,
    );
    const prV3 = new PaymentRequest({ id: 'open', amount: 100, unit: 'sat', keysetVersionByte: 2 });
    expect(() => wallet.assertPaymentRequestSatisfied(prV3, bearerV3)).not.toThrow();
    expect(() =>
      wallet.assertPaymentRequestSatisfied(prV3, keyedTo(9), { privkey: priv(1) }),
    ).toThrow(/the payee cannot spend/);
    expect(() =>
      wallet.assertPaymentRequestSatisfied(prV3, keyedTo(1), { privkey: priv(1) }),
    ).not.toThrow();
  });

  test('a receiver-keyed nutroot request settles only proofs keyed to the payee', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [
            { id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 0 },
            { id: V3_KEYSET, unit: 'sat', active: true, input_fee_ppk: 0 },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const pr = new PaymentRequest({
      id: 'v3',
      amount: 100,
      unit: 'sat',
      nutroot: { receiverKey: pub(1) },
    });
    const payee = deriveReceiverKeyedNutrootSecret({ receiverKey: pub(1) });
    const payer = deriveReceiverKeyedNutrootSecret({ receiverKey: pub(9) });

    // Without the receiver key there is nothing to bind the proofs to, so the check refuses.
    expect(() => wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, payee)])).toThrow(
      /pass the requested key\(s\)/,
    );
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, payee)], {
        expectedAmount: 100,
        privkey: 'nothex',
      }),
    ).toThrow(/32-byte hex/);
    for (const outOfRange of ['00'.repeat(32), 'ff'.repeat(32)]) {
      expect(() =>
        wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, payee)], {
          expectedAmount: 100,
          privkey: [priv(1), outOfRange],
        }),
      ).toThrow(/valid 32-byte hex private keys/);
    }

    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, payee)], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).not.toThrow();
    // A nut10 option of a kind this wallet cannot read is not consulted for v3 proofs.
    const mixed = new PaymentRequest({
      id: 'v3-mixed',
      amount: 100,
      unit: 'sat',
      nut10: { kind: 'FROST', data: 'xyz' },
      nutroot: { receiverKey: pub(1) },
    });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(mixed, [v3Proof(100, payee)], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).not.toThrow();
    // The tree matches the (empty) request, but the key path is the payer's.
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, payer)], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/not keyed to the requested receiver key/);
    // A general keyring may hold the key a proof is keyed to, but the request named only pub(1).
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, payer)], {
        expectedAmount: 100,
        privkey: [priv(1), priv(9)],
      }),
    ).toThrow(/not keyed to the requested receiver key/);
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, payer)], {
        expectedAmount: 100,
        privkey: priv(9),
      }),
    ).toThrow(/none of the given keys is the receiver key/);
    // The receiver key binds by x-coordinate: recovery walks either parity.
    const flipped = (pub(1).startsWith('02') ? '03' : '02') + pub(1).slice(2);
    const flippedPr = new PaymentRequest({
      id: 'v3-flipped',
      amount: 100,
      unit: 'sat',
      nutroot: { receiverKey: flipped },
    });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(
        flippedPr,
        [v3Proof(100, deriveReceiverKeyedNutrootSecret({ receiverKey: flipped }))],
        { expectedAmount: 100, privkey: [priv(9), priv(1)] },
      ),
    ).not.toThrow();
    // Keyed to the payee, so perfectly spendable, but short: spendability alone cannot catch this.
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [v3Proof(8, payee)], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/falls short/);

    // A v3 keyset spends only point secrets, so a legacy lock on one is never the legacy option.
    const both = new PaymentRequest({
      id: 'both',
      amount: 100,
      unit: 'sat',
      nut10: { kind: 'P2PK', data: pub(1) },
      nutroot: { receiverKey: pub(1) },
    });
    const legacyOnV3 = v3Proof(100, { secret: createP2PKsecret(pub(1)) });
    expect(() =>
      wallet.assertPaymentRequestSatisfied(both, [legacyOnV3], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/not a nutroot secret/);
    expect(() =>
      wallet.assertPaymentRequestSatisfied(both, lockedProofs([100], createP2PKsecret(pub(1))), {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).not.toThrow();
  });

  test("a blind-me leaf key must carry the payee's own blinding", async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [{ id: V3_KEYSET, unit: 'sat', active: true, input_fee_ppk: 0 }],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // One leaf, its only key the payee's, tagged blind-me so it travels blinded.
    const leaf: NutrootLeaf = { type: 'threshold', n: 1, keys: [pub(1)] };
    const nutroot = {
      receiverKey: pub(1),
      leaves: [serializeNutrootLeafHex(leaf)],
      blindKeys: [pub(1)],
    };
    const pr = new PaymentRequest({ id: 'blind', amount: 100, unit: 'sat', nutroot });
    const honest = deriveReceiverKeyedNutrootSecret({
      receiverKey: pub(1),
      leaves: [leaf],
      blindKeys: [pub(1)],
    });
    // Same leaf shape, but the blinded key is the payer's: a leaf only they can spend.
    const swapped = deriveReceiverKeyedNutrootSecret({
      receiverKey: pub(1),
      leaves: [{ ...leaf, keys: [pub(9)] }],
      blindKeys: [pub(9)],
    });

    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, honest)], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).not.toThrow();
    expect(() =>
      wallet.assertPaymentRequestSatisfied(pr, [v3Proof(100, swapped)], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/blind-me leaf key/);

    // A NUMS request has no key path at all, so a substituted leaf key is the whole payment.
    const nums = new PaymentRequest({
      id: 'nums',
      amount: 100,
      unit: 'sat',
      nutroot: { ...nutroot, receiverKey: NUTROOT_NUMS_KEY },
    });
    const numsHonest = deriveReceiverKeyedNutrootSecret({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [leaf],
      blindKeys: [pub(1)],
    });
    const numsSwapped = deriveReceiverKeyedNutrootSecret({
      receiverKey: NUTROOT_NUMS_KEY,
      leaves: [{ ...leaf, keys: [pub(9)] }],
      blindKeys: [pub(9)],
    });
    expect(() => wallet.assertPaymentRequestSatisfied(nums, [v3Proof(100, numsHonest)])).toThrow(
      /blind-me nutroot request/,
    );
    expect(() =>
      wallet.assertPaymentRequestSatisfied(nums, [v3Proof(100, numsHonest)], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).not.toThrow();
    expect(() =>
      wallet.assertPaymentRequestSatisfied(nums, [v3Proof(100, numsSwapped)], {
        expectedAmount: 100,
        privkey: priv(1),
      }),
    ).toThrow(/blind-me leaf key/);
  });

  test('rejects unit mismatches and amountless requests without an expectation', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const usd = new PaymentRequest({ id: 'usd', amount: 100, unit: 'usd' });
    expect(() => wallet.assertPaymentRequestSatisfied(usd, proofsTotalling([100]))).toThrow(/unit/);

    const amountless = new PaymentRequest({ id: 'free', unit: 'sat' });
    expect(() => wallet.assertPaymentRequestSatisfied(amountless, proofsTotalling([10]))).toThrow(
      /amountless/,
    );
    expect(() =>
      wallet.assertPaymentRequestSatisfied(amountless, proofsTotalling([10]), {
        expectedAmount: 10,
      }),
    ).not.toThrow();
  });

  test('does not count repeated copies of one proof as distinct value', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const pr = new PaymentRequest({ id: 'dup', amount: 100, unit: 'sat' });
    const [proof] = proofsTotalling([60]);

    expect(() => wallet.assertPaymentRequestSatisfied(pr, [proof, { ...proof }])).toThrow(
      /duplicate proof at index 1/i,
    );
  });

  test('rejects proofs from another unit on the same mint', async () => {
    const usdKeysetId = '009a1f293253e41f';
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [
            ...dummyKeysetResp.keysets,
            { id: usdKeysetId, unit: 'usd', active: true, input_fee_ppk: 0 },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const pr = new PaymentRequest({ id: 'unit', amount: 100, unit: 'sat' });
    const usdProofs: Proof[] = [
      { id: usdKeysetId, amount: Amount.from(100), secret: 'usd-secret', C: 'C-usd' },
    ];

    expect(() => wallet.assertPaymentRequestSatisfied(pr, usdProofs)).toThrow(/not a sat keyset/);
  });
});
