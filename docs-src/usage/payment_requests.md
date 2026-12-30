# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Payment Requests**

# Payment Requests (NUT-18 / NUT-26)

A **payment request** lets a payee describe a payment they want to be paid, encode it (as a string or QR), and hand it to a payer. The payer decodes it, builds a matching token, and delivers it over the transport the request specifies.

Two encodings are supported and both decode through the same API:

- `creqA…`: CBOR + base64url ([NUT-18][nut18])
- `CREQB1…`: TLV + Bech32m, QR-friendly (uppercase alphanumeric, so QR encoders use the dense alphanumeric mode) ([NUT-26][nut26])

The shortest path is three calls: `decodePaymentRequest` → `wallet.ops.sendToRequest` on the payer side, and `wallet.assertPaymentRequestSatisfied` on the payee side. Everything else on this page is either request authoring or [manual control](#manual-control) for when you need to unpack the rules yourself.

## Paying a request (payer side)

### 1. Decode it

```typescript
import { decodePaymentRequest, PaymentRequestTransportType } from '@cashu/cashu-ts';

const pr = decodePaymentRequest(scanned); // accepts creqA… or CREQB1…

pr.amount; // requested Amount (undefined = payer chooses the amount)
pr.unit; // e.g. 'sat'
pr.description; // human-readable, show to the user
pr.mints; // mints the payee accepts (string[] | undefined)
pr.getTransport(PaymentRequestTransportType.NOSTR); // the transport of a given type, if present
```

### 2. Pay it

`wallet.ops.sendToRequest` builds a send that enforces the request's payer-side rules in one step: the strict/preferred mint list, the unit rule, NUT-05 melt-method support (resolved from the wallet's `MintInfo`), the applicable per-method fee (`mf`), the request's lock, and net-of-input-fees selection. It throws if this wallet's mint cannot fulfil the request.

```typescript
const { keep, send } = await wallet.ops.sendToRequest(pr, proofs).run();

// Amountless request: pass the chosen amount instead.
const result = await wallet.ops.sendToRequest(pr, proofs, 100).run();
```

