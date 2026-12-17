import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import { Amount, type AmountLike } from '../model/Amount';
import { CTSError } from '../model/Errors';
import { bytesToHex, hexToBytes, isValidHex, JSONInt } from '../utils';

import { taggedHash } from './core';
import { normalizeSecpPubkey } from './curve_secp';
import { hashToCurveHex, isBlsKeyset } from './curves';
import { minimalBE, readTlvRecords, tlvRecord } from './nutroot';

/**
 * Transaction transcript (NUT-00): one shared digest, one derived message per input.
 *
 * @remarks
 * `transaction_digest = SHA256(TLV stream)`; each input carries one BIP-340 signature over its
 * input digest, `tagged_hash("Cashu_TransactionInput", transaction_digest || SHA256(its own
 * container record))`. Containers: 0x11 proof input, 0x12 mint quote input, 0x21 blinded message
 * output (carrying `SHA256(B_)`), 0x22 melt quote output. Container types ascend (inputs before
 * outputs by construction); elements keep request order within their type; field streams inside are
 * ascending unique (NUT-00).
 */

export const TRANSCRIPT_REQUEST_TAG = 'Cashu_AuthorizedRequest';
export const TRANSCRIPT_INPUT_TAG = 'Cashu_TransactionInput';
export const TRANSCRIPT_LOOKUP_TAG = 'Cashu_MintQuoteLookup';

// The high nibble is the section: 0x1n inputs, 0x2n outputs, 0xFn never in a transaction.
const CONTAINER_PROOF_INPUT = 0x11;
const CONTAINER_MINT_QUOTE_INPUT = 0x12;
const CONTAINER_BLINDED_OUTPUT = 0x21;
const CONTAINER_MELT_QUOTE_OUTPUT = 0x22;
const CONTAINER_AUTHORIZED_REQUEST = 0xf1;
const CONTAINER_MINT_QUOTE_LOOKUP = 0xf2;

// A container record opens with a type byte and a 2-byte big-endian length, then its fields (NUT-00).
const CONTAINER_HEADER_LENGTH = 3;

export type TranscriptProofInput = {
  amount: bigint;
  keysetId: string;
  /**
   * `Y = hash_to_curve(secret)` hex on the keyset's curve, the value the container carries
   * (NUT-00); see {@link proofInputY}. A secret never enters a transcript.
   */
  Y: string;
  /**
   * The mint signature `C` hex (BLS G1 under v3 keysets).
   */
  C: string;
};

/**
 * How a caller names a proof input: by its secret, or by `Y` when that is what it holds.
 */
export type ProofInputName = { secret: string; Y?: undefined } | { Y: string; secret?: undefined };

export type TranscriptQuote = {
  amount: bigint;
  quoteId: string;
};

/**
 * A mint quote input: the quote, the 33-byte compressed lock key hex it is locked to, and the
 * quote's `amount_issued` before this transaction (NUT-00), so a witness authorizes one draw.
 */
export type TranscriptQuoteInput = TranscriptQuote & { lockKey: string; issued: bigint };

/**
 * A melt quote output: the quote, plus the `fee_index` the request selects when the quote offers
 * `fee_options` (NUT-30).
 */
export type TranscriptMeltQuoteOutput = TranscriptQuote & { feeIndex?: number };

export type TranscriptBlindedOutput = {
  amount: bigint;
  keysetId: string;
  /**
   * The blinded message `B_` hex (BLS G1 under v3 keysets).
   */
  B_: string;
};

export type TransactionShape = {
  proofInputs?: TranscriptProofInput[];
  mintQuoteInputs?: TranscriptQuoteInput[];
  blindedOutputs?: TranscriptBlindedOutput[];
  meltQuoteOutputs?: TranscriptMeltQuoteOutput[];
};

/**
 * Stable lookup key for one proof input's signing context.
 */
export function proofInputContextKey(input: { keysetId: string } & ProofInputName): string {
  return input.Y ?? proofInputY({ id: input.keysetId, secret: input.secret });
}

/**
 * A proof input's `Y` hex: as supplied, else the keyset's hash_to_curve of its secret.
 */
