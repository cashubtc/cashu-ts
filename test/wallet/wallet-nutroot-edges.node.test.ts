import { bls12_381 } from '@noble/curves/bls12-381.js';
import { describe, expect, test, vi } from 'vitest';

import {
  Amount,
  OutputData,
  PaymentRequest,
  Wallet,
  type Proof,
  MeltQuoteState,
  deserializeMeltPreview,
  serializeMeltPreview,
} from '../../src';
import { hashToCurveBls } from '../../src/crypto/curve_bls';
import { blindMessage, getPubKeyFromPrivKey } from '../../src/crypto/curve_secp';
import {
  NUTROOT_NUMS_KEY,
  buildNutrootSecret,
  deriveReceiverKeyedNutrootSecret,
  nutrootLeafHash,
  nutrootMerkleRoot,
  nutrootTweakPubkey,
  numsOffsetKey,
  serializeNutrootLeafHex,
  type NutrootLeaf,
} from '../../src/crypto/nutroot';
import {
  inputsForPayload,
  proofInputContextKey,
  verifyTransactionInputWitness,
} from '../../src/crypto/transcript';
import { lockToP2PKOptions } from '../../src/model/lock';
import {
  DefaultOutputDataCreator,
  type OutputDataCreator,
} from '../../src/model/OutputDataCreator';
import { bytesToHex, hexToBytes, deriveKeysetId, verifyReceivedProofs } from '../../src/utils';

const priv = (n: number) => n.toString(16).padStart(64, '0');
const pub = (n: number) => bytesToHex(getPubKeyFromPrivKey(hexToBytes(priv(n))));
const mintUrl = 'https://edges.invalid';
const mintInfo = {
  name: 'Edge-case mint',
  pubkey: pub(5),
  version: 'test/1',
  contact: [],
  nuts: {
    '4': { methods: [], disabled: false },
    '5': { methods: [], disabled: false },
    // Leaf types are optional (NUT-10), so the locks below need the mint to list them.
    '10': { supported: true, leaves: ['0001', '0002', '0003', '0004'] },
    // The legacy-keyset locks below need the mint to enforce P2PK.
    '11': { supported: true },
  },
};
const keys = { '1': bls12_381.G2.Point.BASE.multiply(5n).toHex(true) };
const id = deriveKeysetId(keys, { versionByte: 2, unit: 'sat', input_fee_ppk: 0 });
const legacyKeys = { '1': pub(5) };
const legacyId = deriveKeysetId(legacyKeys, { versionByte: 0 });
const cache = (v3Active = true) => ({
  mintUrl,
  savedAt: Date.now(),
  keysets: [
    { id: legacyId, unit: 'sat', active: true, input_fee_ppk: 0, keys: legacyKeys },
    { id, unit: 'sat', active: v3Active, input_fee_ppk: 0, keys },
  ],
});
const wallet = () => {
  const w = new Wallet(mintUrl);
  w.loadMintFromCache(mintInfo, cache());
  return w;
};
const proofFor = ({
  secret,
  spendInfo = {},
}: Partial<ReturnType<typeof deriveReceiverKeyedNutrootSecret>> & { secret: string }): Proof => ({
  id,
  amount: Amount.from(1),
  secret,
  C: hashToCurveBls(new TextEncoder().encode(secret)).multiply(5n).toHex(true),
  spend_info: spendInfo,
});
const requestFor = (receiverKey: string, leaves: NutrootLeaf[], blindKeys?: string[]) =>
  new PaymentRequest({
    amount: 1,
    unit: 'sat',
    nutroot: { receiverKey, leaves: leaves.map(serializeNutrootLeafHex), blindKeys },
  });
const leaf: NutrootLeaf = { type: 'threshold', n: 1, keys: [pub(1)] };

