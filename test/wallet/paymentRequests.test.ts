import { test, describe, expect } from 'vitest';

import {
  Amount,
  CTSError,
  decodePaymentRequest,
  OutputData,
  PaymentRequest,
  PaymentRequestTransportType,
  type NUT10Option,
  type RawPaymentRequest,
} from '../../src/index';
import { encodeUint8ToBase64Url } from '../../src/utils/base64';
import { encodeBech32m } from '../../src/utils/bech32m';
import { encodeCBOR } from '../../src/utils/cbor';
import { encodeTLV } from '../../src/utils/tlv';

describe('payment requests', () => {
  test('encode payment requests', async () => {
    const request = new PaymentRequest(
      [
        {
          type: PaymentRequestTransportType.NOSTR,
          target: 'asd',
          tags: [['n', '17']],
        },
      ],
      '4840f51e',
      1000,
      'sat',
      ['https://mint.com'],
      'test',
      true, // single use
      {
        kind: 'P2PK',
        data: 'pubkey',
        tags: [['tag', 'tag-value']],
      },
    );
    const pr = request.toEncodedRequest();
    expect(pr).toBeDefined();
    const decodedRequest = decodePaymentRequest(pr);
    expect(decodedRequest).toBeDefined();
    expect(decodedRequest.id).toBe('4840f51e');
    expect(decodedRequest.amount?.equals(1000)).toBeTruthy();
    expect(decodedRequest.unit).toBe('sat');
    expect(decodedRequest.mints).toStrictEqual(['https://mint.com']);
    expect(decodedRequest.description).toBe('test');
    expect(decodedRequest.transport).toBeDefined();
    expect(decodedRequest.transport?.length).toBe(1);
    expect(decodedRequest.singleUse).toBe(true);
    expect(decodedRequest.transport?.[0].type).toBe(PaymentRequestTransportType.NOSTR);
    expect(decodedRequest.transport?.[0].target).toBe('asd');
    expect(decodedRequest.transport?.[0].tags).toStrictEqual([['n', '17']]);
    expect(decodedRequest.nut10).toBeDefined();
    expect(decodedRequest.nut10?.kind).toBe('P2PK');
    expect(decodedRequest.nut10?.data).toBe('pubkey');
    expect(decodedRequest.nut10?.tags).toStrictEqual([['tag', 'tag-value']]);

    const decodedRequestClassConstructor = PaymentRequest.fromEncodedRequest(pr);
    expect(decodedRequestClassConstructor).toStrictEqual(decodedRequest);

    // Handle no transport fromRawRequest
    decodedRequest.transport = undefined;
    const raw = decodedRequest.toRawRequest();
    const req = PaymentRequest.fromRawRequest(raw);
    expect(req).toStrictEqual(decodedRequest);
  });
  test('test decoding payment requests with no amount', async () => {
    const prWithoutAmount =
      'creqApGF0gaNhdGVub3N0cmFheKlucHJvZmlsZTFxeTI4d3VtbjhnaGo3dW45ZDNzaGp0bnl2OWtoMnVld2Q5aHN6OW1od2RlbjV0ZTB3ZmprY2N0ZTljdXJ4dmVuOWVlaHFjdHJ2NWhzenJ0aHdkZW41dGUwZGVoaHh0bnZkYWtxcWd5bWRleDNndmZzZnVqcDN4eW43ZTdxcnM4eXlxOWQ4enN1MnpxdWp4dXhjYXBmcXZ6YzhncnFka3RzYWeBgmFuYjE3YWloNDg0MGY1MWVhdWNzYXRhbYFwaHR0cHM6Ly9taW50LmNvbQ==';
    const request: PaymentRequest = decodePaymentRequest(prWithoutAmount);
    expect(request).toBeDefined();
    expect(request.id).toBe('4840f51e');
    expect(request.amount).toBeUndefined();
    expect(request.unit).toBe('sat');
    expect(request.mints).toStrictEqual(['https://mint.com']);
    expect(request.description).toBeUndefined();
    expect(request.transport).toBeDefined();
    expect(request.transport?.length).toBe(1);
    expect(request.transport?.[0].type).toBe(PaymentRequestTransportType.NOSTR);
    expect(request.getTransport(PaymentRequestTransportType.NOSTR)?.target).toBe(
      'nprofile1qy28wumn8ghj7un9d3shjtnyv9kh2uewd9hsz9mhwden5te0wfjkccte9curxven9eehqctrv5hszrthwden5te0dehhxtnvdakqqgymdex3gvfsfujp3xyn7e7qrs8yyq9d8zsu2zqujxuxcapfqvzc8grqdkts',
    );
    expect(request.transport?.[0].target).toBe(
      'nprofile1qy28wumn8ghj7un9d3shjtnyv9kh2uewd9hsz9mhwden5te0wfjkccte9curxven9eehqctrv5hszrthwden5te0dehhxtnvdakqqgymdex3gvfsfujp3xyn7e7qrs8yyq9d8zsu2zqujxuxcapfqvzc8grqdkts',
    );
  });
  test('encode and decode payment request with bigint amount (uint64)', async () => {
    const largeAmount = 2n ** 53n + 1n; // exceeds Number.MAX_SAFE_INTEGER
    const request = new PaymentRequest(
      [
        {
          type: PaymentRequestTransportType.POST,
          target: 'https://example.com/pay',
        },
      ],
      'bigint_test',
      largeAmount,
      'sat',
      ['https://mint.com'],
    );
    const pr = request.toEncodedRequest();
    expect(pr).toBeDefined();
    const decoded = decodePaymentRequest(pr);
    expect(decoded.amount?.toBigInt()).toBe(largeAmount);
    expect(decoded.id).toBe('bigint_test');
  });

  test.each([0n, 0, null, {}])('rejects %s in place of a request string', (bad) => {
    expect(() => PaymentRequest.fromEncodedRequest(bad as unknown as string)).toThrow(
      'Payment request must be a string',
    );
  });

  test('editing the raw form does not change the request', () => {
    const pr = new PaymentRequest(
      [
        {
          type: PaymentRequestTransportType.POST,
          target: 'https://example.com',
          tags: [['n', '17']],
        },
      ],
      undefined,
      undefined,
      'sat',
      ['https://mint.example.com'],
      undefined,
      undefined,
      { kind: 'P2PK', data: '02' + 'aa'.repeat(32), tags: [['locktime', '1']] },
    );
    const expected = pr.toEncodedRequest();
    const raw = pr.toRawRequest();
    raw.m![0] = 'https://other.example.com';
    raw.t![0].g![0][1] = '4';
    raw.nut10!.t![0][1] = '2';
    expect(pr.toEncodedRequest()).toBe(expected);
  });

  test('test unsupported prefix/version', async () => {
    const prWithInvalidPrefix =
      'croqApGF0gaNhdGVub3N0cmFheKlucHJvZmlsZTFxeTI4d3VtbjhnaGo3dW45ZDNzaGp0bnl2OWtoMnVld2Q5aHN6OW1od2RlbjV0ZTB3ZmprY2N0ZTljdXJ4dmVuOWVlaHFjdHJ2NWhzenJ0aHdkZW41dGUwZGVoaHh0bnZkYWtxcWd5bWRleDNndmZzZnVqcDN4eW43ZTdxcnM4eXlxOWQ4enN1MnpxdWp4dXhjYXBmcXZ6YzhncnFka3RzYWeBgmFuYjE3YWloNDg0MGY1MWVhdWNzYXRhbYFwaHR0cHM6Ly9taW50LmNvbQ==';
    const prWithInvalidVersion =
      'creqZpGF0gaNhdGVub3N0cmFheKlucHJvZmlsZTFxeTI4d3VtbjhnaGo3dW45ZDNzaGp0bnl2OWtoMnVld2Q5aHN6OW1od2RlbjV0ZTB3ZmprY2N0ZTljdXJ4dmVuOWVlaHFjdHJ2NWhzenJ0aHdkZW41dGUwZGVoaHh0bnZkYWtxcWd5bWRleDNndmZzZnVqcDN4eW43ZTdxcnM4eXlxOWQ4enN1MnpxdWp4dXhjYXBmcXZ6YzhncnFka3RzYWeBgmFuYjE3YWloNDg0MGY1MWVhdWNzYXRhbYFwaHR0cHM6Ly9taW50LmNvbQ==';
    expect(() => decodePaymentRequest(prWithInvalidPrefix)).toThrow(
      'unsupported pr: invalid prefix',
    );
    expect(() => decodePaymentRequest(prWithInvalidVersion)).toThrow('unsupported pr version');
  });

  test.each(['i', 'a', 'u', 'm', 'd', 't', 't.g', 'nut10', 'nut10.t'])(
    'reads a null creqA %s as absent',
    (field) => {
      const raw = () => ({
        i: 'id',
        a: 1,
        u: 'sat',
        m: ['https://mint.example.com'],
        d: 'memo',
        t: [{ t: 'post', a: 'https://example.com', g: [['n', '17']] }],
        nut10: { k: 'P2PK', d: '02' + 'aa'.repeat(32), t: [['locktime', '1']] },
      });
      const [head, key] = field.includes('.') ? field.split('.') : [undefined, field];
      const withNull = raw() as Record<string, unknown>;
      const without = raw() as Record<string, unknown>;
      const parent = (r: Record<string, unknown>) =>
        (head === 't' ? (r.t as object[])[0] : head ? r[head] : r) as Record<string, unknown>;
      parent(withNull)[key] = null;
      delete parent(without)[key];
      const decode = (r: object) =>
        PaymentRequest.fromEncodedRequest('creqA' + encodeUint8ToBase64Url(encodeCBOR(r)));
      expect(decode(withNull)).toEqual(decode(without));
    },
  );

  test.each([
    ['a numeric id', { i: 0 }],
    ['a numeric unit', { u: 1 }],
    ['a non-string description', { d: {} }],
    ['a mint list with a number', { m: ['https://mint.example.com', 1] }],
    ['a transport list that is not a list', { t: 'post' }],
    ['a transport without a target', { t: [{ t: 'post' }] }],
    ['transport tags that are not a list', { t: [{ t: 'post', a: 'https://x', g: 'n' }] }],
    ['a nut10 that is not a map', { nut10: 'P2PK' }],
    ['a nut10 without data', { nut10: { k: 'P2PK' } }],
    ['a request that is not a map', ['sat']],
    ['a null request', null],
    ['a null transport', { t: [null] }],
    ['a null transport tag', { t: [{ t: 'post', a: 'https://x', g: [null] }] }],
  ])('rejects a creqA request with %s', (_name, raw) => {
    const encoded = 'creqA' + encodeUint8ToBase64Url(encodeCBOR(raw));
    expect(() => PaymentRequest.fromEncodedRequest(encoded)).toThrow(CTSError);
  });

  test('reads an empty supported-method list as absent', () => {
    const request = new PaymentRequest(
      undefined,
      undefined,
      undefined,
      'sat',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [],
    );
    expect(request.supportedMethods).toBeUndefined();
    const raw = { u: 'sat', sm: [] };
    const decoded = PaymentRequest.fromEncodedRequest(
      'creqA' + encodeUint8ToBase64Url(encodeCBOR(raw)),
    );
    expect(decoded.supportedMethods).toBeUndefined();
    expect(PaymentRequest.fromEncodedRequest(decoded.toEncodedCreqA())).toEqual(decoded);
  });

  test('rejects a creqA request containing duplicate amount keys', () => {
    // CBOR map: { a: 1, a: 1000, u: 'sat' }. A first-wins display and a last-wins decoder
    // would otherwise disagree about the amount the wallet sends.
    const ambiguous = new Uint8Array([
      0xa3, 0x61, 0x61, 0x01, 0x61, 0x61, 0x19, 0x03, 0xe8, 0x61, 0x75, 0x63, 0x73, 0x61, 0x74,
    ]);
    const encoded = 'creqA' + encodeUint8ToBase64Url(ambiguous);

    expect(() => decodePaymentRequest(encoded)).toThrow(/duplicate/i);
  });

  describe('toRawRequest', () => {
    test('omits every optional field and defaults singleUse to false', () => {
      // A request built with no arguments carries no optional fields; toStrictEqual
      // distinguishes an absent key from one explicitly set to undefined, so this
      // pins each `if (this.field)` guard as well as the singleUse default.
      const request = new PaymentRequest();
      expect(request.singleUse).toBe(false);
      expect(request.toRawRequest()).toStrictEqual({});
    });

    test('emits only the fields that are set', () => {
      const request = new PaymentRequest(undefined, 'the-id', 1000, 'sat', undefined, undefined);
      expect(request.toRawRequest()).toStrictEqual({ i: 'the-id', a: 1000n, u: 'sat' });
    });

    test('omits absent transport and nut10 tags', () => {
      // An absent key, not one set to undefined: CBOR would encode the latter as `undefined`.
      const request = new PaymentRequest(
        [{ type: PaymentRequestTransportType.POST, target: 'https://pay.example' }],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { kind: 'P2PK', data: 'pubkey' },
      );
      expect(request.toRawRequest()).toStrictEqual({
        t: [{ t: 'post', a: 'https://pay.example' }],
        nut10: { k: 'P2PK', d: 'pubkey' },
      });
    });
  });

  describe('toEncodedCreqA', () => {
    test('produces the creqA (CBOR) encoding, identical to toEncodedRequest', () => {
      const request = new PaymentRequest(
        [{ type: PaymentRequestTransportType.POST, target: 'https://pay.example' }],
        'creqa-id',
        1000,
        'sat',
      );
      const encoded = request.toEncodedCreqA();
      expect(encoded.startsWith('creqA')).toBe(true);
      expect(encoded).toBe(request.toEncodedRequest());

      const decoded = decodePaymentRequest(encoded);
      expect(decoded.id).toBe('creqa-id');
      expect(decoded.amount?.equals(1000)).toBeTruthy();
    });
  });

  describe('getTransport', () => {
    test('returns undefined when the request has no transports', () => {
      const request = new PaymentRequest(undefined, 'id');
      expect(request.getTransport(PaymentRequestTransportType.NOSTR)).toBeUndefined();
    });

    test('matches on transport type and returns undefined for an absent type', () => {
      const request = new PaymentRequest(
        [{ type: PaymentRequestTransportType.POST, target: 'https://pay.example' }],
        'id',
      );
      expect(request.getTransport(PaymentRequestTransportType.NOSTR)).toBeUndefined();
      expect(request.getTransport(PaymentRequestTransportType.POST)?.target).toBe(
        'https://pay.example',
      );
    });
  });

  describe('toEncodedCreqB - creqB format (TLV + bech32m)', () => {
    test('encode and decode basic payment request with nostr transport', () => {
      const pr = new PaymentRequest(
        [
          {
            type: PaymentRequestTransportType.NOSTR,
            target: 'nprofile1qqsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8g2lcy6q',
            tags: [['n', '17']],
          },
        ],
        'test_id_123',
        500,
        'sat',
        ['https://mint.example.com'],
        'Test payment request',
        true,
      );

      const encoded = pr.toEncodedCreqB();

      // Verify it starts with CREQB (uppercase)
      expect(encoded.startsWith('CREQB')).toBe(true);

      // Decode and verify all fields
      const decoded = PaymentRequest.fromEncodedRequest(encoded);
      expect(decoded.id).toBe('test_id_123');
      expect(decoded.amount?.equals(500)).toBeTruthy();
      expect(decoded.unit).toBe('sat');
      expect(decoded.mints).toEqual(['https://mint.example.com']);
      expect(decoded.description).toBe('Test payment request');
      expect(decoded.singleUse).toBe(true);
      expect(decoded.transport).toHaveLength(1);
      expect(decoded.transport![0].type).toBe(PaymentRequestTransportType.NOSTR);
    });

    test('encode and decode payment request with POST transport', () => {
      const pr = new PaymentRequest(
        [
          {
            type: PaymentRequestTransportType.POST,
            target: 'https://api.example.com/payment',
            tags: [
              ['auth', 'bearer'],
              ['priority', 'high'],
            ],
          },
        ],
        'http_test',
        250,
        'sat',
        ['https://mint.example.com'],
        undefined,
        false,
      );

      const encoded = pr.toEncodedCreqB();
      const decoded = PaymentRequest.fromEncodedRequest(encoded);

      expect(decoded.id).toBe('http_test');
      expect(decoded.amount?.equals(250)).toBeTruthy();
      expect(decoded.transport![0].type).toBe(PaymentRequestTransportType.POST);
      expect(decoded.transport![0].target).toBe('https://api.example.com/payment');
      expect(decoded.transport![0].tags).toEqual([
        ['auth', 'bearer'],
        ['priority', 'high'],
      ]);
    });

    test('encode and decode minimal payment request', () => {
      const pr = new PaymentRequest(undefined, 'minimal_id', undefined, 'sat', [
        'https://mint.example.com',
      ]);

      const encoded = pr.toEncodedCreqB();
      const decoded = PaymentRequest.fromEncodedRequest(encoded);

      expect(decoded.id).toBe('minimal_id');
      expect(decoded.amount).toBeUndefined();
      expect(decoded.unit).toBe('sat');
      expect(decoded.mints).toEqual(['https://mint.example.com']);
      expect(decoded.transport).toBeUndefined();
    });

    test('encode and decode payment request with NUT-10', () => {
      const pr = new PaymentRequest(
        undefined,
        'p2pk_test',
        1000,
        'sat',
        ['https://mint.example.com'],
        'Locked payment',
        false,
        {
          kind: 'P2PK',
          data: '02abcd1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab',
          tags: [
            ['timeout', '7200'],
            ['refund', '03abcd1234567890abcdef1234567890abcdef1234567890abcdef1234567890cd'],
          ],
        },
      );

      const encoded = pr.toEncodedCreqB();
      const decoded = PaymentRequest.fromEncodedRequest(encoded);

      expect(decoded.id).toBe('p2pk_test');
      expect(decoded.amount?.equals(1000)).toBeTruthy();
      expect(decoded.unit).toBe('sat');
      expect(decoded.description).toBe('Locked payment');
      // nut10 roundtrips on creqB decode (only the first entry is stored)
      expect(decoded.nut10?.kind).toBe('P2PK');
      expect(decoded.nut10?.data).toBe(
        '02abcd1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab',
      );
      expect(decoded.nut10?.tags).toStrictEqual([
        ['timeout', '7200'],
        ['refund', '03abcd1234567890abcdef1234567890abcdef1234567890abcdef1234567890cd'],
      ]);
    });

    test('encode and decode payment request with tagless NUT-10', () => {
      const pr = new PaymentRequest(
        undefined,
        'p2pk_test',
        1000,
        'sat',
        undefined,
        undefined,
        false,
        {
          kind: 'P2PK',
          data: '02abcd1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab',
          tags: [],
        },
      );

      const decoded = PaymentRequest.fromEncodedRequest(pr.toEncodedCreqB());

      // Empty tags decode to undefined and fall back to [] on construction.
      expect(decoded.nut10?.kind).toBe('P2PK');
      expect(decoded.nut10?.tags).toStrictEqual([]);
    });

    test('a creqB without a single_use tag defaults singleUse to false', () => {
      // Our encoder always writes the single_use tag, so craft a TLV that omits it
      // (singleUse undefined => tag skipped) to exercise the decode-side default.
      const tlv = encodeTLV({ id: 'noflag', unit: 'sat', mints: ['https://mint.example.com'] });
      const encoded = encodeBech32m('creqb', tlv).toUpperCase();

      const decoded = PaymentRequest.fromEncodedRequest(encoded);
      expect(decoded.id).toBe('noflag');
      expect(decoded.singleUse).toBe(false);
    });

    test('roundtrip from creqB test vector', () => {
      // Use an existing test vector
      const originalEncoded =
        'CREQB1QYQQSC3HVYUNQVFHXCPQQZQQQQQQQQQQQQ9QXQQPQQZSQ9MGW368QUE69UHNSVENXVH8XURPVDJN5VENXVUQWQREQYQQZQQZQQSGM6QFA3C8DTZ2FVZHVFQEACMWM0E50PE3K5TFMVPJJMN0VJ7M2TGRQQZSZMSZXYMSXQQHQ9EPGAMNWVAZ7TMJV4KXZ7FWV3SK6ATN9E5K7QCQRGQHY9MHWDEN5TE0WFJKCCTE9CURXVEN9EEHQCTRV5HSXQQSQ9EQ6AMNWVAZ7TMWDAEJUMR0DSRYDPGF';

      const pr = PaymentRequest.fromEncodedRequest(originalEncoded);
      const reEncoded = pr.toEncodedCreqB();
      const decoded = PaymentRequest.fromEncodedRequest(reEncoded);

      // Verify all fields preserved
      expect(decoded.id).toBe(pr.id);
      expect(decoded.amount?.equals(pr.amount!)).toBeTruthy();
      expect(decoded.unit).toBe(pr.unit);
      expect(decoded.mints).toEqual(pr.mints);
      expect(decoded.transport![0].type).toBe(pr.transport![0].type);
      expect(decoded.transport![0].target).toBe(pr.transport![0].target);
    });
  });

  describe('toP2PKOptions', () => {
    const PUBKEY = '03a16e8557f5a4229212f4df093791c8615c864a387d66fd990e9cdca5dcb5c9aa';
    const PUBKEY_2 = '02000000000000000000000000000000000000000000000000000000000000000a';
    const REFUND = '020000000000000000000000000000000000000000000000000000000000000b0b';
    const HASH = '5d3f2c1b0a99887766554433221100ffeeddccbbaa99887766554433221100ff';

    const prWithNut10 = (nut10?: NUT10Option) =>
      new PaymentRequest(undefined, 'id', 1, 'sat', undefined, undefined, false, nut10);

    test('returns undefined when there is no nut10 option', () => {
      expect(prWithNut10(undefined).toP2PKOptions()).toBeUndefined();
    });

    test('maps a bare P2PK option to a single pubkey', () => {
      const nut10: NUT10Option = { kind: 'P2PK', data: PUBKEY, tags: [] };
      expect(prWithNut10(nut10).toP2PKOptions()).toEqual({ pubkey: PUBKEY });
    });

    test('maps standard NUT-11 tags onto structured P2PK fields', () => {
      const nut10: NUT10Option = {
        kind: 'P2PK',
        data: PUBKEY,
        tags: [
          ['pubkeys', PUBKEY_2],
          ['locktime', '1700000000'],
          ['n_sigs', '2'],
          ['refund', REFUND],
          ['n_sigs_refund', '1'],
          ['sigflag', 'SIG_ALL'],
        ],
      };
      expect(prWithNut10(nut10).toP2PKOptions()).toEqual({
        pubkey: [PUBKEY, PUBKEY_2],
        locktime: 1700000000,
        requiredSignatures: 2,
        refundKeys: [REFUND],
        requiredRefundSignatures: 1,
        sigFlag: 'SIG_ALL',
      });
    });

    test('treats an absent tags field as no tags', () => {
      // NUT10Option types `tags` as required, but a decoded/hand-built option can
      // arrive without it; the parser must see an empty tag list, not a poison value.
      const nut10 = { kind: 'P2PK', data: PUBKEY } as unknown as NUT10Option;
      expect(prWithNut10(nut10).toP2PKOptions()).toEqual({ pubkey: PUBKEY });
    });

    test('preserves non-standard tags as additionalTags', () => {
      const nut10: NUT10Option = { kind: 'P2PK', data: PUBKEY, tags: [['custom', 'value']] };
      expect(prWithNut10(nut10).toP2PKOptions()).toEqual({
        pubkey: PUBKEY,
        additionalTags: [['custom', 'value']],
      });
    });

    test('rejects malformed tags rather than dropping invalid lock semantics', () => {
      // An empty-string tag value is invalid per NUT-10; silently ignoring it
      // would produce a lock weaker than the payee requested, so it must throw.
      const nut10: NUT10Option = { kind: 'P2PK', data: PUBKEY, tags: [['locktime', '']] };
      expect(() => prWithNut10(nut10).toP2PKOptions()).toThrow(/Invalid NUT-10 tag/);
    });

    test('does not promote a BOM-prefixed extension tag into an authorised signer', () => {
      // A leading U+FEFF makes 'pubkeys' an unrecognised extension tag key; round-tripping
      // through the wire encoding must not let TextDecoder's BOM handling turn it into the
      // real 'pubkeys' tag.
      const tag = '\uFEFFpubkeys';
      const request = prWithNut10({ kind: 'P2PK', data: PUBKEY, tags: [[tag, PUBKEY_2]] });
      const decoded = PaymentRequest.fromEncodedRequest(request.toEncodedCreqB());

      expect(decoded.toP2PKOptions()).toEqual({
        pubkey: PUBKEY,
        additionalTags: [[tag, PUBKEY_2]],
      });
    });

    test('rejects duplicate tag keys (NUT-11 unspendable lock)', () => {
      // A repeated tag key makes the proof unspendable per NUT-11, so building
      // the lock must fail rather than silently first-winning one value.
      const nut10: NUT10Option = {
        kind: 'P2PK',
        data: PUBKEY,
        tags: [
          ['locktime', '100'],
          ['locktime', '200'],
        ],
      };
      expect(() => prWithNut10(nut10).toP2PKOptions()).toThrow(/Duplicate P2PK tag "locktime"/);
    });

    test.each(['locktime', 'pubkeys', 'n_sigs', 'refund', 'n_sigs_refund', 'sigflag'])(
      'rejects a key-only %s tag instead of reading it as absent',
      (tag) => {
        const nut10: NUT10Option = { kind: 'P2PK', data: PUBKEY, tags: [[tag]] };
        expect(() => prWithNut10(nut10).toP2PKOptions()).toThrow(`P2PK tag "${tag}" has no value`);
      },
    );

    test('maps an HTLC option to a hashlock with signing keys', () => {
      const nut10: NUT10Option = {
        kind: 'HTLC',
        data: HASH,
        tags: [
          ['pubkeys', PUBKEY],
          ['locktime', '1700000000'],
          ['refund', REFUND],
        ],
      };
      expect(prWithNut10(nut10).toP2PKOptions()).toEqual({
        hashlock: HASH,
        pubkey: [PUBKEY],
        locktime: 1700000000,
        refundKeys: [REFUND],
      });
    });

    test('maps a pubkey-less HTLC option to a hashlock-only lock', () => {
      // NUT-14 allows an HTLC with no `pubkeys` tag: anyone with the preimage
      // can spend. This must produce a buildable lock, not a poison-pill option.
      const nut10: NUT10Option = { kind: 'HTLC', data: HASH, tags: [] };
      const options = prWithNut10(nut10).toP2PKOptions()!;
      expect(options).toEqual({ hashlock: HASH, pubkey: [] });
      const od = OutputData.createSingleP2PKData(options, 1, '00ad268c4d1f5826');
      const secret = JSON.parse(new TextDecoder().decode(od.secret));
      expect(secret[0]).toBe('HTLC');
      expect(secret[1].data).toBe(HASH);
      expect(secret[1].tags.find((t: string[]) => t[0] === 'pubkeys')).toBeUndefined();
    });

    test('ignores unknown/future kinds by returning undefined', () => {
      const nut10: NUT10Option = { kind: 'FUTURE', data: 'abc', tags: [] };
      expect(prWithNut10(nut10).toP2PKOptions()).toBeUndefined();
    });

    test('throws when a P2PK/HTLC option is missing its data field', () => {
      expect(() => prWithNut10({ kind: 'P2PK', data: '', tags: [] }).toP2PKOptions()).toThrow(
        /missing its data field/,
      );
      expect(() => prWithNut10({ kind: 'HTLC', data: '', tags: [] }).toP2PKOptions()).toThrow(
        /missing its data field/,
      );
    });

    test('produced options build a secret locked to exactly the requested condition', () => {
      const nut10: NUT10Option = { kind: 'P2PK', data: PUBKEY, tags: [] };
      const options = prWithNut10(nut10).toP2PKOptions()!;
      const od = OutputData.createSingleP2PKData(options, 1, '00ad268c4d1f5826');
      const secret = JSON.parse(new TextDecoder().decode(od.secret));
      expect(secret[0]).toBe('P2PK');
      expect(secret[1].data).toBe(PUBKEY);
      expect(secret[1].tags).toEqual([]);
    });
  });
});

