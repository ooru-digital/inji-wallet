import vcjs from '@digitalcredentials/vc';
import {sha256} from '@noble/hashes/sha256';
import {
  disclosuresMatchDigests,
  hasArrayElementDisclosures,
  verifyCredential,
} from './verifyCredential';
import {isAndroid, isIOS} from '../constants';
import VCVerifier, {RevocationStatus} from '../vcVerifier/VcVerifier';
import {VCFormat} from '../VCFormat';
import {reportError} from '../crashlytics';

jest.mock('@digitalcredentials/vc', () => ({verifyCredential: jest.fn()}));
jest.mock('@digitalcredentials/jsonld', () => ({
  documentLoaders: {xhr: jest.fn()},
}));
jest.mock(
  '../../lib/jsonld-signatures/suites/rsa2018/RsaSignature2018',
  () => ({RsaSignature2018: jest.fn()}),
);
jest.mock(
  '../../lib/jsonld-signatures/suites/ed255192018/Ed25519Signature2018',
  () => ({Ed25519Signature2018: jest.fn()}),
);
jest.mock('../../lib/jsonld-signatures/purposes/AssertionProofPurpose', () => ({
  AssertionProofPurpose: jest.fn(),
}));
jest.mock('../../lib/jsonld-signatures/purposes/PublicKeyProofPurpose', () => ({
  PublicKeyProofPurpose: jest.fn(),
}));
jest.mock('../telemetry/TelemetryUtils', () => ({
  getErrorEventData: jest.fn(),
  sendErrorEvent: jest.fn(),
}));
jest.mock('../telemetry/TelemetryConstants', () => ({
  TelemetryConstants: {ErrorMessage: {}, FlowType: {}, ErrorId: {}},
}));
jest.mock('../commonUtil', () => ({getMosipIdentifier: jest.fn()}));
jest.mock('../crashlytics', () => ({reportError: jest.fn()}));
jest.mock('../constants', () => ({isAndroid: jest.fn(), isIOS: jest.fn()}));
jest.mock('../mdoc/presentment/issuerSigned', () => ({
  readMsoValidUntil: (credential: string) => new Date(credential),
}));

const mockVerifier = {
  getCredentialStatus: jest.fn(),
  getVerificationSummary: jest.fn(),
};
jest.spyOn(VCVerifier, 'getInstance').mockReturnValue(mockVerifier as any);

const ldpVc = (expirationDate?: string) =>
  ({
    credentialSubject: {},
    expirationDate,
    proof: {
      type: 'RsaSignature2018',
      proofPurpose: 'assertionMethod',
      verificationMethod: 'did:example:issuer#key-1',
    },
  } as any);

const PAST = '2020-01-01T00:00:00Z';
const FUTURE = '2999-01-01T00:00:00Z';
const notRevoked = {revocation: {isValid: true}};
const revoked = {revocation: {isValid: false}};

