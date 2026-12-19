import { describe, expect, test, vi } from 'vitest';

import {
  Amount,
  OutputData,
  PaymentRequest,
  Wallet,
  attachHTLCPreimage,
  bytesToHex,
  createBlindSignature,
  createDLEQProof,
  createHTLCHash,
  createNewMintKeys,
  getEncodedToken,
  getPubKeyFromPrivKey,
  hexToBytes,
  isP2PKSpendAuthorised,
  pointFromHex,
  serializeMintKeys,
  verifyHTLCSpendingConditions,
  verifyReceivedProofs,
  type Proof,
  type SerializedBlindedMessage,
} from '../../src';

import { mintInfoResp, mintUrl, unit } from './_setup';

const mintKeys = createNewMintKeys(2, new Uint8Array(32).fill(5), { versionByte: 0 });
const keys = serializeMintKeys(mintKeys.pubKeys);
const id = mintKeys.keysetId;
const payerKey = '1'.padStart(64, '0');
const payerPubkey = bytesToHex(getPubKeyFromPrivKey(hexToBytes(payerKey)));
const request = new PaymentRequest({ amount: 1, unit });

function signOutput(output: SerializedBlindedMessage) {
  const mintKey = mintKeys.privKeys[output.amount.toString()];
  const B_ = pointFromHex(output.B_);
  const { e, s } = createDLEQProof(B_, mintKey);
  return {
    id: output.id,
    amount: output.amount,
    C_: createBlindSignature(B_, mintKey, output.id).C_.toHex(true),
    dleq: { e: bytesToHex(e), s: bytesToHex(s) },
  };
}

const signedProof = (output: OutputData) =>
  output.toProof(signOutput(output.blindedMessage), { id, keys });

function makeWallet() {
  const wallet = new Wallet(mintUrl, { unit, secretsPolicy: 'random' });
  wallet.loadMintFromCache(mintInfoResp, {
    mintUrl,
    savedAt: Date.now(),
    keysets: [{ id, unit, active: true, input_fee_ppk: 0, keys }],
  });
  const swap = vi.spyOn(wallet.mint, 'swap').mockImplementation(async ({ outputs }) => ({
    signatures: outputs.map(signOutput),
  }));
  return { wallet, swap };
}

describe('sendToRequest with legacy inputs', () => {
  test.each(['P2PK', 'HTLC'] as const)('swaps selected %s inputs before sending', async (kind) => {
    const { wallet, swap } = makeWallet();
    const { hash, preimage } = createHTLCHash();
    let input = signedProof(
      OutputData.createSingleP2PKData({ kind, data: kind === 'P2PK' ? payerPubkey : hash }, 1, id),
    );
    if (kind === 'HTLC') input = attachHTLCPreimage([input], preimage)[0];

    const { send, keep } = await wallet.ops.sendToRequest(request, [input]).privkey(payerKey).run();

    expect(swap).toHaveBeenCalledOnce();
    const spent = swap.mock.calls[0][0].inputs[0];
    expect(
      kind === 'P2PK' ? isP2PKSpendAuthorised(spent) : verifyHTLCSpendingConditions(spent).success,
    ).toBe(true);
    expect(keep).toEqual([]);
    expect(send).toHaveLength(1);
    expect(send[0].secret).not.toBe(input.secret);
    expect(() => wallet.assertPaymentRequestSatisfied(request, send)).not.toThrow();
    const verified = await verifyReceivedProofs(send, () => ({ id, keys }), { requireDleq: true });
    expect(verified.invalid).toEqual([]);
    expect(verified.valid).toEqual(send);
  });

  test('forwards selected bearer proofs without a swap', async () => {
    const { wallet, swap } = makeWallet();
    const input = signedProof(OutputData.createRandomData(1, { id, keys })[0]);

    const { send } = await wallet.ops.sendToRequest(request, [input]).run();

    expect(send).toEqual([input]);
    expect(swap).not.toHaveBeenCalled();
    expect(() => wallet.assertPaymentRequestSatisfied(request, send)).not.toThrow();
  });

  test('does not swap because an unselected input is locked', async () => {
    const { wallet, swap } = makeWallet();
    const input = signedProof(OutputData.createRandomData(1, { id, keys })[0]);
    const locked = signedProof(
      OutputData.createSingleP2PKData({ kind: 'P2PK', data: payerPubkey }, Amount.from(2), id),
    );

    const { send, keep } = await wallet.ops.sendToRequest(request, [input, locked]).run();

    expect(send).toEqual([input]);
    expect(keep).toEqual([locked]);
    expect(swap).not.toHaveBeenCalled();
  });
});

