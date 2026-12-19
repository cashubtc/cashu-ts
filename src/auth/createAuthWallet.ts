import { type Logger } from '../logger';
import { Mint } from '../mint/Mint';
import request, {
  type RequestFetch,
  type RequestFn,
  type RequestLimiter,
  type RequestOptions,
} from '../transport';
import { Wallet } from '../wallet/Wallet';

import { AuthManager } from './AuthManager';
import { OIDCAuth, type OIDCAuthOptions } from './OIDCAuth';

/**
 * High-level helper to create a fully authenticated wallet session.
 *
 * @remarks
 * Like a dependency injector, it wires AuthManager->Mint->OIDCAuth->Wallet in the correct order.
 * Wallet is returned ready to use.
 * @param mintUrl URL of the mint to connect to.
 * @param options.authPool Optional. Desired BAT pool size and per-request mint cap. Both
 *   desiredPoolSize and maxPerMint on the AuthManager will be set to this value. Defaults to 10.
 * @param options.oidc Optional OIDCAuth options, including an onTokens callback for persistence.
 *   The attached manager installs token state; the callback should not call setCAT.
 * @param options.customRequest Optional request function for mint HTTP calls.
 * @param options.requestFetch Optional fetch-compatible transport for mint HTTP calls. Ignored when
 *   `customRequest` is supplied.
 * @param options.limiter Optional {@link RequestLimiter} for mint HTTP calls, used in place of any
 *   global one. Ignored when `customRequest` is supplied.
 * @returns {mint, auth, oidc, wallet} — hydrated, ready to use.
 * @throws If mint does not require authentication.
 */
export async function createAuthWallet(
  mintUrl: string,
  options?: {
    authPool?: number;
    oidc?: OIDCAuthOptions;
    customRequest?: RequestFn;
    requestFetch?: RequestFetch;
    limiter?: RequestLimiter;
    logger?: Logger;
  },
): Promise<{ mint: Mint; auth: AuthManager; oidc: OIDCAuth; wallet: Wallet }> {
  let requestInstance: RequestFn | undefined = options?.customRequest;
  if (!requestInstance && (options?.requestFetch || options?.limiter)) {
    const { requestFetch, limiter } = options;
    requestInstance = <T>(args: RequestOptions): Promise<T> =>
      request<T>({ ...args, fetch: requestFetch, limiter });
  }

  // 1. Create an AuthManager for both BAT and CAT handling
  const auth = new AuthManager(mintUrl, {
    desiredPoolSize: options?.authPool ?? 10,
    maxPerMint: options?.authPool ?? 10,
    request: requestInstance,
    logger: options?.logger,
  });

  // 2. Create a Mint instance using the AuthManager
  const mint = new Mint(mintUrl, {
    authProvider: auth,
    customRequest: options?.customRequest,
    requestFetch: options?.requestFetch,
    limiter: options?.limiter,
    logger: options?.logger,
  });

  // 3. Discover and configure OIDCAuth from the mint's NUT-21 metadata
  const oidc = OIDCAuth.fromMintInfo(await mint.fetchMintInfo(), {
    ...options?.oidc,
    logger: options?.logger ?? options?.oidc?.logger,
  });

  // 4. Attach OIDCAuth back into AuthManager: its listener installs the CAT and refresh state.
  auth.attachOIDC(oidc);

  // 5. Hydrate wallet using the same mint and auth provider
  const wallet = new Wallet(mint, { authProvider: auth, logger: options?.logger });
  await wallet.loadMint();

  return { mint, auth, oidc, wallet };
}
