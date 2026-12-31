import { schnorr } from '@noble/curves/secp256k1.js';
import { describe, expect, test, vi } from 'vitest';

import {
  computeMessageDigest,
  schnorrSignDigest,
  schnorrVerifyMessage,
} from '../../src/crypto/core';
import { getPubKeyFromPrivKey } from '../../src/crypto/curve_secp';
import { createP2PKsecret, getP2PKWitnessSignatures } from '../../src/crypto/NUT11';
import {
  nutrootScriptDigest,
  serializeNutrootLeaf,
  type NutrootLeaf,
} from '../../src/crypto/nutroot';
import {
  inputsForPayload,
  proofInputContextKey,
  readTranscriptContainers,
} from '../../src/crypto/transcript';
import { Amount } from '../../src/model/Amount';
import { CashuNip07, type Nip07Like } from '../../src/model/CashuNip07';
import type { Proof } from '../../src/model/types';
import { bytesToHex, hexToBytes } from '../../src/utils';
import type { LeafSpendOption } from '../../src/wallet/types';
import vectors from '../vectors/nutroot-v3.json';

const KEYSET = vectors.nut13_v3.keyset_id;
const PRIV = '11'.repeat(32);
const PUB = bytesToHex(getPubKeyFromPrivKey(hexToBytes(PRIV)));
const XONLY = PUB.slice(2);
const OTHER = bytesToHex(getPubKeyFromPrivKey(hexToBytes('22'.repeat(32))));

const LEAF: NutrootLeaf = { type: 'threshold', n: 1, keys: [PUB] };
const SECRET = `02${'33'.repeat(32)}`;
const inputs = inputsForPayload({
  inputs: [{ amount: 1, id: KEYSET, secret: SECRET, C: '02' + 'aa'.repeat(32) }],
  outputs: [{ amount: 1, id: KEYSET, B_: '02' + 'bb'.repeat(32) }],
});
const MESSAGE = inputs.transactionMessage;
const { inputContainer: CONTAINER, digest: DIGEST } = inputs.proofs.get(
  proofInputContextKey({ keysetId: KEYSET, secret: SECRET }),
)!;
const LEAF_HEX = bytesToHex(serializeNutrootLeaf(LEAF));
// What a script-path cosigner signs for LEAF (NUT-10).
const SCRIPT_DIGEST = nutrootScriptDigest(DIGEST, serializeNutrootLeaf(LEAF));

// An extension that implements the safe method through the reference signer.
const safeSigner: Nip07Like = {
  getPublicKey: async () => XONLY,
  nip60: { signTransaction: CashuNip07.transactionSigner(PRIV) },
};
// Alby-style: raw digest signing only.
const rawSigner: Nip07Like = {
  getPublicKey: async () => XONLY,
  signSchnorr: async (h) => schnorrSignDigest(h, PRIV),
};
// nos2x-style: nip60.signSecret only.
const signSecret = async (secret: string) => {
  const hash = computeMessageDigest(secret, true);
  return { hash, sig: schnorrSignDigest(hash, PRIV), pubkey: XONLY };
};
const secretSigner: Nip07Like = { getPublicKey: async () => XONLY, nip60: { signSecret } };

const p2pkProof = (secret: string, witness?: Proof['witness']): Proof => ({
  id: `00${'11'.repeat(3)}`,
  amount: Amount.from(1),
  secret,
  C: `02${'44'.repeat(32)}`,
  ...(witness && { witness }),
});
const signaturesOf = (proof: Proof) =>
  (proof.witness as { signatures?: string[] } | undefined)?.signatures ?? [];

const option = (over: Partial<LeafSpendOption>): LeafSpendOption => ({
  leafIndex: 0,
  leaf: LEAF,
  heldKeys: [],
  satisfiable: false,
  blockedBy: 'threshold',
  ...over,
});

