import { randomBytes } from '@noble/hashes/utils.js';
import { HttpResponse, http } from 'msw';
import { test, describe, expect, vi } from 'vitest';

import { Wallet, Amount, type Proof } from '../../src';
import { PUBKEYS } from '../consts';

import {
  useTestServer,
  mint,
  unit,
  dummyKeysResp,
  dummyKeysetResp,
  mintUrl,
  mintInfoResp,
  logger,
} from './_setup';

const server = useTestServer();

describe('Restoring deterministic proofs', () => {
  test('Batch restore treats a batch of zero-value signatures as occupied', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const mockRestore = vi
      .spyOn(wallet, 'restore')
      .mockImplementation(
        async (start): Promise<{ proofs: Proof[]; lastCounterWithSignature?: number }> => {
          // first batch: signed, but every signature is zero-value
          if (start === 0) return { proofs: [], lastCounterWithSignature: 5 };
          if (start === 50)
            return { proofs: Array(3).fill(1) as Proof[], lastCounterWithSignature: 52 };
          return { proofs: [] };
        },
      );
    const res = await wallet.batchRestore(100, 50);
    expect(res.proofs).toHaveLength(3);
    expect(res.lastCounterWithSignature).toBe(52);
    mockRestore.mockClear();
  });

  test('Batch restore keeps scanning the keyset it started on', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const bound = wallet.keysetId;
    const mockRestore = vi.spyOn(wallet, 'restore').mockImplementation(async () => {
      // a keychain repair inside restore() can rebind an auto-bound wallet mid-scan
      (wallet as unknown as { _boundKeysetId: string })._boundKeysetId = '009a1f293253e41e';
      return { proofs: [] };
    });
<<<<<<< HEAD
    await wallet.batchRestore(100, 50);
    expect(mockRestore.mock.calls.length).toBeGreaterThan(1);
    expect(mockRestore.mock.calls.every((c) => c[2]?.keysetId === bound)).toBe(true);
    mockRestore.mockClear();
=======
    await wallet.batchRestore({ gapLimit: 100, batchSize: 50 });
    expect(scan.mock.calls.length).toBeGreaterThan(1);
    expect(scan.mock.calls.every((c) => c[2] === bound)).toBe(true);
  });

  test('batchRestore reports progress after each wave', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    stubScan(wallet, (start) => (start === 0 ? found(2, 0) : empty));
    const seen: Array<{ keysetId: string; counter: number; proofs: number }> = [];
    await wallet.batchRestore({ gapLimit: 100, batchSize: 50, onProgress: (p) => seen.push(p) });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((p) => p.keysetId === wallet.keysetId)).toBe(true);
    expect(seen[seen.length - 1].proofs).toBe(2);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].counter).toBeGreaterThan(seen[i - 1].counter);
    }
  });

  test('a proof state outside NUT-07 fails the scan before anything is restored', async () => {
    let restoreCalls = 0;
    server.use(
      http.post(mintUrl + '/v1/checkstate', async ({ request }) => {
        const { Ys } = (await request.json()) as { Ys: string[] };
        return HttpResponse.json({ states: Ys.map((Y) => ({ Y, state: 1, witness: null })) });
      }),
      http.post(mintUrl + '/v1/restore', () => {
        restoreCalls++;
        return HttpResponse.json({ outputs: [], signatures: [] });
      }),
    );
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64), logger });
    await wallet.loadMint();
    const scan = (wallet as unknown as { restoreUnspent: Scan }).restoreUnspent.bind(wallet);
    await expect(scan(0, 3)).rejects.toThrow('Invalid response from mint');
    expect(restoreCalls).toBe(0);
  });

  test('a range signed only at zero value counts as used but yields no proofs', async () => {
    const VALID_POINT = '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422';
    server.use(
      http.post(mintUrl + '/v1/checkstate', async ({ request }) => {
        const { Ys } = (await request.json()) as { Ys: string[] };
        return HttpResponse.json({
          states: Ys.map((Y) => ({ Y, state: CheckStateEnum.UNSPENT, witness: null })),
        });
      }),
      http.post(mintUrl + '/v1/restore', async ({ request }) => {
        const body = (await request.json()) as { outputs: unknown[] };
        // every counter issued, but as a NUT-08 blank the mint signed at zero and did not omit
        return HttpResponse.json({
          outputs: body.outputs,
          signatures: body.outputs.map(() => ({
            id: dummyKeysResp.keysets[0].id,
            amount: 0,
            C_: VALID_POINT,
          })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64), logger });
    await wallet.loadMint();
    const scan = (wallet as unknown as { restoreUnspent: Scan }).restoreUnspent.bind(wallet);
    expect(await scan(0, 3)).toEqual({ proofs: [], lastCounterWithSignature: 2, used: true });

    // every local loop of a scan batch (derive, hash to Y, blind, unblind) yields on the batch's budget
    const loops = vi.spyOn(chunked, 'mapInChunks');
    try {
      const scanWith = (
        wallet as unknown as {
          restoreUnspent: (s: number, c: number, k?: string, o?: { budgetMs?: number }) => unknown;
        }
      ).restoreUnspent.bind(wallet);
      await scanWith(0, 3, undefined, { budgetMs: 7 });
      expect(loops.mock.calls).toHaveLength(4);
      expect(loops.mock.calls.every(([, , o]) => o?.budgetMs === 7)).toBe(true);
    } finally {
      loops.mockRestore();
    }
  });

  test('batches in flight share one yield budget', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const scan = stubScan(wallet, () => empty);
    await wallet.batchRestore({ keysetId: `02${'ab'.repeat(32)}`, gapLimit: 1 });
    // two BLS batches in flight, so each gets half the budget
    const opts = scan.mock.calls[0][3] as unknown as { budgetMs: number };
    expect(opts.budgetMs).toBe(YIELD_BUDGET_MS / 2);
>>>>>>> dfe81af (fix(mint): reject a proof state entry outside NUT-07 (#1781))
  });

  test('Batch restore', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    let rounds = 0;
    const mockRestore = vi
      .spyOn(wallet, 'restore')
      .mockImplementation(async (): Promise<{ proofs: Proof[] }> => {
        if (rounds === 0) {
          rounds++;
          return { proofs: Array(21).fill(1) as Proof[] };
        }
        rounds++;
        return { proofs: [] };
      });
    const { proofs: restoredProofs } = await wallet.batchRestore();
    expect(restoredProofs.length).toBe(21);
    expect(mockRestore).toHaveBeenCalledTimes(2);
    mockRestore.mockClear();
  });
  test('Batch restore with custom values', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    let rounds = 0;
    const mockRestore = vi
      .spyOn(wallet, 'restore')
      .mockImplementation(
        async (): Promise<{ proofs: Proof[]; lastCounterWithSignature?: number }> => {
          if (rounds === 0) {
            rounds++;
            return { proofs: Array(42).fill(1) as Proof[], lastCounterWithSignature: 41 };
          }
          rounds++;
          return { proofs: [] };
        },
      );
    const { proofs: restoredProofs, lastCounterWithSignature } = await wallet.batchRestore(
      100,
      50,
      0,
    );
    expect(restoredProofs.length).toBe(42);
    expect(mockRestore).toHaveBeenCalledTimes(3);
    expect(lastCounterWithSignature).toBe(41);
    mockRestore.mockClear();
  });
});