export function proofInputY(input: { id: string } & ProofInputName): string {
  if (input.Y !== undefined) return input.Y;
  if (input.secret.length === 0) {
    throw new CTSError('Transcript proof input needs a secret or its Y');
  }
  return hashToCurveHex(input.secret, input.id);
}

function amountRecord(amount: bigint): Uint8Array {
  // Normalize rather than trust the declared type: types are erased at the JS boundary, and an
  // amount that is not a bigint (an Amount instance, a decimal string) would otherwise encode to
  // different bytes, so the signature would be over a digest the mint never computes and the proof
  // would look stuck for no visible reason.
  const value = Amount.from(amount).toBigInt();
  /* v8 ignore next 3 -- unreachable: Amount.from refuses negatives first */
  if (value < 0n) {
    throw new CTSError('Transcript amount must be non-negative');
  }
  return tlvRecord(0x01, minimalBE(value));
}

/**
 * A keyset id as transcript bytes: raw bytes when it is hex, utf8 otherwise.
 *
 * @remarks
 * Legacy (pre-v1) keyset ids are base64, not hex, and a mixed transaction may carry one beside a v3
 * input. Hex-decoding unconditionally turns that into an exception rather than a transcript, so
 * such a transaction could be neither signed nor verified. Falling back to utf8 is the same rule
 * the secret already follows.
 */
function keysetIdBytes(keysetId: string): Uint8Array {
  if (keysetId.length === 0) {
    throw new CTSError('Transcript keyset id must be non-empty');
  }
  return isValidHex(keysetId) ? hexToBytes(keysetId) : utf8ToBytes(keysetId);
}

/**
 * One proof input's transcript container record (NUT-00), the bytes `inputDigest` hashes.
 */
export function proofInputContainer(input: TranscriptProofInput): Uint8Array {
  const { Y } = input;
  const keysetId = keysetIdBytes(input.keysetId);
  // Shape only: a 48-byte G1 point under a BLS keyset, a 33-byte secp256k1 point otherwise.
  const expected = isBlsKeyset(input.keysetId) ? 48 : 33;
  if (!isValidHex(Y) || Y.length !== expected * 2) {
    throw new CTSError(`Transcript proof Y must be a ${expected}-byte compressed point`);
  }
  return tlvRecord(
    CONTAINER_PROOF_INPUT,
    concatBytes(
      amountRecord(input.amount),
      tlvRecord(0x02, keysetId),
      tlvRecord(0x03, hexToBytes(Y)),
      tlvRecord(0x04, hexToBytes(input.C)),
    ),
  );
}

// Fields 01 amount and 02 quote id, shared by the mint quote input and melt quote output containers.
function quoteFields(quote: TranscriptQuote): Uint8Array {
  if (quote.quoteId.length === 0) {
    throw new CTSError('Transcript quote id must be non-empty');
  }
  return concatBytes(amountRecord(quote.amount), tlvRecord(0x02, utf8ToBytes(quote.quoteId)));
}

// The container commits the lock key, so an offline co-signer can tell which key the input needs.
function mintQuoteInputContainer(quote: TranscriptQuoteInput): Uint8Array {
  if (!isValidHex(quote.lockKey) || quote.lockKey.length !== 66) {
    throw new CTSError('Transcript mint quote input needs its 33-byte lock key');
  }
  return tlvRecord(
    CONTAINER_MINT_QUOTE_INPUT,
    concatBytes(
      quoteFields(quote),
      tlvRecord(0x03, hexToBytes(quote.lockKey)),
      tlvRecord(0x04, minimalBE(Amount.from(quote.issued).toBigInt())),
    ),
  );
}

function meltQuoteOutputContainer(quote: TranscriptMeltQuoteOutput): Uint8Array {
  if (quote.feeIndex === undefined) {
    return tlvRecord(CONTAINER_MELT_QUOTE_OUTPUT, quoteFields(quote));
  }
  if (!Number.isSafeInteger(quote.feeIndex) || quote.feeIndex < 0) {
    throw new CTSError('Transcript fee index must be a non-negative integer');
  }
  return tlvRecord(
    CONTAINER_MELT_QUOTE_OUTPUT,
    concatBytes(quoteFields(quote), tlvRecord(0x03, minimalBE(BigInt(quote.feeIndex)))),
  );
}

