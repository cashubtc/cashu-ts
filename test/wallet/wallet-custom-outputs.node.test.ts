import { describe, expect, test } from 'vitest';

import {
  Amount,
  KeyChain,
  ScriptPath,
  SigAll,
  MeltQuoteState,
  Mint,
  OutputData,
  Wallet,
  createBlindSignature,
  createNewMintKeys,
  hashToCurve,
  pointFromHex,
  serializeMintKeys,
  type KeysetPair,
  type Proof,
  type RequestArgs,
  type SerializedBlindedMessage,
} from '../../src';
import { DefaultOutputDataCreator } from '../../src/model/OutputDataCreator';

import { mintInfoResp } from './_setup';

// Two active keysets on one synthetic mint: the wallet prefers the cheaper one, so custom
// outputs built under the dearer one no longer match the wallet's own keyset choice.
const mintUrl = 'https://mint.test';
const unit = 'sat';
const dear = createNewMintKeys(8, new Uint8Array(32).fill(2), { input_fee_ppk: 1000 });
const cheap = createNewMintKeys(8, new Uint8Array(32).fill(3), { input_fee_ppk: 0 });
const retired = createNewMintKeys(8, new Uint8Array(32).fill(4), { input_fee_ppk: 0 });
const usd = createNewMintKeys(8, new Uint8Array(32).fill(5), { input_fee_ppk: 0, unit: 'usd' });
const unknown = createNewMintKeys(8, new Uint8Array(32).fill(6), { input_fee_ppk: 0 });
const pairs = [dear, cheap, retired, usd, unknown];
const seed = new Uint8Array(64).fill(1);

function keysFor(pair: KeysetPair, keysetUnit = unit) {
  return { id: pair.keysetId, unit: keysetUnit, keys: serializeMintKeys(pair.pubKeys) };
}

function signatureFor(pair: KeysetPair, secret: string, amount: Amount): string {
  const key = pair.privKeys[amount.toString()];
  return createBlindSignature(
    hashToCurve(new TextEncoder().encode(secret)),
    key,
    pair.keysetId,
  ).C_.toHex(true);
}

function inputUnder(pair: KeysetPair, amount: number, secret: string): Proof {
  return {
    id: pair.keysetId,
    secret,
    amount: Amount.from(amount),
    C: signatureFor(pair, secret, Amount.from(amount)),
  };
}

function proofIsValid(p: Proof): boolean {
  const pair = pairs.find((k) => k.keysetId === p.id);
  return pair !== undefined && p.C === signatureFor(pair, p.secret, p.amount);
}

// A mint that signs every output under the keyset the output names.
function makeWallet(walletOptions: ConstructorParameters<typeof Wallet>[1] = {}) {
  const calls: string[] = [];
  const mint = new Mint(mintUrl, {
    customRequest: async <T>(args: RequestArgs): Promise<T> => {
      calls.push(args.endpoint);
      // The transport serialises the body before handing it over.
      const body = JSON.parse(args.requestBody as string) as {
        outputs: SerializedBlindedMessage[];
      };
      const signatures = body.outputs.map((o) => {
        const pair = pairs.find((k) => k.keysetId === o.id);
        if (!pair) throw new Error(`mint does not know keyset ${o.id}`);
        const amount = Amount.from(o.amount);
        const C_ = createBlindSignature(
          pointFromHex(o.B_),
          pair.privKeys[amount.toString()],
          o.id,
        ).C_.toHex(true);
        return { id: o.id, amount: amount.toString(), C_ };
      });
      return { signatures } as T;
    },
  });
  const wallet = new Wallet(mint, { unit, ...walletOptions });
  const info = {
    ...mintInfoResp,
    nuts: {
      4: { methods: [{ method: 'bolt11', unit }], disabled: false },
      29: { methods: ['bolt11'], max_batch_size: 100 },
    },
  };
  wallet.loadMintFromCache(
    info,
    KeyChain.mintToCacheDTO(
      mintUrl,
      [
        { id: dear.keysetId, unit, active: true, input_fee_ppk: 1000 },
        { id: cheap.keysetId, unit, active: true, input_fee_ppk: 0 },
        { id: retired.keysetId, unit, active: false, input_fee_ppk: 0 },
        { id: usd.keysetId, unit: 'usd', active: true, input_fee_ppk: 0 },
      ],
      [keysFor(dear), keysFor(cheap), keysFor(retired), keysFor(usd, 'usd')],
    ),
  );
  return { wallet, calls };
}

