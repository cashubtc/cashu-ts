import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bech32 } from '@scure/base';
import { test, describe, expect } from 'vitest';

import { Amount, type MintKeys, type Keys, type Proof, type Token, Keyset } from '../../src';
import {
  blindMessage,
  constructUnblindedSignature,
  createDLEQProof,
  pointFromBytes,
  createBlindSignature,
  getPubKeyFromPrivKey,
  getG2PubKeyFromPrivKey,
  hashToCurveBls,
  blindMessageBls,
  createBlindSignatureBls,
  pointFromHexG2,
  unblindSignatureBls,
} from '../../src/crypto';
import { CTSError } from '../../src/model/Errors';
import * as utils from '../../src/utils';
import {
  bigIntStringify,
  findCashuPayload,
  getKeysetAmounts,
  verifyMintSignatures,
  hexToNumber,
  invoiceHasAmountInHRP,
  numberToHexPadded64,
  serializeProofs,
  deserializeProofs,
  normalizeProofAmounts,
  sortProofsById,
  normalizeMintUrl,
} from '../../src/utils';
import {
  decodeBase64UrlToUint8,
  encodeJsonToBase64Url,
  encodeUint8ToBase64Url,
} from '../../src/utils/base64';
import { decodeCBOR, encodeCBOR } from '../../src/utils/cbor';
import {
  MAX_MINT_URL_LENGTH,
  MAX_PAYLOAD_DECODE_ATTEMPTS,
  MAX_PAYLOAD_LENGTH,
} from '../../src/utils/limits';
import {
  NUT02_V1_VECTOR1_KEYS,
  NUT02_V1_VECTOR2_KEYS,
  NUT02_V2_VECTOR1_KEYS,
  NUT02_V2_VECTOR2_KEYS,
  NUT02_V2_VECTOR3_KEYS,
  NUT02_V3_VECTOR1_KEYS,
  NUT02_V3_VECTOR2_KEYS,
  PUBKEYS,
  V4_ENABLED,
} from '../consts';
import vectors from '../vectors/nutroot-v3.json';

const V3_TOKEN =
  'cashuAeyJ0b2tlbiI6W3sibWludCI6Imh0dHA6Ly9sb2NhbGhvc3Q6MzMzOCIsInByb29mcyI6W3siaWQiOiJJMnlOK2lSWWZrelQiLCJhbW91bnQiOjEsInNlY3JldCI6Ijk3emZtbWFHZjVrOE1nMGdhanBuYm1wZXJ2VHRFZUU4d3dLcmk3cldwVXM9IiwiQyI6IjAyMTk1MDgxZTYyMmY5OGJmYzE5YTA1ZWJlMjM0MWQ5NTVjMGQxMjU4OGM1OTQ4Yzg1OGQwN2FkZWMwMDdiYzFlNCJ9XX1dfQ';
const V4_TOKEN =
  'cashuBpGF0gaJhaUgArSaMTR9YJmFwgaNhYQFhc3hAOWE2ZGJiODQ3YmQyMzJiYTc2ZGIwZGYxOTcyMTZiMjlkM2I4Y2MxNDU1M2NkMjc4MjdmYzFjYzk0MmZlZGI0ZWFjWCEDhhhUP_trhpXfStS6vN6So0qWvc2X3O4NfM-Y1HISZ5JhZGlUaGFuayB5b3VhbXVodHRwOi8vbG9jYWxob3N0OjMzMzhhdWNzYXQ=';

const keys: Keys = {};
for (let i = 1; i <= 2048; i *= 2) {
  keys[i] = 'deadbeef';
}

const keys_base10: Keys = {};
for (let i = 1; i <= 10000; i *= 10) {
  keys_base10[i] = 'deadbeef';
}

const keys_base16: Keys = {};
for (let i = 1; i <= 0x10000; i *= 16) {
  keys_base16[i] = 'deadbeef';
}

describe('test split amounts ', () => {
  test('testing amount 2561', async () => {
    const chunks = utils.splitAmount(2561, keys);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([2048, 512, 1]);
  });
  test('testing amount 0', async () => {
    const chunks = utils.splitAmount(0, keys);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([]);
  });

  test('accepts AmountLike value and split entries', async () => {
    const chunks = utils.splitAmount(Amount.from(10), keys, ['1', 1n, Amount.from(2), 2, 2, 2n]);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([1, 1, 2, 2, 2, 2]);
  });
});

describe('test split custom amounts ', () => {
  const fiveToOne = [1, 1, 1, 1, 1];
  test('testing amount 5', async () => {
    const chunks = utils.splitAmount(5, keys, fiveToOne);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([1, 1, 1, 1, 1]);
  });
  const tenToOneAndTwo = [1, 1, 2, 2, 2, 2];
  test('testing amount 10', async () => {
    const chunks = utils.splitAmount(10, keys, tenToOneAndTwo);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([1, 1, 2, 2, 2, 2]);
  });
  test('testing amount 12', async () => {
    const chunks = utils.splitAmount(12, keys, tenToOneAndTwo);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([1, 1, 2, 2, 2, 2, 2]);
  });
  const fiveTwelve = [512];
  test('testing amount 518', async () => {
    const chunks = utils.splitAmount(518, keys, fiveTwelve, 'desc');
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([512, 4, 2]);
  });
  const tooMuch = [512, 512];
  test('testing amount 512 but split too much', async () => {
    expect(() => utils.splitAmount(512, keys, tooMuch)).toThrow();
  });
  const illegal = [3, 3];
  test('testing non pow2', async () => {
    expect(() => utils.splitAmount(6, keys, illegal)).toThrow();
  });
  const empty: number[] = [];
  test('testing empty', async () => {
    const chunks = utils.splitAmount(5, keys, empty, 'desc');
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([4, 1]);
  });
  const undef = undefined;
  test('testing undefined', async () => {
    const chunks = utils.splitAmount(5, keys, undef);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([4, 1]);
  });
});

describe('splitAmount output bound', () => {
  const onlyOnes: Keys = { 1: 'deadbeef' };

  test('fills a small coarse split (no spread push)', () => {
    const chunks = utils.splitAmount(100, onlyOnes);
    expect(chunks).toHaveLength(100);
    expect(chunks.every((a) => a.toNumber() === 1)).toBe(true);
  });

  test('rejects a coarse split that would exceed the output cap', () => {
    // Only a 1-denomination keyset over a large value: previously built a huge array via a spread
    // push (stack overflow / memory sink). Now bounded and rejected before allocating.
    expect(() => utils.splitAmount(200000, onlyOnes)).toThrow(/would exceed .* outputs/);
  });

  test('allows exactly the cap and rejects one past it (inclusive boundary)', () => {
    // 8_192 ones is exactly the cap: still built (proves the loop push holds at scale).
    expect(utils.splitAmount(8_192, onlyOnes)).toHaveLength(8_192);
    // One more output must be rejected, not allocated.
    expect(() => utils.splitAmount(8_193, onlyOnes)).toThrow(/would exceed .* outputs/);
  });

  test('rejects an exact custom split above the output cap', () => {
    // An exact caller-supplied split (sums to the requested value) returns before the fill
    // logic's own budget check; it needs the same cap.
    const oversizedSplit = Array.from({ length: 8_193 }, () => 1);
    expect(() => utils.splitAmount(8_193, onlyOnes, oversizedSplit)).toThrow(
      /would exceed .* outputs/,
    );
  });

  test('allows an exact custom split at exactly the cap', () => {
    const split = Array.from({ length: 8_192 }, () => 1);
    expect(utils.splitAmount(8_192, onlyOnes, split)).toHaveLength(8_192);
  });

  test('rejects a zero-total custom split above the output cap', () => {
    // Zero value and zero-total split (restore/NUT-08 blanks) returns before the fill logic's
    // own budget check too; it needs the same cap as the exact-positive-split path.
    const oversizedZeroSplit = Array.from({ length: 8_193 }, () => 0);
    expect(() => utils.splitAmount(0, onlyOnes, oversizedZeroSplit)).toThrow(
      /would exceed .* outputs/,
    );
  });

  test('allows a zero-total custom split at exactly the cap', () => {
    const zeroSplit = Array.from({ length: 8_192 }, () => 0);
    expect(utils.splitAmount(0, onlyOnes, zeroSplit)).toHaveLength(8_192);
  });
});

describe('test split different key amount', () => {
  test('testing amount 68251', async () => {
    const chunks = utils.splitAmount(68251, keys_base10, undefined, 'desc');
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([
      10000, 10000, 10000, 10000, 10000, 10000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 100,
      100, 10, 10, 10, 10, 10, 1,
    ]);
  });
  test('testing amount 1917', async () => {
    const chunks = utils.splitAmount(1917, keys_base16);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([
      256, 256, 256, 256, 256, 256, 256, 16, 16, 16, 16, 16, 16, 16, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
      1, 1, 1,
    ]);
  });
});

describe('test splitAmount zero handling', () => {
  test('value=0 and split of zeros passes through unchanged', () => {
    const chunks = utils.splitAmount(0, keys, [0, 0, 0]);
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([0, 0, 0]);
  });

  test('value=0 with nonzero split throws', () => {
    expect(() => utils.splitAmount(0, keys, [2])).toThrow(/Split is greater than total amount/);
  });

  test('positive value ignores zeros in split', () => {
    const chunks = utils.splitAmount(5, keys, [0, 1, 4, 0]);
    // zeros are ignored, result is same as [1,4]
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([1, 4]);
  });

  test('all zeros with positive value falls back to normal fill', () => {
    const chunks = utils.splitAmount(5, keys, [0, 0]);
    // should behave same as no custom split: [4,1]
    expect(chunks.map((a) => a.toNumber())).toStrictEqual([4, 1]);
  });
});

describe('test bigint stringify', () => {
  test('JSON.stringify replacer converts bigint values to strings', () => {
    const payload = {
      amount: 123n,
      nested: {
        total: 456n,
        label: 'ok',
      },
      list: [1n, 'two', 3],
    };

    const encoded = JSON.stringify(payload, bigIntStringify);

    expect(encoded).toBe(
      '{"amount":"123","nested":{"total":"456","label":"ok"},"list":["1","two",3]}',
    );
  });
});

test('exact custom split preserves order', () => {
  const chunks = utils.splitAmount(32, keys, [8, 4, 8, 2, 8, 2]);
  expect(chunks.map((a) => a.toNumber())).toStrictEqual([8, 4, 8, 2, 8, 2]);
});

describe('test decode token', () => {
  test('rejects a missing keysetIds argument with a pointer to the new signature', () => {
    const decode = utils.getDecodedToken as unknown as (t: string) => Token;
    expect(() => decode(V3_TOKEN)).toThrow(/requires keysetIds/);
  });

  test('testing v3 Token', async () => {
    const obj = {
      proofs: [
        {
          C: '02195081e622f98bfc19a05ebe2341d955c0d12588c5948c858d07adec007bc1e4',
          amount: Amount.from(1),
          id: 'I2yN+iRYfkzT',
          secret: '97zfmmaGf5k8Mg0gajpnbmpervTtEeE8wwKri7rWpUs=',
        },
      ],
      mint: 'http://localhost:3338',
      unit: 'sat',
    };
    const uriPrefixes = ['web+cashu://', 'cashu://', 'cashu:'];
    uriPrefixes.forEach((prefix) => {
      const token = prefix + V3_TOKEN;

      const result = utils.getDecodedToken(token, ['009a1f293253e41e']);
      expect(result).toStrictEqual(obj);
    });
  });
  test('testing v3 Token no prefix', async () => {
    const obj = {
      proofs: [
        {
          C: '02195081e622f98bfc19a05ebe2341d955c0d12588c5948c858d07adec007bc1e4',
          amount: Amount.from(1),
          id: 'I2yN+iRYfkzT',
          secret: '97zfmmaGf5k8Mg0gajpnbmpervTtEeE8wwKri7rWpUs=',
        },
      ],
      mint: 'http://localhost:3338',
      unit: 'sat',
    };

    const token =
      'AeyJ0b2tlbiI6W3sibWludCI6Imh0dHA6Ly9sb2NhbGhvc3Q6MzMzOCIsInByb29mcyI6W3siaWQiOiJJMnlOK2lSWWZrelQiLCJhbW91bnQiOjEsInNlY3JldCI6Ijk3emZtbWFHZjVrOE1nMGdhanBuYm1wZXJ2VHRFZUU4d3dLcmk3cldwVXM9IiwiQyI6IjAyMTk1MDgxZTYyMmY5OGJmYzE5YTA1ZWJlMjM0MWQ5NTVjMGQxMjU4OGM1OTQ4Yzg1OGQwN2FkZWMwMDdiYzFlNCJ9XX1dfQ';
    const result = utils.getDecodedToken(token, ['009a1f293253e41e']);
    expect(result).toStrictEqual(obj);
  });
  test('testing v4 Token', () => {
    const v3Token = {
      memo: 'Thank you',
      unit: 'sat',
      mint: 'http://localhost:3338',
      proofs: [
        {
          secret: '9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e',
          C: '038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d472126792',
          id: '00ad268c4d1f5826',
          amount: Amount.from(1),
        },
      ],
    };

    const token = V4_TOKEN;

    const result = utils.getDecodedToken(token, ['009a1f293253e41e']);
    expect(result).toStrictEqual(v3Token);
  });
  test('testing v4 Token with multi keyset', () => {
    const v3Token = {
      unit: 'sat',
      mint: 'http://localhost:3338',
      proofs: [
        {
          secret: 'acc12435e7b8484c3cf1850149218af90f716a52bf4a5ed347e48ecc13f77388',
          C: '0244538319de485d55bed3b29a642bee5879375ab9e7a620e11e48ba482421f3cf',
          id: '00ffd48b8f5ecf80',
          amount: Amount.from(1),
        },
        {
          secret: '1323d3d4707a58ad2e23ada4e9f1f49f5a5b4ac7b708eb0d61f738f48307e8ee',
          C: '023456aa110d84b4ac747aebd82c3b005aca50bf457ebd5737a4414fac3ae7d94d',
          id: '00ad268c4d1f5826',
          amount: Amount.from(2),
        },
        {
          secret: '56bcbcbb7cc6406b3fa5d57d2174f4eff8b4402b176926d3a57d3c3dcbb59d57',
          C: '0273129c5719e599379a974a626363c333c56cafc0e6d01abe46d5808280789c63',
          id: '00ad268c4d1f5826',
          amount: Amount.from(1),
        },
      ],
    };

    const token =
      'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hAYWNjMTI0MzVlN2I4NDg0YzNjZjE4NTAxNDkyMThhZjkwZjcxNmE1MmJmNGE1ZWQzNDdlNDhlY2MxM2Y3NzM4OGFjWCECRFODGd5IXVW-07KaZCvuWHk3WrnnpiDhHki6SCQh88-iYWlIAK0mjE0fWCZhcIKjYWECYXN4QDEzMjNkM2Q0NzA3YTU4YWQyZTIzYWRhNGU5ZjFmNDlmNWE1YjRhYzdiNzA4ZWIwZDYxZjczOGY0ODMwN2U4ZWVhY1ghAjRWqhENhLSsdHrr2Cw7AFrKUL9Ffr1XN6RBT6w659lNo2FhAWFzeEA1NmJjYmNiYjdjYzY0MDZiM2ZhNWQ1N2QyMTc0ZjRlZmY4YjQ0MDJiMTc2OTI2ZDNhNTdkM2MzZGNiYjU5ZDU3YWNYIQJzEpxXGeWZN5qXSmJjY8MzxWyvwObQGr5G1YCCgHicY2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdA==';

    const result = utils.getDecodedToken(token, ['009a1f293253e41e']);
    expect(result).toStrictEqual(v3Token);
  });
  test('testing v4 Token with multi keyset and indefinite-length CBOR', () => {
    // The token above as kotlinx-serialization writes it by default: every array and map of
    // indefinite length (RFC 8949, section 3.2), the fields in the order m, u, t.
    const token =
      'cashuBv2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdGF0n79haUgA_9SLj17PgGFwn79hYQFhc3hAYWNjMTI0MzVlN2I4NDg0YzNjZjE4NTAxNDkyMThhZjkwZjcxNmE1MmJmNGE1ZWQzNDdlNDhlY2MxM2Y3NzM4OGFjWCECRFODGd5IXVW-07KaZCvuWHk3WrnnpiDhHki6SCQh88____-_YWlIAK0mjE0fWCZhcJ-_YWECYXN4QDEzMjNkM2Q0NzA3YTU4YWQyZTIzYWRhNGU5ZjFmNDlmNWE1YjRhYzdiNzA4ZWIwZDYxZjczOGY0ODMwN2U4ZWVhY1ghAjRWqhENhLSsdHrr2Cw7AFrKUL9Ffr1XN6RBT6w659lN_79hYQFhc3hANTZiY2JjYmI3Y2M2NDA2YjNmYTVkNTdkMjE3NGY0ZWZmOGI0NDAyYjE3NjkyNmQzYTU3ZDNjM2RjYmI1OWQ1N2FjWCECcxKcVxnlmTeal0piY2PDM8Vsr8Dm0Bq-RtWAgoB4nGP______w';

    const keysetIds = ['009a1f293253e41e'];
    expect(utils.getDecodedToken(token, keysetIds)).toStrictEqual(
      utils.getDecodedToken(
        'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hAYWNjMTI0MzVlN2I4NDg0YzNjZjE4NTAxNDkyMThhZjkwZjcxNmE1MmJmNGE1ZWQzNDdlNDhlY2MxM2Y3NzM4OGFjWCECRFODGd5IXVW-07KaZCvuWHk3WrnnpiDhHki6SCQh88-iYWlIAK0mjE0fWCZhcIKjYWECYXN4QDEzMjNkM2Q0NzA3YTU4YWQyZTIzYWRhNGU5ZjFmNDlmNWE1YjRhYzdiNzA4ZWIwZDYxZjczOGY0ODMwN2U4ZWVhY1ghAjRWqhENhLSsdHrr2Cw7AFrKUL9Ffr1XN6RBT6w659lNo2FhAWFzeEA1NmJjYmNiYjdjYzY0MDZiM2ZhNWQ1N2QyMTc0ZjRlZmY4YjQ0MDJiMTc2OTI2ZDNhNTdkM2MzZGNiYjU5ZDU3YWNYIQJzEpxXGeWZN5qXSmJjY8MzxWyvwObQGr5G1YCCgHicY2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdA==',
        keysetIds,
      ),
    );
  });
  test('testing NUT-28 example V4 token (nuts tests/28-tests.md)', () => {
    // Pins the V4 wire format of the P2BK fields: `pe` (33-byte bstr) and `d` {e,s,r}
    const token =
      'cashuBo2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdGF0gaJhaUgAmh8pMlPkHmFwgqVhYRhAYXN4q1siUDJQSyIseyJub25jZSI6ImQ0YTE3YTg4ZjVkMGMwOTAwMWY3YjQ1M2M0MmMxZjlkNWE4NzM2M2IxZjY2MzdhNWE4M2ZjMzFhNmEzYjcyNjYiLCJkYXRhIjoiMDNiN2MwM2ViMDVhMGE1MzljZmM0MzhlODFiY2YzOGI2NWI3YmI4Njg1ZTg3OTBmOWI4NTNiZmUzZDc3YWQ1MzE1IiwidGFncyI6W119XWFjWCEDgYVd3MQ0qakLNWTynveOcnH4VE0AVnY7QYsA6IUlwP9hZKNhZVggI_IZCxi_0EPTpSYQPhX0qTjWRqa_k7AX4rt8heFUCzJhc1ggYXiXhFbELu6O77UIMPwxRr4nsFYZ8E40kNxZYAXwzHhhclgg0mpVqjnKUJV_2vVANrAQU7DeQgSLlqb7KhZ-A_ANCg9icGVYIQKozaTPRIv86ankbliMBuoXgPy5Tju98yd_QpldQDqLDKVhYRhAYXN5AWNbIkhUTEMiLHsibm9uY2UiOiI4YjFmMThhYTg1YTI3ODc5MDNjZmRjNzc2ZmRlMGI4NTU1YmRiMTI2ZWVhMDJiMDVjZDg0ZGUwNmE0ZjRiNTUxIiwiZGF0YSI6ImVjNDkxNmRkMjhmYzRjMTBkNzhlMjg3Y2E1ZDljYzUxZWUxYWU3M2NiZmRlMDhjNmIzNzMyNGNiZmFhYzhiYzUiLCJ0YWdzIjpbWyJwdWJrZXlzIiwiMDM1MmZiNmQ5MzM2MGI3YzI1MzhlZWRmM2M4NjFmMzJlYTU4ODNmY2VlYzlmM2U1NzNkOWQ4NDM3NzQyMGRhODM4Il0sWyJsb2NrdGltZSIsIjE2ODk0MTgzMjkiXSxbInJlZnVuZCIsIjAzNjY3MzYxY2E5MjUwNjVkY2FmZWEwYTcwNWJhNDllNzViZGQ3OTc1NzUxZmNjOTMzZTA1OTUzNDYzYzc5ZmZmMSJdXX1dYWNYIQJwq6CYySCtr6HOdazvsG2MxUHvgCcPcMx7ZjdbeJ7ZvmFko2FlWCCexbbyCVqNx9BSoA4LsFCsleYz5wJXVjDP1Dy1hZLSoWFzWCC9btB5uVQVGJjK2sOMO40zccINZ-jF8GrzzuQVKsMXtGFyWCDoNJz4jlqfAl8Acr-KLbSNOUutn3vj2AI_nukN4cGSTWJwZVghAqjNpM9Ei_zpqeRuWIwG6heA_LlOO73zJ39CmV1AOosM';
    const expected = {
      unit: 'sat',
      mint: 'http://localhost:3338',
      proofs: [
        {
          secret:
            '["P2PK",{"nonce":"d4a17a88f5d0c09001f7b453c42c1f9d5a87363b1f6637a5a83fc31a6a3b7266","data":"03b7c03eb05a0a539cfc438e81bcf38b65b7bb8685e8790f9b853bfe3d77ad5315","tags":[]}]',
          C: '0381855ddcc434a9a90b3564f29ef78e7271f8544d0056763b418b00e88525c0ff',
          id: '009a1f293253e41e',
          amount: Amount.from(64),
          dleq: {
            r: 'd26a55aa39ca50957fdaf54036b01053b0de42048b96a6fb2a167e03f00d0a0f',
            s: '6178978456c42eee8eefb50830fc3146be27b05619f04e3490dc596005f0cc78',
            e: '23f2190b18bfd043d3a526103e15f4a938d646a6bf93b017e2bb7c85e1540b32',
          },
          p2pk_e: '02a8cda4cf448bfce9a9e46e588c06ea1780fcb94e3bbdf3277f42995d403a8b0c',
        },
        {
          secret:
            '["HTLC",{"nonce":"8b1f18aa85a2787903cfdc776fde0b8555bdb126eea02b05cd84de06a4f4b551","data":"ec4916dd28fc4c10d78e287ca5d9cc51ee1ae73cbfde08c6b37324cbfaac8bc5","tags":[["pubkeys","0352fb6d93360b7c2538eedf3c861f32ea5883fceec9f3e573d9d84377420da838"],["locktime","1689418329"],["refund","03667361ca925065dcafea0a705ba49e75bdd7975751fcc933e05953463c79fff1"]]}]',
          C: '0270aba098c920adafa1ce75acefb06d8cc541ef80270f70cc7b66375b789ed9be',
          id: '009a1f293253e41e',
          amount: Amount.from(64),
          dleq: {
            r: 'e8349cf88e5a9f025f0072bf8a2db48d394bad9f7be3d8023f9ee90de1c1924d',
            s: 'bd6ed079b954151898cadac38c3b8d3371c20d67e8c5f06af3cee4152ac317b4',
            e: '9ec5b6f2095a8dc7d052a00e0bb050ac95e633e702575630cfd43cb58592d2a1',
          },
          p2pk_e: '02a8cda4cf448bfce9a9e46e588c06ea1780fcb94e3bbdf3277f42995d403a8b0c',
        },
      ],
    };
    const result = utils.getDecodedToken(token, ['009a1f293253e41e']);
    expect(result).toStrictEqual(expected);
    // and the P2BK fields must survive re-encoding byte-for-byte
    expect(utils.getEncodedToken(result)).toBe(token);
  });
});

