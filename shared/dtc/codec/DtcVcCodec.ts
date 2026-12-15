import type {
  LdsFiles,
  PassiveAuthCheck,
  PassportDetails,
  ReadResult,
} from '../../../modules/passportReader/types';

import type {HolderCheck} from '../face/verifyHolder';
import {decodeDtcContentInfo, encodeDtcContentInfo} from './dtcContentInfo';

/**
 * How a DTC (ICAO Digital Travel Credential, Type 1 / eMRTD bound) is stored in the wallet.
 *
 * v1 stores the DTC-VC itself: the DER `DTCContentInfo` of ICAO TR "DTC – Virtual Component Data
 * Structure and PKI Mechanisms" v1.2 (see dtcContentInfo.ts), base64, in `dtcVc`. That is what
 * other DTC software reads and what is shared. Next to it are the wallet's own checks
 * (`derivation`) and display claims (`credentialSubject`), which are not part of the DTC-VC.
 *
 * v0 (the first test builds) stored the raw chip files in `lds` instead; decode still reads it.
 * Decoded envelopes always carry `lds`, taken from the DTC-VC, for on-device checks and display.
 */
export const DTC_ENVELOPE_FORMAT_V0 = 'credissuer-dtc-type1-envelope/v0';
export const DTC_ENVELOPE_FORMAT_V1 = 'credissuer-dtc-type1-envelope/v1';
/** What `dtcVc` holds. */
export const DTC_VC_PROFILE = 'icao-tr-dtc-vc-1.2/emrtd-bound';

/** Display claims, derived from DG1/DG2 at save time so the wallet's card views can show them. */
export type DtcCredentialSubject = {
  given_name: string;
  family_name: string;
  nationality: string;
  issuing_country: string;
  document_number: string;
  document_code: string;
  birth_date: string;
  expiry_date: string;
  sex?: string;
  /** The DG2 portrait as a data: URI, when it is JPEG. */
  face?: string;
};

type DtcDerivation = {
  accessProtocol: ReadResult['accessProtocol'];
  chipAuth: ReadResult['chipAuthentication'];
  passiveAuth: PassiveAuthCheck | null;
  /** The holder check when the card was made (live face vs DG2); null when it didn't run. */
  faceMatch: HolderCheck | null;
  derivedAt: string;
};

/** What is written to storage (v1). */
export type DtcStoredV1 = {
  format: typeof DTC_ENVELOPE_FORMAT_V1;
  /** The ICAO DTC-VC: DER DTCContentInfo, base64. */
  dtcVc: string;
  dtcVcProfile: typeof DTC_VC_PROFILE;
  derivation: DtcDerivation;
  credentialSubject: DtcCredentialSubject;
  /** The passport's date of expiry (ISO 8601), so the wallet's expiry handling applies. */
  validUntil: string;
};

/** A stored DTC as the app uses it: v1, plus the chip files read back out of the DTC-VC. */
export type DtcEnvelope = DtcStoredV1 & {
  /** Chip files, base64, from the DTC-VC. DG3/DG4 are never read; COM is not in a DTC-VC. */
  lds: LdsFiles;
};

export interface DtcVcCodec {
  encode(input: {
    read: ReadResult;
    details: PassportDetails;
    passive: PassiveAuthCheck | null;
    holder?: HolderCheck | null;
    now?: Date;
  }): DtcEnvelope;
  decode(stored: unknown): DtcEnvelope | null;
  /** The object to store: the envelope without the chip files it repeats from the DTC-VC. */
  toStored(envelope: DtcEnvelope): DtcStoredV1;
}

/** YYMMDD → YYYY-MM-DD. Expiry dates are always 20YY; birth dates in the future are 19YY. */
export function yymmddToIso(
  value: string,
  kind: 'birth' | 'expiry',
  now: Date = new Date(),
): string {
  if (!/^\d{6}$/.test(value)) {
    return '';
  }
  const yy = Number(value.slice(0, 2));
  let year = 2000 + yy;
  if (kind === 'birth' && year > now.getFullYear()) {
    year -= 100;
  }
  return `${year}-${value.slice(2, 4)}-${value.slice(4, 6)}`;
}

export const dtcCodec: DtcVcCodec = {
  encode({read, details, passive, holder = null, now = new Date()}) {
    const expiry = yymmddToIso(details.dateOfExpiry, 'expiry', now);
    const subject: DtcCredentialSubject = {
      given_name: details.givenNames,
      family_name: details.surname,
      nationality: details.nationality,
      issuing_country: details.issuingState,
      document_number: details.documentNumber.replace(/</g, ''),
      document_code: details.documentCode,
      birth_date: yymmddToIso(details.dateOfBirth, 'birth', now),
      expiry_date: expiry,
    };
    if (details.sex) {
      subject.sex = details.sex;
    }
    if (details.photo?.mimeType === 'image/jpeg') {
      subject.face = `data:image/jpeg;base64,${details.photo.base64}`;
    }
    const dtcVc = encodeDtcContentInfo(read.dataGroups);
    return {
      format: DTC_ENVELOPE_FORMAT_V1,
      dtcVc,
      dtcVcProfile: DTC_VC_PROFILE,
      lds: filesOf(dtcVc),
      derivation: {
        accessProtocol: read.accessProtocol,
        chipAuth: read.chipAuthentication,
        passiveAuth: passive,
        faceMatch: holder,
        derivedAt: now.toISOString(),
      },
      credentialSubject: subject,
      validUntil: expiry ? `${expiry}T23:59:59Z` : '',
    };
  },
  decode(stored) {
    const value = stored as Record<string, any> | null;
    if (!value || typeof value !== 'object' || !value.credentialSubject) {
      return null;
    }
    try {
      if (value.format === DTC_ENVELOPE_FORMAT_V1 && value.dtcVc) {
        return {...(value as DtcStoredV1), lds: filesOf(value.dtcVc)};
      }
      if (value.format === DTC_ENVELOPE_FORMAT_V0 && value.lds?.SOD) {
        // A card saved by the first test builds: build its DTC-VC from the stored chip files.
        const dtcVc = encodeDtcContentInfo(value.lds);
        const {lds: _lds, format: _format, ...rest} = value;
        return {
          ...(rest as Omit<DtcStoredV1, 'format' | 'dtcVc' | 'dtcVcProfile'>),
          format: DTC_ENVELOPE_FORMAT_V1,
          dtcVc,
          dtcVcProfile: DTC_VC_PROFILE,
          lds: filesOf(dtcVc),
        };
      }
    } catch {
      // Not a well-formed DTC-VC: not a card this codec can show.
    }
    return null;
  },
  toStored({lds: _lds, ...stored}) {
    return stored;
  },
};

function filesOf(dtcVc: string): LdsFiles {
  return decodeDtcContentInfo(dtcVc) as unknown as LdsFiles;
}

/**
 * Whether the stored passport checked out when it was read: every data group matched the SOD
 * and the SOD signature was valid. The CSCA chain is not required yet (no trust list).
 */
export function isDtcDataVerified(envelope: DtcEnvelope | null): boolean {
  const passive = envelope?.derivation.passiveAuth;
  return (
    !!passive &&
    passive.dgHashesValid &&
    passive.sodSignatureValid &&
    passive.dsRevocation !== 'revoked'
  );
}
