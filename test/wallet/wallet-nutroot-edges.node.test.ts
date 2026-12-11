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
  deriveReceiverKeyedSecret,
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
  ...spend_info
}: ReturnType<typeof deriveReceiverKeyedSecret>): Proof => ({
  id,
  amount: Amount.from(1),
  secret,
  C: hashToCurveBls(new TextEncoder().encode(secret)).multiply(5n).toHex(true),
  spend_info,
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
        deriveReceiverKeyedSecret(receiverKey, { leaves: swapped, blindKeys }),
      );
      // The proof is well formed; only the owner assignment differs from the request.
      expect((await verifyReceivedProofs([swappedOwners], () => ({ id, keys }))).invalid).toEqual(
        [],
      );
      for (const privkeys of [priv(1), [priv(1), priv(2)], [priv(1), priv(1)]]) {
        expect(() =>
          w.isPaymentRequestSatisfied(pr, [swappedOwners], undefined, { privkey: privkeys }),
        ).toThrow(/blind-me/);
      }
      const honest = proofFor(deriveReceiverKeyedSecret(receiverKey, { leaves, blindKeys }));
      honest.spend_info!.tree!.reverse();
      // Reordering is valid, and duplicate copies of a held key do not change ownership.
      expect(
        w.isPaymentRequestSatisfied(pr, [honest], undefined, { privkey: [priv(1), priv(1)] }),
      ).toBe(true);
    },
  );

  test('matches ambiguous same-shape leaves using the owned blinded keys', () => {
    const w = wallet();
    const leaves: NutrootLeaf[] = [leaf, { ...leaf, keys: [pub(2)] }];
    const blindKeys = [pub(1), pub(2)];
    const honest = proofFor(deriveReceiverKeyedSecret(NUTROOT_NUMS_KEY, { leaves, blindKeys }));
    honest.spend_info!.tree!.reverse();
    expect(
      w.isPaymentRequestSatisfied(
        requestFor(NUTROOT_NUMS_KEY, leaves, blindKeys),
        [honest],
        undefined,
        { privkey: [priv(1), priv(2)] },
      ),
    ).toBe(true);
  });

  test('rejects NUMS metadata that does not reconstruct the proof secret', () => {
    const w = wallet();
    const honest = proofFor(deriveReceiverKeyedSecret(NUTROOT_NUMS_KEY, { leaves: [leaf] }));
    const mismatched = { ...proofFor({ secret: pub(2) }), spend_info: honest.spend_info };
    expect(() =>
      w.isPaymentRequestSatisfied(requestFor(NUTROOT_NUMS_KEY, [leaf]), [mismatched]),
    ).toThrow(/reconstruct/);
    expect(() => w.spendOptions([mismatched], { privkey: priv(1) })).toThrow(/reconstruct/);
    expect(w.spendOptions([honest], { privkey: priv(1) })[0].spendable).toBe(true);
  });

  test('requires a verified internal key before evaluating an E-only disclosed tree', () => {
    const w = wallet();
    const keyed = proofFor(deriveReceiverKeyedSecret(pub(2), { leaves: [leaf] }));
    delete keyed.spend_info!.K;
    expect(() => w.spendOptions([keyed], { privkey: priv(1) })).toThrow(/internal key/);
    expect(w.spendOptions([keyed], { privkey: [priv(1), priv(2)] })[0].spendable).toBe(true);
  });

  test.each(['direct', 'builder'] as const)(
    'executes an explicit script path through %s send',
    async (mode) => {
      const w = wallet();
      const proof = proofFor(deriveReceiverKeyedSecret(NUTROOT_NUMS_KEY, { leaves: [leaf] }));
      const scriptPath = [{ secret: proof.secret, leafIndex: 0 }];
      // Preserve real preparation and check the boundary that constructs transaction witnesses.
      const complete = vi.spyOn(w, 'completeSwap').mockResolvedValue({ send: [], keep: [] });
      if (mode === 'direct') await w.send(1, [proof], { privkey: priv(1), scriptPath });
      else await w.ops.send(1, [proof]).privkey(priv(1)).scriptPath(scriptPath).run();
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({ inputs: [proof] }), priv(1), {
        scriptPath,
      });
    },
  );

  test.each([false, true])(
    'swaps non-bearer v3 inputs even without a script plan (receiver-keyed: %s)',
    async (keyed) => {
      const w = wallet();
      const proof = proofFor(
        deriveReceiverKeyedSecret(keyed ? pub(1) : NUTROOT_NUMS_KEY, { leaves: [leaf] }),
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
      const proof = proofFor(deriveReceiverKeyedSecret(NUTROOT_NUMS_KEY, { leaves: [leaf] }));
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

  test('a disclosed leaf counts as a spend path only when the mint lists its type', () => {
    // NUT-00 receive check 2: keys satisfying a leaf the mint does not list spend nothing.
    const { secret, tree } = buildNutrootSecret(pub(2), [
      { type: 'threshold', n: 1, keys: [pub(1)] },
    ]);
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
    expect(unlisted).toMatchObject({ spendable: false, blockedBy: 'unlisted' });
    expect(unlisted.script[0]).toMatchObject({ satisfiable: false, blockedBy: 'unlisted' });
    // The same holds for other parties: an unlisted leaf opens nothing to a stranger either.
    // A script-only proof, so no key path stands in for the leaf.
    const u = 'ab'.repeat(32);
    const K = bytesToHex(numsOffsetKey(hexToBytes(u)));
    const nums = buildNutrootSecret(K, [{ type: 'threshold', n: 1, keys: [pub(1)] }]);
    const scriptOnly = { ...proof, secret: nums.secret, spend_info: { K, u, tree: nums.tree } };
    const stranger = (leaves: string[]) => {
      const w = new Wallet(mintUrl);
      w.loadMintFromCache(
        { ...mintInfo, nuts: { ...mintInfo.nuts, '10': { supported: true, leaves } } },
        cache(),
      );
      return w.spendOptions([scriptOnly], { privkey: priv(3) })[0].soleSpenderUntil;
    };
    expect(stranger(['0001'])).toBe(0);
    expect(stranger(['0002'])).toBe(Number.MAX_SAFE_INTEGER);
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
    expect(ignored).toMatchObject({ spendable: true, soleSpenderUntil: Number.MAX_SAFE_INTEGER });
    expect(ignored.script[1]).toMatchObject({ leaf: unknown, blockedBy: 'unlisted' });
    // Listed: another party may spend through it at any time.
    const open = loaded(['0001', '0101']);
    expect(open).toMatchObject({ spendable: true, soleSpenderUntil: 0 });
    expect(open.script[1]).toMatchObject({ leaf: unknown, blockedBy: 'unknown' });
    // With no mint info loaded it counts as open.
    expect(report(new Wallet(mintUrl))).toMatchObject({ spendable: true, soleSpenderUntil: 0 });
    // The known leaf plans as usual.
    expect(new Wallet(mintUrl).planScriptPaths([proof], { privkey: priv(1) })).toEqual([
      { secret: proof.secret, leafIndex: 0 },
    ]);
  });
});
