import { bytesToHex } from '@noble/curves/utils.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { HttpResponse, http } from 'msw';
import { test, describe, expect, vi } from 'vitest';

import {
  Wallet,
  CheckStateEnum,
  OutputData,
  hashToCurve,
  InvalidScalarError,
  type Proof,
} from '../../src';
import { MAX_SUPPORTED_KEYSET_VERSION_BYTE } from '../../src/crypto/curves';
import * as NUT13 from '../../src/crypto/NUT13';
import { createSecretAndBlindingFactorDeriver } from '../../src/crypto/NUT13';
import * as chunked from '../../src/utils/chunked';
import { YIELD_BUDGET_MS } from '../../src/utils/chunked';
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
  type ScanResult =
    | { proofs: Proof[]; used: false }
    | { proofs: Proof[]; lastCounterWithSignature: number; used: true };
  type Scan = (
    start: number,
    count: number,
    keysetId?: string,
    opts?: { signal?: AbortSignal; budgetMs?: number },
  ) => Promise<ScanResult>;
  // The scan step is private, so stub it by name: these tests pin the geometry, which is what
  // batchRestore owns, and the step itself is covered end to end further down.
  const stubScan = (wallet: Wallet, impl: (start: number, count: number) => ScanResult) =>
    vi
      .spyOn(wallet as unknown as { restoreUnspent: Scan }, 'restoreUnspent')
      .mockImplementation(async (start, count) => impl(start, count));
  const found = (n: number, last: number): ScanResult => ({
    proofs: Array(n).fill(1) as Proof[],
    lastCounterWithSignature: last,
    used: true,
  });
  const empty: ScanResult = { proofs: [], used: false };

  test('Batch restore keeps scanning the keyset it started on', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const bound = wallet.keysetId;
    const scan = stubScan(wallet, (start) => {
      // a keychain repair inside the scan can rebind an auto-bound wallet mid-scan
      (wallet as unknown as { _boundKeysetId: string })._boundKeysetId = '009a1f293253e41e';
      return start === 0 ? found(1, 0) : empty;
    });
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
  });

  test('Batch restore', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const scan = stubScan(wallet, (start) => (start === 0 ? found(21, 20) : empty));
    const { proofs } = await wallet.batchRestore();
    expect(proofs.length).toBe(21);
    // the gap-width probe finds usage, then one two-batch wave covers the gap limit
    expect(scan).toHaveBeenCalledTimes(3);
  });
  test('Batch restore settles an unused keyset with a single gap-width probe', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const scan = stubScan(wallet, () => empty);
    const { proofs } = await wallet.batchRestore();
    expect(proofs).toEqual([]);
    // the probe is as wide as the gap limit, so one empty probe settles the keyset
    expect(scan).toHaveBeenCalledTimes(1);
  });
  test('Batch restore sizes batches by keyset kind, not by a larger advertised cap', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () => {
        return HttpResponse.json({ ...mintInfoResp, max_array_length: 4000 });
      }),
    );
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const counts: number[] = [];
    stubScan(wallet, (start, count) => {
      counts.push(count);
      return start === 0 ? found(1, 0) : empty;
    });
    await wallet.batchRestore();
    // a 300-wide probe, then 200-batches for this BIP32 keyset: the scan pays client crypto per
    // counter, so it does not follow the advertised 4000
    expect(counts).toEqual([300, 200, 200]);
  });
  test('Batch restore with custom values', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const scan = stubScan(wallet, (start) => (start === 0 ? found(42, 41) : empty));
    const { proofs, lastCounterWithSignature } = await wallet.batchRestore({
      gapLimit: 100,
      batchSize: 50,
    });
    expect(proofs.length).toBe(42);
    // a 100-wide probe finds usage, then a two-batch wave of 50 closes the gap
    expect(scan).toHaveBeenCalledTimes(3);
    expect(lastCounterWithSignature).toBe(41);
  });
  test('Batch restore recovers proofs found past the gap limit in the same wave', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    // the gap limit is reached at start 300, but the batch at 600 is already in flight in
    // the same wave; its proofs reset the gap count and are kept, not dropped.
    const scan = stubScan(wallet, (start) => {
      if (start === 0) return found(5, 4);
      if (start === 600) return found(3, 602);
      return empty;
    });
    const { proofs, lastCounterWithSignature } = await wallet.batchRestore({ batchSize: 300 });
    expect(proofs.length).toBe(8);
    expect(lastCounterWithSignature).toBe(602);
    // the find at 600 leaves 297 empty counters, so one more two-batch wave closes the gap
    expect(scan).toHaveBeenCalledTimes(5);
  });
  test('Batch restore probes the gap, then widens the wave up to the pool for a used HMAC keyset', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const calls: Array<[number, number]> = [];
    stubScan(wallet, (start, count) => {
      calls.push([start, count]);
      return start < 1500 ? found(1, start + count - 1) : empty;
    });
    // the scan step is stubbed, so the keyset only has to look like a v1 (HMAC) id: 500-batches, pool 2
    await wallet.batchRestore({ keysetId: `01${'ab'.repeat(32)}` });
    // one 300-wide probe, then waves of 1 and 2 batches while usage shows; the last batch closes the gap
    expect(calls).toEqual([
      [0, 300],
      [300, 500],
      [800, 500],
      [1300, 500],
      [1800, 500],
    ]);
  });
  test('Batch restore treats maxCounter as an inclusive ceiling and ends there', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const calls: Array<[number, number]> = [];
    stubScan(wallet, (start, count) => {
      calls.push([start, count]);
      return found(1, start + count - 1);
    });
    // gapLimit Infinity: the gap rule never fires, so only the bound can end the scan
    const { proofs } = await wallet.batchRestore({
      gapLimit: Infinity,
      batchSize: 100,
      maxCounter: 349,
    });
    // 350 counters in 100-batches; the last is clamped, nothing probes past the bound
    expect(calls).toEqual([
      [0, 100],
      [100, 100],
      [200, 100],
      [300, 50],
    ]);
    expect(proofs.length).toBe(4);
  });
});

