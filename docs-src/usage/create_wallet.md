# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Create Wallet**

# Create a wallet

There are a number of ways to instantiate a wallet, depending on your needs.

Wallet classes are mostly stateless, so you can instantiate and throw them away as needed. Your app must therefore manage state, such as fetching and storing proofs in a database.

NB: You must always call `loadMint()` or `loadMintFromCache` after instantiating a wallet.

```typescript
import { Wallet } from '@cashu/cashu-ts';

// Simplest: With a mint URL
const mintUrl = 'http://localhost:3338';
const wallet1 = new Wallet(mintUrl); // unit is 'sat'
await wallet1.loadMint(); // wallet is now ready to use

// Persist these in your app
const keychainCache = wallet1.keyChain.cache; // KeyChainCache
const mintInfoCache = wallet1.getMintInfo().cache; // GetInfoResponse

// Advanced: With cached mint data (avoids network calls on startup)
const wallet2 = new Wallet(keychainCache.mintUrl); // unit defaults to 'sat'
wallet2.loadMintFromCache(mintInfoCache, keychainCache);
// wallet2 is now ready to use
```

After `loadMint()`, use `wallet.getMintInfo()` to inspect what the mint supports — see [Inspect Mint Capabilities](./mint_capabilities.md).

> ⚠️ **Server-side usage:** If you construct a `Wallet` (or `Mint`) using a URL from untrusted input (e.g. a received token), validate the mint URL against your own trusted-mint allowlist **before** passing it in. The library validates URL structure but cannot know which mints your application trusts.

## Seed

Everything recoverable in cashu-ts (deterministic secrets, NUT-09 restore, derived P2PK keys, quote locks) hangs off `bip39seed`: the 64-byte BIP-39 seed, not the entropy behind the mnemonic. The constructor rejects any other length. `mnemonicToSeedSync` derives it from the phrase (and optional passphrase) with the library's existing primitives; it normalizes and checks the word count but does **NOT** validate the checksum or wordlist, so validate a user-entered phrase first, with `@scure/bip39` or similar, which is also where mnemonic generation lives.

```typescript
import { Wallet, mnemonicToSeedSync } from '@cashu/cashu-ts';

const wallet = new Wallet(mintUrl, { unit: 'sat', bip39seed: mnemonicToSeedSync(mnemonic) });
await wallet.loadMint();
```

A wallet constructed without a seed uses random secrets. Its proofs live only in your proof store and cannot be recovered from the mint.

## Custom mint transport

Pass `requestFetch` when one wallet or mint needs a runtime-specific transport, for example OHTTP, Tor, a native mobile HTTP client, or an application proxy. This keeps the default cashu-ts request behavior for JSON parsing, timeouts, errors, and NUT-19 retries while replacing only the network primitive.

```typescript
import { Wallet, type RequestFetch } from '@cashu/cashu-ts';

const ohttpFetch: RequestFetch = async (input, init) => {
  return fetchThroughOhttp(input, init); // your OHTTP relay client
};

const wallet = new Wallet('http://localhost:3338', {
  unit: 'sat',
  requestFetch: ohttpFetch,
});
await wallet.loadMint();
```

Use `setGlobalRequestOptions({ fetch })` when your whole app uses the same mint transport policy.

Precedence depends on the option. Global values for fetch's own `RequestInit` (`cache`, `credentials`, `redirect` etc) are a process-wide transport policy and override the per-request value. Global values for library options (`requestTimeout`, `fetch`, `maxResponseBytes`, `idempotent`, NUT-19 policy) are defaults that a per-request value overrides. Global and per-request `headers` merge, with the per-request value winning per key. The exception is `redirect`, which is always `error` on a request carrying a NUT-21/22 auth header.

Use `customRequest` when you need to replace the entire request pipeline instead of only the fetch-compatible transport.

NUT-17 subscriptions have the same hook for the socket: `injectWebSocketImpl(ws)` replaces the `WebSocket` class the library captured when it loaded, for a proxy, a polyfill or a runtime without a global `WebSocket`. Call it before the first subscription.

`requestFetch` only applies to Cashu mint HTTP requests. OIDC discovery and token requests use `oidc.fetch` because they target the identity provider and use OAuth/OIDC request and error semantics.

```typescript
import { createAuthWallet } from '@cashu/cashu-ts';

const { wallet, oidc } = await createAuthWallet('http://localhost:3338', {
  requestFetch: ohttpFetch,
  oidc: {
    fetch: ohttpFetch,
  },
});
```

