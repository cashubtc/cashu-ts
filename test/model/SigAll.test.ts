import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { test, describe, expect } from 'vitest';

import {
  SigAll,
  type SigAllSigningPackage,
  MeltQuoteState,
  Amount,
  computeMessageDigest,
  createP2PKsecret,
  CTSError,
  getPubKeyFromPrivKey,
  schnorrVerifyDigest,
  type OutputDataLike,
  type Proof,
  type P2PKWitness,
  type SerializedBlindedMessage,
  type MeltPreview,
  type SwapPreview,
} from '../../src';
import { encodeUint8ToBase64Url } from '../../src/utils/base64';
import { MAX_PAYLOAD_LENGTH } from '../../src/utils/limits';

const dummyPrivkey = '1'.repeat(64);
const otherPrivkey = '2'.repeat(64);

function pubkeyOf(privkey: string): string {
  return bytesToHex(getPubKeyFromPrivKey(hexToBytes(privkey)));
}

const dummyPubkey = pubkeyOf(dummyPrivkey);
const otherPubkey = pubkeyOf(otherPrivkey);
// Any valid compressed points will do for C and B_; derive them so they decompress.
const dummyC = pubkeyOf('3'.repeat(64));
const dummyB = pubkeyOf('4'.repeat(64));

const sigAllSecret = createP2PKsecret(dummyPubkey, [['sigflag', 'SIG_ALL']]);

// A v3 keyset carries BLS12-381 G1 outputs: 96 hex chars, not 66.
const v3KeysetId = '02' + '00'.repeat(32);
const v3B =
  '8e88c5f6a93f653784a66b033a00e52128499e18b095c2a56f080d1c2a937ffc9ef4600804a48d087bbd1f662f6b068f';

function makeMeltPackage(quote: string): SigAllSigningPackage {
  return {
    version: 'sigallA',
    type: 'melt',
    quote,
    inputs: [{ secret: sigAllSecret, C: dummyC }],
    outputs: [dummyBlindedMessage],
  };
}

const dummyProof: Proof = {
  id: 'testid',
  amount: Amount.from(32),
  secret: sigAllSecret,
  C: dummyC,
};

const dummyBlindedMessage: SerializedBlindedMessage = {
  amount: Amount.from(32),
  id: 'bm1',
  B_: dummyB,
};

const dummyOutput: OutputDataLike = {
  blindedMessage: dummyBlindedMessage,
  blindingFactor: 0n,
  secret: new Uint8Array(),
  toProof: () => dummyProof,
};

function makeSwapPreview() {
  return {
    inputs: [dummyProof],
    keepOutputs: [dummyOutput],
    sendOutputs: [dummyOutput],
    amount: Amount.from(32),
    fees: Amount.from(0),
    sendTotal: Amount.from(0),
    keysetId: 'dummy-keyset-id',
  } as SwapPreview;
}

function makeMeltPreview() {
  return {
    inputs: [dummyProof],
    outputData: [dummyOutput],
    quote: {
      quote: '019218a3-7c4e-7f2b-9a1d-3e5f6a7b8c9d',
      amount: Amount.from(32),
      unit: 'sat',
      state: MeltQuoteState.PENDING,
      expiry: Date.now() + 10000,
    },
    method: 'melt',
    keysetId: 'dummy-keyset-id',
  } as MeltPreview<{ quote: string }>;
}

// Helper: encode an arbitrary object as a sigallA-prefixed string,
// bypassing serializePackage so we can craft invalid payloads.
function encodeRaw(obj: unknown): string {
  const json = JSON.stringify(obj);
  const b64 = btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `sigallA${b64}`;
}

function decodeRawJson(input: string): string {
  const base64url = input.slice('sigallA'.length);
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  return atob(padded);
}

describe('SigAll — computeDigests', () => {
  test('produces hex strings of correct length', () => {
    const digests = SigAll.computeDigests(
      [dummyProof],
      [dummyBlindedMessage],
      '019218a3-7c4e-7f2b-9a1d-3e5f6a7b8c9d',
    );
    expect(typeof digests.v0).toBe('string');
    expect(digests.v0.length).toBe(64);
  });

  test('quoteId changes the digests', () => {
    const without = SigAll.computeDigests([dummyProof], [dummyBlindedMessage]);
    const with_ = SigAll.computeDigests([dummyProof], [dummyBlindedMessage], 'somequote');
    expect(without.v0).not.toBe(with_.v0);
  });
});

describe('SigAll — input C case', () => {
  test('a co-signer signs the lowercase C a wallet sends, whatever case the package carries', () => {
    const upper = { secret: sigAllSecret, C: dummyC.toUpperCase() };
    const lower = { secret: sigAllSecret, C: dummyC };
    expect(SigAll.computeDigests([upper], [dummyBlindedMessage]).v0).toBe(
      SigAll.computeDigests([lower], [dummyBlindedMessage]).v0,
    );
  });
});

