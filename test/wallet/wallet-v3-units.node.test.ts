import { hexToBytes, bytesToHex } from '@noble/hashes/utils.js';
import { HttpResponse, http } from 'msw';
import { describe, expect, test, vi } from 'vitest';

import { CallerAbortError, Wallet, quoteCounterKey, type OperationCounters } from '../../src';
import { getPubKeyFromPrivKey } from '../../src/crypto/curve_secp';
import { deriveKeyPair, deriveQuoteLockKey } from '../../src/crypto/NUT13';
import { Amount } from '../../src/model/Amount';
import type { Proof } from '../../src/model/types';

import { mintInfoResp, useTestServer } from './_setup';

const server = useTestServer();
const mintUrl = 'http://localhost:3338';
const MINT_PUBKEY: string = mintInfoResp.pubkey;
const BLS_ID = `02${'ab'.repeat(32)}`;
const POINT = `02${'cd'.repeat(32)}`;

describe('Wallet._normalizeWitness', () => {
  const wallet = new Wallet(mintUrl, { unit: 'sat' });
  const normalize = (proof: Proof) =>
    (wallet as unknown as { _normalizeWitness(p: Proof): string | undefined })._normalizeWitness(
      proof,
    );

  test('keeps a v3 transaction witness, serializing object forms', () => {
    const base: Proof = { id: BLS_ID, amount: Amount.from(1), secret: POINT, C: '00'.repeat(48) };
    expect(normalize({ ...base, witness: '{"signatures":["ab"]}' })).toBe('{"signatures":["ab"]}');
    expect(normalize({ ...base, witness: { signatures: ['ab'] } })).toBe('{"signatures":["ab"]}');
    expect(normalize(base)).toBeUndefined();
  });

  test('strips a stray witness from a plain pre-v3 secret', () => {
    const legacy: Proof = {
      id: `00${'11'.repeat(16)}`,
      amount: Amount.from(1),
      secret: 'plain-text-secret',
      C: 'aa'.repeat(33),
      witness: '{"signatures":["ab"]}',
    };
    expect(normalize(legacy)).toBeUndefined();
  });
});

