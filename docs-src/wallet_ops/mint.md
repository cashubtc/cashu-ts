# <a href="/">Documents</a> › [Wallet Operations](../wallet_ops/wallet_ops.md) › **Mint**

# Mint

## 1) Default BOLT11 mint (policy outputs)

```ts
const newProofs = await wallet.ops
  .mintBolt11(100, quote) // quote: string | MintQuoteBolt11Response
  .privkey(privkey) // the key the quote is locked to, see 4)
  .run();
```

## 2) Two-step BOLT11 mint with `prepare()`

```ts
const preview = await wallet.ops
  .mintBolt11(100, quote)
  .privkey(privkey)
  .asDeterministic(0)
  .prepare();

// Persist serializeMintPreview(preview) if you want to retry safely later.
const newProofs = await wallet.completeMint(preview);
```

- `prepare()` builds the outputs and signs the quote without calling the mint yet.
- `run()` is equivalent to `const preview = await prepare(); await wallet.completeMint(preview)`.

## 3) Deterministic mint with keyset + callback

```ts
const newProofs = await wallet.ops
  .mintBolt11(250, quote)
  .privkey(privkey)
  .asDeterministic(0, [128, 64]) // counter=0 => auto-reserve; denoms is a partial split, filled to 250
  .keyset('0123456')
  .onCountersReserved((info) => console.log(info))
  .run();
```

## 4) Locked BOLT11 quote signing

Every new quote is locked to a pubkey you supply, and minting signs with its private key. The
wallet never stores the key: keep it safe until the quote is redeemed.

```ts
// Make a lock keypair (seed-derived on a seeded wallet, random otherwise)
const { pubkey, privkey } = await wallet.createQuoteLockKey();
const quote = await wallet.createMintQuoteBolt11(64, pubkey);

// Sign and mint
const newProofs = await wallet.ops
  .mintBolt11(50, quote)
  .privkey(privkey) // sign locked mint quote
  .run();
```

When the key lives elsewhere (a NIP-07 extension, a hardware signer), pass `.sign(fn)` instead:
`fn` receives `{ digest, quoteId, outputs }` (plus `transactionMessage` and `inputContainer` for a
v3 quote) and returns BIP-340 signature hex over `digest`. The wallet checks it against the quote's
pubkey before sending. No legacy NUT-20 fallback signature is produced this way. See
[Browser Signers](../usage/nip07_signers.md#locked-mint-quotes-signquote) for the extension case.

There are three ways to sign for a locked quote, all set in the mint config:

| Route                                 | Use it when                                          | Who signs                                                       |
| ------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| `privkey`                             | the wallet holds the lock key                        | the wallet                                                      |
| `sign`                                | one outside signer holds it (extension, hardware)    | the callback, once the digest exists                            |
| `deferQuoteSignatures: true` (config) | a v3 quote is locked to a script path (experimental) | cosigners, through `ScriptPath.createMintPackage` and its merge |

If both `privkey` and `sign` are given, `privkey` signs each quote it holds the lock key for and `sign` is called for the rest. `deferQuoteSignatures` applies only to quotes neither of them signs.

A seeded wallet that lost the key can re-derive it with
`wallet.recoverQuoteLockKey(quote.pubkey)`. For a quote that will never be paid (eg a fee
estimation), `createQuoteLockKey({ random: true })` forces a random key even on a seeded wallet:
no counter consumed, nothing for the recovery scan to wade through, unrecoverable by design. For
an unlocked quote on a pre-v3 keyset, drop to the generic `createMintQuote()`.

## 5) Two-step BOLT12 mint

```ts
const quote12 = await wallet.createMintQuoteBolt12(pubkeyHex, { amount: 64 });
// pay the BOLT12 offer, then refresh the quote...
const updatedQuote = await wallet.checkMintQuoteBolt12(quote12.quote);
const availableAmount = updatedQuote.amount_paid.subtract(updatedQuote.amount_issued);

const preview = await wallet.ops
  .mintBolt12(availableAmount, updatedQuote)
  .privkey(privkeyHex)
  .asRandom([32, 16, 16])
  .prepare();

const newProofs = await wallet.completeMint(preview);
```

- BOLT12 always requires the full quote object and `.privkey(...)` or `.sign(...)`.
- For custom payment methods (e.g., BACS, SWIFT), use the generic wallet methods directly:
  `wallet.createMintQuote(method, ...)`, `wallet.checkMintQuote(method, ...)`,
  `wallet.mintProofs(method, ...)`, or the two-step `wallet.prepareMint(method, ...)` /
  `wallet.completeMint(...)`. See [Mint Token – Custom Methods](../usage/mint_token.md) for examples.