describe('SigAll — extractSwapPackage', () => {
  test('produces valid package shape', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    expect(pkg.version).toBe('sigallA');
    expect(pkg.type).toBe('swap');
    expect(pkg.quote).toBeUndefined();
    expect(pkg.inputs.length).toBe(1);
    expect(pkg.outputs.length).toBe(2); // keepOutputs + sendOutputs
  });

  test('merges keepOutputs and sendOutputs in order', () => {
    const preview = makeSwapPreview();
    const pkg = SigAll.extractSwapPackage(preview);
    // 1 keepOutput + 1 sendOutput = 2 outputs
    expect(pkg.outputs.length).toBe(2);
  });

  test('works with empty keepOutputs', () => {
    const preview = { ...makeSwapPreview(), keepOutputs: [] };
    const pkg = SigAll.extractSwapPackage(preview);
    expect(pkg.outputs.length).toBe(1);
  });

  test('works with empty sendOutputs', () => {
    const preview = { ...makeSwapPreview(), sendOutputs: [] };
    const pkg = SigAll.extractSwapPackage(preview);
    expect(pkg.outputs.length).toBe(1);
  });
});

describe('SigAll — extractMeltPackage', () => {
  test('produces valid package shape', () => {
    const pkg = SigAll.extractMeltPackage(makeMeltPreview());
    expect(pkg.version).toBe('sigallA');
    expect(pkg.type).toBe('melt');
    expect(pkg.quote).toBe('019218a3-7c4e-7f2b-9a1d-3e5f6a7b8c9d');
    expect(pkg.inputs.length).toBe(1);
    expect(pkg.outputs.length).toBe(1);
  });

  test('includes quote id', () => {
    const pkg = SigAll.extractMeltPackage(makeMeltPreview());
    expect(pkg.quote).toBe('019218a3-7c4e-7f2b-9a1d-3e5f6a7b8c9d');
  });
});

