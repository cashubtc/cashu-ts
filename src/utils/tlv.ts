import { bech32 } from '@scure/base';

import { CTSError } from '../model/Errors';
import { PaymentRequestTransportType } from '../wallet/types/payment-requests';
import type {
  PaymentRequestTransport,
  NutrootRequestOption,
} from '../wallet/types/payment-requests';

import { decodeUtf8Field, hasLoneSurrogate } from './bytes';
import { bytesToHex, hexToBytes } from './hex';

/**
 * NUT-10 Spending Condition structure.
 */
export type Nut10SpendingCondition = {
  kind: string;
  data: string;
  tags?: string[][];
};

/**
 * Decoded TLV Payment Request structure.
 */
export type DecodedTLVPaymentRequest = {
  id?: string;
  amount?: bigint;
  unit?: string;
  singleUse?: boolean;
  mints?: string[];
  mintsPreferred?: boolean;
  supportedMethods?: Array<{ method: string; fee?: bigint }>;
  description?: string;
  transports?: PaymentRequestTransport[];
  nut10?: Nut10SpendingCondition;
  nutroot?: NutrootRequestOption;
  keysetVersionByte?: number;
};

/**
 * TLV Tag definitions for Payment Request (NUT-18 version B).
 *
 * | Tag  | Field            | Type      | Description                                                                   |
 * | ---- | ---------------- | --------- | ----------------------------------------------------------------------------- |
 * | 0x01 | id               | string    | Payment identifier                                                            |
 * | 0x02 | amount           | u64       | Amount in base units                                                          |
 * | 0x03 | unit             | u8/string | Currency unit (0x00 = 'sat')                                                  |
 * | 0x04 | single_use       | u8        | Single-use flag: 0=false, 1=true                                              |
 * | 0x05 | mint             | string    | Mint URL (repeatable)                                                         |
 * | 0x06 | description      | string    | Human-readable description                                                    |
 * | 0x07 | transport        | sub-TLV   | Transport configuration (repeatable)                                          |
 * | 0x08 | nut10            | sub-TLV   | NUT-10 spending conditions (not yet implemented)                              |
 * | 0x09 | mint_preferred   | u8        | Mint list strictness flag: 0=false, 1=true; if absent, defaults to 0 (strict) |
 * | 0x0a | supported_method | sub-TLV   | Supported payment method with an optional per-method fee (repeatable)         |
 * | 0x0b | nutroot          | sub-TLV   | Nutroot locking option (NUT-18 `nutroot`)                                     |
 * | 0x0c | keyset_version   | u8        | Highest accepted keyset ID version byte (NUT-18 `kv`)                         |
 */
const TAG_ID = 0x01;
const TAG_AMOUNT = 0x02;
const TAG_UNIT = 0x03;
const TAG_SINGLE_USE = 0x04;
const TAG_MINT = 0x05;
const TAG_DESCRIPTION = 0x06;
const TAG_TRANSPORT = 0x07;
const TAG_NUT10 = 0x08;
const TAG_MINT_PREFERRED = 0x09;
const TAG_SUPPORTED_METHODS = 0x0a;
const TAG_NUTROOT = 0x0b;
const TAG_KEYSET_VERSION = 0x0c;

/**
 * Transport Sub-TLV Tag definitions.
 *
 * | Sub-Tag | Field     | Type    | Description                                       |
 * | ------- | --------- | ------- | ------------------------------------------------- |
 * | 0x01    | kind      | u8      | Transport type: 0=nostr, 1=http_post              |
 * | 0x02    | target    | bytes   | Transport target (pubkey for nostr, URL for post) |
 * | 0x03    | tag_tuple | sub-TLV | Generic tag tuple (repeatable)                    |
 */
const TRANSPORT_TAG_KIND = 0x01;
const TRANSPORT_TAG_TARGET = 0x02;
const TRANSPORT_TAG_TAG_TUPLE = 0x03;

const TRANSPORT_KIND_NOSTR = 0;
const TRANSPORT_KIND_HTTP_POST = 1;

/**
 * NUT-10 Sub-TLV Tag definitions.
 *
 * | Sub-Tag | Field     | Type        | Description                        |
 * | ------- | --------- | ----------- | ---------------------------------- |
 * | 0x01    | kind      | u8          | Secret kind (0=P2PK, 1=HTLC, etc.) |
 * | 0x02    | data      | bytes       | Kind-specific data (UTF-8 encoded) |
 * | 0x03    | tag_tuple | sub-sub-TLV | Tag tuple (repeatable)             |
 */
