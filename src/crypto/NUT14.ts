import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';

import { type Logger, NULL_LOGGER } from '../logger';
import { CTSError } from '../model/Errors';
import { type HTLCWitness, type Proof, type ProofLike } from '../model/types';

import { type DigestInput } from './core';
import { assertSecretKind, createSecret, type Secret, getDataField, getSecretKind } from './NUT10';
import {
  normalizeHashlock,
  normalizeKeyTags,
  type P2PKVerificationResult,
  parseP2PKSecret,
  parseWitnessData,
  verifyP2PKSpendingConditions,
} from './NUT11';

// ------------------------------
// NUT-14 Secrets
// ------------------------------

/**
 * Create an HTLC secret.
 *
 * @remarks
 * Use `createHTLCHash()` for hash creation.
 * @param hash - The HTLC hash to add to Secret.data (64 hex characters, stored lowercase).
 * @param tags - Optional. Additional P2PK tags.
 * @throws If the hash is not a 64-character hex string, or a key in a `pubkeys` or `refund` tag is
 *   not a compressed secp256k1 point.
 */
export function createHTLCsecret(hash: string, tags?: string[][]): string {
  return createSecret('HTLC', normalizeHashlock(hash), normalizeKeyTags(tags));
}

/**
 * Parse an HTLC Secret and validate NUT-10 shape and NUT-11 tag-level constraints.
 *
 * @param secret - The Proof secret.
 * @returns Secret object.
 * @throws If the secret is oversized or malformed, or is not an HTLC.
 */
export function parseHTLCSecret(secret: string | Secret): Secret {
  return assertSecretKind('HTLC', parseP2PKSecret(secret));
}

// ------------------------------
// Creating and Verifying Hashes
// ------------------------------

/**
 * Create an HTLC hash/preimage pair.
 *
 * @param preimage - Optional. Preimage to use (Default: random preimage)
 * @returns Hash and preimage pair.
 * @throws If the preimage supplied is not a 64-char hex string.
 */
export function createHTLCHash(preimage?: string): { hash: string; preimage: string } {
  const hasPreimage = preimage !== undefined;
  if (hasPreimage && !/^[0-9a-f]{64}$/i.test(preimage)) {
    throw new CTSError('Preimage must be a 64 character hexadecimal string (32 bytes).');
  }
  // Create hash
  const piBytes = hasPreimage ? hexToBytes(preimage) : randomBytes(32);
  const hash = bytesToHex(sha256(piBytes));
  return { hash, preimage: bytesToHex(piBytes) };
}

/**
 * Verify an HTLC hash/preimage pair.
 *
 * @param preimage - A 64-character hexadecimal string. A malformed value returns `false`.
 * @param hash - A 64-character hexadecimal string.
 * @returns True if preimage calculates the same hash, False otherwise.
 */
export function verifyHTLCHash(preimage: string, hash: string): boolean {
  try {
    return createHTLCHash(preimage).hash === normalizeHashlock(hash);
  } catch {
    // A malformed preimage can't match; return false rather than letting
    // createHTLCHash throw (it still validates input on the creation path).
    return false;
  }
}

/**
 * Verify HTLC spending conditions for a single input.
 *
 * Two spending paths are available:
 *
 * 1. Hashlock path: Preimage + signatures from the main pubkeys (always valid)
 * 2. Refund path: signatures from refund pubkeys (only valid after locktime)
 *
 * In addition, if the lock has expired and no refund keys are present, the proof is considered
 * unlocked and spendable without witness signatures.
 *
 * @remarks
 * Returns a detailed P2PKVerificationResult showing the conditions. If you just want a boolean
 * result, use isHTLCSpendAuthorised().
 * @param proof - The Proof to check.
 * @param logger - Optional logger (default: NULL_LOGGER)
 * @param digest - Optional. The 32-byte digest to verify (SIG_ALL only; ignored otherwise)
 * @returns A P2PKVerificationResult describing the spending outcome.
 * @throws If the hashlock is malformed or verification is impossible.
 */
