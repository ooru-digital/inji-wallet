import {
  Credential,
  VC,
  VcIdType,
  VerifiableCredential,
} from '../machines/VerifiableCredential/VCMetaMachine/vc';
import {
  getDisplayObjectForCurrentLanguage,
  Protocols,
} from './openId4VCI/Utils';
import {getMosipIdentifier} from './commonUtil';
import {VCFormat} from './VCFormat';
import {isMosipVC, UUID} from './Utils';
import {getCredentialType} from '../components/VC/common/VCUtils';
import {RevocationStatus, RevocationStatusType} from './vcVerifier/VcVerifier';

const VC_KEY_PREFIX = 'VC';
const VC_ITEM_STORE_KEY_REGEX = '^VC_[a-zA-Z0-9_-]+$';

/** TODO: two identifiers requestId and id
 * we have 2 fields in metadata - id, requestID
 * requestID -> This will be holding the requestId required for OTP flow VCs and for OIDC flow it holds the generated UUID
 * id        -> holds UUID for both OTP based & OIDC flow
 */
export class VCMetadata {
  static vcKeyRegExp = new RegExp(VC_ITEM_STORE_KEY_REGEX);
  idType: VcIdType | string = '';
  requestId = '';
  isPinned = false;
  id: string = '';
  issuer?: string = '';
  protocol?: string = '';
  timestamp?: string = '';
  isVerified: boolean = false;
  mosipIndividualId: string = '';
  format: string = '';
  isExpired: boolean = false;
  isRevoked: RevocationStatusType = RevocationStatus.FALSE;

  downloadKeyType: string = '';
  credentialType: string = '';
  issuerHost: string = '';
  /** Issuer's display name from its metadata at download time. */
  issuerName: string = '';
  lastKnownStatusTimestamp?: string = '';
  /** When the wallet first found the credential revoked; the status list doesn't say when it was. */
  revokedOn?: string = '';

  constructor({
    idType = '',
    requestId = '',
    isPinned = false,
    id = '',
    issuer = '',
    protocol = '',
    timestamp = '',
    isVerified = false,
    mosipIndividualId = '',
    format = '',
    downloadKeyType = '',
    isExpired = false,
    isRevoked = RevocationStatus.FALSE,
    credentialType = '',
    issuerHost = '',
    issuerName = '',
    lastKnownStatusTimestamp = '',
    revokedOn = '',
  } = {}) {
    this.idType = idType;
    this.requestId = requestId;
    this.isPinned = isPinned;
    this.id = id;
    this.protocol = protocol;
    this.issuer = issuer;
    this.timestamp = timestamp;
    this.isVerified = isVerified;
    this.mosipIndividualId = mosipIndividualId;
    this.format = format;
    this.downloadKeyType = downloadKeyType;
    this.isExpired = isExpired;
    this.isRevoked = isRevoked;
    this.credentialType = credentialType;
    this.issuerHost = issuerHost;
    this.issuerName = issuerName;
    this.lastKnownStatusTimestamp = lastKnownStatusTimestamp;
    this.revokedOn = revokedOn;
  }

  //TODO: Remove any typing and use appropriate typing
  static fromVC(vc: Partial<VC> | VCMetadata | any) {
    return new VCMetadata({
      idType: vc.idType,
      format: vc.format || VCFormat.ldp_vc,
      requestId: vc.requestId,
      isPinned: vc.isPinned || false,
      id: vc.id,
      protocol: vc.protocol,
      issuer: vc.issuer,
      timestamp: vc.vcMetadata ? vc.vcMetadata.timestamp : vc.timestamp,
      isVerified: vc.isVerified,
      isExpired: vc.isExpired,
      isRevoked: vc.isRevoked,
      mosipIndividualId: vc.mosipIndividualId
        ? vc.mosipIndividualId
        : vc.vcMetadata
        ? vc.vcMetadata.mosipIndividualId
        : getMosipIndividualId(vc.verifiableCredential, vc.issuer),
      downloadKeyType: vc.downloadKeyType,
      credentialType: vc.credentialType,
      issuerHost: vc.issuerHost,
      issuerName: vc.issuerName,
      lastKnownStatusTimestamp: vc.lastKnownStatusTimestamp,
      revokedOn: vc.revokedOn,
    });
  }

  static fromVcMetadataString(vcMetadataStr: string | object) {
    try {
      if (typeof vcMetadataStr === 'object')
        return new VCMetadata(vcMetadataStr);
      return new VCMetadata(JSON.parse(vcMetadataStr));
    } catch (e) {
      console.error('Failed to parse VC Metadata', e);
      return new VCMetadata();
    }
  }

