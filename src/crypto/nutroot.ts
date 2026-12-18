import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToNumberBE, numberToBytesBE, equalBytes } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes } from '@noble/hashes/utils.js';

import { CTSError } from '../model/Errors';
import type { SpendInfo } from '../model/types/proof';
import { bytesToHex, compareBytes, hexToBytes, minimalBytesBE } from '../utils';
import { NUTROOT_MAX_SLOTS } from '../utils/limits';

import { taggedHash } from './core';
import { getPubKeyFromPrivKey, pointFromBytes, pointFromHex } from './curve_secp';
import {
  deriveP2BKBlindedPubkeyAtSlot,
  deriveP2BKBlindedPubkeys,
  p2bkSharedX,
  p2bkSlotCandidatesFromSharedX,
} from './NUT28';

/**
 * Nutroot secrets (v3 keysets) crypto core: tagged hashes, canonical TLV, leaf serialization,
 * merkle tree, and tweak math.
 *
 * @remarks
 * BIP341's commitment machinery with Cashu tags and compressed (not x-only) keys. Spec: NUT-10.
 */

export const NUTROOT_LEAF_TAG = 'Cashu_NutrootLeaf';
export const NUTROOT_BRANCH_TAG = 'Cashu_NutrootBranch';
export const NUTROOT_TWEAK_TAG = 'Cashu_NutrootTweak';
export const NUTROOT_SCRIPT_TAG = 'Cashu_NutrootScript';

/**
 * Current leaf version for the declarative leaf family.
 */
export const NUTROOT_LEAF_VERSION = 0x00;

/**
 * Leaf type registry (version 0x00). A number means one thing forever.
 */
export const NUTROOT_LEAF_TYPE = {
  threshold: 0x01,
  after: 0x02,
  hashlock: 0x03,
  commit: 0x04,
} as const;

/**
 * A leaf type as `leaf_version || leaf_type` hex, as a mint lists it (NUT-10).
 */
export function nutrootLeafTypeHex(type: number): string {
  return bytesToHex(new Uint8Array([NUTROOT_LEAF_VERSION, type]));
}

/**
 * Leaf body field types. Allocated types are even; odd types are reserved, unknown fails closed.
 */
const FIELD_N = 0x02;
const FIELD_KEYS = 0x04;
const FIELD_TIME = 0x06;
const FIELD_HASH = 0x08;

/**
 * Normative caps from NUT-10. The leaf body excludes the leading version byte.
 */
export const NUTROOT_MAX_LEAF_BYTES = 512;
export const NUTROOT_MAX_TREE_DEPTH = 3;
export const NUTROOT_MAX_TREE_LEAVES = 2 ** NUTROOT_MAX_TREE_DEPTH;

/**
 * Largest unix time an `after` leaf may name (2^53 - 1).
 *
 * @remarks
 * The point where implementations built on IEEE-754 integers stop counting exactly. Bounded so
 * every implementation reads the same leaf: without it a leaf is valid at a mint and unparsable in
 * a wallet, which strands the proof with its holder.
 */
export const NUTROOT_MAX_LEAF_TIME = Number.MAX_SAFE_INTEGER;

/**
 * Most signatures {@link selectLeafSignatures} takes per listed key.
 */
const MAX_SIGNATURES_PER_LEAF_KEY = 4;

/**
 * A parsed condition leaf (version 0x00): a spend path.
 *
 * @remarks
 * `keys` are 33-byte compressed SEC1 hex. `time` is unix seconds. `hash` is 32 bytes hex.
 */
export type NutrootConditionLeaf =
  | { type: 'threshold'; n: number; keys: string[] }
  | { type: 'after'; n: number; keys: string[]; time: number }
  | { type: 'hashlock'; n: number; keys: string[]; hash: string };

/**
 * A commit leaf (NUT-10 `commit`): 32 bytes the application defines, bound into the tree.
 *
 * @remarks
 * Never a spend path: the mint sees it only as a sibling hash, and revealing it rejects.
 */
export type NutrootCommitLeaf = {
  type: 'commit';
  hash: string;
};

/**
 * A parsed declarative leaf (version 0x00).
 */
export type NutrootLeaf = NutrootConditionLeaf | NutrootCommitLeaf;

/**
 * A disclosed leaf of a version or type this library does not know, eg one a later NUT defines.
 *
 * @remarks
 * Read off a proof only: it cannot be built, requested or spent through.
 */
export type NutrootUnknownLeaf = { type: 'unknown'; version: number; leafType: number };

/**
 * True for a leaf that can be exercised: every spend path names at least one signer (NUT-10), so a
 * keyless leaf is inert by definition. False for a leaf this library does not know.
 */
export function isConditionLeaf(
  leaf: NutrootLeaf | NutrootUnknownLeaf,
): leaf is NutrootConditionLeaf {
  return leaf.type !== 'commit' && leaf.type !== 'unknown';
}

/**
 * A nutroot lock as encoded: internal key, parsed leaves and blind-me keys.
 *
 * @remarks
 * `receiverKey` is the NUMS key for a lock with no key path. A request carries the same option with
 * hex leaves, as `NutrootRequestOption`.
 */
export type NutrootOptions = {
  receiverKey: string;
  leaves?: NutrootLeaf[];
  blindKeys?: string[];
};

/**
 * Encode one TLV record: type (1 byte) || length (2 bytes BE) || value.
 */
export function tlvRecord(type: number, value: Uint8Array): Uint8Array {
  if (!Number.isInteger(type) || type < 0 || type > 0xff) {
    throw new CTSError(`Invalid TLV type: ${type}`);
  }
  if (value.length > 0xffff) {
    throw new CTSError(`TLV value too long: ${value.length} bytes`);
  }
  const out = new Uint8Array(3 + value.length);
  out[0] = type;
  out[1] = (value.length >> 8) & 0xff;
  out[2] = value.length & 0xff;
  out.set(value, 3);
  return out;
}

/**
 * Decode a TLV stream into records.
 *
 * @remarks
 * Canonical rules enforced: no truncated records; when `uniqueAscending` is set (leaf field
 * streams) types must strictly ascend, which also forces uniqueness. Container streams
 * (transcripts) repeat types, so they decode with the flag off.
 */
export function readTlvRecords(
  data: Uint8Array,
  uniqueAscending = false,
): Array<{ type: number; value: Uint8Array }> {
  const records: Array<{ type: number; value: Uint8Array }> = [];
  let offset = 0;
  let prevType = -1;
  while (offset < data.length) {
    if (data.length - offset < 3) {
      throw new CTSError('Truncated TLV record header');
    }
    const type = data[offset];
    const length = (data[offset + 1] << 8) | data[offset + 2];
    offset += 3;
    if (data.length - offset < length) {
      throw new CTSError('Truncated TLV record value');
    }
    if (uniqueAscending && type <= prevType) {
      throw new CTSError('TLV types must strictly ascend');
    }
    prevType = type;
    records.push({ type, value: data.subarray(offset, offset + length) });
    offset += length;
  }
  return records;
}

/**
 * Minimal big-endian encoding of a non-negative integer. Zero encodes to zero bytes.
 */
export function minimalBE(value: bigint): Uint8Array {
  return minimalBytesBE(value);
}

/**
 * Decode a minimal big-endian integer; rejects leading zero bytes.
 */
export function readMinimalBE(bytes: Uint8Array): bigint {
  if (bytes.length > 0 && bytes[0] === 0) {
    throw new CTSError('Non-minimal integer encoding');
  }
  if (bytes.length === 0) return 0n;
  return bytesToNumberBE(bytes);
}

/**
 * Serialize a leaf to its wire form: leaf_version || leaf_type || field TLVs.
 *
 * @remarks
 * The returned bytes are the leaf everywhere: spend info, witness, and hash preimage.
 */
