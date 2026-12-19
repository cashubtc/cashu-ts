import { bls12_381 } from '@noble/curves/bls12-381.js';
import { describe, expect, test, vi } from 'vitest';

import {
  Amount,
  CallerAbortError,
  Mint,
  Wallet,
  deserializeSwapPreview,
  serializeSwapPreview,
  createHTLCHash,
  createHTLCsecret,
  type CosignRequest,
  type MeltQuoteBaseResponse,
  type Proof,
  type RequestFn,
  type ScriptPathPlan,
  type SerializedBlindedMessage,
  type SerializedSwapPreview,
  type SwapPreview,
} from '../../src';
import { computeMessageDigest, schnorrSignDigest } from '../../src/crypto/core';
import { hashToCurveBls } from '../../src/crypto/curve_bls';
import { getPubKeyFromPrivKey } from '../../src/crypto/curve_secp';
import {
  buildP2PKSigAllMessageV0,
  createP2PKsecret,
  hasP2PKSignedProof,
} from '../../src/crypto/NUT11';
import { deriveReceiverKeyedNutrootSecret, type NutrootLeaf } from '../../src/crypto/nutroot';
import { bytesToHex, deriveKeysetId, hexToBytes } from '../../src/utils';

const priv = (n: number) => n.toString(16).padStart(64, '0');
const pub = (n: number) => bytesToHex(getPubKeyFromPrivKey(hexToBytes(priv(n))));
const mintUrl = 'https://replay.invalid';
const mintInfo = {
  name: 'Replay mint',
  pubkey: pub(5),
  version: 'test/1',
  contact: [],
  nuts: {
    '4': { methods: [], disabled: false },
    '5': { methods: [], disabled: false },
    // Leaf types are optional (NUT-10), so the script path spends below need them listed.
    '10': { supported: true, leaves: ['0001', '0002', '0003', '0004'] },
    '11': { supported: true },
  },
};
const blsKeys = { '1': bls12_381.G2.Point.BASE.multiply(5n).toHex(true) };
const v3Id = deriveKeysetId(blsKeys, { versionByte: 2, unit: 'sat', input_fee_ppk: 0 });
const legacyKeys = { '1': pub(5) };
const legacyId = deriveKeysetId(legacyKeys, { versionByte: 0 });

/**
 * A wallet whose mint records each swap body and never answers, as when a response is lost.
 */
function walletCapturingSwaps(activeKeysetId: string) {
  const bodies: string[] = [];
  const customRequest = (async (options: { requestBody?: unknown }) => {
    bodies.push(String(options.requestBody));
    throw new Error('response lost');
  }) as unknown as RequestFn;
  const wallet = new Wallet(new Mint(mintUrl, { customRequest }));
  wallet.loadMintFromCache(mintInfo, {
    mintUrl,
    savedAt: Date.now(),
    keysets: [
      {
        id: legacyId,
        unit: 'sat',
        active: activeKeysetId === legacyId,
        input_fee_ppk: 0,
        keys: legacyKeys,
      },
      { id: v3Id, unit: 'sat', active: activeKeysetId === v3Id, input_fee_ppk: 0, keys: blsKeys },
    ],
  });
  return { wallet, bodies };
}

const v3Proof = (secret: string, spend_info: Proof['spend_info']): Proof => ({
  id: v3Id,
  amount: Amount.from(1),
  secret,
  C: hashToCurveBls(new TextEncoder().encode(secret)).multiply(5n).toHex(true),
  spend_info,
});
const bearer = (n: number) => v3Proof(pub(n), { k: priv(n) });
const locked = (secret: string): Proof => ({
  id: legacyId,
  amount: Amount.from(1),
  secret,
  C: pub(7),
});

const persist = (preview: SwapPreview) => JSON.stringify(serializeSwapPreview(preview));
const restore = (stored: string) =>
  deserializeSwapPreview(JSON.parse(stored) as SerializedSwapPreview);
const completeLosingResponse = async (
  wallet: Wallet,
  preview: SwapPreview,
  privkey?: string,
): Promise<void> => {
  await expect(wallet.completeSwap(preview, { privkey: privkey })).rejects.toThrow('response lost');
};

const witnessOnWire = (body: string) => (JSON.parse(body) as { inputs: Proof[] }).inputs[0].witness;