function blindedOutputContainer(output: TranscriptBlindedOutput): Uint8Array {
  if (!isValidHex(output.B_) || output.B_.length === 0) {
    throw new CTSError('Transcript blinded message B_ must be hex');
  }
  return tlvRecord(
    CONTAINER_BLINDED_OUTPUT,
    concatBytes(
      amountRecord(output.amount),
      tlvRecord(0x02, keysetIdBytes(output.keysetId)),
      tlvRecord(0x03, sha256(hexToBytes(output.B_))),
    ),
  );
}

/**
 * Serialize a transaction to its TLV transcript (without the domain tag).
 */
export function buildTransactionTranscript(tx: TransactionShape): Uint8Array {
  const proofs = tx.proofInputs ?? [];
  const mintQuotes = tx.mintQuoteInputs ?? [];
  const blinded = tx.blindedOutputs ?? [];
  const meltQuotes = tx.meltQuoteOutputs ?? [];
  if (proofs.length + mintQuotes.length === 0) {
    throw new CTSError('Transaction requires at least one input');
  }
  if (blinded.length + meltQuotes.length === 0) {
    throw new CTSError('Transaction requires at least one output');
  }
  // Built first so every Y and B_ is known hex before the repeat checks compare them.
  const records = [
    ...proofs.map(proofInputContainer),
    ...mintQuotes.map(mintQuoteInputContainer),
    ...blinded.map(blindedOutputContainer),
    ...meltQuotes.map(meltQuoteOutputContainer),
  ];
  // NUT-00 refuses a repeated element. Hex is compared without case, as the container bytes are.
  if (new Set(proofs.map((p) => p.Y.toLowerCase())).size !== proofs.length) {
    throw new CTSError('Transaction repeats a proof input');
  }
  if (new Set(mintQuotes.map((q) => q.quoteId)).size !== mintQuotes.length) {
    throw new CTSError('Transaction repeats a mint quote input');
  }
  if (new Set(blinded.map((o) => o.B_.toLowerCase())).size !== blinded.length) {
    throw new CTSError('Transaction repeats a blinded output');
  }
  if (new Set(meltQuotes.map((q) => q.quoteId)).size !== meltQuotes.length) {
    throw new CTSError('Transaction repeats a melt quote output');
  }
  return concatBytes(...records);
}

/**
 * The bytes the transaction digest hashes: the TLV transcript itself.
 *
 * @remarks
 * A signer handed this rather than the digest can hash it itself and check the container it is
 * asked to sign for is one of the transcript's records ({@link readTranscriptContainers}), so it can
 * never be tricked into signing some other 32 bytes.
 */
export function transactionMessage(tx: TransactionShape): Uint8Array {
  return buildTransactionTranscript(tx);
}

/**
 * Split a transcript into its top-level container records, byte for byte.
 *
 * @remarks
 * Throws unless the bytes are exactly a run of well-formed, non-empty NUT-00 containers (proof
 * input through authorized request); an event id or other opaque 32 bytes never passes.
 */
export function readTranscriptContainers(transcript: Uint8Array): Uint8Array[] {
  const records: Uint8Array[] = [];
  for (let at = 0; at < transcript.length;) {
    const type = transcript[at];
    const length = (transcript[at + 1] << 8) | transcript[at + 2];
    const end = at + CONTAINER_HEADER_LENGTH + length;
    // The high nibble is the section: 0x1n inputs, 0x2n outputs.
    const section = type >> 4;
    if ((section !== 1 && section !== 2) || length === 0 || end > transcript.length) {
      throw new CTSError('Malformed transaction transcript');
    }
    records.push(transcript.subarray(at, end));
    at = end;
  }
  if (records.length === 0) throw new CTSError('Malformed transaction transcript');
  return records;
}

/**
 * A container record's fields by type, after its header.
 *
 * @throws If the fields are not ascending and unique (NUT-00).
 */