export function serializeNutrootLeaf(leaf: NutrootLeaf): Uint8Array {
  const typeByte = NUTROOT_LEAF_TYPE[leaf.type];
  if (typeByte === undefined) {
    throw new CTSError(`Unknown leaf type: ${leaf.type}`);
  }
  if (leaf.type === 'commit') {
    const h = hexToBytes(leaf.hash);
    if (h.length !== 32) {
      throw new CTSError('commit leaf requires a 32-byte hash');
    }
    return concatBytes(new Uint8Array([NUTROOT_LEAF_VERSION, typeByte]), tlvRecord(FIELD_HASH, h));
  }
  if (!Number.isInteger(leaf.n) || leaf.n < 1 || leaf.n > 0xff) {
    throw new CTSError(`Invalid threshold n: ${leaf.n}`);
  }
  if (!Array.isArray(leaf.keys) || leaf.keys.length === 0) {
    throw new CTSError('Leaf requires at least one key');
  }
  const keyBytes = leaf.keys.map((k) => {
    const b = hexToBytes(k);
    if (b.length !== 33) {
      throw new CTSError(`Leaf key must be 33 bytes, got ${b.length}`);
    }
    pointFromBytes(b);
    return b;
  });
  if (new Set(keyBytes.map((key) => bytesToHex(key).slice(2))).size !== keyBytes.length) {
    throw new CTSError('Leaf must list distinct keys');
  }
  if (leaf.n > keyBytes.length) {
    throw new CTSError('Threshold exceeds leaf key count');
  }
  const fields: Uint8Array[] = [
    tlvRecord(FIELD_N, new Uint8Array([leaf.n])),
    tlvRecord(FIELD_KEYS, concatBytes(...keyBytes)),
  ];
  // The types rule out a stray field; these checks hold for untyped callers.
  const stray = leaf as { time?: unknown; hash?: unknown };
  if (leaf.type === 'after') {
    if (!Number.isInteger(leaf.time) || leaf.time < 0) {
      throw new CTSError('after leaf requires a unix time');
    }
    if (leaf.time > NUTROOT_MAX_LEAF_TIME) {
      throw new CTSError('time out of range');
    }
    fields.push(tlvRecord(FIELD_TIME, minimalBE(BigInt(leaf.time))));
  } else if (stray.time !== undefined) {
    throw new CTSError(`${leaf.type} leaf must not carry a time field`);
  }
  if (leaf.type === 'hashlock') {
    const h = hexToBytes(leaf.hash ?? '');
    if (h.length !== 32) {
      throw new CTSError('hashlock leaf requires a 32-byte hash');
    }
    fields.push(tlvRecord(FIELD_HASH, h));
  } else if (stray.hash !== undefined) {
    throw new CTSError(`${leaf.type} leaf must not carry a hash field`);
  }
  const out = concatBytes(new Uint8Array([NUTROOT_LEAF_VERSION, typeByte]), ...fields);
  if (out.length - 1 > NUTROOT_MAX_LEAF_BYTES) {
    throw new CTSError(`Leaf body exceeds ${NUTROOT_MAX_LEAF_BYTES} bytes`);
  }
  return out;
}

/**
 * Parse a serialized leaf.
 *
 * @remarks
 * Fails closed: unknown leaf version, type or field, missing required fields, and non-canonical
 * streams all throw. Odd field types are reserved, so unknown rejects regardless of parity. A
 * `commit` leaf parses to its hash alone.
 */
export function parseNutrootLeaf(bytes: Uint8Array): NutrootLeaf {
  if (bytes.length < 2) {
    throw new CTSError('Leaf too short');
  }
  if (bytes.length - 1 > NUTROOT_MAX_LEAF_BYTES) {
    throw new CTSError(`Leaf body exceeds ${NUTROOT_MAX_LEAF_BYTES} bytes`);
  }
  if (bytes[0] !== NUTROOT_LEAF_VERSION) {
    throw new CTSError(`Unknown leaf version: ${bytes[0]}`);
  }
  const typeByte = bytes[1];
  const typeName = (Object.keys(NUTROOT_LEAF_TYPE) as Array<keyof typeof NUTROOT_LEAF_TYPE>).find(
    (k) => NUTROOT_LEAF_TYPE[k] === typeByte,
  );
  if (!typeName) {
    throw new CTSError(`Unknown leaf type: ${typeByte}`);
  }
  const records = readTlvRecords(bytes.subarray(2), true);
  if (typeName === 'commit') {
    // Digest only: any other field on a commit leaf is malformed (NUT-10).
    if (records.length !== 1 || records[0].type !== FIELD_HASH || records[0].value.length !== 32) {
      throw new CTSError('commit leaf must carry exactly a 32-byte hash field');
    }
    return { type: 'commit', hash: bytesToHex(records[0].value) };
  }
  let n: number | undefined;
  let keys: string[] | undefined;
  let time: number | undefined;
  let hash: string | undefined;
  for (const rec of records) {
    switch (rec.type) {
      case FIELD_N:
        if (rec.value.length !== 1 || rec.value[0] === 0) {
          throw new CTSError('Invalid threshold n');
        }
        n = rec.value[0];
        break;
      case FIELD_KEYS: {
        if (rec.value.length === 0 || rec.value.length % 33 !== 0) {
          throw new CTSError('keys field length must be a positive multiple of 33');
        }
        keys = [];
        for (let i = 0; i < rec.value.length; i += 33) {
          const key = rec.value.subarray(i, i + 33);
          try {
            pointFromBytes(key);
          } catch {
            throw new CTSError('Leaf key must be a valid compressed secp256k1 point');
          }
          keys.push(bytesToHex(key));
        }
        // Signatures verify against the x-only key, so two entries sharing an x coordinate are one
        // signer wearing two hats: a threshold counting them separately would be satisfied by
        // fewer signatures than it names.
        if (new Set(keys.map((k) => k.slice(2))).size !== keys.length) {
          throw new CTSError('keys field must list distinct keys');
        }
        break;
      }
      case FIELD_TIME: {
        const t = readMinimalBE(rec.value);
        if (t > BigInt(NUTROOT_MAX_LEAF_TIME)) {
          throw new CTSError('time out of range');
        }
        time = Number(t);
        break;
      }
      case FIELD_HASH:
        if (rec.value.length !== 32) {
          throw new CTSError('hash field must be 32 bytes');
        }
        hash = bytesToHex(rec.value);
        break;
      default:
        // Odd types are reserved, so an unknown field of either parity rejects.
        throw new CTSError(`Unknown leaf field: ${rec.type}`);
    }
  }
  if (n === undefined || keys === undefined) {
    throw new CTSError('Leaf missing required n or keys field');
  }
  if (n > keys.length) {
    throw new CTSError('Threshold exceeds leaf key count');
  }
  if (typeName !== 'after' && time !== undefined) {
    throw new CTSError(`${typeName} leaf must not carry a time field`);
  }
  if (typeName !== 'hashlock' && hash !== undefined) {
    throw new CTSError(`${typeName} leaf must not carry a hash field`);
  }
  if (typeName === 'after') {
    if (time === undefined) throw new CTSError('after leaf missing time field');
    return { type: typeName, n, keys, time };
  }
  if (typeName === 'hashlock') {
    if (hash === undefined) throw new CTSError('hashlock leaf missing hash field');
    return { type: typeName, n, keys, hash };
  }
  return { type: typeName, n, keys };
}

/**
 * Parse a hex-serialized leaf to its declarative form.
 */
export function parseNutrootLeafHex(leafHex: string): NutrootLeaf {
  return parseNutrootLeaf(hexToBytes(leafHex));
}

