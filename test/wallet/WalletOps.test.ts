import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

import { LockBuilder, createHTLCHash, createHTLCsecret } from '../../src';
import { Amount, type AmountLike } from '../../src/model/Amount';
import type { OutputData, OutputDataLike } from '../../src/model/OutputData';
import { PaymentRequest } from '../../src/model/PaymentRequest';
import type {
  Proof,
  MintQuoteBolt11Response,
  MintQuoteBolt12Response,
  MintQuoteOnchainResponse,
  MeltQuoteBaseResponse,
  MeltQuoteBolt11Response,
  MeltQuoteBolt12Response,
  MeltQuoteOnchainResponse,
} from '../../src/model/types';
import type {
  CompleteMeltOptions,
  OutputType,
  OutputConfig,
  SendConfig,
  SendOfflineConfig,
  ReceiveConfig,
  MintProofsConfig,
  SendResponse,
  MeltProofsConfig,
  SwapPreview,
  MeltPreview,
  MintPreview,
} from '../../src/wallet/types';
import { WalletOps } from '../../src/wallet/WalletOps';

// ---- Function signatures for typed mocks ------------------------------------

type SendFn = (
  amount: AmountLike,
  proofs: Proof[],
  config?: SendConfig,
  outputConfig?: OutputConfig,
) => Promise<SendResponse>;

type SignP2PKFn = (
  proofs: Proof[],
  privkey: string | string[],
  outputData?: OutputDataLike[],
  quoteId?: string,
) => Proof[];

type PrepareSendFn = (
  amount: AmountLike,
  proofs: Proof[],
  config?: SendConfig,
  outputConfig?: OutputConfig,
) => Promise<{ preview: SwapPreview; unselected: Proof[] }>;

type ReceiveFn = (
  token: string,
  config?: ReceiveConfig,
  outputType?: OutputType,
) => Promise<{ proofs: Proof[] }>;

type PrepareReceiveFn = (
  token: string,
  config?: ReceiveConfig,
  outputType?: OutputType,
) => Promise<SwapPreview>;

type MintBolt11Fn = (
  amount: AmountLike,
  quote: string,
  config?: MintProofsConfig,
  outputType?: OutputType,
) => Promise<{ proofs: Proof[] }>;

type MintBolt12Fn = (
  amount: AmountLike,
  quote: MintQuoteBolt12Response,
  config: MintProofsConfig,
  outputType?: OutputType,
) => Promise<{ proofs: Proof[] }>;

type CheckMintQuoteBolt11Fn = (quote: string) => Promise<MintQuoteBolt11Response>;

type PrepareMintFn = (
  method: string,
  amount: AmountLike,
  quote: MintQuoteBolt11Response | MintQuoteBolt12Response | MintQuoteOnchainResponse,
  config?: MintProofsConfig,
  outputType?: OutputType,
) => Promise<MintPreview>;

type CompleteMintFn = (mintPreview: MintPreview) => Promise<Proof[]>;

type SendOfflineFn = (
  amount: AmountLike,
  proofs: Proof[],
  config?: SendOfflineConfig,
) => SendResponse;

type PrepareMeltFn = (
  method: string,
  quote: MeltQuoteBaseResponse,
  proofs: Proof[],
  config?: MeltProofsConfig,
  outputType?: OutputType,
) => Promise<MeltPreview<MeltQuoteBaseResponse>>;

type CompleteMeltFn = (
  meltPreview: MeltPreview,
  options?: CompleteMeltOptions,
) => Promise<{ change: Proof[] }>;

type MeltProofsOnchainFn = (
  quote: MeltQuoteOnchainResponse,
  proofs: Proof[],
  feeIndex: number,
  config?: MeltProofsConfig,
) => Promise<{ quote: MeltQuoteOnchainResponse; change: Proof[] }>;

// ---- Mock wallet ------------------------------------------------------------

class MockWallet {
  defaultOutputType: () => OutputType = vi.fn(() => ({ type: 'random' as const }));

  // sendToRequest fixtures: a sat wallet on mint.example.com that melts sat via bolt11 only.
  unit = 'sat';
  keysetId = '00ad268c4d1f5826';
  mint = { mintUrl: 'https://mint.example.com' };
  getMintInfo = vi.fn(() => ({
    supportedMethods: (op: 'mint' | 'melt') =>
      op === 'melt'
        ? [
            { method: 'bolt11', unit: 'sat' },
            { method: 'bolt12', unit: 'usd' },
          ]
        : [],
  }));

  signP2PKProofs: Mock<SignP2PKFn> = vi.fn<SignP2PKFn>((ps) => ps); // passthrough
  send: Mock<SendFn> = vi.fn<SendFn>(async () => ({ keep: [], send: [] }));
  prepareSwapToSend: Mock<PrepareSendFn> = vi.fn<PrepareSendFn>(async () => ({
    preview: {
      amount: Amount.from(16),
      fees: Amount.one(),
      sendTotal: Amount.from(16),
      keysetId: '123',
      inputs: [],
      keepOutputs: [],
      sendOutputs: [],
    },
    unselected: [],
  }));
  receive: Mock<ReceiveFn> = vi.fn<ReceiveFn>(async () => ({ proofs: [] }));
  prepareSwapToReceive: Mock<PrepareReceiveFn> = vi.fn<PrepareReceiveFn>(async () => ({
    amount: Amount.from(16),
    fees: Amount.one(),
    sendTotal: Amount.zero(),
    keysetId: '123',
    inputs: [],
    keepOutputs: [],
  }));
  mintProofsBolt11: Mock<MintBolt11Fn> = vi.fn<MintBolt11Fn>(async () => ({ proofs: [] }));
  mintProofsBolt12: Mock<MintBolt12Fn> = vi.fn<MintBolt12Fn>(async () => ({ proofs: [] }));
  checkMintQuoteBolt11: Mock<CheckMintQuoteBolt11Fn> = vi.fn<CheckMintQuoteBolt11Fn>(
    async (id) => ({
      quote: id,
      method: 'bolt11',
      state: 'UNPAID',
      expiry: 0,
      request: '',
      amount: Amount.from(0),
      unit: 'sat',
      amount_paid: Amount.from(0),
      amount_issued: Amount.from(0),
      updated_at: null,
    }),
  );
  prepareMint: Mock<PrepareMintFn> = vi.fn<PrepareMintFn>(async (m, _a, q, _c, _o) => {
    return {
      method: m,
      payload: { quote: q.quote, outputs: [] },
      outputData: [],
      keysetId: '123',
      quote: q,
    };
  });
  completeMint: Mock<CompleteMintFn> = vi.fn<CompleteMintFn>(async () => []);
  sendOffline: Mock<SendOfflineFn> = vi.fn<SendOfflineFn>(() => ({ keep: [], send: [] }));
  prepareMelt: Mock<PrepareMeltFn> = vi.fn<PrepareMeltFn>(async (m, q, p, _c, _o) => ({
    method: m,
    inputs: p,
    outputData: [],
    keysetId: '123',
    quote: q,
  }));
  completeMelt: Mock<CompleteMeltFn> = vi.fn<CompleteMeltFn>(async () => ({ change: [] }));
  meltProofsOnchain: Mock<MeltProofsOnchainFn> = vi.fn<MeltProofsOnchainFn>(async (q) => ({
    quote: q,
    change: [],
  }));
}

// ---- Fixtures ---------------------------------------------------------------

const proofs: Proof[] = [
  { amount: Amount.from(2), id: '00bd033559de27d0', secret: 'test', C: 'test' },
  { amount: Amount.from(3), id: '00bd033559de27d0', secret: 'test', C: 'test' },
];

const token =
  'cashuBo2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdGF0gaJhaUgAvQM1Wd4n0GFwgaNhYQFhc3hAMDFmOTEwNmQxNWMwMWI5NDBjOThlYTdlOTY4YTA2ZTNhZjY5NjE4ZWRiOGJlOGU1MWI1MTJkMDhlOTA3OTIxNmFjWCEC-F3YSw-EGENmy2kUYQavfA8m8u4K0oej5fqFJSi7Kd8';