const NUT10_TAG_KIND = 0x01;
const NUT10_TAG_DATA = 0x02;
const NUT10_TAG_TAG_TUPLE = 0x03;

const NUT10_KIND_P2PK = 0;
const NUT10_KIND_HTLC = 1;

/**
 * Supported Method Sub-TLV Tag definitions (NUT-26 tag 0x0a).
 *
 * | Sub-Tag | Field  | Type   | Description                       |
 * | ------- | ------ | ------ | --------------------------------- |
 * | 0x01    | method | string | Method name, e.g. "bolt11"        |
 * | 0x02    | fee    | u64    | Optional per-method fee; absent=0 |
 */
const SUPPORTED_METHOD_TAG_METHOD = 0x01;
const SUPPORTED_METHOD_TAG_FEE = 0x02;

/**
 * Nutroot Sub-TLV Tag definitions (NUT-26 tag 0x0b). Values are raw bytes, hex in JSON.
 *
 * | Sub-Tag | Field        | Type  | Description                                           |
 * | ------- | ------------ | ----- | ----------------------------------------------------- |
 * | 0x01    | receiver_key | bytes | Static receiver key, 33-byte compressed point         |
 * | 0x02    | leaf         | bytes | Serialized condition leaf (repeatable, request order) |
 * | 0x03    | blind_key    | bytes | Leaf key tagged blind-me, 33 bytes (repeatable)       |
 */
const NUTROOT_TAG_RECEIVER_KEY = 0x01;
const NUTROOT_TAG_LEAF = 0x02;
const NUTROOT_TAG_BLIND_KEY = 0x03;

type TLVPart = {
  tag: number;
  length: number;
  value: Uint8Array;
};

/**
 * Decodes a TLV-encoded Payment Request.
 *
 * @param data - The TLV-encoded data as Uint8Array.
 * @returns Decoded payment request object.
 */
export function decodeTLV(data: Uint8Array): DecodedTLVPaymentRequest {
  const parts = decodeAllParts(data);
  const result: DecodedTLVPaymentRequest = {};

  for (const part of parts) {
    switch (part.tag) {
      case TAG_ID:
        // Singular tags reject a repeat (as the sub-TLV parsers do) rather than
        // let the last value silently win.
        if (result.id !== undefined) {
          throw new CTSError('invalid pr: multiple id fields');
        }
        result.id = parseString(part.value);
        break;
      case TAG_AMOUNT:
        if (result.amount !== undefined) {
          throw new CTSError('invalid pr: multiple amount fields');
        }
        result.amount = parseU64(part.value);
        break;
      case TAG_UNIT:
        if (result.unit !== undefined) {
          throw new CTSError('invalid pr: multiple unit fields');
        }
        if (part.value.length === 1 && part.value[0] === 0) {
          result.unit = 'sat';
        } else {
          result.unit = parseString(part.value);
        }
        break;
      case TAG_SINGLE_USE:
        if (result.singleUse !== undefined) {
          throw new CTSError('invalid pr: multiple single_use fields');
        }
        result.singleUse = parseU8(part.value) === 1;
        break;
      case TAG_MINT:
        if (!result.mints) {
          result.mints = [];
        }
        result.mints.push(parseString(part.value));
        break;
      case TAG_DESCRIPTION:
        if (result.description !== undefined) {
          throw new CTSError('invalid pr: multiple description fields');
        }
        result.description = parseString(part.value);
        break;
      case TAG_TRANSPORT:
        if (!result.transports) {
          result.transports = [];
        }
        result.transports.push(parseTransport(part.value));
        break;
      case TAG_NUT10:
        // NUT-26 tag 0x08 is not repeatable (unlike mint/transport). A second
        // nut10 makes the requested lock ambiguous, so reject rather than guess.
        if (result.nut10) {
          throw new CTSError('invalid pr: multiple nut10 spending conditions');
        }
        result.nut10 = parseNut10(part.value);
        break;
      case TAG_MINT_PREFERRED:
        if (result.mintsPreferred !== undefined) {
          throw new CTSError('invalid pr: multiple mint_preferred fields');
        }
        result.mintsPreferred = parseU8(part.value) === 1;
        break;
      case TAG_NUTROOT:
        // Not repeatable: a second nutroot option makes the requested lock ambiguous.
        if (result.nutroot) {
          throw new CTSError('invalid pr: multiple nutroot options');
        }
        result.nutroot = parseNutrootOption(part.value);
        break;
      case TAG_KEYSET_VERSION:
        if (result.keysetVersionByte !== undefined) {
          throw new CTSError('invalid pr: multiple keyset_version fields');
        }
        result.keysetVersionByte = parseU8(part.value);
        break;
      case TAG_SUPPORTED_METHODS:
        if (!result.supportedMethods) {
          result.supportedMethods = [];
        }
        result.supportedMethods.push(parseSupportedMethod(part.value));
        break;
      default:
        // Ignore unknown tags for forward compatibility
        break;
    }
  }

  return result;
}