describe('batchRestore arguments', () => {
  test.each([
    ['an unbounded gapLimit', Infinity, 50],
    ['a zero gapLimit', 0, 50],
    ['a fractional gapLimit', 2.5, 50],
    ['a NaN gapLimit', NaN, 50],
    ['a zero batchSize', 100, 0],
    ['a negative batchSize', 100, -5],
    ['a fractional batchSize', 100, 0.5],
    ['an unbounded batchSize', 100, Infinity],
  ])('rejects %s without scanning', async (_, gapLimit, batchSize) => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const mockRestore = vi.spyOn(wallet, 'restore').mockResolvedValue({ proofs: [] });
    await expect(wallet.batchRestore(gapLimit, batchSize)).rejects.toThrow(
      /must be positive integers/,
    );
    expect(mockRestore).not.toHaveBeenCalled();
  });
});

describe('restore', () => {
  test('sends zero-amount blanks and maps signatures to proofs', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(32), logger });
    await wallet.loadMint();
    interface RestoreBody {
      outputs: unknown[];
    }
    let seenBody: RestoreBody = { outputs: [] };

    // valid compressed secp point (any well-formed 33-byte point will do)
    const VALID_POINT = '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422';

    server.use(
      http.post(mintUrl + '/v1/restore', async ({ request }) => {
        const body = (await request.json()) as RestoreBody;
        seenBody = body;

        // echo outputs, return one signature per output
        return HttpResponse.json({
          outputs: body.outputs,
          signatures: body.outputs.map(() => ({
            id: dummyKeysResp.keysets[0].id,
            amount: 1, // any existing key amount is fine (dummyKeysResp has 1 & 2)
            C_: VALID_POINT, // valid point so OutputData.toProof() doesn't choke
          })),
        });
      }),
    );

    const res = await wallet.restore(0, 3);

    // request assertions
    expect(Array.isArray(seenBody.outputs)).toBe(true);
    expect(seenBody.outputs).toHaveLength(3);
    expect(seenBody.outputs.every((o: any) => o.amount === 0)).toBe(true);

    // response shape is OK and produced proofs
    expect(Array.isArray(res.proofs)).toBe(true);
    expect(res.proofs.length).toBeGreaterThan(0);
    // proofs should be of amount 1 because we overprinted 1 in the signatures
    expect(res.proofs.every((p) => p.amount.equals(Amount.from(1)))).toBe(true);
  });

  test('splits a range wider than max_array_length into requests the mint accepts', async () => {
    const VALID_POINT = '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422';
    const sizes: number[] = [];
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({ ...mintInfoResp, max_array_length: 4 }),
      ),
      http.post(mintUrl + '/v1/restore', async ({ request }) => {
        const { outputs } = (await request.json()) as { outputs: unknown[] };
        if (outputs.length > 4) return HttpResponse.json({ detail: 'too many' }, { status: 400 });
        sizes.push(outputs.length);
        // only the second output of the second request was ever signed: counter 5 + 4 + 1
        const hit = sizes.length === 2 ? [outputs[1]] : [];
        return HttpResponse.json({
          outputs: hit,
          signatures: hit.map(() => ({
            id: dummyKeysResp.keysets[0].id,
            amount: 1,
            C_: VALID_POINT,
          })),
        });
      }),
    );
    const wallet = new Wallet(mintUrl, { unit, bip39seed: randomBytes(64), logger });
    await wallet.loadMint();

    const res = await wallet.restore(5, 10);

    expect(sizes).toEqual([4, 4, 2]);
    expect(res.proofs).toHaveLength(1);
    expect(res.lastCounterWithSignature).toBe(10);
  });

  test('unblinds restore signatures with the keyset they name and skips zero-value ones', async () => {
    const VALID_POINT = '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422';
    const keysetB = { id: '009a1f293253e41e', unit: 'sat', active: true, input_fee_ppk: 0 };
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({ keysets: [...dummyKeysetResp.keysets, keysetB] }),
      ),
      http.get(mintUrl + '/v1/keys/009a1f293253e41e', () =>
        HttpResponse.json({ keysets: [{ ...keysetB, keys: PUBKEYS }] }),
      ),
      http.post(mintUrl + '/v1/restore', async ({ request }) => {
        const body = (await request.json()) as { outputs: unknown[] };
        // counter 0 on the scanned keyset, counter 1 signed at zero under a keyset the wallet
        // has never heard of (no keys are needed for it), counter 2 on keyset B
        return HttpResponse.json({
          outputs: body.outputs,
          signatures: body.outputs.map((_, i) => ({
            id: i === 2 ? keysetB.id : i === 1 ? 'aaaaaaaaaaaaaaaa' : dummyKeysResp.keysets[0].id,
            amount: i === 1 ? 0 : 1,
            C_: VALID_POINT,
          })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(32), logger });
    await wallet.loadMint();

    const res = await wallet.restore(0, 3);

    expect(res.proofs.map((p) => p.id)).toEqual([dummyKeysResp.keysets[0].id, keysetB.id]);
    expect(res.lastCounterWithSignature).toBe(2);
  });
});
