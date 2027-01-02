import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { HttpResponse, http } from 'msw';
import { test, describe, expect, vi } from 'vitest';

import {
  Wallet,
  type Proof,
  type MeltQuoteBolt11Response,
  type MeltQuoteBaseResponse,
  type MeltQuoteOnchainResponse,
  type MintQuoteBaseResponse,
  type MintQuoteBolt12Response,
  type MintQuoteOnchainResponse,
  MeltQuoteState,
  MintQuoteState,
  type MintQuoteBolt11Response,
  type MintProofsConfig,
  type MintQuoteSignRequest,
  Amount,
  type AmountLike,
  Mint,
  OutputData,
  MintOperationError,
  type RequestFn,
} from '../../src';
import { schnorrSignDigest, schnorrVerifyDigest, verifyMintQuoteSignature } from '../../src/crypto';
import { getPubKeyFromPrivKey } from '../../src/crypto/curve_secp';
import { inputsForPayload } from '../../src/crypto/transcript';
import request from '../../src/transport';
import { sumProofs } from '../../src/utils';
import {
  DUMMY_TEST_KEYS,
  DUMMY_TEST_KEYSET,
  NUT02_V3_VECTOR1_KEYS,
  NUT02_V3_VECTOR1_KEYSET,
  NUT02_V3_VECTOR2_KEYS,
  NUT02_V3_VECTOR2_KEYSET,
} from '../consts';

import { useTestServer, mint, mintUrl, unit, logger, mintInfoResp, invoice } from './_setup';

const server = useTestServer();
const mintInfoRespWithNut12 = {
  ...mintInfoResp,
  nuts: { ...mintInfoResp.nuts, 12: { supported: true } },
};
// NUT-04/05 require mints to advertise every supported method, custom ones included
const mintInfoRespWithBacs = {
  ...mintInfoResp,
  nuts: {
    ...mintInfoResp.nuts,
    4: {
      methods: [
        ...mintInfoResp.nuts['4'].methods,
        { method: 'bacs', unit: 'sat' },
        { method: 'swift', unit: 'sat' },
      ],
      disabled: false,
    },
    5: {
      methods: [
        ...mintInfoResp.nuts['5'].methods,
        { method: 'bacs', unit: 'sat' },
        { method: 'swift', unit: 'sat' },
      ],
      disabled: false,
    },
  },
};

function normalizeProofsForTest(proofs: Parameters<Wallet['signP2PKProofs']>[0]): Proof[] {
  return proofs.map((proof) => ({ ...proof, amount: Amount.from(proof.amount) }));
}

