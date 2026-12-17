import { sha256 } from '@noble/hashes/sha2.js';
import { HttpResponse, http, type JsonBodyType } from 'msw';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { CallerAbortError, Mint, Wallet, type MintQuoteLookupSignRequest } from '../../src';
import { schnorrSignDigest, taggedHash, verifyMintQuoteLookupSignature } from '../../src/crypto';

import { mintInfoResp, mintUrl, unit, useTestServer } from './_setup';

const server = useTestServer();

const PRIVKEY = '0000000000000000000000000000000000000000000000000000000000000001';
const PUBKEY = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PRIVKEY2 = '0000000000000000000000000000000000000000000000000000000000000002';
const PUBKEY2 = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const PRIVKEY3 = '0000000000000000000000000000000000000000000000000000000000000003';
const MINT_PUBKEY = mintInfoResp.pubkey as string;
const NOW = 1788825600;

type LookupBody = {
  pubkeys: string[];
  pubkey_signatures: string[];
  timestamp: number;
  only_mintable?: boolean;
  limit?: number;
  cursor?: string;
};

function quote(id: string, pubkey = PUBKEY, updatedAt = 1) {
  return {
    quote: id,
    request: 'lnbc100...',
    unit: 'sat',
    method: 'bolt11',
    amount: 100,
    amount_paid: 100,
    amount_issued: 0,
    updated_at: updatedAt,
    state: 'PAID',
    expiry: null,
    pubkey,
  };
}

// Serves the given pages in order and records every request body.
function servePages(pages: JsonBodyType[], method = 'bolt11'): LookupBody[] {
  const bodies: LookupBody[] = [];
  server.use(
    http.post(`${mintUrl}/v1/mint/quote/${method}/pubkey`, async ({ request }) => {
      bodies.push((await request.json()) as LookupBody);
      return HttpResponse.json(pages[Math.min(bodies.length, pages.length) - 1]);
    }),
  );
  return bodies;
}

// A fresh Mint per wallet, so a test's own /v1/info reply is the one loaded.
async function loadedWallet(): Promise<Wallet> {
  const wallet = new Wallet(new Mint(mintUrl), { unit });
  await wallet.loadMint();
  return wallet;
}

// Every signature in the body must verify against the lookup the body describes.
function expectSigned(body: LookupBody, method = 'bolt11') {
  const lookup = {
    method,
    mintPubkey: MINT_PUBKEY,
    timestamp: body.timestamp,
    pubkeys: body.pubkeys,
    onlyMintable: body.only_mintable ?? false,
  };
  body.pubkeys.forEach((pubkey, i) => {
    expect(verifyMintQuoteLookupSignature(pubkey, lookup, body.pubkey_signatures[i])).toBe(true);
  });
}