/**
 * Decodes all TLV parts from the data.
 */
function decodeAllParts(data: Uint8Array): TLVPart[] {
  const parts: TLVPart[] = [];
  let offset = 0;

  while (offset < data.length) {
    const part = decodeNextPart(data.subarray(offset));
    parts.push(part);
    // Tag (1 byte) + Length (2 bytes) + Value
    offset += 1 + 2 + part.length;
  }

  return parts;
}

/**
 * Decodes the next TLV part from the data.
 *
 * Wire format:
 *
 * - Tag: 1 byte (uint8)
 * - Length: 2 bytes (uint16, big-endian)
 * - Value: `length` bytes.
 */
function decodeNextPart(data: Uint8Array): TLVPart {
  if (data.length < 3) {
    throw new CTSError('TLV data too short: need at least 3 bytes for tag and length');
  }

  const dataView = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = dataView.getUint8(0);
  const length = dataView.getUint16(1, false); // big-endian

  if (data.length < 3 + length) {
    throw new CTSError(`TLV data too short: expected ${3 + length} bytes, got ${data.length}`);
  }

  const value = data.subarray(3, 3 + length);
  return { tag, length, value };
}

function parseString(value: Uint8Array): string {
  return decodeUtf8Field(value);
}

function parseU64(value: Uint8Array): bigint {
  if (value.length !== 8) {
    throw new CTSError(`Invalid u64: expected 8 bytes, got ${value.length}`);
  }
  return new DataView(value.buffer, value.byteOffset, value.byteLength).getBigUint64(0, false);
}

function parseU8(value: Uint8Array): number {
  if (value.length !== 1) {
    throw new CTSError(`Invalid u8: expected 1 byte, got ${value.length}`);
  }
  return value[0];
}

function transportKindToType(kind: number): PaymentRequestTransportType {
  switch (kind) {
    case TRANSPORT_KIND_NOSTR:
      return 'nostr' as PaymentRequestTransportType;
    case TRANSPORT_KIND_HTTP_POST:
      return 'post' as PaymentRequestTransportType;
    default:
      throw new CTSError(`Unsupported transport kind: ${kind}`);
  }
}

function nut10KindToType(kind: number): string {
  switch (kind) {
    case NUT10_KIND_P2PK:
      return 'P2PK';
    case NUT10_KIND_HTLC:
      return 'HTLC';
    default:
      // Unknown kinds decode to their decimal string and re-encode byte-faithfully (NUT-26);
      // validation refuses them downstream (toP2PKOptions -> sendToRequest's guard).
      return String(kind);
  }
}