describe('requestTokens', () => {
  test('test requestTokens', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11', () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const mintQuote: MintQuoteBolt11Response = {
      quote: 'test-quote-id',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };
    const proofs = await wallet.mintProofsBolt11(1, mintQuote);

    expect(proofs).toHaveLength(1);
    expect(proofs[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });

  test('prepareMint defers request until completeMint', async () => {
    let mintCalls = 0;
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11', () => {
        mintCalls += 1;
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const mintQuote: MintQuoteBolt11Response = {
      quote: 'deferred-quote-id',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };
    const preview = await wallet.prepareMint('bolt11', 1, mintQuote);
    expect(mintCalls).toBe(0);
    expect(preview.method).toBe('bolt11');
    expect(preview.quote.quote).toBe('deferred-quote-id');
    expect(preview.outputData).toHaveLength(1);

    const proofs = await wallet.completeMint(preview);

    expect(mintCalls).toBe(1);
    expect(proofs).toHaveLength(1);
    expect(proofs[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
  });

  test('mints the blinded messages in outputData; the preview carries no wire copy', async () => {
    let sent: Array<{ B_: string; id: string }> = [];
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11', async ({ request }) => {
        sent = ((await request.json()) as { outputs: Array<{ B_: string; id: string }> }).outputs;
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const preview = await wallet.prepareMint('bolt11', 1, {
      quote: 'restored-quote-id',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.PAID,
      amount_paid: Amount.from(1),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    });
    const prepared = preview.outputData[0].blindedMessage.B_;
    expect(preview).not.toHaveProperty('payload');

    const proofs = await wallet.completeMint(preview);

    expect(sent[0].B_).toBe(prepared);
    expect(proofs[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
  });

  test('prepareMint accepts expiry: 0 as "no expiry" (CDK quirk)', async () => {
    // Spec says expiry is <int|null> with null meaning "no expiry". CDK emits 0
    // for the same meaning. Treat 0 as null rather than "expired in 1970".
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11', () =>
        HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
            },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = {
      quote: 'no-expiry-quote',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      state: MintQuoteState.PAID,
      expiry: 0,
    } as unknown as MintQuoteBolt11Response;

    const preview = await wallet.prepareMint('bolt11', 1, quote);
    const proofs = await wallet.completeMint(preview);
    expect(proofs).toHaveLength(1);
  });

  test('completeMint rejects missing DLEQ when mint advertises NUT-12', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithNut12)),
      http.post(mintUrl + '/v1/mint/bolt11', () =>
        HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
            },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mintUrl, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const preview = await wallet.prepareMint('bolt11', 1, {
      quote: 'quote-dleq-required',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      state: MintQuoteState.UNPAID,
      expiry: null,
    });

    await expect(wallet.completeMint(preview)).rejects.toThrow(
      'Mint supports NUT-12, but returned a signature without DLEQ proof',
    );
  });

  test('batch-mints the blinded messages in outputData; the preview carries no wire copy', async () => {
    let sent: Array<{ B_: string }> = [];
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11/batch', async ({ request }) => {
        const body = (await request.json()) as { outputs: Array<{ B_: string; amount: unknown }> };
        sent = body.outputs;
        return HttpResponse.json({
          signatures: body.outputs.map((o) => ({
            id: '00bd033559de27d0',
            amount: o.amount,
            C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
          })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote: MintQuoteBolt11Response = {
      quote: 'restored-batch-quote',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.PAID,
      amount_paid: Amount.from(1),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };
    const preview = await wallet.prepareBatchMint('bolt11', [{ amount: 1, quote }]);
    const prepared = preview.outputData[0].blindedMessage.B_;
    expect(preview).not.toHaveProperty('payload');

    const proofs = await wallet.completeBatchMint(preview);

    expect(sent[0].B_).toBe(prepared);
    expect(proofs[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
  });

  test('prepareBatchMint consolidates outputs and completeBatchMint sends batch request', async () => {
    let batchCalls = 0;
    let capturedBody: Record<string, unknown> | undefined;
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11/batch', async ({ request }) => {
        batchCalls += 1;
        capturedBody = (await request.json()) as Record<string, unknown>;
        const body = capturedBody as {
          quotes: string[];
          quote_amounts: unknown[];
          outputs: Array<{ amount: unknown }>;
        };
        expect(body.quotes).toEqual(['quote-a', 'quote-b']);
        expect(body.quote_amounts).toHaveLength(2);
        // Return one signature per output
        return HttpResponse.json({
          signatures: body.outputs.map((o) => ({
            id: '00bd033559de27d0',
            amount: o.amount,
            C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
          })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quoteA: MintQuoteBolt11Response = {
      quote: 'quote-a',
      request: 'lnbc...',
      amount: Amount.from(5),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
      pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    };
    const quoteB: MintQuoteBolt11Response = {
      quote: 'quote-b',
      request: 'lnbc...',
      amount: Amount.from(3),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };

    const dummyPrivkey = '0000000000000000000000000000000000000000000000000000000000000001';
    const batchPreview = await wallet.prepareBatchMint(
      'bolt11',
      [
        { amount: 5, quote: quoteA },
        { amount: 3, quote: quoteB },
      ],
      { privkey: dummyPrivkey },
    );

    expect(batchCalls).toBe(0);
    expect(batchPreview.method).toBe('bolt11');
    expect(batchPreview.quotes).toHaveLength(2);
    // Consolidated outputs: 5+3=8 should produce fewer outputs than separate 5 and 3
    const outputTotal = Amount.sum(batchPreview.outputData.map((o) => o.blindedMessage.amount));
    expect(outputTotal.equals(8)).toBe(true);

    const proofs = await wallet.completeBatchMint(batchPreview);

    expect(batchCalls).toBe(1);
    const totalAmount = sumProofs(proofs);
    expect(totalAmount.equals(8)).toBe(true);
    expect(proofs.every((p) => p.id === '00bd033559de27d0')).toBe(true);

    // Verify NUT-20 signatures: first quote has signature, second is null
    const sentSigs = (capturedBody as { signatures?: Array<string | null> }).signatures;
    expect(sentSigs).toBeDefined();
    expect(sentSigs).toHaveLength(2);
    expect(typeof sentSigs![0]).toBe('string');
    expect(sentSigs![1]).toBeNull();
  });

  test('prepareBatchMint matches privkeys to locked quotes by pubkey', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11/batch', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        const body = capturedBody as { outputs: Array<{ amount: unknown }> };
        return HttpResponse.json({
          signatures: body.outputs.map((o) => ({
            id: '00bd033559de27d0',
            amount: o.amount,
            C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
          })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const privkeyA = '0000000000000000000000000000000000000000000000000000000000000001';
    const pubkeyA = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const privkeyB = '0000000000000000000000000000000000000000000000000000000000000002';
    const pubkeyB = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';

    const quoteA: MintQuoteBolt11Response = {
      quote: 'locked-a',
      request: 'lnbc...',
      amount: Amount.from(3),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
      pubkey: pubkeyA,
    };
    const quoteB: MintQuoteBolt11Response = {
      quote: 'locked-b',
      request: 'lnbc...',
      amount: Amount.from(2),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
      pubkey: pubkeyB,
    };

    const batchPreview = await wallet.prepareBatchMint(
      'bolt11',
      [
        { amount: 3, quote: quoteA },
        { amount: 2, quote: quoteB },
      ],
      { privkey: [privkeyA, privkeyB] },
    );

    // Both quotes are locked, so both should have signatures
    const sentSigs = batchPreview.signatures;
    expect(sentSigs).toBeDefined();
    expect(sentSigs).toHaveLength(2);
    expect(typeof sentSigs![0]).toBe('string');
    expect(typeof sentSigs![1]).toBe('string');
    // Signatures should be different (different quote IDs)
    expect(sentSigs![0]).not.toBe(sentSigs![1]);

    // Complete the batch to verify full round-trip
    const proofs = await wallet.completeBatchMint(batchPreview);
    const totalAmount = sumProofs(proofs);
    expect(totalAmount.equals(5)).toBe(true);

    // A pre-v3 batch has no signing package to defer to, so it still needs a key.
    await expect(
      wallet.prepareBatchMint('bolt11', [{ amount: 3, quote: quoteA }], {
        deferQuoteSignatures: true,
      }),
    ).rejects.toThrow(/recoverQuoteLockKey/);
  });

  test('completeBatchMint rejects missing DLEQ when mint advertises NUT-12', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithNut12)),
      http.post(mintUrl + '/v1/mint/bolt11/batch', async ({ request }) => {
        const body = (await request.json()) as { outputs: Array<{ amount: unknown }> };
        return HttpResponse.json({
          signatures: body.outputs.map((o) => ({
            id: '00bd033559de27d0',
            amount: o.amount,
            C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
          })),
        });
      }),
    );
    const wallet = new Wallet(mintUrl, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const batchPreview = await wallet.prepareBatchMint('bolt11', [
      {
        amount: 1,
        quote: {
          quote: 'quote-a',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc...',
          amount: Amount.from(1),
          unit: 'sat',
          state: MintQuoteState.UNPAID,
          expiry: null,
        },
      },
    ]);

    await expect(wallet.completeBatchMint(batchPreview)).rejects.toThrow(
      'Mint supports NUT-12, but returned a signature without DLEQ proof',
    );
  });

  test('prepareBatchMint omits signatures when all quotes are unlocked', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11/batch', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        const body = capturedBody as { outputs: Array<{ amount: unknown }> };
        return HttpResponse.json({
          signatures: body.outputs.map((o) => ({
            id: '00bd033559de27d0',
            amount: o.amount,
            C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
          })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quoteA: MintQuoteBolt11Response = {
      quote: 'unlocked-a',
      request: 'lnbc...',
      amount: Amount.from(2),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };
    const quoteB: MintQuoteBolt11Response = {
      quote: 'unlocked-b',
      request: 'lnbc...',
      amount: Amount.from(3),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };

    const batchPreview = await wallet.prepareBatchMint('bolt11', [
      { amount: 2, quote: quoteA },
      { amount: 3, quote: quoteB },
    ]);

    // No signatures field when all quotes are unlocked
    expect(batchPreview.signatures).toBeUndefined();

    const proofs = await wallet.completeBatchMint(batchPreview);
    expect(sumProofs(proofs).equals(5)).toBe(true);
    expect(capturedBody).not.toHaveProperty('signatures');
  });

  test('prepareBatchMint treats quotes without pubkey as unlocked even when privkey is supplied', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11/batch', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        const body = capturedBody as { outputs: Array<{ amount: unknown }> };
        return HttpResponse.json({
          signatures: body.outputs.map((o) => ({
            id: '00bd033559de27d0',
            amount: o.amount,
            C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
          })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quoteA = {
      quote: 'stored-a',
      unit,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
    };
    const quoteB = {
      quote: 'stored-b',
      unit,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
    };

    const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
    const batchPreview = await wallet.prepareBatchMint(
      'bolt11',
      [
        { amount: 2, quote: quoteA },
        { amount: 3, quote: quoteB },
      ],
      { privkey },
    );

    expect(batchPreview.signatures).toBeUndefined();

    const proofs = await wallet.completeBatchMint(batchPreview);
    expect(sumProofs(proofs).equals(5)).toBe(true);
    expect(capturedBody).not.toHaveProperty('signatures');
  });

  test('prepareBatchMint fails when locked quotes have no privkey', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote: MintQuoteBolt11Response = {
      quote: 'locked-no-key',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
      pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    };

    await expect(wallet.prepareBatchMint('bolt11', [{ amount: 1, quote }])).rejects.toThrow(
      'Can not sign locked quotes without private key',
    );
  });

  test('prepareMint signs with privkey even when quote has no pubkey', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11', () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote: MintQuoteBolt11Response = {
      quote: 'no-pubkey-quote',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };

    const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
    const preview = await wallet.prepareMint('bolt11', 1, quote, { privkey });

    // Should still produce a signature using the provided privkey
    expect(preview.signature).toBeDefined();
    expect(typeof preview.signature).toBe('string');
  });

  describe('prepareMint signs a locked quote through a sign callback', () => {
    const privkey = '0000000000000000000000000000000000000000000000000000000000000002';
    const pubkey = bytesToHex(getPubKeyFromPrivKey(hexToBytes(privkey)));
    const lockedQuote = (): MintQuoteBolt11Response => ({
      quote: 'callback-quote',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.PAID,
      amount_paid: Amount.from(1),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
      pubkey,
    });

    test('the callback signs the NUT-20 digest', async () => {
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const seen: MintQuoteSignRequest[] = [];
      const sign = async (request: MintQuoteSignRequest) => {
        seen.push(request);
        return schnorrSignDigest(request.digest, privkey);
      };
      const preview = await wallet.prepareMint('bolt11', 1, lockedQuote(), { sign });
      expect(seen).toHaveLength(1);
      expect(seen[0].quoteId).toBe('callback-quote');
      expect(seen[0].outputs).toEqual(preview.outputData.map((d) => d.blindedMessage));
      // A pre-v3 quote has no transaction transcript to hand a signer.
      expect(seen[0].transactionMessage).toBeUndefined();
      expect(
        verifyMintQuoteSignature(
          pubkey,
          'callback-quote',
          preview.outputData.map((d) => d.blindedMessage),
          preview.signature!,
        ),
      ).toBe(true);
    });

    test('a signature the quote pubkey does not verify is refused before the mint sees it', async () => {
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const other = '0000000000000000000000000000000000000000000000000000000000000003';
      const sign = async ({ digest }: MintQuoteSignRequest) => schnorrSignDigest(digest, other);
      await expect(wallet.prepareMint('bolt11', 1, lockedQuote(), { sign })).rejects.toThrow(
        /does not verify/,
      );
    });

    test('privkey takes precedence, and a locked quote needs one or the other', async () => {
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const sign = vi.fn(async ({ digest }: MintQuoteSignRequest) =>
        schnorrSignDigest(digest, privkey),
      );
      const preview = await wallet.prepareMint('bolt11', 1, lockedQuote(), { privkey, sign });
      expect(sign).not.toHaveBeenCalled();
      expect(preview.signature).toBeDefined();
      await expect(wallet.prepareMint('bolt11', 1, lockedQuote())).rejects.toThrow(
        /without private key or sign callback/,
      );
    });

    test('a privkey that does not match the quote leaves it to the callback', async () => {
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const other = '0000000000000000000000000000000000000000000000000000000000000003';
      const sign = vi.fn(async ({ digest }: MintQuoteSignRequest) =>
        schnorrSignDigest(digest, privkey),
      );
      const preview = await wallet.prepareMint('bolt11', 1, lockedQuote(), {
        privkey: other,
        sign,
      });
      expect(sign).toHaveBeenCalledTimes(1);
      expect(
        verifyMintQuoteSignature(
          pubkey,
          'callback-quote',
          preview.outputData.map((d) => d.blindedMessage),
          preview.signature!,
        ),
      ).toBe(true);
      // Without a callback the mismatch is still an error.
      await expect(
        wallet.prepareMint('bolt11', 1, lockedQuote(), { privkey: other }),
      ).rejects.toThrow(/No private key matches quote pubkey/);
    });

    test('a batch signs each quote with its matching privkey and calls back for the rest', async () => {
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const held = '0000000000000000000000000000000000000000000000000000000000000001';
      const heldQuote = {
        ...lockedQuote(),
        quote: 'held-quote',
        pubkey: bytesToHex(getPubKeyFromPrivKey(hexToBytes(held))),
      };
      const seen: string[] = [];
      const sign = async ({ digest, quoteId }: MintQuoteSignRequest) => {
        seen.push(quoteId);
        return schnorrSignDigest(digest, privkey);
      };
      const entries = [
        { amount: 1, quote: heldQuote },
        { amount: 1, quote: lockedQuote() },
      ];
      const preview = await wallet.prepareBatchMint('bolt11', entries, { privkey: held, sign });
      expect(seen).toEqual(['callback-quote']);
      const outputs = preview.outputData.map((d) => d.blindedMessage);
      expect(
        verifyMintQuoteSignature(heldQuote.pubkey, 'held-quote', outputs, preview.signatures![0]!),
      ).toBe(true);
      expect(
        verifyMintQuoteSignature(pubkey, 'callback-quote', outputs, preview.signatures![1]!),
      ).toBe(true);
      await expect(wallet.prepareBatchMint('bolt11', entries, { privkey: held })).rejects.toThrow(
        /No private key matches quote pubkey/,
      );
    });

    test('prepareBatchMint asks the callback once per locked quote', async () => {
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const seen: string[] = [];
      const sign = async (request: MintQuoteSignRequest) => {
        seen.push(request.quoteId);
        return schnorrSignDigest(request.digest, privkey);
      };
      const entries = ['batch-a', 'batch-b'].map((quote) => ({
        amount: 1,
        quote: { ...lockedQuote(), quote },
      }));
      const preview = await wallet.prepareBatchMint('bolt11', entries, { sign });
      expect(seen).toEqual(['batch-a', 'batch-b']);
      const outputs = preview.outputData.map((d) => d.blindedMessage);
      preview.signatures!.forEach((sig, i) =>
        expect(verifyMintQuoteSignature(pubkey, entries[i].quote.quote, outputs, sig!)).toBe(true),
      );

      const other = '0000000000000000000000000000000000000000000000000000000000000003';
      const wrong = async ({ digest }: MintQuoteSignRequest) => schnorrSignDigest(digest, other);
      await expect(wallet.prepareBatchMint('bolt11', entries, { sign: wrong })).rejects.toThrow(
        /does not verify/,
      );
    });

    test('mintProofsBolt12 and mintProofsOnchain refuse a positional key', async () => {
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const v4 = privkey as unknown as MintProofsConfig;
      await expect(wallet.mintProofsBolt12(1, lockedQuote() as never, v4)).rejects.toThrow(
        /passed in config/,
      );
      await expect(wallet.mintProofsOnchain(1, lockedQuote() as never, v4)).rejects.toThrow(
        /passed in config/,
      );
    });

    test('a v3 quote hands the signer the tagged message and its container', async () => {
      // A v3 keyset whose id verifies against its keys, else the keychain drops it.
      const v3Keyset = NUT02_V3_VECTOR1_KEYSET;
      const v3Keys = NUT02_V3_VECTOR1_KEYS;
      server.use(
        http.get(mintUrl + '/v1/keysets', () => HttpResponse.json({ keysets: [v3Keyset] })),
        http.get(mintUrl + '/v1/keys', () => HttpResponse.json({ keysets: [v3Keys] })),
        http.get(mintUrl + '/v1/keys/' + v3Keyset.id, () =>
          HttpResponse.json({ keysets: [v3Keys] }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      let seen: MintQuoteSignRequest | undefined;
      const sign = async (request: MintQuoteSignRequest) => {
        seen = request;
        return schnorrSignDigest(request.digest, privkey);
      };
      const preview = await wallet.prepareMint('bolt11', 1, lockedQuote(), { sign });
      expect(seen?.transactionMessage).toBeDefined();
      expect(seen?.inputContainer).toBeDefined();
      // The digest is the quote's input digest under the transaction transcript (NUT-10), so the
      // signer can recompute it from transaction message and input container alone.
      const tx = inputsForPayload({
        mintQuotes: [{ quoteId: 'callback-quote', amount: 1, lockKey: pubkey, issued: 0 }],
        outputs: preview.outputData.map((d) => d.blindedMessage),
      });
      expect(bytesToHex(seen!.digest)).toBe(bytesToHex(tx.quotes.get('callback-quote')!.digest));
      expect(bytesToHex(seen!.transactionMessage!)).toBe(bytesToHex(tx.transactionMessage));
    });

    test('a v3 batch hands the signer each quote input of the shared transaction', async () => {
      server.use(
        http.get(mintUrl + '/v1/keysets', () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYSET] }),
        ),
        http.get(mintUrl + '/v1/keys', () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYS] }),
        ),
        http.get(mintUrl + '/v1/keys/' + NUT02_V3_VECTOR1_KEYSET.id, () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYS] }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      const seen: MintQuoteSignRequest[] = [];
      const sign = async (request: MintQuoteSignRequest) => {
        seen.push(request);
        return schnorrSignDigest(request.digest, privkey);
      };
      const entries = ['v3-a', 'v3-b'].map((quote) => ({
        amount: 1,
        quote: { ...lockedQuote(), quote },
      }));
      const preview = await wallet.prepareBatchMint('bolt11', entries, { sign });
      const tx = inputsForPayload({
        mintQuotes: entries.map((e) => ({
          quoteId: e.quote.quote,
          amount: 1,
          lockKey: pubkey,
          issued: 0,
        })),
        outputs: preview.outputData.map((d) => d.blindedMessage),
      });
      expect(seen.map((r) => r.quoteId)).toEqual(['v3-a', 'v3-b']);
      for (const request of seen) {
        const input = tx.quotes.get(request.quoteId)!;
        expect(bytesToHex(request.digest)).toBe(bytesToHex(input.digest));
        expect(bytesToHex(request.inputContainer!)).toBe(bytesToHex(input.inputContainer));
        expect(bytesToHex(request.transactionMessage!)).toBe(bytesToHex(tx.transactionMessage));
      }
      expect(preview.signatures).toHaveLength(2);
    });

    test('a v3 locked quote prepared for a signing package is left unsigned', async () => {
      server.use(
        http.get(mintUrl + '/v1/keysets', () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYSET] }),
        ),
        http.get(mintUrl + '/v1/keys', () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYS] }),
        ),
        http.get(mintUrl + '/v1/keys/' + NUT02_V3_VECTOR1_KEYSET.id, () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYS] }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      await expect(wallet.prepareMint('bolt11', 1, lockedQuote())).rejects.toThrow(
        /recoverQuoteLockKey/,
      );
      const preview = await wallet.prepareMint('bolt11', 1, lockedQuote(), {
        deferQuoteSignatures: true,
      });
      expect(preview.signature).toBeUndefined();
      const otherKey = '03'.repeat(32);
      const other = {
        ...lockedQuote(),
        quote: 'other-quote',
        pubkey: bytesToHex(getPubKeyFromPrivKey(hexToBytes(otherKey))),
      };
      const batch = await wallet.prepareBatchMint(
        'bolt11',
        [
          { amount: 1, quote: lockedQuote() },
          { amount: 1, quote: other },
        ],
        { privkey: otherKey, deferQuoteSignatures: true },
      );
      // The quote no key matches waits for its package; the other is signed.
      expect(batch.signatures?.[0]).toBeNull();
      expect(batch.signatures?.[1]).toMatch(/^[0-9a-f]{128}$/);
      // A malformed key is an error, not a quote left for the package or the callback.
      const entries = [{ amount: 1, quote: lockedQuote() }];
      await expect(
        wallet.prepareBatchMint('bolt11', entries, {
          privkey: 'not-hex',
          deferQuoteSignatures: true,
        }),
      ).rejects.toThrow(/hex/i);
      const sign = vi.fn(async () => '00'.repeat(64));
      await expect(
        wallet.prepareMint('bolt11', 1, lockedQuote(), { privkey: 'not-hex', sign }),
      ).rejects.toThrow(/hex/i);
      expect(sign).not.toHaveBeenCalled();
      // An empty key list is no key: refused before any counter is reserved.
      const onCountersReserved = vi.fn();
      await expect(
        wallet.prepareBatchMint('bolt11', entries, { privkey: [], onCountersReserved }),
      ).rejects.toThrow(/Can not sign locked quotes/);
      expect(onCountersReserved).not.toHaveBeenCalled();
    });

    // A pre-v3 keyset beside the v3 one, so custom outputs can name a keyset the wallet did not
    // pick.
    function serveBothKeysets() {
      server.use(
        http.get(mintUrl + '/v1/keysets', () =>
          HttpResponse.json({ keysets: [DUMMY_TEST_KEYSET, NUT02_V3_VECTOR1_KEYSET] }),
        ),
        http.get(mintUrl + '/v1/keys', () =>
          HttpResponse.json({ keysets: [DUMMY_TEST_KEYS, NUT02_V3_VECTOR1_KEYS] }),
        ),
        http.get(mintUrl + '/v1/keys/' + NUT02_V3_VECTOR1_KEYSET.id, () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYS] }),
        ),
      );
    }

    test.each([
      [DUMMY_TEST_KEYSET.id, NUT02_V3_VECTOR1_KEYSET.id],
      [NUT02_V3_VECTOR1_KEYSET.id, DUMMY_TEST_KEYSET.id],
    ] as const)(
      'fetches string quote IDs for custom outputs: wallet %s, output %s',
      async (keysetId, outputId) => {
        serveBothKeysets();
        const wallet = new Wallet(mintUrl, { unit, keysetId });
        await wallet.loadMint();
        const quote = lockedQuote();
        const fetchQuote = vi.spyOn(wallet, 'checkMintQuoteBolt11').mockResolvedValue(quote);
        vi.spyOn(wallet, 'completeMint').mockResolvedValue([]);
        const data = [OutputData.createSingleRandomData(1, outputId)];

        await expect(
          wallet.mintProofsBolt11(1, quote, { privkey }, { type: 'custom', data }),
        ).resolves.toEqual([]);
        expect(fetchQuote).not.toHaveBeenCalled();

        await expect(
          wallet.mintProofsBolt11(1, quote.quote, { privkey }, { type: 'custom', data }),
        ).resolves.toEqual([]);
        expect(fetchQuote).toHaveBeenCalledExactlyOnceWith(quote.quote, { signal: undefined });
      },
    );

    test('custom outputs on a v3 keyset sign the transaction digest whatever keyset the wallet holds', async () => {
      serveBothKeysets();
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      const data = [OutputData.createSingleRandomData(1, NUT02_V3_VECTOR1_KEYSET.id)];
      const preview = await wallet.prepareMint(
        'bolt11',
        1,
        lockedQuote(),
        { privkey, keysetId: DUMMY_TEST_KEYSET.id },
        { type: 'custom', data },
      );
      const tx = inputsForPayload({
        mintQuotes: [{ quoteId: 'callback-quote', amount: 1, lockKey: pubkey, issued: 0 }],
        outputs: preview.outputData.map((d) => d.blindedMessage),
      });
      expect(
        schnorrVerifyDigest(preview.signature!, tx.quotes.get('callback-quote')!.digest, pubkey),
      ).toBe(true);
    });

    test('a mint plan mixing a v3 output with a pre-v3 one is rejected before the request is built', async () => {
      serveBothKeysets();
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      const quote = { ...lockedQuote(), amount: Amount.from(2), amount_paid: Amount.from(2) };
      const data = [
        OutputData.createSingleRandomData(1, NUT02_V3_VECTOR1_KEYSET.id),
        OutputData.createSingleRandomData(1, DUMMY_TEST_KEYSET.id),
      ];
      await expect(
        wallet.prepareMint('bolt11', 2, quote, { privkey }, { type: 'custom', data }),
      ).rejects.toThrow(/pre-v3 outputs/);
    });

    test('a mint plan across two v3 keysets signs the transaction digest', async () => {
      server.use(
        http.get(mintUrl + '/v1/keysets', () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYSET, NUT02_V3_VECTOR2_KEYSET] }),
        ),
        http.get(mintUrl + '/v1/keys', () =>
          HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYS, NUT02_V3_VECTOR2_KEYS] }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      const quote = { ...lockedQuote(), amount: Amount.from(2), amount_paid: Amount.from(2) };
      const data = [
        OutputData.createSingleRandomData(1, NUT02_V3_VECTOR1_KEYSET.id),
        OutputData.createSingleRandomData(1, NUT02_V3_VECTOR2_KEYSET.id),
      ];
      const preview = await wallet.prepareMint(
        'bolt11',
        2,
        quote,
        { privkey },
        { type: 'custom', data },
      );
      const tx = inputsForPayload({
        mintQuotes: [{ quoteId: quote.quote, amount: 2, lockKey: pubkey, issued: 0 }],
        outputs: preview.outputData.map((d) => d.blindedMessage),
      });
      expect(
        schnorrVerifyDigest(preview.signature!, tx.quotes.get(quote.quote)!.digest, pubkey),
      ).toBe(true);
    });

    test('a batch onto custom v3 outputs signs every quote over the transaction digest', async () => {
      serveBothKeysets();
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      const quotes = ['batch-a', 'batch-b'].map((q) => ({ ...lockedQuote(), quote: q }));
      const data = [OutputData.createSingleRandomData(2, NUT02_V3_VECTOR1_KEYSET.id)];
      const preview = await wallet.prepareBatchMint(
        'bolt11',
        quotes.map((quote) => ({ amount: 1, quote })),
        { privkey, keysetId: DUMMY_TEST_KEYSET.id },
        { type: 'custom', data },
      );
      const tx = inputsForPayload({
        mintQuotes: quotes.map((q) => ({
          quoteId: q.quote,
          amount: 1,
          lockKey: pubkey,
          issued: 0,
        })),
        outputs: preview.outputData.map((d) => d.blindedMessage),
      });
      quotes.forEach((q, i) => {
        expect(
          schnorrVerifyDigest(preview.signatures![i]!, tx.quotes.get(q.quote)!.digest, pubkey),
        ).toBe(true);
      });
    });

    test('a partial draw commits the amount issued, not the quote amount', async () => {
      serveBothKeysets();
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      const quote = { ...lockedQuote(), amount: Amount.from(2), amount_paid: Amount.from(2) };
      const data = [OutputData.createSingleRandomData(1, NUT02_V3_VECTOR1_KEYSET.id)];
      const single = await wallet.prepareMint(
        'bolt11',
        1,
        quote,
        { privkey },
        { type: 'custom', data },
      );
      const batch = await wallet.prepareBatchMint(
        'bolt11',
        [{ amount: 1, quote }],
        { privkey },
        { type: 'custom', data },
      );
      const digestFor = (amount: number) =>
        inputsForPayload({
          mintQuotes: [{ quoteId: quote.quote, amount, lockKey: pubkey, issued: 0 }],
          outputs: data.map((d) => d.blindedMessage),
        }).quotes.get(quote.quote)!.digest;
      for (const signature of [single.signature!, batch.signatures![0]!]) {
        expect(schnorrVerifyDigest(signature, digestFor(1), pubkey)).toBe(true);
        expect(schnorrVerifyDigest(signature, digestFor(2), pubkey)).toBe(false);
      }
    });
  });

  test('prepareMint fails when multiple privkeys and no quote pubkey', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote: MintQuoteBolt11Response = {
      quote: 'locked-mismatch',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };

    const pk1 = '0000000000000000000000000000000000000000000000000000000000000001';
    const pk2 = '0000000000000000000000000000000000000000000000000000000000000002';
    await expect(
      wallet.prepareMint('bolt11', 1, quote, {
        privkey: [pk1, pk2],
      }),
    ).rejects.toThrow('multiple privkeys supplied for a quote without pubkey');
  });

  test('prepareBatchMint fails when no privkey matches locked quote pubkey', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quoteA: MintQuoteBolt11Response = {
      quote: 'locked-mismatch',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
      pubkey: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
    };

    // privkey for sk=1 won't match sk=2's pubkey
    const wrongPrivkey = '0000000000000000000000000000000000000000000000000000000000000001';
    await expect(
      wallet.prepareBatchMint('bolt11', [{ amount: 1, quote: quoteA }], { privkey: wrongPrivkey }),
    ).rejects.toThrow('No private key matches quote pubkey');
  });

  test('test requestTokens bad response', async () => {
    server.use(
      http.get(mintUrl + '/v1/mint/quote/bolt11/badquote', () => {
        return HttpResponse.json({});
      }),
      http.post(mintUrl + '/v1/mint/bolt11', () => {
        return HttpResponse.json({});
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const mintQuote: MintQuoteBolt11Response = {
      quote: 'bad-response-quote',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };
    await expect(wallet.mintProofsBolt11(1, mintQuote)).rejects.toThrow(
      'Invalid response from mint',
    );
    await expect(wallet.mintProofsBolt11(1, 'badquote')).rejects.toThrow(
      'Invalid response from mint',
    );
  });

  test('prepareMint deterministic counters reserve once and avoid duplicate outputs', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () => {
        return HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 0 }],
        });
      }),
    );

    const keysetId = '00bd033559de27d0';
    const seed = hexToBytes(
      'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
    );
    const wallet = new Wallet(mint, { unit, bip39seed: seed, logger });
    await wallet.loadMint();

    const mintQuote: MintQuoteBolt11Response = {
      quote: 'quote123',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
    };

    const preview = await wallet.prepareMint('bolt11', 3, mintQuote, undefined, {
      type: 'deterministic',
      counter: 0,
    });

    expect(preview.outputData.length).toBeGreaterThan(0);
    const secrets = preview.outputData.map((p) => bytesToHex(p.secret));
    expect(new Set(secrets).size).toBe(secrets.length);
    expect(await wallet.counters.peekNext(keysetId)).toBe(preview.outputData.length);
  });
});

