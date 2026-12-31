import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, test, vi } from 'vitest';

import {
  createBlindSignature,
  createDLEQProof,
  getPubKeyFromPrivKey,
  hashToCurve,
  pointFromHex,
} from '../../src/crypto';
import { Amount } from '../../src/model/Amount';
import { OutputData, isOutputDataFactory } from '../../src/model/OutputData';
import type { OutputDataFactory } from '../../src/model/OutputData';
import { DefaultOutputDataCreator } from '../../src/model/OutputDataCreator';
import type { HasKeysetKeys, SerializedBlindedSignature } from '../../src/model/types';

describe('DefaultOutputDataCreator', () => {
  test('delegates single deterministic output creation to OutputData', () => {
    const creator = new DefaultOutputDataCreator();
    const seed = new Uint8Array(64).fill(1);
    const keysetId = '012e23479a0029432eaad0d2040c09be53bab592d5cbf1d55e0dd26c9495951b30';

    expect(creator.createSingleDeterministicData(1, seed, 7, keysetId)).toEqual(
      OutputData.createSingleDeterministicData(1, seed, 7, keysetId),
    );
  });

  test('delegates deterministic batch creation to OutputData', () => {
    const keyset: HasKeysetKeys = {
      id: '012e23479a0029432eaad0d2040c09be53bab592d5cbf1d55e0dd26c9495951b30',
      keys: { '1': 'unused', '2': 'unused' },
    };
    const seed = new Uint8Array(64).fill(1);
    const creator = new DefaultOutputDataCreator();
    const batchSpy = vi.spyOn(OutputData, 'createDeterministicData');

    const outputs = creator.createDeterministicData(3, seed, 7, keyset, [1, 2]);

    expect(batchSpy).toHaveBeenCalledWith(3, seed, 7, keyset, [1, 2]);
    batchSpy.mockRestore();
    expect(outputs).toEqual(OutputData.createDeterministicData(3, seed, 7, keyset, [1, 2]));
  });

  test('default locked batch shares one ephemeral key for a blinded SIG_ALL split', () => {
    const privkey = hexToBytes('01'.repeat(32));
    const pubkey = bytesToHex(getPubKeyFromPrivKey(privkey));
    const keyset: HasKeysetKeys = {
      id: '009a1f293253e41e',
      keys: { '1': 'unused', '2': 'unused', '4': 'unused' },
    };

    const outputs = new DefaultOutputDataCreator().createLockedData(
      { mainKeys: [pubkey], blindKeys: true, sigAll: true },
      7,
      keyset,
    );

    expect(outputs).toHaveLength(3);
    expect(new Set(outputs.map((o) => o.ephemeralE)).size).toBe(1);
  });

  test('a batch whose counters run past the safe range is rejected, not silently aliased', () => {
    const keyset: HasKeysetKeys = {
      id: '012e23479a0029432eaad0d2040c09be53bab592d5cbf1d55e0dd26c9495951b30',
      keys: { '1': 'unused', '2': 'unused' },
    };
    const creator = new DefaultOutputDataCreator();
    const seed = new Uint8Array(64).fill(1);

    // The first output is fine; the second lands on 2^53, where counter + 1 stops
    // producing a distinct value, so a batch would derive one counter twice.
    expect(() =>
      creator.createDeterministicData(3, seed, Number.MAX_SAFE_INTEGER, keyset, [1, 2]),
    ).toThrow(/counter/i);
  });

  test('rejects an exact custom split above the output cap before generating any output', () => {
    const keyset: HasKeysetKeys = {
      id: '012e23479a0029432eaad0d2040c09be53bab592d5cbf1d55e0dd26c9495951b30',
      keys: { '1': 'unused' },
    };
    const creator = new DefaultOutputDataCreator();
    const singleSpy = vi.spyOn(OutputData, 'createSingleRandomData');
    const oversizedSplit = Array.from({ length: 8_193 }, () => 1);

    expect(() => creator.createRandomData(8_193, keyset, oversizedSplit)).toThrow(/output/i);
    expect(singleSpy).not.toHaveBeenCalled();
    singleSpy.mockRestore();
  });
});