describe('verifyCredential for ldp_vc', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('on iOS', () => {
    beforeEach(() => {
      (isAndroid as jest.Mock).mockReturnValue(false);
      (isIOS as jest.Mock).mockReturnValue(true);
      (vcjs.verifyCredential as jest.Mock).mockResolvedValue({verified: true});
    });

    it('reports a valid credential', async () => {
      mockVerifier.getCredentialStatus.mockResolvedValue(notRevoked);
      expect(await verifyCredential(ldpVc(FUTURE), VCFormat.ldp_vc)).toEqual(
        expect.objectContaining({
          isVerified: true,
          verificationErrorCode: '',
          isRevoked: RevocationStatus.FALSE,
        }),
      );
    });

    it('reports an expired credential as verified with ERR_VC_EXPIRED', async () => {
      mockVerifier.getCredentialStatus.mockResolvedValue(notRevoked);
      expect(await verifyCredential(ldpVc(PAST), VCFormat.ldp_vc)).toEqual(
        expect.objectContaining({
          isVerified: true,
          verificationErrorCode: 'ERR_VC_EXPIRED',
          isRevoked: RevocationStatus.FALSE,
        }),
      );
    });

    it('reports a revoked credential', async () => {
      mockVerifier.getCredentialStatus.mockResolvedValue(revoked);
      expect(await verifyCredential(ldpVc(FUTURE), VCFormat.ldp_vc)).toEqual(
        expect.objectContaining({
          isVerified: true,
          isRevoked: RevocationStatus.TRUE,
        }),
      );
    });

    it('does not report expiry when the signature check fails', async () => {
      (vcjs.verifyCredential as jest.Mock).mockResolvedValue({
        verified: false,
        results: [{error: {name: 'VerificationError'}}],
      });
      expect(await verifyCredential(ldpVc(PAST), VCFormat.ldp_vc)).toEqual(
        expect.objectContaining({
          isVerified: false,
          verificationErrorCode: 'ERR_GENERIC',
        }),
      );
    });
  });

  describe('on Android', () => {
    beforeEach(() => {
      (isAndroid as jest.Mock).mockReturnValue(true);
      (isIOS as jest.Mock).mockReturnValue(false);
    });

    it('passes on the verifier library result for an expired credential', async () => {
      mockVerifier.getVerificationSummary.mockResolvedValue({
        verificationStatus: true,
        verificationMessage: 'VC is expired',
        verificationErrorCode: 'ERR_VC_EXPIRED',
        credentialStatus: notRevoked,
      });
      expect(await verifyCredential(ldpVc(PAST), VCFormat.ldp_vc)).toEqual(
        expect.objectContaining({
          isVerified: true,
          verificationErrorCode: 'ERR_VC_EXPIRED',
          isRevoked: RevocationStatus.FALSE,
        }),
      );
      expect(vcjs.verifyCredential).not.toHaveBeenCalled();
    });

    it('passes on the verifier library result for a revoked credential', async () => {
      mockVerifier.getVerificationSummary.mockResolvedValue({
        verificationStatus: true,
        verificationMessage: '',
        verificationErrorCode: '',
        credentialStatus: revoked,
      });
      expect(await verifyCredential(ldpVc(FUTURE), VCFormat.ldp_vc)).toEqual(
        expect.objectContaining({
          isVerified: true,
          isRevoked: RevocationStatus.TRUE,
        }),
      );
    });
  });
});

describe('verifyCredential reporting to Crashlytics', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('on iOS', () => {
    beforeEach(() => {
      (isAndroid as jest.Mock).mockReturnValue(false);
      (isIOS as jest.Mock).mockReturnValue(true);
      mockVerifier.getCredentialStatus.mockResolvedValue(notRevoked);
    });

    it('does not report a credential that verifies, even an expired or revoked one', async () => {
      (vcjs.verifyCredential as jest.Mock).mockResolvedValue({verified: true});
      await verifyCredential(ldpVc(PAST), VCFormat.ldp_vc);
      mockVerifier.getCredentialStatus.mockResolvedValue(revoked);
      await verifyCredential(ldpVc(FUTURE), VCFormat.ldp_vc);

      expect(reportError).not.toHaveBeenCalled();
    });

    it('reports a failed signature check by its error code', async () => {
      (vcjs.verifyCredential as jest.Mock).mockResolvedValue({
        verified: false,
        results: [{error: {name: 'VerificationError'}}],
      });
      await verifyCredential(ldpVc(FUTURE), VCFormat.ldp_vc);

      expect(reportError).toHaveBeenCalledWith(
        new Error('Credential verification failed: ERR_GENERIC'),
        'Credential verification (ldp_vc)',
      );
    });

    it('does not report a failure caused by the network', async () => {
      (vcjs.verifyCredential as jest.Mock).mockResolvedValue({
        verified: false,
        results: [{error: {name: 'jsonld.InvalidUrl'}}],
      });
      await verifyCredential(ldpVc(FUTURE), VCFormat.ldp_vc);

      expect(reportError).not.toHaveBeenCalled();
    });

    it('reports an exception thrown while verifying', async () => {
      const error = new Error('suite failed');
      (vcjs.verifyCredential as jest.Mock).mockRejectedValue(error);
      await verifyCredential(ldpVc(FUTURE), VCFormat.ldp_vc);

      expect(reportError).toHaveBeenCalledWith(
        error,
        'Credential verification threw (ldp_vc)',
      );
    });
  });

  describe('on Android', () => {
    beforeEach(() => {
      (isAndroid as jest.Mock).mockReturnValue(true);
      (isIOS as jest.Mock).mockReturnValue(false);
    });

    it("reports the error code, never the verifier's message, which can quote the credential", async () => {
      mockVerifier.getVerificationSummary.mockResolvedValue({
        verificationStatus: false,
        verificationMessage: 'Invalid field: credentialSubject.fullName',
        verificationErrorCode: 'ERR_INVALID_FIELD',
        credentialStatus: notRevoked,
      });
      await verifyCredential(ldpVc(FUTURE), VCFormat.ldp_vc);

      expect(reportError).toHaveBeenCalledWith(
        new Error('Credential verification failed: ERR_INVALID_FIELD'),
        'Credential verification (ldp_vc)',
      );
    });
  });
});

