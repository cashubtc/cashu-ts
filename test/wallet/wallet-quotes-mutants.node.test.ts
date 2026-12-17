import { hexToBytes } from '@noble/curves/utils.js';
import { HttpResponse, http } from 'msw';
import { test, describe, expect, vi } from 'vitest';

import {
  Wallet,
  CallerAbortError,
  KeyChain,
  OutputData,
  Amount,
  MintQuoteState,
  MeltQuoteState,
  createEphemeralCounterSource,
  type Proof,
  type OutputType,
  type MintQuoteBolt11Response,
  type MintQuoteBolt12Response,
  type MeltQuoteBolt11Response,
} from '../../src';
import { assertQuoteUnit } from '../../src/wallet/_internal';
import { NUT02_V3_VECTOR1_KEYS, NUT02_V3_VECTOR1_KEYSET } from '../consts';

import {
  useTestServer,
  mint,
  mintUrl,
  unit,
  invoice,
  mintInfoResp,
  dummyKeysResp,
  dummyKeysetResp,
} from './_setup';

const server = useTestServer();

const KEYSET_ID = '00bd033559de27d0';
// A valid compressed secp256k1 point (the generator), accepted by normalizeSecpPubkey.
const LOCK_PUBKEY = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const SIG_C = '0361a2725cfd88f60ded718378e8049a4a6cee32e214a9870b44c3ffea2dc9e625';
const SEED = hexToBytes(
  'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
);

// Minimal Keyset-shaped stub for spying keyChain.getKeyset.
function ks(id: string, unitStr = unit, hasKeys = true, fee = 0) {
  return { id, unit: unitStr, hasKeys, fee, isActive: true, hasHexId: true } as never;
}

// Mint info with a single active keyset that charges input fees.
function useFeeKeyset(feePPK: number) {
  server.use(
    http.get(mintUrl + '/v1/keysets', () =>
      HttpResponse.json({
        keysets: [{ id: KEYSET_ID, unit: 'sat', active: true, input_fee_ppk: feePPK }],
      }),
    ),
  );
}

describe('constructor mutants', () => {
  test('rejects a bip39seed that is not a Uint8Array', () => {
    expect(() => new Wallet(mint, { unit, bip39seed: 'not-bytes' as never })).toThrow(
      'bip39seed must be a valid Uint8Array',
    );
    // A falsy value that is not a seed is refused too, not read as "no seed".
    for (const falsy of ['', 0, false]) {
      expect(() => new Wallet(mint, { unit, bip39seed: falsy as never })).toThrow(
        'bip39seed must be a valid Uint8Array',
      );
    }
    for (const absent of [undefined, null]) {
      expect(() => new Wallet(mint, { unit, bip39seed: absent as never })).not.toThrow();
    }
  });

  test('rejects a bip39seed that is not 64 bytes', () => {
    for (const length of [1, 32, 63, 65]) {
      expect(() => new Wallet(mint, { unit, bip39seed: new Uint8Array(length) })).toThrow(
        /bip39seed must be 64 bytes/,
      );
    }
    expect(() => new Wallet(mint, { unit, bip39seed: new Uint8Array(64) })).not.toThrow();
  });

  test('keeps its own copy of the seed, so clearing the caller buffer changes nothing', async () => {
    const caller = SEED.slice();
    const wallet = new Wallet(mint, { unit, bip39seed: caller });
    const reference = new Wallet(mint, { unit, bip39seed: SEED.slice() });
    await wallet.loadMint();
    await reference.loadMint();
    caller.fill(0);
    expect(await wallet.createQuoteLockKey()).toEqual(await reference.createQuoteLockKey());
  });

  test('loadMint sends nothing when the signal is already aborted', async () => {
    const wallet = new Wallet(mint, { unit });
    const fetchInfo = vi.spyOn(wallet.mint, 'fetchMintInfo');
    const ac = new AbortController();
    ac.abort();
    await expect(wallet.loadMint(false, { signal: ac.signal })).rejects.toThrow(CallerAbortError);
    expect(fetchInfo).not.toHaveBeenCalled();
  });

  test('never logs the rejected seed value', () => {
    // failIf logs its context before throwing, so the value must not appear there.
    const mnemonic = 'abandon abandon abandon abandon about';
    const error = vi.fn();
    const logger = {
      error,
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };

    expect(() => new Wallet(mint, { unit, logger, bip39seed: mnemonic as never })).toThrow();

    const logged = JSON.stringify(error.mock.calls);
    expect(logged).not.toContain(mnemonic);
    expect(logged).not.toContain('abandon');
  });

  test('secretsPolicy overrides the default rather than being ANDed with it', () => {
    // `options.secretsPolicy ?? this._secretsPolicy`: an explicit 'random' must win even
    // when a seed is present (a `&&` mutant would collapse to the 'auto' default).
    const wallet = new Wallet(mint, { unit, secretsPolicy: 'random', bip39seed: SEED });
    expect(wallet.defaultOutputType().type).toBe('random');
  });

  test('uses a supplied counterSource instead of a fresh ephemeral one', async () => {
    const source = createEphemeralCounterSource({ [KEYSET_ID]: 7 });
    const wallet = new Wallet(mint, { unit, counterSource: source });
    // A mutant that ignores the supplied source starts a new source seeded at 0.
    expect(await wallet.counters.peekNext(KEYSET_ID)).toBe(7);
  });
});

describe('finishInit / getKeyset mutants', () => {
  test('logs a per-keyset summary on load, never the keys themselves', async () => {
    const debug = vi.fn();
    const logger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug,
      trace: vi.fn(),
      log: vi.fn(),
    };
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();

    const call = debug.mock.calls.find(([message]) => message === 'KeyChain loaded');
    expect(call).toBeDefined();
    const context = call?.[1] as { keysets: Array<{ id: string; keys: number }> };
    expect(context.keysets).toHaveLength(dummyKeysetResp.keysets.length);
    expect(
      context.keysets.every((k) => typeof k.id === 'string' && typeof k.keys === 'number'),
    ).toBe(true);
    const somePubkey = Object.values(dummyKeysResp.keysets[0].keys)[0];
    expect(JSON.stringify(call)).not.toContain(somePubkey);
  });

  test('a constructor-bound keyset with a mismatched unit is rejected on load', () => {
    const wallet = new Wallet(mint, { unit, keysetId: '00ffffffffffffff' });
    const cache = KeyChain.mintToCacheDTO(mintUrl, dummyKeysetResp.keysets, dummyKeysResp.keysets);
    vi.spyOn(wallet.keyChain, 'getKeyset').mockReturnValue(ks('00ffffffffffffff', 'eur'));
    expect(() => wallet.loadMintFromCache(mintInfoResp, cache)).toThrow(
      'Keyset unit does not match wallet unit',
    );
  });

  test('getKeyset rejects a keyset whose unit differs from the wallet', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    vi.spyOn(wallet.keyChain, 'getKeyset').mockReturnValue(ks('00cc000000000000', 'eur'));
    expect(() => wallet.getKeyset('00cc000000000000')).toThrow(
      'Keyset unit does not match wallet unit',
    );
  });

  test('getKeyset rejects a keyset with no keys loaded', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    vi.spyOn(wallet.keyChain, 'getKeyset').mockReturnValue(ks('00dd000000000000', unit, false));
    expect(() => wallet.getKeyset('00dd000000000000')).toThrow('Keyset has no keys loaded');
  });
});