describe('test getTokenMetadata', () => {
  test('testing v3 Token', async () => {
    const token =
      'cashuAeyJ0b2tlbiI6W3sibWludCI6Imh0dHBzOi8vdGVzdG51dC5jYXNodS5zcGFjZSIsInByb29mcyI6W3sic2VjcmV0IjoiNGU1ODVjMTk1OTJhMGExMDAwN2I0NTE4MjJlMjJmODEyOWVjMjc1M2RhMGJlM2YyMmRlYzI2YTkyYjEzMDJkYiIsIkMiOiIwMjdmMzkwZjcxNjBhMDE3MWUwMTEzYTQzMTE1NjQ0NDdiMjk0MjgzM2FlOWRmZjBiZWI0OWNiMzE0Njc3YmE2YTQiLCJhbW91bnQiOjQsImlkIjoiMDA1MGY3NjNiMzZhN2I4YyIsImRsZXEiOnsiciI6IjdiN2U4NjgwMTJmMGQ0NjI0MDZiZTc5MGY3MTNkOGE0Mjc2MmM0YTllZmJiZTIxMzRkZjFjZjlmYzU4MWRmOTgiLCJzIjoiMzI0NzVmZTczYmE5ODM5ZGRhMjczZmIzN2U0ZGVhZTM5ODdhYTA4NmU2ODE1MGE4YjgxODc2MThjZjE0NmIwYiIsImUiOiJiNWU1MDExYmFlYjRjMTNkNWM0NDg3NDVhZTNiNGRjNGJmNTE3YjUxZTRlYjAzZTlmNzQyMDRlMmM2OTNjZWJlIn19LHsic2VjcmV0IjoiMTZhMGNjMjIxNGFkY2Y4MGIxOWY2MGU5NzJiN2FkMWQ5ZWZhN2ExZWVkODRkZTExMWRmNmIwZDk4MmYyMTdmYiIsIkMiOiIwMzk1N2E3ZTlhYjc1ZjIxNTJiYTllYjVmMWI2ZjNjZDEyZGJiMmIzMTAwZDRmYWJjM2ZkNDU3Zjk1YjExZGNiY2UiLCJhbW91bnQiOjIsImlkIjoiMDA1MGY3NjNiMzZhN2I4YyIsImRsZXEiOnsiciI6IjQ2ZDc0NzkxZDU2NzYwYjM5MzE3NTU1ZjEyODNlMmY0YWQxY2ZhNGEzNmE2N2MwNGU2Y2RlNTEwZjIyZWQxZWUiLCJzIjoiODFjYjIzZDA3OTkzNDFiYzk0ZjFmODcyMzViYzYzZjZiM2EyN2M4YjZmMTNhOWRjZjVmOTdhMTg0ODUyMTVjMCIsImUiOiJiZmYyZThhZWUzMmFjMTViMjFiMzhlOTkxMzk0ZjIzZTg0YzU2ODQ1YjFmNzQ3MTBkNjc0MWM2NzExN2M3ZDExIn19LHsic2VjcmV0IjoiYTUzMjc0Yjk0NzYwNjdhN2FlMGM3ZDFmYmE3YzNmNTNhN2I0YjM2MTBmMDNhZjczNmM2ZTFmYzUzNjFlYzZhYyIsIkMiOiIwMjZmNzk4MDQ4OTljNGM4MzA0NzVmYWIyYmIwMzA3MzRmNTY5ZDc4NGNmN2EwMmFkZjc0NGUxZmE2OTVhYjNkMmQiLCJhbW91bnQiOjIsImlkIjoiMDA1MGY3NjNiMzZhN2I4YyIsImRsZXEiOnsiciI6ImIxMzQ3YjU4NGI0ODUxNzc2MTQ3NWMzYTU4ZmNhNDdmODBjMzY4ZmNiYmUwNmFiZGZkYzgyNTgyMzViNDFlMjEiLCJzIjoiZWZlNzMwMjk4ZmFlMDc2NDQwM2VmYmZjMDA0ZDVlN2Q4Y2FiYjZkNjI1NzAwNjFhYWJhY2MwYzFlMTc5NmRhZSIsImUiOiIzZDdlMDBmZmFlNmExMTU4NzViNDdmYTRkNWQ0MTMzOGYyMTA1ZTUzYzM1NGM5NmZlOTQ0OWQxZDkyODVkMDA5In19LHsic2VjcmV0IjoiYWI1MmJhNmE3NWI2NjU5ODU5OTI3YTMzNzA4MzI0MWM0YWRjNzllNzZkNGZkYjJmYjNhMDdjYjI1NjRiNjQ2MiIsIkMiOiIwM2QwMWE4MWQ1NzM0MDNlMjgwMzQ5NjM1OGIyYWJlZmMyZjQ1OTJlNTFkM2Y0MWY5MDdlMmQ2YzQ3OTJhNjUxOGYiLCJhbW91bnQiOjEsImlkIjoiMDA1MGY3NjNiMzZhN2I4YyIsImRsZXEiOnsiciI6IjE2ZmEwMTZkNzI3ZmQ3YWM0Y2MzOTBjMThmMzM2MTFkOTQxOGViYThmZTU1N2UxNjhmNjcxZGU5OWFlMzRiOTkiLCJzIjoiNzdmOTE3Mzc4YzViMGVkNGM5OWQ1MmZkYWIyNWY3Y2IyMDFjYjMzZWYzZmI3NjQwODNjNjU1MmNkYWVjZTM5ZSIsImUiOiI1YjBhMjE5YjgzZjBhNTkzNWRiZDQ4MTg3ZDdkZTM4YjA2ZjIyMDkzZTI5Mzk0ZTkxOWFlYjlkNGU2NTc5MTAzIn19LHsic2VjcmV0IjoiZjY0MjU5MzU1YTFmMmQ1ZDg5MmM2NGY1YmVhZmFlODYxZGExNjM5OThhY2IyN2Y3Nzg3NjFhYzdlMjI2ZGNmMyIsIkMiOiIwMzQyZDM0OTlkNDczNTRlOGMyNzBmM2Q5NWIzN2Q4OGNkMmNiYmMyMzhhMTNkM2ZmMDJhZDBmMzQwZDU5ZTRmZGQiLCJhbW91bnQiOjEsImlkIjoiMDA1MGY3NjNiMzZhN2I4YyIsImRsZXEiOnsiciI6ImIyY2RlYmUwMmQ1MGZjYjlhODJjZDI5NTYxMjNhNGZmODY4ZjIwNjk2ZmVhN2MzZGY1OTZiMjEwMGQyOTY4YTAiLCJzIjoiOWE2M2Y3ZDA1YThkOWVmMThkM2Q1MmI4MTRlMjI3MTZhZmY0ZTJmNjk2ZjI4NzI3ZTMxZTg2NzIxMDE1ZjFiZSIsImUiOiJjZmQzZWY3ZDI5N2RkMjFhNGQ5YTc2ZDYzOTQ3ZmQ0N2ViNjFjYWUzMzFmOGI4NzY1ZGYzYjZlNDZkNGQzMGExIn19XX1dLCJ1bml0Ijoic2F0In0';
    const metadata = utils.getTokenMetadata(token);
    expect(metadata).toStrictEqual({
      unit: 'sat',
      mint: 'https://testnut.cashu.space',
      amount: Amount.from(10),
      proofAmounts: [
        Amount.from(4),
        Amount.from(2),
        Amount.from(2),
        Amount.from(1),
        Amount.from(1),
      ],
    });
  });
  test('testing v4 Token', async () => {
    const token =
      'cashuBo2FteBtodHRwczovL3Rlc3RudXQuY2FzaHUuc3BhY2VhdWNzYXRhdIGiYWlIAFD3Y7Nqe4xhcIWkYWEEYXN4QDRlNTg1YzE5NTkyYTBhMTAwMDdiNDUxODIyZTIyZjgxMjllYzI3NTNkYTBiZTNmMjJkZWMyNmE5MmIxMzAyZGJhY1ghAn85D3FgoBceAROkMRVkRHspQoM66d_wvrScsxRne6akYWSjYWVYILXlARuutME9XESHRa47TcS_UXtR5OsD6fdCBOLGk86-YXNYIDJHX-c7qYOd2ic_s35N6uOYeqCG5oFQqLgYdhjPFGsLYXJYIHt-hoAS8NRiQGvnkPcT2KQnYsSp77viE03xz5_Fgd-YpGFhAmFzeEAxNmEwY2MyMjE0YWRjZjgwYjE5ZjYwZTk3MmI3YWQxZDllZmE3YTFlZWQ4NGRlMTExZGY2YjBkOTgyZjIxN2ZiYWNYIQOVen6at18hUrqetfG2880S27KzEA1Pq8P9RX-VsR3LzmFko2FlWCC_8uiu4yrBWyGzjpkTlPI-hMVoRbH3RxDWdBxnEXx9EWFzWCCByyPQeZNBvJTx-HI1vGP2s6J8i28Tqdz1-XoYSFIVwGFyWCBG10eR1Wdgs5MXVV8Sg-L0rRz6SjamfATmzeUQ8i7R7qRhYQJhc3hAYTUzMjc0Yjk0NzYwNjdhN2FlMGM3ZDFmYmE3YzNmNTNhN2I0YjM2MTBmMDNhZjczNmM2ZTFmYzUzNjFlYzZhY2FjWCECb3mASJnEyDBHX6srsDBzT1adeEz3oCrfdE4fppWrPS1hZKNhZVggPX4A_65qEVh1tH-k1dQTOPIQXlPDVMlv6USdHZKF0Alhc1gg7-cwKY-uB2RAPvv8AE1efYyrttYlcAYaq6zAweF5ba5hclggsTR7WEtIUXdhR1w6WPykf4DDaPy74Gq9_cglgjW0HiGkYWEBYXN4QGFiNTJiYTZhNzViNjY1OTg1OTkyN2EzMzcwODMyNDFjNGFkYzc5ZTc2ZDRmZGIyZmIzYTA3Y2IyNTY0YjY0NjJhY1ghA9AagdVzQD4oA0ljWLKr78L0WS5R0_QfkH4tbEeSplGPYWSjYWVYIFsKIZuD8KWTXb1IGH1944sG8iCT4pOU6RmuudTmV5EDYXNYIHf5FzeMWw7UyZ1S_asl98sgHLM-8_t2QIPGVSza7OOeYXJYIBb6AW1yf9esTMOQwY8zYR2UGOuo_lV-Fo9nHema40uZpGFhAWFzeEBmNjQyNTkzNTVhMWYyZDVkODkyYzY0ZjViZWFmYWU4NjFkYTE2Mzk5OGFjYjI3Zjc3ODc2MWFjN2UyMjZkY2YzYWNYIQNC00mdRzVOjCcPPZWzfYjNLLvCOKE9P_Aq0PNA1Z5P3WFko2FlWCDP0-99KX3SGk2adtY5R_1H62HK4zH4uHZd87bkbU0woWFzWCCaY_fQWo2e8Y09UrgU4icWr_Ti9pbyhyfjHoZyEBXxvmFyWCCyzevgLVD8uags0pVhI6T_ho8gaW_qfD31lrIQDSlooA';
    const metadata = utils.getTokenMetadata(token);
    expect(metadata).toStrictEqual({
      unit: 'sat',
      mint: 'https://testnut.cashu.space',
      amount: Amount.from(10),
      proofAmounts: [
        Amount.from(4),
        Amount.from(2),
        Amount.from(2),
        Amount.from(1),
        Amount.from(1),
      ],
    });
  });
  test('reads a raw binary token the same as its string form', () => {
    const token: Token = {
      mint: 'https://mint.example',
      unit: 'usd',
      memo: 'hi',
      proofs: [
        {
          amount: Amount.from(2),
          id: '00' + 'ab'.repeat(7),
          secret: 's',
          C: '02' + '11'.repeat(32),
        },
      ],
    };
    const binary = utils.getEncodedTokenBinary(token);
    expect(utils.getTokenMetadata(binary)).toStrictEqual(
      utils.getTokenMetadata(utils.getEncodedToken(token)),
    );
    expect(() => utils.getTokenMetadata(binary.subarray(1))).toThrow('not a valid binary token');
    expect(() => utils.getTokenMetadata(123 as never)).toThrow('string or a Uint8Array');
  });
});

describe('findCashuPayload', () => {
  // Payment request fixtures copied from paymentRequests.test.ts.
  const CREQ_A =
    'creqApGF0gaNhdGVub3N0cmFheKlucHJvZmlsZTFxeTI4d3VtbjhnaGo3dW45ZDNzaGp0bnl2OWtoMnVld2Q5aHN6OW1od2RlbjV0ZTB3ZmprY2N0ZTljdXJ4dmVuOWVlaHFjdHJ2NWhzenJ0aHdkZW41dGUwZGVoaHh0bnZkYWtxcWd5bWRleDNndmZzZnVqcDN4eW43ZTdxcnM4eXlxOWQ4enN1MnpxdWp4dXhjYXBmcXZ6YzhncnFka3RzYWeBgmFuYjE3YWloNDg0MGY1MWVhdWNzYXRhbYFwaHR0cHM6Ly9taW50LmNvbQ==';
  const CREQ_B_UPPER =
    'CREQB1QYQQSC3HVYUNQVFHXCPQQZQQQQQQQQQQQQ9QXQQPQQZSQ9MGW368QUE69UHNSVENXVH8XURPVDJN5VENXVUQWQREQYQQZQQZQQSGM6QFA3C8DTZ2FVZHVFQEACMWM0E50PE3K5TFMVPJJMN0VJ7M2TGRQQZSZMSZXYMSXQQHQ9EPGAMNWVAZ7TMJV4KXZ7FWV3SK6ATN9E5K7QCQRGQHY9MHWDEN5TE0WFJKCCTE9CURXVEN9EEHQCTRV5HSXQQSQ9EQ6AMNWVAZ7TMWDAEJUMR0DSRYDPGF';
  const CREQ_B_LOWER = CREQ_B_UPPER.toLowerCase();
  // Never decodes; burns one attempt.
  const DECOY = 'cashuAzz';

  test('finds a bare token', () => {
    expect(findCashuPayload(V4_TOKEN)).toStrictEqual({ kind: 'token', payload: V4_TOKEN });
  });

  test('finds a token in prose, excluding trailing punctuation', () => {
    const found = findCashuPayload(`here you go: ${V4_TOKEN}. thanks!`);
    expect(found).toStrictEqual({ kind: 'token', payload: V4_TOKEN });
  });

  test('finds a token in a URL fragment', () => {
    const found = findCashuPayload(`https://wallet.example/#token=${V4_TOKEN}`);
    expect(found?.payload).toBe(V4_TOKEN);
  });

  test('finds a token in a query parameter', () => {
    const found = findCashuPayload(`https://wallet.example/?token=${V4_TOKEN}&x=1`);
    expect(found?.payload).toBe(V4_TOKEN);
  });

  test('finds a token behind a URI scheme', () => {
    // The wrapper's own "cashu" is followed by ':', not [AB], so it cannot false-anchor.
    const found = findCashuPayload(`web+cashu://${V4_TOKEN}`);
    expect(found?.payload).toBe(V4_TOKEN);
  });

  test('finds a v3 token in prose', () => {
    const found = findCashuPayload(`old wallet backup ${V3_TOKEN} from 2023`);
    expect(found).toStrictEqual({ kind: 'token', payload: V3_TOKEN });
  });

  test('finds a creqA payment request in a bitcoin: URI parameter', () => {
    const found = findCashuPayload(`bitcoin:bc1qexample?amount=0.001&cashu=${CREQ_A}`);
    expect(found).toStrictEqual({ kind: 'paymentRequest', payload: CREQ_A });
  });

  test('finds a lowercase creqb1 payment request', () => {
    expect(findCashuPayload(`pay me: ${CREQ_B_LOWER}`)).toStrictEqual({
      kind: 'paymentRequest',
      payload: CREQ_B_LOWER,
    });
  });

  test('canonicalises an uppercase CREQB1 payment request to lowercase', () => {
    // QR alphanumeric mode uppercases; bech32m carries no case, and mixed case is spec-invalid,
    // so a case-insensitive match is emitted lowercase rather than as it was found.
    const found = findCashuPayload(`scanned: ${CREQ_B_UPPER}`);
    expect(found).toStrictEqual({ kind: 'paymentRequest', payload: CREQ_B_LOWER });
  });

  test('canonicalises a mixed-case creqb1 payment request to lowercase', () => {
    const mixed = `Creqb1${CREQ_B_LOWER.slice('creqb1'.length)}`;
    expect(findCashuPayload(`from a phone: ${mixed}`)?.payload).toBe(CREQ_B_LOWER);
  });

  test('re-enters the scan to find a payload swallowed by a failed candidate', () => {
    // One unbroken charset run: the greedy cashuA candidate eats it all and fails, so the scan
    // must resume inside that span rather than past it.
    const found = findCashuPayload(`cashuAzzzz${V4_TOKEN}`);
    expect(found).toStrictEqual({ kind: 'token', payload: V4_TOKEN });
  });

  test('returns the first valid payload by position', () => {
    expect(findCashuPayload(`${V4_TOKEN} or ${CREQ_A}`)?.payload).toBe(V4_TOKEN);
    expect(findCashuPayload(`${CREQ_A} or ${V4_TOKEN}`)?.payload).toBe(CREQ_A);
  });

  test('gives up once the decode attempt cap is exhausted', () => {
    const decoys = Array(MAX_PAYLOAD_DECODE_ATTEMPTS).fill(DECOY).join(' ');
    expect(findCashuPayload(`${decoys} ${V4_TOKEN}`)).toBeNull();
  });

  test('finds a payload on the last attempt within the cap', () => {
    const decoys = Array(MAX_PAYLOAD_DECODE_ATTEMPTS - 1)
      .fill(DECOY)
      .join(' ');
    expect(findCashuPayload(`${decoys} ${V4_TOKEN}`)?.payload).toBe(V4_TOKEN);
  });

  test('rejects a non-string argument', () => {
    // Plain-JS callers reach this; exec would otherwise coerce and scan "null".
    expect(() => findCashuPayload(null as unknown as string)).toThrow(CTSError);
  });

  test('returns null when there is no payload', () => {
    expect(findCashuPayload('')).toBeNull();
    expect(findCashuPayload('just a normal sentence about cashu wallets')).toBeNull();
  });

  test('does not match an uppercased token prefix', () => {
    expect(findCashuPayload(`CASHUB${V4_TOKEN.slice('cashuB'.length)}`)).toBeNull();
  });

  test('bounds a single candidate at MAX_PAYLOAD_LENGTH', () => {
    const paddedToken = (memoLength: number) =>
      `cashuA${encodeJsonToBase64Url({
        token: [
          {
            mint: 'http://localhost:3338',
            proofs: [{ id: 'I2yN+iRYfkzT', amount: 1, secret: 'x', C: '02' }],
          },
        ],
        unit: 'sat',
        memo: 'm'.repeat(memoLength),
      })}`;

    const over = paddedToken(MAX_PAYLOAD_LENGTH);
    expect(over.length).toBeGreaterThan(MAX_PAYLOAD_LENGTH);
    expect(findCashuPayload(over)).toBeNull();

    const under = paddedToken(MAX_PAYLOAD_LENGTH / 2);
    expect(under.length).toBeLessThan(MAX_PAYLOAD_LENGTH);
    expect(findCashuPayload(under)).toStrictEqual({ kind: 'token', payload: under });
  });

  test('rejects a candidate carrying a junk suffix', () => {
    // the decoders reject the trailing bytes rather than
    // decode the valid prefix and hand back the junk attached.
    expect(findCashuPayload(`${V4_TOKEN}abc`)).toBeNull();
    expect(findCashuPayload(`${V3_TOKEN}abc`)).toBeNull();
    expect(findCashuPayload(`${CREQ_A}abc`)).toBeNull();
  });

  test('finds a token in a URL path without swallowing the next segment', () => {
    // Regression: with `/` in the charset the match ran on into `/more`, and the decoders accept
    // the trailing junk instead of rejecting it, so the payload came back corrupted rather than
    // null. Adding `+` or `/` back must fail here.
    const found = findCashuPayload(`https://wallet.example/${V4_TOKEN}/more`);
    expect(found).toStrictEqual({ kind: 'token', payload: V4_TOKEN });
    expect(findCashuPayload(`https://wallet.example/${V3_TOKEN}/more`)?.payload).toBe(V3_TOKEN);
    expect(findCashuPayload(`https://wallet.example/${CREQ_A}/more`)?.payload).toBe(CREQ_A);
  });
});

