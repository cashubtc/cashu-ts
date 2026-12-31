import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { describe, test, expect } from 'vitest';

import { hashToCurveHexForKeyset } from '../../src/crypto/curves';
import { recoverNutrootSecretKeys } from '../../src/crypto/NUT13';
import {
  buildRequestTranscript,
  buildTransactionTranscript,
  digestForPayload,
  inputDigest,
  proofInputContextKey,
  proofInputY,
  inputsForPayload,
  messageForPayload,
  requestDigest,
  signTransactionInput,
  transactionDigest,
  readTranscriptContainers,
  transactionInputs,
  verifyTransactionInputWitness,
  type TransactionShape,
  meltQuoteOutput,
} from '../../src/crypto/transcript';
import { Amount } from '../../src/model/Amount';
import { CallerAbortError } from '../../src/model/Errors';
import vectors from '../vectors/nutroot-v3.json';

// The NUT-13 helpers take the 64-byte BIP-39 seed; pad a label out to that length.
const seed64 = (label: string): Uint8Array => {
  const seed = new Uint8Array(64);
  seed.set(new TextEncoder().encode(label));
  return seed;
};

const tv = vectors.transcript;

function fromVectorTx(tx: {
  proof_inputs?: Array<{ amount: number; keyset_id: string; secret: string; C: string }>;
  mint_quote_inputs?: Array<{
    amount: number;
    quote_id: string;
    lock_pubkey: string;
    issued: number;
  }>;
  blinded_outputs?: Array<{ amount: number; keyset_id: string; B_: string }>;
  melt_quote_outputs?: Array<{ amount: number; quote_id: string; fee_index?: number }>;
}): TransactionShape {
  return {
    proofInputs: tx.proof_inputs?.map((p) => ({
      amount: BigInt(p.amount),
      keysetId: p.keyset_id,
      Y: hashToCurveHexForKeyset(p.secret, p.keyset_id),
      C: p.C,
    })),
    mintQuoteInputs: tx.mint_quote_inputs?.map((q) => ({
      amount: BigInt(q.amount),
      quoteId: q.quote_id,
      lockKey: q.lock_pubkey,
      issued: BigInt(q.issued),
    })),
    blindedOutputs: tx.blinded_outputs?.map((o) => ({
      amount: BigInt(o.amount),
      keysetId: o.keyset_id,
      B_: o.B_,
    })),
    meltQuoteOutputs: tx.melt_quote_outputs?.map((q) => ({
      amount: BigInt(q.amount),
      quoteId: q.quote_id,
      feeIndex: q.fee_index,
    })),
  };
}