describe('_prepareInputsForMint mutants', () => {
  test('does not dispatch a point-shaped legacy secret as v3', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const proof = {
      id: KEYSET_ID,
      amount: Amount.from(1),
      secret: LOCK_PUBKEY,
      C: SIG_C,
      witness: '{"signatures":["stale"]}',
    } as Proof;

    const [prepared] = (
      wallet as unknown as { _prepareInputsForMint(proofs: Proof[]): Proof[] }
    )._prepareInputsForMint([proof]);
    expect(prepared.witness).toBeUndefined();
  });

  test('completeMelt strips dleq and p2pk_e from the inputs sent to the mint', async () => {
    let sentInputs: Array<Record<string, unknown>> = [];
    server.use(
      http.post(mintUrl + '/v1/melt/bolt11', async ({ request }) => {
        const body = (await request.json()) as { inputs: Array<Record<string, unknown>> };
        sentInputs = body.inputs;
        return HttpResponse.json({
          quote: 'melt-strip',
          amount: 10,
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
      quote: 'melt-strip',
      amount: Amount.from(10),
      fee_reserve: Amount.from(0),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend = [
      {
        id: KEYSET_ID,
        amount: Amount.from(12),
        secret: 'secret1',
        C: 'C1',
        dleq: { s: 'aa', e: 'bb', r: 'cc' },
        p2pk_e: 'deadbeef',
      },
    ] as unknown as Proof[];

    await wallet.meltProofsBolt11(meltQuote, proofsToSend, { nut08Change: false });

    expect(sentInputs).toHaveLength(1);
    expect(sentInputs[0]).not.toHaveProperty('dleq');
    expect(sentInputs[0]).not.toHaveProperty('p2pk_e');
  });

  test('sendOffline with requireDleq retains the dleq on the sent proofs', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs = [
      {
        id: KEYSET_ID,
        amount: Amount.from(4),
        secret: 's4',
        C: 'C4',
        dleq: { s: 'a', e: 'b', r: 'c' },
      },
    ] as unknown as Proof[];

    const { send } = wallet.sendOffline(4, proofs, { requireDleq: true });
    expect(send).toHaveLength(1);
    expect(send[0].dleq).toBeDefined();
  });
});

describe('restore mutants', () => {
  test('restore requires a seed', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    await expect(wallet.restore(0, 3)).rejects.toThrow(
      'Cashu Wallet must be initialized with a seed to use restore',
    );
  });

  test('lastCounterWithSignature is start + index, not start - index', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: SEED });
    await wallet.loadMint();
    const VALID_POINT = '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422';
    server.use(
      http.post(mintUrl + '/v1/restore', async ({ request }) => {
        const body = (await request.json()) as { outputs: Array<{ B_: string }> };
        return HttpResponse.json({
          outputs: body.outputs,
          signatures: body.outputs.map(() => ({ id: KEYSET_ID, amount: 1, C_: VALID_POINT })),
        });
      }),
    );

    const res = await wallet.restore(5, 3);
    // 3 matching signatures starting at counter 5 → last is 5 + 2 = 7.
    expect(res.lastCounterWithSignature).toBe(7);
  });
});