describe('Wallet quote lock keys', () => {
  const SEED = hexToBytes('11'.repeat(64));

  test('createQuoteLockKey derives from the seed under the mint identity and consumes its quote counter', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    const first = await wallet.createQuoteLockKey();
    expect(bytesToHex(deriveQuoteLockKey(SEED, MINT_PUBKEY, 0))).toBe(first.privkey);
    expect(bytesToHex(getPubKeyFromPrivKey(hexToBytes(first.privkey)))).toBe(first.pubkey);
    // The counter moved: the next key is a different derivation.
    const second = await wallet.createQuoteLockKey();
    expect(bytesToHex(deriveQuoteLockKey(SEED, MINT_PUBKEY, 1))).toBe(second.privkey);
  });

  test('createQuoteLockKey is random without a seed', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat' });
    const a = await wallet.createQuoteLockKey();
    const b = await wallet.createQuoteLockKey();
    expect(a.privkey).not.toBe(b.privkey);
    expect(bytesToHex(getPubKeyFromPrivKey(hexToBytes(a.privkey)))).toBe(a.pubkey);
  });

  test('createQuoteLockKey emits countersReserved under the per-mint key', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    const seen: OperationCounters[] = [];
    wallet.on.countersReserved((p) => seen.push(p));
    await wallet.createQuoteLockKey();
    await wallet.createQuoteLockKey();
    const counterKey = quoteCounterKey(MINT_PUBKEY);
    expect(quoteCounterKey(MINT_PUBKEY.toUpperCase())).toBe(counterKey);
    expect(seen).toEqual([
      { counterKey, start: 0, count: 1, next: 1 },
      { counterKey, start: 1, count: 1, next: 2 },
    ]);
  });

  test('createQuoteLockKey({ random: true }) skips the seed and the quote counter', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    const seen: OperationCounters[] = [];
    wallet.on.countersReserved((p) => seen.push(p));
    const throwaway = await wallet.createQuoteLockKey({ random: true });
    expect(throwaway.privkey).not.toBe(bytesToHex(deriveQuoteLockKey(SEED, MINT_PUBKEY, 0)));
    expect(bytesToHex(getPubKeyFromPrivKey(hexToBytes(throwaway.privkey)))).toBe(throwaway.pubkey);
    expect(seen).toEqual([]);
    // The counter did not move: the next seeded key still derives at 0.
    const first = await wallet.createQuoteLockKey();
    expect(bytesToHex(deriveQuoteLockKey(SEED, MINT_PUBKEY, 0))).toBe(first.privkey);
  });

  test('a seeded wallet refuses to derive at a mint with no NUT-06 pubkey unless random', async () => {
    const { pubkey: _dropped, ...unidentified } = mintInfoResp;
    server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(unidentified)));
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    await expect(wallet.createQuoteLockKey()).rejects.toThrow(/publishes no NUT-06 pubkey/);
    await expect(wallet.recoverQuoteLockKey(POINT)).rejects.toThrow(/publishes no NUT-06 pubkey/);
    const { pubkey, privkey } = await wallet.createQuoteLockKey({ random: true });
    expect(bytesToHex(getPubKeyFromPrivKey(hexToBytes(privkey)))).toBe(pubkey);
  });

  test('recoverQuoteLockKey scans the seed to the quote pubkey, and misses cleanly', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    const expected = deriveQuoteLockKey(SEED, MINT_PUBKEY, 3);
    const pubkey = bytesToHex(getPubKeyFromPrivKey(expected));
    await expect(wallet.recoverQuoteLockKey(pubkey.toUpperCase())).resolves.toBe(
      bytesToHex(expected),
    );
    // A pubkey this seed never derived scans to nothing rather than guessing.
    const foreign = bytesToHex(getPubKeyFromPrivKey(hexToBytes('22'.repeat(32))));
    await expect(wallet.recoverQuoteLockKey(foreign)).resolves.toBeUndefined();
  });

  test('recoverQuoteLockKey stays responsive and stops on abort during a long scan', async () => {
    // A persisted counter this high puts the scan bound far past anything that finishes.
    const wallet = new Wallet(mintUrl, {
      unit: 'sat',
      bip39seed: SEED,
      counterInit: { [quoteCounterKey(MINT_PUBKEY)]: 1_000_000_000 },
    });
    await wallet.loadMint();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const foreign = bytesToHex(getPubKeyFromPrivKey(hexToBytes('22'.repeat(32))));
    await expect(
      wallet.recoverQuoteLockKey(foreign, { signal: controller.signal }),
    ).rejects.toBeInstanceOf(CallerAbortError);
  });

  test('recoverQuoteLockKey moves the quote counter past a key at or beyond it', async () => {
    const counterKey = quoteCounterKey(MINT_PUBKEY);
    const wallet = new Wallet(mintUrl, {
      unit: 'sat',
      bip39seed: SEED,
      counterInit: { [counterKey]: 2 },
    });
    await wallet.loadMint();
    const events: OperationCounters[] = [];
    wallet.on.countersReserved((e) => events.push(e));
    const pubkeyAt = (counter: number) =>
      bytesToHex(getPubKeyFromPrivKey(deriveQuoteLockKey(SEED, MINT_PUBKEY, counter)));

    // Below the counter: nothing moves and nothing is reported.
    await wallet.recoverQuoteLockKey(pubkeyAt(1));
    expect(events).toEqual([]);
    expect(await wallet.counters.peekNext(counterKey)).toBe(2);

    await wallet.recoverQuoteLockKey(pubkeyAt(2));
    await wallet.recoverQuoteLockKey(pubkeyAt(5));
    expect(events).toEqual([
      { counterKey, start: 2, count: 1, next: 3 },
      { counterKey, start: 3, count: 3, next: 6 },
    ]);
    expect((await wallet.createQuoteLockKey()).pubkey).toBe(pubkeyAt(6));
  });

  test('recoverQuoteLockKey scans a former mint identity when given its pubkey', async () => {
    const former = bytesToHex(getPubKeyFromPrivKey(hexToBytes('33'.repeat(32))));
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    const events: OperationCounters[] = [];
    wallet.on.countersReserved((e) => events.push(e));
    const expected = deriveQuoteLockKey(SEED, former, 2);
    const pubkey = bytesToHex(getPubKeyFromPrivKey(expected));
    // The current identity never derived it.
    await expect(wallet.recoverQuoteLockKey(pubkey)).resolves.toBeUndefined();
    await expect(
      wallet.recoverQuoteLockKey(pubkey, { mintPubkey: former.toUpperCase() }),
    ).resolves.toBe(bytesToHex(expected));
    // The former identity's cursor moves; the current one is untouched.
    expect(events).toEqual([{ counterKey: quoteCounterKey(former), start: 0, count: 3, next: 3 }]);
    expect(await wallet.counters.peekNext(quoteCounterKey(MINT_PUBKEY))).toBe(0);
  });

  test("recoverQuoteLockKey scans the NUT-20 path only for derivation 'bip32'", async () => {
    // The path has no mint in it, so it needs no NUT-06 pubkey.
    const { pubkey: _dropped, ...unidentified } = mintInfoResp;
    server.use(http.get(mintUrl + '/v1/info', () => HttpResponse.json(unidentified)));
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    const events: OperationCounters[] = [];
    wallet.on.countersReserved((e) => events.push(e));
    const lost = deriveKeyPair(SEED, 'QuoteLock', 4);
    await expect(wallet.recoverQuoteLockKey(lost.pubkey, { derivation: 'bip32' })).resolves.toBe(
      lost.privkey,
    );
    const hmacKey = bytesToHex(getPubKeyFromPrivKey(deriveQuoteLockKey(SEED, MINT_PUBKEY, 0)));
    await expect(
      wallet.recoverQuoteLockKey(hmacKey, { derivation: 'bip32' }),
    ).resolves.toBeUndefined();
    // Recovery only: no cursor is kept for a path the wallet never issues on.
    expect(events).toEqual([]);
  });

  test('recoverQuoteLockKey scans exactly the counters from minCounter to maxCounter', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    // Past the default depth of 1024, on either derivation.
    const far = deriveKeyPair(SEED, 'QuoteLock', 1500);
    const bip32 = (range: { minCounter?: number; maxCounter?: number }) =>
      wallet.recoverQuoteLockKey(far.pubkey, { derivation: 'bip32', ...range });
    await expect(bip32({})).resolves.toBeUndefined();
    await expect(bip32({ maxCounter: 1499 })).resolves.toBeUndefined();
    await expect(bip32({ maxCounter: 1500 })).resolves.toBe(far.privkey);
    await expect(bip32({ minCounter: 1500 })).resolves.toBe(far.privkey);
    await expect(bip32({ minCounter: 1501, maxCounter: 1600 })).resolves.toBeUndefined();

    const hmac = deriveQuoteLockKey(SEED, MINT_PUBKEY, 1500);
    const hmacPubkey = bytesToHex(getPubKeyFromPrivKey(hmac));
    await expect(wallet.recoverQuoteLockKey(hmacPubkey)).resolves.toBeUndefined();
    await expect(
      wallet.recoverQuoteLockKey(hmacPubkey, { minCounter: 1500, maxCounter: 1500 }),
    ).resolves.toBe(bytesToHex(hmac));
    expect(await wallet.counters.peekNext(quoteCounterKey(MINT_PUBKEY))).toBe(1501);

    // With no maxCounter the scan runs 1024 counters from minCounter.
    const further = deriveQuoteLockKey(SEED, MINT_PUBKEY, 2100);
    const furtherPubkey = bytesToHex(getPubKeyFromPrivKey(further));
    await expect(
      wallet.recoverQuoteLockKey(furtherPubkey, { minCounter: 1000 }),
    ).resolves.toBeUndefined();
    await expect(wallet.recoverQuoteLockKey(furtherPubkey, { minCounter: 1100 })).resolves.toBe(
      bytesToHex(further),
    );
  });

  test('recoverQuoteLockKey refuses a counter range it cannot scan', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    const foreign = bytesToHex(getPubKeyFromPrivKey(hexToBytes('22'.repeat(32))));
    const scan = (range: { minCounter?: number; maxCounter?: number }, bip32 = false) =>
      wallet.recoverQuoteLockKey(foreign, { ...range, ...(bip32 && { derivation: 'bip32' }) });
    await expect(scan({ minCounter: -1 })).rejects.toThrow(/must be integers/);
    await expect(scan({ maxCounter: 1.5 })).rejects.toThrow(/must be integers/);
    await expect(scan({ minCounter: 5, maxCounter: 4 })).rejects.toThrow(/below minCounter/);
    // A BIP-32 counter is a non-hardened index; the HMAC counter has no such limit.
    await expect(scan({ maxCounter: 2 ** 31 }, true)).rejects.toThrow(/must be integers/);
    await expect(scan({ minCounter: 2 ** 31, maxCounter: 2 ** 31 })).resolves.toBeUndefined();
    // The default end stops at the last index the path has.
    await expect(scan({ minCounter: 2 ** 31 - 1 }, true)).resolves.toBeUndefined();
    await expect(scan({ minCounter: 2 ** 31 }, true)).rejects.toThrow(/must be integers/);
  });

  test('recoverQuoteLockKey keeps the two derivations apart', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: SEED });
    await wallet.loadMint();
    const bip32Key = deriveKeyPair(SEED, 'QuoteLock', 0);
    await expect(wallet.recoverQuoteLockKey(bip32Key.pubkey)).resolves.toBeUndefined();
    await expect(
      wallet.recoverQuoteLockKey(bip32Key.pubkey, { derivation: 'hmac' }),
    ).resolves.toBeUndefined();
    await expect(
      wallet.recoverQuoteLockKey(bip32Key.pubkey, { derivation: 'bip32', mintPubkey: MINT_PUBKEY }),
    ).rejects.toThrow(/mintPubkey does not apply/);
    await expect(
      wallet.recoverQuoteLockKey(bip32Key.pubkey, { derivation: 'bip44' as 'bip32' }),
    ).rejects.toThrow(/derivation must be/);
  });

  test('recoverQuoteLockKey without a seed throws, not a silent miss', async () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat' });
    await expect(wallet.recoverQuoteLockKey(POINT)).rejects.toThrow(
      'recoverQuoteLockKey requires a seeded wallet',
    );
  });
});

