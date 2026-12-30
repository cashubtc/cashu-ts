import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { test, describe, expect } from 'vitest';

import {
  Amount,
  CTSError,
  decodePaymentRequest,
  getDecodedToken,
  getEncodedToken,
  OutputData,
  PaymentRequest,
  PaymentRequestTransportType,
  type NUT10Option,
  type PaymentRequestPayload,
  type RawPaymentRequest,
} from '../../src/index';
import { decodePaymentPayload, readPaymentPayload } from '../../src/model/PaymentRequest';
import { MAX_PAYLOAD_LENGTH, encodeCBOR, encodeUint8ToBase64UrlPadded } from '../../src/utils';
import { encodeUint8ToBase64Url } from '../../src/utils/base64';
import { encodeBech32m } from '../../src/utils/bech32m';
import { encodeTLV } from '../../src/utils/tlv';

describe('payment requests', () => {
  test('encode payment requests', async () => {
    const request = new PaymentRequest({
      transport: [
        {
          type: PaymentRequestTransportType.NOSTR,
          target: 'asd',
          tags: [['n', '17']],
        },
      ],
      id: '4840f51e',
      amount: 1000,
      unit: 'sat',
      mints: ['https://mint.com'],
      description: 'test',
      singleUse: true,
      nut10: {
        kind: 'P2PK',
        data: 'pubkey',
        tags: [['tag', 'tag-value']],
      },
    });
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
    const request = new PaymentRequest({
      transport: [
        {
          type: PaymentRequestTransportType.POST,
          target: 'https://example.com/pay',
        },
      ],
      id: 'bigint_test',
      amount: largeAmount,
      unit: 'sat',
      mints: ['https://mint.com'],
    });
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
    ['nutroot leaves that are not strings', { nutroot: { k: '02' + 'aa'.repeat(32), l: [{}] } }],
    ['a request that is not a map', ['sat']],
    ['a null request', null],
    ['a null transport', { t: [null] }],
    ['a null transport tag', { t: [{ t: 'post', a: 'https://x', g: [null] }] }],
  ])('rejects a creqA request with %s', (_name, raw) => {
    const encoded = 'creqA' + encodeUint8ToBase64Url(encodeCBOR(raw));
    expect(() => PaymentRequest.fromEncodedRequest(encoded)).toThrow(CTSError);
  });

  test('reads an empty supported-method list as absent', () => {
    const request = new PaymentRequest({ unit: 'sat', supportedMethods: [] });
    expect(request.supportedMethods).toBeUndefined();
    const raw = { u: 'sat', sm: [] };
    const decoded = PaymentRequest.fromEncodedRequest(
      'creqA' + encodeUint8ToBase64Url(encodeCBOR(raw)),
    );
    expect(decoded.supportedMethods).toBeUndefined();
    expect(PaymentRequest.fromEncodedRequest(decoded.toEncodedCreqA())).toEqual(decoded);
  });

  test('reads an empty mint list as absent and never encodes one', () => {
    const request = new PaymentRequest({ unit: 'sat', mints: [] });
    expect(request.mints).toBeUndefined();
    expect(request.isMintListStrict).toBeUndefined();
    expect(request.toRawRequest()).not.toHaveProperty('m');
    request.mints = []; // the field is public
    expect(request.toRawRequest()).not.toHaveProperty('m');
    const raw = { u: 'sat', m: [] };
    const decoded = PaymentRequest.fromEncodedRequest(
      'creqA' + encodeUint8ToBase64Url(encodeCBOR(raw)),
    );
    expect(decoded.mints).toBeUndefined();
    expect(decoded.isMintListStrict).toBeUndefined();
  });

  describe('copies', () => {
    const transport = () => ({
      type: PaymentRequestTransportType.POST,
      target: 'https://example.com',
      tags: [['n', '17']],
    });
    const nut10 = () => ({ kind: 'P2PK', data: '02' + 'aa'.repeat(32), tags: [['locktime', '1']] });
    const builder = (t = transport()) =>
      PaymentRequest.builder()
        .unit('sat')
        .addMint('https://mint.example.com')
        .addTransport(t)
        .nut10(nut10());

    test('editing the raw form does not change the request', () => {
      const pr = builder().build();
      const expected = pr.toEncodedRequest();
      const raw = pr.toRawRequest();
      raw.m![0] = 'https://other.example.com';
      raw.t![0].g![0][1] = '4';
      raw.nut10!.t![0][1] = '2';
      expect(pr.toEncodedRequest()).toBe(expected);
    });

    test('editing a built request does not change a later build', () => {
      const b = builder();
      const first = b.build();
      const expected = first.toEncodedRequest();
      first.transport![0].tags![0][1] = '4';
      first.nut10!.tags![0][1] = '2';
      expect(b.build().toEncodedRequest()).toBe(expected);
    });

    test('editing a transport after addTransport does not change the build', () => {
      const t = transport();
      const b = builder(t);
      const expected = b.build().toEncodedRequest();
      t.target = 'https://other.example.com';
      t.tags[0][1] = '4';
      expect(b.build().toEncodedRequest()).toBe(expected);
    });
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

  describe('mint preferences (mp, sm)', () => {
    // NUT-18/NUT-26 spec vector: preferred mint list (mp=true) and supported
    // methods. single_use is absent, so neither encoding emits it. Both strings
    // are pinned to lock canonical output: minimal CBOR (creqA, `a6` not
    // `b9 0006`) and minimal TLV with no redundant single_use=0 (creqB).
    const SPEC_CREQA =
      'creqApmFpdXByZWZlcnJlZF9mZWVfbWV0aG9kc2FhGGRhdWNzYXRhbYF4GGh0dHBzOi8vbWludC5leGFtcGxlLmNvbWJtcPVic22CoWJtbmZib2x0MTGiYm1uZmJvbHQxMmJtZgU=';
    const SPEC_CREQB =
      'CREQB1QYQP2URJV4NX2UNJV4J97EN9V40K6ET5DPHKGUCZQQYQQQQQQQQQQQRYQVQQZQQ9QQVXSAR5WPEN5TE0D45KUAPWV4UXZMTSD3JJUCM0D5YSQQGPPGQQJQGQQE3X7MR5XYCS5QQ5QYQQVCN0D36RZVSZQQYQQQQQQQQQQQQ9FJ2568';

    test('encode/decode preferred mint list with supported methods (creqA)', () => {
      const request = new PaymentRequest({
        id: 'preferred_fee_methods',
        amount: 100,
        unit: 'sat',
        mints: ['https://mint.example.com'],
        mintsPreferred: true, // advisory list
        supportedMethods: [{ method: 'bolt11' }, { method: 'bolt12', fee: 5 }],
      });

      const pr = request.toEncodedRequest();
      expect(pr).toBe(SPEC_CREQA);

      const decoded = decodePaymentRequest(pr);
      expect(decoded.mintsPreferred).toBe(true);
      expect(decoded.supportedMethods?.map((m) => m.method)).toEqual(['bolt11', 'bolt12']);
      expect(decoded.supportedMethods?.[1].fee?.equals(5)).toBeTruthy();
    });

    test('encode/decode preferred mint list with supported methods (creqB)', () => {
      const request = new PaymentRequest({
        id: 'preferred_fee_methods',
        amount: 100,
        unit: 'sat',
        mints: ['https://mint.example.com'],
        mintsPreferred: true,
        supportedMethods: [{ method: 'bolt11' }, { method: 'bolt12', fee: 5 }],
      });

      const encoded = request.toEncodedCreqB();
      expect(encoded).toBe(SPEC_CREQB);

      const decoded = PaymentRequest.fromEncodedRequest(encoded);
      expect(decoded.mintsPreferred).toBe(true);
      expect(decoded.supportedMethods?.map((m) => m.method)).toEqual(['bolt11', 'bolt12']);
      expect(decoded.supportedMethods?.[1].fee?.equals(5)).toBeTruthy();
    });

    test('feesFor prices the lowest applicable per-method (mf) fee', () => {
      // Preferred list (mp=true), bolt11 carries no fee, bolt12 carries mf=5.
      const pr = new PaymentRequest({
        id: 'fees',
        amount: 100,
        unit: 'sat',
        mints: ['https://in.example.com'],
        mintsPreferred: true,
        supportedMethods: [{ method: 'bolt11' }, { method: 'bolt12', fee: 5 }],
      });

      // In-list mint: no per-method fee, whatever the mint supports.
      expect(pr.amountToSend('https://in.example.com', ['bolt12']).equals(100)).toBeTruthy();
      // Outside mint supporting both methods: owes the lowest fee (bolt11 = 0).
      expect(
        pr.amountToSend('https://out.example.com', ['bolt11', 'bolt12']).equals(100),
      ).toBeTruthy();
      // Outside mint supporting only the fee-bearing method: owes its mf.
      expect(pr.amountToSend('https://out.example.com', ['bolt12']).equals(105)).toBeTruthy();
      // Mint methods unknown/unsupported: prices as 0 (admissibility is the caller's check).
      expect(pr.amountToSend('https://out.example.com').equals(100)).toBeTruthy();

      // No mint list: the fee applies from any mint.
      const noList = new PaymentRequest({
        id: 'nolist',
        amount: 100,
        unit: 'sat',
        supportedMethods: [{ method: 'bolt12', fee: 5 }],
      });
      expect(noList.amountToSend('https://any.example.com', ['bolt12']).equals(105)).toBeTruthy();

      // feesFor returns the surcharge alone (0 when none applies).
      expect(pr.feesFor('https://in.example.com', ['bolt12']).equals(0)).toBeTruthy();
      expect(pr.feesFor('https://out.example.com', ['bolt12']).equals(5)).toBeTruthy();

      // Amountless request: amountToSend throws, but feesFor still prices the surcharge so the
      // payer can add it to their chosen amount.
      const noAmount = new PaymentRequest({
        id: 'noamt',
        unit: 'sat',
        mints: ['https://in.example.com'],
      });
      expect(() => noAmount.amountToSend('https://x.example.com')).toThrow();
      const mp = new PaymentRequest({
        id: 'noamt_mp',
        unit: 'sat',
        mints: ['https://in.example.com'],
        mintsPreferred: true,
        supportedMethods: [{ method: 'bolt12', fee: 5 }],
      });
      expect(mp.feesFor('https://out.example.com', ['bolt12']).equals(5)).toBeTruthy();
    });

    test('feesFor treats an equivalent spelling of a listed mint as listed', () => {
      const pr = new PaymentRequest({
        id: 'norm',
        amount: 100,
        unit: 'sat',
        mints: ['https://mint.example.com/'],
        mintsPreferred: true,
        supportedMethods: [{ method: 'bolt12', fee: 50 }],
      });

      expect(pr.includesMint('https://mint.example.com')).toBe(true);
      expect(pr.feesFor('https://mint.example.com', ['bolt12']).equals(0)).toBeTruthy();
      expect(pr.amountToSend('https://mint.example.com', ['bolt12']).equals(100)).toBeTruthy();
      // A mint that really is outside the list still owes the fee.
      expect(pr.feesFor('https://other.example.com', ['bolt12']).equals(50)).toBeTruthy();
    });

    test('unit rule: a or sm without u fails on encode and pricing, decode stays lenient', () => {
      // NUT-18: u MUST be set if a or sm is set (mf is denominated in the request unit).
      const smNoUnit = new PaymentRequest({
        id: 'sm_no_unit',
        mints: ['https://in.example.com'],
        supportedMethods: [{ method: 'bolt12', fee: 5 }],
      });
      expect(() => smNoUnit.toEncodedRequest()).toThrow(/unit/);
      expect(() => smNoUnit.toEncodedCreqB()).toThrow(/unit/);
      expect(() => smNoUnit.feesFor('https://out.example.com', ['bolt12'])).toThrow(/unit/);

      const amountNoUnit = new PaymentRequest({ id: 'a_no_unit', amount: 100 });
      expect(() => amountNoUnit.toEncodedRequest()).toThrow(/unit/);
      expect(() => amountNoUnit.amountToSend('https://any.example.com')).toThrow(/unit/);

      // Foreign requests stay decodable for inspection; only encoding/pricing rejects.
      const foreign = PaymentRequest.fromRawRequest({
        i: 'foreign',
        sm: [{ mn: 'bolt12', mf: 5 }],
      });
      expect(foreign.supportedMethods?.[0].fee?.equals(5)).toBeTruthy();
      expect(() => foreign.feesFor('https://any.example.com', ['bolt12'])).toThrow(/unit/);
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

    test('includesMint matches the mint list after URL normalization', () => {
      const pr = new PaymentRequest({
        id: 'mints',
        mints: ['https://MINT.example.com/', 'not a url'],
      });
      expect(pr.includesMint('https://mint.example.com')).toBe(true); // case + trailing slash
      expect(pr.includesMint('https://other.example.com')).toBe(false);
      expect(pr.includesMint('not a url')).toBe(true); // unparsable entries compare raw
      expect(new PaymentRequest({ id: 'none' }).includesMint('https://any.mint')).toBe(false);
    });

    test('isMintListStrict resolves NUT-18 default-to-strict semantic', () => {
      const noMints = new PaymentRequest({ id: 'no_mints', amount: 100, unit: 'sat' });
      expect(noMints.isMintListStrict).toBeUndefined();

      const mintsOnly = new PaymentRequest({
        id: 'mints_only',
        amount: 100,
        unit: 'sat',
        mints: ['https://mint.example.com'],
      });
      expect(mintsOnly.isMintListStrict).toBe(true);

      const explicitStrict = new PaymentRequest({
        id: 'explicit_strict',
        amount: 100,
        unit: 'sat',
        mints: ['https://mint.example.com'],
        singleUse: false,
        mintsPreferred: false, // explicit false is strict
      });
      expect(explicitStrict.isMintListStrict).toBe(true);

      const preferred = new PaymentRequest({
        id: 'preferred',
        amount: 100,
        unit: 'sat',
        mints: ['https://mint.example.com'],
        singleUse: false,
        mintsPreferred: true, // true is advisory
      });
      expect(preferred.isMintListStrict).toBe(false);

      // Decoded request with mints set and mp absent — should resolve to strict
      const fromWire = decodePaymentRequest(mintsOnly.toEncodedRequest());
      expect(fromWire.mintsPreferred).toBeUndefined();
      expect(fromWire.isMintListStrict).toBe(true);
    });

    test('mp accepts the numeric 0/1 form', () => {
      // An untyped CBOR producer might emit `mp: 1` to mean "preferred"; it must read as a
      // genuine boolean so the getter and the TLV encoding agree.
      const fromOne = PaymentRequest.fromRawRequest({
        i: 'one',
        a: 100,
        u: 'sat',
        m: ['https://mint.example.com'],
        mp: 1 as unknown as boolean,
      });
      expect(fromOne.mintsPreferred).toBe(true);
      expect(fromOne.isMintListStrict).toBe(false);
      // Round-trips through both formats without flipping strictness.
      expect(decodePaymentRequest(fromOne.toEncodedCreqA()).isMintListStrict).toBe(false);
      expect(decodePaymentRequest(fromOne.toEncodedCreqB()).isMintListStrict).toBe(false);

      const fromZero = PaymentRequest.fromRawRequest({
        i: 'zero',
        a: 100,
        u: 'sat',
        m: ['https://mint.example.com'],
        mp: 0 as unknown as boolean,
      });
      expect(fromZero.mintsPreferred).toBe(false);
      expect(fromZero.isMintListStrict).toBe(true);
    });

    test('rejects a policy flag that is not a boolean or 0/1', () => {
      // A whitelist keeps a truthy string from reading as `mp: true`.
      expect(() =>
        PaymentRequest.fromRawRequest({
          i: 'bad_mp',
          a: 100,
          u: 'sat',
          m: ['https://mint.example.com'],
          mp: 'false' as unknown as boolean,
        }),
      ).toThrow(/mp/);
      expect(
        () =>
          new PaymentRequest({
            id: 'bad_s',
            singleUse: 'true' as unknown as boolean,
          }),
      ).toThrow(/s/);
    });

    test('rejects a string-valued mp flag encoded over creqA', () => {
      const data = encodeCBOR({
        a: 100,
        u: 'sat',
        m: ['https://listed.example'],
        mp: 'false',
      });
      const encoded = 'creqA' + encodeUint8ToBase64UrlPadded(data);
      expect(() => decodePaymentRequest(encoded)).toThrow(/mp/);
    });

    test('decodes a creqA with s/mp explicitly null as absent', () => {
      // Some encoders serialize an unset Option field as CBOR null rather than omitting
      // the key; treat null the same as absent instead of rejecting it.
      const data = encodeCBOR({
        i: 'null_flags',
        a: 100,
        u: 'sat',
        s: null,
        m: ['https://listed.example'],
        mp: null,
      });
      const encoded = 'creqA' + encodeUint8ToBase64UrlPadded(data);
      const decoded = decodePaymentRequest(encoded);
      expect(decoded.singleUse).toBeUndefined();
      expect(decoded.mintsPreferred).toBeUndefined();
      expect(decoded.isMintListStrict).toBe(true);
    });

    test('decodes the cdk canonical NUT-18 vector', () => {
      // cdk's own round-trip vector (crates/cashu/src/nuts/nut18/payment_request.rs): its
      // Option fields serialize unset as CBOR null, so `s` and `d` arrive as null here.
      const CDK_VECTOR =
        'creqAp2FpaGI3YTkwMTc2YWEKYXVjc2F0YXP2YW2BeCJodHRwczovL25vZmVlcy50ZXN0bnV0LmNhc2h1LnNwYWNlYWT2YXSBo2F0ZW5vc3RyYWF4qW5wcm9maWxlMXFxc2dtNnFmYTNjOGR0ejJmdnpodmZxZWFjbXdtMGU1MHBlM2s1dGZtdnBqam1uMHZqN20ydGdwejNtaHh1ZTY5dWhoeWV0dnY5dWp1ZXJwZDQ2aHh0bmZkdXEzd2Ftbnd2YXo3dG1qdjRreHo3Znc4cWVueHZld3dkY3h6Y205OXVxczZhbW53dmF6N3Rtd2RhZWp1bXIwZHM0bGpoN25hZ4GCYW5iMTc=';
      const decoded = decodePaymentRequest(CDK_VECTOR);
      expect(decoded.id).toBe('b7a90176');
      expect(decoded.amount?.toString()).toBe('10');
      expect(decoded.unit).toBe('sat');
      expect(decoded.singleUse).toBeUndefined();
      expect(decoded.mints).toEqual(['https://nofees.testnut.cashu.space']);
      expect(decoded.isMintListStrict).toBe(true);
      expect(decoded.transport?.[0]?.type).toBe(PaymentRequestTransportType.NOSTR);
      expect(decoded.transport?.[0]?.tags).toEqual([['n', '17']]);
      // The nprofile target carries relays, so this also exercises the creqB nprofile path.
      expect(decodePaymentRequest(decoded.toEncodedCreqB()).id).toBe('b7a90176');
    });

    test('mp/sm absent by default (no serialization, no defaults injected)', () => {
      const request = new PaymentRequest({
        id: 'no_prefs',
        amount: 100,
        unit: 'sat',
        mints: ['https://mint.example.com'],
      });
      const raw = request.toRawRequest();
      expect(raw.mp).toBeUndefined();
      expect(raw.sm).toBeUndefined();

      const decoded = decodePaymentRequest(request.toEncodedRequest());
      expect(decoded.mintsPreferred).toBeUndefined();
      expect(decoded.supportedMethods).toBeUndefined();
    });
  });

  describe('toRawRequest', () => {
    test('omits every optional field, including the tri-state singleUse', () => {
      // A request built with no arguments carries no optional fields; toStrictEqual
      // distinguishes an absent key from one explicitly set to undefined, so this
      // pins each `if (this.field)` guard as well as the singleUse tri-state.
      const request = new PaymentRequest();
      expect(request.singleUse).toBeUndefined();
      expect(request.toRawRequest()).toStrictEqual({});
    });

    test('emits only the fields that are set', () => {
      const request = new PaymentRequest({ id: 'the-id', amount: 1000, unit: 'sat' });
      expect(request.toRawRequest()).toStrictEqual({ i: 'the-id', a: 1000n, u: 'sat' });
    });

    test('omits absent transport and nut10 tags', () => {
      // An absent key, not one set to undefined: CBOR would encode the latter as `undefined`.
      const request = new PaymentRequest({
        transport: [{ type: PaymentRequestTransportType.POST, target: 'https://pay.example' }],
        nut10: { kind: 'P2PK', data: 'pubkey' },
      });
      expect(request.toRawRequest()).toStrictEqual({
        t: [{ t: 'post', a: 'https://pay.example' }],
        nut10: { k: 'P2PK', d: 'pubkey' },
      });
    });
  });

  describe('toEncodedCreqA', () => {
    test('produces the creqA (CBOR) encoding, identical to toEncodedRequest', () => {
      const request = new PaymentRequest({
        transport: [{ type: PaymentRequestTransportType.POST, target: 'https://pay.example' }],
        id: 'creqa-id',
        amount: 1000,
        unit: 'sat',
      });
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
      const request = new PaymentRequest({ id: 'id' });
      expect(request.getTransport(PaymentRequestTransportType.NOSTR)).toBeUndefined();
    });

    test('matches on transport type and returns undefined for an absent type', () => {
      const request = new PaymentRequest({
        transport: [{ type: PaymentRequestTransportType.POST, target: 'https://pay.example' }],
        id: 'id',
      });
      expect(request.getTransport(PaymentRequestTransportType.NOSTR)).toBeUndefined();
      expect(request.getTransport(PaymentRequestTransportType.POST)?.target).toBe(
        'https://pay.example',
      );
    });
  });

  describe('toEncodedCreqB - creqB format (TLV + bech32m)', () => {
    test('encode and decode basic payment request with nostr transport', () => {
      const pr = new PaymentRequest({
        transport: [
          {
            type: PaymentRequestTransportType.NOSTR,
            target: 'nprofile1qqsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8g2lcy6q',
            tags: [['n', '17']],
          },
        ],
        id: 'test_id_123',
        amount: 500,
        unit: 'sat',
        mints: ['https://mint.example.com'],
        description: 'Test payment request',
        singleUse: true,
      });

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
      const pr = new PaymentRequest({
        transport: [
          {
            type: PaymentRequestTransportType.POST,
            target: 'https://api.example.com/payment',
            tags: [
              ['auth', 'bearer'],
              ['priority', 'high'],
            ],
          },
        ],
        id: 'http_test',
        amount: 250,
        unit: 'sat',
        mints: ['https://mint.example.com'],
        singleUse: false,
      });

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
      const pr = new PaymentRequest({
        id: 'minimal_id',
        unit: 'sat',
        mints: ['https://mint.example.com'],
      });

      const encoded = pr.toEncodedCreqB();
      const decoded = PaymentRequest.fromEncodedRequest(encoded);

      expect(decoded.id).toBe('minimal_id');
      expect(decoded.amount).toBeUndefined();
      expect(decoded.unit).toBe('sat');
      expect(decoded.mints).toEqual(['https://mint.example.com']);
      expect(decoded.transport).toBeUndefined();
    });

    test('encode and decode payment request with NUT-10', () => {
      const pr = new PaymentRequest({
        id: 'p2pk_test',
        amount: 1000,
        unit: 'sat',
        mints: ['https://mint.example.com'],
        description: 'Locked payment',
        singleUse: false,
        nut10: {
          kind: 'P2PK',
          data: '02abcd1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab',
          tags: [
            ['timeout', '7200'],
            ['refund', '03abcd1234567890abcdef1234567890abcdef1234567890abcdef1234567890cd'],
          ],
        },
      });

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
      const pr = new PaymentRequest({
        id: 'p2pk_test',
        amount: 1000,
        unit: 'sat',
        singleUse: false,
        nut10: {
          kind: 'P2PK',
          data: '02abcd1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab',
          tags: [],
        },
      });

      const decoded = PaymentRequest.fromEncodedRequest(pr.toEncodedCreqB());

      // No tags reads as absent, in creqB as in creqA.
      expect(decoded.nut10?.kind).toBe('P2PK');
      expect(decoded.nut10?.tags).toBeUndefined();
    });

    test('a creqB without a single_use tag decodes singleUse as undefined (tri-state)', () => {
      // Craft a TLV that omits the single_use tag to exercise the decode side:
      // the absent/false/true distinction must survive, so no default is injected.
      const tlv = encodeTLV({ id: 'noflag', unit: 'sat', mints: ['https://mint.example.com'] });
      const encoded = encodeBech32m('creqb', tlv).toUpperCase();

      const decoded = PaymentRequest.fromEncodedRequest(encoded);
      expect(decoded.id).toBe('noflag');
      expect(decoded.singleUse).toBeUndefined();
    });

    test('rejects a bech32m string whose HRP is not exactly creqb', () => {
      // NUT-26: valid bech32m with HRP `creqb`; a longer HRP sharing the prefix is not it.
      const tlv = encodeTLV({ id: 'hrp', unit: 'sat', mints: ['https://mint.example.com'] });
      const wrongHrp = encodeBech32m('creqbx', tlv);
      expect(() => PaymentRequest.fromEncodedRequest(wrongHrp)).toThrow(/prefix/);
    });

    test('creqA prefix detection is case-insensitive', () => {
      // NUT-26: the creqA check SHOULD be case-insensitive; the base64 payload keeps its case.
      const encoded = new PaymentRequest({ amount: 10, unit: 'sat' }).toEncodedRequest();
      const shouted = `CREQA${encoded.slice(5)}`;
      const decoded = PaymentRequest.fromEncodedRequest(shouted);
      expect(decoded.amount?.equals(10)).toBeTruthy();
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
    // Real curve points: G and 2G (strict validation decompresses every key).
    const PUBKEY_2 = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const REFUND = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
    const HASH = '5d3f2c1b0a99887766554433221100ffeeddccbbaa99887766554433221100ff';

    const prWithNut10 = (nut10?: NUT10Option) =>
      new PaymentRequest({ id: 'id', amount: 1, unit: 'sat', singleUse: false, nut10 });

    test('returns undefined when there is no nut10 option', () => {
      expect(prWithNut10(undefined).toP2PKOptions()).toBeUndefined();
    });

    test('maps a bare P2PK option to a single pubkey', () => {
      const nut10: NUT10Option = { kind: 'P2PK', data: PUBKEY, tags: [] };
      expect(prWithNut10(nut10).toP2PKOptions()).toEqual({ kind: 'P2PK', data: PUBKEY });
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
        kind: 'P2PK',
        data: PUBKEY,
        pubkeys: [PUBKEY_2],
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
      expect(prWithNut10(nut10).toP2PKOptions()).toEqual({ kind: 'P2PK', data: PUBKEY });
    });

    test('rejects x-only keys in a foreign request (paying would create new locked outputs)', () => {
      // A 64-hex data slot in a P2PK request may be a hashlock from a non-compliant
      // wallet; lifting it silently could burn the payer's funds, so it must throw.
      const xOnly: NUT10Option = { kind: 'P2PK', data: PUBKEY.slice(2), tags: [] };
      expect(() => prWithNut10(xOnly).toP2PKOptions()).toThrow(/prepend '02'/);

      const xOnlyTag: NUT10Option = {
        kind: 'P2PK',
        data: PUBKEY,
        tags: [['pubkeys', PUBKEY_2.slice(2)]],
      };
      expect(() => prWithNut10(xOnlyTag).toP2PKOptions()).toThrow(/prepend '02'/);
    });

    test('preserves non-standard tags as additionalTags', () => {
      const nut10: NUT10Option = { kind: 'P2PK', data: PUBKEY, tags: [['custom', 'value']] };
      expect(prWithNut10(nut10).toP2PKOptions()).toEqual({
        kind: 'P2PK',
        data: PUBKEY,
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
      const tag = '﻿pubkeys';
      const request = prWithNut10({ kind: 'P2PK', data: PUBKEY, tags: [[tag, PUBKEY_2]] });
      const decoded = PaymentRequest.fromEncodedRequest(request.toEncodedCreqB());

      expect(decoded.toP2PKOptions()).toEqual({
        kind: 'P2PK',
        data: PUBKEY,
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

    test('rejects a malformed threshold instead of defaulting to one signature', () => {
      // A present but unparseable integer is an error, not an absent tag.
      const nut10: NUT10Option = {
        kind: 'P2PK',
        data: PUBKEY,
        tags: [
          ['pubkeys', PUBKEY_2],
          ['n_sigs', '2 '],
        ],
      };
      expect(() => prWithNut10(nut10).toP2PKOptions()).toThrow(/tag "n_sigs": must be an integer/);
    });

    test('rejects a scalar tag carrying more than one value', () => {
      const nut10: NUT10Option = {
        kind: 'P2PK',
        data: PUBKEY,
        tags: [
          ['pubkeys', PUBKEY_2],
          ['n_sigs', '1', '2'],
        ],
      };
      expect(() => prWithNut10(nut10).toP2PKOptions()).toThrow(
        /tag "n_sigs": must carry a single value/,
      );
    });

    test('bounds the pubkeys and refund lists before validating each key', () => {
      const keys = Array.from({ length: 17 }, (_, i) => {
        const secret = new Uint8Array(32);
        secret[31] = i + 1;
        return bytesToHex(secp256k1.getPublicKey(secret, true));
      });
      const pubkeys: NUT10Option = { kind: 'P2PK', data: PUBKEY, tags: [['pubkeys', ...keys]] };
      expect(() => prWithNut10(pubkeys).toP2PKOptions()).toThrow(/Too many pubkeys: 17/);
      const refund: NUT10Option = {
        kind: 'P2PK',
        data: PUBKEY,
        tags: [
          ['locktime', '1'],
          ['refund', ...keys],
        ],
      };
      expect(() => prWithNut10(refund).toP2PKOptions()).toThrow(/Too many refund pubkeys: 17/);
    });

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
        kind: 'HTLC',
        data: HASH,
        pubkeys: [PUBKEY],
        locktime: 1700000000,
        refundKeys: [REFUND],
      });
    });

    test('maps a pubkey-less HTLC option to a hashlock-only lock', () => {
      // NUT-14 allows an HTLC with no `pubkeys` tag: anyone with the preimage
      // can spend. This must produce a buildable lock, not a poison-pill option.
      const nut10: NUT10Option = { kind: 'HTLC', data: HASH, tags: [] };
      const options = prWithNut10(nut10).toP2PKOptions()!;
      expect(options).toEqual({ kind: 'HTLC', data: HASH });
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

describe('NUT-18 payment payloads', () => {
  const MINT = 'https://mint.example';
  const makeProof = (amount: bigint) => ({
    id: '009a1f293253e41e',
    amount: Amount.from(amount),
    secret: 'secret-string',
    C: '02a9acc1e48c25eeeb9289b5031cc57da9fe72f3fe2861d264bdc074209b107ba2',
  });
  const V3_ID = '02' + '5a'.repeat(32);
  // The NUT-18 example: one v3 proof with a bearer key in its spend info.
  const SPEC_TOKEN =
    'cashuBo2FtcWh0dHBzOi8vbWludC50ZXN0YXVjc2F0YXSBomFpSAIlRqsKLe6fYXCBpGFhCGFzeEIwMjQwYzE4NmYzZTE5ZjZmOGNkMDBkYjgxYzUyNjZkNWM3NGRkY2E0OGZmODQ4ZWZkMGUzZTEyNWIyODQ2ZjMwZDlhY1gwoz3U3ibqlQBgrlxFvcQI1yqvUbqfTM3u5KBA3wZ8qHx5mkBv7IjCoyi3WykOJ_e2YnNpoWFrWCCTDIitnchTHBR4YtTvnAmBIA_x9RDAqeHAJNtyWh1Wxg';

  // The parser's legacy branch, narrowed for the proof checks below.
  function readLegacy(json: string): PaymentRequestPayload {
    const payload = readPaymentPayload(json);
    if (payload.token !== undefined) throw new Error('expected a legacy payload');
    return payload;
  }

  describe('encodePayload', () => {
    test.each(['token', 'legacy'] as const)(
      'round-trips the %s form through getPayloadMetadata, filling id and unit from the request',
      (format) => {
        const pr = new PaymentRequest({ id: 'inv-1', unit: 'sat' });
        const body = pr.encodePayload(MINT, [makeProof(9007199254740993n)], { memo: 'hi', format });
        const meta = PaymentRequest.getPayloadMetadata(body);
        expect(meta).toMatchObject({ id: 'inv-1', unit: 'sat', mint: MINT, memo: 'hi' });
        // BigInt-safe: an amount beyond 2^53 survives exactly.
        expect(meta.amount.toBigInt()).toBe(9007199254740993n);
      },
    );

    test.each(['token', 'legacy'] as const)(
      'omits id and memo when absent and defaults the unit in the %s form',
      (format) => {
        const pr = new PaymentRequest({});
        const body = pr.encodePayload(MINT, [makeProof(1n)], { format });
        const meta = PaymentRequest.getPayloadMetadata(body);
        expect(meta).not.toHaveProperty('id');
        expect(meta).not.toHaveProperty('memo');
        expect(meta.unit).toBe('sat');

        const usd = pr.encodePayload(MINT, [makeProof(1n)], { unit: 'usd', format });
        expect(PaymentRequest.getPayloadMetadata(usd).unit).toBe('usd');
      },
    );

    test('enforces a strict mint list but not a preferred one', () => {
      const strict = new PaymentRequest({ mints: ['https://other.mint'] });
      expect(() => strict.encodePayload(MINT, [makeProof(1n)])).toThrow(
        "mint is not in the request's strict mint list",
      );
      // URL-normalized membership passes.
      const listed = new PaymentRequest({ mints: [MINT + '/'] });
      expect(() => listed.encodePayload(MINT, [makeProof(1n)])).not.toThrow();

      const preferred = new PaymentRequest({ mints: ['https://other.mint'], mintsPreferred: true });
      expect(() => preferred.encodePayload(MINT, [makeProof(1n)])).not.toThrow();
    });

    test('writes the token form on request', () => {
      const pr = new PaymentRequest({ id: 'inv-1', unit: 'sat' });
      const body = pr.encodePayload(MINT, [makeProof(2n)], { memo: 'hi', format: 'token' });
      const wire = JSON.parse(body) as Record<string, unknown>;
      expect(Object.keys(wire).sort()).toEqual(['id', 'token']);
      expect(wire.token).toMatch(/^cashuB/);
      expect(readPaymentPayload(body).token).toBe(wire.token);
    });

    test('defaults to the legacy form for pre-v3 proofs with full keyset ids', () => {
      const pr = new PaymentRequest({});
      const v2 = { ...makeProof(1n), id: '01' + 'ab'.repeat(32) };
      const body = pr.encodePayload(MINT, [makeProof(1n), v2]);
      expect(readPaymentPayload(body).token).toBeUndefined();
      expect(readLegacy(body).proofs.map((p) => p.id)).toEqual([makeProof(1n).id, v2.id]);
    });

    test.each([
      ['a v3 proof', V3_ID],
      ['a short keyset id', '012345678901abcd'],
    ])('defaults to the token form at keyset version 2, with %s', (_name, id) => {
      const pr = new PaymentRequest({ keysetVersionByte: 2 });
      const body = pr.encodePayload(MINT, [makeProof(1n), { ...makeProof(1n), id }]);
      expect(readPaymentPayload(body).token).toMatch(/^cashuB/);
    });

    test('a nutroot option implies keyset version 2', () => {
      const pr = new PaymentRequest({ nutroot: { receiverKey: '02' + 'ab'.repeat(32) } });
      expect(pr.maxKeysetVersionByte).toBe(2);
      const body = pr.encodePayload(MINT, [{ ...makeProof(1n), id: V3_ID }]);
      expect(readPaymentPayload(body).token).toMatch(/^cashuB/);
      // An explicit kv wins over the implied one.
      const capped = new PaymentRequest({ ...pr, keysetVersionByte: 1 });
      expect(capped.maxKeysetVersionByte).toBe(1);
    });

    test('refuses proofs from a keyset above the keyset version', () => {
      const v3 = { ...makeProof(1n), id: V3_ID };
      const v2 = { ...makeProof(1n), id: '01' + 'ab'.repeat(32) };
      // No kv: the payee takes pre-v3 proofs only, whatever the format.
      const pr = new PaymentRequest({});
      expect(pr.maxKeysetVersionByte).toBe(1);
      for (const format of [undefined, 'token', 'legacy'] as const) {
        expect(() => pr.encodePayload(MINT, [makeProof(1n), v3], { format })).toThrow(
          'proof at index 1 is from a newer keyset than the payee accepts (version byte 1)',
        );
      }
      const v1Only = new PaymentRequest({ keysetVersionByte: 0 });
      expect(() => v1Only.encodePayload(MINT, [v2])).toThrow(
        'than the payee accepts (version byte 0)',
      );
      expect(() => v1Only.encodePayload(MINT, [makeProof(1n)])).not.toThrow();
      // A base64 keyset id predates the version byte.
      expect(() =>
        v1Only.encodePayload(MINT, [{ ...makeProof(1n), id: 'I2yN+iRYfkzT' }]),
      ).not.toThrow();
    });

    test('writes the legacy form on request', () => {
      const pr = new PaymentRequest({ id: 'inv-1', unit: 'sat' });
      const body = pr.encodePayload(MINT, [makeProof(9007199254740993n)], {
        memo: 'hi',
        format: 'legacy',
      });
      expect(Object.keys(JSON.parse(body) as object).sort()).toEqual([
        'id',
        'memo',
        'mint',
        'proofs',
        'unit',
      ]);
      const payload = readLegacy(body);
      expect(payload).toMatchObject({ id: 'inv-1', unit: 'sat', mint: MINT, memo: 'hi' });
      expect(payload).not.toHaveProperty('token');
      expect(payload.proofs[0].amount.toBigInt()).toBe(9007199254740993n);
    });

    test('refuses the legacy form for v3 proofs', () => {
      const pr = new PaymentRequest({ keysetVersionByte: 2 });
      const v3 = { ...makeProof(1n), id: V3_ID };
      expect(() => pr.encodePayload(MINT, [makeProof(1n), v3], { format: 'legacy' })).toThrow(
        'v3 proofs must be sent in the token payload format',
      );
      expect(() => pr.encodePayload(MINT, [v3])).not.toThrow();
    });

    test.each(['token', 'legacy'] as const)(
      'refuses an empty proof list in the %s form',
      (format) => {
        const pr = new PaymentRequest({});
        expect(() => pr.encodePayload(MINT, [], { format })).toThrow(
          'invalid payment payload: missing proofs',
        );
      },
    );

    test('refuses short keyset ids in the legacy form', () => {
      const pr = new PaymentRequest({});
      const short = { ...makeProof(1n), id: '012345678901abcd' };
      expect(() => pr.encodePayload(MINT, [makeProof(1n), short], { format: 'legacy' })).toThrow(
        'invalid payment payload: short keyset id at index 1',
      );
    });

    test('rejects an unknown format', () => {
      const pr = new PaymentRequest({});
      expect(() => pr.encodePayload(MINT, [makeProof(1n)], { format: 'cbor' as 'legacy' })).toThrow(
        'unknown payment payload format: cbor',
      );
    });

    test('carries spend info through the token form', () => {
      const pr = new PaymentRequest({ keysetVersionByte: 2 });
      const spend_info = { k: '93'.repeat(32) };
      const body = pr.encodePayload(MINT, [{ ...makeProof(1n), id: V3_ID, spend_info }], {
        memo: 'hi',
      });
      const payload = decodePaymentPayload(body, (t) => getDecodedToken(t, [V3_ID]));
      expect(payload.memo).toBe('hi');
      const [proof] = payload.proofs;
      expect(proof.spend_info).toEqual(spend_info);
      expect(proof.id).toBe(V3_ID);
    });

    test('defaults the unit when the token decoder leaves it unset', () => {
      const body = new PaymentRequest({}).encodePayload(MINT, [makeProof(1n)], {
        format: 'token',
      });
      const payload = decodePaymentPayload(body, (t) => {
        const { unit: _unit, ...rest } = getDecodedToken(t, []);
        void _unit;
        return rest;
      });
      expect(payload.unit).toBe('sat');
    });
  });

  describe('readPaymentPayload', () => {
    const valid = () => ({
      id: 'inv-1',
      unit: 'sat',
      mint: MINT,
      proofs: [{ id: '009a1f293253e41e', amount: 2, secret: 's', C: '02ff' }],
    });

    test('keeps a 16-hex v1 keyset id, which is already full', () => {
      expect(readLegacy(JSON.stringify(valid())).proofs[0].id).toBe('009a1f293253e41e');
    });

    test('normalizes small JSON number amounts to Amount', () => {
      const payload = readLegacy(JSON.stringify(valid()));
      expect(payload.proofs[0].amount).toBeInstanceOf(Amount);
      expect(payload.proofs[0].amount.toBigInt()).toBe(2n);
    });

    test('accepts quoted proof amounts from plain JSON.stringify over Amount', () => {
      const body = JSON.stringify({ ...valid(), proofs: [makeProof(2n)] });
      expect(body).toContain('"amount":"2"');
      const payload = readLegacy(body);
      expect(payload.proofs[0].amount.toBigInt()).toBe(2n);
    });

    test('preserves unknown proof fields (witness, dleq)', () => {
      const obj = valid();
      (obj.proofs[0] as Record<string, unknown>).witness = '{"signatures":[]}';
      const payload = readLegacy(JSON.stringify(obj));
      expect(payload.proofs[0].witness).toBe('{"signatures":[]}');
    });

    test('keeps a complete DLEQ', () => {
      const dleq = { e: 'aa', s: 'bb', r: 'cc' };
      const obj = { ...valid(), proofs: [{ ...valid().proofs[0], dleq }] };
      expect(readLegacy(JSON.stringify(obj)).proofs[0].dleq).toEqual(dleq);
    });

    test.each([
      ['r', { e: 'aa', s: 'bb' }],
      ['e', { s: 'bb', r: 'cc' }],
      ['s', { e: 'aa', r: 'cc' }],
    ])('drops a DLEQ without its %s, as the token decoders do', (_field, dleq) => {
      const obj = { ...valid(), proofs: [{ ...valid().proofs[0], dleq }] };
      const [proof] = readLegacy(JSON.stringify(obj)).proofs;
      expect(proof).not.toHaveProperty('dleq');
      expect(proof.secret).toBe('s');
    });

    test.each(['witness', 'p2pk_e', 'spend_info'])('reads a null proof %s as absent', (field) => {
      const body = valid();
      const proofs = [{ ...body.proofs[0], [field]: null }];
      const payload = readLegacy(JSON.stringify({ ...body, proofs }));
      expect(payload.proofs[0]).not.toHaveProperty(field);
    });

    test.each(['id', 'memo'])('reads a null %s as absent', (field) => {
      const { id: _id, ...bare } = valid();
      const payload = readLegacy(JSON.stringify({ ...bare, [field]: null }));
      expect(payload).toEqual(readLegacy(JSON.stringify(bare)));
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
      ['absent proofs', JSON.stringify({ ...valid(), proofs: undefined }), /missing proofs/],
      [
        'a proofs object',
        JSON.stringify({ ...valid(), proofs: { 0: valid().proofs[0] } }),
        /missing proofs/,
      ],
      [
        'a malformed proof',
        JSON.stringify({ ...valid(), proofs: [{ amount: 1 }] }),
        /malformed proof at index 0/,
      ],
      [
        'a short keyset id, which only a token may carry',
        JSON.stringify({ ...valid(), proofs: [{ ...valid().proofs[0], id: '01abcdef12345678' }] }),
        /short keyset id at index 0/,
      ],
      [
        'a v3 proof, which only a token may carry',
        JSON.stringify({
          ...valid(),
          proofs: [{ ...valid().proofs[0], id: '02' + 'ab'.repeat(32) }],
        }),
        /v3 proof at index 0 must be sent as a token/,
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
      expect(() => readPaymentPayload(input)).toThrow(expected);
    });

    test('getPayloadMetadata reads a legacy payload too', () => {
      const meta = PaymentRequest.getPayloadMetadata(
        JSON.stringify({ ...valid(), memo: 'hi', proofs: [valid().proofs[0], valid().proofs[0]] }),
      );
      expect(meta).toEqual({
        id: 'inv-1',
        mint: MINT,
        unit: 'sat',
        memo: 'hi',
        amount: Amount.from(4),
        proofAmounts: [Amount.from(2), Amount.from(2)],
      });
      expect(() => PaymentRequest.getPayloadMetadata('[]')).toThrow(/expected a JSON object/);
    });

    test('rejects a fractional proof amount', () => {
      const obj = valid();
      obj.proofs[0].amount = 1.5;
      expect(() => readPaymentPayload(JSON.stringify(obj))).toThrow();
    });

    describe('token form', () => {
      test('decodes the NUT-18 example to full keyset ids, keeping the token string', () => {
        const fullId = '022546ab0a2dee9f' + '00'.repeat(25);
        const payload = decodePaymentPayload(
          JSON.stringify({ id: 'a1b2c3d4', token: SPEC_TOKEN }),
          (t) => getDecodedToken(t, [fullId]),
        );
        expect(payload).toMatchObject({ id: 'a1b2c3d4', mint: 'https://mint.test', unit: 'sat' });
        expect(payload).not.toHaveProperty('memo');
        expect(payload.token).toBe(SPEC_TOKEN);
        expect(payload.proofs).toHaveLength(1);
        expect(payload.proofs[0]).toMatchObject({
          id: fullId,
          spend_info: { k: '930c88ad9dc8531c147862d4ef9c0981200ff1f510c0a9e1c024db725a1d56c6' },
        });
        expect(payload.proofs[0].amount.toBigInt()).toBe(8n);
      });

      test('reads a null id as absent', () => {
        const payload = readPaymentPayload(JSON.stringify({ id: null, token: SPEC_TOKEN }));
        expect(payload).not.toHaveProperty('id');
      });

      test.each(['memo', 'unit', 'mint', 'proofs'])('rejects a token mixed with %s', (field) => {
        const body = JSON.stringify({ token: SPEC_TOKEN, [field]: field === 'proofs' ? [] : 'x' });
        expect(() => readPaymentPayload(body)).toThrow(
          'invalid payment payload: token cannot be combined with legacy fields',
        );
      });

      test.each(['memo', 'unit', 'mint', 'proofs'])('rejects a null %s beside a token', (field) => {
        const body = JSON.stringify({ token: SPEC_TOKEN, [field]: null });
        expect(() => readPaymentPayload(body)).toThrow(
          'invalid payment payload: token cannot be combined with legacy fields',
        );
      });

      test('rejects a null token beside legacy fields', () => {
        const body = JSON.stringify({
          token: null,
          mint: 'https://mint.test',
          unit: 'sat',
          proofs: [],
        });
        expect(() => readPaymentPayload(body)).toThrow(
          'invalid payment payload: token cannot be combined with legacy fields',
        );
      });

      test('rejects a null token alone', () => {
        expect(() => readPaymentPayload(JSON.stringify({ token: null }))).toThrow(
          'invalid payment payload: token must be a string',
        );
      });

      test.each([
        ['a non-string token', 42, /token must be a string/],
        [
          'a V3 token',
          'cashuAeyJ0b2tlbiI6W119',
          /token must be a bare V4 \(cashuB\) or newer token/,
        ],
        [
          'a URI-prefixed token',
          'cashu:' + SPEC_TOKEN,
          /token must be a bare V4 \(cashuB\) or newer token/,
        ],
        [
          'a token without its prefix',
          SPEC_TOKEN.slice('cashu'.length),
          /token must be a bare V4 \(cashuB\) or newer token/,
        ],
        ['an empty token', '', /token must be a bare V4 \(cashuB\) or newer token/],
        [
          'an oversize token',
          'cashuB' + 'A'.repeat(MAX_PAYLOAD_LENGTH),
          /token exceeds 1048576 characters/,
        ],
      ])('rejects %s before decoding', (_name, token, expected) => {
        expect(() => readPaymentPayload(JSON.stringify({ token }))).toThrow(expected);
      });

      test.each([
        [
          'an unknown token version',
          'cashuZ' + SPEC_TOKEN.slice(6),
          /Token version is not supported/,
        ],
        ['a truncated token', SPEC_TOKEN.slice(0, 40), /invalid payment payload/],
        ['a token without proofs', getEncodedToken({ mint: MINT, proofs: [] }), /missing proofs/],
      ])('rejects %s on decoding', (_name, token, expected) => {
        const body = JSON.stringify({ token });
        expect(() => PaymentRequest.getPayloadMetadata(body)).toThrow(expected);
        expect(() => decodePaymentPayload(body, (t) => getDecodedToken(t, []))).toThrow(expected);
      });

      test('getPayloadMetadata reads amounts without keysets', () => {
        const meta = PaymentRequest.getPayloadMetadata(
          JSON.stringify({ id: 'a1b2c3d4', token: SPEC_TOKEN }),
        );
        expect(meta).toEqual({
          id: 'a1b2c3d4',
          mint: 'https://mint.test',
          unit: 'sat',
          amount: Amount.from(8),
          proofAmounts: [Amount.from(8)],
        });
        expect(meta).not.toHaveProperty('proofs');
      });

      test('wraps decoder failures in CTSError, keeping the cause', () => {
        const body = JSON.stringify({ token: SPEC_TOKEN });
        let caught: unknown;
        try {
          decodePaymentPayload(body, (t) => getDecodedToken(t, []));
        } catch (e) {
          caught = e;
        }
        expect(caught).toBeInstanceOf(CTSError);
        expect((caught as CTSError).message).toMatch(
          /^invalid payment payload: Short keyset ID 022546ab0a2dee9f cannot be resolved/,
        );
        expect((caught as CTSError).cause).toBeInstanceOf(CTSError);
        expect(() =>
          decodePaymentPayload(body, () => {
            throw 'nope'; // eslint-disable-line @typescript-eslint/only-throw-error
          }),
        ).toThrow('invalid payment payload: nope');
      });
    });
  });
});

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

describe('NUT-18 keyset version (kv)', () => {
  // The NUT-18 and NUT-26 vectors: i=7f4a2b39, u=sat, m=[https://mint.example.com], kv=2.
  const creqA = 'creqApGFpaDdmNGEyYjM5YXVjc2F0YW2BeBhodHRwczovL21pbnQuZXhhbXBsZS5jb21ia3YC';
  const creqB =
    'CREQB1QYQQSDMXX3SNYC3N8YPSQQGQQ5QPS6R5W3C8XW309AKKJMN59EJHSCTDWPKX2TNRDAKSCQQPQG880DYM';

  test('reads and writes the spec vectors in both encodings', () => {
    const pr = PaymentRequest.builder()
      .id('7f4a2b39')
      .unit('sat')
      .addMint('https://mint.example.com')
      .keysetVersionByte(2)
      .build();
    expect(pr.keysetVersionByte).toBe(2);
    expect(pr.toEncodedCreqA()).toBe(creqA);
    expect(pr.toEncodedCreqB()).toBe(creqB);
    for (const encoded of [creqA, creqB]) {
      const decoded = decodePaymentRequest(encoded);
      expect(decoded.keysetVersionByte).toBe(2);
      expect(decoded.maxKeysetVersionByte).toBe(2);
    }
  });

  test('the builder writes kv only when it is set', () => {
    const builder = () => PaymentRequest.builder().unit('sat');
    expect(builder().build().toRawRequest()).not.toHaveProperty('kv');
    expect(builder().keysetVersionByte(2).build().toRawRequest().kv).toBe(2);
    expect(builder().keysetVersionByte(1).build().toRawRequest().kv).toBe(1);
    const nutroot = { receiverKey: '02' + 'ab'.repeat(32) };
    expect(builder().nutroot(nutroot).build().toRawRequest()).not.toHaveProperty('kv');
    expect(builder().nutroot(nutroot).keysetVersionByte(3).build().toRawRequest().kv).toBe(3);
    for (const bad of [256, null, undefined]) {
      expect(() => builder().keysetVersionByte(bad as number)).toThrow(
        'kv must be an integer from 0 to 255',
      );
    }
  });

  test('a request without kv accepts pre-v3 proofs only, and null reads as absent', () => {
    expect(new PaymentRequest({}).maxKeysetVersionByte).toBe(1);
    const decoded = PaymentRequest.fromRawRequest({ u: 'sat', kv: null } as never);
    expect(decoded.keysetVersionByte).toBeUndefined();
    expect(decoded.toRawRequest()).not.toHaveProperty('kv');
  });

  test.each([256, -1, 1.5, '2', true])('rejects a malformed kv: %s', (kv) => {
    expect(() => PaymentRequest.fromRawRequest({ kv } as never)).toThrow(
      'invalid payment request: kv must be an integer from 0 to 255',
    );
  });

  test('creqB rejects a repeated or wrong-length keyset_version', () => {
    const tlv = (bytes: number[]) => encodeBech32m('creqb', Uint8Array.from(bytes));
    expect(() => decodePaymentRequest(tlv([0x0c, 0, 1, 2, 0x0c, 0, 1, 2]))).toThrow(
      'invalid pr: multiple keyset_version fields',
    );
    expect(() => decodePaymentRequest(tlv([0x0c, 0, 2, 0, 2]))).toThrow('Invalid u8');
    expect(decodePaymentRequest(tlv([0x0c, 0, 1, 0])).maxKeysetVersionByte).toBe(0);
  });
});