describe('SigAll — serializePackage / deserializePackage', () => {
  test('round-trip preserves all fields', () => {
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: 'testsecret', C: '02' + '1'.repeat(64) }],
      outputs: [dummyBlindedMessage],
      witness: { signatures: ['ab'.repeat(64)] },
    };
    const encoded = SigAll.serializePackage(pkg);
    // console.log('[serialize output]', encoded);

    const parsed = SigAll.deserializePackage(encoded);
    // console.log('[deserialize output]', JSON.stringify(parsed, null, 2));

    expect(encoded.startsWith('sigallA')).toBe(true);
    expect(parsed.version).toBe(pkg.version);
    expect(parsed.type).toBe(pkg.type);
    expect(parsed.inputs.length).toBe(1);
    expect(parsed.outputs.length).toBe(1);
    expect(parsed.witness?.signatures[0]).toBe('ab'.repeat(64));
  });

  test('round-trip preserves melt quote', () => {
    const pkg = SigAll.extractMeltPackage(makeMeltPreview());
    const parsed = SigAll.deserializePackage(SigAll.serializePackage(pkg));
    expect(parsed.quote).toBe('019218a3-7c4e-7f2b-9a1d-3e5f6a7b8c9d');
    expect(parsed.type).toBe('melt');
  });

  test('round-trip preserves large (unsafe integer) output amounts', () => {
    const largeAmount = Amount.from(9007199254740993n); // > MAX_SAFE_INTEGER
    const largeBm: SerializedBlindedMessage = { amount: largeAmount, id: 'bm-large', B_: 'dummyB' };
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: 'testsecret', C: '02' + '1'.repeat(64) }],
      outputs: [largeBm],
    };
    const parsed = SigAll.deserializePackage(SigAll.serializePackage(pkg));
    expect(parsed.outputs[0].amount.equals(largeAmount)).toBeTruthy();
  });

  test('deserializePackage accepts numeric output amounts', () => {
    const parsed = SigAll.deserializePackage(
      encodeRaw({
        version: 'sigallA',
        type: 'swap',
        inputs: [{ secret: 'testsecret', C: '02' + '1'.repeat(64) }],
        outputs: [{ amount: 32, id: 'bm1', B_: 'dummyB' }],
      }),
    );

    expect(parsed.outputs[0].amount.equals(32)).toBeTruthy();
  });

  test('serializePackage emits unquoted integer amounts', () => {
    const largeAmount = Amount.from(9007199254740993n);
    const largeBm: SerializedBlindedMessage = { amount: largeAmount, id: 'bm-large', B_: 'dummyB' };
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: 'testsecret', C: '02' + '1'.repeat(64) }],
      outputs: [largeBm],
    };

    const json = decodeRawJson(SigAll.serializePackage(pkg));
    expect(json).toContain('"amount":9007199254740993');
    expect(json).not.toContain('"amount":"9007199254740993"');
  });

  test('serialization is deterministic', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    expect(SigAll.serializePackage(pkg)).toBe(SigAll.serializePackage(pkg));
  });

  test('throws if prefix is missing', () => {
    expect(() => SigAll.deserializePackage('notasigallstring')).toThrow(
      'must start with "sigallA"',
    );
  });

  test('rejects an oversized package before decoding it', () => {
    const oversized = encodeRaw({
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: 'x'.repeat(MAX_PAYLOAD_LENGTH), C: dummyC }],
      outputs: [],
    });
    expect(oversized.length).toBeGreaterThan(MAX_PAYLOAD_LENGTH);
    expect(() => SigAll.deserializePackage(oversized)).toThrow(/exceeds/);
  });

  test('throws on invalid base64', () => {
    expect(() => SigAll.deserializePackage('sigallA!!!invalid!!!')).toThrow(
      'Failed to parse signing package',
    );
  });

  test('throws on non-object JSON', () => {
    const encoded = 'sigallA' + btoa('"just a string"').replace(/=+$/, '');
    expect(() => SigAll.deserializePackage(encoded)).toThrow('must be a JSON object');
  });

  test('throws on invalid JSON', () => {
    const encoded = 'sigallA' + btoa('{not valid json}').replace(/=+$/, '');
    expect(() => SigAll.deserializePackage(encoded)).toThrow('Failed to parse signing package');
  });

  test('tolerates a leading BOM in the JSON document', () => {
    // An editor-saved package can pick up a BOM; it is envelope framing, not JSON content.
    const json = JSON.stringify({
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: 'testsecret', C: '02' + '1'.repeat(64) }],
      outputs: [{ amount: 32, id: 'bm1', B_: 'dummyB' }],
    });
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(json)]);
    const encoded = 'sigallA' + encodeUint8ToBase64Url(bytes);

    const parsed = SigAll.deserializePackage(encoded);
    expect(parsed.type).toBe('swap');
  });

  test('rejects a package whose secret bytes are not valid UTF-8, rather than replacing them', () => {
    // The malformed byte sits inside an otherwise well-formed string field: a lenient decoder
    // would replace it with U+FFFD and parse this as valid JSON with a different secret.
    const prefix = new TextEncoder().encode(
      '{"version":"sigallA","type":"swap","inputs":[{"secret":"',
    );
    const suffix = new TextEncoder().encode(
      `","C":"02${'1'.repeat(64)}"}],"outputs":[{"amount":32,"id":"bm1","B_":"dummyB"}]}`,
    );
    const bytes = new Uint8Array([...prefix, 0xff, ...suffix]);
    const encoded = 'sigallA' + encodeUint8ToBase64Url(bytes);

    expect(() => SigAll.deserializePackage(encoded)).toThrow('Failed to parse signing package');
  });

  test('rejects a duplicate JSON key rather than taking the last value', () => {
    const encoded =
      'sigallA' + btoa('{"version":"sigallA","type":"swap","type":"melt"}').replace(/=+$/, '');
    expect(() => SigAll.deserializePackage(encoded)).toThrow('Failed to parse signing package');
  });

  test('throws on invalid version', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'bad-version',
          type: 'swap',
          inputs: [],
          outputs: [],
        }),
      ),
    ).toThrow('Invalid signing package version');
  });

  test('throws on invalid type', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'unknown',
          inputs: [],
          outputs: [],
        }),
      ),
    ).toThrow('Invalid signing package type');
  });

  test('throws if inputs is not an array', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: 'notanarray',
          outputs: [],
        }),
      ),
    ).toThrow('inputs must be an array');
  });

  test('throws on invalid input shape — missing secret', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [{ C: 'abc' }],
          outputs: [],
        }),
      ),
    ).toThrow('secret must be string');
  });

  test('throws on invalid input shape — missing C', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [{ secret: 'x' }],
          outputs: [],
        }),
      ),
    ).toThrow('C must be string');
  });

  test('throws if outputs is not an array', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: 'notanarray',
        }),
      ),
    ).toThrow('outputs must be an array');
  });

  test('throws on invalid output entry', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: [null],
        }),
      ),
    ).toThrow('Invalid output at index 0');
  });

  test('throws on invalid output shape — missing amount', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: [{ B_: 'x', id: 'id1' }],
        }),
      ),
    ).toThrow('amount must be a number or bigint');
  });

  test('throws on invalid output shape — missing B_', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: [{ amount: 1, id: 'id1' }],
        }),
      ),
    ).toThrow('B_ invalid');
  });

  test('throws on invalid output shape — missing id', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: [{ amount: 1, B_: 'x' }],
        }),
      ),
    ).toThrow('id invalid');
  });
});

