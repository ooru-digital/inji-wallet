import {useEffect, useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {VCMetadata} from '../../shared/VCMetadata';
import {useVcItemController} from '../VC/VCItemController';
import {VCProcessor} from '../VC/common/VCProcessor';
import {
  CARD_VIEW_DEFAULT_FIELDS,
  getCredentialType,
  isVCLoaded,
} from '../VC/common/VCUtils';
import {
  getCredentialIssuersWellKnownConfig,
  getDisplayObjectForCurrentLanguage,
} from '../../shared/openId4VCI/Utils';
import {documentNumber, flatClaims, holderName} from './credentialClaims';
import {msoValidity} from './msoValidity';
import {claimLabels} from './cardFields';
import {VCFormat} from '../../shared/VCFormat';
import {getCredentialExpiryDate} from '../../shared/credentialExpiry';
import {cardStatusOf} from './cardStatus';
import {useIssuerQrCode} from '../IssuerQrCodeImage';
import {VCItemEvents} from '../../machines/VerifiableCredential/VCItemMachine/VCItemMachine';
import {toLogoUrl} from '../../shared/commonUtil';
import {PassportView, passportView} from '../../shared/dtc/passportView';
import {passportReader} from '../../modules/passportReader';
import type {PassiveAuthCheck} from '../../modules/passportReader/types';
import {dtcCodec} from '../../shared/dtc/codec/DtcVcCodec';
import {trustedCscaCertificates} from '../../shared/dtc/trust/cscaBundle';

export type CardStatus = 'verified' | 'pending' | 'expired' | 'revoked';

export interface CredentialCardData {
  title: string;
  /** The issuer's own name from its metadata, else its address. */
  issuerName?: string;
  holderName?: string;
  number?: {key?: string; label: string; value: string};
  face?: string;
  issuerLogoUrl?: string;
  /** The issuer's colours for this credential type, from its metadata; undefined if it sets none. */
  background?: string;
  text?: string;
  status: CardStatus;
  format: string;
  claims: Record<string, string>;
  /** The issuer's display name for each claim, by claim name. */
  labels?: Record<string, string>;
  vcMetadata?: VCMetadata;
  /** The stored credential, for building its QR. */
  credential: any;
  /** When the credential stops being valid, as an ISO 8601 string; empty if it doesn't say. */
  expiryDate?: string;
  /** When the wallet found the credential revoked, as an ISO 8601 string; empty otherwise. */
  revokedOn?: string;
  /** A passport card's details and chip checks, ready to show (ICAO DTC cards only). */
  passport?: PassportView;
  /**
   * CredIssuer's own QR image for this credential (its Claim 169 QR), which a verifier must be
   * shown instead of the wallet-generated QR. `url` is null when there is none or it failed to
   * load; while `isFetching`, no QR should be shown. See `useIssuerQrCode`.
   */
  issuerQr?: {
    url: string | null;
    isFetching: boolean;
    onLoadError: (url: string) => void;
  };
}

/** The portrait from a stored passport's DG2, when the card has none stored. */
function usePassportFace(stored: unknown, hasFace: boolean): string | null {
  const [face, setFace] = useState<string | null>(null);
  const lds = useMemo(() => dtcCodec.decode(stored)?.lds, [stored]);
  useEffect(() => {
    if (hasFace || !lds?.DG1 || !lds?.DG2) return;
    let cancelled = false;
    passportReader
      .describe({DG1: lds.DG1, DG2: lds.DG2})
      .then(details => {
        if (!cancelled && details.photo?.mimeType === 'image/jpeg') {
          setFace(`data:image/jpeg;base64,${details.photo.base64}`);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [hasFace, lds?.DG2]);
  return face;
}

/**
 * A newer passive authentication of a stored passport, when it was saved before its country's
 * CSCA was trusted: re-checked on the device against today's trust list. The chip files never
 * leave the phone. Null while running, or when the stored result already has the issuer check.
 */
function usePassiveRecheck(stored: unknown): PassiveAuthCheck | null {
  const [recheck, setRecheck] = useState<PassiveAuthCheck | null>(null);
  const envelope = useMemo(() => dtcCodec.decode(stored), [stored]);
  const lds = envelope?.lds;
  const needed =
    !!lds?.SOD &&
    (envelope?.derivation?.passiveAuth?.dsChainValid == null ||
      // Chained, but revocation not yet confirmed: the CSCA's CRL is checked again (cached).
      (envelope?.derivation?.passiveAuth?.dsChainValid === true &&
        envelope.derivation.passiveAuth.dsRevocation !== 'good' &&
        envelope.derivation.passiveAuth.dsRevocation !== 'revoked'));
  useEffect(() => {
    if (!needed || !lds) return;
    let cancelled = false;
    passportReader
      .verifyPassive(lds, trustedCscaCertificates())
      .then(result => {
        if (!cancelled && !result.error) setRecheck(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [needed, lds?.SOD]);
  return recheck;
}

/** Passport navy, as on most passport covers; white text. */
const PASSPORT_BACKGROUND = '#14295a';
const PASSPORT_TEXT = '#ffffff';

/** Title, issuer, holder, number, colours and display model of a passport card. */
function passportCard(
  stored: unknown,
  claims: Record<string, string>,
  t: (key: string, options?: object) => string,
  recheck: PassiveAuthCheck | null,
): Pick<
  CredentialCardData,
  | 'title'
  | 'issuerName'
  | 'holderName'
  | 'number'
  | 'labels'
  | 'background'
  | 'text'
  | 'passport'
> {
  const view = passportView(stored, recheck);
  return {
    title: t('Dtc:card.title'),
    issuerName: t('Dtc:card.issuer', {
      country: view?.issuingCountry || claims.issuing_country || '',
    }),
    holderName: view?.fullName || holderName(claims),
    number: claims.document_number
      ? {
          key: 'document_number',
          label: t('Dtc:card.number'),
          value: claims.document_number,
        }
      : undefined,
    labels: {},
    background: PASSPORT_BACKGROUND,
    text: PASSPORT_TEXT,
    passport: view ?? undefined,
  };
}

/**
 * Everything one credential card shows, loaded the way the wallet's existing card loads it: the
 * stored credential, processed for display, and the issuer's well-known metadata for its type.
 */
export function useCredentialCard(
  vcMetadata: VCMetadata,
  isDownloading = false,
  /** Look up CredIssuer's QR for this card: only while its QR is shown, or about to be. */
  issuerQrNeeded = false,
) {
  const controller = useVcItemController(vcMetadata);
  const verifiableCredentialData = controller.verifiableCredentialData;
  const [vc, setVc] = useState<any>(null);
  const [wellknown, setWellknown] = useState<any>(null);
  const [issuerDisplay, setIssuerDisplay] = useState<any>(null);
  const loaded = isVCLoaded(controller.credential as any);
  // A passport card (ICAO DTC) has no issuer to look up: the wallet read it from the chip.
  const isPassport = vcMetadata.format === VCFormat.icao_dtc_type1;
  // A passport saved before JPEG 2000 photos could be shown has no face yet: convert the chip's
  // DG2 now (on the device) so its card shows the photo.
  const passportFace = usePassportFace(
    isPassport ? controller.credential?.credential : undefined,
    !!verifiableCredentialData?.face,
  );
  const passiveRecheck = usePassiveRecheck(
    isPassport ? controller.credential?.credential : undefined,
  );
  // An mdoc's QR is a live Bluetooth engagement, never an issued image; a passport has none.
  const issuerQrSource =
    vcMetadata.format === VCFormat.mso_mdoc || isPassport
      ? null
      : controller.credential;
  const {
    url: issuerQrUrl,
    isFetching: isFetchingIssuerQr,
    onLoadError: onIssuerQrLoadError,
  } = useIssuerQrCode(
    issuerQrSource as any,
    (issuerQrCode, credentialId) =>
      controller.VCItemService.send(
        VCItemEvents.STORE_ISSUER_QR_CODE(issuerQrCode, credentialId),
      ),
    undefined,
    issuerQrNeeded,
  );
  const configurationId = verifiableCredentialData?.credentialConfigurationId;

  useEffect(() => {
    controller.UPDATE_VC_METADATA(vcMetadata);
  }, [vcMetadata]);

  useEffect(() => {
    if (isDownloading || !controller.credential) return;
    let cancelled = false;
    VCProcessor.processForRendering(
      controller.credential,
      verifiableCredentialData.format,
    ).then(processed => {
      if (!cancelled) setVc(processed);
    });
    return () => {
      cancelled = true;
    };
  }, [isDownloading, controller.credential]);

  // Waits for the stored credential: until it loads, its configuration id is unknown and the
  // lookup would settle on the issuer's default look, then change when the real type arrives.
  useEffect(() => {
    if (loaded && isPassport) {
      setWellknown({fallback: 'true'});
      return;
    }
    if (!loaded || !vcMetadata.issuerHost) return;
    getCredentialIssuersWellKnownConfig(
      vcMetadata.issuerHost,
      CARD_VIEW_DEFAULT_FIELDS,
      configurationId,
      vcMetadata.format,
      vcMetadata.issuerHost,
    )
      .then(response => {
        setWellknown(
          response?.matchingCredentialIssuerMetadata ?? {fallback: 'true'},
        );
        // All its languages: the one shown is picked below, so it follows the app's.
        const display = response?.wellknownResponse?.display;
        setIssuerDisplay(
          Array.isArray(display)
            ? display.filter(entry => entry && typeof entry === 'object')
            : null,
        );
        if (response?.wellknownResponse)
          controller.STORE_INCOMING_VC_WELLKNOWN_CONFIG(
            vcMetadata.issuerHost,
            response.wellknownResponse,
          );
      })
      .catch(() => setWellknown({fallback: 'true'}));
  }, [loaded, configurationId]);

  const ready = loaded && !!vc && !!wellknown;

  const {i18n} = useTranslation();
  const data = useMemo<CredentialCardData | null>(() => {
    if (!ready) return null;
    const format = vcMetadata.format;
    const claims = flatClaims(vc, format);
    if (format === VCFormat.mso_mdoc) {
      const validity = msoValidity(controller.credential?.credential);
      claims.issue_date ??= validity?.validFrom ?? validity?.signed ?? '';
      claims.expiry_date ??= validity?.validUntil ?? '';
    }
    if (!claims.address && claims.address_line1) {
      claims.address = [claims.address_line1, claims.address_line2]
        .filter(Boolean)
        .join(', ');
    }
    const display = wellknown?.display
      ? getDisplayObjectForCurrentLanguage(wellknown.display)
      : undefined;
    const status = cardStatusOf(vcMetadata, controller.credential);
    if (isPassport) {
      return {
        ...passportCard(
          controller.credential?.credential,
          claims,
          i18n.t.bind(i18n),
          passiveRecheck,
        ),
        face: verifiableCredentialData?.face ?? passportFace ?? undefined,
        status,
        format,
        claims,
        vcMetadata,
        credential: controller.credential,
        expiryDate: getCredentialExpiryDate(controller.credential, format),
        revokedOn: vcMetadata.revokedOn ?? '',
      };
    }
    return {
      title: getCredentialType(wellknown),
      issuerName:
        (issuerDisplay
          ? getDisplayObjectForCurrentLanguage(issuerDisplay)?.name
          : undefined) ?? verifiableCredentialData?.issuer,
      holderName: holderName(claims),
      number: documentNumber(claims),
      face: verifiableCredentialData?.face,
      issuerLogoUrl: toLogoUrl(verifiableCredentialData?.issuerLogo?.url),
      background: display?.background_color,
      text: display?.text_color,
      status,
      format,
      claims,
      labels: claimLabels(wellknown),
      vcMetadata,
      credential: controller.credential,
      expiryDate: getCredentialExpiryDate(controller.credential, format),
      revokedOn: vcMetadata.revokedOn ?? '',
      issuerQr: {
        url: issuerQrUrl,
        isFetching: isFetchingIssuerQr,
        onLoadError: onIssuerQrLoadError,
      },
    };
  }, [
    issuerQrUrl,
    isFetchingIssuerQr,
    ready,
    vc,
    wellknown,
    issuerDisplay,
    vcMetadata,
    verifiableCredentialData,
    controller.credential,
    passportFace,
    passiveRecheck,
    // Its labels and dates are in the app's language.
    i18n.language,
  ]);

  return {data, controller, service: controller.VCItemService};
}
