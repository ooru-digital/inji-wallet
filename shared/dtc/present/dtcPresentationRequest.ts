/**
 * An OpenID4VP (1.0) request for an ICAO DTC, passed by value in a QR code or link:
 *
 *   openid4vp://authorize?response_type=vp_token&client_id=redirect_uri:<response_uri>
 *     &response_mode=direct_post&response_uri=...&nonce=...&state=...
 *     &dcql_query={"credentials":[{"id":"passport","format":"icao_dtc_vc"}]}
 *     &client_metadata={"client_name":"...","purpose":"..."}
 *
 * `icao_dtc_vc` is this project's provisional format identifier (ICAO and ISO define none yet).
 * Requests for any other format go to the wallet's existing OpenID4VP flow, unchanged.
 */
export const DTC_PRESENTATION_FORMAT = 'icao_dtc_vc';

export type DtcPresentationRequest = {
  clientId: string;
  /** Where the response is posted: also the verifier's identity under the redirect_uri prefix. */
  responseUri: string;
  nonce: string;
  state?: string;
  /** The DCQL credential query id the response is keyed by. */
  credentialId: string;
  /** The verifier's name as it states it: not verified (unsigned request). */
  clientName?: string;
  purpose?: string;
};

export class DtcRequestError extends Error {}

function params(url: string): URLSearchParams | null {
  const at = url.indexOf('?');
  if (!/^openid4vp:\/\/authorize\?/i.test(url) || at < 0) {
    return null;
  }
  return new URLSearchParams(url.slice(at + 1));
}

function dcqlCredentials(
  query: string | null,
): {id?: string; format?: string}[] {
  try {
    const parsed = JSON.parse(query ?? '');
    return Array.isArray(parsed?.credentials) ? parsed.credentials : [];
  } catch {
    return [];
  }
}

/** Whether this scanned code is an OpenID4VP request for a passport (DTC). */
export function isDtcPresentationRequest(url: string): boolean {
  const p = params(url);
  return (
    !!p &&
    dcqlCredentials(p.get('dcql_query')).some(
      c => c?.format === DTC_PRESENTATION_FORMAT,
    )
  );
}

/** Where a response may go: HTTPS, or this phone itself (a test verifier reached over USB). */
function allowedResponseUri(uri: string): boolean {
  return (
    /^https:\/\/[^/?#\s]+/i.test(uri) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(uri)
  );
}

export function parseDtcPresentationRequest(
  url: string,
): DtcPresentationRequest {
  const p = params(url);
  if (!p) {
    throw new DtcRequestError('Not an OpenID4VP request');
  }
  const credentials = dcqlCredentials(p.get('dcql_query'));
  if (
    credentials.length !== 1 ||
    credentials[0].format !== DTC_PRESENTATION_FORMAT ||
    !credentials[0].id
  ) {
    throw new DtcRequestError('The request must ask for exactly one passport');
  }
  if (p.get('response_type') !== 'vp_token') {
    throw new DtcRequestError('Unsupported response_type');
  }
  if (p.get('response_mode') !== 'direct_post') {
    throw new DtcRequestError('Unsupported response_mode');
  }
  const responseUri = p.get('response_uri') ?? '';
  const clientId = p.get('client_id') ?? '';
  if (!allowedResponseUri(responseUri)) {
    throw new DtcRequestError('The verifier address is not secure');
  }
  // An unsigned request is only acceptable when the verifier is identified by the address
  // the response goes to (OpenID4VP client identifier prefix `redirect_uri`).
  if (clientId !== `redirect_uri:${responseUri}`) {
    throw new DtcRequestError(
      'The verifier is not identified by its response address',
    );
  }
  const nonce = p.get('nonce') ?? '';
  if (nonce.length < 16) {
    throw new DtcRequestError('The request has no proper nonce');
  }
  let metadata: {client_name?: unknown; purpose?: unknown} = {};
  try {
    metadata = JSON.parse(p.get('client_metadata') ?? '{}') ?? {};
  } catch {
    metadata = {};
  }
  return {
    clientId,
    responseUri,
    nonce,
    state: p.get('state') ?? undefined,
    credentialId: String(credentials[0].id),
    clientName:
      typeof metadata.client_name === 'string'
        ? metadata.client_name.slice(0, 80)
        : undefined,
    purpose:
      typeof metadata.purpose === 'string'
        ? metadata.purpose.slice(0, 200)
        : undefined,
  };
}

/** The verifier's host, which is what the person can actually rely on. */
export function verifierHost(request: DtcPresentationRequest): string {
  return request.responseUri.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
}