describe('transaction transcript (vectors)', () => {
  // NUT-10 tests, "Mixed keysets": every proof input's 03 field is Y on its keyset's curve.
  test('a mixed-keyset transcript names every proof input by Y', () => {
    const mixed = tv.mixed_keysets;
    const [v3, legacy] = mixed.tx.proof_inputs.map((p) => ({
      amount: p.amount,
      id: p.keyset_id,
      secret: p.secret,
      C: p.C,
    }));
    const tx = fromVectorTx(mixed.tx);
    const transcript = bytesToHex(buildTransactionTranscript(tx));
    expect(transcript).toBe(mixed.transcript);
    expect(bytesToHex(transactionDigest(tx))).toBe(mixed.digest);
    const { proofs } = transactionInputs(tx);
    mixed.inputs.forEach((input, index) => {
      const p = mixed.tx.proof_inputs[index];
      expect(proofInputContextKey({ keysetId: p.keyset_id, secret: p.secret })).toBe(input.Y);
      const context = proofs.get(input.Y)!;
      expect(bytesToHex(context.inputContainer)).toBe(input.container);
      expect(bytesToHex(sha256(context.inputContainer))).toBe(input.input_id);
    });
    // Only the v3 input signs its input digest.
    const v3Key = mixed.inputs[0].Y;
    expect(bytesToHex(proofs.get(v3Key)!.digest)).toBe(mixed.inputs[0].input_digest);
    expect(
      schnorr.verify(
        hexToBytes(mixed.inputs[0].signature!),
        hexToBytes(mixed.inputs[0].input_digest!),
        hexToBytes(v3.secret).subarray(1),
      ),
    ).toBe(true);
    // Neither secret appears in the transcript bytes.
    expect(transcript).not.toContain(v3.secret);
    expect(transcript).not.toContain(bytesToHex(new TextEncoder().encode(legacy.secret)));
    // At the payload boundary a caller names an input by secret or by the Y it already holds.
    const outputs = tx.blindedOutputs!.map((o) => ({ amount: o.amount, id: o.keysetId, B_: o.B_ }));
    const bySecret = messageForPayload({ inputs: [v3, legacy], outputs });
    expect(digestForPayload({ inputs: [v3, legacy], outputs })).toEqual(sha256(bySecret));
    const byY = messageForPayload({
      inputs: [{ amount: v3.amount, id: v3.id, C: v3.C, Y: v3Key }, legacy],
      outputs,
    });
    expect(bytesToHex(bySecret)).toBe(transcript);
    expect(bytesToHex(byY)).toBe(transcript);
    // A Y of the wrong curve for its keyset is refused by shape: 48 bytes on v3, 33 on v4 (BLS).
    const secpY = '029ef117210f475254efd911de93a9d22d471e356f5b1e3f00df8c24bbb37bd3ae';
    const v3Input = tx.proofInputs![0];
    const v4Input = { ...v3Input, keysetId: '03' + v3Input.keysetId.slice(2) };
    for (const wrong of [
      { ...v3Input, Y: 'ab'.repeat(48) },
      { ...v4Input, Y: secpY },
    ]) {
      expect(() => buildTransactionTranscript({ ...tx, proofInputs: [wrong] })).toThrow(/Y/);
    }
    expect(() =>
      buildTransactionTranscript({ ...tx, proofInputs: [{ ...v4Input, Y: 'ab'.repeat(48) }] }),
    ).not.toThrow();
  });

  test.each(['swap', 'mint', 'melt', 'melt_with_change'] as const)(
    '%s transcript and digest match',
    (name) => {
      const example = tv[name];
      const tx = fromVectorTx(example.tx);
      expect(bytesToHex(buildTransactionTranscript(tx))).toBe(example.transcript);
      expect(bytesToHex(transactionDigest(tx))).toBe(example.digest);
    },
  );

  test('an input digest needs a 32-byte transaction digest', () => {
    expect(() => inputDigest(new Uint8Array(31), new Uint8Array(3))).toThrow(/32 bytes/);
  });

  test('the swap signature is a key-path witness over the input digest by the proof secret', () => {
    const { proofs, transactionDigest: txDigest } = transactionInputs(fromVectorTx(tv.swap.tx));
    expect(bytesToHex(txDigest)).toBe(tv.swap.digest);
    const secret = tv.swap.tx.proof_inputs[0].secret;
    const context = proofs.get(
      proofInputContextKey({ keysetId: tv.swap.tx.proof_inputs[0].keyset_id, secret }),
    )!;
    expect(bytesToHex(sha256(context.inputContainer))).toBe(tv.swap.input_id);
    expect(bytesToHex(context.digest)).toBe(tv.swap.input_digest);
    expect(
      schnorr.verify(hexToBytes(tv.swap.signature), context.digest, hexToBytes(secret).subarray(1)),
    ).toBe(true);
    // Reproduce deterministically from the vector secret key (aux = 32 zero bytes).
    const sig = schnorr.sign(
      context.digest,
      hexToBytes(vectors.nut13_v3.outputs[0].secret_key),
      new Uint8Array(32),
    );
    expect(bytesToHex(sig)).toBe(tv.swap.signature);
    // The transaction never signs its shared digest directly: the swap's witness must not verify
    // against it, nor against another transaction's input digest for the same proof.
    expect(
      schnorr.verify(hexToBytes(tv.swap.signature), txDigest, hexToBytes(secret).subarray(1)),
    ).toBe(false);
    expect(hexToBytes(tv.melt.input_id)).toEqual(hexToBytes(tv.swap.input_id));
    expect(tv.melt.input_digest).not.toBe(tv.swap.input_digest);
  });

  test('each input in the multi-input vector signs its own digest', () => {
    const vector = tv.multi_input;
    const tx = fromVectorTx(vector.tx);
    const contexts = transactionInputs(tx);
    expect(bytesToHex(buildTransactionTranscript(tx))).toBe(vector.transcript);
    expect(bytesToHex(contexts.transactionDigest)).toBe(vector.digest);
    vector.tx.proof_inputs.forEach((proof, index) => {
      const context = contexts.proofs.get(
        proofInputContextKey({ keysetId: proof.keyset_id, secret: proof.secret }),
      )!;
      const expected = vector.inputs[index];
      expect(bytesToHex(sha256(context.inputContainer))).toBe(expected.input_id);
      expect(bytesToHex(context.digest)).toBe(expected.input_digest);
      expect(
        schnorr.verify(
          hexToBytes(expected.signature),
          context.digest,
          hexToBytes(proof.secret).subarray(1),
        ),
      ).toBe(true);
    });
    expect(vector.inputs[0].input_digest).not.toBe(vector.inputs[1].input_digest);
  });

  test('each quote in the batch-mint vector signs its own digest', () => {
    const vector = tv.batch_mint;
    const tx = fromVectorTx(vector.tx);
    const contexts = transactionInputs(tx);
    expect(bytesToHex(buildTransactionTranscript(tx))).toBe(vector.transcript);
    expect(bytesToHex(contexts.transactionDigest)).toBe(vector.digest);
    vector.tx.mint_quote_inputs.forEach((quote, index) => {
      const expected = vector.inputs[index];
      expect(expected.quote_id).toBe(quote.quote_id);
      const context = contexts.quotes.get(quote.quote_id)!;
      expect(bytesToHex(sha256(context.inputContainer))).toBe(expected.input_id);
      expect(bytesToHex(context.digest)).toBe(expected.input_digest);
      expect(
        schnorr.verify(
          hexToBytes(expected.signature),
          context.digest,
          hexToBytes(expected.lock_pubkey).subarray(1),
        ),
      ).toBe(true);
    });
    expect(vector.inputs[0].input_digest).not.toBe(vector.inputs[1].input_digest);
  });

  test('the duplicate-quote batch vector is well formed and the wallet refuses to build it', () => {
    const vector = tv.batch_mint_duplicate_quote;
    const { request } = vector;
    const first = tv.batch_mint.tx.mint_quote_inputs[0];
    expect(request.quotes).toEqual([first.quote_id, first.quote_id]);
    expect(vector.error_code).toBe(11016);
    expect(() =>
      buildTransactionTranscript(
        fromVectorTx({
          ...tv.batch_mint.tx,
          mint_quote_inputs: request.quote_amounts.map((amount) => ({ ...first, amount })),
        }),
      ),
    ).toThrow('repeats a mint quote input');
    // Both signatures are real: each signs its own input digest over the spliced transcript.
    const containerOf = (amount: number) =>
      readTranscriptContainers(
        buildTransactionTranscript(
          fromVectorTx({ ...tv.batch_mint.tx, mint_quote_inputs: [{ ...first, amount }] }),
        ),
      )[0];
    const [quote5, quote3] = request.quote_amounts.map(containerOf);
    const output = readTranscriptContainers(
      buildTransactionTranscript(fromVectorTx({ ...tv.batch_mint.tx, mint_quote_inputs: [first] })),
    )[1];
    const digest = sha256(new Uint8Array([...quote5, ...quote3, ...output]));
    const lock = hexToBytes(first.lock_pubkey).subarray(1);
    [quote5, quote3].forEach((container, i) => {
      expect(
        schnorr.verify(hexToBytes(request.signatures[i]), inputDigest(digest, container), lock),
      ).toBe(true);
    });
  });

  test('the partial-mint vector commits the amount issued, not the quote amount', () => {
    const vector = tv.partial_mint;
    const quote = vector.tx.mint_quote_inputs[0];
    const tx = fromVectorTx(vector.tx);
    const contexts = transactionInputs(tx);
    expect(bytesToHex(buildTransactionTranscript(tx))).toBe(vector.transcript);
    expect(bytesToHex(contexts.transactionDigest)).toBe(vector.digest);
    const context = contexts.quotes.get(quote.quote_id)!;
    expect(bytesToHex(sha256(context.inputContainer))).toBe(vector.input_id);
    expect(bytesToHex(context.digest)).toBe(vector.input_digest);
    const lock = hexToBytes(vector.lock_pubkey).subarray(1);
    const signature = hexToBytes(vector.signature);
    expect(schnorr.verify(signature, context.digest, lock)).toBe(true);
    const faceTx = fromVectorTx({
      ...vector.tx,
      mint_quote_inputs: [{ ...quote, amount: vector.quote_amount }],
    });
    const faceDigest = transactionInputs(faceTx).quotes.get(quote.quote_id)!.digest;
    expect(schnorr.verify(signature, faceDigest, lock)).toBe(false);
  });

  test('the fee options vector tells two same-reserve selections apart by fee index', () => {
    const [fast, slow] = tv.melt_fee_options.selections;
    for (const selection of [fast, slow]) {
      const tx = fromVectorTx(selection.tx);
      const [context] = transactionInputs(tx).proofs.values();
      expect(bytesToHex(buildTransactionTranscript(tx))).toBe(selection.transcript);
      expect(bytesToHex(transactionDigest(tx))).toBe(selection.digest);
      expect(bytesToHex(context.digest)).toBe(selection.input_digest);
    }
    expect(fast.tx.melt_quote_outputs[0].amount).toBe(slow.tx.melt_quote_outputs[0].amount);
    expect(fast.input_digest).not.toBe(slow.input_digest);
    // Index zero is committed as an empty field, not left out.
    expect(fast.transcript.endsWith('030000')).toBe(true);
    expect(slow.transcript.endsWith('03000101')).toBe(true);
  });

  test('a fee index must be a non-negative integer', () => {
    const [{ tx }] = tv.melt_fee_options.selections;
    for (const fee_index of [-1, 1.5, 2 ** 53]) {
      const bad = { ...tx, melt_quote_outputs: [{ ...tx.melt_quote_outputs[0], fee_index }] };
      expect(() => buildTransactionTranscript(fromVectorTx(bad))).toThrow(/fee index/);
    }
  });

  test('the signing package vector uses a complete transaction context', () => {
    const sp = vectors.signing_package;
    const quote = { ...tv.mint.tx.mint_quote_inputs[0], lock_pubkey: sp.lock_key };
    const tx = fromVectorTx({ ...tv.mint.tx, mint_quote_inputs: [quote] });
    const context = transactionInputs(tx).quotes.get(quote.quote_id)!;
    expect(bytesToHex(buildTransactionTranscript(tx))).toBe(sp.transcript);
    expect(bytesToHex(transactionDigest(tx))).toBe(sp.digest);
    expect(bytesToHex(sha256(context.inputContainer))).toBe(sp.input_id);
    expect(bytesToHex(context.digest)).toBe(sp.input_digest);
  });

  test('any field change lands on a different digest', () => {
    const base = fromVectorTx(tv.swap.tx);
    const d0 = bytesToHex(transactionDigest(base));
    const bumped: TransactionShape = {
      ...base,
      blindedOutputs: base.blindedOutputs!.map((o, i) =>
        i === 0 ? { ...o, amount: o.amount + 1n } : o,
      ),
    };
    expect(bytesToHex(transactionDigest(bumped))).not.toBe(d0);
    const reordered: TransactionShape = {
      ...base,
      blindedOutputs: [
        { ...base.blindedOutputs![0], amount: 1n },
        { ...base.blindedOutputs![1], amount: 7n },
      ],
    };
    expect(bytesToHex(transactionDigest(reordered))).not.toBe(d0);
  });

  test('rejects a transaction with no inputs or no outputs', () => {
    const swap = fromVectorTx(tv.swap.tx);
    expect(() => buildTransactionTranscript({ blindedOutputs: swap.blindedOutputs })).toThrow(
      /input/,
    );
    expect(() => buildTransactionTranscript({ proofInputs: swap.proofInputs })).toThrow(/output/);
  });

  test('signTransactionInput produces a witness the verifier accepts', () => {
    const digest = hexToBytes(tv.swap.input_digest);
    const secretKey = hexToBytes(vectors.nut13_v3.outputs[0].secret_key);
    const secret = tv.swap.tx.proof_inputs[0].secret;
    const witness = signTransactionInput(digest, secretKey);
    const parsed = JSON.parse(witness) as { signatures: string[] };
    expect(parsed.signatures).toHaveLength(1);
    expect(verifyTransactionInputWitness(digest, secret, witness)).toBe(true);
    // A secret with no key bytes behind its prefix cannot verify anything.
    expect(verifyTransactionInputWitness(digest, '02', witness)).toBe(false);
    // The pinned vector signature also verifies through the same path.
    expect(
      verifyTransactionInputWitness(
        digest,
        secret,
        JSON.stringify({ signatures: [tv.swap.signature] }),
      ),
    ).toBe(true);
  });

  test('witness verification fails closed', () => {
    const digest = hexToBytes(tv.swap.input_digest);
    const secret = tv.swap.tx.proof_inputs[0].secret;
    const good = JSON.stringify({ signatures: [tv.swap.signature] });
    expect(verifyTransactionInputWitness(hexToBytes(tv.mint.input_digest), secret, good)).toBe(
      false,
    );
    expect(verifyTransactionInputWitness(digest, secret, 'not-json')).toBe(false);
    expect(verifyTransactionInputWitness(digest, secret, '{"signatures":[]}')).toBe(false);
    expect(verifyTransactionInputWitness(digest, 'aabb', good)).toBe(false);
  });

  test('rejects a key-path witness with more than one signature entry', () => {
    // NUT-10: `signatures` MUST contain exactly one entry; a doubled valid
    // signature makes the witness invalid (tests/10-tests.md rejection vector).
    const digest = hexToBytes(tv.swap.input_digest);
    const secret = tv.swap.tx.proof_inputs[0].secret;
    const doubled = JSON.stringify({ signatures: [tv.swap.signature, tv.swap.signature] });
    expect(verifyTransactionInputWitness(digest, secret, doubled)).toBe(false);
  });

  test('rejects a key-path witness carrying script-path members', () => {
    // NUT-00: `leaf` selects the script path, and `control` or `preimage` without it is rejected.
    const digest = hexToBytes(tv.swap.input_digest);
    const secret = tv.swap.tx.proof_inputs[0].secret;
    for (const member of ['leaf', 'control', 'preimage']) {
      const witness = JSON.stringify({ signatures: [tv.swap.signature], [member]: '00' });
      expect(verifyTransactionInputWitness(digest, secret, witness)).toBe(false);
    }
  });

  test('rejects a witness carrying a member it does not recognize', () => {
    // NUT-00: a verifier MUST reject a member it does not recognize.
    const digest = hexToBytes(tv.swap.input_digest);
    const secret = tv.swap.tx.proof_inputs[0].secret;
    const valid = JSON.stringify({ signatures: [tv.swap.signature] });
    expect(verifyTransactionInputWitness(digest, secret, valid)).toBe(true);
    const extra = JSON.stringify({ signatures: [tv.swap.signature], note: 'x' });
    expect(verifyTransactionInputWitness(digest, secret, extra)).toBe(false);
  });

  test('rejects a witness that repeats a member', () => {
    // NUT-00: a JSON object that repeats a member name is malformed.
    const digest = hexToBytes(tv.swap.input_digest);
    const secret = tv.swap.tx.proof_inputs[0].secret;
    const repeated = `{"signatures":[],"signatures":["${tv.swap.signature}"]}`;
    expect(verifyTransactionInputWitness(digest, secret, repeated)).toBe(false);
  });

  test('recoverNutrootSecretKeys resolves self-owned secrets by counter scan', async () => {
    const seed = hexToBytes(vectors.nut13_v3.seed_hex);
    const keysetId = vectors.nut13_v3.keyset_id;
    const secrets = vectors.nut13_v3.outputs.map((o) => o.secret);
    const found = await recoverNutrootSecretKeys(
      seed,
      keysetId,
      [...secrets, '02'.padEnd(66, 'f')],
      16,
    );
    expect(found.size).toBe(secrets.length);
    for (const output of vectors.nut13_v3.outputs) {
      expect(found.get(output.secret)).toBe(output.secret_key);
    }
    expect(found.has('02'.padEnd(66, 'f'))).toBe(false);
  });

  test('proofInputY returns a supplied Y and derives one from the secret otherwise', () => {
    const { keyset_id: id, secret } = tv.swap.tx.proof_inputs[0];
    const derived = proofInputY({ id, secret });
    expect(derived).toBe(vectors.nut13_v3.outputs[0].Y);
    expect(proofInputY({ id, Y: 'aa'.repeat(48) })).toBe('aa'.repeat(48));
    expect(proofInputContextKey({ keysetId: id, secret })).toBe(derived);
    expect(() => proofInputY({ id, secret: '' })).toThrow(/secret or its Y/);
  });

  test('names a v0-v2 input by its secp256k1 Y beside a v3 input (mixed transaction)', () => {
    // NUT-10: rules follow the proof's keyset and verification is per input, so a legacy
    // input rides in the transcript as the Y its keyset's curve gives, never as its secret.
    const swap = fromVectorTx(tv.swap.tx);
    const legacySecret = '["P2PK",{"nonce":"00","data":"02aa"}]';
    const legacy = {
      ...swap.proofInputs![0],
      keysetId: `01${'11'.repeat(32)}`,
      Y: hashToCurveHexForKeyset(legacySecret, `01${'11'.repeat(32)}`),
    };
    const hay = bytesToHex(buildTransactionTranscript({ ...swap, proofInputs: [legacy] }));
    expect(hay).not.toContain(bytesToHex(new TextEncoder().encode(legacySecret)));
    const Y = hashToCurveHexForKeyset(legacySecret, legacy.keysetId);
    expect(Y).toHaveLength(66);
    expect(hay).toContain(`030021${Y}`);
  });

  test('a point-shaped v0-v2 secret hashes as text on the secp256k1 curve', () => {
    const swap = fromVectorTx(tv.swap.tx);
    const legacySecret = tv.swap.tx.proof_inputs[0].secret;
    const legacy = {
      ...swap.proofInputs![0],
      keysetId: `01${'11'.repeat(32)}`,
      Y: hashToCurveHexForKeyset(legacySecret, `01${'11'.repeat(32)}`),
    };
    const hay = bytesToHex(buildTransactionTranscript({ ...swap, proofInputs: [legacy] }));
    expect(hay).not.toContain(`030021${legacySecret}`);
    expect(hay).toContain(`030021${hashToCurveHexForKeyset(legacySecret, legacy.keysetId)}`);
  });

  test('the same secret text is distinct across legacy and v3 inputs', () => {
    const p = tv.swap.tx.proof_inputs[0];
    const v3 = { amount: 8, id: p.keyset_id, secret: p.secret, C: p.C };
    const legacy = { ...v3, id: `01${'11'.repeat(32)}` };
    const outputs = tv.swap.tx.blinded_outputs.map((o) => ({
      amount: o.amount,
      id: o.keyset_id,
      B_: o.B_,
    }));
    const { proofs } = inputsForPayload({ inputs: [legacy, v3], outputs });
    expect(proofs.size).toBe(2);
    expect(proofs.get(proofInputY(legacy))!.digest).not.toEqual(
      proofs.get(proofInputY(v3))!.digest,
    );
  });
});

