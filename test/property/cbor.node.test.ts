import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CTSError } from '../../src';
import { decodeCBOR } from '../../src/utils';

import { expectValidOrRejected } from './arbitraries';

/**
 * A CBOR data item together with the encoding choices RFC 8949 leaves to the writer.
 *
 * @remarks
 * `pad` widens a head past its shortest form, `chunked` writes a string as indefinite-length
 * chunks, `indefinite` closes a container with a break instead of a count.
 */
type Item =
  | { kind: 'int'; value: bigint; pad: number }
  | { kind: 'float'; value: number; narrow: boolean }
  | { kind: 'half'; bits: number }
  | { kind: 'simple'; value: boolean | null | undefined }
  | { kind: 'bytes'; chunks: Uint8Array[]; chunked: boolean; pad: number }
  | TextItem
  | { kind: 'array'; items: Item[]; indefinite: boolean; pad: number }
  | { kind: 'map'; entries: Array<[TextItem, Item]>; indefinite: boolean; pad: number };

type TextItem = { kind: 'text'; chunks: string[]; chunked: boolean; pad: number };

const BREAK = 0xff;
const INDEFINITE = 31;
const utf8 = new TextEncoder();

// Initial byte and argument of `major`, `pad` steps wider than the shortest form allows.
function head(major: number, argument: bigint, pad: number): number[] {
  const widths = [1, 2, 4, 8].filter((w) => argument < 1n << BigInt(8 * w));
  const forms = argument < 24n ? [0, ...widths] : widths;
  const width = forms[Math.min(pad, forms.length - 1)];
  if (width === 0) return [(major << 5) | Number(argument)];
  const bytes: number[] = [];
  for (let i = width - 1; i >= 0; i--) {
    bytes.push(Number((argument >> BigInt(8 * i)) & 0xffn));
  }
  return [(major << 5) | (24 + [1, 2, 4, 8].indexOf(width)), ...bytes];
}

function stringBytes(major: number, chunks: Uint8Array[], chunked: boolean, pad: number): number[] {
  if (chunked) {
    const body = chunks.flatMap((c) => [...head(major, BigInt(c.length), pad), ...c]);
    return [(major << 5) | INDEFINITE, ...body, BREAK];
  }
  const whole = chunks.flatMap((c) => [...c]);
  return [...head(major, BigInt(whole.length), pad), ...whole];
}

function container(
  major: number,
  count: number,
  body: number[],
  form: { indefinite: boolean; pad: number },
): number[] {
  if (form.indefinite) return [(major << 5) | INDEFINITE, ...body, BREAK];
  return [...head(major, BigInt(count), form.pad), ...body];
}

function floatBytes(value: number, narrow: boolean): number[] {
  const single = narrow && Object.is(Math.fround(value), value);
  const view = new DataView(new ArrayBuffer(single ? 4 : 8));
  if (single) view.setFloat32(0, value);
  else view.setFloat64(0, value);
  return [single ? 0xfa : 0xfb, ...new Uint8Array(view.buffer)];
}

// The value of a half-precision float, as RFC 8949 Appendix D computes it.
function halfValue(bits: number): number {
  const exponent = (bits >> 10) & 0x1f;
  const mantissa = bits & 0x3ff;
  let value: number;
  if (exponent === 0) value = mantissa * 2 ** -24;
  else if (exponent !== 31) value = (mantissa + 1024) * 2 ** (exponent - 25);
  else value = mantissa === 0 ? Infinity : NaN;
  return bits & 0x8000 ? -value : value;
}

function simpleByte(value: boolean | null | undefined): number {
  if (value === null) return 0xf6;
  if (value === undefined) return 0xf7;
  return value ? 0xf5 : 0xf4;
}

function bytesOf(item: Item): number[] {
  switch (item.kind) {
    case 'int':
      return item.value >= 0n ? head(0, item.value, item.pad) : head(1, -1n - item.value, item.pad);
    case 'float':
      return floatBytes(item.value, item.narrow);
    case 'half':
      return [0xf9, item.bits >> 8, item.bits & 0xff];
    case 'simple':
      return [simpleByte(item.value)];
    case 'bytes':
      return stringBytes(2, item.chunks, item.chunked, item.pad);
    case 'text':
      return stringBytes(
        3,
        item.chunks.map((c) => utf8.encode(c)),
        item.chunked,
        item.pad,
      );
    case 'array':
      return container(4, item.items.length, item.items.flatMap(bytesOf), item);
    case 'map':
      return container(
        5,
        item.entries.length,
        item.entries.flatMap(([k, v]) => [...bytesOf(k), ...bytesOf(v)]),
        item,
      );
  }
}

