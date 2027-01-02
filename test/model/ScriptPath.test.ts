import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, test } from 'vitest';

import { taggedHash } from '../../src/crypto/core';
import {
  buildNutrootSecret,
  deriveReceiverKeyedNutrootSecret,
  parseNutrootLeaf,
  serializeNutrootLeaf,
  serializeNutrootLeafHex,
  type NutrootLeaf,
  type NutrootConditionLeaf,
  nutrootLeafHash,
  nutrootMerklePath,
  nutrootMerkleRoot,
  nutrootTweakPubkey,
  readTlvRecords,
  tlvRecord,
  verifyNutrootCommitment,
} from '../../src/crypto/nutroot';
import {
  inputDigest,
  messageForPayload,
  readTranscriptContainers,
} from '../../src/crypto/transcript';
import { Amount } from '../../src/model/Amount';
import { OutputData } from '../../src/model/OutputData';
import { ScriptPath } from '../../src/model/ScriptPath';
import type { ScriptPathSigningPackage } from '../../src/model/ScriptPath';
import type { MintQuoteBaseResponse, Proof } from '../../src/model/types';
import { bytesToUtf8, decodeBase64UrlToUint8, encodeUint8ToBase64Url } from '../../src/utils';
import { MAX_PAYLOAD_LENGTH } from '../../src/utils/limits';
import {
  deserializeBatchMintPreview,
  deserializeMeltPreview,
  deserializeMintPreview,
  serializeBatchMintPreview,
  serializeMeltPreview,
  serializeMintPreview,
  type SerializedBatchMintPreview,
  type SerializedMintPreview,
} from '../../src/wallet/previews';
import type {
  BatchMintPreview,
  MeltPreview,
  MintPreview,
  SwapPreview,
} from '../../src/wallet/types';
import vectors from '../vectors/nutroot-v3.json';

const keysetId = `02${'11'.repeat(32)}`;
const sk = (n: number) => {
  const bytes = new Uint8Array(32);
  bytes[31] = n;
  return bytes;
};
const pub = (n: number) => bytesToHex(secp256k1.getPublicKey(sk(n), true));

// A spend's script digest, recomputed independently from the package (NUT-10).
function spendDigest(pkg: ScriptPathSigningPackage, i = 0): Uint8Array {
  const transcript = hexToBytes(pkg.transcript);
  const { input, leaf } = pkg.spends[i];
  return taggedHash(
    'Cashu_NutrootScript',
    inputDigest(sha256(transcript), readTranscriptContainers(transcript)[input]),
    nutrootLeafHash(hexToBytes(leaf)),
  );
}

function fixture() {
  const alice = bytesToHex(sk(2));
  const leaves: NutrootLeaf[] = [
    { type: 'threshold', n: 1, keys: [pub(3)] },
    { type: 'threshold', n: 1, keys: [pub(2)] },
  ];
  const locked = deriveReceiverKeyedNutrootSecret(
    { receiverKey: pub(4), leaves, blindKeys: [pub(2)] },
    sk(5),
  );
  const proof: Proof = {
    id: keysetId,
    amount: Amount.from(1),
    secret: locked.secret,
    C: '02' + '11'.repeat(32),
    spend_info: { E: locked.spendInfo.E, K: locked.spendInfo.K, tree: locked.spendInfo.tree },
  };
  const preview: SwapPreview = {
    amount: Amount.from(1),
    fees: Amount.from(0),
    sendTotal: Amount.from(0),
    inputs: [proof],
    keepOutputs: [OutputData.createSingleRandomData(1, keysetId)],
  };
  return { alice, leaves, preview, proof };
}

function controlFor(proof: Proof, leafIndex: number) {
  const hashes = proof.spend_info!.tree!.map((leaf) => nutrootLeafHash(hexToBytes(leaf)));
  return {
    K: proof.spend_info!.K!,
    path: nutrootMerklePath(hashes, leafIndex).map((h) => bytesToHex(h)),
  };
}

// Without a usable slot hint, signPackage trial-derives every blinded slot for the signer's key
// (NUTROOT_MAX_SLOTS): tenths of a second locally, seconds on a shared CI runner. Tests that take
// that path get room beyond vitest's 5s default.
const SCAN_TIMEOUT = 30_000;