/**
 * An unknown leaf as read from a tree, with its NUT-28 slot keys: the `keys` field of a version
 * 0x00 leaf, none for another version.
 */
export type UnknownNutrootLeaf = NutrootUnknownLeaf & { keys: string[] };

/**
 * Reads a disclosed tree, keeping a leaf of an unknown version or type as a value.
 *
 * @remarks
 * For reading a proof only: an unknown leaf is never built, requested or spent through.
 * @throws On a known leaf that is malformed, or an unknown version 0x00 leaf that is not a field
 *   stream.
 */
export function readDisclosedTree(tree: string[]): Array<NutrootLeaf | UnknownNutrootLeaf> {
  return tree.map((hex) => {
    const bytes = hexToBytes(hex);
    const [version, leafType] = bytes;
    const known =
      version === NUTROOT_LEAF_VERSION &&
      (Object.values(NUTROOT_LEAF_TYPE) as number[]).includes(leafType);
    if (bytes.length < 2 || known) return parseNutrootLeaf(bytes);
    if (bytes.length - 1 > NUTROOT_MAX_LEAF_BYTES) {
      throw new CTSError(`Leaf body exceeds ${NUTROOT_MAX_LEAF_BYTES} bytes`);
    }
    const keys: string[] = [];
    if (version === NUTROOT_LEAF_VERSION) {
      const field = readTlvRecords(bytes.subarray(2), true).find((r) => r.type === FIELD_KEYS);
      if (field && field.value.length % 33 !== 0) {
        throw new CTSError('Invalid keys field length');
      }
      for (let i = 0; i < (field?.value.length ?? 0); i += 33) {
        keys.push(bytesToHex(field!.value.subarray(i, i + 33)));
      }
    }
    return { type: 'unknown', version, leafType, keys };
  });
}

/**
 * Serialize a leaf to its hex wire form, the shape spend info and payment requests carry.
 */
export function serializeNutrootLeafHex(leaf: NutrootLeaf): string {
  return bytesToHex(serializeNutrootLeaf(leaf));
}

/**
 * Hash a serialized leaf: `tagged_hash("Cashu_NutrootLeaf", leaf)`.
 */
export function nutrootLeafHash(serializedLeaf: Uint8Array): Uint8Array {
  return taggedHash(NUTROOT_LEAF_TAG, serializedLeaf);
}

/**
 * The digest a script-path signature signs: `tagged_hash("Cashu_NutrootScript", input_digest ||
 * leaf_hash)` (NUT-10).
 */
export function nutrootScriptDigest(
  inputDigest: Uint8Array,
  serializedLeaf: Uint8Array,
): Uint8Array {
  return taggedHash(NUTROOT_SCRIPT_TAG, inputDigest, nutrootLeafHash(serializedLeaf));
}

/**
 * Hash a branch of two child hashes, sorted pair, no left/right flags.
 */
export function nutrootBranchHash(a: Uint8Array, b: Uint8Array): Uint8Array {
  const sorted = compareBytes(a, b) <= 0 ? [a, b] : [b, a];
  return taggedHash(NUTROOT_BRANCH_TAG, sorted[0], sorted[1]);
}

/**
 * Fold leaf hashes to a merkle root: sorted ascending, then pairwise per level, odd hash promoted.
 *
 * @remarks
 * The sort makes the root a function of the leaf set: any transmitted order reconstructs, so a
 * store or codec that does not preserve list order cannot invalidate a proof. Slot assignment
 * (NUT-28) still walks the transmitted order; receivers match slot keys by value.
 *
 * Depth is a property of the tree, not of one leaf, so the cap is checked here and not only on a
 * witness path. A tree of more than `2^3` leaves is deeper than the cap, so its long paths cannot
 * be spent. A few of its leaves still can: the fold promotes an unpaired leaf to the next level,
 * and a leaf promoted often enough keeps a short path (at 12 leaves, 4 are within the cap). So an
 * oversized tree is part spendable and part not, and which part is which falls out of the fold
 * rather than out of anything the builder chose. Refuse the whole tree.
 */
export function nutrootMerkleRoot(leafHashes: Uint8Array[]): Uint8Array {
  if (leafHashes.length === 0) {
    throw new CTSError('Merkle root of zero leaves');
  }
  if (leafHashes.length > NUTROOT_MAX_TREE_LEAVES) {
    throw new CTSError(`Tree exceeds depth ${NUTROOT_MAX_TREE_DEPTH}`);
  }
  let level = [...leafHashes].sort((a, b) => compareBytes(a, b));
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i + 1 < level.length; i += 2) {
      next.push(nutrootBranchHash(level[i], level[i + 1]));
    }
    if (level.length % 2 === 1) {
      next.push(level[level.length - 1]);
    }
    level = next;
  }
  return level[0];
}

/**
 * Merkle path for the leaf at `index` (an index into the transmitted list): sibling hashes on the
 * way up the sorted fold.
 */
export function nutrootMerklePath(leafHashes: Uint8Array[], index: number): Uint8Array[] {
  if (!Number.isInteger(index) || index < 0 || index >= leafHashes.length) {
    throw new CTSError(`Leaf index out of range: ${index}`);
  }
  // Same bound as the root: a path out of an oversized tree is one the mint refuses.
  if (leafHashes.length > NUTROOT_MAX_TREE_LEAVES) {
    throw new CTSError(`Tree exceeds depth ${NUTROOT_MAX_TREE_DEPTH}`);
  }
  const path: Uint8Array[] = [];
  let level = [...leafHashes].sort((a, b) => compareBytes(a, b));
  // Equal hashes are interchangeable under sorted-pair hashing, so first match is enough.
  let pos = level.findIndex((h) => equalBytes(h, leafHashes[index]));
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i + 1 < level.length; i += 2) {
      next.push(nutrootBranchHash(level[i], level[i + 1]));
    }
    const odd = level.length % 2 === 1;
    if (odd) {
      next.push(level[level.length - 1]);
    }
    if (odd && pos === level.length - 1) {
      // Promoted unpaired: no sibling at this level.
      pos = next.length - 1;
    } else {
      path.push(pos % 2 === 0 ? level[pos + 1] : level[pos - 1]);
      pos = Math.floor(pos / 2);
    }
    level = next;
  }
  return path;
}

/**
 * Recompute a root from a leaf hash and its merkle path.
 */
export function nutrootRootFromPath(leafHash: Uint8Array, path: Uint8Array[]): Uint8Array {
  if (path.length > NUTROOT_MAX_TREE_DEPTH) {
    throw new CTSError(`Merkle path exceeds depth ${NUTROOT_MAX_TREE_DEPTH}`);
  }
  if (leafHash.length !== 32 || path.some((sibling) => sibling.length !== 32)) {
    throw new CTSError('Merkle hashes must be 32 bytes');
  }
  return path.reduce((acc, sibling) => nutrootBranchHash(acc, sibling), leafHash);
}

/**
 * Nutroot tweak scalar: `tagged_hash("Cashu_NutrootTweak", K || root) mod n`.
 *
 * @remarks
 * Omit `root` for the empty tweak (aggregated keys, NUT-10): `tagged_hash(tag, K)`.
 */
export function nutrootTweak(internalKey: Uint8Array, merkleRoot?: Uint8Array): bigint {
  if (internalKey.length !== 33) {
    throw new CTSError('Internal key must be 33 bytes');
  }
  const digest = merkleRoot
    ? taggedHash(NUTROOT_TWEAK_TAG, internalKey, merkleRoot)
    : taggedHash(NUTROOT_TWEAK_TAG, internalKey);
  return bytesToNumberBE(digest) % secp256k1.Point.Fn.ORDER;
}

