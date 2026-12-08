import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { bech32 } from '@scure/base';
import { HttpResponse, delay, http } from 'msw';
import { test, describe, expect, vi } from 'vitest';

import {
  Wallet,
  MeltChangeError,
  NetworkError,
  setGlobalRequestOptions,
  type Proof,
  type ProofLike,
  type MeltQuoteBolt11Response,
  MeltQuoteState,
  OutputData,
  type SerializedOutputData,
  type SerializedBlindedSignature,
  type MeltQuoteBolt12Response,
  type AuthProvider,
  type OutputType,
  type MintKeyset,
  type MeltPreview,
  Amount,
  attachHTLCPreimage,
  createHTLCHash,
  createHTLCsecret,
  deserializeMeltPreview,
  serializeMeltPreview,
  type SerializedMeltPreview,
} from '../../src';
import { DUMMY_TEST_KEYSET, MINTCACHE, PUBKEYS } from '../consts';

import { useTestServer, mint, mintUrl, unit, invoice, logger, mintInfoResp } from './_setup';

const server = useTestServer();
const mintInfoRespWithNut12 = {
  ...mintInfoResp,
  nuts: { ...mintInfoResp.nuts, 12: { supported: true } },
};

describe('melt proofs', () => {
  test('test melt proofs base case', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () => {
        return HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 3,
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          payment_preimage: 'preimage',
          request: 'bolt11request',
          change: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(5),
        secret: 'secret2',
        C: 'C2',
      },
    ]; // sum=13, feeReserve=3, amount=10
    const response = await wallet.meltProofsBolt11(meltQuote, proofsToSend);

    expect(response.quote.state).toBe(MeltQuoteState.PAID);
    expect(response.quote.payment_preimage).toBe('preimage');
    expect(response.change).toHaveLength(2);
    expect(response.change[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(response.change[1]).toMatchObject({ amount: Amount.from(2), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(response.change[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(response.change[0].secret)).toBe(true);
  });

  test('melt refuses to reveal a hashlock preimage', async () => {
    // NUT-05: a hashlock proof is swapped before melting.
    let posted = false;
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () => {
        posted = true;
        return HttpResponse.json({});
      }),
    );
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();
    const { hash, preimage } = createHTLCHash();
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const locked: Proof[] = [
      { id: '00bd033559de27d0', amount: Amount.from(13), secret: createHTLCsecret(hash), C: 'C1' },
    ];
    // A legacy HTLC input whose witness already carries the preimage.
    await expect(
      wallet.meltProofsBolt11(meltQuote, attachHTLCPreimage(locked, preimage)),
    ).rejects.toThrow(/swap the proof first/);
    // A script path plan through a hashlock leaf.
    const plan = { secret: locked[0].secret, leafIndex: 0, preimage };
    await expect(
      wallet.meltProofsBolt11(meltQuote, locked, { scriptPath: [plan] }),
    ).rejects.toThrow(/swap the proof first/);
    // A plain JS caller still passing the removed `preimage` option.
    await expect(wallet.meltProofsBolt11(meltQuote, locked, { preimage } as any)).rejects.toThrow(
      /swap the proof first/,
    );
    // The same plan handed straight to completeMelt.
    const preview = await wallet.prepareMelt('bolt11', meltQuote, locked);
    await expect(wallet.completeMelt(preview, undefined, { scriptPath: [plan] })).rejects.toThrow(
      /swap the proof first/,
    );
    expect(posted).toBe(false);
  });

  test('test melt proofs no change', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () => {
        return HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 12,
          unit: 'sat',
          fee_reserve: 0,
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          payment_preimage: 'preimage',
          request: 'bolt11request',
          change: [],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(12),
      fee_reserve: Amount.from(0),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(4),
        secret: 'secret2',
        C: 'C2',
      },
    ]; // sum=12, feeReserve=0
    const response = await wallet.meltProofsBolt11(meltQuote, proofsToSend);

    expect(response.quote.state).toBe(MeltQuoteState.PAID);
    expect(response.quote.payment_preimage).toBe('preimage');
    expect(response.change).toHaveLength(0);
  });

  test('rejects missing DLEQ on melt change when mint advertises NUT-12', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithNut12)),
      http.post(mintUrl + '/v1/melt/bolt11', () =>
        HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 3,
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          payment_preimage: 'preimage',
          request: 'bolt11request',
          change: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mintUrl, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(5),
        secret: 'secret2',
        C: 'C2',
      },
    ];

    // The melt itself went through, so the failure arrives wrapped with the recovery data
    const err = await wallet.meltProofsBolt11(meltQuote, proofsToSend).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MeltChangeError);
    expect(((err as MeltChangeError).cause as Error).message).toContain(
      'Mint supports NUT-12, but returned a signature without DLEQ proof',
    );
  });

  test('test melt proofs accepts deserialized ProofLike[] input', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () => {
        return HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 12,
          unit: 'sat',
          fee_reserve: 0,
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          payment_preimage: 'preimage',
          request: 'bolt11request',
          change: [],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(12),
      fee_reserve: Amount.from(0),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const storedProofs = JSON.parse(
      JSON.stringify([
        {
          id: '00bd033559de27d0',
          amount: Amount.from(8),
          secret: 'secret1',
          C: 'C1',
        },
        {
          id: '00bd033559de27d0',
          amount: Amount.from(4),
          secret: 'secret2',
          C: 'C2',
        },
      ]),
    ) as ProofLike[];

    const response = await wallet.meltProofsBolt11(meltQuote, storedProofs);
    expect(response.quote.state).toBe(MeltQuoteState.PAID);
    expect(response.change).toHaveLength(0);
  });

  test('test melt proofs pending', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () => {
        return HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 3,
          state: MeltQuoteState.UNPAID,
          expiry: 1234567890,
          payment_preimage: null,
          request: 'bolt11request',
          change: null,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(5),
        secret: 'secret2',
        C: 'C2',
      },
    ];
    const response = await wallet.meltProofsBolt11(meltQuote, proofsToSend);

    expect(response.quote.state).toBe(MeltQuoteState.UNPAID);
    expect(response.quote.payment_preimage).toBeNull();
    expect(response.change).toHaveLength(0);
  });

  test('custom OutputType is used as-is in prepareMelt', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const data: OutputData[] = [
      new OutputData(
        {
          amount: Amount.zero(),
          B_: '0280999e99569db86fff252e9fe235d5ab0583c5e48e9a6d30b7159ddb2354a664',
          id: '00bd033559de27d0',
        },
        BigInt('98121968294344218843445436832971329830403131138970027258925944949754607239194'),
        Uint8Array.from([
          50, 57, 102, 56, 100, 55, 54, 101, 102, 97, 54, 49, 54, 99, 51, 102, 97, 48, 57, 49, 99,
          100, 55, 48, 98, 57, 57, 99, 98, 99, 53, 52, 51, 52, 56, 99, 57, 101, 51, 98, 101, 100,
          48, 100, 56, 48, 52, 55, 101, 101, 101, 55, 55, 100, 55, 57, 55, 53, 50, 57, 52, 97, 56,
          51,
        ]),
      ),
      new OutputData(
        {
          amount: Amount.zero(),
          B_: '0366a12d8f642a9209b2a2b62dd46133d67c61395758760b037526d8ea6ebb0b58',
          id: '00bd033559de27d0',
        },
        BigInt('91654934695124838981374963092507707719762522706574178484674131180622854636768'),
        Uint8Array.from([
          102, 102, 48, 100, 56, 97, 98, 53, 100, 101, 97, 97, 101, 51, 57, 55, 101, 50, 53, 102,
          57, 51, 53, 55, 54, 100, 102, 51, 100, 102, 52, 102, 102, 97, 100, 50, 102, 52, 50, 98,
          99, 53, 53, 97, 49, 54, 98, 102, 99, 53, 50, 51, 56, 51, 48, 56, 49, 50, 53, 102, 48, 97,
          51, 101,
        ]),
      ),
    ];

    const customOutputType: OutputType = {
      type: 'custom',
      data: data,
    };
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };

    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(5),
        secret: 'secret2',
        C: 'C2',
      },
    ];

    const meltTxn = await wallet.prepareMelt(
      'bolt11',
      meltQuote,
      proofsToSend,
      undefined,
      customOutputType,
    );

    // Verify that the custom OutputType was used as-is
    expect(meltTxn.outputData.length).toEqual(2);
    expect(meltTxn.outputData[0].blindedMessage).toEqual(customOutputType.data[0].blindedMessage);
    expect(meltTxn.outputData[1].blindedMessage).toEqual(customOutputType.data[1].blindedMessage);
  });

  test('prepareMelt can skip automatic NUT-08 change outputs', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(5),
        secret: 'secret2',
        C: 'C2',
      },
    ];

    const meltTxn = await wallet.prepareMelt('bolt11', meltQuote, proofsToSend, {
      nut08Change: false,
    });

    expect(meltTxn.outputData).toHaveLength(0);
    expect(meltTxn.inputs).toHaveLength(2);
    expect(meltTxn.quote.quote).toBe('test_melt_quote');
  });

  test('prepareMelt works on an inactive keyset when no change is created', async () => {
    // A mint unwinding liabilities deactivates keysets but keeps melt open. Withdrawing with
    // no NUT-08 change creates no outputs, so an inactive keyset must not block the melt.
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    (wallet.getKeyset() as unknown as { _active: boolean })._active = false;

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      { id: '00bd033559de27d0', amount: Amount.from(8), secret: 'secret1', C: 'C1' },
      { id: '00bd033559de27d0', amount: Amount.from(5), secret: 'secret2', C: 'C2' },
    ];

    // No change requested: must not throw on the inactive keyset
    const meltTxn = await wallet.prepareMelt('bolt11', meltQuote, proofsToSend, {
      nut08Change: false,
    });
    expect(meltTxn.outputData).toHaveLength(0);
    expect(meltTxn.inputs).toHaveLength(2);

    // Change requested with a non-zero fee reserve: the output gate still applies
    await expect(
      wallet.prepareMelt('bolt11', meltQuote, proofsToSend, { nut08Change: true }),
    ).rejects.toThrow('Melt change keyset is inactive');
  });

  describe('melt on a mint with no active keyset', () => {
    const inactiveKeyset = { ...DUMMY_TEST_KEYSET, active: false };
    const overpaidProofs: Proof[] = [
      { id: inactiveKeyset.id, amount: Amount.from(8), secret: 'secret1', C: 'C1' },
      { id: inactiveKeyset.id, amount: Amount.from(5), secret: 'secret2', C: 'C2' },
    ];
    const exactProofs: Proof[] = [
      { id: inactiveKeyset.id, amount: Amount.from(8), secret: 'secret1', C: 'C1' },
      { id: inactiveKeyset.id, amount: Amount.from(2), secret: 'secret2', C: 'C2' },
    ];
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: invoice,
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };

    const setupWindingDownMint = (quoteFeeReserve: number) => {
      const meltBodies: Array<{ quote: string; inputs: unknown[]; outputs: unknown[] }> = [];
      server.use(
        http.get(mintUrl + '/v1/keysets', () => HttpResponse.json({ keysets: [inactiveKeyset] })),
        http.get(mintUrl + '/v1/keys', () => HttpResponse.json({ keysets: [] })),
        http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
          HttpResponse.json({
            quote: 'test_melt_quote',
            amount: 10,
            unit: 'sat',
            fee_reserve: quoteFeeReserve,
            state: MeltQuoteState.UNPAID,
            expiry: 1234567890,
            payment_preimage: null,
            request: invoice,
          }),
        ),
        http.post(mintUrl + '/v1/melt/bolt11', async ({ request }) => {
          const body = (await request.json()) as {
            quote: string;
            inputs: unknown[];
            outputs: unknown[];
          };
          meltBodies.push(body);
          return HttpResponse.json({
            quote: body.quote,
            amount: 10,
            unit: 'sat',
            fee_reserve: quoteFeeReserve,
            state: MeltQuoteState.PAID,
            expiry: 1234567890,
            payment_preimage: 'preimage',
            request: invoice,
          });
        }),
      );
      return meltBodies;
    };

    test('fresh wallet withdraws end-to-end with nut08Change: false', async () => {
      const meltBodies = setupWindingDownMint(3);
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      expect(() => wallet.keysetId).toThrow('Wallet has no bound keyset');

      const quote = await wallet.createMeltQuoteBolt11(invoice);
      const response = await wallet.meltProofsBolt11(quote, overpaidProofs, {
        nut08Change: false,
      });

      expect(response.quote.state).toBe(MeltQuoteState.PAID);
      expect(response.change).toHaveLength(0);
      expect(meltBodies).toHaveLength(1);
      expect(meltBodies[0].inputs).toHaveLength(2);
      expect(meltBodies[0].outputs).toEqual([]);
    });

    test('fresh wallet withdraws end-to-end when inputs exactly cover the quote amount', async () => {
      const meltBodies = setupWindingDownMint(0);
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();
      expect(() => wallet.keysetId).toThrow('Wallet has no bound keyset');

      const quote = await wallet.createMeltQuoteBolt11(invoice);
      const response = await wallet.meltProofsBolt11(quote, exactProofs);

      expect(response.quote.state).toBe(MeltQuoteState.PAID);
      expect(response.change).toHaveLength(0);
      expect(meltBodies).toHaveLength(1);
      expect(meltBodies[0].inputs).toHaveLength(2);
      expect(meltBodies[0].outputs).toEqual([]);
    });

    test('prepareMelt uses custom OutputType without needing a bound keyset', async () => {
      setupWindingDownMint(3);
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      const customData: OutputData[] = [
        new OutputData(
          {
            amount: Amount.zero(),
            B_: '0280999e99569db86fff252e9fe235d5ab0583c5e48e9a6d30b7159ddb2354a664',
            id: inactiveKeyset.id,
          },
          BigInt(1),
          Uint8Array.from([1, 2, 3, 4]),
        ),
      ];
      const meltTxn = await wallet.prepareMelt('bolt11', meltQuote, overpaidProofs, undefined, {
        type: 'custom',
        data: customData,
      });

      expect(meltTxn.outputData).toEqual(customData);
      expect(meltTxn.inputs).toHaveLength(2);
    });

    test('explicit inactive keysetId without loaded keys works when no change is created', async () => {
      setupWindingDownMint(3);
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      const meltTxn = await wallet.prepareMelt('bolt11', meltQuote, overpaidProofs, {
        keysetId: inactiveKeyset.id,
        nut08Change: false,
      });

      expect(meltTxn.outputData).toHaveLength(0);
      expect(meltTxn.inputs).toHaveLength(2);
    });

    test('still rejects when NUT-08 change outputs are needed and no active keyset exists', async () => {
      setupWindingDownMint(3);
      const wallet = new Wallet(mintUrl, { unit });
      await wallet.loadMint();

      await expect(wallet.prepareMelt('bolt11', meltQuote, overpaidProofs)).rejects.toThrow(
        'No active keyset available for melt change. Set nut08Change: false to forfeit it',
      );

      await expect(
        wallet.prepareMelt('bolt11', meltQuote, overpaidProofs, {
          keysetId: inactiveKeyset.id,
        }),
      ).rejects.toThrow('Keyset has no keys loaded');

      // When active keysets exist but require a newer library version, preserve that diagnosis
      // instead of claiming there is no active keyset.
      const futureActiveKeyset = {
        ...DUMMY_TEST_KEYSET,
        id: 'ff' + DUMMY_TEST_KEYSET.id.slice(2),
        active: true,
      };
      server.use(
        http.get(mintUrl + '/v1/keysets', () =>
          HttpResponse.json({ keysets: [futureActiveKeyset] }),
        ),
        http.get(mintUrl + '/v1/keys', () => HttpResponse.json({ keysets: [] })),
      );
      const futureWallet = new Wallet(mintUrl, { unit });
      await futureWallet.loadMint();
      await expect(futureWallet.prepareMelt('bolt11', meltQuote, overpaidProofs)).rejects.toThrow(
        'Upgrade to spend on this mint',
      );
    });

    test('rejects prepareMelt on an unloaded or failed-load wallet even when no change is created', async () => {
      const unloaded = new Wallet(mintUrl, { unit });
      await expect(
        unloaded.prepareMelt('bolt11', meltQuote, overpaidProofs, { nut08Change: false }),
      ).rejects.toThrow('Mint info not initialized');

      server.use(http.get(mintUrl + '/v1/keysets', () => HttpResponse.error()));
      const failedLoad = new Wallet(mintUrl, { unit });
      await expect(failedLoad.loadMint()).rejects.toThrow();
      await expect(
        failedLoad.prepareMelt('bolt11', meltQuote, overpaidProofs, { nut08Change: false }),
      ).rejects.toThrow('Mint info not initialized');

      setupWindingDownMint(3);
      const badPinLoad = new Wallet(mintUrl, { unit, keysetId: '00ffffffffffffff' });
      await expect(badPinLoad.loadMint()).rejects.toThrow();
      await expect(
        badPinLoad.prepareMelt('bolt11', meltQuote, overpaidProofs, { nut08Change: false }),
      ).rejects.toThrow('Mint info not initialized');
    });

    test('failed pinned load restores the previous keychain on cache and network reloads', async () => {
      setupWindingDownMint(3);
      const otherKeyset = { ...inactiveKeyset, id: '00aaaaaaaaaaaaaa' };

      // A rejected first cache load leaves the keychain empty so a normal loadMint() can recover.
      const freshPinned = new Wallet(mintUrl, { unit, keysetId: inactiveKeyset.id });
      expect(() =>
        freshPinned.loadMintFromCache(mintInfoResp, {
          mintUrl,
          savedAt: Date.now(),
          keysets: [otherKeyset],
        }),
      ).toThrow();
      expect(freshPinned.keyChain.hasKeyset(otherKeyset.id)).toBe(false);
      await freshPinned.loadMint();
      expect(freshPinned.keyChain.hasKeyset(inactiveKeyset.id)).toBe(true);

      // Reloading a loaded pinned wallet with a cache missing its pin restores the previous chain.
      expect(() =>
        freshPinned.loadMintFromCache(mintInfoResp, {
          mintUrl,
          savedAt: Date.now(),
          keysets: [otherKeyset],
        }),
      ).toThrow();
      expect(freshPinned.keyChain.hasKeyset(inactiveKeyset.id)).toBe(true);
      expect(freshPinned.keyChain.hasKeyset(otherKeyset.id)).toBe(false);

      // A failed network reload (loadMint(true)) missing the pin also restores the previous chain.
      server.use(
        http.get(mintUrl + '/v1/keysets', () => HttpResponse.json({ keysets: [otherKeyset] })),
      );
      await expect(freshPinned.loadMint(true)).rejects.toThrow();
      expect(freshPinned.keyChain.hasKeyset(inactiveKeyset.id)).toBe(true);
      expect(freshPinned.keyChain.hasKeyset(otherKeyset.id)).toBe(false);
    });
  });

  test('prepareMelt uses one NUT-08 blank for a 1-sat fee reserve', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(1),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(11),
        secret: 'secret1',
        C: 'C1',
      },
    ];

    const meltTxn = await wallet.prepareMelt('bolt11', meltQuote, proofsToSend);

    expect(meltTxn.outputData).toHaveLength(1);
    expect(meltTxn.outputData[0].blindedMessage.amount).toEqual(Amount.zero());
  });

  describe('melt, NUT-08 blanks', () => {
    test('includes zero-amount blanks covering fee reserve (bolt11)', async () => {
      const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64) });
      await wallet.loadMint();
      const meltQuote: MeltQuoteBolt11Response = {
        quote: 'test_melt_quote',
        amount: Amount.from(10),
        fee_reserve: Amount.from(3), // ceil(log2(3)) = 2 blanks expected
        request: 'bolt11...',
        state: MeltQuoteState.UNPAID,
        expiry: 1234567890,
        payment_preimage: null,
        unit,
        method: 'bolt11',
      };
      const proofsToSend: Proof[] = [
        {
          id: '00bd033559de27d0',
          amount: Amount.from(8),
          secret: 'secret1',
          C: 'C1',
        },
        {
          id: '00bd033559de27d0',
          amount: Amount.from(5),
          secret: 'secret2',
          C: 'C2',
        },
      ];
      let seenBody: any;
      server.use(
        http.post(mintUrl + '/v1/melt/bolt11', async ({ request }) => {
          const body = await request.json();
          seenBody = body;
          return HttpResponse.json({
            quote: meltQuote.quote,
            amount: meltQuote.amount,
            unit: meltQuote.unit,
            fee_reserve: meltQuote.fee_reserve,
            state: MeltQuoteState.PAID,
            expiry: meltQuote.expiry,
            payment_preimage: 'deadbeef',
            request: meltQuote.request,
            change: [
              {
                id: '00bd033559de27d0',
                amount: 1,
                C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
              },
              {
                id: '00bd033559de27d0',
                amount: 2,
                C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
              },
            ],
          });
        }),
      );
      const res = await wallet.meltProofsBolt11(meltQuote, proofsToSend);
      // console.log('MELTres', res);
      // payload assertions
      expect(seenBody.quote).toBe(meltQuote.quote);
      expect(Array.isArray(seenBody.outputs)).toBe(true);
      expect(seenBody.outputs).toHaveLength(2); // ceil(log2(3)) == 2
      expect(seenBody.outputs.every((o: any) => o.amount === 0)).toBe(true);
      // response sanity (v3 contract)
      expect(res.quote.state).toBe(MeltQuoteState.PAID);
    });

    test('includes zero-amount blanks covering fee reserve (bolt12)', async () => {
      const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64) });
      await wallet.loadMint();
      const meltQuote: MeltQuoteBolt12Response = {
        quote: 'test_melt_quote',
        amount: Amount.from(10),
        fee_reserve: Amount.from(3),
        request: 'bolt12request',
        state: MeltQuoteState.UNPAID,
        expiry: 1234567890,
        payment_preimage: null,
        unit: 'sat',
        method: 'bolt12',
      };
      const proofsToSend: Proof[] = [
        {
          id: '00bd033559de27d0',
          amount: Amount.from(8),
          secret: 'secret1',
          C: 'C1',
        },
        {
          id: '00bd033559de27d0',
          amount: Amount.from(5),
          secret: 'secret2',
          C: 'C2',
        },
      ];
      let seenBody: any;
      server.use(
        http.post(mintUrl + '/v1/melt/bolt12', async ({ request }) => {
          const body = await request.json();
          seenBody = body;
          return HttpResponse.json({
            quote: meltQuote.quote,
            amount: meltQuote.amount,
            fee_reserve: meltQuote.fee_reserve,
            unit: meltQuote.unit,
            state: MeltQuoteState.PAID,
            expiry: meltQuote.expiry,
            payment_preimage: 'preimage',
            request: meltQuote.request,
            change: [
              {
                id: '00bd033559de27d0',
                amount: 1,
                C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
              },
              {
                id: '00bd033559de27d0',
                amount: 2,
                C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
              },
            ],
          });
        }),
      );
      const res = await wallet.meltProofsBolt12(meltQuote, proofsToSend);
      // payload assertions
      expect(seenBody.quote).toBe(meltQuote.quote);
      expect(Array.isArray(seenBody.outputs)).toBe(true);
      expect(seenBody.outputs).toHaveLength(2); // ceil(log2(3)) == 2
      expect(seenBody.outputs.every((o: any) => o.amount === 0)).toBe(true);

      // response sanity (v3 contract)
      expect(res.quote.state).toBe(MeltQuoteState.PAID);
      expect(res.change).toHaveLength(2);
      expect(res.change[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    });
  });

  test('test melt proofs bolt12 variant', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt12', () => {
        return HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          fee_reserve: 3,
          unit: 'sat',
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          payment_preimage: 'preimage',
          request: 'bolt12request',
          change: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const meltQuote: MeltQuoteBolt12Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: 'bolt12request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt12',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(5),
        secret: 'secret2',
        C: 'C2',
      },
    ];
    const response = await wallet.meltProofsBolt12(meltQuote, proofsToSend);

    expect(response.quote.state).toBe(MeltQuoteState.PAID);
    expect(response.quote.payment_preimage).toBe('preimage');
    expect(response.change).toHaveLength(2);
    expect(response.change[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
  });

  test('mint.meltBolt11 rejects response missing state', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () => {
        return HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 3,
          expiry: 1234567890,
          // no state field
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(
      wallet.mint.meltBolt11({ quote: 'test_melt_quote', inputs: [], outputs: [] }),
    ).rejects.toThrow('Invalid response from mint');
  });

  test('test melt proofs mismatch signatures', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () => {
        return HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 2,
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          payment_preimage: 'preimage',
          request: 'bolt11request',
          change: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(2),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(4),
        secret: 'secret2',
        C: 'C2',
      },
    ];
    const result = await wallet.meltProofsBolt11(meltQuote, proofsToSend).catch((e) => e);

    expect(result).toBeInstanceOf(MeltChangeError);
    expect((result.cause as Error).message).toContain(
      'Mint returned 3 signatures, but only 1 blanks were provided',
    );
    // Carried whatever the cause: this one needs a NUT-09 restore, not a rebuild
    expect(result.outputData.length).toBeGreaterThan(0);
  });

  test('refuses surplus change signatures before loading the keysets they name', async () => {
    const sig = (id: string) => ({
      id,
      amount: 1,
      C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
    });
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () =>
        HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 2,
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          payment_preimage: null,
          request: 'bolt11request',
          change: Array.from({ length: 20 }, (_, i) =>
            sig(`00${i.toString(16).padStart(14, '0')}`),
          ),
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const fetchKeysets = vi.spyOn(wallet.mint, 'getKeySets');

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'test_melt_quote',
      amount: Amount.from(10),
      fee_reserve: Amount.from(2),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      { id: '00bd033559de27d0', amount: Amount.from(8), secret: 'secret1', C: 'C1' },
      { id: '00bd033559de27d0', amount: Amount.from(4), secret: 'secret2', C: 'C2' },
    ];
    const result = await wallet.meltProofsBolt11(meltQuote, proofsToSend).catch((e) => e);

    expect(result).toBeInstanceOf(MeltChangeError);
    expect((result.cause as Error).message).toContain('Mint returned 20 signatures');
    expect(fetchKeysets).not.toHaveBeenCalled();
  });
});

