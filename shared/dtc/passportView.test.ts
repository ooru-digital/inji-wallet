import {dtcCodec} from './codec/DtcVcCodec';
import {countryName} from './countries';
import {passportView, titleCase} from './passportView';

const NOW = new Date('2026-12-08T10:00:00Z');

const envelope = (overrides: {
  sex?: string | null;
  code?: string;
  chip?: {method: 'CA' | 'AA' | 'NONE'; success: boolean};
  chain?: boolean | null;
}) =>
  dtcCodec.encode({
    read: {
      accessProtocol: 'PACE',
      dataGroups: {COM: 'Y29t', SOD: 'c29k', DG1: 'ZGcx', DG2: 'ZGcy'},
      chipAuthentication: overrides.chip ?? {method: 'AA', success: true},
      readAt: NOW.toISOString(),
    },
    details: {
      documentCode: overrides.code ?? 'P',
      issuingState: 'IND',
      surname: 'KULKARNI',
      givenNames: 'GANESH RAO',
      nationality: 'IND',
      documentNumber: 'Z1234567',
      dateOfBirth: '900512',
      dateOfExpiry: '340211',
      sex: overrides.sex === undefined ? 'MALE' : overrides.sex,
      photo: null,
    },
    passive: {
      dgHashes: {DG1: true, DG2: true},
      dgHashesValid: true,
      sodSignatureValid: true,
      dsChainValid: overrides.chain === undefined ? null : overrides.chain,
      dsCountry: 'IN',
      dsNotAfter: null,
      dsValidNow: true,
      digestAlgorithm: 'SHA-256',
    },
    now: NOW,
  });

describe('passportView', () => {
  it('shows names, countries, type and sex in readable form', () => {
    const view = passportView(envelope({}));
    expect(view).toMatchObject({
      givenNames: 'Ganesh Rao',
      surname: 'Kulkarni',
      fullName: 'Ganesh Rao Kulkarni',
      nationality: 'India',
      issuingCountry: 'India',
      issuingCountryCode: 'IND',
      documentNumber: 'Z1234567',
      documentType: 'passport',
      birthDate: '1990-05-12',
      expiryDate: '2034-02-11',
      sex: 'male',
    });
  });

  it('lists the checks made when the chip was read', () => {
    const view = passportView(envelope({chain: null}));
    expect(view?.checks.map(c => [c.key, c.tone, c.value])).toEqual([
      ['data', 'pass', 'unaltered'],
      ['signature', 'pass', 'valid'],
      ['issuer', 'pending', 'notCheckedYet'],
      ['chip', 'pass', 'genuineAa'],
      ['holder', 'pending', 'notChecked'],
      ['access', 'pass', 'pace'],
    ]);
  });

  it('shows the issuer as revoked, or trusted only once revocation is checked', () => {
    const withPassive = (patch: object) => {
      const stored = envelope({chain: true});
      return {
        ...stored,
        derivation: {
          ...stored.derivation,
          passiveAuth: {...stored.derivation.passiveAuth!, ...patch},
        },
      };
    };
    const issuer = (patch: object) =>
      passportView(withPassive(patch))?.checks.find(c => c.key === 'issuer');
    expect(issuer({dsRevocation: 'good'})).toMatchObject({
      tone: 'pass',
      value: 'trusted',
    });
    expect(issuer({dsRevocation: 'unknown'})).toMatchObject({
      tone: 'pending',
      value: 'trustedRevocationUnknown',
    });
    expect(issuer({dsRevocation: 'revoked'})).toMatchObject({
      tone: 'fail',
      value: 'revoked',
    });
  });

  it('shows the holder face check when the card was made with one', () => {
    const stored = envelope({});
    const withFace = {
      ...stored,
      derivation: {
        ...stored.derivation,
        faceMatch: {
          outcome: 'match' as const,
          liveness: true,
          method: 'biochq' as const,
          checkedAt: '2026-12-09T12:00:00Z',
        },
      },
    };
    expect(
      passportView(withFace)?.checks.find(c => c.key === 'holder'),
    ).toMatchObject({tone: 'pass', value: 'faceMatched'});
  });

  it('reports a failed or missing chip check', () => {
    expect(
      passportView(envelope({chip: {method: 'CA', success: false}}))?.checks[3],
    ).toMatchObject({tone: 'fail', value: 'notConfirmed'});
    expect(
      passportView(envelope({chip: {method: 'NONE', success: false}}))
        ?.checks[3],
    ).toMatchObject({tone: 'pending', value: 'notSupported'});
  });

  it('knows other document types and unstated sex', () => {
    expect(passportView(envelope({code: 'PD'}))?.documentType).toBe(
      'diplomatic',
    );
    expect(passportView(envelope({sex: null}))?.sex).toBe('');
  });

  it('returns null for anything else', () => {
    expect(passportView({credentialSubject: {}})).toBeNull();
  });
});

it('title-cases names', () => {
  expect(titleCase("ANNE-MARIE O'NEIL")).toBe("Anne-Marie O'Neil");
});

it('names countries by ICAO code', () => {
  expect(countryName('IND')).toBe('India');
  expect(countryName('D<<')).toBe('Germany');
  expect(countryName('ZZZ')).toBe('ZZZ');
});

describe('passportView with a re-check', () => {
  it('shows the issuer as trusted when a newer check chained to a trusted CSCA', () => {
    const {stored, recheck} = recheckFixture();
    const before = passportView(stored)!.checks.find(c => c.key === 'issuer');
    const after = passportView(stored, recheck)!.checks.find(
      c => c.key === 'issuer',
    );
    expect(before?.tone).toBe('pending');
    expect(after).toMatchObject({tone: 'pass', value: 'trusted'});
  });
});

function recheckFixture() {
  const stored = envelope({});
  const recheck = {
    ...stored.derivation.passiveAuth!,
    dsChainValid: true,
    dsRevocation: 'good' as const,
  };
  return {stored, recheck};
}
