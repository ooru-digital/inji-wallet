import {VCFormat} from '../VCFormat';
import {EXPIRED_VC_ERROR_CODE} from '../constants';
import {verifyCredential} from '../vcjs/verifyCredential';
import {dtcCodec} from './codec/DtcVcCodec';

const read = {
  accessProtocol: 'BAC' as const,
  dataGroups: {COM: 'Y29t', SOD: 'c29k', DG1: 'ZGcx', DG2: 'ZGcy'},
  chipAuthentication: {method: 'AA' as const, success: true},
  readAt: '2026-12-08T10:00:00Z',
};
const details = (dateOfExpiry: string) => ({
  documentCode: 'P',
  issuingState: 'UTO',
  surname: 'KULKARNI',
  givenNames: 'GANESH',
  nationality: 'UTO',
  documentNumber: 'Z1234567',
  dateOfBirth: '900512',
  dateOfExpiry,
  sex: null,
  photo: null,
});
const passive = (ok: boolean) => ({
  dgHashes: {DG1: ok, DG2: true},
  dgHashesValid: ok,
  sodSignatureValid: true,
  dsChainValid: null,
  dsCountry: 'UT',
  dsNotAfter: null,
  dsValidNow: true,
  digestAlgorithm: 'SHA-256',
});

describe('verifyCredential for a passport card', () => {
  it('is verified from the checks made when the chip was read', async () => {
    const envelope = dtcCodec.encode({
      read,
      details: details('991231'),
      passive: passive(true),
    });
    const result = await verifyCredential(
      envelope as any,
      VCFormat.icao_dtc_type1,
    );
    expect(result.isVerified).toBe(true);
    expect(result.verificationErrorCode).toBe('');
  });

  it('reports an expired passport as expired, still verified', async () => {
    const envelope = dtcCodec.encode({
      read,
      details: details('200101'),
      passive: passive(true),
    });
    const result = await verifyCredential(
      envelope as any,
      VCFormat.icao_dtc_type1,
    );
    expect(result.isVerified).toBe(true);
    expect(result.verificationErrorCode).toBe(EXPIRED_VC_ERROR_CODE);
  });

  it('is not verified when a data group did not match', async () => {
    const envelope = dtcCodec.encode({
      read,
      details: details('991231'),
      passive: passive(false),
    });
    const result = await verifyCredential(
      envelope as any,
      VCFormat.icao_dtc_type1,
    );
    expect(result.isVerified).toBe(false);
  });
});
