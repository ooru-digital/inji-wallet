import {p256} from '@noble/curves/p256';
import {sha256} from '@noble/hashes/sha256';
import {randomBytes} from '@noble/hashes/utils';
import base64url from 'base64url';
import {Buffer} from 'buffer';
import {
  CLIENT_ASSERTION_CLIENT_ID_VALUE,
  CLIENT_ASSERTION_PRIVATE_JWK_VALUE,
} from '../constants';

export const JWT_BEARER_CLIENT_ASSERTION_TYPE =
  'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

const ASSERTION_LIFETIME_SECONDS = 60;

export type ClientAssertionConfig = {
  clientId: string;
  privateJwk: string;
};

export type ClientAuthentication = ClientAssertionConfig & {
  /** Issuer identifier of the authorization server that owns the token endpoint. */
  audience: string;
};

/**
 * The private_key_jwt client configured for this build, or null when the wallet stays a public
 * client. The OID4VCI spec makes token endpoint client authentication optional for the
 * pre-authorized code flow, and a key bundled with the app is only fit for testing (OID4VCI 1.0
 * section 13.2), so it is opt-in.
 */
export function getClientAssertionConfig(): ClientAssertionConfig | null {
  if (
    !CLIENT_ASSERTION_CLIENT_ID_VALUE ||
    !CLIENT_ASSERTION_PRIVATE_JWK_VALUE
  ) {
    return null;
  }
  return {
    clientId: CLIENT_ASSERTION_CLIENT_ID_VALUE,
    privateJwk: CLIENT_ASSERTION_PRIVATE_JWK_VALUE,
  };
}

/**
 * Client id used for authorization and token requests. When private_key_jwt is configured the
 * same id must be used from the authorization request onward; otherwise the existing fallback
 * (issuer-configured or wallet default) is preserved.
 */
export function resolveWalletClientId(fallbackClientId?: string | null): string {
  return (
    getClientAssertionConfig()?.clientId ?? fallbackClientId ?? 'wallet'
  );
}

function readSigningKey(privateJwk: string): {d: Uint8Array; kid?: string} {
  let jwk: any;
  try {
    jwk = JSON.parse(privateJwk);
  } catch {
    throw new Error('CLIENT_ASSERTION_PRIVATE_JWK is not valid JSON');
  }
  if (jwk?.kty !== 'EC' || jwk?.crv !== 'P-256' || typeof jwk?.d !== 'string') {
    throw new Error(
      'CLIENT_ASSERTION_PRIVATE_JWK must be an EC P-256 private JWK with "d"',
    );
  }
  return {d: Uint8Array.from(base64url.toBuffer(jwk.d)), kid: jwk.kid};
}

const encodeSegment = (value: object) => base64url(JSON.stringify(value));

/**
 * A private_key_jwt client assertion (RFC 7523 section 3) signed with ES256. Each call has its own
 * jti, as an authorization server may reject a replayed assertion.
 */
export function createClientAssertion({
  clientId,
  privateJwk,
  audience,
}: ClientAuthentication): string {
  const {d, kid} = readSigningKey(privateJwk);
  const issuedAt = Math.floor(Date.now() / 1000);

  const header = {alg: 'ES256', typ: 'JWT', ...(kid ? {kid} : {})};
  const payload = {
    iss: clientId,
    sub: clientId,
    aud: audience,
    jti: base64url(Buffer.from(randomBytes(16))),
    iat: issuedAt,
    exp: issuedAt + ASSERTION_LIFETIME_SECONDS,
  };

  const signingInput = `${encodeSegment(header)}.${encodeSegment(payload)}`;
  const signature = p256.sign(sha256(signingInput), d);
  return `${signingInput}.${base64url(
    Buffer.from(signature.toCompactRawBytes()),
  )}`;
}
