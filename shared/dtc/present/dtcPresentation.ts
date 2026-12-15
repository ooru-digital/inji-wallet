import {Buffer} from 'buffer';
import type {DtcPresentationRequest} from './dtcPresentationRequest';

/**
 * The passport presentation: one compact JWS (ES256), signed by a key in the phone's secure
 * hardware, whose payload carries the DTC-VC with the verifier's nonce and id. It shows the
 * response was made for this request and wasn't changed on the way. It does not prove who the
 * holder is (a Type 1 DTC carries no key of the holder's): the verifier does that by matching
 * the person to the DG2 portrait. The DTC-VC itself is checked against the issuing State's
 * signature (ICAO passive authentication), as on the chip.
 */
export const DTC_PRESENTATION_TYP = 'dtc-presentation+jwt';

export type Es256Signer = {
  /** The public key as a JWK (kty EC, crv P-256). */
  publicJwk(): Promise<{kty: string; crv: string; x: string; y: string}>;
  /** An ECDSA P-256 / SHA-256 signature over `input`, DER encoded, base64. */
  signDer(input: string): Promise<string>;
};

const b64url = (bytes: Buffer | Uint8Array | string) =>
  Buffer.from(bytes as any)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** DER ECDSA signature → the 64-byte R||S a JWS needs. */
export function derToJoseSignature(derBase64: string): Buffer {
  const der = Buffer.from(derBase64.replace(/\s/g, ''), 'base64');
  let at = 2;
  if (der[1] & 0x80) at += der[1] & 0x7f;
  const read = () => {
    if (der[at] !== 0x02) throw new Error('Not a DER ECDSA signature');
    const length = der[at + 1];
    const value = der.subarray(at + 2, at + 2 + length);
    at += 2 + length;
    const trimmed = value[0] === 0 ? value.subarray(1) : value;
    if (trimmed.length > 32) throw new Error('Not a P-256 signature');
    return Buffer.concat([Buffer.alloc(32 - trimmed.length), trimmed]);
  };
  const r = read();
  const s = read();
  return Buffer.concat([r, s]);
}

/**
 * The face check the wallet ran just before sharing (live capture vs the DG2 portrait). It is the
 * wallet's own statement, inside the signed presentation: a verifier weighs it as such and
 * matches the person itself where it can. The capture is never included.
 */
export type HolderCheckClaim = {
  method: 'biochq';
  liveness: boolean;
  face_match: boolean;
  checked_at: string;
};

export async function buildDtcPresentation(
  dtcVcBase64: string,
  request: DtcPresentationRequest,
  signer: Es256Signer,
  now: () => number = () => Date.now(),
  holderCheck?: HolderCheckClaim,
): Promise<string> {
  const header = {
    alg: 'ES256',
    typ: DTC_PRESENTATION_TYP,
    jwk: await signer.publicJwk(),
  };
  const payload = {
    aud: request.clientId,
    nonce: request.nonce,
    iat: Math.floor(now() / 1000),
    dtc_vc: b64url(Buffer.from(dtcVcBase64, 'base64')),
    ...(holderCheck ? {holder_check: holderCheck} : {}),
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(
    JSON.stringify(payload),
  )}`;
  const signature = derToJoseSignature(await signer.signDer(input));
  return `${input}.${b64url(signature)}`;
}

/** The form body of the OpenID4VP direct_post response. */
export function presentationResponseBody(
  request: DtcPresentationRequest,
  presentation: string,
): string {
  const form = new URLSearchParams();
  form.set(
    'vp_token',
    JSON.stringify({[request.credentialId]: [presentation]}),
  );
  if (request.state) form.set('state', request.state);
  return form.toString();
}

/** The form body telling the verifier the person declined (OpenID4VP error response). */
export function declinedResponseBody(request: DtcPresentationRequest): string {
  const form = new URLSearchParams();
  form.set('error', 'access_denied');
  form.set('error_description', 'The holder declined to share the passport');
  if (request.state) form.set('state', request.state);
  return form.toString();
}

export async function postResponse(
  request: DtcPresentationRequest,
  body: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ok: boolean; status: number}> {
  const response = await fetchImpl(request.responseUri, {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body,
  });
  return {ok: response.ok, status: response.status};
}