const quote = 'q123';

const melt11: MeltQuoteBolt11Response = {
  quote: 'mq11',
  method: 'bolt11',
  amount: Amount.from(5),
  fee_reserve: Amount.from(1),
  state: 'UNPAID',
  expiry: 0,
  payment_preimage: null,
  request: 'lnbc1...',
  unit: 'sat',
};

const melt12: MeltQuoteBolt12Response = {
  quote: 'mq12',
  method: 'bolt12',
  amount: Amount.from(7),
  fee_reserve: Amount.from(2),
  state: 'UNPAID',
  expiry: 0,
  payment_preimage: null,
  request: 'lno1...',
  unit: 'sat',
};

const mint12: MintQuoteBolt12Response = {
  quote: 'mq12',
  method: 'bolt12',
  request: 'lno1...',
  amount: Amount.from(7),
  unit: 'sat',
  expiry: 0,
  pubkey: '0200000',
  amount_paid: Amount.from(0),
  amount_issued: Amount.from(0),
  updated_at: null,
};

const meltOnchainSingle: MeltQuoteOnchainResponse = {
  quote: 'mq-onchain-melt-1',
  method: 'onchain',
  amount: Amount.from(10),
  state: 'UNPAID',
  expiry: 0,
  request: 'bc1qrecipient',
  unit: 'sat',
  fee_options: [{ fee_index: 0, fee_reserve: Amount.from(2), estimated_blocks: 6 }],
  selected_fee_index: null,
  outpoint: null,
};

const meltOnchainMulti: MeltQuoteOnchainResponse = {
  quote: 'mq-onchain-melt-2',
  method: 'onchain',
  amount: Amount.from(10),
  state: 'UNPAID',
  expiry: 0,
  request: 'bc1qrecipient',
  unit: 'sat',
  fee_options: [
    { fee_index: 0, fee_reserve: Amount.from(5), estimated_blocks: 1 },
    { fee_index: 1, fee_reserve: Amount.from(2), estimated_blocks: 6 },
  ],
  selected_fee_index: null,
  outpoint: null,
};

const mintOnchain: MintQuoteOnchainResponse = {
  quote: 'mq-onchain',
  method: 'onchain',
  request: 'bc1qdeposit',
  unit: 'sat',
  expiry: null,
  pubkey: '0200000',
  amount_paid: Amount.from(0),
  amount_issued: Amount.from(0),
  updated_at: null,
};

