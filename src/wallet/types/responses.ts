import type { NutrootLeaf, NutrootUnknownLeaf } from '../../crypto/nutroot';
import type { OutputDataLike } from '../../model/OutputData';
import type { MeltQuoteBaseResponse, Proof } from '../../model/types';

/**
 * Response after melting proofs.
 */
export type MeltProofsResponse<
  TQuote extends Pick<MeltQuoteBaseResponse, 'quote'> = MeltQuoteBaseResponse,
> = {
  /**
   * If false, the proofs have not been invalidated and the payment can be tried later again with
   * the same proofs.
   */
  quote: TQuote;
  /**
   * Return/change from overpaid fees. Empty when the mint defers change (async/onchain melts).
   */
  change: Proof[];
  /**
   * NUT-08 outputs retained for deferred-change recovery (onchain, NUT-23 `prefer_async`). Empty
   * when `change` is populated — no recovery needed. Otherwise pair with the polled quote's
   * `change` via `wallet.createMeltChangeProofs()`.
   */
  outputData: OutputDataLike[];
};

/**
 * Response after sending.
 */
export type SendResponse = {
  /**
   * Proofs that exceeded the needed amount.
   */
  keep: Proof[];
  /**
   * Proofs to be sent, matching the chosen amount.
   */
  send: Proof[];
  serialized?: Array<{ proof: Proof; keep: boolean }>;
};

/**
 * One disclosed leaf of a v3 proof's tree, and whether this wallet can spend through it.
 *
 * @remarks
 * Nutroot secrets 2.3 and 2.7. `keys` are the on-tree public keys the wallet can sign for, verbatim
 * or blinded; the scalars stay internal (planning and diagnostics need none). `satisfiable` is this
 * wallet's own assessment from what it holds; the mint compares an `after` leaf against its own
 * clock, so a leaf that unlocked seconds ago may still be refused.
 */
export type LeafSpendOption = {
  leafIndex: number;
  /**
   * The disclosed leaf. For a legacy NUT-11 lock this is the same shape read off the secret: the
   * main path at index 0, the refund path (if any) as an `after` leaf at index 1; `n: 0` with no
   * keys is NUT-11's anyone-after-expiry, which no nutroot tree can encode, so never serialize it.
   */
  leaf: NutrootLeaf | NutrootUnknownLeaf;
  keys: Array<{ keyIndex: number; pubkey: string; blinded: boolean }>;
  satisfiable: boolean;
  /**
   * Why the leaf is not satisfiable from what this wallet holds, first match wins: `unlisted` when
   * the loaded mint does not list its leaf type; `locktime` when an `after` leaf has not opened
   * yet; `threshold` when the wallet holds fewer of the leaf's keys than it requires; `preimage`
   * when a hashlock leaf has its keys and only needs the caller-supplied preimage. `commit` is a
   * commitment leaf, which no one can spend through. `unknown` is a leaf of a version or type this
   * library does not know, which the mint lists or may list: another party may spend through it.
   */
  blockedBy?: 'threshold' | 'locktime' | 'preimage' | 'commit' | 'unlisted' | 'unknown';
  /**
   * Unix seconds an `after` leaf unlocks.
   */
  availableAt?: number;
};

/**
 * What a v3 proof can be spent through: the key path, the script path, or neither.
 */
export type ProofSpendOptions = {
  /**
   * True when the wallet can recover a key-path key: a bearer `k`, or a receiver-keyed `E` matched
   * against a supplied private key. Also true for an unlocked legacy proof, which spends with no
   * witness at all. Derived: true iff `keyPathHeldBy` is `you` or `bearer`.
   */
  keyPath: boolean;
  /**
   * Who can sign the key path: `you` for a receiver-keyed proof matched to a supplied key, `bearer`
   * for a key that travels with the proof or an unlocked legacy secret (whoever has the proof can
   * spend), `other` for a key not derived from the supplied keys, `nobody` for a NUMS key or a
   * legacy lock.
   */
  keyPathHeldBy: 'you' | 'bearer' | 'other' | 'nobody';
  /**
   * Unix seconds until which no other party can spend: 0 when one can now (a `bearer` proof, a key
   * path held by `other`, a leaf with no locktime, or an `unknown` leaf; a hashlock counts as
   * open), else the earliest `after` leaf another party can satisfy. `Number.MAX_SAFE_INTEGER` when
   * no other party has a spend path. Says nothing of this wallet's own power to spend: pair it with
   * `spendable`. It judges the proof as given: a signature made with a held key and passed on
   * elsewhere is not visible here.
   */
  soleSpenderUntil: number;
  /**
   * One entry per disclosed leaf, in tree order. Empty when the proof discloses no tree.
   */
  script: LeafSpendOption[];
  /**
   * The key path or some leaf spends it from what this wallet holds.
   */
  spendable: boolean;
  /**
   * Why nothing spends it, when `spendable` is false: `locktime` when a leaf this wallet covers is
   * only waiting (see `availableAt`), then `unlisted` when a leaf it covers is of a type the mint
   * does not list, then `preimage`, then `threshold` when it holds some but not enough keys, else
   * `not-keyed-to-you`, meaning none of its keys are held.
   */
  blockedBy?: 'not-keyed-to-you' | 'locktime' | 'threshold' | 'preimage' | 'unlisted';
  /**
   * Unix seconds the earliest waiting leaf unlocks, with `blockedBy: 'locktime'`.
   */
  availableAt?: number;
};