describe('meltQuoteOutput', () => {
  test('is the amount plus the fee reserve the request selects, with any selected index', () => {
    expect(meltQuoteOutput({ amount: 10, fee_reserve: 2 })).toEqual({ amount: Amount.from(12) });
    expect(() => meltQuoteOutput({ amount: 10 }, 1)).toThrow(/fee options/);
    const onchain = {
      amount: 10,
      fee_options: [
        { fee_index: 0, fee_reserve: 2 },
        { fee_index: 1, fee_reserve: 50 },
      ],
    };
    expect(meltQuoteOutput(onchain, 0)).toEqual({ amount: Amount.from(12), feeIndex: 0 });
    expect(meltQuoteOutput(onchain, 1)).toEqual({ amount: Amount.from(60), feeIndex: 1 });
    expect(() => meltQuoteOutput(onchain)).toThrow(/feeIndex/);
    expect(() => meltQuoteOutput(onchain, 2)).toThrow(/feeIndex/);
  });
});

describe('amounts are normalized at the transcript boundary', () => {
  const input = {
    keysetId: '0200',
    Y: '02'.padEnd(66, 'a'),
    C: 'aa'.repeat(48),
  };
  const output = { amount: 1n, keysetId: '0200', B_: 'bb'.repeat(48) };

  test('an Amount, a number and a bigint all digest the same', () => {
    // Types are erased at the JS boundary. Before normalization an Amount instance encoded to
    // different bytes, so the wallet signed a digest the mint never computes: a valid-looking
    // proof nobody can spend.
    const digests = [32n, 32, Amount.from(32)].map((amount) =>
      bytesToHex(
        transactionDigest({
          proofInputs: [{ ...input, amount: amount as unknown as bigint }],
          blindedOutputs: [output],
        }),
      ),
    );
    expect(new Set(digests).size).toBe(1);
  });

  test('a nonsense amount throws rather than encoding something', () => {
    expect(() =>
      transactionDigest({
        proofInputs: [{ ...input, amount: 'not-a-number' as unknown as bigint }],
        blindedOutputs: [output],
      }),
    ).toThrow();
    expect(() =>
      transactionDigest({
        proofInputs: [{ ...input, amount: -1n }],
        blindedOutputs: [output],
      }),
    ).toThrow();
  });
});

