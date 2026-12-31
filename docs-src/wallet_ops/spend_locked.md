# <a href="/">Documents</a> › [Wallet Operations](../wallet_ops/wallet_ops.md) › **Spending Locked Proofs**

# Spending locked v3 proofs

On a v3 keyset the lock lives inside the secret: the proof's secret is a taproot-tweaked pubkey, and any spending conditions are leaves of a tree committed into it (NUT-10). A locked proof can be spent two ways: the **key path** (sign with the internal key, conditions bypassed by consent of all key holders) or a **script path** (satisfy one disclosed leaf). Pre-v3 locked proofs keep NUT-11/14 semantics; see [Receive](./receive.md) and [LockBuilder](./lock_builder.md).

## `spend_info`: what travels with the proof

Everything the next owner needs that the proof itself does not say rides `proof.spend_info`:

```ts
type SpendInfo = {
  k?: string; // bearer key path: the internal secret key itself (32-byte hex)
  E?: string; // receiver-keyed path: ephemeral point; derive your key from your static privkey
  K?: string; // internal pubkey, for script-only transfers where neither k nor E travels
  u?: string; // NUMS offset proving K has no usable key path (K = H + u*G)
  tree?: string[]; // serialized leaves, in slot-map order
};
```

`k` and `E` are mutually exclusive, and the wallet refuses a proof carrying both: that shape leaks the receiver's static key. `spend_info` is local-only, stripped from every mint payload, and **fund-critical**: for a locked proof it belongs in storage and backups, because until the proof is swept it is the only thing that can spend it. Nothing scans the seed for a missing key at spend time: every v3 output the wallet makes keeps its key in `spend_info`, and a proof that lost it is recovered with a NUT-09 restore, which re-derives it.