describe('verifyCredential for formats the verifiers skip', () => {
  // The mocked mdoc reader treats the encoded credential as its expiry date.
  const storedMdoc = (validUntil: string) => ({credential: validUntil});
  const storedSdJwt = (exp: string) => ({
    credential: 'header.payload.signature',
    processedCredential: {
      fullResolvedPayload: {exp: new Date(exp).getTime() / 1000},
    },
  });

  beforeEach(() => jest.clearAllMocks());

  describe.each([
    ['Android', true],
    ['iOS', false],
  ])('on %s', (_platform, android) => {
    beforeEach(() => {
      (isAndroid as jest.Mock).mockReturnValue(android);
      (isIOS as jest.Mock).mockReturnValue(!android);
    });

    it('reports an expired mdoc as verified with ERR_VC_EXPIRED', async () => {
      const stored = storedMdoc(PAST);
      expect(
        await verifyCredential(
          stored.credential as any,
          VCFormat.mso_mdoc,
          stored,
        ),
      ).toEqual(
        expect.objectContaining({
          isVerified: true,
          verificationErrorCode: 'ERR_VC_EXPIRED',
        }),
      );
    });

    it('reports a valid mdoc without an error', async () => {
      const stored = storedMdoc(FUTURE);
      expect(
        await verifyCredential(
          stored.credential as any,
          VCFormat.mso_mdoc,
          stored,
        ),
      ).toEqual(
        expect.objectContaining({isVerified: true, verificationErrorCode: ''}),
      );
    });
  });

  describe('on iOS', () => {
    beforeEach(() => {
      (isAndroid as jest.Mock).mockReturnValue(false);
      (isIOS as jest.Mock).mockReturnValue(true);
    });

    it('reads SD-JWT expiry from the stored wrapper', async () => {
      const stored = storedSdJwt(PAST);
      expect(
        await verifyCredential(
          stored.credential as any,
          VCFormat.dc_sd_jwt,
          stored,
        ),
      ).toEqual(
        expect.objectContaining({
          isVerified: true,
          verificationErrorCode: 'ERR_VC_EXPIRED',
        }),
      );
    });

    it('reports a valid SD-JWT without an error', async () => {
      const stored = storedSdJwt(FUTURE);
      expect(
        await verifyCredential(
          stored.credential as any,
          VCFormat.vc_sd_jwt,
          stored,
        ),
      ).toEqual(
        expect.objectContaining({isVerified: true, verificationErrorCode: ''}),
      );
    });
  });
});

