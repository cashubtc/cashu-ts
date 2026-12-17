import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { test, describe, expect } from 'vitest';

import { Amount } from '../../src';
import { signMintQuote, verifyMintQuoteSignature } from '../../src/crypto';

/**
 * Amended mint-quote signature message (cashubtc/nuts#375), shared by NUT-20 single and NUT-29
 * batch minting. Test vector from nuts/tests/29-tests.md (sk = 1).
 */
describe('mint quote signatures', () => {
  const pubkey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const privkey = '0000000000000000000000000000000000000000000000000000000000000001';
  const keysetId = '010000000000000000000000000000000000000000000000000000000000000000';
  const quote = '019e6d5a-2347-7000-8c81-a1e0dbf3299f';

  const allOutputs = [
    {
      amount: Amount.from(1),
      id: keysetId,
      B_: '036d6caac248af96f6afa7f904f550253a0f3ef3f5aa2fe6838a95b216691468e2',
    },
    {
      amount: Amount.from(1),
      id: keysetId,
      B_: '021f8a566c205633d029094747d2e18f44e05993dda7a5f88f496078205f656e59',
    },
  ];

  // Canonical results from the spec test vector.
  const expectedMsgToSign =
    '43617368755f4d696e7451756f74655369675f76310000002430313965366435612d323334372d373030302d386338312d613165306462663332393966' +
    '000000010100000021036d6caac248af96f6afa7f904f550253a0f3ef3f5aa2fe6838a95b216691468e2' +
    '000000010100000021021f8a566c205633d029094747d2e18f44e05993dda7a5f88f496078205f656e59';
  const expectedMsgHash = 'dad25acc587637206d73398894d337f983a0ca644746e8673727eaa0b29fa9b4';
  const expectedSignature =
    '0c39431338a0202568b9a1d4215c99f179cbb8ee5472ac5ae7133fbb8f99cafbb9e425ad33c60224c96b8f9f984f004379a18e9558468d129b6b03f0da6de162';

  test('canonical msg_to_sign hashes to the test vector', () => {
    expect(bytesToHex(sha256(hexToBytes(expectedMsgToSign)))).toBe(expectedMsgHash);
  });

  test('test vector signature verifies correctly', () => {
    expect(verifyMintQuoteSignature(pubkey, quote, allOutputs, expectedSignature)).toBe(true);
  });

  test('signMintQuote over all outputs produces a valid signature', () => {
    const signature = signMintQuote(privkey, quote, allOutputs);
    expect(verifyMintQuoteSignature(pubkey, quote, allOutputs, signature)).toBe(true);
  });

  test('signature over per-quote subset is invalid against full output set', () => {
    const perQuoteSig = signMintQuote(privkey, quote, [allOutputs[0]]);
    expect(verifyMintQuoteSignature(pubkey, quote, allOutputs, perQuoteSig)).toBe(false);
  });

  test('signature is bound to output amounts', () => {
    const signature = signMintQuote(privkey, quote, allOutputs);
    const reValued = [{ ...allOutputs[0], amount: Amount.from(2) }, allOutputs[1]];
    expect(verifyMintQuoteSignature(pubkey, quote, reValued, signature)).toBe(false);
  });

  test('normalizes a raw JSON number amount (Amount instances pass through)', () => {
    // A server may pass outputs straight from JSON.parse, where amount is a primitive number.
    const numberOutputs = allOutputs.map((o) => ({ ...o, amount: o.amount.toNumber() }));
    const cast = numberOutputs as unknown as typeof allOutputs;
    expect(verifyMintQuoteSignature(pubkey, quote, cast, expectedSignature)).toBe(true);
    const sig = signMintQuote(privkey, quote, cast);
    expect(verifyMintQuoteSignature(pubkey, quote, allOutputs, sig)).toBe(true);
  });

  test('signature is bound to output order', () => {
    const signature = signMintQuote(privkey, quote, allOutputs);
    const reordered = [allOutputs[1], allOutputs[0]];
    expect(verifyMintQuoteSignature(pubkey, quote, reordered, signature)).toBe(false);
  });

  test('encodes amounts canonically (0 -> empty, even-length hex unpadded)', () => {
    const outputs = [
      { ...allOutputs[0], amount: Amount.from(0) },
      { ...allOutputs[1], amount: Amount.from(16) },
    ];
    const signature = signMintQuote(privkey, quote, outputs);
    expect(verifyMintQuoteSignature(pubkey, quote, outputs, signature)).toBe(true);
    expect(verifyMintQuoteSignature(pubkey, quote, allOutputs, signature)).toBe(false);
  });

  test('rejects pubkeys that are not 33-byte compressed', () => {
    const xOnly = pubkey.slice(2);
    expect(verifyMintQuoteSignature(xOnly, quote, allOutputs, expectedSignature)).toBe(false);
  });

  test('each quote in a batch signs over the same output set, bound to its quote ID', () => {
    const sigQuote1 = signMintQuote(privkey, 'quote-1', allOutputs);
    const sigQuote2 = signMintQuote(privkey, 'quote-2', allOutputs);

    expect(verifyMintQuoteSignature(pubkey, 'quote-1', allOutputs, sigQuote1)).toBe(true);
    expect(verifyMintQuoteSignature(pubkey, 'quote-2', allOutputs, sigQuote2)).toBe(true);

    // Each signature is bound to its quote ID
    expect(verifyMintQuoteSignature(pubkey, 'quote-1', allOutputs, sigQuote2)).toBe(false);
    expect(verifyMintQuoteSignature(pubkey, 'quote-2', allOutputs, sigQuote1)).toBe(false);
  });

  // Canonical NUT-20 single-mint vector from nuts/tests/20-test.md (sk = 1, UUIDv7 quote id).
  describe('NUT-20 single-mint spec vector', () => {
    const quote = '0192d3c0-7e8a-7c3d-8e9f-1a2b3c4d5e6f';
    const outputs = [
      {
        amount: Amount.from(1),
        id: '009a1f293253e41e',
        B_: '036d6caac248af96f6afa7f904f550253a0f3ef3f5aa2fe6838a95b216691468e2',
      },
      {
        amount: Amount.from(1),
        id: '009a1f293253e41e',
        B_: '021f8a566c205633d029094747d2e18f44e05993dda7a5f88f496078205f656e59',
      },
    ];
    const expectedMsgToSign =
      '43617368755f4d696e7451756f74655369675f7631000000243031393264336330' +
      '2d376538612d376333642d386539662d316132623363346435653666' +
      '000000010100000021036d6caac248af96f6afa7f904f550253a0f3ef3f5aa2fe6838a95b216691468e2' +
      '000000010100000021021f8a566c205633d029094747d2e18f44e05993dda7a5f88f496078205f656e59';
    const expectedMsgHash = 'c164fd384879f74ab6ea2e7cf13d90ed42e6df9d5de607eeb5c9cc7d36fb1c21';
    const expectedSignature =
      '4881093a332ff7c79f3e598ce5b249d64978b47165a0b19c18adf0ced0246228e61e702f0abaf1bf27b92be4336bdbabacfbe4c914076386b3c66fdcd0b3480e';

    test('canonical msg_to_sign hashes to the test vector', () => {
      expect(bytesToHex(sha256(hexToBytes(expectedMsgToSign)))).toBe(expectedMsgHash);
    });

    test('test vector signature verifies correctly', () => {
      expect(verifyMintQuoteSignature(pubkey, quote, outputs, expectedSignature)).toBe(true);
    });
  });
});

