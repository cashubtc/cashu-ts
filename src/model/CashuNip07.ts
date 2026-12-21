import { equalBytes } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { computeMessageDigest, schnorrSignDigest, schnorrVerifyDigest } from '../crypto/core';
import { isNutrootSecret } from '../crypto/curve_bls';
import { getPubKeyFromPrivKey, normalizeSecpPubkey } from '../crypto/curve_secp';
import {
  getP2PKExpectedWitnessPubkeys,
  getP2PKSigFlag,
  cleanP2PKWitness,
  hasP2PKSignedProof,
  keepValidKeySignatures,
  parseP2PKSecret,
  parseWitnessData,
} from '../crypto/NUT11';
import {
  isNutrootConditionLeaf,
  nutrootScriptDigest,
  parseNutrootLeafHex,
  serializeNutrootLeafHex,
  type NutrootLeaf,
} from '../crypto/nutroot';
import { inputDigest, readTranscriptContainers } from '../crypto/transcript';
import { bytesToHex, hexToBytes } from '../utils';
import { MAX_P2PK_SIGNATURES } from '../utils/limits';
import type { MintProofsConfig, ScriptPathPlan, LeafSpendOption } from '../wallet/types';

import { CTSError } from './Errors';
import type { Proof } from './types';

/**
 * What an extension returns from `nip60.signSecret`, `signString` and `nip60.signTransaction`: the
 * hash it signed, the signature, and its x-only pubkey, all hex.
 */
export type Nip07SignedHash = { hash: string; sig: string; pubkey: string };

/**
 * The slice of a NIP-07 `window.nostr` this adapter reads. Every member is optional: extensions
 * differ, and the adapter degrades to whatever is present.
 */
export type Nip07Like = {
  getPublicKey?: () => Promise<string>;
  /**
   * Sign an arbitrary 32-byte digest, hex in and hex out. Alby ships this; most signers refuse it
   * because it also signs event ids, which is why `nip60.signTransaction` exists.
   */
  signSchnorr?: (digestHex: string) => Promise<string>;
  /**
   * Sign `sha256(secret)` for a NUT-11 proof: the older name of `nip60.signSecret`, as shipped by
   * AKA Profiles.
   */
  signString?: (secret: string) => Promise<Nip07SignedHash>;
  nip44?: { decrypt: (pubkey: string, ciphertext: string) => Promise<string> };
  nip60?: {
    /**
     * Sign `sha256(secret)` for a NUT-11 proof (NIP-60), returning the hash it signed and its key.
     */
    signSecret?: (secret: string) => Promise<Nip07SignedHash>;
    /**
     * Sign one input of a nutroot transaction (NUT-10): the signer derives the input digest from
     * the TLV transcript and the input's own container record, so it can refuse anything that is
     * not a transcript carrying that container. With `leafHex` it signs that leaf's script digest.
     * See {@link CashuNip07Api.transactionSigner}.
     */
    signTransaction?: (
      messageHex: string,
      inputContainerHex: string,
      leafHex?: string,
    ) => Promise<Nip07SignedHash>;
  };
};

export type CashuNip07Api = {
  /**
   * The extension's key as a 02-prefixed compressed pubkey, the form nutroot leaves list.
   */
  pubkey(nostr: Nip07Like): Promise<string>;
  /**
   * Whether the extension can sign a nutroot transaction at all.
   */
  canSignTransaction(nostr: Nip07Like): boolean;
  /**
   * Whether the extension can sign a NUT-11 secret at all.
   */
  canSignP2PK(nostr: Nip07Like): boolean;
  /**
   * Adds the extension's NUT-11 signature to every proof that wants one (pre-v3 keysets).
   *
   * @remarks
   * Prefers `nip60.signSecret` (or its older name `signString`), whose reply is checked against the
   * secret's hash and the extension's key, then `signSchnorr` over the hash. Skips proofs that do
   * not list the key, already carry its signature, or are `SIG_ALL` (that message covers the
   * transaction). Blinded (P2BK) keys never match. v3 proofs pass through untouched.
   */
  signP2PK(nostr: Nip07Like, proofs: Proof[]): Promise<Proof[]>;
  /**
   * A {@link ScriptPathPlan.cosign} hook that signs through the extension.
   *
   * @remarks
   * Prefers `nip60.signTransaction` (the signer sees the tagged message and checks it), falling
   * back to `signSchnorr` over the digest. Throws if the extension offers neither.
   */
  cosigner(nostr: Nip07Like): NonNullable<ScriptPathPlan['cosign']>;
  /**
   * A {@link MintProofsConfig.sign} callback that signs a locked mint quote through the extension.
   *
   * @remarks
   * Same preference as `cosigner`: `nip60.signTransaction` when the quote is a v3 transaction input
   * (the request carries the transaction message and input container), else `signSchnorr` over the
   * digest. The extension can only sign for a quote locked to its own key.
   */
  quoteSigner(nostr: Nip07Like): NonNullable<MintProofsConfig['sign']>;
  /**
   * Whether one signature from `pubkey` turns this leaf satisfiable: the leaf lists the key
   * verbatim (matched by x-coordinate; a blinded slot never matches), it is not already held, and
   * one more signature meets `n`.
   */
  completesLeaf(option: LeafSpendOption, pubkey: string): boolean;
  /**
   * The private keys and mints of a NIP-60 wallet event, decrypted by the extension.
   *
   * @param pubkey The wallet owner's x-only pubkey, as `nip44.decrypt` expects.
   * @param content The wallet event's encrypted `content`; fetching the event is the caller's.
   */
  nip60Keys(
    nostr: Nip07Like,
    pubkey: string,
    content: string,
  ): Promise<{ privkeys: string[]; mints: string[] }>;
  /**
   * Reference implementation of `nip60.signTransaction` for one key, for extension authors and
   * tests: the returned function has the extension method's signature.
   *
   * @remarks
   * Takes the private key, which a page never has: this is the extension's side of the contract,
   * not a substitute for calling the extension. The signer refuses any message that is not a
   * well-formed transcript carrying the container, so an event id (or anything else) can never pass
   * through it. With `leafHex` (a script-path spend) it signs that leaf's script digest, and
   * refuses a leaf that does not list its key.
   */
  transactionSigner(
    secretKey: string | Uint8Array,
  ): (messageHex: string, inputContainerHex: string, leafHex?: string) => Promise<Nip07SignedHash>;
};