describe('createMintQuoteBolt11 mutants', () => {
  function useV3Keyset() {
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYSET] }),
      ),
      http.get(mintUrl + '/v1/keys', () => HttpResponse.json({ keysets: [NUT02_V3_VECTOR1_KEYS] })),
    );
  }

  // Echoes the requested lock pubkey, as an honest mint does.
  function useEchoQuote(id: string, amount = 1, transform?: (pubkey: string) => string) {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', async ({ request }) => {
        const body = (await request.json()) as { pubkey: string };
        return HttpResponse.json({
          quote: id,
          request: amount === 2 ? 'lnbc20n1pfake' : 'lnbc10n1pfake', // HRP encodes the amount
          unit: 'sat',
          amount,
          state: MintQuoteState.PAID,
          expiry: null,
          pubkey: transform ? transform(body.pubkey) : body.pubkey,
        });
      }),
    );
  }

  test('rejects substitution of the requested quote lock', async () => {
    useV3Keyset();
    useEchoQuote('q-substituted', 1, (pk) => (pk.startsWith('02') ? '03' : '02') + pk.slice(2));
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const { pubkey } = await wallet.createQuoteLockKey();
    await expect(wallet.createMintQuoteBolt11(1, pubkey)).rejects.toThrow(
      'Mint quote is not locked to the requested pubkey',
    );
  });

  test('batch mint signs each locked quote from the config keys', async () => {
    useV3Keyset();
    let n = 0;
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', async ({ request }) => {
        const body = (await request.json()) as { pubkey: string };
        return HttpResponse.json({
          quote: `q-batch-${++n}`,
          request: 'lnbc10n1pfake', // HRP encodes the quoted 1 sat
          unit: 'sat',
          amount: 1,
          state: MintQuoteState.PAID,
          expiry: null,
          pubkey: body.pubkey,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const lockA = await wallet.createQuoteLockKey();
    const lockB = await wallet.createQuoteLockKey();
    const quotes = await Promise.all([
      wallet.createMintQuoteBolt11(1, lockA.pubkey),
      wallet.createMintQuoteBolt11(1, lockB.pubkey),
    ]);

    const preview = await wallet.prepareBatchMint(
      'bolt11',
      quotes.map((quote) => ({ amount: 1, quote })),
      { privkey: [lockA.privkey, lockB.privkey] },
    );
    expect(preview.signatures).toHaveLength(2);
    expect(preview.signatures?.every((signature) => typeof signature === 'string')).toBe(true);
  });

  test('batch mint signs a slim locked quote after fetching it', async () => {
    useV3Keyset();
    useEchoQuote('q-slim-batch', 2);
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const lock = await wallet.createQuoteLockKey();
    const quote = await wallet.createMintQuoteBolt11(2, lock.pubkey);
    // A partial draw against a slim quote: the mint's copy supplies the accounting.
    const slim = { quote: quote.quote, unit: quote.unit, pubkey: quote.pubkey };
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11/check', () => HttpResponse.json([quote])),
    );

    const preview = await wallet.prepareBatchMint('bolt11', [{ amount: 1, quote: slim }], {
      privkey: lock.privkey,
    });
    expect(preview.quotes.map((q) => q.quote)).toEqual([quote.quote]);
    expect(preview.signatures).toHaveLength(1);
  });

  test('a locked quote without its key fails fast, and recoverQuoteLockKey repairs it', async () => {
    useV3Keyset();
    // Uppercase echo: recovery and signing must be case-insensitive on the pubkey.
    useEchoQuote('q-lost-key', 1, (pk) => pk.toUpperCase());
    const first = new Wallet(mint, { unit, bip39seed: SEED });
    await first.loadMint();
    const { pubkey } = await first.createQuoteLockKey();
    const stored = await first.createMintQuoteBolt11(1, pubkey);

    // The stored quote's key was lost: nothing is recovered implicitly.
    const restarted = new Wallet(mint, { unit, bip39seed: SEED });
    await restarted.loadMint();
    await expect(restarted.prepareMint('bolt11', 1, stored)).rejects.toThrow(/recoverQuoteLockKey/);
    // The explicit repair: scan the seed to the quote's pubkey, pass the key in config.
    const privkey = await restarted.recoverQuoteLockKey(stored.pubkey!);
    expect(privkey).toMatch(/^[0-9a-f]{64}$/);
    const preview = await restarted.prepareMint('bolt11', 1, stored, { privkey });
    expect(preview.signature).toMatch(/^[0-9a-f]{128}$/);
  });

  test('forwards the description and keeps the quoted unit', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          quote: 'q-desc',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc10u1pfake', // HRP encodes the quoted 1,000 sat
          unit,
          amount: 1000,
          state: MintQuoteState.UNPAID,
          expiry: null,
          pubkey: body.pubkey,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMintQuoteBolt11(1000, LOCK_PUBKEY, {
      description: 'a description',
    });
    expect(body.description).toBe('a description');
    expect(quote.unit).toBe('sat');
  });

  test('looks up a quote supplied as an id alone and rejects a foreign unit', async () => {
    let lookups = 0;
    server.use(
      http.get(mintUrl + '/v1/mint/quote/bolt11/stored-id', () => {
        lookups += 1;
        return HttpResponse.json({
          quote: 'stored-id',
          request: 'lnbc10u1pfake',
          unit: 'usd',
          amount: 1000,
          state: MintQuoteState.PAID,
          amount_paid: 1000,
          amount_issued: 0,
          expiry: null,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // A bare id carries no unit, state or accounting, so the mint is asked rather than assumed.
    await expect(wallet.prepareMint('bolt11', 1000, { quote: 'stored-id' })).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
    expect(lookups).toBe(1);
  });

  test('a quote supplied as an id alone has its accounting checked against the mint', async () => {
    server.use(
      http.get(mintUrl + '/v1/mint/quote/bolt11/stored-capped', () =>
        HttpResponse.json({
          quote: 'stored-capped',
          request: 'lnbc10u1pfake',
          unit,
          amount: 1000,
          state: MintQuoteState.PAID,
          amount_paid: 1,
          amount_issued: 0,
          expiry: null,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.prepareMint('bolt11', 100, { quote: 'stored-capped' })).rejects.toThrow(
      'has only 1 available to mint; requested 100',
    );
  });

  test('batch mint looks up id-only entries and rejects a foreign unit', async () => {
    let checks = 0;
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11/check', async ({ request }) => {
        checks += 1;
        const body = (await request.json()) as { quotes: string[] };
        return HttpResponse.json(
          body.quotes.map((q) => ({
            quote: q,
            request: 'lnbc10u1pfake',
            unit: 'usd',
            amount: 1,
            state: MintQuoteState.PAID,
            amount_paid: 1,
            amount_issued: 0,
            expiry: null,
          })),
        );
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // The entry that states its unit passes; the id-only one is read from the mint.
    await expect(
      wallet.prepareBatchMint('bolt11', [
        {
          amount: 1,
          quote: {
            quote: 'stated',
            unit,
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
          },
        },
        { amount: 1, quote: { quote: 'bare' } },
      ]),
    ).rejects.toThrow("Quote unit 'usd' does not match wallet unit 'sat'");
    // One batched request covers every id-only entry.
    expect(checks).toBe(1);
  });

  test('prepareMelt looks up an id-only quote and rejects a foreign unit', async () => {
    let checks = 0;
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/bare-melt', () => {
        checks += 1;
        return HttpResponse.json({
          quote: 'bare-melt',
          method: 'bolt11',
          request: invoice,
          unit: 'usd',
          amount: 1,
          fee_reserve: 0,
          state: MeltQuoteState.UNPAID,
          expiry: 0,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // Enough proofs to cover the melt, so the unit is the only thing that can fail.
    const proofs = [
      { id: KEYSET_ID, amount: Amount.from(4), secret: 's4', C: 'C4' },
    ] as unknown as Proof[];

    await expect(
      wallet.prepareMelt('bolt11', { quote: 'bare-melt', amount: Amount.from(1) }, proofs),
    ).rejects.toThrow("Quote unit 'usd' does not match wallet unit 'sat'");
    expect(checks).toBe(1);
  });

  test('rejects a melt quote response whose unit is an empty string', async () => {
    server.use(
      http.get(mintUrl + '/v1/melt/quote/bolt11/empty-unit', () =>
        HttpResponse.json({
          quote: 'empty-unit',
          method: 'bolt11',
          request: invoice,
          unit: '',
          amount: 1,
          fee_reserve: 0,
          state: MeltQuoteState.UNPAID,
          expiry: 0,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.checkMeltQuoteBolt11('empty-unit')).rejects.toThrow(
      /Invalid response from mint/i,
    );
  });

  test('rejects a quote response whose unit is an empty string', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'q-emptyunit',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc10u1pfake',
          unit: '',
          amount: 1000,
          state: MintQuoteState.UNPAID,
          expiry: null,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt11(1000, LOCK_PUBKEY)).rejects.toThrow(
      /Invalid response from mint/i,
    );
  });

  test('rejects a quote response the mint sent with no usable unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'q-nounit',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc10u1pfake',
          amount: 1000,
          state: MintQuoteState.UNPAID,
          expiry: null,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // NUT-04 requires unit on the response, so Mint refuses it before the wallet compares.
    await expect(wallet.createMintQuoteBolt11(1000, LOCK_PUBKEY)).rejects.toThrow(
      /Invalid response from mint/i,
    );
  });

  test('rejects a description when the mint does not advertise bolt11 description support', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({
          ...mintInfoResp,
          nuts: {
            ...mintInfoResp.nuts,
            4: { methods: [{ method: 'bolt11', unit: 'sat' }], disabled: false },
          },
        }),
      ),
      http.post(mintUrl + '/v1/mint/quote/bolt11', async ({ request }) => {
        const body = (await request.json()) as { pubkey: string };
        return HttpResponse.json({
          quote: 'q-nodesc',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc10u1pfake',
          unit: 'sat',
          amount: 1000,
          state: MintQuoteState.UNPAID,
          expiry: null,
          pubkey: body.pubkey,
        });
      }),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await expect(
      wallet.createMintQuoteBolt11(1000, LOCK_PUBKEY, { description: 'desc' }),
    ).rejects.toThrow('Mint does not support description for bolt11');
    // The v4 shape, a description in the third slot, is refused with a pointer to options.
    await expect(
      wallet.createMintQuoteBolt11(1000, LOCK_PUBKEY, 'desc' as unknown as { description: string }),
    ).rejects.toThrow('now passed in options');
    await expect(
      wallet.createMintQuoteBolt11(1000, LOCK_PUBKEY, { description: 1 as unknown as string }),
    ).rejects.toThrow('description must be a string');
    // No description → the support check must be skipped, so this succeeds.
    await expect(wallet.createMintQuoteBolt11(1000, LOCK_PUBKEY)).resolves.toHaveProperty(
      'quote',
      'q-nodesc',
    );
  });
  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'q-wrong-unit',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: invoice, // fixture invoice encodes 2,000 sat
          unit: 'usd',
          amount: 2000,
          state: MintQuoteState.UNPAID,
          expiry: null,
          pubkey: LOCK_PUBKEY,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt11(2000, LOCK_PUBKEY)).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
  });
});

describe('createMintQuoteBolt12 mutants', () => {
  test('rejects a description when bolt12 description is unsupported', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    // Default fixture advertises bolt12 mint for sat but not description.
    await expect(wallet.createMintQuoteBolt12(LOCK_PUBKEY, { description: 'x' })).rejects.toThrow(
      'Mint does not support description for bolt12',
    );
  });

  test('omits amount and description when called with no options', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt12', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          quote: 'q-bolt12',
          request: 'lno1offer...',
          unit: 'sat',
          pubkey: LOCK_PUBKEY,
          state: MintQuoteState.UNPAID,
          expiry: null,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMintQuoteBolt12(LOCK_PUBKEY);
    expect(quote.quote).toBe('q-bolt12');
    expect(body.pubkey).toBe(LOCK_PUBKEY);
    expect(body.amount).toBeUndefined();
    expect(body.description).toBeUndefined();
  });

  function bolt12MintQuoteJson(amount: number | null, unitStr = 'sat') {
    return {
      quote: 'q-bolt12-amount',
      request: 'lno1offer...',
      amount,
      unit: unitStr,
      pubkey: LOCK_PUBKEY,
      state: MintQuoteState.UNPAID,
      expiry: null,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
    };
  }

  test('accepts a quote for exactly the requested amount', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt12', () =>
        HttpResponse.json(bolt12MintQuoteJson(21)),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMintQuoteBolt12(LOCK_PUBKEY, { amount: 21 });
    expect(quote.amount?.toString()).toBe('21');
  });

  test('rejects a quoted amount that differs from the requested amount', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt12', () =>
        HttpResponse.json(bolt12MintQuoteJson(22)),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt12(LOCK_PUBKEY, { amount: 21 })).rejects.toThrow(
      'Mint quote amount does not match',
    );
  });

  test('rejects an amountless quote when an amount was requested', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt12', () =>
        HttpResponse.json(bolt12MintQuoteJson(null)),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt12(LOCK_PUBKEY, { amount: 21 })).rejects.toThrow(
      'Mint quote amount does not match',
    );
  });

  test('accepts an amountless quote when no amount was requested', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt12', () =>
        HttpResponse.json(bolt12MintQuoteJson(null)),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMintQuoteBolt12(LOCK_PUBKEY);
    expect(quote.amount).toBeNull();
  });

  test('rejects a quoted amount when no amount was requested', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt12', () =>
        HttpResponse.json(bolt12MintQuoteJson(21)),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt12(LOCK_PUBKEY)).rejects.toThrow(
      'Mint quote amount does not match',
    );
  });

  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt12', () =>
        HttpResponse.json(bolt12MintQuoteJson(21, 'usd')),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt12(LOCK_PUBKEY, { amount: 21 })).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
  });

  test('rejects when the mint returns a quote locked to a different pubkey', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt12', () =>
        HttpResponse.json({
          quote: 'q-bolt12-other',
          request: 'lno1offer...',
          unit: 'sat',
          pubkey: '02dcba',
          state: MintQuoteState.UNPAID,
          expiry: null,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt12(LOCK_PUBKEY)).rejects.toThrow(
      'Mint quote is not locked to the requested pubkey',
    );
  });

  test('rejects a missing pubkey with a clear error, not a TypeError', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // A loosely-typed JS caller can omit the required pubkey; fail fast, not on `.toLowerCase()`.
    await expect(wallet.createMintQuoteBolt12(undefined as unknown as string)).rejects.toThrow(
      'A pubkey is required to lock the mint quote',
    );
  });

  test('rejects a malformed pubkey (e.g. whitespace) before any request', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt12(' ')).rejects.toThrow('Invalid pubkey');
  });
});