export function readContainerFields(container: Uint8Array): Map<number, Uint8Array> {
  return new Map(
    readTlvRecords(container.subarray(CONTAINER_HEADER_LENGTH), true).map((r) => [r.type, r.value]),
  );
}

/**
 * The 32-byte shared transaction digest: `SHA256(transcript)`.
 */
export function transactionDigest(tx: TransactionShape): Uint8Array {
  return sha256(transactionMessage(tx));
}

/**
 * The message one input signs: `tagged_hash(input tag, transaction_digest || SHA256(container))`.
 */
export function inputDigest(transactionDigest: Uint8Array, container: Uint8Array): Uint8Array {
  if (transactionDigest.length !== 32) {
    throw new CTSError('Transaction digest must be 32 bytes');
  }
  return taggedHash(TRANSCRIPT_INPUT_TAG, transactionDigest, sha256(container));
}

/**
 * One input's signing context: its transcript container record and the digest it signs.
 */
export type TransactionInputContext = { inputContainer: Uint8Array; digest: Uint8Array };

/**
 * Every input's signing context, plus the shared message and digest.
 *
 * @remarks
 * `proofs` is keyed by the input's `Y` and `quotes` by quote id; the transcript builder has already
 * refused duplicates, so the keys are unique.
 */
export function transactionInputs(tx: TransactionShape): {
  transactionMessage: Uint8Array;
  transactionDigest: Uint8Array;
  proofs: Map<string, TransactionInputContext>;
  quotes: Map<string, TransactionInputContext>;
} {
  const message = transactionMessage(tx);
  const digest = sha256(message);
  const proofs = new Map<string, TransactionInputContext>();
  const quotes = new Map<string, TransactionInputContext>();
  for (const p of tx.proofInputs ?? []) {
    const inputContainer = proofInputContainer(p);
    proofs.set(p.Y, {
      inputContainer,
      digest: inputDigest(digest, inputContainer),
    });
  }
  for (const q of tx.mintQuoteInputs ?? []) {
    const inputContainer = mintQuoteInputContainer(q);
    quotes.set(q.quoteId, { inputContainer, digest: inputDigest(digest, inputContainer) });
  }
  return { transactionMessage: message, transactionDigest: digest, proofs, quotes };
}

/**
 * A proof input as a payload carries it, named by secret or by `Y` ({@link ProofInputName}).
 */
export type PayloadProofInput = { amount: AmountLike; id: string; C: string } & ProofInputName;

type PayloadShape = {
  inputs?: PayloadProofInput[];
  mintQuotes?: Array<{ quoteId: string; amount: AmountLike; lockKey: string; issued: AmountLike }>;
  outputs?: Array<{ amount: AmountLike; id: string; B_: string }>;
  meltQuote?: { quoteId: string; amount: AmountLike; feeIndex?: number };
};

/**
 * What the melt quote output commits beside the quote id (NUT-00): the quote's `amount` plus the
 * fee reserve the request selects, and the selected `fee_index` where the quote offers options.
 *
 * @remarks
 * A quote offering `fee_options` (NUT-30) needs the request's `feeIndex`; any other quote carries
 * one reserve, or none, commits no index, and refuses a `feeIndex`. The mint derives the same
 * values from its own quote state.
 */
export function meltQuoteOutput(
  quote: MeltQuoteOutputSource,
  feeIndex?: number,
): { amount: Amount; feeIndex?: number } {
  const amount = Amount.from(quote.amount);
  if (quote.fee_options?.length) {
    const option = quote.fee_options.find((o) => o.fee_index === feeIndex);
    if (feeIndex === undefined || !option) {
      throw new CTSError('A melt quote with fee options needs the selected feeIndex');
    }
    return { amount: amount.add(option.fee_reserve), feeIndex };
  }
  if (feeIndex !== undefined) {
    throw new CTSError('A feeIndex needs the melt quote fee options; pass the full quote object');
  }
  return { amount: amount.add(quote.fee_reserve ?? 0) };
}

type MeltQuoteOutputSource = {
  amount: AmountLike;
  fee_reserve?: AmountLike;
  fee_options?: Array<{ fee_index: number; fee_reserve: AmountLike }>;
};