describe('OutputData helpers', () => {
  test('detects output data factories', () => {
    const factory: OutputDataFactory = (amount, keys) =>
      OutputData.createSingleRandomData(amount, keys.id);

    expect(isOutputDataFactory(factory)).toBe(true);
    expect(isOutputDataFactory([])).toBe(false);
  });

  test('serializes and deserializes output data', () => {
    const output = OutputData.createSingleRandomData(21, '009a1f293253e41e');
    const serialized = OutputData.serialize(output);
    const deserialized = OutputData.deserialize(serialized);

    expect(serialized.blindingFactor).toMatch(/^(0|[1-9]\d*)$/);
    expect(OutputData.serialize(deserialized)).toEqual(serialized);
  });

  test('rejects invalid serialized blinding factors', () => {
    const serialized = OutputData.serialize(
      OutputData.createSingleRandomData(21, '009a1f293253e41e'),
    );

    expect(() => OutputData.deserialize({ ...serialized, blindingFactor: '0x01' })).toThrow(
      /Invalid SerializedOutputData: .*blindingFactor/,
    );
  });

  test('rejects malformed serialized secret hex', () => {
    const serialized = OutputData.serialize(
      OutputData.createSingleRandomData(21, '009a1f293253e41e'),
    );

    expect(() => OutputData.deserialize({ ...serialized, secret: 'zz' })).toThrow(
      /Invalid SerializedOutputData:/,
    );
  });

  test('preserves ephemeral P2PK blinding data when serializing output data', () => {
    const privkey = hexToBytes('01'.repeat(32));
    const pubkey = bytesToHex(getPubKeyFromPrivKey(privkey));
    const output = OutputData.createSingleP2PKData(
      {
        kind: 'P2PK',
        data: pubkey,
        blindKeys: true,
      },
      1,
      '009a1f293253e41e',
    );

    const deserialized = OutputData.deserialize(OutputData.serialize(output));

    expect(deserialized.ephemeralE).toBe(output.ephemeralE);
  });

  test('keeps blinded HTLC lock keys in pubkeys tags', () => {
    const privkey = hexToBytes('01'.repeat(32));
    const pubkey = bytesToHex(getPubKeyFromPrivKey(privkey));
    const output = OutputData.createSingleP2PKData(
      {
        kind: 'HTLC',
        data: 'ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5',
        pubkeys: [pubkey],
        blindKeys: true,
      },
      1,
      '009a1f293253e41e',
    );

    const [kind, secret] = JSON.parse(new TextDecoder().decode(output.secret)) as [
      string,
      { data: string; tags: string[][] },
    ];
    const pubkeysTag = secret.tags.find(([tag]) => tag === 'pubkeys');

    expect(kind).toBe('HTLC');
    expect(secret.data).toBe('ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5');
    expect(pubkeysTag?.slice(1)).toHaveLength(1);
    expect(pubkeysTag?.[1]).not.toBe(pubkey);
    expect(output.ephemeralE).toBeDefined();
  });

  test('a blinded SIG_ALL batch shares one ephemeral key across all outputs', () => {
    const privkey = hexToBytes('01'.repeat(32));
    const pubkey = bytesToHex(getPubKeyFromPrivKey(privkey));
    const keyset: HasKeysetKeys = {
      id: '009a1f293253e41e',
      keys: { '1': 'unused', '2': 'unused', '4': 'unused' },
    };

    // 7 splits into three outputs. NUT-11 requires SIG_ALL proofs to carry identical
    // data/tags, so the batch must reuse one ephemeral key per NUT-28.
    const outputs = OutputData.createP2PKData(
      { kind: 'P2PK', data: pubkey, blindKeys: true, sigFlag: 'SIG_ALL' },
      7,
      keyset,
    );

    expect(outputs).toHaveLength(3);
    const secrets = outputs.map(
      (o) =>
        (
          JSON.parse(new TextDecoder().decode(o.secret)) as [
            string,
            { data: string; tags: string[][] },
          ]
        )[1],
    );
    for (let i = 1; i < outputs.length; i++) {
      expect(secrets[i].data).toBe(secrets[0].data);
      expect(secrets[i].tags).toEqual(secrets[0].tags);
      expect(outputs[i].ephemeralE).toBe(outputs[0].ephemeralE);
    }
  });

  test('a blinded SIG_INPUTS batch blinds each output with its own ephemeral key', () => {
    const privkey = hexToBytes('01'.repeat(32));
    const pubkey = bytesToHex(getPubKeyFromPrivKey(privkey));
    const keyset: HasKeysetKeys = {
      id: '009a1f293253e41e',
      keys: { '1': 'unused', '2': 'unused', '4': 'unused' },
    };

    const outputs = OutputData.createP2PKData(
      { kind: 'P2PK', data: pubkey, blindKeys: true },
      7,
      keyset,
    );

    expect(outputs).toHaveLength(3);
    const data = outputs.map(
      (o) => (JSON.parse(new TextDecoder().decode(o.secret)) as [string, { data: string }])[1].data,
    );
    expect(new Set(data).size).toBe(outputs.length);
    expect(new Set(outputs.map((o) => o.ephemeralE)).size).toBe(outputs.length);
  });
});

