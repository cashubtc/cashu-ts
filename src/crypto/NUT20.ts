import { numberToBytesBE } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import { Amount } from '../model/Amount';
import { type SerializedBlindedMessage } from '../model/types';
import { minimalBytesBE } from '../utils/bytes';

import { schnorrSignDigest, schnorrVerifyDigest } from './core';
import { mintQuoteLookupDigest, type MintQuoteLookup } from './transcript';

// Domain-separation tag.
const MINT_QUOTE_SIG_DST = utf8ToBytes('Cashu_MintQuoteSig_v1');

/**
 * Mint-quote signature message per the amended NUT-20 (cashubtc/nuts#375): domain-separated and
 * length-framed, shared by NUT-20 single and NUT-29 batch minting.
 */
function constructMessage(quote: string, blindedMessages: SerializedBlindedMessage[]): Uint8Array {
  // Stream into the digest rather than concat-then-hash: spreading the per-output chunks into
  // concatBytes(...) would hit V8's argument-count limit on large batches.
  const transcript = sha256.create();
  transcript.update(MINT_QUOTE_SIG_DST);
  const quoteBytes = utf8ToBytes(quote);
  transcript.update(numberToBytesBE(quoteBytes.length, 4));
  transcript.update(quoteBytes);
  for (const blindedMessage of blindedMessages) {
    // Amount.from defensively normalizes a raw JSON number/string (Amount passes through).
    const amountBytes = minimalBytesBE(Amount.from(blindedMessage.amount).toBigInt());
    transcript.update(numberToBytesBE(amountBytes.length, 4));
    transcript.update(amountBytes);
    const pointBytes = hexToBytes(blindedMessage.B_);
    transcript.update(numberToBytesBE(pointBytes.length, 4));
    transcript.update(pointBytes);
  }
  return transcript.digest();
}

/**
 * Legacy mint-quote signature message: `quote || B_0 || … || B_(n-1)`, hex strings concatenated as
 * UTF-8. Kept for mints that predate cashubtc/nuts#375 TODO: Remove legacy message support.
 */
function constructLegacyMessage(
  quote: string,
  blindedMessages: SerializedBlindedMessage[],
): Uint8Array {
  let message = quote;
  for (const blindedMessage of blindedMessages) {
    message += blindedMessage.B_;
  }
  return sha256(utf8ToBytes(message));
}

// NUT-20 quote pubkeys are compressed 33-byte SEC1 (66 hex chars). Types are erased for JS
// callers, so a value from JSON must fail closed rather than throw on the length read.
function isCompressedPubkey(pubkey: string): boolean {
  return typeof pubkey === 'string' && pubkey.length === 66;
}

/**
 * The NUT-20 digest a locked quote's key signs, for signers that hold the key elsewhere.
 */
export function mintQuoteDigest(
  quote: string,
  blindedMessages: SerializedBlindedMessage[],
): Uint8Array {
  return constructMessage(quote, blindedMessages);
}

export function signMintQuote(
  privkey: string,
  quote: string,
  blindedMessages: SerializedBlindedMessage[],
): string {
  return schnorrSignDigest(constructMessage(quote, blindedMessages), privkey);
}

export function verifyMintQuoteSignature(
  pubkey: string,
  quote: string,
  blindedMessages: SerializedBlindedMessage[],
  signature: string,
): boolean {
  if (!isCompressedPubkey(pubkey)) return false;
  // Malformed outputs (negative amount, bad hex B_) must verify as false, not throw: these
  // functions take untrusted input and the boolean contract mirrors schnorrVerifyDigest's
  // own error swallowing.
  try {
    return schnorrVerifyDigest(signature, constructMessage(quote, blindedMessages), pubkey);
  } catch {
    return false;
  }
}

export function signMintQuoteLegacy(
  privkey: string,
  quote: string,
  blindedMessages: SerializedBlindedMessage[],
): string {
  return schnorrSignDigest(constructLegacyMessage(quote, blindedMessages), privkey);
}

export function verifyMintQuoteSignatureLegacy(
  pubkey: string,
  quote: string,
  blindedMessages: SerializedBlindedMessage[],
  signature: string,
): boolean {
  if (!isCompressedPubkey(pubkey)) return false;
  // See verifyMintQuoteSignature: malformed input must verify as false rather than throw
  // past schnorrVerifyDigest's try/catch.
  try {
    return schnorrVerifyDigest(signature, constructLegacyMessage(quote, blindedMessages), pubkey);
  } catch {
    return false;
  }
}

/**
 * Signs a mint quote lookup with one of its lock keys (draft mint quote lookup NUT).
 *
 * @remarks
 * Every key in `lookup.pubkeys` signs the same message, so call this once per key with the same
 * `lookup`.
 * @throws If the lookup is malformed, eg a repeated or invalid pubkey.
 * @experimental Implements a draft NUT; no released mint supports it yet.
 */
export function signMintQuoteLookup(privkey: string, lookup: MintQuoteLookup): string {
  return schnorrSignDigest(mintQuoteLookupDigest(lookup), privkey);
}

/**
 * Verifies one key's mint quote lookup signature. Malformed input returns false, never throws.
 *
 * @remarks
 * False when `pubkey` is not one of `lookup.pubkeys`.
 * @experimental Implements a draft NUT; no released mint supports it yet.
 */
export function verifyMintQuoteLookupSignature(
  pubkey: string,
  lookup: MintQuoteLookup,
  signature: string,
): boolean {
  if (!isCompressedPubkey(pubkey)) return false;
  // See verifyMintQuoteSignature: malformed input must verify as false rather than throw.
  try {
    const key = pubkey.toLowerCase();
    if (!lookup.pubkeys.some((candidate) => candidate.toLowerCase() === key)) return false;
    return schnorrVerifyDigest(signature, mintQuoteLookupDigest(lookup), pubkey);
  } catch {
    return false;
  }
}