describe('test keyset derivation', () => {
  test('derive v0', () => {
    const keys = PUBKEYS;
    const keysetId = utils.deriveKeysetId(keys, { versionByte: 0 });
    expect(keysetId).toBe('009a1f293253e41e');
  });
  test('derives NUT-02 version 1 vector 1', () => {
    const keysetId = utils.deriveKeysetId(NUT02_V1_VECTOR1_KEYS.keys, { versionByte: 0 });
    expect(keysetId).toBe(NUT02_V1_VECTOR1_KEYS.id);
  });
  test('derives NUT-02 version 1 vector 2', () => {
    const keysetId = utils.deriveKeysetId(NUT02_V1_VECTOR2_KEYS.keys, { versionByte: 0 });
    expect(keysetId).toBe(NUT02_V1_VECTOR2_KEYS.id);
  });
  test('derives NUT-02 version 2 vector 1', () => {
    const keysetId = utils.deriveKeysetId(NUT02_V2_VECTOR1_KEYS.keys, {
      expiry: 2059210353,
      input_fee_ppk: 100,
      unit: 'sat',
    });
    expect(keysetId).toBe(NUT02_V2_VECTOR1_KEYS.id);
  });
  test('derives NUT-02 version 2 vector 2', () => {
    const keysetId = utils.deriveKeysetId(NUT02_V2_VECTOR2_KEYS.keys, {
      expiry: NUT02_V2_VECTOR2_KEYS.final_expiry,
      input_fee_ppk: NUT02_V2_VECTOR2_KEYS.input_fee_ppk,
      unit: NUT02_V2_VECTOR2_KEYS.unit,
    });
    expect(keysetId).toBe(NUT02_V2_VECTOR2_KEYS.id);
  });
  test('derives NUT-02 version 2 vector 3', () => {
    const keysetId = utils.deriveKeysetId(NUT02_V2_VECTOR3_KEYS.keys, {
      input_fee_ppk: NUT02_V2_VECTOR3_KEYS.input_fee_ppk,
      unit: NUT02_V2_VECTOR3_KEYS.unit,
    });
    expect(keysetId).toBe(NUT02_V2_VECTOR3_KEYS.id);
  });
  test('rejects a version 2 unit outside the keyset unit alphabet', () => {
    // A delimiter in the unit would otherwise read as a metadata field in the id preimage.
    expect(() =>
      utils.deriveKeysetId(NUT02_V2_VECTOR1_KEYS.keys, {
        versionByte: 1,
        unit: 'sat|input_fee_ppk:100',
      }),
    ).toThrow('Invalid keyset unit');
    // The V2 preimage lowercases the unit, so case alone is not a rejection.
    expect(utils.deriveKeysetId(NUT02_V2_VECTOR1_KEYS.keys, { versionByte: 1, unit: 'SAT' })).toBe(
      utils.deriveKeysetId(NUT02_V2_VECTOR1_KEYS.keys, { versionByte: 1, unit: 'sat' }),
    );
  });
  test('verifies NUT-02 version 2 vector DTOs', () => {
    expect(Keyset.verifyKeysetId(NUT02_V2_VECTOR1_KEYS)).toBe(true);
    expect(Keyset.verifyKeysetId(NUT02_V2_VECTOR2_KEYS)).toBe(true);
    expect(Keyset.verifyKeysetId(NUT02_V2_VECTOR3_KEYS)).toBe(true);
  });
  // v3 keyset id derivation: length-framed preimage over the raw key bytes, prefix 02.
  // Vectors mirror nuts/tests/02-tests.md "Version 3".
  test('derives NUT-02 version 3 vector 1', () => {
    const keysetId = utils.deriveKeysetId(NUT02_V3_VECTOR1_KEYS.keys, {
      versionByte: 2,
      unit: NUT02_V3_VECTOR1_KEYS.unit,
    });
    expect(keysetId).toBe(NUT02_V3_VECTOR1_KEYS.id);
  });
  test('derives NUT-02 version 3 vector 2', () => {
    const keysetId = utils.deriveKeysetId(NUT02_V3_VECTOR2_KEYS.keys, {
      versionByte: 2,
      unit: NUT02_V3_VECTOR2_KEYS.unit,
      input_fee_ppk: NUT02_V3_VECTOR2_KEYS.input_fee_ppk,
      expiry: NUT02_V3_VECTOR2_KEYS.final_expiry,
    });
    expect(keysetId).toBe(NUT02_V3_VECTOR2_KEYS.id);
    // final_expiry is keyset metadata; it does not change the id.
    const noExpiryId = utils.deriveKeysetId(NUT02_V3_VECTOR2_KEYS.keys, {
      versionByte: 2,
      unit: NUT02_V3_VECTOR2_KEYS.unit,
      input_fee_ppk: NUT02_V3_VECTOR2_KEYS.input_fee_ppk,
    });
    expect(noExpiryId).toBe(keysetId);
  });

  test('derives NUT-02 version 3 vectors 3 and 4', () => {
    const five = {
      '1': '025cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc',
      '2': '03f28773c2d975288bc7d1d205c3748651b075fbc6610e58cddeeddf8f19405aa8',
      '4': '02c44d12c7065d812e8acf28d7cbb19f9011ecd9e9fdf281b0e6a3b5e87d22e7db',
      '8': '02290798c2b6476830da12fe02287e9e777aa3fba1c355b17a722d362f84614fba',
      '16': '02c40747cc9d012cb1a13b8148309c6de7ec25d6945d657146b9d5994b8feb1111',
    };
    expect(utils.deriveKeysetId(five, { versionByte: 2, unit: 'sat' })).toBe(
      '02237a949cecc3b0dbb1df4727b403c55b436cb2561d530a5a483ca303e3a573f3',
    );
    const auth = { '1': '024bc4f845b6764692d0a9bfa81788809efc5e2aa9da5003bfb782bcf1d1ca4951' };
    expect(utils.deriveKeysetId(auth, { versionByte: 2, unit: 'auth' })).toBe(
      '020eb1760a990955d6587997472f7025a091e092913a9a84c6ac045e9a08891a33',
    );
  });

  test('NUT-02 V3 derivation is case-insensitive in pubkey hex and rejects an invalid unit', () => {
    const upperKeys = Object.fromEntries(
      Object.entries(NUT02_V3_VECTOR2_KEYS.keys).map(([k, v]) => [k, v.toUpperCase()]),
    );
    const upperKeysId = utils.deriveKeysetId(upperKeys, {
      versionByte: 2,
      unit: NUT02_V3_VECTOR2_KEYS.unit,
      input_fee_ppk: NUT02_V3_VECTOR2_KEYS.input_fee_ppk,
    });
    expect(upperKeysId).toBe(NUT02_V3_VECTOR2_KEYS.id);

    // V3 units must match [a-z0-9_-]+; they are rejected, not normalized.
    expect(() =>
      utils.deriveKeysetId(NUT02_V3_VECTOR2_KEYS.keys, {
        versionByte: 2,
        unit: NUT02_V3_VECTOR2_KEYS.unit.toUpperCase(),
        input_fee_ppk: NUT02_V3_VECTOR2_KEYS.input_fee_ppk,
      }),
    ).toThrow(/unit/i);
  });

  // The V2 (secp256k1) ASCII preimage still normalizes case; lock that in so the V3
  // strict-unit rule does not leak into V2, whose ids are live.
  test('NUT-02 V2 derivation is case-insensitive in unit and pubkey hex', () => {
    const upperUnitId = utils.deriveKeysetId(NUT02_V2_VECTOR1_KEYS.keys, {
      versionByte: 1,
      unit: NUT02_V2_VECTOR1_KEYS.unit.toUpperCase(),
      input_fee_ppk: NUT02_V2_VECTOR1_KEYS.input_fee_ppk,
      expiry: NUT02_V2_VECTOR1_KEYS.final_expiry,
    });
    expect(upperUnitId).toBe(NUT02_V2_VECTOR1_KEYS.id);

    const upperKeys = Object.fromEntries(
      Object.entries(NUT02_V2_VECTOR1_KEYS.keys).map(([k, v]) => [k, v.toUpperCase()]),
    );
    const upperKeysId = utils.deriveKeysetId(upperKeys, {
      versionByte: 1,
      unit: NUT02_V2_VECTOR1_KEYS.unit,
      input_fee_ppk: NUT02_V2_VECTOR1_KEYS.input_fee_ppk,
      expiry: NUT02_V2_VECTOR1_KEYS.final_expiry,
    });
    expect(upperKeysId).toBe(NUT02_V2_VECTOR1_KEYS.id);
  });
});