/**
 * The nutroot secret `P = K + t*G` as compressed SEC1 bytes.
 */
export function nutrootTweakPubkey(internalKey: Uint8Array, merkleRoot?: Uint8Array): Uint8Array {
  const t = nutrootTweak(internalKey, merkleRoot);
  const P = pointFromBytes(internalKey).add(secp256k1.Point.BASE.multiplyUnsafe(t));
  /* v8 ignore next 3 -- needs K = -t*G, cryptographically improbable */
  if (P.is0()) {
    throw new CTSError('Tweaked key at infinity');
  }
  return P.toBytes(true);
}

/**
 * Tweaked private key `p' = (k + t) mod n` for the key path.
 */
export function nutrootTweakSeckey(seckey: Uint8Array, merkleRoot?: Uint8Array): Uint8Array {
  if (seckey.length !== 32) {
    throw new CTSError('Secret key must be 32 bytes');
  }
  const k = bytesToNumberBE(seckey);
  const order = secp256k1.Point.Fn.ORDER;
  if (k === 0n || k >= order) {
    throw new CTSError('Invalid secret key');
  }
  const K = secp256k1.Point.BASE.multiply(k).toBytes(true);
  const t = nutrootTweak(K, merkleRoot);
  const p = (k + t) % order;
  /* v8 ignore next 3 -- needs k = -t mod n, cryptographically improbable */
  if (p === 0n) {
    throw new CTSError('Tweaked secret key is zero');
  }
  return numberToBytesBE(p, 32);
}

/**
 * Verify a script-path commitment: leaf -> root (via path) -> tweak -> secret.
 *
 * @remarks
 * Commitment only; evaluating the revealed leaf's conditions is the caller's job.
 */
export function verifyNutrootCommitment(
  secret: Uint8Array,
  internalKey: Uint8Array,
  serializedLeaf: Uint8Array,
  merklePath: Uint8Array[],
): boolean {
  if (secret.length !== 33) {
    throw new CTSError('Secret must be 33 bytes');
  }
  const root = nutrootRootFromPath(nutrootLeafHash(serializedLeaf), merklePath);
  return equalBytes(nutrootTweakPubkey(internalKey, root), secret);
}

/**
 * NUMS base point `H` for script-only proofs: BIP-341's `H`, compressed.
 *
 * @remarks
 * Provably no known discrete log: `lift_x` of SHA-256 over G's **65-byte uncompressed** SEC1
 * encoding. Never used as an internal key verbatim, since that repeats across proofs; it is the
 * base of the per-proof offset `K = H + u*G` that `buildNutrootSecret` builds.
 */
export const NUTROOT_NUMS_KEY =
  '0250929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0';

/**
 * Offset the NUMS base by `u`: `K = H + u*G` (NUT-10).
 *
 * @remarks
 * `u` is not the blinding factor `r`: it travels in spend info and is public.
 * @throws If `u` is not a 32-byte scalar in `[1, n-1]`.
 */
export function numsOffsetKey(u: Uint8Array): Uint8Array {
  if (u.length !== 32) {
    throw new CTSError('NUMS offset must be 32 bytes');
  }
  const x = bytesToNumberBE(u);
  if (x === 0n || x >= secp256k1.Point.Fn.ORDER) {
    throw new CTSError('NUMS offset is not a valid scalar');
  }
  return pointFromHex(NUTROOT_NUMS_KEY).add(secp256k1.Point.BASE.multiply(x)).toBytes(true);
}

/**
 * Build a locked nutroot secret: `P = K + tagged_hash(K || root)*G` over the leaves' tree.
 *
 * @remarks
 * Passing {@link NUTROOT_NUMS_KEY} builds a script-only secret, offsetting it by a fresh `u`
 * (NUT-10) so the internal key is unique per proof while nobody holds its scalar. `u` is returned
 * for disclosure in spend info; there is no way to ask for the base verbatim, because a repeated
 * NUMS key repeats the secret whenever the tree does.
 * @param opts.numsOffset - The NUMS offset `u` (32-byte hex) to use rather than a random one, for a
 *   seed-derived proof (NUT-13 type `0x02`). Only meaningful for a NUMS internal key.
 * @returns The 33-byte secret hex and its spend info: the serialized tree, the internal key `K`,
 *   and `u` when `K` is a NUMS offset.
 */
export function buildNutrootSecret(
  internalKeyHex: string,
  leaves: NutrootLeaf[],
  opts?: { numsOffset?: string },
): { secret: string; spendInfo: { K: string; tree: string[]; u?: string } } {
  if (leaves.length === 0) {
    throw new CTSError('A locked secret requires at least one leaf');
  }
  const isNums = internalKeyHex.toLowerCase() === NUTROOT_NUMS_KEY;
  if (opts?.numsOffset !== undefined && !isNums) {
    throw new CTSError('A NUMS offset applies only to the NUMS base key');
  }
  let u: Uint8Array | undefined;
  if (isNums) {
    u =
      opts?.numsOffset !== undefined
        ? hexToBytes(opts.numsOffset)
        : secp256k1.utils.randomSecretKey();
  }
  const internalKey = u ? numsOffsetKey(u) : hexToBytes(internalKeyHex);
  enumerateLeafKeySlots(leaves);
  const tree = leaves.map((leaf) => serializeNutrootLeaf(leaf));
  const root = nutrootMerkleRoot(tree.map(nutrootLeafHash));
  const secret = nutrootTweakPubkey(internalKey, root);
  return {
    secret: bytesToHex(secret),
    spendInfo: {
      tree: tree.map((leaf) => bytesToHex(leaf)),
      K: bytesToHex(internalKey),
      ...(u && { u: bytesToHex(u) }),
    },
  };
}

/**
 * Asserts a witness preimage opens its leaf: only a hashlock takes one, and only its own (NUT-10).
 *
 * @remarks
 * Run before any witness leaves the wallet, so a preimage is never sent where it cannot open.
 * @throws If a preimage is given for a non-hashlock leaf, or it is not the leaf hash's preimage.
 * @internal
 */
export function assertPreimageOpensLeaf(leaf: NutrootLeaf, preimage: string | undefined): void {
  if (preimage === undefined) return;
  if (leaf.type !== 'hashlock') {
    throw new CTSError(`A ${leaf.type} leaf takes no preimage`);
  }
  if (!/^[0-9a-f]{64}$/i.test(preimage)) {
    throw new CTSError('Witness preimage is not 32 bytes');
  }
  if (!equalBytes(sha256(hexToBytes(preimage)), hexToBytes(leaf.hash))) {
    throw new CTSError('Preimage does not open the hashlock leaf');
  }
}

/**
 * Build a script-path witness JSON for the leaf at `leafIndex` of the disclosed tree.
 *
 * @remarks
 * Shape (NUT-10): `{leaf, control: {K, path}, signatures, preimage?}`. Signatures are BIP-340 over
 * the script digest by the leaf's keys; `preimage` satisfies a hashlock leaf.
 */
export function buildScriptPathWitness(
  tree: string[],
  leafIndex: number,
  internalKeyHex: string,
  signatures: string[],
  preimage?: string,
): string {
  // NUT-10: at most one signature per listed key, and a preimage only where it opens the leaf.
  const leaf = parseNutrootLeaf(hexToBytes(tree[leafIndex] ?? ''));
  if (leaf.type === 'commit') {
    throw new CTSError('A commit leaf is not a spend path');
  }
  if (signatures.length > leaf.keys.length) {
    throw new CTSError('Witness holds more signatures than the leaf lists keys');
  }
  assertPreimageOpensLeaf(leaf, preimage);
  const leafHashes = tree.map((leaf) => nutrootLeafHash(hexToBytes(leaf)));
  const path = nutrootMerklePath(leafHashes, leafIndex);
  return JSON.stringify({
    leaf: tree[leafIndex],
    control: { K: internalKeyHex, path: path.map((h) => bytesToHex(h)) },
    signatures,
    ...(preimage !== undefined && { preimage }),
  });
}