describe('melt preimage and the held invoice', () => {
  const preimage = 'ab'.repeat(32);
  const other = '11'.repeat(32);
  // Timestamp, one tagged field (p = payment hash, 52 words), and an unchecked signature.
  const invoiceFor = (preimageHex: string) =>
    bech32.encode(
      'lnbc',
      [
        ...new Array<number>(7).fill(0),
        1,
        1,
        20,
        ...bech32.toWords(sha256(hexToBytes(preimageHex))),
      ].concat(new Array<number>(104).fill(0)),
      false,
    );
  const heldInvoice = invoiceFor(preimage);
  const heldQuote: MeltQuoteBolt11Response = {
    quote: 'test_melt_quote',
    amount: Amount.from(10),
    fee_reserve: Amount.from(2),
    request: heldInvoice,
    state: MeltQuoteState.UNPAID,
    expiry: 1234567890,
    payment_preimage: null,
    unit: 'sat',
    method: 'bolt11',
  };

  // Melts a quote held for `heldInvoice` against a mint that answers PAID with `reply` on top.
  async function meltWith(reply: Record<string, unknown>) {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () =>
        HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          ...reply,
        }),
      ),
    );
    const warn = vi.fn();
    const wallet = new Wallet(mint, {
      unit,
      logger: { error: vi.fn(), warn, info: vi.fn(), debug: vi.fn(), trace: vi.fn(), log: vi.fn() },
    });
    await wallet.loadMint();
    const proofsToSend: Proof[] = [
      { id: '00bd033559de27d0', amount: Amount.from(8), secret: 'secret1', C: 'C1' },
      { id: '00bd033559de27d0', amount: Amount.from(4), secret: 'secret2', C: 'C2' },
    ];
    const { quote } = await wallet.meltProofsBolt11(heldQuote, proofsToSend);
    return { quote, warn };
  }

  test('keeps a preimage that matches the held invoice when the response omits the request', async () => {
    const { quote, warn } = await meltWith({ payment_preimage: preimage });
    expect(quote.request).toBe(heldInvoice);
    expect(quote.payment_preimage).toBe(preimage);
    expect(warn).not.toHaveBeenCalled();
  });

  test('nulls a preimage that does not match the held invoice when the response omits the request', async () => {
    const { quote, warn } = await meltWith({ payment_preimage: other });
    expect(quote.request).toBe(heldInvoice);
    expect(quote.payment_preimage).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'Mint returned a payment_preimage that does not match the invoice',
      { op: 'bolt11 melt quote' },
    );
  });

  test.each([
    ['another invoice', invoiceFor(other)],
    ['an unparseable request', 'lnbc1notaninvoice'],
  ])(
    'keeps the held invoice and checks against it when the response names %s',
    async (_, request) => {
      const { quote, warn } = await meltWith({ request, fee_reserve: 2, payment_preimage: other });
      expect(quote.request).toBe(heldInvoice);
      expect(quote.payment_preimage).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  test.each([
    ['checkMeltQuoteBolt11', (w: Wallet) => w.checkMeltQuoteBolt11(heldQuote)],
    [
      'checkMeltQuote',
      (w: Wallet) => w.checkMeltQuote<MeltQuoteBolt11Response>('bolt11', heldQuote),
    ],
  ])('%s keeps the held invoice and checks against it', async (_, check) => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test_melt_quote', () =>
        HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 2,
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          request: invoiceFor(other),
          payment_preimage: other,
        }),
      ),
    );
    const warn = vi.fn();
    const wallet = new Wallet(mint, {
      unit,
      logger: { error: vi.fn(), warn, info: vi.fn(), debug: vi.fn(), trace: vi.fn(), log: vi.fn() },
    });
    await wallet.loadMint();
    const quote = await check(wallet);
    expect(quote.request).toBe(heldInvoice);
    expect(quote.payment_preimage).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('prepareMelt keeps the invoice of a partial quote it reads from the mint', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/test_melt_quote', () =>
        HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 2,
          state: MeltQuoteState.UNPAID,
          expiry: 1234567890,
          request: invoiceFor(other),
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const partial = { quote: 'test_melt_quote', amount: Amount.from(10), request: heldInvoice };
    const preview = await wallet.prepareMelt('bolt11', partial, [
      { id: '00bd033559de27d0', amount: Amount.from(8), secret: 'secret1', C: 'C1' },
      { id: '00bd033559de27d0', amount: Amount.from(4), secret: 'secret2', C: 'C2' },
    ]);
    expect(preview.quote.request).toBe(heldInvoice);
  });

  test('a preview restored from its serialized form keeps the held invoice and checks against it', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', () =>
        HttpResponse.json({
          quote: 'test_melt_quote',
          amount: 10,
          unit: 'sat',
          fee_reserve: 2,
          state: MeltQuoteState.PAID,
          expiry: 1234567890,
          request: invoiceFor(other),
          payment_preimage: other,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const preview = await wallet.prepareMelt('bolt11', heldQuote, [
      { id: '00bd033559de27d0', amount: Amount.from(8), secret: 'secret1', C: 'C1' },
      { id: '00bd033559de27d0', amount: Amount.from(4), secret: 'secret2', C: 'C2' },
    ]);
    const restored = deserializeMeltPreview(
      JSON.parse(JSON.stringify(serializeMeltPreview(preview))) as SerializedMeltPreview,
    );
    const { quote } = await wallet.completeMelt(restored);
    expect(quote).toMatchObject({ request: heldInvoice, payment_preimage: null });
  });
});

