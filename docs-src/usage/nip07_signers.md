# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Browser Signers (NIP-07)**

# Signing with a browser extension: `CashuNip07`

A NIP-07 extension (`window.nostr`) holds a Nostr key the page never sees. `CashuNip07` adapts what such extensions expose to both Cashu lock families, without pulling any nostr code into the library: no relays, no events, only `window.nostr`.

```ts
import { CashuNip07, type Nip07Like } from '@cashu/cashu-ts';
const nostr: Nip07Like = window.nostr; // every member optional; the adapter degrades to what is present
const pubkey = await CashuNip07.pubkey(nostr); // 02-prefixed, as locks list it
```

## What the extension can do

| Extension method             | Who ships it | Cashu use                                                               |
| :--------------------------- | :----------- | :---------------------------------------------------------------------- |
| `getPublicKey`               | everyone     | which lock keys are the extension's                                     |
| `nip44.decrypt`              | most         | unlock a NIP-60 wallet's keys ([`nip60Keys`](#nip-60-wallet-keys))      |
| `nip60.signSecret(secret)`   | nos2x, ...   | NUT-11 `SIG_INPUTS` signature over `sha256(secret)`                     |
| `signString(secret)`         | AKA Profiles | the same, under its older name                                          |
| `nip60.signTransaction(msg)` | proposed     | nutroot witness; the signer hashes and checks the tagged message itself |
| `signSchnorr(digest)`        | Alby         | either, over a bare 32-byte digest; most signers refuse to ship this    |

`signEvent` is never usable: it signs an event id, which can never equal a Cashu digest.

## NUT-11 proofs (pre-v3 keysets): `signP2PK`

```ts
const signed = await CashuNip07.signP2PK(nostr, proofs);
```

Adds the extension's signature to every `SIG_INPUTS` proof that lists its key and does not already carry its signature. `nip60.signSecret` (or its older name `signString`) is preferred, and its reply is checked against the secret's hash and the extension's key; `signSchnorr` over the hash is the fallback. `SIG_ALL` proofs are skipped (that message covers the transaction), blinded (P2BK) keys never match, and v3 proofs pass through untouched, so one call serves a mixed token.

## Nutroot proofs (v3 keysets): `completesLeaf` and `cosigner`

The extension signs with its own key only, so it can help only where that key appears verbatim in a leaf, eg an unblinded refund or multisig leaf. Blinded leaf keys and the key path (receiver-keyed or tweaked) never match. A lock to a single key takes the key path by default, so a sender locking to an extension's key builds the lock with [`scriptOnly()`](../wallet_ops/lock_builder.md).

```ts
const [{ script }] = wallet.spendOptions([proof]);
const leaf = script.find((o) => CashuNip07.completesLeaf(o, pubkey)); // one more signature satisfies it
if (leaf) {
  await wallet.ops
    .receive([proof])
    .scriptPath([
      { secret: proof.secret, leafIndex: leaf.leafIndex, cosign: CashuNip07.cosigner(nostr) },
    ])
    .run();
}
```

`cosigner` returns a [`ScriptPathPlan.cosign`](../wallet_ops/spend_locked.md#script-path-scriptpathplans) hook. It prefers `nip60.signTransaction(messageHex, containerHex, leafHex)`: the extension receives the TLV transcript, the input's own container record and the leaf being spent, derives the script digest itself, and can refuse anything that is not a transcript carrying that container, so an event id can never pass through it. The reply's `hash` must equal the script digest cts computed, so an extension that ignores `leafHex` and signs the bare input digest is refused. Without it, the hook falls back to `signSchnorr` over the digest.

`CashuNip07.transactionSigner(secretKey)` returns the reference implementation of `nip60.signTransaction` for that key, with the extension method's own signature `(messageHex, containerHex, leafHex?)`. It is for the extension side of that contract and for tests: it takes the private key, which the page never has, so a page cannot use it in place of the extension's method. The signer refuses any message that is not a well-formed transcript and any container the transcript does not carry, refuses a `leafHex` that is not a leaf listing its key, then derives the input digest (the script digest when `leafHex` is given), signs BIP-340 and returns `{ hash, sig, pubkey }`, the shape `nip60.signSecret` already uses.

## Locked mint quotes: `quoteSigner`

A mint quote locked to the extension's key (eg a [Cashu Gift](../wallet_ops/mint.md#4-locked-bolt11-quote-signing) to someone's nostr identity) can be claimed without the key ever entering the page:

```ts
const proofs = await wallet.ops
  .mintBolt11(quote.amount, quote)
  .sign(CashuNip07.quoteSigner(nostr))
  .run();
```

`quoteSigner` returns a [`MintProofsConfig.sign`](../wallet_ops/mint.md#4-locked-bolt11-quote-signing) callback with the same preference as `cosigner`: on a v3 keyset the quote is a transaction input, so the extension gets the tagged transaction message and the quote's input container through `nip60.signTransaction` and derives the digest itself; on a pre-v3 keyset there is no transcript, only the NUT-20 digest, so only `signSchnorr` can help. The extension can sign only for a quote locked to its own key: compare `quote.pubkey` with `CashuNip07.pubkey(nostr)` (by x-coordinate) before offering the button, and fall back to the [NIP-60 wallet keys](#nip-60-wallet-keys) for a quote locked to a nutzap key.

## NIP-60 wallet keys

```ts
const { privkeys, mints } = await CashuNip07.nip60Keys(nostr, xOnlyPubkey, walletEvent.content);
```

Decrypts a NIP-60 wallet event's content through the extension's `nip44` and reads its `privkey` and `mint` tags. Fetching the event is the caller's business. The keys then go into `receive({ privkey })`, `spendOptions({ privkey })` and `planScriptPaths({ privkey })` like any other, which covers the locks the extension's own key cannot: blinded keys, and the nutroot key path.