describe('restoreAll', () => {
  // Minimal Keyset-shaped stub; only `unit` is read by restoreAll's filter.
  const ks = (unitStr: string) => ({ unit: unitStr }) as never;

  test('restores every keyset in the wallet unit and merges results', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    vi.spyOn(wallet.keyChain, 'getAllKeysetIds').mockReturnValue(['A', 'B', 'C']);
    vi.spyOn(wallet.keyChain, 'getKeyset').mockImplementation((id) =>
      id === 'C' ? ks('eur') : ks('sat'),
    );
    const batchSpy = vi.spyOn(wallet, 'batchRestore').mockImplementation(async (config) => {
      if (config?.keysetId === 'A') {
        return {
          proofs: [{ secret: 'a1' }, { secret: 'a2' }] as Proof[],
          lastCounterWithSignature: 12,
        };
      }
      return { proofs: [] }; // keyset B: nothing found
    });

    const { proofs, lastCounters } = await wallet.restoreAll();

    expect(proofs.map((p) => p.secret)).toEqual(['a1', 'a2']);
    // per-keyset counters: B absent (no signatures), C never scanned (wrong unit)
    expect(lastCounters).toEqual({ A: 12 });
    expect(batchSpy).toHaveBeenCalledTimes(2);
    expect(batchSpy).toHaveBeenCalledWith({ keysetId: 'A' });
    expect(batchSpy).toHaveBeenCalledWith({ keysetId: 'B' });
  });

  test('skips a keyset newer than this build and still restores the rest', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    vi.spyOn(wallet.keyChain, 'getAllKeysetIds').mockReturnValue(['old', 'future']);
    vi.spyOn(wallet.keyChain, 'getKeyset').mockImplementation((id) =>
      id === 'future'
        ? ({ unit: 'sat', version: MAX_SUPPORTED_KEYSET_VERSION_BYTE + 1 } as never)
        : ({ unit: 'sat', version: MAX_SUPPORTED_KEYSET_VERSION_BYTE } as never),
    );
    const batchSpy = vi
      .spyOn(wallet, 'batchRestore')
      .mockResolvedValue({ proofs: [{ secret: 'o1' }] as Proof[], lastCounterWithSignature: 3 });

    const { proofs, lastCounters } = await wallet.restoreAll();

    // A mint that has moved on must not cost the caller the proofs on every older keyset.
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy).toHaveBeenCalledWith({ keysetId: 'old' });
    expect(proofs.map((p) => p.secret)).toEqual(['o1']);
    expect(lastCounters).toEqual({ old: 3 });
  });

  test('forwards scan options to every keyset', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    vi.spyOn(wallet.keyChain, 'getAllKeysetIds').mockReturnValue(['A']);
    vi.spyOn(wallet.keyChain, 'getKeyset').mockReturnValue(ks('sat'));
    const batchSpy = vi.spyOn(wallet, 'batchRestore').mockResolvedValue({ proofs: [] });

    await wallet.restoreAll({ gapLimit: 100, batchSize: 50 });

    expect(batchSpy).toHaveBeenCalledWith({ gapLimit: 100, batchSize: 50, keysetId: 'A' });
  });
});