describe('async melt preference body', () => {
  test('hydrates async melt change from a later paid quote response', async () => {
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'q-async-hydrate',
      amount: Amount.from(10),
      fee_reserve: Amount.from(3),
      request: invoice,
      state: MeltQuoteState.PENDING,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: 'secret1',
        C: 'C1',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(5),
        secret: 'secret2',
        C: 'C2',
      },
    ];
    const preview = await wallet.prepareMelt('bolt11', meltQuote, proofsToSend);
    // Simulate storing the prepared output data while the melt is pending
    const stored = JSON.stringify(preview.outputData.map((o) => OutputData.serialize(o)));

    const paidQuote: MeltQuoteBolt11Response = {
      ...meltQuote,
      state: MeltQuoteState.PAID,
      payment_preimage: 'preimage',
      change: [
        {
          id: '00bd033559de27d0',
          amount: Amount.from(1),
          C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
        },
        {
          id: '00bd033559de27d0',
          amount: Amount.from(2),
          C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
        },
      ],
    };
    // Restore and hydrate change once the quote pays
    const restored = (JSON.parse(stored) as SerializedOutputData[]).map((s) =>
      OutputData.deserialize(s),
    );
    const change = wallet.createMeltChangeProofs(restored, paidQuote.change ?? []);
    expect(change).toHaveLength(2);
    expect(change[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(change[1]).toMatchObject({ amount: Amount.from(2), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(change[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(change[0].secret)).toBe(true);
  });

  // Mint rotated while the melt was pending: A inactive, B (sat) and a usd keyset active.
  const keysetB: MintKeyset = {
    id: '009a1f293253e41e',
    unit: 'sat',
    active: true,
    input_fee_ppk: 0,
  };
  const keysetUsd = MINTCACHE.keysets[1];
  function useRotatedKeysets() {
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [{ ...DUMMY_TEST_KEYSET, active: false }, keysetB, keysetUsd],
        }),
      ),
      http.get(mintUrl + '/v1/keys', () =>
        HttpResponse.json({ keysets: [{ ...keysetB, keys: PUBKEYS }, MINTCACHE.keys[1]] }),
      ),
    );
  }

  test('createMeltChangeProofs unblinds change with the keyset the signature names', async () => {
    useRotatedKeysets();
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    const blank = OutputData.createSingleRandomData(0, '00bd033559de27d0');
    const sig: SerializedBlindedSignature = {
      id: '009a1f293253e41e', // signed under the new keyset, not the blank's
      amount: Amount.from(1),
      C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
    };

    const [proof] = wallet.createMeltChangeProofs([blank], [sig]);
    expect(proof).toMatchObject({ id: '009a1f293253e41e', amount: Amount.from(1) });
  });

  test('createMeltChangeProofs rejects change signed under a keyset of another unit', () => {
    // Keys for every unit are loaded here (a cache restore), so only the unit check stands in the way
    const wallet = new Wallet(mint, { unit, logger });
    wallet.loadMintFromCache(MINTCACHE.mintInfo, MINTCACHE.keychainCache);

    const blank = OutputData.createSingleRandomData(0, '00bd033559de27d0');
    const sig: SerializedBlindedSignature = {
      id: keysetUsd.id,
      amount: Amount.from(1),
      C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
    };

    let err: unknown;
    try {
      wallet.createMeltChangeProofs([blank], [sig]);
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({
      message: expect.stringMatching(/is not loaded in this wallet/),
      cause: { message: expect.stringMatching(/unit does not match/) },
    });
  });

  test('createMeltChangeProofs drops a zero-value signature before the DLEQ requirement applies', async () => {
    server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithNut12)));
    const wallet = new Wallet(mintUrl, { unit, requireSigDleq: true, logger });
    await wallet.loadMint();

    const blank = OutputData.createSingleRandomData(0, '00bd033559de27d0');
    const zeroSig: SerializedBlindedSignature = {
      id: '00bd033559de27d0',
      amount: Amount.from(0),
      C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
    };

    expect(wallet.createMeltChangeProofs([blank], [zeroSig])).toEqual([]);
  });

  test('createMeltChangeProofs accepts raw JSON amounts from a stored or WebSocket quote', async () => {
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    const blanks = [0, 0].map((a) => OutputData.createSingleRandomData(a, '00bd033559de27d0'));
    // what JSON.parse yields: plain numbers where the type says Amount
    const raw = [
      {
        id: '00bd033559de27d0',
        amount: 0,
        C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
      },
      {
        id: '00bd033559de27d0',
        amount: 2,
        C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
      },
    ] as unknown as SerializedBlindedSignature[];

    const change = wallet.createMeltChangeProofs(blanks, raw);
    expect(change).toHaveLength(1);
    expect(change[0].amount).toBeInstanceOf(Amount);
    expect(change[0].amount.equals(2)).toBe(true);
  });

  test('createMeltChangeProofs pairs by index and drops zero-value signatures', async () => {
    const warn = vi.fn();
    const wallet = new Wallet(mint, {
      unit,
      logger: { error: vi.fn(), warn, info: vi.fn(), debug: vi.fn(), trace: vi.fn(), log: vi.fn() },
    });
    await wallet.loadMint();

    const blanks = [0, 0].map((a) => OutputData.createSingleRandomData(a, '00bd033559de27d0'));
    const sigs: SerializedBlindedSignature[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(0),
        C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
      },
    ];

    const change = wallet.createMeltChangeProofs(blanks, sigs);
    expect(change).toHaveLength(1);
    expect(change[0]).toMatchObject({ amount: Amount.from(2) });
    // the surviving signature was paired with the second blank, not compacted onto the first
    expect(change[0].secret).toBe(new TextDecoder().decode(blanks[1].secret));
    // tolerated, but the mint's NUT-08 slip is reported
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('NUT-08'),
      expect.objectContaining({ count: 1 }),
    );
  });

  test('createMeltChangeProofs surfaces NUT-09 recovery hint when keyset is unknown', async () => {
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    const unknownKeysetId = 'aaaaaaaaaaaaaaaa'; // not loaded by the test mint
    const output = OutputData.createSingleRandomData(0, unknownKeysetId);
    const sig: SerializedBlindedSignature = {
      id: unknownKeysetId, // matches the output, so pair check passes
      amount: Amount.from(1),
      C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
    };

    expect(() => wallet.createMeltChangeProofs([output], [sig])).toThrow(
      /is not loaded in this wallet.*restoring \(NUT-09\)/is,
    );
  });
  test('completeMelt refuses v3 inputs when the quote amount is unknown', async () => {
    // A v3 input must sign the transcript, which binds the quote amount; a slim
    // quote object cannot produce that digest, so fail fast rather than send unsigned.
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const v3KeysetId = `02${'cd'.repeat(32)}`;
    const preview: MeltPreview<Pick<MeltQuoteBolt11Response, 'quote' | 'unit'>> = {
      method: 'bolt11',
      inputs: [
        {
          id: v3KeysetId,
          amount: Amount.from(1),
          secret: `02${'ab'.repeat(32)}`,
          C: '84d1b7291ae5737f3c851aa33cafe0f7afeb5ccb4da086c482bb85b7525e61547f1b5a6d1a01b1fed1f960d1a9d03327',
        },
      ],
      outputData: [],
      quote: { quote: 'q-slim', unit: 'sat' },
    };
    await expect(wallet.completeMelt(preview)).rejects.toThrow(/quote amount/);
  });

  test('completeMelt sends prefer_async when { preferAsync: true } is passed', async () => {
    const meltQuote = {
      quote: 'q-async-boolean',
      unit: 'sat',
      amount: Amount.from(1),
      request: invoice,
      state: 'UNPAID',
      fee_reserve: Amount.from(0),
    } as unknown as MeltQuoteBolt11Response;
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', async ({ request }) => {
        const body = (await request.json()) as { prefer_async?: boolean };
        expect(body.prefer_async).toBe(true);
        return HttpResponse.json({
          quote: meltQuote.quote,
          amount: meltQuote.amount,
          unit: meltQuote.unit,
          request: meltQuote.request,
          state: 'UNPAID',
          expiry: 1234567890,
          fee_reserve: meltQuote.fee_reserve,
          payment_preimage: null,
          change: [],
        });
      }),
    );

    const debug = vi.fn();
    const wallet = new Wallet(mint, {
      unit,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug, trace: vi.fn(), log: vi.fn() },
    });
    await wallet.loadMint();
    const meltTxn = await wallet.prepareMelt('bolt11', meltQuote, proofs);
    const res = await wallet.completeMelt(meltTxn, undefined, { preferAsync: true });

    expect(res.quote.quote).toBe(meltQuote.quote);
    expect(res.change).toHaveLength(0);
    expect(debug).toHaveBeenCalledWith('ASYNC MELT REQUESTED', {
      state: 'UNPAID',
      changeAmounts: [],
    });
  });

  describe('completeMelt requestTimeout', () => {
    const stallMs = 150;

    // A mint that takes longer to answer than the short timeouts below.
    async function preparedMelt() {
      const meltQuote = {
        quote: 'q-timeout',
        unit: 'sat',
        amount: Amount.from(1),
        request: invoice,
        state: 'UNPAID',
        fee_reserve: Amount.from(0),
      } as unknown as MeltQuoteBolt11Response;
      server.use(
        http.post(mintUrl + '/v1/melt/bolt11', async () => {
          await delay(stallMs);
          return HttpResponse.json({
            quote: meltQuote.quote,
            amount: meltQuote.amount,
            unit: meltQuote.unit,
            request: meltQuote.request,
            state: 'PAID',
            expiry: 1234567890,
            fee_reserve: meltQuote.fee_reserve,
            payment_preimage: null,
            change: [],
          });
        }),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();
      const proofs: Proof[] = [
        {
          id: '00bd033559de27d0',
          amount: Amount.from(1),
          secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
          C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        },
      ];
      return { wallet, preview: await wallet.prepareMelt('bolt11', meltQuote, proofs) };
    }

    test('a short global timeout aborts a melt the mint is still paying', async () => {
      const { wallet, preview } = await preparedMelt();
      setGlobalRequestOptions({ requestTimeout: 20 });
      try {
        await expect(wallet.completeMelt(preview)).rejects.toThrow(NetworkError);
      } finally {
        setGlobalRequestOptions({});
      }
    });

    test('outlasts a shorter global timeout', async () => {
      const { wallet, preview } = await preparedMelt();
      setGlobalRequestOptions({ requestTimeout: 20 });
      try {
        const res = await wallet.completeMelt(preview, undefined, { requestTimeout: 5_000 });
        expect(res.quote.state).toBe(MeltQuoteState.PAID);
      } finally {
        setGlobalRequestOptions({});
      }
    });

    test.each(['bolt11', 'bolt12', 'onchain'] as const)(
      'the typed %s melt helper takes one too',
      async (method) => {
        server.use(
          http.post(`${mintUrl}/v1/melt/${method}`, async () => {
            await delay(stallMs);
            return HttpResponse.json({});
          }),
        );
        const payload = { quote: 'q-timeout', inputs: [] };
        setGlobalRequestOptions({ requestTimeout: 5_000 });
        try {
          const call =
            method === 'bolt11'
              ? mint.meltBolt11(payload, { requestTimeout: 20 })
              : method === 'bolt12'
                ? mint.meltBolt12(payload, { requestTimeout: 20 })
                : mint.meltOnchain(payload, { requestTimeout: 20 });
          await expect(call).rejects.toThrow(NetworkError);
        } finally {
          setGlobalRequestOptions({});
        }
      },
    );

    test('other mint calls take one too', async () => {
      server.use(
        http.post(`${mintUrl}/v1/swap`, async () => {
          await delay(stallMs);
          return HttpResponse.json({ signatures: [] });
        }),
      );
      setGlobalRequestOptions({ requestTimeout: 5_000 });
      try {
        await expect(
          mint.swap({ inputs: [], outputs: [] }, { requestTimeout: 20 }),
        ).rejects.toThrow(NetworkError);
      } finally {
        setGlobalRequestOptions({});
      }
    });

    // These four build their own request rather than going through requestWithAuth.
    test.each([
      ['getInfo', 'get', '/v1/info', () => mint.getInfo({ requestTimeout: 20 })],
      [
        'getKeys',
        'get',
        '/v1/keys',
        () => mint.getKeys(undefined, undefined, { requestTimeout: 20 }),
      ],
      ['getKeySets', 'get', '/v1/keysets', () => mint.getKeySets({ requestTimeout: 20 })],
      [
        'restore',
        'post',
        '/v1/restore',
        () => mint.restore({ outputs: [] }, { requestTimeout: 20 }),
      ],
    ] as const)('%s takes one too', async (_name, verb, path, call) => {
      server.use(
        http[verb](`${mintUrl}${path}`, async () => {
          await delay(stallMs);
          return HttpResponse.json({});
        }),
      );
      setGlobalRequestOptions({ requestTimeout: 5_000 });
      try {
        await expect(call()).rejects.toThrow(NetworkError);
      } finally {
        setGlobalRequestOptions({});
      }
    });

    test('can undercut a longer global timeout', async () => {
      const { wallet, preview } = await preparedMelt();
      setGlobalRequestOptions({ requestTimeout: 5_000 });
      try {
        await expect(
          wallet.completeMelt(preview, undefined, { requestTimeout: 20 }),
        ).rejects.toThrow(NetworkError);
      } finally {
        setGlobalRequestOptions({});
      }
    });
  });

  test('keeps the prepared quote and blanks when a melt response omits the quote fields', async () => {
    const asyncMethod = 'bank';
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({
          ...mintInfoResp,
          nuts: {
            ...mintInfoResp.nuts,
            5: {
              ...mintInfoResp.nuts[5],
              methods: [...mintInfoResp.nuts[5].methods, { method: asyncMethod, unit: 'sat' }],
            },
          },
        }),
      ),
      http.post(mintUrl + '/v1/melt/' + asyncMethod, () =>
        // NUT-05 lets an async melt answer with the settled fields only
        HttpResponse.json({
          quote: 'q-async-partial',
          amount: 1,
          unit: 'sat',
          method: asyncMethod,
          state: MeltQuoteState.PENDING,
          expiry: 1234567890,
        }),
      ),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();
    const meltQuote = {
      quote: 'q-async-partial',
      request: 'bank-account',
      amount: Amount.from(1),
      fee_reserve: Amount.from(1),
      unit: 'sat',
      method: asyncMethod,
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
    };
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    const result = await wallet.meltProofs(asyncMethod, meltQuote, proofs);

    expect(result.quote).toMatchObject({
      quote: meltQuote.quote,
      request: meltQuote.request,
      fee_reserve: meltQuote.fee_reserve,
      state: MeltQuoteState.PENDING,
    });
    expect(result.outputData.length).toBeGreaterThan(0);
  });

  test('completeMelt rejects extraPayload keys that collide with the prepared request', async () => {
    const meltQuote = {
      quote: 'q-reserved',
      amount: Amount.from(1),
      unit: 'sat',
      request: invoice,
      state: 'UNPAID',
      fee_reserve: Amount.from(0),
    } as unknown as MeltQuoteBolt11Response;
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const meltTxn = await wallet.prepareMelt('bolt11', meltQuote, proofs);

    for (const key of ['quote', 'inputs', 'outputs', 'prefer_async']) {
      await expect(
        wallet.completeMelt(meltTxn, undefined, { extraPayload: { [key]: 'clobber' } }),
      ).rejects.toThrow(/reserved melt fields/);
    }
  });

  test('completeMelt forwards non-reserved extraPayload fields', async () => {
    const meltQuote = {
      quote: 'q-extra-ok',
      amount: Amount.from(1),
      unit: 'sat',
      request: invoice,
      state: 'UNPAID',
      fee_reserve: Amount.from(0),
    } as unknown as MeltQuoteBolt11Response;
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', async ({ request }) => {
        const body = (await request.json()) as { quote: string; fee_index?: number };
        expect(body.quote).toBe(meltQuote.quote);
        expect(body.fee_index).toBe(2);
        return HttpResponse.json({
          quote: meltQuote.quote,
          amount: meltQuote.amount,
          unit: meltQuote.unit,
          request: meltQuote.request,
          state: 'UNPAID',
          expiry: 1234567890,
          fee_reserve: meltQuote.fee_reserve,
          payment_preimage: null,
          change: [],
        });
      }),
    );

    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const meltTxn = await wallet.prepareMelt('bolt11', meltQuote, proofs);
    const res = await wallet.completeMelt(meltTxn, undefined, { extraPayload: { fee_index: 2 } });

    expect(res.quote.quote).toBe(meltQuote.quote);
  });

  test('bolt11: does not send prefer_async when preferAsync is not set', async () => {
    const meltQuote = {
      quote: 'q-async-1b',
      amount: Amount.from(1),
      unit: 'sat',
      request: invoice,
      state: 'UNPAID',
      fee_reserve: Amount.from(0),
    } as unknown as MeltQuoteBolt11Response;
    const proofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', async ({ request }) => {
        const prefer = request.headers.get('prefer');
        const body = (await request.json()) as { prefer_async?: boolean };
        expect(prefer).toBeNull();
        expect(body.prefer_async).toBeUndefined();
        return HttpResponse.json({
          quote: meltQuote.quote,
          amount: meltQuote.amount,
          unit: meltQuote.unit,
          request: meltQuote.request,
          state: 'UNPAID',
          expiry: 1234567890,
          fee_reserve: meltQuote.fee_reserve,
          payment_preimage: null,
          change: [],
        });
      }),
    );

    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const res = await wallet.meltProofsBolt11(meltQuote, proofs);
    expect(res.quote.quote).toBe(meltQuote.quote);
    expect(res.change).toHaveLength(0);
  });

  test('bolt12: does not send prefer_async when preferAsync is not set', async () => {
    const meltQuote = {
      quote: 'q-async-12b',
      state: MeltQuoteState.UNPAID,
      amount: Amount.from(1),
      fee_reserve: Amount.from(0),
      unit: 'sat',
      request: 'lno1offer...',
    } as any;
    const proofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    server.use(
      http.post(mintUrl + '/v1/melt/bolt12', async ({ request }) => {
        const prefer = request.headers.get('prefer');
        const body = (await request.json()) as { prefer_async?: boolean };
        expect(prefer).toBeNull();
        expect(body.prefer_async).toBeUndefined();
        return HttpResponse.json({
          quote: meltQuote.quote,
          amount: meltQuote.amount,
          fee_reserve: meltQuote.fee_reserve,
          unit: meltQuote.unit,
          expiry: 9999999999,
          state: 'PAID',
          request: meltQuote.request,
          change: [],
        });
      }),
    );

    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const res = await wallet.meltProofsBolt12(meltQuote, proofs);
    expect(res.quote.quote).toBe(meltQuote.quote);
    expect(res.change).toHaveLength(0);
  });

  test('bolt11: blind auth sends Blind-auth header', async () => {
    const mintInfo = {
      name: 'Testnut mint',
      pubkey: '02abc',
      version: 'Nutshell/x',
      contact: [],
      time: 0,
      nuts: {
        5: { methods: [{ method: 'bolt11', unit: 'sat' }], disabled: false },
        22: {
          bat_max_mint: 1,
          protected_endpoints: [{ method: 'POST', path: '/v1/melt/bolt11' }],
        },
      },
    };
    server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfo)));
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', async ({ request }) => {
        const prefer = request.headers.get('prefer');
        const blind = request.headers.get('blind-auth');
        expect(prefer).toBeNull();
        expect(blind).toBe('test-token');
        return HttpResponse.json({
          quote: 'q-auth-1',
          amount: 1,
          unit: 'sat',
          request: invoice,
          state: 'UNPAID',
          expiry: 1234567890,
          fee_reserve: 0,
          payment_preimage: null,
          change: [],
        });
      }),
    );

    const mockAuthProvider: AuthProvider = {
      getBlindAuthToken: vi.fn().mockResolvedValue('test-token'),
      getCAT: vi.fn().mockReturnValue(undefined),
      setCAT: vi.fn(),
    };
    const wallet = new Wallet(mintUrl, { unit, authProvider: mockAuthProvider });
    await wallet.loadMint();

    const meltQuote = {
      quote: 'q-auth-1',
      amount: Amount.from(1),
      unit: 'sat',
      request: invoice,
      state: 'UNPAID',
      fee_reserve: Amount.from(0),
    } as unknown as MeltQuoteBolt11Response;
    const proofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    const res = await wallet.meltProofsBolt11(meltQuote, proofs);
    expect(res.quote.quote).toBe('q-auth-1');
  });

  test('bolt12: blind auth sends Blind-auth header', async () => {
    const mintInfo = {
      name: 'Testnut mint',
      pubkey: '02abc',
      version: 'Nutshell/x',
      contact: [],
      time: 0,
      nuts: {
        5: { methods: [{ method: 'bolt12', unit: 'sat' }], disabled: false },
        22: {
          bat_max_mint: 1,
          protected_endpoints: [{ method: 'POST', path: '/v1/melt/bolt12' }],
        },
      },
    };
    server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfo)));
    server.use(
      http.post(mintUrl + '/v1/melt/bolt12', async ({ request }) => {
        const prefer = request.headers.get('prefer');
        const blind = request.headers.get('blind-auth');
        expect(prefer).toBeNull();
        expect(blind).toBe('test-token');
        return HttpResponse.json({
          quote: 'q-auth-12',
          amount: 1,
          fee_reserve: 0,
          unit: 'sat',
          expiry: 9999999999,
          state: 'PAID',
          request: 'lno1offer...',
          change: [],
        });
      }),
    );

    const mockAuthProvider: AuthProvider = {
      getBlindAuthToken: vi.fn().mockResolvedValue('test-token'),
      getCAT: vi.fn().mockReturnValue(undefined),
      setCAT: vi.fn(),
    };
    const wallet = new Wallet(mintUrl, { unit, authProvider: mockAuthProvider });
    await wallet.loadMint();

    const meltQuote = {
      quote: 'q-auth-12',
      amount: Amount.from(1),
      unit: 'sat',
      state: MeltQuoteState.UNPAID,
      request: 'lno1offer...',
    } as any;
    const proofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    const res = await wallet.meltProofsBolt12(meltQuote, proofs);
    expect(res.quote.quote).toBe('q-auth-12');
  });
});