describe('SD-JWTs with array-element disclosures', () => {
  const b64 = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const digestOf = (disclosure: string) =>
    Buffer.from(sha256(disclosure)).toString('base64url');

  // nationalities: [{"...": <DE>}], disclosed as an object property whose value holds the
  // array-element digest, as in the OIDF suite's PID.
  const nationalityDe = b64(['salt-de', 'DE']);
  const nationalities = b64([
    'salt-n',
    'nationalities',
    [{'...': digestOf(nationalityDe)}],
  ]);
  const givenName = b64(['salt-g', 'given_name', 'Erika']);
  const issuerJwt = (sd: string[]) =>
    `${b64({alg: 'ES256'})}.${b64({_sd: sd, exp: 32503680000})}.sig`;
  const sdJwt = (jwt: string, ...disclosures: string[]) =>
    [jwt, ...disclosures, ''].join('~');

  const arrayJwt = issuerJwt([digestOf(nationalities)]);
  const withArrayDisclosure = sdJwt(arrayJwt, nationalities, nationalityDe);
  const withoutArrayDisclosure = sdJwt(
    issuerJwt([digestOf(givenName)]),
    givenName,
  );
  // A disclosure the issuer never signed a digest for, added to a credential that has an array
  // element.
  const withForgedDisclosure = sdJwt(
    arrayJwt,
    nationalities,
    nationalityDe,
    b64(['salt-x', 'is_admin', true]),
  );

  describe('hasArrayElementDisclosures', () => {
    it('finds a {"...": digest} element inside a disclosure', () => {
      expect(hasArrayElementDisclosures(withArrayDisclosure)).toBe(true);
    });

    it('finds a {"...": digest} element in the issuer payload', () => {
      const payload = b64({nationalities: [{'...': 'digest-2'}, 'DE']});
      expect(hasArrayElementDisclosures(`h.${payload}.s~`)).toBe(true);
    });

    it('is false for ordinary disclosures and for anything unparseable', () => {
      expect(hasArrayElementDisclosures(withoutArrayDisclosure)).toBe(false);
      expect(hasArrayElementDisclosures('not an sd-jwt')).toBe(false);
    });
  });

  describe('disclosuresMatchDigests', () => {
    it('accepts disclosures referenced from _sd and from array elements', () => {
      expect(disclosuresMatchDigests(withArrayDisclosure)).toBe(true);
      expect(disclosuresMatchDigests(withoutArrayDisclosure)).toBe(true);
    });

    it('rejects a disclosure whose digest the issuer never signed', () => {
      expect(disclosuresMatchDigests(withForgedDisclosure)).toBe(false);
    });

    it('rejects a repeated disclosure', () => {
      expect(
        disclosuresMatchDigests(
          sdJwt(arrayJwt, nationalities, nationalityDe, nationalityDe),
        ),
      ).toBe(false);
    });

    it('rejects a hash algorithm other than sha-256, and anything unparseable', () => {
      const jwt = `${b64({alg: 'ES256'})}.${b64({
        _sd: [digestOf(givenName)],
        _sd_alg: 'sha-512',
      })}.sig`;
      expect(disclosuresMatchDigests(sdJwt(jwt, givenName))).toBe(false);
      expect(disclosuresMatchDigests('not an sd-jwt')).toBe(false);
    });
  });

  describe('on Android', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      (isAndroid as jest.Mock).mockReturnValue(true);
      (isIOS as jest.Mock).mockReturnValue(false);
    });

    const result = (verificationStatus: boolean, verificationErrorCode = '') => ({
      verificationStatus,
      verificationMessage: '',
      verificationErrorCode,
      credentialStatus: notRevoked,
    });
    const rejectedWith = (verificationErrorCode: string) =>
      mockVerifier.getVerificationSummary.mockResolvedValue(
        result(false, verificationErrorCode),
      );
    const stored = (credential: string) => ({
      credential,
      processedCredential: {fullResolvedPayload: {exp: 32503680000}},
    });

    it('re-verifies the issuer JWT alone when only the array-element disclosure failed (debug builds)', async () => {
      mockVerifier.getVerificationSummary
        .mockResolvedValueOnce(result(false, 'ERR_INVALID_DISCLOSURE'))
        .mockResolvedValueOnce(result(true));
      expect(
        await verifyCredential(
          withArrayDisclosure as any,
          VCFormat.dc_sd_jwt,
          stored(withArrayDisclosure),
        ),
      ).toEqual(
        expect.objectContaining({isVerified: true, verificationErrorCode: ''}),
      );
      expect(mockVerifier.getVerificationSummary).toHaveBeenLastCalledWith(
        `${arrayJwt}~`,
        VCFormat.dc_sd_jwt,
      );
      expect(reportError).not.toHaveBeenCalled();
    });

    it('fails when the issuer JWT signature does not verify', async () => {
      mockVerifier.getVerificationSummary
        .mockResolvedValueOnce(result(false, 'ERR_INVALID_DISCLOSURE'))
        .mockResolvedValueOnce(
          result(false, 'ERR_SIGNATURE_VERIFICATION_FAILED'),
        );
      expect(
        await verifyCredential(
          withArrayDisclosure as any,
          VCFormat.dc_sd_jwt,
          stored(withArrayDisclosure),
        ),
      ).toEqual(expect.objectContaining({isVerified: false}));
    });

    it('fails a forged disclosure without re-verifying', async () => {
      rejectedWith('ERR_INVALID_DISCLOSURE');
      expect(
        await verifyCredential(
          withForgedDisclosure as any,
          VCFormat.dc_sd_jwt,
          stored(withForgedDisclosure),
        ),
      ).toEqual(expect.objectContaining({isVerified: false}));
      expect(mockVerifier.getVerificationSummary).toHaveBeenCalledTimes(1);
    });

    it('still fails one without array-element disclosures', async () => {
      rejectedWith('ERR_INVALID_DISCLOSURE');
      expect(
        await verifyCredential(
          withoutArrayDisclosure as any,
          VCFormat.dc_sd_jwt,
          stored(withoutArrayDisclosure),
        ),
      ).toEqual(expect.objectContaining({isVerified: false}));
    });

    it('still fails one rejected for another reason', async () => {
      rejectedWith('ERR_SIGNATURE_VERIFICATION_FAILED');
      expect(
        await verifyCredential(
          withArrayDisclosure as any,
          VCFormat.dc_sd_jwt,
          stored(withArrayDisclosure),
        ),
      ).toEqual(expect.objectContaining({isVerified: false}));
    });
  });
});
