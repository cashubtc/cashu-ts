# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Derive Keys**

# Derive deterministic P2PK & quote-locking keys

Derive secp256k1 signing keys deterministically from the wallet seed, so the keys you lock
proofs (NUT-11 P2PK) or mint quotes (NUT-20) to are **recoverable**: no separate key backup,
just the seed. Keys follow the BIP-32 path `m/129373'/{purpose}'/0'/0'/{counter}`, as defined for
[NUT-11](https://github.com/cashubtc/nuts/blob/main/11.md) (P2PK) and
[NUT-20](https://github.com/cashubtc/nuts/blob/main/20.md) (quote locking).

```typescript
import { deriveKeyPair } from '@cashu/cashu-ts';

// `seed` is the same Uint8Array you passed to `new Wallet(url, { bip39seed: seed })`.
// `purpose` is 'P2PK' or 'QuoteLock'; `counter` is yours to allocate and persist (see "Counters").
const { pubkey, privkey } = deriveKeyPair(seed, 'P2PK', counter); // both hex strings
```

`pubkey` and `privkey` are hex, so they drop straight into the lock/quote/sign APIs with no
conversion.

## P2PK: lock a send, recover the key to receive it

```typescript
import { deriveKeyPair, getEncodedToken } from '@cashu/cashu-ts';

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

Receiving a token locked to one of your keys is the reverse lookup: read the pubkeys the proof expects off its secret, then derive the key for the counter that produced one of them. For v3 (nutroot) proofs use `wallet.spendOptions(proofs, { privkeys })` instead, see [Spending locked proofs](../wallet_ops/spend_locked.md).

```ts
import { getP2PKExpectedWitnessPubkeys } from '@cashu/cashu-ts';

const needed = getP2PKExpectedWitnessPubkeys(proof.secret); // [] when unlocked, or expired with no refund path
```

## NUT-20: lock a mint quote

A seeded wallet derives quote lock keys itself, scoped to the mint (NUT-13 type `0x04`), and tracks the counter for you. It does not issue them on the BIP-32 path above.

```typescript
const { pubkey, privkey } = await wallet.createQuoteLockKey();

const quote = await wallet.createMintQuoteBolt11(64, pubkey);
// ...pay the quote's BOLT11 invoice...
const proofs = await wallet.ops.mintBolt11(64, quote).privkey(privkey).run();

// Lost the key? Re-derive it from the seed and the quote's lock pubkey:
const recovered = await wallet.recoverQuoteLockKey(pubkey);
```

The `'QuoteLock'` purpose of `deriveKeyPair` is the NUT-20 BIP-32 path. Use it only to recover a quote another wallet locked on the same seed: `wallet.recoverQuoteLockKey(pubkey, { derivation: 'bip32' })` scans it for you.

## Counters

A counter only tells you _how many_ keys exist, never _what each was for_, so this library does
**not** track them. You own the allocation and the mapping (`quote -> counter`,
`proof/pubkey -> counter`) in your app storage. Use the next unused integer for each new key, and
persist it alongside whatever the key locks.

## Restore scans

To find which counter a recovered pubkey belongs to, scan counters and match. For tight loops use
`createKeyPairDeriver`, which caches the shared parent derivation (one child derivation per counter
instead of re-walking the full path):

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