/**
 * How many of a leaf's keys have a valid BIP-340 signature over `digest`.
 *
 * @remarks
 * Counts distinct keys, not signatures: one signer twice satisfies one threshold slot.
 */
export function countLeafSigners(
  leaf: NutrootLeaf,
  digest: Uint8Array,
  signatures: string[],
): number {
  return selectLeafSignatures(leaf, digest, signatures).length;
}

/**
 * Pick one valid signature per leaf key, in leaf key order.
 *
 * @remarks
 * Duplicates and non-verifying entries are dropped, which gives the `signatures` array NUT-10
 * requires of a script-path witness.
 * @throws If `signatures` holds more than four distinct entries per listed key.
 */
export function selectLeafSignatures(
  leaf: NutrootLeaf,
  digest: Uint8Array,
  signatures: string[],
): string[] {
  if (!isConditionLeaf(leaf)) return []; // inert: nobody signs for it
  const pool = [...new Set(signatures)];
  if (pool.length > MAX_SIGNATURES_PER_LEAF_KEY * leaf.keys.length) {
    throw new CTSError('Too many signatures for the keys the leaf lists');
  }
  // NUT-10: one signature per listed key, in the order the keys appear in the leaf.
  const selected: string[] = [];
  for (const key of leaf.keys) {
    const match = pool.find((signature) => {
      try {
        return schnorr.verify(hexToBytes(signature), digest, hexToBytes(key).subarray(1));
      } catch {
        return false;
      }
    });
    if (match !== undefined) selected.push(match);
  }
  return selected;
}

/**
 * {@link selectLeafSignatures}, requiring the leaf's threshold.
 *
 * @remarks
 * The mint rejects a witness with a duplicate, non-verifying or out-of-order entry, so cosigner
 * signatures are arranged here rather than forwarded as received.
 * @throws If fewer than `leaf.n` distinct keys have a valid signature over `digest`.
 */
export function selectRequiredLeafSignatures(
  leaf: NutrootLeaf,
  digest: Uint8Array,
  signatures: string[],
): string[] {
  if (leaf.type === 'commit') {
    throw new CTSError('A commit leaf is not a spend path');
  }
  const selected = selectLeafSignatures(leaf, digest, signatures);
  if (selected.length < leaf.n) {
    throw new CTSError(
      `Script path leaf needs ${leaf.n} valid signatures, ${selected.length} produced`,
    );
  }
  return selected;
}

/**
 * Receive-time reconstruction check (NUT-10): throws unless the spend info commits to the secret.
 *
 * @remarks
 * Throws on any mismatch, on a tree with no key source, and on a malformed leaf of a known type.
 * Receiver-keyed spend info (`E` without `k`) and no `K` is checked in full only at trial-match.
 * Spendability (check 2) is the caller's; `classifyNutrootSpendInfo` says which kind it is.
 */
export function verifyNutrootSpendInfo(secretHex: string, spendInfo: SpendInfo): void {
  const secret = hexToBytes(secretHex);
  try {
    pointFromBytes(secret);
  } catch {
    throw new CTSError('Secret is not a 33-byte point');
  }
  // `k` and `E` are mutually exclusive (NUT-10): `k` says "here is the key", `E` says "derive
  // your key". Carrying both is malformed, and it is the shape a re-gifted receiver-keyed scalar
  // would take, which 2.5.2 warns hands the receiver's static key back to the original sender.
  if (spendInfo.k !== undefined && spendInfo.E !== undefined) {
    throw new CTSError('Spend info carries both k and E');
  }
  // Shape rules (NUT-10): a tree holds at least one leaf, and a NUMS key needs one to be spendable.
  if (spendInfo.tree !== undefined && spendInfo.tree.length === 0) {
    throw new CTSError('Spend info tree must hold at least one leaf');
  }
  if (spendInfo.tree !== undefined && spendInfo.tree.length > NUTROOT_MAX_TREE_LEAVES) {
    throw new CTSError(`Tree exceeds depth ${NUTROOT_MAX_TREE_DEPTH}`);
  }
  if (spendInfo.u !== undefined && spendInfo.tree === undefined) {
    throw new CTSError('Spend info carries a NUMS offset without a tree');
  }
  // `u` present means the internal key is a NUMS offset (NUT-10), so it must reduce to the
  // base: without this check `u` is decoration and a key path may still exist. Present iff the key
  // is an offset, so a claimed offset that does not reduce is a lie, not an omission.
  if (spendInfo.u !== undefined) {
    if (spendInfo.K === undefined) {
      throw new CTSError('Spend info carries a NUMS offset without its internal key');
    }
    let offsetKey: Uint8Array;
    try {
      offsetKey = numsOffsetKey(hexToBytes(spendInfo.u));
    } catch {
      throw new CTSError('Spend info NUMS offset must be a 32-byte scalar');
    }
    if (!equalBytes(offsetKey, hexToBytes(spendInfo.K))) {
      throw new CTSError('Spend info internal key is not the claimed NUMS offset');
    }
  }
  // Receiver-keyed (E without k): verification happens at trial-match with the static key;
  // the derivation pins the secret to the receiver, which a sender cannot have pre-tweaked (NUT-28).
  if (spendInfo.E !== undefined && spendInfo.k === undefined) {
    try {
      pointFromBytes(hexToBytes(spendInfo.E));
    } catch {
      throw new CTSError('Spend info ephemeral must be a 33-byte point');
    }
    const leaves =
      spendInfo.tree && spendInfo.tree.length > 0 ? readDisclosedTree(spendInfo.tree) : undefined;
    if (leaves) enumerateLeafKeySlots(leaves);
    // With K disclosed (NUT-10), completeness is checkable here rather than only at trial-match,
    // and by any holder rather than only the receiver.
    if (spendInfo.K === undefined) return;
    const internalKey = hexToBytes(spendInfo.K);
    if (internalKey.length !== 33) {
      throw new CTSError('Spend info internal key must be 33 bytes');
    }
    if (!leaves) {
      // NUT-10: with no tree, the internal key or its empty tweak is the secret.
      const commits =
        equalBytes(internalKey, secret) || equalBytes(nutrootTweakPubkey(internalKey), secret);
      if (commits) return;
      throw new CTSError('Spend info discloses a key that does not commit to the proof secret');
    }
    const treeBytes = spendInfo.tree!.map((leaf) => hexToBytes(leaf));
    const root = nutrootMerkleRoot(treeBytes.map(nutrootLeafHash));
    if (!equalBytes(nutrootTweakPubkey(internalKey, root), secret)) {
      throw new CTSError('Disclosed tree does not reconstruct the proof secret');
    }
    return;
  }
  let internalKey: Uint8Array | undefined;
  if (spendInfo.k !== undefined) {
    let derived: Uint8Array;
    try {
      derived = getPubKeyFromPrivKey(hexToBytes(spendInfo.k));
    } catch {
      throw new CTSError('Spend info key is not a valid private key');
    }
    if (spendInfo.K !== undefined) {
      let disclosed: Uint8Array;
      try {
        disclosed = pointFromBytes(hexToBytes(spendInfo.K)).toBytes(true);
      } catch {
        throw new CTSError('Spend info internal key must be a 33-byte point');
      }
      if (!equalBytes(disclosed, derived)) {
        throw new CTSError('Spend info internal key does not match its private key');
      }
    }
    if (!spendInfo.tree || spendInfo.tree.length === 0) {
      if (equalBytes(derived, secret)) return;
      // The empty-tweak step (NUT-10): an aggregated key commits to having no script path by
      // tweaking with nothing but itself. Checked here rather than only for a disclosed `K`,
      // because a single-party key may use the same form.
      if (equalBytes(nutrootTweakPubkey(derived), secret)) return;
      throw new CTSError('Spend info key does not match the proof secret');
    }
    internalKey = derived;
  } else if (spendInfo.K !== undefined) {
    internalKey = hexToBytes(spendInfo.K);
    if (internalKey.length !== 33) {
      throw new CTSError('Spend info internal key must be 33 bytes');
    }
  }
  if (internalKey !== undefined && (!spendInfo.tree || spendInfo.tree.length === 0)) {
    // `K` alone is complete when the secret is its empty tweak: nothing else can be committed.
    // This is how an aggregated key arrives, since no single party holds its scalar to send.
    if (equalBytes(nutrootTweakPubkey(internalKey), secret)) return;
    throw new CTSError('Spend info discloses a key that does not commit to the proof secret');
  }
  if (!spendInfo.tree || spendInfo.tree.length === 0 || internalKey === undefined) {
    throw new CTSError('Spend info is incomplete: tree and a key source are required');
  }
  const treeBytes = spendInfo.tree.map((leaf) => hexToBytes(leaf));
  // Every known leaf must be well formed. A leaf of an unknown version or type is kept as a value.
  enumerateLeafKeySlots(readDisclosedTree(spendInfo.tree));
  const root = nutrootMerkleRoot(treeBytes.map(nutrootLeafHash));
  if (!equalBytes(nutrootTweakPubkey(internalKey, root), secret)) {
    throw new CTSError('Disclosed tree does not reconstruct the proof secret');
  }
}

