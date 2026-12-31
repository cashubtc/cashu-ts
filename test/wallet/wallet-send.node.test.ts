import { bytesToNumberBE, hexToBytes } from '@noble/curves/utils.js';
import { HttpResponse, http } from 'msw';
import { test, describe, expect, vi } from 'vitest';

import {
  Wallet,
  Amount,
  CTSError,
  OutputData,
  createEphemeralCounterSource,
  serializeSwapPreview,
  deserializeSwapPreview,
  type SerializedProof,
  type SerializedSwapPreview,
  type Proof,
  type ProofLike,
  type OutputConfig,
  createHTLCHash,
  createHTLCsecret,
} from '../../src';
import { MAX_SECRET_LENGTH } from '../../src/utils/limits';
import { V4_ENABLED } from '../consts';

import { useTestServer, mint, mintUrl, unit, logger, mintInfoResp } from './_setup';

const server = useTestServer();
const mintInfoRespWithNut12 = {
  ...mintInfoResp,
  nuts: { ...mintInfoResp.nuts, 12: { supported: true } },
};

function expectNUT10SecretDataToEqual(p: Proof[], s: string) {
  p.forEach((p) => {
    const parsedSecret = JSON.parse(p.secret);
    expect(parsedSecret[1].data).toBe(s);
  });
}

const plainSecret = '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a13';
const unknownKindSecret = JSON.stringify([
  'TEST',
  { nonce: 'test1', data: 'some-test-data', tags: [] },
]);
const p2pkSecret = JSON.stringify([
  'P2PK',
  {
    nonce: 'abc123',
    data: '02' + 'aa'.repeat(32),
    tags: [],
  },
]);

