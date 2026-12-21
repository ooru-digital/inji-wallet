/**
 * Cryptographic key binding methods the wallet can represent in a holder proof header, as
 * advertised by an issuer under `cryptographic_binding_methods_supported` (OpenID4VCI 1.0).
 */
export enum BindingMethod {
  JWK = 'jwk',
  DID_JWK = 'did:jwk',
  DID_KEY = 'did:key',
}

/**
 * Advertised methods the wallet meets with a different proof header. A jwt proof cannot carry a
 * COSE key, so for `cose_key` (mso_mdoc) the holder key goes in the `jwk` header and the issuer
 * converts it to a COSE_Key.
 */
export const EQUIVALENT_BINDING_METHOD: Record<string, BindingMethod> = {
  cose_key: BindingMethod.JWK,
};

/**
 * Wallet preference order, most preferred first. `jwk` is first because it is the most widely
 * accepted and needs no DID resolution on the issuer side.
 */
export const WALLET_BINDING_PREFERENCE = [
  BindingMethod.JWK,
  BindingMethod.DID_JWK,
  BindingMethod.DID_KEY,
];

/**
 * Used when an issuer advertises no `cryptographic_binding_methods_supported`, or advertises only
 * methods the wallet cannot produce. Each flow keeps the proof header it has always sent, so
 * issuers that omit the field keep working unchanged:
 * - a credential offer (scanned or deep-linked) sent `kid: did:jwk:…`;
 * - a trusted issuer picked from the wallet's issuer list sent a raw `jwk`.
 */
export const DEFAULT_BINDING_METHOD = {
  credentialOffer: BindingMethod.DID_JWK,
  trustedIssuer: BindingMethod.JWK,
} as const;
