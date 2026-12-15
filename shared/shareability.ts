import type {VCMetadata} from './VCMetadata';
import {RevocationStatus} from './vcVerifier/VcVerifier';
import {isCredentialExpired} from './credentialExpiry';
import {VCFormat} from './VCFormat';

/**
 * Expired and revoked credentials can't be shared, by any route: verifiers would reject them.
 * Expiry is also read from the stored credential, since it needs no network, so a card whose
 * date has passed is blocked before any status check marks it.
 */
export function isShareable(
  vcMetadata?: Pick<VCMetadata, 'isExpired' | 'isRevoked' | 'format'> | null,
  verifiableCredential?: unknown,
  now: Date = new Date(),
): boolean {
  // Passport cards (ICAO DTC) have their own sharing flow with consent per data group; until it
  // exists they are never offered to QR, Bluetooth or OpenID4VP sharing.
  if (vcMetadata?.format === VCFormat.icao_dtc_type1) {
    return false;
  }
  return (
    !vcMetadata?.isExpired &&
    vcMetadata?.isRevoked !== RevocationStatus.TRUE &&
    !isCredentialExpired(verifiableCredential, vcMetadata?.format ?? '', now)
  );
}