describe('test v4 encoding', () => {
  test('standard token', async () => {
    const encodedV4 = V4_TOKEN;
    const v3Token = {
      memo: 'Thank you',
      mint: 'http://localhost:3338',
      proofs: [
        {
          secret: '9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e',
          C: '038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d472126792',
          id: '00ad268c4d1f5826',
          amount: Amount.from(1),
        },
      ],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(v3Token);
    const decodedEncodedToken = utils.getDecodedToken(encoded, ['009a1f293253e41e']);
    const decodedExpectedToken = utils.getDecodedToken(encodedV4, ['009a1f293253e41e']);
    expect(decodedEncodedToken).toEqual(v3Token);
    expect(decodedExpectedToken).toEqual(decodedEncodedToken);
  });
  test('multi Id token', async () => {
    const encodedV4 =
      'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hAYWNjMTI0MzVlN2I4NDg0YzNjZjE4NTAxNDkyMThhZjkwZjcxNmE1MmJmNGE1ZWQzNDdlNDhlY2MxM2Y3NzM4OGFjWCECRFODGd5IXVW-07KaZCvuWHk3WrnnpiDhHki6SCQh88-iYWlIAK0mjE0fWCZhcIKjYWECYXN4QDEzMjNkM2Q0NzA3YTU4YWQyZTIzYWRhNGU5ZjFmNDlmNWE1YjRhYzdiNzA4ZWIwZDYxZjczOGY0ODMwN2U4ZWVhY1ghAjRWqhENhLSsdHrr2Cw7AFrKUL9Ffr1XN6RBT6w659lNo2FhAWFzeEA1NmJjYmNiYjdjYzY0MDZiM2ZhNWQ1N2QyMTc0ZjRlZmY4YjQ0MDJiMTc2OTI2ZDNhNTdkM2MzZGNiYjU5ZDU3YWNYIQJzEpxXGeWZN5qXSmJjY8MzxWyvwObQGr5G1YCCgHicY2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdA';
    const v3Token = {
      mint: 'http://localhost:3338',
      proofs: [
        {
          secret: 'acc12435e7b8484c3cf1850149218af90f716a52bf4a5ed347e48ecc13f77388',
          C: '0244538319de485d55bed3b29a642bee5879375ab9e7a620e11e48ba482421f3cf',
          id: '00ffd48b8f5ecf80',
          amount: Amount.from(1),
        },
        {
          secret: '1323d3d4707a58ad2e23ada4e9f1f49f5a5b4ac7b708eb0d61f738f48307e8ee',
          C: '023456aa110d84b4ac747aebd82c3b005aca50bf457ebd5737a4414fac3ae7d94d',
          id: '00ad268c4d1f5826',
          amount: Amount.from(2),
        },
        {
          secret: '56bcbcbb7cc6406b3fa5d57d2174f4eff8b4402b176926d3a57d3c3dcbb59d57',
          C: '0273129c5719e599379a974a626363c333c56cafc0e6d01abe46d5808280789c63',
          id: '00ad268c4d1f5826',
          amount: Amount.from(1),
        },
      ],
      unit: 'sat',
    };

    const encoded = utils.getEncodedToken(v3Token);
    const decodedEncodedToken = utils.getDecodedToken(encoded, ['009a1f293253e41e']);
    const decodedExpectedToken = utils.getDecodedToken(encodedV4, ['009a1f293253e41e']);
    expect(decodedEncodedToken).toEqual(v3Token);
    expect(decodedExpectedToken).toEqual(decodedEncodedToken);
  });
  test('bigint amount > MAX_SAFE_INTEGER roundtrips through v4 encoding', () => {
    const largeAmount = Amount.from(2n ** 53n + 1n); // 9007199254740993 — first integer above MAX_SAFE_INTEGER
    const token = {
      mint: 'http://localhost:3338',
      proofs: [
        {
          secret: '9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e',
          C: '038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d472126792',
          id: '00ad268c4d1f5826',
          amount: largeAmount,
        },
      ],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(token);
    const decoded = utils.getDecodedToken(encoded, ['009a1f293253e41e']);
    expect(decoded.proofs[0].amount.equals(largeAmount)).toBe(true);
  });
  test('getEncodedToken accepts JSON-parsed tokens and rehydrates proof amounts', () => {
    const token = {
      mint: 'http://localhost:3338',
      proofs: [
        {
          secret: '9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e',
          C: '038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d472126792',
          id: '00ad268c4d1f5826',
          amount: Amount.from(2n ** 53n + 1n),
        },
      ],
      unit: 'sat',
    };
    const parsedToken = JSON.parse(JSON.stringify(token)) as Token;

    const encoded = utils.getEncodedToken(parsedToken);
    const decoded = utils.getDecodedToken(encoded, ['009a1f293253e41e']);

    expect(decoded.proofs[0].amount.equals(token.proofs[0].amount)).toBe(true);
  });
  test('getEncodedToken does not mutate input token proof IDs', () => {
    const token = {
      mint: 'https://testnut.cashu.space',
      proofs: [
        {
          id: '01884a74bb2fc5ee6e5f958f89f9e4e6cf79241fbc9fd1012d6811b054a78beffe',
          amount: Amount.from(1),
          secret: '9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e',
          C: '02698c4e2b5f9534cd0687d87513c759790cf829aa5739184a3e3735471fbda904',
        },
      ],
      unit: 'sat',
    };
    const originalId = token.proofs[0].id;
    utils.getEncodedToken(token);
    expect(token.proofs[0].id).toBe(originalId);
  });
  test('removing DLEQ', async () => {
    const proofs = [
      {
        amount: Amount.from(1),
        C: '03ff2e729416437f9ea8d022c501ff5b309d607f98c9ab53d51cd24185b4d3e42b',
        id: '00b4cd27d8861a44',
        secret: '10216467bb33f6f079ae92349ba54fa34df99ba24572645b8b813688c74b582d',
        witness: undefined,
        dleq: {
          s: '26f44e265699d95ae2171db58257aeffe03d325e0f69da4bc95b9749358380fc',
          e: '8269767ac3f6ac368ad9ea8c05b13724ea8a58469677925aa948435685107b0d',
          r: '40ce4dbe14a1f65ae74328b5f81d83cdb3977595d78ddf01665d9aca6d450233',
        },
      },
      {
        amount: Amount.from(4),
        C: '02b457f8e1e151cd71dd3246b56d0f479ac63786e71916b46d16369cb6f78024b9',
        id: '00b4cd27d8861a44',
        secret: '1b1bc7a099a63c808c17f8ca4ede03f30d3c243ca34ec4d10a1327b7cfb3ead7',
        witness: undefined,
        dleq: {
          s: '2c23b772ce14f2d67415313e343a2a1f282edff8d5dd09f181a383b6cb6c2f7a',
          e: 'c2312f2c61ba392c24434c9c9097f397cc856841bde5786db64a2ee2e1172770',
          r: '08178fda3f9b80a5653dec563a27f79b4e697a2fcaa99d746d2b3a8d2f8d85f2',
        },
      },
      {
        amount: Amount.from(16),
        C: '03570cdf33bc832a60660b3e7d8ddb74d0dd3158e0fde5b0f607555bb7e8e9fb0f',
        id: '00b4cd27d8861a44',
        secret: '8425354533436ca7c29b34daae3aef85ab08925c810d1db4f005259d79d7f9f6',
        witness: undefined,
        dleq: {
          s: 'bd3b4dd0eddddbb52eb3372a216c13b385561a8a549c66559ece8220959ccde6',
          e: '2f03a5bdcfecfaabdf81875be3d78c14725bc960c780eac7b03c2b3c04eecdc3',
          r: '52056ba2a2410d0aa4164ac618a9ed83e3170f818fbaa140d91a95dcbd2feb2e',
        },
      },
    ];
    const encoded = utils.getEncodedToken(
      {
        mint: 'https://nofees.testnut.cashu.space',
        proofs,
        memo: 'Demo',
      },
      { removeDleq: true },
    );
    expect(encoded).toBe(
      'cashuBpGFteCJodHRwczovL25vZmVlcy50ZXN0bnV0LmNhc2h1LnNwYWNlYXVjc2F0YXSBomFpSAC0zSfYhhpEYXCDo2FhAWFzeEAxMDIxNjQ2N2JiMzNmNmYwNzlhZTkyMzQ5YmE1NGZhMzRkZjk5YmEyNDU3MjY0NWI4YjgxMzY4OGM3NGI1ODJkYWNYIQP_LnKUFkN_nqjQIsUB_1swnWB_mMmrU9Uc0kGFtNPkK6NhYQRhc3hAMWIxYmM3YTA5OWE2M2M4MDhjMTdmOGNhNGVkZTAzZjMwZDNjMjQzY2EzNGVjNGQxMGExMzI3YjdjZmIzZWFkN2FjWCECtFf44eFRzXHdMka1bQ9HmsY3hucZFrRtFjactveAJLmjYWEQYXN4QDg0MjUzNTQ1MzM0MzZjYTdjMjliMzRkYWFlM2FlZjg1YWIwODkyNWM4MTBkMWRiNGYwMDUyNTlkNzlkN2Y5ZjZhY1ghA1cM3zO8gypgZgs-fY3bdNDdMVjg_eWw9gdVW7fo6fsPYWRkRGVtbw',
    );
    expect(utils.getDecodedToken(encoded, ['009a1f293253e41e']).proofs[0].dleq).toBeUndefined();
  });
});

describe('incomplete DLEQ proofs', () => {
  const MINT = 'https://nofees.testnut.cashu.space';
  const ID = '00b4cd27d8861a44';
  const SECRET = '10216467bb33f6f079ae92349ba54fa34df99ba24572645b8b813688c74b582d';
  const C = '03ff2e729416437f9ea8d022c501ff5b309d607f98c9ab53d51cd24185b4d3e42b';
  const E = '8269767ac3f6ac368ad9ea8c05b13724ea8a58469677925aa948435685107b0d';
  const S = '26f44e265699d95ae2171db58257aeffe03d325e0f69da4bc95b9749358380fc';
  const R = '40ce4dbe14a1f65ae74328b5f81d83cdb3977595d78ddf01665d9aca6d450233';

  // Deliberately malformed: Proof.dleq requires `r`, a plain-JS caller can still omit it.
  const proofWithPartialDleq = (): Proof =>
    ({
      amount: Amount.from(1),
      id: ID,
      secret: SECRET,
      C,
      dleq: { e: E, s: S },
    }) as Proof;

  // A mint-signed DLEQ that a buggy wallet passed on without adding its own blinding factor.
  const encodeV4WithPartialDleq = (): string =>
    'cashuB' +
    encodeUint8ToBase64Url(
      encodeCBOR({
        m: MINT,
        u: 'sat',
        t: [
          {
            i: hexToBytes(ID),
            p: [
              {
                a: 1n,
                s: SECRET,
                c: hexToBytes(C),
                d: { e: hexToBytes(E), s: hexToBytes(S) },
              },
            ],
          },
        ],
      }),
    );

  test('v4 decode drops the DLEQ instead of throwing', () => {
    const decoded = utils.getDecodedToken(encodeV4WithPartialDleq(), [ID]);
    expect(decoded.proofs[0].C).toBe(C);
    expect(decoded.proofs[0].dleq).toBeUndefined();
  });

  test('decode refuses an incomplete DLEQ on a v3 keyset', () => {
    const v3Id = '02' + '5a'.repeat(32);
    const proof = { a: 1n, s: SECRET, c: hexToBytes(C), d: { e: hexToBytes(E), s: hexToBytes(S) } };
    const v4 =
      'cashuB' +
      encodeUint8ToBase64Url(
        encodeCBOR({ m: MINT, u: 'sat', t: [{ i: hexToBytes(v3Id), p: [proof] }] }),
      );
    expect(() => utils.getDecodedToken(v4, [v3Id])).toThrow(/incomplete DLEQ/);
    const v3Json =
      'cashuA' +
      encodeJsonToBase64Url({
        token: [
          {
            mint: MINT,
            proofs: [{ amount: 1, id: v3Id, secret: SECRET, C, dleq: { e: E, s: S } }],
          },
        ],
        unit: 'sat',
      });
    expect(() => utils.getDecodedToken(v3Json, [v3Id])).toThrow(/incomplete DLEQ/);
  });

  test('v4 decode keeps a complete DLEQ', () => {
    const encoded = utils.getEncodedToken({
      mint: MINT,
      proofs: [{ ...proofWithPartialDleq(), dleq: { e: E, s: S, r: R } }],
    });
    expect(utils.getDecodedToken(encoded, [ID]).proofs[0].dleq).toEqual({ e: E, s: S, r: R });
  });

  test.each(['witness', 'p2pk_e', 'spend_info'])('v3 decode reads a null %s as absent', (field) => {
    const encoded =
      'cashuA' +
      encodeJsonToBase64Url({
        token: [{ mint: MINT, proofs: [{ amount: 1, id: ID, secret: SECRET, C, [field]: null }] }],
        unit: 'sat',
      });
    expect(utils.getDecodedToken(encoded, [ID]).proofs[0]).not.toHaveProperty(field);
  });

  const v3 = (proof: object, top: object = {}, entry: object = {}) =>
    'cashuA' +
    encodeJsonToBase64Url({
      token: [
        { mint: MINT, proofs: [{ amount: 1, id: ID, secret: SECRET, C, ...proof }], ...entry },
      ],
      unit: 'sat',
      ...top,
    });

  test.each([
    ['a non-string mint', v3({}, {}, { mint: {} })],
    ['a non-string unit', v3({}, { unit: 5 })],
    ['a non-string memo', v3({}, { memo: {} })],
    ['a non-string secret', v3({ secret: 0 })],
    ['a non-string C', v3({ C: 1 })],
    ['a non-string id', v3({ id: [ID] })],
    ['a numeric witness', v3({ witness: 1 })],
    ['a non-string p2pk_e', v3({ p2pk_e: 1 })],
    ['a malformed spend_info', v3({ spend_info: { tree: 'aa' } })],
    ['a spend_info that is not a map', v3({ spend_info: 'aa' })],
    ['a spend_info with a numeric key', v3({ spend_info: { k: 1 } })],
    ['a proof that is not an object', v3({}, {}, { proofs: [0] })],
  ])('v3 decode rejects %s', (_name, encoded) => {
    expect(() => utils.getDecodedToken(encoded, [ID])).toThrow(CTSError);
  });

  test('v3 decode keeps a parsed witness and a well-formed spend_info', () => {
    const witness = { signatures: ['aa'] };
    const spend_info = { k: 'aa', tree: ['bb'] };
    const [proof] = utils.getDecodedToken(v3({ witness, spend_info }), [ID]).proofs;
    expect(proof.witness).toEqual(witness);
    expect(proof.spend_info).toEqual(spend_info);
  });

  test('v3 decode reads an empty witness or p2pk_e as absent', () => {
    const [proof] = utils.getDecodedToken(v3({ witness: '', p2pk_e: '' }), [ID]).proofs;
    expect(proof).not.toHaveProperty('witness');
    expect(proof).not.toHaveProperty('p2pk_e');
  });

  test('v3 decode reads null spend_info fields as absent and drops unknown ones', () => {
    const spend_info = { k: 'aa', E: null, tree: null, extra: 0 };
    const [proof] = utils.getDecodedToken(v3({ spend_info }), [ID]).proofs;
    expect(proof.spend_info).toEqual({ k: 'aa' });
    expect(proof.spend_info).not.toHaveProperty('E');
  });

  test('v3 decode drops a DLEQ with a non-string field', () => {
    const decoded = utils.getDecodedToken(v3({ dleq: { e: 1, s: S, r: R } }), [ID]);
    expect(decoded.proofs[0].dleq).toBeUndefined();
  });

  test('v3 decode drops the DLEQ', () => {
    const encoded =
      'cashuA' +
      encodeJsonToBase64Url({
        token: [
          { mint: MINT, proofs: [{ amount: 1, id: ID, secret: SECRET, C, dleq: { e: E, s: S } }] },
        ],
        unit: 'sat',
      });
    const decoded = utils.getDecodedToken(encoded, [ID]);
    expect(decoded.proofs[0].C).toBe(C);
    expect(decoded.proofs[0].dleq).toBeUndefined();
  });

  test('decode reports a wrong-typed byte field instead of a raw TypeError', () => {
    // Same crash class as an omitted `r`: any CBOR type can land in any field.
    const encoded =
      'cashuB' +
      encodeUint8ToBase64Url(
        encodeCBOR({
          m: MINT,
          u: 'sat',
          t: [
            {
              i: hexToBytes(ID),
              p: [
                {
                  a: 1n,
                  s: SECRET,
                  c: hexToBytes(C),
                  d: { e: hexToBytes(E), s: hexToBytes(S), r: 42n },
                },
              ],
            },
          ],
        }),
      );
    expect(() => utils.getDecodedToken(encoded, [ID])).toThrow(CTSError);
    expect(() => utils.getDecodedToken(encoded, [ID])).toThrow(
      'dleq r must be a non-empty byte string',
    );
  });

  test('encoding refuses to emit a DLEQ without its blinding factor', () => {
    const token: Token = { mint: MINT, proofs: [proofWithPartialDleq()] };
    expect(() => utils.getEncodedToken(token)).toThrow('Missing blinding factor');
    expect(() => utils.getEncodedTokenBinary(token)).toThrow('Missing blinding factor');
  });

  test('stripping the DLEQ makes an otherwise unencodable token encodable', () => {
    const token: Token = { mint: MINT, proofs: [proofWithPartialDleq()] };
    expect(() => utils.getEncodedToken(token, { removeDleq: true })).not.toThrow();
  });
});

describe('test deriveKeysetId edge cases', () => {
  // v3 (BLS) keysets folded case 2 into the case 1 unit-required branch and rewrote the
  // throw to interpolate the version byte. Cover both paths against the shared guard.
  test('throws when versionByte 1 is requested without a unit', () => {
    expect(() => utils.deriveKeysetId({ 1: 'deadbeef' }, { versionByte: 1, unit: '' })).toThrow(
      /version 01: unit is required/,
    );
  });

  test('throws when versionByte 2 is requested without a unit', () => {
    expect(() => utils.deriveKeysetId({ 1: 'deadbeef' }, { versionByte: 2, unit: '' })).toThrow(
      /version 02: unit is required/,
    );
  });
});

describe('test mapShortKeysetIds edge cases', () => {
  test('forward-compat: prefix-resolves a 0x03-prefixed short ID', () => {
    // Short-ID prefix-match is version-agnostic for modern hex IDs (v1+). v0 is the only
    // short-form outlier and is handled separately. This is the inverse of the strict KDF
    // dispatch in `getDerivationKind` — see `isBlsKeyset` docstring for the design rationale.
    const fullId = '03' + 'ab'.repeat(32); // 66 chars, 0x03-prefixed
    const shortId = fullId.slice(0, 16);
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [
        {
          amount: Amount.from(1),
          C: '038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d472126792',
          id: shortId,
          secret: '9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e',
        },
      ],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(token);
    const decoded = utils.getDecodedToken(encoded, [fullId]);
    expect(decoded.proofs[0].id).toBe(fullId);
  });
});

describe('test output selection', () => {
  test('hasCorrespondingKey accepts AmountLike', () => {
    expect(utils.hasCorrespondingKey('8', keys)).toBe(true);
    expect(utils.hasCorrespondingKey(Amount.from(3), keys)).toBe(false);
  });

  test('hasCorrespondingKey counts own denominations only', () => {
    Object.defineProperty(Object.prototype, '3', { value: 'inherited', configurable: true });
    try {
      expect(utils.hasCorrespondingKey(3, keys)).toBe(false);
      expect(utils.hasCorrespondingKey(8, keys)).toBe(true);
    } finally {
      Reflect.deleteProperty(Object.prototype, '3');
    }
  });
});
describe('test zero-knowledge utilities', () => {
  // create private public key pair
  const privkey = hexToBytes('1'.padStart(64, '0'));
  const pubkey = pointFromBytes(getPubKeyFromPrivKey(privkey));

  // make up a secret
  const fakeSecret = new TextEncoder().encode('fakeSecret');
  // make up blinding factor
  const r = hexToNumber('123456'.padStart(64, '0'));
  // blind secret
  const fakeBlindedMessage = blindMessage(fakeSecret, '009a1f293253e41e', r);
  // construct DLEQ
  const fakeDleq = createDLEQProof(fakeBlindedMessage.B_, privkey);
  // blind signature
  const fakeBlindSignature = createBlindSignature(fakeBlindedMessage.B_, privkey, '00');
  // unblind
  const unblinded = constructUnblindedSignature(fakeBlindSignature, r, fakeSecret, pubkey);
  // construct Proof directly (amount = 1, matching keyset key in tests below)
  const serializedProof: Proof = {
    id: unblinded.id,
    amount: Amount.from(1),
    C: unblinded.C.toHex(true),
    secret: new TextDecoder().decode(unblinded.secret),
    dleq: {
      r: numberToHexPadded64(r),
      e: bytesToHex(fakeDleq.e),
      s: bytesToHex(fakeDleq.s),
    },
  };

  // First error for a single proof, or undefined when the mint signature holds.
  const firstError = async (
    proof: Proof,
    keyset: { id: string; unit: string; keys: Record<string, string> },
    opts?: { requireDleq?: boolean },
  ) => {
    const r = await verifyMintSignatures([proof], () => keyset, opts);
    expect(r.valid.length + r.invalid.length).toBe(1);
    return r.invalid[0]?.error;
  };

  test('has valid dleq', async () => {
    const keyset = { id: '00', unit: 'sat', keys: { [1]: pubkey.toHex(true) } };
    expect(await firstError(serializedProof, keyset)).toBeUndefined();
  });
  test('has valid dleq with no matching key', async () => {
    const keyset = { id: '00', unit: 'sat', keys: { [2]: pubkey.toHex(true) } };
    expect((await firstError(serializedProof, keyset))?.message).toMatch(
      /Undefined key for amount/,
    );
  });
  test('names key loading when the keyset is keyless', async () => {
    const keylessKeyset = { id: '00bd033559de27d0', unit: 'sat', keys: {} };
    expect((await firstError(serializedProof, keylessKeyset))?.message).toBe(
      'No keys loaded for keyset 00bd033559de27d0',
    );
  });
  test('a keyset lookup that throws a non-Error is reported with its text', async () => {
    const { invalid } = await verifyMintSignatures([serializedProof], () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw 'lookup offline';
    });
    expect(invalid[0].error.message).toBe('lookup offline');
  });
  test('a keyset lookup that throws is reported, not thrown', async () => {
    const { invalid } = await verifyMintSignatures([serializedProof], () => {
      throw new Error('not in this wallet');
    });
    expect(invalid[0].error.message).toBe('not in this wallet');
  });
  describe.skipIf(!V4_ENABLED)('v4 (BLS) proof signature verification', () => {
    // v4 proofs carry point secrets, so C is signed over the point's own Y. The
    // primitive's Nutshell vector is pinned in the curve_bls tests instead.
    const v4Id = '03ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d';
    const v4Secret = bytesToHex(secp256k1.getPublicKey(hexToBytes('11'.repeat(32)), true));
    // K2 = a * G2 with a=2 (compressed G2, 192 hex); C = a * Y
    const aBytes = hexToBytes('0'.repeat(63) + '2');
    const v4C = hashToCurveBls(new TextEncoder().encode(v4Secret)).multiply(2n).toHex(true);
    const v4K2 = bytesToHex(getG2PubKeyFromPrivKey(aBytes));
    const v4Proof: Proof = { amount: Amount.from(1), id: v4Id, secret: v4Secret, C: v4C };

    test('valid for a v4 proof whose pairing equality holds', async () => {
      const keyset = { id: v4Id, unit: 'sat', keys: { [1]: v4K2 } };
      expect(await firstError(v4Proof, keyset)).toBeUndefined();
    });

    test('invalid for a v4 proof with tampered C', async () => {
      const tampered = v4C.slice(0, v4C.length - 2) + (v4C.slice(-2) === 'aa' ? 'bb' : 'aa');
      const keyset = { id: v4Id, unit: 'sat', keys: { [1]: v4K2 } };
      expect((await firstError({ ...v4Proof, C: tampered }, keyset))?.message).toMatch(
        /invalid mint signature/,
      );
    });

    test('names a missing key for amount in a v4 keyset', async () => {
      const keyset = { id: v4Id, unit: 'sat', keys: { [1]: v4K2 } };
      expect((await firstError({ ...v4Proof, amount: Amount.from(2) }, keyset))?.message).toMatch(
        /Undefined key for amount/,
      );
    });

    test('a malformed amount on a v4 proof is one invalid entry', async () => {
      const keyset = { id: v4Id, unit: 'sat', keys: { [1]: v4K2 } };
      const bad = { ...v4Proof, amount: 'x' } as unknown as Proof;
      const { valid, invalid } = await verifyMintSignatures([v4Proof, bad], () => keyset);
      expect(valid).toEqual([v4Proof]);
      expect(invalid.map((i) => i.proof)).toEqual([bad]);
      expect(invalid[0].error.message).toMatch(/Invalid amount x/);
    });

    test('an abort between v4 slices rejects', async () => {
      const keyset = { id: v4Id, unit: 'sat', keys: { [1]: v4K2 } };
      const ac = new AbortController();
      const many = Array.from({ length: 6 }, () => v4Proof);
      await expect(
        verifyMintSignatures(many, () => keyset, {
          chunkSize: 2,
          signal: ac.signal,
          onProgress: () => ac.abort(),
        }),
      ).rejects.toBeInstanceOf(CTSError);
    });

    test('invalid when v4 keyset key is malformed (mirrors secp behaviour)', async () => {
      // Wrong length (66 hex would be a secp point); pointFromHexG2 throws inside try/catch.
      const keyset = { id: v4Id, unit: 'sat', keys: { [1]: '00'.repeat(33) } };
      expect((await firstError(v4Proof, keyset))?.message).toMatch(/invalid mint signature/);
    });

    test('verifyReceivedProofs rejects a v4 proof with an uncompressed G1 C', async () => {
      const keyset = { id: v4Id, unit: 'sat', keys: { [1]: v4K2 } };
      const uncompressedC = hashToCurveBls(new TextEncoder().encode(v4Secret))
        .multiply(2n)
        .toHex(false);
      expect(uncompressedC).toHaveLength(192);
      const { valid, invalid } = await utils.verifyReceivedProofs(
        [{ ...v4Proof, C: uncompressedC }],
        () => keyset,
      );
      expect(valid).toHaveLength(0);
      expect(invalid).toHaveLength(1);
    });

    test('verifyReceivedProofs rejects a v4 proof when keyset K2 is uncompressed G2', async () => {
      const uncompressedK2 = bytesToHex(pointFromHexG2(v4K2).toBytes(false));
      expect(uncompressedK2).toHaveLength(384);
      const keyset = { id: v4Id, unit: 'sat', keys: { [1]: uncompressedK2 } };
      const { valid, invalid } = await utils.verifyReceivedProofs([v4Proof], () => keyset);
      expect(valid).toHaveLength(0);
      expect(invalid).toHaveLength(1);
    });
  });

  describe('default (NUT-12 verify-if-present)', () => {
    const keyset = { id: '00', unit: 'sat', keys: { [1]: pubkey.toHex(true) } };

    test('valid when no DLEQ is present (spec default)', async () => {
      const { dleq, ...proofNoDleq } = serializedProof;
      void dleq;
      expect(await firstError(proofNoDleq, keyset)).toBeUndefined();
    });

    test('valid for a valid DLEQ', async () => {
      expect(await firstError(serializedProof, keyset)).toBeUndefined();
    });

    test('invalid for a DLEQ that carries no blinding factor', async () => {
      const { r, ...partial } = serializedProof.dleq!;
      void r;
      // Deliberately malformed, as above.
      const proof = { ...serializedProof, dleq: partial } as Proof;
      expect((await firstError(proof, keyset))?.message).toMatch(/invalid DLEQ/);
    });

    test('invalid for a tampered DLEQ', async () => {
      const tampered: Proof = {
        ...serializedProof,
        dleq: { ...serializedProof.dleq!, e: '00'.repeat(32) },
      };
      expect((await firstError(tampered, keyset))?.message).toMatch(/invalid DLEQ/);
    });

    test('names the key when DLEQ is present but no matching keyset key', async () => {
      const wrongKeyset = { id: '00', unit: 'sat', keys: { [2]: pubkey.toHex(true) } };
      expect((await firstError(serializedProof, wrongKeyset))?.message).toMatch(
        /Undefined key for amount/,
      );
    });

    test('bad amount is reported even when DLEQ is absent (amount check is unbypassable)', async () => {
      const { dleq, ...proofNoDleq } = serializedProof;
      void dleq;
      const wrongKeyset = { id: '00', unit: 'sat', keys: { [2]: pubkey.toHex(true) } };
      expect((await firstError(proofNoDleq, wrongKeyset))?.message).toMatch(
        /Undefined key for amount 1 in keyset 00/,
      );
    });
  });

  describe('requireDleq: true (opt-in strict)', () => {
    const keyset = { id: '00', unit: 'sat', keys: { [1]: pubkey.toHex(true) } };

    test('the old option name is refused, not ignored', async () => {
      const old = { require: true } as { requireDleq?: boolean };
      await expect(verifyMintSignatures([serializedProof], () => keyset, old)).rejects.toThrow(
        'now requireDleq',
      );
    });

    test('invalid when no DLEQ is present (above-spec strict policy)', async () => {
      const { dleq, ...proofNoDleq } = serializedProof;
      void dleq;
      expect((await firstError(proofNoDleq, keyset, { requireDleq: true }))?.message).toMatch(
        /invalid or missing DLEQ/,
      );
    });

    test('valid for a valid DLEQ (same as default)', async () => {
      expect(await firstError(serializedProof, keyset, { requireDleq: true })).toBeUndefined();
    });

    test('chunks and reports progress over a large batch', async () => {
      const seen: number[] = [];
      const many = Array.from({ length: 70 }, () => serializedProof);
      const { valid, invalid } = await verifyMintSignatures(many, () => keyset, {
        onProgress: (done) => seen.push(done),
      });
      expect(valid).toHaveLength(70);
      expect(invalid).toHaveLength(0);
      // yields on the time budget, so the steps vary; progress is monotonic and completes
      expect(seen.length).toBeGreaterThan(1);
      expect(seen.every((d, i) => i === 0 || d >= seen[i - 1])).toBe(true);
      expect(seen[seen.length - 1]).toBe(70);
    });

    test.each(['throwing', 'rejecting'])('a %s onProgress is contained', async (mode) => {
      const fail = () => {
        throw new Error('progress boom');
      };
      const { valid } = await verifyMintSignatures([serializedProof], () => keyset, {
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async-callback tolerance is what's under test
        onProgress: mode === 'throwing' ? fail : async () => fail(),
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(valid).toHaveLength(1);
    });
  });

  describe('verifyReceivedProofs', () => {
    test.each([NaN, Infinity, -1])('rejects budgetMs %s before verifying', async (budgetMs) => {
      for (const verify of [utils.verifyReceivedProofs, utils.verifyMintSignatures]) {
        await expect(verify([serializedProof], () => secpKeyset, { budgetMs })).rejects.toThrow(
          'budgetMs',
        );
      }
    });

    test.each([NaN, Infinity, 0, -1, 1.5])('rejects chunkSize %s', async (chunkSize) => {
      await expect(
        utils.verifyReceivedProofs([serializedProof], () => secpKeyset, { chunkSize }),
      ).rejects.toThrow('chunkSize');
    });

    test('reports malformed amounts without losing other proofs or their order', async () => {
      const bad = { ...serializedProof, amount: 'bad' };
      for (const verify of [utils.verifyReceivedProofs, utils.verifyMintSignatures]) {
        const result = await verify([serializedProof, bad, serializedProof], () => secpKeyset, {
          chunkSize: 2,
        });
        expect(result.valid).toEqual([serializedProof, serializedProof]);
        expect(result.valid[0]).toBe(serializedProof);
        expect(result.invalid).toHaveLength(1);
        expect(result.invalid[0].proof).toBe(bad);
        expect(result.invalid[0].error).toBeInstanceOf(CTSError);
        expect(result.invalid[0].error.message).toMatch(/amount bad.*keyset 00/);
      }
    });

    test.each([
      ['an array id', { id: ['00'] }],
      ['a numeric secret', { secret: 0 }],
      ['a missing C', { C: undefined }],
    ])('reports a proof with %s as invalid', async (_name, field) => {
      const bad = { ...serializedProof, ...field } as unknown as typeof serializedProof;
      for (const verify of [utils.verifyReceivedProofs, utils.verifyMintSignatures]) {
        const result = await verify([serializedProof, bad], () => secpKeyset);
        expect(result.valid).toEqual([serializedProof]);
        expect(result.invalid).toHaveLength(1);
        expect(result.invalid[0].proof).toBe(bad);
        expect(result.invalid[0].error.message).toMatch(/string id, secret and C/);
      }
    });

    test.each([0, null, 'proof'])('reports %j in place of a proof as invalid', async (bad) => {
      const proofs = [bad as unknown as typeof serializedProof, serializedProof];
      const seen: number[] = [];
      const result = await utils.verifyReceivedProofs(proofs, () => secpKeyset, {
        onProgress: (done) => seen.push(done),
      });
      expect(result.valid).toEqual([serializedProof]);
      expect(result.invalid[0].error).toBeInstanceOf(CTSError);
      expect(seen[seen.length - 1]).toBe(2);
    });

    test('reports an amount that cannot be printed as invalid', async () => {
      const bad = { ...serializedProof, amount: Object.create(null) as number };
      const result = await utils.verifyReceivedProofs([bad], () => secpKeyset);
      expect(result.invalid[0].error.message).toMatch(/Invalid amount object/);
    });

    // First error of a receive, or undefined when every proof passes.
    const receiveError = async (...args: Parameters<typeof utils.verifyReceivedProofs>) => {
      const r = await utils.verifyReceivedProofs(...args);
      expect(r.valid.length + r.invalid.length).toBe(args[0].length);
      return r.invalid[0]?.error;
    };

    const secpKeyset = { id: '00', unit: 'sat', keys: { [1]: pubkey.toHex(true) } };

    test('accepts a single valid v0/v1/v2 proof (requireDleq=true)', async () => {
      const getKeyset = () => secpKeyset;
      await expect(
        receiveError([serializedProof], getKeyset, { requireDleq: true }),
      ).resolves.toBeUndefined();
    });

    test('rejects a missing-DLEQ v0/v1/v2 proof under requireDleq=true (names offender)', async () => {
      const { dleq, ...noDleq } = serializedProof;
      void dleq;
      const getKeyset = () => secpKeyset;
      await expect(receiveError([noDleq], getKeyset, { requireDleq: true })).resolves.toMatchObject(
        {
          message: expect.stringMatching(/invalid or missing DLEQ.*keyset 00/),
        },
      );
    });

    test('rejects a v0/v1/v2 proof whose amount is not in the keyset, even with no DLEQ', async () => {
      const { dleq, ...noDleq } = serializedProof;
      void dleq;
      const tampered = { ...noDleq, amount: Amount.from(3) };
      const getKeyset = () => secpKeyset;
      await expect(receiveError([tampered], getKeyset)).resolves.toMatchObject({
        message: expect.stringMatching(/Undefined key for amount 3 in keyset 00/),
      });
    });

    test('verifies a batch at the proof-count cap but refuses one above it', async () => {
      const { dleq, ...noDleq } = serializedProof;
      void dleq;
      const getKeyset = () => secpKeyset;
      const capacity = Array.from({ length: 10_000 }, () => noDleq);
      await expect(receiveError(capacity, getKeyset)).resolves.toBeUndefined();
      await expect(receiveError([...capacity, noDleq], getKeyset)).rejects.toThrow(
        /too many proofs/i,
      );
    });

    describe.skipIf(!V4_ENABLED)('v4 BLS batches', () => {
      // Point secret with C = a * Y, the only shape a v4 keyset accepts.
      const v4Id = '03ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d';
      const pointSecret = (n: number) =>
        bytesToHex(secp256k1.getPublicKey(hexToBytes(n.toString(16).padStart(64, '0')), true));
      const v4Secret = pointSecret(17);
      const v4C = hashToCurveBls(new TextEncoder().encode(v4Secret)).multiply(2n).toHex(true);
      const v4K2 = bytesToHex(getG2PubKeyFromPrivKey(hexToBytes('0'.repeat(63) + '2')));
      const v4Proof: Proof = {
        amount: Amount.from(1),
        id: v4Id,
        secret: v4Secret,
        C: v4C,
      };
      const v4Keyset = { id: v4Id, unit: 'sat', keys: { [1]: v4K2 } };

      test('single v4 proof verifies via direct pairing', async () => {
        await expect(receiveError([v4Proof], () => v4Keyset)).resolves.toBeUndefined();
      });

      test('mixed-denomination v4 batch verifies in one pairing', async () => {
        // Same mint key (a=2), different secrets + amounts → realistic mixed-denomination receive.
        const aBytes = hexToBytes('0'.repeat(63) + '2');
        const K2hex = bytesToHex(getG2PubKeyFromPrivKey(aBytes));
        const makeProof = (amount: bigint, secret: string, r: bigint): Proof => {
          const s = new TextEncoder().encode(secret);
          const { B_ } = blindMessageBls(s, r);
          const { C_ } = createBlindSignatureBls(B_, aBytes, v4Id);
          const C = unblindSignatureBls(C_, r);
          return {
            amount: Amount.from(amount),
            id: v4Id,
            secret,
            C: bytesToHex(C.toBytes(true)),
          };
        };
        const keyset = {
          id: v4Id,
          unit: 'sat',
          keys: { [1]: K2hex, [2]: K2hex, [4]: K2hex, [8]: K2hex, [16]: K2hex },
        };
        const proofs = [
          makeProof(1n, pointSecret(1), 7n),
          makeProof(2n, pointSecret(2), 11n),
          makeProof(4n, pointSecret(3), 13n),
          makeProof(8n, pointSecret(4), 17n),
          makeProof(16n, pointSecret(5), 19n),
        ];
        await expect(receiveError(proofs, () => keyset)).resolves.toBeUndefined();
      });

      test('tampered C in a 5-proof v4 batch is rejected and offender named', async () => {
        const aBytes = hexToBytes('0'.repeat(63) + '2');
        const K2hex = bytesToHex(getG2PubKeyFromPrivKey(aBytes));
        const makeProof = (amount: bigint, secret: string, r: bigint): Proof => {
          const s = new TextEncoder().encode(secret);
          const { B_ } = blindMessageBls(s, r);
          const { C_ } = createBlindSignatureBls(B_, aBytes, v4Id);
          const C = unblindSignatureBls(C_, r);
          return {
            amount: Amount.from(amount),
            id: v4Id,
            secret,
            C: bytesToHex(C.toBytes(true)),
          };
        };
        const keyset = {
          id: v4Id,
          unit: 'sat',
          keys: { [1]: K2hex, [2]: K2hex, [4]: K2hex, [8]: K2hex, [16]: K2hex },
        };
        const good = [
          makeProof(1n, pointSecret(1), 7n),
          makeProof(2n, pointSecret(2), 11n),
          makeProof(4n, pointSecret(3), 13n),
          makeProof(8n, pointSecret(4), 17n),
          makeProof(16n, pointSecret(5), 19n),
        ];
        // Replace the C on the third proof with the first proof's C — keeps it on-curve
        // (so parseHex doesn't throw) but breaks pairing equality for that secret.
        const tampered = good.map((p, i) => (i === 2 ? { ...p, C: good[0].C } : p));
        await expect(receiveError(tampered, () => keyset)).resolves.toMatchObject({
          message: expect.stringMatching(/invalid mint signature.*amount 4/),
        });
      });

      test('mixed-curve token: v0/v1/v2 path runs DLEQ, v4 path runs pairing', async () => {
        const getKeyset = (id: string) => (id === v4Id ? v4Keyset : secpKeyset);
        await expect(receiveError([serializedProof, v4Proof], getKeyset)).resolves.toBeUndefined();
      });

      test('v4 proof with malformed C surfaces offender id in error', async () => {
        const bad: Proof = { ...v4Proof, C: 'gg'.repeat(48) };
        await expect(receiveError([bad], () => v4Keyset)).resolves.toMatchObject({
          message: expect.stringMatching(new RegExp(`invalid mint signature.*keyset ${v4Id}`)),
        });
      });

      test('v4 receive rejects a signature-valid secret that is not a secp point', async () => {
        const secret = `02${'ff'.repeat(32)}`;
        const bad: Proof = {
          ...v4Proof,
          secret,
          C: hashToCurveBls(new TextEncoder().encode(secret)).multiply(2n).toHex(true),
        };
        await expect(receiveError([bad], () => v4Keyset)).resolves.toMatchObject({
          message: expect.stringMatching(new RegExp(`invalid mint signature.*keyset ${v4Id}`)),
        });
      });

      // Regression: a v4-prefixed keyset whose pubkey is actually a 33-byte secp key used to
      // escape as an unhandled throw because only the G1 parse was wrapped.
      test('v4-prefixed keyset with a non-G2 pubkey throws CTSError, not an unhandled error', async () => {
        const secpPubHex = pubkey.toHex(true); // 33-byte / 66-hex secp key
        const hostileKeyset = { id: v4Id, unit: 'sat', keys: { [1]: secpPubHex } };
        await expect(receiveError([v4Proof], () => hostileKeyset)).resolves.toMatchObject({
          message: expect.stringMatching(new RegExp(`invalid mint signature.*keyset ${v4Id}`)),
        });
        await expect(receiveError([v4Proof], () => hostileKeyset)).resolves.toBeInstanceOf(
          CTSError,
        );
      });

      test('v4 proof with truncated K2 hex throws CTSError, not an unhandled error', async () => {
        const truncatedKeyset = {
          id: v4Id,
          unit: 'sat',
          keys: { [1]: v4K2.slice(0, -2) }, // chop one byte off the 96-byte G2 encoding
        };
        await expect(receiveError([v4Proof], () => truncatedKeyset)).resolves.toBeInstanceOf(
          CTSError,
        );
      });

      test('requireDleq does not change the wording of a v4 failure', async () => {
        const tampered: Proof = {
          ...v4Proof,
          C: v4C.slice(0, -2) + (v4C.endsWith('aa') ? 'bb' : 'aa'),
        };
        await expect(
          receiveError([tampered], () => v4Keyset, { requireDleq: true }),
        ).resolves.toMatchObject({ message: expect.stringMatching(/invalid mint signature/) });
      });
    });
  });
});

describe('test raw tokens', () => {
  const token: Token = {
    mint: 'http://localhost:3338',
    proofs: [
      {
        id: '00ad268c4d1f5826',
        amount: Amount.from(1),
        secret: '9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e',
        C: '038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d472126792',
      },
    ],
    memo: 'Thank you',
    unit: 'sat',
  };

  test('bytes to token', async () => {
    const expectedBytes = hexToBytes(
      '6372617742a4617481a261694800ad268c4d1f5826617081a3616101617378403961366462623834376264323332626137366462306466313937323136623239643362386363313435353363643237383237666331636339343266656462346561635821038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d4721267926164695468616e6b20796f75616d75687474703a2f2f6c6f63616c686f73743a33333338617563736174',
    );

    const decodedToken = utils.getDecodedTokenBinary(expectedBytes, []);
    expect(decodedToken).toEqual(token);
  });

  test('token to bytes', async () => {
    const bytes = utils.getEncodedTokenBinary(token);
    const decodedToken = utils.getDecodedTokenBinary(bytes, []);
    expect(decodedToken).toEqual(token);
  });

  test('getEncodedTokenBinary accepts JSON-parsed tokens and rehydrates proof amounts', async () => {
    const parsedToken = JSON.parse(JSON.stringify(token)) as Token;

    const bytes = utils.getEncodedTokenBinary(parsedToken);
    const decodedToken = utils.getDecodedTokenBinary(bytes, []);

    expect(decodedToken).toEqual(token);
  });

  test.each(['__proto__', 'constructor', 'toString', 'zzzz'])(
    'getEncodedTokenBinary rejects non-hex keyset id %s',
    (id) => {
      const badToken = { ...token, proofs: token.proofs.map((p) => ({ ...p, id })) };

      expect(() => utils.getEncodedTokenBinary(badToken)).toThrow(CTSError);
    },
  );
});

describe('getDecodedTokenBinary short keyset ID resolution', () => {
  const fullV2Id = NUT02_V2_VECTOR1_KEYS.id;
  const shortId = fullV2Id.slice(0, 16);

  // The binary encoder writes the id as given, so a 16-char id yields a short-form token.
  function encodeBinaryToken(id: string): Uint8Array {
    return utils.getEncodedTokenBinary({
      mint: 'http://localhost:3338',
      unit: 'sat',
      proofs: [{ id, amount: Amount.from(1), secret: 'abc', C: '02' + '00'.repeat(32) }],
    });
  }

  test('resolves an 8-byte short keyset ID to the full ID', async () => {
    const decoded = utils.getDecodedTokenBinary(encodeBinaryToken(shortId), [fullV2Id]);
    expect(decoded.proofs[0].id).toBe(fullV2Id);
  });

  test('throws when a short keyset ID has no keysets to map to', async () => {
    expect(() => utils.getDecodedTokenBinary(encodeBinaryToken(shortId), [])).toThrow(
      /Short keyset ID .* cannot be resolved/,
    );
  });

  test('throws when a short keyset ID is ambiguous', async () => {
    const sibling = shortId + 'ff'.repeat(25);
    expect(() =>
      utils.getDecodedTokenBinary(encodeBinaryToken(shortId), [fullV2Id, sibling]),
    ).toThrow(/ambiguous/);
  });

  test('throws a CTSError when keysetIds is missing or not an array', async () => {
    const bytes = encodeBinaryToken(shortId);
    // @ts-expect-error pre-v5 single-argument call
    expect(() => utils.getDecodedTokenBinary(bytes)).toThrow(/requires keysetIds/);
    // @ts-expect-error a single id instead of a list
    expect(() => utils.getDecodedTokenBinary(bytes, fullV2Id)).toThrow(/requires keysetIds/);
  });

  test('passes a v0 (8-byte full-form) keyset ID through unchanged', async () => {
    const v0Id = '00' + 'ab'.repeat(7);
    const decoded = utils.getDecodedTokenBinary(encodeBinaryToken(v0Id), [fullV2Id]);
    expect(decoded.proofs[0].id).toBe(v0Id);
  });

  test('round-trips a full keyset ID through getEncodedTokenBinary unchanged', async () => {
    const decoded = utils.getDecodedTokenBinary(encodeBinaryToken(fullV2Id), [fullV2Id]);
    expect(decoded.proofs[0].id).toBe(fullV2Id);
  });
});

describe('test deprecated base64 keyset id derivation', () => {
  test('derives expected MiniBits base64 keyset id from known keys', async () => {
    // Reference from https://mint.minibits.cash/Bitcoin/v1/keys/9mlfd5vCzgGl
    const keys = {
      '1': '037de920102afb5f25c26dc48a152a73159c6b7202f08b4c603c29714f4d01b543',
      '2': '026a1d80a1ccbff4b8db701c507b8b47e50039a795f7846de57d45926689a14a0b',
      '4': '03e5700269c327ab1ce7d07a353b245345a6fca05ebe7eee9906f0d2017d5890c8',
      '8': '03294a57af75fdf601369d9bcc1dde4e95f32b9fb03658f2e52d952c374407e31b',
      '16': '02aec3e9ec63ca66d275c399e1d6c92cc65fcccc68e8add9c458dfba97da4c9c04',
      '32': '037f768ec409af30e7c61ac64348582f25007b7965a407aba3b3855a35323a246f',
      '64': '035c8392ed5aa93e46373940f2fbf114904f2bd173376d8b90f786f23e93f2ea84',
      '128': '02036837713ba7be203e70ef344f2487b60e75b9869c652e7c283e80a1d54794df',
      '256': '03d6f059d9e1592b7892b29e2e71aa0a49e959deb00163bccfcc205100fbf32633',
      '512': '02bf1021a830bd4c0ae0a1523464c96e142973661070f1de428da4122aa6f69493',
      '1024': '02381a31b2de8b948d4ff78926c55d8979923f8f9bf2468651034f5c9b7f475821',
      '2048': '03f5b5ee9f4163abf9268fe2c0da03876edde13ac3811c36b615fc991acc0eebbc',
      '4096': '022e578fb6d291c19957861b15891b49657f51a81efddf81084bab738d8a56f14b',
      '8192': '0337a766afcedfc3ef727ec445d43748540b51370f501cfcfccfecc6f238590267',
      '16384': '02828f0d67d469b668496fbd86f26d9f9a844b27a20e447f78470600747aa2b00e',
      '32768': '02ed1a744615151144e59ee14e7ba38406097144e14f6e764ac0f0bb0acf515564',
      '65536': '025b95bf15abb982ed543ab0b6942271fe2d223d2494aceb6bf7377afc4aa27ea6',
      '131072': '03fd2d6012632f5e130b0233205e80a1caeb02ccc41718bc895b8c99a265ea3dbf',
      '262144': '024660de13c4090cfa9d7a17e4d874ae15a29e3bfda53eeadb3e534d7c1a74eafa',
      '524288': '035c291c286bb5f24caa3ff739e619938a5b788d1090824c3b8e6baca8f13e4da1',
      '1048576': '0380ba32670b40f013b2bfacb5a37e7a6bbae2f2efb62dff741f02af311fbdb3ff',
      '2097152': '03dd0bfe20cdeccfa37c1f26ce312d1b1c539bcb1d12ab451d80370d274a3641b6',
      '4194304': '03de35c81c6ca87a49c9bcff121f2509263220686578b1fca47f20c574fa150b39',
      '8388608': '02e0c794288db2d1e9af61503ed830c7e5055b643724815d528d4c3021ea1559bb',
      '16777216': '035125f7a7c72f10ec61fb47f8178ca5e0aec47de7cf75612bd250a56c7ad37ead',
      '33554432': '03c7001d3af9ea3b6e20f36ec48edd91e966abba65ee3bd9a281eddfb53a521a53',
      '67108864': '02a64da5b912a21a7e2c3300c2648325c53ca778bf4d0b9622a1c7780d4dc0cffb',
      '134217728': '03950615088289af7ad9ad4aa426147417f05ab7ce6804227d351b24edae9832b1',
      '268435456': '0354f09d1f4a3606a31646201d6f313f7b531e1cf957b8ce90ca73e32799388204',
      '536870912': '02d2a5f0b70548aeeaf971c4da7bcf208b601a30152ae2450caedcea27bb1d8e21',
      '1073741824': '035f306eea76978d0270168bd6b8497cce8aef13bcc144fc36c2fb48a8aab66b06',
      '2147483648': '037a7f635fc3256de40c5fb8a2f1879ca449df0f4bd95852eea1169a83922c7788',
      '4294967296': '03f0dda240e992ff12b4b3de9e483280d53be0c85d02738e85f9b6b0ef085f8f10',
      '8589934592': '020cfe88a9fa3f40c1cffb951f58b2281e5a7926e2c8aa6341b24ab8fcf331cc3b',
      '17179869184': '02ba136d0643cb72af7120e769b8667870ad759cf5cfe4ca6a1f90ace342492a74',
      '34359738368': '03b73e27456513de3aa6f6eca6db70f1c91cfb5121647780fc6e4a9a8be42b7b87',
      '68719476736': '030ed205b00155ccf5e957761d04d01eb2491020e6dd7e512acb05914aaff8a5d1',
      '137438953472': '0392ba4f30272282bb82bb3ffe4f46b6d509212105eb16da909c10ab6eee960a9c',
      '274877906944': '031f3062051ee54583104bf7655952d8b5996ae0733b82a579fb97be7cd9be60c4',
      '549755813888': '0365aa156544baee813dd6f3cd679e2e64e7789a650d2228d17c2e4040d8824571',
      '1099511627776': '0366482f5a25e7b628131a7f39283e0309dca82658357b5b6ea7c03518710c3e68',
      '2199023255552': '02b59efb3b9431a7e121bee18648885d66100b86f280984182d4da442d2e751da7',
      '4398046511104': '03d23cc53c1f5aca508914725679ccefa34e3a028e6637005937052359e3f39cbe',
      '8796093022208': '03806f5967e95336a60a51199757c503d8423ac9c97600d2c33c284b83e60a8ca3',
      '17592186044416': '02a64c86d630e5eb23dc6af8788afc37685e781542b0e68d2b3681c5f97e26cdae',
      '35184372088832': '0343c8f9757870807de2dc0f1fe811d1d1f5654ce459ca98be4ae9d146aeaedf28',
      '70368744177664': '022d6b80f5fef273eee4fdc2532bf3e7cd7640aba1aeee7f6824a76e94fb1932ad',
      '140737488355328': '028c80cd39e11bdf228d2f8fc27272823eda3ba6934ffdce5b41515891241f035b',
      '281474976710656': '02580b0ab8340815ed61ee0d351e19fe6268253d3742a17338be3ff005daec52e2',
      '562949953421312': '02cc4c2a32983df4cc7d154698bd3dfe1f9813a70c451b6af5ee5a252c57457d1e',
      '1125899906842624': '0236d3f7716e5157ddd419991ef3b7d43926547971214a81896be0c0be34548396',
      '2251799813685248': '02b63068aaf6668958fcb284c9ca5ef852fd55d276a9e89343c72361c5fe513b24',
      '4503599627370496': '0271354593bf8c5590ed51e625d0f009628857ce6bd31522049ee6e6bc8586d9c8',
      '9007199254740992': '03472e10b746819b2c604a8b9f2a7ecc1989b6ee65ef06d2487d8032311bf729e6',
      '18014398509481984': '02832e9ea5c26326d3498635b808329b00fd9985ca6f6332579fd4a1a560633b76',
      '36028797018963968': '03d87a088c7321942c389cfd39aabb008be421dad28cf5d4e009ba438276642e13',
      '72057594037927936': '03f6471bf910ef2b025cbcb36b402df0332255527774def41d5d27c262bffbe1be',
      '144115188075855872': '031de9127b8296c4b9d7e898d6f444953771f0c311880fab50bf02e3230eaed3a0',
      '288230376151711744': '02e4292ddc507bfd918d9c4faac74136f64bcf155ddce12f75b387ff53b848dec9',
      '576460752303423488': '02eb6c1ed989b7e56b5722a312dd2a7e86b9fa2bba1146b2ebc9d12f24076a2d5e',
      '1152921504606846976': '03a5e4c8216c73454444dbfccd6c01ba9708440de00a3f5faf8cfb7e95cc4f4054',
      '2305843009213693952': '033486861c85458521c0fd1ac129e84a174e10118d559ee3185062f8f432eb622e',
      '4611686018427387904': '02217ec885b5d75100a20b4337498afefd4ef76e4082cf361d32ae869c695e34a5',
      '9223372036854775808': '039f14f18f3ceaca7dcf18cd212eaf2656e65c337fc4a98cd4e7c119982338e57a',
    };
    const idB64 = utils.deriveKeysetId(keys, { isDeprecatedBase64: true });
    expect(idB64).toBe('9mlfd5vCzgGl');
  });
  test('verifies MiniBits base64 keyset id', async () => {
    // Reference from https://mint.minibits.cash/Bitcoin/v1/keys/9mlfd5vCzgGl
    const keys = {
      '1': '037de920102afb5f25c26dc48a152a73159c6b7202f08b4c603c29714f4d01b543',
      '2': '026a1d80a1ccbff4b8db701c507b8b47e50039a795f7846de57d45926689a14a0b',
      '4': '03e5700269c327ab1ce7d07a353b245345a6fca05ebe7eee9906f0d2017d5890c8',
      '8': '03294a57af75fdf601369d9bcc1dde4e95f32b9fb03658f2e52d952c374407e31b',
      '16': '02aec3e9ec63ca66d275c399e1d6c92cc65fcccc68e8add9c458dfba97da4c9c04',
      '32': '037f768ec409af30e7c61ac64348582f25007b7965a407aba3b3855a35323a246f',
      '64': '035c8392ed5aa93e46373940f2fbf114904f2bd173376d8b90f786f23e93f2ea84',
      '128': '02036837713ba7be203e70ef344f2487b60e75b9869c652e7c283e80a1d54794df',
      '256': '03d6f059d9e1592b7892b29e2e71aa0a49e959deb00163bccfcc205100fbf32633',
      '512': '02bf1021a830bd4c0ae0a1523464c96e142973661070f1de428da4122aa6f69493',
      '1024': '02381a31b2de8b948d4ff78926c55d8979923f8f9bf2468651034f5c9b7f475821',
      '2048': '03f5b5ee9f4163abf9268fe2c0da03876edde13ac3811c36b615fc991acc0eebbc',
      '4096': '022e578fb6d291c19957861b15891b49657f51a81efddf81084bab738d8a56f14b',
      '8192': '0337a766afcedfc3ef727ec445d43748540b51370f501cfcfccfecc6f238590267',
      '16384': '02828f0d67d469b668496fbd86f26d9f9a844b27a20e447f78470600747aa2b00e',
      '32768': '02ed1a744615151144e59ee14e7ba38406097144e14f6e764ac0f0bb0acf515564',
      '65536': '025b95bf15abb982ed543ab0b6942271fe2d223d2494aceb6bf7377afc4aa27ea6',
      '131072': '03fd2d6012632f5e130b0233205e80a1caeb02ccc41718bc895b8c99a265ea3dbf',
      '262144': '024660de13c4090cfa9d7a17e4d874ae15a29e3bfda53eeadb3e534d7c1a74eafa',
      '524288': '035c291c286bb5f24caa3ff739e619938a5b788d1090824c3b8e6baca8f13e4da1',
      '1048576': '0380ba32670b40f013b2bfacb5a37e7a6bbae2f2efb62dff741f02af311fbdb3ff',
      '2097152': '03dd0bfe20cdeccfa37c1f26ce312d1b1c539bcb1d12ab451d80370d274a3641b6',
      '4194304': '03de35c81c6ca87a49c9bcff121f2509263220686578b1fca47f20c574fa150b39',
      '8388608': '02e0c794288db2d1e9af61503ed830c7e5055b643724815d528d4c3021ea1559bb',
      '16777216': '035125f7a7c72f10ec61fb47f8178ca5e0aec47de7cf75612bd250a56c7ad37ead',
      '33554432': '03c7001d3af9ea3b6e20f36ec48edd91e966abba65ee3bd9a281eddfb53a521a53',
      '67108864': '02a64da5b912a21a7e2c3300c2648325c53ca778bf4d0b9622a1c7780d4dc0cffb',
      '134217728': '03950615088289af7ad9ad4aa426147417f05ab7ce6804227d351b24edae9832b1',
      '268435456': '0354f09d1f4a3606a31646201d6f313f7b531e1cf957b8ce90ca73e32799388204',
      '536870912': '02d2a5f0b70548aeeaf971c4da7bcf208b601a30152ae2450caedcea27bb1d8e21',
      '1073741824': '035f306eea76978d0270168bd6b8497cce8aef13bcc144fc36c2fb48a8aab66b06',
      '2147483648': '037a7f635fc3256de40c5fb8a2f1879ca449df0f4bd95852eea1169a83922c7788',
      '4294967296': '03f0dda240e992ff12b4b3de9e483280d53be0c85d02738e85f9b6b0ef085f8f10',
      '8589934592': '020cfe88a9fa3f40c1cffb951f58b2281e5a7926e2c8aa6341b24ab8fcf331cc3b',
      '17179869184': '02ba136d0643cb72af7120e769b8667870ad759cf5cfe4ca6a1f90ace342492a74',
      '34359738368': '03b73e27456513de3aa6f6eca6db70f1c91cfb5121647780fc6e4a9a8be42b7b87',
      '68719476736': '030ed205b00155ccf5e957761d04d01eb2491020e6dd7e512acb05914aaff8a5d1',
      '137438953472': '0392ba4f30272282bb82bb3ffe4f46b6d509212105eb16da909c10ab6eee960a9c',
      '274877906944': '031f3062051ee54583104bf7655952d8b5996ae0733b82a579fb97be7cd9be60c4',
      '549755813888': '0365aa156544baee813dd6f3cd679e2e64e7789a650d2228d17c2e4040d8824571',
      '1099511627776': '0366482f5a25e7b628131a7f39283e0309dca82658357b5b6ea7c03518710c3e68',
      '2199023255552': '02b59efb3b9431a7e121bee18648885d66100b86f280984182d4da442d2e751da7',
      '4398046511104': '03d23cc53c1f5aca508914725679ccefa34e3a028e6637005937052359e3f39cbe',
      '8796093022208': '03806f5967e95336a60a51199757c503d8423ac9c97600d2c33c284b83e60a8ca3',
      '17592186044416': '02a64c86d630e5eb23dc6af8788afc37685e781542b0e68d2b3681c5f97e26cdae',
      '35184372088832': '0343c8f9757870807de2dc0f1fe811d1d1f5654ce459ca98be4ae9d146aeaedf28',
      '70368744177664': '022d6b80f5fef273eee4fdc2532bf3e7cd7640aba1aeee7f6824a76e94fb1932ad',
      '140737488355328': '028c80cd39e11bdf228d2f8fc27272823eda3ba6934ffdce5b41515891241f035b',
      '281474976710656': '02580b0ab8340815ed61ee0d351e19fe6268253d3742a17338be3ff005daec52e2',
      '562949953421312': '02cc4c2a32983df4cc7d154698bd3dfe1f9813a70c451b6af5ee5a252c57457d1e',
      '1125899906842624': '0236d3f7716e5157ddd419991ef3b7d43926547971214a81896be0c0be34548396',
      '2251799813685248': '02b63068aaf6668958fcb284c9ca5ef852fd55d276a9e89343c72361c5fe513b24',
      '4503599627370496': '0271354593bf8c5590ed51e625d0f009628857ce6bd31522049ee6e6bc8586d9c8',
      '9007199254740992': '03472e10b746819b2c604a8b9f2a7ecc1989b6ee65ef06d2487d8032311bf729e6',
      '18014398509481984': '02832e9ea5c26326d3498635b808329b00fd9985ca6f6332579fd4a1a560633b76',
      '36028797018963968': '03d87a088c7321942c389cfd39aabb008be421dad28cf5d4e009ba438276642e13',
      '72057594037927936': '03f6471bf910ef2b025cbcb36b402df0332255527774def41d5d27c262bffbe1be',
      '144115188075855872': '031de9127b8296c4b9d7e898d6f444953771f0c311880fab50bf02e3230eaed3a0',
      '288230376151711744': '02e4292ddc507bfd918d9c4faac74136f64bcf155ddce12f75b387ff53b848dec9',
      '576460752303423488': '02eb6c1ed989b7e56b5722a312dd2a7e86b9fa2bba1146b2ebc9d12f24076a2d5e',
      '1152921504606846976': '03a5e4c8216c73454444dbfccd6c01ba9708440de00a3f5faf8cfb7e95cc4f4054',
      '2305843009213693952': '033486861c85458521c0fd1ac129e84a174e10118d559ee3185062f8f432eb622e',
      '4611686018427387904': '02217ec885b5d75100a20b4337498afefd4ef76e4082cf361d32ae869c695e34a5',
      '9223372036854775808': '039f14f18f3ceaca7dcf18cd212eaf2656e65c337fc4a98cd4e7c119982338e57a',
    };

    const mintKeys = {
      id: '9mlfd5vCzgGl',
      unit: 'sat',
      keys: keys,
    } as MintKeys;

    const verified = Keyset.verifyKeysetId(mintKeys);
    expect(verified).toBe(true);
  });
});

describe('invoiceHasAmountInHRP()', () => {
  test('detects amountless invoices correctly', async () => {
    const amountless = [
      'lnbc1p53lqw7pp5d8ntp7kfaqcqtxfgks0n32xd4lng2hhx5z3gvfcm9teyn4vee35sdp82pshjgr5dusyymrfde4jq4mpd3kx2apq24ek2uscqzpuxqr8pqsp5wdg4qaq6ktrvfm4z99ry98y4qrmg3krnc4mhf2rwce230hyyeu4s9qxpqysgqgz7lt5hnxcq3wrpd5qe64a37msj0lhqfa0ky6ppagyedd79lz86zrcg20p78csjtqv3sc2m06uu24ykh8q0jzhu30yr820sysh9wv8gpz44nvz',
    ];
    amountless.forEach((inv) => expect(invoiceHasAmountInHRP(inv)).toBe(false));
  });

  test('detects invoices with amount', async () => {
    const withAmount = [
      // 21 sats (210n → valid)
      'lnbc210n1p53lq0wpp5tsmnj3c6znsdyu5v8t2k3y8xw33m9hnd6exzwspxa4pqz3hze8rsdp82pshjgr5dusyymrfde4jq4mpd3kx2apq24ek2uscqzpuxqrwzqsp5jgr8l0yx8zpxfez9hns5t25j9m90yrzjz34gpacssd6lwr7an40q9qxpqysgqws7g2g9hh6awk2n6vhzpqjyf6matulx0cc0ct099nz6kudzv8xmy9clu4kyvurrt99zkr7y03hse85c2jvm7jm8qlqnvzawudn4e3vsq0m6qpa',

      // 1 BTC — no multiplier
      'lnbc11p53lqsgpp5mxs67qwmh34wu3jy7um8u490n2dtgy7dsrhzpdup008g8ygj2eysdp82pshjgr5dusyymrfde4jq4mpd3kx2',

      //uppercase LN — should be valid as BOLT11 is case insensitive
      'lNbc210n1p53lq0wpp5tsmnj3c6znsdyu5v8t2k3y8xw33m9hnd6exzwspxa4pqz3hze8rsdp82pshjgr5dusyymrfde4jq4mpd3kx2apq24ek2uscqzpuxqrwzqsp5jgr8l0yx8zpxfez9hns5t25j9m90yrzjz34gpacssd6lwr7an40q9qxpqysgqws7g2g9hh6awk2n6vhzpqjyf6matulx0cc0ct099nz6kudzv8xmy9clu4kyvurrt99zkr7y03hse85c2jvm7jm8qlqnvzawudn4e3vsq0m6qpa',

      //pico invoice — should be valid last digit of amount is 0
      'lnbc9678785340p1pwmna7lpp5gc3xfm08u9qy06djf8dfflhugl6p7lgza6dsjxq454gxhj9t7a0sd8dgfkx7cmtwd68yetpd5s9xar0wfjn5gpc8qhrsdfq24f5ggrxdaezqsnvda3kkum5wfjkzmfqf3jkgem9wgsyuctwdus9xgrcyqcjcgpzgfskx6eqf9hzqnteypzxz7fzypfhg6trddjhygrcyqezcgpzfysywmm5ypxxjemgw3hxjmn8yptk7untd9hxwg3q2d6xjcmtv4ezq7pqxgsxzmnyyqcjqmt0wfjjq6t5v4khxsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygsxqyjw5qcqp2rzjq0gxwkzc8w6323m55m4jyxcjwmy7stt9hwkwe2qxmy8zpsgg7jcuwz87fcqqeuqqqyqqqqlgqqqqn3qq9q9qrsgqrvgkpnmps664wgkp43l22qsgdw4ve24aca4nymnxddlnp8vh9v2sdxlu5ywdxefsfvm0fq3sesf08uf6q9a2ke0hc9j6z6wlxg5z5kqpu2v9wz',
    ];

    withAmount.forEach((inv) => expect(invoiceHasAmountInHRP(inv)).toBe(true));
  });

  test('rejects malformed or invalid HRP structure', async () => {
    const invalid = [
      'lnbc0210n1...', // leading zero in amount → invalid per spec
      'lnsomething', // incomplete HRP
      'lnbc9678785343p1pwmna7lpp5g...', // pico invoice — amount not ending with 0
    ];

    invalid.forEach((inv) => expect(invoiceHasAmountInHRP(inv)).toBe(false));
  });
});

describe('serializeProofs / deserializeProofs / normalizeProofAmounts', () => {
  const proofs: Proof[] = [
    { id: '009a1f293253e41e', amount: Amount.from(1), secret: 'abc', C: '02abc' },
    { id: '009a1f293253e41e', amount: Amount.from(2), secret: 'def', C: '02def' },
  ];

  describe('serializeProofs', () => {
    test('returns one JSON string per proof', async () => {
      const result = serializeProofs(proofs);
      expect(result).toHaveLength(2);
      expect(typeof result[0]).toBe('string');
      expect(typeof result[1]).toBe('string');
    });

    test('emits amounts as plain JSON numbers', async () => {
      const [s0, s1] = serializeProofs(proofs);
      expect(JSON.parse(s0).amount).toBe(1);
      expect(JSON.parse(s1).amount).toBe(2);
    });

    test('accepts a single proof', async () => {
      const result = serializeProofs(proofs[0]);
      expect(result).toHaveLength(1);
      expect(JSON.parse(result[0]).amount).toBe(1);
    });

    test('maps cleanly to NutZap proof tags', async () => {
      const tags = serializeProofs(proofs).map((s) => ['proof', s]);
      expect(tags[0][0]).toBe('proof');
      expect(JSON.parse(tags[0][1]).secret).toBe('abc');
    });
  });

  describe('deserializeProofs', () => {
    test('refuses a proof that repeats a member (NUT-00)', () => {
      const repeated = serializeProofs(proofs)[0].replace('{', '{"secret":"00",');
      expect(() => deserializeProofs([repeated])).toThrow(/invalid JSON/);
    });

    test('restores Amount objects from string[] (NutZap / DB)', async () => {
      const strings = serializeProofs(proofs);
      const restored = deserializeProofs(strings);
      expect(restored[0].amount.equals(1)).toBe(true);
      expect(restored[1].amount.equals(2)).toBe(true);
      expect(restored[0].amount).toBeInstanceOf(Amount);
    });

    test('restores Amount objects from raw localStorage string (serializeProofs blob)', async () => {
      // serializeProofs returns string[], JSON.stringify wraps it as a JSON array of strings
      const raw = JSON.stringify(serializeProofs(proofs));
      // pass the raw string directly — no JSON.parse needed
      const restored = deserializeProofs(raw);
      expect(restored[0].amount.equals(1)).toBe(true);
      expect(restored[1].amount.equals(2)).toBe(true);
    });

    test('restores Amount objects from JSON.parse of localStorage (string[])', async () => {
      const json = JSON.stringify(serializeProofs(proofs));
      // JSON.parse gives string[], deserializeProofs accepts that too
      const restored = deserializeProofs(JSON.parse(json));
      expect(restored[0].amount.equals(1)).toBe(true);
      expect(restored[1].amount.equals(2)).toBe(true);
    });

    test('round-trips all proof fields', async () => {
      const restored = deserializeProofs(serializeProofs(proofs));
      expect(restored[0].id).toBe(proofs[0].id);
      expect(restored[0].secret).toBe(proofs[0].secret);
      expect(restored[0].C).toBe(proofs[0].C);
    });

    test('handles amounts above MAX_SAFE_INTEGER without precision loss', async () => {
      const large = Amount.from(2n ** 53n + 1n);
      const p: Proof[] = [{ id: '009a1f293253e41e', amount: large, secret: 'abc', C: '02abc' }];
      const restored = deserializeProofs(serializeProofs(p));
      expect(restored[0].amount.equals(large)).toBe(true);
    });

    test('handles empty string[] input', async () => {
      expect(deserializeProofs([])).toEqual([]);
    });

    test('throws a CTSError when string input is not a JSON array', async () => {
      expect(() => deserializeProofs('{"id":"abc"}')).toThrow(CTSError);
      expect(() => deserializeProofs('{"id":"abc"}')).toThrow('expected a JSON array of proofs');
    });

    test('throws a CTSError on malformed JSON or entries that are not proofs', async () => {
      for (const input of ['[', ['{"id":'], '[null]', [null], ['7']]) {
        expect(() => deserializeProofs(input as string | string[])).toThrow(CTSError);
      }
    });

    test('handles empty JSON array string', async () => {
      expect(deserializeProofs('[]')).toEqual([]);
    });

    test('handles already-parsed object[] (e.g. plain JSON.parse of stored proofs)', async () => {
      const legacyObjects = [
        { id: '009a1f293253e41e', amount: 1, secret: 'abc', C: '02abc' },
        { id: '009a1f293253e41e', amount: 2, secret: 'def', C: '02def' },
      ];
      // Simulates: deserializeProofs(JSON.parse(localStorage.getItem('proofs')))
      // where localStorage held a plain JSON array of objects from v3
      const restored = deserializeProofs(legacyObjects);
      expect(restored[0].amount.equals(1)).toBe(true);
      expect(restored[1].amount.equals(2)).toBe(true);
      expect(restored[0].id).toBe('009a1f293253e41e');
      expect(restored[0].secret).toBe('abc');
    });
  });

  describe('normalizeProofAmounts', () => {
    test('converts number amounts to Amount', async () => {
      const raw = [{ id: '009a1f293253e41e', amount: 4, secret: 'abc', C: '02abc' }];
      const normalized = normalizeProofAmounts(raw);
      expect(normalized[0].amount.equals(4)).toBe(true);
      expect(normalized[0].amount).toBeInstanceOf(Amount);
    });

    test('accepts string amounts', async () => {
      const raw = [{ id: '009a1f293253e41e', amount: '8', secret: 'abc', C: '02abc' }];
      const normalized = normalizeProofAmounts(raw);
      expect(normalized[0].amount.equals(8)).toBe(true);
    });
  });
});

describe('splitAmount edge cases', () => {
  test('throws when keyset has no keys', async () => {
    const emptyKeyset: Keys = {};
    expect(() => utils.splitAmount(10, emptyKeyset)).toThrow(/keyset is inactive/);
  });

  test('throws when remaining amount cannot be split', async () => {
    // keyset only has denomination 4, so amount 3 can't be represented
    const sparse: Keys = { '4': 'deadbeef' };
    expect(() => utils.splitAmount(3, sparse)).toThrow(/Unable to split remaining amount/);
  });
});

describe('getKeysetAmounts', () => {
  test('returns amounts in descending order by default', async () => {
    const amounts = getKeysetAmounts(keys);
    const nums = amounts.map((a) => a.toNumber());
    expect(nums).toStrictEqual([...nums].sort((a, b) => b - a));
    expect(nums[0]).toBe(2048);
  });

  test('returns amounts in ascending order', async () => {
    const amounts = getKeysetAmounts(keys, 'asc');
    const nums = amounts.map((a) => a.toNumber());
    expect(nums[0]).toBe(1);
    expect(nums[nums.length - 1]).toBe(2048);
  });
});

describe('sortProofsById', () => {
  test('sorts proofs by keyset id lexicographically', async () => {
    const proofs: Proof[] = [
      { id: 'ccc', amount: Amount.from(1), secret: 'a', C: '02a' },
      { id: 'aaa', amount: Amount.from(2), secret: 'b', C: '02b' },
      { id: 'bbb', amount: Amount.from(4), secret: 'c', C: '02c' },
    ];
    const sorted = sortProofsById(proofs);
    expect(sorted.map((p) => p.id)).toStrictEqual(['aaa', 'bbb', 'ccc']);
  });

  test('does not mutate the original array', async () => {
    const proofs: Proof[] = [
      { id: 'bbb', amount: Amount.from(1), secret: 'a', C: '02a' },
      { id: 'aaa', amount: Amount.from(2), secret: 'b', C: '02b' },
    ];
    sortProofsById(proofs);
    expect(proofs[0].id).toBe('bbb');
  });
});

describe('getEncodedToken edge cases', () => {
  test('rejects legacy base64 IDs containing only hex characters in both encoders', () => {
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [
        {
          id: 'dBaAe74DB218',
          amount: Amount.from(1),
          secret: 'abc',
          C: '038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d472126792',
        },
      ],
      unit: 'sat',
    };
    expect(() => utils.getEncodedToken(token)).toThrow(/legacy keyset ID/);
    expect(() => utils.getEncodedTokenBinary(token)).toThrow(/legacy keyset ID/);
  });

  test('throws for proofs with non-hex keyset IDs', async () => {
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [{ id: 'not+hex!', amount: Amount.from(1), secret: 'abc', C: '02abc' }],
      unit: 'sat',
    };
    expect(() => utils.getEncodedToken(token)).toThrow(/legacy keyset ID/);
  });
  test('throws for proofs with odd-length hex keyset IDs', async () => {
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [{ id: '00abc', amount: Amount.from(1), secret: 'abc', C: '02abc' }],
      unit: 'sat',
    };
    expect(() => utils.getEncodedToken(token)).toThrow(/legacy keyset ID/);
  });
  test('rejects a proof with a nullish id as legacy, not with a TypeError', async () => {
    // A hand-built or JSON-parsed token may carry id: undefined/null. The id checks must
    // classify it as legacy and reject, not read .length off a nullish value.
    for (const id of [undefined, null]) {
      const token: Token = {
        mint: 'http://localhost:3338',
        proofs: [
          { id: id as unknown as string, amount: Amount.from(1), secret: 'abc', C: '02abc' },
        ],
        unit: 'sat',
      };
      expect(() => utils.getEncodedToken(token)).toThrow(/legacy keyset ID/);
    }
  });

  const validProof: Proof = {
    id: '00ad268c4d1f5826',
    amount: Amount.from(1),
    secret: '9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e',
    C: '038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d472126792',
  };
  test('normalizes mint URL in both encoders without mutating input', () => {
    const cases: Array<[string, string]> = [
      ['https://mint.example.com/', 'https://mint.example.com'],
      ['https://mint.example.com///', 'https://mint.example.com'],
      ['https://mint.example.com/v1/mint/', 'https://mint.example.com/v1/mint'],
      ['https://mint.example.com/v1/mint///', 'https://mint.example.com/v1/mint'],
      ['https://Mint.Example.COM:443/', 'https://mint.example.com'],
      ['http://MINT.EXAMPLE.COM:80/v1/', 'http://mint.example.com/v1'],
      ['https://mint.example.com/a//b///', 'https://mint.example.com/a//b'],
    ];
    for (const [rawMint, expectedMint] of cases) {
      const token: Token = { mint: rawMint, proofs: [validProof], unit: 'sat' };
      const canonical: Token = { mint: expectedMint, proofs: [validProof], unit: 'sat' };

      const encoded = utils.getEncodedToken(token);
      expect(encoded).toBe(utils.getEncodedToken(canonical));
      expect(utils.getDecodedToken(encoded, [validProof.id]).mint).toBe(expectedMint);

      const encodedBinary = utils.getEncodedTokenBinary(token);
      expect(encodedBinary).toStrictEqual(utils.getEncodedTokenBinary(canonical));
      expect(utils.getDecodedTokenBinary(encodedBinary, [validProof.id]).mint).toBe(expectedMint);

      expect(token.mint).toBe(rawMint);
    }
  });
  test('rejects invalid mint URLs in both encoders', () => {
    for (const badMint of [
      '',
      '/',
      '///',
      'not-a-url',
      'ftp://mint.example.com',
      'https://mint.example.com?q=1',
      undefined,
      null,
      123,
    ]) {
      const token = { mint: badMint as unknown as string, proofs: [validProof], unit: 'sat' };
      expect(() => utils.getEncodedToken(token)).toThrow(CTSError);
      expect(() => utils.getEncodedTokenBinary(token)).toThrow(CTSError);
    }
  });
});

