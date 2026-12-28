// Minimal types to avoid importing the whole wallet, keeps this module independent
import { failIf, failIfNullish, type Logger, NULL_LOGGER, measureTime } from '../logger';
import { Amount, type AmountLike } from '../model/Amount';
import { CTSError } from '../model/Errors';
import type { Proof, ProofLike } from '../model/types/proof';
import { normalizeProofAmounts } from '../utils';

import { type KeyChain } from './KeyChain';
import { type SendResponse } from './types';

export type SelectProofs = (
  proofs: ProofLike[],
  amountToSelect: AmountLike,
  keyChain: KeyChain,
  includeFees?: boolean,
  exactMatch?: boolean,
  logger?: Logger,
) => SendResponse;

export function selectProofsRGLI(
  proofs: ProofLike[],
  amountToSelect: AmountLike,
  keyChain: KeyChain,
  includeFees: boolean = false,
  exactMatch: boolean = false,
  _logger: Logger = NULL_LOGGER,
): SendResponse {
  const normalizedProofs = normalizeProofAmounts(proofs);
  const targetAmount = Amount.from(amountToSelect);
  const targetAmountBig = targetAmount.toBigInt();

  // Init vars
  const MAX_TRIALS = 60; // 40-80 is optimal (per RGLI paper)
  const MAX_TIMEMS = 1000; // Halt new trials if over time (in ms)
  const MAX_P2SWAP = 5000; // Max number of Phase 2 improvement swaps
  const timer = measureTime(); // start the clock
  let bestSubset: ProofWithFee[] | null = null;
  let bestDelta: bigint | null = null; // null = no valid solution yet
  let bestAmount = 0n;
  let bestFeePPK = 0n;

  /**
   * Helper Functions.
   */
  // Caches proof amount (bigint) and fee
  interface ProofWithFee {
    proof: Proof;
    amountBig: bigint; // proof.amount.toBigInt()
    exFee: bigint;
    ppkfee: bigint;
  }
  // Looks up fee for a proof. Foreign-unit proofs are bearer value in another
  // asset, so they must never be selectable against a target in this unit.
  // Unit check follows the lookup, so an unknown id still reports as such.
  const feeForProof = (proof: Proof): bigint => {
    let fee: number;
    try {
      fee = keyChain.getKeyset(proof.id).fee;
    } catch (e) {
      const message = `Could not get fee. No keyset found for keyset id: ${proof.id}`;
      _logger.error(message, {
        error: e,
        keychain: keyChain.getKeysets(),
      });
      throw new CTSError(message, { cause: e });
    }
    failIf(
      !keyChain.isUnitKeyset(proof.id),
      `Proof has unrecognised keyset. '${proof.id}' is not a keyset for this wallet unit`,
      _logger,
      { id: proof.id },
    );
    return BigInt(fee);
  };
  // Calculate net amount after fees (single ceil over the whole set)
  const sumExFees = (amount: bigint, feePPK: bigint): bigint => {
    return amount - (includeFees ? (feePPK + 999n) / 1000n : 0n);
  };
  // Shuffle array for randomization
  const shuffleArray = <T>(array: T[]): T[] => {
    const shuffled = [...array];
    for (let i = shuffled.length - 1; i > 0; i--) {
      // Stryker disable next-line ArithmeticOperator: any in-range index yields a valid permutation; the shuffle need not be uniform
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  };
  // Performs a binary search on a sorted (ascending) array of ProofWithFee objects by exFee.
  // If lessOrEqual=true, returns the rightmost index where exFee <= value
  // If lessOrEqual=false, returns the leftmost index where exFee >= value
  const binarySearchIndex = (
    arr: ProofWithFee[],
    value: bigint,
    lessOrEqual: boolean,
  ): number | null => {
    let left = 0,
      right = arr.length - 1,
      result: number | null = null;
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const midValue = arr[mid].exFee;
      if (lessOrEqual ? midValue <= value : midValue >= value) {
        result = mid;
        if (lessOrEqual) left = mid + 1;
        else right = mid - 1;
      } else {
        if (lessOrEqual) right = mid - 1;
        else left = mid + 1;
      }
    }
    return lessOrEqual ? result : left < arr.length ? left : null;
  };
  // Insert into array of ProofWithFee objects sorted by exFee
  const insertSorted = (arr: ProofWithFee[], obj: ProofWithFee): void => {
    const value = obj.exFee;
    let left = 0,
      right = arr.length;
    while (left < right) {
      const mid = Math.floor((left + right) / 2);
      if (arr[mid].exFee < value) left = mid + 1;
      else right = mid;
    }
    arr.splice(left, 0, obj);
  };
  // "Delta" is the excess over amountToSend including fees, scaled by 1000 so the
  // ppk tiebreaker (favour lower-fee keysets) stays in integers
  // NB: Solutions under amountToSend are invalid (delta: null)
  const calculateDelta = (amount: bigint, feePPK: bigint): bigint | null => {
    const netSum = sumExFees(amount, feePPK);
    if (netSum < targetAmountBig) return null; // no good
    return 1000n * amount + feePPK - 1000n * targetAmountBig;
  };

  /**
   * Pre-processing.
   */
  let totalAmount = 0n;
  let totalFeePPK = 0n;
  // A proof is bearer value redeemable once, so we can't have duplicates.
  const seen = new Set<string>();
  const proofWithFees = normalizedProofs.map((p, i) => {
    failIf(
      seen.has(p.secret),
      `Duplicate proof at index ${i}: each proof may appear only once`,
      _logger,
      { index: i },
    );
    seen.add(p.secret);
    const ppkfee = feeForProof(p);
    const amountBig = p.amount.toBigInt();
    // Floor the proof's own fee: keeps exFee an integer sort key, and the economical
    // filter decides identically (amount > floor(ppk/1000) iff 1000 * amount > ppk);
    // set-level fee accounting (sumExFees) is untouched
    const exFee = includeFees ? amountBig - ppkfee / 1000n : amountBig;
    const obj = { proof: p, amountBig, exFee, ppkfee };
    // Sum all economical proofs (filtered below)
    if (!includeFees || exFee > 0n) {
      totalAmount += amountBig;
      totalFeePPK += ppkfee;
    }
    return obj;
  });

  // Filter uneconomical proofs (totals computed above)
  let spendableProofs = includeFees ? proofWithFees.filter((obj) => obj.exFee > 0n) : proofWithFees;

  // Sort by exFee ascending
  spendableProofs.sort((a, b) => (a.exFee < b.exFee ? -1 : a.exFee > b.exFee ? 1 : 0));

  // Remove proofs too large to be useful and adjust totals
  // Both bounds sit at amountToSend + 1: exFee floors the proof's own fee while the
  // real fee ceils once per selection, so the net can sit up to a sat below exFee.
  // A 6 sat proof at 500ppk has exFee 6 yet nets 5, so it neither matches a target
  // of 6 exactly nor covers it as the pool's largest candidate
  // Exact Match: Keep proofs where exFee <= amountToSend + 1
  // Close Match: Keep proofs where exFee <= nextBiggerExFee
  if (spendableProofs.length > 0) {
    let endIndex;
    if (exactMatch) {
      const rightIndex = binarySearchIndex(spendableProofs, targetAmountBig + 1n, true);
      endIndex = rightIndex !== null ? rightIndex + 1 : 0;
    } else {
      const biggerIndex = binarySearchIndex(spendableProofs, targetAmountBig + 1n, false);
      if (biggerIndex !== null) {
        const nextBiggerExFee = spendableProofs[biggerIndex].exFee;
        const rightIndex = binarySearchIndex(spendableProofs, nextBiggerExFee, true);
        failIfNullish(rightIndex, 'Unexpected null rightIndex in binary search', _logger);
        endIndex = rightIndex + 1;
      } else {
        // Keep all proofs if all exFee < amountToSend
        endIndex = spendableProofs.length;
      }
    }
    // Adjust totals for removed proofs
    for (let i = endIndex; i < spendableProofs.length; i++) {
      totalAmount -= spendableProofs[i].amountBig;
      totalFeePPK -= spendableProofs[i].ppkfee;
    }
    spendableProofs = spendableProofs.slice(0, endIndex);
  }

  // Validate using precomputed totals
  const totalNetSum = sumExFees(totalAmount, totalFeePPK);
  if (targetAmount.isZero() || targetAmountBig > totalNetSum) {
    return { keep: normalizedProofs, send: [] };
  }

  // Max acceptable amount for non-exact matches (close-match overage tolerance is zero)
  const maxOverAmount = targetAmountBig < totalNetSum ? targetAmountBig : totalNetSum;

  /**
   * RGLI algorithm: Runs multiple trials (up to MAX_TRIALS) Each trial starts with randomized
   * greedy subset (S) and then tries to improve that subset to get a valid solution. NOTE: Fees are
   * dynamic, based on number of proofs (PPK), so we perform all calculations based on net amounts.
   */
  for (let trial = 0; trial < MAX_TRIALS; trial++) {
    // PHASE 1: Randomized Greedy Selection
    // Add proofs up to target amount (after adjusting for fees)
    // for exact match or the first amount over target otherwise
    const S: ProofWithFee[] = [];
    let amount = 0n;
    let feePPK = 0n;
    for (const obj of shuffleArray(spendableProofs)) {
      const newAmount = amount + obj.amountBig;
      const newFeePPK = feePPK + obj.ppkfee;
      const netSum = sumExFees(newAmount, newFeePPK);
      if (exactMatch && netSum > targetAmountBig) break;
      S.push(obj);
      amount = newAmount;
      feePPK = newFeePPK;
      if (netSum >= targetAmountBig) break;
    }

    // PHASE 2: Local Improvement
    // Examine all the amounts found in the first phase, and find the
    // amount not in the current solution (others), which would get us
    // closest to the amountToSend.

    // Calculate the "others" array (note: spendableProofs is sorted ASC)
    // Using set.has() for filtering gives faster lookups: O(n+m)
    // Using array.includes() would be way slower: O(n*m)
    const SSet = new Set(S);
    const others = spendableProofs.filter((obj) => !SSet.has(obj));
    // Generate a random order for accessing the trial subset ('S')
    const indices = shuffleArray(Array.from({ length: S.length }, (_, i) => i)).slice(
      0,
      MAX_P2SWAP,
    );
    for (const i of indices) {
      // Exact or acceptable close match solution found?
      const netSum = sumExFees(amount, feePPK);
      if (
        netSum === targetAmountBig ||
        (!exactMatch && netSum >= targetAmountBig && netSum <= maxOverAmount)
      ) {
        break;
      }

      // Get details for proof being replaced (objP), and temporarily
      // calculate the subset amount/fee with that proof removed.
      const objP = S[i];
      const tempAmount = amount - objP.amountBig;
      const tempFeePPK = feePPK - objP.ppkfee;
      const tempNetSum = sumExFees(tempAmount, tempFeePPK);
      const target = targetAmountBig - tempNetSum;

      // Find a better replacement proof (objQ) and swap it in
      // Exact match can only replace larger to close on the target
      // Close match can replace larger or smaller as needed, but will
      // not replace larger unless it closes on the target
      let qIndex = binarySearchIndex(others, target, exactMatch);
      // exFee can overstate a proof's net by a unit, so a close match checks the real
      // net and takes the next proof up when the first would leave the set short
      if (!exactMatch && qIndex !== null) {
        const objQ = others[qIndex];
        const netSumQ = sumExFees(tempAmount + objQ.amountBig, tempFeePPK + objQ.ppkfee);
        if (netSumQ < targetAmountBig) qIndex = binarySearchIndex(others, target + 1n, false);
      }
      if (qIndex !== null) {
        const objQ = others[qIndex];
        if (!exactMatch || objQ.exFee > objP.exFee) {
          if (target >= 0n || objQ.exFee <= objP.exFee) {
            S[i] = objQ;
            amount = tempAmount + objQ.amountBig;
            feePPK = tempFeePPK + objQ.ppkfee;
            others.splice(qIndex, 1);
            insertSorted(others, objP);
          }
        }
      }
    }
    // Update best solution
    const delta = calculateDelta(amount, feePPK);
    if (delta !== null && (bestDelta === null || delta < bestDelta)) {
      _logger.debug(
        `selectProofsToSend: best solution found in trial #${trial} - amount: ${amount}, delta: ${delta}`,
      );
      bestSubset = [...S].sort((a, b) => (b.exFee < a.exFee ? -1 : b.exFee > a.exFee ? 1 : 0)); // copy & sort desc
      bestDelta = delta;
      bestAmount = amount;
      bestFeePPK = feePPK;

      // "PHASE 3": Final check to make sure we haven't overpaid fees
      // and see if we can improve the solution. This is an adaptation
      // to the original RGLI, which helps us identify close match and
      // optimal fee solutions more consistently
      const tempS = [...bestSubset]; // copy
      while (tempS.length > 1 && bestDelta > 0n) {
        const objP = tempS.pop() as ProofWithFee;
        const tempAmount = amount - objP.amountBig;
        const tempFeePPK = feePPK - objP.ppkfee;
        const tempDelta = calculateDelta(tempAmount, tempFeePPK);
        if (tempDelta === null) break;
        if (tempDelta < bestDelta) {
          bestSubset = [...tempS];
          bestDelta = tempDelta;
          bestAmount = tempAmount;
          bestFeePPK = tempFeePPK;
          amount = tempAmount;
          feePPK = tempFeePPK;
        }
      }
    }
    // Check if solution is acceptable
    if (bestSubset && bestDelta !== null) {
      const bestSum = sumExFees(bestAmount, bestFeePPK);
      if (
        bestSum === targetAmountBig ||
        (!exactMatch && bestSum >= targetAmountBig && bestSum <= maxOverAmount)
      ) {
        break;
      }
    }
    // Time limit reached?
    if (timer.elapsed() > MAX_TIMEMS) {
      failIf(
        exactMatch,
        'Proof selection took too long. Try again with a smaller proof set.',
        _logger,
      );
      _logger.warn('Proof selection took too long. Returning best selection so far.');
      break;
    }
  }
  // Return Result
  if (bestSubset && bestDelta !== null) {
    const bestProofs = bestSubset.map((obj) => obj.proof);
    const bestSubsetSet = new Set(bestProofs);
    const keep = normalizedProofs.filter((p) => !bestSubsetSet.has(p));
    _logger.info(`Proof selection took ${timer.elapsed()}ms`);
    return { keep, send: bestProofs };
  }
  return { keep: normalizedProofs, send: [] };
}