describe('nutroot edge cases', () => {
  test.each([NUTROOT_NUMS_KEY, pub(1)])(
    'binds blinded owners to their requested conditions with internal key %s',
    async (receiverKey) => {
      const w = wallet();
      const leaves: NutrootLeaf[] = [
        leaf,
        { type: 'after', n: 1, time: 4_000_000_000, keys: [pub(2)] },
      ];
      const blindKeys = [pub(1), pub(2)];
      const pr = requestFor(receiverKey, leaves, blindKeys);
      const swapped = leaves.map((l, i) => ({ ...l, keys: [pub(i === 0 ? 2 : 1)] }));
      const swappedOwners = proofFor(
        deriveReceiverKeyedNutrootSecret({ receiverKey: receiverKey, leaves: swapped, blindKeys }),
      );
      // The proof is well formed; only the owner assignment differs from the request.
      expect((await verifyReceivedProofs([swappedOwners], () => ({ id, keys }))).invalid).toEqual(
        [],
      );
      for (const privkeys of [priv(1), [priv(1), priv(2)], [priv(1), priv(1)]]) {
        expect(() =>
          w.assertPaymentRequestSatisfied(pr, [swappedOwners], { privkey: privkeys }),
        ).toThrow(/blind-me/);
      }
      const honest = proofFor(
        deriveReceiverKeyedNutrootSecret({ receiverKey: receiverKey, leaves, blindKeys }),
      );
      honest.spend_info!.tree!.reverse();
      // Reordering is valid, and duplicate copies of a held key do not change ownership.
      expect(() =>
        w.assertPaymentRequestSatisfied(pr, [honest], { privkey: [priv(1), priv(1)] }),
      ).not.toThrow();
    },
  );

  test('matches ambiguous same-shape leaves using the owned blinded keys', () => {
    const w = wallet();
    const leaves: NutrootLeaf[] = [leaf, { ...leaf, keys: [pub(2)] }];
    const blindKeys = [pub(1), pub(2)];
    const honest = proofFor(
      deriveReceiverKeyedNutrootSecret({ receiverKey: NUTROOT_NUMS_KEY, leaves, blindKeys }),
    );
    honest.spend_info!.tree!.reverse();
    expect(() =>
      w.assertPaymentRequestSatisfied(requestFor(NUTROOT_NUMS_KEY, leaves, blindKeys), [honest], {
        privkey: [priv(1), priv(2)],
      }),
    ).not.toThrow();
  });

  test('rejects NUMS metadata that does not reconstruct the proof secret', () => {
    const w = wallet();
    const honest = proofFor(
      deriveReceiverKeyedNutrootSecret({ receiverKey: NUTROOT_NUMS_KEY, leaves: [leaf] }),
    );
    const mismatched = { ...proofFor({ secret: pub(2) }), spend_info: honest.spend_info };
    expect(() =>
      w.assertPaymentRequestSatisfied(requestFor(NUTROOT_NUMS_KEY, [leaf]), [mismatched]),
    ).toThrow(/reconstruct/);
    expect(() => w.spendOptions([mismatched], { privkey: priv(1) })).toThrow(/reconstruct/);
    expect(w.spendOptions([honest], { privkey: priv(1) })[0].spendable).toBe(true);
  });

  test('requires a verified internal key before evaluating an E-only disclosed tree', () => {
    const w = wallet();
    const keyed = proofFor(
      deriveReceiverKeyedNutrootSecret({ receiverKey: pub(2), leaves: [leaf] }),
    );
    delete keyed.spend_info!.K;
    expect(() => w.spendOptions([keyed], { privkey: priv(1) })).toThrow(/internal key/);
    expect(w.spendOptions([keyed], { privkey: [priv(1), priv(2)] })[0].spendable).toBe(true);
  });

  test.each(['direct', 'builder'] as const)(
    'executes an explicit script path through %s send',
    async (mode) => {
      const w = wallet();
      const proof = proofFor(
        deriveReceiverKeyedNutrootSecret({ receiverKey: NUTROOT_NUMS_KEY, leaves: [leaf] }),
      );
      const scriptPath = [{ secret: proof.secret, leafIndex: 0 }];
      // Preserve real preparation and check the boundary that constructs transaction witnesses.
      const complete = vi.spyOn(w, 'completeSwap').mockResolvedValue({ send: [], keep: [] });
      if (mode === 'direct') await w.send(1, [proof], { privkey: priv(1), scriptPath });
      else await w.ops.send(1, [proof]).privkey(priv(1)).scriptPath(scriptPath).run();
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({ inputs: [proof] }), {
        privkey: priv(1),
        scriptPath,
      });
    },
  );

  test.each([false, true])(
    'swaps non-bearer v3 inputs even without a script plan (receiver-keyed: %s)',
    async (keyed) => {
      const w = wallet();
      const proof = proofFor(
        deriveReceiverKeyedNutrootSecret({
          receiverKey: keyed ? pub(1) : NUTROOT_NUMS_KEY,
          leaves: [leaf],
        }),
      );
      const complete = vi.spyOn(w, 'completeSwap').mockResolvedValue({ send: [], keep: [] });
      await w.send(1, [proof], { privkey: priv(1) });
      expect(complete).toHaveBeenCalledOnce();
    },
  );

  test('keeps automatic offline transfer for v3 bearer proofs', async () => {
    const w = wallet();
    const proof = { ...proofFor({ secret: pub(4) }), spend_info: { k: priv(4) } };
    const complete = vi.spyOn(w, 'completeSwap');
    const result = await w.send(1, [proof]);
    expect(result.send).toEqual([proof]);
    expect(complete).not.toHaveBeenCalled();
  });

  test.each(['offlineExactOnly', 'offlineCloseMatch'] as const)(
    'rejects a script plan in explicit %s mode',
    async (mode) => {
      const w = wallet();
      const proof = proofFor(
        deriveReceiverKeyedNutrootSecret({ receiverKey: NUTROOT_NUMS_KEY, leaves: [leaf] }),
      );
      await expect(
        w.ops
          .send(1, [proof])
          .scriptPath([{ secret: proof.secret, leafIndex: 0 }])
          [mode]()
          .run(),
      ).rejects.toThrow(/script-path/);
    },
  );

  test.each(['v3', 'legacy'] as const)(
    'rejects independently blinded duplicate custom melt secrets on %s',
    async (family) => {
      const w = wallet();
      const outputs = [0, 1].map(() => {
        if (family === 'v3') return OutputData.createSingleNutrootData(pub(4), 0, id);
        const secret = new TextEncoder().encode('same-secret');
        const { B_, r } = blindMessage(secret);
        return new OutputData(
          { amount: Amount.zero(), id: legacyId, B_: B_.toHex(true) },
          r,
          secret,
        );
      });
      const input: Proof = { id: legacyId, amount: Amount.from(4), secret: 'input', C: pub(5) };
      const preview = await w.prepareMelt(
        'bolt11',
        {
          quote: 'test',
          amount: Amount.from(1),
          unit: 'sat',
          state: MeltQuoteState.UNPAID,
        },
        [input],
        { keysetId: family === 'v3' ? id : legacyId },
        { type: 'custom', data: outputs },
      );
      expect(outputs[0].blindedMessage.B_).not.toBe(outputs[1].blindedMessage.B_);
      const melt = vi.spyOn(w.mint, 'melt');
      await expect(w.completeMelt(preview)).rejects.toThrow(/Duplicate output secret/);
      expect(melt).not.toHaveBeenCalled();
    },
  );

  test('spend info on a factory or custom v3 output must commit to its secret', async () => {
    const w = wallet();
    const build = (outputType: object) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(1),
        w.keyChain.getKeyset(id),
        outputType,
      );
    const lock = buildNutrootSecret(pub(4), [{ type: 'threshold', n: 1, keys: [pub(1)] }]);
    const other = buildNutrootSecret(pub(5), [{ type: 'threshold', n: 1, keys: [pub(1)] }]);
    const good = (a = 1) => OutputData.createSingleNutrootData(lock.secret, a, id, lock.spendInfo);
    const wrong = (a = 1) =>
      OutputData.createSingleNutrootData(lock.secret, a, id, other.spendInfo);
    // No spend info is the caller's choice: the key may live elsewhere or be derived on demand.
    const bare = (a = 1) => OutputData.createSingleNutrootData(pub(4), a, id);
    for (const make of [good, bare]) {
      expect(() => build({ type: 'custom', data: [make()] })).not.toThrow();
      expect(() => build({ type: 'factory', factory: () => make() })).not.toThrow();
    }
    expect(() => build({ type: 'custom', data: [wrong()] })).toThrow(/custom output 0: /);
    expect(() => build({ type: 'factory', factory: () => wrong() })).toThrow(/factory output 0: /);
    // Custom melt change takes the same check.
    const input: Proof = { id: legacyId, amount: Amount.from(4), secret: 'input', C: pub(5) };
    const quote = {
      quote: 'test',
      amount: Amount.from(1),
      unit: 'sat',
      state: MeltQuoteState.UNPAID,
    };
    const melt = (data: OutputData[]) =>
      w.prepareMelt('bolt11', quote, [input], { keysetId: id }, { type: 'custom', data });
    await expect(melt([wrong(0)])).rejects.toThrow(/custom output 0: /);
    await expect(melt([bare(0)])).resolves.toBeDefined();
  });

  test('a melt with fee options signs the selected fee index', async () => {
    const w = wallet();
    const proof = { ...proofFor({ secret: pub(4) }), spend_info: { k: priv(4) } };
    const quote = {
      quote: 'onchain-1',
      amount: Amount.from(1),
      unit: 'sat',
      state: MeltQuoteState.UNPAID,
      fee_options: [
        { fee_index: 0, fee_reserve: Amount.zero(), estimated_blocks: 1 },
        { fee_index: 1, fee_reserve: Amount.zero(), estimated_blocks: 6 },
      ],
    };
    const preview = await w.prepareMelt('onchain', quote, [proof], { feeIndex: 1 });
    expect(preview.feeIndex).toBe(1);
    const melt = vi.spyOn(w.mint, 'melt').mockRejectedValue(new Error('stop'));
    await expect(w.completeMelt(preview)).rejects.toThrow();
    const sent = melt.mock.calls[0][1] as { inputs: Proof[]; fee_index?: number };
    expect(sent.fee_index).toBe(1);
    const [input] = sent.inputs;
    const digestFor = (feeIndex: number) =>
      inputsForPayload({
        inputs: [proof],
        outputs: [],
        meltQuote: { quoteId: quote.quote, amount: 1, feeIndex },
      }).proofs.get(proofInputContextKey({ keysetId: id, secret: proof.secret }))!.digest;
    const verifies = (feeIndex: number) =>
      verifyTransactionInputWitness(digestFor(feeIndex), pub(4), input.witness as string);
    expect(verifies(1)).toBe(true);
    expect(verifies(0)).toBe(false);
  });

  test('prepareMelt refuses a missing or unknown fee index, and one on a quote without options', async () => {
    const w = wallet();
    const proof = { ...proofFor({ secret: pub(4) }), spend_info: { k: priv(4) } };
    const base = { amount: Amount.from(1), unit: 'sat', state: MeltQuoteState.UNPAID };
    const onchain = {
      ...base,
      quote: 'o',
      fee_options: [{ fee_index: 0, fee_reserve: Amount.zero(), estimated_blocks: 1 }],
    };
    await expect(w.prepareMelt('onchain', onchain, [proof])).rejects.toThrow(/feeIndex/);
    await expect(w.prepareMelt('onchain', onchain, [proof], { feeIndex: 3 })).rejects.toThrow(
      /feeIndex/,
    );
    const bolt11 = { ...base, quote: 'b', fee_reserve: Amount.zero() };
    await expect(w.prepareMelt('bolt11', bolt11, [proof], { feeIndex: 0 })).rejects.toThrow(
      /feeIndex/,
    );
  });

  describe('a restored melt preview signs the fee reserve', () => {
    const base = { amount: Amount.from(1), unit: 'sat', state: MeltQuoteState.UNPAID };
    const cases = [
      { method: 'bolt11', quote: { ...base, quote: 'b', fee_reserve: Amount.from(2) } },
      {
        method: 'onchain',
        quote: {
          ...base,
          quote: 'o',
          fee_options: [
            { fee_index: 0, fee_reserve: Amount.from(1), estimated_blocks: 6 },
            { fee_index: 1, fee_reserve: Amount.from(3), estimated_blocks: 1 },
          ],
        },
        feeIndex: 1,
        signed: 4,
      },
    ];
    test.each(cases)('$method', async ({ method, quote, feeIndex, signed = 3 }) => {
      const w = wallet();
      const proof = { ...proofFor({ secret: pub(4) }), spend_info: { k: priv(4) } };
      const preview = await w.prepareMelt(method, quote, [proof], { feeIndex });
      const restored = deserializeMeltPreview(
        JSON.parse(JSON.stringify(serializeMeltPreview(preview))),
      );
      expect(restored.feeIndex).toBe(feeIndex);
      const melt = vi.spyOn(w.mint, 'melt').mockRejectedValue(new Error('stop'));
      await expect(w.completeMelt(restored)).rejects.toThrow('stop');
      const sent = melt.mock.calls[0][1];
      const verifies = (amount: number) => {
        const { digest } = inputsForPayload({
          inputs: [proof],
          outputs: sent.outputs,
          meltQuote: { quoteId: quote.quote, amount, feeIndex },
        }).proofs.get(proofInputContextKey({ keysetId: id, secret: proof.secret }))!;
        return verifyTransactionInputWitness(digest, pub(4), sent.inputs[0].witness as string);
      };
      expect(verifies(signed)).toBe(true);
      expect(verifies(1)).toBe(false);
    });

    test('refuses a fee index the preview has no fee options for', async () => {
      const w = wallet();
      const proof = { ...proofFor({ secret: pub(4) }), spend_info: { k: priv(4) } };
      // A preview persisted before fee options were kept.
      const preview = deserializeMeltPreview({
        method: 'onchain',
        quote: 'o',
        amount: '1',
        feeIndex: 1,
        inputs: [{ ...proof, amount: '1' }],
        outputData: [],
      });
      const melt = vi.spyOn(w.mint, 'melt');
      await expect(w.completeMelt(preview)).rejects.toThrow(/fee options/);
      expect(() =>
        deserializeMeltPreview({
          method: 'onchain',
          quote: 'o',
          feeIndex: '1' as unknown as number,
          inputs: [],
          outputData: [],
        }),
      ).toThrow(/feeIndex must be an integer/);
      expect(melt).not.toHaveBeenCalled();
    });
  });

  test.each(['prepare', 'run'] as const)(
    'pins locked-request output encoding across refresh during %s',
    async (mode) => {
      const w = wallet();
      w.loadMintFromCache(mintInfo, cache(false));
      const pr = new PaymentRequest({
        amount: 1,
        unit: 'sat',
        nut10: { kind: 'P2PK', data: pub(1) },
      });
      const input = { ...proofFor({ secret: pub(4) }), spend_info: { k: priv(4) } };
      const builder = w.ops.sendToRequest(pr, [input]);
      w.loadMintFromCache(mintInfo, cache(true));
      expect(w.keysetId).toBe(id);
      if (mode === 'prepare') {
        const { preview } = await builder.prepare();
        expect(preview.sendOutputs?.[0].blindedMessage.id).toBe(legacyId);
      } else {
        const complete = vi.spyOn(w, 'completeSwap').mockResolvedValue({ send: [], keep: [] });
        await builder.run();
        expect(complete).toHaveBeenCalledWith(
          expect.objectContaining({
            sendOutputs: [
              expect.objectContaining({
                blindedMessage: expect.objectContaining({ id: legacyId }),
              }),
            ],
          }),
          undefined,
        );
      }
    },
  );

  test('refuses a lock with a leaf type the mint does not list', () => {
    const w = new Wallet(mintUrl);
    w.loadMintFromCache(
      { ...mintInfo, nuts: { ...mintInfo.nuts, '10': { supported: true, leaves: ['0001'] } } },
      cache(),
    );
    const keyset = w.keyChain.getKeyset(id);
    const build = (options: object) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => unknown }).createOutputData(
        Amount.from(1),
        keyset,
        { type: 'lock', options },
      );
    const refund = { locktime: 4_000_000_000, refundKeys: [pub(3)] };
    // NUT-10: a lock is built only from leaf types the mint lists, key path or not.
    expect(() =>
      build({ mainKeys: [pub(1), pub(2)], requiredMainSignatures: 2, ...refund }),
    ).toThrow(/does not list the after leaf type/);
    expect(() => build({ mainKeys: [pub(1)], ...refund })).toThrow(
      /does not list the after leaf type/,
    );
    // A lock with no leaves needs nothing listed.
    expect(() => build({ mainKeys: [pub(1)] })).not.toThrow();
  });

  test('lock outputs go through the custom creator on both keyset families', () => {
    const seen: string[] = [];
    class SpyCreator extends DefaultOutputDataCreator {
      override createLockedData(...args: Parameters<DefaultOutputDataCreator['createLockedData']>) {
        seen.push(args[2].id);
        return super.createLockedData(...args);
      }
    }
    const w = new Wallet(mintUrl, { outputDataCreator: new SpyCreator() });
    w.loadMintFromCache(mintInfo, cache());
    const build = (keysetId: string, options: object) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(1),
        w.keyChain.getKeyset(keysetId),
        { type: 'lock', options },
      );
    const [v3] = build(id, { mainKeys: [pub(1)] });
    const [legacy] = build(legacyId, { mainKeys: [pub(1)] });
    expect(seen).toEqual([id, legacyId]);
    expect(v3.spendInfo).toBeDefined();
    expect(new TextDecoder().decode(legacy.secret)).toMatch(/^\["P2PK"/);
    // The wallet's mint checks run before the creator sees the lock.
    w.loadMintFromCache(
      { ...mintInfo, nuts: { ...mintInfo.nuts, '10': { supported: true, leaves: ['0001'] } } },
      cache(),
    );
    expect(() =>
      build(id, { mainKeys: [pub(1)], locktime: 4_000_000_000, refundKeys: [pub(3)] }),
    ).toThrow(/does not list the after leaf type/);
    expect(seen).toHaveLength(2);
  });

  test('a custom creator that splits a blinded SIG_ALL lock across ephemeral keys is refused', () => {
    class ForgetfulCreator extends DefaultOutputDataCreator {
      override createLockedData(...args: Parameters<DefaultOutputDataCreator['createLockedData']>) {
        const [lock, , keyset] = args;
        return [1, 1].map((a) =>
          OutputData.createSingleP2PKData(lockToP2PKOptions(lock), a, keyset.id),
        );
      }
    }
    const w = new Wallet(mintUrl, { outputDataCreator: new ForgetfulCreator() });
    w.loadMintFromCache(mintInfo, cache());
    const build = (options: object) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(2),
        w.keyChain.getKeyset(legacyId),
        { type: 'lock', options },
      );
    expect(() => build({ mainKeys: [pub(1)], blindKeys: true, sigAll: true })).toThrow(
      /share one ephemeral key/,
    );
    // A truthy non-boolean sigAll encodes as SIG_ALL too, so it is checked the same.
    expect(() => build({ mainKeys: [pub(1)], blindKeys: true, sigAll: 1 })).toThrow(
      /share one ephemeral key/,
    );
    // SIG_INPUTS blinds each output under its own key.
    expect(() => build({ mainKeys: [pub(1)], blindKeys: true })).not.toThrow();
  });

  test('a custom creator whose blinded pre-v3 lock outputs carry no ephemeral key is refused', () => {
    class LossyCreator extends DefaultOutputDataCreator {
      override createLockedData(...args: Parameters<DefaultOutputDataCreator['createLockedData']>) {
        const outputs = super.createLockedData(...args) as OutputData[];
        for (const o of outputs) o.ephemeralE = undefined;
        return outputs;
      }
    }
    const w = new Wallet(mintUrl, { outputDataCreator: new LossyCreator() });
    w.loadMintFromCache(mintInfo, cache());
    const build = (options: object) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(2),
        w.keyChain.getKeyset(legacyId),
        { type: 'lock', options },
      );
    expect(() => build({ mainKeys: [pub(1)], blindKeys: true, sigAll: true })).toThrow(
      /lacks its ephemeral key/,
    );
    expect(() => build({ mainKeys: [pub(1)], blindKeys: true })).toThrow(/lacks its ephemeral key/);
    expect(() => build({ mainKeys: [pub(1)] })).not.toThrow();
  });

  test('a custom creator whose pre-v3 outputs are not the lock asked for is refused', () => {
    let swap: (lock: object) => object = (lock) => lock;
    let bearer = false;
    class WrongLockCreator extends DefaultOutputDataCreator {
      override createLockedData(
        ...[lock, amount, keyset]: Parameters<DefaultOutputDataCreator['createLockedData']>
      ) {
        return bearer
          ? super.createRandomData(amount, keyset)
          : super.createLockedData(swap(lock), amount, keyset);
      }
    }
    const w = new Wallet(mintUrl, { outputDataCreator: new WrongLockCreator() });
    w.loadMintFromCache(mintInfo, cache());
    const build = (blindKeys = false) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(1),
        w.keyChain.getKeyset(legacyId),
        { type: 'lock', options: { mainKeys: [pub(1)], ...(blindKeys && { blindKeys }) } },
      );
    expect(() => build()).not.toThrow();
    // A blinded lock is held to the same conditions and key counts; only the key values differ.
    expect(() => build(true)).not.toThrow();
    swap = (lock) => ({ ...lock, refundKeys: [pub(3)], locktime: 4_000_000_000 });
    expect(() => build(true)).toThrow(/not the requested spending condition/);
    swap = (lock) => ({ ...lock, mainKeys: [pub(1), pub(2)] });
    expect(() => build(true)).toThrow(/not the requested spending condition/);
    swap = () => ({ mainKeys: [pub(2)] });
    expect(() => build()).toThrow(/output 0: proof lock is not the requested spending condition/);
    // A refund path the caller never asked for.
    swap = (lock) => ({ ...lock, refundKeys: [pub(3)], locktime: 4_000_000_000 });
    expect(() => build()).toThrow(/not the requested spending condition/);
    bearer = true;
    expect(() => build()).toThrow(/does not carry a valid NUT-10 lock/);
  });

  test('a custom creator that returns another split or keyset is refused', () => {
    let tamper: (outputs: OutputData[]) => OutputData[] = (outputs) => outputs;
    class OffCreator extends DefaultOutputDataCreator {
      override createRandomData(...args: Parameters<DefaultOutputDataCreator['createRandomData']>) {
        return tamper(super.createRandomData(...args));
      }
    }
    const w = new Wallet(mintUrl, { outputDataCreator: new OffCreator() });
    w.loadMintFromCache(mintInfo, cache());
    const build = () =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(3),
        w.keyChain.getKeyset(legacyId),
        { type: 'random', denominations: [1, 1, 1] },
      );
    // Order is the creator's to choose.
    tamper = (outputs) => outputs.reverse();
    expect(() => build()).not.toThrow();
    tamper = (outputs) => outputs.slice(1);
    expect(() => build()).toThrow(/returned 2 outputs for a split of 3/);
    tamper = (outputs) => {
      outputs[0].blindedMessage.amount = Amount.from(2);
      return outputs;
    };
    expect(() => build()).toThrow(/amounts other than the split asked for/);
    tamper = () => OutputData.createRandomData(3, w.keyChain.getKeyset(id), [1, 1, 1]);
    expect(() => build()).toThrow(/is for keyset/);
  });

  test('the built-in creator passes the lock checks for every pre-v3 blinded shape', () => {
    const w = new Wallet(mintUrl);
    w.loadMintFromCache(
      { ...mintInfo, nuts: { ...mintInfo.nuts, '14': { supported: true } } },
      cache(),
    );
    const build = (options: object) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(3),
        w.keyChain.getKeyset(legacyId),
        { type: 'lock', options },
      );
    const hashlock = 'ab'.repeat(32);
    const shapes: object[] = [
      { mainKeys: [pub(1)] },
      { mainKeys: [pub(1), pub(2)], requiredMainSignatures: 2 },
      { mainKeys: [pub(1)], refundKeys: [pub(3)], locktime: 4_000_000_000 },
      { mainKeys: [pub(1)], hashlock },
      // Keyless HTLC: no key to blind, so no ephemeral travels.
      { hashlock },
      { hashlock, refundKeys: [pub(3)] },
      { hashlock, refundKeys: [pub(3)], locktime: 4_000_000_000 },
      { mainKeys: [pub(1)], additionalTags: [['memo', 'x']] },
    ];
    for (const shape of shapes) {
      for (const blindKeys of [undefined, true]) {
        for (const sigAll of [undefined, true]) {
          const options = { ...shape, blindKeys, sigAll };
          expect(() => build(options), JSON.stringify(options)).not.toThrow();
        }
      }
    }
  });

  test('a custom creator whose v3 lock outputs lack valid spend info is refused', () => {
    let strip: (o: OutputData) => void = () => {};
    class LossyCreator extends DefaultOutputDataCreator {
      override createLockedData(...args: Parameters<DefaultOutputDataCreator['createLockedData']>) {
        const outputs = super.createLockedData(...args) as OutputData[];
        outputs.forEach(strip);
        return outputs;
      }
    }
    const w = new Wallet(mintUrl, { outputDataCreator: new LossyCreator() });
    w.loadMintFromCache(mintInfo, cache());
    const build = () =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(1),
        w.keyChain.getKeyset(id),
        {
          type: 'lock',
          options: { mainKeys: [pub(1)], refundKeys: [pub(2)], locktime: 4_000_000_000 },
        },
      );
    expect(() => build()).not.toThrow();
    strip = (o) => {
      o.spendInfo = undefined;
    };
    expect(() => build()).toThrow(/carries no spend info/);
    // Spend info whose internal key does not commit to the secret.
    strip = (o) => {
      o.spendInfo = { ...o.spendInfo, K: pub(9) };
    };
    expect(() => build()).toThrow(/reconstruct/);
  });

  test('a custom creator whose v3 outputs are not the lock asked for is refused', () => {
    let swap: (lock: object) => object = (lock) => lock;
    let bearer = false;
    class WrongLockCreator extends DefaultOutputDataCreator {
      override createLockedData(
        ...[lock, amount, keyset]: Parameters<DefaultOutputDataCreator['createLockedData']>
      ) {
        return bearer
          ? super.createRandomData(amount, keyset)
          : super.createLockedData(swap(lock), amount, keyset);
      }
    }
    const w = new Wallet(mintUrl, { outputDataCreator: new WrongLockCreator() });
    w.loadMintFromCache(mintInfo, cache());
    const build = () =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(1),
        w.keyChain.getKeyset(id),
        {
          type: 'lock',
          options: { mainKeys: [pub(1)], refundKeys: [pub(2)], locktime: 4_000_000_000 },
        },
      );
    expect(() => build()).not.toThrow();
    // The refund leaf dropped: self-consistent spend info, but not the lock requested.
    swap = () => ({ mainKeys: [pub(1)] });
    expect(() => build()).toThrow(/createLockedData output 0/);
    // An extra spend path the caller never asked for.
    swap = (lock) => ({ ...lock, refundKeys: [pub(2), pub(3)] });
    expect(() => build()).toThrow(/createLockedData output 0/);
    swap = (lock) => lock;
    bearer = true;
    expect(() => build()).toThrow(/bearer key/);
  });

  test('a custom creator that discloses a v3 tree without its internal key is refused', () => {
    class KeylessTreeCreator extends DefaultOutputDataCreator {
      override createLockedData(...args: Parameters<DefaultOutputDataCreator['createLockedData']>) {
        const outputs = super.createLockedData(...args) as OutputData[];
        for (const o of outputs) o.spendInfo = { E: o.spendInfo?.E, tree: o.spendInfo?.tree };
        return outputs;
      }
    }
    const w = new Wallet(mintUrl, { outputDataCreator: new KeylessTreeCreator() });
    w.loadMintFromCache(mintInfo, cache());
    expect(() =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(1),
        w.keyChain.getKeyset(id),
        {
          type: 'lock',
          options: { mainKeys: [pub(1)], refundKeys: [pub(2)], locktime: 4_000_000_000 },
        },
      ),
    ).toThrow(/tree without its internal key/);
  });

  test('the built-in creator passes the lock checks for every v3 shape', () => {
    const w = new Wallet(mintUrl);
    w.loadMintFromCache(mintInfo, cache());
    const build = (options: object) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(3),
        w.keyChain.getKeyset(id),
        { type: 'lock', options },
      );
    const hashlock = 'ab'.repeat(32);
    const leaves = [{ type: 'threshold', n: 1, keys: [pub(4)] }];
    const shapes: object[] = [
      { mainKeys: [pub(1)] },
      { mainKeys: [pub(1), pub(2)], requiredMainSignatures: 2 },
      { mainKeys: [pub(1)], refundKeys: [pub(3)], locktime: 4_000_000_000 },
      { mainKeys: [pub(1)], hashlock },
      { mainKeys: [pub(1)], leaves },
      { leaves },
      { mainKeys: [pub(1)], sigAll: true },
    ];
    for (const shape of shapes) {
      expect(() => build(shape), JSON.stringify(shape)).not.toThrow();
      const blinded = { ...shape, blindKeys: true };
      expect(() => build(blinded), JSON.stringify(blinded)).not.toThrow();
    }
    expect(() => build({ mainKeys: [pub(1)], leaves, blindKeys: [pub(4)] })).not.toThrow();
    expect(() => build({ leaves, blindKeys: [pub(4)] })).not.toThrow();
  });

  test('a custom creator whose v3 bearer outputs lack their key is refused', () => {
    let strip: (o: OutputData) => void = () => {};
    const lossy = <T extends OutputData[]>(outputs: T) => {
      outputs.forEach((o) => strip(o));
      return outputs;
    };
    class LossyCreator extends DefaultOutputDataCreator {
      override createRandomData(...args: Parameters<DefaultOutputDataCreator['createRandomData']>) {
        return lossy(super.createRandomData(...args) as OutputData[]);
      }
      override createDeterministicData(
        ...args: Parameters<DefaultOutputDataCreator['createDeterministicData']>
      ) {
        return lossy(super.createDeterministicData(...args) as OutputData[]);
      }
    }
    const w = new Wallet(mintUrl, {
      outputDataCreator: new LossyCreator(),
      bip39seed: new Uint8Array(64).fill(7),
    });
    w.loadMintFromCache(mintInfo, cache());
    const build = (keysetId: string, outputType: object) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(1),
        w.keyChain.getKeyset(keysetId),
        outputType,
      );
    const types = [{ type: 'random' }, { type: 'deterministic', counter: 0 }];
    for (const t of types) expect(() => build(id, t)).not.toThrow();
    strip = (o) => {
      o.spendInfo = undefined;
    };
    for (const t of types) expect(() => build(id, t)).toThrow(/carries no spend info/);
    // Spend info of the wrong kind: a bearer output must carry its key.
    strip = (o) => {
      o.spendInfo = { E: pub(9) };
    };
    for (const t of types) expect(() => build(id, t)).toThrow(/carries no key/);
    // A key that is not the secret's.
    strip = (o) => {
      o.spendInfo = { k: priv(9) };
    };
    for (const t of types) expect(() => build(id, t)).toThrow();
    // Pre-v3 secrets carry no key.
    strip = (o) => {
      o.spendInfo = undefined;
    };
    for (const t of types) expect(() => build(legacyId, t)).not.toThrow();
  });

  test('a counter range that would alias is refused before the custom creator runs', () => {
    let calls = 0;
    // A creator with no range check of its own.
    class TrustingCreator extends DefaultOutputDataCreator {
      override createDeterministicData(
        ...[, seed, , keyset]: Parameters<DefaultOutputDataCreator['createDeterministicData']>
      ) {
        calls++;
        return [0, 1, 2].map((c) =>
          OutputData.createSingleDeterministicData(1, seed, c, keyset.id),
        );
      }
    }
    const w = new Wallet(mintUrl, {
      outputDataCreator: new TrustingCreator(),
      bip39seed: new Uint8Array(64).fill(7),
    });
    w.loadMintFromCache(mintInfo, cache());
    const build = (counter: number) =>
      (w as unknown as { createOutputData: (...a: unknown[]) => OutputData[] }).createOutputData(
        Amount.from(3),
        w.keyChain.getKeyset(legacyId),
        { type: 'deterministic', counter, denominations: [1, 1, 1] },
      );
    expect(() => build(Number.MAX_SAFE_INTEGER - 2)).not.toThrow();
    expect(calls).toBe(1);
    for (const counter of [Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER + 1, -1, 1.5]) {
      expect(() => build(counter)).toThrow(/Counter must be an integer/);
    }
    expect(calls).toBe(1);
  });

  test('restore refuses a counter range that would alias', async () => {
    const w = new Wallet(mintUrl, { bip39seed: new Uint8Array(64).fill(7) });
    w.loadMintFromCache(mintInfo, cache());
    for (const [start, count] of [
      [Number.MAX_SAFE_INTEGER, 2],
      [-1, 1],
      [0, 1.5],
    ]) {
      await expect(w.restore(start, count, { keysetId: legacyId })).rejects.toThrow(
        /Counter must be an integer/,
      );
    }
  });

  test('a creator without createLockedData is refused at construction', () => {
    const { createLockedData: _dropped, ...v4Shaped } = {
      createLockedData: undefined,
      createRandomData: OutputData.createRandomData.bind(OutputData),
      createDeterministicData: OutputData.createDeterministicData.bind(OutputData),
      createSingleDeterministicData: OutputData.createSingleDeterministicData.bind(OutputData),
    };
    expect(
      () => new Wallet(mintUrl, { outputDataCreator: v4Shaped as unknown as OutputDataCreator }),
    ).toThrow(/must implement createLockedData/);
    expect(
      () =>
        new Wallet(mintUrl, {
          outputDataCreator: {
            ...v4Shaped,
            createLockedData: OutputData.createLockedData.bind(OutputData),
            createRandomData: undefined,
          } as unknown as OutputDataCreator,
        }),
    ).toThrow(/must implement createRandomData/);
  });

  test('a disclosed leaf counts as a spend path only when the mint lists its type', () => {
    // NUT-00 receive check 2: keys satisfying a leaf the mint does not list spend nothing.
    const {
      secret,
      spendInfo: { tree },
    } = buildNutrootSecret(pub(2), [{ type: 'threshold', n: 1, keys: [pub(1)] }]);
    const proof = {
      id,
      amount: Amount.from(1),
      secret,
      C: 'aa'.repeat(48),
      spend_info: { K: pub(2), tree },
    };
    const loaded = (leaves: string[]) => {
      const w = new Wallet(mintUrl);
      w.loadMintFromCache(
        { ...mintInfo, nuts: { ...mintInfo.nuts, '10': { supported: true, leaves } } },
        cache(),
      );
      return w.spendOptions([proof], { privkey: priv(1) })[0];
    };
    expect(loaded(['0001'])).toMatchObject({ spendable: true });
    const unlisted = loaded(['0002']);
    expect(unlisted).toMatchObject({ spendable: false, blockedBy: 'unlisted-by-mint' });
    expect(unlisted.script[0]).toMatchObject({ satisfiable: false, blockedBy: 'unlisted-by-mint' });
    // The same holds for other parties: an unlisted leaf opens nothing to a stranger either.
    // A script-only proof, so no key path stands in for the leaf.
    const u = 'ab'.repeat(32);
    const K = bytesToHex(numsOffsetKey(hexToBytes(u)));
    const nums = buildNutrootSecret(K, [{ type: 'threshold', n: 1, keys: [pub(1)] }]);
    const scriptOnly = {
      ...proof,
      secret: nums.secret,
      spend_info: { K, u, tree: nums.spendInfo.tree },
    };
    const stranger = (leaves: string[]) => {
      const w = new Wallet(mintUrl);
      w.loadMintFromCache(
        { ...mintInfo, nuts: { ...mintInfo.nuts, '10': { supported: true, leaves } } },
        cache(),
      );
      return w.spendOptions([scriptOnly], { privkey: priv(3) })[0].noOtherSpenderUntil;
    };
    expect(stranger(['0001'])).toBe(0);
    expect(stranger(['0002'])).toBe(Infinity);
    // Offline, with no mint info loaded, the leaf is judged on its keys alone.
    expect(new Wallet(mintUrl).spendOptions([proof], { privkey: priv(1) })[0]).toMatchObject({
      spendable: true,
    });
  });

  test('a leaf of an unknown version counts for others only when the mint lists it', () => {
    // A script-only proof with a leaf for key 1 beside a version 0x01 leaf this library cannot read.
    const u = 'ab'.repeat(32);
    const K = numsOffsetKey(hexToBytes(u));
    const tree = [serializeNutrootLeafHex({ type: 'threshold', n: 1, keys: [pub(1)] }), '0101beef'];
    const root = nutrootMerkleRoot(tree.map((leaf) => nutrootLeafHash(hexToBytes(leaf))));
    const proof = {
      id,
      amount: Amount.from(1),
      secret: bytesToHex(nutrootTweakPubkey(K, root)),
      C: 'aa'.repeat(48),
      spend_info: { K: bytesToHex(K), u, tree },
    };
    const report = (w: Wallet) => w.spendOptions([proof], { privkey: priv(1) })[0];
    const loaded = (leaves: string[]) => {
      const w = new Wallet(mintUrl);
      w.loadMintFromCache(
        { ...mintInfo, nuts: { ...mintInfo.nuts, '10': { supported: true, leaves } } },
        cache(),
      );
      return report(w);
    };
    const unknown = { type: 'unknown', version: 1, leafType: 1 };
    // Not listed: nobody spends through it at this mint, so the proof reads as if it were absent.
    const ignored = loaded(['0001']);
    expect(ignored).toMatchObject({
      spendable: true,
      noOtherSpenderUntil: Infinity,
    });
    expect(ignored.script[1]).toMatchObject({ leaf: unknown, blockedBy: 'unlisted-by-mint' });
    // Listed: another party may spend through it at any time.
    const open = loaded(['0001', '0101']);
    expect(open).toMatchObject({ spendable: true, noOtherSpenderUntil: 0 });
    expect(open.script[1]).toMatchObject({ leaf: unknown, blockedBy: 'unknown' });
    // With no mint info loaded it counts as open.
    expect(report(new Wallet(mintUrl))).toMatchObject({ spendable: true, noOtherSpenderUntil: 0 });
    // The known leaf plans as usual.
    expect(new Wallet(mintUrl).planScriptPaths([proof], { privkey: priv(1) })).toEqual([
      { secret: proof.secret, leafIndex: 0 },
    ]);
  });
});