describe('creqA alphabet compatibility', () => {
  // 65535 is what pushes the CBOR into the sextets where the alphabets differ. The second form
  // is what this library emitted before it encoded url-safe.
  const urlSafe = 'creqAomFhGf__YXVjc2F0';
  const standard = 'creqAomFhGf//YXVjc2F0';

  test('emits url-safe, as NUT-18 requires', () => {
    expect(new PaymentRequest(undefined, undefined, 65535, 'sat').toEncodedRequest()).toBe(urlSafe);
  });

  test.each([
    ['url-safe', urlSafe],
    ['standard base64', standard],
  ])('still decodes %s', (_label, encoded) => {
    const pr = PaymentRequest.fromEncodedRequest(encoded);
    expect(pr.amount?.toNumber()).toBe(65535);
    expect(pr.unit).toBe('sat');
  });
});

describe('NUT-18 payment payloads', () => {
  const MINT = 'https://mint.example';
  const makeProof = (amount: bigint) => ({
    id: '009a1f293253e41e',
    amount: Amount.from(amount),
    secret: 'secret-string',
    C: '02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2',
  });

  describe('encodePayload', () => {
    test('round-trips through decodePayload, filling id and unit from the request', () => {
      const pr = new PaymentRequest(undefined, 'inv-1', undefined, 'sat');
      const body = pr.encodePayload(MINT, [makeProof(9007199254740993n)], { memo: 'hi' });
      expect(typeof body).toBe('string');

      const payload = PaymentRequest.decodePayload(body);
      expect(payload.id).toBe('inv-1');
      expect(payload.unit).toBe('sat');
      expect(payload.mint).toBe(MINT);
      expect(payload.memo).toBe('hi');
      // BigInt-safe: an amount beyond 2^53 survives exactly.
      expect(payload.proofs[0].amount.toBigInt()).toBe(9007199254740993n);
    });

    test('omits id and memo when absent and defaults the unit', () => {
      const pr = new PaymentRequest();
      const payload = PaymentRequest.decodePayload(pr.encodePayload(MINT, [makeProof(1n)]));
      expect(payload.id).toBeUndefined();
      expect(payload.memo).toBeUndefined();
      expect(payload.unit).toBe('sat');

      const p2 = PaymentRequest.decodePayload(
        pr.encodePayload(MINT, [makeProof(1n)], { unit: 'usd' }),
      );
      expect(p2.unit).toBe('usd');
    });

    test('enforces a strict mint list but not a preferred one', () => {
      const withMints = (mints: string[], preferred?: boolean) =>
        new PaymentRequest(
          undefined,
          undefined,
          undefined,
          undefined,
          mints,
          undefined,
          false,
          undefined,
          preferred,
        );
      expect(() => withMints(['https://other.mint']).encodePayload(MINT, [makeProof(1n)])).toThrow(
        "mint is not in the request's strict mint list",
      );
      // URL-normalized membership passes.
      expect(() => withMints([MINT + '/']).encodePayload(MINT, [makeProof(1n)])).not.toThrow();
      expect(() =>
        withMints(['https://other.mint'], true).encodePayload(MINT, [makeProof(1n)]),
      ).not.toThrow();
      expect(() => withMints([]).encodePayload(MINT, [makeProof(1n)])).not.toThrow();
    });
  });

  describe('supported methods (sm)', () => {
    type Opts = {
      amount?: number;
      unit?: string;
      mints?: string[];
      mp?: boolean;
      sm?: Array<{ method: string; fee?: number }>;
    };
    const make = (o: Opts) =>
      new PaymentRequest(
        undefined,
        'fees',
        o.amount,
        o.unit,
        o.mints,
        undefined,
        false,
        undefined,
        o.mp,
        o.sm,
      );
    // NUT-18/NUT-26 spec vectors: mp=true, sm=[bolt11, bolt12(mf=5)].
    const SPEC_CREQA =
      'creqApmFpdXByZWZlcnJlZF9mZWVfbWV0aG9kc2FhGGRhdWNzYXRhbYF4GGh0dHBzOi8vbWludC5leGFtcGxlLmNvbWJtcPVic22CoWJtbmZib2x0MTGiYm1uZmJvbHQxMmJtZgU=';
    const SPEC_CREQB =
      'CREQB1QYQP2URJV4NX2UNJV4J97EN9V40K6ET5DPHKGUCZQQYQQQQQQQQQQQRYQVQQZQQ9QQVXSAR5WPEN5TE0D45KUAPWV4UXZMTSD3JJUCM0D5YSQQGPPGQQJQGQQE3X7MR5XYCS5QQ5QYQQVCN0D36RZVSZQQYQQQQQQQQQQQQ9FJ2568';

    test.each([
      ['creqA', SPEC_CREQA],
      ['creqB', SPEC_CREQB],
    ])('decodes the %s spec vector and round-trips it', (_name, vector) => {
      const decoded = decodePaymentRequest(vector);
      for (const pr of [
        decoded,
        PaymentRequest.fromEncodedRequest(decoded.toEncodedCreqA()),
        PaymentRequest.fromEncodedRequest(decoded.toEncodedCreqB()),
      ]) {
        expect(pr.mintsPreferred).toBe(true);
        expect(pr.supportedMethods?.map((m) => m.method)).toEqual(['bolt11', 'bolt12']);
        expect(pr.supportedMethods?.[0].fee).toBeUndefined();
        expect(pr.supportedMethods?.[1].fee?.equals(5)).toBe(true);
      }
    });

    test('feesFor prices the lowest applicable per-method (mf) fee', () => {
      const pr = make({
        amount: 100,
        unit: 'sat',
        mints: ['https://in.example.com/'],
        mp: true,
        sm: [{ method: 'bolt11' }, { method: 'bolt12', fee: 5 }],
      });
      // In-list mint (after URL normalization): no fee.
      expect(pr.amountToSend('https://in.example.com', ['bolt12']).equals(100)).toBe(true);
      // Outside mint supporting both: lowest fee (bolt11 = 0).
      expect(pr.amountToSend('https://out.example.com', ['bolt11', 'bolt12']).equals(100)).toBe(
        true,
      );
      // Outside mint supporting only the fee-bearing method.
      expect(pr.amountToSend('https://out.example.com', ['bolt12']).equals(105)).toBe(true);
      expect(pr.feesFor('https://out.example.com', ['bolt12']).equals(5)).toBe(true);
      // Mint methods unknown: prices as 0.
      expect(pr.amountToSend('https://out.example.com').equals(100)).toBe(true);

      const noList = make({ amount: 100, unit: 'sat', sm: [{ method: 'bolt12', fee: 5 }] });
      expect(noList.amountToSend('https://any.example.com', ['bolt12']).equals(105)).toBe(true);
      expect(make({ amount: 100, unit: 'sat' }).feesFor('https://any.example.com').equals(0)).toBe(
        true,
      );
    });

    test('amountToSend needs an amount; feesFor still prices amountless requests', () => {
      const pr = make({ unit: 'sat', sm: [{ method: 'bolt12', fee: 5 }] });
      expect(() => pr.amountToSend('https://x.example.com')).toThrow(/no amount/);
      expect(pr.feesFor('https://x.example.com', ['bolt12']).equals(5)).toBe(true);
    });

    test('pricing enforces the unit rule; encoding and decoding stay lenient', () => {
      const smNoUnit = make({ sm: [{ method: 'bolt12', fee: 5 }] });
      expect(() => smNoUnit.feesFor('https://out.example.com', ['bolt12'])).toThrow(/unit/);
      expect(() => make({ amount: 100 }).amountToSend('https://any.example.com')).toThrow(/unit/);
      expect(() => smNoUnit.toEncodedCreqA()).not.toThrow();

      const foreign = PaymentRequest.fromRawRequest({
        i: 'foreign',
        sm: [{ mn: 'bolt12', mf: 5 }],
      });
      expect(foreign.supportedMethods?.[0].fee?.equals(5)).toBe(true);
    });

    test('reads a null sm or mf as absent, as cdk writes unset fields', () => {
      const raw = (sm: unknown) => ({ u: 'sat', sm }) as unknown as RawPaymentRequest;
      expect(PaymentRequest.fromRawRequest(raw(null)).supportedMethods).toBeUndefined();
      const pr = PaymentRequest.fromRawRequest(raw([{ mn: 'bolt11', mf: null }]));
      expect(pr.supportedMethods).toEqual([{ method: 'bolt11', fee: undefined }]);
    });

    test.each([
      ['a non-list sm', 'bolt11', /sm must be a list/],
      ['a null entry', [null], /malformed sm entry at index 0/],
      ['an entry without a method', [{ mf: 5 }], /malformed sm entry at index 0/],
      ['a non-string method', [{ mn: 'bolt11' }, { mn: 12 }], /malformed sm entry at index 1/],
      ['a malformed fee', [{ mn: 'bolt11', mf: '1.5' }], /Invalid amount string/],
    ])('rejects %s with a CTSError', (_name, sm, expected) => {
      const raw = { u: 'sat', sm } as unknown as RawPaymentRequest;
      expect(() => PaymentRequest.fromRawRequest(raw)).toThrow(CTSError);
      expect(() => PaymentRequest.fromRawRequest(raw)).toThrow(expected);
    });
  });

  describe('mint preference (mp)', () => {
    const preferred = () =>
      new PaymentRequest(
        undefined,
        undefined,
        undefined,
        undefined,
        [MINT],
        undefined,
        false,
        undefined,
        true,
      );

    test.each([
      ['creqA', (pr: PaymentRequest) => pr.toEncodedCreqA()],
      ['creqB', (pr: PaymentRequest) => pr.toEncodedCreqB()],
    ])('round-trips through %s', (_name, encode) => {
      const decoded = PaymentRequest.fromEncodedRequest(encode(preferred()));
      expect(decoded.mintsPreferred).toBe(true);
      expect(decoded.isMintListStrict).toBe(false);

      const strict = PaymentRequest.fromEncodedRequest(
        encode(new PaymentRequest(undefined, undefined, undefined, undefined, [MINT])),
      );
      expect(strict.mintsPreferred).toBeUndefined();
      expect(strict.isMintListStrict).toBe(true);
    });

    test('reads CBOR 0/1 and null flags, and rejects anything else', () => {
      const raw = (mp: unknown) => ({ m: [MINT], mp }) as unknown as RawPaymentRequest;
      expect(PaymentRequest.fromRawRequest(raw(1)).mintsPreferred).toBe(true);
      expect(PaymentRequest.fromRawRequest(raw(0)).mintsPreferred).toBe(false);
      expect(PaymentRequest.fromRawRequest(raw(null)).mintsPreferred).toBeUndefined();
      expect(() => PaymentRequest.fromRawRequest(raw('yes'))).toThrow(
        'invalid payment request: mp must be a boolean (or 0/1)',
      );
    });

    test('is undefined without a mint list', () => {
      expect(new PaymentRequest().isMintListStrict).toBeUndefined();
    });
  });

  describe('includesMint', () => {
    test('falls back to raw comparison for unparsable entries and is false without a list', () => {
      const pr = new PaymentRequest(undefined, undefined, undefined, undefined, ['not a url']);
      expect(pr.includesMint('not a url')).toBe(true);
      expect(pr.includesMint(MINT)).toBe(false);
      expect(new PaymentRequest().includesMint(MINT)).toBe(false);
    });
  });

  describe('decodePayload', () => {
    const valid = () => ({
      id: 'inv-1',
      unit: 'sat',
      mint: MINT,
      proofs: [{ id: '009a1f293253e41e', amount: 2, secret: 's', C: '02ff' }],
    });

    test('accepts 10,000 proofs and refuses one more', () => {
      const withProofs = (n: number) =>
        JSON.stringify({ ...valid(), proofs: Array(n).fill(valid().proofs[0]) });
      expect(PaymentRequest.decodePayload(withProofs(10_000)).proofs).toHaveLength(10_000);
      expect(() => PaymentRequest.decodePayload(withProofs(10_001))).toThrow(/too many proofs/);
    });

    test('normalizes small JSON number amounts to Amount', () => {
      const payload = PaymentRequest.decodePayload(JSON.stringify(valid()));
      expect(payload.proofs[0].amount).toBeInstanceOf(Amount);
      expect(payload.proofs[0].amount.toBigInt()).toBe(2n);
    });

    test('accepts quoted proof amounts from plain JSON.stringify over Amount', () => {
      const body = JSON.stringify({ ...valid(), proofs: [makeProof(2n)] });
      expect(body).toContain('"amount":"2"');
      const payload = PaymentRequest.decodePayload(body);
      expect(payload.proofs[0].amount.toBigInt()).toBe(2n);
    });

    test('preserves unknown proof fields (witness, dleq)', () => {
      const obj = valid();
      (obj.proofs[0] as Record<string, unknown>).witness = '{"signatures":[]}';
      const payload = PaymentRequest.decodePayload(JSON.stringify(obj));
      expect(payload.proofs[0].witness).toBe('{"signatures":[]}');
    });

    test('keeps a complete DLEQ', () => {
      const dleq = { e: 'aa', s: 'bb', r: 'cc' };
      const obj = { ...valid(), proofs: [{ ...valid().proofs[0], dleq }] };
      expect(PaymentRequest.decodePayload(JSON.stringify(obj)).proofs[0].dleq).toEqual(dleq);
    });

    test.each([
      ['r', { e: 'aa', s: 'bb' }],
      ['e', { s: 'bb', r: 'cc' }],
      ['s', { e: 'aa', r: 'cc' }],
    ])('drops a DLEQ without its %s, as the token decoders do', (_field, dleq) => {
      const obj = { ...valid(), proofs: [{ ...valid().proofs[0], dleq }] };
      const [proof] = PaymentRequest.decodePayload(JSON.stringify(obj)).proofs;
      expect(proof).not.toHaveProperty('dleq');
      expect(proof.secret).toBe('s');
    });

    test.each(['witness', 'p2pk_e'])('reads a null proof %s as absent', (field) => {
      const body = valid();
      const proofs = [{ ...body.proofs[0], [field]: null }];
      const payload = PaymentRequest.decodePayload(JSON.stringify({ ...body, proofs }));
      expect(payload.proofs[0]).not.toHaveProperty(field);
    });

    test.each(['id', 'memo'])('reads a null %s as absent', (field) => {
      const { id: _id, ...bare } = valid();
      const payload = PaymentRequest.decodePayload(JSON.stringify({ ...bare, [field]: null }));
      expect(payload).toEqual(PaymentRequest.decodePayload(JSON.stringify(bare)));
      expect(payload).not.toHaveProperty(field);
    });

    test.each([
      ['not JSON', 'nope{', /not valid JSON/],
      ['a JSON array', '[]', /expected a JSON object/],
      ['missing mint', JSON.stringify({ ...valid(), mint: undefined }), /missing mint/],
      ['missing unit', JSON.stringify({ ...valid(), unit: 42 }), /missing unit/],
      ['a non-string id', JSON.stringify({ ...valid(), id: 7 }), /id must be a string/],
      ['a non-string memo', JSON.stringify({ ...valid(), memo: 7 }), /memo must be a string/],
      ['missing proofs', JSON.stringify({ ...valid(), proofs: [] }), /missing proofs/],
      [
        'a malformed proof',
        JSON.stringify({ ...valid(), proofs: [{ amount: 1 }] }),
        /malformed proof at index 0/,
      ],
      [
        'a non-canonical quoted proof amount',
        JSON.stringify({ ...valid(), proofs: [{ ...valid().proofs[0], amount: '02' }] }),
        /Invalid amount string/,
      ],
      [
        'a non-integer proof amount',
        JSON.stringify({ ...valid(), proofs: [{ ...valid().proofs[0], amount: true }] }),
        /malformed proof amount at index 0/,
      ],
    ])('rejects %s', (_name, input, expected) => {
      expect(() => PaymentRequest.decodePayload(input)).toThrow(expected);
    });

    test('rejects a fractional proof amount', () => {
      const obj = valid();
      obj.proofs[0].amount = 1.5;
      expect(() => PaymentRequest.decodePayload(JSON.stringify(obj))).toThrow();
    });
  });
});
<<<<<<< HEAD
=======

