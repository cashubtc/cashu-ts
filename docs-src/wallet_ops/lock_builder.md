# <a href="/">Documents</a> › [Wallet Operations](../wallet_ops/wallet_ops.md) › **Lock Builder API**

# LockBuilder API

Small helper that shapes a semantic `CashuLockOptions` lock, it does not create secrets. The wallet encodes the result for whichever keyset is active: NUT-11/14 tags on pre-v3 keysets, a nutroot tree on v3.

```text
new LockBuilder()
  .addMainPubkey(k: string | string[])    // 02|03 compressed only; for an x-only (Nostr) key prepend '02'
  .addRefundPubkey(k: string | string[])  // requires lockUntil(...) to be set
  .lockUntil(when: number | Date)         // unix seconds, unix ms, or Date
  .requireMainSignatures(n: number)       // n of m for main keys
  .requireRefundSignatures(n: number)     // n of m for refund keys
  .addTag(key: string, values?: string[] | string) // extra NUT-11 tag (eg: NutZap 'e'); pre-v3 only
  .addTags(tags: P2PKTag[]) // add multiple tags at once
  .addHashlock(hashlock: string) // preimage required alongside signatures (NUT-14 semantics); one per lock, a second call replaces it
  .addLeaf(leaf: NutrootLeaf) // explicit tree leaf (eg staged reclaim); v3 only
  .blindKeys(keys?: string | string[]) // blind every key, or exactly the listed keys (list is v3 only)
  .sigAll() // NUT-11 SIG_ALL; on v3 this is the default and only behavior
  .scriptOnly() // keep the main keys in a leaf and not the key path; no effect on pre-v3
  .validate(target: 'nutroot' | 'p2pk'): CTSError[] // encoder checks for one lock family; see wallet.validateLock
  .toOptions(): CashuLockOptions;

LockBuilder.fromOptions(lock: CashuLockOptions): LockBuilder
```

**Behaviour**

Keys must be 33-byte compressed hex and on the secp256k1 curve (NUT-11); a 32-byte x-only key (eg Nostr) throws until you prepend `'02'`, per NIP-61. Keys are de-duplicated, insertion order is preserved, on a pre-v3 keyset total main plus refund keys must be ≤ 11 for a plain lock or ≤ 10 with a hashlock (the hashlock takes a slot, NUT-28), refund keys will throw if no locktime is set.

Shapes only one encoding can express refuse at encode time, naming the reason: extra tags, anyone-after-locktime, and keyless hashlocks do not fit v3; explicit leaves and partial blind lists do not fit pre-v3. See the [v5 migration guide](../../migration-5.0.0.md) for the full matrix.

A locktime means the same on both keyset families: the refund path opens once the clock is past it. NUT-11 already reads a `locktime` tag that way; a v3 `after` leaf opens at its own time, so `lockUntil(T)` is written as a leaf at `T + 1`.

A leaf for `addLeaf` is one of four shapes, told apart by `type`, so a missing `time` or a stray `hash` is a compile error:

```ts
type NutrootLeaf =
  | { type: 'threshold'; n: number; keys: string[] } // n of keys
  | { type: 'after'; n: number; keys: string[]; time: number } // n of keys, from unix time
  | { type: 'hashlock'; n: number; keys: string[]; hash: string } // n of keys plus the preimage
  | { type: 'commit'; hash: string }; // binds outside data; never a spend path
```

On a pre-v3 keyset a lock also refuses unless the mint advertises NUT-11 (and NUT-14 for a hashlock). A mint signs a lock blind and reads it only at spend time, so a kind it does not support would spend as a bearer proof. A v3 keyset enforces the key path by construction and needs no flag, but a lock with a leaf refuses unless the mint lists that leaf type (NUT-10).

On a v3 keyset a single main key with no threshold and no hashlock uses the key path: the secret is derived from that key under a fresh ephemeral, so the key appears nowhere and the witness is one signature. This is the most private shape and the default. Any other main keys go in a leaf under an unspendable internal key. `scriptOnly()` puts a single key in a 1-of-1 leaf too, verbatim unless `blindKeys` names it. Like any lock with a leaf, it needs a mint that lists the `threshold` leaf type (`wallet.getMintInfo().supportsNutrootLeaf('threshold')`). Use it when the key must be visible or signed for from outside the wallet: an external signer such as a [NIP-07 extension](../usage/nip07_signers.md) or a signing package, a Nutzap whose recipient key third parties check, or a lock an auditor should be able to read.

To surface these refusals before building a transaction (eg to gate a form), call `wallet.validateLock(lock)` with a builder or its options. It picks the lock family from the wallet's keyset (or a `keysetId` you pass) and runs the checks a build runs, in the same order: the keyset can take new outputs, the mint lists every leaf type (or NUT-11, and NUT-14 for a hashlock, on a pre-v3 keyset), and the lock encodes. It returns a `CTSError` array, empty when the wallet would build the lock; the first entry is the error a build would throw.

Without a wallet, `validate(target)` on the builder runs one family's encoder checks alone and reports the first refusal. Each family has its own limits (eg NUT-11 caps a lock at 11 keys, where a nutroot leaf holds 512 bytes, about 15 keys), and `toOptions()` throws only when neither family can encode the lock. The spending side (inspecting, receiving, and script-path spends of locked proofs) is covered in [Spending Locked Proofs](./spend_locked.md).

Example usage:

```ts
import { LockBuilder } from '@cashu/cashu-ts';

const builder = new LockBuilder()
  .addMainPubkey('02abc...')
  .lockUntil(1_712_345_678)
  .addRefundPubkey('02def...');

// optional pre-flight, eg before enabling a form's submit button
const issues = wallet.validateLock(builder);
if (issues.length) throw issues[0]; // or show issues[0].message in the UI

const lock = builder.toOptions();

// pass the options (or the builder itself) to `asLocked`:
await wallet.ops.send(5, proofs).asLocked(lock).run();
```