### Keeping under a mint's request limit

Some mints run behind servers with strict request limits. cashu-ts surfaces a 429 as `RateLimitError`, but a server may block an address without sending one first. Set a `limiter` to count requests before they go: cashu-ts awaits it before every mint HTTP attempt (retries included), and calls the `release` it returns once the attempt has its answer, passing that answer's `ResponseMeta` (`undefined` when there was none). Waiting at the limiter does not count against `requestTimeout`, but it does count against a NUT-19 `ttl`. An error it throws reaches the caller unchanged and is never retried. NUT-17 socket opens are not limited: a wallet opens about one per mint, and a `customRequest` replaces the pipeline, limiter included.

```typescript
import { createRequestLimiter, setGlobalRequestOptions } from '@cashu/cashu-ts';

// At most 24 requests per host in any minute; a request with no room waits for one.
// This replaces earlier global options, so pass them all in one call.
setGlobalRequestOptions({ limiter: createRequestLimiter({ max: 24, perMs: 60_000 }) });
```

To limit one mint alone, pass `limiter` to its `Mint`, `Wallet` or `createAuthWallet` instead. It is used in place of any global limiter for that instance's requests.

```typescript
import { Wallet, createRequestLimiter } from '@cashu/cashu-ts';

const wallet = new Wallet('http://localhost:3338', {
  unit: 'sat',
  limiter: createRequestLimiter({ max: 10, perMs: 60_000 }),
});
```

`createRequestLimiter` counts each request from before it is sent until `perMs` after its answer, a margin past when the server saw it, and honours `signal`. Its counts live in memory, one entry per host: per process, reset on restart. A request counts until cashu-ts releases it, which it always does once the attempt ends. After a 429 it refuses that host's requests with `RateLimitError` until `Retry-After` passes, or for `perMs` without one, rather than holding them. For anything more, such as counts shared across tabs or kept across restarts, write your own `RequestLimiter`: it receives `{ host, endpoint, method, signal }` and may return a `release`, which gets the answer's `ResponseMeta`. A limiter that refuses by throwing rather than waiting can hide that a retried request was already sent once, and nothing times out a limiter, so honour `signal`.

### Transport policy

cashu-ts does not enforce a transport policy. It accepts `http:` mint and identity-provider URLs, follows redirects on bodiless GETs, and does not know which networks are private, because Tor, LAN and local-development mints are legitimate. A server-side consumer that needs such a policy applies it in the fetch it passes in, once, and hands the same fetch to every entry point.

```typescript
import { createAuthWallet, setGlobalRequestOptions, type RequestFetch } from '@cashu/cashu-ts';

const policyFetch: RequestFetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== 'https:') throw new Error(`refusing ${url.protocol} transport`);
  if (isPrivateHost(url.hostname)) throw new Error(`refusing private target ${url.hostname}`);
  return fetch(input, { ...init, redirect: 'error' });
};

setGlobalRequestOptions({ fetch: policyFetch });
const { wallet } = await createAuthWallet(mintUrl, { oidc: { fetch: policyFetch } });
```