describe('createMintQuoteOnchain mutants', () => {
  test('keeps the unit the mint quoted', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/onchain', () =>
        HttpResponse.json({
          quote: 'onchain-q',
          request: 'bc1qdeposit',
          unit,
          pubkey: LOCK_PUBKEY,
          state: MintQuoteState.UNPAID,
          expiry: null,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMintQuoteOnchain(LOCK_PUBKEY);
    expect(quote.unit).toBe('sat');
  });

  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/onchain', () =>
        HttpResponse.json({
          quote: 'onchain-q-unit',
          request: 'bc1qdeposit',
          unit: 'usd',
          pubkey: LOCK_PUBKEY,
          state: MintQuoteState.UNPAID,
          expiry: null,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteOnchain(LOCK_PUBKEY)).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
  });

  test('rejects when the mint returns a quote locked to a different pubkey', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/onchain', () =>
        HttpResponse.json({
          quote: 'onchain-q-other',
          request: 'bc1qdeposit',
          unit: 'sat',
          pubkey: '02dcba',
          state: MintQuoteState.UNPAID,
          expiry: null,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteOnchain(LOCK_PUBKEY)).rejects.toThrow(
      'Mint quote is not locked to the requested pubkey',
    );
  });

  test('rejects a missing pubkey with a clear error, not a TypeError', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteOnchain(undefined as unknown as string)).rejects.toThrow(
      'A pubkey is required to lock the mint quote',
    );
  });

  test('rejects a malformed pubkey (e.g. whitespace) before any request', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteOnchain(' ')).rejects.toThrow('Invalid pubkey');
  });
});

describe('assertQuoteUnit mutants', () => {
  test('unit handling: anything but the wallet unit throws', () => {
    expect(() => assertQuoteUnit({ unit: 'usd' }, 'sat')).toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
    expect(() => assertQuoteUnit({ unit: 5 } as unknown as { unit?: string }, 'sat')).toThrow(
      /does not match wallet unit/,
    );
    expect(() => assertQuoteUnit({}, 'sat')).toThrow(/does not match wallet unit/);
    expect(() => assertQuoteUnit({ unit: 'sat' }, 'sat')).not.toThrow();
  });

  test('expiry does not prevent minting an available quote balance', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const quote: MintQuoteBolt11Response = {
      quote: 'expired-paid-quote',
      request: 'lnbc...',
      amount: Amount.from(42),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.PAID,
      expiry: 1,
      amount_paid: Amount.from(42),
      amount_issued: Amount.from(0),
      updated_at: null,
    };

    await expect(wallet.prepareMint('bolt11', 42, quote)).resolves.toBeDefined();
    await expect(wallet.prepareMint('bolt11', 43, quote)).rejects.toThrow(
      'has only 42 available to mint; requested 43',
    );
  });
});

describe('validateMintQuoteAvailableAmount mutants', () => {
  test('bolt11 enforces the paid-minus-issued check once a payment event is reported', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    // Accounting applies to every method: a non-zero snapshot caps what can be minted.
    const quote = {
      quote: 'q-bolt11-capped',
      unit: 'sat',
      amount_paid: Amount.from(1),
      amount_issued: Amount.from(0),
    } as unknown as MintQuoteBolt11Response;
    await expect(wallet.prepareMint('bolt11', 100, quote)).rejects.toThrow(
      'has only 1 available to mint; requested 100',
    );
    // A 0/0 snapshot is indistinguishable from a stale pre-payment quote: defer to the mint.
    const staleQuote = {
      quote: 'q-bolt11-stale',
      unit: 'sat',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
    } as unknown as MintQuoteBolt11Response;
    await expect(wallet.prepareMint('bolt11', 100, staleQuote)).resolves.toBeDefined();
  });

  test('bolt12 with amount_paid but no amount_issued returns early', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    // Half-filled accounting marks the object as caller-built, so the mint's copy replaces it.
    const quote = {
      quote: 'q-bolt12-partial',
      unit: 'sat',
      amount_paid: Amount.from(5),
    } as unknown as MintQuoteBolt12Response;
    server.use(
      http.get(mintUrl + '/v1/mint/quote/bolt12/q-bolt12-partial', () =>
        HttpResponse.json({
          quote: 'q-bolt12-partial',
          request: 'lno1offer',
          unit,
          amount: 3,
          state: MintQuoteState.PAID,
          amount_paid: 3,
          amount_issued: 0,
          expiry: null,
          pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        }),
      ),
    );
    const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
    // The real signal is that prepareMint resolves (the guard early-returns); .method is
    // just the echoed argument.
    await expect(wallet.prepareMint('bolt12', 3, quote, { privkey })).resolves.toBeDefined();
    const preview = await wallet.prepareMint('bolt12', 3, quote, { privkey });
    expect(preview.method).toBe('bolt12');
  });
});