describe('sendOffline witness normalization', () => {
  test('strips witness from plain (non-NUT-10) secret', async () => {
    const wallet = new Wallet(mint, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: plainSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        witness: JSON.stringify({ signatures: ['deadbeef'] }),
      },
    ];

    const { send } = wallet.sendOffline(1, proofs);
    expect(send).toHaveLength(1);
    expect(send[0].witness).toBeUndefined();
  });

  test('preserves witness on NUT-10 P2PK secret', async () => {
    const wallet = new Wallet(mint, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const witnessStr = JSON.stringify({ signatures: ['cafebabe'.repeat(16)] });
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: p2pkSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        witness: witnessStr,
      },
    ];

    const { send } = wallet.sendOffline(1, proofs);
    expect(send).toHaveLength(1);
    expect(send[0].witness).toBe(witnessStr);
  });

  test('sends a P2PK witness as its signatures only', async () => {
    const wallet = new Wallet(mint, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const signature = 'cafebabe'.repeat(16);
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: p2pkSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        witness: JSON.stringify({ note: 'dropped', signatures: ['junk', signature, 7] }),
      },
    ];

    const { send } = wallet.sendOffline(1, proofs);
    expect(send[0].witness).toBe(JSON.stringify({ signatures: [signature] }));
  });

  test('keeps the witness on a NUT-10 secret over the length limit', async () => {
    // A mint configured for longer secrets still enforces this lock, so its signature must travel.
    const wallet = new Wallet(mint, { unit, requireSigDleq: true });
    await wallet.loadMint();
    const witnessStr = JSON.stringify({ signatures: ['cafebabe'.repeat(16)] });
    const longLock = JSON.stringify([
      'P2PK',
      { nonce: 'n'.repeat(1100), data: '02' + 'aa'.repeat(32) },
    ]);
    const longPlain = 'p'.repeat(1100);
    const proof = (secret: string): Proof => ({
      id: '00bd033559de27d0',
      amount: Amount.from(1),
      secret,
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      witness: witnessStr,
    });

    expect(wallet.sendOffline(1, [proof(longLock)]).send[0].witness).toBe(witnessStr);
    expect(wallet.sendOffline(1, [proof(longPlain)]).send[0].witness).toBeUndefined();
    // The long lock's witness is cleaned like any other P2PK witness.
    const untidy = { ...proof(longLock), witness: '{"signatures":["junk"],"extra":1}' };
    expect(wallet.sendOffline(1, [untidy]).send[0].witness).toBe('{"signatures":[]}');
    // So is one whose kind is spelt with a JSON escape.
    const escaped = { ...untidy, secret: longLock.replace('"P2PK"', '"P\\u0032PK"') };
    expect(JSON.parse(escaped.secret)[0]).toBe('P2PK');
    expect(wallet.sendOffline(1, [escaped]).send[0].witness).toBe('{"signatures":[]}');
    // A long lock of another kind keeps its witness as it came.
    const otherKind = JSON.stringify(['OTHER', { nonce: 'n'.repeat(1100), data: 'aa' }]);
    const kept = { ...proof(otherKind), witness: '{"signatures":["junk"],"extra":1}' };
    expect(wallet.sendOffline(1, [kept]).send[0].witness).toBe(kept.witness);
  });

  test('serializes object witness on NUT-10 secret to JSON string', async () => {
    const wallet = new Wallet(mint, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const witnessObj = { signatures: ['cafebabe'.repeat(16)] };
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: p2pkSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        witness: witnessObj,
      },
    ];

    const { send } = wallet.sendOffline(1, proofs);
    expect(send).toHaveLength(1);
    expect(send[0].witness).toBe(JSON.stringify(witnessObj));
  });

  test('strips a stale v3 transaction witness from an offline send', async () => {
    const v3Id = `02${'11'.repeat(32)}`;
    const v3Keyset = { id: v3Id, unit, active: true, input_fee_ppk: 0, final_expiry: null };
    server.use(http.get(mintUrl + '/v1/keysets', () => HttpResponse.json({ keysets: [v3Keyset] })));
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const proof: Proof = {
      id: v3Id,
      amount: Amount.from(1),
      secret: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      C: '02' + '11'.repeat(32),
      witness: JSON.stringify({ signatures: ['00'.repeat(64)] }),
      spend_info: { k: '00'.repeat(31) + '01' },
    };

    expect(wallet.sendOffline(1, [proof]).send[0].witness).toBeUndefined();
  });

  test('no-change when proof has no witness', async () => {
    const wallet = new Wallet(mint, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: plainSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    const { send } = wallet.sendOffline(1, proofs);
    expect(send).toHaveLength(1);
    expect(send[0].witness).toBeUndefined();
  });

  test('throws when no offline selection matches, rather than returning an empty send', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // Enough funds (6 >= 3) but no exact subset of {2, 4} sums to 3.
    const proofs: Proof[] = [
      { id: '00bd033559de27d0', amount: Amount.from(2), secret: 's1', C: 'C1' },
      { id: '00bd033559de27d0', amount: Amount.from(4), secret: 's2', C: 'C2' },
    ];

    expect(() => wallet.sendOffline(3, proofs)).toThrow(/cannot be completed offline/);
  });

  test('an offline miss is not logged as an error, since send() falls back to a swap', async () => {
    const logger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      log: vi.fn(),
    };
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();
    const proofs: Proof[] = [
      { id: '00bd033559de27d0', amount: Amount.from(2), secret: 's1', C: 'C1' },
      { id: '00bd033559de27d0', amount: Amount.from(4), secret: 's2', C: 'C2' },
    ];

    expect(() => wallet.sendOffline(3, proofs)).toThrow(/cannot be completed offline/);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test('refuses to select proofs from another unit on the same mint', async () => {
    const usdKeysetId = '009a1f293253e41f';
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [
            { id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 0 },
            { id: usdKeysetId, unit: 'usd', active: true, input_fee_ppk: 0 },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const usdProof: Proof = {
      id: usdKeysetId,
      amount: Amount.from(1),
      secret: 's-usd',
      C: 'C-usd',
    };
    const satProof: Proof = {
      id: '00bd033559de27d0',
      amount: Amount.from(1),
      secret: 's-sat',
      C: 'C-sat',
    };

    // Alone, and mixed into an otherwise valid sat pool.
    expect(() => wallet.sendOffline(1, [usdProof])).toThrow(/unrecognised keyset/);
    expect(() => wallet.sendOffline(2, [satProof, usdProof])).toThrow(/unrecognised keyset/);
  });

  test('preserves witness on NUT-10 unknown secret kind', async () => {
    const wallet = new Wallet(mint, { unit, requireSigDleq: true });
    await wallet.loadMint();

    const witnessStr = JSON.stringify({ signatures: ['cafebabe'.repeat(16)] });
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: unknownKindSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        witness: witnessStr,
      },
    ];

    const { send } = wallet.sendOffline(1, proofs);
    expect(send).toHaveLength(1);
    expect(send[0].witness).toBe(witnessStr);
  });

  test('mixed proofs: strips from plain, keeps on P2PK', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const witnessStr = JSON.stringify({ signatures: ['cafebabe'.repeat(16)] });
    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: plainSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        witness: JSON.stringify({ signatures: ['deadbeef'] }),
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: p2pkSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        witness: witnessStr,
      },
    ];

    const { send } = wallet.sendOffline(2, proofs);
    expect(send).toHaveLength(2);
    // plain secret — witness stripped
    const plain = send.find((p) => p.secret === plainSecret)!;
    expect(plain.witness).toBeUndefined();
    // P2PK secret — witness kept
    const p2pk = send.find((p) => p.secret === p2pkSecret)!;
    expect(p2pk.witness).toBe(witnessStr);
  });

  test('accepts deserialized ProofLike[] input', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const storedProofs = JSON.parse(
      JSON.stringify([
        {
          id: '00bd033559de27d0',
          amount: Amount.from(1),
          secret: plainSecret,
          C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        },
      ]),
    ) as ProofLike[];

    const { send } = wallet.sendOffline(1, storedProofs);
    expect(send).toHaveLength(1);
    expect(send[0].amount).toEqual(Amount.from(1));
  });

  test('preserves p2pk_e on offline send proofs', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: p2pkSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        p2pk_e: '02' + 'bb'.repeat(32),
      },
    ];

    const { send } = wallet.sendOffline(1, proofs);
    expect(send).toHaveLength(1);
    expect(send[0].p2pk_e).toBe(proofs[0].p2pk_e);
  });
});