// BIP-340 verifies on x alone, and a leaf may list the key with either parity, so matching is
// by x-coordinate; NIP-07 hands out x-only keys, presented with the conventional 02 prefix.
const xOnly = (pubkey: string): string => pubkey.toLowerCase().slice(-64);

/**
 * One digest through the extension: `nip60.signTransaction` when the transcript and input container
 * are known (the signer derives and checks the digest itself), else `signSchnorr`. `leafHex` is the
 * revealed leaf of a script-path spend.
 */
async function signDigest(
  nostr: Nip07Like,
  digest: Uint8Array,
  transactionMessage: Uint8Array | undefined,
  inputContainer: Uint8Array | undefined,
  what: string,
  leafHex?: string,
): Promise<string> {
  const digestHex = bytesToHex(digest);
  if (transactionMessage && inputContainer && nostr.nip60?.signTransaction) {
    const signed = await nostr.nip60.signTransaction(
      bytesToHex(transactionMessage),
      bytesToHex(inputContainer),
      ...(leafHex === undefined ? [] : [leafHex]),
    );
    if (signed.hash.toLowerCase() !== digestHex) {
      throw new CTSError('NIP-07 signer signed a different message');
    }
    return signed.sig;
  }
  if (nostr.signSchnorr) return nostr.signSchnorr(digestHex);
  throw new CTSError(`NIP-07 signer cannot sign ${what}`);
}

/**
 * Adapts a NIP-07 browser signer to nutroot spending: no relays, no events, only `window.nostr`.
 */