describe('bolt11 melt quote amount validation', () => {
  const meltQuoteJson = (amount: number, request: string) => ({
    quote: 'melt-amt',
    amount,
    fee_reserve: 2,
    unit: 'sat',
    request,
    state: 'UNPAID',
    expiry: 1673972705,
    payment_preimage: null,
  });

  test('createMeltQuoteBolt11 rejects a quote naming a different invoice', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json(meltQuoteJson(2000, 'lnbc20u1elsewhere')),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMeltQuoteBolt11(invoice)).rejects.toThrow(
      /different payment request/i,
    );
  });

  test('createMeltQuoteBolt11 accepts a quote echoing the invoice in upper case', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json(meltQuoteJson(2000, invoice.toUpperCase())),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMeltQuoteBolt11(invoice);
    expect(quote.amount.toBigInt()).toBe(2000n);
  });

  test('createMeltQuoteBolt11 rejects a quote charging more than the invoice', async () => {
    server.use(
      http.post(
        mintUrl + '/v1/melt/quote/bolt11',
        () => HttpResponse.json(meltQuoteJson(2001, invoice)), // fixture invoice asks for 2,000 sat
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMeltQuoteBolt11(invoice)).rejects.toThrow(
      /exceeds the requested amount/i,
    );
  });

  test('createMeltQuoteBolt11 accepts a quote matching the invoice', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json(meltQuoteJson(2000, invoice)),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMeltQuoteBolt11(invoice);
    expect(quote.amount.toBigInt()).toBe(2000n);
  });

  test('createMeltQuoteBolt11 allows rounding a sub-sat invoice up to the next sat', async () => {
    const subSat = 'lnbc15000p1pfake'; // 1,500 msat
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json(meltQuoteJson(2, subSat)),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMeltQuoteBolt11(subSat)).resolves.toBeDefined();
  });

  test('createMeltQuoteBolt11 rejects rounding beyond the next sat', async () => {
    const subSat = 'lnbc15000p1pfake'; // 1,500 msat
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json(meltQuoteJson(3, subSat)),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMeltQuoteBolt11(subSat)).rejects.toThrow(
      /exceeds the requested amount/i,
    );
  });

  test('createMeltQuoteBolt11 bounds an amountless invoice by the caller millisat amount', async () => {
    const amountless = 'lnbc1pfake';
    server.use(
      http.post(
        mintUrl + '/v1/melt/quote/bolt11',
        () => HttpResponse.json(meltQuoteJson(6, amountless)), // caller authorized 5,000 msat = 5 sat
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMeltQuoteBolt11(amountless, 5000)).rejects.toThrow(
      /exceeds the requested amount/i,
    );
  });

  test('createMultiPathMeltQuote rejects a quote charging more than the partial amount', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({
          ...mintInfoResp,
          nuts: { ...mintInfoResp.nuts, 15: { methods: [{ method: 'bolt11', unit: 'sat' }] } },
        }),
      ),
      http.post(
        mintUrl + '/v1/melt/quote/bolt11',
        () => HttpResponse.json(meltQuoteJson(2, invoice)), // partial of 1,000 msat allows at most 1 sat
      ),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await expect(wallet.createMultiPathMeltQuote(invoice, 1000)).rejects.toThrow(
      /exceeds the requested amount/i,
    );
  });

  test('checkMeltQuoteBolt11 rejects when the quote charges more than its invoice', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/melt-check-over', () =>
        HttpResponse.json({ ...meltQuoteJson(2001, invoice), quote: 'melt-check-over' }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.checkMeltQuoteBolt11('melt-check-over')).rejects.toThrow(
      /exceeds the requested amount/i,
    );
  });

  test('checkMeltQuoteBolt11 rejects an unreadable invoice in the response', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/melt-check-junk', () =>
        HttpResponse.json({ ...meltQuoteJson(1, 'not-an-invoice'), quote: 'melt-check-junk' }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.checkMeltQuoteBolt11('melt-check-junk')).rejects.toThrow(/bolt11 invoice/i);
  });

  test('checkMeltQuoteBolt11 keeps the quote id out of the log on an unreadable invoice', async () => {
    const quote = '019a2b3c-4d5e-7f80-9abc-def012345678';
    server.use(
      http.get(mintUrl + `/v1/melt/quote/bolt11/${quote}`, () =>
        HttpResponse.json({ ...meltQuoteJson(1, 'not-an-invoice'), quote }),
      ),
    );
    const error = vi.fn();
    const wallet = new Wallet(mint, {
      unit,
      logger: { error, warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn(), log: vi.fn() },
    });
    await wallet.loadMint();

    await expect(wallet.checkMeltQuoteBolt11(quote)).rejects.toThrow(/bolt11 invoice/i);
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain(quote);
  });

  test('checkMeltQuoteBolt11 accepts an amountless invoice in the response', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/melt-check-amountless', () =>
        HttpResponse.json({ ...meltQuoteJson(5, 'lnbc1pfake'), quote: 'melt-check-amountless' }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.checkMeltQuoteBolt11('melt-check-amountless')).resolves.toBeDefined();
  });
});