describe('a refused mint quote signature (20008)', () => {
  const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
  const pubkey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const refusal = () =>
    HttpResponse.json({ code: 20008, detail: 'invalid signature' }, { status: 400 });

  function spyLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  function makeLockedQuote(): MintQuoteBolt11Response {
    return {
      quote: 'locked-quote',
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.PAID,
      amount_paid: Amount.from(1),
      amount_issued: Amount.from(0),
      updated_at: null,
      expiry: null,
      pubkey,
    };
  }

  test('completeMint sends once, rethrows the mint error and logs the likely cause', async () => {
    let calls = 0;
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11', () => {
        calls += 1;
        return refusal();
      }),
    );
    const logger = spyLogger();
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    const preview = await wallet.prepareMint('bolt11', 1, makeLockedQuote(), { privkey });
    expect(Object.keys(preview)).not.toContain('legacySignature');
    await expect(wallet.completeMint(preview)).rejects.toMatchObject({ code: 20008 });
    expect(calls).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Nutshell 0.20.3 or CDK 0.18.0'),
    );
  });

  test('completeBatchMint does the same', async () => {
    let calls = 0;
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11/batch', () => {
        calls += 1;
        return refusal();
      }),
    );
    const logger = spyLogger();
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    const preview = await wallet.prepareBatchMint(
      'bolt11',
      [{ amount: 1, quote: makeLockedQuote() }],
      { privkey },
    );
    expect(Object.keys(preview)).not.toContain('legacySignatures');
    await expect(wallet.completeBatchMint(preview)).rejects.toMatchObject({ code: 20008 });
    expect(calls).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('20008'));
  });

  test('a look-alike MintOperationError from a custom transport gets the hint too', async () => {
    server.use(http.post(mintUrl + '/v1/mint/bolt11', refusal));
    // Transport that surfaces protocol errors as its own class (same name and shape, different
    // constructor identity), as a consumer with a custom request layer might.
    class LookAlikeError extends Error {
      code: number;
      constructor(code: number, detail: string) {
        super(detail);
        this.name = 'MintOperationError';
        this.code = code;
      }
    }
    const customRequest: RequestFn = async (args) => {
      try {
        return await request(args);
      } catch (e) {
        if (e instanceof MintOperationError) throw new LookAlikeError(e.code, e.message);
        throw e;
      }
    };
    const logger = spyLogger();
    const wallet = new Wallet(new Mint(mintUrl, { customRequest }), { unit, logger });
    await wallet.loadMint();

    await expect(wallet.mintProofsBolt11(1, makeLockedQuote(), { privkey })).rejects.toBeInstanceOf(
      LookAlikeError,
    );
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('20008'));
  });

  test('another protocol error gets no hint', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11', () =>
        HttpResponse.json({ code: 20001, detail: 'quote not paid' }, { status: 400 }),
      ),
    );
    const logger = spyLogger();
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    await expect(wallet.mintProofsBolt11(1, makeLockedQuote(), { privkey })).rejects.toThrow(
      /quote not paid/,
    );
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('20008'));
  });
});