describe('mint quote signature verification rejects malformed input (no throw)', () => {
  const pubkey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const keysetId = '010000000000000000000000000000000000000000000000000000000000000000';
  const sig =
    'a913e48177027d87e0e38c6f2021763c46997ff4866a4b63ebca800b0776b28519eab37377cf9bc1869e489d7b25747b7a998eaa1c33c2cac7fa168449d8267a';
  const goodB_ = '036d6caac248af96f6afa7f904f550253a0f3ef3f5aa2fe6838a95b216691468e2';

  // A server may pass outputs straight from JSON.parse; an attacker controls amount and B_.
  const withOutputs = (outputs: unknown) =>
    outputs as Array<{ amount: Amount; id: string; B_: string }>;

  test('a non-string pubkey verifies as false', () => {
    const missing = null as unknown as string;
    expect(verifyMintQuoteSignature(missing, 'q', [], sig)).toBe(false);
  });

  test('negative amount verifies as false', () => {
    const outputs = withOutputs([{ amount: -1, id: keysetId, B_: goodB_ }]);
    expect(verifyMintQuoteSignature(pubkey, 'q', outputs, sig)).toBe(false);
  });

  test('invalid hex B_ verifies as false', () => {
    const outputs = withOutputs([{ amount: 1, id: keysetId, B_: 'invalidhex' }]);
    expect(verifyMintQuoteSignature(pubkey, 'q', outputs, sig)).toBe(false);
  });
});
