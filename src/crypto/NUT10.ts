import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

import { CTSError } from '../model/Errors';
import { hasLoneSurrogate } from '../utils/bytes';
import { MAX_SECRET_LENGTH } from '../utils/limits';

export type SecretKind = 'P2PK' | 'HTLC' | (string & {}); // union with any string

export interface SecretData {
  nonce: string;
  data: string;
  tags?: string[][];
}

export type Secret = [SecretKind, SecretData];

/**
 * The base spending conditions for every NUT-10 well-known secret.
 *
 * @remarks
 * Lock kinds extend this with tag conditions (`P2PKConditions` -> `P2PKOptions`); a future NUT-10
 * kind need not.
 */
export type SpendingConditionsBase = {
  /**
   * The NUT-10 secret kind (eg: `'P2PK'` / `'HTLC'`).
   */
  kind: SecretKind;
  /**
   * The NUT-10 data slot: a pubkey for P2PK, a hashlock for HTLC.
   */
  data: string;
};

// ------------------------------
// NUT-10 Secrets
// ------------------------------

/**
 * Create a NUT-10 well known secret.
 *
 * @param kind - The secret kind (P2PK, HTLC, etc)
 * @param pubkey - The pubkey to add to Secret.data.
 * @param tags - Optional. Additional P2PK tags.
 */
export function createSecret(kind: SecretKind, data: string, tags?: string[][]): string {
  const newSecret: Secret = [
    kind,
    {
      nonce: bytesToHex(randomBytes(32)),
      data,
      tags,
    },
  ];
  return JSON.stringify(newSecret);
}

/**
 * Parse a secret string and validate NUT-10 shape.
 *
 * @param secret - The Proof secret.
 * @returns Secret object.
 * @throws If the secret is oversized, the JSON is invalid or the NUT-10 secret is malformed.
 */
export function parseSecret(secret: string | Secret): Secret {
  let parsed: unknown;
  // Bound the parse work up front; the mint caps secrets at this length too.
  if (typeof secret === 'string' && secret.length > MAX_SECRET_LENGTH) {
    throw new CTSError(
      `Secret too long (${secret.length} characters), maximum is ${MAX_SECRET_LENGTH}`,
    );
  }
  // Ill-formed UTF-16 would alias this secret with the one spelling its U+FFFD replacement.
  if (typeof secret === 'string' && hasLoneSurrogate(secret)) {
    throw new CTSError('Invalid NUT-10 secret Unicode');
  }
  try {
    if (typeof secret === 'string') {
      parsed = JSON.parse(secret) as Secret;
    } else {
      parsed = secret; // Pass through
    }
  } catch (e) {
    throw new CTSError("Can't parse secret", { cause: e });
  }

  // Validate NUT-10 shape
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== 'string' || // kind
    typeof parsed[1] !== 'object' || // data
    parsed[0].trim().length === 0 ||
    parsed[1] === null
  ) {
    throw new CTSError('Invalid NUT-10 secret');
  }
  const [kind, data] = parsed as [SecretKind, Record<string, unknown>];
  if (typeof data.nonce !== 'string' || typeof data.data !== 'string') {
    throw new CTSError('Invalid NUT-10 secret nonce / data');
  }
  if (data.tags != null) {
    // Check data.tags is an array (a falsy non-array must be rejected here)
    if (!Array.isArray(data.tags)) {
      throw new CTSError('Invalid NUT-10 secret tags');
    }
    // Check individual tags are non-empty arrays of strings
    const invalid = data.tags.some(
      (t) =>
        !Array.isArray(t) || t.length === 0 || t.some((tt) => typeof tt !== 'string' || !tt.length),
    );
    if (invalid) {
      throw new CTSError('Invalid NUT-10 tag(s)');
    }
  }

  return [
    kind,
    {
      nonce: data.nonce,
      data: data.data,
      tags: data.tags ?? undefined, // a tolerated null becomes undefined
    },
  ];
}

// ------------------------------
// Secret Kind / Data
// ------------------------------

