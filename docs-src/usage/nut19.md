# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **NUT-19 Cached Responses**

# NUT-19 Cached Responses

Cashu-TS reads NUT-19 support from the mint's `/v1/info` response and automatically retries requests to cached endpoints when the mint advertises them.

## What retries automatically

- Only endpoints listed in `wallet.getMintInfo().isSupported(19).params.cached_endpoints`
- Only retryable failures:
  - network errors
  - timed out requests
  - HTTP `502`, `503` and `504` responses
- Other responses, `429` and `500` included, are returned immediately
- At most 3 retries, about 0.5, 1 and 2 seconds apart, and never past the mint's `ttl`

The mint advertises `ttl` in seconds. Cashu-TS converts it to milliseconds in the public API.

## Inspect the mint policy

```ts
import { Wallet } from '@cashu/cashu-ts';

const wallet = new Wallet('http://localhost:3338');
await wallet.loadMint();

const nut19 = wallet.getMintInfo().isSupported(19);
if (!nut19.supported) {
  console.log('This mint does not advertise NUT-19 cached endpoints');
} else {
  console.log('TTL (ms):', nut19.params?.ttl);
  console.log('Cached endpoints:', nut19.params?.cached_endpoints);
}
```

## Set a per-request timeout for retryable endpoints

```ts
import { Wallet, setGlobalRequestOptions } from '@cashu/cashu-ts';

setGlobalRequestOptions({
  requestTimeout: 5_000,
});

const wallet = new Wallet('http://localhost:3338');
await wallet.loadMint();

// If the mint advertises this endpoint in NUT-19, timed out attempts are retried
// until the NUT-19 TTL window is exhausted.
const states = await wallet.checkProofsStates([
  { id: '00bd033559de27d0', secret: 'my-proof-secret' },
]);

// Reset if you only wanted this policy temporarily.
setGlobalRequestOptions({});
```

## Caller aborts vs timeout retries

Use `requestTimeout` for app-wide timeout policy. Use `AbortController` only when you want to cancel one specific low-level request.

- `requestTimeout` turns a hung request into a retryable network error on NUT-19 cached endpoints; it is per attempt and defaults to 5 minutes (`Infinity` disables it)
- `signal.abort()` is treated as a caller cancel and stops retries immediately; the call rejects with `CallerAbortError`

```ts
import { Wallet, setGlobalRequestOptions } from '@cashu/cashu-ts';

const ac = new AbortController();

setGlobalRequestOptions({
  signal: ac.signal,
});

const wallet = new Wallet('http://localhost:3338');
await wallet.loadMint();

try {
  const pending = wallet.checkProofsStates([{ id: '00bd033559de27d0', secret: 'my-proof-secret' }]);

  cancelButton.onclick = () => {
    ac.abort();
  };

  await pending;
} finally {
  setGlobalRequestOptions({});
}
```

If the controller aborts, the request fails immediately instead of being retried.

## Persist previews for replay-safe mint, melt and swap flows

NUT-19 helps with transport-level retries, but those retries only cover failures inside a
running process. Wallet apps should also persist previews for operations that create blinded
outputs: replaying a persisted preview after a restart posts an identical request body, which
hits the mint's cache and returns the original signatures. The window is bounded by the mint
advertising the endpoint in `cached_endpoints` and by its TTL.

A preview records the NUT-06 `pubkey` of the mint it was prepared at, and `complete*` refuses it
on a wallet for a different mint, so a multi-mint app that picks the wrong wallet on resume gets
an error. Load the wallet (`loadMint` or `loadMintFromCache`) before completing.

### Mint

```ts
import { deserializeMintPreview, serializeMintPreview } from '@cashu/cashu-ts';

const mintQuote = await wallet.checkMintQuoteBolt11(quoteId);

// privkey: the key the quote is locked to
const mintPreview = await wallet.prepareMint(
  'bolt11',
  64,
  mintQuote,
  { privkey },
  {
    type: 'deterministic',
    counter: 0,
  },
);

// Persist the JSON-safe form, then rehydrate it to replay after a restart.
const stored = JSON.stringify(serializeMintPreview(mintPreview));
const proofs = await wallet.completeMint(deserializeMintPreview(JSON.parse(stored)));
```

The serialized form keeps the quote's id, lock key and issued amount, which covers `completeMint`
and a deferred `ScriptPath` signing; keep the quote itself in your own storage. `serializeBatchMintPreview` / `deserializeBatchMintPreview` do the same
for `prepareBatchMint`.

### Melt

`serializeMeltPreview` / `deserializeMeltPreview` persist the whole preview for a replay of
`completeMelt`; the blob carries the input proofs, so protect it like the proof database. A melt
also keeps a server-side handle (the quote), so a lighter option is the quote id plus the
serialized change blanks (the only client-side state you cannot rebuild), reconstructing change
with `wallet.createMeltChangeProofs` once the quote is paid:

```ts
import { OutputData } from '@cashu/cashu-ts';

const meltPreview = await wallet.prepareMelt('bolt11', meltQuote, proofsToSend);

// Persist before completing.
const stored = JSON.stringify({
  quote: meltQuote.quote,
  blanks: meltPreview.outputData.map((o) => OutputData.serialize(o)),
});

const result = await wallet.completeMelt(meltPreview);
```

`completeMelt` signs v3 inputs afresh on every call, and P2PK inputs too when you pass it a key, so replaying a preview with such inputs posts a new request body and misses the mint's cache. No funds are at risk: the mint never spends the inputs twice, and the quote id plus the blanks still recover the change.

See [Melt § 4 (async melt change recovery)](../wallet_ops/melt.md) for the full
recover-after-restart lifecycle.

### Swap

```ts
import { deserializeSwapPreview, serializeSwapPreview } from '@cashu/cashu-ts';

const preview = await wallet.prepareSwapToReceive(token);

// Sign before persisting. Signatures are random, so a preview stored unsigned signs afresh
// on replay and misses the cache; a signed one keeps NUT-19 retries working after a restart.
const receivePreview = await wallet.signSwapPreview(preview);

// Swap previews have a serialize helper: persist the JSON-safe form, then
// rehydrate it with deserializeSwapPreview to replay after a restart. The blob carries
// spendable proofs, so protect it like the proof database.
const stored = JSON.stringify(serializeSwapPreview(receivePreview));
const { keep } = await wallet.completeSwap(deserializeSwapPreview(JSON.parse(stored)));
```

`completeSwap` builds its request purely from the preview, so a replayed signed preview posts a
byte-identical `/v1/swap` body. See [Receive § 5](../wallet_ops/receive.md) and
[Send § 2](../wallet_ops/send.md) for the full serialize-and-rehydrate round trip.

Use the same pattern with `wallet.ops`:

```ts
const mintPreview = await wallet.ops.mintBolt11(64, quoteId).prepare();
const meltPreview = await wallet.ops.meltBolt11(meltQuote, proofsToSend).prepare();
const receivePreview = await wallet.ops.receive(token).prepare();
const { preview: sendPreview, unselected } = await wallet.ops.send(21, myProofs).prepare();
returnToStore(unselected); // the swap does not touch these
```
