# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Melt Token**

# Melt tokens

## 1) One-step BOLT11 melt

```ts
import { Wallet } from '@cashu/cashu-ts';

const mintUrl = 'http://localhost:3338';
const wallet = new Wallet(mintUrl);
await wallet.loadMint(); // wallet is now ready to use

const invoice = 'lnbc......'; // Lightning invoice to pay
const meltQuote = await wallet.createMeltQuoteBolt11(invoice);
const amountToSend = meltQuote.amount.add(meltQuote.fee_reserve);

// Wallet.send performs coin selection and swaps the proofs with the mint
// if no appropriate amount can be selected offline. When selecting coins for a
// melt, we must include the mint and/or lightning fees to ensure there are
// sufficient funds to cover the invoice.
const { keep: proofsToKeep, send: proofsToSend } = await wallet.send(amountToSend, proofs, {
  includeFees: true,
});
const meltResponse = await wallet.meltProofsBolt11(meltQuote, proofsToSend);
// store proofsToKeep and meltResponse.change in your app ..
```

Show `amount + fee_reserve` as the cost. A mint may return no change even when routing cost less than the reserve, so treat `change` as a refund to reconcile afterwards, not a figure to promise.

If a mint retires a unit but still accepts withdrawals, pass proofs you already hold directly to `meltProofsBolt11`. The `wallet.send()` step above may need a swap, which requires an active keyset.

The proofs must cover the invoice and fees. If the fee reserve and input fees are zero, proofs totaling exactly the invoice amount need no change outputs. For larger inputs, passing `{ nut08Change: false }` lets you withdraw without an active keyset, **forfeiting all change**, including any unused fee reserve.

## 2) Two-step melt with `prepareMelt()` / `completeMelt()`

The two-step flow lets you persist the preview before paying. This is the recommended pattern when
you want replay-safe recovery alongside NUT-19 transport retries.

```ts
import { Wallet } from '@cashu/cashu-ts';

const wallet = new Wallet('http://localhost:3338');
await wallet.loadMint();

const meltQuote = await wallet.createMeltQuoteBolt11(invoice);
const amountToSend = meltQuote.amount.add(meltQuote.fee_reserve);
const { send: proofsToSend } = await wallet.send(amountToSend, proofs, {
  includeFees: true,
});

const meltPreview = await wallet.prepareMelt('bolt11', meltQuote, proofsToSend);

// Persist serializeMeltPreview(meltPreview) to replay safely later; see the NUT-19 page.
const meltResponse = await wallet.completeMelt(meltPreview);
```

A Lightning payment can take far longer to route than a mint call should take to answer. If you set a short global `requestTimeout`, give the melt its own so the client does not abort while the mint is still paying, which leaves the outcome unknown until you check the quote:

```ts
const meltPreview = await wallet.prepareMelt('bolt11', meltQuote, proofsToSend);
const meltResponse = await wallet.completeMelt(meltPreview, {
  requestTimeout: 180_000,
});
```

## 3) Async melt with later change recovery (NUT-06 `prefer_async`)

For mints that support NUT-06 asynchronous melts, the melt response can return before the
Lightning payment completes, meaning the response will not yet carry NUT-08 change signatures.

To reclaim that change later, persist the prepared output data while the melt is pending, then
hydrate change proofs from the eventual paid quote response.

```ts
import { OutputData, type SerializedOutputData } from '@cashu/cashu-ts';

// 1. Prepare the melt and persist the change-output data alongside the pending quote.
const preview = await wallet.prepareMelt('bolt11', meltQuote, myProofs);
const stored = JSON.stringify(preview.outputData.map((o) => OutputData.serialize(o)));
await wallet.completeMelt(preview, { preferAsync: true });

// 2. ... time passes ... use checkMeltQuote*() or wallet.on.onceMeltPaid() to learn the
// quote is paid. The paid response carries the change signatures.

// 3. Restore the output data and reconstruct spendable change proofs.
const restored = (JSON.parse(stored) as SerializedOutputData[]).map((s) =>
  OutputData.deserialize(s),
);
// Pass the signatures as the mint returned them: they pair with the outputs by position.
const sigs = paidQuote.change ?? [];
// A value-bearing signature may sit on a keyset rotated in meanwhile. Amount.from also covers a
// paid quote that arrived over WebSocket or was rehydrated from JSON.
const valued = sigs.filter((s) => !Amount.from(s.amount).isZero());
await wallet.ensureOperableKeysets(valued.map((s) => s.id));
const change = wallet.createMeltChangeProofs(restored, sigs);
```

- `OutputData.serialize` / `OutputData.deserialize` are the JSON-safe round-trip primitives
  (decimal-encoded bigints, hex-encoded bytes; preserves `ephemeralE` for P2BK).
- `wallet.createMeltChangeProofs` runs the same validation as the synchronous path and is also
  callable directly if you've persisted output data outside the helpers above (crash recovery,
  process hand-off, etc.).
- For the same pattern using the WalletOps builder (`.prepare()`), see
  [Wallet Operations – Melt § 4](../wallet_ops/melt.md).

## 4) Generic melt for custom payment methods

The generic `createMeltQuote()` / `meltProofs()` methods support arbitrary payment methods without
requiring first-class library support.

The mint must advertise the method at `/v1/melt/quote/{method}`.

The NUT-05 base fields (`quote`, `request`, `amount`, `unit`, `method`, `state`, `expiry`, optional
`fee_reserve`) are normalized and validated automatically for every method — `state` always uses
the standard `UNPAID`/`PENDING`/`PAID` values. The optional `normalize` callback is only needed for
method-specific fields. Without a type parameter, the generic methods return
`MeltQuoteGenericResponse`, which exposes method-specific fields as `unknown`.

```ts
import { Wallet, Amount, type MeltQuoteBaseResponse, type AmountLike } from '@cashu/cashu-ts';

// Define your custom quote response type
type BacsMeltQuoteResponse = MeltQuoteBaseResponse & {
  fee_estimate: Amount;
  reference: string;
};

const wallet = new Wallet('http://localhost:3338');
await wallet.loadMint();

// Create a melt quote using the generic method
const meltQuote = await wallet.createMeltQuote<BacsMeltQuoteResponse>(
  'bacs',
  {
    request: 'GB29NWBK60161331926819', // IBAN
    amount: 5000n,
  },
  {
    normalize: (raw) => ({
      ...(raw as BacsMeltQuoteResponse),
      fee_estimate: Amount.from(raw.fee_estimate as AmountLike),
    }),
  },
);

// Coin select and melt
const totalNeeded = meltQuote.amount.add(meltQuote.fee_estimate);
const { send: proofsToSend } = await wallet.send(totalNeeded, proofs, { includeFees: true });
const meltResponse = await wallet.meltProofs('bacs', meltQuote, proofsToSend);
```
