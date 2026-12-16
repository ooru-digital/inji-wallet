import {Buffer} from 'buffer';

/**
 * The native library refuses any `request_uri` under the `redirect_uri:` client id
 * prefix ("Signed request (via request_uri) is not supported…"), including the
 * unsigned (`alg: none`) case OpenID4VP 1.0 allows. The conformance suite's
 * `request_uri_unsigned` + `redirect_uri` variants therefore never reach the
 * library's redirect_uri handler, and negative tests that only open their
 * screenshot-upload placeholder after a `request_uri` fetch stay stuck in WAITING.
 *
 * When the outer request uses `redirect_uri:` and points at an unsigned Request
 * Object, this module fetches it and restates the claims as query parameters so
 * the library sees a by-value request. Signed Request Objects are left alone.
 */

const CLIENT_ID = 'client_id';
const CLIENT_ID_SCHEME = 'client_id_scheme';
const REQUEST_URI = 'request_uri';
const REQUEST_URI_METHOD = 'request_uri_method';
const REQUEST = 'request';
const REDIRECT_URI_PREFIX = 'redirect_uri:';

type Pairs = [string, string][];

/** How long the wallet waits for the `request_uri` response before failing the request. */
const REQUEST_URI_TIMEOUT_MS = 15_000;
/** Largest `request_uri` response accepted; Request Objects are a few KB. */
const REQUEST_URI_MAX_BYTES = 256 * 1024;

export type ExpandUnsignedRequestUriOptions = {
  fetchImpl?: typeof fetch;
  /** Wallet metadata sent when `request_uri_method=post` (OpenID4VP §5.10). */
  walletMetadata?: Record<string, unknown>;
  timeoutMs?: number;
  maxBytes?: number;
};

function splitPairs(query: string): Pairs {
  const pairs: Pairs = [];
  for (const chunk of query.split('&')) {
    const separator = chunk.indexOf('=');
    if (separator === -1) continue;
    pairs.push([chunk.slice(0, separator), chunk.slice(separator + 1)]);
  }
  return pairs;
}