function parseTransport(value: Uint8Array): PaymentRequestTransport {
  const parts = decodeAllParts(value);

  let kind: number | undefined;
  let targetBytes: Uint8Array | undefined;
  let tags: string[][] | undefined;

  for (const part of parts) {
    switch (part.tag) {
      case TRANSPORT_TAG_KIND:
        // kind/target are singular; a repeat makes the destination ambiguous.
        if (kind !== undefined) {
          throw new CTSError('invalid pr: multiple transport kind fields');
        }
        kind = parseU8(part.value);
        break;
      case TRANSPORT_TAG_TARGET:
        if (targetBytes !== undefined) {
          throw new CTSError('invalid pr: multiple transport target fields');
        }
        targetBytes = part.value;
        break;
      case TRANSPORT_TAG_TAG_TUPLE:
        if (!tags) {
          tags = [];
        }
        tags.push(parseTagTuple(part.value));
        break;
    }
  }

  if (kind === undefined) {
    throw new CTSError('Transport missing required kind field');
  }
  if (targetBytes === undefined) {
    throw new CTSError('Transport missing required target field');
  }

  // Parse target based on kind
  let target: string;
  if (kind === TRANSPORT_KIND_NOSTR) {
    // For nostr, encode as nprofile with pubkey and relay URLs from tag tuples (key "r")
    const relayUrls =
      tags?.filter((tuple) => tuple[0] === 'r').flatMap((tuple) => tuple.slice(1)) ?? [];
    target = encodeNprofile(targetBytes, relayUrls);
    // Remove relay tags since they're now embedded in the nprofile
    tags = tags?.filter((tuple) => tuple[0] !== 'r');
  } else {
    target = parseString(targetBytes);
  }

  // Return undefined for tags if empty
  const finalTags = tags && tags.length > 0 ? tags : undefined;

  return {
    type: transportKindToType(kind),
    target,
    tags: finalTags,
  };
}

/**
 * Parses a NUT-10 spending condition from its TLV value.
 *
 * @param value - The NUT-10 sub-TLV value bytes.
 * @returns Parsed NUT-10 spending condition.
 */
function parseNut10(value: Uint8Array): Nut10SpendingCondition {
  const parts = decodeAllParts(value);

  let kindNum: number | undefined;
  let data: string | undefined;
  let tags: string[][] | undefined;

  for (const part of parts) {
    switch (part.tag) {
      case NUT10_TAG_KIND:
        // kind/data are singular; a duplicate makes the lock ambiguous (last
        // value silently won before), so reject rather than guess.
        if (kindNum !== undefined) {
          throw new CTSError('invalid pr: multiple nut10 kind fields');
        }
        kindNum = parseU8(part.value);
        break;
      case NUT10_TAG_DATA:
        if (data !== undefined) {
          throw new CTSError('invalid pr: multiple nut10 data fields');
        }
        data = parseString(part.value);
        break;
      case NUT10_TAG_TAG_TUPLE:
        if (!tags) {
          tags = [];
        }
        tags.push(parseTagTuple(part.value));
        break;
    }
  }

  if (kindNum === undefined) {
    throw new CTSError('NUT-10 spending condition missing required kind field');
  }
  if (data === undefined) {
    throw new CTSError('NUT-10 spending condition missing required data field');
  }

  // Return undefined for tags if empty
  const finalTags = tags && tags.length > 0 ? tags : undefined;

  return {
    kind: nut10KindToType(kindNum),
    data,
    tags: finalTags,
  };
}

/**
 * Parses a supported method (NUT-26 tag 0x0a) from its sub-TLV value.
 *
 * @param value - The supported_method sub-TLV value bytes.
 * @returns Parsed method with an optional per-method fee.
 */
function parseSupportedMethod(value: Uint8Array): { method: string; fee?: bigint } {
  const parts = decodeAllParts(value);

  let method: string | undefined;
  let fee: bigint | undefined;

  for (const part of parts) {
    switch (part.tag) {
      case SUPPORTED_METHOD_TAG_METHOD:
        // Singular: a duplicate makes the method ambiguous (last value silently
        // won before), so reject rather than guess.
        if (method !== undefined) {
          throw new CTSError('invalid pr: multiple supported_method method fields');
        }
        method = parseString(part.value);
        break;
      case SUPPORTED_METHOD_TAG_FEE:
        if (fee !== undefined) {
          throw new CTSError('invalid pr: multiple supported_method fee fields');
        }
        fee = parseU64(part.value);
        break;
    }
  }

  if (method === undefined) {
    throw new CTSError('supported_method missing required method field');
  }

  return fee !== undefined ? { method, fee } : { method };
}

/**
 * Parses a nutroot locking option (NUT-26 tag 0x0b) from its sub-TLV value.
 *
 * @param value - The nutroot sub-TLV value bytes.
 * @returns Parsed option with hex-encoded keys and leaves, request order preserved.
 */