describe('isValidHex', () => {
  test('returns false for non-string input without throwing', async () => {
    expect(utils.isValidHex(undefined)).toBe(false);
    expect(utils.isValidHex(null)).toBe(false);
    expect(utils.isValidHex(1234)).toBe(false);
  });
  test('returns false for empty and odd-length strings', async () => {
    expect(utils.isValidHex('')).toBe(false);
    expect(utils.isValidHex('abc')).toBe(false);
  });
  test('returns true for even-length hex', async () => {
    expect(utils.isValidHex('00abcd')).toBe(true);
  });
});

describe('getDecodedTokenBinary edge cases', () => {
  test('throws for invalid binary prefix', async () => {
    const bad = new TextEncoder().encode('junkBdata');
    expect(() => utils.getDecodedTokenBinary(bad, [])).toThrow(/not a valid binary token/);
  });
});

describe('getDecodedToken rejects malformed input with CTSError', () => {
  test.each([0n, 0, null, {}])('rejects %s in place of a token string', (bad) => {
    expect(() => utils.getDecodedToken(bad as unknown as string, [])).toThrow(
      'Token must be a string',
    );
  });

  test.each([
    ['an empty cashuA body', 'cashuA'],
    [
      'a cashuA body that is not JSON',
      'cashuA' + utils.encodeUint8ToBase64Url(new Uint8Array([0x7b])),
    ],
  ])('rejects %s', (_name, token) => {
    expect(() => utils.getDecodedToken(token, [])).toThrow(CTSError);
  });
});