  static isVCKey(key: string): boolean {
    return VCMetadata.vcKeyRegExp.exec(key) != null;
  }

  isFromOpenId4VCI() {
    return this.protocol === Protocols.OpenId4VCI;
  }

  // Used for mmkv storage purposes and as a key for components and vc maps
  // Update VC_ITEM_STORE_KEY_REGEX in case of changes in vckey
  getVcKey(): string {
    return this.timestamp !== ''
      ? `${VC_KEY_PREFIX}_${this.timestamp}_${this.id}`
      : `${VC_KEY_PREFIX}_${this.id}`;
  }

  equals(other: VCMetadata): boolean {
    return this.getVcKey() === other.getVcKey();
  }
}

export function parseMetadatas(metadataStrings: object[]) {
  return metadataStrings.map(o => new VCMetadata(o));
}
export const getVcKey = (vcData: VC) => {
  return VCMetadata.fromVcMetadataString(vcData.vcMetadata).getVcKey();
};

/**
 * A card's key from its VCMetadata, or from a plain copy of one. Cards on the Share Request
 * screen get plain copies (they come through the OpenID4VP machine), and calling getVcKey on
 * one threw. That took down the whole screen when the app came back from the background, e.g.
 * after the camera permission prompt before the selfie.
 */
export const vcKeyOf = (vcMetadata: VCMetadata | object): string =>
  VCMetadata.fromVcMetadataString(vcMetadata).getVcKey();

/**
 * The wallet's current metadata for a card, given the copy stored inside the card. Status checks
 * and pinning update the card list (myVcsMetadata), not that copy, so the copy can be out of
 * date. A card screen working from it could save the old pin or status back over the new one.
 * Falls back to the copy (as a real VCMetadata) when the card isn't in the list.
 */
export const currentVcMetadata = (
  storedCopy: VCMetadata | object,
  myVcsMetadata: VCMetadata[],
): VCMetadata => {
  const copy = VCMetadata.fromVcMetadataString(storedCopy);
  const key = copy.getVcKey();
  return myVcsMetadata.find(entry => entry.getVcKey() === key) ?? copy;
};

export const getVCMetadata = (context: object, keyType: string) => {
  const issuerHost =
    context.selectedIssuer.credential_issuer_host ??
    context.selectedIssuer.credential_issuer;
  const issuer =
    context.selectedIssuer.issuer_id ??
    context.selectedIssuer.credential_issuer;

  const credentialId = `${UUID.generate()}_${getIssuerName(issuerHost)}`;

  function getIssuerName(issuerHost: string): string {
    try {
      const url = new URL(issuerHost);
      return url.hostname.split('.')[0];
    } catch (error) {
      // Fallback to issuerHost if URL parsing fails
      return issuerHost;
    }
  }

  return VCMetadata.fromVC({
    requestId: credentialId,
    issuer: issuer,
    protocol: context.selectedIssuer.protocol,
    id: credentialId,
    timestamp: context.timestamp ?? '',
    isVerified: context.vcMetadata.isVerified ?? false,
    isExpired: context.vcMetadata.isExpired ?? false,
    isRevoked: context.vcMetadata.isRevoked ?? RevocationStatus.FALSE,
    lastKnownStatusTimestamp: context.vcMetadata.lastKnownStatusTimestamp ?? '',
    revokedOn: context.vcMetadata.revokedOn ?? '',
    mosipIndividualId: getMosipIndividualId(
      context['verifiableCredential'] as VerifiableCredential,
      issuer,
    ),
    format: context['credentialWrapper'].format,
    downloadKeyType: keyType,
    credentialType: getCredentialType(context.selectedCredentialType),
    issuerHost: issuerHost,
    issuerName:
      getDisplayObjectForCurrentLanguage(context.selectedIssuer.display)
        ?.name ?? '',
  });
};

const getMosipIndividualId = (
  verifiableCredential: VerifiableCredential | Credential,
  issuer: string,
) => {
  try {
    const credential = verifiableCredential?.credential
      ? verifiableCredential.credential
      : verifiableCredential;
    const credentialSubject = credential?.credentialSubject;
    if (isMosipVC(issuer)) {
      return credentialSubject ? getMosipIdentifier(credentialSubject) : '';
    }
    return '';
  } catch (error) {
    console.error('Error getting the display ID:', error);
    return null;
  }
};