/**
 * {@link transactionDigest} over payload wire shapes: proofs, quotes and blinded messages as the
 * request carries them, amounts in any {@link AmountLike} form.
 */
export function digestForPayload(payload: PayloadShape): Uint8Array {
  return sha256(messageForPayload(payload));
}

/**
 * A payload wire shape as a {@link TransactionShape}.
 */
function payloadToTransaction(payload: PayloadShape): TransactionShape {
  const quote = (q: { quoteId: string; amount: AmountLike }): TranscriptQuote => ({
    amount: Amount.from(q.amount).toBigInt(),
    quoteId: q.quoteId,
  });
  return {
    ...(payload.inputs && {
      proofInputs: payload.inputs.map((p) => ({
        amount: Amount.from(p.amount).toBigInt(),
        keysetId: p.id,
        Y: proofInputY(p),
        C: p.C,
      })),
    }),
    ...(payload.mintQuotes && {
      mintQuoteInputs: payload.mintQuotes.map((q) => ({
        ...quote(q),
        lockKey: q.lockKey,
        issued: Amount.from(q.issued).toBigInt(),
      })),
    }),
    ...(payload.outputs && {
      blindedOutputs: payload.outputs.map((o) => ({
        amount: Amount.from(o.amount).toBigInt(),
        keysetId: o.id,
        B_: o.B_,
      })),
    }),
    ...(payload.meltQuote && {
      meltQuoteOutputs: [{ ...quote(payload.meltQuote), feeIndex: payload.meltQuote.feeIndex }],
    }),
  };
}

/**
 * {@link transactionMessage} over payload wire shapes; see {@link digestForPayload}.
 */
export function messageForPayload(payload: PayloadShape): Uint8Array {
  return transactionMessage(payloadToTransaction(payload));
}

/**
 * {@link transactionInputs} over payload wire shapes.
 */
export function inputsForPayload(payload: PayloadShape): ReturnType<typeof transactionInputs> {
  return transactionInputs(payloadToTransaction(payload));
}

/**
 * Serialize a request to its authorized-request transcript (NUT-22).
 *
 * @remarks
 * One 0xF1 container: 01 the uppercase HTTP method, 02 the origin-form request-target as sent, 03
 * SHA256 over the exact body bytes (a request without a body hashes the empty byte string).
 */
export function buildRequestTranscript(
  method: string,
  target: string,
  body: Uint8Array,
): Uint8Array {
  if (!method || !target) {
    throw new CTSError('Request transcript requires a method and a target');
  }
  return tlvRecord(
    CONTAINER_AUTHORIZED_REQUEST,
    concatBytes(
      tlvRecord(0x01, utf8ToBytes(method.toUpperCase())),
      tlvRecord(0x02, utf8ToBytes(target)),
      tlvRecord(0x03, sha256(body)),
    ),
  );
}

/**
 * The 32-byte message a version 02 BAT witness signs (NUT-22):
 * `tagged_hash("Cashu_AuthorizedRequest", SHA256(request transcript))`.
 */
export function requestDigest(method: string, target: string, body: Uint8Array): Uint8Array {
  return taggedHash(TRANSCRIPT_REQUEST_TAG, sha256(buildRequestTranscript(method, target, body)));
}

/**
 * What a mint quote lookup signature commits to (draft mint quote lookup NUT).
 */
export type MintQuoteLookup = {
  /**
   * Payment method from the request path, eg `bolt11`.
   */
  method: string;
  /**
   * The mint's NUT-06 identity pubkey, 33-byte compressed hex.
   */
  mintPubkey: string;
  /**
   * Unix time in whole seconds, shared by every signature in the request.
   */
  timestamp: number;
  /**
   * Every queried lock key in request order, 33-byte compressed hex.
   */
  pubkeys: string[];
  /**
   * Restricts the scan to quotes with a mintable balance. Defaults to false.
   */
  onlyMintable?: boolean;
};