function findValue(pairs: Pairs, key: string): string | undefined {
  const encoded = pairs.find(([name]) => name === key)?.[1];
  if (encoded === undefined) return undefined;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function decodeJwtPart(part: string): Record<string, unknown> | undefined {
  try {
    const normalized = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const json = Buffer.from(padded, 'base64').toString('utf8');
    const value = JSON.parse(json);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function encodeQueryValue(value: unknown): string {
  if (typeof value === 'string') return encodeURIComponent(value);
  return encodeURIComponent(JSON.stringify(value));
}

function requestUriFetchInit(
  method: string,
  walletMetadata?: Record<string, unknown>,
): RequestInit {
  const headers: Record<string, string> = {
    Accept: 'application/oauth-authz-req+jwt, application/jwt, */*',
  };
  if (method !== 'post') {
    return {method: 'GET', headers};
  }

  headers['Content-Type'] = 'application/x-www-form-urlencoded';
  const body = new URLSearchParams();
  if (walletMetadata && Object.keys(walletMetadata).length > 0) {
    body.set('wallet_metadata', JSON.stringify(walletMetadata));
  }
  return {method: 'POST', headers, body: body.toString()};
}

const invalidRequestUri = (message: string) =>
  Object.assign(new Error(message), {
    code: 'invalid_request_uri',
    errorCode: 'invalid_request_uri',
  });

/**
 * The Request Object at `request_uri`, as text. Runs before the user has consented, so a verifier
 * that never answers, or answers with something huge, fails the request instead of leaving the
 * share screen loading.
 */
async function fetchRequestObject(
  requestUri: string,
  init: RequestInit,
  {
    fetchImpl = fetch,
    timeoutMs = REQUEST_URI_TIMEOUT_MS,
    maxBytes = REQUEST_URI_MAX_BYTES,
  }: ExpandUnsignedRequestUriOptions,
): Promise<string> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(invalidRequestUri(`request_uri did not respond within ${timeoutMs} ms`));
    }, timeoutMs);
  });

  try {
    // The race also bounds a fetch implementation that ignores the abort signal.
    return await Promise.race([
      (async () => {
        const response = await fetchImpl(requestUri, {
          ...init,
          signal: controller.signal,
        });
        if (!response.ok) {
          throw invalidRequestUri(
            `Failed to fetch request_uri (${response.status}): ${requestUri}`,
          );
        }
        const declaredLength = Number(
          response.headers?.get?.('content-length') ?? NaN,
        );
        if (declaredLength > maxBytes) {
          throw invalidRequestUri('request_uri response is too large');
        }
        const text = await response.text();
        // Length in UTF-16 units: an upper bound check that never undercounts ASCII JWTs.
        if (text.length > maxBytes) {
          throw invalidRequestUri('request_uri response is too large');
        }
        return text.trim();
      })(),
      timeout,
    ]);
  } catch (error) {
    if (timedOut) {
      throw invalidRequestUri(`request_uri did not respond within ${timeoutMs} ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function assertMatchingClientIdentity(
  outerClientId: string,
  outerClientIdScheme: string | undefined,
  payload: Record<string, unknown>,
): void {
  if (
    typeof payload.client_id === 'string' &&
    payload.client_id !== outerClientId
  ) {
    throw Object.assign(
      new Error(
        'client_id in Request Object does not match the Authorization Request',
      ),
      {code: 'invalid_request_object', errorCode: 'invalid_request_object'},
    );
  }

  if (
    outerClientIdScheme !== undefined &&
    typeof payload.client_id_scheme === 'string' &&
    payload.client_id_scheme !== outerClientIdScheme
  ) {
    throw Object.assign(
      new Error(
        'client_id_scheme in Request Object does not match the Authorization Request',
      ),
      {code: 'invalid_request_object', errorCode: 'invalid_request_object'},
    );
  }
}

/**
 * Fetches an unsigned Request Object for a `redirect_uri:` client and returns an
 * `openid4vp://authorize?…` URL carrying its claims by value. Returns the input
 * unchanged when this path does not apply.
 */
export async function expandUnsignedRequestUri(
  authorizationRequest: string,
  fetchImplOrOptions?: typeof fetch | ExpandUnsignedRequestUriOptions,
  maybeWalletMetadata?: Record<string, unknown>,
): Promise<string> {
  // Accept (url, fetch) from older callers and (url, {fetchImpl, walletMetadata}).
  const options: ExpandUnsignedRequestUriOptions =
    typeof fetchImplOrOptions === 'function'
      ? {fetchImpl: fetchImplOrOptions, walletMetadata: maybeWalletMetadata}
      : fetchImplOrOptions ?? {};

  const separator = authorizationRequest.indexOf('?');
  if (separator === -1) return authorizationRequest;

  const prefix = authorizationRequest.slice(0, separator + 1);
  const pairs = splitPairs(authorizationRequest.slice(separator + 1));
  const clientId = findValue(pairs, CLIENT_ID);
  const requestUri = findValue(pairs, REQUEST_URI);
  const requestUriMethod = (
    findValue(pairs, REQUEST_URI_METHOD) ?? 'get'
  ).toLowerCase();
  const outerClientIdScheme = findValue(pairs, CLIENT_ID_SCHEME);

  if (
    requestUri === undefined ||
    findValue(pairs, REQUEST) !== undefined ||
    clientId === undefined ||
    !clientId.startsWith(REDIRECT_URI_PREFIX)
  ) {
    return authorizationRequest;
  }

  if (requestUriMethod !== 'get' && requestUriMethod !== 'post') {
    throw Object.assign(
      new Error(`Unsupported request_uri_method: ${requestUriMethod}`),
      {
        code: 'invalid_request_uri_method',
        errorCode: 'invalid_request_uri_method',
      },
    );
  }

  const body = await fetchRequestObject(
    requestUri,
    requestUriFetchInit(requestUriMethod, options.walletMetadata),
    options,
  );
  const parts = body.split('.');
  if (parts.length !== 3) {
    throw Object.assign(
      new Error('request_uri response is not a JWT'),
      {code: 'invalid_request_object', errorCode: 'invalid_request_object'},
    );
  }

  const header = decodeJwtPart(parts[0]);
  if (header === undefined) {
    throw Object.assign(
      new Error('request_uri JWT header is not valid JSON'),
      {code: 'invalid_request_object', errorCode: 'invalid_request_object'},
    );
  }

  // A signed Request Object must stay on the native path; only alg:none is expanded.
  if (header.alg !== 'none') {
    return authorizationRequest;
  }

  // OpenID4VP 1.0 sets no rule for the Request Object's JOSE typ (§5.10.1 only fixes the
  // response Content-Type); explicit typing "oauth-authz-req+jwt" is a JAR (RFC 9101)
  // recommendation. The OIDF suite's unsigned redirect_uri Request Objects omit typ or use
  // "JWT", so those are accepted; any other typ, or a non-string one, is refused.
  if (
    header.typ !== undefined &&
    header.typ !== 'oauth-authz-req+jwt' &&
    header.typ !== 'JWT'
  ) {
    throw Object.assign(
      new Error(`Unsupported request_uri JWT typ: ${String(header.typ)}`),
      {code: 'invalid_request_object', errorCode: 'invalid_request_object'},
    );
  }

  const payload = decodeJwtPart(parts[1]);
  if (payload === undefined) {
    throw Object.assign(
      new Error('request_uri JWT payload is not valid JSON'),
      {code: 'invalid_request_object', errorCode: 'invalid_request_object'},
    );
  }

  assertMatchingClientIdentity(clientId, outerClientIdScheme, payload);

  // Request Object claims first. Keep outer parameters the object does not
  // restate (except request_uri / request_uri_method) so the by-value URL the
  // native SDK receives still has client_id and any other outer fields.
  const outer = new Map(pairs);
  outer.delete(REQUEST_URI);
  outer.delete(REQUEST_URI_METHOD);

  const rendered: string[] = [];
  const seen = new Set<string>();

  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue;
    if (key === REQUEST_URI || key === REQUEST) continue;
    rendered.push(`${encodeURIComponent(key)}=${encodeQueryValue(value)}`);
    seen.add(key);
  }

  for (const [key, value] of outer.entries()) {
    if (seen.has(key)) continue;
    rendered.push(`${key}=${value}`);
  }

  return prefix + rendered.join('&');
}