describe('NUT-29 max_batch_size enforcement', () => {
  function makeBatchHandler() {
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11/batch', async ({ request }) => {
        const body = (await request.json()) as { outputs: Array<{ amount: unknown }> };
        return HttpResponse.json({
          signatures: body.outputs.map((o) => ({
            id: '00bd033559de27d0',
            amount: o.amount,
            C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
          })),
        });
      }),
    );
  }

  function overrideMintInfo(nut29?: Record<string, unknown>) {
    const nuts = { ...mintInfoResp.nuts, ...(nut29 !== undefined ? { 29: nut29 } : {}) };
    server.use(
      http.get(mintUrl + '/v1/info', () => {
        return HttpResponse.json({ ...mintInfoResp, nuts });
      }),
    );
  }

  function makeQuotes(
    n: number,
  ): Array<{ amount: number; quote: { quote: string; unit: string } }> {
    return Array.from({ length: n }, (_, i) => ({
      amount: 1,
      quote: {
        quote: `quote-${i}`,
        unit,
        amount_paid: Amount.from(0),
        amount_issued: Amount.from(0),
      },
    }));
  }

  test('throws when entries.length exceeds max_batch_size', async () => {
    overrideMintInfo({ max_batch_size: 2 });
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await expect(wallet.prepareBatchMint('bolt11', makeQuotes(3))).rejects.toThrow(
      /batch size 3.*limit of 2/,
    );
  });

  test('does not throw when entries.length equals max_batch_size', async () => {
    overrideMintInfo({ max_batch_size: 3 });
    makeBatchHandler();
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    const preview = await wallet.prepareBatchMint('bolt11', makeQuotes(3));
    expect(preview.quotes).toHaveLength(3);
  });

  test('does not throw when entries.length is below max_batch_size', async () => {
    overrideMintInfo({ max_batch_size: 5 });
    makeBatchHandler();
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    const preview = await wallet.prepareBatchMint('bolt11', makeQuotes(2));
    expect(preview.quotes).toHaveLength(2);
  });

  test('does not throw when mint does not advertise NUT-29 info', async () => {
    // Default mint info has no nuts['29'] key
    makeBatchHandler();
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    const preview = await wallet.prepareBatchMint('bolt11', makeQuotes(10));
    expect(preview.quotes).toHaveLength(10);
  });

  function mockLogger() {
    return {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
  }

  test('refuses a method that is not in the advertised NUT-29 methods', async () => {
    overrideMintInfo({ methods: ['bolt12'] });
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await expect(wallet.prepareBatchMint('bolt11', makeQuotes(1))).rejects.toThrow(
      'prepareBatchMint: mint does not advertise NUT-29 for bolt11; use prepareMint per quote',
    );
  });

  test('does not warn when method IS in advertised NUT-29 methods', async () => {
    overrideMintInfo({ methods: ['bolt11', 'bolt12'] });
    const spyLogger = mockLogger();
    const wallet = new Wallet(mintUrl, { unit, logger: spyLogger });
    await wallet.loadMint();

    await wallet.prepareBatchMint('bolt11', makeQuotes(1));
    expect(spyLogger.warn).not.toHaveBeenCalled();
  });

  test('does not warn when nuts["29"].methods is absent', async () => {
    overrideMintInfo({ max_batch_size: 10 });
    const spyLogger = mockLogger();
    const wallet = new Wallet(mintUrl, { unit, logger: spyLogger });
    await wallet.loadMint();

    await wallet.prepareBatchMint('bolt11', makeQuotes(2));
    expect(spyLogger.warn).not.toHaveBeenCalled();
  });

  test('throws when entries exceed ABSOLUTE_MAX_BATCH_SIZE and the mint advertises no limit', async () => {
    overrideMintInfo({ methods: ['bolt11'] });
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await expect(wallet.prepareBatchMint('bolt11', makeQuotes(101))).rejects.toThrow(
      /batch size 101.*100/,
    );
  });

  test('throws when entries exceed ABSOLUTE_MAX_BATCH_SIZE even with higher mint limit', async () => {
    // Mint advertises 500, but normalizeNut29 clamps to 100.
    // Belt-and-suspenders: even if clamping were skipped, the wallet enforces the cap.
    overrideMintInfo({ max_batch_size: 500 });
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await expect(wallet.prepareBatchMint('bolt11', makeQuotes(101))).rejects.toThrow(
      /batch size 101.*limit of 100/,
    );
  });

  test.each([
    ['checkMintQuoteBatch', (w: Wallet, ids: string[]) => w.checkMintQuoteBatch('bolt11', ids)],
    ['checkMintQuoteBatchBolt11', (w: Wallet, ids: string[]) => w.checkMintQuoteBatchBolt11(ids)],
    ['checkMintQuoteBatchBolt12', (w: Wallet, ids: string[]) => w.checkMintQuoteBatchBolt12(ids)],
  ])('%s refuses more quotes than max_batch_size without a request', async (op, check) => {
    overrideMintInfo({ methods: ['bolt11', 'bolt12'], max_batch_size: 2 });
    let posted = 0;
    server.use(
      http.post(mintUrl + '/v1/mint/quote/:method/check', () => {
        posted++;
        return HttpResponse.json([]);
      }),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await expect(check(wallet, ['a', 'b', 'c'])).rejects.toThrow(
      `${op}: batch size 3 exceeds mint's advertised limit of 2`,
    );
    expect(posted).toBe(0);
  });
});

// The shared fixture advertises NUT-29 for bolt11 and bolt12; custom methods add themselves
const withNut29 = (info: typeof mintInfoResp, methods: string[]) => ({
  ...info,
  nuts: { ...info.nuts, 29: { methods, max_batch_size: 100 } },
});