describe('SigAll — signPackage', () => {
  test('appends signatures to empty witness', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    const signed = SigAll.signPackage(pkg, dummyPrivkey);
    expect(signed.witness?.signatures.length).toBeGreaterThan(0);
  });

  test('accumulates signatures across multiple signers (multi-party)', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    const s1 = SigAll.signPackage(pkg, dummyPrivkey);
    const s2 = SigAll.signPackage(s1, dummyPrivkey);
    expect(s2.witness!.signatures.length).toBeGreaterThan(s1.witness!.signatures.length);
  });

  test('preserves existing witness signatures', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    const existing = 'ab'.repeat(64);
    const withWitness = { ...pkg, witness: { signatures: [existing, 'not-a-signature'] } };
    const signed = SigAll.signPackage(withWitness, dummyPrivkey);
    expect(signed.witness!.signatures).toContain(existing);
    expect(signed.witness!.signatures).not.toContain('not-a-signature');
  });

  test('a package built in memory serializes only its signature-shaped entries', () => {
    const signed = SigAll.signPackage(SigAll.extractSwapPackage(makeSwapPreview()), dummyPrivkey);
    const [ours] = signed.witness!.signatures;
    const padded = { ...signed, witness: { signatures: ['junk', ours] } };
    const parsed = SigAll.deserializePackage(SigAll.serializePackage(padded));
    expect(parsed.witness?.signatures).toEqual([ours]);
  });

  test('a package whose signatures are not an array is refused', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    const broken = { ...pkg, witness: { signatures: 'junk' } } as unknown as typeof pkg;
    for (const use of [
      () => SigAll.signPackage(broken, dummyPrivkey),
      () => SigAll.mergeSwapPackage(broken, makeSwapPreview()),
      () => SigAll.serializePackage(broken),
    ]) {
      expect(use).toThrow('witness.signatures must be an array');
    }
  });

  test('a package built in memory merges only its signature-shaped entries', () => {
    const preview = makeSwapPreview();
    const signed = SigAll.signPackage(SigAll.extractSwapPackage(preview), dummyPrivkey);
    const [ours] = signed.witness!.signatures;
    const padded = { ...signed, witness: { signatures: ['junk', ours] } };
    const merged = SigAll.mergeSwapPackage(padded, preview);
    expect((merged.inputs[0].witness as P2PKWitness).signatures).toEqual([ours]);
    const onlyJunk = { ...signed, witness: { signatures: ['junk'] } };
    expect(() => SigAll.mergeSwapPackage(onlyJunk, preview)).toThrow('No signatures to merge');
  });

  test('does not mutate original package', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    SigAll.signPackage(pkg, dummyPrivkey);
    expect(pkg.witness).toBeUndefined();
  });

  test('rejects a package with no inputs', () => {
    const pkg: SigAllSigningPackage = { version: 'sigallA', type: 'swap', inputs: [], outputs: [] };
    expect(() => SigAll.signPackage(pkg, dummyPrivkey)).toThrow(CTSError);
  });

  test('rejects an input whose secret is not a NUT-10 P2PK secret', () => {
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: 'plain-text-secret', C: '' }],
      outputs: [],
    };
    const received = SigAll.deserializePackage(SigAll.serializePackage(pkg));
    expect(() => SigAll.signPackage(received, dummyPrivkey)).toThrow(CTSError);
  });

  test('rejects inputs locked with SIG_INPUTS', () => {
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: createP2PKsecret(dummyPubkey), C: dummyC }],
      outputs: [dummyBlindedMessage],
    };
    expect(() => SigAll.signPackage(pkg, dummyPrivkey)).toThrow(/SIG_ALL/);
  });

  test('rejects an input C that is not a compressed secp256k1 point', () => {
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: sigAllSecret, C: '02' + 'c'.repeat(64) }],
      outputs: [dummyBlindedMessage],
    };
    expect(() => SigAll.signPackage(pkg, dummyPrivkey)).toThrow(/Input 0: C/);
  });

  test('rejects an output B_ whose length matches no keyset curve', () => {
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: sigAllSecret, C: dummyC }],
      outputs: [{ amount: Amount.from(1), id: 'bm1', B_: dummyB + '32' }],
    };
    const received = SigAll.deserializePackage(SigAll.serializePackage(pkg));
    expect(() => SigAll.signPackage(received, dummyPrivkey)).toThrow(/Output 0: B_/);
  });

  test('signs outputs on a v3 keyset', () => {
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: sigAllSecret, C: dummyC }],
      outputs: [{ amount: Amount.from(1), id: v3KeysetId, B_: v3B }],
    };
    const signed = SigAll.signPackage(pkg, dummyPrivkey);
    const digest = SigAll.computeDigests(pkg.inputs, pkg.outputs).v0;
    expect(schnorrVerifyDigest(signed.witness!.signatures[0], digest, dummyPubkey)).toBe(true);
  });

  test('rejects a v3-length output B_ that is not on the curve', () => {
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: sigAllSecret, C: dummyC }],
      outputs: [{ amount: Amount.from(1), id: v3KeysetId, B_: '8' + 'f'.repeat(95) }],
    };
    expect(() => SigAll.signPackage(pkg, dummyPrivkey)).toThrow(/Output 0: B_/);
  });

  test('signs a melt package with a UUID quote id', () => {
    const pkg = makeMeltPackage('019218a3-7c4e-7f2b-9a1d-3e5f6a7b8c9d');
    expect(SigAll.signPackage(pkg, dummyPrivkey).witness!.signatures.length).toBe(1);
  });

  test('rejects a melt quote id that is not a UUID', () => {
    // The v0 transcript appends the quote unframed, so only the hyphenated UUID shape is signed.
    for (const quote of ['12' + dummyB, '5' + v3B, '1234' + 'ab'.repeat(62), 'melt-quote-x']) {
      expect(() => SigAll.signPackage(makeMeltPackage(quote), dummyPrivkey)).toThrow(/UUID/);
    }
  });

  test('rejects a private key that is not 64 hex characters', () => {
    const pkg = makeMeltPackage('019218a3-7c4e-7f2b-9a1d-3e5f6a7b8c9d');
    expect(() => SigAll.signPackage(pkg, 'abc')).toThrow(CTSError);
    expect(() => SigAll.signPackage(pkg, 'zz'.repeat(32))).toThrow(/64 hex/);
  });

  test('refuses to add a signature to a witness already at the limit', () => {
    const pkg = {
      ...makeMeltPackage('019218a3-7c4e-7f2b-9a1d-3e5f6a7b8c9d'),
      witness: { signatures: Array.from({ length: 64 }, () => 'ab'.repeat(64)) },
    };
    expect(() => SigAll.signPackage(pkg, dummyPrivkey)).toThrow(/signature limit/);
  });

  test('rejects a key the lock does not name', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    expect(() => SigAll.signPackage(pkg, otherPrivkey)).toThrow(/Signature not required/);
  });

  test('accepts a refund key once the locktime has passed', () => {
    const refundSecret = createP2PKsecret(dummyPubkey, [
      ['sigflag', 'SIG_ALL'],
      ['locktime', '1'],
      ['refund', otherPubkey],
    ]);
    const pkg: SigAllSigningPackage = {
      version: 'sigallA',
      type: 'swap',
      inputs: [{ secret: refundSecret, C: dummyC }],
      outputs: [dummyBlindedMessage],
    };
    const signed = SigAll.signPackage(pkg, otherPrivkey);
    const digest = SigAll.computeDigests(pkg.inputs, pkg.outputs).v0;
    expect(schnorrVerifyDigest(signed.witness!.signatures[0], digest, otherPubkey)).toBe(true);
  });
});