// What `decodeCBOR` documents for the item: integers in the safe range are numbers and larger
// ones bigints, a map is a plain object keyed by its text keys.
function valueOf(item: Item): unknown {
  switch (item.kind) {
    case 'int': {
      const safe =
        item.value >= BigInt(Number.MIN_SAFE_INTEGER) &&
        item.value <= BigInt(Number.MAX_SAFE_INTEGER);
      return safe ? Number(item.value) : item.value;
    }
    case 'float':
    case 'simple':
      return item.value;
    case 'half':
      return halfValue(item.bits);
    case 'bytes':
      return Uint8Array.from(item.chunks.flatMap((c) => [...c]));
    case 'text':
      return item.chunks.join('');
    case 'array':
      return item.items.map(valueOf);
    case 'map':
      return Object.fromEntries(item.entries.map(([k, v]) => [k.chunks.join(''), valueOf(v)]));
  }
}

const pad = fc.integer({ min: 0, max: 4 });

const textItem: fc.Arbitrary<TextItem> = fc.record({
  kind: fc.constant('text' as const),
  chunks: fc.array(fc.string({ unit: 'grapheme', maxLength: 6 }), { maxLength: 3 }),
  chunked: fc.boolean(),
  pad,
});

const leaf: fc.Arbitrary<Item> = fc.oneof(
  fc.record({
    kind: fc.constant('int' as const),
    value: fc.oneof(
      fc.integer().map(BigInt),
      fc.maxSafeInteger().map(BigInt),
      // Either side of the number/bigint split, and the ends of the 64-bit range.
      fc.constantFrom(
        2n ** 53n - 1n,
        2n ** 53n,
        1n - 2n ** 53n,
        -(2n ** 53n),
        2n ** 64n - 1n,
        -(2n ** 64n),
      ),
      fc.bigInt({ min: -(2n ** 64n), max: 2n ** 64n - 1n }),
    ),
    pad,
  }),
  fc.record({
    kind: fc.constant('float' as const),
    value: fc.oneof(fc.double(), fc.float()),
    narrow: fc.boolean(),
  }),
  fc.record({ kind: fc.constant('half' as const), bits: fc.integer({ min: 0, max: 0xffff }) }),
  fc.record({
    kind: fc.constant('simple' as const),
    value: fc.constantFrom(true, false, null, undefined),
  }),
  fc.record({
    kind: fc.constant('bytes' as const),
    chunks: fc.array(fc.uint8Array({ maxLength: 6 }), { maxLength: 3 }),
    chunked: fc.boolean(),
    pad,
  }),
  textItem,
);

// Nested a few levels, as tokens and payment requests are.
const item: fc.Arbitrary<Item> = fc.letrec<{ item: Item }>((tie) => ({
  item: fc.oneof(
    { maxDepth: 3 },
    leaf,
    fc.record({
      kind: fc.constant('array' as const),
      items: fc.array(tie('item'), { maxLength: 4 }),
      indefinite: fc.boolean(),
      pad,
    }),
    fc.record({
      kind: fc.constant('map' as const),
      entries: fc.uniqueArray(fc.tuple(textItem, tie('item')), {
        maxLength: 4,
        selector: ([key]) => key.chunks.join(''),
      }),
      indefinite: fc.boolean(),
      pad,
    }),
  ),
})).item;

const encoded = item.map((i) => Uint8Array.from(bytesOf(i)));

// The bytes of one item `decodeCBOR` must refuse, wherever an item is expected.
const defect: fc.Arbitrary<number[]> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.constantFrom<number[]>(
      // A break with no indefinite-length item to close: bare, as an array item, as a map key
      // and in place of a map value.
      [BREAK],
      [0x81, BREAK],
      [0xa1, BREAK],
      [0xa1, 0x60, BREAK],
      [0xbf, 0x60, BREAK],
      // Chunks of the other string type, of no string type, and of indefinite length.
      [0x5f, 0x60, BREAK],
      [0x7f, 0x40, BREAK],
      [0x5f, 0x00, BREAK],
      [0x5f, 0x5f, BREAK, BREAK],
      [0x7f, 0x7f, BREAK, BREAK],
      // Text that is not UTF-8: a lone continuation byte, and U+00E9 split over two chunks.
      [0x61, 0x80],
      [0x7f, 0x61, 0xc3, 0x61, 0xa9, BREAK],
      // A map key that is neither text nor a number.
      [0xa1, 0x80, 0x00],
      // Reserved additional information, and simple values with no meaning.
      [0x1c],
      [0x1f],
      [0x3e],
      [0xe0],
    ),
  },
  {
    // A simple value below 32 in the two-byte form.
    weight: 1,
    arbitrary: fc.integer({ min: 0, max: 31 }).map((simple) => [0xf8, simple]),
  },
  {
    // A map that writes one key twice, the second time in the other string form.
    weight: 1,
    arbitrary: fc.tuple(textItem, fc.boolean()).map(([key, indefinite]) => {
      const again = bytesOf({ ...key, chunked: !key.chunked });
      return container(5, 2, [...bytesOf(key), 0x00, ...again, 0x00], { indefinite, pad: 0 });
    }),
  },
);