/**
 * Keyset-rotation-aware proof selection. Wraps {@link selectProofsRGLI}.
 *
 * @remarks
 * Prefers stale keysets (base64 first, then older versions, inactive before active),
 * force-including whole stale buckets, dust and all, so balances rotate onto the current keyset.
 * Falls back to plain RGLI when the biased attempt has no solution.
 */
export function selectProofsRotating(
  proofs: ProofLike[],
  amountToSelect: AmountLike,
  keyChain: KeyChain,
  includeFees: boolean = false,
  exactMatch: boolean = false,
  _logger: Logger = NULL_LOGGER,
): SendResponse {
  const normalizedProofs = normalizeProofAmounts(proofs);
  const targetAmount = Amount.from(amountToSelect);
  const target = targetAmount.toBigInt();

  // Net sum under unified fee arithmetic (single ceil over the whole set) Bigint not Amount because dust proofs
  // can netOf() negative (eg: 1 sat proof at 2000ppk).
  const netOf = (gross: bigint, ppk: bigint): bigint =>
    gross - (includeFees ? (ppk + 999n) / 1000n : 0n);
  // Partition the full set around a chosen send subset (proof secrets are unique)
  const toSendResponse = (send: Proof[]): SendResponse => {
    const sendSet = new Set(send.map((p) => p.secret));
    return { keep: normalizedProofs.filter((p) => !sendSet.has(p.secret)), send };
  };

  // Bucket by staleness: version rank (base64 = 0, else first id byte + 1), with
  // inactive before active within a version. Lower keys are staler.
  // Duplicates would both inflate the bucket totals and break the keep/send
  // partition below, which identifies proofs by secret.
  const seen = new Set<string>();
  const buckets = new Map<number, { proofs: Proof[]; gross: bigint; ppk: bigint }>();
  for (const [i, p] of normalizedProofs.entries()) {
    failIf(
      seen.has(p.secret),
      `Duplicate proof at index ${i}: each proof may appear only once`,
      _logger,
      { index: i },
    );
    seen.add(p.secret);
    const ks = keyChain.getKeyset(p.id); // throws for unknown keyset ids
    failIf(
      !keyChain.isUnitKeyset(p.id),
      `Proof has unrecognised keyset. '${p.id}' is not a keyset for this wallet unit`,
      _logger,
      { id: p.id },
    );
    const rank = ks.hasHexId ? parseInt(p.id.slice(0, 2), 16) + 1 : 0;
    const key = rank * 2 + (ks.isActive ? 1 : 0);
    const bucket = buckets.get(key) ?? { proofs: [], gross: 0n, ppk: 0n };
    bucket.proofs.push(p);
    bucket.gross += p.amount.toBigInt();
    bucket.ppk += BigInt(ks.fee);
    buckets.set(key, bucket);
  }
  const order = [...buckets.keys()].sort((a, b) => a - b);

  // Fast path: nothing to rotate
  if (targetAmount.isZero() || order.length <= 1) {
    return selectProofsRGLI(
      normalizedProofs,
      targetAmount,
      keyChain,
      includeFees,
      exactMatch,
      _logger,
    );
  }

  // Walk stalest first, forcing whole buckets while the running net stays below target
  const forced: Proof[] = [];
  let fGross = 0n;
  let fPpk = 0n;
  let i = 0;
  for (; i < order.length; i++) {
    const b = buckets.get(order[i])!;
    const candidateNet = netOf(fGross + b.gross, fPpk + b.ppk);
    if (candidateNet > target) break; // boundary bucket (we will RGLI this one)
    // the whole bucket is needed: add all its proofs and continue to next bucket
    // push singly: spreading a huge bucket into push() can overflow the call stack
    for (const q of b.proofs) forced.push(q);
    fGross += b.gross;
    fPpk += b.ppk;
    if (candidateNet === target) return toSendResponse(forced); // forced buckets cover it exactly
  }

  // Delegate the residual to RGLI: boundary bucket first, then boundary plus fresher
  // The walk forced buckets only while strictly below target (equality returned
  // early), so the residual handed to RGLI is always at least 1
  if (i < order.length) {
    const residual = target - netOf(fGross, fPpk);
    const boundary = buckets.get(order[i])!.proofs;
    const fresher = order.slice(i + 1).flatMap((k) => buckets.get(k)!.proofs);
    const pools = fresher.length ? [boundary, boundary.concat(fresher)] : [boundary];
    for (const pool of pools) {
      let attempt: SendResponse;
      try {
        attempt = selectProofsRGLI(pool, residual, keyChain, includeFees, exactMatch, _logger);
      } catch (error) {
        _logger.debug('selectProofsRotating: biased attempt failed', { error });
        continue; // exact match timed out on a biased pool; widen or fall back
      }
      if (attempt.send.length === 0) continue;
      // Splitting forced/residual can overstate fees by one, so verify the merged
      // solution with a single ceil before accepting it
      let mergedGross = fGross;
      let mergedPpk = fPpk;
      for (const p of attempt.send) {
        mergedGross += p.amount.toBigInt();
        mergedPpk += BigInt(keyChain.getKeyset(p.id).fee);
      }
      const mergedNet = netOf(mergedGross, mergedPpk);
      if (exactMatch ? mergedNet === target : mergedNet >= target) {
        return toSendResponse(forced.concat(attempt.send));
      }
    }
  }

  // No biased solution, or every bucket forced without covering the target: plain RGLI
  return selectProofsRGLI(
    normalizedProofs,
    targetAmount,
    keyChain,
    includeFees,
    exactMatch,
    _logger,
  );
}