describe('createMeltQuoteBolt11 mutants', () => {
  test('sends no amountless options and returns the request the mint stated', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          quote: 'melt-basic',
          amount: 10,
          unit,
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          payment_preimage: null,
          request: 'lnbc-plain',
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMeltQuoteBolt11('lnbc-plain');
    expect(body.unit).toBe('sat');
    expect(body.request).toBe('lnbc-plain');
    expect(body.options).toBeUndefined();
    expect(quote.unit).toBe('sat');
    expect(quote.request).toBe('lnbc-plain');
  });

  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'melt-unit',
          amount: 10,
          unit: 'usd',
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          payment_preimage: null,
          request: 'lnbc-plain',
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMeltQuoteBolt11('lnbc-plain')).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
  });

  test('rejects amountMsat when the invoice already encodes an amount', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    await expect(wallet.createMeltQuoteBolt11(invoice, { amountMsat: 5000 })).rejects.toThrow(
      'amountMsat supplied but invoice already contains an amount',
    );
  });

  test('refuses the v4 shape, an amount in the second slot', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    for (const amount of [5000, 5000n, '5000', Amount.from(5000), { value: 5000n }]) {
      await expect(
        wallet.createMeltQuoteBolt11('lnbc1pvjluezz', amount as unknown as { amountMsat: number }),
      ).rejects.toThrow('now passed in options');
    }
  });

  test('attaches amountless options for an amountless invoice on a supporting mint', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({
          ...mintInfoResp,
          nuts: {
            ...mintInfoResp.nuts,
            5: {
              methods: [{ method: 'bolt11', unit: 'sat', options: { amountless: true } }],
              disabled: false,
            },
          },
        }),
      ),
      http.post(mintUrl + '/v1/melt/quote/bolt11', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          quote: 'melt-amountless',
          amount: 5,
          unit: 'sat',
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          payment_preimage: null,
          request: 'lnbc1pvjluezz',
        });
      }),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await wallet.createMeltQuoteBolt11('lnbc1pvjluezz', { amountMsat: 5000 });
    const options = body.options as { amountless?: { amount_msat?: unknown } } | undefined;
    expect(options?.amountless).toBeDefined();
    expect(Number(options?.amountless?.amount_msat)).toBe(5000);
  });
});

describe('createMultiPathMeltQuote mutants', () => {
  test('throws when the mint does not advertise NUT-15', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    await expect(wallet.createMultiPathMeltQuote(invoice, 1000)).rejects.toThrow(
      'Mint does not support NUT-15',
    );
  });

  test('throws when NUT-15 is advertised for a different unit', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({
          ...mintInfoResp,
          nuts: { ...mintInfoResp.nuts, 15: { methods: [{ method: 'bolt11', unit: 'usd' }] } },
        }),
      ),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();
    // method matches but unit does not: an `||` mutant would wrongly accept this.
    await expect(wallet.createMultiPathMeltQuote(invoice, 1000)).rejects.toThrow(
      'Mint does not support MPP for bolt11 and sat',
    );
  });
});