describe('sendOffline requireDleq', () => {
  // v4 (BLS) proofs satisfy requireDleq via pairing equivalence: they carry no DLEQ proof
  // but the receive-side `verifyReceivedProofs` accepts them. sendOffline must mirror that.
  // A v3 proof is secp256k1 and needs its DLEQ like any pre-v3 proof.
  const v3Id = '02ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d';
  const v4Id = '03ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d';
  const v3Secret = 'test_message';
  const v3C =
    'b7a4881059133fd91a8753600d9a5e524c65d6224f6fe2d5aef9e59f1507fdad90b3b4d48ee46da5c8dfaa0b88e28b69';
  // BLS12-381 G2 base point compressed (192 hex / 96 bytes) — only loaded for keyset
  // resolution / fee lookup in this test; not used cryptographically.
  const G2_BASE_HEX =
    '93e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb8';
  const v3Keyset = { id: v3Id, unit, active: true, input_fee_ppk: 0, final_expiry: null };
  const v3Keys = { ...v3Keyset, keys: { '1': G2_BASE_HEX, '2': G2_BASE_HEX } };

  function mockV3Keyset(id = v3Id) {
    const keyset = { ...v3Keyset, id };
    const keys = { ...v3Keys, id };
    server.use(
      http.get(mintUrl + '/v1/keysets', () => HttpResponse.json({ keysets: [keyset] })),
      http.get(mintUrl + '/v1/keys', () => HttpResponse.json({ keysets: [keys] })),
      http.get(mintUrl + '/v1/keys/' + id, () => HttpResponse.json({ keysets: [keys] })),
    );
  }

  test.skipIf(!V4_ENABLED)(
    'accepts v4 proofs even when requireDleq is true (pairing replaces DLEQ)',
    async () => {
      mockV3Keyset(v4Id);
      const wallet = new Wallet(mint, { unit });
      await wallet.loadMint();

      const v4Proofs: Proof[] = [{ id: v4Id, amount: Amount.from(1), secret: v3Secret, C: v3C }];

      const { send } = wallet.sendOffline(1, v4Proofs, { requireDleq: true });
      expect(send).toHaveLength(1);
      expect(send[0].id).toBe(v4Id);
      expect(send[0].dleq).toBeUndefined();
    },
  );

  test('a v3 proof needs its DLEQ when requireDleq is true', async () => {
    mockV3Keyset();
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const bare: Proof = { id: v3Id, amount: Amount.from(1), secret: v3Secret, C: v3C };
    expect(() => wallet.sendOffline(1, [bare], { requireDleq: true })).toThrow(
      /Not enough funds available to send/,
    );
    const dleq = { e: '11'.repeat(32), s: '22'.repeat(32), r: '33'.repeat(32) };
    const { send } = wallet.sendOffline(1, [{ ...bare, dleq }], { requireDleq: true });
    expect(send).toHaveLength(1);
    expect(send[0].dleq).toEqual(dleq);
  });

  test('keeps spend_info on offline-selected send proofs', async () => {
    // The send proofs travel to the receiver, not the mint: for a v3 proof the
    // spend_info (bearer key, tree) is the only thing that can spend it.
    mockV3Keyset();
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const spendInfo = { k: '11'.repeat(32), tree: ['aa'.repeat(40)] };
    const v3Proofs: Proof[] = [
      { id: v3Id, amount: Amount.from(1), secret: v3Secret, C: v3C, spend_info: spendInfo },
    ];

    const { send } = wallet.sendOffline(1, v3Proofs);
    expect(send).toHaveLength(1);
    expect(send[0].spend_info).toEqual(spendInfo);
  });

  test('returns proofs skipped by requireDleq in keep', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const proof = {
      id: '00bd033559de27d0',
      amount: Amount.from(1),
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
    };
    const dleq = { e: '00'.repeat(32), s: '00'.repeat(32), r: '00'.repeat(32) };
    const withDleq: Proof = { ...proof, secret: plainSecret, dleq };
    const withoutDleq: Proof = { ...proof, secret: 'aa'.repeat(32) };

    const { keep, send } = wallet.sendOffline(1, [withoutDleq, withDleq], { requireDleq: true });

    expect(send.map((p) => p.secret)).toEqual([withDleq.secret]);
    expect(keep.map((p) => p.secret)).toEqual([withoutDleq.secret]);
  });

  test('rejects a duplicate proof when only one copy has a DLEQ', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const proof: Proof = {
      id: '00bd033559de27d0',
      amount: Amount.from(1),
      secret: plainSecret,
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
    };
    const dleq = { e: '00'.repeat(32), s: '00'.repeat(32), r: '00'.repeat(32) };

    expect(() => wallet.sendOffline(1, [{ ...proof, dleq }, proof], { requireDleq: true })).toThrow(
      'Duplicate proof at index 1',
    );
  });

  test('rejects v1/v2 proofs without DLEQ when requireDleq is true', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const v1Proofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: plainSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];
    expect(() => wallet.sendOffline(1, v1Proofs, { requireDleq: true })).toThrow(
      'Not enough funds available to send',
    );
  });
});