// A defect, bare or nested inside otherwise well-formed arrays and maps.
const broken: fc.Arbitrary<number[]> = fc.letrec<{ broken: number[] }>((tie) => ({
  broken: fc.oneof(
    { maxDepth: 3 },
    { weight: 2, arbitrary: defect },
    {
      weight: 1,
      arbitrary: fc
        .tuple(
          fc.array(item, { maxLength: 2 }),
          tie('broken'),
          fc.array(item, { maxLength: 2 }),
          fc.boolean(),
          pad,
        )
        .map(([before, bad, after, indefinite, width]) => {
          const body = [...before.flatMap(bytesOf), ...bad, ...after.flatMap(bytesOf)];
          const count = before.length + 1 + after.length;
          return container(4, count, body, { indefinite, pad: width });
        }),
    },
    {
      weight: 1,
      arbitrary: fc
        .tuple(textItem, tie('broken'), fc.boolean(), pad)
        .map(([key, bad, indefinite, width]) =>
          container(5, 1, [...bytesOf(key), ...bad], { indefinite, pad: width }),
        ),
    },
    {
      // In place of a map key.
      weight: 1,
      arbitrary: fc
        .tuple(tie('broken'), fc.boolean(), pad)
        .map(([bad, indefinite, width]) =>
          container(5, 1, [...bad, 0x00], { indefinite, pad: width }),
        ),
    },
  ),
})).broken;

// One byte of `bytes` replaced, removed, or a new one inserted.
function damaged(bytes: Uint8Array): fc.Arbitrary<Uint8Array> {
  return fc
    .tuple(
      fc.constantFrom('replace', 'remove', 'insert'),
      fc.integer({ min: 0, max: bytes.length }),
      fc.integer({ min: 0, max: 255 }),
    )
    .map(([edit, at, byte]) => {
      const out = [...bytes];
      out.splice(at, edit === 'insert' ? 0 : 1, ...(edit === 'remove' ? [] : [byte]));
      return Uint8Array.from(out);
    });
}

describe('CBOR decoding', () => {
  it('every well-formed encoding of an item decodes to that item', async () => {
    await fc.assert(
      fc.property(item, (i) => {
        expect(decodeCBOR(Uint8Array.from(bytesOf(i)))).toEqual(valueOf(i));
      }),
    );
  });

  it('a well-formed encoding cut short is rejected', async () => {
    await fc.assert(
      fc.property(
        encoded.chain((bytes) =>
          fc.tuple(fc.constant(bytes), fc.integer({ min: 0, max: bytes.length - 1 })),
        ),
        ([bytes, length]) => {
          expect(() => decodeCBOR(bytes.subarray(0, length))).toThrow(CTSError);
        },
      ),
    );
  });

  it('a well-formed encoding followed by another byte is rejected', async () => {
    await fc.assert(
      fc.property(encoded, fc.integer({ min: 0, max: 255 }), (bytes, byte) => {
        expect(() => decodeCBOR(Uint8Array.from([...bytes, byte]))).toThrow(CTSError);
      }),
    );
  });

  it('an item with a malformed or invalid part is rejected', async () => {
    await fc.assert(
      fc.property(broken, (bytes) => {
        expect(() => decodeCBOR(Uint8Array.from(bytes))).toThrow(CTSError);
      }),
    );
  });

  it('damaged and arbitrary bytes decode or are rejected with a library error', async () => {
    await fc.assert(
      fc.property(fc.oneof(encoded.chain(damaged), fc.uint8Array({ maxLength: 32 })), (bytes) => {
        expectValidOrRejected(
          () => decodeCBOR(bytes),
          () => undefined,
        );
      }),
    );
  });
});
