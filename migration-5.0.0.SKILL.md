---
name: cashu-ts-migrate-v4-to-v5
description: Use this skill to "upgrade cashu-ts from v4 to v5" in a JS/TS codebase. The compiler finds the renamed APIs; this skill covers the changes it cannot see, two of which can lose funds.
version: 1.0.0
---

# Migrate cashu-ts v4 to v5

Most v5 breaking changes are renames and signature changes that `tsc` reports at each call site. Fix those from `migration-5.0.0.md`. This skill is for the rest: changes that compile cleanly and fail at runtime, or silently. Work through every step in order. Record "no matches" and continue when a step finds nothing.

---

## Step 0: Confirm scope

```bash
grep -r "@cashu/cashu-ts" package.json
grep -rln "@cashu/cashu-ts" src/
```

---

## Step 1: Upgrade and compile

Bump `@cashu/cashu-ts` to v5, install, then run `npx tsc --noEmit`. For each error, search `migration-5.0.0.md` for the symbol the error names: every renamed or reshaped API has its own section with a before/after. Fix them all before Step 2, so the remaining steps run on code that compiles.

---

## Step 2: Keep `spend_info` when storing proofs (funds)

Proofs on v3 keysets carry `spend_info`: the key material and condition tree that spend them. The wallet strips it from mint payloads, so nothing on the wire shows it exists. Storage that keeps a fixed list of proof fields drops it, and the proof can no longer be spent.

Search for anywhere proofs are written to storage or rebuilt from it:

```bash
grep -rnE "secret:|\bC:" src/ --include="*.ts"            # proof objects built field by field
grep -rnE "JSON\.(stringify|parse)\(.*proof" src/ -i      # hand-rolled (de)serialization
grep -rnE "(proofs?|Proof)\b.*(schema|table|column|model)" src/ -i
```

Fix: persist each proof whole. `serializeProofs(proofs)` and `deserializeProofs(rows)` keep every field, `spend_info` included. A database schema with fixed columns needs a JSON column for the proof, or a `spend_info` column. `OutputData` stored before minting keeps its `spendInfo` through `OutputData.serialize`.

---

## Step 3: Store the quote lock key (funds)

Every new mint quote is locked, and the wallet stores no lock keys. Losing the `privkey` loses the quote.

```bash
grep -rnE "createMintQuote(Bolt11|Bolt12|Onchain)|createLockedMintQuote|createQuoteLockKey" src/
```

Fix: at each quote creation, `const { pubkey, privkey } = await wallet.createQuoteLockKey()`, pass `pubkey` to the quote creator, and persist `privkey` with the quote wherever the quote is persisted. Mint with `{ privkey }`. Keep the key out of logs. For a quote that will never be paid (eg a fee estimate), use `createQuoteLockKey({ random: true })`. A seeded wallet can recover a lost key with `recoverQuoteLockKey(quote.pubkey)`, but that is disaster recovery, not storage.

---

## Step 4: Do not read locks from the secret string

A v3 secret is a bare public key: its conditions are hidden inside it. Code that detects a lock by inspecting the secret treats every v3 proof as unlocked.

```bash
grep -rnE "secret\.(includes|startsWith|indexOf)|JSON\.parse\([^)]*secret|getSecretKind|parseSecret" src/
```

Fix: branch on the keyset first. `isBlsProof(proof)` is true for a v3 proof. For v3, use `wallet.spendOptions(proofs, { privkey })` to see who can spend it and how, or `classifyNutrootSpendInfo(proof)` for the key path shape. Keep the existing NUT-10 parsing for pre-v3 proofs only.

---

## Step 5: Behaviour that changed without a type change

These compile unchanged. Read each section in `migration-5.0.0.md` and check the code that depends on it:

- `sendOffline` throws when no offline selection matches (it returned an empty `send`). Wrap direct calls; `send()` already falls back to a swap.
- `proofStatesStream` throws on a socket or RPC error instead of ending the loop quietly.
- Keyset rejections throw `StaleKeysetError`, and NUT-08 change failures throw `MeltChangeError` (which carries what is needed to rebuild the change).
- `CallerAbortError` no longer extends `NetworkError`: an `instanceof NetworkError` check stops catching aborts. Handle `CallerAbortError` separately where an abort must not count as a network failure, or use `classifyMintError`.
- New quote checks at creation, melt inputs checked against the snapshot, and a melt refuses a hashlock spend (swap the proof first).
- `PaymentRequest.encodePayload` writes the NUT-18 token form when the request's keyset version byte (`kv`, `pr.maxKeysetVersionByte`) is `2` or higher and the legacy form below, and refuses proofs from a newer keyset than that. `{ format: 'token' }` sends pre-v3 proofs as a token to a payee that reads it.

---

## Step 6: Type-check and test

```bash
npx tsc --noEmit
npm test
```

Then run one round trip against a mint with a v3 keyset: mint, lock a send to a key you hold, store the proofs, reload them from storage, and spend them. A proof that reloads but will not spend has lost its `spend_info` (Step 2).

---

## Reference

- **`migration-5.0.0.md`**: every change, with before/after examples
- **`docs-src/wallet_ops/spend_locked.md`**: `spend_info`, spend options and script paths