describe('send', () => {
  const proofs = [
    {
      id: '00bd033559de27d0',
      amount: Amount.from(1),
      secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a01',
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
    },
  ];
  test('test send base case', async () => {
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

    const result = await wallet.send(1, proofs);

    expect(result.keep).toHaveLength(0);
    expect(result.send).toHaveLength(1);
    expect(result.send[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.send[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.send[0].secret)).toBe(true);
  });

  test('send with a preimage stamps the HTLC inputs it swaps', async () => {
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
    const { hash, preimage } = createHTLCHash();
    const locked: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: createHTLCsecret(hash),
        C: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
      },
    ];

    // 1 of 2 sat cannot match offline, so the proof goes to the mint stamped
    const result = await wallet.send(1, locked, { preimage });
    expect(result.send).toHaveLength(1);
    expect(JSON.parse(inputs[0].witness!)).toEqual({ preimage });
  });

  test('send with a preimage swaps an exact offline match instead of forwarding it locked', async () => {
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
    const { hash, preimage } = createHTLCHash();
    const secret = createHTLCsecret(hash);
    const locked: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret,
        C: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
      },
    ];

    // 1 of 1 sat matches offline, but the preimage means the sender is redeeming the HTLC
    const result = await wallet.send(1, locked, { preimage });
    expect(inputs).toHaveLength(1);
    expect(JSON.parse(inputs[0].witness!)).toEqual({ preimage });
    expect(result.send).toHaveLength(1);
    expect(result.send[0].secret).not.toBe(secret);
  });

  test('swap preview round trips through serialize/deserialize and replays identically', async () => {
    const bodies: string[] = [];
    server.use(
      http.post(mintUrl + '/v1/swap', async ({ request }) => {
        const body = await request.text();
        bodies.push(body);
        const { outputs } = JSON.parse(body) as { outputs: Array<{ id: string; amount: number }> };
        return HttpResponse.json({
          signatures: outputs.map((o) => ({
            id: o.id,
            amount: o.amount,
            C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
          })),
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    // A 3-sat input sending 1 produces change, so keepOutputs round trips too.
    const threeSat: Proof[] = [{ ...proofs[0], amount: Amount.from(3) }];
    const { preview } = await wallet.prepareSwapToSend(1, threeSat);
    expect(preview.keepOutputs?.length).toBeGreaterThan(0);
    const stored = JSON.stringify(serializeSwapPreview(preview));
    const revived = deserializeSwapPreview(JSON.parse(stored) as SerializedSwapPreview);
    expect(revived.sendTotal.equals(preview.sendTotal)).toBe(true);

    const first = await wallet.completeSwap(preview);
    const replayed = await wallet.completeSwap(revived);

    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(replayed.send).toHaveLength(1);
    expect(replayed.send[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(first.send[0].secret).toBe(replayed.send[0].secret);
  });

  test('deserializeSwapPreview rejects malformed output data', () => {
    const bad: SerializedSwapPreview = {
      amount: '1',
      fees: '0',
      inputs: [],
      sendOutputs: [
        {
          blindedMessage: { amount: '1', B_: '02beef', id: '00bd033559de27d0' },
          blindingFactor: 'not-a-number',
          secret: 'abcd',
        },
      ],
    };
    expect(() => deserializeSwapPreview(bad)).toThrow(CTSError);
  });

  test('deserializeSwapPreview wraps non-Error throws', () => {
    const bad: SerializedSwapPreview = {
      amount: '1',
      fees: '0',
      get inputs(): SerializedProof[] {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- exercising the non-Error path
        throw 'not-an-error';
      },
    };
    expect(() => deserializeSwapPreview(bad)).toThrow(
      'Invalid SerializedSwapPreview: not-an-error',
    );
  });

  test('rejects missing DLEQ on swap when mint advertises NUT-12', async () => {
    const swapProofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a02',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];
    server.use(
      http.get(mintUrl + '/v1/info', () => HttpResponse.json(mintInfoRespWithNut12)),
      http.post(mintUrl + '/v1/swap', () =>
        HttpResponse.json({
          signatures: [
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 1,
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d423',
            },
          ],
        }),
      ),
    );
    const wallet = new Wallet(mintUrl, { unit, requireSigDleq: true });
    await wallet.loadMint();

    await expect(wallet.send(1, swapProofs)).rejects.toThrow(
      'Mint supports NUT-12, but returned a signature without DLEQ proof',
    );
  });

  test('test send accepts AmountLike values', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const amountInputs = [Amount.from(1), 1n, '1'] as const;
    for (const amount of amountInputs) {
      const result = await wallet.send(amount, proofs);
      expect(result.keep).toHaveLength(0);
      expect(result.send).toHaveLength(1);
      expect(result.send[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    }
  });

  test('test send accepts deserialized ProofLike[] input', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const storedProofs = JSON.parse(JSON.stringify(proofs)) as ProofLike[];
    const result = await wallet.send(1, storedProofs);

    expect(result.keep).toHaveLength(0);
    expect(result.send).toHaveLength(1);
    expect(result.send[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
  });

  test('preserves p2pk_e on an explicit exact-match offline send', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const exactMatchProofs: Proof[] = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: p2pkSecret,
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        p2pk_e: '02' + 'cc'.repeat(32),
      },
    ];

    const result = await wallet.ops.send(1, exactMatchProofs).offlineExactOnly().run();

    expect(result.keep).toHaveLength(0);
    expect(result.send).toHaveLength(1);
    expect(result.send[0].p2pk_e).toBe(exactMatchProofs[0].p2pk_e);
  });

  test('test send over paying. Should return change', async () => {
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
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const result = await wallet.send(1, [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a03',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ]);

    expect(result.send).toHaveLength(1);
    expect(result.send[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.send[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.send[0].secret)).toBe(true);
    expect(result.keep).toHaveLength(1);
    expect(result.keep[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.keep[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.keep[0].secret)).toBe(true);
  });
  test('test send overpaying with p2pk.', async () => {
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
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const result = await wallet.send(
      1,
      [
        {
          id: '00bd033559de27d0',
          amount: Amount.from(2),
          secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a04',
          C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        },
      ],
      {
        // p2pk: { pubkey: 'pk' }
      },
      {
        send: { type: 'lock', options: { mainKeys: ['02' + 'aa'.repeat(32)] } },
      },
    );

    expectNUT10SecretDataToEqual([result.send[0]], '02' + 'aa'.repeat(32));
    expect(result.keep[0].secret.length).toBe(64);
  });

  test('test send over paying2', async () => {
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
          ],
        });
      }),
    );
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const overpayProofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a05',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];
    const result = await wallet.send(1, overpayProofs);

    expect(result.send).toHaveLength(1);
    expect(result.send[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.send[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.send[0].secret)).toBe(true);
    expect(result.keep).toHaveLength(1);
    expect(result.keep[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.keep[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.keep[0].secret)).toBe(true);
  });
  test('test send preference', async () => {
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

    const overpayProofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a06',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a07',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];
    const result = await wallet.send(
      4,
      overpayProofs,
      {
        // preference: { sendPreference: [{ amount: 1, count: 4 }] }
        // outputAmounts: { sendAmounts: [1, 1, 1, 1], keepAmounts: [] },
      },
      {
        send: { type: 'random', denominations: [1, 1, 1, 1] },
        keep: { type: 'random', denominations: [] },
      },
    );

    expect(result.send).toHaveLength(4);
    expect(result.send[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.send[1]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.send[2]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.send[3]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.send[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.send[0].secret)).toBe(true);
    expect(result.keep).toHaveLength(0);
  });

  test('test send preference overpay', async () => {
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

    const overpayProofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a08',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(2),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a09',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];
    const result = await wallet.send(
      3,
      overpayProofs,
      {},
      {
        send: { type: 'random', denominations: [1, 1, 1] },
        keep: { type: 'random', denominations: [1] },
      },
    );

    expect(result.send).toHaveLength(3);
    expect(result.send[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.send[1]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.send[2]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.send[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.send[0].secret)).toBe(true);
    expect(result.keep).toHaveLength(1);
    expect(result.keep[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
  });

  test('test send not enough funds', async () => {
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

    const result = await wallet.send(2, proofs).catch((e) => e);

    expect(result).toBeInstanceOf(CTSError);
    expect(result.message).toMatch(/^Not enough funds available to send: /);
  });
  test('test send bad response', async () => {
    server.use(
      http.post(mintUrl + '/v1/swap', () => {
        return HttpResponse.json({});
      }),
    );
    const wallet = new Wallet(mint, { unit, logger });
    await wallet.loadMint();
    await expect(
      wallet.send(1, [
        {
          id: '00bd033559de27d0',
          amount: Amount.from(2),
          secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a0a',
          C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        },
      ]),
    ).rejects.toThrow('Invalid response from mint');
  });
  test('test send with proofsWeHave', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () => {
        return HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 600 }],
        });
      }),
    );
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
            {
              id: '00bd033559de27d0',
              amount: 2,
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

    const overpayProofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a0b',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a0c',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];
    const result = await wallet.send(3, overpayProofs, {
      includeFees: true,
      proofsWeHave: [{ secret: '123', C: '123', amount: Amount.from(64), id: 'id' } as Proof],
    });

    // Swap 8, get 7 back (after 1*600ppk = 1 sat fee).
    // Send 3 [2,1] plus fee (2*600 for send inputs = 1200ppk = 2 sat fee)
    // Total unselected = [1]
    // Total send = [2, 2, 1]  = send 3, total fee = 3*600 = 1800ppk = 2 sats)
    // Total change = [1, 1] because proofs are optimized to target (3)
    // Total keep = [1, 1, 1]
    expect(result.send).toHaveLength(3);
    expect(result.send[0]).toMatchObject({ amount: Amount.from(2), id: '00bd033559de27d0' });
    expect(result.send[1]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.send[2]).toMatchObject({ amount: Amount.from(2), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.send[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.send[0].secret)).toBe(true);
    expect(result.keep).toHaveLength(3);
    expect(result.keep[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.keep[0]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.keep[1]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
  });

  test('test send preference with fees included', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () => {
        return HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 600 }],
        });
      }),
    );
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
              C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
            },
            {
              id: '00bd033559de27d0',
              amount: 2,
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

    const overpayProofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a0d',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a0e',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];
    const result = await wallet.send(3, overpayProofs, { includeFees: true });

    // Swap 8, get 7 back (after 1*600ppk = 1 sat fee).
    // Send 3 [2,1] plus fee (2*600 for send inputs = 1200ppk = 2 sat fee)
    // Total unselected = [1]
    // Total send = [2, 2, 1]  = send 3, total fee = 3*600 = 1800ppk = 2 sats)
    // Total change = [2] because proofs are not optimized
    // Total keep = [2, 1]
    expect(result.send).toHaveLength(3);
    expect(result.send[0]).toMatchObject({ amount: Amount.from(2), id: '00bd033559de27d0' });
    expect(result.send[1]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
    expect(result.send[2]).toMatchObject({ amount: Amount.from(2), id: '00bd033559de27d0' });
    expect(/[0-9a-f]{64}/.test(result.send[0].C)).toBe(true);
    expect(/[0-9a-f]{64}/.test(result.send[0].secret)).toBe(true);
    expect(result.keep).toHaveLength(2);
    expect(result.keep[0]).toMatchObject({ amount: Amount.from(2), id: '00bd033559de27d0' });
    expect(result.keep[1]).toMatchObject({ amount: Amount.from(1), id: '00bd033559de27d0' });
  });
  test('send with deterministic keep/send auto-offsets counters and fees', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () => {
        return HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 600 }],
        });
      }),
    );
    server.use(
      http.post(mintUrl + '/v1/swap', async ({ request }) => {
        const body = (await request.json()) as {
          outputs: Array<{ amount: number; B_: string; id: string }>;
        };
        return HttpResponse.json({
          signatures: body.outputs.map((o) => ({
            id: o.id,
            amount: o.amount,
            C_: '021179b095a67380ab3285424b563b7aab9818bd38068e1930641b3dceb364d422',
          })),
        });
      }),
    );
    const seed = hexToBytes(
      'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
    );
    const wallet = new Wallet(mint, { unit, bip39seed: seed, logger });
    await wallet.loadMint();

    const overpayProofs = [
      {
        id: '00bd033559de27d0',
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a0f',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
      {
        id: '00bd033559de27d0',
        amount: Amount.from(8),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a10',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];
    const outputConfig: OutputConfig = {
      send: { type: 'deterministic', counter: 0 },
      keep: { type: 'deterministic', counter: 0 }, // Should auto-offset to send.length
    };
    const result = await wallet.send(3, overpayProofs, { includeFees: true }, outputConfig);
    // Send:  2,1,2 keep: 2 => counter 4
    expect(await wallet.counters.peekNext('00bd033559de27d0')).toBe(4);
    // Assert no overlap (e.g., secrets are unique)
    const allSecrets = [...result.keep, ...result.send].map((p) => p.secret);
    expect(new Set(allSecrets).size).toBe(allSecrets.length); // No duplicates
  });
  test('prepareSwapToSend deterministic counters, manual and auto combos advance cursor and avoid reuse', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () => {
        return HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 600 }],
        });
      }),
    );

    const keysetId = '00bd033559de27d0';
    const seed = hexToBytes(
      'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
    );

    const proofs = [
      {
        id: keysetId,
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a11',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
      {
        id: keysetId,
        amount: Amount.from(8),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a12',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    const cases: Array<{
      name: string;
      amount: number;
      includeFees: boolean;
      outputConfig: OutputConfig;
    }> = [
      {
        name: 'send manual, keep auto',
        amount: 3,
        includeFees: true,
        outputConfig: {
          send: { type: 'deterministic', counter: 16 },
          keep: { type: 'deterministic', counter: 0 },
        },
      },
      {
        name: 'send auto, keep manual',
        amount: 3,
        includeFees: true,
        outputConfig: {
          send: { type: 'deterministic', counter: 0 },
          keep: { type: 'deterministic', counter: 25 },
        },
      },
      {
        name: 'send auto, keep auto',
        amount: 3,
        includeFees: true,
        outputConfig: {
          send: { type: 'deterministic', counter: 0 },
          keep: { type: 'deterministic', counter: 0 },
        },
      },
      {
        name: 'send manual, keep manual (disjoint)',
        amount: 3,
        includeFees: true,
        outputConfig: {
          send: { type: 'deterministic', counter: 50 },
          keep: { type: 'deterministic', counter: 2 },
        },
      },
      {
        name: 'send manual, keep auto (no includeFees)',
        amount: 3,
        includeFees: false,
        outputConfig: {
          send: { type: 'deterministic', counter: 7 },
          keep: { type: 'deterministic', counter: 0 },
        },
      },
    ];

    for (const tc of cases) {
      const wallet = new Wallet(mint, { unit, bip39seed: seed, logger });
      await wallet.loadMint();

      const { preview: res } = await wallet.prepareSwapToSend(
        tc.amount,
        proofs,
        { includeFees: tc.includeFees },
        tc.outputConfig,
      );

      const sendLen = res.sendOutputs?.length ?? 0;
      const keepLen = res.keepOutputs?.length ?? 0;

      // No overlap, duplicates would imply reused counters for deterministic outputs
      const allSecrets = [...(res.keepOutputs ?? []), ...(res.sendOutputs ?? [])].map(
        (p) => p.secret,
      );
      expect(new Set(allSecrets).size).toBe(allSecrets.length);

      const sendOT = tc.outputConfig.send;
      const keepOT = tc.outputConfig.keep!; // cases all have keep

      const sendIsManual = sendOT.type === 'deterministic' && sendOT.counter > 0;
      const keepIsManual = keepOT.type === 'deterministic' && keepOT.counter > 0;

      const manualEnds: number[] = [];
      if (sendOT.type === 'deterministic' && sendOT.counter > 0 && sendLen > 0) {
        manualEnds.push(sendOT.counter + sendLen);
      }
      if (keepOT.type === 'deterministic' && keepOT.counter > 0 && keepLen > 0) {
        manualEnds.push(keepOT.counter + keepLen);
      }

      const maxManualEnd = manualEnds.length ? Math.max(...manualEnds) : 0;

      const autoTotal = (sendIsManual ? 0 : sendLen) + (keepIsManual ? 0 : keepLen);

      const expectedNext = maxManualEnd + autoTotal;

      expect(await wallet.counters.peekNext(keysetId)).toBe(expectedNext);
    }
  });

  test('prepareSwapToSend throws when manual deterministic ranges overlap', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () => {
        return HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 600 }],
        });
      }),
    );

    const keysetId = '00bd033559de27d0';
    const seed = hexToBytes(
      'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
    );

    const wallet = new Wallet(mint, { unit, bip39seed: seed, logger });
    await wallet.loadMint();

    const proofs = [
      {
        id: keysetId,
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674aff',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
      {
        id: keysetId,
        amount: Amount.from(8),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a14',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    const outputConfig: OutputConfig = {
      send: { type: 'deterministic', counter: 5 },
      keep: { type: 'deterministic', counter: 5 }, // same start, guaranteed overlap if both have outputs
    };

    await expect(
      wallet.prepareSwapToSend(3, proofs, { includeFees: true }, outputConfig),
    ).rejects.toThrow('Manual counter ranges overlap');
  });

  test('prepareSwapToSend accepts deserialized ProofLike[] input', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();

    const storedProofs = JSON.parse(
      JSON.stringify([
        {
          id: '00bd033559de27d0',
          amount: Amount.from(1),
          secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a15',
          C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        },
        {
          id: '00bd033559de27d0',
          amount: Amount.from(8),
          secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a16',
          C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
        },
      ]),
    ) as ProofLike[];

    const { preview: res } = await wallet.prepareSwapToSend(3, storedProofs, { includeFees: true });
    expect(res.inputs.length).toBeGreaterThan(0);
    expect(res.inputs.every((p) => p.amount instanceof Amount)).toBe(true);
  });
  test('a manual counter already handed out is rejected, not silently reused', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () =>
        HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 0 }],
        }),
      ),
    );

    const keysetId = '00bd033559de27d0';
    const seed = hexToBytes(
      'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
    );
    const proof = (n: number, amount: number): Proof => ({
      id: keysetId,
      amount: Amount.from(amount),
      secret: `1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674b${n
        .toString(16)
        .padStart(2, '0')}`,
      C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
    });

    // Two wallets on one shared source: the documented multi-wallet pattern.
    const counterSource = createEphemeralCounterSource();
    const opts = { unit, bip39seed: seed, counterSource };
    const autoWallet = new Wallet(mint, opts);
    const manualWallet = new Wallet(mint, opts);
    await Promise.all([autoWallet.loadMint(), manualWallet.loadMint()]);

    // The auto operation takes the low counters first.
    await autoWallet.prepareSwapToSend(
      2,
      [proof(1, 4)],
      {},
      {
        send: { type: 'deterministic', counter: 0 },
        keep: { type: 'deterministic', counter: 0 },
      },
    );
    const next = await autoWallet.counters.peekNext(keysetId);
    expect(next).toBeGreaterThan(1);

    // Counter 1 is now spent. Bumping the cursor afterwards would silently succeed and
    // derive a duplicate; claiming the range surfaces it instead.
    await expect(
      manualWallet.prepareSwapToSend(
        2,
        [proof(2, 4)],
        {},
        {
          send: { type: 'deterministic', counter: 1 },
          keep: { type: 'deterministic', counter: 0 },
        },
      ),
    ).rejects.toThrow(/already issued/i);
  });

  test('manual counters advances cursor, then auto allocation must not reuse counters', async () => {
    server.use(
      http.get(mintUrl + '/v1/keysets', () => {
        return HttpResponse.json({
          keysets: [{ id: '00bd033559de27d0', unit: 'sat', active: true, input_fee_ppk: 600 }],
        });
      }),
    );

    const keysetId = '00bd033559de27d0';
    const seed = hexToBytes(
      'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8',
    );

    const proofs = [
      {
        id: keysetId,
        amount: Amount.from(1),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a17',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
      {
        id: keysetId,
        amount: Amount.from(8),
        secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a18',
        C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
      },
    ];

    const wallet = new Wallet(mint, { unit, bip39seed: seed, logger });
    await wallet.loadMint();

    // Op 1: manual send counter, auto keep counter
    const out1: OutputConfig = {
      send: { type: 'deterministic', counter: 50 },
      keep: { type: 'deterministic', counter: 0 },
    };
    const { preview: res1 } = await wallet.prepareSwapToSend(
      3,
      proofs,
      { includeFees: true },
      out1,
    );

    const sendLen1 = res1.sendOutputs?.length ?? 0;
    const keepLen1 = res1.keepOutputs?.length ?? 0;

    expect(sendLen1).toBeGreaterThan(0);
    expect(keepLen1).toBeGreaterThan(0);

    const secrets1 = [...(res1.keepOutputs ?? []), ...(res1.sendOutputs ?? [])].map(
      (p) => p.secret,
    );

    const send1 = out1.send;
    if (send1.type !== 'deterministic') throw new Error('test setup: send1 must be deterministic');
    const expectedNext1 = send1.counter + sendLen1 + keepLen1;
    expect(await wallet.counters.peekNext(keysetId)).toBe(expectedNext1);

    // Op 2: both auto, must allocate strictly after op1 cursor, no reuse
    const out2: OutputConfig = {
      send: { type: 'deterministic', counter: 0 },
      keep: { type: 'deterministic', counter: 0 },
    };
    const { preview: res2 } = await wallet.prepareSwapToSend(
      3,
      proofs,
      { includeFees: true },
      out2,
    );

    const sendLen2 = res2.sendOutputs?.length ?? 0;
    const keepLen2 = res2.keepOutputs?.length ?? 0;

    expect(sendLen2).toBeGreaterThan(0);

    const secrets2 = [...(res2.keepOutputs ?? []), ...(res2.sendOutputs ?? [])].map(
      (p) => p.secret,
    );

    // No duplicates across both ops, duplicates would imply counter reuse
    const allSecrets = [...secrets1, ...secrets2];
    expect(new Set(allSecrets).size).toBe(allSecrets.length);

    const expectedNext2 = expectedNext1 + sendLen2 + keepLen2;
    expect(await wallet.counters.peekNext(keysetId)).toBe(expectedNext2);
  });
});