describe('ScriptPath signing packages', () => {
  test('signs a blinded key at its hinted absolute slot in a later leaf', () => {
    const { alice, preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    // Leaf 0 holds slot 1, so leaf 1's single key sits at slot 2.
    expect(pkg.spends[0].slots).toEqual([2]);
    expect(ScriptPath.signPackage(pkg, alice).spends[0].signatures).toHaveLength(1);
  });

  test('a wrong slot hint still signs through the full scan', { timeout: SCAN_TIMEOUT }, () => {
    const { alice, preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    const misled = { ...pkg, spends: [{ ...pkg.spends[0], slots: [7] }] };
    expect(ScriptPath.signPackage(misled, alice).spends[0].signatures).toHaveLength(1);
  });

  test('refuses a spend that reveals a commit leaf, even one that commits correctly', () => {
    const leaves: NutrootLeaf[] = [
      { type: 'threshold', n: 1, keys: [pub(3)] },
      { type: 'threshold', n: 1, keys: [pub(2)] },
      { type: 'commit', hash: '77'.repeat(32) },
    ];
    const locked = deriveReceiverKeyedNutrootSecret(
      { receiverKey: pub(4), leaves, blindKeys: [pub(2)] },
      sk(5),
    );
    const proof: Proof = {
      id: keysetId,
      amount: Amount.from(1),
      secret: locked.secret,
      C: '02' + '11'.repeat(32),
      spend_info: { E: locked.spendInfo.E, K: locked.spendInfo.K, tree: locked.spendInfo.tree },
    };
    const preview: SwapPreview = {
      amount: Amount.from(1),
      fees: Amount.from(0),
      sendTotal: Amount.from(0),
      inputs: [proof],
      keepOutputs: [OutputData.createSingleRandomData(1, keysetId)],
    };
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    const hashes = locked.spendInfo.tree!.map((leaf) => nutrootLeafHash(hexToBytes(leaf)));
    const revealed = {
      ...pkg,
      spends: [
        {
          ...pkg.spends[0],
          leaf: locked.spendInfo.tree![2],
          control: { K: locked.spendInfo.K!, path: nutrootMerklePath(hashes, 2).map(bytesToHex) },
          slots: undefined,
        },
      ],
    };
    expect(() => ScriptPath.signPackage(revealed, bytesToHex(sk(2)))).toThrow(/not a spend path/);
  });

  test('refuses to sign a leaf that is not committed by the input secret', () => {
    const { alice, leaves, preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    const tampered = {
      ...pkg,
      spends: [
        {
          ...pkg.spends[0],
          leaf: bytesToHex(
            serializeNutrootLeaf({ ...(leaves[1] as NutrootConditionLeaf), keys: [pub(6)] }),
          ),
        },
      ],
    };
    expect(() => ScriptPath.signPackage(tampered, alice)).toThrow(/does not commit/);
    expect(() => ScriptPath.deserializePackage(ScriptPath.serializePackage(tampered))).toThrow(
      /does not commit/,
    );
  });

  test('refuses a spend whose secret is not the input it names', () => {
    const { alice, leaves, preview, proof } = fixture();
    const otherLocked = deriveReceiverKeyedNutrootSecret(
      { receiverKey: pub(4), leaves, blindKeys: [pub(2)] },
      sk(6),
    );
    const other: Proof = {
      ...proof,
      secret: otherLocked.secret,
      spend_info: {
        E: otherLocked.spendInfo.E,
        K: otherLocked.spendInfo.K,
        tree: otherLocked.spendInfo.tree,
      },
    };
    const both: SwapPreview = { ...preview, inputs: [other, proof] };
    const pkg = ScriptPath.createSwapPackage(both, [{ secret: proof.secret, leafIndex: 1 }]);
    expect(pkg.spends[0].input).toBe(1);
    // The leaf opens to proof's secret, but the spend points at the other input.
    const moved = { ...pkg, spends: [{ ...pkg.spends[0], input: 0 }] };
    expect(() => ScriptPath.signPackage(moved, alice)).toThrow(/does not match its v3 input/);
  });

  test('a quote input spend must open the lock key its container commits', () => {
    const { alice, preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    // A quote locked to a nutroot point: the same tree as the proof, for brevity.
    const quoteSpend = (lockKey: string) => ({
      ...pkg,
      transcript: bytesToHex(
        messageForPayload({
          inputs: preview.inputs,
          mintQuotes: [{ quoteId: 'quote-1', amount: 1, lockKey, issued: 0 }],
          outputs: preview.keepOutputs!.map((o) => o.blindedMessage),
        }),
      ),
      spends: [{ ...pkg.spends[0], input: 1 }],
    });
    const signed = ScriptPath.signPackage(quoteSpend(proof.secret), alice);
    const [leafKey] = (parseNutrootLeaf(hexToBytes(signed.spends[0].leaf)) as NutrootConditionLeaf)
      .keys;
    const [signature] = signed.spends[0].signatures;
    expect(
      schnorr.verify(hexToBytes(signature), spendDigest(signed), hexToBytes(leafKey).subarray(1)),
    ).toBe(true);
    expect(() => ScriptPath.signPackage(quoteSpend(pub(9)), alice)).toThrow(
      /not its quote input lock key/,
    );
  });

  test('merge counts valid leaf signers, not signature-shaped strings', () => {
    const { preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    pkg.spends[0].signatures = ['00'.repeat(64)];
    expect(() => ScriptPath.mergeSwapPackage(pkg, preview)).toThrow(/valid signatures/);
  });

  test('each spend of a package signs its own leaf', () => {
    const lock = (key: string): Proof => {
      const built = buildNutrootSecret(pub(4), [{ type: 'threshold', n: 1, keys: [key] }]);
      return {
        id: keysetId,
        amount: Amount.from(1),
        secret: built.secret,
        C: '02' + '11'.repeat(32),
        spend_info: { K: pub(4), tree: built.spendInfo.tree },
      };
    };
    const inputs = [lock(pub(3)), lock(pub(5))];
    const preview: SwapPreview = {
      amount: Amount.from(2),
      fees: Amount.from(0),
      sendTotal: Amount.from(0),
      inputs,
      keepOutputs: [OutputData.createSingleRandomData(2, keysetId)],
    };
    const plans = inputs.map((p) => ({ secret: p.secret, leafIndex: 0 }));
    const pkg = ScriptPath.createSwapPackage(preview, plans);
    const signed = [3, 5].reduce((p, n) => ScriptPath.signPackage(p, bytesToHex(sk(n))), pkg);
    expect(bytesToHex(spendDigest(signed, 0))).not.toBe(bytesToHex(spendDigest(signed, 1)));
    signed.spends.forEach((spend, i) => {
      const [key] = (parseNutrootLeaf(hexToBytes(spend.leaf)) as NutrootConditionLeaf).keys;
      const verifies = (digest: Uint8Array) =>
        schnorr.verify(hexToBytes(spend.signatures[0]), digest, hexToBytes(key).subarray(1));
      expect(spend.signatures).toHaveLength(1);
      expect(verifies(spendDigest(signed, i))).toBe(true);
      expect(verifies(spendDigest(signed, 1 - i))).toBe(false);
    });
    expect(ScriptPath.mergeSwapPackage(signed, preview, plans).inputs).toHaveLength(2);
    // One spend's signature does not complete the other.
    const [first, second] = signed.spends;
    const crossed = { ...signed, spends: [{ ...first, signatures: second.signatures }, second] };
    expect(() => ScriptPath.mergeSwapPackage(crossed, preview, plans)).toThrow(
      /needs 1 valid signatures, 0 produced/,
    );
  });

  // Each signPackage on a receiver-keyed proof trial-matches 255 blinding slots, so these
  // stay one call per test to fit slow CI runners inside the default timeout.
  test('signs a verbatim leaf key', () => {
    const { preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 0 }]);
    const signed = ScriptPath.signPackage(pkg, bytesToHex(sk(3)));
    expect(signed.spends[0].signatures).toHaveLength(1);
    // The signature is BIP-340 by the leaf key over the spend's script digest (NUT-10).
    expect(
      schnorr.verify(
        hexToBytes(signed.spends[0].signatures[0]),
        spendDigest(pkg),
        hexToBytes(pub(3)).subarray(1),
      ),
    ).toBe(true);
  });

  test('signs a verbatim leaf key written with the opposite parity', () => {
    const opposite = bytesToHex(secp256k1.Point.fromHex(pub(3)).negate().toBytes(true));
    const built = deriveReceiverKeyedNutrootSecret(
      { receiverKey: pub(4), leaves: [{ type: 'threshold', n: 1, keys: [opposite] }] },
      sk(5),
    );
    const proof: Proof = {
      id: keysetId,
      amount: Amount.from(1),
      secret: built.secret,
      C: '02' + '11'.repeat(32),
      spend_info: { E: built.spendInfo.E, K: built.spendInfo.K, tree: built.spendInfo.tree },
    };
    const preview: SwapPreview = {
      amount: Amount.from(1),
      fees: Amount.from(0),
      sendTotal: Amount.from(0),
      inputs: [proof],
      keepOutputs: [OutputData.createSingleRandomData(1, keysetId)],
    };
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 0 }]);
    const signed = ScriptPath.signPackage(pkg, bytesToHex(sk(3)));
    expect(signed.spends[0].signatures).toHaveLength(1);
    // BIP-340 is x-only, so the signature must verify against the leaf key as written.
    expect(
      schnorr.verify(
        hexToBytes(signed.spends[0].signatures[0]),
        spendDigest(pkg),
        hexToBytes(opposite).subarray(1),
      ),
    ).toBe(true);
  });

  test('extracts a package when bearer k is the internal-key source', () => {
    const built = buildNutrootSecret(pub(4), [{ type: 'threshold', n: 1, keys: [pub(3)] }]);
    const proof: Proof = {
      id: keysetId,
      amount: Amount.from(1),
      secret: built.secret,
      C: '02' + '11'.repeat(32),
      spend_info: { k: bytesToHex(sk(4)), tree: built.spendInfo.tree },
    };
    const preview: SwapPreview = {
      amount: Amount.from(1),
      fees: Amount.from(0),
      sendTotal: Amount.from(0),
      inputs: [proof],
      keepOutputs: [OutputData.createSingleRandomData(1, keysetId)],
    };
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 0 }]);
    const signed = ScriptPath.signPackage(pkg, bytesToHex(sk(3)));
    expect(signed.spends[0].signatures).toHaveLength(1);
    // The merged witness takes K from the bearer key, as the control block needs.
    const merged = ScriptPath.mergeSwapPackage(signed, preview);
    const witness = JSON.parse(merged.inputs[0].witness as string) as { control: { K: string } };
    expect(witness.control.K).toBe(pub(4));
  });

  test('a point-shaped legacy secret cannot replace the v3 input digest', () => {
    const { preview, proof } = fixture();
    const legacy = { ...proof, id: `01${'22'.repeat(32)}` };
    const mixed = { ...preview, inputs: [proof, legacy] };
    const pkg = ScriptPath.createSwapPackage(mixed, [{ secret: proof.secret, leafIndex: 0 }]);
    const signed = ScriptPath.signPackage(pkg, bytesToHex(sk(3)));
    const digest = spendDigest(pkg);
    expect(
      schnorr.verify(
        hexToBytes(signed.spends[0].signatures[0]),
        digest,
        hexToBytes(pub(3)).subarray(1),
      ),
    ).toBe(true);
  });

  test('the package carries the transcript and only the secrets it spends', () => {
    const { preview, proof } = fixture();
    const companion: Proof = {
      id: `00${'22'.repeat(7)}`,
      amount: Amount.from(1),
      secret: 'companion-proof-secret',
      C: pub(8),
    };
    // The locked proof second, so its spend must name input 1.
    const mixed: SwapPreview = { ...preview, inputs: [companion, proof] };
    const pkg = ScriptPath.createSwapPackage(mixed, [{ secret: proof.secret, leafIndex: 0 }]);
    expect(Object.keys(pkg).sort()).toEqual(['spends', 'transcript', 'version']);
    expect(Object.keys(pkg.spends[0]).sort()).toEqual([
      'E',
      'control',
      'input',
      'leaf',
      'secret',
      'signatures',
      'slots',
    ]);
    expect(pkg.spends[0].input).toBe(1);
    expect(pkg.transcript).toBe(
      bytesToHex(
        messageForPayload({
          inputs: mixed.inputs,
          outputs: mixed.keepOutputs!.map((o) => o.blindedMessage),
        }),
      ),
    );
    const encoded = ScriptPath.serializePackage(pkg);
    const json = bytesToUtf8(decodeBase64UrlToUint8(encoded.slice(6)));
    expect(json).not.toContain(companion.secret);
    // The signer derives its script digest from the package alone.
    const signed = ScriptPath.signPackage(
      ScriptPath.deserializePackage(encoded),
      bytesToHex(sk(3)),
    );
    expect(
      schnorr.verify(
        hexToBytes(signed.spends[0].signatures[0]),
        spendDigest(signed),
        hexToBytes(pub(3)).subarray(1),
      ),
    ).toBe(true);
    const merged = ScriptPath.mergeSwapPackage(signed, mixed);
    expect(merged.inputs[0]).toEqual(companion);
    expect(merged.inputs[1].witness).toBeDefined();
  });

  test('a hashlock preimage stays with the coordinator and is added at merge', () => {
    const preimage = `${'00'.repeat(31)}01`;
    const built = buildNutrootSecret(pub(4), [
      { type: 'hashlock', n: 1, keys: [pub(3)], hash: bytesToHex(sha256(hexToBytes(preimage))) },
    ]);
    const proof: Proof = {
      id: keysetId,
      amount: Amount.from(1),
      secret: built.secret,
      C: '02' + '11'.repeat(32),
      spend_info: { k: bytesToHex(sk(4)), tree: built.spendInfo.tree },
    };
    const preview: SwapPreview = {
      amount: Amount.from(1),
      fees: Amount.from(0),
      sendTotal: Amount.from(0),
      inputs: [proof],
      keepOutputs: [OutputData.createSingleRandomData(1, keysetId)],
    };
    const plans = [{ secret: proof.secret, leafIndex: 0, preimage }];
    const pkg = ScriptPath.createSwapPackage(preview, plans);
    expect(pkg.spends[0]).not.toHaveProperty('preimage');
    expect(ScriptPath.serializePackage(pkg)).not.toContain(
      encodeUint8ToBase64Url(utf8ToBytes(preimage)),
    );
    const signed = ScriptPath.signPackage(pkg, bytesToHex(sk(3)));
    expect(() => ScriptPath.mergeSwapPackage(signed, preview)).toThrow(/preimage/);
    expect(() =>
      ScriptPath.mergeSwapPackage(signed, preview, [{ ...plans[0], preimage: '02'.repeat(32) }]),
    ).toThrow(/does not open the hashlock leaf/);
    const merged = ScriptPath.mergeSwapPackage(signed, preview, plans);
    const witness = JSON.parse(merged.inputs[0].witness as string) as { preimage?: string };
    expect(witness.preimage).toBe(preimage);
  });

  test('signing with a key the tree does not name adds nothing', { timeout: SCAN_TIMEOUT }, () => {
    const { preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 0 }]);
    // Leaf 0 names pub(3) verbatim; sk(9) appears nowhere in the tree.
    expect(ScriptPath.signPackage(pkg, bytesToHex(sk(9))).spends[0].signatures).toHaveLength(0);
  });

  test('round-trips through the nutspA transport string', () => {
    const { preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    const encoded = ScriptPath.serializePackage(pkg);
    expect(encoded.startsWith('nutspA')).toBe(true);
    const decoded = ScriptPath.deserializePackage(encoded);
    expect(decoded).toEqual(pkg);
    // A signature added remotely survives the trip back.
    const signed = ScriptPath.signPackage(decoded, bytesToHex(sk(2)));
    expect(signed.spends[0].signatures).toHaveLength(1);
  });

  test('extract refuses plans it cannot honour', () => {
    const { preview, proof } = fixture();
    expect(() => ScriptPath.createSwapPackage(preview, [])).toThrow(/at least one plan/);
    const plan = { secret: proof.secret, leafIndex: 1 };
    expect(() => ScriptPath.createSwapPackage(preview, [plan, plan])).toThrow(
      /one unique transaction input/,
    );
    expect(() => ScriptPath.createSwapPackage(preview, [{ secret: pub(9), leafIndex: 0 }])).toThrow(
      /not in this transaction/,
    );
    expect(() =>
      ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 2 }]),
    ).toThrow(/not disclosed/);
    const treeless: SwapPreview = { ...preview, inputs: [{ ...proof, spend_info: undefined }] };
    expect(() =>
      ScriptPath.createSwapPackage(treeless, [{ secret: proof.secret, leafIndex: 0 }]),
    ).toThrow(/not disclosed/);
    const keyless: SwapPreview = {
      ...preview,
      inputs: [{ ...proof, spend_info: { E: proof.spend_info!.E, tree: proof.spend_info!.tree } }],
    };
    expect(() =>
      ScriptPath.createSwapPackage(keyless, [{ secret: proof.secret, leafIndex: 0 }]),
    ).toThrow(/internal key/);
  });

  test('malformed spends and inputs fail closed at extract, sign and merge', () => {
    const { alice, preview, proof } = fixture();
    const tree = proof.spend_info!.tree!;
    const badBearer: SwapPreview = {
      ...preview,
      inputs: [{ ...proof, spend_info: { k: 'ff'.repeat(32), tree } }],
    };
    expect(() =>
      ScriptPath.createSwapPackage(badBearer, [{ secret: proof.secret, leafIndex: 1 }]),
    ).toThrow(/not a valid private key/);
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    expect(() =>
      ScriptPath.signPackage({ ...pkg, spends: [{ ...pkg.spends[0], secret: 'zz' }] }, alice),
    ).toThrow(/secret is malformed/);
    const signed = ScriptPath.signPackage(pkg, alice);
    // The input's spend info no longer discloses the leaf the package opens.
    const undisclosed: SwapPreview = {
      ...preview,
      inputs: [{ ...proof, spend_info: { ...proof.spend_info, tree: [tree[0]] } }],
    };
    expect(() => ScriptPath.mergeSwapPackage(signed, undisclosed)).toThrow(
      /not in its input proof spend info/,
    );
  });

  test.each([0x02, 0x03])('refuses a proof input missing field %i', (missing) => {
    const { alice, preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    const containers = readTranscriptContainers(hexToBytes(pkg.transcript));
    const input = containers[0];
    const fields = readTlvRecords(input.subarray(3))
      .filter(({ type }) => type !== missing)
      .map(({ type, value }) => tlvRecord(type, value));
    containers[0] = tlvRecord(input[0], concatBytes(...fields));
    const malformed = { ...pkg, transcript: bytesToHex(concatBytes(...containers)) };
    expect(() => ScriptPath.signPackage(malformed, alice)).toThrow(/does not match its v3 input/);
  });

  test('merge refuses a proof whose spend info is no longer available', () => {
    const { alice, preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    const signed = ScriptPath.signPackage(pkg, alice);
    const undisclosed: SwapPreview = {
      ...preview,
      inputs: [{ ...proof, spend_info: undefined }],
    };
    expect(() => ScriptPath.mergeSwapPackage(signed, undisclosed)).toThrow(
      /not in its input proof spend info/,
    );
  });

  test('merges when the proof discloses its tree in uppercase hex', () => {
    const { alice, preview, proof } = fixture();
    const upper: Proof = {
      ...proof,
      spend_info: {
        ...proof.spend_info,
        tree: proof.spend_info!.tree!.map((l) => l.toUpperCase()),
      },
    };
    const shouted: SwapPreview = { ...preview, inputs: [upper] };
    const pkg = ScriptPath.createSwapPackage(shouted, [{ secret: proof.secret, leafIndex: 1 }]);
    const signed = ScriptPath.signPackage(pkg, alice);
    expect(ScriptPath.mergeSwapPackage(signed, shouted).inputs[0].witness).toBeDefined();
  });

  test('deserialize fails closed on malformed transport strings', () => {
    const { preview, proof } = fixture();
    const pkg = ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]);
    expect(() => ScriptPath.deserializePackage('cashuA0000')).toThrow(/must start with/);
    expect(() => ScriptPath.deserializePackage('nutspA!!!not-base64!!!')).toThrow(/parse/);
    for (const input of [null, undefined, 42, {}]) {
      expect(() => ScriptPath.deserializePackage(input as string)).toThrow(/must start with/);
    }
    expect(() => ScriptPath.deserializePackage('nutspA' + 'A'.repeat(MAX_PAYLOAD_LENGTH))).toThrow(
      /parse/,
    );
    expect(() =>
      ScriptPath.deserializePackage('nutspA' + 'A'.repeat(MAX_PAYLOAD_LENGTH + 1)),
    ).toThrow(/exceeds/);
    const dupKeyPackage =
      'nutspA' + encodeUint8ToBase64Url(utf8ToBytes('{"version":"nutspA","version":"nutspA"}'));
    expect(() => ScriptPath.deserializePackage(dupKeyPackage)).toThrow(/parse/);
    const reserialize = (mangle: (p: typeof pkg) => unknown) =>
      ScriptPath.serializePackage(
        mangle({ ...pkg, spends: pkg.spends.map((s) => ({ ...s })) }) as typeof pkg,
      );
    expect(() =>
      ScriptPath.deserializePackage(reserialize((p) => ({ ...p, version: 'nutspB' }))),
    ).toThrow(/version/);
    expect(() =>
      ScriptPath.deserializePackage(reserialize((p) => ({ ...p, transcript: 'zz' }))),
    ).toThrow(/Malformed/);
    expect(() => ScriptPath.deserializePackage(reserialize((p) => ({ ...p, spends: [] })))).toThrow(
      /Malformed/,
    );
    expect(() =>
      ScriptPath.deserializePackage(
        reserialize((p) => ({ ...p, transcript: p.transcript + '00' })),
      ),
    ).toThrow(/transcript is malformed/);
    // Index 1 is the blinded output's container, and 2 is past the end.
    for (const input of [1, 2, -1, 0.5, '0']) {
      expect(() =>
        ScriptPath.deserializePackage(
          reserialize((p) => ({ ...p, spends: [{ ...p.spends[0], input }] })),
        ),
      ).toThrow(/one unique transaction input/);
    }
    expect(() =>
      ScriptPath.deserializePackage(reserialize((p) => ({ ...p, spends: 'none' }))),
    ).toThrow(/Malformed/);
    expect(() =>
      ScriptPath.deserializePackage(
        reserialize((p) => ({ ...p, spends: [p.spends[0], p.spends[0]] })),
      ),
    ).toThrow(/one unique transaction input/);
    expect(() =>
      ScriptPath.deserializePackage(
        reserialize((p) => ({ ...p, spends: [{ ...p.spends[0], signatures: 'sig' }] })),
      ),
    ).toThrow(/signatures must be an array/);
    for (const slots of [[], [1, 2], [0], [121], [1.5], 'x']) {
      expect(() =>
        ScriptPath.deserializePackage(
          reserialize((p) => ({ ...p, spends: [{ ...p.spends[0], slots }] })),
        ),
      ).toThrow(/slot hints/);
    }
  });

  test('merge refuses a package whose transaction moved, or another transaction', () => {
    const { alice, preview, proof } = fixture();
    const pkg = ScriptPath.signPackage(
      ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]),
      alice,
    );
    const moved: SwapPreview = {
      ...preview,
      keepOutputs: [OutputData.createSingleRandomData(1, keysetId)],
    };
    expect(() => ScriptPath.mergeSwapPackage(pkg, moved)).toThrow(/moved since it was created/);
    expect(() =>
      ScriptPath.mergeMeltPackage(pkg, {
        method: 'bolt11',
        inputs: preview.inputs,
        outputData: [],
        quote: { quote: 'q1', amount: Amount.from(1) },
      }),
    ).toThrow(/does not match/);
  });

  test('merge applies a complete spend as the input witness', () => {
    const { alice, preview, proof } = fixture();
    const pkg = ScriptPath.signPackage(
      ScriptPath.createSwapPackage(preview, [{ secret: proof.secret, leafIndex: 1 }]),
      alice,
    );
    // A threshold leaf takes no preimage, so one passed at merge is refused, not sent.
    expect(() =>
      ScriptPath.mergeSwapPackage(pkg, preview, [
        { secret: proof.secret, leafIndex: 1, preimage: '02'.repeat(32) },
      ]),
    ).toThrow(/threshold leaf takes no preimage/);
    const merged = ScriptPath.mergeSwapPackage(pkg, preview);
    expect(proof.witness).toBeUndefined(); // the preview is not mutated
    const witness = JSON.parse(merged.inputs[0].witness as string) as {
      leaf: string;
      control: { K: string; path: string[] };
      signatures: string[];
    };
    expect(witness.leaf).toBe(pkg.spends[0].leaf);
    expect(witness.control).toEqual(controlFor(proof, 1));
    const leaf = parseNutrootLeaf(hexToBytes(witness.leaf)) as NutrootConditionLeaf;
    expect(witness.signatures).toHaveLength(leaf.n);
  });
});

