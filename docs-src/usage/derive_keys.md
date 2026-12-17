# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Derive Keys**

# Derive deterministic P2PK & quote-locking keys

A seeded wallet can derive the secp256k1 keys it locks things to, so they are **recoverable** from the seed with no separate key backup. There are two kinds:

- **Mint quote lock keys** ([NUT-20](https://github.com/cashubtc/nuts/blob/main/20.md)): the wallet derives them and tracks the counter for you.
- **P2PK keys** ([NUT-11](https://github.com/cashubtc/nuts/blob/main/11.md)): keys you hand to someone else to lock proofs to. You derive them and own the counter.

Every key here comes back as a hex `{ pubkey, privkey }` pair, so it drops straight into the lock, quote and sign APIs with no conversion.

## Mint quote lock keys

`createQuoteLockKey` derives the next key for this mint ([NUT-13](https://github.com/cashubtc/nuts/blob/main/13.md) type `0x04`, scoped to the mint's NUT-06 `pubkey`) and advances the mint's quote counter.

```typescript
const { pubkey, privkey } = await wallet.createQuoteLockKey();

const quote = await wallet.createMintQuoteBolt11(64, pubkey);
// ...pay the quote's BOLT11 invoice...
const proofs = await wallet.ops.mintBolt11(64, quote).privkey(privkey).run();

// Lost the key? Re-derive it from the seed and the quote's lock pubkey:
const recovered = await wallet.recoverQuoteLockKey(pubkey);
```

Persist the `privkey` with its quote all the same: the scan is disaster recovery, not storage. The quote counter flows through the same `CounterSource` and `countersReserved` event as keyset counters, so persist it the same way (see [Deterministic counters](../deterministic_counters.md)).

A mint that publishes no NUT-06 `pubkey` gives the derivation nothing to scope to. There, `createQuoteLockKey({ random: true })` returns a random key, which exists only in the returned object.

## P2PK keys

A key you publish for others to lock to has to exist before any proof does, so it is not tied to a keyset or a mint. It is derived on the BIP-32 path `m/129373'/10'/0'/0'/{counter}`, the same for every keyset version.

```typescript
import { deriveKeyPair, getEncodedToken } from '@cashu/cashu-ts';

// `seed` is the same Uint8Array you passed to `new Wallet(url, { bip39seed: seed })`.
const counter = 0; // your next unused P2PK counter
const { pubkey, privkey } = deriveKeyPair(seed, 'P2PK', counter);

const { send } = await wallet.ops
  .send(32, proofs)
  .asLocked({ mainKeys: [pubkey] })
  .run();
const token = getEncodedToken({ mint: mintUrl, proofs: send });

// Later: re-derive the same key from seed + counter to unlock the proofs:
const { privkey: recovered } = deriveKeyPair(seed, 'P2PK', counter);
const receiveProofs = await wallet.receive(token, { privkey: recovered });
```

To find out whether a token is locked to one of your keys, pass the candidates to `wallet.spendOptions`. It reads nutroot and NUT-11 locks alike, offline; see [Spending locked proofs](../wallet_ops/spend_locked.md).

```ts
const options = wallet.spendOptions(proofs, { privkey: [privkey] });
const canReceive = options.every((o) => o.spendable);
```

A pre-v3 proof also carries its pubkeys in the clear, so you can read them off the secret and look up the counter directly:

```ts
import { getP2PKExpectedWitnessPubkeys } from '@cashu/cashu-ts';

const needed = getP2PKExpectedWitnessPubkeys(proof.secret); // [] when unlocked, or expired with no refund path
```

### Counters

A counter only tells you _how many_ keys exist, never _what each was for_, so the wallet does **not** track P2PK counters. You own the allocation and the `pubkey -> counter` mapping in your app storage. Use the next unused integer for each new key, and persist it alongside whatever the key locks.

### Restore scans

To find which counter a recovered pubkey belongs to, scan counters and match. For tight loops use `createKeyPairDeriver`, which caches the shared parent derivation (one child derivation per counter instead of re-walking the full path):

```typescript
import { createKeyPairDeriver } from '@cashu/cashu-ts';

const derive = createKeyPairDeriver(seed, 'P2PK'); // cached; returns (counter) => { pubkey, privkey }
for (let counter = 0; counter < gapLimit; counter++) {
  if (derive(counter).pubkey === targetPubkey) {
    // matched: counter found
    break;
  }
}
```

## Recovering quotes this wallet did not lock

`recoverQuoteLockKey` scans this mint's current identity by default. Two options reach further:

```typescript
// A quote created before the mint changed its NUT-06 identity key:
const formerMintPubkey = '02...'; // the `pubkey` the mint published back then
const older = await wallet.recoverQuoteLockKey(pubkey, { mintPubkey: formerMintPubkey });

// A quote another wallet locked on the same seed, on the NUT-20 BIP-32 path:
const foreign = await wallet.recoverQuoteLockKey(pubkey, { derivation: 'bip32' });
```

The BIP-32 path is `m/129373'/20'/0'/0'/{counter}`, the `'QuoteLock'` purpose of `deriveKeyPair`. This wallet never issues on it and keeps no counter for it, so it is for recovery only. Either scan covers 1024 counters by default; `{ minCounter, maxCounter }` set the range for a wallet with more quotes behind it.

## Finding locked quotes by key (experimental)

A mint that implements the draft mint quote lookup NUT returns the quotes locked to your keys, so a recovering wallet can find quotes whose ids it has lost:

```typescript
const quotes = await wallet.getMintQuotesByPubkey([pubkey], { privkey, onlyMintable: true });
```

Every key has to sign the lookup. The wallet signs with the `privkey` entries that match, and a `sign` callback covers keys held elsewhere, such as a browser extension: it receives the digest and returns a BIP-340 signature. The wallet then follows the mint's pages to the end and returns each quote once. `method` picks the payment method (`bolt11` by default), `onlyMintable` keeps only quotes with a balance left to mint, and `limit` sets the page size.

Keys sent in one call are linked to each other at the mint. If you use a fresh key per quote for privacy, scan them in separate calls.