describe('deterministic', () => {
  test('no seed', async () => {
    const wallet = new Wallet(mint);
    await wallet.loadMint();
    const result = await wallet
      .send(
        1,
        [
          {
            id: '00bd033559de27d0',
            amount: Amount.from(2),
            secret: '1f98e6837a434644c9411825d7c6d6e13974b931f8f0652217cea29010674a19',
            C: '034268c0bd30b945adf578aca2dc0d1e26ef089869aaf9a08ba3a6da40fda1d8be',
          },
        ],
        {},
        { send: { type: 'deterministic', counter: 1 } },
      )
      .catch((e) => e);
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe('Deterministic outputs require a seed configured in the wallet');
  });
  test.each([
    [
      0,
      '8e0ad268631046765b570f85fe0951710c6e0e13c81b3df50ddfee21d235d132',
      'f63e13f15cfebe03e798acf3f738802c6da03bceb16e762b8169f8107316c0de',
    ],
    [
      1,
      '0b59dbc968effd7f5ab4649c0d91ab160cbd58e3aa3490d060701f44dd62e52c',
      'c3db201daaaa59771c7e176ff761f44f37adde86a1e56cbc50627d24d1143f5a',
    ],
    [
      2,
      'c756ae91cf316eaa4b845edcca35f04ee9d1732c10e7205b0ef30123bcbbc1b8',
      '6d1e1424bc2c84df6a5ee6295683e152e002891c3c142513eee41d8f3307e8f0',
    ],
  ])(
    'deterministic OutputData -- Legacy Derivation: counter %i -> secret: %s, r: %s',
    async (counter, secret, r) => {
      const hexSeed =
        'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8';

      const numberR = bytesToNumberBE(hexToBytes(r));
      const decoder = new TextDecoder();

      const data = OutputData.createSingleDeterministicData(
        0,
        hexToBytes(hexSeed),
        counter,
        '00bd033559de27d0',
      );
      expect(decoder.decode(data.secret)).toBe(secret);
      expect(data.blindingFactor).toBe(numberR);
    },
  );

  test.each([
    [
      0,
      'ba250bf927b1df5dd0a07c543be783a4349a7f99904acd3406548402d3484118',
      '4f8b32a54aed811b692a665ed296b4c1fc2f37a8be4006379e95063a76693745',
    ],
    [
      1,
      '3a6423fe56abd5e74ec9d22a91ee110cd2ce45a7039901439d62e5534d3438c1',
      'c4b8412ee644067007423480c9e556385b71ffdff0f340bc16a95c0534fe0e01',
    ],
    [
      2,
      '843484a75b78850096fac5b513e62854f11d57491cf775a6fd2edf4e583ae8c0',
      'ceff40983441c40acaf77d2a8ddffd5c1c84391fb9fd0dc4607c186daab1c829',
    ],
  ])(
    'deterministic OutputData -- New Derivation: counter %i -> secret: %s, r: %s',
    async (counter, secret, r) => {
      const hexSeed =
        'dd44ee516b0647e80b488e8dcc56d736a148f15276bef588b37057476d4b2b25780d3688a32b37353d6995997842c0fd8b412475c891c16310471fbc86dcbda8';

      const numberR = bytesToNumberBE(hexToBytes(r));
      const decoder = new TextDecoder();

      const data = OutputData.createSingleDeterministicData(
        0,
        hexToBytes(hexSeed),
        counter,
        '012e23479a0029432eaad0d2040c09be53bab592d5cbf1d55e0dd26c9495951b30',
      );
      expect(decoder.decode(data.secret)).toBe(secret);
      expect(data.blindingFactor).toBe(numberR);
    },
  );
});