describe('WalletOps builders', () => {
  let wallet: MockWallet;
  let ops: WalletOps;

  beforeEach(() => {
    wallet = new MockWallet();
    ops = new WalletOps(wallet as unknown as any);
    vi.clearAllMocks();
  });

  // --------------------------- sendToRequest ---------------------------------

  describe('sendToRequest', () => {
    // Wallet fixture (MockWallet): unit sat, mint.example.com, melts sat via bolt11 only.
    const myMint = 'https://mint.example.com';

    it('sends the bare amount with includeFees from a listed mint', async () => {
      const pr = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        mints: [myMint],
        supportedMethods: [{ method: 'bolt11', fee: 2 }],
      });
      await ops.sendToRequest(pr, proofs).run();
      const [amount, , config] = wallet.send.mock.calls[0];
      expect(Amount.from(amount).equals(100)).toBeTruthy(); // listed mint: no mf
      expect(config).toEqual({ includeFees: true }); // net of input fees (NUT-18)
    });

    it('adds the lowest applicable mf from a non-listed mint', async () => {
      const pr = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        mints: ['https://other.mint'],
        mintsPreferred: true,
        supportedMethods: [
          { method: 'bolt11', fee: 2 },
          { method: 'bolt12', fee: 5 }, // not melt-supported in sat, so not applicable
        ],
      });
      await ops.sendToRequest(pr, proofs).run();
      expect(Amount.from(wallet.send.mock.calls[0][0]).equals(102)).toBeTruthy();
    });

    it('matches listed mints after URL normalization', async () => {
      const pr = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        mints: ['https://MINT.example.com/'], // strict list; normalizes to this wallet's mint
        supportedMethods: [{ method: 'bolt11', fee: 2 }],
      });
      await ops.sendToRequest(pr, proofs).run();
      expect(Amount.from(wallet.send.mock.calls[0][0]).equals(100)).toBeTruthy();
    });

    it('rejects a strict mint list that excludes this mint', () => {
      const pr = new PaymentRequest({ amount: 100, unit: 'sat', mints: ['https://other.mint'] });
      expect(() => ops.sendToRequest(pr, proofs)).toThrow(/strict mint list/);
    });

    it('rejects a unit mismatch', () => {
      const pr = new PaymentRequest({ amount: 100, unit: 'usd' });
      expect(() => ops.sendToRequest(pr, proofs)).toThrow(/unit/);
    });

    it('rejects supported methods without a unit, listed mint or not', async () => {
      const pr = new PaymentRequest({
        mints: [myMint],
        supportedMethods: [{ method: 'bolt11', fee: 1 }],
      });
      expect(() => ops.sendToRequest(pr, proofs, 100)).toThrow(/unit/);

      const withAmount = new PaymentRequest({ amount: 100 });
      expect(() => ops.sendToRequest(withAmount, proofs)).toThrow(/unit/);
      expect(wallet.send).not.toHaveBeenCalled();

      // A request setting neither is not covered by the rule; the payer picks both.
      const bare = new PaymentRequest({});
      await ops.sendToRequest(bare, proofs, 100).run();
      expect(Amount.from(wallet.send.mock.calls[0][0]).equals(100)).toBeTruthy();
    });

    it('keeps the request terms when further options are chained', async () => {
      const locked = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        nut10: { kind: 'P2PK', data: '02'.padEnd(66, 'a') },
      });
      expect(() => ops.sendToRequest(locked, proofs).asRandom()).toThrow(/payment request/);
      expect(() => ops.sendToRequest(locked, proofs).includeFees(false)).toThrow(/payment request/);

      // An unlocked request mandates no send output, so shaping one is still allowed.
      const unlocked = new PaymentRequest({ amount: 100, unit: 'sat' });
      await ops.sendToRequest(unlocked, proofs).asRandom([50, 50]).includeFees(true).run();
      const [, , config, outputConfig] = wallet.send.mock.calls[0];
      expect(config?.includeFees).toBe(true);
      expect(outputConfig?.send).toMatchObject({ type: 'random' });
    });

    it('rejects when the mint cannot melt the request unit via any accepted method', () => {
      // The mock mint melts bolt12 only in usd, so bolt12 does not count for a sat request.
      const pr = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        supportedMethods: [{ method: 'bolt12' }],
      });
      expect(() => ops.sendToRequest(pr, proofs)).toThrow(/cannot melt/);
    });

    it('handles amountless requests via the amount argument', async () => {
      const pr = new PaymentRequest({
        unit: 'sat',
        supportedMethods: [{ method: 'bolt11', fee: 1 }],
      });
      expect(() => ops.sendToRequest(pr, proofs)).toThrow(/chosen amount/);
      await ops.sendToRequest(pr, proofs, 50).run();
      // No mint list: the fee applies from any mint.
      expect(Amount.from(wallet.send.mock.calls[0][0]).equals(51)).toBeTruthy();

      const withAmount = new PaymentRequest({ amount: 100, unit: 'sat' });
      expect(() => ops.sendToRequest(withAmount, proofs, 50)).toThrow(/omit the amount/);
    });

    it('applies the nut10 lock and rejects unbuildable kinds', async () => {
      const locked = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        nut10: { kind: 'P2PK', data: '02'.padEnd(66, 'a') },
      });
      await ops.sendToRequest(locked, proofs).run();
      const outputConfig = wallet.send.mock.calls[0][3];
      expect(outputConfig?.send.type).toBe('lock');

      const exotic = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        nut10: { kind: 'FROST', data: 'xyz' },
      });
      expect(() => ops.sendToRequest(exotic, proofs)).toThrow(/nut10 lock/);

      // nut10 alone is the pre-v3 encoding: a v3 payer refuses instead of translating it into
      // nutroot proofs the payee never asked for (NUT-18).
      wallet.keysetId = `02${'ab'.repeat(32)}`;
      expect(() => ops.sendToRequest(locked, proofs)).toThrow(/pre-v3 only/);
      wallet.keysetId = '00ad268c4d1f5826';
      // The builder cannot cross families after the negotiation either: the lock is encoded
      // against the final keyset, so a v3 override would recreate the translation.
      expect(() => ops.sendToRequest(locked, proofs).keyset(`02${'ab'.repeat(32)}`)).toThrow(
        /family/,
      );
      expect(() => ops.sendToRequest(locked, proofs).keyset('00bd033559de27d0')).not.toThrow();
      const unlocked = new PaymentRequest({ amount: 100, unit: 'sat', keysetVersionByte: 2 });
      expect(() =>
        ops.sendToRequest(unlocked, proofs).keyset(`02${'ab'.repeat(32)}`),
      ).not.toThrow();
    });

    it('keeps to the keyset version the payee accepts', async () => {
      const v3 = `02${'ab'.repeat(32)}`;
      // Without kv an unlocked request takes pre-v3 proofs only (NUT-18).
      const unlocked = new PaymentRequest({ amount: 100, unit: 'sat' });
      expect(() => ops.sendToRequest(unlocked, proofs).keyset(v3)).toThrow(/is newer/);
      // A held proof above kv cannot be forwarded, so the send is pinned to a swap.
      await ops.sendToRequest(unlocked, [...proofs, { ...proofs[0], id: v3 }]).run();
      expect(wallet.send.mock.calls[0][2]?.keysetId).toBe(wallet.keysetId);
      await ops.sendToRequest(unlocked, proofs).run();
      expect(wallet.send.mock.calls[1][2]?.keysetId).toBeUndefined();

      // An offline selection never swaps, so a proof above kv in it is refused.
      const newer = { ...proofs[0], id: v3 };
      for (const mode of ['offlineExactOnly', 'offlineCloseMatch'] as const) {
        wallet.sendOffline.mockReturnValueOnce({ keep: [], send: [newer] });
        await expect(
          ops
            .sendToRequest(unlocked, [...proofs, newer])
            [mode]()
            .run(),
        ).rejects.toThrow(/offline selection holds a proof from a newer keyset/);
        wallet.sendOffline.mockReturnValueOnce({ keep: [newer], send: proofs });
        await expect(
          ops
            .sendToRequest(unlocked, [...proofs, newer])
            [mode]()
            .run(),
        ).resolves.toMatchObject({ keep: [newer] });
      }

      // A wallet on a newer keyset cannot swap for the request, but can still forward held
      // proofs or swap on an older keyset.
      wallet.keysetId = v3;
      vi.clearAllMocks();
      await expect(ops.sendToRequest(unlocked, proofs).run()).rejects.toThrow(
        /keyset version bytes up to 1/,
      );
      await expect(ops.sendToRequest(unlocked, proofs).prepare()).rejects.toThrow(
        /keyset version bytes up to 1/,
      );
      expect(wallet.send).not.toHaveBeenCalled();
      await ops.sendToRequest(unlocked, proofs).keyset('00bd033559de27d0').run();
      expect(wallet.send.mock.calls[0][2]?.keysetId).toBe('00bd033559de27d0');
      await ops.sendToRequest(unlocked, proofs).offlineExactOnly().run();
      expect(wallet.sendOffline).toHaveBeenCalledTimes(1);
      const capped = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        keysetVersionByte: 1,
        nutroot: {
          receiverKey: '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        },
      });
      expect(() => ops.sendToRequest(capped, proofs)).toThrow(/keyset version bytes up to 1/);

      // With an older active keyset at the mint, the send moves to it instead.
      const getCheapestKeyset = vi.fn(() => ({ id: '00bd033559de27d0' }));
      (wallet as any).keyChain = { getCheapestKeyset };
      vi.clearAllMocks();
      await ops.sendToRequest(unlocked, proofs).run();
      expect(getCheapestKeyset).toHaveBeenCalledWith(1);
      expect(wallet.send.mock.calls[0][2]?.keysetId).toBe('00bd033559de27d0');
      const locked = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        nut10: { kind: 'P2PK', data: '02'.padEnd(66, 'a') },
      });
      await ops.sendToRequest(locked, proofs).run();
      expect(wallet.send.mock.calls[1][2]?.keysetId).toBe('00bd033559de27d0');
      expect(wallet.send.mock.calls[1][3]?.send.type).toBe('lock');
      // A request the payee can read on v3 stays on the wallet's keyset.
      const open = new PaymentRequest({ amount: 100, unit: 'sat', keysetVersionByte: 2 });
      await ops.sendToRequest(open, proofs).run();
      expect(wallet.send.mock.calls[2][2]?.keysetId).toBeUndefined();
      delete (wallet as any).keyChain;
      wallet.keysetId = '00ad268c4d1f5826';
    });

    it('follows the option for its keyset when the other is one it cannot read', async () => {
      const mixed = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        nut10: { kind: 'FROST', data: 'xyz' },
        nutroot: {
          receiverKey: '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        },
      });
      // A pre-v3 keyset follows nut10, which it cannot build.
      expect(() => ops.sendToRequest(mixed, proofs)).toThrow(/nut10 lock kind 'FROST'/);
      // A v3 keyset follows nutroot and does not read nut10.
      wallet.keysetId = `02${'ab'.repeat(32)}`;
      await ops.sendToRequest(mixed, proofs).run();
      expect(wallet.send.mock.calls[0][3]?.send.type).toBe('lock');
      // An unlocked request sends unlocked from a v3 keyset too.
      await ops
        .sendToRequest(
          new PaymentRequest({ amount: 100, unit: 'sat', keysetVersionByte: 2 }),
          proofs,
        )
        .run();
      expect(wallet.send.mock.calls[1][3]?.send?.type).not.toBe('lock');
      wallet.keysetId = '00ad268c4d1f5826';
    });

    it('honours a nutroot option, and follows the wallet keyset when both are published', async () => {
      const carolPub = '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
      const leafAfter =
        '00020200010104002102e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd1306000468a3be80';
      const nutrootPr = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        nutroot: { receiverKey: carolPub, leaves: [leafAfter] },
      });
      // A nutroot-only request asks for v3 outputs only: a pre-v3 payer cannot pay it (NUT-18).
      expect(() => ops.sendToRequest(nutrootPr, proofs)).toThrow(/v3/);

      wallet.keysetId = `02${'ab'.repeat(32)}`;
      expect(() => ops.sendToRequest(nutrootPr, proofs).keyset('00ad268c4d1f5826')).toThrow(
        /family/,
      );
      await ops.sendToRequest(nutrootPr, proofs).run();
      const outputConfig = wallet.send.mock.calls[0][3];
      expect(outputConfig?.send.type).toBe('lock');
      expect(outputConfig?.send).toMatchObject({
        options: { mainKeys: [carolPub], leaves: [{ type: 'after', n: 1 }] },
      });
      wallet.keysetId = '00ad268c4d1f5826';

      // Both encodings of one condition: the payer follows the one its keyset takes.
      const both = new PaymentRequest({
        amount: 100,
        unit: 'sat',
        nut10: { kind: 'P2PK', data: '02'.padEnd(66, 'a') },
        nutroot: { receiverKey: carolPub },
      });
      await ops.sendToRequest(both, proofs).run();
      expect(wallet.send.mock.calls[1][3]?.send).toMatchObject({
        type: 'lock',
        options: { mainKeys: ['02'.padEnd(66, 'a')] },
      });
      wallet.keysetId = `02${'ab'.repeat(32)}`;
      await ops.sendToRequest(both, proofs).run();
      expect(wallet.send.mock.calls[2][3]?.send).toMatchObject({
        type: 'lock',
        options: { mainKeys: [carolPub] },
      });
    });
  });

  // --------------------------- SendBuilder -----------------------------------

  describe('SendBuilder', () => {
    it('calls wallet.send with defaults when no OutputType was set', async () => {
      await ops.send(5, proofs).includeFees(true).keyset('kid').run();

      expect(wallet.send).toHaveBeenCalledTimes(1);
      const [amount, sentProofs, config, maybeOutputConfig] = wallet.send.mock.calls[0];

      expect(Amount.from(amount).equals(5)).toBeTruthy();
      expect(sentProofs).toBe(proofs);
      expect(config).toEqual({ includeFees: true, keysetId: 'kid' });
      expect(maybeOutputConfig).toEqual({
        send: { type: 'random' },
      });
    });

    it('accepts AmountLike for send amount', async () => {
      await ops.send(Amount.from(5), proofs).run();
      expect(wallet.send).toHaveBeenCalledTimes(1);
      expect(Amount.from(wallet.send.mock.calls[0][0]).equals(5)).toBeTruthy();
    });

    it('calls wallet.prepareSwapToSend with defaults when no OutputType was set', async () => {
      await ops.send(5, proofs).includeFees(true).keyset('kid').prepare();

      expect(wallet.prepareSwapToSend).toHaveBeenCalledTimes(1);
      const [amount, sentProofs, config, maybeOutputConfig] =
        wallet.prepareSwapToSend.mock.calls[0];

      expect(Amount.from(amount).equals(5)).toBeTruthy();
      expect(sentProofs).toBe(proofs);
      expect(config).toEqual({ includeFees: true, keysetId: 'kid' });
      expect(maybeOutputConfig).toEqual({
        send: { type: 'random' },
      });
    });

    it('builds OutputConfig with send only and omits keep when keep not set', async () => {
      await ops.send(5, proofs).asDeterministic(0, [5]).run();

      const [, , config, outputConfig] = wallet.send.mock.calls[0];
      expect(config).toEqual({});
      expect(outputConfig).toEqual({
        send: { type: 'deterministic', counter: 0, denominations: [5] },
      });
    });

    it('includes keep when keep OutputType is provided', async () => {
      await ops
        .send(5, proofs)
        .asRandom([5])
        .keepAsDeterministic(0, [])
        .includeFees(true)
        .privkey('12345')
        .onCountersReserved(() => {})
        .proofsWeHave(proofs)
        .run();

      const [, , config, outputConfig] = wallet.send.mock.calls[0];
      expect(outputConfig).toEqual({
        send: { type: 'random', denominations: [5] },
        keep: { type: 'deterministic', counter: 0, denominations: [] },
      });

      expect(config).toBeDefined();
      const cfg = config!;
      expect(typeof cfg.onCountersReserved).toBe('function');
      expect(cfg).toMatchObject({ includeFees: true });
      expect(cfg.proofsWeHave).toBe(proofs);
    });

    it('offlineExactOnly calls sendOffline with exactMatch true and requireDleq false by default', async () => {
      await ops.send(5, proofs).offlineExactOnly().includeFees(true).privkey('12345').run();

      expect(wallet.sendOffline).toHaveBeenCalledTimes(1);
      const [amount, sentProofs, config] = wallet.sendOffline.mock.calls[0];

      expect(Amount.from(amount).equals(5)).toBeTruthy();
      expect(sentProofs).toStrictEqual(proofs);
      expect(config).toEqual({ includeFees: true, exactMatch: true, requireDleq: false });
      expect(wallet.send).not.toHaveBeenCalled();
    });

    it('offlineCloseMatch calls sendOffline with exactMatch false and requireDleq true when set', async () => {
      await ops.send(5, proofs).offlineCloseMatch(true).privkey('12345').run();

      const [, , config] = wallet.sendOffline.mock.calls[0];
      expect(config).toEqual({ includeFees: undefined, exactMatch: false, requireDleq: true });
    });

    it('throws if offline mode is combined with any OutputType', async () => {
      await expect(ops.send(5, proofs).asRandom().offlineExactOnly().run()).rejects.toThrow(
        /Offline selection cannot be combined/i,
      );

      await expect(ops.send(5, proofs).keepAsRandom().offlineCloseMatch().run()).rejects.toThrow(
        /Offline selection cannot be combined/i,
      );
    });

    it('refuses to prepare an online swap in an offline mode', async () => {
      await expect(ops.send(5, proofs).offlineExactOnly().prepare()).rejects.toThrow(/offline/i);
      await expect(ops.send(5, proofs).offlineCloseMatch().prepare()).rejects.toThrow(/offline/i);
      expect(wallet.prepareSwapToSend).not.toHaveBeenCalled();
      expect(wallet.sendOffline).not.toHaveBeenCalled();
    });

    it('asLocked and keepAsLocked accept a LockBuilder directly', async () => {
      const builder = new LockBuilder().addMainPubkey(
        '02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2',
      );
      await ops.send(7, proofs).asLocked(builder, [7]).keepAsLocked(builder, []).run();
      const [, , , outputConfig] = wallet.send.mock.calls[0];
      expect(outputConfig).toEqual({
        send: { type: 'lock', options: builder.toOptions(), denominations: [7] },
        keep: { type: 'lock', options: builder.toOptions(), denominations: [] },
      });
    });

    it('supports send and keep lock OutputTypes', async () => {
      await ops
        .send(7, proofs)
        .asLocked({ mainKeys: ['pub'], locktime: 123 }, [7])
        .keepAsLocked({ mainKeys: ['a', 'b'], requiredMainSignatures: 2 }, [])
        .run();

      const [, , , outputConfig] = wallet.send.mock.calls[0];
      expect(outputConfig).toEqual({
        send: {
          type: 'lock',
          options: { mainKeys: ['pub'], locktime: 123 },
          denominations: [7],
        },
        keep: {
          type: 'lock',
          options: { mainKeys: ['a', 'b'], requiredMainSignatures: 2 },
          denominations: [],
        },
      });
    });

    it('accepts AmountLike denominations in builder output config', async () => {
      await ops.send(7, proofs).asRandom(['2', 3n, 2]).run();
      const [, , , outputConfig] = wallet.send.mock.calls[0];
      expect(outputConfig).toEqual({
        send: { type: 'random', denominations: ['2', 3n, 2] },
      });
    });

    it('supports prepareSwapToSend', async () => {
      await ops
        .send(7, proofs)
        .asLocked({ mainKeys: ['pub'], locktime: 123 }, [7])
        .keepAsLocked({ mainKeys: ['a', 'b'], requiredMainSignatures: 2 }, [])
        .prepare();

      const [, , , outputConfig] = wallet.prepareSwapToSend.mock.calls[0];
      expect(outputConfig).toEqual({
        send: {
          type: 'lock',
          options: { mainKeys: ['pub'], locktime: 123 },
          denominations: [7],
        },
        keep: {
          type: 'lock',
          options: { mainKeys: ['a', 'b'], requiredMainSignatures: 2 },
          denominations: [],
        },
      });
    });

    it('supports sendFactory and keepFactory OutputTypes', async () => {
      const factory = vi.fn();
      await ops.send(9, proofs).asFactory(factory, [9]).keepAsFactory(factory, []).run();

      const [, , , outputConfig] = wallet.send.mock.calls[0];
      expect(outputConfig).toEqual({
        send: { type: 'factory', factory, denominations: [9] },
        keep: { type: 'factory', factory, denominations: [] },
      });
    });

    it('supports sendCustom and keepCustom OutputTypes', async () => {
      const mockData = [{ blindedMessage: { amount: Amount.from(4) } }] as unknown as OutputData[];
      const mockKeep = [{ blindedMessage: { amount: Amount.one() } }] as unknown as OutputData[];

      await ops.send(4, proofs).asCustom(mockData).keepAsCustom(mockKeep).run();

      const [, , , outputConfig] = wallet.send.mock.calls[0];
      expect(outputConfig).toEqual({
        send: { type: 'custom', data: mockData },
        keep: { type: 'custom', data: mockKeep },
      });
    });

    it('when only keep is set, send defaults via wallet.defaultOutputType()', async () => {
      const defaultSpy = vi.spyOn(wallet, 'defaultOutputType');
      await ops.send(5, proofs).keepAsDeterministic(0, []).run();

      expect(defaultSpy).toHaveBeenCalled(); // send side filled by policy
      const [, , , outputConfig] = wallet.send.mock.calls[0];
      expect(outputConfig!.keep).toEqual({ type: 'deterministic', counter: 0, denominations: [] });
      expect(outputConfig!.send).toEqual({ type: 'random' });
    });

    it('offlineExactOnly respects requireDleq=true', async () => {
      await ops.send(5, proofs).offlineExactOnly({ requireDleq: true }).run();

      const [, , cfg] = wallet.sendOffline.mock.calls[0];
      expect(cfg).toEqual({ includeFees: undefined, exactMatch: true, requireDleq: true });
    });

    it('includeFees() with no arg sets includeFees: true', async () => {
      await ops.send(5, proofs).includeFees().run();
      const [, , cfg] = wallet.send.mock.calls[0];
      expect(cfg).toEqual({ includeFees: true });
    });

    it('offlineCloseMatch honours includeFees: true', async () => {
      await ops.send(5, proofs).includeFees(true).offlineCloseMatch().run();

      const [, , cfg] = wallet.sendOffline.mock.calls[0];
      expect(cfg).toEqual({ includeFees: true, exactMatch: false, requireDleq: false });
    });

    it('keepAsRandom sets a random keep OutputType', async () => {
      await ops.send(5, proofs).keepAsRandom([5]).run();

      const [, , , outputConfig] = wallet.send.mock.calls[0];
      expect(outputConfig!.keep).toEqual({ type: 'random', denominations: [5] });
    });

    it('offlineExactOnly signs the proofs when a privkey is set', async () => {
      await ops.send(5, proofs).offlineExactOnly().privkey('sk').run();

      expect(wallet.signP2PKProofs).toHaveBeenCalledTimes(1);
      expect(wallet.signP2PKProofs).toHaveBeenCalledWith(proofs, 'sk');
    });

    it('passes the preimage in the config', async () => {
      await ops.send(5, proofs).preimage('aa'.repeat(32)).run();
      const [, , config] = wallet.send.mock.calls[0];
      expect(config).toEqual({ preimage: 'aa'.repeat(32) });
    });

    it('offlineExactOnly stamps HTLC proofs with the preimage before signing', async () => {
      const { hash, preimage } = createHTLCHash();
      const locked: Proof[] = [{ ...proofs[0], secret: createHTLCsecret(hash) }, proofs[1]];
      await ops.send(5, locked).offlineExactOnly().preimage(preimage).privkey('sk').run();

      const [stamped] = wallet.signP2PKProofs.mock.calls[0];
      expect(stamped[0].witness).toEqual({ preimage });
      expect(stamped[1]).toBe(proofs[1]);
    });

    it('offlineCloseMatch stamps HTLC proofs with the preimage', async () => {
      const { hash, preimage } = createHTLCHash();
      const locked: Proof[] = [{ ...proofs[0], secret: createHTLCsecret(hash) }];
      await ops.send(5, locked).offlineCloseMatch().preimage(preimage).run();

      const [, sent] = wallet.sendOffline.mock.calls[0];
      expect(sent[0].witness).toEqual({ preimage });
      expect(wallet.signP2PKProofs).not.toHaveBeenCalled();
    });

    it('offlineExactOnly does not sign when no privkey is set', async () => {
      await ops.send(5, proofs).offlineExactOnly().run();

      expect(wallet.signP2PKProofs).not.toHaveBeenCalled();
    });

    it('offlineCloseMatch signs the proofs when a privkey is set', async () => {
      await ops.send(5, proofs).offlineCloseMatch().privkey('sk').run();

      expect(wallet.signP2PKProofs).toHaveBeenCalledTimes(1);
      expect(wallet.signP2PKProofs).toHaveBeenCalledWith(proofs, 'sk');
    });

    it('offlineCloseMatch does not sign when no privkey is set', async () => {
      await ops.send(5, proofs).offlineCloseMatch().run();

      expect(wallet.signP2PKProofs).not.toHaveBeenCalled();
    });
  });

  // --------------------------- ReceiveBuilder --------------------------------

  describe('ReceiveBuilder', () => {
    it('passes the preimage in the config', async () => {
      await ops.receive(token).preimage('cc'.repeat(32)).run();
      const [, config] = wallet.receive.mock.calls[0];
      expect(config).toMatchObject({ preimage: 'cc'.repeat(32) });
    });

    it('calls wallet.receive with config only when no OutputType was set', async () => {
      await ops.receive(token).requireDleq(true).keyset('kid').run();

      expect(wallet.receive).toHaveBeenCalledTimes(1);
      const [tok, config, maybeOT] = wallet.receive.mock.calls[0];
      expect(tok).toBe(token);
      expect(config).toEqual({ requireDleq: true, keysetId: 'kid' });
      expect(maybeOT).toBeUndefined();
    });

    it('calls wallet.prepareSwapToReceive with config only when no OutputType was set', async () => {
      await ops.receive(token).requireDleq(true).keyset('kid').prepare();

      expect(wallet.prepareSwapToReceive).toHaveBeenCalledTimes(1);
      const [tok, config, maybeOT] = wallet.prepareSwapToReceive.mock.calls[0];
      expect(tok).toBe(token);
      expect(config).toEqual({ requireDleq: true, keysetId: 'kid' });
      expect(maybeOT).toBeUndefined();
    });

    it('calls wallet.receive with custom OutputType and config', async () => {
      const cb = vi.fn();
      await ops
        .receive(token)
        .asDeterministic(0, [5])
        .privkey(['k1', 'k2'])
        .onCountersReserved(cb)
        .run();

      expect(wallet.receive).toHaveBeenCalledTimes(1);
      const [tok, config, outputType] = wallet.receive.mock.calls[0];

      expect(tok).toBe(token);
      expect(outputType).toEqual({ type: 'deterministic', counter: 0, denominations: [5] });

      expect(config).toBeDefined();
      const cfg = config!;
      expect(cfg).toMatchObject({ privkey: ['k1', 'k2'] });
      expect(typeof cfg.onCountersReserved).toBe('function');
    });

    it('supports factory() OutputType for receive', async () => {
      const factory = vi.fn();
      await ops.receive(token).asFactory(factory, [3, 2]).run();

      const [, , outputType] = wallet.receive.mock.calls[0];
      expect(outputType).toEqual({ type: 'factory', factory, denominations: [3, 2] });
    });

    it('supports custom() OutputType for receive', async () => {
      const data = [{ blindedMessage: { amount: Amount.from(5) } }] as unknown as OutputData[];
      await ops.receive(token).asCustom(data).run();

      const [, , outputType] = wallet.receive.mock.calls[0];
      expect(outputType).toEqual({ type: 'custom', data });
    });

    it('privkey accepts string as well as string[]', async () => {
      await ops.receive(token).asDeterministic(0).privkey('single-key').run();

      const [, config] = wallet.receive.mock.calls[0];
      expect(config).toMatchObject({ privkey: 'single-key' });
    });

    it('random() OutputType for receive with denominations', async () => {
      await ops.receive(token).asRandom([1, 2, 3]).run();

      const [, , outputType] = wallet.receive.mock.calls[0];
      expect(outputType).toEqual({ type: 'random', denominations: [1, 2, 3] });
    });

    it('asLocked accepts a LockBuilder for receive', async () => {
      const builder = new LockBuilder().addMainPubkey(
        '02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2',
      );
      await ops.receive(token).asLocked(builder, [7]).run();
      const [, , outputType] = wallet.receive.mock.calls[0];
      expect(outputType).toEqual({
        type: 'lock',
        options: builder.toOptions(),
        denominations: [7],
      });
    });

    it('lock OutputType for receive', async () => {
      await ops
        .receive(token)
        .asLocked({ mainKeys: ['PUB'], locktime: 42 }, [7])
        .run();

      const [, , outputType] = wallet.receive.mock.calls[0];
      expect(outputType).toEqual({
        type: 'lock',
        options: { mainKeys: ['PUB'], locktime: 42 },
        denominations: [7],
      });
    });

    it('proofsWeHave() is forwarded in receive config', async () => {
      const some = [{ amount: 1 } as unknown as Proof, { amount: 2 } as unknown as Proof];
      await ops.receive(token).asDeterministic(0).proofsWeHave(some).run();

      const [, config] = wallet.receive.mock.calls[0];
      expect(config).toMatchObject({ proofsWeHave: some });
    });

    it('requireDleq() with no arg sets requireDleq: true', async () => {
      await ops.receive(token).requireDleq().run();

      const [, cfg] = wallet.receive.mock.calls[0];
      expect(cfg).toMatchObject({ requireDleq: true });
    });
  });

  // --------------------------- MintBuilder -----------------------------------

  describe('MintBuilder', () => {
    it('calls wallet.prepareMint with config only when no OutputType was set', async () => {
      await ops.mintBolt11(10, quote).keyset('kid').prepare();

      expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
      const [method, amount, q, config, maybeOT] = wallet.prepareMint.mock.calls[0];

      expect(method).toBe('bolt11');
      expect(Amount.from(amount).equals(10)).toBeTruthy();
      // MintBuilder resolves string quote IDs via checkMintQuoteBolt11 before calling prepareMint
      expect(q.quote).toBe(quote);
      expect(config).toEqual({ keysetId: 'kid' });
      expect(maybeOT).toBeUndefined();
    });

    it('signal() reaches the quote lookup for a quote id', async () => {
      const { signal } = new AbortController();
      await ops.mintBolt11(10, quote).signal(signal).prepare();
      expect(wallet.checkMintQuoteBolt11).toHaveBeenCalledWith(quote, { signal });
    });

    it('accepts AmountLike for mint amount', async () => {
      await ops.mintBolt11('10', quote).prepare();
      expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
      expect(Amount.from(wallet.prepareMint.mock.calls[0][1]).equals(10)).toBeTruthy();
    });

    it('asLocked accepts a LockBuilder for mint', async () => {
      const builder = new LockBuilder().addMainPubkey(
        '02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2',
      );
      await ops.mintBolt11(10, quote).asLocked(builder, [10]).prepare();
      const [, , , , outputType] = wallet.prepareMint.mock.calls[0];
      expect(outputType).toEqual({
        type: 'lock',
        options: builder.toOptions(),
        denominations: [10],
      });
    });

    it('calls wallet.prepareMint with custom OutputType and config', async () => {
      await ops
        .mintBolt11(10, quote)
        .asLocked({ mainKeys: ['P'] }, [10])
        .privkey('sk')
        .onCountersReserved(() => {})
        .prepare();

      expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
      const [method, amount, q, config, outputType] = wallet.prepareMint.mock.calls[0];

      expect(method).toBe('bolt11');
      expect(Amount.from(amount).equals(10)).toBeTruthy();
      // MintBuilder resolves string quote IDs via checkMintQuoteBolt11 before calling prepareMint
      expect(q.quote).toBe(quote);
      expect(outputType).toEqual({
        type: 'lock',
        options: { mainKeys: ['P'] },
        denominations: [10],
      });

      expect(config).toBeDefined();
      const cfg = config!;
      expect(cfg).toMatchObject({ privkey: 'sk' });
      expect(typeof cfg.onCountersReserved).toBe('function');
    });

    it('supports factory() OutputType for mint', async () => {
      const factory = vi.fn();
      await ops.mintBolt11(8, quote).asFactory(factory, [8]).prepare();

      const [, , , , ot] = wallet.prepareMint.mock.calls[0];
      expect(ot).toEqual({ type: 'factory', factory, denominations: [8] });
    });

    it('supports custom() OutputType for mint', async () => {
      const data = [{ blindedMessage: { amount: Amount.from(8) } }] as unknown as OutputData[];
      await ops.mintBolt11(8, quote).asCustom(data).prepare();

      const [, , , , ot] = wallet.prepareMint.mock.calls[0];
      expect(ot).toEqual({ type: 'custom', data });
    });

    it('random() OutputType for mint with denominations', async () => {
      await ops.mintBolt11(12, quote).asRandom([12]).prepare();

      const [, , , , outputType] = wallet.prepareMint.mock.calls[0];
      expect(outputType).toEqual({ type: 'random', denominations: [12] });
    });

    it('proofsWeHave() is forwarded in mint config', async () => {
      const some = [{ amount: 3 } as unknown as Proof];
      await ops.mintBolt11(3, quote).asDeterministic(0).proofsWeHave(some).prepare();

      const [, , , cfg] = wallet.prepareMint.mock.calls[0];
      expect(cfg).toMatchObject({ proofsWeHave: some });
    });

    it('run uses wallet.prepareMint and wallet.completeMint', async () => {
      const preview: MintPreview = {
        method: 'bolt11',
        outputData: [],
        quote: {
          quote,
          method: 'bolt11',
          request: '',
          unit: '',
          expiry: null,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          updated_at: null,
        },
      };
      wallet.prepareMint.mockResolvedValueOnce(preview);

      await ops.mintBolt11(10, quote).keyset('kid').run();

      expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
      expect(wallet.completeMint).toHaveBeenCalledTimes(1);
      expect(wallet.completeMint).toHaveBeenCalledWith(preview);
    });

    // eslint-disable-next-line vitest/expect-expect -- compile-time check: @ts-expect-error is the assertion
    it('bolt12 requires privkey at compile time', () => {
      if (false as boolean) {
        // This is a compiler check - if you remove the exclude line below the
        // compiler should complain 'MintBuilder<"bolt12", false>' is not assignable
        // @ts-expect-error run should not be callable before privkey
        void ops.mintBolt12(7, mint12).run();
        // @ts-expect-error prepare should not be callable before privkey
        void ops.mintBolt12(7, mint12).prepare();
      }

      void ops.mintBolt12(7, mint12).privkey('k').run();
      void ops.mintBolt12(7, mint12).privkey('k').prepare();
    });

    it('bolt12 prepares with a sign callback and no privkey', async () => {
      const sign = async () => 'sig';
      await ops.mintBolt12(7, mint12).sign(sign).prepare();
      expect(wallet.prepareMint).toHaveBeenCalledWith(
        'bolt12',
        expect.anything(),
        mint12,
        expect.objectContaining({ sign }),
        undefined,
      );
    });

    it('bolt12 throws at runtime without privkey for JS consumers', async () => {
      const builder: any = ops.mintBolt12(7, mint12);
      await expect(builder.run()).rejects.toThrow(/privkey or sign is required/i);
      await expect(builder.prepare()).rejects.toThrow(/privkey or sign is required/i);
      expect(wallet.prepareMint).not.toHaveBeenCalled();
    });

    it('bolt12 prepare forwards config and outputType', async () => {
      const cb = vi.fn();
      await ops
        .mintBolt12(7, mint12)
        .asDeterministic(0, [7])
        .keyset('kid')
        .onCountersReserved(cb)
        .privkey('sk')
        .prepare();

      expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
      const [method, amount, q, cfg, ot] = wallet.prepareMint.mock.calls[0];

      expect(method).toBe('bolt12');
      expect(Amount.from(amount).equals(7)).toBeTruthy();
      expect(q).toBe(mint12);
      expect(cfg).toMatchObject({ keysetId: 'kid', privkey: 'sk' });
      expect(typeof cfg!.onCountersReserved).toBe('function');
      expect(ot).toEqual({ type: 'deterministic', counter: 0, denominations: [7] });
    });

    it('bolt12 run uses wallet.prepareMint and wallet.completeMint', async () => {
      const preview: MintPreview = {
        method: 'bolt12',
        outputData: [],
        quote: {
          quote: mint12.quote,
          method: 'bolt12',
          request: '',
          unit: '',
          expiry: null,
          amount_paid: Amount.from(0),
          amount_issued: Amount.from(0),
          updated_at: null,
        },
      };
      wallet.prepareMint.mockResolvedValueOnce(preview);

      await ops.mintBolt12(7, mint12).privkey('sk').run();

      expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
      expect(wallet.completeMint).toHaveBeenCalledTimes(1);
      expect(wallet.completeMint).toHaveBeenCalledWith(preview);
    });

    it('bolt12 supports factory OutputType', async () => {
      const factory = vi.fn();
      await ops.mintBolt12(7, mint12).asFactory(factory, [7]).privkey('sk').prepare();

      const [, , , , ot] = wallet.prepareMint.mock.calls[0];
      expect(ot).toEqual({ type: 'factory', factory, denominations: [7] });
    });

    it('bolt12 supports custom OutputType', async () => {
      const data = [{ blindedMessage: { amount: Amount.from(7) } }] as unknown as OutputData[];
      await ops.mintBolt12(7, mint12).asCustom(data).privkey('sk').prepare();

      const [, , , , ot] = wallet.prepareMint.mock.calls[0];
      expect(ot).toEqual({ type: 'custom', data });
    });

    it('bolt12 supports random OutputType with denominations', async () => {
      await ops.mintBolt12(7, mint12).asRandom([7]).privkey('sk').prepare();

      const [, , , , ot] = wallet.prepareMint.mock.calls[0];
      expect(ot).toEqual({ type: 'random', denominations: [7] });
    });

    it('bolt12 forwards proofsWeHave in config', async () => {
      const some = [{ amount: 3 } as unknown as Proof];
      await ops.mintBolt12(7, mint12).asDeterministic(0).proofsWeHave(some).privkey('sk').prepare();

      const [, , , cfg] = wallet.prepareMint.mock.calls[0];
      expect(cfg).toMatchObject({ proofsWeHave: some });
    });

    it('bolt12 takes the last privkey if called twice', async () => {
      await ops.mintBolt12(7, mint12).privkey('old').privkey('new').prepare();

      const [, , , cfg] = wallet.prepareMint.mock.calls[0];
      expect(cfg).toMatchObject({ privkey: 'new' });
    });

    // eslint-disable-next-line vitest/expect-expect -- compile-time check: @ts-expect-error is the assertion
    it('onchain requires privkey at compile time', () => {
      if (false as boolean) {
        // @ts-expect-error run should not be callable before privkey
        void ops.mintOnchain(8, mintOnchain).run();
        // @ts-expect-error prepare should not be callable before privkey
        void ops.mintOnchain(8, mintOnchain).prepare();
      }

      void ops.mintOnchain(8, mintOnchain).privkey('k').run();
      void ops.mintOnchain(8, mintOnchain).privkey('k').prepare();
    });

    it('onchain throws at runtime without privkey for JS consumers', async () => {
      const builder = ops.mintOnchain(8, mintOnchain) as unknown as {
        prepare(): Promise<unknown>;
        run(): Promise<unknown>;
      };

      await expect(builder.run()).rejects.toThrow(/privkey or sign is required/i);
      await expect(builder.prepare()).rejects.toThrow(/privkey or sign is required/i);
      expect(wallet.prepareMint).not.toHaveBeenCalled();
    });

    it('onchain prepare forwards config and outputType', async () => {
      const cb = vi.fn();
      await ops
        .mintOnchain(8, mintOnchain)
        .asDeterministic(0, [8])
        .keyset('kid')
        .onCountersReserved(cb)
        .privkey('sk')
        .prepare();

      expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
      const [method, amount, q, cfg, ot] = wallet.prepareMint.mock.calls[0];

      expect(method).toBe('onchain');
      expect(Amount.from(amount).equals(8)).toBeTruthy();
      expect(q).toBe(mintOnchain);
      expect(cfg).toMatchObject({ keysetId: 'kid', privkey: 'sk' });
      expect(typeof cfg!.onCountersReserved).toBe('function');
      expect(ot).toEqual({ type: 'deterministic', counter: 0, denominations: [8] });
    });

    it('onchain run uses wallet.prepareMint and wallet.completeMint', async () => {
      const preview: MintPreview = {
        method: 'onchain',
        outputData: [],
        quote: mintOnchain,
      };
      wallet.prepareMint.mockResolvedValueOnce(preview);

      await ops.mintOnchain(8, mintOnchain).privkey('sk').run();

      expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
      expect(wallet.completeMint).toHaveBeenCalledTimes(1);
      expect(wallet.completeMint).toHaveBeenCalledWith(preview);
    });

    it('bolt12 without privkey throws the BOLT12-specific message (not another branch)', async () => {
      // Pins prepare()'s method dispatch: only the bolt12 branch names "BOLT12", so
      // any mutant that routes a bolt12 quote through bolt11/onchain surfaces here.
      const builder = ops.mintBolt12(7, mint12) as unknown as { prepare(): Promise<unknown> };
      await expect(builder.prepare()).rejects.toThrow(
        /privkey or sign is required for BOLT12 mint quotes/i,
      );
    });

    it('onchain without privkey throws the onchain-specific message (not another branch)', async () => {
      const builder = ops.mintOnchain(8, mintOnchain) as unknown as { prepare(): Promise<unknown> };
      await expect(builder.prepare()).rejects.toThrow(
        /privkey or sign is required for onchain mint quotes/i,
      );
    });

    it('delegates locked bolt11 quote key recovery to Wallet', async () => {
      const lockedQuote = { ...mint12, request: 'lnbc1...', pubkey: '02abcd' } as any;
      await (ops.mintBolt11 as any)(10, lockedQuote).prepare();
      expect(wallet.prepareMint).toHaveBeenCalledWith(
        'bolt11',
        expect.anything(),
        lockedQuote,
        {},
        undefined,
      );
    });
  });

  // --------------------------- MeltBuilder -----------------------------------

  describe('MeltBuilder', () => {
    it('supports wallet.prepareMelt', async () => {
      const cb = vi.fn();
      await ops
        .meltBolt11(melt11, proofs)
        .privkey('12345')
        .keyset('kid')
        .onCountersReserved(cb)
        .prepare();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      const [method, q, ps, cfg, maybeOT] = wallet.prepareMelt.mock.calls[0];

      expect(method).toBe('bolt11');
      expect(q).toBe(melt11);
      expect(ps).toBe(proofs);

      expect(cfg).toBeDefined();
      expect(cfg).toMatchObject({ keysetId: 'kid' });
      expect(typeof (cfg as MeltProofsConfig).onCountersReserved).toBe('function');

      expect(maybeOT).toBeUndefined();
    });
    it('bolt11: calls wallet.prepareMelt and completeMelt with config only when no OutputType was set', async () => {
      const cb = vi.fn();
      await ops
        .meltBolt11(melt11, proofs)
        .privkey('12345')
        .keyset('kid')
        .onCountersReserved(cb)
        .run();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      expect(wallet.completeMelt).toHaveBeenCalledTimes(1);

      const [method, q, ps, cfg, maybeOT] = wallet.prepareMelt.mock.calls[0];

      expect(method).toBe('bolt11');
      expect(q).toBe(melt11);
      expect(ps).toBe(proofs);

      expect(cfg).toBeDefined();
      expect(cfg).toMatchObject({ keysetId: 'kid' });
      expect(typeof (cfg as MeltProofsConfig).onCountersReserved).toBe('function');

      expect(maybeOT).toBeUndefined();
    });

    it('scriptPath plans reach the wallet from all three builders', async () => {
      const plans = [{ secret: `02${'ab'.repeat(32)}`, leafIndex: 0 }];
      await ops.send(5, proofs).scriptPath(plans).run();
      expect(wallet.send.mock.calls[0][2]).toMatchObject({ scriptPath: plans });
      await ops.receive(token).scriptPath(plans).run();
      expect(wallet.receive.mock.calls[0][1]).toMatchObject({ scriptPath: plans });
      await ops.meltBolt11(melt11, proofs).scriptPath(plans).run();
      expect(wallet.prepareMelt.mock.calls[0][3]).toMatchObject({ scriptPath: plans });
      // completeMelt must see the plans too, or the witness step cannot use them.
      expect(wallet.completeMelt.mock.calls[0][1]).toEqual({ scriptPath: plans });
    });

    it('bolt11: supports OutputType (random) and passes it to prepareMelt', async () => {
      await ops.meltBolt11(melt11, proofs).asRandom([1, 1, 1]).run();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      expect(wallet.completeMelt).toHaveBeenCalledTimes(1);

      const [, , , , ot] = wallet.prepareMelt.mock.calls[0];
      expect(ot).toEqual({ type: 'random', denominations: [1, 1, 1] });
    });

    it('bolt11: supports custom OutputType', async () => {
      const data = [{ blindedMessage: { amount: Amount.zero() } }] as unknown as OutputData[];
      await ops.meltBolt11(melt11, proofs).asCustom(data).run();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      expect(wallet.completeMelt).toHaveBeenCalledTimes(1);

      const [, , , , ot] = wallet.prepareMelt.mock.calls[0];
      expect(ot).toEqual({ type: 'custom', data });
    });

    it('bolt12: calls wallet.prepareMelt and completeMelt with config only when no OutputType was set', async () => {
      await ops.meltBolt12(melt12, proofs).keyset('kid').run();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      expect(wallet.completeMelt).toHaveBeenCalledTimes(1);

      const [method, q, ps, cfg, maybeOT] = wallet.prepareMelt.mock.calls[0];

      expect(method).toBe('bolt12');
      expect(q).toBe(melt12);
      expect(ps).toBe(proofs);
      expect(cfg).toEqual({ keysetId: 'kid' });
      expect(maybeOT).toBeUndefined();
    });

    it('bolt12: supports deterministic OutputType', async () => {
      await ops.meltBolt12(melt12, proofs).asDeterministic(0, []).run();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      expect(wallet.completeMelt).toHaveBeenCalledTimes(1);

      const [, , , , ot] = wallet.prepareMelt.mock.calls[0];
      expect(ot).toEqual({ type: 'deterministic', counter: 0, denominations: [] });
    });

    it('asLocked accepts a LockBuilder for melt', async () => {
      const builder = new LockBuilder().addMainPubkey(
        '02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2',
      );
      await ops.meltBolt11(melt11, proofs).asLocked(builder, []).run();
      const [, , , , ot] = wallet.prepareMelt.mock.calls[0];
      expect(ot).toEqual({
        type: 'lock',
        options: builder.toOptions(),
        denominations: [],
      });
    });

    it('bolt11: supports lock OutputType', async () => {
      await ops
        .meltBolt11(melt11, proofs)
        .asLocked({ mainKeys: ['X'], locktime: 99 }, [])
        .run();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      expect(wallet.completeMelt).toHaveBeenCalledTimes(1);

      const [, , , , ot] = wallet.prepareMelt.mock.calls[0];
      expect(ot).toEqual({
        type: 'lock',
        options: { mainKeys: ['X'], locktime: 99 },
        denominations: [],
      });
    });

    it('bolt12: supports factory() OutputType', async () => {
      const factory = vi.fn();
      await ops.meltBolt12(melt12, proofs).asFactory(factory, []).run();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      expect(wallet.completeMelt).toHaveBeenCalledTimes(1);

      const [, , , , ot] = wallet.prepareMelt.mock.calls[0];
      expect(ot).toEqual({
        type: 'factory',
        factory,
        denominations: [],
      });
    });

    it('bolt12: forwards onCountersReserved callback', async () => {
      const cb = vi.fn();
      await ops.meltBolt12(melt12, proofs).onCountersReserved(cb).run();

      expect(wallet.prepareMelt).toHaveBeenCalledTimes(1);
      expect(wallet.completeMelt).toHaveBeenCalledTimes(1);

      const [, , , cfg] = wallet.prepareMelt.mock.calls[0];
      expect(cfg).toBeDefined();
      expect(typeof (cfg as MeltProofsConfig).onCountersReserved).toBe('function');
    });
  });

  // --------------------------- MeltOnchainBuilder ----------------------------

  describe('MeltOnchainBuilder', () => {
    it('auto-selects the only fee option when no feeIndex is set', async () => {
      await ops.meltOnchain(meltOnchainSingle, proofs).privkey('sk').run();

      expect(wallet.meltProofsOnchain).toHaveBeenCalledTimes(1);
      const [q, ps, idx, cfg] = wallet.meltProofsOnchain.mock.calls[0];
      expect(q).toBe(meltOnchainSingle);
      expect(ps).toBe(proofs);
      expect(idx).toBe(0); // single option fee_index
      expect(cfg).toMatchObject({ privkey: 'sk' });
    });

    it('uses the explicitly selected feeIndex when multiple options exist', async () => {
      await ops.meltOnchain(meltOnchainMulti, proofs).keyset('kid').privkey('sk').feeIndex(0).run();

      expect(wallet.meltProofsOnchain).toHaveBeenCalledTimes(1);
      const [q, ps, idx, cfg] = wallet.meltProofsOnchain.mock.calls[0];
      expect(q).toBe(meltOnchainMulti);
      expect(ps).toBe(proofs);
      expect(idx).toBe(0);
      expect(cfg).toMatchObject({ keysetId: 'kid', privkey: 'sk' });
    });

    it('does not auto-select a fee option when one is already chosen for a multi-option quote', async () => {
      // Auto-select only fires for a single-option quote with no explicit choice.
      // Here fee_options[0].fee_index is 0, so a mutant that always auto-selects
      // would clobber the explicit feeIndex(1) back to 0.
      await ops.meltOnchain(meltOnchainMulti, proofs).privkey('sk').feeIndex(1).run();

      const [, , idx] = wallet.meltProofsOnchain.mock.calls[0];
      expect(idx).toBe(1);
    });

    it('throws when multiple fee options exist and no feeIndex is selected', async () => {
      await expect(ops.meltOnchain(meltOnchainMulti, proofs).privkey('sk').run()).rejects.toThrow(
        /feeIndex is required/i,
      );
      expect(wallet.meltProofsOnchain).not.toHaveBeenCalled();
    });

    it('accepts a string[] privkey', async () => {
      await ops.meltOnchain(meltOnchainSingle, proofs).privkey(['k1', 'k2']).run();

      const [, , , cfg] = wallet.meltProofsOnchain.mock.calls[0];
      expect(cfg).toMatchObject({ privkey: ['k1', 'k2'] });
    });

    it('passes through the meltProofsOnchain return value', async () => {
      const change = [{ amount: Amount.one(), id: '00bd033559de27d0', secret: 's', C: 'C' }];
      wallet.meltProofsOnchain.mockResolvedValueOnce({
        quote: { ...meltOnchainSingle, state: 'PAID' },
        change,
      });

      const result = await ops.meltOnchain(meltOnchainSingle, proofs).privkey('sk').run();

      expect(result.quote.state).toBe('PAID');
      expect(result.change).toBe(change);
    });
  });
});
