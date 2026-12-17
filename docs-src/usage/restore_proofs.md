# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Restore Proofs**

# Restore proofs from a seed

Wallets that create outputs deterministically (see [Deterministic Counters](../deterministic_counters.md)) can rebuild their proofs from nothing but the seed: the wallet re-derives the blinded messages for each counter ([NUT-13](https://github.com/cashubtc/nuts/blob/main/13.md)) and asks the mint to replay its signatures for them ([NUT-09](https://github.com/cashubtc/nuts/blob/main/09.md)). Only deterministic outputs are recoverable; proofs created with random secrets are not.

## Quick start: restore everything

`restoreAll` scans every keyset in the wallet's unit (inactive keysets included) and merges the results. Afterwards, bump each keyset's counter past the restored range so new outputs cannot collide with already-signed ones.

```typescript
const wallet = new Wallet(mintUrl, { bip39seed: seed });
await wallet.loadMint();

const { proofs, lastCounters } = await wallet.restoreAll();

// proofs are unspent (spent ones are filtered out by default) - store them
for (const [keysetId, last] of Object.entries(lastCounters)) {
  await wallet.counters.advanceToAtLeast(keysetId, last + 1);
  // advancing fires no countersReserved event, so save the new cursor yourself
  await saveNextToDb(keysetId, await wallet.counters.peekNext(keysetId));
}
```

`lastCounters` maps each keyset id to the highest counter that returned a signature. Keysets with no signatures are absent. Counter advancement uses all found signatures, including any whose proofs were filtered out as spent, so it is always safe to resume from `last + 1`.

Restore recovers keyset counters only. Quote lock keys (NUT-13 type `0x04`) live on a per-mint cursor the mint has no record of, so a seed-only restore cannot rebuild it; `recoverQuoteLockKey` scans for a known quote pubkey instead. Pass `{ mintPubkey }` for a quote created under an identity key the mint has since changed, or `{ derivation: 'bip32' }` for one another wallet locked on the NUT-20 BIP-32 path. The scan covers 1024 counters by default; `{ minCounter, maxCounter }` set the range for a wallet with more quotes behind it.

## Single keyset and options

`batchRestore` scans one keyset. Both it and `restoreAll` accept the same scan options (`restoreAll` forwards them to every keyset):

```typescript
const { proofs, lastCounterWithSignature } = await wallet.batchRestore({
  keysetId: '00bd033559de27d0', // defaults to the wallet's keyset
  gapLimit: 300, // consecutive empty counters that end the scan
  batchSize: 200, // counters per request after the gap-width probe (default depends on the keyset kind)
  onProgress: ({ counter, proofs }) => render(counter, proofs), // after each wave of requests
  counter: 0, // starting counter
});
```

Semantics worth knowing:

- **`gapLimit` is a floor, not an exact ceiling.** The scan opens with one probe as wide as the gap limit, so an unused keyset costs a single pair of requests. Once usage shows it continues in `batchSize` steps through a small request pool, doubling the batches per wave up to the pool, so a few batches are already in flight when the gap closes. Their results are still processed: proofs sitting shortly past the gap limit are recovered rather than dropped, and the scan may probe up to a wave of extra batches past the gap.
- **Spent proofs are dropped and pending ones kept** (a pending melt can fail and return them to spendable). Each batch is state checked first and only the counters that are not spent are restored, so signatures are fetched and unblinded for live proofs alone, and the work scales with the live set rather than the wallet's whole history. `lastCounterWithSignature` still covers every issued counter found, spent included. For the raw output, e.g. for auditing, loop over `restore()` below.
- **`batchSize` defaults by keyset kind: 500 for HMAC (`01`), 200 for BIP32 (`00`), 300 for BLS (`02`), with two batches in flight.** The client's per-counter work (a derivation, a `Y` and a blinded message) yields, so the limit is the mint's work and the overshoot past the last used counter: measured on long spent histories, larger batches or more in flight added overshoot faster than they saved round trips. A mint advertising a smaller `max_array_length` (NUT-06) caps the default; a larger one is not followed. Setting it yourself is still allowed, up to the mint's cap: `batchRestore` throws for a value above it.
- **`batchSize` also trades round trips against how far the scan overshoots.** The scan probes past the last used counter until the gap rule is satisfied, and it does so in whole batches, so a smaller `batchSize` reveals fewer never-issued counters at the cost of more requests. Drop it below the default if you are optimising what the mint sees. [`examples/restore_example.ts`](https://github.com/cashubtc/cashu-ts/blob/main/examples/restore_example.ts) measures both.
- **The scan yields between chunks of local work.** Deriving, hashing and blinding a BLS batch is about a tenth of a second of CPU, so the scan hands the thread back every few frames, unblinding included; a UI stays responsive and `signal` is honoured there as well as between requests. `onProgress` fires after each wave with the next counter to scan and the proofs found so far.
- **`maxCounter` bounds the scan** (inclusive); nothing above it is probed. Combine with `gapLimit: Infinity` to fetch a known counter range wall to wall. `gapLimit: Infinity` without a `maxCounter` is rejected, as nothing would end the scan:

```typescript
// You know the last used counter (e.g. from a backup) - skip the gap search entirely
const { proofs } = await wallet.batchRestore({ maxCounter: lastKnown, gapLimit: Infinity });
```

## Low-level: one exact range

`restore(start, count)` performs a single NUT-09 request with no gap logic and no spent filtering. Use it to build custom scan strategies:

```typescript
const { proofs, lastCounterWithSignature } = await wallet.restore(0, 100, { keysetId });
```

## A swap whose response was lost

The seeded scan can only rebuild deterministic outputs. A swap's preview holds every output it asked for, random or locked, so if the response was lost and a replay misses the mint's cache (NUT-19), `restoreSwapPreview` asks the mint for those exact outputs and returns them as `{ keep, send }`, like `completeSwap`. It needs no seed, and locked send outputs come back still locked to the recipient. Empty results only mean the mint has no signature on record yet: the swap may still be in flight, so check `groupProofsByState(preview.inputs)` before you discard the preview.

```ts
const { preview } = await wallet.prepareSwapToSend(21, myProofs);
// ... the response was lost, and a replay was refused ...
const { keep, send } = await wallet.restoreSwapPreview(preview);
```

## Notes

- The low-level `restore()` replays **issued signatures** with no state check, so its result includes proofs you have long since spent; `batchRestore` and `restoreAll` drop those for you. Filter a raw `restore()` result before crediting a balance: `wallet.groupProofsByState(proofs)` returns `{ unspent, pending, spent }` in one call and is the same check to run when cleaning a store. `wallet.verifyMintSignatures(proofs, { onProgress })` re-checks the mint signatures the same way, in chunks that yield, so a large store can be audited from a UI thread.
- Restoring reveals derived values for every scanned counter to the mint. The gap limit exists to bound that reveal; raise it only when you expect large counter gaps.
- The scan also covers counters past the last one used, and the wallet's next outputs take those counters. Until the cursor passes the end of the scan, new outputs have less privacy toward the mint than usual. A smaller `gapLimit` or `batchSize` shortens that stretch.
- A mint can only answer for what it has a record of. It stores `B_` when it signs an output and `Y` when a proof is spent, and it cannot connect the two, so a `Y` it has never seen is reported `UNSPENT` whether the proof is live or the counter was never used. That is why the scan cannot rely on the state check alone: it confirms with a restore, which is the only thing that proves a counter was issued.
- A live demo of the whole flow, with a report of what each scan costs, is in [`examples/restore_example.ts`](https://github.com/cashubtc/cashu-ts/blob/main/examples/restore_example.ts) in the repository (not shipped in the package).
- Upgrading from v4: `batchRestore` took positional arguments and returned spent proofs. See the [v5 migration guide](https://github.com/cashubtc/cashu-ts/blob/main/migration-5.0.0.md) for the config-object signature.
