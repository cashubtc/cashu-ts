import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { bech32 } from '@scure/base';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

/**
 * Signs a fresh mainnet BOLT11 invoice for `amount` (eg `'20u'`, `'210n'`) that nobody can pay.
 *
 * @remarks
 * For melt tests against a FakeWallet mint, which settles each payment hash only once.
 */
export function fakeInvoice(amount: string): string {
  const hrp = `lnbc${amount}`;
  const words = toUintWords(Math.floor(Date.now() / 1000), 7);
  const tag = (code: string, data: number[]) =>
    words.push(CHARSET.indexOf(code), ...toUintWords(data.length, 2), ...data);
  tag('p', bech32.toWords(randomBytes(32))); // payment hash
  tag('s', bech32.toWords(randomBytes(32))); // payment secret
  tag('d', []);
  tag('x', toUintWords(3600, 2));
  tag('9', [1, 0, 0, 0]); // feature bits, as the old fixture invoices carried
  const signed = new Uint8Array([...utf8ToBytes(hrp), ...wordsToPaddedBytes(words)]);
  const sig = secp256k1.sign(sha256(signed), secp256k1.utils.randomSecretKey(), {
    prehash: false,
    format: 'recovered',
  });
  // noble puts the recovery id first, BOLT11 last.
  const rsRecid = new Uint8Array([...sig.subarray(1), sig[0]]);
  return bech32.encode(hrp, [...words, ...bech32.toWords(rsRecid)], false);
}

function toUintWords(n: number, len: number): number[] {
  return Array.from({ length: len }, (_, i) => Math.floor(n / 32 ** (len - 1 - i)) % 32);
}

function wordsToPaddedBytes(words: number[]): Uint8Array {
  const bits = words.map((w) => w.toString(2).padStart(5, '0')).join('');
  const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  return Uint8Array.from(padded.match(/.{8}/g)!, (b) => parseInt(b, 2));
}
