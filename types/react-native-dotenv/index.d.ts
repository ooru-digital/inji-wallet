declare module 'react-native-dotenv' {
  /**
   * URL for the Mimoto backend server
   */
  export const MIMOTO_HOST: string;

  /**
   * CDN serving issuer and credential logos stored on CredIssuer's asset buckets
   */
  export const ASSETS_CDN_HOST: string;

  /**
   * URL for the Esignet backend server
   */
  export const ESIGNET_HOST: string;

  /**
   * URL for the obsrv server for telemetry
   */
  export const OBSRV_HOST: string;

  /**
   * Flag for Toggling Purple Theme and Default Theme
   */
  export const APPLICATION_THEME: string;

  /**
   * Flag for Toggling environment url
   */
  export const CREDENTIAL_REGISTRY_EDIT: string;

  /**
   * Flag for Toggling Download via UIN/VID
   */
  export const ENABLE_OPENID_FOR_VC: string;

  /**
   * LANGUAGE for the unsupported device languages
   */
  export const APPLICATION_LANGUAGE: string;

  /**
   * Flag for Toggling debug mode
   */
  export const DEBUG_MODE: string;
  export const GOOGLE_ANDROID_CLIENT_ID: string;

  /**
   * Tenant id passed to the BioChq face SDK as `relayingPartyName`
   */
  export const SNAPKYC_RELAYING_PARTY_NAME: string;

  /**
   * Debug flag to launch SnapKYC liveness without the credential portrait
   */
  export const SNAPKYC_DEBUG_SKIP_FACE_IMAGE: string;

  /**
   * 'true' turns on reading passports as ICAO Digital Travel Credentials. Off by default.
   */
  export const FEATURE_DTC: string;

  /**
   * CredIssuer API host, used to fetch a fresh issuer QR code for a credential.
   * Defaults to https://api.credissuer.com
   */
  export const CREDISSUER_API_HOST: string;

  /**
   * Bearer token for the CredIssuer credentials API. Keep it in the git-ignored .env.local.
   */
  export const CREDISSUER_API_TOKEN: string;

  /**
   * Client id the wallet authenticates as at the token endpoint with private_key_jwt.
   * Client authentication is off unless this and CLIENT_ASSERTION_PRIVATE_JWK are both set.
   * Debug builds only: release builds ignore both.
   */
  export const CLIENT_ASSERTION_CLIENT_ID: string;

  /**
   * EC P-256 private JWK (JSON, with `d`) that signs the private_key_jwt client assertion.
   * Keep it in the git-ignored .env.local.
   */
  export const CLIENT_ASSERTION_PRIVATE_JWK: string;

  /**
   * Debug builds only: "true" shares an OpenID4VP presentation without the face check, for
   * conformance test credentials whose photo is a placeholder. Keep it in the git-ignored .env.local.
   */
  export const SKIP_SHARE_FACE_CHECK: string;
}