/**
 * Assert that a Secret is of the expected kind.
 *
 * @param allowed - NUT-10 Kind(s) allowed.
 * @param secret - The Proof secret.
 * @returns Parsed Secret if the kind matches.
 * @throws If secret kind is not as expected.
 */
export function assertSecretKind(
  allowed: SecretKind | SecretKind[],
  secret: Secret | string,
): Secret {
  const kinds = Array.isArray(allowed) ? allowed : [allowed];
  const parsed = parseSecret(secret);
  const actual = parsed[0];
  if (!kinds.includes(actual)) {
    throw new CTSError(`Invalid secret kind: ${actual} Allowed: ${kinds.join(', ')}`);
  }
  return parsed;
}

/**
 * Get the kind (first element) of a Secret.
 *
 * @param secret - The Proof secret.
 */
export function getSecretKind(secret: Secret | string): SecretKind {
  return parseSecret(secret)[0];
}

/**
 * Get the SecretData payload (second element) of a Secret.
 *
 * @param secret - The Proof secret.
 */
export function getSecretData(secret: Secret | string): SecretData {
  return parseSecret(secret)[1];
}

/**
 * Get data field value from a secret.
 *
 * @param secret - The Proof secret.
 * @returns - SecretData.data.
 */
export function getDataField(secret: Secret | string): string {
  const { data } = getSecretData(secret);
  return data;
}

// ------------------------------
// Secret Tags
// ------------------------------

/**
 * Get all tags from a secret.
 *
 * @param secret - The Proof secret.
 * @returns - Array of tag arrays.
 */
export function getTags(secret: Secret | string): string[][] {
  const { tags } = getSecretData(secret);
  return tags ?? [];
}

/**
 * Check if a secret has a tag with the given key.
 *
 * @param secret - The Proof secret.
 * @param key - Tag key to lookup.
 * @returns - True if tag exists, False otherwise.
 */
export function hasTag(secret: Secret | string, key: string): boolean {
  return getTags(secret).some((t) => t[0] === key);
}

/**
 * Get the values of a tag by key, excluding the key itself.
 *
 * @param secret - The Proof secret.
 * @param key - Tag key to lookup.
 * @returns - Array of Tag values or undefined if not present.
 */
export function getTag(secret: Secret | string, key: string): string[] | undefined {
  const tag = getTags(secret).find((t) => t[0] === key);
  if (!tag || tag.length <= 1) return undefined;
  return tag.slice(1);
}

/**
 * Get the single value of a scalar tag as a string, or undefined if missing.
 *
 * @param secret - The Proof secret.
 * @param key - Tag key to lookup.
 * @returns - Tag value or undefined if not present.
 * @throws If the tag carries more than one value.
 */
export function getTagScalar(secret: Secret | string, key: string): string | undefined {
  const vals = getTag(secret, key);
  if (vals === undefined) return undefined;
  if (vals.length !== 1) {
    throw new CTSError(`Invalid NUT-10 tag "${key}": must carry a single value`);
  }
  return vals[0];
}

/**
 * Get the single value of a scalar tag parsed as a base-10 integer, or undefined if missing.
 *
 * @remarks
 * A present value that is not a safe base-10 integer throws rather than reading as absent, so a
 * caller's default never replaces a malformed condition.
 * @param secret - The Proof secret.
 * @param key - Tag key to lookup.
 * @returns - Tag value as an integer, undefined if not present.
 * @throws If a present tag does not carry exactly one safe integer value.
 */
export function getTagInt(secret: Secret | string, key: string): number | undefined {
  const v = getTagScalar(secret, key);
  if (v === undefined) {
    if (!hasTag(secret, key)) return undefined;
    throw new CTSError(`Invalid NUT-10 tag "${key}": must carry a single value`);
  }
  // Strict integer parse: reject the partial parses ("1700000000abc" -> 1700000000)
  // and hex/exponent/float forms Number.parseInt would accept. The sign is kept so a
  // caller's semantic check (eg assertPositiveInteger) applies.
  const n = /^-?\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n)) {
    throw new CTSError(`Invalid NUT-10 tag "${key}": must be an integer`);
  }
  return n;
}