describe('keyset ids in the transcript', () => {
  const v3Input = {
    amount: 1n,
    keysetId: '0088553333aabbcc',
    Y: hashToCurveHexForKeyset(
      '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      '0088553333aabbcc',
    ),
    C: 'aa'.repeat(48),
  };
  const out = { amount: 1n, keysetId: '0088553333aabbcc', B_: 'bb'.repeat(48) };

  test('a legacy base64 keyset id contributes its utf8 bytes, not an exception', () => {
    // Mixed transactions are normative (NUT-10), and a pre-v1 keyset id is base64. Hex-decoding it
    // would make such a transaction impossible to sign or verify rather than merely unusual.
    const legacy = {
      amount: 1n,
      keysetId: 'I2yN+iRYfkzT',
      Y: hashToCurveHexForKeyset('legacy-plain-secret', 'I2yN+iRYfkzT'),
      C: 'ab'.repeat(33),
    };
    expect(
      transactionDigest({ proofInputs: [legacy, v3Input], blindedOutputs: [out] }),
    ).toHaveLength(32);
    const transcript = buildTransactionTranscript({ proofInputs: [legacy], blindedOutputs: [out] });
    expect(bytesToHex(transcript)).toContain(bytesToHex(new TextEncoder().encode('I2yN+iRYfkzT')));
  });

  test('an empty keyset id throws rather than encoding nothing', () => {
    expect(() =>
      transactionDigest({ proofInputs: [{ ...v3Input, keysetId: '' }], blindedOutputs: [out] }),
    ).toThrow(/keyset id/);
  });
});

