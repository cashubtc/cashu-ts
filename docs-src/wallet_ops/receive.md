# <a href="/">Documents</a> › [Wallet Operations](../wallet_ops/wallet_ops.md) › **Receive**

# Receive

`wallet.ops.receive(...)` accepts an encoded token string, a decoded `Token`, or raw `Proof[]`.

## 1) Default receive

```ts
const proofs = await wallet.ops.receive(token).run();

// Or use prepare() instead of run() to do a dry run preview first
const preview = await wallet.ops.receive(token).prepare();
const { keep } = await wallet.completeSwap(preview);
```

You can also receive an array of raw proofs directly:

```ts
const oldProofs: Proof[] = [proof1, proof2, proof3];
const freshProofs = await wallet.ops.receive(oldProofs).run();
```

## 2) Deterministic receive with DLEQ requirement

```ts
const proofs = await wallet.ops
  .receive(token)
  .asDeterministic() // counter=0 => auto-reserve
  .requireDleq(true) // reject incoming proofs without DLEQ for the selected keyset
  .keyset('0123456')
  .onCountersReserved((c) => console.log('RX counters', c))
  .run();
```

## 3) P2PK locked receive (multisig)

On a v3 keyset locked proofs arrive as nutroot secrets instead of NUT-11 tags; the same `.privkey(...)` call signs them, and script-path spends are covered in [Spending Locked Proofs](./spend_locked.md).

```ts
const proofs = await wallet.ops
  .receive(token)
  .asLocked({ mainKeys: [pubkey], locktime, refundKeys: [myPubkey] }) // lock options for new proofs
  .privkey(['k1', 'k2', 'k3']) // sign incoming P2PK proofs
  .proofsWeHave(myExistingProofs) // helps denomination selection
  .run();
```

## 4) Receive with factory/custom splits

```ts
const proofsA = await wallet.ops
  .receive(tokenA)
  .asFactory(makeOutputData, [8, 4, 16]) // split must include these denoms
  .run();

const proofsB = await wallet.ops
  .receive(tokenB)
  .asCustom(prebuiltRxOutputs) // amounts must sum to final received amount after fees
  .run();
```

## 5) Crash-safe receive: persist the preview

A one-shot `run()` that dies between the mint's reply and your storage write has spent the inputs without you ever seeing the new proofs. Persisting a signed preview closes that window: `completeSwap` builds its request purely from the preview, so replaying it posts a byte-identical `/v1/swap` body, and a mint that caches the endpoint (NUT-19) returns the original signatures.

```ts
import { deserializeSwapPreview, serializeSwapPreview } from '@cashu/cashu-ts';

const preview = await wallet.ops.receive(token).prepare();

// Sign, then persist before completing. Pass your key if the inputs are locked to you.
const signed = await wallet.signSwapPreview(preview);

// Previews contain Amount, bigint and Uint8Array values, so use the helper rather than
// calling JSON.stringify(signed) directly.
const stored = JSON.stringify(serializeSwapPreview(signed));

const { keep } = await wallet.completeSwap(signed);

// ... after a restart: load the mint again, then replay the same preview ...
const { keep: recovered } = await wallet.completeSwap(deserializeSwapPreview(JSON.parse(stored)));
```

> The serialized preview contains `inputs` in the clear, so it is spendable bearer material.
> Store it with the same protection as the proof database, and delete it once the swap settles.

The replay window has bounds:

- The preview must be signed before you persist it. Every v3 input signs the transaction, as does any P2PK input, and those signatures are random. An unsigned preview signs afresh on replay, so the mint no longer recognises the request and answers `11001`, leaving only a NUT-09 restore of the outputs.
- The mint must advertise `/v1/swap` in its NUT-19 `cached_endpoints`, and the replay must
  happen inside the advertised TTL. See [NUT-19 Cached Responses](../usage/nut19.md).
- Automatic NUT-19 retries only cover failures inside a running process. The persisted
  preview is what covers a process restart.
- A preview and a seed protect different windows: the preview covers a restart inside the
  TTL; deterministic secrets plus NUT-09 restore cover loss after it.

## Spending an HTLC

A hashlock needs the preimage as well as any signatures. Pass it in the receive or send config, or through `.preimage()` on those builders, and it opens every input whose hash it matches, on either keyset family. On a pre-v3 HTLC it goes on the witness before signing, and `attachHTLCPreimage(proofs, preimage)` does the same for proofs you handle yourself. On a v3 proof it spends the hashlock leaf it opens, where the key path or a `scriptPath` plan does not already spend the proof (see [spending locked proofs](spend_locked.md)). With prepare and complete, pass it to `completeSwap` as well: `wallet.completeSwap(preview, privkey, { preimage })`. A `send` with a preimage always swaps, so the receiver gets plain proofs rather than the locked one. A melt refuses a hashlock spend (NUT-05): receive the proof first, then melt the result.

```ts
const proofs = await wallet.receive(token, { privkey, preimage });
```
