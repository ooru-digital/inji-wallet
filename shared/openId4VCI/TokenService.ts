import VciClient from '../vciClient/VciClient';
import {TokenRequestError} from './issuanceFailure';
import {
  DPOP_HEADER,
  DPOP_NONCE_HEADER,
  USE_DPOP_NONCE_ERROR,
} from '../constants';
import {
  ClientAuthentication,
  createClientAssertion,
  JWT_BEARER_CLIENT_ASSERTION_TYPE,
} from './clientAssertion';

function buildTokenFormBody(
  tokenRequestObject: any,
  clientAuthentication: ClientAuthentication | null,
): URLSearchParams {
  const formBody = new URLSearchParams();
  formBody.append('grant_type', tokenRequestObject.grantType);

  if (tokenRequestObject.authCode) {
    formBody.append('code', tokenRequestObject.authCode);
  }
  if (tokenRequestObject.preAuthCode) {
    formBody.append('pre-authorized_code', tokenRequestObject.preAuthCode);
  }
  if (tokenRequestObject.txCode) {
    formBody.append('tx_code', tokenRequestObject.txCode);
  }
  if (clientAuthentication) {
    formBody.append('client_id', clientAuthentication.clientId);
    formBody.append('client_assertion_type', JWT_BEARER_CLIENT_ASSERTION_TYPE);
    formBody.append(
      'client_assertion',
      createClientAssertion(clientAuthentication),
    );
  } else if (tokenRequestObject.clientId) {
    formBody.append('client_id', tokenRequestObject.clientId);
  }
  if (tokenRequestObject.redirectUri) {
    formBody.append('redirect_uri', tokenRequestObject.redirectUri);
  }
  if (tokenRequestObject.codeVerifier) {
    formBody.append('code_verifier', tokenRequestObject.codeVerifier);
  }
  return formBody;
}

async function postTokenRequest(
  tokenEndpoint: string,
  formBody: URLSearchParams,
  dpopProof?: string | null,
): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (dpopProof) {
    headers[DPOP_HEADER] = dpopProof;
  }
  return await fetch(tokenEndpoint, {
    method: 'POST',
    headers,
    body: formBody.toString(),
  });
}

function parseError(errorText: string): any {
  try {
    return JSON.parse(errorText);
  } catch {
    return {};
  }
}

/**
 * Performs the OID4VCI token request. The DPoP proof is built and signed by the VCIClient
 * library and arrives on `tokenRequestObject.dpopProof`; the wallet only attaches it as the
 * `DPoP` header. On an authorization server `use_dpop_nonce` challenge the wallet asks the
 * library for a fresh proof bound to the supplied nonce and retries once (RFC 9449).
 *
 * With `clientAuthentication` the request authenticates the wallet with private_key_jwt
 * (RFC 7523), using a fresh client assertion on every attempt.
 *
 * Failures throw TokenRequestError, which classifies tx_code / used-offer / rate-limit errors.
 */
export async function sendTokenRequest(
  tokenRequestObject: any,
  proxyTokenEndpoint: any = null,
  clientAuthentication: ClientAuthentication | null = null,
) {
  if (proxyTokenEndpoint) {
    tokenRequestObject.tokenEndpoint = proxyTokenEndpoint;
  }
  if (!tokenRequestObject?.tokenEndpoint) {
    console.error('tokenEndpoint is not provided in tokenRequestObject');
    throw new Error('tokenEndpoint is required');
  }

  let response = await postTokenRequest(
    tokenRequestObject.tokenEndpoint,
    buildTokenFormBody(tokenRequestObject, clientAuthentication),
    tokenRequestObject.dpopProof,
  );

  if (!response.ok) {
    const errorText = await response.text();
    const dpopNonce = response.headers?.get(DPOP_NONCE_HEADER);

    if (
      response.status === 400 &&
      parseError(errorText)?.error === USE_DPOP_NONCE_ERROR &&
      dpopNonce
    ) {
      const refreshedProof =
        await VciClient.getInstance().generateTokenDPoPProof(dpopNonce);
      response = await postTokenRequest(
        tokenRequestObject.tokenEndpoint,
        buildTokenFormBody(tokenRequestObject, clientAuthentication),
        refreshedProof,
      );

      if (!response.ok) {
        const retryError = await response.text();
        console.error(
          'Token request failed after DPoP nonce retry with status:',
          response.status,
          retryError,
        );
        throw new TokenRequestError(response.status, retryError);
      }
    } else {
      console.error(
        'Token request failed with status:',
        response.status,
        errorText,
      );
      throw new TokenRequestError(response.status, errorText);
    }
  }

  return await response.json();
}