describe('Wallet v3 mint preparation', () => {
  const v3Keyset = { id: BLS_ID, hasHexId: true, active: true, keys: { 1: 'aa'.repeat(48) } };
  const withV3Keyset = () => {
    const wallet = new Wallet(mintUrl, { unit: 'sat' });
    vi.spyOn(
      wallet as unknown as { getOutputKeyset: () => unknown },
      'getOutputKeyset',
    ).mockReturnValue(v3Keyset);
    vi.spyOn(
      wallet as unknown as { requireSupport: () => void },
      'requireSupport',
    ).mockImplementation(() => undefined);
    return wallet;
  };

  test('mintProofsBolt11 with a bare quote ID fetches the quote on a v3 keyset', async () => {
    // The lock key must be known (NUT-04):
    // the pre-v3 `{ quote }` stub cannot mint here, so the full quote is fetched first.
    const wallet = withV3Keyset();
    const full = {
      quote: 'q1',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      amount: 1,
      unit: 'sat',
      pubkey: '02'.padEnd(66, 'c'),
    };
    const check = vi.spyOn(wallet, 'checkMintQuoteBolt11').mockResolvedValue(full as never);
    const prepare = vi.spyOn(wallet, 'prepareMint').mockResolvedValue({} as never);
    vi.spyOn(wallet, 'completeMint').mockResolvedValue([]);
    await wallet.mintProofsBolt11(1, 'q1');
    expect(check).toHaveBeenCalledWith('q1', { signal: undefined });
    expect(prepare.mock.calls[0][2]).toBe(full);
  });

  test('prepareBatchMint refuses an unlocked quote on a v3 keyset before any request', async () => {
    // Every quote in a v3 batch is a signing input; the mint must reject an unlocked one (NUT-29).
    const wallet = withV3Keyset();
    const locked = {
      quote: 'a',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      unit: 'sat',
      amount: 1,
      pubkey: '02'.padEnd(66, 'c'),
    };
    const unlocked = {
      quote: 'b',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      unit: 'sat',
      amount: 1,
    };
    const entries = [
      { amount: 1, quote: locked },
      { amount: 1, quote: unlocked },
    ] as never;
    await expect(
      wallet.prepareBatchMint('bolt11', entries, { privkey: '11'.repeat(32) }),
    ).rejects.toThrow(/quote #2 is unlocked/);
    await expect(wallet.prepareBatchMint('bolt11', [entries[1]] as never)).rejects.toThrow(
      /quote #1 is unlocked/,
    );
  });
});