describe('prepareMint mutants', () => {
  test('rejects a string quote id', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    await expect(
      wallet.prepareMint('bolt11', 1, 'just-an-id' as unknown as { quote: string; unit: string }),
    ).rejects.toThrow('expected a quote object, not a string ID');
  });

  test('does not add fee outputs when minting (includeFees is false)', async () => {
    useFeeKeyset(1000);
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const quote: MintQuoteBolt11Response = {
      quote: 'q-fee',
      request: 'lnbc...',
      amount: Amount.from(8),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      expiry: null,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
    };
    const preview = await wallet.prepareMint('bolt11', 8, quote);
    const total = Amount.sum(preview.outputData.map((o) => o.blindedMessage.amount));
    // Received proofs must sum to exactly the requested amount, no fee padding.
    expect(total.equals(8)).toBe(true);
  });

  test('fires the onCountersReserved callback for deterministic outputs', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: SEED });
    await wallet.loadMint();
    const onCountersReserved = vi.fn();
    const quote: MintQuoteBolt11Response = {
      quote: 'q-counter',
      request: 'lnbc...',
      amount: Amount.from(3),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      expiry: null,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
    };
    await wallet.prepareMint('bolt11', 3, quote, { onCountersReserved });
    // amount 3 -> outputs [1,2]: start 0, count 2, next 2
    expect(onCountersReserved).toHaveBeenCalledWith(
      expect.objectContaining({ counterKey: KEYSET_ID, start: 0, count: 2, next: 2 }),
    );
  });

  test('rejects a melt quote that states no request', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'melt-no-request',
          amount: 10,
          unit,
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          request: '',
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // NUT-05 puts `request` on the quote; the wallet no longer substitutes the invoice it sent.
    await expect(wallet.createMeltQuoteBolt11('lnbc-plain')).rejects.toThrow(
      /Invalid response from mint/i,
    );
  });

  test('rejects a lookup that answers for a different quote', async () => {
    server.use(
      http.get(mintUrl + '/v1/mint/quote/bolt11/asked-for', () =>
        HttpResponse.json({
          quote: 'substituted',
          request: 'lnbc10u1pfake',
          unit,
          amount: 1000,
          state: MintQuoteState.PAID,
          amount_paid: 1000,
          amount_issued: 0,
          expiry: null,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.prepareMint('bolt11', 1000, { quote: 'asked-for' })).rejects.toThrow(
      /different quote/i,
    );
  });

  test('resolves a quote whose accounting fields are null rather than refusing it', async () => {
    server.use(
      http.get(mintUrl + '/v1/mint/quote/bolt11/nulled', () =>
        HttpResponse.json({
          quote: 'nulled',
          request: 'lnbc10u1pfake',
          unit,
          amount: 8,
          state: MintQuoteState.PAID,
          amount_paid: 8,
          amount_issued: 0,
          expiry: null,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // A replayed wire body can carry nulls; that is as good as absent, so read the quote.
    const preview = await wallet.prepareMint('bolt11', 8, {
      quote: 'nulled',
      unit,
      amount_paid: null,
      amount_issued: null,
    } as unknown as { quote: string });
    expect(preview.quote.quote).toBe('nulled');
  });

  test("a resolved quote keeps the caller's own fields and takes the mint's values", async () => {
    server.use(
      http.get(mintUrl + '/v1/mint/quote/bolt11/kept', () =>
        HttpResponse.json({
          quote: 'kept',
          request: 'lnbc10u1pfake',
          unit,
          amount: 8,
          state: MintQuoteState.PAID,
          amount_paid: 8,
          amount_issued: 0,
          expiry: null,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const preview = await wallet.prepareMint('bolt11', 8, {
      quote: 'kept',
      localRef: 'app-state',
    } as unknown as { quote: string });

    // The app's own field survives; the mint supplies everything it sent.
    const resolved = preview.quote as unknown as { localRef: string; amount_paid: Amount };
    expect(resolved.localRef).toBe('app-state');
    expect(resolved.amount_paid.equals(8)).toBe(true);
  });

  test('rejects an entry whose quote object carries no id', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(
      wallet.prepareBatchMint('bolt11', [{ amount: 1, quote: {} as unknown as { quote: string } }]),
    ).rejects.toThrow(/needs its id/i);
  });

  test('an empty pubkey field does not force a locked-quote signature', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    // 'pubkey' is present but falsy → the quote is unlocked; no privkey should be required.
    const quote = {
      quote: 'q-empty-pubkey',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      request: 'lnbc...',
      amount: Amount.from(1),
      unit: 'sat',
      state: MintQuoteState.UNPAID,
      expiry: null,
      pubkey: '',
    } as unknown as MintQuoteBolt11Response;
    const preview = await wallet.prepareMint('bolt11', 1, quote);
    expect(preview.signature).toBeUndefined();
  });
});

describe('completeMint mutants', () => {
  test('rejects a signature count that does not match the outputs', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11', () =>
        HttpResponse.json({ signatures: [{ id: KEYSET_ID, amount: 1, C_: SIG_C }] }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const quote: MintQuoteBolt11Response = {
      quote: 'q-mismatch',
      request: 'lnbc...',
      amount: Amount.from(3),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      expiry: null,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
    };
    // amount 3 → outputs [1,2]; the mint returns only 1 signature.
    const preview = await wallet.prepareMint('bolt11', 3, quote);
    await expect(wallet.completeMint(preview)).rejects.toThrow(
      'Mint returned 1 signatures, expected 2',
    );
  });
});

describe('prepareBatchMint / completeBatchMint mutants', () => {
  test('rejects an empty entries array', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    await expect(wallet.prepareBatchMint('bolt11', [])).rejects.toThrow('no entries provided');
  });

  test('rejects a string quote id in an entry', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    await expect(
      wallet.prepareBatchMint('bolt11', [
        { amount: 1, quote: 'string-id' as unknown as { quote: string; unit: string } },
      ]),
    ).rejects.toThrow('expected a quote object, not a string ID');
  });

  test('validates each entry quote (rejects a wrong-unit entry)', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    await expect(
      wallet.prepareBatchMint('bolt11', [
        {
          amount: 1,
          quote: {
            quote: 'wrong-unit',
            unit: 'usd',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
          },
        },
      ]),
    ).rejects.toThrow("Quote unit 'usd' does not match wallet unit 'sat'");
  });

  test('requires a privkey when any entry is locked', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const locked = {
      quote: 'locked',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      unit: 'sat',
      pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    } as unknown as { quote: string; unit: string; pubkey?: string };
    const unlocked = {
      quote: 'unlocked',
      unit: 'sat',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
    } as unknown as {
      quote: string;
      unit: string;
      pubkey?: string;
    };
    await expect(
      wallet.prepareBatchMint('bolt11', [
        { amount: 1, quote: locked },
        { amount: 1, quote: unlocked },
      ]),
    ).rejects.toThrow('Can not sign locked quotes without private key');
  });

  test('signs a locked entry when a matching privkey is supplied', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const quote = {
      quote: 'locked-signed',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      unit: 'sat',
      pubkey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    } as unknown as { quote: string; unit: string; pubkey?: string };
    const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
    const preview = await wallet.prepareBatchMint('bolt11', [{ amount: 1, quote }], { privkey });
    expect(preview.signatures).toHaveLength(1);
    expect(typeof preview.signatures![0]).toBe('string');
  });

  test('preview.quotes returns the entry quote objects', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const preview = await wallet.prepareBatchMint('bolt11', [
      {
        amount: 2,
        quote: {
          quote: 'qa',
          unit: 'sat',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        },
      },
      {
        amount: 3,
        quote: {
          quote: 'qb',
          unit: 'sat',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        },
      },
    ]);
    expect(preview.quotes.map((q) => q.quote)).toEqual(['qa', 'qb']);
  });

  test('does not add fee outputs to a batch (includeFees is false)', async () => {
    useFeeKeyset(1000);
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const preview = await wallet.prepareBatchMint('bolt11', [
      {
        amount: 8,
        quote: {
          quote: 'q8',
          unit: 'sat',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        },
      },
    ]);
    const total = Amount.sum(preview.outputData.map((o) => o.blindedMessage.amount));
    expect(total.equals(8)).toBe(true);
  });

  test('completeBatchMint rejects a signature count that does not match the outputs', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/bolt11/batch', () =>
        HttpResponse.json({ signatures: [{ id: KEYSET_ID, amount: 1, C_: SIG_C }] }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    // amount 3 → outputs [1,2]; the mint returns only 1 signature.
    const preview = await wallet.prepareBatchMint('bolt11', [
      {
        amount: 3,
        quote: {
          quote: 'qb3',
          unit: 'sat',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
        },
      },
    ]);
    await expect(wallet.completeBatchMint(preview)).rejects.toThrow(
      'Mint returned 1 signatures, expected 2',
    );
  });
});

describe('prepareMelt mutants', () => {
  test('rejects proofs that do not cover the quote amount', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'melt-short',
      amount: Amount.from(10),
      fee_reserve: Amount.from(0),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    const proofsToSend: Proof[] = [
      { id: KEYSET_ID, amount: Amount.from(5), secret: 's1', C: 'C1' },
    ];
    await expect(wallet.prepareMelt('bolt11', meltQuote, proofsToSend)).rejects.toThrow(
      'Not enough proofs to cover amount + fee reserve',
    );
  });

  test('a custom OutputType is used verbatim, ignoring NUT-08 blank generation', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const data = [
      OutputData.createSingleRandomData(0, KEYSET_ID),
      OutputData.createSingleRandomData(0, KEYSET_ID),
    ];
    const customOutputType: OutputType = { type: 'custom', data };
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'melt-custom',
      amount: Amount.from(10),
      fee_reserve: Amount.from(1),
      request: 'bolt11request',
      state: MeltQuoteState.UNPAID,
      expiry: 1234567890,
      payment_preimage: null,
      unit: 'sat',
      method: 'bolt11',
    };
    // sum 11, feeReserve 1 → the non-custom path would create a single blank.
    const proofsToSend: Proof[] = [
      { id: KEYSET_ID, amount: Amount.from(11), secret: 's1', C: 'C1' },
    ];
    const meltTxn = await wallet.prepareMelt(
      'bolt11',
      meltQuote,
      proofsToSend,
      undefined,
      customOutputType,
    );
    expect(meltTxn.outputData).toHaveLength(2);
    expect(meltTxn.outputData[0].blindedMessage.B_).toBe(data[0].blindedMessage.B_);
  });

  test('fires the onCountersReserved callback for deterministic NUT-08 blanks', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: SEED });
    await wallet.loadMint();
    const onCountersReserved = vi.fn();
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'melt-counter',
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
      { id: KEYSET_ID, amount: Amount.from(8), secret: 's1', C: 'C1' },
      { id: KEYSET_ID, amount: Amount.from(5), secret: 's2', C: 'C2' },
    ];
    await wallet.prepareMelt('bolt11', meltQuote, proofsToSend, { onCountersReserved });
    // feeReserve 3 -> ceil(log2(3)) = 2 NUT-08 blanks: start 0, count 2, next 2
    expect(onCountersReserved).toHaveBeenCalledWith(
      expect.objectContaining({ counterKey: KEYSET_ID, start: 0, count: 2, next: 2 }),
    );
  });

  test('random-policy wallet does not reserve counters (no onCountersReserved)', async () => {
    // No seed → random outputs need no deterministic counters; the reservation callback
    // must not fire (an always-call mutant would invoke it with an undefined payload).
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const onCountersReserved = vi.fn();
    const meltQuote: MeltQuoteBolt11Response = {
      quote: 'melt-random',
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
      { id: KEYSET_ID, amount: Amount.from(13), secret: 's1', C: 'C1' },
    ];
    await wallet.prepareMelt('bolt11', meltQuote, proofsToSend, { onCountersReserved });
    expect(onCountersReserved).not.toHaveBeenCalled();
  });
});

describe('keysetId getter mutants', () => {
  test('an uninitialised wallet has no bound keyset', () => {
    // Never loaded → still PENDING; the getter must throw rather than leak the sentinel.
    const wallet = new Wallet(mint, { unit });
    expect(() => wallet.keysetId).toThrow('Wallet has no bound keyset');
  });
});

describe('withKeyset mutants', () => {
  test('carries the seed and shares the parent counter source', async () => {
    // counterInit seeds the shared ephemeral source at 9 for this keyset.
    const parent = new Wallet(mint, {
      unit,
      bip39seed: SEED,
      counterInit: { [KEYSET_ID]: 9 },
    });
    await parent.loadMint();

    const child = parent.withKeyset(KEYSET_ID);
    expect(child.keysetId).toBe(KEYSET_ID);
    // Seed carried → deterministic default (a dropped-options mutant would be random).
    expect(child.defaultOutputType().type).toBe('deterministic');
    // Shared source → the child sees the parent's reserved position (a `&&` mutant would
    // hand the child a fresh source starting at 0).
    expect(await child.counters.peekNext(KEYSET_ID)).toBe(9);
  });
});