describe('swap preview replay', () => {
  test('a bearer v3 preview signed before persisting replays byte-identically', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);

    const signed = await wallet.signSwapPreview(preview);
    const stored = persist(signed);
    await completeLosingResponse(wallet, signed);
    await completeLosingResponse(wallet, restore(stored));

    expect(bodies).toHaveLength(2);
    expect(witnessOnWire(bodies[0])).toBeDefined();
    expect(bodies[1]).toBe(bodies[0]);
  });

  test('a preview persisted unsigned signs afresh, so its replay differs', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);

    const stored = persist(preview);
    await completeLosingResponse(wallet, preview);
    await completeLosingResponse(wallet, restore(stored));

    expect(bodies[1]).not.toBe(bodies[0]);
  });

  test('a retry of the same preview object sends the same bytes', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);

    await completeLosingResponse(wallet, preview);
    await completeLosingResponse(wallet, preview);

    expect(witnessOnWire(bodies[0])).toBeDefined();
    expect(bodies[1]).toBe(bodies[0]);
  });

  test('a P2PK preview replays byte-identically, with or without the key at complete', async () => {
    const { wallet, bodies } = walletCapturingSwaps(legacyId);
    const { preview } = await wallet.prepareSwapToSend(1, [locked(createP2PKsecret(pub(2)))]);

    const signed = await wallet.signSwapPreview(preview, { privkey: priv(2) });
    const stored = persist(signed);
    await completeLosingResponse(wallet, restore(stored));
    await completeLosingResponse(wallet, restore(stored), priv(2));

    expect(witnessOnWire(bodies[0])).toBeDefined();
    expect(bodies[1]).toBe(bodies[0]);
  });

  test('a SIG_ALL preview replays byte-identically', async () => {
    const { wallet, bodies } = walletCapturingSwaps(legacyId);
    const secret = createP2PKsecret(pub(2), [['sigflag', 'SIG_ALL']]);
    const { preview } = await wallet.prepareSwapToSend(1, [locked(secret)]);

    const signed = await wallet.signSwapPreview(preview, { privkey: priv(2) });
    await completeLosingResponse(wallet, restore(persist(signed)));
    await completeLosingResponse(wallet, restore(persist(signed)));

    expect(witnessOnWire(bodies[0])).toBeDefined();
    expect(bodies[1]).toBe(bodies[0]);
  });

  test('a SIG_ALL input with uppercase C is sent and signed in lowercase', async () => {
    const { wallet, bodies } = walletCapturingSwaps(legacyId);
    const secret = createP2PKsecret(pub(2), [['sigflag', 'SIG_ALL']]);
    const proof = { ...locked(secret), C: pub(7).toUpperCase() };
    const { preview } = await wallet.prepareSwapToSend(1, [proof]);

    await completeLosingResponse(wallet, preview, priv(2));

    const wire = JSON.parse(bodies[0]) as { inputs: Proof[]; outputs: SerializedBlindedMessage[] };
    expect(wire.inputs[0].C).toBe(pub(7));
    // The message a mint builds from the request as sent, either as written or lowercased.
    const digest = computeMessageDigest(
      buildP2PKSigAllMessageV0(
        wire.inputs,
        wire.outputs.map((blindedMessage) => ({ blindedMessage })),
      ),
    );
    expect(hasP2PKSignedProof(pub(2), wire.inputs[0], digest)).toBe(true);
  });

  test('a C that is not a string goes out unchanged, for the mint to refuse', async () => {
    const { wallet, bodies } = walletCapturingSwaps(legacyId);
    const proof = { ...locked(createP2PKsecret(pub(2))), C: 7 } as unknown as Proof;
    const { preview } = await wallet.prepareSwapToSend(1, [proof]);

    await completeLosingResponse(wallet, preview, priv(2));

    expect((JSON.parse(bodies[0]) as { inputs: Array<{ C: unknown }> }).inputs[0].C).toBe(7);
  });

  test('a receiver-keyed v3 input needs the key to sign, not to replay', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { secret, spendInfo } = deriveReceiverKeyedNutrootSecret({ receiverKey: pub(2) });
    const { preview } = await wallet.prepareSwapToSend(1, [v3Proof(secret, spendInfo)]);

    const signed = await wallet.signSwapPreview(preview, { privkey: priv(2) });
    await completeLosingResponse(wallet, restore(persist(signed)));

    expect(bodies).toHaveLength(1);
    expect(witnessOnWire(bodies[0])).toBeDefined();
  });

  test('a script path co-signer is asked once, however often the swap is retried', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const leaf: NutrootLeaf = { type: 'threshold', n: 1, keys: [pub(2)] };
    const { secret, spendInfo } = deriveReceiverKeyedNutrootSecret({
      receiverKey: pub(1),
      leaves: [leaf],
    });
    const { preview } = await wallet.prepareSwapToSend(1, [v3Proof(secret, spendInfo)]);
    const cosign = vi.fn(({ digest }: CosignRequest) =>
      Promise.resolve([schnorrSignDigest(digest, priv(2))]),
    );
    const options = { scriptPath: [{ secret, leafIndex: 0, cosign }] };

    const signed = await wallet.signSwapPreview(preview, options);
    await expect(wallet.completeSwap(signed, options)).rejects.toThrow('response lost');
    await expect(wallet.completeSwap(signed, options)).rejects.toThrow('response lost');

    expect(cosign).toHaveBeenCalledTimes(1);
    expect(witnessOnWire(bodies[0])).toBeDefined();
    expect(bodies[1]).toBe(bodies[0]);
  });

  test('a preimage opens a v3 hashlock leaf and a pre-v3 HTLC alike', async () => {
    const { hash, preimage } = createHTLCHash();
    const leaf: NutrootLeaf = { type: 'hashlock', n: 1, keys: [pub(2)], hash };
    const { secret, spendInfo } = deriveReceiverKeyedNutrootSecret({
      receiverKey: pub(1),
      leaves: [leaf],
    });
    const v3 = v3Proof(secret, spendInfo);
    const htlc = locked(createHTLCsecret(hash, [['pubkeys', pub(2)]]));
    const witnesses = async (
      activeId: string,
      proof: Proof,
      run: (w: Wallet) => Promise<unknown>,
    ) => {
      const { wallet, bodies } = walletCapturingSwaps(activeId);
      await expect(run(wallet)).rejects.toThrow('response lost');
      return JSON.parse(witnessOnWire(bodies[0]) as string) as {
        preimage?: string;
        leaf?: string;
        signatures: string[];
      };
    };

    // One-shot: the same config spends either family.
    const config = { privkey: priv(2), preimage };
    const onV3 = await witnesses(v3Id, v3, (w) => w.receive([v3], config));
    expect(onV3).toMatchObject({ preimage, leaf: spendInfo.tree![0] });
    expect(onV3.signatures).toHaveLength(1);
    const onHtlc = await witnesses(legacyId, htlc, (w) => w.receive([htlc], config));
    expect(onHtlc.preimage).toBe(preimage);
    expect(onHtlc.signatures).toHaveLength(1);

    // Prepare and complete: the complete step takes it for both.
    for (const [id, proof] of [
      [v3Id, v3],
      [legacyId, htlc],
    ] as const) {
      const late = await witnesses(id, proof, async (w) =>
        w.completeSwap(await w.prepareSwapToReceive([proof]), { privkey: priv(2), preimage }),
      );
      expect(late.preimage).toBe(preimage);
    }
  });

  test('a preimage is not revealed where the key path or a plan already spends', async () => {
    const { hash, preimage } = createHTLCHash();
    const hashlock: NutrootLeaf = { type: 'hashlock', n: 1, keys: [pub(2)], hash };
    const plain: NutrootLeaf = { type: 'threshold', n: 1, keys: [pub(2)] };
    const wire = async (proof: Proof, privkey: string, scriptPath?: ScriptPathPlan[]) => {
      const { wallet, bodies } = walletCapturingSwaps(v3Id);
      await expect(wallet.receive([proof], { privkey, preimage, scriptPath })).rejects.toThrow(
        'response lost',
      );
      return witnessOnWire(bodies[0]) as string;
    };

    // Keyed to the receiver: the key path signs.
    const mine = deriveReceiverKeyedNutrootSecret({ receiverKey: pub(2), leaves: [hashlock] });
    const keyPath = await wire(
      v3Proof(mine.secret, { E: mine.spendInfo.E, tree: mine.spendInfo.tree }),
      priv(2),
    );
    expect(keyPath).not.toContain(preimage);

    // A plan for another leaf stands.
    const two = deriveReceiverKeyedNutrootSecret({
      receiverKey: pub(1),
      leaves: [hashlock, plain],
    });
    const proof = v3Proof(two.secret, {
      E: two.spendInfo.E,
      tree: two.spendInfo.tree,
      K: two.spendInfo.K,
    });
    const planned = await wire(proof, priv(2), [{ secret: two.secret, leafIndex: 1 }]);
    expect(planned).not.toContain(preimage);
    expect(JSON.parse(planned)).toMatchObject({ leaf: two.spendInfo.tree![1] });
  });

  test('signing returns a copy and leaves the caller preview unsigned', async () => {
    const { wallet } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);

    const signed = await wallet.signSwapPreview(preview);

    expect(preview.inputs[0].witness).toBeUndefined();
    expect(signed.inputs[0].witness).toBeDefined();
    expect(signed.inputs[0].spend_info).toEqual({ k: priv(4) });
  });

  test('wallet-side fields stay off the wire after signing', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);

    await completeLosingResponse(wallet, await wallet.signSwapPreview(preview));

    expect((JSON.parse(bodies[0]) as { inputs: Proof[] }).inputs[0]).not.toHaveProperty(
      'spend_info',
    );
  });

  test('a signed input spent in a new transaction signs afresh', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);
    const signed = await wallet.signSwapPreview(preview);
    await completeLosingResponse(wallet, signed);

    // A wallet that refiled the inputs after the swap failed, then spends them differently.
    const { preview: next } = await wallet.prepareSwapToSend(1, signed.inputs);
    expect(next.inputs[0].witness).toBeUndefined();
    await completeLosingResponse(wallet, next);

    expect(witnessOnWire(bodies[1])).toBeDefined();
    expect(witnessOnWire(bodies[1])).not.toBe(witnessOnWire(bodies[0]));
  });

  test('a signed input that was not selected comes back clean', async () => {
    const { wallet } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);
    const signed = await wallet.signSwapPreview(preview);

    const { unselected } = await wallet.prepareSwapToSend(1, [bearer(6), ...signed.inputs]);

    expect(unselected.every((p) => p.witness === undefined)).toBe(true);
  });

  test('a signed input spent in a melt signs afresh', async () => {
    const { wallet } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);
    const signed = await wallet.signSwapPreview(preview);
    const quote = {
      quote: 'q1',
      unit: 'sat',
      state: 'UNPAID',
      amount: Amount.from(1),
    } as MeltQuoteBaseResponse;

    const melt = await wallet.prepareMelt('bolt11', quote, signed.inputs);

    expect(melt.inputs[0].witness).toBeUndefined();
  });

  test('a P2PK witness survives into a new transaction, since it signs the secret', async () => {
    const { wallet } = walletCapturingSwaps(legacyId);
    const { preview } = await wallet.prepareSwapToSend(1, [locked(createP2PKsecret(pub(2)))]);
    const signed = await wallet.signSwapPreview(preview, { privkey: priv(2) });

    const { preview: next } = await wallet.prepareSwapToSend(1, signed.inputs);

    expect(next.inputs[0].witness).toBe(signed.inputs[0].witness);
  });

  test('an aborted signal stops signing and posts nothing', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);
    const ac = new AbortController();
    ac.abort();

    await expect(wallet.signSwapPreview(preview, { signal: ac.signal })).rejects.toBeInstanceOf(
      CallerAbortError,
    );
    await expect(wallet.completeSwap(preview, { signal: ac.signal })).rejects.toThrow(
      CallerAbortError,
    );

    expect(preview.inputs[0].witness).toBeUndefined();
    expect(bodies).toHaveLength(0);
  });

  test('an aborted signal stops signing a preview with no v3 inputs', async () => {
    const { wallet } = walletCapturingSwaps(legacyId);
    const { preview } = await wallet.prepareSwapToSend(1, [locked(createP2PKsecret(pub(2)))]);
    const ac = new AbortController();
    ac.abort();

    await expect(
      wallet.signSwapPreview(preview, { privkey: priv(2), signal: ac.signal }),
    ).rejects.toBeInstanceOf(CallerAbortError);
  });

  test('a frozen preview still completes', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);

    await completeLosingResponse(wallet, Object.freeze(preview));

    expect(witnessOnWire(bodies[0])).toBeDefined();
  });

  test('a frozen signed preview replays byte-identically', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);

    const signed = Object.freeze(await wallet.signSwapPreview(preview));
    await completeLosingResponse(wallet, signed);
    await completeLosingResponse(wallet, signed);

    expect(witnessOnWire(bodies[0])).toBeDefined();
    expect(bodies[1]).toBe(bodies[0]);
  });

  test('a frozen signed P2PK preview replays byte-identically with the key at complete', async () => {
    const { wallet, bodies } = walletCapturingSwaps(legacyId);
    const { preview } = await wallet.prepareSwapToSend(1, [locked(createP2PKsecret(pub(2)))]);

    const signed = Object.freeze(await wallet.signSwapPreview(preview, { privkey: priv(2) }));
    await completeLosingResponse(wallet, signed, priv(2));
    await completeLosingResponse(wallet, signed, priv(2));

    expect(witnessOnWire(bodies[0])).toBeDefined();
    expect(bodies[1]).toBe(bodies[0]);
  });

  test('signs a preview with no keep outputs', async () => {
    const { wallet, bodies } = walletCapturingSwaps(v3Id);
    const { preview } = await wallet.prepareSwapToSend(1, [bearer(4)]);
    const { keepOutputs: _keep, ...sendOnly } = preview;

    const signed = await wallet.signSwapPreview(sendOnly);
    await completeLosingResponse(wallet, signed);

    expect(witnessOnWire(bodies[0])).toBeDefined();
  });

  test('refuses a preview with no inputs', async () => {
    const { wallet } = walletCapturingSwaps(v3Id);
    await expect(wallet.signSwapPreview({} as SwapPreview)).rejects.toThrow(
      'signSwapPreview: preview has no inputs',
    );
  });
});