describe('SigAll — signDigest', () => {
  test('produces a hex string signature', () => {
    const digests = SigAll.computeDigests([dummyProof], [dummyBlindedMessage]);
    const sig = SigAll.signDigest(digests.v0, dummyPrivkey);
    expect(typeof sig).toBe('string');
    expect(sig.length).toBeGreaterThan(0);
  });
});

describe('SigAll — mergeSwapPackage', () => {
  test('injects signatures into first proof witness', () => {
    const preview = makeSwapPreview();
    const pkg = SigAll.extractSwapPackage(preview);
    const signed = SigAll.signPackage(pkg, dummyPrivkey);
    const merged = SigAll.mergeSwapPackage(signed, preview);
    expect(merged.inputs[0].witness).toBeDefined();
    expect((merged.inputs[0].witness as P2PKWitness).signatures!.length).toBeGreaterThan(0);
  });

  test('only modifies first proof', () => {
    const secondProof: Proof = { ...dummyProof, id: 'second' };
    const preview = { ...makeSwapPreview(), inputs: [dummyProof, secondProof] };
    const pkg = SigAll.extractSwapPackage(preview);
    const signed = SigAll.signPackage(pkg, dummyPrivkey);
    const merged = SigAll.mergeSwapPackage(signed, preview);
    expect(merged.inputs[1].witness).toBeUndefined();
  });

  test('appends to existing proof witness signatures', () => {
    const existing = 'ab'.repeat(64);
    const existingWitness: P2PKWitness = { signatures: [existing, 'not-a-signature'] };
    const proofWithWitness: Proof = { ...dummyProof, witness: existingWitness };
    const preview = { ...makeSwapPreview(), inputs: [proofWithWitness] };
    const pkg = SigAll.extractSwapPackage(preview);
    const signed = SigAll.signPackage(pkg, dummyPrivkey);
    const merged = SigAll.mergeSwapPackage(signed, preview);
    const sigs = (merged.inputs[0].witness as P2PKWitness).signatures;
    expect(sigs).toContain(existing);
    expect(sigs).not.toContain('not-a-signature');
    expect(sigs!.length).toBeGreaterThan(1);
  });

  test('handles string-encoded existing witness', () => {
    const existing = 'cd'.repeat(64);
    const witnessStr = JSON.stringify({ signatures: [existing] });
    const proofWithStringWitness: Proof = { ...dummyProof, witness: witnessStr };
    const preview = { ...makeSwapPreview(), inputs: [proofWithStringWitness] };
    const pkg = SigAll.extractSwapPackage(preview);
    const signed = SigAll.signPackage(pkg, dummyPrivkey);
    const merged = SigAll.mergeSwapPackage(signed, preview);
    const sigs = (merged.inputs[0].witness as P2PKWitness).signatures;
    expect(sigs).toContain(existing);
  });

  test('handles malformed string witness gracefully', () => {
    const proofWithBadWitness: Proof = { ...dummyProof, witness: 'not-valid-json' };
    const preview = { ...makeSwapPreview(), inputs: [proofWithBadWitness] };
    const pkg = SigAll.extractSwapPackage(preview);
    const signed = SigAll.signPackage(pkg, dummyPrivkey);
    expect(() => SigAll.mergeSwapPackage(signed, preview)).not.toThrow();
  });

  test('throws if no signatures in package', () => {
    const preview = makeSwapPreview();
    const pkg = SigAll.extractSwapPackage(preview);
    expect(() => SigAll.mergeSwapPackage(pkg, preview)).toThrow('No signatures to merge');
  });

  test('refuses a merge that would take the witness past the signature limit', () => {
    const sigs = (n: number) => Array.from({ length: n }, () => 'ab'.repeat(64));
    const preview = makeSwapPreview();
    const atLimit = { ...SigAll.extractSwapPackage(preview), witness: { signatures: sigs(64) } };
    expect(SigAll.mergeSwapPackage(atLimit, preview).inputs[0].witness).toBeDefined();

    const held = { ...preview, inputs: [{ ...dummyProof, witness: { signatures: sigs(1) } }] };
    expect(() => SigAll.mergeSwapPackage(atLimit, held)).toThrow(/signature limit/);
  });
});