describe('createMintQuote (generic) mutants', () => {
  test('posts the payload plus wallet unit and keeps the quoted unit', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          quote: 'gen-mint',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc...',
          unit,
          amount: 1000,
          state: MintQuoteState.UNPAID,
          expiry: null,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMintQuote('bolt11', { amount: 1000 });
    expect(body.amount).toBe(1000);
    expect(body.unit).toBe('sat');
    expect(quote.unit).toBe('sat');
  });

  test.each([{ pubkey: '' }, { pubkey: null }, { pubkey: 2 }])(
    'rejects a malformed pubkey (%j) rather than requesting an unlocked quote',
    async ({ pubkey }) => {
      let requested = false;
      server.use(
        http.post(mintUrl + '/v1/mint/quote/bolt11', () => {
          requested = true;
          return HttpResponse.json({
            quote: 'generic-malformed-pubkey',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
            request: 'lnbc...',
            unit: 'sat',
            amount: 1000,
            state: MintQuoteState.UNPAID,
            expiry: null,
            pubkey: '',
          });
        }),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      await expect(wallet.createMintQuote('bolt11', { amount: 1000, pubkey })).rejects.toThrow(
        'Invalid pubkey',
      );
      expect(requested).toBe(false);
    },
  );

  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'gen-mint-unit',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc...',
          unit: 'usd',
          amount: 1000,
          state: MintQuoteState.UNPAID,
          expiry: null,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuote('bolt11', { amount: 1000 })).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
  });
});

describe('caller-locked createMintQuoteBolt11 mutants', () => {
  const PUBKEY = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';

  test('sends the pubkey, amount, description and unit, and keeps the quoted unit', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          quote: 'locked-q',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc1u1pfake', // HRP encodes the quoted 100 sat
          unit,
          amount: 100,
          state: MintQuoteState.UNPAID,
          expiry: null,
          pubkey: PUBKEY,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMintQuoteBolt11(100, PUBKEY, { description: 'a description' });
    expect(body.pubkey).toBe(PUBKEY);
    expect(body.amount).toBe(100);
    expect(body.unit).toBe('sat');
    expect(body.description).toBe('a description');
    expect(quote.pubkey).toBe(PUBKEY);
    expect(quote.unit).toBe('sat');
  });

  test('rejects when the mint returns an unlocked quote (no pubkey)', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'locked-but-unlocked',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc1u1pfake', // HRP encodes the quoted 100 sat
          unit: 'sat',
          amount: 100,
          state: MintQuoteState.UNPAID,
          expiry: null,
          // pubkey omitted → mint failed to lock the quote
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt11(100, PUBKEY)).rejects.toThrow(
      'Mint returned unlocked mint quote',
    );
  });

  test('rejects when the mint returns a quote locked to a different pubkey', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'locked-elsewhere',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc1u1pfake', // HRP encodes the quoted 100 sat
          unit: 'sat',
          amount: 100,
          state: MintQuoteState.UNPAID,
          expiry: null,
          pubkey: '03' + PUBKEY.slice(2),
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMintQuoteBolt11(100, PUBKEY)).rejects.toThrow(
      'Mint quote is not locked to the requested pubkey',
    );
  });

  test('accepts a case-variant echo of the requested pubkey', async () => {
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'locked-upper',
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          request: 'lnbc1u1pfake', // HRP encodes the quoted 100 sat
          unit: 'sat',
          amount: 100,
          state: MintQuoteState.UNPAID,
          expiry: null,
          pubkey: PUBKEY.toUpperCase(),
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMintQuoteBolt11(100, PUBKEY);
    expect(quote.pubkey!.toLowerCase()).toBe(PUBKEY);
  });

  test('rejects a malformed pubkey (e.g. whitespace) before any request', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // normalizeSecpPubkey runs before the NUT-20 support check, so this fails on the pubkey.
    await expect(wallet.createMintQuoteBolt11(100, ' ')).rejects.toThrow('Invalid pubkey');
  });
});

describe('checkMintQuoteBolt11 mutants', () => {
  test('forwards the id from a string and from a quote object', async () => {
    const seen: string[] = [];
    server.use(
      http.get(mintUrl + '/v1/mint/quote/bolt11/:quoteId', ({ params }) => {
        seen.push(params.quoteId as string);
        return HttpResponse.json({
          quote: params.quoteId,
          request: 'lnbc10n1pfake', // HRP encodes the quoted 1 sat
          unit: 'sat',
          amount: 1,
          state: MintQuoteState.UNPAID,
          expiry: null,
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await wallet.checkMintQuoteBolt11('str-id');
    await wallet.checkMintQuoteBolt11({
      quote: 'obj-id',
      unit: 'sat',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
    } as MintQuoteBolt11Response);
    expect(seen).toEqual(['str-id', 'obj-id']);
  });
});

describe('prepareMint signing / policy mutants', () => {
  test('signs a locked quote using an array privkey selected by pubkey', async () => {
    const PUBKEY = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const PRIVKEY = '0000000000000000000000000000000000000000000000000000000000000001';
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const quote = {
      quote: 'locked-mint',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      unit: 'sat',
      pubkey: PUBKEY,
    } as unknown as MintQuoteBolt11Response;
    // pubkey drives findSigningKey over the array. A `'pubkey'` -> `''` mutant drops the
    // pubkey, hits the "multiple privkeys without pubkey" guard, and throws instead.
    const preview = await wallet.prepareMint('bolt11', 1, quote, { privkey: [PRIVKEY] });
    expect(typeof preview.signature).toBe('string');
  });

  test('random-policy prepareMint does not fire onCountersReserved', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const onCountersReserved = vi.fn();
    const quote: MintQuoteBolt11Response = {
      quote: 'q-random',
      request: 'lnbc...',
      amount: Amount.from(3),
      unit: 'sat',
      method: 'bolt11',
      state: MintQuoteState.UNPAID,
      expiry: null,
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
    };
    await wallet.prepareMint('bolt11', 3, quote, { onCountersReserved });
    expect(onCountersReserved).not.toHaveBeenCalled();
  });
});

describe('mintProofsBolt11 mutants', () => {
  test('validates a quote object rather than treating it as a string id', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    // A wrong-unit quote object must be rejected by assertQuoteUnit. A mutant that always
    // takes the string-id branch would skip validation and fail later with a different error.
    await expect(
      wallet.mintProofsBolt11(1, {
        quote: 'x',
        unit: 'usd',
        amount_paid: Amount.from(0),
        amount_issued: Amount.from(0),
      } as MintQuoteBolt11Response),
    ).rejects.toThrow("Quote unit 'usd' does not match wallet unit 'sat'");
  });
});

describe('createMeltQuote (generic) mutants', () => {
  test('posts the wallet unit and keeps the quoted unit', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          quote: 'gen-melt',
          amount: 10,
          unit,
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          payment_preimage: null,
          request: 'lnbc-x',
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMeltQuote('bolt11', { request: 'lnbc-x' });
    expect(body.unit).toBe('sat');
    expect(quote.unit).toBe('sat');
  });

  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'gen-melt-unit',
          amount: 10,
          unit: 'usd',
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          payment_preimage: null,
          request: 'lnbc-x',
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMeltQuote('bolt11', { request: 'lnbc-x' })).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
  });
});

describe('createMeltQuoteBolt11 amount-invoice mutants', () => {
  test('an amount-encoding invoice without amountMsat skips the amountless guard', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'melt-amt-invoice',
          amount: 2000,
          unit: 'sat',
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          payment_preimage: null,
          request: invoice,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    // No amountMsat → the invoice-already-has-amount check must be skipped. A mutant that
    // always runs it would throw "amountMsat supplied but invoice already contains an amount".
    const quote = await wallet.createMeltQuoteBolt11(invoice);
    expect(quote.quote).toBe('melt-amt-invoice');
  });
});