describe('custom outputs on a keyset other than the wallet default', () => {
  test('send unblinds each output with the keyset that signed it', async () => {
    const { wallet, calls } = makeWallet();
    const keep = OutputData.createDeterministicData(Amount.from(7), seed, 0, keysFor(dear));
    const send = OutputData.createDeterministicData(
      Amount.from(8),
      seed,
      keep.length,
      keysFor(dear),
    );
    const input = inputUnder(dear, 16, 'custom-send-input');

    const result = await wallet.send(8, [input], undefined, {
      keep: { type: 'custom', data: keep },
      send: { type: 'custom', data: send },
    });

    expect(calls).toHaveLength(1);
    expect([...result.keep, ...result.send].every(proofIsValid)).toBe(true);
    expect(result.send.map((p) => p.id)).toEqual([dear.keysetId]);
  });

  test('send accepts a plan that mixes active keysets', async () => {
    const { wallet } = makeWallet();
    const keep = OutputData.createDeterministicData(Amount.from(7), seed, 0, keysFor(cheap));
    const send = OutputData.createDeterministicData(
      Amount.from(8),
      seed,
      keep.length,
      keysFor(dear),
    );
    const input = inputUnder(dear, 16, 'custom-mixed-input');

    const result = await wallet.send(8, [input], undefined, {
      keep: { type: 'custom', data: keep },
      send: { type: 'custom', data: send },
    });

    expect([...result.keep, ...result.send].every(proofIsValid)).toBe(true);
    expect(new Set(result.keep.map((p) => p.id))).toEqual(new Set([cheap.keysetId]));
    expect(new Set(result.send.map((p) => p.id))).toEqual(new Set([dear.keysetId]));
  });

  test('receive unblinds custom outputs with the keyset that signed them', async () => {
    const { wallet } = makeWallet();
    const input = inputUnder(dear, 16, 'custom-receive-input');
    // The 16 sat input pays 1 sat in fees under the dearer keyset.
    const data = OutputData.createDeterministicData(Amount.from(15), seed, 0, keysFor(dear));

    const proofs = await wallet.receive([input], undefined, { type: 'custom', data });

    expect(proofs.every(proofIsValid)).toBe(true);
    expect(new Set(proofs.map((p) => p.id))).toEqual(new Set([dear.keysetId]));
  });

  test('mint unblinds custom outputs with the keyset that signed them', async () => {
    const { wallet } = makeWallet();
    const data = OutputData.createDeterministicData(Amount.from(16), seed, 0, keysFor(dear));

    const proofs = await wallet.mintProofs(
      'bolt11',
      16,
      {
        quote: 'quote-id',
        unit: 'sat',
        amount_paid: Amount.from(0),
        amount_issued: Amount.from(0),
      },
      undefined,
      {
        type: 'custom',
        data,
      },
    );

    expect(proofs.every(proofIsValid)).toBe(true);
    expect(new Set(proofs.map((p) => p.id))).toEqual(new Set([dear.keysetId]));
  });

  test('batch mint unblinds custom outputs with the keyset that signed them', async () => {
    const { wallet } = makeWallet();
    const data = OutputData.createDeterministicData(Amount.from(16), seed, 0, keysFor(dear));

    const preview = await wallet.prepareBatchMint(
      'bolt11',
      [
        {
          amount: 16,
          quote: {
            quote: 'quote-id',
            unit: 'sat',
            amount_paid: Amount.from(0),
            amount_issued: Amount.from(0),
          },
        },
      ],
      undefined,
      { type: 'custom', data },
    );
    const proofs = await wallet.completeBatchMint(preview);

    expect(proofs.every(proofIsValid)).toBe(true);
    expect(new Set(proofs.map((p) => p.id))).toEqual(new Set([dear.keysetId]));
  });

  test.each([
    ['unknown', unknown, /Keyset '/],
    ['inactive', retired, /Inactive keyset/],
    ['other-unit', usd, /Keyset unit does not match wallet unit/],
  ])('rejects a custom plan on an %s keyset before calling the mint', async (_, pair, msg) => {
    const { wallet, calls } = makeWallet();
    const keep = OutputData.createDeterministicData(Amount.from(7), seed, 0, keysFor(dear));
    const send = OutputData.createDeterministicData(
      Amount.from(8),
      seed,
      keep.length,
      keysFor(pair),
    );
    const input = inputUnder(dear, 16, `custom-${pair.keysetId}`);

    await expect(
      wallet.send(8, [input], undefined, {
        keep: { type: 'custom', data: keep },
        send: { type: 'custom', data: send },
      }),
    ).rejects.toThrow(msg);
    expect(calls).toHaveLength(0);
  });
});

describe('an output B_ that is not lowercase hex is refused before the mint is called', () => {
  const refused = /Output B_ must be lowercase hex/;
  const quote = {
    quote: 'quote-id',
    unit: 'sat',
    amount_paid: Amount.from(0),
    amount_issued: Amount.from(0),
  };
  const meltQuote = {
    quote: 'melt-id',
    amount: Amount.from(8),
    unit,
    state: MeltQuoteState.UNPAID,
  };
  // A frozen copy, as a caller that guards its previews would hold: nothing can be rewritten.
  function uppercased(data: OutputData[]): OutputData[] {
    return data.map((d) =>
      Object.freeze(
        new OutputData(
          { ...d.blindedMessage, B_: d.blindedMessage.B_.toUpperCase() },
          d.blindingFactor,
          d.secret,
        ),
      ),
    );
  }
  const outputs = (amount: number) =>
    OutputData.createDeterministicData(Amount.from(amount), seed, 0, keysFor(dear));

  test('custom outputs at prepare, so no preview exists to sign over', async () => {
    const { wallet, calls } = makeWallet();
    await expect(
      wallet.prepareSwapToSend(8, [inputUnder(dear, 16, 'upper-prepare')], undefined, {
        keep: { type: 'custom', data: outputs(7) },
        send: { type: 'custom', data: uppercased(outputs(8)) },
      }),
    ).rejects.toThrow(refused);
    expect(calls).toHaveLength(0);
  });

  test('custom outputs on send', async () => {
    const { wallet, calls } = makeWallet();
    const keep = outputs(7);
    const send = uppercased(
      OutputData.createDeterministicData(Amount.from(8), seed, keep.length, keysFor(dear)),
    );
    await expect(
      wallet.send(8, [inputUnder(dear, 16, 'upper-send')], undefined, {
        keep: { type: 'custom', data: keep },
        send: { type: 'custom', data: send },
      }),
    ).rejects.toThrow(refused);
    expect(calls).toHaveLength(0);
  });

  test('custom outputs on melt', async () => {
    const { wallet, calls } = makeWallet();
    await expect(
      wallet.prepareMelt('bolt11', meltQuote, [inputUnder(dear, 16, 'upper-melt')], undefined, {
        type: 'custom',
        data: uppercased(outputs(8)),
      }),
    ).rejects.toThrow(refused);
    expect(calls).toHaveLength(0);
  });

  test('a factory that emits uppercase', async () => {
    const { wallet, calls } = makeWallet();
    await expect(
      wallet.receive([inputUnder(cheap, 16, 'upper-factory')], undefined, {
        type: 'factory',
        factory: (amount, keys) =>
          uppercased([OutputData.createSingleRandomData(amount, keys.id)])[0],
      }),
    ).rejects.toThrow(refused);
    expect(calls).toHaveLength(0);
  });

  test('previews handed to the complete, sign and restore steps', async () => {
    const { wallet, calls } = makeWallet();
    const data = { type: 'custom' as const, data: outputs(16) };
    const mint = await wallet.prepareMint('bolt11', 16, quote, undefined, data);
    const batch = await wallet.prepareBatchMint('bolt11', [{ amount: 16, quote }], undefined, data);
    const swap = await wallet.prepareSwapToReceive(
      [inputUnder(dear, 16, 'upper-swap')],
      undefined,
      { type: 'custom', data: outputs(15) },
    );
    const melt = await wallet.prepareMelt(
      'bolt11',
      meltQuote,
      [inputUnder(dear, 16, 'upper-melt-preview')],
      undefined,
      { type: 'custom', data: outputs(8) },
    );
    const bad = uppercased(outputs(16));
    const badSwap = Object.freeze({ ...swap, keepOutputs: bad });

    await expect(wallet.completeMint(Object.freeze({ ...mint, outputData: bad }))).rejects.toThrow(
      refused,
    );
    await expect(
      wallet.completeBatchMint(Object.freeze({ ...batch, outputData: bad })),
    ).rejects.toThrow(refused);
    await expect(wallet.completeMelt(Object.freeze({ ...melt, outputData: bad }))).rejects.toThrow(
      refused,
    );
    await expect(wallet.signSwapPreview(badSwap)).rejects.toThrow(refused);
    await expect(wallet.completeSwap(badSwap)).rejects.toThrow(refused);
    await expect(wallet.restoreSwapPreview(badSwap)).rejects.toThrow(refused);
    expect(calls).toHaveLength(0);
  });

  test('signing packages built from a preview, before any co-signer sees them', async () => {
    const { wallet } = makeWallet();
    const swap = await wallet.prepareSwapToReceive(
      [inputUnder(dear, 16, 'upper-package')],
      undefined,
      { type: 'custom', data: outputs(15) },
    );
    const badSwap = { ...swap, keepOutputs: uppercased(outputs(15)) };
    expect(() => SigAll.createSwapPackage(badSwap)).toThrow(refused);
    expect(() => ScriptPath.createSwapPackage(badSwap, [])).toThrow(refused);
  });

  test('a custom output creator on restore', async () => {
    class UppercaseCreator extends DefaultOutputDataCreator {
      override createDeterministicData(
        ...args: Parameters<DefaultOutputDataCreator['createDeterministicData']>
      ) {
        return uppercased(super.createDeterministicData(...args));
      }
    }
    const { wallet, calls } = makeWallet({
      bip39seed: seed,
      outputDataCreator: new UppercaseCreator(),
    });
    await expect(wallet.restore(0, 3, { keysetId: dear.keysetId })).rejects.toThrow(refused);
    expect(calls).toHaveLength(0);
  });

  test('a custom output creator on batch restore, after the state check', async () => {
    class UppercaseCreator extends DefaultOutputDataCreator {
      override createSingleDeterministicData(
        ...args: Parameters<DefaultOutputDataCreator['createSingleDeterministicData']>
      ) {
        return uppercased([super.createSingleDeterministicData(...args)])[0];
      }
    }
    const calls: string[] = [];
    const mint = new Mint(mintUrl, {
      customRequest: async <T>(args: RequestArgs): Promise<T> => {
        calls.push(args.endpoint);
        const { Ys } = JSON.parse(args.requestBody as string) as { Ys: string[] };
        return { states: Ys.map((Y) => ({ Y, state: 'UNSPENT' })) } as T;
      },
    });
    const wallet = new Wallet(mint, {
      unit,
      bip39seed: seed,
      outputDataCreator: new UppercaseCreator(),
    });
    wallet.loadMintFromCache(
      mintInfoResp,
      KeyChain.mintToCacheDTO(
        mintUrl,
        [{ id: dear.keysetId, unit, active: true, input_fee_ppk: 1000 }],
        [keysFor(dear)],
      ),
    );
    await expect(
      wallet.batchRestore({ gapLimit: 3, batchSize: 3, keysetId: dear.keysetId }),
    ).rejects.toThrow(refused);
    expect(calls.some((endpoint) => endpoint.includes('restore'))).toBe(false);
  });

  test('batch restore refuses a creator output derived from another counter', async () => {
    class OffByOneCreator extends DefaultOutputDataCreator {
      override createSingleDeterministicData(
        ...[amount, seedBytes, counter, keysetId]: Parameters<
          DefaultOutputDataCreator['createSingleDeterministicData']
        >
      ) {
        return super.createSingleDeterministicData(amount, seedBytes, counter + 1, keysetId);
      }
    }
    const calls: string[] = [];
    const mint = new Mint(mintUrl, {
      customRequest: async <T>(args: RequestArgs): Promise<T> => {
        calls.push(args.endpoint);
        const { Ys } = JSON.parse(args.requestBody as string) as { Ys: string[] };
        return { states: Ys.map((Y) => ({ Y, state: 'UNSPENT' })) } as T;
      },
    });
    const wallet = new Wallet(mint, {
      unit,
      bip39seed: seed,
      outputDataCreator: new OffByOneCreator(),
    });
    wallet.loadMintFromCache(
      mintInfoResp,
      KeyChain.mintToCacheDTO(
        mintUrl,
        [{ id: dear.keysetId, unit, active: true, input_fee_ppk: 1000 }],
        [keysFor(dear)],
      ),
    );
    await expect(
      wallet.batchRestore({ gapLimit: 3, batchSize: 3, keysetId: dear.keysetId }),
    ).rejects.toThrow(/does not carry that counter's secret/);
    expect(calls.some((endpoint) => endpoint.includes('restore'))).toBe(false);
  });

  test('a stored output is read back in lowercase', () => {
    const [output] = outputs(1);
    const stored = OutputData.serialize(output);
    stored.blindedMessage.B_ = stored.blindedMessage.B_.toUpperCase();
    expect(OutputData.deserialize(stored).blindedMessage.B_).toBe(output.blindedMessage.B_);
  });
});

describe('a mint preview that repeats an output secret', () => {
  const quote = {
    quote: 'quote-id',
    unit: 'sat',
    amount_paid: Amount.from(0),
    amount_issued: Amount.from(0),
  };
  // Same secret, fresh blinding: two B_ the mint would sign, unblinding to one proof.
  function repeated(): OutputData[] {
    const [first] = OutputData.createDeterministicData(Amount.from(8), seed, 0, keysFor(dear));
    const again = OutputData.createSingleRandomData(Amount.from(8), dear.keysetId);
    return [first, new OutputData(again.blindedMessage, again.blindingFactor, first.secret)];
  }

  test('is refused by completeMint before the mint is called', async () => {
    const { wallet, calls } = makeWallet();
    const data = OutputData.createDeterministicData(Amount.from(16), seed, 0, keysFor(dear));
    const preview = await wallet.prepareMint('bolt11', 16, quote, undefined, {
      type: 'custom',
      data,
    });
    await expect(wallet.completeMint({ ...preview, outputData: repeated() })).rejects.toThrow(
      /Duplicate output secret at index 1/,
    );
    expect(calls).toHaveLength(0);
  });

  test('is refused by completeBatchMint before the mint is called', async () => {
    const { wallet, calls } = makeWallet();
    const data = OutputData.createDeterministicData(Amount.from(16), seed, 0, keysFor(dear));
    const preview = await wallet.prepareBatchMint('bolt11', [{ amount: 16, quote }], undefined, {
      type: 'custom',
      data,
    });
    await expect(wallet.completeBatchMint({ ...preview, outputData: repeated() })).rejects.toThrow(
      /Duplicate output secret at index 1/,
    );
    expect(calls).toHaveLength(0);
  });
});