describe('payee flow over a token payload', () => {
  const v2Keys = createNewMintKeys(2, new Uint8Array(32).fill(6), { versionByte: 1, unit });
  const v2Id = v2Keys.keysetId;
  const v2Pub = serializeMintKeys(v2Keys.pubKeys);

  function payee() {
    const wallet = new Wallet(mintUrl, { unit });
    wallet.loadMintFromCache(mintInfoResp, {
      mintUrl,
      savedAt: Date.now(),
      keysets: [{ id: v2Id, unit, active: true, input_fee_ppk: 0, keys: v2Pub }],
    });
    return wallet;
  }

  function v2Proof() {
    const output = OutputData.createRandomData(1, { id: v2Id, keys: v2Pub })[0];
    const B_ = pointFromHex(output.blindedMessage.B_);
    const C_ = createBlindSignature(B_, v2Keys.privKeys['1'], v2Id).C_.toHex(true);
    return output.toProof(
      { id: v2Id, amount: output.blindedMessage.amount, C_ },
      { id: v2Id, keys: v2Pub },
    );
  }

  function payload(proofs: Proof[], opts?: { mint?: string; unit?: string }) {
    const token = getEncodedToken({
      mint: opts?.mint ?? mintUrl,
      unit: opts?.unit ?? unit,
      proofs,
    });
    return JSON.stringify({ id: 'inv-1', token });
  }

  test('decodes a token payload to full keyset ids', async () => {
    const body = payload([v2Proof()]);
    const wallet = payee();
    const decoded = wallet.decodePaymentPayload(body);
    expect(decoded).toMatchObject({ id: 'inv-1', mint: mintUrl, unit });
    expect(decoded.proofs.map((p) => p.id)).toEqual([v2Id]);
    expect(PaymentRequest.getPayloadMetadata(body).amount).toEqual(Amount.from(1));

    expect(() => wallet.assertPaymentRequestSatisfied(request, decoded.proofs)).not.toThrow();
    const preview = await wallet.prepareSwapToReceive(decoded.proofs);
    expect(preview.inputs.map((p) => p.id)).toEqual([v2Id]);
  });

  test('refuses a payload for another mint or unit', () => {
    const wallet = payee();
    expect(() =>
      wallet.decodePaymentPayload(payload([v2Proof()], { mint: 'https://other.mint' })),
    ).toThrow('Payment payload belongs to a different mint');
    expect(() => wallet.decodePaymentPayload(payload([v2Proof()], { unit: 'usd' }))).toThrow(
      'Payment payload is not in wallet unit',
    );
  });

  test('rejects a short keyset id this mint does not know', () => {
    const body = payload([{ ...v2Proof(), id: '01' + 'ff'.repeat(32) }]);
    expect(() => payee().decodePaymentPayload(body)).toThrow(/Couldn't map short keyset ID/);
  });

  test('rejects an ambiguous short keyset id', () => {
    const wallet = new Wallet(mintUrl, { unit });
    const twin = v2Id.slice(0, 16) + 'f'.repeat(50);
    wallet.loadMintFromCache(mintInfoResp, {
      mintUrl,
      savedAt: Date.now(),
      keysets: [v2Id, twin].map((id) => ({
        id,
        unit,
        active: true,
        input_fee_ppk: 0,
        keys: v2Pub,
      })),
    });
    expect(() => wallet.decodePaymentPayload(payload([v2Proof()]))).toThrow(/ambiguous/);
  });

  test('passes a legacy payload through', () => {
    const proof = v2Proof();
    const body = request.encodePayload(mintUrl, [proof], { format: 'legacy' });
    expect(payee().decodePaymentPayload(body).proofs).toEqual([proof]);
  });
});