function parseNutrootOption(value: Uint8Array): NutrootRequestOption {
  const parts = decodeAllParts(value);

  let receiverKey: string | undefined;
  const leaves: string[] = [];
  const blindKeys: string[] = [];

  for (const part of parts) {
    switch (part.tag) {
      case NUTROOT_TAG_RECEIVER_KEY:
        // Singular: a duplicate makes the receiver ambiguous.
        if (receiverKey !== undefined) {
          throw new CTSError('invalid pr: multiple nutroot receiver keys');
        }
        if (part.value.length !== 33) {
          throw new CTSError('nutroot receiver_key must be 33 bytes');
        }
        receiverKey = bytesToHex(part.value);
        break;
      case NUTROOT_TAG_LEAF:
        leaves.push(bytesToHex(part.value));
        break;
      case NUTROOT_TAG_BLIND_KEY:
        if (part.value.length !== 33) {
          throw new CTSError('nutroot blind_key must be 33 bytes');
        }
        blindKeys.push(bytesToHex(part.value));
        break;
    }
  }

  if (receiverKey === undefined) {
    throw new CTSError('nutroot option missing required receiver_key field');
  }

  return {
    receiverKey,
    ...(leaves.length > 0 && { leaves }),
    ...(blindKeys.length > 0 && { blindKeys }),
  };
}

/**
 * Parses a tag tuple from its TLV value.
 *
 * Tag tuple encoding:
 *
 * 1. Key length (1 byte)
 * 2. Key string (UTF-8)
 * 3. For each value:
 *
 *    - Value length (1 byte)
 *    - Value string (UTF-8)
 *
 * @param value - The tag tuple value bytes.
 * @returns Array of strings representing the tuple [key, value1, value2, ...].
 */
function parseTagTuple(value: Uint8Array): string[] {
  const tuple: string[] = [];
  let offset = 0;

  while (offset < value.length) {
    const length = value[offset];
    offset += 1;

    if (value.length - offset < length) {
      throw new CTSError(
        `Tag tuple data too short: expected ${length} bytes, got ${value.length - offset}`,
      );
    }

    const str = parseString(value.subarray(offset, offset + length));
    tuple.push(str);
    offset += length;
  }

  return tuple;
}

/**
 * Encodes a Payment Request into TLV format.
 *
 * @param request - The payment request object to encode.
 * @returns TLV-encoded data as Uint8Array.
 */
export function encodeTLV(request: DecodedTLVPaymentRequest): Uint8Array {
  const parts: Uint8Array[] = [];

  // Encode fields in sequential tag order
  if (request.id) {
    parts.push(encodeTLVPart(TAG_ID, encodeString(request.id)));
  }

  if (request.amount !== undefined) {
    parts.push(encodeTLVPart(TAG_AMOUNT, encodeU64(request.amount)));
  }

  if (request.unit) {
    if (request.unit === 'sat') {
      parts.push(encodeTLVPart(TAG_UNIT, new Uint8Array([0x00])));
    } else {
      // The single byte 0x00 is the wire form of 'sat', so no other unit may encode to it.
      const encodedUnit = encodeString(request.unit);
      if (encodedUnit.length === 1 && encodedUnit[0] === 0) {
        throw new CTSError('invalid pr: unit encoding is reserved for sat');
      }
      parts.push(encodeTLVPart(TAG_UNIT, encodedUnit));
    }
  }

  if (request.singleUse !== undefined) {
    parts.push(encodeTLVPart(TAG_SINGLE_USE, encodeU8(request.singleUse ? 1 : 0)));
  }

  // Repeatable: mint
  if (request.mints && request.mints.length > 0) {
    for (const mint of request.mints) {
      parts.push(encodeTLVPart(TAG_MINT, encodeString(mint)));
    }
  }

  if (request.description) {
    parts.push(encodeTLVPart(TAG_DESCRIPTION, encodeString(request.description)));
  }

  // Repeatable: transport
  if (request.transports && request.transports.length > 0) {
    for (const transport of request.transports) {
      parts.push(encodeTLVPart(TAG_TRANSPORT, encodeTransport(transport)));
    }
  }

  // Not repeatable: single nut10 spending condition (NUT-26 tag 0x08)
  if (request.nut10) {
    parts.push(encodeTLVPart(TAG_NUT10, encodeNut10(request.nut10)));
  }

  if (request.mintsPreferred !== undefined) {
    parts.push(encodeTLVPart(TAG_MINT_PREFERRED, encodeU8(request.mintsPreferred ? 1 : 0)));
  }

  // Repeatable: supported_method
  if (request.supportedMethods && request.supportedMethods.length > 0) {
    for (const method of request.supportedMethods) {
      parts.push(encodeTLVPart(TAG_SUPPORTED_METHODS, encodeSupportedMethod(method)));
    }
  }

  // Not repeatable: single nutroot locking option (NUT-26 tag 0x0b)
  if (request.nutroot) {
    parts.push(encodeTLVPart(TAG_NUTROOT, encodeNutrootOption(request.nutroot)));
  }

  if (request.keysetVersionByte !== undefined) {
    parts.push(encodeTLVPart(TAG_KEYSET_VERSION, encodeU8(request.keysetVersionByte)));
  }

  // Concatenate all parts
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
}