describe('nutroot (v3) request marking', () => {
  const carolPub = '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
  const alicePub = '02e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13';
  // The 6.1 after leaf: n=1, keys=[alicePub], time=1755561600.
  const leafAfter =
    '00020200010104002102e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd1306000468a3be80';

  test('round-trips through creqA, tags and all', () => {
    const pr = PaymentRequest.builder()
      .amount(8, 'sat')
      .nutroot({ receiverKey: carolPub, leaves: [leafAfter], blindKeys: [alicePub] })
      .build();
    const decoded = decodePaymentRequest(pr.toEncodedRequest());
    expect(decoded.nutroot).toEqual({
      receiverKey: carolPub,
      leaves: [leafAfter],
      blindKeys: [alicePub],
    });
    // A request with no tree is the bare receiver-keyed case, and stays that way.
    const bare = PaymentRequest.builder().nutroot({ receiverKey: carolPub }).build();
    expect(decodePaymentRequest(bare.toEncodedRequest()).nutroot).toEqual({
      receiverKey: carolPub,
    });
  });

  test('the option converts to sender-side derivation arguments', () => {
    const pr = PaymentRequest.builder()
      .nutroot({ receiverKey: carolPub, leaves: [leafAfter], blindKeys: [alicePub] })
      .build();
    expect(pr.toNutrootOptions()).toEqual({
      receiverKey: carolPub,
      leaves: [{ type: 'after', n: 1, keys: [alicePub], time: 1755561600 }],
      blindKeys: [alicePub],
    });
    expect(new PaymentRequest({}).toNutrootOptions()).toBeUndefined();
  });

  test('editing the raw form of a nutroot request does not change the request', () => {
    const pr = PaymentRequest.builder()
      .nutroot({ receiverKey: carolPub, leaves: [leafAfter], blindKeys: [alicePub] })
      .build();
    const expected = pr.toEncodedRequest();
    const raw = pr.toRawRequest();
    raw.nutroot!.l![0] = 'aa';
    raw.nutroot!.b![0] = 'bb';
    expect(pr.toEncodedRequest()).toBe(expected);
  });

  test('more than eight requested leaves are refused when authored and parsed', () => {
    const leaves = new Array(9).fill(leafAfter);
    expect(() => PaymentRequest.builder().nutroot({ receiverKey: carolPub, leaves })).toThrow(
      /exceeds 8 leaves/,
    );
    expect(() =>
      new PaymentRequest({ nutroot: { receiverKey: carolPub, leaves } }).toNutrootOptions(),
    ).toThrow(/exceeds 8 leaves/);
  });

  test('the receiver key is validated and case-canonicalized, both directions', () => {
    const upper = '02' + carolPub.slice(2).toUpperCase();
    expect(
      PaymentRequest.builder().nutroot({ receiverKey: upper }).build().nutroot?.receiverKey,
    ).toBe(carolPub);
    // A foreign request carrying the upper-case form canonicalizes on the way out.
    expect(
      new PaymentRequest({ nutroot: { receiverKey: upper } }).toNutrootOptions()?.receiverKey,
    ).toBe(carolPub);
    // x-only is rejected here as everywhere: the prepend-02 convention is the caller's to apply.
    expect(() => PaymentRequest.builder().nutroot({ receiverKey: carolPub.slice(2) })).toThrow(
      /x-only/,
    );
    expect(() => new PaymentRequest({ nutroot: { receiverKey: '' } }).toNutrootOptions()).toThrow(
      /missing its receiver key/,
    );
  });

  test('a blind-me key outside the requested tree is refused when authored', () => {
    expect(() =>
      PaymentRequest.builder().nutroot({
        receiverKey: carolPub,
        leaves: [leafAfter],
        blindKeys: [carolPub],
      }),
    ).toThrow(/not in the requested tree/);
  });

  test('foreign blind-me keys require a tree and must belong to it', () => {
    expect(() =>
      new PaymentRequest({
        nutroot: { receiverKey: carolPub, blindKeys: [alicePub] },
      }).toNutrootOptions(),
    ).toThrow(/require a tree/);
    expect(() =>
      new PaymentRequest({
        nutroot: { receiverKey: carolPub, leaves: [leafAfter], blindKeys: [carolPub] },
      }).toNutrootOptions(),
    ).toThrow(/not in the requested tree/);
    expect(() =>
      new PaymentRequest({
        nutroot: { receiverKey: carolPub, leaves: [leafAfter], blindKeys: ['not-a-point'] },
      }).toNutrootOptions(),
    ).toThrow(/Invalid pubkey/);
  });

  test('bounds the blind-me list before validating each key', () => {
    const keys = Array.from({ length: 17 }, (_, i) => {
      const secret = new Uint8Array(32);
      secret[31] = i + 1;
      return bytesToHex(secp256k1.getPublicKey(secret, true));
    });
    expect(() =>
      new PaymentRequest({
        nutroot: { receiverKey: carolPub, leaves: [leafAfter], blindKeys: keys },
      }).toNutrootOptions(),
    ).toThrow(/Too many blind-me keys: 17/);
    // The bound is the tree's own key count; within it the keys are still checked against the tree.
    expect(() =>
      new PaymentRequest({
        nutroot: { receiverKey: carolPub, leaves: [leafAfter], blindKeys: keys.slice(0, 1) },
      }).toNutrootOptions(),
    ).toThrow(/not in the requested tree/);
  });

  test('a leaf the payer cannot reproduce byte for byte is refused', () => {
    // Same leaf plus an unknown odd field: odd types are reserved, so the leaf no longer even
    // parses, failing before the canonical-form round-trip gets a say.
    const annotated = leafAfter + '0d0005' + '6c6162656c'; // odd field 0x0d, "label"
    expect(() =>
      new PaymentRequest({
        nutroot: { receiverKey: carolPub, leaves: [annotated] },
      }).toNutrootOptions(),
    ).toThrow(/field/);
    // An unknown leaf type fails closed the same way it does in spend info.
    expect(() =>
      new PaymentRequest({
        nutroot: { receiverKey: carolPub, leaves: ['0005' + '02000101'] },
      }).toNutrootOptions(),
    ).toThrow(/type/);
  });

  test('a NUMS receiver key must come with leaves, but needs no blind-me key', () => {
    const numsKey = '0250929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0';
    // Authoring: refused without leaves, since nothing else could spend a proof with no key path.
    expect(() => PaymentRequest.builder().nutroot({ receiverKey: numsKey })).toThrow(
      /requires a spendable leaf/,
    );
    // The payer's per-output offset supplies uniqueness, so no blind-me tag is needed.
    const pr = PaymentRequest.builder()
      .nutroot({ receiverKey: numsKey, leaves: [leafAfter] })
      .build();
    expect(decodePaymentRequest(pr.toEncodedRequest()).toNutrootOptions()?.receiverKey).toBe(
      numsKey,
    );
    // A foreign request that skipped authoring validation is refused by the payer.
    expect(() =>
      new PaymentRequest({ nutroot: { receiverKey: numsKey } }).toNutrootOptions(),
    ).toThrow(/requires leaves/);
    // A commit leaf is no spend path, so a tree of only those is refused the same way (NUT-18).
    const commitLeaf = '0004' + '080020' + '11'.repeat(32);
    expect(() =>
      PaymentRequest.builder().nutroot({ receiverKey: numsKey, leaves: [commitLeaf] }),
    ).toThrow(/requires a spendable leaf/);
    expect(() =>
      new PaymentRequest({
        nutroot: { receiverKey: numsKey, leaves: [commitLeaf] },
      }).toNutrootOptions(),
    ).toThrow(/requires a spendable leaf/);
  });

  test('creqA carries the option under the nutroot key, pinned to the spec vector', () => {
    // The NUT-18 vectors' NUMS request, byte for byte: a=8, u=sat, nutroot {k, l, b}.
    const specVector =
      'creqAo2FhCGF1Y3NhdGdudXRyb290o2FreEIwMjUwOTI5Yjc0YzFhMDQ5NTRiNzhiNGI2MDM1ZTk3YTVlMDc4YTVhMGYyOGVjOTZkNTQ3YmZlZTlhY2U4MDNhYzBhbIF4YjAwMDIwMjAwMDEwMTA0MDAyMTAyZTQ5M2RiZjFjMTBkODBmMzU4MWU0OTA0OTMwYjE0MDRjYzZjMTM5MDBlZTA3NTg0NzRmYTk0YWJlOGM0Y2QxMzA2MDAwNDY4YTNiZTgwYWKBeEIwMmU0OTNkYmYxYzEwZDgwZjM1ODFlNDkwNDkzMGIxNDA0Y2M2YzEzOTAwZWUwNzU4NDc0ZmE5NGFiZThjNGNkMTM=';
    const numsKey = '0250929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0';
    const pr = PaymentRequest.builder()
      .amount(8, 'sat')
      .nutroot({ receiverKey: numsKey, leaves: [leafAfter], blindKeys: [alicePub] })
      .build();
    expect(pr.toEncodedRequest()).toBe(specVector);
    const decoded = decodePaymentRequest(specVector);
    expect(decoded.nutroot).toEqual({
      receiverKey: numsKey,
      leaves: [leafAfter],
      blindKeys: [alicePub],
    });
  });

  test('creqB round-trips the option under NUT-26 tag 0x0b', () => {
    const pr = PaymentRequest.builder()
      .amount(8, 'sat')
      .nutroot({ receiverKey: carolPub, leaves: [leafAfter], blindKeys: [alicePub] })
      .build();
    const encoded = pr.toEncodedCreqB();
    expect(encoded.startsWith('CREQB1')).toBe(true);
    const decoded = decodePaymentRequest(encoded);
    expect(decoded.nutroot).toEqual({
      receiverKey: carolPub,
      leaves: [leafAfter],
      blindKeys: [alicePub],
    });
    expect(decoded.amount?.toNumber()).toBe(8);
    expect(decoded.unit).toBe('sat');
    // The bare receiver-keyed request survives too, with no leaves or blind keys materializing.
    const bare = PaymentRequest.builder().nutroot({ receiverKey: carolPub }).build();
    expect(decodePaymentRequest(bare.toEncodedCreqB()).nutroot).toEqual({ receiverKey: carolPub });
  });
});

