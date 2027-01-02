# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Bolt12**

#### BOLT12 (Reusable Offers)

BOLT12 enables reusable Lightning offers that can be paid multiple times, unlike BOLT11 invoices which are single-use. Key differences:

- **Reusable**: Same offer can receive multiple payments
- **Amount flexibility**: Offers can be amountless (payer chooses amount)

```typescript
// Create reusable BOLT12 offer
const bolt12Quote = await wallet.createMintQuoteBolt12(pubkeyHex, {
  amount: 1000, // Optional: omit to create an amountless offer
  description: 'My reusable offer', // The mint must signal in their settings that offers with a description are supported
});

// Pay a BOLT12 offer
const meltQuote = await wallet.createMeltQuoteBolt12(offer, { amountMsat: 1000000 });
const { keep, send } = await wallet.send(meltQuote.amount.add(meltQuote.fee_reserve), proofs);
const { change } = await wallet.meltProofsBolt12(meltQuote, send);

// Mint from accumulated BOLT12 payments
const updatedQuote = await wallet.checkMintQuoteBolt12(bolt12Quote.quote);
const availableAmount = updatedQuote.amount_paid.subtract(updatedQuote.amount_issued);
if (availableAmount.greaterThan(0)) {
  const preview = await wallet.prepareMint('bolt12', availableAmount, updatedQuote, {
    privkey: privkeyHex,
  });
  const newProofs = await wallet.completeMint(preview);
}
```

#### Requesting a quote lifetime

An offer normally has no expiry, so the wallet tracks its quote indefinitely. Pass `expirySeconds` to ask the mint for a shorter lifetime; `createMintQuoteBolt11()` and `createMintQuoteOnchain()` take the same option.

```typescript
const shortLived = await wallet.createMintQuoteBolt12(pubkeyHex, { expirySeconds: 3600 });
console.log(shortLived.expiry); // Unix timestamp, set by the mint
```

The request fails locally when the value is above the maximum the mint advertises (`wallet.getMintInfo().maxMintQuoteExpirySeconds('bolt12', 'sat')`), and the mint rejects a lifetime it cannot honor exactly. A mint that predates the option ignores it: a quote that comes back with no expiry is refused, but a bolt11 quote will carry the mint's default lifetime, so read the returned `expiry` before relying on it.