describe('fromV4CborTemplate rejects valid CBOR of wrong shape', () => {
  test('getDecodedToken (cashuB) throws CTSError, not a raw TypeError', async () => {
    const body = utils.encodeCBOR({ m: 'http://localhost:3338', u: 'sat' });
    const token = 'cashuB' + utils.encodeUint8ToBase64Url(body);
    expect(() => utils.getDecodedToken(token, [])).toThrow(CTSError);
  });

  test('getDecodedTokenBinary (crawB) throws CTSError, not a raw TypeError', async () => {
    const body = utils.encodeCBOR({ m: 'http://localhost:3338', u: 'sat' });
    const prefix = new TextEncoder().encode('crawB');
    const bytes = new Uint8Array(prefix.length + body.length);
    bytes.set(prefix, 0);
    bytes.set(body, prefix.length);
    expect(() => utils.getDecodedTokenBinary(bytes, [])).toThrow(CTSError);
  });

  test('throws CTSError when a token entry has no proofs array', async () => {
    const body = utils.encodeCBOR({ m: 'http://localhost:3338', u: 'sat', t: [{ i: 'nope' }] });
    const token = 'cashuB' + utils.encodeUint8ToBase64Url(body);
    expect(() => utils.getDecodedToken(token, [])).toThrow(CTSError);
  });

  test('throws CTSError when a proof entry is not an object', async () => {
    const id = hexToBytes('00' + 'ab'.repeat(7));
    const body = utils.encodeCBOR({ m: 'http://localhost:3338', t: [{ i: id, p: [null] }] });
    const token = 'cashuB' + utils.encodeUint8ToBase64Url(body);
    expect(() => utils.getDecodedToken(token, [])).toThrow(CTSError);
  });

  test('throws CTSError when spend_info tree is not an array', async () => {
    const id = hexToBytes('00' + 'ab'.repeat(7));
    const c = hexToBytes('02' + '00'.repeat(32));
    const proof = { a: 1n, s: 'abc', c, si: { t: 5 } };
    const body = utils.encodeCBOR({ m: 'http://localhost:3338', t: [{ i: id, p: [proof] }] });
    const token = 'cashuB' + utils.encodeUint8ToBase64Url(body);
    expect(() => utils.getDecodedToken(token, [])).toThrow(/spend_info tree/);
  });

  describe('text fields', () => {
    function tokenWith(top: Record<string, unknown>, proof: Record<string, unknown>): string {
      const id = hexToBytes('00' + 'ab'.repeat(7));
      const p = { a: 1n, s: 'abc', c: hexToBytes('02' + '00'.repeat(32)), ...proof };
      const template = { m: 'http://localhost:3338', ...top, t: [{ i: id, p: [p] }] };
      return 'cashuB' + utils.encodeUint8ToBase64Url(utils.encodeCBOR(template));
    }
    const wrongTypes = [42n, true, { signatures: ['sig'] }, ['sig'], new Uint8Array([1])];
    const cases = [
      ['mint', (v: unknown) => tokenWith({ m: v }, {})],
      ['unit', (v: unknown) => tokenWith({ u: v }, {})],
      ['memo', (v: unknown) => tokenWith({ d: v }, {})],
      ['secret', (v: unknown) => tokenWith({}, { s: v })],
      ['witness', (v: unknown) => tokenWith({}, { w: v })],
    ] as const;

    describe.each(cases)('throws CTSError when the %s is not a string', (field, build) => {
      test.each(wrongTypes)('%o', (value) => {
        const token = build(value);
        expect(() => utils.getDecodedToken(token, [])).toThrow(CTSError);
        expect(() => utils.getDecodedToken(token, [])).toThrow(
          `${field} must be a non-empty string`,
        );
      });
    });

    test.each(cases.filter(([field]) => field === 'mint' || field === 'secret'))(
      'throws CTSError when the required %s is empty',
      (field, build) => {
        expect(() => utils.getDecodedToken(build(''), [])).toThrow(
          `${field} must be a non-empty string`,
        );
      },
    );

    test('a missing mint is rejected', () => {
      const id = hexToBytes('00' + 'ab'.repeat(7));
      const p = { a: 1n, s: 'abc', c: hexToBytes('02' + '00'.repeat(32)) };
      const body = utils.encodeCBOR({ t: [{ i: id, p: [p] }] });
      const token = 'cashuB' + utils.encodeUint8ToBase64Url(body);
      expect(() => utils.getDecodedToken(token, [])).toThrow('mint must be a non-empty string');
    });

    test('a falsy unit, memo or witness keeps its fallback', () => {
      const decoded = utils.getDecodedToken(tokenWith({ u: '', d: '' }, { w: '' }), []);
      expect(decoded.unit).toBe('sat');
      expect(decoded).not.toHaveProperty('memo');
      expect(decoded.proofs[0]).not.toHaveProperty('witness');
    });
  });

  test('defaults unit to sat when template omits it', async () => {
    const body = utils.encodeCBOR({ m: 'http://localhost:3338', t: [] });
    const token = 'cashuB' + utils.encodeUint8ToBase64Url(body);
    const decoded = utils.getDecodedToken(token, []);
    expect(decoded).toEqual({ mint: 'http://localhost:3338', proofs: [], unit: 'sat' });
  });
});