describe('SigAll — mergeMeltPackage', () => {
  test('injects signatures into first proof witness', () => {
    const preview = makeMeltPreview();
    const pkg = SigAll.extractMeltPackage(preview);
    const signed = SigAll.signPackage(pkg, dummyPrivkey);
    const merged = SigAll.mergeMeltPackage(signed, preview);
    expect(merged.inputs[0].witness).toBeDefined();
    expect((merged.inputs[0].witness as P2PKWitness).signatures!.length).toBeGreaterThan(0);
  });

  test('throws if no signatures in package', () => {
    const preview = makeMeltPreview();
    const pkg = SigAll.extractMeltPackage(preview);
    expect(() => SigAll.mergeMeltPackage(pkg, preview)).toThrow('No signatures to merge');
  });
});

describe('SigAll — full transport roundtrip', () => {
  test('swap: extract → serialize → deserialize → sign → merge', () => {
    const preview = makeSwapPreview();
    const pkg = SigAll.extractSwapPackage(preview);
    const encoded = SigAll.serializePackage(pkg);
    const decoded = SigAll.deserializePackage(encoded);
    const signed = SigAll.signPackage(decoded, dummyPrivkey);
    const merged = SigAll.mergeSwapPackage(signed, preview);
    expect((merged.inputs[0].witness as P2PKWitness).signatures!.length).toBeGreaterThan(0);
  });

  test('melt: extract → serialize → deserialize → sign → merge', () => {
    const preview = makeMeltPreview();
    const pkg = SigAll.extractMeltPackage(preview);
    const encoded = SigAll.serializePackage(pkg);
    const decoded = SigAll.deserializePackage(encoded);
    const signed = SigAll.signPackage(decoded, dummyPrivkey);
    const merged = SigAll.mergeMeltPackage(signed, preview);
    expect((merged.inputs[0].witness as P2PKWitness).signatures!.length).toBeGreaterThan(0);
  });
});

describe('SigAll — serializePackage omits falsy optional fields', () => {
  test('empty/falsy quote and witness are not emitted', () => {
    // serializePackage only adds a key when its value is truthy; falsy optionals
    // (eg an empty quote) must stay out of the transport JSON.
    const pkg = {
      version: 'sigallA',
      type: 'swap',
      quote: '',
      inputs: [{ secret: 'testsecret', C: '02' + '1'.repeat(64) }],
      outputs: [dummyBlindedMessage],
      witness: null,
    } as unknown as SigAllSigningPackage;

    const json = decodeRawJson(SigAll.serializePackage(pkg));
    expect(json).not.toContain('"quote"');
    expect(json).not.toContain('"witness"');
  });
});

describe('SigAll — deserializePackage error causes', () => {
  test('JSON parse failure attaches the underlying error as cause', () => {
    const encoded = 'sigallA' + btoa('{not valid json}').replace(/=+$/, '');
    let err: unknown;
    try {
      SigAll.deserializePackage(encoded);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CTSError);
    expect((err as { cause?: unknown }).cause).toBeInstanceOf(Error);
  });
});

describe('SigAll — deserializePackage input/output shape guards', () => {
  test('rejects a null input entry', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [null],
          outputs: [],
        }),
      ),
    ).toThrow('Invalid input at index 0');
  });

  test('rejects a non-object (primitive) input entry', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [5],
          outputs: [],
        }),
      ),
    ).toThrow('Invalid input at index 0');
  });

  test('rejects a non-object (primitive) output entry', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: [5],
        }),
      ),
    ).toThrow('Invalid output at index 0');
  });

  test('rejects a non-string B_ on an output', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: [{ amount: 1, B_: 123, id: 'id1' }],
        }),
      ),
    ).toThrow('B_ invalid');
  });

  test('rejects a non-string id on an output', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: [{ amount: 1, B_: 'x', id: 123 }],
        }),
      ),
    ).toThrow('id invalid');
  });

  test('rejects a non-string witness.signatures entry', () => {
    expect(() =>
      SigAll.deserializePackage(
        encodeRaw({
          version: 'sigallA',
          type: 'swap',
          inputs: [],
          outputs: [],
          witness: { signatures: [123] },
        }),
      ),
    ).toThrow('witness.signatures must be 64-byte hex signatures');
  });

  test('rejects a witness.signatures entry that is not a signature', () => {
    for (const entry of ['junk', 'ab'.repeat(63), ` ${'ab'.repeat(64)}`]) {
      expect(() =>
        SigAll.deserializePackage(
          encodeRaw({
            version: 'sigallA',
            type: 'swap',
            inputs: [],
            outputs: [],
            witness: { signatures: [entry] },
          }),
        ),
      ).toThrow('witness.signatures must be 64-byte hex signatures');
    }
  });
});