describe('generic mint/melt methods', () => {
  describe('wallet.createMintQuote / checkMintQuote', () => {
    test('createMintQuote with custom method hits /v1/mint/quote/{method}', async () => {
      server.use(
        http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithBacs)),
        http.post(mintUrl + '/v1/mint/quote/bacs', () =>
          HttpResponse.json({
            quote: 'bacs-quote-1',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            request: 'CASHU-REF-ABC',
            unit,
            amount: 5000,
            reference: 'REF-123',
            state: MintQuoteState.UNPAID,
            expiry: null,
          }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      type BacsMintQuoteRes = MintQuoteBaseResponse & {
        amount: Amount;
        reference: string;
        state: MintQuoteState;
      };

      const quote = await wallet.createMintQuote<BacsMintQuoteRes>(
        'bacs',
        {
          amount: 5000n,
          sort_code: '12-34-56',
        },
        {
          normalize: (raw) => ({
            ...(raw as BacsMintQuoteRes),
            amount: Amount.from(raw.amount as AmountLike),
          }),
        },
      );

      expect(quote.quote).toBe('bacs-quote-1');
      expect(quote.request).toBe('CASHU-REF-ABC');
      expect(quote.reference).toBe('REF-123');
      expect(quote.amount).toBeInstanceOf(Amount);
      expect(quote.amount.toBigInt()).toBe(5000n);
    });

    test('createMintQuote forces wallet unit over payload unit', async () => {
      server.use(
        http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithBacs)),
        http.post(mintUrl + '/v1/mint/quote/bacs', async ({ request }) => {
          const body = (await request.json()) as { unit: string };
          return HttpResponse.json({
            quote: 'bacs-quote-unit',
            request: 'CASHU-REF-UNIT',
            unit: body.unit,
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
          });
        }),
      );
      const wallet = new Wallet(mintUrl, { unit: 'sat' });
      await wallet.loadMint();

      const quote = await wallet.createMintQuote('bacs', {
        amount: 5000n,
        unit: 'usd',
      });

      expect(quote.unit).toBe('sat');
    });

    test('createMintQuote rejects a locked quote the mint echoes with the wrong pubkey', async () => {
      const lockPubkey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
      server.use(
        http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithBacs)),
        http.post(mintUrl + '/v1/mint/quote/bacs', () =>
          HttpResponse.json({
            quote: 'bacs-locked',
            request: 'CASHU-REF',
            unit: 'sat',
            pubkey: '02dcba', // not the requested key
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
          }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit: 'sat' });
      await wallet.loadMint();

      await expect(
        wallet.createMintQuote('bacs', { amount: 5000n, pubkey: lockPubkey }),
      ).rejects.toThrow('Mint quote is not locked to the requested pubkey');
    });

    test('createMintQuote accepts a locked quote the mint echoes correctly', async () => {
      const lockPubkey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
      server.use(
        http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithBacs)),
        http.post(mintUrl + '/v1/mint/quote/bacs', () =>
          HttpResponse.json({
            quote: 'bacs-locked-ok',
            request: 'CASHU-REF',
            unit: 'sat',
            pubkey: lockPubkey,
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
          }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit: 'sat' });
      await wallet.loadMint();

      const quote = await wallet.createMintQuote('bacs', { amount: 5000n, pubkey: lockPubkey });
      expect(quote.pubkey).toBe(lockPubkey);
      expect(quote.quote).toBe('bacs-locked-ok');
    });

    test('createMintQuote rejects a malformed lock pubkey (x-only) before requesting', async () => {
      server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithBacs)));
      const wallet = new Wallet(mintUrl, { unit: 'sat' });
      await wallet.loadMint();

      // 64-char x-only key: v5 requires 33-byte compressed, so normalization rejects it up front.
      const xOnly = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
      await expect(
        wallet.createMintQuote('bacs', { amount: 5000n, pubkey: xOnly }),
      ).rejects.toThrow('Invalid pubkey');
    });

    test('createMintQuote for bolt11 delegates correctly', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
          HttpResponse.json({
            quote: 'bolt11-quote-1',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
            request: 'lnbc10u1pfake', // HRP encodes the quoted 1,000 sat
            unit: 'sat',
            amount: 1000,
            state: MintQuoteState.UNPAID,
            expiry: 3600,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.createMintQuoteBolt11(
        1000,
        '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      );

      expect(quote.quote).toBe('bolt11-quote-1');
      expect(quote.amount).toBeInstanceOf(Amount);
      expect(quote.amount.toBigInt()).toBe(1000n);
    });

    test('rejects a mint quote whose invoice encodes a different sat amount', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
          HttpResponse.json({
            quote: 'bolt11-amount-mismatch',
            pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            request: invoice, // 2,000 sat fixture invoice
            unit: 'sat',
            amount: 1,
            state: MintQuoteState.UNPAID,
            expiry: 3600,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      await expect(
        wallet.createMintQuoteBolt11(
          1,
          '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        ),
      ).rejects.toThrow(/invoice amount/i);
    });

    test('rejects a mint quote whose amount differs from the request', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
          HttpResponse.json({
            quote: 'bolt11-echo-mismatch',
            pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            request: invoice, // internally consistent: 2,000 sat invoice and amount
            unit: 'sat',
            amount: 2000,
            state: MintQuoteState.UNPAID,
            expiry: 3600,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      await expect(
        wallet.createMintQuoteBolt11(
          1,
          '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        ),
      ).rejects.toThrow(/amount/i);
    });

    test('accepts a mint quote whose invoice matches the requested sat amount', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
          HttpResponse.json({
            quote: 'bolt11-amount-match',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
            request: invoice, // 2,000 sat fixture invoice
            unit: 'sat',
            amount: 2000,
            state: MintQuoteState.UNPAID,
            expiry: 3600,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.createMintQuoteBolt11(
        2000,
        '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      );
      expect(quote.quote).toBe('bolt11-amount-match');
    });

    test('checkMintQuoteBolt11 rejects when the invoice does not match the quote amount', async () => {
      server.use(
        http.get(mintUrl + '/v1/mint/quote/bolt11/bolt11-check-mismatch', () =>
          HttpResponse.json({
            quote: 'bolt11-check-mismatch',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            request: invoice, // 2,000 sat fixture invoice
            unit: 'sat',
            amount: 1,
            state: MintQuoteState.UNPAID,
            expiry: 3600,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      await expect(wallet.checkMintQuoteBolt11('bolt11-check-mismatch')).rejects.toThrow(
        /invoice amount/i,
      );
    });

    test('checkMintQuoteBatchBolt11 rejects a quote whose invoice does not match its amount', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/quote/bolt11/check', () =>
          HttpResponse.json([
            {
              quote: 'bolt11-batch-ok',
              amount_paid: Amount.from(0),
              amount_issued: Amount.from(0),
              request: invoice, // 2,000 sat fixture invoice
              unit: 'sat',
              amount: 2000,
              state: MintQuoteState.UNPAID,
              expiry: 3600,
            },
            {
              quote: 'bolt11-batch-bad',
              amount_paid: Amount.from(0),
              amount_issued: Amount.from(0),
              request: invoice, // 2,000 sat fixture invoice
              unit: 'sat',
              amount: 1,
              state: MintQuoteState.UNPAID,
              expiry: 3600,
            },
          ]),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      await expect(
        wallet.checkMintQuoteBatchBolt11(['bolt11-batch-ok', 'bolt11-batch-bad']),
      ).rejects.toThrow(/invoice amount/i);
    });

    test('checkMintQuoteBolt11 does not merge caller fields over mint response', async () => {
      server.use(
        http.get(mintUrl + '/v1/mint/quote/bolt11/bolt11-quote-merge', () =>
          HttpResponse.json({
            quote: 'bolt11-quote-merge',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            request: 'lnbc10u1premote', // HRP encodes the quoted 1,000 sat
            unit: 'sat',
            amount: 1000,
            state: MintQuoteState.PAID,
            expiry: 3600,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.checkMintQuoteBolt11({
        quote: 'bolt11-quote-merge',
        request: 'lnbc-local',
        unit: 'usd',
        method: 'bolt11',
        amount: Amount.from(1),
        state: MintQuoteState.UNPAID,
        amount_paid: Amount.from(0),
        amount_issued: Amount.from(0),
        updated_at: null,
        expiry: null,
      });

      expect(quote.request).toBe('lnbc10u1premote');
      expect(quote.unit).toBe('sat');
    });

    test('checkMintQuote with custom method hits /v1/mint/quote/{method}/{id}', async () => {
      server.use(
        http.get(mintUrl + '/v1/mint/quote/bacs/bacs-quote-1', () =>
          HttpResponse.json({
            quote: 'bacs-quote-1',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            request: 'CASHU-REF-ABC',
            unit: 'gbp',
            amount: 5000,
            reference: 'REF-123',
            state: MintQuoteState.PAID,
            expiry: null,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      type BacsMintQuoteRes = MintQuoteBaseResponse & {
        amount: Amount;
        reference: string;
        state: MintQuoteState;
      };

      const quote = await wallet.checkMintQuote<BacsMintQuoteRes>('bacs', 'bacs-quote-1', {
        normalize: (raw) => ({
          ...(raw as BacsMintQuoteRes),
          amount: Amount.from(raw.amount as AmountLike),
        }),
      });

      expect(quote.quote).toBe('bacs-quote-1');
      expect(quote.state).toBe(MintQuoteState.PAID);
      expect(quote.amount).toBeInstanceOf(Amount);
    });

    test('checkMintQuote accepts quote object', async () => {
      server.use(
        http.get(mintUrl + '/v1/mint/quote/bacs/bacs-quote-2', () =>
          HttpResponse.json({
            quote: 'bacs-quote-2',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            request: 'REF',
            unit: 'gbp',
            state: MintQuoteState.UNPAID,
            expiry: null,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.checkMintQuote('bacs', { quote: 'bacs-quote-2' });
      expect(quote.quote).toBe('bacs-quote-2');
    });

    test('batch checks fail fast when the mint does not advertise NUT-29', async () => {
      const posted = vi.fn();
      server.use(
        http.get(mintUrl + '/v1/info', () =>
          HttpResponse.json({ ...mintInfoResp, nuts: { ...mintInfoResp.nuts, 29: undefined } }),
        ),
        http.post(mintUrl + '/v1/mint/quote/bolt11/check', () => {
          posted();
          return HttpResponse.json([]);
        }),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      await expect(wallet.checkMintQuoteBatchBolt11(['a'])).rejects.toThrow(
        'checkMintQuoteBatchBolt11: mint does not advertise NUT-29 for bolt11; use checkMintQuoteBolt11 per quote',
      );
      await expect(wallet.checkMintQuoteBatch('bolt11', ['a'])).rejects.toThrow('NUT-29');
      expect(posted).not.toHaveBeenCalled();
    });

    test('prepareBatchMint fails fast when the mint does not advertise NUT-29', async () => {
      const posted = vi.fn();
      server.use(
        http.get(mintUrl + '/v1/info', () =>
          HttpResponse.json({ ...mintInfoResp, nuts: { ...mintInfoResp.nuts, 29: undefined } }),
        ),
        http.post(mintUrl + '/v1/mint/quote/bolt11/check', () => {
          posted();
          return HttpResponse.json([]);
        }),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      await expect(
        wallet.prepareBatchMint('bolt11', [{ amount: 1, quote: { quote: 'q' } }]),
      ).rejects.toThrow(
        'prepareBatchMint: mint does not advertise NUT-29 for bolt11; use prepareMint per quote',
      );
      expect(posted).not.toHaveBeenCalled();
    });

    test('batch checks fail fast for a method the NUT-29 methods list omits', async () => {
      server.use(
        http.get(mintUrl + '/v1/info', () =>
          HttpResponse.json({
            ...mintInfoResp,
            nuts: { ...mintInfoResp.nuts, 29: { methods: ['bolt11'] } },
          }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      await expect(wallet.checkMintQuoteBatchBolt12(['a'])).rejects.toThrow(
        'checkMintQuoteBatchBolt12: mint does not advertise NUT-29 for bolt12; use checkMintQuoteBolt12 per quote',
      );
    });

    test('checkMintQuoteBatchBolt11 posts quote ids and normalizes responses', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/quote/bolt11/check', async ({ request }) => {
          const body = (await request.json()) as { quotes: string[] };
          expect(body).toEqual({ quotes: ['bolt11-batch-1', 'bolt11-batch-2'] });
          return HttpResponse.json([
            {
              quote: 'bolt11-batch-1',
              amount_paid: Amount.from(0),
              amount_issued: Amount.from(0),
              request: 'lnbc10u1pfake', // HRP encodes the quoted 1,000 sat
              unit: 'sat',
              amount: 1000,
              state: MintQuoteState.PAID,
              expiry: 3600,
            },
            {
              quote: 'bolt11-batch-2',
              amount_paid: Amount.from(0),
              amount_issued: Amount.from(0),
              request: 'lnbc20u1pfake', // HRP encodes the quoted 2,000 sat
              unit: 'sat',
              amount: 2000,
              state: MintQuoteState.UNPAID,
              expiry: 7200,
            },
          ]);
        }),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quotes = await wallet.checkMintQuoteBatchBolt11([
        'bolt11-batch-1',
        {
          quote: 'bolt11-batch-2',
          request: 'local-request',
          unit: 'sat',
          method: 'bolt11',
          amount: Amount.from(1),
          state: MintQuoteState.UNPAID,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          updated_at: null,
          expiry: null,
        },
      ]);

      expect(quotes.map((quote) => quote.quote)).toEqual(['bolt11-batch-1', 'bolt11-batch-2']);
      expect(quotes[0].amount).toBeInstanceOf(Amount);
      expect(quotes[0].amount.toBigInt()).toBe(1000n);
      expect(quotes[1].amount.toBigInt()).toBe(2000n);
    });

    test('checkMintQuoteBatchBolt12 posts quote ids and normalizes responses', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/quote/bolt12/check', async ({ request }) => {
          const body = (await request.json()) as { quotes: string[] };
          expect(body).toEqual({ quotes: ['bolt12-batch-1', 'bolt12-batch-2'] });
          return HttpResponse.json([
            {
              quote: 'bolt12-batch-1',
              request: 'lno...',
              unit: 'sat',
              amount: null,
              amount_paid: 42,
              amount_issued: 0,
              state: MintQuoteState.PAID,
              expiry: 3600,
              pubkey: '02a1',
            },
            {
              quote: 'bolt12-batch-2',
              request: 'lno...',
              unit: 'sat',
              amount: null,
              amount_paid: 7,
              amount_issued: 7,
              state: MintQuoteState.ISSUED,
              expiry: 3600,
              pubkey: '02a1',
            },
          ]);
        }),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      // Mix a quote object and a bare id to cover both id-extraction branches
      const quotes = await wallet.checkMintQuoteBatchBolt12([
        {
          quote: 'bolt12-batch-1',
          request: 'lno...',
          unit: 'sat',
          method: 'bolt12',
          amount: null,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          updated_at: null,
          expiry: null,
          pubkey: '02a1',
        },
        'bolt12-batch-2',
      ]);

      expect(quotes.map((quote) => quote.quote)).toEqual(['bolt12-batch-1', 'bolt12-batch-2']);
      expect(quotes[0].amount).toBeNull();
      expect(quotes[0].amount_paid.toBigInt()).toBe(42n);
      expect(quotes[0].amount_issued.toBigInt()).toBe(0n);
      expect(quotes[1].amount_issued.toBigInt()).toBe(7n);
    });

    test('checkMintQuoteBatch with custom method hits /v1/mint/quote/{method}/check', async () => {
      server.use(
        http.get(mintUrl + '/v1/info', () =>
          HttpResponse.json(withNut29(mintInfoRespWithBacs, ['bacs'])),
        ),
        http.post(mintUrl + '/v1/mint/quote/bacs/check', async ({ request }) => {
          const body = (await request.json()) as { quotes: string[] };
          expect(body).toEqual({ quotes: ['bacs-batch-1', 'bacs-batch-2'] });
          return HttpResponse.json([
            {
              quote: 'bacs-batch-1',
              amount_paid: Amount.from(0),
              amount_issued: Amount.from(0),
              request: 'CASHU-REF-1',
              unit: 'gbp',
              amount: 5000,
              reference: 'REF-1',
              state: MintQuoteState.PAID,
              expiry: null,
            },
            {
              quote: 'bacs-batch-2',
              amount_paid: Amount.from(0),
              amount_issued: Amount.from(0),
              request: 'CASHU-REF-2',
              unit: 'gbp',
              amount: 2500,
              reference: 'REF-2',
              state: MintQuoteState.UNPAID,
              expiry: null,
            },
          ]);
        }),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      type BacsMintQuoteRes = MintQuoteBaseResponse & {
        amount: Amount;
        reference: string;
        state: MintQuoteState;
      };

      const quotes = await wallet.checkMintQuoteBatch<BacsMintQuoteRes>(
        'bacs',
        ['bacs-batch-1', { quote: 'bacs-batch-2' }],
        {
          normalize: (raw) => ({
            ...(raw as BacsMintQuoteRes),
            amount: Amount.from(raw.amount as AmountLike),
          }),
        },
      );

      expect(quotes[0].reference).toBe('REF-1');
      expect(quotes[0].amount.toBigInt()).toBe(5000n);
      expect(quotes[1].reference).toBe('REF-2');
      expect(quotes[1].amount.toBigInt()).toBe(2500n);
    });

    test('createMintQuoteOnchain returns normalized onchain quote', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/quote/onchain', async ({ request }) => {
          const body = (await request.json()) as { unit: string; pubkey: string };
          expect(body).toEqual({
            unit: 'sat',
            pubkey: '02f01fd65b16d80f7eff6ef2e0b3c5a8028b745796bbdc06cb503022262b2ebb51',
          });
          return HttpResponse.json({
            quote: 'onchain-mint-1',
            request: 'bc1qdeposit',
            unit: body.unit,
            pubkey: body.pubkey,
            state: MintQuoteState.UNPAID,
            expiry: null,
            amount_paid: 5,
            amount_issued: 3,
          });
        }),
      );
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const quote = await wallet.createMintQuoteOnchain(
        '02f01fd65b16d80f7eff6ef2e0b3c5a8028b745796bbdc06cb503022262b2ebb51',
      );

      expect(quote.quote).toBe('onchain-mint-1');
      expect(quote.amount_paid).toEqual(Amount.from(5));
      expect(quote.amount_issued).toEqual(Amount.from(3));
    });

    test('createMintQuoteOnchain throws when mint does not advertise onchain support', async () => {
      // Default fixture supports onchain for sat; this wallet uses usd which is bolt11-only.
      const wallet = new Wallet(mint, { unit: 'usd' });
      await wallet.loadMint();

      await expect(
        wallet.createMintQuoteOnchain(
          '02f01fd65b16d80f7eff6ef2e0b3c5a8028b745796bbdc06cb503022262b2ebb51',
        ),
      ).rejects.toThrow("Mint does not support onchain mint for unit 'usd'");
    });

    test('createMeltQuoteOnchain throws when mint does not advertise onchain support', async () => {
      const wallet = new Wallet(mint, { unit: 'usd' });
      await wallet.loadMint();

      await expect(wallet.createMeltQuoteOnchain('bc1qrecipient', 10)).rejects.toThrow(
        "Mint does not support onchain melt for unit 'usd'",
      );
    });

    test('createMintQuoteBolt12 throws when mint does not advertise bolt12 mint for the unit', async () => {
      // Default fixture supports bolt12 for sat only; usd is bolt11-only.
      const wallet = new Wallet(mint, { unit: 'usd' });
      await wallet.loadMint();

      await expect(wallet.createMintQuoteBolt12('02abcd', { amount: 10 })).rejects.toThrow(
        "Mint does not support bolt12 mint for unit 'usd'",
      );
    });

    test('createMeltQuoteBolt12 throws when mint does not advertise bolt12 melt for the unit', async () => {
      const wallet = new Wallet(mint, { unit: 'usd' });
      await wallet.loadMint();

      await expect(wallet.createMeltQuoteBolt12('lno1offer...')).rejects.toThrow(
        "Mint does not support bolt12 melt for unit 'usd'",
      );
    });

    test('createMintQuoteBolt11 throws when mint disables NUT-04', async () => {
      server.use(
        http.get(mintUrl + '/v1/info', () =>
          HttpResponse.json({
            ...mintInfoResp,
            nuts: { ...mintInfoResp.nuts, 4: { methods: [], disabled: true } },
          }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit: 'sat' });
      await wallet.loadMint();

      await expect(
        wallet.createMintQuoteBolt11(
          10,
          '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        ),
      ).rejects.toThrow("Mint does not support bolt11 mint for unit 'sat'");
    });

    test('checkMintQuoteOnchain returns normalized onchain quote', async () => {
      server.use(
        http.get(mintUrl + '/v1/mint/quote/onchain/onchain-mint-check', () =>
          HttpResponse.json({
            quote: 'onchain-mint-check',
            request: 'bc1qdeposit',
            unit: 'sat',
            pubkey: '02f01fd65b16d80f7eff6ef2e0b3c5a8028b745796bbdc06cb503022262b2ebb51',
            state: MintQuoteState.PAID,
            expiry: null,
            amount_paid: 5,
            amount_issued: 4,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const quote = await wallet.checkMintQuoteOnchain('onchain-mint-check');

      expect(quote.quote).toBe('onchain-mint-check');
      expect(quote.amount_paid).toEqual(Amount.from(5));
      expect(quote.amount_issued).toEqual(Amount.from(4));
    });

    test('checkMeltQuoteOnchain returns normalized onchain melt quote', async () => {
      server.use(
        http.get(mintUrl + '/v1/melt/quote/onchain/onchain-melt-check', () =>
          HttpResponse.json({
            quote: 'onchain-melt-check',
            request: 'bc1qrecipient',
            amount: 10,
            unit: 'sat',
            fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
            selected_fee_index: 0,
            state: MeltQuoteState.PAID,
            expiry: 3600,
            outpoint: 'txid:0',
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const quote = await wallet.checkMeltQuoteOnchain('onchain-melt-check');

      expect(quote.quote).toBe('onchain-melt-check');
      expect(quote.amount).toEqual(Amount.from(10));
      expect(quote.fee_options[0].fee_reserve).toEqual(Amount.from(2));
      expect(quote.selected_fee_index).toBe(0);
    });
  });

  describe('wallet.mintProofs', () => {
    test('mintProofs with custom method hits /v1/mint/{method}', async () => {
      server.use(
        http.post(mintUrl + '/v1/mint/bacs', () => {
          return HttpResponse.json({
            signatures: [
              {
                id: '00bd033559de27d0',
                amount: 1,
                C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
              },
            ],
          });
        }),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const customQuote = {
        quote: 'custom-mint-quote',
        unit: 'sat',
        amount_paid: Amount.from(0),
        amount_issued: Amount.from(0),
      };
      const proofs = await wallet.mintProofs('bacs', 1, customQuote);

      expect(proofs).toHaveLength(1);
      expect(proofs[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    });

    test('mintProofs rejects quote objects in the wrong wallet unit', async () => {
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      await expect(
        wallet.mintProofs('bacs', 1, {
          quote: 'wrong-unit-mint-quote',
          request: 'req',
          unit: 'usd',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        }),
      ).rejects.toThrow("Quote unit 'usd' does not match wallet unit 'sat'");
    });

    test('prepareMint rejects bolt12 amounts above paid minus issued amount', async () => {
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const quote: MintQuoteBolt12Response = {
        quote: 'bolt12-partial',
        request: 'lno1...',
        unit: 'sat',
        method: 'bolt12',
        amount: Amount.from(5),
        pubkey: '02f01fd65b16d80f7eff6ef2e0b3c5a8028b745796bbdc06cb503022262b2ebb51',
        updated_at: null,
        expiry: null,
        amount_paid: Amount.from(5),
        amount_issued: Amount.from(3),
      };

      await expect(
        wallet.prepareMint('bolt12', 3, quote, {
          privkey: '01'.repeat(32),
        }),
      ).rejects.toThrow('Mint quote has only 2 available to mint; requested 3');
    });

    test('prepareMint rejects amounts above paid minus issued for custom methods', async () => {
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      await expect(
        wallet.prepareMint('bacs', 3, {
          quote: 'bacs-partial',
          request: 'CASHU-REF',
          unit: 'sat',
          amount_paid: Amount.from(5),
          amount_issued: Amount.from(3),
        }),
      ).rejects.toThrow('Mint quote has only 2 available to mint; requested 3');
    });

    test('prepareMint defers to the mint when the quote reports no payment activity', async () => {
      // create -> pay externally -> mint with the original quote object is the
      // canonical bolt11 flow; a 0/0 accounting snapshot may simply predate the
      // payment and must not fail fast.
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const preview = await wallet.prepareMint('bolt11', 3, {
        quote: 'stale-unpaid',
        request: 'lnbc1...',
        unit: 'sat',
        amount_paid: Amount.from(0),
        amount_issued: Amount.from(0),
      });

      expect(preview.quote.quote).toBe('stale-unpaid');
    });

    test('prepareMint keeps string-only quote support without available amount fields', async () => {
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const preview = await wallet.prepareMint(
        'bolt12',
        3,
        {
          quote: 'stored-bolt12',
          unit: 'sat',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        },
        {
          privkey: '01'.repeat(32),
        },
      );

      expect(preview.method).toBe('bolt12');
      expect(preview.quote.quote).toBe('stored-bolt12');
    });

    test('mintProofsOnchain rejects amounts above paid minus issued amount', async () => {
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const quote: MintQuoteOnchainResponse = {
        quote: 'onchain-partial',
        request: 'bc1qdeposit',
        unit: 'sat',
        method: 'onchain',
        pubkey: '02f01fd65b16d80f7eff6ef2e0b3c5a8028b745796bbdc06cb503022262b2ebb51',
        updated_at: null,
        expiry: null,
        amount_paid: Amount.from(5),
        amount_issued: Amount.from(3),
      };

      await expect(
        wallet.mintProofsOnchain(3, quote, { privkey: '01'.repeat(32) }),
      ).rejects.toThrow('Mint quote has only 2 available to mint; requested 3');
    });

    test('mintProofsOnchain signs and mints onchain proofs', async () => {
      const privkey = 'd56ce4e446a85bbdaa547b4ec2b073d40ff802831352b8272b7dd7a4de5a7cac';
      const pubkey = '026f596046564942b7e879ec9c2b2be5bd5072679237eb4e5033eb4b924535d756';
      server.use(
        http.post(mintUrl + '/v1/mint/onchain', async ({ request }) => {
          const body = (await request.json()) as {
            quote: string;
            outputs: Array<{ amount: number }>;
            signature?: string;
          };
          expect(body.quote).toBe('onchain-mint-paid');
          expect(body.outputs).toHaveLength(1);
          expect(body.outputs[0].amount).toBe(1);
          expect(body.signature).toEqual(expect.any(String));
          return HttpResponse.json({
            signatures: [
              {
                id: '00bd033559de27d0',
                amount: 1,
                C_: '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625',
              },
            ],
          });
        }),
      );
      const seed = hexToBytes(
        'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
      );
      const wallet = new Wallet(mint, { unit: 'sat', bip39seed: seed });
      await wallet.loadMint();

      const quote: MintQuoteOnchainResponse = {
        quote: 'onchain-mint-paid',
        request: 'bc1qdeposit',
        unit: 'sat',
        method: 'onchain',
        pubkey,
        updated_at: null,
        expiry: null,
        amount_paid: Amount.from(1),
        amount_issued: Amount.from(0),
      };

      const onCountersReserved = vi.fn();
      const proofs = await wallet.mintProofsOnchain(1, quote, { privkey, onCountersReserved });

      expect(proofs).toHaveLength(1);
      expect(proofs[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
      expect(onCountersReserved).toHaveBeenCalledWith(
        expect.objectContaining({ start: 0, count: 1, next: 1 }),
      );
    });
  });

  describe('wallet.createMeltQuote / checkMeltQuote', () => {
    test('createMeltQuote with custom method hits /v1/melt/quote/{method}', async () => {
      server.use(
        http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithBacs)),
        http.post(mintUrl + '/v1/melt/quote/bacs', () =>
          HttpResponse.json({
            quote: 'bacs-melt-1',
            request: 'GB29NWBK60161331926819',
            amount: 5000,
            unit,
            state: MeltQuoteState.UNPAID,
            expiry: 3600,
            fee_estimate: 50,
            reference: 'BACS-PAY-REF',
          }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      type BacsMeltQuoteRes = MeltQuoteBaseResponse & {
        fee_estimate: Amount;
        reference: string;
      };

      const quote = await wallet.createMeltQuote<BacsMeltQuoteRes>(
        'bacs',
        {
          request: 'GB29NWBK60161331926819',
          amount: 5000n,
        },
        {
          normalize: (raw) => ({
            ...(raw as BacsMeltQuoteRes),
            fee_estimate: Amount.from(raw.fee_estimate as AmountLike),
          }),
        },
      );

      expect(quote.quote).toBe('bacs-melt-1');
      expect(quote.amount).toBeInstanceOf(Amount);
      expect(quote.amount.toBigInt()).toBe(5000n);
      expect(quote.fee_estimate).toBeInstanceOf(Amount);
      expect(quote.fee_estimate.toBigInt()).toBe(50n);
      expect(quote.reference).toBe('BACS-PAY-REF');
    });

    test('createMeltQuote forces wallet unit over payload unit', async () => {
      server.use(
        http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithBacs)),
        http.post(mintUrl + '/v1/melt/quote/bacs', async ({ request }) => {
          const body = (await request.json()) as { unit: string };
          return HttpResponse.json({
            quote: 'bacs-melt-unit',
            request: 'GB29NWBK60161331926819',
            amount: 5000,
            unit: body.unit,
            state: MeltQuoteState.UNPAID,
            expiry: 3600,
          });
        }),
      );
      const wallet = new Wallet(mintUrl, { unit: 'sat' });
      await wallet.loadMint();

      const quote = await wallet.createMeltQuote('bacs', {
        request: 'GB29NWBK60161331926819',
        amount: 5000n,
        unit: 'usd',
      });

      expect(quote.unit).toBe('sat');
    });

    test('checkMeltQuote with custom method hits /v1/melt/quote/{method}/{id}', async () => {
      server.use(
        http.get(mintUrl + '/v1/melt/quote/bacs/bacs-melt-1', () =>
          HttpResponse.json({
            quote: 'bacs-melt-1',
            request: 'GB29NWBK60161331926819',
            amount: 5000,
            unit: 'gbp',
            state: MeltQuoteState.PAID,
            expiry: 3600,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.checkMeltQuote('bacs', 'bacs-melt-1');

      expect(quote.quote).toBe('bacs-melt-1');
      expect(quote.state).toBe(MeltQuoteState.PAID);
      expect(quote.amount).toBeInstanceOf(Amount);
    });

    test('checkMeltQuoteBolt11 keeps the held invoice but no other caller field', async () => {
      server.use(
        http.get(mintUrl + '/v1/melt/quote/bolt11/bolt11-melt-merge', () =>
          HttpResponse.json({
            quote: 'bolt11-melt-merge',
            amount: 5000,
            unit: 'sat',
            state: MeltQuoteState.PAID,
            expiry: 3600,
            fee_reserve: 50,
            request: 'lnbc50u1premote', // HRP encodes the quoted 5,000 sat
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.checkMeltQuoteBolt11({
        quote: 'bolt11-melt-merge',
        amount: Amount.from(1),
        unit: 'usd',
        method: 'bolt11',
        state: MeltQuoteState.UNPAID,
        expiry: 1,
        fee_reserve: Amount.from(1),
        request: 'lnbc50u1plocal',
        payment_preimage: null,
      });

      expect(quote.request).toBe('lnbc50u1plocal');
      expect(quote.unit).toBe('sat');
    });

    test('checkMeltQuoteBolt11 checks the amount against the held invoice', async () => {
      server.use(
        http.get(mintUrl + '/v1/melt/quote/bolt11/bolt11-melt-held', () =>
          HttpResponse.json({
            quote: 'bolt11-melt-held',
            amount: 6000,
            unit: 'sat',
            state: MeltQuoteState.UNPAID,
            expiry: 3600,
            fee_reserve: 50,
            request: 'lnbc60u1premote', // matches the amount the mint now quotes
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      await expect(
        wallet.checkMeltQuoteBolt11({
          quote: 'bolt11-melt-held',
          amount: Amount.from(5000),
          unit: 'sat',
          method: 'bolt11',
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          fee_reserve: Amount.from(50),
          request: 'lnbc50u1plocal', // HRP encodes 5,000 sat
          payment_preimage: null,
        }),
      ).rejects.toThrow('Melt quote amount exceeds the requested amount');
    });

    test('checkMeltQuote accepts quote object', async () => {
      server.use(
        http.get(mintUrl + '/v1/melt/quote/bacs/bacs-melt-2', () =>
          HttpResponse.json({
            quote: 'bacs-melt-2',
            request: 'GB29NWBK60161331926819',
            amount: 100,
            unit: 'gbp',
            state: MeltQuoteState.UNPAID,
            expiry: 3600,
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.checkMeltQuote('bacs', { quote: 'bacs-melt-2' });
      expect(quote.quote).toBe('bacs-melt-2');
    });

    test('createMeltQuoteOnchain returns a single quote with normalized fee options', async () => {
      server.use(
        http.post(mintUrl + '/v1/melt/quote/onchain', async ({ request }) => {
          const body = (await request.json()) as { request: string; unit: string; amount: number };
          expect(body).toEqual({
            request: 'bc1qrecipient',
            unit: 'sat',
            amount: 10,
          });
          return HttpResponse.json({
            quote: 'onchain-melt-1',
            request: body.request,
            amount: body.amount,
            unit: body.unit,
            fee_options: [
              { fee_index: 0, fee_reserve: 5, estimated_blocks: 1 },
              { fee_index: 1, fee_reserve: 2, estimated_blocks: 6 },
            ],
            selected_fee_index: null,
            state: MeltQuoteState.UNPAID,
            expiry: 3600,
            outpoint: null,
          });
        }),
      );
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const quote = await wallet.createMeltQuoteOnchain('bc1qrecipient', 10);

      expect(quote.quote).toBe('onchain-melt-1');
      expect(quote.amount).toEqual(Amount.from(10));
      expect(quote.fee_options[0].fee_reserve).toEqual(Amount.from(5));
      expect(quote.fee_options[1]).toMatchObject({ fee_index: 1, estimated_blocks: 6 });
    });

    test('createMeltQuoteOnchain accepts response with omitted nullable fields', async () => {
      // CDK and other mints commonly omit nullable fields when they have no value,
      // rather than emitting explicit null. The spec uses `<X | null>` ambiguously,
      // so cashu-ts treats absent as null on the wire (Postel-style).
      server.use(
        http.post(mintUrl + '/v1/melt/quote/onchain', () =>
          HttpResponse.json({
            quote: 'onchain-melt-omitted',
            request: 'bc1qrecipient',
            amount: 10,
            unit: 'sat',
            fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
            state: MeltQuoteState.UNPAID,
            expiry: 3600,
            // selected_fee_index and outpoint omitted entirely
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const quote = await wallet.createMeltQuoteOnchain('bc1qrecipient', 10);
      expect(quote.selected_fee_index).toBeNull();
      expect(quote.outpoint).toBeNull();
    });
  });

  describe('wallet.meltProofs', () => {
    test('meltProofs with custom method hits /v1/melt/{method}', async () => {
      server.use(
        http.post(mintUrl + '/v1/melt/bacs', () => {
          return HttpResponse.json({
            quote: 'bacs-melt-1',
            request: 'GB29NWBK60161331926819',
            amount: 10,
            unit: 'sat',
            state: MeltQuoteState.PAID,
            expiry: 3600,
            change: [
              {
                id: '00bd033559de27d0',
                amount: 1,
                C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
              },
            ],
          });
        }),
      );
      const wallet = new Wallet(mint, { unit, logger });
      await wallet.loadMint();

      const meltQuote: Pick<MeltQuoteBaseResponse, 'amount' | 'quote' | 'state' | 'unit'> = {
        quote: 'bacs-melt-1',
        unit: 'sat',
        amount: Amount.from(10),
        state: MeltQuoteState.UNPAID,
      };
      const proofsToSend: Proof[] = [
        { id: '00bd033559de27d0', amount: Amount.from(8), secret: 'secret1', C: 'C1' },
        { id: '00bd033559de27d0', amount: Amount.from(5), secret: 'secret2', C: 'C2' },
      ];

      const response = await wallet.meltProofs('bacs', meltQuote, proofsToSend);

      expect(response.quote.state).toBe(MeltQuoteState.PAID);
      expect(response.change).toHaveLength(1);
      expect(response.change[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    });

    test('meltProofs rejects quote objects in the wrong wallet unit', async () => {
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      await expect(
        wallet.meltProofs(
          'bacs',
          {
            quote: 'wrong-unit-melt-quote',
            amount: Amount.from(10),
            unit: 'usd',
            state: MeltQuoteState.UNPAID,
          },
          [{ id: '00bd033559de27d0', amount: Amount.from(10), secret: 'secret1', C: 'C1' }],
        ),
      ).rejects.toThrow("Quote unit 'usd' does not match wallet unit 'sat'");
    });

    test('meltProofsOnchain sends selected fee_index with NUT-08 outputs', async () => {
      server.use(
        http.post(mintUrl + '/v1/melt/onchain', async ({ request }) => {
          const body = (await request.json()) as {
            quote: string;
            fee_index: number;
            inputs: Proof[];
            outputs?: unknown;
          };
          expect(body.quote).toBe('onchain-melt-1');
          expect(body.fee_index).toBe(1);
          expect(body.inputs).toHaveLength(2);
          expect(body.outputs).toEqual(expect.any(Array));
          return HttpResponse.json({
            quote: 'onchain-melt-1',
            request: 'bc1qrecipient',
            amount: 10,
            unit: 'sat',
            fee_options: [
              { fee_index: 0, fee_reserve: 5, estimated_blocks: 1 },
              { fee_index: 1, fee_reserve: 2, estimated_blocks: 6 },
            ],
            selected_fee_index: 1,
            state: MeltQuoteState.PAID,
            expiry: 3600,
            outpoint: 'txid:0',
            change: [
              {
                id: '00bd033559de27d0',
                amount: 1,
                C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
              },
            ],
          });
        }),
      );
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();

      const meltQuote: MeltQuoteOnchainResponse = {
        quote: 'onchain-melt-1',
        request: 'bc1qrecipient',
        amount: Amount.from(10),
        unit: 'sat',
        method: 'onchain',
        fee_options: [
          { fee_index: 0, fee_reserve: Amount.from(5), estimated_blocks: 1 },
          { fee_index: 1, fee_reserve: Amount.from(2), estimated_blocks: 6 },
        ],
        selected_fee_index: null,
        state: MeltQuoteState.UNPAID,
        expiry: 3600,
        outpoint: null,
      };
      const proofsToSend: Proof[] = [
        { id: '00bd033559de27d0', amount: Amount.from(8), secret: 'secret1', C: 'C1' },
        { id: '00bd033559de27d0', amount: Amount.from(4), secret: 'secret2', C: 'C2' },
      ];

      const response = await wallet.meltProofsOnchain(meltQuote, proofsToSend, 1);

      expect(response.quote.state).toBe(MeltQuoteState.PAID);
      expect(response.quote.selected_fee_index).toBe(1);
      expect(response.quote.outpoint).toBe('txid:0');
      expect(response.change).toHaveLength(1);
      expect(response.change[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
      // outputData is empty when change came back immediately — no recovery needed.
      expect(response.outputData).toEqual([]);

      // A quote revived from JSON carries its amounts as strings.
      const revived = JSON.parse(JSON.stringify(meltQuote)) as MeltQuoteOnchainResponse;
      const again = await wallet.meltProofsOnchain(revived, proofsToSend, 1);
      expect(again.quote.state).toBe(MeltQuoteState.PAID);
    });

    test('meltProofsOnchain rejects unknown fee_index option', async () => {
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();
      const meltQuote: MeltQuoteOnchainResponse = {
        quote: 'onchain-melt-unknown-fee',
        request: 'bc1qrecipient',
        amount: Amount.from(10),
        unit: 'sat',
        method: 'onchain',
        fee_options: [{ fee_index: 0, fee_reserve: Amount.from(2), estimated_blocks: 6 }],
        selected_fee_index: null,
        state: MeltQuoteState.UNPAID,
        expiry: 3600,
        outpoint: null,
      };
      const proofsToSend: Proof[] = [
        { id: '00bd033559de27d0', amount: Amount.from(12), secret: 'secret1', C: 'C1' },
      ];

      await expect(wallet.meltProofsOnchain(meltQuote, proofsToSend, 7)).rejects.toThrow(
        'feeIndex must match an onchain melt quote fee option',
      );
    });

    test('meltProofsOnchain rejects proofs below amount, selected fee, and input fee', async () => {
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();
      const meltQuote: MeltQuoteOnchainResponse = {
        quote: 'onchain-melt-underfunded',
        request: 'bc1qrecipient',
        amount: Amount.from(10),
        unit: 'sat',
        method: 'onchain',
        fee_options: [{ fee_index: 0, fee_reserve: Amount.from(2), estimated_blocks: 6 }],
        selected_fee_index: null,
        state: MeltQuoteState.UNPAID,
        expiry: 3600,
        outpoint: null,
      };
      const proofsToSend: Proof[] = [
        { id: '00bd033559de27d0', amount: Amount.from(11), secret: 'secret1', C: 'C1' },
      ];

      await expect(wallet.meltProofsOnchain(meltQuote, proofsToSend, 0)).rejects.toThrow(
        'Not enough proofs to cover amount + fee',
      );
    });

    test('meltProofsOnchain signs SIG_ALL proofs with outputs and quote id', async () => {
      server.use(
        http.post(mintUrl + '/v1/melt/onchain', async ({ request }) => {
          const body = (await request.json()) as {
            quote: string;
            fee_index: number;
            outputs?: unknown;
          };
          expect(body.outputs).toEqual(expect.any(Array));
          return HttpResponse.json({
            quote: body.quote,
            request: 'bc1qrecipient',
            amount: 10,
            unit: 'sat',
            fee_options: [{ fee_index: body.fee_index, fee_reserve: 2, estimated_blocks: 6 }],
            selected_fee_index: body.fee_index,
            state: MeltQuoteState.PENDING,
            expiry: 3600,
            outpoint: 'txid:0',
          });
        }),
      );
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();
      const signSpy = vi.spyOn(wallet, 'signP2PKProofs');
      signSpy.mockImplementation((proofs) => normalizeProofsForTest(proofs));

      const sigAllSecret =
        '["P2PK",{"nonce":"aa","data":"02f01fd65b16d80f7eff6ef2e0b3c5a8028b745796bbdc06cb503022262b2ebb51","tags":[["sigflag","SIG_ALL"]]}]';
      const meltQuote: MeltQuoteOnchainResponse = {
        quote: 'onchain-melt-sigall',
        request: 'bc1qrecipient',
        amount: Amount.from(10),
        unit: 'sat',
        method: 'onchain',
        fee_options: [{ fee_index: 0, fee_reserve: Amount.from(2), estimated_blocks: 6 }],
        selected_fee_index: null,
        state: MeltQuoteState.UNPAID,
        expiry: 3600,
        outpoint: null,
      };
      const proofsToSend: Proof[] = [
        {
          id: '00bd033559de27d0',
          amount: Amount.from(12),
          secret: sigAllSecret,
          C: 'C1',
        },
      ];

      await wallet.meltProofsOnchain(meltQuote, proofsToSend, 0, { privkey: 'privkey' });

      expect(signSpy).toHaveBeenCalledWith(
        expect.any(Array),
        'privkey',
        expect.any(Array),
        'onchain-melt-sigall',
      );
    });

    test('meltProofsOnchain retains outputData for deferred change recovery', async () => {
      let seenBody: { outputs?: unknown[] } | undefined;
      server.use(
        http.post(mintUrl + '/v1/melt/onchain', async ({ request }) => {
          seenBody = (await request.json()) as typeof seenBody;
          return HttpResponse.json({
            quote: 'onchain-melt-async',
            request: 'bc1qrecipient',
            amount: 10,
            unit: 'sat',
            fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
            selected_fee_index: 0,
            state: MeltQuoteState.PENDING,
            expiry: 3600,
            outpoint: null,
          });
        }),
      );
      const wallet = new Wallet(mint, { unit: 'sat' });
      await wallet.loadMint();
      const meltQuote: MeltQuoteOnchainResponse = {
        quote: 'onchain-melt-async',
        request: 'bc1qrecipient',
        amount: Amount.from(10),
        unit: 'sat',
        method: 'onchain',
        fee_options: [{ fee_index: 0, fee_reserve: Amount.from(2), estimated_blocks: 6 }],
        selected_fee_index: null,
        state: MeltQuoteState.UNPAID,
        expiry: 3600,
        outpoint: null,
      };
      const proofsToSend: Proof[] = [
        { id: '00bd033559de27d0', amount: Amount.from(8), secret: 'secret1', C: 'C1' },
        { id: '00bd033559de27d0', amount: Amount.from(4), secret: 'secret2', C: 'C2' },
      ];

      const response = await wallet.meltProofsOnchain(meltQuote, proofsToSend, 0);

      expect(response.quote.state).toBe(MeltQuoteState.PENDING);
      expect(response.change).toHaveLength(0);
      // outputData must match the outputs the mint received for later createMeltChangeProofs().
      expect(response.outputData.length).toBe(seenBody?.outputs?.length);
      expect(response.outputData.length).toBeGreaterThan(0);
    });
  });

  describe('requested mint quote expiry', () => {
    const pk = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const withMaxExpiry = (max: unknown) => ({
      ...mintInfoResp,
      nuts: {
        ...mintInfoResp.nuts,
        4: {
          disabled: false,
          methods: mintInfoResp.nuts['4'].methods.map((m: object) => ({
            ...m,
            options: { max_expiry_seconds: max },
          })),
        },
      },
    });
    // Answers quote requests on every method, recording each body the mint receives.
    function quoteServer(expiry: number | null) {
      const bodies: Array<Record<string, unknown>> = [];
      server.use(
        http.post(mintUrl + '/v1/mint/quote/:method', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          bodies.push(body);
          return HttpResponse.json({
            quote: 'q1',
            request: 'lnbc10u1pfake', // HRP encodes 1,000 sat
            unit: 'sat',
            amount: body.amount ?? null,
            pubkey: body.pubkey,
            amount_paid: 0,
            amount_issued: 0,
            state: MintQuoteState.UNPAID,
            expiry,
          });
        }),
      );
      return bodies;
    }

    test('sends expiry_seconds on each method and returns the quote expiry', async () => {
      const bodies = quoteServer(1_700_000_600);
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const b11 = await wallet.createMintQuoteBolt11(1000, pk, { expirySeconds: 600 });
      const b12 = await wallet.createMintQuoteBolt12(pk, { expirySeconds: 600 });
      const onchain = await wallet.createMintQuoteOnchain(pk, { expirySeconds: 600 });
      const generic = await wallet.createMintQuote('bolt11', {
        amount: 1000n,
        pubkey: pk,
        expiry_seconds: 600,
      });

      expect(bodies.map((b) => b.expiry_seconds)).toEqual([600, 600, 600, 600]);
      for (const quote of [b11, b12, onchain, generic]) {
        expect(quote.expiry).toBe(1_700_000_600);
      }
    });

    test('leaves expiry_seconds out when none is requested', async () => {
      const bodies = quoteServer(null);
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.createMintQuoteOnchain(pk);

      expect(quote.expiry).toBeNull();
      expect(bodies).toHaveLength(1);
      expect('expiry_seconds' in bodies[0]).toBe(false);
    });

    test.each([0, -60, 1.5, '600', null, Number.MAX_SAFE_INTEGER + 1])(
      'refuses expirySeconds %s before any request',
      async (bad) => {
        const bodies = quoteServer(1_700_000_600);
        const wallet = new Wallet(mint, { unit });
        await wallet.loadMint();
        const expirySeconds = bad as number;

        await expect(wallet.createMintQuoteBolt11(1000, pk, { expirySeconds })).rejects.toThrow(
          'expirySeconds must be a positive integer',
        );
        await expect(wallet.createMintQuoteBolt12(pk, { expirySeconds })).rejects.toThrow(
          'expirySeconds must be a positive integer',
        );
        await expect(wallet.createMintQuoteOnchain(pk, { expirySeconds })).rejects.toThrow(
          'expirySeconds must be a positive integer',
        );
        await expect(
          wallet.createMintQuote('bolt11', { amount: 1000n, expiry_seconds: bad }),
        ).rejects.toThrow('expirySeconds must be a positive integer');
        expect(bodies).toHaveLength(0);
      },
    );

    test('refuses a lifetime above the advertised maximum, and accepts the maximum', async () => {
      server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(withMaxExpiry(3600))));
      const bodies = quoteServer(1_700_003_600);
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      await expect(wallet.createMintQuoteBolt11(1000, pk, { expirySeconds: 3601 })).rejects.toThrow(
        'expirySeconds exceeds the maximum the mint accepts',
      );
      await expect(wallet.createMintQuoteBolt12(pk, { expirySeconds: 3601 })).rejects.toThrow(
        'expirySeconds exceeds the maximum the mint accepts',
      );
      await expect(wallet.createMintQuoteOnchain(pk, { expirySeconds: 3601 })).rejects.toThrow(
        'expirySeconds exceeds the maximum the mint accepts',
      );
      expect(bodies).toHaveLength(0);

      await wallet.createMintQuoteBolt11(1000, pk, { expirySeconds: 3600 });
      expect(bodies).toHaveLength(1);
    });

    test('sends anyway when the advertised maximum is unusable', async () => {
      server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(withMaxExpiry('3600'))));
      const bodies = quoteServer(1_700_086_400);
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      await wallet.createMintQuoteBolt12(pk, { expirySeconds: 86_400 });

      expect(bodies[0].expiry_seconds).toBe(86_400);
    });

    test.each([null, 0])(
      'fails when a lifetime was requested and the mint returns expiry %s',
      async (expiry) => {
        quoteServer(expiry);
        const wallet = new Wallet(mint, { unit });
        await wallet.loadMint();

        await expect(wallet.createMintQuoteBolt12(pk, { expirySeconds: 600 })).rejects.toThrow(
          'Mint returned a mint quote with no expiry',
        );
        await expect(wallet.createMintQuoteOnchain(pk, { expirySeconds: 600 })).rejects.toThrow(
          'Mint returned a mint quote with no expiry',
        );
        // Without a request, no expiry is a valid answer.
        await expect(wallet.createMintQuoteOnchain(pk)).resolves.toMatchObject({ quote: 'q1' });
      },
    );
  });

  describe('invalid method validation', () => {
    test('rejects invalid method strings', async () => {
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      // Malformed methods can never be advertised, so the NUT-04/05 support
      // gate rejects them before the Mint-level format validation is reached.
      await expect(wallet.createMintQuote('INVALID', { amount: 1n })).rejects.toThrow(
        "Mint does not support INVALID mint for unit 'sat'",
      );

      await expect(wallet.createMintQuote('has spaces', { amount: 1n })).rejects.toThrow(
        "Mint does not support has spaces mint for unit 'sat'",
      );

      await expect(wallet.createMeltQuote('has/slash', { request: 'x' })).rejects.toThrow(
        "Mint does not support has/slash melt for unit 'sat'",
      );
    });
  });

  describe('normalizer stacking', () => {
    test('bolt11 normalization is applied automatically via generic', async () => {
      server.use(
        http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
          HttpResponse.json({
            quote: 'bolt11-melt-via-generic',
            amount: 100,
            unit: 'sat',
            fee_reserve: 5,
            state: MeltQuoteState.UNPAID,
            expiry: 3600,
            payment_preimage: null,
            request: 'lnbc100n1...',
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      // Use the generic method with bolt11 — should auto-apply bolt normalization
      const quote = await wallet.createMeltQuote<MeltQuoteBolt11Response>('bolt11', {
        request: 'lnbc100n1...',
      });

      expect(quote.amount).toBeInstanceOf(Amount);
      expect(quote.amount.toBigInt()).toBe(100n);
      expect(quote.fee_reserve).toBeInstanceOf(Amount);
      expect(quote.fee_reserve.toBigInt()).toBe(5n);
      expect(quote.request).toBe('lnbc100n1...');
    });

    test('bolt11 melt quote with omitted payment_preimage is coerced to null', async () => {
      server.use(
        http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
          HttpResponse.json({
            quote: 'bolt11-melt-no-preimage',
            amount: 100,
            unit: 'sat',
            fee_reserve: 5,
            state: MeltQuoteState.UNPAID,
            expiry: 3600,
            request: 'lnbc100n1...',
            // payment_preimage omitted — spec says `<str | null>`; mints often omit pre-payment
          }),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const quote = await wallet.createMeltQuote<MeltQuoteBolt11Response>('bolt11', {
        request: 'lnbc100n1...',
      });

      expect(quote.payment_preimage).toBeNull();
    });

    test('custom normalize runs after base normalization', async () => {
      server.use(
        http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithBacs)),
        http.post(mintUrl + '/v1/melt/quote/swift', () =>
          HttpResponse.json({
            quote: 'swift-1',
            request: 'SWIFT-REF',
            amount: 200,
            unit,
            state: MeltQuoteState.UNPAID,
            expiry: 7200,
            processing_fee: 15,
          }),
        ),
      );
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      type SwiftRes = MeltQuoteBaseResponse & { processing_fee: Amount };

      const quote = await wallet.createMeltQuote<SwiftRes>(
        'swift',
        {
          request: 'SWIFT-REF',
          amount: 200n,
        },
        {
          normalize: (raw) => ({
            ...(raw as SwiftRes),
            processing_fee: Amount.from(raw.processing_fee as AmountLike),
          }),
        },
      );

      // Base fields normalized automatically
      expect(quote.amount).toBeInstanceOf(Amount);
      expect(quote.amount.toBigInt()).toBe(200n);
      // Custom field normalized by callback
      expect(quote.processing_fee).toBeInstanceOf(Amount);
      expect(quote.processing_fee.toBigInt()).toBe(15n);
    });
  });
});