describe('legacy cashuA token shape validation', () => {
  test('rejects an empty token array with CTSError instead of a raw TypeError', async () => {
    const body = encodeJsonToBase64Url({ token: [], unit: 'sat' });
    const token = 'cashuA' + body;

    expect(() => utils.getDecodedToken(token, [])).toThrow(CTSError);
  });

  test('rejects a token whose root is not the expected object shape', async () => {
    const body = encodeJsonToBase64Url(['not', 'an', 'object']);
    const token = 'cashuA' + body;

    expect(() => utils.getDecodedToken(token, [])).toThrow(CTSError);
  });

  test('rejects a token entry missing its proofs array', async () => {
    const body = encodeJsonToBase64Url({
      token: [{ mint: 'http://localhost:3338' }],
      unit: 'sat',
    });
    const token = 'cashuA' + body;

    expect(() => utils.getDecodedToken(token, [])).toThrow(CTSError);
  });
});

describe('deriveKeysetId edge cases', () => {
  test('throws for unknown version byte', async () => {
    expect(() => utils.deriveKeysetId(keys, { versionByte: 99 })).toThrow(
      /Unrecognized keyset ID version/,
    );
  });

  test('rejects a denomination key over 20 digits before parsing it', async () => {
    const oversized = { ...keys, ['1'.repeat(21)]: Object.values(keys)[0] };
    expect(() => utils.deriveKeysetId(oversized, { versionByte: 2 })).toThrow(/exceeds 20 digits/);
    expect(
      utils.deriveKeysetId(
        { ...keys, ['1'.repeat(20)]: Object.values(keys)[0] },
        { versionByte: 2 },
      ),
    ).toMatch(/^02[0-9a-f]{64}$/);
  });

  test.each([0, 1, 2])(
    'rejects a non-canonical denomination in a one-key map (version byte %i)',
    (versionByte) => {
      const key = Object.values(keys)[0];
      for (const label of ['01', '+1', '0x1', ' 1', '1 ', '']) {
        expect(() => utils.deriveKeysetId({ [label]: key }, { versionByte })).toThrow(
          /Invalid amount string/,
        );
      }
      expect(utils.deriveKeysetId({ 1: key }, { versionByte })).toMatch(/^0[0-2][0-9a-f]+$/);
    },
  );
});

describe('mapShortKeysetIds via getDecodedToken (v2 keyset IDs)', () => {
  const fullV2Id = NUT02_V2_VECTOR1_KEYS.id; // 01-prefixed, 66 hex chars

  test('maps short v2 keyset ID back to full ID', async () => {
    // Encode a token using the full v2 ID — internally it gets truncated to 16 chars
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [{ id: fullV2Id, amount: Amount.from(1), secret: 'abc', C: '02' + '00'.repeat(32) }],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(token);
    // Decode with the full keyset ID list so mapShortKeysetIds can resolve
    const decoded = utils.getDecodedToken(encoded, [fullV2Id]);
    expect(decoded.proofs[0].id).toBe(fullV2Id);
  });

  test('throws when v2 short ID has no keysets to map to', async () => {
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [{ id: fullV2Id, amount: Amount.from(1), secret: 'abc', C: '02' + '00'.repeat(32) }],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(token);
    expect(() => utils.getDecodedToken(encoded, [])).toThrow(
      /Short keyset ID .* cannot be resolved/,
    );
  });

  test('throws when v2 short ID matches no known keyset', async () => {
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [{ id: fullV2Id, amount: Amount.from(1), secret: 'abc', C: '02' + '00'.repeat(32) }],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(token);
    // Pass an unrelated keyset ID
    expect(() => utils.getDecodedToken(encoded, ['00aaaaaaaaaaaaaaaa'])).toThrow(
      /Couldn't map short keyset ID/,
    );
  });

  test('throws when v2 short ID is ambiguous', async () => {
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [{ id: fullV2Id, amount: Amount.from(1), secret: 'abc', C: '02' + '00'.repeat(32) }],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(token);
    // Two full IDs that share the same 16-char prefix
    const ambiguous = fullV2Id + 'aa';
    expect(() => utils.getDecodedToken(encoded, [fullV2Id, ambiguous])).toThrow(/ambiguous/);
  });
});

describe('mapShortKeysetIds via getDecodedToken (v3 BLS keyset IDs)', () => {
  // 02-prefixed v3 id derived in Phase 3 for the locked Nutshell test vector
  const fullV3Id = '02ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d';
  // v3 proofs carry a 96-hex compressed G1 C value
  const v3C =
    'b7a4881059133fd91a8753600d9a5e524c65d6224f6fe2d5aef9e59f1507fdad90b3b4d48ee46da5c8dfaa0b88e28b69';

  test('maps short v3 keyset ID back to full ID round-trip', async () => {
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [{ id: fullV3Id, amount: Amount.from(1), secret: 'test_message', C: v3C }],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(token);
    const decoded = utils.getDecodedToken(encoded, [fullV3Id]);
    expect(decoded.proofs[0].id).toBe(fullV3Id);
    expect(decoded.proofs[0].C).toBe(v3C);
  });

  test('throws when v3 short ID has no keysets to map to', async () => {
    const token: Token = {
      mint: 'http://localhost:3338',
      proofs: [{ id: fullV3Id, amount: Amount.from(1), secret: 'test_message', C: v3C }],
      unit: 'sat',
    };
    const encoded = utils.getEncodedToken(token);
    expect(() => utils.getDecodedToken(encoded, [])).toThrow(
      /Short keyset ID .* cannot be resolved/,
    );
  });
});

describe('mapShortKeysetIds full-length pass-through (non-conformant tokens)', () => {
  // Build a cashuB token directly from a CBOR template so we can inject full-length
  // (33-byte) v2/v3 keyset IDs that the standard encoder would otherwise truncate.
  function encodeRawToken(idBytes: Uint8Array, cBytes: Uint8Array): string {
    const template = {
      m: 'http://localhost:3338',
      u: 'sat',
      t: [
        {
          i: idBytes,
          p: [{ a: 1n, s: 'abc', c: cBytes }],
        },
      ],
    };
    return 'cashuB' + utils.encodeUint8ToBase64Url(utils.encodeCBOR(template));
  }

  test('passes full-length v2 ID through unchanged with empty keyset cache', async () => {
    const fullV2Id = NUT02_V2_VECTOR1_KEYS.id;
    const encoded = encodeRawToken(hexToBytes(fullV2Id), hexToBytes('02' + '00'.repeat(32)));
    const decoded = utils.getDecodedToken(encoded, []);
    expect(decoded.proofs[0].id).toBe(fullV2Id);
  });

  test('passes full-length v3 ID through unchanged with empty keyset cache', async () => {
    const fullV3Id = '02ce4c47836fd0e64f37a08254777b7fd0dedb95fc1ddd0acadf5600674c743c5d';
    const v3C =
      'b7a4881059133fd91a8753600d9a5e524c65d6224f6fe2d5aef9e59f1507fdad90b3b4d48ee46da5c8dfaa0b88e28b69';
    const encoded = encodeRawToken(hexToBytes(fullV3Id), hexToBytes(v3C));
    const decoded = utils.getDecodedToken(encoded, []);
    expect(decoded.proofs[0].id).toBe(fullV3Id);
  });

  test('throws on malformed modern hex ID length (neither 16 nor 66)', async () => {
    // 20-char hex: 0x01-prefixed but not a valid short (16) or full (66) length
    const malformedId = '01' + '00'.repeat(9); // 20 chars total
    const encoded = encodeRawToken(hexToBytes(malformedId), hexToBytes('02' + '00'.repeat(32)));
    expect(() => utils.getDecodedToken(encoded, [])).toThrow(
      /Malformed keyset ID \(unexpected length\)/,
    );
  });
});

describe('normalizeMintUrl', () => {
  test('strips trailing slash', async () => {
    expect(normalizeMintUrl('https://mint.example.com/')).toBe('https://mint.example.com');
  });
  test('strips multiple trailing slashes', async () => {
    expect(normalizeMintUrl('https://mint.example.com///')).toBe('https://mint.example.com');
  });
  test('preserves path', async () => {
    expect(normalizeMintUrl('https://mint.example.com/v1/mint')).toBe(
      'https://mint.example.com/v1/mint',
    );
  });
  test('preserves slashes inside the path', async () => {
    expect(normalizeMintUrl('https://mint.example.com//v1///mint//')).toBe(
      'https://mint.example.com//v1///mint',
    );
  });
  test('accepts a URL at the length limit and rejects one over it', async () => {
    const atLimit = 'https://mint.example.com/'.padEnd(MAX_MINT_URL_LENGTH, 'a');
    expect(normalizeMintUrl(atLimit)).toBe(atLimit);
    expect(() => normalizeMintUrl(atLimit + 'a')).toThrow('Mint URL exceeds 2048 characters');
  });
  test('rejects a non-string, even one that stringifies to a URL', async () => {
    for (const bad of [undefined, null, 123, new URL('https://mint.example.com')]) {
      expect(() => normalizeMintUrl(bad as unknown as string)).toThrow('Mint URL must be a string');
    }
  });
  test('throws on malformed URL', async () => {
    expect(() => normalizeMintUrl('not-a-url')).toThrow('Invalid mint URL: not-a-url');
  });
  test('throws on non-http scheme', async () => {
    expect(() => normalizeMintUrl('ftp://mint.example.com')).toThrow(
      'Invalid mint URL scheme: ftp:',
    );
  });
  test('accepts http', async () => {
    expect(normalizeMintUrl('http://localhost:3338')).toBe('http://localhost:3338');
  });
  test('strips a trailing dot from the host', async () => {
    expect(normalizeMintUrl('https://mint.example.com./Bitcoin')).toBe(
      'https://mint.example.com/Bitcoin',
    );
    expect(normalizeMintUrl('http://localhost.:3338/')).toBe('http://localhost:3338');
    expect(() => normalizeMintUrl('https://./')).toThrow('Invalid mint URL');
  });
  test('accepts .onion', async () => {
    expect(normalizeMintUrl('http://abc123.onion/path')).toBe('http://abc123.onion/path');
  });
  test('rejects query parameters', async () => {
    expect(() => normalizeMintUrl('https://mint.example.com?token=abc')).toThrow(
      'Mint URL must not contain query parameters',
    );
  });
  test('rejects trailing ? with no query value', async () => {
    expect(() => normalizeMintUrl('https://mint.example.com/path?')).toThrow(
      'Mint URL must not contain query parameters',
    );
  });
  test('rejects fragment', async () => {
    expect(() => normalizeMintUrl('https://mint.example.com#section')).toThrow(
      'Mint URL must not contain a fragment',
    );
  });
  test('rejects trailing # with no fragment value', async () => {
    expect(() => normalizeMintUrl('https://mint.example.com/path#')).toThrow(
      'Mint URL must not contain a fragment',
    );
  });
  test('rejects credentials', async () => {
    expect(() => normalizeMintUrl('https://user:pass@mint.example.com')).toThrow(
      'Mint URL must not contain credentials',
    );
    expect(() => normalizeMintUrl('https://user@mint.example.com')).toThrow(
      'Mint URL must not contain credentials',
    );
  });
  test('rejects percent-encoded path characters', async () => {
    expect(() => normalizeMintUrl('https://mint.example.com/path%3Ftoken=abc')).toThrow(
      'Mint URL path must not contain percent-encoded characters',
    );
    expect(() => normalizeMintUrl('https://mint.example.com/path%23fragment')).toThrow(
      'Mint URL path must not contain percent-encoded characters',
    );
    expect(() => normalizeMintUrl('https://mint.example.com/path%2Fadmin')).toThrow(
      'Mint URL path must not contain percent-encoded characters',
    );
  });
  test('lowercases hostname', async () => {
    expect(normalizeMintUrl('https://Mint.Example.COM')).toBe('https://mint.example.com');
  });
});