describe('SigAll — extractSwapPackage output-list fallbacks', () => {
  test('treats missing keepOutputs as no keep outputs', () => {
    const preview = { ...makeSwapPreview(), keepOutputs: undefined } as unknown as SwapPreview;
    const pkg = SigAll.extractSwapPackage(preview);
    expect(pkg.outputs.length).toBe(1); // sendOutputs only
  });

  test('treats missing sendOutputs as no send outputs', () => {
    const preview = { ...makeSwapPreview(), sendOutputs: undefined } as unknown as SwapPreview;
    const pkg = SigAll.extractSwapPackage(preview);
    expect(pkg.outputs.length).toBe(1); // keepOutputs only
  });
});

describe('SigAll — mergeSignatures edge cases', () => {
  test('returns proofs unchanged when there are no inputs', () => {
    const signed = SigAll.signPackage(SigAll.extractSwapPackage(makeSwapPreview()), dummyPrivkey);
    const preview = { ...makeSwapPreview(), inputs: [] };
    let merged: SwapPreview | undefined;
    expect(() => {
      merged = SigAll.mergeSwapPackage(signed, preview);
    }).not.toThrow();
    expect(merged!.inputs.length).toBe(0);
  });

  test('does not inject spurious signatures when the first proof has no witness', () => {
    const preview = makeSwapPreview();
    const signed = SigAll.signPackage(SigAll.extractSwapPackage(preview), dummyPrivkey);
    const merged = SigAll.mergeSwapPackage(signed, preview);
    const sigs = (merged.inputs[0].witness as P2PKWitness).signatures!;
    // Exactly the package signatures, nothing prepended.
    expect(sigs.length).toBe(signed.witness!.signatures.length);
    expect(sigs).not.toContain('Stryker was here');
  });

  test('preserves non-signature witness fields (eg HTLC preimage) on the first proof', () => {
    const proofWithPreimage: Proof = {
      ...dummyProof,
      witness: { preimage: 'deadbeef', signatures: ['x'] },
    };
    const preview = { ...makeSwapPreview(), inputs: [proofWithPreimage] };
    const signed = SigAll.signPackage(SigAll.extractSwapPackage(preview), dummyPrivkey);
    const merged = SigAll.mergeSwapPackage(signed, preview);
    expect((merged.inputs[0].witness as { preimage?: string }).preimage).toBe('deadbeef');
  });
});

describe('SigAll — signing binds to package contents', () => {
  const signerPubkey = () => bytesToHex(getPubKeyFromPrivKey(hexToBytes(dummyPrivkey)));

  test('signPackage emits one signature, verifiable over the recomputed v0 digest', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    const signed = SigAll.signPackage(pkg, dummyPrivkey);

    expect(signed.witness?.signatures).toHaveLength(1);
    const digest = SigAll.computeDigests(pkg.inputs, pkg.outputs).v0;
    expect(schnorrVerifyDigest(signed.witness!.signatures[0], digest, signerPubkey())).toBe(true);
  });

  test('signPackage does not sign the amount-blind concat of secrets and B_ values', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    const signed = SigAll.signPackage(pkg, dummyPrivkey);

    const concat = pkg.inputs.map((i) => i.secret).join('') + pkg.outputs.map((o) => o.B_).join('');
    const concatDigest = computeMessageDigest(concat, true);
    for (const sig of signed.witness!.signatures) {
      expect(schnorrVerifyDigest(sig, concatDigest, signerPubkey())).toBe(false);
    }
  });

  test('a digests field smuggled into the package is ignored by sign and serialize', () => {
    const pkg = SigAll.extractSwapPackage(makeSwapPreview());
    const dirty = {
      ...pkg,
      digests: { current: '00'.repeat(32), legacy: '11'.repeat(32) },
    } as unknown as SigAllSigningPackage;

    const signed = SigAll.signPackage(dirty, dummyPrivkey);
    const digest = SigAll.computeDigests(pkg.inputs, pkg.outputs).v0;
    expect(signed.witness?.signatures).toHaveLength(1);
    expect(schnorrVerifyDigest(signed.witness!.signatures[0], digest, signerPubkey())).toBe(true);

    const rounded = SigAll.deserializePackage(SigAll.serializePackage(dirty));
    expect('digests' in rounded).toBe(false);
  });

  test('signPackage binds the melt quote', () => {
    const pkg = SigAll.extractMeltPackage(makeMeltPreview());
    const signed = SigAll.signPackage(pkg, dummyPrivkey);

    const withQuote = SigAll.computeDigests(pkg.inputs, pkg.outputs, pkg.quote).v0;
    const withoutQuote = SigAll.computeDigests(pkg.inputs, pkg.outputs).v0;
    expect(schnorrVerifyDigest(signed.witness!.signatures[0], withQuote, signerPubkey())).toBe(
      true,
    );
    expect(schnorrVerifyDigest(signed.witness!.signatures[0], withoutQuote, signerPubkey())).toBe(
      false,
    );
  });
});

