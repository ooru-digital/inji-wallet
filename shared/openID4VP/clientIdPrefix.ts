import {defaultWalletConfig} from './walletConfig/WalletConfig';

/**
 * Client id prefixes this wallet accepts. Matches
 * {@link defaultWalletConfig.client_id_prefixes_supported}, plus `did` which the
 * native library treats as the decentralized-identifier scheme.
 */
const SUPPORTED_CLIENT_ID_PREFIXES = new Set([
  ...defaultWalletConfig.client_id_prefixes_supported,
  'did',
]);

/**
 * Schemes that mean a bare URL client id (OpenID4VP draft 21 and earlier), not a
 * Client Identifier Prefix. The library falls back to pre-registered for these;
 * they must not be rejected as an unknown prefix.
 */
const BARE_URL_SCHEMES = new Set(['http', 'https']);

function clientIdFromAuthorizationRequest(
  authorizationRequest: string,
): string | undefined {
  const separator = authorizationRequest.indexOf('?');
  if (separator === -1) return undefined;

  const query = authorizationRequest.slice(separator + 1);
  for (const chunk of query.split('&')) {
    const eq = chunk.indexOf('=');
    if (eq === -1) continue;
    if (chunk.slice(0, eq) !== 'client_id') continue;
    try {
      return decodeURIComponent(chunk.slice(eq + 1));
    } catch {
      return chunk.slice(eq + 1);
    }
  }
  return undefined;
}

/**
 * Refuses a request whose `client_id` uses a Client Identifier Prefix this wallet
 * does not support.
 *
 * The native library routes every unrecognized prefix to the pre-registered
 * handler (OID4VP §5.9.2's fallback). With verifier trust consent enabled that
 * still lets the holder complete the share, which fails the suite's negative
 * test for an invalid prefix. Refusing here matches the other allowed outcome:
 * the wallet does not complete the flow.
 *
 * OID4VP §5.9.2 lets a wallet either refuse an unrecognized prefix or treat the
 * whole `client_id` as pre-registered. Both are used: a `client_id` that is
 * exactly a trusted (pre-registered) verifier's id, such as
 * `acme:wallet-verifier`, is left to the library's pre-registered handler, and
 * any other unrecognized prefix is refused.
 *
 * When the request is passed by reference and the outer query has no
 * `client_id`, the check is left to the library after the Request Object is
 * fetched. An invalid prefix already present on the outer `client_id` is still
 * refused here, including alongside `request_uri`.
 */
export function assertSupportedClientIdPrefix(
  authorizationRequest: string,
  preRegisteredClientIds: ReadonlySet<string> = new Set(),
): void {
  const clientId = clientIdFromAuthorizationRequest(authorizationRequest);
  if (clientId === undefined) return;

  const colon = clientId.indexOf(':');
  if (colon <= 0) return;

  const prefix = clientId.slice(0, colon);
  if (
    BARE_URL_SCHEMES.has(prefix) ||
    SUPPORTED_CLIENT_ID_PREFIXES.has(prefix) ||
    preRegisteredClientIds.has(clientId)
  ) {
    return;
  }

  throw Object.assign(
    new Error(
      `client_id_prefix is not supported by wallet: ${prefix}`,
    ),
    {code: 'invalid_client', errorCode: 'invalid_client'},
  );
}
