/**
 * A credential configuration from an issuer's well-known, with its `display` (name, logo,
 * colours) where the wallet reads it.
 *
 * OpenID4VCI 1.0 moved a configuration's `display` into `credential_metadata.display`. Read only
 * from the old place, an issuer on 1.0 gave no name, so the type list and the card showed the
 * credential's type instead (for example "VerifiableCredential"). A top-level `display`, when the
 * issuer still sends one, is kept as it is.
 */
export function withCredentialDisplay<T>(config: T): T & {display?: unknown[]} {
  if (!config || typeof config !== 'object') {
    return config as T & {display?: unknown[]};
  }
  const own = (config as {display?: unknown}).display;
  if (Array.isArray(own) && own.length > 0) {
    return config;
  }
  const fromMetadata = (config as {credential_metadata?: {display?: unknown}})
    .credential_metadata?.display;
  return Array.isArray(fromMetadata) && fromMetadata.length > 0
    ? {...config, display: fromMetadata}
    : (config as T & {display?: unknown[]});
}