/**
 * Enumerate the positional blinding slots of a spend info tree (NUT-28).
 *
 * @remarks
 * Slot 0 is the internal key `K` and is not listed here. Slots 1.. are the `keys` entries: leaves
 * in transmitted order, keys within a leaf in order. Receivers derive all occupied slots and match
 * by key value, so the uncommitted leaf order cannot disable a path.
 * @throws If the tree needs more than {@link NUTROOT_MAX_SLOTS} slots.
 */
export function enumerateLeafKeySlots(
  leaves: Array<NutrootLeaf | UnknownNutrootLeaf>,
): Array<{ leafIndex: number; keyIndex: number; slot: number; key: string }> {
  const slots: Array<{ leafIndex: number; keyIndex: number; slot: number; key: string }> = [];
  leaves.forEach((leaf, leafIndex) => {
    if (leaf.type === 'commit') return; // inert: occupies no slots
    leaf.keys.forEach((key, keyIndex) => {
      slots.push({ leafIndex, keyIndex, slot: slots.length + 1, key: key.toLowerCase() });
    });
  });
  if (slots.length + 1 > NUTROOT_MAX_SLOTS) {
    throw new CTSError(`Spend info exceeds ${NUTROOT_MAX_SLOTS} slots`);
  }
  return slots;
}

/**
 * Build a receiver-keyed nutroot secret (NUT-28): `K = P_receiver + r_0*G`, optionally tweaked. A
 * NUMS `receiverKey` builds a script-only secret.
 *
 * @remarks
 * NUT-28 one layer down: fresh ephemeral per output, slot 0 is the internal key `K` and always
 * blinded, except a NUMS internal key, which is offset rather than ECDH-blinded (NUT-10): with no
 * scalar behind it there is no receiver half of the DH. Leaf keys are verbatim unless their owner
 * tagged them blind-me, which travels with the key's delivery channel (a payment request marking),
 * never in proof data; pass those keys as `blindKeys` and each occurrence is blinded at its own
 * slot.
 *
 * `E` travels iff it blinded something (NUT-18): a NUMS proof with no blind-me keys takes its
 * uniqueness from the offset and carries no ephemeral, since an `E` would tell the payee "derive
 * your key" when nobody can.
 * @param eBytes - The ephemeral scalar to use rather than a random one, eg for test vectors. Use a
 *   fresh one per output: a repeated scalar repeats the secret.
 * @returns The 33-byte secret hex and the spend info that travels with the proof.
 */
export function deriveReceiverKeyedSecret(
  options: NutrootOptions,
  eBytes: Uint8Array = secp256k1.utils.randomSecretKey(),
): { secret: string; spendInfo: SpendInfo } {
  const { receiverKey, blindKeys } = options;
  if (receiverKey.toLowerCase() === NUTROOT_NUMS_KEY) {
    // NUT-18: a NUMS request MUST hold at least one spendable leaf, which a commit leaf is not.
    if (!options.leaves?.some(isConditionLeaf)) {
      throw new CTSError(
        'A NUMS receiver key requires a spendable leaf: nothing else could spend the proof',
      );
    }
    const leaves = blindTaggedLeafKeys(options.leaves, eBytes, blindKeys);
    const { secret, spendInfo } = buildNutrootSecret(NUTROOT_NUMS_KEY, leaves);
    const E = blindKeys?.length ? bytesToHex(getPubKeyFromPrivKey(eBytes)) : undefined;
    return { secret, spendInfo: { ...(E && { E }), ...spendInfo } };
  }
  const { blinded, Ehex } = deriveP2BKBlindedPubkeys([receiverKey], eBytes, true);
  const internalKey = blinded[0];
  if (!options.leaves?.length) {
    return { secret: internalKey, spendInfo: { E: Ehex } };
  }
  const leaves = blindTaggedLeafKeys(options.leaves, eBytes, blindKeys);
  const { secret, spendInfo } = buildNutrootSecret(internalKey, leaves);
  // K travels with a disclosed tree (NUT-10): a script-path control block needs it, and it is
  // not recoverable from the secret and the tree, so without it every leaf key that is not the
  // receiver's own is a key its owner cannot spend with.
  return { secret, spendInfo: { E: Ehex, ...spendInfo } };
}

/**
 * Replace every occurrence of a blind-me tagged key with its slot-blinded form (NUT-28).
 *
 * @throws If a tagged key appears nowhere in the tree: the owner asked for a blinding the receiver
 *   will look for, so a silent no-op would produce a proof nobody recognizes.
 */
function blindTaggedLeafKeys(
  leaves: NutrootLeaf[],
  eBytes: Uint8Array,
  blindKeys?: string[],
): NutrootLeaf[] {
  const slots = enumerateLeafKeySlots(leaves); // also enforces the slot cap
  if (!blindKeys || blindKeys.length === 0) return leaves;
  const tagged = new Set(blindKeys.map((k) => k.toLowerCase()));
  const out = leaves.map((leaf) =>
    leaf.type === 'commit' ? leaf : { ...leaf, keys: [...leaf.keys] },
  );
  const hit = new Set<string>();
  for (const { leafIndex, keyIndex, slot, key } of slots) {
    if (!tagged.has(key)) continue;
    hit.add(key);
    // Slots enumerate condition-leaf keys only, so the target is never a commit leaf.
    const target = out[leafIndex] as NutrootConditionLeaf;
    target.keys[keyIndex] = deriveP2BKBlindedPubkeyAtSlot(key, eBytes, slot);
  }
  for (const key of tagged) {
    if (!hit.has(key)) throw new CTSError(`Blind-me key is not in the tree: ${key}`);
  }
  return out;
}

/**
 * Payee-side NUT-18 check: the disclosed spend info is exactly the requested tree.
 *
 * @remarks
 * One-to-one and order-insensitive: each disclosed leaf byte-identical to a distinct requested
 * leaf, except blind-me keys substituted in place. An extra or missing leaf rejects: an appended
 * leaf is spend power the payee never requested. Whether a substituted point is the tagged key's
 * actual blinding is checked in the same leaf match when its owner supplies a private key.
 * @throws If the spend info does not satisfy the request.
 */