describe('SigAll — transport format', () => {
  test('serializePackage emits the sigallA prefix and no digests', () => {
    const encoded = SigAll.serializePackage(SigAll.extractSwapPackage(makeSwapPreview()));
    expect(encoded.startsWith('sigallA')).toBe(true);
    expect(JSON.stringify(SigAll.deserializePackage(encoded))).not.toContain('digests');
  });

  test('accepts a digest-carrying package from an older build and strips the field', () => {
    const parsed = SigAll.deserializePackage(
      encodeRaw({
        version: 'sigallA',
        type: 'swap',
        inputs: [{ secret: 'testsecret', C: '02' + '1'.repeat(64) }],
        outputs: [{ amount: 32, id: 'bm1', B_: 'dummyB' }],
        digests: { current: 'a'.repeat(64), legacy: 'b'.repeat(64) },
      }),
    );

    expect('digests' in parsed).toBe(false);
    expect(parsed.inputs).toHaveLength(1);
  });

  test('rejects a melt package without a quote', () => {
    const pkg = SigAll.extractMeltPackage(makeMeltPreview());
    const encoded = SigAll.serializePackage({ ...pkg, quote: undefined });
    expect(() => SigAll.deserializePackage(encoded)).toThrow(/quote/);
  });
});

describe('SigAll — NUT-11 signing package vector', () => {
  // Pinned byte-for-byte to the SigAllSigningPackage example in the NUT-11 test vectors.
  const VECTOR =
    'sigallAeyJ2ZXJzaW9uIjoic2lnYWxsQSIsInR5cGUiOiJzd2FwIiwiaW5wdXRzIjpbeyJzZWNyZXQiOiJbXCJQMlBLXCIse1wibm9uY2VcIjpcImM3ZjI4MGViNTVjMWU4NTY0ZTAzZGIwNjk3M2U5NGJjOWI2NjZkOWUxY2E0MmFkMjc4NDA4ZmU2MjU5NTAzMDNcIixcImRhdGFcIjpcIjAzMGQ4YWNlZGZlMDcyYzlmYTQ0OWExZWZlMDgxNzE1NzQwM2ZiZWM0NjBkOGU3OWY5NTc5NjYwNTZlNWRkNzZjMVwiLFwidGFnc1wiOltbXCJzaWdmbGFnXCIsXCJTSUdfQUxMXCJdXX1dIiwiQyI6IjAyYzk3ZWUzZDFkYjQxY2YwYTNkZGI2MDE3MjRiZTg3MTFhMDMyOTUwODExYmYzMjZmODIxOWM1MGM0ODA4ZDNjZCJ9XSwib3V0cHV0cyI6W3siYW1vdW50IjoyLCJpZCI6IjAwYmZhNzMzMDJkMTJmZmQiLCJCXyI6IjAzOGVjODUzZDY1YWUxYjc5YjVjZGJjMjc3NDE1MGIyY2IyODhkNmQyNmUxMjk1OGExNmZiMzNjMzJkOWE4NmMzOSJ9XSwid2l0bmVzcyI6eyJzaWduYXR1cmVzIjpbImNlMDE3Y2EyNWIxYjk3ZGYyZjcyZTRiNDlmNjlhYzI2YTI0MGNlMTRiMzY5MGE4ZmU2MTlkNDFjY2M0MmQzYzEyODJlMDczZjg1YWNkMzZkYzUwMDExNjM4OTA2ZjM1YjU2NjE1ZjI0ZTRkMDNlOGVmZmU4MjU3ZjZhODA4NTM4Il19fQ';

  test('round-trips byte-for-byte and carries a valid SIG_ALL signature', () => {
    const pkg = SigAll.deserializePackage(VECTOR);
    expect(SigAll.serializePackage(pkg)).toBe(VECTOR);

    // The witness signature verifies over the v0 digest recomputed from the
    // package, for the lock pubkey inside the input secret.
    const digest = SigAll.computeDigests(pkg.inputs, pkg.outputs).v0;
    const lockPubkey = (JSON.parse(pkg.inputs[0].secret) as [string, { data: string }])[1].data;
    expect(schnorrVerifyDigest(pkg.witness!.signatures[0], digest, lockPubkey)).toBe(true);
  });
});

describe('SigAll — B_ case', () => {
  test('a co-signer refuses a package whose B_ is not lowercase hex', () => {
    const pkg = makeMeltPackage('a1b2c3d4-0000-4000-8000-000000000000');
    const upper = { ...pkg, outputs: [{ ...dummyBlindedMessage, B_: dummyB.toUpperCase() }] };
    expect(() => SigAll.signPackage(pkg, dummyPrivkey)).not.toThrow();
    expect(() => SigAll.signPackage(upper, dummyPrivkey)).toThrow(
      'Output B_ must be lowercase hex at index 0',
    );
  });

  test('no digest is computed over an uppercase B_', () => {
    const upper = { ...dummyBlindedMessage, B_: dummyB.toUpperCase() };
    expect(() => SigAll.computeDigests([dummyProof], [upper])).toThrow(
      'Output B_ must be lowercase hex at index 0',
    );
  });
});