/**
 * Encodes a single TLV part.
 *
 * @param tag - The tag byte.
 * @param value - The value bytes.
 * @returns Encoded TLV part (tag + length + value).
 */
function encodeTLVPart(tag: number, value: Uint8Array): Uint8Array {
  const length = value.length;
  if (length > 0xffff) {
    throw new CTSError(`TLV value too long: ${length} bytes (max 65535)`);
  }

  const result = new Uint8Array(3 + length);
  result[0] = tag;
  // Write length as big-endian uint16
  result[1] = (length >> 8) & 0xff;
  result[2] = length & 0xff;
  result.set(value, 3);

  return result;
}

function encodeString(str: string): Uint8Array {
  // Ill-formed UTF-16 would be written as its U+FFFD replacement and decode as a different string
  if (hasLoneSurrogate(str)) throw new CTSError('TLV text must be well-formed UTF-16');
  return new TextEncoder().encode(str);
}

function encodeU64(value: bigint): Uint8Array {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setBigUint64(0, value, false); // big-endian
  return new Uint8Array(buffer);
}

function encodeU8(value: number): Uint8Array {
  return new Uint8Array([value]);
}

function transportTypeToKind(type: PaymentRequestTransportType): number {
  switch (type) {
    case PaymentRequestTransportType.NOSTR:
      return TRANSPORT_KIND_NOSTR;
    case PaymentRequestTransportType.POST:
      return TRANSPORT_KIND_HTTP_POST;
    default:
      throw new CTSError(`Unsupported transport type: ${type as string}`);
  }
}

function nut10TypeToKind(type: string): number {
  switch (type) {
    case 'P2PK':
      return NUT10_KIND_P2PK;
    case 'HTLC':
      return NUT10_KIND_HTLC;
    default: {
      // A preserved unknown kind: its decimal string maps back to the wire byte (NUT-26).
      const kind = /^\d{1,3}$/.test(type) ? Number(type) : NaN;
      if (Number.isInteger(kind) && kind <= 0xff) return kind;
      throw new CTSError(`Unsupported NUT-10 type: ${type}`);
    }
  }
}

/**
 * Encodes a transport into its TLV sub-structure.
 *
 * @param transport - The transport to encode.
 * @returns Encoded transport sub-TLV.
 */
function encodeTransport(transport: PaymentRequestTransport): Uint8Array {
  const parts: Uint8Array[] = [];
  const kind = transportTypeToKind(transport.type);

  // Encode kind
  parts.push(encodeTLVPart(TRANSPORT_TAG_KIND, encodeU8(kind)));

  // Handle target based on transport type
  let targetBytes: Uint8Array;
  let relayTags: string[][] = [];

  if (transport.type === PaymentRequestTransportType.NOSTR) {
    const { pubkey, relays } = decodeNostrTarget(transport.target);
    targetBytes = pubkey;
    // Create relay tags
    relayTags = relays.map((relay) => ['r', relay]);
  } else {
    targetBytes = encodeString(transport.target);
  }

  // Encode target
  parts.push(encodeTLVPart(TRANSPORT_TAG_TARGET, targetBytes));

  // Merge relay tags with existing tags (for nostr) and encode
  const allTags = [...relayTags, ...(transport.tags || [])];
  if (allTags.length > 0) {
    for (const tag of allTags) {
      parts.push(encodeTLVPart(TRANSPORT_TAG_TAG_TUPLE, encodeTagTuple(tag)));
    }
  }

  // Concatenate all sub-parts
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
}

/**
 * Encodes a NUT-10 spending condition into its TLV sub-structure.
 *
 * @param nut10 - The NUT-10 spending condition to encode.
 * @returns Encoded NUT-10 sub-TLV.
 */