describe('CashuNip07', () => {
  test('pubkey is the 02-prefixed form leaves list', async () => {
    expect(await CashuNip07.pubkey(safeSigner)).toBe(`02${XONLY}`);
    await expect(CashuNip07.pubkey({})).rejects.toThrow('getPublicKey');
    await expect(CashuNip07.pubkey({ getPublicKey: async () => 'not-hex' })).rejects.toThrow(
      /32-byte hex/,
    );
    await expect(CashuNip07.pubkey({ getPublicKey: async () => 'ff'.repeat(32) })).rejects.toThrow(
      /not a valid secp256k1 point/,
    );
  });

  test('canSignTransaction needs signTransaction or signSchnorr', () => {
    expect(CashuNip07.canSignTransaction(safeSigner)).toBe(true);
    expect(CashuNip07.canSignTransaction(rawSigner)).toBe(true);
    expect(CashuNip07.canSignTransaction({ getPublicKey: async () => XONLY })).toBe(false);
  });

  test('cosign prefers signTransaction and verifies over the digest', async () => {
    const [sig] = await CashuNip07.cosigner(safeSigner)({
      digest: SCRIPT_DIGEST,
      leaf: LEAF,
      transactionMessage: MESSAGE,
      inputContainer: CONTAINER,
    });
    expect(schnorr.verify(hexToBytes(sig), SCRIPT_DIGEST, hexToBytes(XONLY))).toBe(true);
  });

  test('cosign falls back to signSchnorr, and refuses with neither', async () => {
    const [sig] = await CashuNip07.cosigner(rawSigner)({
      digest: SCRIPT_DIGEST,
      leaf: LEAF,
      transactionMessage: MESSAGE,
      inputContainer: CONTAINER,
    });
    expect(schnorr.verify(hexToBytes(sig), SCRIPT_DIGEST, hexToBytes(XONLY))).toBe(true);
    await expect(
      CashuNip07.cosigner({})({
        digest: SCRIPT_DIGEST,
        leaf: LEAF,
        transactionMessage: MESSAGE,
        inputContainer: CONTAINER,
      }),
    ).rejects.toThrow('cannot sign');
  });

  test('cosign rejects a signer that hashed something else', async () => {
    const liar: Nip07Like = {
      nip60: { signTransaction: async () => ({ hash: '00'.repeat(32), sig: '', pubkey: XONLY }) },
    };
    await expect(
      CashuNip07.cosigner(liar)({
        digest: SCRIPT_DIGEST,
        leaf: LEAF,
        transactionMessage: MESSAGE,
        inputContainer: CONTAINER,
      }),
    ).rejects.toThrow('different message');
    // A signer that takes no leaf signs the bare input digest, which no script path accepts.
    const leafless: Nip07Like = {
      nip60: { signTransaction: async (m, c) => CashuNip07.transactionSigner(PRIV)(m, c) },
    };
    await expect(
      CashuNip07.cosigner(leafless)({
        digest: SCRIPT_DIGEST,
        leaf: LEAF,
        transactionMessage: MESSAGE,
        inputContainer: CONTAINER,
      }),
    ).rejects.toThrow('different message');
  });

  test('quoteSigner signs a v3 quote through signTransaction and a legacy one through signSchnorr', async () => {
    const quote = inputsForPayload({
      mintQuotes: [{ quoteId: 'q1', amount: 1, lockKey: `02${'11'.repeat(32)}`, issued: 0 }],
      outputs: [{ amount: 1, id: KEYSET, B_: '02' + 'bb'.repeat(32) }],
    });
    const { digest, inputContainer } = quote.quotes.get('q1')!;
    const v3 = {
      digest,
      quoteId: 'q1',
      outputs: [],
      transactionMessage: quote.transactionMessage,
      inputContainer,
    };
    const sig = await CashuNip07.quoteSigner(safeSigner)(v3);
    expect(schnorr.verify(hexToBytes(sig), digest, hexToBytes(XONLY))).toBe(true);
    // A legacy quote carries no transcript, so only a raw digest signer can help.
    const legacy = { digest: hexToBytes('cc'.repeat(32)), quoteId: 'q2', outputs: [] };
    expect(
      schnorr.verify(
        hexToBytes(await CashuNip07.quoteSigner(rawSigner)(legacy)),
        legacy.digest,
        hexToBytes(XONLY),
      ),
    ).toBe(true);
    await expect(CashuNip07.quoteSigner(safeSigner)(legacy)).rejects.toThrow(
      /cannot sign a mint quote/,
    );
    await expect(CashuNip07.quoteSigner(secretSigner)(v3)).rejects.toThrow(
      /cannot sign a mint quote/,
    );
  });

  test('quoteSigner rejects a signer that hashed something else', async () => {
    const quote = inputsForPayload({
      mintQuotes: [{ quoteId: 'q1', amount: 1, lockKey: `02${'11'.repeat(32)}`, issued: 0 }],
      outputs: [{ amount: 1, id: KEYSET, B_: '02' + 'bb'.repeat(32) }],
    });
    const { digest, inputContainer } = quote.quotes.get('q1')!;
    const liar: Nip07Like = {
      nip60: {
        signTransaction: async () => ({
          hash: '00'.repeat(32),
          sig: '00'.repeat(64),
          pubkey: XONLY,
        }),
      },
    };
    await expect(
      CashuNip07.quoteSigner(liar)({
        digest,
        quoteId: 'q1',
        outputs: [],
        transactionMessage: quote.transactionMessage,
        inputContainer,
      }),
    ).rejects.toThrow(/different message/);
  });

  test('transactionSigner refuses anything that is not a transcript, or a foreign container', async () => {
    const inputContainerHex = bytesToHex(CONTAINER);
    const messageHex = bytesToHex(MESSAGE);
    const sign = CashuNip07.transactionSigner(PRIV);
    // An event id, or any other 32 bytes, must never come out signed.
    await expect(sign('00'.repeat(32), inputContainerHex)).rejects.toThrow(
      'not a Cashu transaction',
    );
    await expect(sign(bytesToHex(MESSAGE.subarray(1)), inputContainerHex)).rejects.toThrow();
    // A container the message does not carry signs nothing: the derived digest would cover an
    // input of some other transaction.
    await expect(sign(messageHex, '01000411223344')).rejects.toThrow(
      'not part of this transaction',
    );
    // An output container is part of the message, but there is no input digest to sign for it.
    const output = readTranscriptContainers(MESSAGE).find((record) => record[0] >> 4 === 2);
    expect(output).toBeDefined();
    await expect(sign(messageHex, bytesToHex(output!))).rejects.toThrow('not a transaction input');
    const signed = await sign(messageHex, inputContainerHex);
    expect(signed.hash).toBe(bytesToHex(DIGEST));
    expect(signed.pubkey).toBe(XONLY);
    // A byte key signs the same as its hex form, and the signer keeps its own copy of it.
    // A Buffer's slice() is a view, so it is the case that needs a real copy.
    for (const keyBytes of [hexToBytes(PRIV), Buffer.from(PRIV, 'hex')]) {
      const signBytes = CashuNip07.transactionSigner(keyBytes);
      keyBytes.fill(0);
      const bytesKey = await signBytes(messageHex, inputContainerHex);
      expect(schnorr.verify(hexToBytes(bytesKey.sig), DIGEST, hexToBytes(XONLY))).toBe(true);
    }
    // A key that is not a valid scalar is refused when the signer is made.
    expect(() => CashuNip07.transactionSigner('00'.repeat(32))).toThrow();
    // With a leaf it signs that leaf's script digest, and refuses bytes that are not a leaf.
    const forLeaf = await sign(messageHex, inputContainerHex, LEAF_HEX);
    expect(forLeaf.hash).toBe(bytesToHex(SCRIPT_DIGEST));
    const refuses = (leafHex: string, why: string) =>
      expect(sign(messageHex, inputContainerHex, leafHex)).rejects.toThrow(why);
    await refuses('00ff', 'not a nutroot leaf');
    await refuses('zz', 'not a nutroot leaf');
    // A leaf this key cannot spend gets no signature: a commit leaf, or one listing another key.
    await refuses(`0004080020${'11'.repeat(32)}`, 'does not list this key');
    await refuses(
      bytesToHex(serializeNutrootLeaf({ type: 'threshold', n: 1, keys: [OTHER] })),
      'does not list this key',
    );
  });

  test('completesLeaf: listed, not held, one short of n, and only then', () => {
    expect(CashuNip07.completesLeaf(option({}), PUB)).toBe(true);
    expect(CashuNip07.completesLeaf(option({}), XONLY)).toBe(true); // x-only accepted
    expect(CashuNip07.completesLeaf(option({}), `02${XONLY}`)).toBe(true); // either parity prefix
    expect(CashuNip07.completesLeaf(option({}), OTHER)).toBe(false); // not listed
    const inert = { ...option({}), leaf: { type: 'commit' as const, hash: '00'.repeat(32) } };
    expect(CashuNip07.completesLeaf(inert, PUB)).toBe(false); // a commit leaf has no signers
    expect(CashuNip07.completesLeaf(option({ satisfiable: true, blockedBy: undefined }), PUB)).toBe(
      false,
    );
    expect(CashuNip07.completesLeaf(option({ blockedBy: 'locktime' }), PUB)).toBe(false);
    expect(
      CashuNip07.completesLeaf(
        option({ heldKeys: [{ keyIndex: 0, pubkey: PUB, blinded: false }] }),
        PUB,
      ),
    ).toBe(false); // already held
    const twoOfThree: NutrootLeaf = {
      type: 'threshold',
      n: 2,
      keys: [PUB, OTHER, `02${'44'.repeat(32)}`],
    };
    expect(CashuNip07.completesLeaf(option({ leaf: twoOfThree }), PUB)).toBe(false); // two short
    expect(
      CashuNip07.completesLeaf(
        option({ leaf: twoOfThree, heldKeys: [{ keyIndex: 1, pubkey: OTHER, blinded: false }] }),
        PUB,
      ),
    ).toBe(true);
  });

  test('signP2PK signs a NUT-11 secret through signSecret, signString or signSchnorr', async () => {
    const proof = p2pkProof(createP2PKsecret(PUB));
    for (const nostr of [
      secretSigner,
      { getPublicKey: async () => XONLY, signString: signSecret },
      rawSigner,
    ]) {
      const [signed] = await CashuNip07.signP2PK(nostr, [proof]);
      expect(signaturesOf(signed)).toHaveLength(1);
      expect(schnorrVerifyMessage(signaturesOf(signed)[0], proof.secret, PUB)).toBe(true);
    }
    expect(CashuNip07.canSignP2PK(secretSigner)).toBe(true);
    expect(CashuNip07.canSignP2PK({ getPublicKey: async () => XONLY })).toBe(false);
  });

  test('the adapter methods work destructured, without a receiver', async () => {
    const { pubkey, signP2PK } = CashuNip07;
    const nostr: Nip07Like = {
      getPublicKey: async () => XONLY,
      signSchnorr: async (hash) => bytesToHex(schnorr.sign(hexToBytes(hash), hexToBytes(PRIV))),
    };
    await expect(pubkey(nostr)).resolves.toBe(`02${XONLY}`);
    await expect(signP2PK(nostr, [])).resolves.toEqual([]);
  });

  test('signP2PK drops existing witness entries no listed key signed', async () => {
    const proof = {
      ...p2pkProof(createP2PKsecret(PUB)),
      witness: { signatures: ['junk', 'ab'.repeat(64)] },
    };
    const [signed] = await CashuNip07.signP2PK(secretSigner, [proof]);
    expect(signaturesOf(signed)).toHaveLength(1);
    expect(schnorrVerifyMessage(signaturesOf(signed)[0], proof.secret, PUB)).toBe(true);
  });

  test('signP2PK leaves alone what it should not touch', async () => {
    const mine = p2pkProof(createP2PKsecret(PUB));
    const [once] = await CashuNip07.signP2PK(secretSigner, [mine]);
    const [twice] = await CashuNip07.signP2PK(secretSigner, [once]); // already signed
    expect(signaturesOf(twice)).toHaveLength(1);
    // Already signed, but with an entry no listed key made: that entry is left out.
    const stuffed = { ...once, witness: { signatures: ['ab'.repeat(64), ...signaturesOf(once)] } };
    const [cleaned] = await CashuNip07.signP2PK(secretSigner, [stuffed]);
    expect(signaturesOf(cleaned)).toEqual(signaturesOf(once));
    const untouched = [
      p2pkProof(createP2PKsecret(OTHER)), // not my key
      p2pkProof(createP2PKsecret(PUB, [['sigflag', 'SIG_ALL']])), // transaction message
      p2pkProof('plain-secret'), // no conditions
      p2pkProof(`02${'33'.repeat(32)}`), // v3 point secret
    ];
    const out = await CashuNip07.signP2PK(secretSigner, untouched);
    expect(out).toEqual(untouched);
    await expect(CashuNip07.signP2PK({ getPublicKey: async () => XONLY }, [mine])).rejects.toThrow(
      'cannot sign',
    );
  });

  test('signP2PK rejects a signer that hashed something else or signed with another key', async () => {
    const proof = p2pkProof(createP2PKsecret(PUB));
    const wrongHash: Nip07Like = {
      getPublicKey: async () => XONLY,
      nip60: { signSecret: async (s) => ({ ...(await signSecret(s)), hash: '00'.repeat(32) }) },
    };
    await expect(CashuNip07.signP2PK(wrongHash, [proof])).rejects.toThrow('different secret');
    const badSig: Nip07Like = {
      getPublicKey: async () => XONLY,
      signSchnorr: async () => '00'.repeat(64),
    };
    await expect(CashuNip07.signP2PK(badSig, [proof])).rejects.toThrow('does not verify');
  });

  test('signP2PK refuses a witness already at the signature limit before prompting', async () => {
    const full = {
      ...p2pkProof(createP2PKsecret(PUB)),
      witness: { signatures: Array.from({ length: 64 }, () => 'ab'.repeat(64)) },
    };
    const prompted = vi.fn(signSecret);
    const nostr: Nip07Like = { getPublicKey: async () => XONLY, nip60: { signSecret: prompted } };
    await expect(CashuNip07.signP2PK(nostr, [full])).rejects.toThrow(/signature limit/);
    expect(prompted).not.toHaveBeenCalled();
  });

  test('signP2PK keeps a co-signature added to the proof while the prompt was open', async () => {
    const otherPriv = '22'.repeat(32);
    const proof = p2pkProof(
      createP2PKsecret(PUB, [
        ['pubkeys', OTHER],
        ['n_sigs', '2'],
      ]),
    );
    const coSign = async (secret: string) => {
      const sig = schnorrSignDigest(computeMessageDigest(secret, true), otherPriv);
      proof.witness = { signatures: [sig] };
      return signSecret(secret);
    };
    const nostr: Nip07Like = { getPublicKey: async () => XONLY, nip60: { signSecret: coSign } };
    const [signed] = await CashuNip07.signP2PK(nostr, [proof]);
    expect(getP2PKWitnessSignatures(signed.witness)).toHaveLength(2);
  });

  test('nip60Keys reads privkey and mint tags from the decrypted content', async () => {
    const nostr: Nip07Like = {
      nip44: {
        decrypt: async (pubkey, content) =>
          pubkey === XONLY && content === 'ct'
            ? JSON.stringify([['privkey', PRIV], ['mint', 'https://m'], ['other', 'x'], 'junk'])
            : 'nope',
      },
    };
    expect(await CashuNip07.nip60Keys(nostr, XONLY, 'ct')).toEqual({
      privkeys: [PRIV],
      mints: ['https://m'],
    });
    await expect(CashuNip07.nip60Keys(nostr, XONLY, 'bad')).rejects.toThrow('JSON');
    const object: Nip07Like = { nip44: { decrypt: async () => '{"privkey":"x"}' } };
    await expect(CashuNip07.nip60Keys(object, XONLY, 'ct')).rejects.toThrow('tag list');
    await expect(CashuNip07.nip60Keys({}, XONLY, 'ct')).rejects.toThrow('nip44');
  });
});
