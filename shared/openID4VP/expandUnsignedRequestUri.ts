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
const REQUEST_URI = 'request_uri';
const REQUEST = 'request';
const REDIRECT_URI_PREFIX = 'redirect_uri:';

type Pairs = [string, string][];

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

/**
 * Fetches an unsigned Request Object for a `redirect_uri:` client and returns an
 * `openid4vp://authorize?…` URL carrying its claims by value. Returns the input
 * unchanged when this path does not apply.
 */
export async function expandUnsignedRequestUri(
  authorizationRequest: string,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const separator = authorizationRequest.indexOf('?');
  if (separator === -1) return authorizationRequest;

  const prefix = authorizationRequest.slice(0, separator + 1);
  const pairs = splitPairs(authorizationRequest.slice(separator + 1));
  const clientId = findValue(pairs, CLIENT_ID);
  const requestUri = findValue(pairs, REQUEST_URI);

  if (
    requestUri === undefined ||
    findValue(pairs, REQUEST) !== undefined ||
    clientId === undefined ||
    !clientId.startsWith(REDIRECT_URI_PREFIX)
  ) {
    return authorizationRequest;
  }

  const doFetch = fetchImpl ?? fetch;
  const response = await doFetch(requestUri, {
    method: 'GET',
    headers: {Accept: 'application/oauth-authz-req+jwt, application/jwt, */*'},
  });
  if (!response.ok) {
    throw Object.assign(
      new Error(
        `Failed to fetch request_uri (${response.status}): ${requestUri}`,
      ),
      {code: 'invalid_request_uri', errorCode: 'invalid_request_uri'},
    );
  }

  const body = (await response.text()).trim();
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

  const payload = decodeJwtPart(parts[1]);
  if (payload === undefined) {
    throw Object.assign(
      new Error('request_uri JWT payload is not valid JSON'),
      {code: 'invalid_request_object', errorCode: 'invalid_request_object'},
    );
  }

  // Outer query parameters that the Request Object must not override, except
  // client_id / response_type which the object is allowed to restate.
  const outer = new Map(pairs);
  outer.delete(REQUEST_URI);
  outer.delete('request_uri_method');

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