`isPrivateHost` is yours to define. A hostname check cannot see what DNS resolves to, so a strict egress policy belongs at the socket layer (for example undici's `connect` hook), where the resolved address is known. Retries after a 5xx on NUT-19 cached endpoints are deliberate, see [NUT-19 Cached Responses](./nut19.md): they replay an idempotent request, never a fresh one.

**Transport defaults.** Every request attempt times out after 5 minutes, the bound Node's own fetch applies, unless `requestTimeout` says otherwise (per call or through `setGlobalRequestOptions`; `Infinity` disables it), so a mint that stops answering surfaces as a `NetworkError` rather than a hang. And outside browsers the library sends `User-Agent: Mozilla/5.0`, replacing the runtime's own string (undici, NSURLSession, OkHttp) that would otherwise fingerprint the process; `requestHeaders` overrides it.

## Auth state and application sessions

`createAuthWallet` connects one `AuthManager` and `OIDCAuth` to a mint and wallet. The manager owns the CAT record and BAT pool; your app owns account selection, login flow lifetime, and persistence. Keep separate managers and persisted BAT pools for separate application accounts.

Use the attached OIDC client for sign-in or call `oidc.refresh(savedRefreshToken)` to restore a session. Its listener installs the complete token state. `auth.setCAT(cat)` is manual replacement: it clears the previous refresh token and expiry. A provider refresh keeps the token used for that request if the response omits a replacement; a new sign-in does not inherit it. Attaching a different OIDC instance clears the CAT and refresh state; initial attachment and reattaching the same instance preserve them. An `ensureCAT()` call still waiting on a refresh when a sign-in, `setCAT` or `attachOIDC` changes the session resolves `undefined`, not the new session's token.

When ending an application session, cancel any device flow with its `cancel()` helper and clear the CAT with `auth.setCAT(undefined)`. Existing BATs remain available; use `auth.importPool([], 'replace')` if they should also be discarded. Clearing the CAT does not cancel an independently started sign-in.

`oidc.onTokens(tokens, origin)` observes provider responses (`origin` is `'signin'` or `'refresh'`), including refresh results the manager may decline after an account change. Persistence callbacks must follow your app's account lifetime; do not use them to call `setCAT` alongside the attached manager.

## Custom output generation

Pass `outputDataCreator` when you need to replace the default output generation logic, for example to use a platform specific implementation for deterministic secrets.

`OutputDataCreator` is the injectable strategy interface used by `Wallet`. The canonical default creation surface remains `OutputData.create*()`, so custom creators can delegate back to it for the standard random and locked behavior.

A creator that builds locked outputs itself should encode the lock through `lockToNutrootOptions` (v3) or `lockToP2PKOptions` (pre-v3) rather than reading its fields, so it keeps the same encoding as the default when the lock type gains a field. On a v3 keyset, `deriveReceiverKeyedNutrootSecret(options)` turns those options into one output's `secret` and `spendInfo`: call it once per output, blind the secret, and set the spend info on the output.

> [!CAUTION]
> The only officially supported and maintained `OutputDataCreator` is the default Noble Curves based implementation exposed by `OutputData.create*()`. Custom creators are an escape hatch for runtime-specific needs, but their compatibility and maintenance are the integrator's responsibility.

```typescript
import { OutputData, type OutputDataCreator, Wallet } from '@cashu/cashu-ts';

class CustomOutputDataCreator implements OutputDataCreator {
  createLockedData(...args: Parameters<OutputDataCreator['createLockedData']>) {
    const [lock, amount, keyset, customSplit] = args;
    // The keyset picks the encoding: a nutroot secret on v3, NUT-11/14 tags before it.
    return OutputData.createLockedData(lock, amount, keyset, customSplit);
  }

  createRandomData(...args: Parameters<OutputDataCreator['createRandomData']>) {
    const [amount, keyset, customSplit] = args;
    return OutputData.createRandomData(amount, keyset, customSplit);
  }

  createDeterministicData(...args: Parameters<OutputDataCreator['createDeterministicData']>) {
    const [amount, seed, counter, keyset, customSplit] = args;
    // Replace this with your runtime-specific implementation.
    return OutputData.createDeterministicData(amount, seed, counter, keyset, customSplit);
  }

  createSingleDeterministicData(
    ...args: Parameters<OutputDataCreator['createSingleDeterministicData']>
  ) {
    const [amount, seed, counter, keysetId] = args;
    // Replace this with your runtime-specific implementation.
    return OutputData.createSingleDeterministicData(amount, seed, counter, keysetId);
  }
}

const wallet = new Wallet('http://localhost:3338', {
  outputDataCreator: new CustomOutputDataCreator(),
});
await wallet.loadMint();
```

The `hashToCurve` option is the same escape hatch for `Y = hash_to_curve(secret)`, used by `checkProofsStates` and NUT-17 subscriptions. A restore scan hashes every counter it visits, so a WASM or native implementation can be plugged in there. The keyset id selects the rule: a v3 (`02...`) keyset hashes a point secret's raw 33 bytes under the `Cashu_NutrootHashToCurve` tag, and earlier keysets hash the secret string as UTF-8. Return the compressed point as hex; `hashToCurveHexForKeyset` is the default and can serve the keysets you are not replacing.

```typescript
const wallet = new Wallet('http://localhost:3338', {
  hashToCurve: (secret, keysetId) =>
    isNutrootKeyset(keysetId)
      ? fastHashToCurveHex(hexToBytes(secret)) // a v3 secret is a point: tagged hash of its 33 bytes
      : hashToCurveHexForKeyset(secret, keysetId),
});
```