describe('nutroot spend_info token serialization', () => {
  test('spend_info roundtrips through V4 CBOR', async () => {
    const proof: Proof = {
      id: '02abd02ebc1ff44652153375162407deaf0b30e590844cca0b6e4894a08a8828dd',
      amount: Amount.from(8),
      secret: '02595a333ef377a29f6756365bd46bf3b5e571dd7a44081822f3bd0bf03b358075',
      C: '84d1b7291ae5737f3c851aa33cafe0f7afeb5ccb4da086c482bb85b7525e61547f1b5a6d1a01b1fed1f960d1a9d03327',
      spend_info: {
        k: '38b91aa1635556d47ce92d99c1a92a2ffb82e57bc292c039d1d7b84c13bd75c6',
        tree: [
          '00020200010104002102e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd1306000468a3be80',
        ],
      },
    };
    const token: Token = { mint: 'https://mint.test', proofs: [proof], unit: 'sat' };
    const encoded = utils.getEncodedToken(token);
    const decoded = utils.getDecodedToken(encoded, [proof.id]);
    expect(decoded.proofs).toHaveLength(1);
    expect(decoded.proofs[0].spend_info).toEqual(proof.spend_info);
  });

  test('every spend_info shape survives the V4 round-trip', async () => {
    // NUT-10 spend info shapes: bearer `k`, receiver-keyed `E`, explicit `K` for a script-only proof,
    // each with and without a disclosed tree. All four CBOR fields must come back as they went in.
    const leaf =
      '00020200010104002102e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd1306000468a3be80';
    const blindedLeaf =
      '0002020001010400210320b1a1272e7eaa44830375ecadf11b09a8ec5d1a4155253a897f31c8b27c974c06000101';
    const shapes: Array<Record<string, unknown>> = [
      { k: '38b91aa1635556d47ce92d99c1a92a2ffb82e57bc292c039d1d7b84c13bd75c6' },
      { E: '022f8bde4d1a07209355b4a7250a5c5128e88b84bddc619ab7cba8d569b240efe4' },
      {
        E: '022f8bde4d1a07209355b4a7250a5c5128e88b84bddc619ab7cba8d569b240efe4',
        tree: [blindedLeaf],
      },
      {
        K: '0250929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0',
        tree: [leaf, blindedLeaf],
      },
    ];
    for (const spend_info of shapes) {
      const proof: Proof = {
        id: '02abd02ebc1ff44652153375162407deaf0b30e590844cca0b6e4894a08a8828dd',
        amount: Amount.from(8),
        secret: '02595a333ef377a29f6756365bd46bf3b5e571dd7a44081822f3bd0bf03b358075',
        C: '84d1b7291ae5737f3c851aa33cafe0f7afeb5ccb4da086c482bb85b7525e61547f1b5a6d1a01b1fed1f960d1a9d03327',
        spend_info,
      };
      const token: Token = { mint: 'https://mint.test', proofs: [proof], unit: 'sat' };
      const decoded = utils.getDecodedToken(utils.getEncodedToken(token), [proof.id]);
      expect(decoded.proofs[0].spend_info, JSON.stringify(spend_info)).toEqual(spend_info);
    }
  });

  test('the shared token vectors: same spend_info from either encoder', async () => {
    // Cross-implementation pin. The two encoders differ on what NUT-00 leaves free (this one
    // writes the short keyset id, nutshell the full one), so what must agree is the spend_info:
    // both strings decode to the same fields here and in nutshell's mirror of this test.
    const v = vectors.tokens_v4;
    const fullId = vectors.nut13_v3.keyset_id;
    for (const [name, shape] of Object.entries(v.shapes)) {
      const proof: Proof = {
        id: fullId,
        amount: Amount.from(v.amount),
        secret: shape.secret,
        C: shape.C,
        spend_info: shape.spend_info,
      };
      const token: Token = { mint: v.mint, proofs: [proof], unit: v.unit };
      // Our own encoding is pinned, so a change to this encoder is visible, not silent.
      expect(utils.getEncodedToken(token), name).toBe(shape.token_cashu_ts);
      for (const encoded of [shape.token_cashu_ts, shape.token_nutshell]) {
        const decoded = utils.getDecodedToken(encoded, [fullId]);
        expect(decoded.proofs[0].spend_info, name).toEqual(shape.spend_info);
        expect(decoded.proofs[0].secret, name).toBe(shape.secret);
        expect(decoded.proofs[0].id, name).toBe(fullId);
      }
    }
  });

  test('proofs without spend_info stay without it', async () => {
    const proof: Proof = {
      id: '02abd02ebc1ff44652153375162407deaf0b30e590844cca0b6e4894a08a8828dd',
      amount: Amount.from(8),
      secret: '02595a333ef377a29f6756365bd46bf3b5e571dd7a44081822f3bd0bf03b358075',
      C: '84d1b7291ae5737f3c851aa33cafe0f7afeb5ccb4da086c482bb85b7525e61547f1b5a6d1a01b1fed1f960d1a9d03327',
    };
    const token: Token = { mint: 'https://mint.test', proofs: [proof], unit: 'sat' };
    const decoded = utils.getDecodedToken(utils.getEncodedToken(token), [proof.id]);
    expect(decoded.proofs[0].spend_info).toBeUndefined();
  });

  describe('si fields this library does not read', () => {
    const id = '02abd02ebc1ff44652153375162407deaf0b30e590844cca0b6e4894a08a8828dd';
    const k = hexToBytes('38b91aa1635556d47ce92d99c1a92a2ffb82e57bc292c039d1d7b84c13bd75c6');
    const extra = { zz: 1, yy: hexToBytes('beef'), xx: { n: [2n ** 60n, 'a'] } };
    const cashuB = (si: Record<string, unknown>) =>
      'cashuB' +
      encodeUint8ToBase64Url(
        encodeCBOR({
          m: 'https://mint.test',
          u: 'sat',
          t: [
            {
              i: hexToBytes(id.slice(0, 16)),
              p: [
                {
                  a: 8,
                  s: '02595a333ef377a29f6756365bd46bf3b5e571dd7a44081822f3bd0bf03b358075',
                  c: hexToBytes(
                    '84d1b7291ae5737f3c851aa33cafe0f7afeb5ccb4da086c482bb85b7525e61547f1b5a6d1a01b1fed1f960d1a9d03327',
                  ),
                  si,
                },
              ],
            },
          ],
        }),
      );
    // The `si` map as it sits on the wire, so the assertion does not go through the decoder.
    const wireSi = (proof: Proof) => {
      const encoded = utils.getEncodedToken({ mint: 'https://mint.test', proofs: [proof] });
      const template = decodeCBOR(decodeBase64UrlToUint8(encoded.slice(6))) as {
        t: Array<{ p: Array<{ si: unknown }> }>;
      };
      return template.t[0].p[0].si;
    };
    const decode = (si: Record<string, unknown>) => utils.getDecodedToken(cashuB(si), [id]).proofs;

    test('are written back when the decoded proof is re-encoded', () => {
      const [proof] = decode({ k, ...extra });
      // A copy, as the wallet makes: the fields follow the spread.
      const copy = { ...proof, spend_info: { ...proof.spend_info } };
      expect(wireSi(copy)).toEqual({ k, ...extra });
    });

    test('stay out of the JSON form, so a stored proof re-encodes without them', () => {
      const [proof] = decode({ k, ...extra });
      expect(Object.keys(proof.spend_info!)).toEqual(['k']);
      expect(JSON.stringify(proof)).not.toMatch(/zz|beef/);
      const [json] = utils.serializeProofs(proof);
      expect(json).not.toMatch(/zz|beef/);
      const [stored] = utils.deserializeProofs([json]);
      expect(stored.spend_info).toEqual({ k: bytesToHex(k) });
      expect(wireSi(stored)).toEqual({ k });
    });

    test('leave a proof without them unmarked', () => {
      const [proof] = decode({ k });
      expect(Object.getOwnPropertySymbols(proof.spend_info!)).toEqual([]);
      expect(wireSi(proof)).toEqual({ k });
    });

    test('are not read from an si that is a byte string', () => {
      const [proof] = decode(new Uint8Array(4) as unknown as Record<string, unknown>);
      expect(proof.spend_info).toEqual({});
      expect(Object.getOwnPropertySymbols(proof.spend_info!)).toEqual([]);
    });

    test('do not excuse a malformed field beside them', () => {
      expect(() => decode({ k: 5, ...extra })).toThrow(/spend_info k/);
      expect(() => decode({ k, t: 5, ...extra })).toThrow(/spend_info tree/);
    });

    test('are dropped, without throwing, when a cashuA proof is re-encoded', () => {
      const cashuA =
        'cashuA' +
        encodeJsonToBase64Url({
          token: [
            {
              mint: 'https://mint.test',
              proofs: [
                {
                  id,
                  amount: 8,
                  secret: '02595a333ef377a29f6756365bd46bf3b5e571dd7a44081822f3bd0bf03b358075',
                  C: '84d1b7291ae5737f3c851aa33cafe0f7afeb5ccb4da086c482bb85b7525e61547f1b5a6d1a01b1fed1f960d1a9d03327',
                  spend_info: { k: bytesToHex(k), zz: 1 },
                },
              ],
            },
          ],
        });
      const [proof] = utils.getDecodedToken(cashuA, [id]).proofs;
      expect(wireSi(proof)).toEqual({ k });
    });
  });
});

describe('v3 transaction witnesses do not travel in tokens', () => {
  const v3Proof = {
    amount: 8,
    id: '0288553333aabbcc',
    secret: '025cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc',
    C: 'aa'.repeat(48),
    witness: JSON.stringify({ signatures: ['00'.repeat(64)] }),
    spend_info: { k: '00'.repeat(31) + '07' },
  };

  test('a witness is dropped on encode and on decode, spend info is kept', async () => {
    // A v3 witness signs one transaction's digest, so it can never verify against another. Kept on
    // receive it would sit where the new owner's own signature has to go, and their sweep would be
    // refused for a witness a stranger chose.
    const encoded = utils.getEncodedToken({
      mint: 'https://m.example',
      unit: 'sat',
      proofs: [v3Proof],
    } as never);
    const decoded = utils.getDecodedToken(encoded, ['0288553333aabbcc']);
    expect(decoded.proofs[0].witness).toBeUndefined();
    expect(decoded.proofs[0].spend_info).toEqual({ k: '00'.repeat(31) + '07' });
  });

  test('a pre-v3 witness still travels', async () => {
    const legacy = {
      amount: 8,
      id: '0088553333aabbcc',
      secret: '["P2PK",{"nonce":"a","data":"b"}]',
      C: '02' + 'aa'.repeat(32),
      witness: JSON.stringify({ signatures: ['00'.repeat(64)] }),
    };
    const decoded = utils.getDecodedToken(
      utils.getEncodedToken({ mint: 'https://m.example', unit: 'sat', proofs: [legacy] } as never),
      ['0088553333aabbcc'],
    );
    // Verbatim, not nested: re-encoding a decoded token must not stringify the witness again,
    // or the mint gets a JSON string where it expects the witness object.
    expect(decoded.proofs[0].witness).toBe(legacy.witness);
  });

  test('a pre-v3 witness survives any number of decode/encode round trips', async () => {
    const legacy = {
      amount: 8,
      id: '0088553333aabbcc',
      secret: '["P2PK",{"nonce":"a","data":"b"}]',
      C: '02' + 'aa'.repeat(32),
      witness: JSON.stringify({ signatures: ['11'.repeat(64)] }),
    };
    let token = utils.getEncodedToken({
      mint: 'https://m.example',
      unit: 'sat',
      proofs: [legacy],
    } as never);
    for (let i = 0; i < 3; i++) {
      const decoded = utils.getDecodedToken(token, ['0088553333aabbcc']);
      expect(decoded.proofs[0].witness).toBe(legacy.witness);
      token = utils.getEncodedToken(decoded);
    }
  });

  test('a pre-v3 witness travels even when its secret looks like a point', async () => {
    // A pre-v3 secret is an arbitrary string and may happen to be 33 point-shaped bytes of hex.
    // Its witness is a NUT-11 witness, which does travel, so the rule has to follow the keyset
    // (NUT-10) and not the secret's shape.
    const lookalike = {
      amount: 8,
      id: '0088553333aabbcc', // v1 keyset: pre-v3 rules apply to it
      secret: '025cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc',
      C: '02' + 'aa'.repeat(32),
      witness: JSON.stringify({ signatures: ['00'.repeat(64)] }),
    };
    const decoded = utils.getDecodedToken(
      utils.getEncodedToken({
        mint: 'https://m.example',
        unit: 'sat',
        proofs: [lookalike],
      } as never),
      ['0088553333aabbcc'],
    );
    expect(decoded.proofs[0].witness).toBeDefined();
  });
});

describe('verifyReceivedProofs: v3 spend info cascade', () => {
  test('an invalid spend info rejects and names the offending proof', async () => {
    const secret = bytesToHex(secp256k1.getPublicKey(hexToBytes('11'.repeat(32)), true));
    const proof: Proof = {
      id: `02${'ab'.repeat(32)}`,
      amount: Amount.from(1),
      secret,
      C: '00'.repeat(48),
      spend_info: { k: '22'.repeat(32) }, // a scalar that does not reconstruct the secret
    };
    const { invalid } = await utils.verifyReceivedProofs([proof], () => {
      throw new Error('keyset lookup must not be reached');
    });
    expect(invalid[0].error.message).toMatch(/does not match the proof secret.*keyset 02ab/);
  });

  test('spend info naming none of the fields has nothing to reconstruct', async () => {
    const proof: Proof = {
      id: `02${'ab'.repeat(32)}`,
      amount: Amount.from(1),
      secret: bytesToHex(secp256k1.getPublicKey(hexToBytes('11'.repeat(32)), true)),
      C: '00'.repeat(48),
      spend_info: {},
    };
    const { invalid } = await utils.verifyReceivedProofs([proof], () => {
      throw new Error('keyset lookup reached');
    });
    expect(invalid[0].error.message).toBe('keyset lookup reached');
  });
});

describe('nutroot proof helpers', () => {
  const nutrootProof = (spend_info?: Proof['spend_info']): Proof => ({
    id: `02${'ab'.repeat(32)}`,
    amount: Amount.from(1),
    secret: `02${'cd'.repeat(32)}`,
    C: '00'.repeat(48),
    ...(spend_info && { spend_info }),
  });

  test('isNutrootProof follows the keyset id', () => {
    expect(utils.isNutrootProof(nutrootProof())).toBe(true);
    expect(utils.isNutrootProof({ id: `03${'ab'.repeat(32)}` })).toBe(V4_ENABLED);
    expect(utils.isNutrootProof({ id: `00${'11'.repeat(16)}` })).toBe(false);
  });

  test('classifyNutrootSpendInfo picks bearer, script-only, receiver-keyed, disclosed, none', () => {
    const k = '11'.repeat(32);
    const E = `02${'22'.repeat(32)}`;
    const K = `02${'33'.repeat(32)}`;
    const u = '44'.repeat(32);
    const tree = ['aa'];
    expect(utils.classifyNutrootSpendInfo(nutrootProof({ k }))).toBe('bearer');
    expect(utils.classifyNutrootSpendInfo(nutrootProof({ E }))).toBe('receiver-keyed');
    // K rides beside E as a completeness check; precedence keeps it receiver-keyed
    expect(utils.classifyNutrootSpendInfo(nutrootProof({ E, K, tree }))).toBe('receiver-keyed');
    // u is the NUMS claim; an E beside it only blinds leaf keys (NUT-18)
    expect(utils.classifyNutrootSpendInfo(nutrootProof({ K, u, tree }))).toBe('script-only');
    expect(utils.classifyNutrootSpendInfo(nutrootProof({ E, K, u, tree }))).toBe('script-only');
    // K without u: the key path is held elsewhere, tree or not
    expect(utils.classifyNutrootSpendInfo(nutrootProof({ K, tree }))).toBe('disclosed');
    expect(utils.classifyNutrootSpendInfo(nutrootProof({ K }))).toBe('disclosed');
    expect(utils.classifyNutrootSpendInfo(nutrootProof({ tree }))).toBe('none');
    expect(utils.classifyNutrootSpendInfo(nutrootProof())).toBe('none');
  });
});

describe('bolt11PaymentHash', () => {
  // BOLT 11 test vector: "Please consider supporting this project", payment hash 0001..0102.
  const VECTOR =
    'lnbc1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq9qrsgq357wnc5r2ueh7ck6q93dj32dlqnls087fxdwk8qakdyafkq3yap9us6v52vjjsrvywa6rt52cm9r9zqt8r2t7mlcwspyetp5h2tztugp9lfyql';

  test('reads the payment hash from the spec vector', () => {
    expect(utils.bolt11PaymentHash(VECTOR)).toBe(
      '0001020304050607080900010203040506070809000102030405060708090102',
    );
    expect(utils.bolt11PaymentHash(VECTOR.toUpperCase())).toBe(
      '0001020304050607080900010203040506070809000102030405060708090102',
    );
  });

  test('bolt11PreimageMatches compares sha256(preimage) with the payment hash', () => {
    const preimage = 'ab'.repeat(32);
    const hash = bytesToHex(sha256(hexToBytes(preimage)));
    const invoice = bech32.encode(
      'lnbc',
      [...new Array<number>(7).fill(0), 1, 1, 20, ...bech32.toWords(hexToBytes(hash))].concat(
        new Array<number>(104).fill(0),
      ),
      false,
    );
    expect(utils.bolt11PreimageMatches(invoice, preimage)).toBe(true);
    expect(utils.bolt11PreimageMatches(invoice, preimage.toUpperCase())).toBe(true);
    expect(utils.bolt11PreimageMatches(invoice, 'cd'.repeat(32))).toBe(false);
    expect(utils.bolt11PreimageMatches(invoice, 'not-hex')).toBe(false);
  });

  test('rejects strings that are not invoices or carry no payment hash', () => {
    expect(() => utils.bolt11PaymentHash('lnbc1notbech32')).toThrow('Invalid BOLT11 invoice');
    expect(() => utils.bolt11PaymentHash(42 as unknown as string)).toThrow(
      'BOLT11 invoice must be a string',
    );
    // Timestamp and signature only: nothing tagged.
    const bare = bech32.encode('lnbc', new Array(7 + 104).fill(0), false);
    expect(() => utils.bolt11PaymentHash(bare)).toThrow('BOLT11 invoice has no payment hash');
    // A tagged field whose declared length runs into the signature.
    const truncated = bech32.encode(
      'lnbc',
      [...new Array<number>(7).fill(0), 1, 1, 20, ...new Array<number>(10 + 104).fill(0)],
      false,
    );
    expect(() => utils.bolt11PaymentHash(truncated)).toThrow('BOLT11 invoice has no payment hash');
    // 52 words carry 260 bits; the trailing four must be zero.
    const padded = bech32.encode(
      'lnbc',
      [...new Array<number>(7).fill(0), 1, 1, 20, ...new Array<number>(51).fill(0), 31].concat(
        new Array<number>(104).fill(0),
      ),
      false,
    );
    expect(() => utils.bolt11PaymentHash(padded)).toThrow('Invalid BOLT11 payment hash');
  });
});

describe('getDecodedToken whitespace', () => {
  test('a token pasted with surrounding whitespace decodes', () => {
    const ids = ['009a1f293253e41e'];
    expect(utils.getDecodedToken(`\n  ${V3_TOKEN}\n`, ids)).toStrictEqual(
      utils.getDecodedToken(V3_TOKEN, ids),
    );
  });
});

describe('numberToHexPadded64', () => {
  test('round trips a 32-byte scalar through hexToNumber', () => {
    const hex = 'ff'.padStart(64, '0');
    expect(numberToHexPadded64(hexToNumber(hex))).toBe(hex);
    expect(numberToHexPadded64(2n ** 256n - 1n)).toBe('f'.repeat(64));
  });

  test('rejects a scalar that does not fit in 32 bytes', () => {
    expect(() => numberToHexPadded64(-1n)).toThrow(/range/);
    expect(() => numberToHexPadded64(2n ** 256n)).toThrow(/range/);
    expect(() => numberToHexPadded64(1 as unknown as bigint)).toThrow(/bigint/);
  });
});