It returns the normal send builder, so further options (deterministic outputs, keyset, offline modes) chain as usual. Locked requests pin the negotiated output keyset so a later mint refresh cannot change the lock encoding; an explicit keyset override must use the same family. [Manual control](#manual-control) below unpacks the individual rules.

### 3. Deliver the payload

`encodePayload` packages the proofs into the default NUT-18 payment payload, ready for the wire. It fills `id` and `unit` from the request and rejects a mint outside the request's strict mint list.

```typescript
const { keep, send } = await wallet.ops.sendToRequest(pr, proofs).run();
const body = pr.encodePayload(wallet.mint.mintUrl, send, { memo: 'thanks' });

// HTTP POST transport; for a Nostr transport, send `body` as the DM content.
const post = pr.getTransport(PaymentRequestTransportType.POST);
if (!post) throw new Error('request has no HTTP POST transport');
await fetch(post.target, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body,
});
```

NUT-18 has two payload forms. The token form is the request `id` plus a V4 (`cashuB`) token carrying the mint, unit, memo and proofs. The legacy form lists `mint`, `unit` and `proofs` as JSON, and is the only one payees on older releases can read.

A request says what its payee reads with `kv`, the highest keyset ID version byte the payee accepts proofs from: `2` is a v3 keyset (ids starting `02`). `pr.maxKeysetVersionByte` resolves it: a request without `kv` reads as `2` when it carries a `nutroot` option and `1` otherwise. `sendToRequest` and `encodePayload` refuse proofs from a newer keyset than that; a wallet bound to a newer keyset pays from the mint's cheapest active keyset the payee accepts, where it has one, and `encodePayload` writes the token form at `2` or higher and the legacy form below. `kv` is experimental until its NUT-18 text is final.

Pass `format` to override the form. `'token'` suits a payee you know reads it; it cannot carry proofs from a pre-v1 keyset (a base64 keyset id), so swap those at the mint first. `'legacy'` refuses v3 proofs.

```typescript
const tokenBody = pr.encodePayload(wallet.mint.mintUrl, proofsToSend, { format: 'token' });
```

Build either form with `encodePayload` rather than plain `JSON.stringify`, which writes each `Amount` as a quoted string that other payees may reject.

> [!IMPORTANT]
> The payee validates the incoming proofs themselves (DLEQ, and that any timelock is long enough) before accepting. Building a payload does not settle the payment.

## Requesting payment (payee side)

### Create and encode a request

`PaymentRequest.builder()` handles the fiddly parts for you: transport tag formats, NUT-10 lock serialization, mint URL normalization, and cross-field validation. Setters can be called in any order; `build()` validates (eg `mintsPreferred` without mints throws) and returns the `PaymentRequest`.

```typescript
import { PaymentRequest, LockBuilder } from '@cashu/cashu-ts';

const request = PaymentRequest.builder()
  .id('inv-123')
  .amount(100, 'sat') // unit is required with amount (NUT-18)
  .description('Coffee')
  .addMint('https://my.mint')
  .mintsPreferred() // advisory list
  .addNostrTransport(nprofile) // NIP-17 tags applied for you
  .addHttpPostTransport('https://pay.example.com')
  .addSupportedMethod('bolt11')
  .addSupportedMethod('bolt12', 5) // with a per-method fee
  .lock(new LockBuilder().addMainPubkey(payeePk)) // both lock options, from semantic lock conditions
  .build();

request.toEncodedCreqA(); // 'creqA…'  (CBOR)
request.toEncodedCreqB(); // 'CREQB1…' (TLV + Bech32m, best for QR)
```

A request carries `kv` only when you set it: call `.keysetVersionByte(2)` (or pass `keysetVersionByte` to `new PaymentRequest({...})`) once your app takes v3 proofs and reads the token payload. Without it payers send pre-v3 proofs in the legacy payload. A request with a `nutroot` option already implies `2` and needs no `kv`.

`lock()` takes semantic `CashuLockOptions`, a `LockBuilder`, or wire `P2PKOptions`, and sets the request's whole lock. Semantic input is written as both locking options, so any payer can pay: `nutroot` for v3 keysets and the legacy `nut10` for pre-v3 ones. Each payer follows the option for its keyset.

| Call                           | Writes         | Paid from           |
| ------------------------------ | -------------- | ------------------- |
| `lock(x)`                      | both options   | any keyset          |
| `lock(x, { only: 'nutroot' })` | `nutroot` only | v3 keysets only     |
| `lock(x, { only: 'p2pk' })`    | `nut10` only   | pre-v3 keysets only |

A request with one option is shorter, which matters for a QR code. A wallet released before v3 does not know the `nutroot` option: it treats a `nutroot` only request as unlocked and pays with proofs you will reject.

`lock()` throws when an option it writes cannot express the lock, so these locks need `only`:

- `nutroot` only (`only: 'nutroot'`): leaves, or any `blindKeys`.
- `nut10` only (`only: 'p2pk'`): extra tags, a locktime with no refund keys, or a hashlock with no keys.

`nut10()` and `nutroot()` set one option each by hand, for kinds or shapes `lock()` does not cover.

The `nutroot` option is experimental: NUT-18's nutroot option is not yet final, so how a request carries it may change in a minor release.

Alternatively, the `PaymentRequest` constructor takes an options object whose keys mirror the class properties; set only what you need. `amount` and each method `fee` accept any `AmountLike` (number, bigint, string, or `Amount`).

```typescript
import { PaymentRequest, PaymentRequestTransportType } from '@cashu/cashu-ts';

const request = new PaymentRequest({
  transport: [{ type: PaymentRequestTransportType.POST, target: 'https://pay.example.com' }],
  id: 'inv-123',
  amount: 100,
  unit: 'sat',
  mints: ['https://my.mint'],
  description: 'Coffee',
  mintsPreferred: true, // advisory list
  supportedMethods: [{ method: 'bolt11' }, { method: 'bolt12', fee: 5 }],
});
```

### Receive the payload

Payloads arrive as raw text from the payer's wallet. Read them in two steps. `PaymentRequest.getPayloadMetadata` needs no keysets and returns the id, mint, unit, memo and amounts: enough to match the payload to your request and pick the wallet for its mint and unit. Once that wallet is loaded, its `decodePaymentPayload` returns the proofs with full keyset ids, resolving the short ids a token carries against that wallet's keysets, and rejects a payload for another mint or unit. Both read the token and legacy forms, reject a payload that mixes them, and keep large amounts exact, which `JSON.parse` does not. `payload.token` keeps the payer's token string when there was one:

```typescript
import { PaymentRequest, type PaymentRequestPayload } from '@cashu/cashu-ts';

let payload: PaymentRequestPayload;
try {
  const meta = PaymentRequest.getPayloadMetadata(body); // POST body or Nostr DM content
  if (meta.id !== request.id) return; // not for this request
  // Accept only mints you chose: with a mint list on the request that is
  // `request.includesMint(meta.mint)`; without one, check against your own
  // accepted set. Never dial an unknown mint URL taken from a payload.
  if (!request.includesMint(meta.mint)) return;
  // `wallet` is your wallet for meta.mint and meta.unit, loaded with loadMint().
  payload = wallet.decodePaymentPayload(body);
} catch {
  return; // malformed, or ids this wallet cannot resolve: ignore or 400
}
```

### Validate a payment

The requested amount is what the payee must **net**, so check incoming proofs against the input fees they will cost to swap, plus any per-method fee the payer owed, before treating the payment as settled. A wallet on the payload's mint has everything needed:

```typescript
try {
  wallet.assertPaymentRequestSatisfied(pr, payload.proofs);
} catch (e) {
  // The error says why: underpaid (sum(proofs) - inputFees < amount + mf),
  // this mint cannot settle the request (wrong unit, outside a strict mint
  // list, no melt method the request accepts, or no support for its nut10
  // lock), a proof does not carry the requested lock, or you cannot spend
  // it. Ignore or refund.
}
```

For an amountless request, pass the amount you expected as `{ expectedAmount }`.

A **locked** request needs `{ privkey }`: the private key it locks to. The check then also confirms each proof carries the lock you asked for. For a nutroot request that means an ECDH trial-match against your static key, `K = P_receiver + r0*G` (NUT-28), which is why the key is needed and why no observer can stand in for it. A nutroot request that keys anything to you, the receiver key or a blind-me leaf key, throws without it:

```typescript
wallet.assertPaymentRequestSatisfied(pr, payload.proofs, { privkey: myPrivkey });
```

What the check covers:

- **Amount**: `sum(proofs) - inputFees >= amount + mf`, with input fees from this wallet's keysets and `mf` priced from this mint's NUT-05 melt methods for the wallet unit. Underpaying throws, as does everything below, an amountless request checked without an expected amount, or a proof on a keyset this wallet does not know.
- **Keyset version byte**: no proof may come from a keyset newer than the request's `kv` (`pr.maxKeysetVersionByte`).
- **Mint**: it must be inside a strict mint list, and able to melt the request unit via a method the request accepts.
- **Requested lock**: each proof carries exactly the requested tree for a nutroot request, and exactly the requested condition for a `nut10` one. A `nut10` lock also needs this mint to support its kind (NUT-11, plus NUT-14 for HTLC): without that support the mint treats the proof as bearer, which the payer could still spend.
- **Blind-me leaf keys**: one is checked only when its owner's private key is in `privkey`; without it any substituted key passes, so pass every blind-me key you hold. A key belonging to someone else is theirs to check: only its owner can resolve the blinding.
- **Unlocked requests**: only proofs you can spend count, bearer or locked to a key you pass as `privkey`, so a payer cannot settle with proofs locked to themselves.

What it leaves to you:

- Proof integrity (pairing or DLEQ) is a separate check.
- For a locked request, whether a script-path leaf is satisfiable today: ask `wallet.spendOptions(proofs, { privkey })`.
- Finality. Until you receive (swap) the proofs, the payer may still hold a spend path: a bearer key, or a leaf of their own. `wallet.spendOptions()` reports them, as `keyPathHeldBy` and `noOtherSpenderUntil` ([Spending locked proofs](../wallet_ops/spend_locked.md#inspecting-walletspendoptions)).

## Manual control

Everything in this section is enforced for you by `sendToRequest`; skip it unless you need to apply the NUT-18 rules piecemeal (custom selection, offline flows, or inspecting a request before paying).

### Which mint may I pay from?

A request may carry a mint list that is either **strict** (send only from these mints) or **preferred** (prefer these, but others are allowed). `isMintListStrict` resolves the NUT-18 default-to-strict semantic so you do not have to:

```typescript
// undefined = no list (any mint); true = strict; false = preferred/advisory
const allowed = !pr.isMintListStrict || pr.includesMint(myMint); // URL-normalized membership
```

If `supportedMethods` (`sm`) is set, the sending mint must be able to **melt the request's `unit`** via at least one of those methods (`bolt11`, `bolt12`, `onchain`, etc): the check is against the mint's NUT-05 melt methods for that unit, not its NUT-04 mint methods. Checking that requires the sending mint's capabilities. See [Inspect Mint Capabilities](./mint_capabilities.md).

### How much do I send, including fees?

Each supported method can carry a fee (`mf`) that compensates the payee for melting out via it. The fee applies only when paying from a mint outside the request's mint list (or from any mint if no list is set); a payment from a listed mint carries none. When one applies, the payer owes the **lowest** `mf` among the listed methods their mint supports. `amountToSend` computes the total for you: pass the melt methods your mint supports as the second argument.

`amountToSend` returns an `Amount`, so it flows straight into `wallet.ops.send` (which accepts any `AmountLike`). Convert only at the edge, for display or serialization.

```typescript
// list = [in-list.mint], bolt11 carries no fee, bolt12 carries mf=5
pr.amountToSend('https://in-list.mint', ['bolt12']); // listed mint, no fee  → 100
pr.amountToSend('https://other.mint', ['bolt11', 'bolt12']); // lowest = 0   → 100
pr.amountToSend('https://other.mint', ['bolt12']); // + mf                   → 105

const total = pr.amountToSend(myMint, myMeltMethods);
await wallet.ops.send(total, proofs).run(); // Amount passed straight through
```

`amountToSend` only prices the fee that applies; it does not reject a mint or method that is not allowed (that is the caller's decision, see above). It throws if the request has no amount, or no unit: NUT-18 requires `unit` whenever `amount` or `supportedMethods` is set (`mf` is denominated in the request unit), so encoding or pricing such a request fails, while plain decoding stays lenient for inspection.

For an **amountless** request (the payer chooses the amount), use `feesFor` to price the surcharge alone and add it to the chosen amount:

```typescript
const total = chosenAmount.add(pr.feesFor(myMint, ['bolt12'])); // mf, or 0 if none applies
```

The requested amount is **net of input fees** (NUT-18): the payee must be able to swap or melt the proofs without dipping below it. Select proofs with fees included:

```typescript
await wallet.ops.send(total, proofs).includeFees(true).run(); // payer covers the payee's input fee
```

### Locked requests

A request may require the token be locked to a spending condition (P2PK / HTLC). `toP2PKOptions()` reads that condition as wire `P2PKOptions`; convert with `p2pkToLockOptions()` and the wallet produces proofs locked exactly as the payee asked:

```typescript
const opts = pr.toP2PKOptions(); // undefined = no nut10 option, or a kind this cannot build
if (pr.nut10 && !opts) throw new Error(`unsupported lock kind: ${pr.nut10.kind}`);
const builder = wallet.ops.send(pr.amountToSend(myMint), proofs);
// Lock only when the request asks for it; otherwise send unlocked.
if (opts) builder.asLocked(p2pkToLockOptions(opts));
const { keep, send } = await builder.run();
```

See [Create P2PK](./create_p2pk.md) for the builder.

[nut18]: https://github.com/cashubtc/nuts/blob/main/18.md
[nut26]: https://github.com/cashubtc/nuts/blob/main/26.md
