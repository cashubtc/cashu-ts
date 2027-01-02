# Version 5.0.0 Migration guide

⚠️ Upgrading to version 5.0.0 will come with breaking changes! Please follow the migration guide for a smooth transition to the new version.

**TIP**: If you use a coding agent, point it to `migration-5.0.0.SKILL.md`: it covers the changes the compiler cannot catch.

---

## ⚠️ READ THIS FIRST: two changes that can cost funds ⚠️

**1. v3 proofs carry `spend_info`, and it MUST be persisted with the proof.**

Proofs on v3 keysets gain an optional `spend_info` field (`{ k?, E?, K?, u?, tree? }`): the bearer or receiver key material and the disclosed condition tree. It is local-only (the wallet strips it from every mint payload), so nothing on the wire reminds you it exists, but for a locked proof it is the only thing that can spend it. Storage that serializes a fixed list of proof fields, or a schema that drops unknown keys, silently discards spending power: the proof survives, the ability to spend it does not.

Persist and back up proof objects whole, `spend_info` included (and `spendInfo` on any `OutputData` you store before minting; `OutputData.serialize` keeps it), and sweep received tokens promptly (receiving swaps them to your own seed-derived secrets). The full semantics are in [docs: Spending Locked Proofs](./docs-src/wallet_ops/spend_locked.md).

**2. Every new mint quote is locked, and the lock key is yours to hold.**