export function verifyNutrootRequestTree(
  option: NutrootOptions,
  spendInfo: { k?: string; E?: string; K?: string; tree?: string[]; u?: string } | undefined,
  privkeys: string[] = [],
  cache: KeyTrialCache = keyTrialCache(),
): void {
  if (!spendInfo) {
    throw new CTSError('Nutroot request: proof carries no spend info');
  }
  if (spendInfo.k !== undefined) {
    throw new CTSError('Nutroot request: a bearer key violates the receiver-keyed option');
  }
  // `E` is present iff it blinded something (NUT-18): always for a receiver-keyed request, and
  // for a NUMS request only when it tags blind-me keys. Both directions are checked, so presence
  // is part of the exact match rather than a free-floating field.
  const needsE =
    option.receiverKey.toLowerCase() !== NUTROOT_NUMS_KEY || (option.blindKeys ?? []).length > 0;
  if (needsE) {
    if (spendInfo.E === undefined) {
      throw new CTSError('Nutroot request: spend info is missing the ephemeral E');
    }
    try {
      pointFromBytes(hexToBytes(spendInfo.E));
    } catch {
      throw new CTSError('Nutroot request: spend info ephemeral must be a 33-byte point');
    }
  } else if (spendInfo.E !== undefined) {
    throw new CTSError('Nutroot request: an ephemeral on a request that blinds nothing');
  }
  if (option.receiverKey.toLowerCase() === NUTROOT_NUMS_KEY) {
    // A NUMS request asks for proofs with no key path, which the offset is what proves: `K` alone
    // is just a point. Without both halves the payee has a key-path holder it cannot identify.
    if (spendInfo.u === undefined || spendInfo.K === undefined) {
      throw new CTSError(
        'Nutroot request: a NUMS request requires the internal key and its offset',
      );
    }
    let offsetKey: Uint8Array;
    try {
      offsetKey = numsOffsetKey(hexToBytes(spendInfo.u));
    } catch {
      throw new CTSError('Nutroot request: NUMS offset must be a 32-byte scalar');
    }
    if (!equalBytes(offsetKey, hexToBytes(spendInfo.K))) {
      throw new CTSError('Nutroot request: internal key is not the claimed NUMS offset');
    }
  } else if (spendInfo.u !== undefined) {
    throw new CTSError('Nutroot request: a NUMS offset on a receiver-keyed request');
  }
  const disclosed = spendInfo.tree ?? [];
  const requested = option.leaves ?? [];
  if (disclosed.length > NUTROOT_MAX_TREE_LEAVES || requested.length > NUTROOT_MAX_TREE_LEAVES) {
    throw new CTSError(`Nutroot request: tree exceeds ${NUTROOT_MAX_TREE_LEAVES} leaves`);
  }
  if (requested.length === 0) {
    if (disclosed.length > 0) {
      throw new CTSError('Nutroot request: a tree was disclosed but none was requested');
    }
    return;
  }
  if (disclosed.length !== requested.length) {
    throw new CTSError(
      `Nutroot request: expected ${requested.length} leaves, got ${disclosed.length}`,
    );
  }
  const blind = new Set((option.blindKeys ?? []).map((key) => key.toLowerCase()));
  // Bind each owned blind-me key to its requested condition in the same leaf assignment.
  // Slot candidates cover the whole tree because its transmitted order is not committed.
  const owned = new Map<string, Set<string>>();
  const slots = enumerateLeafKeySlots(requested).length;
  for (const priv of new Set(privkeys.map((key) => key.toLowerCase()))) {
    const pub = cache.pubkey(priv);
    const flipped = (pub.startsWith('02') ? '03' : '02') + pub.slice(2);
    const tagged = [pub, flipped].filter((key) => blind.has(key));
    if (tagged.length && spendInfo.E !== undefined) {
      const keys = new Set(slotKeysByBlindedPubkey(spendInfo.E, priv, slots, cache).keys());
      for (const key of tagged) owned.set(key, keys);
    }
  }
  const candidates = disclosed.map((hex) => {
    const bytes = hexToBytes(hex);
    const leaf = parseNutrootLeaf(bytes);
    // Round-trip pins canonical bytes: an annotation or non-minimal field is not what the payee
    // asked for, even when inert.
    /* v8 ignore next 3 -- backstop: parseNutrootLeaf admits only canonical bytes today */
    if (!equalBytes(serializeNutrootLeaf(leaf), bytes)) {
      throw new CTSError('Nutroot request: disclosed leaf is not in requested canonical form');
    }
    const matches: number[] = [];
    requested.forEach((req, j) => {
      if (leafMatchesRequested(leaf, req, blind, owned)) matches.push(j);
    });
    return matches;
  });
  if (!assignmentExists(candidates, requested.length)) {
    throw new CTSError(
      'Nutroot request: disclosed tree does not match the requested leaves or owned blind-me leaf keys',
    );
  }
}

/**
 * One disclosed leaf against one requested leaf: byte-equal fields, keys equal in place, except a
 * blind-me key, which must have been substituted (a verbatim value there ignores the owner's tag).
 */
function leafMatchesRequested(
  leaf: NutrootLeaf,
  req: NutrootLeaf,
  blind: Set<string>,
  owned: Map<string, Set<string>>,
): boolean {
  if (leaf.type !== req.type) return false;
  if (leaf.type === 'commit' || req.type === 'commit') {
    return (
      leaf.type === 'commit' &&
      req.type === 'commit' &&
      leaf.hash.toLowerCase() === req.hash.toLowerCase()
    );
  }
  if (leaf.n !== req.n) return false;
  if (leaf.type === 'after' && (req.type !== 'after' || leaf.time !== req.time)) return false;
  if (
    leaf.type === 'hashlock' &&
    (req.type !== 'hashlock' || leaf.hash.toLowerCase() !== req.hash.toLowerCase())
  ) {
    return false;
  }
  if (leaf.keys.length !== req.keys.length) return false;
  return req.keys.every((reqKey, i) => {
    const rk = reqKey.toLowerCase();
    if (!blind.has(rk)) return leaf.keys[i] === rk;
    return leaf.keys[i] !== rk && (!owned.has(rk) || owned.get(rk)!.has(leaf.keys[i]));
  });
}

/**
 * One-to-one assignment of disclosed leaves to requested leaves, by augmenting path.
 *
 * @remarks
 * A blind-me key matches any substituted value, so one disclosed leaf can fit several requested
 * ones. Enumerating that ambiguity is factorial in the leaf count and the payer controls the
 * disclosed side, so the search augments an existing matching instead of backtracking over it.
 */
function assignmentExists(candidates: number[][], requestedCount: number): boolean {
  const matched = new Array<number>(requestedCount).fill(-1);
  const augment = (i: number, seen: boolean[]): boolean => {
    for (const j of candidates[i]) {
      if (seen[j]) continue;
      seen[j] = true;
      if (matched[j] === -1 || augment(matched[j], seen)) {
        matched[j] = i;
        return true;
      }
    }
    return false;
  };
  return candidates.every((_, i) => augment(i, new Array<boolean>(requestedCount).fill(false)));
}

type ReceiverKeyedHit = { secretKey: string; internalKey: string };

/**
 * Cache for trial-matching held keys: each key's pubkey, its ECDH against each ephemeral, and the
 * outcome of each receiver-keyed trial.
 *
 * @remarks
 * Holds key material, so create one per wallet call and let it go with the call.
 */