describe('readTranscriptContainers', () => {
  const swap = hexToBytes(tv.swap.transcript);

  test('splits a transcript into its container records byte for byte', () => {
    const records = readTranscriptContainers(swap);
    expect(records.map(bytesToHex).join('')).toBe(tv.swap.transcript);
    expect(bytesToHex(sha256(records[0]))).toBe(tv.swap.input_id);
  });

  test.each([
    ['empty', ''],
    ['an opaque 32 bytes', '00'.repeat(32)],
    ['a type above the authorized request', '06000101'],
    ['a zero-length record', '010000'],
    ['a truncated record', tv.swap.transcript.slice(0, -2)],
  ])('rejects %s', (_, hex) => {
    expect(() => readTranscriptContainers(hexToBytes(hex))).toThrow('Malformed');
  });
});

describe('request transcript (NUT-22 vector)', () => {
  // nuts tests/22-tests.md: a BAT (secret key 3) authorizing POST /v1/swap.
  const METHOD = 'POST';
  const TARGET = '/v1/swap';
  const BODY = new TextEncoder().encode('illustrative request body');
  const SECRET = '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
  const DIGEST = 'aaa50f1820f34bc7109b375c9a41e444ce362aabbb5aa6a18b2dbff75d03a54d';
  const WITNESS = JSON.stringify({
    signatures: [
      '775fdc83744bd6f9b2b051ade53cd979f5a3552cb1f53c13be694a559ef2adc6feaf69b1901a4c0dce20fc17bdc3ae20aa077a703ab7d370f47a4c491de60260',
    ],
  });

  test('pins the transcript and digest byte for byte', () => {
    expect(bytesToHex(buildRequestTranscript(METHOD, TARGET, BODY))).toBe(
      'f10035010004504f53540200082f76312f73776170030020bc14236ec9e2bf6d961268b7463d7be83e01554adfd063361e9e3ae985edce19',
    );
    expect(bytesToHex(requestDigest(METHOD, TARGET, BODY))).toBe(DIGEST);
  });

  test('the vector witness verifies against the BAT secret, and binds the request', () => {
    expect(
      verifyTransactionInputWitness(requestDigest(METHOD, TARGET, BODY), SECRET, WITNESS),
    ).toBe(true);
    expect(verifyTransactionInputWitness(requestDigest('GET', TARGET, BODY), SECRET, WITNESS)).toBe(
      false,
    );
    expect(
      verifyTransactionInputWitness(
        requestDigest(METHOD, TARGET, new TextEncoder().encode('substituted body')),
        SECRET,
        WITNESS,
      ),
    ).toBe(false);
  });

  test('an empty body hashes the empty byte string', () => {
    expect(bytesToHex(buildRequestTranscript('GET', '/v1/info', new Uint8Array()))).toContain(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });
});

describe('request transcript with a query string (NUT-22 vector)', () => {
  // nuts tests/22-tests.md: the target is the origin-form request-target as sent, query string
  // unsorted and percent-encoded as transmitted; the absent body hashes the empty byte string.
  const METHOD = 'GET';
  const TARGET = '/v1/mint/quote/bolt11/quote123?b=2&a=1&q=a%20b';
  const BODY = new Uint8Array();
  const SECRET = '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
  const DIGEST = 'ccddd0edd33747425ab506ed56ab5c0f8e83e3fd24b67282239cec87b2e98ec2';
  const WITNESS = JSON.stringify({
    signatures: [
      '0621ea88520bbf8e0519e0bbc5653040b1a10cac36a4891ba9fe354fed2b1990b8a68d918e024083c91fe875695c965c54aac75b830e180381073f63a684d980',
    ],
  });

  test('pins the transcript and digest byte for byte', () => {
    expect(bytesToHex(buildRequestTranscript(METHOD, TARGET, BODY))).toBe(
      'f1005a01000347455402002e2f76312f6d696e742f71756f74652f626f6c7431312f71756f74653132333f623d3226613d3126713d6125323062030020e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(bytesToHex(requestDigest(METHOD, TARGET, BODY))).toBe(DIGEST);
  });

  test('the vector witness verifies, and a re-sorted query string does not', () => {
    expect(
      verifyTransactionInputWitness(requestDigest(METHOD, TARGET, BODY), SECRET, WITNESS),
    ).toBe(true);
    const sorted = '/v1/mint/quote/bolt11/quote123?a=1&b=2&q=a%20b';
    expect(
      verifyTransactionInputWitness(requestDigest(METHOD, sorted, BODY), SECRET, WITNESS),
    ).toBe(false);
    const reEncoded = '/v1/mint/quote/bolt11/quote123?b=2&a=1&q=a+b';
    expect(
      verifyTransactionInputWitness(requestDigest(METHOD, reEncoded, BODY), SECRET, WITNESS),
    ).toBe(false);
  });
});

describe('transcript input guards', () => {
  const input = { amount: 1n, keysetId: '0200', Y: '02'.padEnd(66, 'a'), C: 'aa'.repeat(48) };
  const out = { amount: 1n, keysetId: '0200', B_: 'bb'.repeat(48) };

  test('a negative amount cannot enter the transcript', () => {
    // Amount.from refuses first; the transcript's own guard is defense-in-depth behind it.
    expect(() =>
      buildTransactionTranscript({
        proofInputs: [{ ...input, amount: -1n }],
        blindedOutputs: [out],
      }),
    ).toThrow(/>= 0|non-negative/);
  });

  test('a repeated output B_ is refused, whatever its amount', () => {
    expect(() =>
      buildTransactionTranscript({
        proofInputs: [input],
        blindedOutputs: [out, { ...out, amount: 2n }],
      }),
    ).toThrow('repeats a blinded output');
  });

  test('a repeat spelled in another hex case is still a repeat', () => {
    expect(() =>
      buildTransactionTranscript({
        proofInputs: [input],
        blindedOutputs: [out, { ...out, B_: out.B_.toUpperCase() }],
      }),
    ).toThrow('repeats a blinded output');
    expect(() =>
      buildTransactionTranscript({
        proofInputs: [input, { ...input, Y: input.Y.toUpperCase() }],
        blindedOutputs: [out],
      }),
    ).toThrow('repeats a proof input');
  });

  test('a repeated melt quote id is refused', () => {
    const quote = { amount: 1n, quoteId: 'q1' };
    expect(() =>
      buildTransactionTranscript({
        proofInputs: [input],
        meltQuoteOutputs: [quote, { ...quote, amount: 2n }],
      }),
    ).toThrow('repeats a melt quote output');
    // Distinct quotes and outputs still build.
    expect(
      buildTransactionTranscript({
        proofInputs: [input],
        blindedOutputs: [out, { ...out, B_: 'cc'.repeat(48) }],
        meltQuoteOutputs: [quote, { ...quote, quoteId: 'q2' }],
      }).length,
    ).toBeGreaterThan(0);
  });

  test('an empty quote id is refused', () => {
    expect(() =>
      buildTransactionTranscript({
        proofInputs: [input],
        blindedOutputs: [out],
        meltQuoteOutputs: [{ amount: 1n, quoteId: '' }],
      }),
    ).toThrow(/non-empty/);
  });

  test('request transcripts need a method and a target', () => {
    expect(() => buildRequestTranscript('', '/x', new Uint8Array())).toThrow(/method and a target/);
    expect(() => buildRequestTranscript('GET', '', new Uint8Array())).toThrow(
      /method and a target/,
    );
  });

  test('signTransactionInput refuses a digest that is not 32 bytes', () => {
    expect(() => signTransactionInput(new Uint8Array(31), hexToBytes('11'.repeat(32)))).toThrow(
      /32 bytes/,
    );
  });

  test('witness verification returns false for a secret that is not on the curve', () => {
    const witness = JSON.stringify({ signatures: ['ab'.repeat(64)] });
    // x = 0 and x >= p both fail closed, whether the library reports or throws.
    expect(verifyTransactionInputWitness(new Uint8Array(32), `02${'00'.repeat(32)}`, witness)).toBe(
      false,
    );
    expect(verifyTransactionInputWitness(new Uint8Array(32), `02${'ff'.repeat(32)}`, witness)).toBe(
      false,
    );
  });

  test('recoverNutrootSecretKeys scans up to and including maxCounter', async () => {
    const { seed_hex, keyset_id, outputs } = vectors.nut13_v3;
    const last = outputs[outputs.length - 1];
    const at = Number(last.counter);
    const scan = (maxCounter: number) =>
      recoverNutrootSecretKeys(hexToBytes(seed_hex), keyset_id, [last.secret], maxCounter);
    expect((await scan(at)).get(last.secret)).toBe(last.secret_key);
    expect((await scan(at - 1)).size).toBe(0);
  });

  test('recoverNutrootSecretKeys guards its keyset and scan bound', async () => {
    const seed = seed64('seed');
    await expect(recoverNutrootSecretKeys(seed, `00${'11'.repeat(32)}`, [], 4)).rejects.toThrow(
      /v3 keyset/,
    );
    const bls = vectors.nut13_v3.keyset_id;
    await expect(recoverNutrootSecretKeys(seed, bls, [], -1)).rejects.toThrow(/maxCounter/);
    await expect(recoverNutrootSecretKeys(seed, bls, [], 1.5)).rejects.toThrow(/maxCounter/);
    await expect(recoverNutrootSecretKeys(seed, bls, [], (1 << 20) + 1)).resolves.toEqual(
      new Map(),
    );
    await expect(
      recoverNutrootSecretKeys(seed, bls, [], Number.MAX_SAFE_INTEGER + 1),
    ).rejects.toThrow(/maxCounter/);
  });

  test('recoverNutrootSecretKeys stays responsive and stops on abort during a long scan', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    // A secret no counter derives, so only the abort can end a scan this long.
    const scan = recoverNutrootSecretKeys(
      seed64('seed'),
      vectors.nut13_v3.keyset_id,
      ['02'.padEnd(66, 'f')],
      Number.MAX_SAFE_INTEGER,
      { signal: controller.signal },
    );
    await expect(scan).rejects.toBeInstanceOf(CallerAbortError);
  });
});

describe('input uniqueness (vectors)', () => {
  test('a repeated proof or quote input refuses to serialize', () => {
    const swap = fromVectorTx(tv.swap.tx);
    expect(() =>
      buildTransactionTranscript({
        ...swap,
        proofInputs: [...swap.proofInputs!, swap.proofInputs![0]],
      }),
    ).toThrow(/repeats a proof/);
    const mint = fromVectorTx(tv.mint.tx);
    expect(() =>
      buildTransactionTranscript({
        ...mint,
        mintQuoteInputs: [...mint.mintQuoteInputs!, mint.mintQuoteInputs![0]],
      }),
    ).toThrow(/repeats a mint quote/);
  });

  test('a mint quote input needs its 33-byte lock key', () => {
    const mint = fromVectorTx(tv.mint.tx);
    expect(() =>
      buildTransactionTranscript({
        ...mint,
        mintQuoteInputs: [{ ...mint.mintQuoteInputs![0], lockKey: 'zz' }],
      }),
    ).toThrow(/lock key/);
  });

  test('a blinded output needs its B_ as hex', () => {
    const swap = fromVectorTx(tv.swap.tx);
    for (const B_ of ['', 'zz']) {
      expect(() =>
        buildTransactionTranscript({
          ...swap,
          blindedOutputs: [{ ...swap.blindedOutputs![0], B_ }],
        }),
      ).toThrow(/B_ must be hex/);
    }
  });

  test('the mint quote input derives its digest from its own container', () => {
    const { quotes } = transactionInputs(fromVectorTx(tv.mint.tx));
    const context = quotes.get(tv.mint.tx.mint_quote_inputs[0].quote_id)!;
    expect(bytesToHex(sha256(context.inputContainer))).toBe(tv.mint.input_id);
    expect(bytesToHex(context.digest)).toBe(tv.mint.input_digest);
  });
});
