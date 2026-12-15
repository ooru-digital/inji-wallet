import {countryName} from './countries';
import type {PassiveAuthCheck} from '../../modules/passportReader/types';
import {DtcEnvelope, dtcCodec} from './codec/DtcVcCodec';

export type PassportCheckTone = 'pass' | 'fail' | 'pending';

export type PassportCheck = {
  /** i18n key under Dtc:view.checks. */
  key: 'data' | 'signature' | 'issuer' | 'chip' | 'holder' | 'access';
  tone: PassportCheckTone;
  /** i18n key under Dtc:view.values, with its parameters. */
  value: string;
  params?: Record<string, string>;
};

/** What a passport card shows, already in display form. */
export type PassportView = {
  givenNames: string;
  surname: string;
  fullName: string;
  nationality: string;
  issuingCountry: string;
  issuingCountryCode: string;
  documentNumber: string;
  /** i18n key under Dtc:view.documentTypes. */
  documentType: string;
  birthDate: string;
  expiryDate: string;
  /** i18n key under Dtc:view.sex, or '' when not stated. */
  sex: string;
  readAt: string;
  checks: PassportCheck[];
};

/** "GANESH KUMAR" → "Ganesh Kumar". Names are stored as on the chip; this is only for display. */
export function titleCase(value: string): string {
  return value
    .toLowerCase()
    .split(/(\s+|-|')/)
    .map(part => (part.length ? part[0].toUpperCase() + part.slice(1) : part))
    .join('');
}

function sexKey(value: string | undefined): string {
  const v = (value ?? '').toUpperCase();
  if (v === 'M' || v === 'MALE') return 'male';
  if (v === 'F' || v === 'FEMALE') return 'female';
  if (v === 'X' || v === 'UNSPECIFIED' || v === 'UNKNOWN') return 'unspecified';
  return '';
}

function documentTypeKey(code: string | undefined): string {
  switch ((code ?? '').replace(/</g, '').toUpperCase()) {
    case 'PD':
      return 'diplomatic';
    case 'PS':
      return 'service';
    case 'PO':
      return 'official';
    case 'PE':
      return 'emergency';
    default:
      return 'passport';
  }
}

export function passportChecks(envelope: DtcEnvelope): PassportCheck[] {
  const face = envelope.derivation.faceMatch;
  const passive = envelope.derivation.passiveAuth;
  const chip = envelope.derivation.chipAuth;
  return [
    {
      key: 'data',
      tone: passive?.dgHashesValid ? 'pass' : 'fail',
      value: passive?.dgHashesValid ? 'unaltered' : 'altered',
    },
    {
      key: 'signature',
      tone: passive?.sodSignatureValid ? 'pass' : 'fail',
      value: passive?.sodSignatureValid ? 'valid' : 'invalid',
    },
    {
      key: 'issuer',
      tone:
        passive?.dsRevocation === 'revoked' || passive?.dsChainValid === false
          ? 'fail'
          : passive?.dsChainValid === true
          ? passive.dsRevocation === 'good'
            ? 'pass'
            : 'pending'
          : 'pending',
      value:
        passive?.dsRevocation === 'revoked'
          ? 'revoked'
          : passive?.dsChainValid === true
          ? passive.dsRevocation === 'good'
            ? 'trusted'
            : 'trustedRevocationUnknown'
          : passive?.dsChainValid === false
          ? 'untrusted'
          : 'notCheckedYet',
    },
    {
      key: 'chip',
      tone: chip.method === 'NONE' ? 'pending' : chip.success ? 'pass' : 'fail',
      value:
        chip.method === 'NONE'
          ? 'notSupported'
          : chip.success
          ? chip.method === 'CA'
            ? 'genuineCa'
            : 'genuineAa'
          : 'notConfirmed',
    },
    {
      key: 'holder',
      tone: face?.outcome === 'match' ? 'pass' : 'pending',
      value: face?.outcome === 'match' ? 'faceMatched' : 'notChecked',
    },
    {
      key: 'access',
      tone: 'pass',
      value: envelope.derivation.accessProtocol === 'PACE' ? 'pace' : 'bac',
    },
  ];
}

/**
 * The display model of a stored passport, or null if the stored data isn't a passport card.
 * [recheck] is a newer passive authentication of the stored chip files (e.g. against a trust list
 * added after the card was saved); it replaces the stored result for display.
 */
export function passportView(
  stored: unknown,
  recheck?: PassiveAuthCheck | null,
): PassportView | null {
  const decoded = dtcCodec.decode(stored);
  if (!decoded) {
    return null;
  }
  const envelope: DtcEnvelope = recheck
    ? {...decoded, derivation: {...decoded.derivation, passiveAuth: recheck}}
    : decoded;
  const s = envelope.credentialSubject;
  const givenNames = titleCase(s.given_name ?? '');
  const surname = titleCase(s.family_name ?? '');
  return {
    givenNames,
    surname,
    fullName: [givenNames, surname].filter(Boolean).join(' '),
    nationality: countryName(s.nationality),
    issuingCountry: countryName(s.issuing_country),
    issuingCountryCode: (s.issuing_country ?? '').replace(/</g, ''),
    documentNumber: s.document_number ?? '',
    documentType: documentTypeKey(s.document_code),
    birthDate: s.birth_date ?? '',
    expiryDate: s.expiry_date ?? '',
    sex: sexKey(s.sex),
    readAt: envelope.derivation.derivedAt,
    checks: passportChecks(envelope),
  };
}