export function verifyHTLCSpendingConditions(
  proof: Proof,
  logger: Logger = NULL_LOGGER,
  digest?: DigestInput,
): P2PKVerificationResult {
  // Init
  let result: P2PKVerificationResult;

  const secret = parseP2PKSecret(proof.secret);
  const isHTLC = getSecretKind(secret) === 'HTLC';
  const hash = isHTLC ? getDataField(secret) : '';

  // Verify the underlying P2PK conditions. Only the hashlock (receiver)
  // pathway is HTLC-specific; the refund and unlocked outcomes are plain P2PK
  // verdicts and pass straight through.
  const p2pkResult = verifyP2PKSpendingConditions(proof, logger, digest);
  if (!isHTLC) {
    return p2pkResult; // not an HTLC proof
  }

  // Receiver pathway (NUT-14): always available to receivers — even during an
  // active locktime or with refund keys present — given the preimage plus, when
  // main pubkeys exist, their signature threshold. A hashlock-only HTLC has no
  // main keys and so no threshold, so the preimage alone authorises it.
  const hashlockOnly = p2pkResult.main.pubkeys.length === 0;

  // Keyed HTLC: the main signatures must meet the threshold (a 'MAIN' verdict).
  if (!hashlockOnly && p2pkResult.path !== 'MAIN') {
    return p2pkResult; // threshold not met: defer to the P2PK verdict
  }
  // Keyless HTLC never yields 'MAIN' (no keys to sign), so the guard above can't
  // gate it. If another pathway already authorised the spend (e.g. expired with
  // no refund keys = anyone-can-spend), keep that verdict; no preimage needed.
  if (hashlockOnly && p2pkResult.success) {
    return p2pkResult;
  }

  // From here, the receiver pathway depends solely on a valid preimage.
  const preimage = getHTLCWitnessPreimage(proof.witness);
  if (preimage && verifyHTLCHash(preimage, hash)) {
    // Authorised via the receiver pathway. A keyless HTLC carries a FAILED P2PK
    // verdict (no keys to meet a threshold), so stamp the successful MAIN result.
    result = { ...p2pkResult, success: true, path: 'MAIN' };
    logger.debug('Spending condition satisfied via hashlock (receiver) pathway', { result });
    return result;
  }

  // P2PK reports MAIN when a key sits on both paths, so an expired refund
  // threshold met by that same signature is honoured here instead.
  const { refund } = p2pkResult;
  if (refund.requiredSigners > 0 && refund.receivedSigners.length >= refund.requiredSigners) {
    result = { ...p2pkResult, success: true, path: 'REFUND' };
    logger.debug('Spending condition satisfied via refund pubkeys', { result });
    return result;
  }

  if (!preimage) {
    result = { ...p2pkResult, success: false, path: 'FAILED' };
    logger.debug('Hashlock spend failed, no preimage found', { result });
    return result;
  }

  // Preimage present but does not match the hash lock.
  result = { ...p2pkResult, success: false, path: 'FAILED' };
  logger.debug('Hashlock spend failed, wrong preimage for hash', { result });
  return result;
}

/**
 * Verify HTLC spending conditions for a single input.
 *
 * @param proof - The Proof to check.
 * @param logger - Optional logger (default: NULL_LOGGER)
 * @param digest - Optional. The 32-byte digest to verify (for SIG_ALL)
 * @returns True if spending conditions are satisfied, false otherwise.
 * @throws If verification is impossible.
 */
export function isHTLCSpendAuthorised(
  proof: Proof,
  logger: Logger = NULL_LOGGER,
  digest?: DigestInput,
): boolean {
  return verifyHTLCSpendingConditions(proof, logger, digest).success;
}

/**
 * Get preimage from a witness if present.
 *
 * @param witness From a Proof.
 * @returns Preimage if present.
 * @throws If the witness is oversized.
 */
export function getHTLCWitnessPreimage(witness: Proof['witness']): string | undefined {
  return parseWitnessData(witness)?.preimage;
}

/**
 * Puts `preimage` on the witness of every HTLC proof whose hashlock it opens.
 *
 * @remarks
 * Other proofs pass through untouched. Existing signatures are kept (entries that are not 64 bytes
 * of hex are not), and signing keeps the preimage, so this composes with {@link signP2PKProofs} in
 * either order.
 * @param proofs Proofs to stamp.
 * @param preimage 64 hex characters.
 * @throws If `preimage` is malformed, or an existing witness is oversized.
 */
export function attachHTLCPreimage<T extends ProofLike>(proofs: T[], preimage: string): T[] {
  if (!/^[0-9a-f]{64}$/i.test(preimage)) {
    throw new CTSError('Preimage must be a 64 character hexadecimal string (32 bytes).');
  }
  const hex = preimage.toLowerCase();
  return proofs.map((proof) => {
    let secret: Secret;
    try {
      secret = parseP2PKSecret(proof.secret);
    } catch {
      return proof;
    }
    if (getSecretKind(secret) !== 'HTLC' || !verifyHTLCHash(hex, getDataField(secret))) {
      return proof;
    }
    const signatures = parseWitnessData(proof.witness)?.signatures ?? [];
    const witness: HTLCWitness = { preimage: hex, ...(signatures.length && { signatures }) };
    return { ...proof, witness };
  });
}