The wallet stores no quote lock keys and recovers nothing implicitly: a seedless wallet that drops the `privkey` from `createQuoteLockKey()` has lost the quote the way it loses a dropped proof. Persist the key with its quote. Details and migration in [the locked-quotes section](#every-new-mint-quote-is-locked-createlockedmintquote-merged-into-createmintquotebolt11); seeded wallets should also note [the counter-key section](#counter-keys-are-not-always-keyset-ids-operationcounterskeysetid-is-now-counterkey), since the quote cursor now flows through the standard counter persistence.

---

## What's new: v3 keysets

v5 introduces support for **v3 keysets**, identified by a `02` prefix on the keyset id. A v3 proof's secret is a secp256k1 public key (a nutroot secret), and spending it takes a signature over the whole transaction. Blinding is the BDHKE on secp256k1 that earlier keysets use, and every v3 signature carries the mint's DLEQ, which cashu-ts verifies when unblinding.

Existing v0 (legacy base64), v1 (`00…`), and v2 (`01…`) keysets continue to work unchanged. The breaking change below was prompted by adding v3 support but is independent of which keyset version you target.

`isNutrootKeyset(id)` tells whether a keyset takes nutroot secrets. Keysets above v3 are refused: the BLS12-381 code in this release is not reachable from a wallet.

v3 inputs sign the whole transaction, so if you persist swap previews for NUT-19 replay, sign them first with `wallet.signSwapPreview(preview)`. An unsigned preview still completes, but a replay after a restart signs afresh and misses the mint's cache. See [Crash-safe send](./docs-src/wallet_ops/send.md#2-crash-safe-send-persist-the-preview).

---

## Keyset output policy: new proofs require an active, prefixed keyset

Proofs on **any** keyset can still be spent, swapped, and restored. But v5 now enforces a policy on which keysets may be used to **create new proofs**: the output keyset must be active and have a hex-prefixed id (`00…`/`01…`/`02…`).

Previously this was only enforced on the automatic path (the wallet binds to the cheapest active hex keyset). An explicit `config.keysetId` bypassed both checks, so outputs could be created on a deprecated legacy (base64-id) keyset or on an inactive keyset — which the mint would then reject.

- `receive`, `prepareSwap`/`send`, `prepareMint`, `prepareBatchMint`, and `prepareMelt` now throw `Legacy keyset cannot be used to create new proofs` or `Inactive keyset cannot be used to create new proofs` if the resolved output keyset (explicit `keysetId` or wallet-bound) violates the policy.
- `completeSwap`/`completeMint`/`completeBatchMint` are **not** gated: the mint has already signed, so a persisted preview (NUT-19) still completes even if the keyset was deactivated in the meantime.
- `restore()` is **not** gated: proofs on legacy keysets remain recoverable.
- `bindKeyset()`/`withKeyset()` still allow binding to inactive keysets (useful for restore); the policy fires when an output operation is attempted.

No migration is needed unless you deliberately created outputs on inactive or legacy keysets — those calls were already doomed to fail at the mint and now fail earlier with a clearer error.

---

## `keysetId` removed from the preview types

`SwapPreview`, `MintPreview`, `BatchMintPreview` and `MeltPreview` no longer carry `keysetId`. It
named the wallet's keyset at prepare time, but custom output data names its own keyset per output
and the wallet now unblinds each output with the keyset the mint signed under. Read the id from the
outputs instead; a persisted `SerializedSwapPreview` that still has the field deserializes fine.

```ts
// Before
const id = preview.keysetId;
// After
const id = preview.outputData[0].blindedMessage.id; // or sendOutputs / keepOutputs for a SwapPreview
```

## `SendResponse.serialized` removed

`SendResponse` no longer declares the optional `serialized` field. Nothing in the library ever set it, so it was always `undefined`: read `keep` and `send`.

## `prepareSwapToSend` returns the unselected proofs beside the preview

`prepareSwapToSend` and the `wallet.ops.send(...).prepare()` builder now return `{ preview, unselected }` instead of a bare `SwapPreview`. `SwapPreview.unselectedProofs` is gone, and `completeSwap` returns only what the swap produced: the merge of unselected proofs into `keep` on a live preview no longer happens. One-shot `send()` and `run()` are unchanged and still return the full remainder in `keep`.

Return `unselected` to storage as soon as `prepare()` returns. They never enter the preview, so they are not in the persisted blob and not in `keep`, whether you complete straight away or replay after a restart. Code that stored `keep` from `completeSwap` as the whole remainder will now drop the unselected proofs unless it does this.

```ts
// Before
const preview = await wallet.prepareSwapToSend(21, proofs);
const { keep, send } = await wallet.completeSwap(preview); // keep included preview.unselectedProofs

// After
const { preview, unselected } = await wallet.prepareSwapToSend(21, proofs);
returnToStore(unselected);
const { keep, send } = await wallet.completeSwap(preview); // keep is the change only
```

## Mint previews no longer carry a wire `payload`

`MintPreview` and `BatchMintPreview` are what the wallet decided, not the request it will send.
`completeMint` and `completeBatchMint` build the request from the preview's `quote`/`quotes` and
`outputData`, so the `payload` copy of the quote ids and blinded messages is gone. The NUT-20
signature moves up a level: `signature` on `MintPreview`, `signatures` on `BatchMintPreview`, which
also gains `amounts` (the draw per quote, in `quotes` order).

```ts
// Before
preview.payload.quote; // MintPreview
preview.payload.signature;
batch.payload.quotes; // BatchMintPreview
batch.payload.quote_amounts;
batch.payload.signatures;
// After
preview.quote.quote;
preview.signature;
batch.quotes.map((q) => q.quote);
batch.amounts;
batch.signatures;
```

The blinded messages are `preview.outputData.map((d) => d.blindedMessage)` in both.

`SwapTransaction` is removed from the public types. It was exported by mistake in v2.2.0: no public
method ever returned or accepted one, so nothing can depend on it.

## Mint quotes now require a usable active keyset

All mint-quote creation methods (`createMintQuote`, `createMintQuoteBolt11`, `createMintQuoteBolt12`, `createMintQuoteOnchain`) now throw `no active keyset for unit '…' — a paid mint quote could not be redeemed` if the mint has no usable (active, hex-id, keyed) keyset for the wallet's unit. This prevents paying an invoice for a quote that could never be redeemed for proofs — `loadMint` deliberately tolerates keyset-less mints (e.g. a mint unwinding liabilities) by leaving the wallet unbound, so without this check the failure only surfaced after payment, at minting time.

### Migration

⚠️ The generic `createMintQuote()` previously worked **before** `loadMint()` — it was a thin POST wrapper with no initialization requirement. It now requires an initialized wallet (in v4 the keyset check logs a deprecation warning instead of throwing).

The generic `createMintQuote()` and `createMeltQuote()` also now enforce NUT-04/NUT-05 method support, like the typed helpers always did: the mint must advertise the method for the wallet's unit in its info (`nuts.4.methods` / `nuts.5.methods`), or the call throws `Mint does not support <method> mint for unit '…'`. Custom methods remain fully supported — the spec requires mints to advertise them like any other method.

```ts
// Before (worked without loadMint)
const wallet = new Wallet(mintUrl);
const quote = await wallet.createMintQuote('bolt11', { amount: 21 });

// After: load the mint first (recommended)
const wallet = new Wallet(mintUrl);
await wallet.loadMint();
const quote = await wallet.createMintQuote('bolt11', { amount: 21 });

// Or, for a bare HTTP call with no keyset checks, drop down to the Mint class
const quote = await new Mint(mintUrl).createMintQuote('bolt11', { amount: 21, unit: 'sat' });
```

The typed methods (`createMintQuoteBolt11` etc.) already required `loadMint()` (they check NUT-04/NUT-06 support), so no call-order change is needed there.

---

## Every new mint quote is locked; `createLockedMintQuote` merged into `createMintQuoteBolt11`

`createMintQuoteBolt11(amount, pubkey, options?)` now requires a pubkey, as `createLockedMintQuote` did; that method is removed as redundant. The description moves into `options` (`{ description?, signal? }`), where `createMintQuoteBolt12` takes it. This matches `createMintQuoteBolt12` and `createMintQuoteOnchain`, which always required one. Minting onto a v3 keyset requires a locked quote (NUT-04); on pre-v3 keysets the lock is NUT-20. The wallet verifies the mint echoed the lock before returning the quote, so a mint that cannot lock fails the call and nothing is payable. Unlocked quotes were an insecure legacy: anyone who learns a quote id can race you for the funds. For the rare mint without NUT-20, the generic `createMintQuote('bolt11', { amount })` (or the bare `Mint` class) can still create an unlocked legacy quote.

The lock key is yours to hold. The wallet stores nothing and recovers nothing implicitly: minting signs with `config.privkey`, and a locked quote with no key throws.
As with the other locking methods, ensure you keep the key out of anything that logs or serializes quotes.

Two helpers are public: `createQuoteLockKey()` returns a fresh `{ pubkey, privkey }` (seed-derived and counter-consuming when seeded, random otherwise), and `recoverQuoteLockKey(pubkey)` re-derives a seeded wallet's lost quote key offline by scanning the quote counter. For a quote that will never be paid (eg a fee estimation), `createQuoteLockKey({ random: true })` forces a random key on a seeded wallet: no counter consumed, nothing for the recovery scan to wade through, unrecoverable by design.

### Migration

```ts
// Before
const quote = await wallet.createMintQuoteBolt11(64, 'coffee');
const proofs = await wallet.mintProofsBolt11(64, quote);

// After
const { pubkey, privkey } = await wallet.createQuoteLockKey(); // store privkey!
const quote = await wallet.createMintQuoteBolt11(64, pubkey, { description: 'coffee' });
const proofs = await wallet.mintProofsBolt11(64, quote, { privkey });
```

`createLockedMintQuote` callers rename the method; a description they passed third goes in `{ description }`. A seedless wallet that drops the key has lost the quote, the same way it loses a dropped proof; a seeded wallet can call `recoverQuoteLockKey(quote.pubkey)`.

The seed derivation behind `createQuoteLockKey` and `recoverQuoteLockKey` is NUT-13 type `0x04`, scoped to the mint's NUT-06 `pubkey`. The wallet does not issue keys on the NUT-20 BIP-32 path; `recoverQuoteLockKey(pubkey, { derivation: 'bip32' })` scans it for a quote another wallet locked on the same seed, and `{ mintPubkey }` scans under an identity key the mint has since changed. Persist the `privkey` with its quote regardless; the scan is disaster recovery, not storage.

---

## `mintProofsBolt12` and `mintProofsOnchain` take the quote key in config

Both took the key as a third positional argument, which left no way to use a `sign` callback. They now match `mintProofsBolt11`: pass `privkey` or `sign` in the config.

```ts
// Before
await wallet.mintProofsBolt12(amount, quote, privkey, { keysetId });

// After
await wallet.mintProofsBolt12(amount, quote, { privkey, keysetId });
await wallet.mintProofsOnchain(amount, quote, { sign: CashuNip07.quoteSigner(nostr) });
```

`wallet.ops.mintBolt12()` and `mintOnchain()` accept `.sign(fn)` as well as `.privkey(k)`. With both set, `sign` is called for each locked quote no `privkey` matches, in `prepareMint` and `prepareBatchMint` alike.

---

## Keyset rejections now throw `StaleKeysetError`

When the mint rejects an operation with a NUT-00 keyset error (the 12xxx class: `12001` unknown, `12002` inactive, `12003` expired), `completeSwap`, `completeMint`, `completeBatchMint` and `completeMelt` no longer surface the raw `MintOperationError`. The wallet reads the rejection as evidence that its keyset snapshot is stale, refreshes it once, and throws `StaleKeysetError` with the mint's error as `cause`. Every other mint error is untouched.

`StaleKeysetError` extends `MintOperationError` and carries the mint's `code` and `status`, so `instanceof MintOperationError`, `isMintOperationError` and the code predicates all still match. Only `name` and `message` differ: the mint's `detail` is on `e.cause.message`.

Coming from v4.9 or later, where `StaleKeysetError` extended `CTSError`? Reading `e.cause.code` still works, and the code is now on the error itself. Check the order of your handlers: a `MintOperationError` or `HttpResponseError` test placed ahead of a `StaleKeysetError` test now matches first.

`repaired: true` means the refresh ran and the snapshot is current again, so running your call a second time should succeed. `repaired: false` means nothing changed (`strictCachedKeysets`, a failed refresh, or the internal repair rate limit) and recovery is yours to decide. Nothing retries for you: the rejected outputs were built on the stale keyset, so only a fresh prepare can fix them.

### Migration

Catch the new type where you handled the 12xxx codes:

```ts
// Before: a raw protocol error, and no snapshot repair
try {
  return await wallet.receive(token);
} catch (e) {
  if (isMintOperationError(e) && e.code === 12002) {
    await wallet.loadMint(true); // your own refresh
    return wallet.receive(token);
  }
  throw e;
}

// After: the wallet has already refreshed
try {
  return await wallet.receive(token);
} catch (e) {
  if (!(e instanceof StaleKeysetError) || !e.repaired) throw e;
  return wallet.receive(token);
}
```

Catching the new type is optional. A handler that branches on the code alone keeps working, but does its own refresh on top of the wallet's unless it checks `repaired`.

---

## `getKeyset` looks up any explicit id as given

`KeyChain.getKeyset(id)` used to treat any falsy id as "no id" and return the cheapest active keyset, so an empty string (or `null` from plain JS) silently selected the default. v5 looks up every explicit value and throws `Keyset '' not found` for one it does not hold. Only `undefined`, or calling with no argument, selects the default.

`Wallet.getKeyset(id)` passes an explicit id straight through, so it follows the same rule; without an id it still returns the wallet's bound keyset.

---

## A quote given as an id alone is read from the mint

`prepareMint` and `prepareBatchMint` still accept a quote object carrying only its id. `prepareMelt` still requires both `quote` and `amount`. v5 reads incomplete quotes from the mint before using them, rather than assuming they belong to this wallet.

A quote is used as given when it carries a `unit` plus `amount_paid` and `amount_issued` for a mint quote, or a `unit` plus `state` for a melt quote. Missing or null fields trigger a lookup; unresolved batch entries use one batched request. The response is merged over the object you passed, so caller-only fields survive while the mint's values win, including explicit nulls that clear stale fields. A complete response you already hold costs no extra request.

That makes two previously silent cases fail. A quote denominated in another unit is rejected instead of being minted or melted as though it were the wallet's, and mint draws, including each batch entry, are checked against the available balance. A fetched lock pubkey also requires the corresponding signing key. For an incomplete melt quote, the fetched amount replaces the caller's amount before proof coverage and change are calculated. Quote ids passed as strings to `mintProofsBolt11()` and the `check*` helpers were already looked up and are unaffected.

```ts
// Read from the mint, then merged over what you passed
await wallet.prepareMint('bolt11', 1000, { quote: savedId });

// Used as given: it already carries the mint's accounting
await wallet.prepareMint('bolt11', 1000, quoteFromCreateOrCheck);
```

## New quote checks at creation

Every quote creator now rejects a response denominated in a unit other than the wallet's, rather than letting it fail later. `Mint` also rejects empty units in mint quotes, melt quotes and melt execution responses; missing units were already rejected. Melt quote creation and lookup require a non-empty `request`: the wallet no longer substitutes its own payment request for an empty response. Melt execution responses may still omit `request`.

A bolt12 mint quote must answer with the amount requested, or with no amount when none was requested. A bolt12 melt quote with an explicit `amountMsat` is bounded by that amount: sat quotes may round up to the next sat, and msat quotes must not exceed the explicit millisatoshi amount. Offers passed without an explicit amount remain opaque to the wallet and have no local amount bound. An onchain melt quote must match the requested amount exactly, rejecting both overquotes and underquotes. A mint quote lookup must answer for the quote that was asked for.

The generic `createMintQuote` now rejects any supplied invalid pubkey, including `''`, `null` and non-string values, before sending a request. Omit `pubkey` or pass `undefined` to request an unlocked quote; invalid values no longer silently produce bearer quotes.

---

## Melt inputs are checked against the snapshot

`prepareMelt` (and the `meltProofs*` wrappers) never looked up the keyset of an input proof, so proofs on an id the wallet did not hold were melted anyway. v5 resolves those ids first, exactly as `receive` does: unknown ids trigger one `loadMint(true)`.

What happens next depends on the method. `meltProofsOnchain`, which prices its inputs from the keyset's `input_fee_ppk`, throws `UnknownKeysetError` for an id the mint does not know. The bolt11 and bolt12 paths, and `prepareMelt` itself for any method, never consult the input keyset (no keys, no fee metadata), so an id still unknown after the refresh proceeds with a warning instead of refusing: the mint is the judge of whether it honors proofs on a keyset it no longer lists.

### Migration

Melting proofs from an external or restored source, on a wallet whose snapshot may predate them, needs no change: the refresh finds the rotated-in keyset and the melt proceeds.

If the mint has pruned the keyset, no refresh resolves it and none of this helps. Bolt11 and bolt12 melts go through anyway, logging a warning. `meltProofsOnchain` cannot price those proofs, so it throws `UnknownKeysetError` and keeps throwing; melt them over bolt11 or bolt12 instead if you need them out. A two-step `prepareMelt('onchain', ...)` prices nothing, so it proceeds with the warning like the others.

Under `strictCachedKeysets` nothing is fetched for you, so resolve the ids yourself before melting. The same call is useful outside strict mode when you want to choose the moment the network call happens:

```ts
// Resolve just the ids you are about to spend, or loadMint(true) for the lot
await wallet.ensureOperableKeysets(proofs.map((p) => p.id));
await wallet.meltProofsBolt11(quote, proofs);
```

---

## Melt refuses a hashlock spend

A melt can fail and return its inputs to unspent after the mint has published their witnesses, so NUT-05 asks a wallet to swap a hashlock proof before melting it. v5 refuses the direct melt: an HTLC input whose witness carries a preimage, or a v3 script path plan through a hashlock leaf, throws before anything is sent. The melt config and builders take no `preimage`.

### Migration

Swap the proof first, then melt the result:

```ts
const unlocked = await wallet.receive(lockedProofs, { privkey, preimage });
await wallet.meltProofsBolt11(quote, unlocked);
```

An HTLC's refund path carries no preimage and melts as before.

---

## Melt change failures now throw `MeltChangeError`

`completeMelt` builds NUT-08 change after the mint has spent the inputs. When that step fails (the change keyset's keys will not load, or the signatures do not check out), v4 threw the underlying error and the caller was left with nothing to rebuild from, since the convenience melts never expose the `MeltPreview`. v5 throws `MeltChangeError` instead, carrying the blank `outputData`, the merged `quote`, and the original failure as `cause`.

### Migration

Catch it where a melt can fail, and recover once the keys are reachable. The `cause` says whether that is possible: a keyset that will load rebuilds, while an invalid DLEQ or a signature count mismatch needs a NUT-09 restore.

`outputData` and `quote` are non-enumerable, like `cause`. Read them directly and persist those values; a spread or `JSON.stringify` of the error will not carry them.

```ts
// Before: the melt is paid, and the change is gone
await wallet.meltProofsBolt11(quote, proofs);

// After: the change is rebuildable
try {
  await wallet.meltProofsBolt11(quote, proofs);
} catch (e) {
  if (!(e instanceof MeltChangeError)) throw e;
  const sigs = e.quote.change ?? [];
  // change may span keysets; a zero-value signature needs no keys
  const valued = sigs.filter((s) => !s.amount.isZero());
  await wallet.ensureOperableKeysets(valued.map((s) => s.id));
  const change = wallet.createMeltChangeProofs(e.outputData, sigs);
}
```

---

## `getDecodedTokenBinary` requires the keyset ID list

`getDecodedTokenBinary(bytes, keysetIds)` now takes the same keyset ID list as `getDecodedToken` and resolves short keyset IDs against it, as NUT-00 requires of receivers. Calling it without the list, or with a single ID instead of an array, throws a `CTSError`. Passing the function directly as a callback (eg `chunks.map(getDecodedTokenBinary)`) no longer compiles, since the index would land in the second argument.

`wallet.decodeToken` accepts a `Uint8Array` as well as a string, so a wallet can decode either encoding with its own keysets.

### Migration

```typescript
// Before
const token = getDecodedTokenBinary(bytes);

// After: let the wallet supply its keysets
const token = wallet.decodeToken(bytes);

// or, outside a wallet instance
const token = getDecodedTokenBinary(bytes, myKeyChain.getAllKeysetIds());

// or, to read the mint and unit before you have a wallet
const { mint, unit } = getTokenMetadata(bytes);
```

---

## Base64 payloads are decoded strictly per NUT-00

Tokens are now decoded as `base64_urlsafe`, the alphabet NUT-00 mandates, rather than accepting
standard base64 as well. A `cashuB` token containing `+` or `/` was never conformant and other
implementations reject it, but v4 decoded it, so a wallet holding one needs to redeem it on v4
first. Padding stays optional in both directions, as the spec requires, and pasted input is still
whitespace-normalized.

Payment requests keep a standard-base64 fallback, because this library itself emitted `creqA` in
that alphabet before v5 fixed the encoder. Deprecated keyset IDs are unaffected: they are standard
base64 by definition and decode as before.

`toEncodedRequest` now emits `base64_urlsafe`. The output of a given request therefore changes, so
any stored comparison against a previously encoded string needs regenerating.

### Migration

No code change for most consumers: encoding and decoding both stay on the package entry point and
the wallet paths are unchanged. If you persisted encoded payment requests and compare them as
strings, re-encode them. If you accept tokens from a source that emits standard base64, ask it to
follow NUT-00; those tokens no longer decode here.

---

## Token encoders normalize the mint URL

`getEncodedToken` and `getEncodedTokenBinary` now run `token.mint` through `normalizeMintUrl` before encoding, as NUT-00 requires the mint URL to be normalized. The host is lowercased and trailing slashes are dropped, so `https://Mint.Example.com/` encodes as `https://mint.example.com`.

A mint that is not a valid http(s) URL now throws `CTSError`. `normalizeMintUrl` itself also refuses a non-string argument and a URL over 2048 characters, which applies to `new Mint()` as well.

### Migration

No code change for a token built from `wallet.mint.mintUrl`. Test fixtures that use a placeholder such as `'mint'` need a real URL, eg `https://mint.example.com`.

---

## Crypto deep imports were reorganized

The internal crypto module layout changed to separate curve-specific primitives from shared
coordination code. The new curve files are implementation modules, not stable import targets. If
you were relying on existing file-level imports such as `crypto/core`, move those imports to the
public package entry point.

Use the public package entry point instead:

```ts
// Before
import { blindMessage, hashToCurve } from '@cashu/cashu-ts/crypto/core';

// After
import { blindMessage, hashToCurve } from '@cashu/cashu-ts';
```

If you were relying on a symbol that is not exported by the package entry point in v5, treat it as internal implementation detail and open an issue before depending on it.

The entry point now exports only the names in its type definitions. Helpers tagged `@internal` in v4 (eg `isValidHex`, `joinUrls`, `bigIntStringify`) were still importable at runtime and no longer are. `hexToNumber` and `numberToHexPadded64` are public again; `numberToHexPadded64` throws for a scalar outside 32 bytes.

---

## `hashToCurve`, `blindMessage` and `verifyDLEQProof_reblind` require the keyset id

A v3 secret hashes to the curve by a different rule than earlier secrets, so the rule follows the keyset. These functions used to assume the earlier rule. They now take the keyset id and use its rule, and throw without one.

```ts
// Before
hashToCurve(secret);
blindMessage(secret, r);
createRandomRawBlindedMessage();
verifyDLEQProof_reblind(secret, dleq, C, A);

// After
hashToCurve(secret, keysetId);
blindMessage(secret, keysetId, r);
createRandomRawBlindedMessage(keysetId);
verifyDLEQProof_reblind(secret, dleq, C, A, keysetId);
```

`secret` is still the proof's secret string as UTF-8 bytes. `blindMessage` refuses a secret that is not a nutroot secret on a v3 keyset, and `createRandomRawBlindedMessage` refuses a v3 keyset: build v3 outputs with `OutputData`.

---

## P2PK and HTLC signing functions take a digest, not a message string

`signP2PKProofs`, `signP2PKProof`, `hasP2PKSignedProof`, `verifyP2PKSpendingConditions`, `isP2PKSpendAuthorised`, `verifyHTLCSpendingConditions`, `isHTLCSpendAuthorised`, `getValidSigners` and `meetsSignerThreshold` now take the 32-byte digest that is signed (`DigestInput`, hex or bytes) where they previously took a message string.

SIG_INPUTS callers are unaffected: with no digest the functions still hash the proof secret. `getValidSigners` and `meetsSignerThreshold` take no proof, so pass them `computeMessageDigest(proof.secret)`. SIG_ALL callers hash the aggregated message themselves. Every SIG_ALL format ends in a 32-byte BIP-340 input, and the framed NUT-11 format signs a tagged hash rather than a plain SHA-256, so message construction now lives in the format helper and the signing functions only see the digest, as `signMintQuote` already does.

### Migration

```ts
// Before
const message = buildP2PKSigAllMessageV0(inputs, outputs, quoteId);
signP2PKProofs(proofs, privkey, logger, message);
isP2PKSpendAuthorised(proof, logger, message);

// After
const digest = computeMessageDigest(buildP2PKSigAllMessageV0(inputs, outputs, quoteId));
signP2PKProofs(proofs, privkey, logger, digest);
isP2PKSpendAuthorised(proof, logger, digest);
```

---

## `signMintQuote` / `verifyMintQuoteSignature` now use the amended NUT-20 message

These functions now produce and verify the hardened mint-quote signature message introduced by cashubtc/nuts#375. The earlier message is gone from v5: nothing signs or verifies it, and `MintPreview.legacySignature` and `BatchMintPreview.legacySignatures` are removed with their serialized fields.

For most consumers this is transparent: `Wallet` signs the amended message, which Nutshell accepts from 0.20.3 and CDK from 0.18.0. An older mint refuses a locked quote's signature with NUT error 20008; the quote stays paid and can be minted once the mint upgrades, or from v4.

### Migration

If you call `signMintQuote`/`verifyMintQuoteSignature` only to mint against a mint, no change is required. A stored preview that carries `legacySignature(s)` still deserializes; the fields are dropped. If you depended on the **old** byte format, pin v4.

---

## `CounterSource` gains a required `reserveAt` method

Only affects you if you implement `CounterSource` yourself; `createEphemeralCounterSource` and
`Wallet` are updated. `reserve` and `advanceToAtLeast` are unchanged.

Manual deterministic counters used to be honoured by bumping the cursor _after_ the outputs were
assigned. A concurrent auto allocation on the same keyset could take counters inside the manual
range first, after which the bump found the cursor already past and did nothing, leaving both
operations deriving from the same counter. Wallets sharing one `CounterSource` are the documented
multi-wallet pattern, so this was reachable without doing anything unusual.

`reserveAt` claims the range up front instead, and throws when the range was already handed out.

### Migration

```ts
class MyCounterSource implements CounterSource {
  async reserve(keysetId: string, n: number): Promise<CounterRange> {
    /* unchanged */
  }

  // New: claim [start, start + count) in one transaction.
  async reserveAt(keysetId: string, start: number, count: number): Promise<CounterRange> {
    // throw if start < next, else SET next = start + count
  }

  async advanceToAtLeast(keysetId: string, minNext: number): Promise<void> {
    /* unchanged */
  }
}
```

The check and the update must be one atomic step. Reading the cursor and then bumping it in two
calls reintroduces the window this closes.

---

## `OutputDataCreator` builds locked outputs with `createLockedData`

Only affects you if you implement `OutputDataCreator` or call one directly. Locked outputs go through the creator on v3 keysets too, so the interface takes the lock itself and the keyset picks the encoding: a nutroot secret on v3, NUT-11/14 tags before it. `createP2PKData`, `createSingleP2PKData` and `createSingleRandomData` leave the interface (the wallet never called the two singles); the `OutputData` statics of those names stay.

### Migration

```ts
class MyCreator implements OutputDataCreator {
  // New: replaces createP2PKData and createSingleP2PKData.
  createLockedData(
    lock: CashuLockOptions,
    amount: AmountLike,
    keyset: HasKeysetKeys,
    customSplit?: AmountLike[],
  ) {
    return OutputData.createLockedData(lock, amount, keyset, customSplit);
  }

  // Delete createSingleRandomData; the other methods keep their signatures.
}
```

Code that called `creator.createP2PKData(p2pk, ...)` directly passes `p2pkToLockOptions(p2pk)` to `createLockedData`, which then also serves v3 keysets where the lock fits. `OutputData.createLockedData` refuses a lock the keyset cannot express; the mint checks (listed leaf types, NUT-11/14 support) are the wallet's, so run `wallet.validateLock` first when building outputs outside it.

If you implement the interface, also note:

- The wallet refuses a creator missing any of the four methods when it is constructed.
- It checks what a creator returns (keyset, amounts, and that a lock is the one asked for) and refuses anything else.
- `createDeterministicData` returns output `i` for `counter + i`. `createSingleDeterministicData` is now called by `batchRestore`, and must return the NUT-13 secret for its counter.
- Every method now receives v3 keysets as well (`isNutrootKeyset(keyset.id)`), where each output must carry `spendInfo`. Delegate those to the `OutputData` statics until your creator supports them.

---

## Counter keys are not always keyset ids: `OperationCounters.keysetId` is now `counterKey`

Seeded wallets reserve mint quote lock counters (see the locked-quotes section above) under one key per mint, `quoteCounterKey(mintPubkey)` (`'mint-quote-lock:<NUT-06 pubkey>'`), flowing through the same `CounterSource` and `countersReserved` event as keyset counters. The payload field is renamed to say what it is.

### Migration

```ts
// Before
wallet.on.countersReserved(({ keysetId, next }) => saveNextToDb(keysetId, next));

// After
wallet.on.countersReserved(({ counterKey, next }) => saveNextToDb(counterKey, next));
```

A custom `CounterSource` that validates its keys as keyset ids, or joins them against a keysets table, must accept these `mint-quote-lock:` keys too: every seeded wallet reserves from one on its first mint quote at a mint. Quote lock keys are scoped to the mint's NUT-06 `pubkey`, so a seeded wallet at a mint that publishes none must pass `{ random: true }` to `createQuoteLockKey`.

---

## `checkProofsStates` now requires `id` on every proof

`Wallet.checkProofsStates` previously accepted `Array<Pick<Proof, 'secret'>>` — only `secret` was required. v5 requires both `id` and `secret`: `Array<Pick<Proof, 'secret' | 'id'>>`.

The `id` selects the hash-to-curve variant used to compute the NUT-07 lookup point `Y`: the secret string for v0/v1/v2 keysets, the secret's raw 33 bytes under their own tag for v3 (`02…`). Without it, v3 proofs silently miscompute `Y` and the state check returns nothing.

### Migration

```ts
// Before
await wallet.checkProofsStates([{ secret: '…' }]);

// After
await wallet.checkProofsStates([{ id: '00bd033559de27d0', secret: '…' }]);
```

Hashing to `Y` now yields to the event loop every 50 ms, so a large check no longer blocks a UI thread; the new optional `budgetMs` sets the interval. When running several checks at once, divide the budget between them so together they stay within it.

If you were already passing full `Proof` objects (the normal case — `wallet.checkProofsStates(proofs)` where `proofs: Proof[]`), no change is required.

---

## `CallerAbortError` is no longer a `NetworkError`

An aborted `signal` still rejects with `CallerAbortError`, but it now extends `CTSError` directly. In v4 it extended `NetworkError`, so a handler for network failures (marking a mint offline, retrying) also caught the caller's own cancel.

### Migration

If you relied on `instanceof NetworkError` to catch aborts, test for `CallerAbortError` as well. To ask whether the mint answered at all, use `classifyMintError`, which returns `undefined` for an abort.

---

## `isPaymentRequestSatisfied` is now `assertPaymentRequestSatisfied`, and requires `secret` on every proof

The check returned `false` only for an amount shortfall and threw for every other mismatch (wrong lock, a proof the payee cannot spend, a mint outside a strict list). It now throws for a shortfall too and returns nothing, under a name that says so. Replace `if (!wallet.isPaymentRequestSatisfied(...))` with a `try`/`catch` around `wallet.assertPaymentRequestSatisfied(...)`; the error says why.

It previously accepted `Array<Pick<Proof, 'id' | 'amount'>>`. v5 also requires `secret`: `Array<Pick<Proof, 'id' | 'amount' | 'secret'>>`.

A proof is bearer value redeemable once, and the mint keys spent state on `Y = hash_to_curve(secret)` (NUT-07), so two copies sharing a secret are one proof rather than two. The check now rejects duplicates before totalling, which it cannot do without the secret. Otherwise the same proof passed twice would count twice and a request could look settled on half the value.

### Migration

```ts
// Before
wallet.isPaymentRequestSatisfied(pr, [{ id: '00bd033559de27d0', amount: Amount.from(4) }]);

// After
wallet.assertPaymentRequestSatisfied(pr, [
  { id: '00bd033559de27d0', amount: Amount.from(4), secret: '…' },
]);
```

If you were already passing the proofs you received (the normal case — `proofs: Proof[]`), no change is required.

The expected amount and the payee key now share one trailing options object, and `privkeys` is renamed `privkey`. The v4 positional call throws.

```ts
// Before
wallet.isPaymentRequestSatisfied(pr, proofs, 100, { privkeys: myPrivkey });

// After
wallet.assertPaymentRequestSatisfied(pr, proofs, { expectedAmount: 100, privkey: myPrivkey });
```

---

## NUT-18 payment payloads gain the token form

NUT-18 payloads can now be `{ id, token }`, where `token` is a V4 (`cashuB`) token carrying the mint, unit, memo and proofs. `encodePayload` writes it when the request's keyset version byte (`kv`, read through `pr.maxKeysetVersionByte`) is `2` or higher, and keeps the legacy form below that, as payees on older releases cannot read a token. A request carries `kv` only when set (`.keysetVersionByte(2)` on the builder), and `sendToRequest` and `encodePayload` refuse proofs from a keyset newer than the request accepts, so a v3 wallet pays an unlocked request that has no `kv` from an older active keyset, and is refused when the mint has none. The token form refuses proofs from a pre-v1 keyset (a base64 keyset id).

`PaymentRequest.decodePayload` is replaced by two steps. A token may carry short keyset ids, which resolve only against the mint's keysets (NUT-00). `PaymentRequest.getPayloadMetadata` reads the id, mint, unit, memo and amounts without keysets; `wallet.decodePaymentPayload` returns the `PaymentRequestPayload` with full keyset ids, so that wallet must be loaded first. Both read either form and reject a payload that mixes them, and both refuse a legacy payload carrying v3 proofs.

### Migration

```ts
// Before
const payload = PaymentRequest.decodePayload(body);

// After
const meta = PaymentRequest.getPayloadMetadata(body); // pick the wallet for meta.mint, meta.unit
await wallet.loadMint();
const payload = wallet.decodePaymentPayload(body);
```

---

## `batchRestore` takes an options object and filters spent proofs

`Wallet.batchRestore(gapLimit?, batchSize?, counter?, keysetId?)` is now `batchRestore(config?: BatchRestoreConfig)`. Behavior changes ride along:

- Batches are fetched through a bounded request pool (2 in flight), cutting restore wall-clock; the request count is nearly unchanged.
- `batchSize` now defaults by keyset kind (500 for HMAC, 200 for BIP32; was a fixed 300), capped at the mint's advertised `max_array_length` (NUT-06). `checkProofsStates` batches by that limit, or 500 when the mint advertises none.
- Spent proofs are dropped by default via a NUT-07 state check before returning; pending proofs are kept. The raw NUT-09 replay of a range is `restore(start, count)`. `lastCounterWithSignature` always reflects all found signatures, so counter advancement is unaffected by filtering.
- `gapLimit` is now a floor rather than an exact ceiling: batches already in flight when the gap closes are still processed, so proofs sitting shortly past the gap limit may still be recovered.
- New `maxCounter` option: an inclusive scan ceiling, nothing above it is probed. Combine with `gapLimit: Infinity` to fetch a known counter range wall to wall; `gapLimit: Infinity` without it is rejected.

### Migration

```ts
// Before
const { proofs } = await wallet.batchRestore(300, 100, 0, keysetId);
// ...followed by a manual checkProofsStates to drop spent proofs

// After (spent filtering is built in)
const { proofs } = await wallet.batchRestore({
  gapLimit: 300,
  batchSize: 100,
  counter: 0,
  keysetId,
});

// Bare calls need no change
await wallet.batchRestore();
```

---

## `hasValidDleq` and `verifyDleqIfPresent` replaced by `verifyMintSignatures`; `verifyProofsForReceive` is now `verifyReceivedProofs`

Both are removed. One async engine replaces them, chunked so a large batch yields to the event loop, and named for what is checked rather than the mechanism.

- `verifyMintSignatures(proofs, getKeyset, opts?)`: did the mint sign each proof. For signatures the mint just returned, or a store audit. `Wallet.verifyMintSignatures(proofs, opts?)` is the same with the wallet's keysets loaded on demand.
- `verifyReceivedProofs(proofs, getKeyset, opts?)`: the same plus the nutroot spend-info cascade on v3 proofs. What `receive` runs.

Both return `{ valid, invalid }` with the caller's own proof objects, each invalid entry carrying a `CTSError` that names the keyset and amount. Nothing throws per proof: an unknown keyset, a missing denomination or a malformed point is reported as invalid. Options are `{ requireDleq, chunkSize, budgetMs, signal, onProgress }`; `requireDleq: true` is the former strict policy (a proof without a DLEQ is invalid), the default is verify-if-present. The amount is checked against the keyset on every path.

### Migration

```ts
// Before
import { hasValidDleq, verifyProofsForReceive } from '@cashu/cashu-ts';

if (!hasValidDleq(proof, keyset)) throw new Error('bad DLEQ');
if (!hasValidDleq(proof, keyset, { require: true })) throw new Error('DLEQ missing or invalid');
verifyProofsForReceive(proofs, getKeyset, { requireDleq: true }); // throws

// After
import { verifyMintSignatures, verifyReceivedProofs } from '@cashu/cashu-ts';

const { invalid } = await verifyMintSignatures([proof], () => keyset);
if (invalid.length > 0) throw invalid[0].error;
const strict = await verifyMintSignatures([proof], () => keyset, { requireDleq: true });
const received = await verifyReceivedProofs(proofs, getKeyset, { requireDleq: true });
if (received.invalid.length > 0) throw received.invalid[0].error;
```

`Wallet.prepareSwapToReceive`'s `requireDleq` option is unchanged: leave it unset (or `false`) for spec-default verify-if-present, pass `true` for the strict policy.

---

## `Proof.dleq` requires `r`; `DLEQ` split from `ProofDLEQ`

The DLEQ types did two jobs. `DLEQ` and `SerializedDLEQ` both carried an optional blinding factor, so they described the mint's proof and the wallet's completed one at once, and nothing in the type said which you held.

NUT-12 splits the work: the mint issues `{e, s}`, because it never sees the blinding factor, and the wallet adds the `r` it blinded with when it builds the `Proof`. v5 splits the types to match.

- `DLEQ` and `SerializedDLEQ` are now the mint's pair, with no `r`. They type `SerializedBlindedSignature.dleq`, which is what the mint returns.
- `ProofDLEQ` and `SerializedProofDLEQ` add a required `r`. `Proof.dleq` takes the serialized one, and `verifyDLEQProof_reblind` takes the other.

So a `Proof` either has no DLEQ at all, or has a complete one. A two-field DLEQ on a proof is no longer representable, because it can never be verified by the next holder and costs its owner privacy.

Encoding a proof whose DLEQ has no `r` throws, for binary tokens as well as `cashuB`. Decoding a token that carries one drops the block rather than crashing, leaving the verify-if-present behavior above. `verifyMintSignatures` reports one as invalid instead of verifying against a zero blinding factor.

### Migration

```ts
// Before
const dleq: SerializedDLEQ = { e, s };
const proof: Proof = { id, amount, secret, C, dleq };

// After
const dleq: SerializedProofDLEQ = { e, s, r };
const proof: Proof = { id, amount, secret, C, dleq };
```

Reading is unaffected and gains a guarantee: `proof.dleq.r` is a `string` wherever `proof.dleq` is set, so the `?? '00'` and `!` workarounds around it can go.

You only need to act if your own code builds proofs, which normally means a custom `OutputDataLike`. Proofs from `wallet.receive`, `getDecodedToken` or any mint operation already satisfy this. If you hold a mint's blind signature rather than a proof, keep `SerializedDLEQ`.

---

## `proofStatesStream` errors now throw

`wallet.on.proofStatesStream` previously treated a WebSocket failure or mint-side RPC error as a graceful end of the iterator — the `for await` loop would exit normally and the consumer was responsible for inferring a problem via timeout. v5 throws the error from the iterator instead, matching the Node `AsyncIterable` convention (`Readable`, async generators, etc.).

Abort handling is unchanged: aborting the supplied `AbortSignal` still ends the stream cleanly without throwing.

### Migration

Wrap the `for await` in a `try/catch` to recover from wallet errors:

```ts
// Before — silent end on error
for await (const update of wallet.on.proofStatesStream(proofs)) {
  // ...
}
// (a websocket failure here exited the loop cleanly; you'd never know)

// After — error throws
try {
  for await (const update of wallet.on.proofStatesStream(proofs, { signal: ac.signal })) {
    // ...
  }
} catch (e) {
  if ((e as Error).name === 'AbortError') return; // abort, not a real error
  // surface the websocket / mint failure however your app prefers
  console.error('Proof state stream failed', e);
}
```

If your consumer was already wrapping the loop in `try/catch` (e.g. to handle abort), no change is required beyond not assuming silent completion means all expected updates arrived.

---

## `sendOffline` throws when no offline selection matches

`wallet.sendOffline` documents that it throws when the send cannot be completed offline, and already threw on insufficient funds and on selection timeout. But when funds were sufficient and no selection matched the requested amount (e.g. an exact-match `sendOffline(3, [2, 4])`), v4 returned an empty `send` instead. v5 throws in that case too, so every "cannot complete offline" outcome is a single failure mode.

`send()` is unaffected: its offline attempt already wraps `sendOffline` in `try/catch` and falls back to an online swap.

### Migration

Wrap direct `sendOffline` calls in `try/catch`, or pass `exactMatch: false` to accept a close match:

```ts
// Before: empty send on no match
const { send } = wallet.sendOffline(3, proofs);
if (send.length === 0) {
  // fall back to an online swap yourself
}

// After: throws on no match
try {
  const { send } = wallet.sendOffline(3, proofs);
  // ...
} catch {
  // no exact offline match: swap online, or retry with { exactMatch: false }
}
```

---

## The seed is exactly 64 bytes

`new Wallet(mint, { bip39seed })` and the NUT-13 derivation helpers called directly (`deriveSecretAndBlindingFactor`, `deriveBip32KeyPair`, `deriveQuoteLockKey` and the v3 helpers) now require a 64-byte seed, the output of a BIP-39 derivation (`mnemonicToSeedSync(mnemonic)`), as NUT-13 specifies, and throw a `CTSError` for any other length; v4 accepts 16 to 64 bytes. Wallets that already pass the BIP-39 seed, which is every known one, are unaffected. A wallet that had been passing raw entropy of another length cannot convert it: no 64-byte seed derives the same secrets, so its existing proofs are reachable only on v4. Restore them there (NUT-09), sweep them into a wallet built on a BIP-39 seed, and retire the old bytes.

---

## `deriveSecret` and `deriveBlindingFactor` removed

The single-value NUT-13 derivation helpers `deriveSecret` and `deriveBlindingFactor` are removed. Use `deriveSecretAndBlindingFactor`, which derives both values for a counter in one call (and, for legacy BIP-32 keysets, avoids repeating the shared path derivation).

### Migration

```ts
// Before
import { deriveSecret, deriveBlindingFactor } from '@cashu/cashu-ts';

const secret = deriveSecret(seed, keysetId, counter);
const blindingFactor = deriveBlindingFactor(seed, keysetId, counter);

// After
import { deriveSecretAndBlindingFactor } from '@cashu/cashu-ts';

const { secret, blindingFactor } = deriveSecretAndBlindingFactor(seed, keysetId, counter);
```

If you only need one of the two values, destructure just that field — `const { secret } = deriveSecretAndBlindingFactor(seed, keysetId, counter)`.

---

## The complete steps take one options object

`completeSwap`, `signSwapPreview` and `completeMelt` took the signing key as a second positional argument and everything else in a third. The key now sits in the options with the script path plans and preimage, so a complete step takes the same fields as the prepare step before it, and each is `(preview, options?)` like `completeMint`. `completeMelt`'s deprecated boolean `preferAsync` argument is removed too.

### Migration

```ts
// Before
await wallet.completeSwap(preview, privkey);
await wallet.signSwapPreview(preview, undefined, { scriptPath });
await wallet.completeMelt(meltPreview, privkey, true);

// After
await wallet.completeSwap(preview, { privkey });
await wallet.signSwapPreview(preview, { scriptPath });
await wallet.completeMelt(meltPreview, { privkey, preferAsync: true });
```

A call that passes only the preview needs no change. A key left in the second slot throws, and so does any third argument.

---

## Melt quote creators take `amountMsat` in options

`createMeltQuoteBolt11` and `createMeltQuoteBolt12` took the millisat amount as an optional second argument, so a caller passing only a `signal` had to write `undefined` first. The amount now sits in the options beside `signal`, as it does for `createMintQuoteBolt12`. `createMeltQuoteOnchain` and `createMultiPathMeltQuote` are unchanged: their amount is required.

### Migration

```ts
// Before
await wallet.createMeltQuoteBolt11(invoice, 5000);
await wallet.createMeltQuoteBolt12(offer, undefined, { signal });

// After
await wallet.createMeltQuoteBolt11(invoice, { amountMsat: 5000 });
await wallet.createMeltQuoteBolt12(offer, { signal });
```

A call that passes only the invoice or offer needs no change. An amount left in the second slot throws.

---

## `PrepareMeltConfig` removed; `nut08Change` moved to `MeltProofsConfig`

`PrepareMeltConfig` is removed. Its only distinction was `nut08Change`, which now lives on `MeltProofsConfig`, so every melt method takes the same config type. This also fixes the option being unusable through `meltProofs`, `meltProofsBolt11`, `meltProofsBolt12` and `meltProofsOnchain`: they forward their config to `prepareMelt`, so `nut08Change` worked at runtime but did not type check. In v4 the type remains as a deprecated alias of `MeltProofsConfig`.

### Migration

```ts
// Before
import { type PrepareMeltConfig } from '@cashu/cashu-ts';
const config: PrepareMeltConfig = { nut08Change: false };

// After
import { type MeltProofsConfig } from '@cashu/cashu-ts';
const config: MeltProofsConfig = { nut08Change: false };
```

Only the type name changes; the object shape is identical, so untyped call sites need no change.

---

## `NUT10Option.tags` is optional

`NUT10Option.tags` and `RawNUT10Option.t` are now optional, matching NUT-10 and NUT-18, which both describe tags as optional. Constructing a payment request lock no longer needs a placeholder `tags: []`. Code that reads the field must handle `undefined`, which was already possible at runtime: decoding a request that omits tags produced one.

### Migration

```ts
// Before
if (request.nut10.tags.length > 0) {
  /* … */
}

// After
if (request.nut10.tags?.length) {
  /* … */
}
```

Absent and empty are equivalent, and neither is encoded.

---

## `P2PKOptions` is now a `kind` + `data` spending condition

`P2PKOptions` drops `pubkey: string | string[]` and `hashlock?`. It is now the NUT-10 envelope (`kind` + `data`) plus the shared NUT-11 `P2PKConditions` tags:

```ts
type P2PKOptions = SpendingConditionsBase & P2PKConditions & { kind: 'P2PK' | 'HTLC' };
```

`data` is the lock pubkey (`'P2PK'`) or the hashlock (`'HTLC'`); extra signers move from the old `pubkey` array to the `pubkeys` tag. In v5 `P2PKOptions` is a wire-level type: it appears where NUT-11 is the actual format (`PaymentRequestBuilder.lock()`, `PaymentRequest.toP2PKOptions()`, `OutputData.createP2PKData()`, proof verification). Locks themselves are authored as `CashuLockOptions` (next section); convert stored or wire `P2PKOptions` with `p2pkToLockOptions()`.

---

## Locks are semantic: `LockBuilder`, `CashuLockOptions`, `asLocked()`

v5 serves two keyset generations, and each has its own lock encoding: NUT-11/14 tag secrets on pre-v3 keysets, nutroot trees on v3 keysets. In v5 you no longer author an encoding. You state the spending conditions as `CashuLockOptions`, and the wallet encodes them for whichever keyset is active. A lock built for a mint that later rotates to v3 keeps working; shapes an encoding cannot express refuse loudly at build time, naming the reason, instead of failing at the mint.

```ts
type CashuLockOptions = {
  mainKeys?: string[]; // main-path keys; requiredMainSignatures of them must sign (default 1)
  requiredMainSignatures?: number;
  hashlock?: string; // SHA-256; a preimage is then required alongside signatures
  locktime?: number; // unix seconds; activates the refund path, the main path never expires
  refundKeys?: string[];
  requiredRefundSignatures?: number;
  leaves?: NutrootLeaf[]; // explicit tree leaves (eg staged reclaim windows); v3 only
  blindKeys?: boolean | string[]; // true = every key; a list = exactly those keys (v3 only)
  additionalTags?: P2PKTag[]; // extra NUT-11 secret tags; pre-v3 only
  sigAll?: boolean; // NUT-11 SIG_ALL; on v3 this is the default and only behavior
  scriptOnly?: boolean; // v3 only: a single main key goes in a 1-of-1 leaf, off the key path
};
```

### Renames

| v4 / early rc                             | v5                                        |
| ----------------------------------------- | ----------------------------------------- |
| `P2PKBuilder`                             | `LockBuilder`                             |
| `.addLockPubkey()`                        | `.addMainPubkey()`                        |
| `.requireLockSignatures()`                | `.requireMainSignatures()`                |
| `.toOptions(): P2PKOptions`               | `.toOptions(): CashuLockOptions`          |
| `.asP2PK(p2pk)` / `.keepAsP2PK(p2pk)`     | `.asLocked(lock)` / `.keepAsLocked(lock)` |
| `{ type: 'p2pk', options }` output config | `{ type: 'lock', options }`               |

`asLocked()` accepts `CashuLockOptions` or a `LockBuilder` directly. Refund and hashlock methods keep their names (`addRefundPubkey`, `requireRefundSignatures`, `addHashlock`, `lockUntil`, `sigAll`), and `scriptOnly()` and `addCommitment(hash)` are new for v3 keysets; main/refund is now the one vocabulary across the builder, the type, and verification results.

A lock object takes only the `CashuLockOptions` fields: any other key throws `Unknown lock option: <key>`, which is how a v4 `P2PKOptions` passed by mistake is caught. Strip app fields (eg a label) from a stored lock before passing it.

### Migration

```ts
// Before
const p2pk = new P2PKBuilder().addLockPubkey([a, b]).requireLockSignatures(2).toOptions();
await wallet.ops.send(64, proofs).asP2PK(p2pk).run();

// After
const lock = new LockBuilder().addMainPubkey([a, b]).requireMainSignatures(2).toOptions();
await wallet.ops.send(64, proofs).asLocked(lock).run();
```

### What each keyset version refuses

Pre-v3 keysets refuse `leaves` and a `blindKeys` list (NUT-11 blinds all keys or none). v3 keysets refuse `additionalTags` (v3 secrets carry no tags), a locktime with no refund keys, and a hashlock with no keys (v3 transactions must be signed); lock the timeout to your own refund key instead. `sigAll` is absorbed on v3: every v3 input signs the whole transaction.

### Payment requests carry both encodings

`PaymentRequestBuilder.lock()` accepts the same semantic forms (`CashuLockOptions` or a `LockBuilder`; wire `P2PKOptions` still target `nut10` alone) and writes both locking options, `nutroot` and the legacy `nut10`, so payers on either keyset family can pay; `lock(x, { only: 'nutroot' })` writes `nutroot` alone and `lock(x, { only: 'p2pk' })` writes `nut10` alone. A lock that an option cannot express throws, so a lock only one family takes (eg leaves, or extra tags) needs `only`. `sendToRequest` follows the option the wallet's keyset takes instead of refusing a request that carries both, and `assertPaymentRequestSatisfied` settles legacy proofs under `nut10` when both were published. `nutroot()` (which also accepts the semantic forms) remains the way to make a deliberately v3-only request.

### New in the semantic surface

`LockBuilder.addLeaf()` adds explicit tree leaves beyond the NUT-11 vocabulary (eg multiple `after` leaves for staged reclaim), and `blindKeys(['02…'])` blinds a chosen subset of keys; both are v3-only shapes and refuse on a pre-v3 keyset. Converters bridge the boundaries: `p2pkToLockOptions()` for stored or wire `P2PKOptions`, `lockToP2PKOptions()` where NUT-11 is the required format, and `nutrootToLockOptions()` to read a nutroot lock (a payment request's `nutroot` option, or one you stored) back as lock conditions. It needs the receiver key, which a proof does not carry: to read a proof, use `wallet.spendOptions()`.

---

## P2PK lock pubkeys must be 33-byte compressed and on-curve

Authoring a lock (`LockBuilder.addMainPubkey`/`addRefundPubkey`, or raw key material passed to `asLocked()` and friends) now requires 33-byte compressed hex keys (66 chars, `02`/`03` prefix) that decompress to a valid secp256k1 point, per NUT-11. v4 accepted 32-byte x-only input and silently prefixed `02`; because a SHA-256 hashlock is also 64-hex, that leniency could turn a misplaced hashlock (or corrupt key) into a lock nobody can spend. With the strict rule, 64-hex input is only ever a hashlock and pubkey mistakes fail fast.

The rule applies everywhere a P2PK pubkey is read, including parsing foreign input: `PaymentRequest.toP2PKOptions()` and proof verification (`verifyP2PKSpendingConditions` and friends) throw on a non-compliant key instead of repairing it. Paying a request creates new outputs under its lock, so a lifted key risks burning the payer's funds; and a proof already locked with such a key is rejected by spec-conformant mints anyway (CDK refuses the swap), so failing at parse names the broken proof rather than submitting a doomed spend. If you know such a key is a genuine x-only pubkey, prepend `'02'` and build the `P2PKOptions` yourself.

### Migration

```ts
// Before (x-only, eg a Nostr key)
new P2PKBuilder().addLockPubkey(nostrPubkeyHex);

// After: prepend the even-y prefix (the same rule NIP-61 nutzaps use)
new LockBuilder().addMainPubkey('02' + nostrPubkeyHex);
```

---

## Mint quote responses now carry NUT-04 accounting fields

`MintQuoteBaseResponse` (and every method-specific mint quote response) gains five required fields:

- `amount_paid: Amount` — total paid to the mint for this quote
- `amount_issued: Amount` — total ecash issued for this quote
- `updated_at: number | null` — Unix timestamp of the last quote update (`null` when the mint does not report it)
- `expiry: number | null` — moved here from the method-specific response types
- `method: string` — the payment method, populated from the request endpoint when the mint omits it; a reported method that disagrees with the endpoint throws `Invalid response from mint`

The difference `amount_paid − amount_issued` is the amount available to mint. The single-use `state` field is deprecated in NUT-04 in favour of the accounting fields, but cashu-ts always populates it on `MintQuoteBolt11Response` (derived from the accounting fields when the mint omits it).

Quotes returned by `Wallet`/`Mint` methods need no change: normalization fills the fields in, deriving them from the legacy `state` and `amount` for mints that predate quote accounting.

### Migration

Code that constructs mint quote objects (test fixtures, hydrating stored quotes) must supply the new fields:

```ts
// Before
const quote: MintQuoteBolt11Response = {
  quote: 'q1',
  request: 'lnbc…',
  unit: 'sat',
  amount: Amount.from(21),
  state: 'UNPAID',
  expiry: null,
};

// After
const quote: MintQuoteBolt11Response = {
  quote: 'q1',
  request: 'lnbc…',
  unit: 'sat',
  amount: Amount.from(21),
  state: 'UNPAID',
  expiry: null,
  method: 'bolt11',
  amount_paid: Amount.from(0),
  amount_issued: Amount.from(0),
  updated_at: null,
};
```

Generic mint quote responses (custom payment methods) are now base-validated like melt quotes always were: a response missing `quote`, `request` or `unit`, or whose accounting fields are absent and underivable, throws `Invalid response from mint` instead of passing through silently.

---

## Bolt11 mint quotes are checked against the requested amount

`createMintQuoteBolt11` now throws when the mint's response does not carry the amount that was asked for. For `sat` and `msat` quotes the BOLT11 invoice's HRP amount must also equal the quoted amount (converted to millisatoshis for sat quotes); amountless or unreadable invoices fail the same check. The `checkMintQuoteBolt11` and `checkMintQuoteBatchBolt11` lookups apply the invoice check against each returned quote's own amount. Other units are not directly comparable to an invoice, so only the quoted amount is verified there.

Apps talking to conforming mints need no change. Tests that stub bolt11 mint quote responses must give the invoice an HRP that matches the quoted amount, e.g. `request: 'lnbc10u1pfake'` for a 1,000 sat quote; the raw `createMintQuote('bolt11', …)` escape hatch remains unvalidated.

---

## Bolt11 melt quotes must not charge more than the invoice

For `sat` and `msat` quotes, `createMeltQuoteBolt11` now throws when the quote's `amount` exceeds the invoice's encoded amount (a sub-sat invoice may round up to the next sat; msat quotes use the exact millisatoshi ceiling). An amountless invoice requires `amountMsat`, which needs a mint that advertises amountless melts, and the quote is bounded by it; `createMultiPathMeltQuote` is bounded by the requested partial amount. `checkMeltQuoteBolt11` applies the same bound against the quote's own `request`, and rejects a response whose `request` is not readable as a BOLT11 invoice. Undercharging is not rejected, and other units are not directly comparable to the invoice, so they are unchecked; the raw `createMeltQuote`/`checkMeltQuote` escape hatches also remain unvalidated, except that every bolt11 melt quote path, `Mint` included, refuses an amountless invoice sent without an amount before contacting the mint.

Test stubs follow the same HRP rule as mint quotes above.

---

## Melt quote responses require `request` and carry `method`

`request` (the method-specific payment routing instructions) moved from the bolt11/onchain response types into `MeltQuoteBaseResponse`, and the base type gains an optional `fee_reserve`. Melt quote responses from any method — including custom ones — that lack a `request` string now throw `Invalid response from mint`.

`MeltQuoteBaseResponse` also gains a required `method: string` with the same semantics as on mint quotes: populated from the request endpoint when the mint omits it, throwing on a mismatch.

bolt11, bolt12 and onchain flows are unaffected: those responses already required `request`. Code constructing a plain `MeltQuoteBaseResponse` must include `request` and `method`.

---

## Mintable amount is enforced for every payment method

`prepareMint`/`mintProofs` previously rejected requests above `amount_paid − amount_issued` only for bolt12 and onchain quotes. v5 applies the check to any quote object that carries accounting fields, regardless of method.

Quote objects without accounting fields (e.g. minimal `{ quote: '…' }` references) are now read from the mint before checking the balance. `prepareBatchMint` also checks each entry against its available balance. Quotes reporting `0/0` still defer to the mint — a zero snapshot may simply have been fetched before payment, so the create → pay externally → mint flow is unaffected.

The practical change from v4: attempting to re-mint a quote object whose snapshot shows it fully issued (`amount_paid === amount_issued > 0`) now fails fast client-side instead of round-tripping to the mint for a rejection.

---

## `PaymentRequest.singleUse` is now optional (tri-state)

`PaymentRequest.singleUse` is now `boolean | undefined` (was a required `boolean` defaulting to `false`), so the flag can round-trip the absent/`false`/`true` distinction instead of always serializing `single_use=0`. Setting `false` or `true` is unchanged; only decoding shifts — a request that omits the flag now yields `singleUse: undefined` instead of `false`. Replace any `pr.singleUse === false` check with `!pr.singleUse` (true for both absent and explicit `false`).

---

## `PaymentRequest` constructor takes an options object

The v4 constructor was positional (`new PaymentRequest(transport, id, amount, unit, mints, description, singleUse, nut10)`); it now takes a single `PaymentRequestOptions` object whose keys mirror the class properties, so only the fields you set need naming:

```ts
// v4 — unused optional slots need explicit fillers
new PaymentRequest(
  undefined, // transport
  'inv-123',
  100,
  'sat',
  ['https://my.mint'],
  undefined, // description
  true, // singleUse
);

// v5 — name only the fields you set
new PaymentRequest({
  id: 'inv-123',
  amount: 100,
  unit: 'sat',
  mints: ['https://my.mint'],
  singleUse: true,
});
```

Decoding (`decodePaymentRequest`, `PaymentRequest.fromEncodedRequest`, `fromRawRequest`) is unaffected. A positional call fails to type-check.

---

## `TokenMetadata.incompleteProofs` is replaced by `proofAmounts`

`getTokenMetadata()` returned `incompleteProofs: Array<Omit<Proof, 'id'>>` — proofs with only the keyset id removed. Handing back partial proofs from a pre-wallet inspection helper was a recurring source of confusion, and the field carried far more than inspection needs. It is now `proofAmounts: Amount[]` — the per-proof amounts only, enough to inspect the proof set (e.g. reject a pathological all-1-sat token). Decode the token with a loaded wallet when you need the proofs themselves.

### Migration

To inspect amounts, read `proofAmounts`. To obtain actual proofs, decode the token with a loaded wallet.

```ts
// Before
const { incompleteProofs } = getTokenMetadata(token);
const amounts = incompleteProofs.map((p) => p.amount);

// After
const { proofAmounts } = getTokenMetadata(token);

// Need the proofs themselves? Decode with a wallet (resolves keyset ids):
const wallet = new Wallet(meta.mint, { unit: meta.unit });
await wallet.loadMint();
const { proofs } = wallet.decodeToken(token);
```

---

## SIG_ALL signing packages removed

`SigAll` and its types (`SigAllApi`, `SigAllDigests`, `SigAllSigningPackage`) are removed. They were `@experimental`, and the `sigallA` package format belongs to pre-v3 keysets only: a v3 keyset co-signs through [`ScriptPath`](./docs-src/wallet_ops/script_path.md) packages.

`Wallet` still signs a pre-v3 `SIG_ALL` transaction with the keys it is given. To keep co-signing one across devices, copy `src/model/SigAll.ts` from the `v5.0.0-rc.15` tag into your project. The `v4-dev` copy orders swap outputs differently from the v5 payload, so its signatures would not verify.

### Migration

```ts
// Before
const { v0: digest } = SigAll.computeDigests(inputs, outputs, quoteId);

// After: pass `true` for the hex string `v0` was
const digest = computeMessageDigest(
  buildP2PKSigAllMessageV0(
    inputs,
    outputs.map((blindedMessage) => ({ blindedMessage })),
    quoteId,
  ),
  true,
);
```

`buildP2PKSigAllMessageV0` joins what it is given: pass each `B_` as lowercase hex, as the mint receives it.

---

## Custom `RequestFn`: string bodies must be sent verbatim

`RequestArgs.requestBody` widens from `Record<string, unknown>` to `Record<string, unknown> | string`. `Mint` now serializes each request body once and hands the transport the string, because blind auth (NUT-22) signs the exact bytes sent: a transport that re-serializes breaks the witness.

The default request pipeline (including the `requestFetch` option) handles both shapes; only a custom `RequestFn` passed via `customRequest` needs a change.

### Migration

```ts
// Before: always an object, serialize it yourself
const customRequest: RequestFn = async ({ endpoint, requestBody, ...rest }) => {
  return myTransport(endpoint, { body: JSON.stringify(requestBody), ...rest });
};

// After: send a string body byte-verbatim, serialize only objects
const customRequest: RequestFn = async ({ endpoint, requestBody, ...rest }) => {
  const body = typeof requestBody === 'string' ? requestBody : JSONInt.stringify(requestBody);
  return myTransport(endpoint, { body, ...rest });
};
```

A transport that re-serializes the string sends quoted JSON and fails at the mint, so a missed migration surfaces as a hard request error, not a silent auth failure. Prefer `JSONInt.stringify` over `JSON.stringify` for object bodies: it emits bigint amounts as plain JSON numbers.

---

## `AuthManager.setCAT` replaces the whole token record

`setCAT(cat)` now clears `refreshToken` and `expiresAt` as well as setting the access token; previously they were only cleared when the CAT was unset. A CAT set by hand carries no refresh token and no expiry the caller can state, so the manager treats it as "unknown expiry, the mint decides" rather than inheriting the previous token's refresh state.

Let `attachOIDC` install the provider's token record, including refresh token and expiry when supplied. An `onTokens` callback that calls `setCAT` must not be combined with `attachOIDC`, since both install the CAT and only the provider path carries the refresh state.

---

## `createAuthWallet` honours a caller-supplied `oidc.onTokens`

`createAuthWallet` used to overwrite `options.oidc.onTokens` with its own CAT-setting callback; it now passes the caller's callback through and relies on `attachOIDC` alone to install the CAT and refresh state. Code that passed `onTokens` and saw it ignored will now see it called on every token update.

---

## `OIDCAuth.devicePoll` removed; use `startDeviceAuth`

`devicePoll(device_code)` is gone. It was a second, parallel implementation of the device-code poll loop that shipped alongside `startDeviceAuth()` and never gained the cancellation, abort and interval handling the latter has: it loops until the provider answers and offers no way to stop it.

```ts
// Before
const start = await oidc.deviceStart();
const tokens = await oidc.devicePoll(start.device_code);

// After
const start = await oidc.startDeviceAuth();
// show start.verification_uri and start.user_code, then
const tokens = await start.poll();
// and, to abandon the sign-in, start.cancel();
```

`deviceStart()` is unchanged and still available if you want the start fields on their own.

---

## OIDC refreshes belong to the session that started them

`AuthManager` ignores refresh results after `setCAT`, `attachOIDC`, a sign-in, or another token update replaces the state they started with. Both `ensureCAT()` and direct `oidc.refresh()` calls use this rule. A new session can refresh while an older session request is still pending. A refresh explicitly started on an empty manager can restore a saved refresh token, including after an earlier `setCAT(undefined)`.

Refreshes notify the listeners registered when they started, excluding listeners removed before the response is dispatched. Listeners added during a refresh receive subsequent updates. Concurrent `oidc.refresh()` calls with the same refresh token, client ID, and listener registrations share one request and one callback delivery, including calls from `ensureCAT()`. Changing client ID or registrations starts a separate request, even when the refresh token is unchanged.

Token listeners and `oidc.onTokens` now receive `(tokens, origin)`, where `origin` is `'signin'` or `'refresh'`; existing one-argument listeners continue to work. Sign-ins replace the token record, while refreshes retain the current refresh token when the provider omits a replacement. The caller's `onTokens` callback and other listeners still receive provider results, including ones a manager declines; persistence callbacks must apply their own account-lifecycle rules.

CAT-protected BAT minting rejects with `CTSError: AuthManager: session changed while obtaining BATs` if the session changes during CAT acquisition or minting; any resulting batch is discarded. Ordinary CAT refreshes keep the session and its outstanding BAT batch. Already pooled or imported BATs remain available until consumed or explicitly replaced with `importPool([], 'replace')`.

`startDeviceAuth().cancel()` now settles all active polls promptly, clears their delay timers, and aborts token requests. Results from a custom fetch that ignores the abort signal are still ignored.

---

## OIDC endpoints must match the discovery scheme

Every endpoint a discovery document names must be an http(s) URL, and once the discovery document
itself has come over https, so must the endpoints it names. Previously only `authorization_endpoint`
was checked; `token_endpoint` and `device_authorization_endpoint` were taken as given.

A provider whose https discovery document points at an http endpoint now fails with
`OIDCAuth: <endpoint> must be https when discovery is https`, at `loadConfig` for the token endpoint
and at `deviceStart` or `buildAuthCodeUrl` for the others. Nothing changes for an http discovery
URL, which is how local development setups run.

## `OIDCAuth.buildAuthCodeUrl` accepts only `codeChallengeMethod: 'S256'`

`codeChallengeMethod` narrows from `'S256' | 'plain'` to `'S256'`. The parameter can be omitted (S256 is already the default), and `generatePKCE()` always produces an S256 challenge, so no caller following the built-in flow needs to change. A TS caller passing `'plain'` fails to compile; a plain-JS caller gets a thrown `OIDCAuth: only the S256 PKCE method is supported`.

The returned URL is built through `URL`: a query already on the authorization endpoint is kept, and the string is normalized (eg a bare host gains a trailing `/`).

---

## `Amount` refuses implicit numeric coercion

`Amount` now defines `Symbol.toPrimitive` the way `AmountWithUnit` already did. String contexts (`String(a)`, template literals) still give the decimal string. Arithmetic, comparison and equality operators, unary `+` and `Number(a)` now throw `AmountError` instead of falling through to `toString()`, where `a + 1` concatenated to `"211"` and `a < b` compared strings. v4 logs a warning and returns the number in these cases; v5 throws.

TypeScript already rejected these operators on `Amount`, so this reaches plain JavaScript callers and `any`-typed boundaries such as a JSON round trip or a reduce over a list.

```ts
// Before (JavaScript)
const total = proofs.reduce((sum, p) => sum + p.amount, 0); // "0" + ... concatenates
if (a < b) { ... } // string comparison

// After
const total = sumProofs(proofs); // or proofs.reduce((sum, p) => sum.add(p.amount), Amount.zero())
if (a.lessThan(b)) { ... } // or a.compareTo(b) < 0
const n = a.toNumber(); // explicit, throws above MAX_SAFE_INTEGER; a.toBigInt() never does
```

---

## `Mint.oidcAuth` removed; use `OIDCAuth.fromMintInfo`

`Mint` no longer constructs the OIDC client, so a bundle that never signs in to a NUT-21 mint no longer carries it. `OIDCAuth.fromMintInfo` takes the mint info and applies the same `clientId` fallback (`opts.clientId`, then the mint's `client_id`, then `cashu-client`). `createAuthWallet` is unchanged.

```ts
// Before
const oidc = await mint.oidcAuth(opts);

// After
const oidc = OIDCAuth.fromMintInfo(await mint.fetchMintInfo(), opts);
```

---

## Lock families are named by encoding, not version

`LockBuilder.validate` takes `'nutroot' | 'p2pk'` (exported as `LockFamily`) instead of `'v3' | 'pre-v3'`: `nutroot` runs the v3 keyset encoder, `p2pk` the NUT-10 one. It also throws the first refusal instead of returning a `CTSError[]`, as `wallet.validateLock` does.

```ts
// Before
builder.validate('v3');
builder.validate('pre-v3');

// After
builder.validate('nutroot');
builder.validate('p2pk');
```

---

## `Mint` methods take an options object instead of a positional `customRequest`

Every `Mint` method that accepted a trailing `customRequest` function now takes `MintCallOptions`, `{ customRequest?, signal?, requestTimeout? }`. `signal` aborts the request and rejects with `CallerAbortError`; `requestTimeout` is a per-attempt timeout in milliseconds. The constructor option is unchanged.

```ts
// Before
await mint.swap(payload, myRequestFn);

// After
await mint.swap(payload, { customRequest: myRequestFn });
await mint.swap(payload, { signal: controller.signal });
```

`Mint.getKeys(keysetId?, opts?)` drops its `mintUrl` argument, so the options come second as everywhere else: build a `Mint` for the other URL instead. Only `undefined` fetches every active keyset; an empty or non-string id throws.

```ts
// Before
await mint.getKeys(undefined, undefined, myRequestFn);

// After
await mint.getKeys(undefined, { customRequest: myRequestFn });
```

---

## Low-level `Mint` BOLT12 and onchain mint quotes need a lock key

`MintQuoteBolt12Request.pubkey` is required, as NUT-25 has it. `Mint.createMintQuoteBolt12` and `createMintQuoteOnchain` throw without one, and a BOLT12 or onchain mint quote response with no `pubkey` is refused. `Wallet` already required the key, so wallet-level calls are unchanged.

---

## `Mint.getInfo()` returns the wire response

`Mint.getInfo()` used to normalize the `/v1/info` response before returning it: `method_name` was derived when the mint sent none, and omitted `min_amount`/`max_amount` were coerced to `null`. It now returns the response exactly as the mint sent it, so those fields can be `null` or absent. `SwapMethod` declares all three optional now, matching the wire; code that read them without a null check no longer compiles.

Normalization is unchanged for everything built on `MintInfo`, which normalizes on construction: `Wallet`, `Mint.fetchMintInfo()`, and `MintInfo.cache` all return the same values as before.

```ts
// Before
const info = await mint.getInfo();
show(info.nuts['4'].methods[0].method_name); // was derived for you

// After
const info = await mint.fetchMintInfo();
show(info.supportedMethods('mint')[0].method_name); // derived here instead
```

Code that already null-checks those fields, or persists the response for `new MintInfo(...)` later, needs no change.

---

## `Mint.getLazyMintInfo()` removed; use `Mint.fetchMintInfo()`

`fetchMintInfo` returns the cached `MintInfo` as `getLazyMintInfo` did, and `forceRefresh: true` refetches over it. `Wallet.loadMint()` now goes through it too, so it reuses info the `Mint` already holds (eg a `Mint` shared between wallets, or one seeded with `setMintInfo`). Call `loadMint(true)` for a fresh fetch, or `loadMint({ forceRefresh: true, signal })` to pass an abort signal with it.

```ts
// Before
const info = await mint.getLazyMintInfo();

// After
const info = await mint.fetchMintInfo();
const fresh = await mint.fetchMintInfo({ forceRefresh: true });
```