describe('ScriptPath melt packages', () => {
  function meltFixture() {
    const { alice, preview, proof } = fixture();
    const meltPreview: MeltPreview<{ quote: string; amount: Amount }> = {
      method: 'bolt11',
      inputs: preview.inputs,
      outputData: [OutputData.createSingleRandomData(1, keysetId)],
      quote: { quote: 'quote-1', amount: Amount.from(1) },
    };
    return { alice, meltPreview, proof, swapPreview: preview };
  }

  test('the melt quote is part of the signed transcript', () => {
    const { meltPreview, swapPreview, proof } = meltFixture();
    const plans = [{ secret: proof.secret, leafIndex: 1 }];
    const melt = ScriptPath.createMeltPackage(meltPreview, plans);
    // Same inputs and outputs; the melt quote container moves the transcript (NUT-10).
    expect(melt.transcript).not.toBe(ScriptPath.createSwapPackage(swapPreview, plans).transcript);
    expect(melt.transcript).toContain(bytesToHex(utf8ToBytes('quote-1')));
    expect(() => ScriptPath.createMeltPackage(meltPreview, [...plans, ...plans])).toThrow(
      /one unique transaction input/,
    );
  });

  test('a melt preview revived from storage takes part in the round', () => {
    const { alice, meltPreview, proof } = meltFixture();
    const plans = [{ secret: proof.secret, leafIndex: 1 }];
    const pkg = ScriptPath.signPackage(ScriptPath.createMeltPackage(meltPreview, plans), alice);
    const revived = deserializeMeltPreview(
      JSON.parse(JSON.stringify(serializeMeltPreview(meltPreview))),
    );
    expect(ScriptPath.createMeltPackage(revived, plans).transcript).toBe(pkg.transcript);
    expect(ScriptPath.mergeMeltPackage(pkg, revived, plans).inputs[0].witness).toBeDefined();
  });

  test('a melt quote with no amount cannot be signed for', () => {
    const { meltPreview, proof } = meltFixture();
    const plans = [{ secret: proof.secret, leafIndex: 1 }];
    const bare = { ...meltPreview, quote: { quote: 'quote-1' } };
    expect(() => ScriptPath.createMeltPackage(bare, plans)).toThrow(
      'A script path melt needs the melt quote amount',
    );
  });

  test('the summary reports a quote id as the transcript holds it', () => {
    const { meltPreview, proof } = meltFixture();
    const plans = [{ secret: proof.secret, leafIndex: 1 }];
    const quoteId = `\uFEFF${meltPreview.quote.quote}`;
    const pkg = ScriptPath.createMeltPackage(
      { ...meltPreview, quote: { ...meltPreview.quote, quote: quoteId } },
      plans,
    );
    const [output] = ScriptPath.describePackage(pkg).outputs.filter((o) => o.type === 'meltQuote');
    expect(output).toMatchObject({ quoteId });
  });

  test('the transcript carries the melt output amount and any selected fee index', () => {
    const { meltPreview, proof } = meltFixture();
    const plans = [{ secret: proof.secret, leafIndex: 1 }];
    const transcriptFor = (amount: bigint, feeIndex?: number) =>
      bytesToHex(
        messageForPayload({
          inputs: meltPreview.inputs,
          outputs: meltPreview.outputData.map((d) => d.blindedMessage),
          meltQuote: { quoteId: 'quote-1', amount, feeIndex },
        }),
      );
    const bolt11 = { ...meltPreview, quote: { ...meltPreview.quote, fee_reserve: Amount.from(2) } };
    expect(ScriptPath.createMeltPackage(bolt11, plans).transcript).toBe(transcriptFor(3n));
    const onchain = {
      ...meltPreview,
      quote: {
        ...meltPreview.quote,
        fee_options: [
          { fee_index: 0, fee_reserve: Amount.from(2) },
          { fee_index: 1, fee_reserve: Amount.from(50) },
        ],
      },
    };
    expect(ScriptPath.createMeltPackage({ ...onchain, feeIndex: 1 }, plans).transcript).toBe(
      transcriptFor(51n, 1),
    );
    expect(() => ScriptPath.createMeltPackage(onchain, plans)).toThrow(/feeIndex/);
  });

  test('describePackage shows what a melt spends and where the value goes', () => {
    const { meltPreview, proof } = meltFixture();
    const onchain = {
      ...meltPreview,
      quote: { ...meltPreview.quote, fee_options: [{ fee_index: 2, fee_reserve: Amount.from(5) }] },
      feeIndex: 2,
    };
    const pkg = ScriptPath.createMeltPackage(onchain, [{ secret: proof.secret, leafIndex: 1 }]);
    const summary = ScriptPath.describePackage(pkg);
    expect(summary.inputs).toEqual(
      meltPreview.inputs.map((p) => ({ type: 'proof', amount: p.amount, keysetId: p.id })),
    );
    expect(summary.outputs).toEqual([
      { type: 'proof', amount: Amount.from(1), keysetId },
      { type: 'meltQuote', amount: Amount.from(6), quoteId: 'quote-1', feeIndex: 2 },
    ]);
    // Without fee options there is no fee index field.
    const bolt11 = ScriptPath.describePackage(
      ScriptPath.createMeltPackage(meltPreview, [{ secret: proof.secret, leafIndex: 1 }]),
    );
    expect(bolt11.outputs[1]).toEqual({
      type: 'meltQuote',
      amount: Amount.from(1),
      quoteId: 'quote-1',
    });
  });

  test('describePackage reads legacy keyset ids, missing fields and refuses unknown containers', () => {
    const { meltPreview, proof } = meltFixture();
    const pkg = ScriptPath.createMeltPackage(meltPreview, [{ secret: proof.secret, leafIndex: 1 }]);
    const record = (type: number, body: string) =>
      type.toString(16).padStart(2, '0') + (body.length / 2).toString(16).padStart(4, '0') + body;
    const legacyId = 'I2yN+iRYfkzT';
    // Appended after the real containers, so the spends still name their own inputs.
    const extra =
      record(0x21, record(0x02, bytesToHex(utf8ToBytes(legacyId)))) +
      record(0x12, record(0x02, '71'));
    const summary = ScriptPath.describePackage({ ...pkg, transcript: pkg.transcript + extra });
    expect(summary.outputs[summary.outputs.length - 1]).toEqual({
      type: 'proof',
      amount: Amount.zero(),
      keysetId: legacyId,
    });
    expect(summary.inputs[summary.inputs.length - 1]).toEqual({
      type: 'mintQuote',
      amount: Amount.zero(),
      quoteId: 'q',
      issued: Amount.zero(),
    });
    expect(() =>
      ScriptPath.describePackage({
        ...pkg,
        transcript: pkg.transcript + record(0x23, record(0x01, '01')),
      }),
    ).toThrow(/unknown container/);
  });

  test('merge rebuilds the melt transcript with the same fee reserve', () => {
    const { alice, meltPreview, proof } = meltFixture();
    const plans = [{ secret: proof.secret, leafIndex: 1 }];
    const bolt11 = { ...meltPreview, quote: { ...meltPreview.quote, fee_reserve: Amount.from(2) } };
    const signed = ScriptPath.signPackage(ScriptPath.createMeltPackage(bolt11, plans), alice);
    expect(ScriptPath.mergeMeltPackage(signed, bolt11).inputs[0].witness).toBeDefined();
    const onchain = {
      ...meltPreview,
      quote: {
        ...meltPreview.quote,
        fee_options: [{ fee_index: 1, fee_reserve: Amount.from(50) }],
      },
    };
    const chosen = { ...onchain, feeIndex: 1 };
    const onchainSigned = ScriptPath.signPackage(
      ScriptPath.createMeltPackage(chosen, plans),
      alice,
    );
    expect(
      ScriptPath.mergeMeltPackage(onchainSigned, chosen, plans).inputs[0].witness,
    ).toBeDefined();
    expect(() => ScriptPath.mergeMeltPackage(onchainSigned, onchain, plans)).toThrow(/feeIndex/);
  });

  test('sign and merge complete a melt spend end to end', () => {
    const { alice, meltPreview, proof, swapPreview } = meltFixture();
    const pkg = ScriptPath.signPackage(
      ScriptPath.deserializePackage(
        ScriptPath.serializePackage(
          ScriptPath.createMeltPackage(meltPreview, [{ secret: proof.secret, leafIndex: 1 }]),
        ),
      ),
      alice,
    );
    const merged = ScriptPath.mergeMeltPackage(pkg, meltPreview);
    const witness = JSON.parse(merged.inputs[0].witness as string) as { signatures: string[] };
    expect(witness.signatures).toHaveLength(1);
    // Same inputs and outputs as the swap, but the melt quote is part of what was signed.
    expect(() => ScriptPath.mergeSwapPackage(pkg, swapPreview)).toThrow(/does not match/);
  });
});