export const CashuNip07: CashuNip07Api = {
  async pubkey(nostr) {
    if (!nostr.getPublicKey) throw new CTSError('NIP-07 signer has no getPublicKey');
    const pubkey = await nostr.getPublicKey();
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) {
      throw new CTSError('NIP-07 getPublicKey must return a 32-byte hex public key');
    }
    return normalizeSecpPubkey(`02${pubkey}`);
  },

  canSignTransaction(nostr) {
    return Boolean(nostr.nip60?.signTransaction ?? nostr.signSchnorr);
  },

  canSignP2PK(nostr) {
    return Boolean(nostr.nip60?.signSecret ?? nostr.signString ?? nostr.signSchnorr);
  },

  async signP2PK(nostr, proofs) {
    const pubkey = await CashuNip07.pubkey(nostr);
    const x = xOnly(pubkey);
    const signSecret = nostr.nip60?.signSecret ?? nostr.signString;
    const out: Proof[] = [];
    for (const proof of proofs) {
      if (isNutrootSecret(proof.secret)) {
        out.push(proof);
        continue;
      }
      let expected: string[];
      try {
        expected = getP2PKExpectedWitnessPubkeys(proof.secret);
      } catch {
        out.push(proof); // not a P2PK secret
        continue;
      }
      if (getP2PKSigFlag(proof.secret) === 'SIG_ALL' || !expected.some((k) => xOnly(k) === x)) {
        out.push(proof);
        continue;
      }
      const secret = parseP2PKSecret(proof.secret);
      if (hasP2PKSignedProof(pubkey, proof)) {
        out.push(cleanP2PKWitness(proof, secret));
        continue;
      }
      // Read once before the extension prompts, so the user is never asked for a signature that
      // would make the witness unspendable, and again after, as a co-signer may have added to the
      // shared proof while the prompt was open.
      const digestHex = computeMessageDigest(proof.secret, true);
      const currentWitness = () => {
        const witness = parseWitnessData(proof.witness);
        const held: string[] = witness?.signatures ?? [];
        if (held.length >= MAX_P2PK_SIGNATURES) {
          throw new CTSError(`Witness already at the ${MAX_P2PK_SIGNATURES}-signature limit`);
        }
        // Only SIG_INPUTS proofs are signed here: keep what the lock's listed keys signed.
        return { witness, signatures: keepValidKeySignatures(secret, digestHex, held) };
      };
      currentWitness();
      let sig: string;
      if (signSecret) {
        const signed = await signSecret(proof.secret);
        if (signed.hash.toLowerCase() !== digestHex || xOnly(signed.pubkey) !== x) {
          throw new CTSError('NIP-07 signer signed a different secret or key');
        }
        sig = signed.sig;
      } else if (nostr.signSchnorr) {
        sig = await nostr.signSchnorr(digestHex);
      } else {
        throw new CTSError('NIP-07 signer cannot sign a NUT-11 secret');
      }
      if (!schnorrVerifyDigest(sig, digestHex, pubkey)) {
        throw new CTSError('NIP-07 signature does not verify for its key');
      }
      const { witness, signatures } = currentWitness();
      out.push({
        ...proof,
        witness: {
          ...witness,
          signatures: keepValidKeySignatures(secret, digestHex, [...signatures, sig]),
        },
      });
    }
    return out;
  },

  cosigner(nostr) {
    return async ({ digest, transactionMessage, inputContainer, leaf }) => [
      await signDigest(
        nostr,
        digest,
        transactionMessage,
        inputContainer,
        'a nutroot transaction',
        serializeNutrootLeafHex(leaf),
      ),
    ];
  },

  quoteSigner(nostr) {
    return ({ digest, transactionMessage, inputContainer }) =>
      signDigest(nostr, digest, transactionMessage, inputContainer, 'a mint quote');
  },

  completesLeaf(option, pubkey) {
    const x = xOnly(pubkey);
    const leaf = option.leaf;
    if (leaf.type === 'commit' || leaf.type === 'unknown') return false;
    const keyIndex = leaf.keys.findIndex((k) => xOnly(k) === x);
    if (keyIndex < 0 || option.heldKeys.some((k) => k.keyIndex === keyIndex)) return false;
    return (
      !option.satisfiable &&
      option.blockedBy === 'threshold' &&
      option.heldKeys.length + 1 >= leaf.n
    );
  },

  async nip60Keys(nostr, pubkey, content) {
    if (!nostr.nip44?.decrypt) throw new CTSError('NIP-07 signer has no nip44.decrypt');
    let tags: unknown;
    try {
      tags = JSON.parse(await nostr.nip44.decrypt(pubkey, content));
    } catch (e) {
      throw new CTSError('NIP-60 wallet content did not decrypt to JSON', { cause: e });
    }
    if (!Array.isArray(tags)) throw new CTSError('NIP-60 wallet content is not a tag list');
    const values = (name: string) =>
      tags
        .filter(
          (t): t is [string, string] =>
            Array.isArray(t) && t[0] === name && typeof t[1] === 'string',
        )
        .map((t) => t[1]);
    return { privkeys: values('privkey'), mints: values('mint') };
  },

  transactionSigner(secretKey) {
    const key = typeof secretKey === 'string' ? hexToBytes(secretKey) : Uint8Array.from(secretKey);
    const pubkey = bytesToHex(getPubKeyFromPrivKey(key).subarray(1));
    const sign = (messageHex: string, inputContainerHex: string, leafHex?: string) => {
      const message = hexToBytes(messageHex);
      let records: Uint8Array[];
      try {
        records = readTranscriptContainers(message);
      } catch {
        throw new CTSError('Refusing to sign: not a Cashu transaction message');
      }
      // The signed value is derived here rather than trusted: the container must be a record of the
      // transcript this message carries, or the signature covers nothing real.
      const container = hexToBytes(inputContainerHex);
      if (!records.some((record) => equalBytes(record, container))) {
        throw new CTSError('Refusing to sign: input container is not part of this transaction');
      }
      // NUT-00: the high nibble of a container type is its section, and 0x1n is an input.
      if (container[0] >> 4 !== 1) {
        throw new CTSError('Refusing to sign: container is not a transaction input');
      }
      let hash = inputDigest(sha256(message), container);
      if (leafHex !== undefined) {
        let leaf: NutrootLeaf;
        try {
          leaf = parseNutrootLeafHex(leafHex);
        } catch {
          throw new CTSError('Refusing to sign: not a nutroot leaf');
        }
        if (!isNutrootConditionLeaf(leaf) || !leaf.keys.some((k) => xOnly(k) === pubkey)) {
          throw new CTSError('Refusing to sign: the leaf does not list this key');
        }
        // NUT-10: script-path signatures sign the script digest, which binds the revealed leaf.
        hash = nutrootScriptDigest(hash, hexToBytes(leafHex));
      }
      return { hash: bytesToHex(hash), sig: schnorrSignDigest(hash, key), pubkey };
    };
    // A refusal reaches the caller as a rejection, as it does from an extension.
    return (messageHex, inputContainerHex, leafHex) =>
      new Promise((resolve) => resolve(sign(messageHex, inputContainerHex, leafHex)));
  },
};