describe('createMeltQuoteBolt12 mutants', () => {
  test('omits options when no amountMsat is supplied', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt12', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          quote: 'melt-bolt12',
          amount: 100,
          unit: 'sat',
          fee_reserve: 2,
          state: MeltQuoteState.UNPAID,
          expiry: 9999999999,
          payment_preimage: null,
          request: 'lno1offer...',
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    // No amountMsat → the parseAmount ternary must not run (a `-> true` mutant would call
    // parseAmount(undefined) and throw); options stay undefined.
    const quote = await wallet.createMeltQuoteBolt12('lno1offer...');
    expect(quote.quote).toBe('melt-bolt12');
    expect(body.options).toBeUndefined();
    // The v4 shape, an amount in the second slot, is refused with a pointer to options.
    await expect(
      wallet.createMeltQuoteBolt12('lno1offer...', 1000 as unknown as { amountMsat: number }),
    ).rejects.toThrow('now passed in options');
  });

  function bolt12MeltQuoteJson(amount: number, unitStr = 'sat') {
    return {
      quote: 'melt-bolt12-amount',
      amount,
      unit: unitStr,
      fee_reserve: 2,
      state: MeltQuoteState.UNPAID,
      expiry: 9999999999,
      payment_preimage: null,
      request: 'lno1amountless-offer',
    };
  }

  test('accepts a quote that rounds an explicit offer amount up to the next sat', async () => {
    server.use(
      http.post(
        mintUrl + '/v1/melt/quote/bolt12',
        () => HttpResponse.json(bolt12MeltQuoteJson(2)), // ceil(1,500 msat / 1,000)
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMeltQuoteBolt12('lno1amountless-offer', { amountMsat: 1500 });
    expect(quote.amount.toString()).toBe('2');
  });

  test('rejects a quote above the explicit offer amount', async () => {
    server.use(
      http.post(
        mintUrl + '/v1/melt/quote/bolt12',
        () => HttpResponse.json(bolt12MeltQuoteJson(100)), // 1,000 msat asked
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(
      wallet.createMeltQuoteBolt12('lno1amountless-offer', { amountMsat: 1000 }),
    ).rejects.toThrow(/exceeds the requested amount/i);
  });

  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/bolt12', () =>
        HttpResponse.json(bolt12MeltQuoteJson(1, 'usd')),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(
      wallet.createMeltQuoteBolt12('lno1amountless-offer', { amountMsat: 1000 }),
    ).rejects.toThrow("Quote unit 'usd' does not match wallet unit 'sat'");
  });
});

describe('createMeltQuoteOnchain mutants', () => {
  test('keeps the unit the mint quoted', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/onchain', () =>
        HttpResponse.json({
          quote: 'onchain-melt',
          request: 'bc1qrecipient',
          amount: 10,
          unit,
          fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          selected_fee_index: null,
          outpoint: null,
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const quote = await wallet.createMeltQuoteOnchain('bc1qrecipient', 10);
    expect(quote.unit).toBe('sat');
  });

  function onchainMeltQuoteJson(amount: number, unitStr = 'sat') {
    return {
      quote: 'onchain-melt-amount',
      request: 'bc1qrecipient',
      amount,
      unit: unitStr,
      fee_options: [{ fee_index: 0, fee_reserve: 2, estimated_blocks: 6 }],
      state: MeltQuoteState.UNPAID,
      expiry: 3600,
      selected_fee_index: null,
      outpoint: null,
    };
  }

  test.each([9, 100])(
    'rejects a quoted amount (%s) that differs from the requested amount',
    async (amount) => {
      server.use(
        http.post(mintUrl + '/v1/melt/quote/onchain', () =>
          HttpResponse.json(onchainMeltQuoteJson(amount)),
        ),
      );
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      await expect(wallet.createMeltQuoteOnchain('bc1qrecipient', 10)).rejects.toThrow(
        'Melt quote amount does not match',
      );
    },
  );

  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.post(mintUrl + '/v1/melt/quote/onchain', () =>
        HttpResponse.json(onchainMeltQuoteJson(10, 'usd')),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    await expect(wallet.createMeltQuoteOnchain('bc1qrecipient', 10)).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
  });
});

describe('createMultiPathMeltQuote mutants', () => {
  test('accepts when the wallet unit is among several NUT-15 methods', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({
          ...mintInfoResp,
          nuts: {
            ...mintInfoResp.nuts,
            15: {
              methods: [
                { method: 'bolt11', unit: 'sat' },
                { method: 'bolt11', unit: 'usd' },
              ],
            },
          },
        }),
      ),
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'mpp-quote',
          amount: 5,
          unit: 'sat',
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          payment_preimage: null,
          request: invoice,
        }),
      ),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();
    // `some` must match the sat entry among the two methods. An `every` mutant would reject
    // because the usd entry does not match.
    const quote = await wallet.createMultiPathMeltQuote(invoice, 5000);
    expect(quote.quote).toBe('mpp-quote');
  });

  test('rejects a quote denominated in a different unit', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({
          ...mintInfoResp,
          nuts: { ...mintInfoResp.nuts, 15: { methods: [{ method: 'bolt11', unit: 'sat' }] } },
        }),
      ),
      http.post(mintUrl + '/v1/melt/quote/bolt11', () =>
        HttpResponse.json({
          quote: 'mpp-quote-unit',
          amount: 5,
          unit: 'usd',
          fee_reserve: 1,
          state: MeltQuoteState.UNPAID,
          expiry: 3600,
          payment_preimage: null,
          request: invoice,
        }),
      ),
    );
    const wallet = new Wallet(mintUrl, { unit });
    await wallet.loadMint();

    await expect(wallet.createMultiPathMeltQuote(invoice, 5000)).rejects.toThrow(
      "Quote unit 'usd' does not match wallet unit 'sat'",
    );
  });
});

describe('batchRestore mutants', () => {
  test('advances the counter forwards and forwards the keysetId to restore', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: SEED });
    await wallet.loadMint();
    const fakeProof = {
      id: KEYSET_ID,
      amount: Amount.from(1),
      secret: 's',
      C: 'C',
    } as unknown as Proof;
    // the scan step is private; stub it by name to pin the counters it is handed
    const restoreSpy = vi
      .spyOn(wallet as unknown as { restoreUnspent: () => unknown }, 'restoreUnspent')
      .mockResolvedValueOnce({ proofs: [fakeProof], lastCounterWithSignature: 0, used: true })
      .mockResolvedValueOnce({ proofs: [fakeProof], lastCounterWithSignature: 1, used: true })
      .mockResolvedValueOnce({ proofs: [fakeProof], lastCounterWithSignature: 2, used: true })
      .mockResolvedValueOnce({ proofs: [fakeProof], lastCounterWithSignature: 3, used: true })
      .mockResolvedValue({ proofs: [], used: false });

    await wallet.batchRestore({ gapLimit: 1, batchSize: 1, keysetId: KEYSET_ID });

    // Counters 0-3 are handed out in order (a `-` mutant in the start math would probe -1).
    expect(restoreSpy).toHaveBeenNthCalledWith(1, 0, 1, KEYSET_ID, expect.anything());
    expect(restoreSpy).toHaveBeenNthCalledWith(2, 1, 1, KEYSET_ID, expect.anything());
    // Every batch so far was used, so the fifth must start at counter 4 (a `-=` advance mutant goes negative).
    expect(restoreSpy).toHaveBeenNthCalledWith(5, 4, 1, KEYSET_ID, expect.anything());
  });
});

describe('public argument guards', () => {
  test('getKeyset(null) is looked up as given, not read as the bound keyset', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    expect(() => wallet.getKeyset(null as unknown as string)).toThrow();
  });

  test('batchRestore refuses the v4 positional form', async () => {
    const wallet = new Wallet(mint, { unit, bip39seed: new Uint8Array(64).fill(1) });
    await wallet.loadMint();
    const v4 = wallet.batchRestore.bind(wallet) as unknown as (
      ...args: unknown[]
    ) => Promise<unknown>;
    await expect(v4(300)).rejects.toThrow(/one options object/);
    // Defaulted first argument, then a batch size: nothing in the options slot to refuse.
    await expect(v4(undefined, 100)).rejects.toThrow(/one options object/);
  });
});