describe('ScriptPath mint packages', () => {
  // A quote locked 2-of-2 by script path: its lock key commits to one threshold leaf under K.
  const tree = [serializeNutrootLeafHex({ type: 'threshold', n: 2, keys: [pub(2), pub(3)] })];
  const K = pub(9);
  const lockKey = bytesToHex(
    nutrootTweakPubkey(hexToBytes(K), nutrootMerkleRoot([nutrootLeafHash(hexToBytes(tree[0]))])),
  );
  const quote = (id: string, pubkey = lockKey) =>
    ({ quote: id, pubkey, amount_issued: Amount.from(3) }) as MintQuoteBaseResponse;
  const plan = { quote: 'q-1', spendInfo: { tree, K }, leafIndex: 0 };
  const mintPreview = (): MintPreview => ({
    method: 'bolt11',
    quote: quote('q-1'),
    outputData: [OutputData.createSingleRandomData(2, keysetId)],
  });

  test('a preview revived from storage resumes the ceremony', () => {
    const preview = mintPreview();
    const stored = JSON.stringify(serializeMintPreview(preview));
    const pkg = ScriptPath.createMintPackage(preview, [plan]);
    const revived = deserializeMintPreview(JSON.parse(stored) as SerializedMintPreview);
    expect(ScriptPath.createMintPackage(revived, [plan])).toEqual(pkg);
    const signed = [2, 3].reduce((p, k) => ScriptPath.signPackage(p, bytesToHex(sk(k))), pkg);
    const merged = ScriptPath.mergeMintPackage(signed, revived);
    expect(JSON.parse(merged.signature as string)).toHaveProperty('signatures');

    const batch: BatchMintPreview = {
      method: 'bolt11',
      quotes: [quote('q-1'), quote('q-2')],
      amounts: [Amount.from(1), Amount.from(1)],
      outputData: preview.outputData,
    };
    const revivedBatch = deserializeBatchMintPreview(
      JSON.parse(JSON.stringify(serializeBatchMintPreview(batch))) as SerializedBatchMintPreview,
    );
    expect(ScriptPath.createMintPackage(revivedBatch, [plan])).toEqual(
      ScriptPath.createMintPackage(batch, [plan]),
    );
  });

  test('a co-signed quote witness lands in the preview signature', () => {
    const preview = mintPreview();
    const pkg = ScriptPath.createMintPackage(preview, [plan]);
    // The digest the wallet's own key path would sign: the quote input under this transcript.
    const expected = messageForPayload({
      mintQuotes: [{ quoteId: 'q-1', amount: 2, lockKey, issued: 3 }],
      outputs: preview.outputData.map((d) => d.blindedMessage),
    });
    expect(pkg.transcript).toBe(bytesToHex(expected));
    const alice = ScriptPath.signPackage(pkg, bytesToHex(sk(2)));
    expect(() => ScriptPath.mergeMintPackage(alice, preview)).toThrow(/valid signatures/);
    const both = ScriptPath.signPackage(alice, bytesToHex(sk(3)));
    const merged = ScriptPath.mergeMintPackage(both, preview);
    const witness = JSON.parse(merged.signature!) as {
      leaf: string;
      control: { K: string; path: string[] };
      signatures: string[];
    };
    expect(witness.leaf).toBe(tree[0]);
    expect(
      verifyNutrootCommitment(
        hexToBytes(lockKey),
        hexToBytes(witness.control.K),
        hexToBytes(witness.leaf),
        witness.control.path.map((h) => hexToBytes(h)),
      ),
    ).toBe(true);
    const digest = spendDigest(both);
    for (const [i, key] of [pub(2), pub(3)].entries()) {
      expect(
        schnorr.verify(hexToBytes(witness.signatures[i]), digest, hexToBytes(key).subarray(1)),
      ).toBe(true);
    }
    // A co-signer's extra control fields never reach the mint request.
    const padded = {
      ...both,
      spends: [{ ...both.spends[0], control: { ...both.spends[0].control, extra: 'x' } }],
    };
    expect(
      Object.keys(JSON.parse(ScriptPath.mergeMintPackage(padded, preview).signature!).control),
    ).toEqual(['K', 'path']);
    // The package belongs to these outputs only.
    const moved = { ...preview, outputData: [OutputData.createSingleRandomData(2, keysetId)] };
    expect(() => ScriptPath.mergeMintPackage(both, moved)).toThrow(/does not match/);
  });

  test('copies signed in parallel combine into one package', () => {
    const preview = mintPreview();
    const pkg = ScriptPath.createMintPackage(preview, [plan]);
    const wire = ScriptPath.serializePackage(pkg);
    const alice = ScriptPath.signPackage(ScriptPath.deserializePackage(wire), bytesToHex(sk(2)));
    const bob = ScriptPath.signPackage(ScriptPath.deserializePackage(wire), bytesToHex(sk(3)));
    const junk = { ...pkg, spends: [{ ...pkg.spends[0], signatures: ['ab'.repeat(64)] }] };
    const combined = ScriptPath.combinePackages(bob, alice, junk, alice);
    // One valid signature per leaf key, in key order; the junk one is dropped.
    expect(combined.spends[0].signatures).toEqual([
      alice.spends[0].signatures[0],
      bob.spends[0].signatures[0],
    ]);
    expect(ScriptPath.mergeMintPackage(combined, preview).signature).toBeDefined();
    // A package for other outputs is not a copy.
    const other = ScriptPath.createMintPackage(
      { ...preview, outputData: [OutputData.createSingleRandomData(2, keysetId)] },
      [plan],
    );
    expect(() => ScriptPath.combinePackages(alice, other)).toThrow(/not copies/);
    expect(() => ScriptPath.combinePackages()).toThrow(/at least one/);
  });

  test('describePackage shows a mint quote input with what it has already issued', () => {
    const preview = mintPreview();
    const summary = ScriptPath.describePackage(ScriptPath.createMintPackage(preview, [plan]));
    expect(summary).toEqual({
      inputs: [
        { type: 'mintQuote', amount: Amount.from(2), quoteId: 'q-1', issued: Amount.from(3) },
      ],
      outputs: [{ type: 'proof', amount: Amount.from(2), keysetId }],
    });
  });

  test('a plan whose tree does not open the lock key is refused at extraction', () => {
    expect(() =>
      ScriptPath.createMintPackage(mintPreview(), [{ ...plan, spendInfo: { tree, K: pub(8) } }]),
    ).toThrow();
    const loose = { quote: 'q-1', tree, K, leafIndex: 0 } as unknown as typeof plan;
    expect(() => ScriptPath.createMintPackage(mintPreview(), [loose])).toThrow(/needs spendInfo/);
    // The internal key is read as for a proof: a bearer k stands in for a disclosed K.
    const bearer = { ...plan, spendInfo: { tree, k: bytesToHex(sk(9)) } };
    expect(ScriptPath.createMintPackage(mintPreview(), [bearer]).spends).toEqual(
      ScriptPath.createMintPackage(mintPreview(), [plan]).spends,
    );
    expect(() =>
      ScriptPath.createMintPackage(mintPreview(), [{ ...plan, spendInfo: { tree } }]),
    ).toThrow(/needs the internal key/);
    expect(() => ScriptPath.createMintPackage(mintPreview(), [{ ...plan, quote: 'q-2' }])).toThrow(
      /not in this mint/,
    );
  });

  test('extraction refuses a mint the package could not describe', () => {
    expect(() => ScriptPath.createMintPackage(mintPreview(), [])).toThrow(/at least one plan/);
    const unlocked = { ...mintPreview(), quote: { quote: 'q-1' } as MintQuoteBaseResponse };
    expect(() => ScriptPath.createMintPackage(unlocked, [plan])).toThrow(/^Mint quote #1 needs/);
    const legacy = {
      ...mintPreview(),
      outputData: [OutputData.createSingleRandomData(2, '00bd033559de27d0')],
    };
    expect(() => ScriptPath.createMintPackage(legacy, [plan])).toThrow(/v3 keyset/);
  });

  test('a hashlock quote takes its preimage from the plans at merge', () => {
    const preimage = `${'00'.repeat(31)}01`;
    const hashTree = [
      serializeNutrootLeafHex({
        type: 'hashlock',
        n: 1,
        keys: [pub(3)],
        hash: bytesToHex(sha256(hexToBytes(preimage))),
      }),
    ];
    const hashKey = bytesToHex(
      nutrootTweakPubkey(
        hexToBytes(K),
        nutrootMerkleRoot([nutrootLeafHash(hexToBytes(hashTree[0]))]),
      ),
    );
    const preview = { ...mintPreview(), quote: quote('q-1', hashKey) };
    const hashPlan = { ...plan, spendInfo: { tree: hashTree, K }, preimage };
    const signed = ScriptPath.signPackage(
      ScriptPath.createMintPackage(preview, [hashPlan]),
      bytesToHex(sk(3)),
    );
    expect(() => ScriptPath.mergeMintPackage(signed, preview)).toThrow(/preimage/);
    expect(() =>
      ScriptPath.mergeMintPackage(signed, preview, [{ ...hashPlan, preimage: '01' }]),
    ).toThrow(/32 bytes/);
    expect(() =>
      ScriptPath.mergeMintPackage(signed, preview, [{ ...hashPlan, preimage: '02'.repeat(32) }]),
    ).toThrow(/does not open the hashlock leaf/);
    const merged = ScriptPath.mergeMintPackage(signed, preview, [hashPlan]);
    expect(JSON.parse(merged.signature!).preimage).toBe(preimage);
  });

  test('a batch keeps its key-path signatures and fills the co-signed quote', () => {
    const preview: BatchMintPreview = {
      method: 'bolt11',
      quotes: [quote('q-0', pub(4)), quote('q-1')],
      amounts: [Amount.from(1), Amount.from(2)],
      outputData: [OutputData.createSingleRandomData(3, keysetId)],
      signatures: ['aa'.repeat(64), null],
    };
    const pkg = ScriptPath.createMintPackage(preview, [plan]);
    expect(pkg.spends[0].input).toBe(1);
    const signed = ScriptPath.signPackage(
      ScriptPath.signPackage(pkg, bytesToHex(sk(2))),
      bytesToHex(sk(3)),
    );
    const merged = ScriptPath.mergeMintPackage(signed, preview);
    expect(merged.signatures![0]).toBe('aa'.repeat(64));
    expect(JSON.parse(merged.signatures![1]!).leaf).toBe(tree[0]);
    // A batch prepared with no key-path signatures gets null for the quotes the package skips.
    const unsigned = ScriptPath.mergeMintPackage(signed, { ...preview, signatures: undefined });
    expect(unsigned.signatures![0]).toBeNull();
  });
});

describe('ScriptPath transport vectors', () => {
  test('the shared nutspA vectors decode, and the signature covers the spend script digest', () => {
    const sp = vectors.signing_package;
    const key3 = vectors.commit_leaf.leaf_threshold.slice(-64);
    const unsigned = ScriptPath.deserializePackage(sp.package_string);
    expect(unsigned).toEqual(sp.package);
    expect(bytesToHex(spendDigest(unsigned))).toBe(sp.script_digest);
    const signed = ScriptPath.deserializePackage(sp.signed_string);
    const [signature] = signed.spends[0].signatures;
    expect(schnorr.verify(hexToBytes(signature), spendDigest(signed), hexToBytes(key3))).toBe(true);
    expect(signed.spends[0].signatures).toEqual(sp.witness.signatures);
    expect(ScriptPath.serializePackage(signed)).toBe(sp.signed_string);
  });
});
