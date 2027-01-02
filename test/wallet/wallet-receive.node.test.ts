import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';
import { HttpResponse, http } from 'msw';
import { test, describe, expect, vi } from 'vitest';

import {
  Wallet,
  getDecodedToken,
  getEncodedTokenBinary,
  OutputData,
  Amount,
  UnknownKeysetError,
  type AmountLike,
  type HasKeysetKeys,
  type ProofLike,
  createHTLCHash,
  createHTLCsecret,
  getPubKeyFromPrivKey,
} from '../../src';
import { createBlindSignature, pointFromHex } from '../../src/crypto/curve_secp';
import { hashToCurveHexForKeyset } from '../../src/crypto/curves';
import { createDLEQProof } from '../../src/crypto/NUT12';
import { deriveKeysetId } from '../../src/utils';
import { PUBKEYS } from '../consts';

import { mint, unit, token3sat, mintUrl, logger, useTestServer } from './_setup';

const server = useTestServer();

describe('receive', () => {
  const tokenInput =
    'cashuBo2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdGF0gaJhaUgAvQM1Wd4n0GFwgaNhYQFhc3hAMDFmOTEwNmQxNWMwMWI5NDBjOThlYTdlOTY4YTA2ZTNhZjY5NjE4ZWRiOGJlOGU1MWI1MTJkMDhlOTA3OTIxNmFjWCEC-F3YSw-EGENmy2kUYQavfA8m8u4K0oej5fqFJSi7Kd8';

  test('receive Proof[] - happy path', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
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

    const proofs = await wallet.receive([
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '407915bc212be61a77e3e6d2aeb4c727980bda51cd06a6afc29e2861768a7837',
        C: '02bc9097997d81afb2cc7346b5e4345a9346bd2a506eb7958598a72f0cf85163ea',
      },
    ]);
    expect(proofs).toHaveLength(1);
    expect(proofs[0].id).toBe('00bd033559de27d0');
  });

  test('receive ProofLike[] from JSON.parse - happy path', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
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

    const storedProofs = JSON.parse(
      JSON.stringify([
        {
          id: '00bd033559de27d0',
          amount: Amount.from(1),
          secret: '407915bc212be61a77e3e6d2aeb4c727980bda51cd06a6afc29e2861768a7837',
          C: '02bc9097997d81afb2cc7346b5e4345a9346bd2a506eb7958598a72f0cf85163ea',
        },
      ]),
    ) as ProofLike[];

    const proofs = await wallet.receive(storedProofs);
    expect(proofs).toHaveLength(1);
    expect(proofs[0].id).toBe('00bd033559de27d0');
  });

  test.each([
    JSON.stringify({ signatures: ['00'.repeat(64)] }),
    JSON.stringify({
      leaf: '00',
      control: { K: `02${'00'.repeat(32)}`, path: [] },
      signatures: ['00'.repeat(64)],
    }),
  ])('drops an incoming v3 witness before building the receive swap', async (witness) => {
    const secret = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const mintKey = hexToBytes('00'.repeat(31) + '02');
    const keys = { '1': bytesToHex(getPubKeyFromPrivKey(mintKey)) };
    const id = deriveKeysetId(keys, { versionByte: 2, unit, input_fee_ppk: 0 });
    const keyset = {
      id,
      unit,
      active: true,
      input_fee_ppk: 0,
      final_expiry: null,
      keys,
    };
    server.use(
      http.get(mintUrl + '/v1/keysets', () => HttpResponse.json({ keysets: [keyset] })),
      http.get(mintUrl + '/v1/keys', () => HttpResponse.json({ keysets: [keyset] })),
      http.get(mintUrl + '/v1/keys/' + id, () => HttpResponse.json({ keysets: [keyset] })),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const proof = {
      id,
      amount: Amount.from(1),
      secret,
      C: pointFromHex(hashToCurveHexForKeyset(secret, id)).multiply(2n).toHex(true),
      witness,
      spend_info: { k: '00'.repeat(31) + '01' },
    };

    const preview = await wallet.prepareSwapToReceive([proof]);

    expect(preview.inputs[0].witness).toBeUndefined();
    expect(proof.witness).toBe(witness);
  });

  describe('v3 receive against a signing mint', () => {
    // A mint that signs each output with its key and, unless told not to, the DLEQ.
    const secret = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const mintKey = hexToBytes('00'.repeat(31) + '02');
    const keys = { '1': bytesToHex(getPubKeyFromPrivKey(mintKey)) };
    const id = deriveKeysetId(keys, { versionByte: 2, unit, input_fee_ppk: 0 });
    const keyset = { id, unit, active: true, input_fee_ppk: 0, final_expiry: null, keys };
    type SwapBody = {
      inputs: Array<{ secret: string; witness?: string; dleq?: unknown; spend_info?: unknown }>;
      outputs: Array<{ amount: number; id: string; B_: string }>;
    };
    const bodies: SwapBody[] = [];

    const serve = (withDleq: boolean) => {
      bodies.length = 0;
      server.use(
        http.get(mintUrl + '/v1/keysets', () => HttpResponse.json({ keysets: [keyset] })),
        http.get(mintUrl + '/v1/keys', () => HttpResponse.json({ keysets: [keyset] })),
        http.get(mintUrl + '/v1/keys/' + id, () => HttpResponse.json({ keysets: [keyset] })),
        http.post(mintUrl + '/v1/swap', async ({ request }) => {
          const body = (await request.json()) as SwapBody;
          bodies.push(body);
          const signatures = body.outputs.map((o) => {
            const B_ = pointFromHex(o.B_);
            const { e, s } = createDLEQProof(B_, mintKey);
            return {
              id: o.id,
              amount: o.amount,
              C_: createBlindSignature(B_, mintKey, o.id).C_.toHex(true),
              ...(withDleq && { dleq: { e: bytesToHex(e), s: bytesToHex(s) } }),
            };
          });
          return HttpResponse.json({ signatures });
        }),
        http.post(mintUrl + '/v1/restore', async ({ request }) => {
          const { outputs } = (await request.json()) as { outputs: SwapBody['outputs'] };
          const signatures = outputs.map((o) => {
            const B_ = pointFromHex(o.B_);
            const { e, s } = createDLEQProof(B_, mintKey);
            return {
              id: o.id,
              amount: 1,
              C_: createBlindSignature(B_, mintKey, o.id).C_.toHex(true),
              ...(withDleq && { dleq: { e: bytesToHex(e), s: bytesToHex(s) } }),
            };
          });
          return HttpResponse.json({ outputs, signatures });
        }),
      );
    };
    const bearer = () => ({
      id,
      amount: Amount.from(1),
      secret,
      C: pointFromHex(hashToCurveHexForKeyset(secret, id)).multiply(2n).toHex(true),
      spend_info: { k: '00'.repeat(31) + '01' },
    });

    test('signs the input, verifies each DLEQ and keeps it on the new proof', async () => {
      serve(true);
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const [proof] = await wallet.receive([bearer()]);

      expect(proof.id).toBe(id);
      expect(proof.C).toMatch(/^0[23][0-9a-f]{64}$/);
      expect(proof.dleq?.r).toBeDefined();
      expect(proof.spend_info?.k).toBeDefined();
      // The new proof's signature is the mint key times the hash of its raw secret bytes.
      expect(proof.C).toBe(
        pointFromHex(hashToCurveHexForKeyset(proof.secret, id)).multiply(2n).toHex(true),
      );
      // The mint saw a witnessed input with the wallet-side fields stripped.
      const [input] = bodies[0].inputs;
      expect(input.dleq).toBeUndefined();
      expect(input.spend_info).toBeUndefined();
      expect(JSON.parse(input.witness!).signatures).toHaveLength(1);
    });

    test('keeps a v3 signature that arrives without its DLEQ, with a warning', async () => {
      serve(false);
      const warn = vi.spyOn(logger, 'warn');
      const wallet = new Wallet(mint, { unit, logger });
      await wallet.loadMint();

      const [proof] = await wallet.receive([bearer()]);

      expect(proof.dleq).toBeUndefined();
      expect(proof.C).toBe(
        pointFromHex(hashToCurveHexForKeyset(proof.secret, id)).multiply(2n).toHex(true),
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/v3 signature without a DLEQ proof/),
        expect.objectContaining({ keysetId: id }),
      );
      warn.mockRestore();
    });

    test('restore applies the same rule to a replayed signature with no DLEQ', async () => {
      serve(false);
      const seed = hexToBytes('11'.repeat(64));
      const warn = vi.spyOn(logger, 'warn');
      const lenient = new Wallet(mint, { unit, logger, bip39seed: seed });
      await lenient.loadMint();
      const { proofs } = await lenient.restore(0, 2, { keysetId: id });
      expect(proofs).toHaveLength(2);
      expect(proofs.every((p) => p.dleq === undefined)).toBe(true);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/v3 signature without a DLEQ proof/),
        expect.objectContaining({ keysetId: id }),
      );
      warn.mockRestore();

      const strict = new Wallet(mint, { unit, bip39seed: seed, requireSigDleq: true });
      await strict.loadMint();
      await expect(strict.restore(0, 2, { keysetId: id })).rejects.toThrow(
        /v3 signature without DLEQ proof/,
      );
    });

    test('requireSigDleq refuses it, whether or not the mint advertises NUT-12', async () => {
      serve(false);
      const wallet = new Wallet(mint, { unit, requireSigDleq: true });
      await wallet.loadMint();

      await expect(wallet.receive([bearer()])).rejects.toThrow(/v3 signature without DLEQ proof/);
    });
  });

  test('receive Proof[] - unknown keyset ID throws', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // Fully unknown keyset id: ensureOperableKeysets repairs the snapshot (still unmocked
    // beyond the default handlers) and reports it as an UnknownKeysetError, not a plain
    // unit-mismatch rejection.
    await expect(
      wallet.receive([
        {
          id: 'deadbeefdeadbeef',
          amount: Amount.from(1),
          secret: '407915bc212be61a77e3e6d2aeb4c727980bda51cd06a6afc29e2861768a7837',
          C: '02bc9097997d81afb2cc7346b5e4345a9346bd2a506eb7958598a72f0cf85163ea',
        },
      ]),
    ).rejects.toThrow(UnknownKeysetError);
  });

  test('receive Proof[] - wrong-unit keyset ID throws', async () => {
    // Known but keyless usd keyset: ensureOperableKeysets must not spend a /v1/keys/{id} request
    // resolving a foreign-unit id before the unit check gets a chance to reject it.
    const usdKeysetId = '009a1f293253e41e';
    let usdKeysRequests = 0;
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [
            { id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 0 },
            { id: usdKeysetId, unit: 'usd', active: true, input_fee_ppk: 0 },
          ],
        }),
      ),
      http.get(mintUrl + '/v1/keys/' + usdKeysetId, () => {
        usdKeysRequests++;
        return HttpResponse.json({ keysets: [{ id: usdKeysetId, unit: 'usd', keys: PUBKEYS }] });
      }),
    );
    const wallet = new Wallet(mint, { unit }); // sat wallet
    await wallet.loadMint();

    // usdKeysetId is in the chain but belongs to usd — sat wallet should reject it
    await expect(
      wallet.receive([
        {
          id: usdKeysetId,
          amount: Amount.from(1),
          secret: '407915bc212be61a77e3e6d2aeb4c727980bda51cd06a6afc29e2861768a7837',
          C: '02bc9097997d81afb2cc7346b5e4345a9346bd2a506eb7958598a72f0cf85163ea',
        },
      ]),
    ).rejects.toThrow('is not a sat keyset from this mint');
    expect(usdKeysRequests).toBe(0); // foreign-unit keyless id: no key fetch attempted
  });

  test('test receive token from wrong mint', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // Token from http://localhost/Bitcoin:3338
    const foreignToken =
      'cashuBo2FteB1odHRwOi8vbG9jYWxob3N0L0JpdGNvaW46MzMzOGF1Y3NhdGF0gaJhaUgAvQM1Wd4n0GFwgaNhYQFhc3hAMDFmOTEwNmQxNWMwMWI5NDBjOThlYTdlOTY4YTA2ZTNhZjY5NjE4ZWRiOGJlOGU1MWI1MTJkMDhlOTA3OTIxNmFjWCEC-F3YSw-EGENmy2kUYQavfA8m8u4K0oej5fqFJSi7Kd8';
    await expect(wallet.receive(foreignToken)).rejects.toThrow('Token belongs to a different mint');
  });

  test('test receive token with wrong unit', async () => {
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    // Token in usd
    const foreignToken =
      'cashuBo2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3VzZGF0gaJhaUgAvQM1Wd4n0GFwgaNhYQFhc3hAMDFmOTEwNmQxNWMwMWI5NDBjOThlYTdlOTY4YTA2ZTNhZjY5NjE4ZWRiOGJlOGU1MWI1MTJkMDhlOTA3OTIxNmFjWCEC-F3YSw-EGENmy2kUYQavfA8m8u4K0oej5fqFJSi7Kd8';
    await expect(wallet.receive(foreignToken)).rejects.toThrow('Token is not in wallet unit');
  });

  test('receive keeps proofs out of the log for a zero-value token', async () => {
    const error = vi.fn();
    const wallet = new Wallet(mint, {
      unit,
      logger: { error, warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn(), log: vi.fn() },
    });
    await wallet.loadMint();
    const secret = 'zero-value-proof-secret';
    const proofs = [{ id: '00bd033559de27d0', amount: 0, secret, C: '02'.padEnd(66, '0') }];

    await expect(wallet.receive(proofs)).rejects.toThrow('Token contains no proofs');
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
  });

  test('receive refuses an oversized proof list before any keyset repair', async () => {
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();
    const fetchKeysets = vi.spyOn(wallet.mint, 'getKeySets');
    // Distinct unknown ids: on its own each would ask the mint for a keyset refresh.
    const proofs = Array.from({ length: 10_001 }, (_, i) => ({
      id: `00${i.toString(16).padStart(14, '0')}`,
      amount: 1,
      secret: `s${i}`,
      C: '02'.padEnd(66, '0'),
    }));

    await expect(wallet.receive(proofs)).rejects.toThrow('Token contains too many proofs: 10001');
    expect(fetchKeysets).not.toHaveBeenCalled();
  });

  test('test receive token with unsanitized mint url', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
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

    // Token from http://localhost:3338/ (<-- has trailing slash)
    const unsanitizedToken =
      'cashuBo2Ftdmh0dHA6Ly9sb2NhbGhvc3Q6MzMzOC9hdWNzYXRhdIGiYWlIAL0DNVneJ9BhcIGjYWEBYXN4QDAxZjkxMDZkMTVjMDFiOTQwYzk4ZWE3ZTk2OGEwNmUzYWY2OTYxOGVkYjhiZThlNTFiNTEyZDA4ZTkwNzkyMTZhY1ghAvhd2EsPhBhDZstpFGEGr3wPJvLuCtKHo-X6hSUouynf';
    const proofs = await wallet.receive(unsanitizedToken);

    expect(proofs).toHaveLength(1);
    expect(proofs).toMatchObject([{ amount: Amount.from(1), id: '00bd033559de27d0' }]);
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });

  test('test receive encoded token', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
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

    const proofs = await wallet.receive(tokenInput);

    expect(proofs).toHaveLength(1);
    expect(proofs).toMatchObject([{ amount: Amount.from(1), id: '00bd033559de27d0' }]);
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });

  test('test receive raw token', async () => {
    const decodedInput = getDecodedToken(tokenInput, ['z32vUtKgNCm1']);
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0', // wallet's active keyset, matching the swap outputs
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
          ],
        });
      }),
    );

    const wallet = new Wallet(mint);
    await wallet.loadMint();

    const proofs = await wallet.receive(decodedInput);

    expect(proofs).toHaveLength(1);
    expect(proofs).toMatchObject([{ amount: Amount.from(1), id: '00bd033559de27d0' }]);
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });
  test('test receive custom split', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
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

    const proofs = await wallet.receive(
      token3sat,
      {},
      { type: 'random', denominations: [1, 1, 1] },
    );

    expect(proofs).toHaveLength(3);
    expect(proofs).toMatchObject([
      { amount: Amount.from(1), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });
  test('test receive tokens already spent', async () => {
    const msg = 'tokens already spent. Secret: asdasdasd';
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return new HttpResponse(JSON.stringify({ detail: msg }), { status: 400 });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const result = await wallet.receive(tokenInput).catch((e) => e);
    expect(result).toMatchObject({
      name: 'HttpResponseError',
      message: 'tokens already spent. Secret: asdasdasd',
      status: 400,
    });
  });

  test('test receive could not verify proofs', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return new HttpResponse(JSON.stringify({ code: 0, error: 'could not verify proofs.' }), {
          status: 400,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const result = await wallet.receive(tokenInput).catch((e) => e);
    expect(result).toMatchObject({
      name: 'HttpResponseError',
      message: 'could not verify proofs.',
      status: 400,
    });
  });
  test('test receive deterministic - autocounter', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
          ],
        });
      }),
    );
    const seed = hexToBytes(
      'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
    );
    const wallet = new Wallet(mint, { unit, bip39seed: seed });
    await wallet.loadMint();

    const proofs = await wallet.receive(token3sat, {}, { type: 'deterministic', counter: 0 });
    expect(proofs).toHaveLength(2);
    expect(proofs).toMatchObject([
      { amount: Amount.from(2), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(proofs[0].secret).toBe(
      '8e0ad268631046765b570f85fe0951710c6e0e13c81b3df50ddfee21d235d132', // counter:0
    );
    expect(proofs[1].secret).toBe(
      '0b59dbc968effd7f5ab4649c0d91ab160cbd58e3aa3490d060701f44dd62e52c', // counter:1
    );
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);

    // get next secrets too
    const proofs2 = await wallet.receive(token3sat, {}, { type: 'deterministic', counter: 0 });
    expect(proofs2).toHaveLength(2);
    expect(proofs2).toMatchObject([
      { amount: Amount.from(2), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(proofs2[0].secret).toBe(
      'c756ae91cf316eaa4b845edcca35f04ee9d1732c10e7205b0ef30123bcbbc1b8', // counter:2
    );
    expect(proofs2[1].secret).toBe(
      '7ceefb4d471163bd155649285c140e7647be996d1d38d4b02a9ff92bfb424cbf', // counter:3
    );
    expect(/[0-9a-f]{64}/.test(proofs2[0].C)).toBe(true);

    // get next secrets too
    const proofs3 = await wallet.receive(token3sat, {}, { type: 'deterministic', counter: 0 });
    expect(proofs3).toHaveLength(2);
    expect(proofs3).toMatchObject([
      { amount: Amount.from(2), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(proofs3[0].secret).toBe(
      'f6305874d89704b77de6fcf94c796cd274154cdbf824d35cbc72bfdc6ed60414', // counter:4
    );
    expect(proofs3[1].secret).toBe(
      'c3cad2ac3da43f84995a7ea362bd5509a992ef3684c151f5f3945b1a1f026efd', // counter:5
    );
    expect(/[0-9a-f]{64}/.test(proofs3[0].C)).toBe(true);
  });
  test('test receive deterministic - defined counter', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
          ],
        });
      }),
    );
    const seed = hexToBytes(
      'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
    );
    const wallet = new Wallet(mint, { unit, bip39seed: seed });
    await wallet.loadMint();

    const proofs = await wallet.receive(token3sat, {}, { type: 'deterministic', counter: 5 });
    expect(proofs).toHaveLength(2);
    expect(proofs).toMatchObject([
      { amount: Amount.from(2), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(proofs[0].secret).toBe(
      'c3cad2ac3da43f84995a7ea362bd5509a992ef3684c151f5f3945b1a1f026efd', // counter:5
    );
    expect(proofs[1].secret).toBe(
      'bd31ac247f79cc72c0c6ba2793a44d006c57fd98ff4a982e357e48c12cf47f02', // counter:6
    );
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
  });

  test('test receive p2pk', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = await wallet.receive(
      token3sat,
      {},
      {
        type: 'lock',
        options: {
          mainKeys: ['0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'],
        },
      },
    );
    expect(proofs).toHaveLength(2);
    expect(proofs).toMatchObject([
      { amount: Amount.from(2), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    const allSecrets = proofs.map((d) => JSON.parse(d.secret));
    allSecrets.forEach((s) => {
      expect(s[0] === 'P2PK');
      expect(s[1].data).toBe('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
    });
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });

  test('test receive factory', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const customFactory = (amount: AmountLike, keyset: HasKeysetKeys): OutputData => {
      return OutputData.createRandomData(amount, keyset)[0];
    };
    const proofs = await wallet.receive(token3sat, {}, { type: 'factory', factory: customFactory });
    expect(proofs).toHaveLength(2);
    expect(proofs).toMatchObject([
      { amount: Amount.from(2), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });

  test('test receive custom', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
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

    const customData = OutputData.createRandomData(
      3,
      wallet.keyChain.getKeyset('00bd033559de27d0'),
      [1, 1, 1],
    );
    const proofs = await wallet.receive(token3sat, {}, { type: 'custom', data: customData });
    expect(proofs).toHaveLength(3);
    expect(proofs).toMatchObject([
      { amount: Amount.from(1), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });

  test('test receive requireDleq true throws', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.receive(token3sat, { requireDleq: true })).rejects.toThrow(
      'Token contains proofs with invalid or missing DLEQ',
    );
    // Try using a receive helper too
    await expect(wallet.receive(token3sat, { requireDleq: true })).rejects.toThrow(
      'Token contains proofs with invalid or missing DLEQ',
    );
  });

  test('decodeToken accepts a raw binary token and resolves keyset IDs like the string form', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const fromString = wallet.decodeToken(token3sat);
    const fromBytes = wallet.decodeToken(getEncodedTokenBinary(fromString));
    expect(fromBytes).toEqual(fromString);
  });

  test('test receive verifies DLEQ when present even without requireDleq (NUT-12 MUST)', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const decoded = wallet.decodeToken(token3sat);
    const tampered = {
      ...decoded,
      proofs: decoded.proofs.map((p, i) =>
        i === 0
          ? {
              ...p,
              dleq: {
                e: '00'.repeat(32),
                s: '00'.repeat(32),
                r: '00'.repeat(32),
              },
            }
          : p,
      ),
    };

    await expect(wallet.receive(tampered)).rejects.toThrow(
      'Token contains a proof with an invalid DLEQ',
    );
  });

  test('test receive proofsWeHave optimization', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', async () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const existingProofs = [
      { amount: Amount.from(2), id: '00bd033559de27d0', secret: 'test', C: 'test' },
      { amount: Amount.from(2), id: '00bd033559de27d0', secret: 'test', C: 'test' },
      { amount: Amount.from(2), id: '00bd033559de27d0', secret: 'test', C: 'test' },
    ];
    const tok = {
      mint: 'http://localhost:3338',
      proofs: [
        {
          id: '00bd033559de27d0',
          amount: Amount.from(1),
          secret: 'e7c1b76d1b31e2bca2b229d160bdf6046f33bc4570222304b65110d926f7af89',
          C: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
        },
        {
          id: '00bd033559de27d0',
          amount: Amount.from(2),
          secret: 'e8c1b76d1b31e2bca2b229d160bdf6046f33bc4570222304b65110d926f7af89',
          C: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
        },
        {
          id: '00bd033559de27d0',
          amount: Amount.from(2),
          secret: 'de55c15faefded7f9c999c3d4c62f81b0c6fe21a752fdeff6b084cf2df2f5cf3',
          C: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
        },
      ],
      unit: 'sat',
    };
    const proofs = await wallet.receive(tok, { proofsWeHave: existingProofs });
    // receiving 5 with a target count of 3, we expect three 1s, and one 2
    // as we already have the target amount of 2s
    expect(proofs).toHaveLength(4);
    expect(proofs).toMatchObject([
      { amount: Amount.from(1), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
      { amount: Amount.from(2), id: '00bd033559de27d0' },
    ]);
  });

  test('test receive privkey signing', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', async () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = await wallet.receive(token3sat, {
      privkey: '5d41402abc4b2a76b9719d911017c592',
    });
    expect(proofs).toHaveLength(2);
    expect(proofs).toMatchObject([
      { amount: Amount.from(2), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });

  test('test receive preimage stamps the HTLC witness before signing', async () => {
    let inputs: Array<{ witness?: string }> = [];
    server.use(
      http.post(mintUrl + '/v1/swap', async ({ request }) => {
        ({ inputs } = (await request.json()) as { inputs: Array<{ witness?: string }> });
        return HttpResponse.json({
          signatures: [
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
    const privkey = bytesToHex(new Uint8Array(32).fill(7));
    const pubkey = bytesToHex(getPubKeyFromPrivKey(hexToBytes(privkey)));
    const { hash, preimage } = createHTLCHash();
    const locked = {
      id: '00bd033559de27d0',
      amount: 1,
      secret: createHTLCsecret(hash, [['pubkeys', pubkey]]),
      C: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
    };

    const proofs = await wallet.receive([locked], { privkey, preimage });
    expect(proofs).toHaveLength(1);
    const witness = JSON.parse(inputs[0].witness!);
    expect(witness.preimage).toBe(preimage);
    expect(witness.signatures).toHaveLength(1);
  });

  test('test receive keysetId', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
              C_: '02de40c59d90383b8853ccf3a4b20864ac83ba758fce3d959dbb89361002e8ce47',
            },
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = await wallet.receive(token3sat, {
      keysetId: '00bd033559de27d0',
    });
    expect(proofs).toHaveLength(2);
    expect(proofs).toMatchObject([
      { amount: Amount.from(2), id: '00bd033559de27d0' },
      { amount: Amount.from(1), id: '00bd033559de27d0' },
    ]);
    expect(/[0-9a-f]{64}/.test(proofs[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(proofs[0].secret)).toBe(true);
  });
});