describe('creqA alphabet compatibility', () => {
  // 65535 is what pushes the CBOR into the sextets where the two alphabets differ. The second
  // form is what this library emitted before it encoded url-safe.
  const urlSafe = 'creqAomFhGf__YXVjc2F0';
  const standard = 'creqAomFhGf//YXVjc2F0';

  test('emits url-safe, as NUT-18 requires', () => {
    expect(new PaymentRequest({ amount: 65535, unit: 'sat' }).toEncodedRequest()).toBe(urlSafe);
  });

  test.each([
    ['url-safe', urlSafe],
    ['standard base64 from older versions', standard],
  ])('decodes %s', (_label, encoded) => {
    const pr = PaymentRequest.fromEncodedRequest(encoded);
    expect(pr.amount?.toNumber()).toBe(65535);
    expect(pr.unit).toBe('sat');
  });

  test('still rejects input that is neither', () => {
    expect(() => PaymentRequest.fromEncodedRequest('creqAnot!valid')).toThrow(/Invalid base64url/);
  });
});

describe('PaymentRequest constructor arguments', () => {
  test('refuses the v4 positional form', () => {
    const v4 = PaymentRequest as unknown as new (...args: unknown[]) => PaymentRequest;
    expect(() => new v4([], 'inv-1', 100, 'sat')).toThrow(/one options object/);
    expect(() => new v4(undefined, 'inv-1', 100, 'sat')).toThrow(/one options object/);
    expect(() => new PaymentRequest()).not.toThrow();
  });

  test('caps the mint list', () => {
    const mints = (n: number) => Array.from({ length: n }, (_, i) => `https://mint${i}.example`);
    expect(new PaymentRequest({ mints: mints(1024) }).mints).toHaveLength(1024);
    expect(() => new PaymentRequest({ mints: mints(1025) })).toThrow(/too many mints: 1025/);
    const encoded = 'creqA' + encodeUint8ToBase64Url(encodeCBOR({ m: mints(1025) }));
    expect(() => decodePaymentRequest(encoded)).toThrow(/too many mints: 1025/);
  });
});
>>>>>>> e624799 (fix(model): cap a payment request's mint list (#1695))