describe('Wallet.getMintQuotesByPubkey', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('signs one lookup with every key, in pubkey order', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 + 999 });
    const bodies = servePages([{ quotes: [quote('q1'), quote('q2', PUBKEY2)], next_cursor: null }]);
    const wallet = await loadedWallet();

    // Keys are matched to pubkeys, so their own order is free and a spare key is ignored.
    const quotes = await wallet.getMintQuotesByPubkey([PUBKEY, PUBKEY2], {
      privkey: [PRIVKEY3, PRIVKEY2, PRIVKEY],
    });

    expect(bodies).toHaveLength(1);
    expect(bodies[0].pubkeys).toEqual([PUBKEY, PUBKEY2]);
    expect(bodies[0].timestamp).toBe(NOW);
    expect(bodies[0].only_mintable).toBe(false);
    expect(bodies[0]).not.toHaveProperty('limit');
    expect(bodies[0]).not.toHaveProperty('cursor');
    expectSigned(bodies[0]);
    expect(quotes.map((q) => q.quote)).toEqual(['q1', 'q2']);
    expect(quotes[0].amount_paid.toBigInt()).toBe(100n);
  });

  test('sign covers only the keys no privkey matches', async () => {
    const bodies = servePages([{ quotes: [], next_cursor: null }]);
    const wallet = await loadedWallet();
    const requests: MintQuoteLookupSignRequest[] = [];
    const sign = vi.fn(async (request: MintQuoteLookupSignRequest) => {
      requests.push(request);
      return schnorrSignDigest(request.digest, PRIVKEY2);
    });

    await wallet.getMintQuotesByPubkey([PUBKEY, PUBKEY2.toUpperCase()], {
      privkey: PRIVKEY,
      sign,
    });

    expect(sign).toHaveBeenCalledTimes(1);
    expect(requests[0].pubkey).toBe(PUBKEY2);
    // A signer can rebuild the digest from the container it is shown.
    expect(taggedHash('Cashu_MintQuoteLookup', sha256(requests[0].lookupMessage))).toEqual(
      requests[0].digest,
    );
    expect(requests[0].lookupMessage[0]).toBe(0xf2);
    expectSigned(bodies[0]);
  });

  test.each<[string, unknown]>([
    ['from another key', schnorrSignDigest('00'.repeat(32), PRIVKEY3)],
    ['that is not a string', undefined],
  ])('refuses a sign reply %s before any request', async (_case, reply) => {
    const bodies = servePages([{ quotes: [], next_cursor: null }]);
    const wallet = await loadedWallet();

    await expect(
      wallet.getMintQuotesByPubkey([PUBKEY], { sign: async () => reply as string }),
    ).rejects.toThrow(`invalid signature for ${PUBKEY}`);
    expect(bodies).toHaveLength(0);
  });

  test('follows each cursor to the end on one signature set', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
    const bodies = servePages([
      { quotes: [quote('q1')], next_cursor: 'c1' },
      { quotes: [quote('q2')], next_cursor: 'c2' },
      { quotes: [quote('q3')], next_cursor: null },
    ]);
    const wallet = await loadedWallet();

    const quotes = await wallet.getMintQuotesByPubkey([PUBKEY], {
      privkey: PRIVKEY,
      onlyMintable: true,
      limit: 1,
    });

    expect(quotes.map((q) => q.quote)).toEqual(['q1', 'q2', 'q3']);
    expect(bodies.map((b) => b.cursor)).toEqual([undefined, 'c1', 'c2']);
    expect(new Set(bodies.map((b) => b.pubkey_signatures[0])).size).toBe(1);
    for (const body of bodies) {
      expect(body.timestamp).toBe(NOW);
      expect(body.only_mintable).toBe(true);
      expect(body.limit).toBe(1);
      expectSigned(body);
    }
  });

  test('signs again once the signatures near the end of the mint window', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
    const pages = [
      { quotes: [quote('q1')], next_cursor: 'c1' },
      { quotes: [quote('q2')], next_cursor: 'c2' },
      { quotes: [quote('q3')], next_cursor: null },
    ];
    const bodies: LookupBody[] = [];
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11/pubkey', async ({ request }) => {
        bodies.push((await request.json()) as LookupBody);
        // Each page takes two minutes to arrive.
        vi.setSystemTime(Date.now() + 120_000);
        return HttpResponse.json(pages[bodies.length - 1]);
      }),
    );
    const wallet = await loadedWallet();
    const sign = vi.fn(async (request: MintQuoteLookupSignRequest) =>
      schnorrSignDigest(request.digest, PRIVKEY),
    );

    await wallet.getMintQuotesByPubkey([PUBKEY], { sign });

    expect(bodies.map((b) => b.timestamp)).toEqual([NOW, NOW, NOW + 240]);
    expect(sign).toHaveBeenCalledTimes(2);
    for (const body of bodies) expectSigned(body);
  });

  test('returns a repeated quote once, keeping the newer response', async () => {
    servePages([
      { quotes: [quote('q1', PUBKEY, 5), quote('q2', PUBKEY, 5)], next_cursor: 'c1' },
      {
        quotes: [quote('q1', PUBKEY, 9), quote('q2', PUBKEY, 2), quote('q3')],
        next_cursor: null,
      },
    ]);
    const wallet = await loadedWallet();

    const quotes = await wallet.getMintQuotesByPubkey([PUBKEY], { privkey: PRIVKEY });

    expect(quotes.map((q) => [q.quote, q.updated_at])).toEqual([
      ['q1', 9],
      ['q2', 5],
      ['q3', 1],
    ]);
  });

  test('a repeat without updated_at replaces the earlier response', async () => {
    const stale = { ...quote('q1'), amount_issued: 0, updated_at: null };
    const fresh = { ...quote('q1'), amount_issued: 100, updated_at: null };
    servePages([
      { quotes: [stale, quote('q2')], next_cursor: 'c1' },
      { quotes: [fresh, quote('q3')], next_cursor: null },
    ]);
    const wallet = await loadedWallet();

    const quotes = await wallet.getMintQuotesByPubkey([PUBKEY], { privkey: PRIVKEY });

    expect(quotes.map((q) => q.quote)).toEqual(['q1', 'q2', 'q3']);
    expect(quotes[0].amount_issued.toBigInt()).toBe(100n);
  });

  test('refuses a scan that outgrows the quote ceiling', async () => {
    const quotes = Array.from({ length: 10_001 }, (_, i) => quote(`q${i}`));
    servePages([{ quotes, next_cursor: null }]);
    const wallet = await loadedWallet();

    await expect(wallet.getMintQuotesByPubkey([PUBKEY], { privkey: PRIVKEY })).rejects.toThrow(
      'exceeds 10000 quotes',
    );
  });

  test('stops when a page adds no new quote but points onward', async () => {
    const bodies = servePages([{ quotes: [quote('q1')], next_cursor: 'again' }]);
    const wallet = await loadedWallet();

    await expect(wallet.getMintQuotesByPubkey([PUBKEY], { privkey: PRIVKEY })).rejects.toThrow(
      'no new quotes',
    );
    expect(bodies).toHaveLength(2);
  });

  test('routes the method into the path and the signature', async () => {
    const bodies = servePages([{ quotes: [], next_cursor: null }], 'bolt12');
    const wallet = await loadedWallet();

    await expect(
      wallet.getMintQuotesByPubkey([PUBKEY], { privkey: PRIVKEY, method: 'bolt12' }),
    ).resolves.toEqual([]);
    expectSigned(bodies[0], 'bolt12');
  });

  test('an aborted signal ends the scan between pages', async () => {
    const controller = new AbortController();
    const bodies: LookupBody[] = [];
    server.use(
      http.post(mintUrl + '/v1/mint/quote/bolt11/pubkey', async ({ request }) => {
        bodies.push((await request.json()) as LookupBody);
        controller.abort();
        return HttpResponse.json({ quotes: [quote(`q${bodies.length}`)], next_cursor: 'more' });
      }),
    );
    const wallet = await loadedWallet();

    await expect(
      wallet.getMintQuotesByPubkey([PUBKEY], { privkey: PRIVKEY, signal: controller.signal }),
    ).rejects.toThrow(CallerAbortError);
    expect(bodies).toHaveLength(1);
  });

  test.each<[string, unknown, string]>([
    ['no keys', [], 'non-empty array'],
    ['a single key string', PUBKEY, 'non-empty array'],
    ['a repeated key', [PUBKEY, PUBKEY], 'repeats a pubkey'],
    ['an x-only key', [PUBKEY.slice(2)], 'Invalid pubkey'],
    ['a key with no signer', [PUBKEY, PUBKEY2], 'needs its privkey or a sign callback'],
  ])('rejects %s before any request', async (_case, pubkeys, message) => {
    const bodies = servePages([{ quotes: [], next_cursor: null }]);
    const wallet = await loadedWallet();

    await expect(
      wallet.getMintQuotesByPubkey(pubkeys as string[], { privkey: PRIVKEY }),
    ).rejects.toThrow(message);
    expect(bodies).toHaveLength(0);
  });

  test('rejects a call with no signer at all', async () => {
    const wallet = await loadedWallet();

    await expect(wallet.getMintQuotesByPubkey([PUBKEY])).rejects.toThrow(
      'needs its privkey or a sign callback',
    );
  });

  test('rejects more keys than the mint accepts in one array', async () => {
    server.use(
      http.get(mintUrl + '/v1/info', () =>
        HttpResponse.json({ ...mintInfoResp, max_array_length: 1 }),
      ),
    );
    const wallet = await loadedWallet();

    await expect(
      wallet.getMintQuotesByPubkey([PUBKEY, PUBKEY2], { privkey: [PRIVKEY, PRIVKEY2] }),
    ).rejects.toThrow("exceeds the mint's array limit of 1");
  });

  test('rejects when the mint publishes no pubkey', async () => {
    const { pubkey: _drop, ...noPubkeyInfo } = mintInfoResp as Record<string, unknown>;
    server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(noPubkeyInfo)));
    const wallet = await loadedWallet();

    await expect(wallet.getMintQuotesByPubkey([PUBKEY], { privkey: PRIVKEY })).rejects.toThrow(
      'Mint does not publish a pubkey',
    );
  });
});