describe('output secret length', () => {
  async function setup() {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const keyset = wallet.keyChain.getKeyset(wallet.keysetId);
    const output = (secretBytes: number, fill = 0x61) =>
      new OutputData(
        { amount: Amount.from(1), B_: '02'.padEnd(66, 'a'), id: keyset.id },
        1n,
        new Uint8Array(secretBytes).fill(fill),
      );
    const create = (outputType: unknown) =>
      (wallet as unknown as { createOutputData: (...a: unknown[]) => unknown }).createOutputData(
        Amount.from(2),
        keyset,
        outputType,
      );
    return { output, create };
  }

  test('accepts custom outputs with secrets at the limit', async () => {
    const { output, create } = await setup();
    expect(() =>
      create({
        type: 'custom',
        data: [output(MAX_SECRET_LENGTH), output(MAX_SECRET_LENGTH, 0x62)],
      }),
    ).not.toThrow();
  });

  test('rejects a custom output with a longer secret, naming its index', async () => {
    const { output, create } = await setup();
    expect(() =>
      create({ type: 'custom', data: [output(32), output(MAX_SECRET_LENGTH + 1)] }),
    ).toThrow('Output secret too long at index 1 (1025 bytes), maximum is 1024');
  });

  test('rejects a factory output with a longer secret', async () => {
    const { output, create } = await setup();
    expect(() => create({ type: 'factory', factory: () => output(MAX_SECRET_LENGTH + 1) })).toThrow(
      /Output secret too long at index 0/,
    );
  });
});