describe('restore', () => {
  test('sends zero-amount blanks and maps signatures to proofs', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64), logger });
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

    // over the per-chunk cap, so output construction yields between chunks
    const wide = await wallet.restore(0, 40);
    expect(wide.proofs).toHaveLength(40);
    // proofs should be of amount 1 because we overprinted 1 in the signatures
    expect(res.proofs.every((p) => p.amount.equals(1))).toBe(true);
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
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64), logger });
    await wallet.loadMint();

    const res = await wallet.restore(0, 3);

    expect(res.proofs.map((p) => p.id)).toEqual([dummyKeysResp.keysets[0].id, keysetB.id]);
    expect(res.lastCounterWithSignature).toBe(2);
  });

  test('state checks before restoring: skips spent, keeps pending, scans past a spent wave', async () => {
    const seed = randomBytes(64);
    const keysetId = dummyKeysResp.keysets[0].id;
    const wallet = new Wallet(mint, { unit, bip39seed: seed, logger });
    await wallet.loadMint();

    // Counters 0-39 are issued and spent, 45 is issued and unspent, 46 is issued and pending,
    // the rest were never used. 0-39 is exactly the first pooled wave at batchSize 10, so under
    // a "no signatures means empty" rule the scan would stop there and never reach either.
    const SPENT_THROUGH = 39;
    const LIVE = 45;
    const PENDING = 46;
    const VALID_POINT = '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422';
    const derive = createSecretAndBlindingFactorDeriver(seed, keysetId);
    const enc = new TextEncoder();
    const counterByY = new Map<string, number>();
    const counterByB_ = new Map<string, number>();
    for (let c = 0; c <= 120; c++) {
      try {
        const derived = derive(c);
        counterByY.set(
          hashToCurve(enc.encode(bytesToHex(derived.secret)), keysetId).toHex(true),
          c,
        );
        const out = OutputData.createSingleDeterministicData(0, seed, c, keysetId);
        counterByB_.set(out.blindedMessage.B_, c);
      } catch {
        continue; // invalid blinding factor: skipped at issuance, so never used
      }
    }

    const restoredB_: string[] = [];
    server.use(
      http.post(mintUrl + '/v1/checkstate', async ({ request }) => {
        const { Ys } = (await request.json()) as { Ys: string[] };
        return HttpResponse.json({
          states: Ys.map((Y) => {
            const c = counterByY.get(Y) ?? Infinity;
            let state: CheckStateEnum = CheckStateEnum.UNSPENT;
            if (c <= SPENT_THROUGH) state = CheckStateEnum.SPENT;
            if (c === PENDING) state = CheckStateEnum.PENDING;
            return { Y, state, witness: null };
          }),
        });
      }),
      http.post(mintUrl + '/v1/restore', async ({ request }) => {
        const body = (await request.json()) as { outputs: Array<{ B_: string }> };
        body.outputs.forEach((o) => restoredB_.push(o.B_));
        const issued = body.outputs.filter((o) => {
          const c = counterByB_.get(o.B_);
          return c === LIVE || c === PENDING;
        });
        return HttpResponse.json({
          outputs: issued,
          signatures: issued.map(() => ({ id: keysetId, amount: 1, C_: VALID_POINT })),
        });
      }),
    );

    const { proofs, lastCounterWithSignature } = await wallet.batchRestore({
      batchSize: 10,
      gapLimit: 10,
    });

    // pending is issued and still live, so it is recovered and it sets the high-water mark
    expect(proofs).toHaveLength(2);
    expect(lastCounterWithSignature).toBe(PENDING);
    // the whole point: a spent proof's blinded message is never revealed to the mint
    const spentRevealed = restoredB_.filter(
      (b) => (counterByB_.get(b) ?? Infinity) <= SPENT_THROUGH,
    );
    expect(spentRevealed).toEqual([]);
  }, 15_000);

  test('skips an invalid-scalar counter and recovers proofs past it', async () => {
    const seed = randomBytes(64);
    const keysetId = dummyKeysResp.keysets[0].id;
    const VALID_POINT = '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422';
    const counterByB_ = new Map<string, number>();
    for (const c of [0, 2]) {
      counterByB_.set(
        OutputData.createSingleDeterministicData(0, seed, c, keysetId).blindedMessage.B_,
        c,
      );
    }
    server.use(
      http.post(mintUrl + '/v1/checkstate', async ({ request }) => {
        const { Ys } = (await request.json()) as { Ys: string[] };
        return HttpResponse.json({
          states: Ys.map((Y) => ({ Y, state: CheckStateEnum.UNSPENT, witness: null })),
        });
      }),
      http.post(mintUrl + '/v1/restore', async ({ request }) => {
        const body = (await request.json()) as { outputs: Array<{ B_: string }> };
        const issued = body.outputs.filter((o) => counterByB_.has(o.B_));
        return HttpResponse.json({
          outputs: issued,
          signatures: issued.map(() => ({ id: keysetId, amount: 1, C_: VALID_POINT })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit, bip39seed: seed, logger });
    await wallet.loadMint();
    // Invalid scalars are ~2^-128 per counter, so force one at counter 1
    const original = NUT13.createSecretAndBlindingFactorDeriver;
    const spy = vi
      .spyOn(NUT13, 'createSecretAndBlindingFactorDeriver')
      .mockImplementation((seed, id) => {
        const derive = original(seed, id);
        return (counter) => {
          if (counter === 1) throw new InvalidScalarError(counter);
          return derive(counter);
        };
      });
    try {
      // batchSize 1 puts the bad counter in a batch of its own, so the all-invalid path runs too
      const { proofs, lastCounterWithSignature } = await wallet.batchRestore({
        batchSize: 1,
        gapLimit: 1,
      });
      expect(proofs).toHaveLength(2);
      expect(lastCounterWithSignature).toBe(2);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test('a derivation failure other than an invalid scalar propagates', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64) });
    await wallet.loadMint();
    const spy = vi
      .spyOn(NUT13, 'createSecretAndBlindingFactorDeriver')
      .mockImplementation(() => () => {
        throw new Error('derivation broke');
      });
    try {
      await expect(wallet.batchRestore({ batchSize: 1, gapLimit: 1 })).rejects.toThrow(
        'derivation broke',
      );
    } finally {
      spy.mockRestore();
    }
  });

  test('an invalid counter rejects rather than reporting an empty scan', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64) });
    await wallet.loadMint();
    await expect(wallet.batchRestore({ counter: 0.5, gapLimit: 3 })).rejects.toThrow(
      /non-negative safe integers/,
    );
    // a zero batch never advances the counter, so the scan would loop forever
    await expect(wallet.batchRestore({ batchSize: 0 })).rejects.toThrow(/batchSize must be/);
    // above the mint's advertised max_array_length (the library default here)
    await expect(wallet.batchRestore({ batchSize: 501 })).rejects.toThrow(/batchSize must be/);
    await expect(wallet.batchRestore({ gapLimit: 0 })).rejects.toThrow(/gapLimit/);
    // a fractional gap would leave the probe width and gap count fractional
    await expect(wallet.batchRestore({ gapLimit: 2.5 })).rejects.toThrow(/gapLimit/);
  });

  test('gapLimit Infinity needs a maxCounter to end the scan', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: randomBytes(64) });
    await wallet.loadMint();
    const restore = vi.spyOn(wallet.mint, 'restore');
    await expect(wallet.batchRestore({ gapLimit: Infinity })).rejects.toThrow(/needs a maxCounter/);
    await expect(wallet.restoreAll({ gapLimit: Infinity })).rejects.toThrow(/needs a maxCounter/);
    expect(restore).not.toHaveBeenCalled();
  });
});
