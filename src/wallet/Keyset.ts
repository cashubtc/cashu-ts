import { hexToBytes } from '@noble/hashes/utils.js';

import { isLegacyKeysetId } from '../crypto/curves';
import { CTSError } from '../model/Errors';
import { type MintKeyset, type MintKeys } from '../model/types';
import { isValidHex, deriveKeysetId, MAX_KEYSET_DENOMINATIONS } from '../utils';
import { normalizeMintKeyset, normalizeMintKeys } from '../utils/normalizeNumbers';

export class Keyset {
  private _id: string;
  private _unit: string;
  private _active: boolean;
  private _keys: Record<number, string> = {};
  private _input_fee_ppk?: number;
  private _final_expiry?: number;
  private _active_from?: number;
  private _active_until?: number;

  constructor(
    id: string,
    unit: string,
    active: boolean,
    input_fee_ppk?: number,
    final_expiry?: number,
    active_from?: number,
    active_until?: number,
  ) {
    this._id = id;
    this._unit = unit;
    this._active = active;
    this._input_fee_ppk = input_fee_ppk;
    this._final_expiry = final_expiry;
    this._active_from = active_from;
    this._active_until = active_until;
  }

  get id(): string {
    return this._id;
  }

  get unit(): string {
    return this._unit;
  }

  /**
   * Whether the keyset takes new outputs.
   *
   * @remarks
   * False from `final_expiry` (NUT-02), whatever the mint reports. Zero means no expiry, as in the
   * keyset id. `toMintKeyset` keeps the mint's own flag.
   */
  get isActive(): boolean {
    const expiry = this._final_expiry;
    return this._active && !(expiry && expiry <= Math.floor(Date.now() / 1000));
  }

  get fee(): number {
    return this._input_fee_ppk ?? 0;
  }

  get expiry(): number | undefined {
    return this._final_expiry;
  }

  /**
   * Unix time from which the mint reports this keyset as active.
   */
  get activeFrom(): number | undefined {
    return this._active_from;
  }

  /**
   * Unix time from which the mint may inactivate this keyset, or undefined if it has announced no
   * inactivation.
   */
  get activeUntil(): number | undefined {
    return this._active_until;
  }

  get hasKeys(): boolean {
    return Object.keys(this._keys).length > 0;
  }

  /**
   * True if the ID is modern byte-encoded hex.
   */
  get hasHexId(): boolean {
    return isValidHex(this._id) && !isLegacyKeysetId(this._id);
  }

  /**
   * Keyset ID version byte (`-1` for base64 or unparseable IDs).
   */
  get version(): number {
    return this.hasHexId ? hexToBytes(this._id)[0] : -1;
  }

  get keys(): Record<number, string> {
    return this._keys;
  }

  set keys(keys: Record<number, string>) {
    this._keys = keys;
  }

  /**
   * To Mint API MintKeyset format.
   *
   * @returns MintKeyset object.
   */
  toMintKeyset(): MintKeyset {
    return {
      id: this._id,
      unit: this._unit,
      active: this._active,
      input_fee_ppk: this._input_fee_ppk,
      active_from: this._active_from,
      active_until: this._active_until,
      final_expiry: this._final_expiry,
    };
  }

  /**
   * To Mint API MintKeys format.
   *
   * @returns MintKeys object.
   */
  toMintKeys(): MintKeys | null {
    if (!this.hasKeys) {
      return null;
    }
    return {
      id: this._id,
      unit: this._unit,
      active: this._active,
      input_fee_ppk: this._input_fee_ppk,
      active_from: this._active_from,
      active_until: this._active_until,
      final_expiry: this._final_expiry,
      keys: this._keys,
    };
  }

  /**
   * Verifies that the keyset's ID matches the derived ID from its keys, unit, and expiry.
   *
   * @returns True if verification succeeds, false otherwise (e.g: no keys or mismatch).
   */
  verify(): boolean {
    if (!this.hasKeys) {
      return false;
    }
    return Keyset.verifyKeysetId(this.toMintKeys()!);
  }

  /**
   * Verifies that a MintKeys DTO has a correct id for its keys/unit/expiry.
   *
   * @returns True if verification succeeds, false otherwise (e.g: no keys, too many keys, one key
   *   serving two denominations, uppercase hex in a v3 key, or mismatch).
   */
  static verifyKeysetId(keys: MintKeys): boolean {
    try {
      const count = keys.keys ? Object.keys(keys.keys).length : 0;
      if (count === 0 || count > MAX_KEYSET_DENOMINATIONS) return false;

      // A keyset id selects one key per amount, so a key repeated across denominations is malformed.
      const distinct = new Set(Object.values(keys.keys).map((k) => k.toLowerCase()));
      if (distinct.size !== count) return false;

      const isDeprecatedBase64 = isLegacyKeysetId(keys.id);
      const versionByte = !isDeprecatedBase64 && isValidHex(keys.id) ? hexToBytes(keys.id)[0] : 0;
      // NUT-00: BLS point hex is lowercase only, and a v3 id is derived from the key bytes, so it
      // cannot tell spellings apart.
      if (versionByte === 2 && Object.values(keys.keys).some((k) => k !== k.toLowerCase())) {
        return false;
      }
      const derivedId = deriveKeysetId(keys.keys, {
        input_fee_ppk: keys.input_fee_ppk,
        expiry: keys.final_expiry,
        unit: keys.unit,
        versionByte,
        isDeprecatedBase64,
      });

      return derivedId === keys.id;
    } catch {
      return false;
    }
  }

  /**
   * Create a Keyset from Mint API DTOs.
   *
   * @param meta The MintKeyset metadata from GetKeysetsResponse.
   * @param keys The MintKeys from GetKeysResponse.
   * @returns Keyset instance.
   */
  static fromMintApi(meta: MintKeyset, keys?: MintKeys): Keyset {
    const nMeta = normalizeMintKeyset(meta);
    const nKeys = keys ? normalizeMintKeys(keys) : undefined;
    const ks = new Keyset(
      nMeta.id,
      nMeta.unit,
      nMeta.active,
      nMeta.input_fee_ppk,
      nMeta.final_expiry,
      nMeta.active_from,
      nMeta.active_until,
    );

    // Sanity checks
    if (nKeys) {
      if (nKeys.id !== nMeta.id) {
        throw new CTSError(`Mismatched keyset ids: meta=${nMeta.id}, keys=${nKeys.id}`);
      }
      if (nKeys.unit !== nMeta.unit) {
        throw new CTSError(`Mismatched keyset units: meta=${nMeta.unit}, keys=${nKeys.unit}`);
      }
      if (
        nKeys.final_expiry !== undefined &&
        nMeta.final_expiry !== undefined &&
        nKeys.final_expiry !== nMeta.final_expiry
      ) {
        throw new CTSError(`Mismatched keyset expiry for id=${nMeta.id}`);
      }
      // All good
      ks.keys = nKeys.keys;
    }
    return ks;
  }
}