describe('output secret uniqueness (NUT-10)', () => {
  test('rejects a factory that hands every output the same secret', async () => {
    // A key backs at most one secret: two outputs of the same amount sharing one unblind to the
    // same C, so the second is the first again and its value is gone with no error anywhere.
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const keyset = wallet.keyChain.getKeyset(wallet.keysetId);
    const fixedSecret = new TextEncoder().encode('one-secret-for-every-output');
    const factory = () =>
      new OutputData(
        { amount: Amount.from(1), B_: '02'.padEnd(66, 'a'), id: keyset.id },
        1n,
        fixedSecret,
      );
    expect(() =>
      (wallet as unknown as { createOutputData: (...a: unknown[]) => unknown }).createOutputData(
        Amount.from(2),
        keyset,
        { type: 'custom', data: [factory(), factory()] },
      ),
    ).toThrow(/Duplicate output secret/);
  });

  test('tells apart binary secrets that decode to the same lossy string', async () => {
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const keyset = wallet.keyChain.getKeyset(wallet.keysetId);
    // Both are invalid UTF-8 and read as U+FFFD U+FFFD; only the bytes tell them apart.
    const output = (secret: number[]) =>
      new OutputData(
        { amount: Amount.from(1), B_: '02'.padEnd(66, 'a'), id: keyset.id },
        1n,
        new Uint8Array(secret),
      );
    expect(() =>
      (wallet as unknown as { createOutputData: (...a: unknown[]) => unknown }).createOutputData(
        Amount.from(2),
        keyset,
        { type: 'custom', data: [output([0xc0, 0x80]), output([0xc1, 0x80])] },
      ),
    ).not.toThrow();
  });

  test('rejects a secret shared between a send output and a keep output', async () => {
    // Send and keep are generated separately; the guard has to see them together, or the
    // collision reaches the mint, gets signed twice, and burns one output on the first spend.
    const wallet = new Wallet(mint, { unit });
    await wallet.loadMint();
    const keyset = wallet.keyChain.getKeyset(wallet.keysetId);
    const fixedSecret = new TextEncoder().encode('one-secret-for-send-and-keep');
    const output = () =>
      new OutputData(
        { amount: Amount.from(1), B_: '02'.padEnd(66, 'a'), id: keyset.id },
        1n,
        fixedSecret,
      );
    const inputs = [
      { id: keyset.id, amount: Amount.from(2), secret: 'x', C: '02'.padEnd(66, 'b') },
    ];
    expect(() =>
      (
        wallet as unknown as { createSwapTransaction: (...a: unknown[]) => unknown }
      ).createSwapTransaction(inputs, [output()], [output()]),
    ).toThrow(/Duplicate output secret/);
  });
});