function encodeNut10(nut10: Nut10SpendingCondition): Uint8Array {
  const parts: Uint8Array[] = [];
  const kind = nut10TypeToKind(nut10.kind);

  // Encode kind
  parts.push(encodeTLVPart(NUT10_TAG_KIND, encodeU8(kind)));

  // Encode data
  parts.push(encodeTLVPart(NUT10_TAG_DATA, encodeString(nut10.data)));

  // Encode tags if present
  if (nut10.tags && nut10.tags.length > 0) {
    for (const tag of nut10.tags) {
      parts.push(encodeTLVPart(NUT10_TAG_TAG_TUPLE, encodeTagTuple(tag)));
    }
  }

  // Concatenate all sub-parts
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
}

/**
 * Encodes a supported method into its TLV sub-structure (NUT-26 tag 0x0a).
 *
 * @param method - The method name with an optional per-method fee.
 * @returns Encoded supported_method sub-TLV.
 */
function encodeSupportedMethod(method: { method: string; fee?: bigint }): Uint8Array {
  const parts: Uint8Array[] = [];
  parts.push(encodeTLVPart(SUPPORTED_METHOD_TAG_METHOD, encodeString(method.method)));
  if (method.fee !== undefined) {
    parts.push(encodeTLVPart(SUPPORTED_METHOD_TAG_FEE, encodeU64(method.fee)));
  }

  // Concatenate all sub-parts
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
}

/**
 * Encodes a nutroot locking option into its TLV sub-structure (NUT-26 tag 0x0b).
 *
 * @param nutroot - The option with hex-encoded keys and leaves.
 * @returns Encoded nutroot sub-TLV; leaves keep request order.
 */
function encodeNutrootOption(nutroot: NutrootRequestOption): Uint8Array {
  const receiverKey = hexToBytes(nutroot.receiverKey);
  if (receiverKey.length !== 33) {
    throw new CTSError('nutroot receiver_key must be 33 bytes');
  }
  const parts: Uint8Array[] = [encodeTLVPart(NUTROOT_TAG_RECEIVER_KEY, receiverKey)];
  for (const leaf of nutroot.leaves ?? []) {
    parts.push(encodeTLVPart(NUTROOT_TAG_LEAF, hexToBytes(leaf)));
  }
  for (const key of nutroot.blindKeys ?? []) {
    const keyBytes = hexToBytes(key);
    if (keyBytes.length !== 33) {
      throw new CTSError('nutroot blind_key must be 33 bytes');
    }
    parts.push(encodeTLVPart(NUTROOT_TAG_BLIND_KEY, keyBytes));
  }

  // Concatenate all sub-parts
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
}

/**
 * Encodes a tag tuple into its TLV value format.
 *
 * @param tuple - Array of strings [key, value1, value2, ...].
 * @returns Encoded tag tuple.
 */
function encodeTagTuple(tuple: string[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];

  for (const str of tuple) {
    const encoded = encoder.encode(str);
    if (encoded.length > 255) {
      throw new CTSError(`Tag tuple string too long: ${str} (max 255 bytes)`);
    }
    // 1-byte length prefix + string bytes
    const part = new Uint8Array(1 + encoded.length);
    part[0] = encoded.length;
    part.set(encoded, 1);
    parts.push(part);
  }

  // Concatenate all parts
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
}

/**
 * Reads a nostr target (`nprofile`, or `npub` per NUT-26) into its pubkey and relays.
 */
function decodeNostrTarget(target: string): { pubkey: Uint8Array; relays: string[] } {
  if (!target.toLowerCase().startsWith('npub1')) return decodeNprofile(target);
  let pubkey: Uint8Array;
  try {
    pubkey = new Uint8Array(bech32.fromWords(bech32.decode(target as `npub1${string}`).words));
  } catch (cause) {
    throw new CTSError('Invalid npub: not a valid bech32 string', { cause });
  }
  if (pubkey.length !== 32) {
    throw new CTSError(`Invalid pubkey length: expected 32 bytes, got ${pubkey.length}`);
  }
  return { pubkey, relays: [] };
}

/**
 * Decodes an nprofile string to extract the pubkey and relay URLs.
 *
 * @param nprofile - Bech32m encoded nprofile string.
 * @returns Object containing pubkey (32 bytes) and array of relay URLs.
 */