/**
 * Serialize a mint quote lookup to its 0xF2 container (NUT-00).
 *
 * @remarks
 * Fields: 01 method, 02 mint key, 03 timestamp, 04 the keys concatenated in request order, 05
 * `only_mintable` as one byte. Hex case never reaches the bytes.
 * @throws If a key is not a compressed secp256k1 point, a lock key repeats, or a field is
 *   malformed.
 */
export function buildMintQuoteLookupTranscript(lookup: MintQuoteLookup): Uint8Array {
  const { method, mintPubkey, timestamp, pubkeys, onlyMintable = false } = lookup;
  if (typeof method !== 'string' || method.length === 0) {
    throw new CTSError('Mint quote lookup requires a payment method');
  }
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new CTSError('Mint quote lookup timestamp must be a non-negative integer');
  }
  if (!Array.isArray(pubkeys) || pubkeys.length === 0) {
    throw new CTSError('Mint quote lookup requires at least one pubkey');
  }
  if (typeof onlyMintable !== 'boolean') {
    throw new CTSError('Mint quote lookup onlyMintable must be a boolean');
  }
  const keys = pubkeys.map(normalizeSecpPubkey);
  if (new Set(keys).size !== keys.length) {
    throw new CTSError('Mint quote lookup repeats a pubkey');
  }
  return tlvRecord(
    CONTAINER_MINT_QUOTE_LOOKUP,
    concatBytes(
      tlvRecord(0x01, utf8ToBytes(method)),
      tlvRecord(0x02, hexToBytes(normalizeSecpPubkey(mintPubkey))),
      tlvRecord(0x03, minimalBE(BigInt(timestamp))),
      tlvRecord(0x04, hexToBytes(keys.join(''))),
      tlvRecord(0x05, Uint8Array.of(onlyMintable ? 1 : 0)),
    ),
  );
}

/**
 * The 32-byte message every lookup key signs: `tagged_hash("Cashu_MintQuoteLookup", SHA256(lookup
 * container))`.
 */
export function mintQuoteLookupDigest(lookup: MintQuoteLookup): Uint8Array {
  return taggedHash(TRANSCRIPT_LOOKUP_TAG, sha256(buildMintQuoteLookupTranscript(lookup)));
}

/**
 * Key-path witness for one input: a BIP-340 signature over its input digest.
 *
 * @remarks
 * Returns the witness JSON string (`{"signatures":[hex]}`, the spec's worked-example shape). The
 * key must be the secret's key: `k` for a bare secret, `p' = k + t` for a tweaked one. NUT-22
 * request witnesses sign the request digest directly through here.
 */
export function signTransactionInput(digest: Uint8Array, secretKey: Uint8Array): string {
  if (digest.length !== 32) {
    throw new CTSError('Signing digest must be 32 bytes');
  }
  const signature = schnorr.sign(digest, secretKey);
  return JSON.stringify({ signatures: [bytesToHex(signature)] });
}

/**
 * Verify one input's key-path witness against its 33-byte secret.
 */
export function verifyTransactionInputWitness(
  digest: Uint8Array,
  secretHex: string,
  witnessJson: string,
): boolean {
  const secret = hexToBytes(secretHex);
  if (secret.length !== 33) return false;
  let signatures: unknown;
  try {
    // NUT-00: a JSON object that repeats a member name is malformed and MUST be rejected.
    const witness = JSONInt.parse(witnessJson, undefined, { strict: true }) as {
      signatures?: unknown;
    };
    // NUT-00: a verifier MUST reject a member it does not recognize, and a key-path witness
    // carries `signatures` alone: `leaf` selects the script path (NUT-10).
    if (Object.keys(witness).some((member) => member !== 'signatures')) return false;
    signatures = witness.signatures;
  } catch {
    return false;
  }
  // Exactly one entry (NUT-10): a doubled signature invalidates the witness.
  if (!Array.isArray(signatures) || signatures.length !== 1) return false;
  const sig: unknown = signatures[0];
  if (typeof sig !== 'string' || !/^[0-9a-f]{128}$/.test(sig)) return false;
  try {
    return schnorr.verify(hexToBytes(sig), digest, secret.subarray(1));
  } catch {
    return false;
  }
}
