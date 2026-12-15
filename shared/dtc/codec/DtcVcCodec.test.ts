import {decodeDtcContentInfo} from './dtcContentInfo';
import {
  DTC_ENVELOPE_FORMAT_V0,
  DTC_ENVELOPE_FORMAT_V1,
  DTC_VC_PROFILE,
  dtcCodec,
  isDtcDataVerified,
  yymmddToIso,
} from './DtcVcCodec';

const NOW = new Date('2026-12-08T10:00:00Z');

const read = {
  accessProtocol: 'PACE' as const,
  dataGroups: {COM: 'Y29t', SOD: 'c29k', DG1: 'ZGcx', DG2: 'ZGcy'},
  chipAuthentication: {method: 'CA' as const, success: true},
  readAt: NOW.toISOString(),
};
const details = {
  documentCode: 'P',
  issuingState: 'UTO',
  surname: 'KULKARNI',
  givenNames: 'GANESH',
  nationality: 'UTO',
  documentNumber: 'Z1234567<',
  dateOfBirth: '900512',
  dateOfExpiry: '340211',
  sex: 'MALE',
  photo: {mimeType: 'image/jpeg', base64: 'AAAA'},
};
const passive = {
  dgHashes: {DG1: true, DG2: true},
  dgHashesValid: true,
  sodSignatureValid: true,
  dsChainValid: null,
  dsCountry: 'UT',
  dsNotAfter: null,
  dsValidNow: true,
  digestAlgorithm: 'SHA-256',
};

describe('yymmddToIso', () => {
  it('reads birth dates in the past and expiry dates as 20YY', () => {
    expect(yymmddToIso('900512', 'birth', NOW)).toBe('1990-05-12');
    expect(yymmddToIso('100512', 'birth', NOW)).toBe('2010-05-12');
    expect(yymmddToIso('340211', 'expiry', NOW)).toBe('2034-02-11');
    expect(yymmddToIso('bad', 'expiry', NOW)).toBe('');
  });
});

describe('dtcCodec', () => {
  it('round-trips and keeps the chip files and checks', () => {
    const envelope = dtcCodec.encode({read, details, passive, now: NOW});
    expect(envelope.format).toBe(DTC_ENVELOPE_FORMAT_V1);
    expect(envelope.dtcVcProfile).toBe(DTC_VC_PROFILE);
    // The DTC-VC carries SOD, DG1 and DG2 (COM is not part of a DTC-VC).
    const {COM: _com, ...dtcFiles} = read.dataGroups;
    expect(decodeDtcContentInfo(envelope.dtcVc)).toEqual(dtcFiles);
    expect(envelope.lds).toEqual(dtcFiles);
    expect(envelope.credentialSubject).toEqual({
      given_name: 'GANESH',
      family_name: 'KULKARNI',
      nationality: 'UTO',
      issuing_country: 'UTO',
      document_number: 'Z1234567',
      document_code: 'P',
      birth_date: '1990-05-12',
      expiry_date: '2034-02-11',
      sex: 'MALE',
      face: 'data:image/jpeg;base64,AAAA',
    });
    expect(envelope.validUntil).toBe('2034-02-11T23:59:59Z');
    expect(envelope.derivation.chipAuth).toEqual({method: 'CA', success: true});
    expect(dtcCodec.decode(JSON.parse(JSON.stringify(envelope)))).toEqual(
      envelope,
    );
  });

  it('leaves out a JPEG 2000 portrait', () => {
    const envelope = dtcCodec.encode({
      read,
      details: {...details, photo: {mimeType: 'image/jp2', base64: 'AAAA'}},
      passive,
      now: NOW,
    });
    expect(envelope.credentialSubject.face).toBeUndefined();
  });

  it('stores the DTC-VC, not the chip files a second time', () => {
    const envelope = dtcCodec.encode({read, details, passive, now: NOW});
    const stored = JSON.parse(JSON.stringify(dtcCodec.toStored(envelope)));
    expect(stored.lds).toBeUndefined();
    expect(stored.dtcVc).toBe(envelope.dtcVc);
    expect(dtcCodec.decode(stored)).toEqual(envelope);
  });

  it('reads a card stored by the first test builds (v0) as a DTC-VC', () => {
    const v1 = dtcCodec.encode({read, details, passive, now: NOW});
    const v0 = {
      format: DTC_ENVELOPE_FORMAT_V0,
      lds: read.dataGroups,
      derivation: v1.derivation,
      credentialSubject: v1.credentialSubject,
      validUntil: v1.validUntil,
    };
    expect(dtcCodec.decode(v0)).toEqual(v1);
  });

  it('rejects a malformed DTC-VC', () => {
    const v1 = dtcCodec.encode({read, details, passive, now: NOW});
    expect(
      dtcCodec.decode({...dtcCodec.toStored(v1), dtcVc: 'AAAA'}),
    ).toBeNull();
  });

  it('rejects anything that is not a passport envelope', () => {
    expect(dtcCodec.decode(null)).toBeNull();
    expect(dtcCodec.decode({format: 'other'})).toBeNull();
  });
});

describe('isDtcDataVerified', () => {
  it('needs both the hashes and the SOD signature', () => {
    const ok = dtcCodec.encode({read, details, passive, now: NOW});
    expect(isDtcDataVerified(ok)).toBe(true);
    const bad = dtcCodec.encode({
      read,
      details,
      passive: {...passive, sodSignatureValid: false},
      now: NOW,
    });
    expect(isDtcDataVerified(bad)).toBe(false);
    expect(
      isDtcDataVerified(
        dtcCodec.encode({read, details, passive: null, now: NOW}),
      ),
    ).toBe(false);
  });
});