describe('OutputData.toProof', () => {
  test('rejects a signature whose keyset id does not match the keys', () => {
    const outputKeysetId = '009a1f293253e41e';
    const wrongKeysetId = '00ad268c4d1f5826';
    const output = OutputData.createSingleRandomData(1, outputKeysetId);
    const keyset: HasKeysetKeys = { id: outputKeysetId, keys: { 1: 'deadbeef' } };
    const sig: SerializedBlindedSignature = {
      id: wrongKeysetId,
      amount: Amount.from(1),
      C_: '03' + '00'.repeat(32),
    };
    expect(() => output.toProof(sig, keyset)).toThrow(
      /Mint signature keyset id .* does not match keys for/,
    );
  });

  test("unblinds a blank with the keyset the signature names, not the blank's", () => {
    const G = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const output = OutputData.createSingleRandomData(0, '009a1f293253e41e');
    const keyset: HasKeysetKeys = { id: '00ad268c4d1f5826', keys: { 1: G } };
    const sig: SerializedBlindedSignature = {
      id: '00ad268c4d1f5826',
      amount: Amount.from(1),
      C_: G,
    };
    expect(output.toProof(sig, keyset)).toMatchObject({
      id: '00ad268c4d1f5826',
      amount: Amount.from(1),
    });
  });

  test('maps malformed secp C_ to a CTSError with NUT-09 hint', () => {
    // A buggy or malicious mint that returns un-parseable hex must not leak a generic
    // TypeError/Error after the inputs have been destroyed; toProof should surface a
    // CTSError that tells the wallet how to recover.
    const keysetId = '009a1f293253e41e';
    const output = OutputData.createSingleRandomData(1, keysetId);
    const keyset: HasKeysetKeys = {
      id: keysetId,
      // Valid secp generator-shaped hex so the A lookup itself parses; the failure must
      // come from the bad C_ specifically.
      keys: { 1: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798' },
    };
    const sig: SerializedBlindedSignature = {
      id: keysetId,
      amount: Amount.from(1),
      C_: 'not-hex',
    };
    expect(() => output.toProof(sig, keyset)).toThrow(
      /Mint returned invalid signature or amount\. .*NUT-09/,
    );
  });

  test('maps missing keyset key for blank output to a CTSError with NUT-09 hint', () => {
    // Blank outputs (amount=0) let the mint pick the denomination. If that pick isn't
    // in our keyset, `keys[amount]` is undefined and pointFromHex(undefined) used to
    // throw an opaque TypeError — now it must be a CTSError with recovery hint.
    const keysetId = '009a1f293253e41e';
    const blank = OutputData.createSingleRandomData(0, keysetId);
    const keyset: HasKeysetKeys = {
      id: keysetId,
      keys: { 1: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798' },
    };
    const sig: SerializedBlindedSignature = {
      id: keysetId,
      amount: Amount.from(99),
      C_: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    };
    expect(() => blank.toProof(sig, keyset)).toThrow(
      /Mint returned invalid signature or amount\. .*NUT-09/,
    );
  });
});

describe('OutputData.toProof across a keyset rotation', () => {
  test('a non-blank output rejects a signature from another keyset even with matching keys', () => {
    const G = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const output = OutputData.createSingleRandomData(1, '009a1f293253e41e');
    const keysetB: HasKeysetKeys = { id: '00ad268c4d1f5826', keys: { 1: G } };
    const sig: SerializedBlindedSignature = { id: keysetB.id, amount: Amount.from(1), C_: G };
    expect(() => output.toProof(sig, keysetB)).toThrow(/does not match output/);
  });

  test('a real signature under another keyset unblinds to a proof the mint would accept', () => {
    // Mint side: the blank names keyset A, but the mint signs it with keyset B's key for amount 1
    const mintPrivKey = secp256k1.utils.randomSecretKey();
    const keysetB: HasKeysetKeys = {
      id: '00ad268c4d1f5826',
      keys: { '1': bytesToHex(getPubKeyFromPrivKey(mintPrivKey)) },
    };
    const output = OutputData.createSingleRandomData(0, '009a1f293253e41e');
    const B_ = pointFromHex(output.blindedMessage.B_);
    const blindSig = createBlindSignature(B_, mintPrivKey, keysetB.id);
    const dleq = createDLEQProof(B_, mintPrivKey);
    const sig: SerializedBlindedSignature = {
      id: keysetB.id,
      amount: Amount.from(1),
      C_: blindSig.C_.toHex(true),
      dleq: { s: bytesToHex(dleq.s), e: bytesToHex(dleq.e) },
    };

    // toProof verifies the DLEQ against keyset B; a mismatched key would throw here
    const proof = output.toProof(sig, keysetB);
    expect(proof.id).toBe(keysetB.id);
    // and the unblinded C is k * hash_to_curve(secret), which is what the mint checks on redeem
    const Y = hashToCurve(new TextEncoder().encode(proof.secret), proof.id);
    const expectedC = Y.multiply(secp256k1.Point.Fn.fromBytes(mintPrivKey));
    expect(pointFromHex(proof.C).equals(expectedC)).toBe(true);
  });
});