export type KeyTrialCache = {
  /**
   * The compressed public key for a private key.
   */
  pubkey(privHex: string): string;
  /**
   * The ECDH x coordinate for an ephemeral `E` and a private key (NUT-28).
   */
  sharedX(EHex: string, privHex: string): Uint8Array;
  /**
   * The outcome of a receiver-keyed trial, worked out once per distinct `trial`.
   */
  receiverTrial(
    trial: string,
    run: () => ReceiverKeyedHit | undefined,
  ): ReceiverKeyedHit | undefined;
};

export function keyTrialCache(): KeyTrialCache {
  const pubkeys = new Map<string, string>();
  const shared = new Map<string, Uint8Array>();
  const trials = new Map<string, ReceiverKeyedHit | undefined>();
  return {
    pubkey(privHex) {
      let pub = pubkeys.get(privHex);
      if (pub === undefined) {
        pub = bytesToHex(getPubKeyFromPrivKey(hexToBytes(privHex)));
        pubkeys.set(privHex, pub);
      }
      return pub;
    },
    sharedX(EHex, privHex) {
      const pair = `${EHex}:${privHex}`;
      let x = shared.get(pair);
      if (x === undefined) {
        x = p2bkSharedX(EHex, privHex);
        shared.set(pair, x);
      }
      return x;
    },
    receiverTrial(trial, run) {
      if (trials.has(trial)) return trials.get(trial);
      const hit = run();
      trials.set(trial, hit);
      return hit;
    },
  };
}

/**
 * Every slot key a static key could hold, by the blinded pubkey it produces (NUT-28).
 *
 * @remarks
 * The receiver's half of the slot map. It is built over the slot space rather than over positions
 * on purpose: a sender assigns slots by walking the tree, but the root commits the leaf set, not
 * the transmitted order (the fold sorts), so a reordered list still reconstructs while every key
 * sits off the slot its owner expected. What reordering cannot change is which slots are in use,
 * since that is just the count of key occurrences. Matching by value against the whole slot space
 * is therefore order-independent, and costs the same as checking one slot per position: one
 * derivation per slot either way. `slots` is a count (1..n) or an explicit slot list.
 */
export function slotKeysByBlindedPubkey(
  EHex: string,
  privHex: string,
  slots: number | Iterable<number>,
  cache: KeyTrialCache = keyTrialCache(),
): Map<string, { slot: number; secretKey: string }> {
  const bySlot = new Map<string, { slot: number; secretKey: string }>();
  const candidatesSlots =
    typeof slots === 'number' ? Array.from({ length: slots }, (_, i) => i + 1) : [...slots];
  if (candidatesSlots.length === 0) return bySlot;
  // One ECDH serves every slot: only the index hashed with it differs.
  let sharedX: Uint8Array;
  try {
    sharedX = cache.sharedX(EHex, privHex);
  } catch {
    return bySlot; // an unusable `E` or key holds no slot
  }
  for (const slot of candidatesSlots) {
    let candidates: [string, string];
    try {
      candidates = p2bkSlotCandidatesFromSharedX(sharedX, privHex, slot);
      /* v8 ignore start -- rejection sampling: an invalid derived scalar is improbable */
    } catch {
      continue; // not a usable slot key for this static key
    }
    /* v8 ignore stop */
    // Both parity candidates: an x-only import may hold n - p for the published point (NUT-28).
    for (const secretKey of candidates) {
      bySlot.set(bytesToHex(getPubKeyFromPrivKey(hexToBytes(secretKey))), { slot, secretKey });
    }
  }
  return bySlot;
}

/**
 * Trial-match a spend info tree's leaf keys against the static keys held (NUT-28).
 *
 * @remarks
 * A verbatim key matches byte for byte; a blinded one matches when some slot's `(p + r_slot)*G`
 * reproduces it. Both are matched by value, not by position, so the transmitted leaf order carries
 * no meaning here and a reordered tree resolves exactly as the sender's did. Non-matches are
 * skipped, so a tree mixing both forms and several owners resolves in one pass. `EHex` may be
 * omitted for a tree with no receiver-keyed sender, leaving only verbatim matches.
 * @returns One entry per matching occurrence, with the key to sign that leaf with and the slot it
 *   was actually derived at, which need not be the occurrence's position.
 */
export function recoverLeafKeySecretKeys(
  tree: string[],
  EHex: string | undefined,
  privkeysHex: string[],
  cache: KeyTrialCache = keyTrialCache(),
): Array<{
  leafIndex: number;
  keyIndex: number;
  slot: number;
  secretKey: string;
  blinded: boolean;
}> {
  const slots = enumerateLeafKeySlots(readDisclosedTree(tree));
  const hits = [];
  for (const privHex of privkeysHex) {
    const pub = cache.pubkey(privHex);
    const blindedKeys =
      EHex === undefined
        ? new Map<string, { slot: number; secretKey: string }>()
        : slotKeysByBlindedPubkey(EHex, privHex, slots.length, cache);
    // The negated point is the same hex with the parity prefix flipped, so an x-only import that
    // holds n - p still byte-matches its published verbatim key (NUT-28).
    const pubNeg = (pub.startsWith('02') ? '03' : '02') + pub.slice(2);
    for (const { leafIndex, keyIndex, slot, key } of slots) {
      if (key === pub || key === pubNeg) {
        const secretKey = key === pub ? privHex.toLowerCase() : negateScalarHex(privHex);
        hits.push({ leafIndex, keyIndex, slot, secretKey, blinded: false });
        continue;
      }
      const blinded = blindedKeys.get(key);
      if (blinded) {
        hits.push({
          leafIndex,
          keyIndex,
          slot: blinded.slot,
          secretKey: blinded.secretKey,
          blinded: true,
        });
      }
    }
  }
  return hits;
}

/**
 * Trial-match a receiver-keyed proof against a static private key (NUT-28).
 *
 * @remarks
 * Both parity candidates are tried, so a scalar from an x-only import matches too.
 * @returns The key-path secret key (`k` bare, `k + t` tweaked) and the internal key, or undefined
 *   when the proof is not keyed to this static key.
 */
export function recoverReceiverKeyedSecretKey(
  secretHex: string,
  EHex: string,
  receiverPrivHex: string,
  tree?: string[],
  cache: KeyTrialCache = keyTrialCache(),
): ReceiverKeyedHit | undefined {
  let candidates: [string, string];
  try {
    const sharedX = cache.sharedX(EHex, receiverPrivHex);
    candidates = p2bkSlotCandidatesFromSharedX(sharedX, receiverPrivHex, 0);
  } catch {
    return undefined;
  }
  const root =
    tree && tree.length > 0
      ? nutrootMerkleRoot(tree.map((leaf) => nutrootLeafHash(hexToBytes(leaf))))
      : undefined;
  // The outcome depends on the tree only through its root.
  const trial = [secretHex, EHex, receiverPrivHex, root ? bytesToHex(root) : ''].join(':');
  return cache.receiverTrial(trial, () => {
    for (const internalSeckey of candidates) {
      const internalKey = bytesToHex(getPubKeyFromPrivKey(hexToBytes(internalSeckey)));
      // NUT-10: with no tree, the secret is the internal key or its empty tweak.
      if (root === undefined && internalKey === secretHex) {
        return { secretKey: internalSeckey, internalKey };
      }
      const tweaked = nutrootTweakSeckey(hexToBytes(internalSeckey), root);
      if (bytesToHex(getPubKeyFromPrivKey(tweaked)) === secretHex) {
        return { secretKey: bytesToHex(tweaked), internalKey };
      }
    }
    return undefined;
  });
}

/**
 * The other parity's scalar for the same x coordinate: `n - p` (NUT-28 x-only imports).
 */
function negateScalarHex(privHex: string): string {
  return bytesToHex(numberToBytesBE(secp256k1.Point.Fn.ORDER - BigInt('0x' + privHex), 32));
}