export function decodeNprofile(nprofile: string): { pubkey: Uint8Array; relays: string[] } {
  let prefix: string;
  let data: Uint8Array;
  try {
    const decoded = bech32.decode(nprofile as `${string}1${string}`, 1024);
    prefix = decoded.prefix;
    data = new Uint8Array(bech32.fromWords(decoded.words));
  } catch (cause) {
    throw new CTSError('Invalid nprofile: not a valid bech32 string', { cause });
  }
  if (prefix !== 'nprofile') {
    throw new CTSError(`Invalid nprofile: expected prefix 'nprofile', got '${prefix}'`);
  }

  // Parse TLV structure (1-byte T, 1-byte L format)
  let pubkey: Uint8Array | undefined;
  const relays: string[] = [];
  let offset = 0;

  while (offset < data.length) {
    if (offset + 2 > data.length) {
      throw new CTSError('Nprofile TLV data too short');
    }

    const tag = data[offset];
    const length = data[offset + 1];
    offset += 2;

    if (offset + length > data.length) {
      throw new CTSError(`Nprofile TLV value too short: expected ${length} bytes`);
    }

    const value = data.subarray(offset, offset + length);
    offset += length;

    if (tag === 0x00) {
      // Pubkey: exactly one per nprofile (relays are the repeatable record).
      if (pubkey !== undefined) {
        throw new CTSError('Nprofile contains multiple pubkeys');
      }
      if (value.length !== 32) {
        throw new CTSError(`Invalid pubkey length: expected 32 bytes, got ${value.length}`);
      }
      pubkey = value;
    } else if (tag === 0x01) {
      // Relay URL
      relays.push(decodeUtf8Field(value));
    }
    // Ignore unknown tags
  }

  if (!pubkey) {
    throw new CTSError('Nprofile missing required pubkey');
  }

  return { pubkey, relays };
}

/**
 * Encodes a 32-byte public key and a list of relay URLs into a bech32m encoded string.
 *
 * @param pubkey - 32-byte public key as Uint8Array.
 * @param relays - Array of relay URLs.
 * @returns Bech32m encoded string.
 */
export function encodeNprofile(pubkey: Uint8Array, relays: string[]): string {
  const tlv = encodePubkeyRelaysTLV(pubkey, relays);
  try {
    return bech32.encode('nprofile', bech32.toWords(tlv), 1024);
  } catch (cause) {
    throw new CTSError('Cannot encode as nprofile', { cause });
  }
}

/**
 * Encodes a 32-byte public key and a list of relay URLs into a TLV structure.
 *
 * Wire format (1-byte T, 1-byte L):
 *
 * - T=0x00: 32-byte public key.
 * - T=0x01: relay URL (repeatable)
 *
 * @param pubkey - 32-byte public key as Uint8Array.
 * @param relays - Array of relay URLs.
 * @returns TLV-encoded Uint8Array.
 */
function encodePubkeyRelaysTLV(pubkey: Uint8Array, relays: string[]): Uint8Array {
  if (pubkey.length !== 32) {
    throw new CTSError(`Invalid pubkey: expected 32 bytes, got ${pubkey.length}`);
  }

  const encoder = new TextEncoder();
  const encodedRelays = relays.map((relay) => encoder.encode(relay));

  // Validate relay lengths fit in 1 byte
  for (let i = 0; i < encodedRelays.length; i++) {
    if (encodedRelays[i].length > 255) {
      throw new CTSError(`Relay URL too long: ${relays[i]} (max 255 bytes)`);
    }
  }

  // Calculate total size: pubkey (1 + 1 + 32) + relays (1 + 1 + len each)
  const totalSize = 2 + 32 + encodedRelays.reduce((sum, r) => sum + 2 + r.length, 0);
  const result = new Uint8Array(totalSize);

  let offset = 0;

  // Write pubkey: T=0x00, L=32, V=<32 bytes>
  result[offset++] = 0x00;
  result[offset++] = 32;
  result.set(pubkey, offset);
  offset += 32;

  // Write each relay: T=0x01, L=<len>, V=<UTF-8 string>
  for (const relay of encodedRelays) {
    result[offset++] = 0x01;
    result[offset++] = relay.length;
    result.set(relay, offset);
    offset += relay.length;
  }

  return result;
}
