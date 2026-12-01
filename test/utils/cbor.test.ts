import { hexToBytes } from '@noble/curves/utils.js';
import { test, describe, expect } from 'vitest';

import {
  decodeCBOR,
  encodeCBOR,
  decodeBase64UrlToUint8,
  encodeUint8ToBase64Url,
  MAX_CBOR_NODES,
} from '../../src/utils';
// Note: do NOT import 'fs' or 'path' at top-level — the browser test runner
// will attempt to import them and Vite externalizes those modules which causes
// runtime errors. Load them dynamically inside a Node-only guard below.

// Test Polyfills for Node Buffer (which is not properly polyfilled in vite browser tests)
const base64urlEncode = encodeUint8ToBase64Url;
const base64urlDecode = decodeBase64UrlToUint8;

// Basic CBOR scalar/vector coverage is provided by the external test vectors
// in `test/cbor-test-vectors/appendix_a.json` (the per-vector harness below).
// Focused unit tests below exercise guardrails, header forms, and edge-cases
// that are not covered by the appendix vectors.

const encoderThrows = [
  { name: 'Symbol', decoded: Symbol('x'), throws: /Unsupported type/ },
  { name: 'function', decoded: (() => {}) as any, throws: /Unsupported type/ },
  { name: 'array too long', decoded: new Array(70000).fill(0), throws: /Unsupported array length/ },
];

const decoderThrows = [
  { name: 'unsupported major type', buf: new Uint8Array([0xc0]), throws: /Unsupported major type/ },
  {
    name: 'unsupported length additionalInfo 31',
    buf: new Uint8Array([0x1f]),
    throws: /Unsupported length/,
  },
  {
    name: 'byte string length exceeds data length',
    buf: new Uint8Array([0x58, 0x05, 0x01, 0x02]),
    throws: /Byte string length exceeds data length/,
  },
  {
    name: 'string length exceeds data length',
    buf: new Uint8Array([0x78, 0x05, 0x61, 0x62]),
    throws: /String length exceeds data length/,
  },
  {
    name: 'map invalid key type',
    buf: new Uint8Array([0xa1, 0x80, 0x01]),
    throws: /Invalid key type/,
  },
  {
    name: 'unexpected end empty buffer',
    buf: new Uint8Array([]),
    throws: /Unexpected end of data/,
  },
  {
    name: 'unexpected end truncated initial',
    buf: new Uint8Array([0x18]),
    throws: /Unexpected end of data/,
  },
  {
    name: 'unexpected end in a one-byte simple value',
    buf: new Uint8Array([0xf8]),
    throws: /Unexpected end of data/,
  },
  {
    // 0xf8 0x18: simple value 24, the first of the reserved range 24..31.
    name: 'reserved simple value in the two-byte form',
    buf: new Uint8Array([0xf8, 0x18]),
    throws: /Invalid extended simple value/,
  },
  {
    name: 'unexpected end in a float16',
    buf: new Uint8Array([0xf9, 0x3c]),
    throws: /Unexpected end of data/,
  },
  {
    name: 'unknown simple value additionalInfo0',
    buf: new Uint8Array([0xe0]),
    throws: /Unknown simple value: 0/,
  },
  {
    name: 'unknown simple or float additionalInfo 28',
    buf: new Uint8Array([0xfc]),
    throws: /Unknown simple or float value: 28/,
  },
  {
    name: 'byte string 8-byte length > buffer',
    buf: Uint8Array.from([0x5b, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x02, 0x01, 0x02]),
    throws: /Byte string length exceeds data length/,
  },
  {
    name: 'break byte outside an indefinite-length item',
    buf: new Uint8Array([0xff]),
    throws: /Unexpected break byte/,
  },
  {
    name: 'indefinite-length array that never ends',
    buf: new Uint8Array([0x9f, 0x01]),
    throws: /Unexpected end of data/,
  },
  {
    // 0x5f 0x61 0x01 0xff: an indefinite byte string holding a text string chunk.
    name: 'chunk of another type in an indefinite-length string',
    buf: new Uint8Array([0x5f, 0x61, 0x01, 0xff]),
    throws: /Invalid chunk/,
  },
  {
    // 0x7f 0x41 0x61 0xff: the mirror case, a text string holding a byte string chunk.
    name: 'byte string chunk in an indefinite-length text string',
    buf: new Uint8Array([0x7f, 0x41, 0x61, 0xff]),
    throws: /Invalid chunk/,
  },
  {
    // 0x5f 0x5f 0x41 0x01 0xff 0xff: a chunk that is itself of indefinite length.
    name: 'chunk of indefinite length in an indefinite-length string',
    buf: new Uint8Array([0x5f, 0x5f, 0x41, 0x01, 0xff, 0xff]),
    throws: /Invalid chunk/,
  },
  {
    // 0x7f 0x61 0xe2 0x61 0x82 0x61 0xac 0xff: U+20AC one byte per chunk. A chunk can only
    // start at a code point boundary, so each of these is malformed UTF-8 on its own.
    name: 'code point split over the chunks of an indefinite-length text string',
    buf: Uint8Array.from([0x7f, 0x61, 0xe2, 0x61, 0x82, 0x61, 0xac, 0xff]),
    throws: /Malformed UTF-8/,
  },
  {
    // 0x5f 0x42 0x01: a byte string chunk of two bytes, with one left in the data.
    name: 'byte string chunk longer than the data',
    buf: Uint8Array.from([0x5f, 0x42, 0x01]),
    throws: /Byte string length exceeds data length/,
  },
  {
    name: 'break byte as an item of a definite-length array',
    buf: new Uint8Array([0x81, 0xff]),
    throws: /Unexpected break byte/,
  },
  {
    name: 'break byte as a key of a definite-length map',
    buf: new Uint8Array([0xa1, 0xff]),
    throws: /Unexpected break byte/,
  },
  {
    // 0xbf 0x01 0xff: the key 1, then the break where its value should be.
    name: 'break byte in place of a value in an indefinite-length map',
    buf: new Uint8Array([0xbf, 0x01, 0xff]),
    throws: /Unexpected break byte/,
  },
  {
    // 0xbf 0x61 0x61 0x01 0x61 0x61 0x02 0xff: { "a": 1, "a": 2 }.
    name: 'duplicate key in an indefinite-length map',
    buf: new Uint8Array([0xbf, 0x61, 0x61, 0x01, 0x61, 0x61, 0x02, 0xff]),
    throws: /Duplicate map key/,
  },
  {
    // 0xbf 0x41 0x01 0x01 0xff: a byte string as the key.
    name: 'invalid key type in an indefinite-length map',
    buf: new Uint8Array([0xbf, 0x41, 0x01, 0x01, 0xff]),
    throws: /Invalid key type/,
  },
  {
    name: 'trailing bytes after an indefinite-length array',
    buf: new Uint8Array([0x9f, 0xff, 0x00]),
    throws: /trailing bytes/,
  },
];