Two stateless helpers dispatch on this without a wallet: `isNutrootProof(proof)` gates on the keyset id (nutroot rules apply), and `classifyNutrootSpendInfo(proof)` reads `spend_info` to `'bearer' | 'script-only' | 'receiver-keyed' | 'disclosed' | 'none'`, eg to route a pasted token to the right UI before asking for keys. `script-only` is a NUMS claim (`u` present): only the leaves spend. `disclosed` is `K` without a key for you: the key path is held elsewhere (eg an aggregated key's cosigners), so treat it as theirs to sweep unless a leaf is yours. The classifier reads the claimed shape only; `verifyNutrootSpendInfo(proof.secret, proof.spend_info)` checks that the spend info reconstructs the secret, and throws when it does not.

To lock to an internal key of your own choosing (eg an aggregated key), `buildNutrootSecret(K, leaves)` returns the secret with its `spendInfo` (the tree and `K`), and `OutputData.createSingleNutrootData(secret, amount, keysetId, spendInfo)` makes the output. Pass the spend info: a proof sent without it cannot be spent by its leaves.

`classifyNutrootSpendInfo` needs no keys. `spendOptions` checks the same proof against your keys and reports the result as `keyPathHeldBy`. The two line up like this:

| `classifyNutrootSpendInfo` | `keyPathHeldBy`                                       |
| -------------------------- | ----------------------------------------------------- |
| `bearer`                   | `bearer`                                              |
| `receiver-keyed`           | `you` when one of your keys matches `E`, else `other` |
| `script-only`              | `nobody`                                              |
| `disclosed`                | `other`                                               |
| `none`                     | `other` (no spend info, so nothing to sign with)      |

To write a lock, use `CashuLockOptions`. To read a proof, use `spendOptions`. `nutrootToLockOptions()` turns a lock from a payment request, or one you stored, back into `CashuLockOptions`; it does not read proofs.

## Inspecting: `wallet.spendOptions()`

Reports what this wallet can do with each proof, one result per proof in input order. Offline and changes nothing; use it to triage received proofs, pick a leaf for a script path plan, or show a user why a proof is stuck. Safely handles legacy P2PK/HTLC proofs too.

```ts
const [{ spendable, blockedBy, canSpendKeyPath, script }] = wallet.spendOptions([proof], {
  privkey: myStaticPrivkey, // optional: trial-matched against E, blinded keys and leaf keys
  now: 1_712_345_678, // optional: unix seconds for locktime checks, defaults to now
  preimage, // optional: opens the hashlock leaves whose hash it matches
});

// spendable: the key path or some leaf spends it from what this wallet holds
// blockedBy: when not, why: 'not-keyed-to-you' | 'locktime' (see availableAt) | 'threshold' | 'preimage' | 'unlisted-by-mint'
// canSpendKeyPath: true when a key-path key is recoverable (bearer k or matched E)
// keyPathHeldBy: who can sign the key path: 'you' | 'bearer' | 'other' | 'nobody'
// noOtherSpenderUntil: unix seconds until which nobody else can spend (0: someone can now)
// script: one entry per disclosed leaf, in tree order:
//   { leafIndex, leaf, heldKeys, satisfiable, blockedBy?, availableAt? }
```

`spendable` and `blockedBy` are the one-line answer, worded for the caller to phrase: `'locktime'` only when a leaf this wallet covers is merely waiting (a stranger's refund leaf is `'not-keyed-to-you'`), `'threshold'` when it holds some but not enough keys, `'not-keyed-to-you'` when none. Per leaf, `satisfiable` is this wallet's own assessment from what it holds and `blockedBy` names the first obstacle: `'locktime'` (see `availableAt`), `'threshold'` (key shortfall), or `'preimage'` (a hashlock leaf whose keys are covered but which the `preimage` option, if any, does not open). The mint judges an `after` leaf against its own clock, so a leaf that unlocked seconds ago may still be refused. A leaf the wallet cannot parse throws rather than reporting as spendable, the same fail-closed rule the receive cascade applies. A disclosed nutroot tree must reconstruct the proof secret before its leaves are evaluated; mismatched metadata or an internal key that is neither disclosed nor recoverable throws.

A leaf that cannot be spent has a `blockedBy` reason. The first one that applies, in this order, is reported:

| Leaf `blockedBy`   | Meaning                                                                             |
| ------------------ | ----------------------------------------------------------------------------------- |
| `commit`           | a commitment leaf: it binds data and is never a spend path                          |
| `unknown`          | a leaf version or type cashu-ts does not know, which the mint lists or may list     |
| `unlisted-by-mint` | the mint does not list the leaf type (NUT-10), so nobody can spend through it there |
| `locktime`         | an `after` leaf that has not opened; see `availableAt`                              |
| `threshold`        | fewer of the leaf's keys are held than it requires                                  |
| `preimage`         | a hashlock leaf with its keys covered, waiting on the preimage                      |

The proof's own `blockedBy` is one of `locktime`, `unlisted-by-mint`, `preimage`, `threshold` or `not-keyed-to-you`.

A legacy proof reports in the same shape. A NUT-11 P2PK or HTLC lock reads as a main leaf (`threshold` or `hashlock`) and, given a locktime, its refund path as an `after` leaf at index 1; keys match across parity, so an x-only import (any nostr key) is found under either prefix, and a blinded (P2BK) key through `p2pk_e`. An unlocked bearer proof is `keyPath: true` with no leaves, since it spends with no witness at all. An unknown NUT-10 kind throws, as does a malformed NUT-10 secret or NUT-11 tag (a non-integer `n_sigs`, or a scalar tag with more than one value), and a v3 keyset proof whose secret is not a point. So a wallet receiving mixed proofs asks one question of each, with no `isBlsKeyset` branch of its own.

Triage a whole token in one call rather than proof by proof: each supplied key's public key is derived once per call. Proofs keyed through an ephemeral (receiver-keyed, a blinded leaf key, or legacy P2BK) are still matched one by one, at an ECDH per supplied key (NUT-28), so a wallet holding many static keys pays for each of them on every such proof.

```ts
const options = wallet.spendOptions(proofs, { privkey: [myStaticPrivkey], preimage });
const canReceive = options.every((o) => o.spendable);
```

Pass the same `privkey` and `preimage` to `receive` or `send` and whatever reported `spendable` through the key path or a hashlock leaf spends, v3 or legacy. Any other leaf takes a plan, below.

`spendable` says you can spend a proof, not that you alone can. Two fields report who else can, for a wallet that keeps a proof instead of swapping it (eg an offline receive):

- `noOtherSpenderUntil`: unix seconds until which no other party can spend. `0` means someone can now: a bearer proof, a key path someone else holds, or a leaf they can satisfy that has no locktime (including a hashlock, whose preimage may already be known). Otherwise it is the earliest `after` leaf they can satisfy, or `Infinity` when no other party has a spend path, as for a NUT-11 permanent lock. It is always a number, so one comparison is the whole check. On a pre-v3 proof, a signature the proof already carries counts for the other parties, as a NUT-11 signature can be reused; one you gave out that is not on the proof cannot be seen.
- A leaf of a version or type cashu-ts does not know (eg one a later NUT defines) is reported as `leaf: { type: 'unknown', version, leafType }` and is never satisfiable here. When the mint does not list its type nobody can spend through it, so it reports `blockedBy: 'unlisted-by-mint'` and the rest of the proof reads as if it were absent. When the mint lists it, or no mint info is loaded, it reports `blockedBy: 'unknown'` and `noOtherSpenderUntil` is `0`. The answer follows the mint's list as loaded, which a mint can extend later.
- `keyPathHeldBy`: `'you'` for a receiver-keyed proof matched to one of your keys, `'bearer'` for a `k` that travels with the proof or an unlocked pre-v3 secret, `'other'` for a key not derived from the keys you passed, `'nobody'` for a NUMS key or a legacy lock. `'other'` is judged from `privkey` alone: a receiver-keyed proof checked without its key, or an aggregated key you cosign, also reads as `'other'`.

A bearer proof spends for whoever has it, so it reports `0`: a received bearer proof is its sender's to race until you swap it. Only you know where a proof came from, so the wallet cannot tell a bearer proof it made itself from a received one: `keyPathHeldBy: 'bearer'` marks both, for a caller that tracks provenance and wants to exempt its own.

The policy is yours. A wallet that swaps on receive needs neither field; one that holds a received proof might require sole control up to its own horizon:

```ts
const horizon = Math.floor(Date.now() / 1000) + 3600;
const safeToHold = wallet
  .spendOptions(proofs, { privkey: [myStaticPrivkey] })
  .every((o) => o.spendable && o.noOtherSpenderUntil >= horizon);
```

## Key path: receiving is the sweep

Receiving swaps locked proofs into your own seed-derived secrets, and that swap is the sweep: do it promptly, whatever the spend info says. A bearer `k` leaves the sender holding the same scalar; a receiver-keyed `E` is wallet data, unrecoverable from your seed until swept.

```ts
// Bearer (k travels with the token): nothing to pass, the wallet signs with it.
const proofs = await wallet.ops.receive(token).run();
```

```ts
// Receiver-keyed (locked to your pubkey): same call as pre-v3 P2PK.
const proofs = await wallet.ops.receive(token).privkey(myStaticPrivkey).run();
```

The same `.privkey(...)` serves send and melt when spending a still-locked proof directly. Every v3 input signs the whole transaction (NUT-10); a v3 input the wallet holds no key for fails the call before the mint sees it. A legacy lock is only rejected by the mint, so check `spendOptions` first.

## Script path: `.scriptPath(plans)`

Available on the send, receive, and melt builders. A melt refuses a plan that carries a `preimage` (NUT-05): swap a hashlock proof first, then melt the result. Each plan spends one input through one leaf of its disclosed tree:

```ts
type ScriptPathPlan = {
  secret: string; // which input, by its point-secret hex
  leafIndex: number; // which disclosed leaf
  preimage?: string; // required for a hashlock leaf
  cosign?: (request: {
    digest: Uint8Array;
    transactionMessage: Uint8Array;
    inputContainer: Uint8Array;
    leaf: NutrootLeaf;
  }) => Promise<string[]>;
};
```

```ts
// A refund leaf after its locktime:
const [{ script }] = wallet.spendOptions([proof], { privkey: refundPrivkey });
const leafIndex = script.findIndex((o) => o.satisfiable);
const fresh = await wallet.ops
  .receive([proof])
  .privkey(refundPrivkey)
  .scriptPath([{ secret: proof.secret, leafIndex }])
  .run();
```

For the common policy (first satisfiable leaf per proof the key path cannot spend), `wallet.planScriptPaths(proofs, { privkey })` builds the plans in one call, quietly skipping non-v3 proofs, key path spends, and stuck proofs. Add `preimage` to also plan the hashlock leaf it opens, where the leaf's keys are held and no other leaf is satisfiable. An `after` leaf that opened within the last minute is used only when nothing else is satisfiable, since the mint's clock may trail yours. Name plans yourself when a later leaf is preferable.

A hashlock leaf needs no plan when the operation carries the preimage: `.preimage(x)` plans the leaf it opens on each v3 input that has no plan and no key path key.

Plans are keyed by `secret`, not input index: proof selection decides input order. Everything except the signatures is checked when the transaction is prepared, so a plan that cannot be honored (undisclosed leaf, missing preimage, key shortfall with no cosigner) fails before any request is built.

**Cosigning.** A leaf whose other keys live elsewhere takes a `cosign` hook. It runs once the transaction is fixed and its input digest known (the digest covers the outputs, so it cannot exist earlier), and returns BIP-340 signature hex over `digest`, the leaf's script digest. `transactionMessage` is the TLV transcript and `inputContainer` the input's own TLV container record (NUT-10): `input_digest = tagged_hash("Cashu_TransactionInput", SHA256(transactionMessage) || SHA256(inputContainer))` and `digest = tagged_hash("Cashu_NutrootScript", input_digest || leaf_hash)`, so a signer can recompute what it signs. `nutrootScriptDigest(inputDigest, serializedLeaf)` computes it, which also checks a leaf signature in a spent proof's NUT-07 witness against its `input_digest`. It is awaited mid-flight: fine for a remote signer measured in seconds, not for approval ceremonies measured in days. Duplicate and non-verifying signatures are trimmed; the leaf still needs `n` valid ones or the spend fails.

## What to pass where

The wallet does not remember keys or plans between calls. Pass them to every call that needs them:

| Call                                              | Pass                                                                        |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| `spendOptions`, `planScriptPaths`                 | `privkey`, plus `preimage` for a hashlock                                   |
| send or receive in one step                       | `privkey`, plus `scriptPath` for a script path or `preimage` for a hashlock |
| melt in one step                                  | `privkey`, plus `scriptPath` for a script path                              |
| `completeSwap` or `completeMelt` after a prepare  | the same again                                                              |
| `ScriptPath.mergeSwapPackage`, `mergeMeltPackage` | the plans again, if one has a `preimage`                                    |

If a v3 input reaches the complete step with neither, the call fails with "No key or script path plan to sign a v3 input".

An onchain melt takes its `feeIndex` once, at `prepareMelt`: the preview carries it to `completeMelt` and the `ScriptPath` melt calls.

## Browser signers

A NIP-07 extension can complete a script path spend where its key appears verbatim in a leaf, and unlock NIP-60 wallet keys for everything else: see [Browser Signers](../usage/nip07_signers.md).
