# <a href="/">Documents</a> › [Wallet Operations](../wallet_ops/wallet_ops.md) › **Signing Packages**

# Signing packages (`ScriptPath`)

> **Experimental.** Follows the draft signing package NUT and may change.

A script path spend can need signatures from keys the wallet does not hold, eg a 2-of-2 leaf shared with another person or device. `ScriptPath` takes those signatures out of band: create a package from a prepared transaction, pass it to each signer, merge the signatures back, then complete.

Nothing is in flight while signers sign, so the round can take as long as it needs and survive a restart. For a signer that answers in seconds (a service, an extension), the `cosign` hook on a script path plan is simpler: see [Spending Locked Proofs](./spend_locked.md).

## Swap

```ts
// Prepare the transaction and name the leaf each locked input spends through.
const preview = await wallet.prepareSwapToReceive([proof]);
const plans = [{ secret: proof.secret, leafIndex: 0 }];
const pkg = ScriptPath.createSwapPackage(preview, plans);

// Send the string to each signer. It carries no secret keys and no preimage.
const wire = ScriptPath.serializePackage(pkg); // "nutspA..."

// Each signer, on their own device: review the transaction, then sign with any key the leaves
// name, blinded or not.
const sign = (wire: string, key: string) => {
  const received = ScriptPath.deserializePackage(wire);
  const summary = ScriptPath.describePackage(received); // show the signer before signing
  return ScriptPath.signPackage(received, key);
};
const copies = [sign(wire, privkey), sign(wire, refundPrivkey)];

// Back in the wallet: combine the signed copies, merge, then complete.
const merged = ScriptPath.mergeSwapPackage(ScriptPath.combinePackages(...copies), preview, plans);
const { keep } = await wallet.completeSwap(merged);
```

Signers can sign in parallel, each on their own copy, and `combinePackages` gathers the signatures. Or pass one package from signer to signer: `signPackage` adds to the signatures already there.

`describePackage` lists the inputs (proofs, or mint quotes with what they have issued) and outputs (new proofs, or a melt quote with its amount and `feeIndex`), read from the transcript the signatures cover. Outputs are blinded, so a signer sees amounts and keysets, not who is paid.

## Melt

The same round, with `createMeltPackage` and `mergeMeltPackage`:

```ts
const preview = await wallet.prepareMelt('bolt11', meltQuote, [proof]);
const plans = [{ secret: proof.secret, leafIndex: 0 }];
const pkg = ScriptPath.createMeltPackage(preview, plans);
// ...signers sign...
const merged = ScriptPath.mergeMeltPackage(pkg, preview, plans);
await wallet.completeMelt(merged);
```

For an onchain melt, pass `feeIndex` to `prepareMelt`: the preview carries it into the package.

## Mint

A mint quote locked to a script path is signed the same way. Prepare with `deferQuoteSignatures: true`, so the missing quote signature does not throw, and plan each quote with the spend info its lock key was built with:

```ts
// The quote's lock key: an internal key (eg an aggregate of the signers' keys) plus a tree.
const lock = buildNutrootSecret(pubkey, [{ type: 'threshold', n: 2, keys: [myPubkey, payeePk] }]);
const lockedQuote = await wallet.createMintQuoteBolt11(64, lock.secret);
// ...pay the invoice...
const preview = await wallet.prepareMint('bolt11', 64, lockedQuote, { deferQuoteSignatures: true });
const plans = [{ quote: lockedQuote.quote, spendInfo: lock.spendInfo, leafIndex: 0 }];
const pkg = ScriptPath.createMintPackage(preview, plans);
// ...signers sign...
const merged = ScriptPath.mergeMintPackage(pkg, preview, plans);
const minted = await wallet.completeMint(merged);
```

`prepareBatchMint` works the same: `signatures` holds `null` for each quote it has no key for, and is absent when it signed none.

Signing can outlive the process. Store `serializeMintPreview(preview)` (or `serializeBatchMintPreview`) with the plans: the revived preview keeps each quote's lock key and issued amount, so `createMintPackage` and `mergeMintPackage` take it as they take the original.

## Rules

- **The preview must not change.** Signatures cover the whole transaction, outputs and their order included. A merge into any other preview throws, and so does a package whose transcript was edited.
- **The wallet keeps the preimage.** A hashlock leaf's preimage stays in the plan, never in the package, and is added at merge. Pass merge the same plans you created the package with.
- **A merge needs every threshold met.** It throws if a spend is short of its leaf's signatures.
- **Signers get a checked package.** `deserializePackage` verifies each spend's leaf commits to its input, and `describePackage` shows what the transaction does.