describe('cbor decoder', () => {
  // Basic decoding coverage is provided by the external appendix_a.json
  // per-vector harness further below. Keep focused decoder unit tests here.

  test('decode simple value in next byte (additionalInfo 24) returns next byte', () => {
    // 0xf8 <next byte>, byte >= 32 -> unassigned simple value, decoded as a plain number
    const buf = new Uint8Array([0xf8, 0x20]);
    const v = decodeCBOR(buf) as number;
    expect(v).toBe(0x20);
  });

  test('rejects an extended simple value below 32 instead of decoding it as a number', () => {
    // 0xf8 0x14 is a non-minimal encoding of simple value 20 (false). Treating it as the
    // number 20 lets a boolean consumer read a false-carrying byte as truthy.
    const extendedFalse = new Uint8Array([0xf8, 0x14]);
    expect(() => decodeCBOR(extendedFalse)).toThrow(/simple/i);
  });

  test('preserves a leading U+FEFF in a decoded map key instead of stripping it as a BOM', () => {
    // CBOR map { "<BOM>a": 1000 }. The three UTF-8 BOM bytes are part of the declared
    // four-byte text key and must not be consumed as framing.
    const buf = new Uint8Array([0xa1, 0x64, 0xef, 0xbb, 0xbf, 0x61, 0x19, 0x03, 0xe8]);
    const result = decodeCBOR(buf) as Record<string, unknown>;
    const key = '\uFEFFa';

    expect(Object.prototype.hasOwnProperty.call(result, 'a')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result, key)).toBe(true);
    expect(result[key]).toBe(1000);
  });

  test('rejects a map key that is not valid UTF-8', () => {
    // 0x61 0xff: a one-byte text string whose sole byte is not valid UTF-8.
    const buf = new Uint8Array([0xa1, 0x61, 0xff, 0x01]);
    expect(() => decodeCBOR(buf)).toThrow();
  });

  test('rejects a map containing a duplicate key', () => {
    // CBOR map { a: 1, a: 1000 }. Last-wins would silently pick 1000.
    const buf = new Uint8Array([0xa2, 0x61, 0x61, 0x01, 0x61, 0x61, 0x19, 0x03, 0xe8]);
    expect(() => decodeCBOR(buf)).toThrow(/duplicate/i);
  });

  test('rejects arrays large enough to amplify per-item allocation cost', () => {
    // The encoder itself never emits an array this long. Hand-written CBOR can still declare
    // the count and encode each empty map in one byte, forcing the decoder to allocate an
    // object and array slot per byte of input.
    const itemCount = MAX_CBOR_NODES + 40_000;
    const buf = new Uint8Array(5 + itemCount);
    buf[0] = 0x9a;
    buf[1] = (itemCount >>> 24) & 0xff;
    buf[2] = (itemCount >>> 16) & 0xff;
    buf[3] = (itemCount >>> 8) & 0xff;
    buf[4] = itemCount & 0xff;
    buf.fill(0xa0, 5);

    expect(() => decodeCBOR(buf)).toThrow(/budget|too many|limit/i);
  });

  test('rejects maps large enough to amplify per-entry allocation cost', () => {
    const entryCount = MAX_CBOR_NODES + 40_000;
    // Definite-length map followed by unique uint32 keys and null values.
    const encoded: number[] = [
      0xba,
      (entryCount >>> 24) & 0xff,
      (entryCount >>> 16) & 0xff,
      (entryCount >>> 8) & 0xff,
      entryCount & 0xff,
    ];
    for (let i = 0; i < entryCount; i++) {
      encoded.push(0x1a, (i >>> 24) & 0xff, (i >>> 16) & 0xff, (i >>> 8) & 0xff, i & 0xff, 0xf6);
    }

    expect(() => decodeCBOR(Uint8Array.from(encoded))).toThrow(/budget|too many|limit/i);
  });

  test('accepts an array right at the node budget', () => {
    const itemCount = MAX_CBOR_NODES;
    const buf = new Uint8Array(5 + itemCount);
    buf[0] = 0x9a;
    buf[1] = (itemCount >>> 24) & 0xff;
    buf[2] = (itemCount >>> 16) & 0xff;
    buf[3] = (itemCount >>> 8) & 0xff;
    buf[4] = itemCount & 0xff;
    // The rest of the buffer is left zeroed: each 0x00 byte is a valid one-byte item (unsigned 0).

    const result = decodeCBOR(buf) as number[];
    expect(result.length).toBe(itemCount);
  });

  test('rejects an array one item past the node budget', () => {
    const itemCount = MAX_CBOR_NODES + 1;
    const buf = new Uint8Array(5 + itemCount);
    buf[0] = 0x9a;
    buf[1] = (itemCount >>> 24) & 0xff;
    buf[2] = (itemCount >>> 16) & 0xff;
    buf[3] = (itemCount >>> 8) & 0xff;
    buf[4] = itemCount & 0xff;

    expect(() => decodeCBOR(buf)).toThrow(/budget|too many|limit/i);
  });

  test('decodes indefinite-length arrays, maps and strings', () => {
    // 0x9f 0x01 0x82 0x02 0x03 0xbf 0x61 0x61 0x01 0xff 0xff: [1, [2, 3], { "a": 1 }] with the
    // outer array and the map of indefinite length, the inner array not.
    const nested = Uint8Array.from([
      0x9f, 0x01, 0x82, 0x02, 0x03, 0xbf, 0x61, 0x61, 0x01, 0xff, 0xff,
    ]);
    expect(decodeCBOR(nested)).toEqual([1, [2, 3], { a: 1 }]);

    // 0x5f 0x41 0x01 0x42 0x02 0x03 0xff: the byte string 0x010203 in two chunks.
    const bytes = Uint8Array.from([0x5f, 0x41, 0x01, 0x42, 0x02, 0x03, 0xff]);
    expect(decodeCBOR(bytes)).toEqual(new Uint8Array([1, 2, 3]));

    // 0x7f 0x61 0x61 0x63 0xe2 0x82 0xac 0xff: "a€" in two chunks, the second a whole code point.
    const text = Uint8Array.from([0x7f, 0x61, 0x61, 0x63, 0xe2, 0x82, 0xac, 0xff]);
    expect(decodeCBOR(text)).toBe('a€');

    // With the break straight after the header, each is empty.
    expect(decodeCBOR(Uint8Array.from([0x9f, 0xff]))).toEqual([]);
    expect(decodeCBOR(Uint8Array.from([0xbf, 0xff]))).toEqual({});
    expect(decodeCBOR(Uint8Array.from([0x5f, 0xff]))).toEqual(new Uint8Array(0));
    expect(decodeCBOR(Uint8Array.from([0x7f, 0xff]))).toBe('');
  });

  test('bounds indefinite-length items by the node budget, with no count to check', () => {
    // Each byte after the header is one node: 0x00 an array item (unsigned 0), 0x40 an empty
    // byte string chunk, 0x60 an empty text string chunk.
    const nodes: Array<[number, number, unknown]> = [
      [0x9f, 0x00, new Array(MAX_CBOR_NODES).fill(0)],
      [0x5f, 0x40, new Uint8Array(0)],
      [0x7f, 0x60, ''],
    ];
    for (const [header, node, atLimit] of nodes) {
      const over = new Uint8Array(2 + MAX_CBOR_NODES);
      over[0] = header;
      over.fill(node, 1);
      expect(() => decodeCBOR(over)).toThrow(/budget|too many|limit/i);

      // One node fewer, closed by the break byte, decodes.
      const limit = new Uint8Array(2 + MAX_CBOR_NODES);
      limit[0] = header;
      limit.fill(node, 1, 1 + MAX_CBOR_NODES);
      limit[limit.length - 1] = 0xff;
      expect(decodeCBOR(limit)).toEqual(atLimit);
    }
  });

  test('bounds an indefinite-length map by the node budget', () => {
    // 0xbf, then unique uint32 keys with null values (one node per entry), then the break.
    const mapOf = (entryCount: number) => {
      const buf = new Uint8Array(2 + entryCount * 6);
      const view = new DataView(buf.buffer);
      buf[0] = 0xbf;
      for (let i = 0; i < entryCount; i++) {
        buf[1 + i * 6] = 0x1a;
        view.setUint32(2 + i * 6, i);
        buf[6 + i * 6] = 0xf6;
      }
      buf[buf.length - 1] = 0xff;
      return buf;
    };
    expect(() => decodeCBOR(mapOf(MAX_CBOR_NODES + 1))).toThrow(/budget|too many|limit/i);
    const atLimit = decodeCBOR(mapOf(MAX_CBOR_NODES)) as Record<string, unknown>;
    expect(Object.keys(atLimit).length).toBe(MAX_CBOR_NODES);
  });

  test('counts string chunks and the array items around them against one node budget', () => {
    // 0x9f, then byte strings of one empty chunk each (0x5f 0x40 0xff), then the break: two
    // nodes per item, one for the array slot and one for the chunk.
    const arrayOf = (itemCount: number) => {
      const buf = new Uint8Array(2 + itemCount * 3);
      buf[0] = 0x9f;
      for (let i = 0; i < itemCount; i++) {
        buf.set([0x5f, 0x40, 0xff], 1 + i * 3);
      }
      buf[buf.length - 1] = 0xff;
      return buf;
    };
    const half = MAX_CBOR_NODES / 2;
    expect(() => decodeCBOR(arrayOf(half + 1))).toThrow(/budget|too many|limit/i);
    expect(decodeCBOR(arrayOf(half))).toHaveLength(half);
  });

  test('a decoded map is an ordinary object: its entries can be changed and removed', () => {
    // 0xa1 0x61 0x61 0x01: { "a": 1 }
    const result = decodeCBOR(new Uint8Array([0xa1, 0x61, 0x61, 0x01])) as Record<string, unknown>;
    result.a = 2;
    expect(result.a).toBe(2);
    expect(delete result.a).toBe(true);
    expect('a' in result).toBe(false);
  });

  test('an unsigned 8-byte value is a number up to MAX_SAFE_INTEGER and a bigint past it', () => {
    // 0x1b 0x001fffffffffffff is 2^53 - 1, 0x1b 0x0020000000000000 is 2^53.
    const atLimit = Uint8Array.from([0x1b, 0x00, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    const pastLimit = Uint8Array.from([0x1b, 0x00, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    expect(decodeCBOR(atLimit)).toBe(Number.MAX_SAFE_INTEGER);
    expect(decodeCBOR(pastLimit)).toBe(2n ** 53n);
  });

  test('a negative 8-byte value is a number down to MIN_SAFE_INTEGER and a bigint past it', () => {
    // 0x3b 0x001ffffffffffffe is 1 - 2^53, 0x3b 0x001fffffffffffff is -(2^53).
    const atLimit = Uint8Array.from([0x3b, 0x00, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe]);
    const pastLimit = Uint8Array.from([0x3b, 0x00, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    expect(decodeCBOR(atLimit)).toBe(Number.MIN_SAFE_INTEGER);
    expect(decodeCBOR(pastLimit)).toBe(-(2n ** 53n));
  });

  test('decodeMap does not let a __proto__ key reparent or pollute the result', () => {
    // CBOR for {"__proto__": {"polluted": true}}. Assigning this key with `map[k] = v`
    // would hit the prototype setter and reparent the decoded object.
    const buf = new Uint8Array([
      0xa1, 0x69, 0x5f, 0x5f, 0x70, 0x72, 0x6f, 0x74, 0x6f, 0x5f, 0x5f, 0xa1, 0x68, 0x70, 0x6f,
      0x6c, 0x6c, 0x75, 0x74, 0x65, 0x64, 0xf5,
    ]);
    const result = decodeCBOR(buf) as Record<string, unknown>;
    // Prototype untouched, no inherited "polluted" leaks in (globally or on the result).
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(result.polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // The entry is preserved as an own data key, not applied as a prototype.
    expect(Object.prototype.hasOwnProperty.call(result, '__proto__')).toBe(true);
  });

  test.each([
    // 0x81: an array of length 1.
    { name: 'definite-length arrays', level: [0x81] },
    { name: 'indefinite-length arrays', level: [0x9f] },
    // 0xbf 0x00: a map whose key 0 holds the next level.
    { name: 'indefinite-length maps, nested as the value', level: [0xbf, 0x00] },
    // 0xbf alone: a map whose first key is the next level.
    { name: 'indefinite-length maps, nested as the key', level: [0xbf] },
  ])('deeply nested $name fail with a CTSError, not a stack overflow', ({ level }) => {
    // Nesting far past the depth cap must throw a CTSError rather than a RangeError that a
    // decode-on-paste consumer would not catch.
    const depth = 60000;
    const buf = new Uint8Array(depth * level.length + 1);
    for (let i = 0; i < depth; i++) {
      buf.set(level, i * level.length);
    }
    expect(() => decodeCBOR(buf)).toThrow(/nesting exceeds the maximum depth/);
  });

  test('trailing bytes after a complete item are rejected', () => {
    const encoded = encodeCBOR({ a: 1 });
    const withJunk = new Uint8Array(encoded.length + 1);
    withJunk.set(encoded);
    withJunk[encoded.length] = 0x00;
    expect(decodeCBOR(encoded)).toStrictEqual({ a: 1 });
    expect(() => decodeCBOR(withJunk)).toThrow(/trailing bytes/);
  });

  test('decode float16 (0xf9) and float32 (0xfa) paths', () => {
    // float16 0x3c00 -> 1.0
    const f16 = new Uint8Array([0xf9, 0x3c, 0x00]);
    const v16 = decodeCBOR(f16) as number;
    expect(v16).toBeCloseTo(1.0);

    // float32 1.5 -> 0x3fc00000
    const f32 = new Uint8Array([0xfa, 0x3f, 0xc0, 0x00, 0x00]);
    const v32 = decodeCBOR(f32) as number;
    expect(v32).toBeCloseTo(1.5);
  });

  test('decode float16 subnormal, infinity and NaN cases', () => {
    // subnormal: exponent = 0, fraction = 1 -> value = 2^-24
    const sub = new Uint8Array([0xf9, 0x00, 0x01]);
    const vsub = decodeCBOR(sub) as number;
    expect(vsub).toBeCloseTo(2 ** -24);

    // positive infinity: 0x7c00
    const inf = new Uint8Array([0xf9, 0x7c, 0x00]);
    const vinf = decodeCBOR(inf) as number;
    expect(vinf).toBe(Infinity);

    // NaN: 0x7c01 (exponent all ones, fraction non-zero)
    const nan = new Uint8Array([0xf9, 0x7c, 0x01]);
    const vnan = decodeCBOR(nan) as number;
    expect(Number.isNaN(vnan)).toBe(true);
  });

  test('decode negative float16 cases exercise sign bit', () => {
    // negative subnormal: sign=1, exponent=0, fraction=1 -> bits 0x8001
    const negSub = new Uint8Array([0xf9, 0x80, 0x01]);
    const vnegSub = decodeCBOR(negSub) as number;
    expect(vnegSub).toBeCloseTo(-(2 ** -14) * (1 / 1024));

    // negative 1.0: bits 0xbc00
    const negOne = new Uint8Array([0xf9, 0xbc, 0x00]);
    const vnegOne = decodeCBOR(negOne) as number;
    expect(vnegOne).toBeCloseTo(-1.0);

    // negative infinity: 0xfc00
    const negInf = new Uint8Array([0xf9, 0xfc, 0x00]);
    const vnegInf = decodeCBOR(negInf) as number;
    expect(vnegInf).toBe(-Infinity);
  });

  test.each(decoderThrows)('decode throws for $name', ({ buf, throws }) => {
    expect(() => decodeCBOR(buf)).toThrow(throws);
  });

  test('decode byte string with 8-byte length (additionalInfo 27) decodes when hi=0,lo=5', () => {
    // initial byte 0x5b = major type 2 (byte string) with additionalInfo 27
    // next 8 bytes are big-endian hi,lo. hi=0, lo=5 -> length 5
    const data = Uint8Array.from([
      0x5b,
      0x00,
      0x00,
      0x00,
      0x00, // hi
      0x00,
      0x00,
      0x00,
      0x05, // lo = 5
      0x01,
      0x02,
      0x03,
      0x04,
      0x05,
    ]);
    const res = decodeCBOR(data) as Uint8Array;
    expect(Array.from(res)).toEqual([1, 2, 3, 4, 5]);
  });

  test('decode signed 8-byte value at MAX_SAFE_INTEGER boundary returns bigint', () => {
    // major type 1 (negative), additionalInfo 27 -> 0x3b, payload = MAX_SAFE_INTEGER
    // CBOR negative = -1 - payload = -9007199254740992 which is outside safe range
    const hi = Math.floor(Number.MAX_SAFE_INTEGER / 2 ** 32);
    const lo = Number.MAX_SAFE_INTEGER & 0xffffffff;
    const data = Uint8Array.from([
      0x3b,
      (hi >>> 24) & 0xff,
      (hi >>> 16) & 0xff,
      (hi >>> 8) & 0xff,
      hi & 0xff,
      (lo >>> 24) & 0xff,
      (lo >>> 16) & 0xff,
      (lo >>> 8) & 0xff,
      lo & 0xff,
    ]);
    const result = decodeCBOR(data);
    expect(typeof result).toBe('bigint');
    expect(result).toBe(-1n - BigInt(Number.MAX_SAFE_INTEGER));
  });
});

describe('cbor encoder', () => {
  test('refuses text with a lone surrogate rather than writing U+FFFD', () => {
    expect(() => encodeCBOR('bad\uD800end')).toThrow('CBOR text must be well-formed UTF-16');
    expect(() => encodeCBOR({ d: 'bad\uDC00' })).toThrow('CBOR text must be well-formed UTF-16');
    expect(() => encodeCBOR('ok\u{1F600}end')).not.toThrow();
  });

  // Basic encoding coverage is provided by the external appendix_a.json
  // per-vector harness further below. Keep focused encoder unit tests here.

  test('encodes maps with 0..23 keys using short form initial byte and roundtrips', () => {
    for (let n = 0; n <= 23; n++) {
      const obj: Record<string, number> = {};
      for (let i = 0; i < n; i++) obj[`k${i}`] = i;
      const encoded = encodeCBOR(obj);
      // first byte should be 0xa0 | n for short-form maps
      expect(encoded[0]).toBe(0xa0 | n);
      // roundtrip decode should return equivalent object
      const decoded = decodeCBOR(encoded) as Record<string, number>;
      expect(decoded).toEqual(obj);
    }
  });

  test('encodes maps with 24 and 255 keys (1-byte length form) and roundtrips', () => {
    for (const n of [24, 255]) {
      const obj: Record<string, number> = {};
      for (let i = 0; i < n; i++) obj[`k${i}`] = i;
      const encoded = encodeCBOR(obj);
      // first byte should be 0xb8 (additional-info 24) when length encoded in 1 byte
      expect(encoded[0]).toBe(0xb8);
      expect(encoded[1]).toBe(n & 0xff);
      expect(decodeCBOR(encoded)).toEqual(obj);
    }
  });

  test('encode byte/string/array header forms (24 and 256 lengths)', () => {
    // byte string length 24 -> header should be 0x58 0x18
    const bs24 = new Uint8Array(24).fill(0x01);
    const encBs24 = encodeCBOR(bs24);
    expect(encBs24[0]).toBe(0x58);
    expect(encBs24[1]).toBe(24);

    // byte string length 256 -> header 0x59 0x01 0x00 (2-byte big-endian)
    const bs256 = new Uint8Array(256).fill(0x02);
    const encBs256 = encodeCBOR(bs256);
    expect(encBs256[0]).toBe(0x59);
    expect(encBs256[1]).toBe(0x01);
    expect(encBs256[2]).toBe(0x00);

    // string length 24
    const s24 = 'a'.repeat(24);
    const encS24 = encodeCBOR(s24);
    expect(encS24[0]).toBe(0x78);
    expect(encS24[1]).toBe(24);

    // array length 24 -> header 0x98 0x18
    const arr24 = new Array(24).fill(0).map((_, i) => i);
    const encArr24 = encodeCBOR(arr24);
    expect(encArr24[0]).toBe(0x98);
    expect(encArr24[1]).toBe(24);
  });

  test('encode string length 256 uses 2-byte length header and roundtrips', () => {
    const s256 = 'a'.repeat(256);
    const enc = encodeCBOR(s256);
    expect(enc[0]).toBe(0x79);
    expect(enc[1]).toBe(0x01);
    expect(enc[2]).toBe(0x00);
    expect(decodeCBOR(enc)).toBe(s256);
  });

  test('encode array length 256 uses 2-byte length header and roundtrips', () => {
    const arr256 = Array.from({ length: 256 }, (_, i) => i);
    const enc = encodeCBOR(arr256);
    expect(enc[0]).toBe(0x99);
    expect(enc[1]).toBe(0x01);
    expect(enc[2]).toBe(0x00);
    expect(decodeCBOR(enc)).toEqual(arr256);
  });

  test('encode negative integer -257 uses 2-byte negative integer form and roundtrips', () => {
    const v = -257;
    const enc = encodeCBOR(v);
    expect(enc[0]).toBe(0x39);
    expect(enc[1]).toBe(0x01);
    expect(enc[2]).toBe(0x00);
    expect(decodeCBOR(enc)).toBe(v);
  });

  test('encode negative integer -25 uses 1-byte negative integer form and roundtrips', () => {
    const v = -25;
    const enc = encodeCBOR(v);
    expect(enc[0]).toBe(0x38);
    expect(enc[1]).toBe(24);
    expect(decodeCBOR(enc)).toBe(v);
  });

  test('encode negative integer -65537 uses 4-byte negative integer form and roundtrips', () => {
    const v = -65537;
    const enc = encodeCBOR(v);
    expect(enc[0]).toBe(0x3a);
    expect(enc[1]).toBe(0x00);
    expect(enc[2]).toBe(0x01);
    expect(enc[3]).toBe(0x00);
    expect(enc[4]).toBe(0x00);
    expect(decodeCBOR(enc)).toBe(v);
  });

  test('encode byte string length 65536 uses 4-byte length header and roundtrips', () => {
    const len = 65536;
    const bs = new Uint8Array(len).fill(0x7f);
    const enc = encodeCBOR(bs);
    // 0x5a indicates 4-byte length for byte strings
    expect(enc[0]).toBe(0x5a);
    expect(enc[1]).toBe(0x00);
    expect(enc[2]).toBe(0x01);
    expect(enc[3]).toBe(0x00);
    expect(enc[4]).toBe(0x00);
    const dec = decodeCBOR(enc) as Uint8Array;
    expect(dec.length).toBe(len);
    expect(Array.from(dec).slice(0, 3)).toEqual([0x7f, 0x7f, 0x7f]);
  });

  test('encode string length 65536 uses 4-byte length header and roundtrips', () => {
    const len = 65536;
    const s = 'a'.repeat(len);
    const enc = encodeCBOR(s);
    // 0x7a indicates 4-byte length for text strings
    expect(enc[0]).toBe(0x7a);
    expect(enc[1]).toBe(0x00);
    expect(enc[2]).toBe(0x01);
    expect(enc[3]).toBe(0x00);
    expect(enc[4]).toBe(0x00);
    const dec = decodeCBOR(enc) as string;
    expect(dec.length).toBe(len);
    expect(dec.slice(0, 3)).toBe('aaa');
  });

  test('encodes max 32 bit unsigned integer and roundtrips', () => {
    const n = 0xffffffff; // 4294967295
    const enc = encodeCBOR(n);
    expect(Array.from(enc)).toEqual([0x1a, 0xff, 0xff, 0xff, 0xff]);
    expect(decodeCBOR(enc)).toBe(n);
  });

  test('encodes min 32 bit unsigned integer and roundtrips', () => {
    const n = 0x00010000; // 65536
    const enc = encodeCBOR(n);
    expect(Array.from(enc)).toEqual([0x1a, 0x00, 0x01, 0x00, 0x00]);
    expect(decodeCBOR(enc)).toBe(n);
  });

  test('encodes number >= 2^32 via bigint delegation and roundtrips', () => {
    const n = 4294967296; // 2^32, first value beyond 4-byte unsigned
    const enc = encodeCBOR(n);
    // Should use 8-byte form (additional-info 27)
    expect(enc[0]).toBe(0x1b);
    expect(enc.length).toBe(9);
    expect(decodeCBOR(enc)).toBe(n);
  });

  test('encodes negative number beyond -2^32 via bigint delegation and roundtrips', () => {
    const n = -4294967297; // first value beyond 4-byte negative
    const enc = encodeCBOR(n);
    // Should use 8-byte form under major type 1 (0x3b)
    expect(enc[0]).toBe(0x3b);
    expect(enc.length).toBe(9);
    expect(decodeCBOR(enc)).toBe(n);
  });

  test.each(encoderThrows)('encoding unsupported $name throws', ({ decoded, throws }) => {
    expect(() => encodeCBOR(decoded)).toThrow(throws);
  });

  test('encodes maps with 256 (2-byte) and 65536 (4-byte) lengths and roundtrips', () => {
    // 2-byte form (additional-info 25 -> 0xb9)
    {
      const n = 256;
      const obj: Record<string, number> = {};
      for (let i = 0; i < n; i++) obj[`k${i}`] = i;
      const encoded = encodeCBOR(obj);
      expect(encoded[0]).toBe(0xb9);
      // two-byte big-endian length
      expect(encoded[1]).toBe((n >> 8) & 0xff);
      expect(encoded[2]).toBe(n & 0xff);
      expect(decodeCBOR(encoded)).toEqual(obj);
    }

    // 4-byte form (additional-info 26 -> 0xba)
    {
      const n = 65536;
      const obj: Record<string, number> = {};
      for (let i = 0; i < n; i++) obj[`k${i}`] = i;
      const encoded = encodeCBOR(obj);
      expect(encoded[0]).toBe(0xba);
      // four-byte big-endian length
      expect(encoded[1]).toBe((n >> 24) & 0xff);
      expect(encoded[2]).toBe((n >> 16) & 0xff);
      expect(encoded[3]).toBe((n >> 8) & 0xff);
      expect(encoded[4]).toBe(n & 0xff);
      expect(decodeCBOR(encoded)).toEqual(obj);
    }
  });

  test('encodes negative integers correctly and roundtrips', () => {
    const values = [-1, -10, -1000];
    for (const v of values) {
      const encoded = encodeCBOR(v);
      const decoded = decodeCBOR(encoded);
      expect(decoded).toBe(v);
      // inspect header bytes for a couple of cases
      if (v === -1) {
        expect(encoded[0]).toBe(0x20);
      } else if (v === -10) {
        expect(encoded[0]).toBe(0x20 | 9);
      } else if (v === -1000) {
        // -1000 -> unsigned = 999 (0x03e7) -> additional-info 25 (0x39) and bytes 0x03 0xe7
        expect(encoded[0]).toBe(0x39);
        expect(encoded[1]).toBe(0x03);
        expect(encoded[2]).toBe(0xe7);
      }
    }
  });

  test('direct integer branch coverage (0, 1, -1)', () => {
    // ensure encodeNumber handles unsigned and negative integer paths
    const enc0 = encodeCBOR(0);
    expect(enc0[0]).toBe(0x00);

    const enc1 = encodeCBOR(1);
    expect(enc1[0]).toBe(0x01);

    const encNeg1 = encodeCBOR(-1);
    expect(encNeg1[0]).toBe(0x20);
  });

  test('encodes bigint values using 8-byte uint64 form and roundtrips', () => {
    // Small bigint that fits in short form
    const small = 10n;
    const encSmall = encodeCBOR(small);
    expect(encSmall[0]).toBe(0x0a);
    expect(decodeCBOR(encSmall)).toBe(10);

    // bigint in 1-byte form
    const b200 = 200n;
    const enc200 = encodeCBOR(b200);
    expect(enc200[0]).toBe(0x18);
    expect(decodeCBOR(enc200)).toBe(200);

    // bigint in 2-byte form
    const b1000 = 1000n;
    const enc1000 = encodeCBOR(b1000);
    expect(enc1000[0]).toBe(0x19);
    expect(decodeCBOR(enc1000)).toBe(1000);

    // bigint in 4-byte form
    const b100000 = 100000n;
    const enc100000 = encodeCBOR(b100000);
    expect(enc100000[0]).toBe(0x1a);
    expect(decodeCBOR(enc100000)).toBe(100000);

    // bigint that exceeds 32-bit -> 8-byte uint64 form
    const big = 2n ** 33n; // 8589934592
    const encBig = encodeCBOR(big);
    expect(encBig[0]).toBe(0x1b); // additional-info 27
    expect(decodeCBOR(encBig)).toBe(Number(big)); // fits in safe integer

    // bigint that exceeds MAX_SAFE_INTEGER -> decoded as bigint
    const huge = 2n ** 53n + 1n; // 9007199254740993
    const encHuge = encodeCBOR(huge);
    expect(encHuge[0]).toBe(0x1b);
    expect(decodeCBOR(encHuge)).toBe(huge);

    // max uint64
    const maxUint64 = 2n ** 64n - 1n;
    const encMax = encodeCBOR(maxUint64);
    expect(encMax[0]).toBe(0x1b);
    expect(decodeCBOR(encMax)).toBe(maxUint64);
  });

  test('encodes negative bigint values and roundtrips', () => {
    const neg = -1n;
    const encNeg = encodeCBOR(neg);
    expect(encNeg[0]).toBe(0x20);
    expect(decodeCBOR(encNeg)).toBe(-1);

    const negBig = -(2n ** 33n);
    const encNegBig = encodeCBOR(negBig);
    expect(encNegBig[0]).toBe(0x3b); // major type 1, additional-info 27
    expect(decodeCBOR(encNegBig)).toBe(Number(negBig));
  });

  test('throws for bigint exceeding uint64 range', () => {
    const tooBig = 2n ** 64n;
    expect(() => encodeCBOR(tooBig as any)).toThrow(/BigInt value out of uint64 range/);
  });

  test('encodes non-integer numbers as float64 (1.5, NaN, Infinity) and roundtrips', () => {
    // 1.5
    {
      const v = 1.5;
      const encoded = encodeCBOR(v);
      // float64 prefix 0xfb
      expect(encoded[0]).toBe(0xfb);
      const decoded = decodeCBOR(encoded) as number;
      expect(decoded).toBeCloseTo(v);
    }
    // NaN
    {
      const v = NaN;
      const encoded = encodeCBOR(v);
      expect(encoded[0]).toBe(0xfb);
      const decoded = decodeCBOR(encoded) as number;
      expect(Number.isNaN(decoded)).toBe(true);
    }
    // Infinity
    {
      const v = Infinity;
      const encoded = encodeCBOR(v);
      expect(encoded[0]).toBe(0xfb);
      const decoded = decodeCBOR(encoded) as number;
      expect(decoded).toBe(Infinity);
    }
  });

  test('throws when object has >= 2**32 keys (guardrail)', () => {
    const sentinel = { __huge__: true } as any;
    const realObjectKeys = Object.keys;
    (Object.keys as any) = function (obj: any) {
      if (obj === sentinel) {
        // return an iterable with a huge length property but no elements to iterate
        return {
          length: 4294967296,
          [Symbol.iterator]() {
            return {
              next() {
                return { done: true, value: undefined };
              },
            };
          },
        };
      }
      return realObjectKeys(obj);
    };
    try {
      expect(() => encodeCBOR(sentinel)).toThrow();
    } finally {
      (Object.keys as any) = realObjectKeys;
    }
  });

  // These two tests simulate inputs that report huge lengths but are more complicated to
  // simply add to the encodeTests array above.
  test('encode byte string too long throws (fake Uint8Array)', () => {
    const fake = Object.create(Uint8Array.prototype);
    Object.defineProperty(fake, 'length', { value: 4294967296 });
    expect(() => encodeCBOR(fake)).toThrow(/Byte string too long to encode/);
  });

  test('encode string too long throws (mock TextEncoder)', () => {
    const RealTextEncoder = (globalThis as any).TextEncoder;
    // mock encode to return an object with huge length
    (globalThis as any).TextEncoder = function () {
      return { encode: (_s: string) => ({ length: 4294967296 }) as any };
    };
    try {
      expect(() => encodeCBOR('x' as any)).toThrow(/String too long to encode/);
    } finally {
      (globalThis as any).TextEncoder = RealTextEncoder;
    }
  });
});

test('encodes undefined as simple value 0xf7 and roundtrips', () => {
  const enc = encodeCBOR(undefined);
  // 0xf7 is the CBOR simple value for 'undefined'
  expect(enc[0]).toBe(0xf7);
  const dec = decodeCBOR(enc);
  expect(dec).toBeUndefined();
});

describe('raw v4 token cbor en/decoding', () => {
  const expectedBase64 =
    'o2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hAYWNjMTI0MzVlN2I4NDg0YzNjZjE4NTAxNDkyMThhZjkwZjcxNmE1MmJmNGE1ZWQzNDdlNDhlY2MxM2Y3NzM4OGFjWCECRFODGd5IXVW-07KaZCvuWHk3WrnnpiDhHki6SCQh88-iYWlIAK0mjE0fWCZhcIKjYWECYXN4QDEzMjNkM2Q0NzA3YTU4YWQyZTIzYWRhNGU5ZjFmNDlmNWE1YjRhYzdiNzA4ZWIwZDYxZjczOGY0ODMwN2U4ZWVhY1ghAjRWqhENhLSsdHrr2Cw7AFrKUL9Ffr1XN6RBT6w659lNo2FhAWFzeEA1NmJjYmNiYjdjYzY0MDZiM2ZhNWQ1N2QyMTc0ZjRlZmY4YjQ0MDJiMTc2OTI2ZDNhNTdkM2MzZGNiYjU5ZDU3YWNYIQJzEpxXGeWZN5qXSmJjY8MzxWyvwObQGr5G1YCCgHicY2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdA==';
  const token = {
    t: [
      {
        i: hexToBytes('00ffd48b8f5ecf80'),
        p: [
          {
            a: 1,
            s: 'acc12435e7b8484c3cf1850149218af90f716a52bf4a5ed347e48ecc13f77388',
            c: hexToBytes('0244538319de485d55bed3b29a642bee5879375ab9e7a620e11e48ba482421f3cf'),
          },
        ],
      },
      {
        i: hexToBytes('00ad268c4d1f5826'),
        p: [
          {
            a: 2,
            s: '1323d3d4707a58ad2e23ada4e9f1f49f5a5b4ac7b708eb0d61f738f48307e8ee',
            c: hexToBytes('023456aa110d84b4ac747aebd82c3b005aca50bf457ebd5737a4414fac3ae7d94d'),
          },
          {
            a: 1,
            s: '56bcbcbb7cc6406b3fa5d57d2174f4eff8b4402b176926d3a57d3c3dcbb59d57',
            c: hexToBytes('0273129c5719e599379a974a626363c333c56cafc0e6d01abe46d5808280789c63'),
          },
        ],
      },
    ],
    m: 'http://localhost:3338',
    u: 'sat',
  };
  test('encode v4 raw', () => {
    const encoded = encodeCBOR(token);
    // const encodedString = Buffer.from(encoded).toString('base64url');
    const encodedString = base64urlEncode(encoded);
    expect(encodedString).toBe(expectedBase64.replace(/=+$/, ''));
  });
  test('decode v4 raw', () => {
    // const decoded = decodeCBOR(Buffer.from(expectedBase64.replace(/=+$/, ''), 'base64url'));
    const decoded = decodeCBOR(base64urlDecode(expectedBase64.replace(/=+$/, '')));
    expect(decoded).toEqual(token);
  });
});

describe('CBOR Test Vectors', () => {
  // The appendix_a.json test vectors were copied from the official CBOR
  // test-vectors repository: https://github.com/cbor/test-vectors/master
  // Load vectors only in Node — importing 'fs' in the browser test runner
  // causes Vite to externalize the module and crash the client tests.
  if (typeof window !== 'undefined') {
    // Running in browser environment (playwright). Skip the heavy vector
    // file and rely on the focused unit tests above. Register a skipped
    // test so the test suite isn't empty (Vitest errors when a suite has
    // no tests).
    // eslint-disable-next-line vitest/no-disabled-tests -- permanent browser-env placeholder, not a temporary skip
    test.skip('CBOR test vectors are skipped in browser environments', () => {
      // intentionally empty
    });
    return;
  }

  // Node-only: require fs/path dynamically to avoid bundling them for browser
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readFileSync } = require('fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { resolve } = require('path');
  const testVectorsPath = resolve(__dirname, 'cbor-test-vectors/appendix_a.json');
  const _vectors: any[] = JSON.parse(readFileSync(testVectorsPath, 'utf-8'));

  // The fixture holds these two 64-bit integers exactly, but `JSON.parse` reads them as doubles
  // and rounds them. Compare them with the exact value instead.
  const exactIntegers = new Map<string, bigint>([
    ['1bffffffffffffffff', 18446744073709551615n],
    ['3bffffffffffffffff', -18446744073709551616n],
  ]);

  // Vectors the fixture gives in diagnostic notation only, with the value `decodeCBOR` returns:
  // a number key becomes a string key, an unassigned simple value its number.
  const diagnosticOnly = new Map<string, unknown>([
    ['f97c00', Infinity],
    ['f97e00', NaN],
    ['f9fc00', -Infinity],
    ['fa7f800000', Infinity],
    ['fa7fc00000', NaN],
    ['faff800000', -Infinity],
    ['fb7ff0000000000000', Infinity],
    ['fb7ff8000000000000', NaN],
    ['fbfff0000000000000', -Infinity],
    ['f7', undefined],
    ['f8ff', 255],
    ['40', new Uint8Array(0)],
    ['4401020304', new Uint8Array([1, 2, 3, 4])],
    ['a201020304', { 1: 2, 3: 4 }],
    ['5f42010243030405ff', new Uint8Array([1, 2, 3, 4, 5])],
  ]);

  test('every exact and diagnostic-only expectation names a vector in the fixture', () => {
    const hexes = new Set(_vectors.map((v) => v.hex as string));
    const named = [...exactIntegers.keys(), ...diagnosticOnly.keys()];
    expect(named.filter((hex) => !hexes.has(hex))).toEqual([]);
  });

  // Create one vitest test per vector so failures are reported individually.
  // Use the vector's `cbor` (base64) in the test title so it's obvious which vector is running.
  const _vectorRows = _vectors.map((v, i) => [`CBOR vector ${v.cbor}`, v, i]);

  test.each(_vectorRows)('%s', (_title, vector, _index) => {
    const { hex } = vector;

    // Skip CBOR tag vectors (major type 6) — our decoder doesn't currently
    // implement semantic tags. Major type is the top 3 bits of the first byte.
    let skipEncode = false;
    try {
      const firstByte = parseInt((hex as string).slice(0, 2), 16);
      const majorType = firstByte >> 5;
      // If this is a tag (major type 6) we don't support semantic tags yet
      if (majorType === 6) return;

      // Decide whether to skip the encode round-trip for this vector. Some
      // vectors use float16/float32 (0xf9/0xfa) or float64 (0xfb) encodings or
      // use 8-byte integer forms (additional-info 27 / 0x1b). Our encoder
      // intentionally emits float64 for non-integers and uses the shortest
      // encoding for integers, so 8-byte test vectors for small values
      // cannot be round-tripped to identical bytes.
      const additionalInfo = firstByte & 0x1f;

      // Unknown simple values (major type 7, additionalInfo < 24 but not one of
      // the standard simple values 20..23) are diagnostic vectors; our
      // decoder currently doesn't implement a diagnostic representation, so
      // skip the entire vector to avoid a decode-time throw.
      if (majorType === 7) {
        if (additionalInfo < 24 && !(additionalInfo >= 20 && additionalInfo <= 23)) {
          return;
        }
        // Extended simple values below 32 (eg "f818" simple(24)) are reserved: our decoder
        // rejects them rather than aliasing them with the boolean/null/undefined domain.
        if (additionalInfo === 24 && parseInt((hex as string).slice(2, 4), 16) < 32) {
          return;
        }
        // For float16/32/64 (additionalInfo 25,26,27) and the 1-byte simple
        // extension (additionalInfo 24) avoid encode assertions — decoding is
        // still attempted above to surface decode errors.
        if (
          additionalInfo === 24 ||
          additionalInfo === 25 ||
          additionalInfo === 26 ||
          additionalInfo === 27
        ) {
          skipEncode = true;
        }
      }

      // For 8-byte integer forms (additionalInfo 27) the encoder uses the
      // shortest form, so test vectors that use 8-byte encoding for small
      // values won't produce byte-identical output. Skip encode assertions.
      if ((majorType === 0 || majorType === 1) && additionalInfo === 27) {
        skipEncode = true;
      }
    } catch {
      // encode not byte-identical for this vector; decode still asserted below
    }

    // Always attempt decode to surface decode-time errors for every vector
    const decodedResult = decodeCBOR(Buffer.from(hex, 'hex'));

    if (diagnosticOnly.has(hex as string)) {
      expect(decodedResult).toEqual(diagnosticOnly.get(hex as string));
    }

    // If the vector provides an expected decoded value, assert equality
    if ('decoded' in vector) {
      expect(decodedResult).toEqual(exactIntegers.get(hex as string) ?? vector.decoded);

      // Only run encode round-trip assertions for vectors that explicitly opt-in
      if (!vector.roundtrip) return;

      // If we previously determined this vector cannot be round-tripped by
      // our encoder (float16/32/64, 8-byte integers, etc.), skip the
      // encode assertion.
      if (skipEncode) return;

      // Skip encode round-trip for values the current encoder intentionally
      // doesn't support (big integers outside JS safe integer range) or
      // for CBOR bignum tagged forms (tag 2/3) where JSON fixtures cannot
      // represent the precise BigInt value.
      const decodedVal = vector.decoded;
      if (typeof decodedVal === 'number' && !Number.isSafeInteger(decodedVal)) {
        // needs BigInt/bignum support; skip encode assertion
        return;
      }
      // skip tag-2/3 encoded bignums
      if (hex.startsWith('c2') || hex.startsWith('c3')) return;

      const encodedResult = encodeCBOR(vector.decoded);
      expect(Buffer.from(encodedResult).toString('hex')).toBe(hex);
    }
  });
});
