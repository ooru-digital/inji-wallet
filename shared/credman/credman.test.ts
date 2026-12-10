import {cardsForCredman} from './credmanSync';
import {obtainableFromIssuer, parseCredmanAddLink} from './credmanIssuance';
import {VCMetadata} from '../VCMetadata';

jest.mock('../api', () => ({CACHED_API: {}}));

const metadata = (id: string, format: string) =>
  new VCMetadata({
    id,
    requestId: id,
    format,
    credentialType: `${format} card`,
    issuerName: 'Issuer',
  });

describe('cardsForCredman', () => {
  it('sends mdoc and SD-JWT cards and skips ldp_vc and cards without a credential', () => {
    const mdoc = metadata('a', 'mso_mdoc');
    const sdJwt = metadata('b', 'dc+sd-jwt');
    const ldp = metadata('c', 'ldp_vc');
    const empty = metadata('d', 'mso_mdoc');
    const myVcs = {
      [mdoc.getVcKey()]: {verifiableCredential: {credential: 'mdoc-b64'}},
      [sdJwt.getVcKey()]: {verifiableCredential: {credential: 'jwt~d~'}},
      [ldp.getVcKey()]: {verifiableCredential: {credential: {proof: {}}}},
      [empty.getVcKey()]: {verifiableCredential: {}},
    } as any;

    const cards = cardsForCredman([mdoc, sdJwt, ldp, empty], myVcs);

    expect(cards).toEqual([
      {
        id: mdoc.getVcKey(),
        format: 'mso_mdoc',
        credential: 'mdoc-b64',
        title: 'mso_mdoc card',
        subtitle: 'Issuer',
      },
      {
        id: sdJwt.getVcKey(),
        format: 'dc+sd-jwt',
        credential: 'jwt~d~',
        title: 'dc+sd-jwt card',
        subtitle: 'Issuer',
      },
    ]);
  });
});

describe('obtainableFromIssuer', () => {
  const issuer = {
    issuer_id: 'uidai',
    credential_issuer_host: 'https://issuer.example',
    display: [{name: 'UIDAI', language: 'en'}] as any,
  };

  it('lists mdoc and SD-JWT configurations by docType / vct', () => {
    const result = obtainableFromIssuer(issuer, {
      credential_configurations_supported: {
        aadhaar: {
          format: 'mso_mdoc',
          doctype: 'in.gov.uidai.aadhaar.1',
          credential_metadata: {display: [{name: 'Aadhaar', language: 'en'}]},
        },
        pid: {format: 'dc+sd-jwt', vct: 'urn:pid'},
        ldp: {format: 'ldp_vc'},
        broken: {format: 'mso_mdoc'},
      },
    });

    expect(result).toEqual([
      {
        issuerId: 'uidai',
        configurationId: 'aadhaar',
        format: 'mso_mdoc',
        type: 'in.gov.uidai.aadhaar.1',
        name: 'Aadhaar',
        issuerName: 'UIDAI',
      },
      {
        issuerId: 'uidai',
        configurationId: 'pid',
        format: 'dc+sd-jwt',
        type: 'urn:pid',
        name: 'pid',
        issuerName: 'UIDAI',
      },
    ]);
  });

  it('handles missing metadata', () => {
    expect(obtainableFromIssuer(issuer, undefined)).toEqual([]);
  });
});

describe('parseCredmanAddLink', () => {
  it('reads the issuer and configuration', () => {
    expect(
      parseCredmanAddLink(
        'credissuer-credman://add?issuer=Mosip%20Issuer&configuration=mDL+x%2Fy',
      ),
    ).toEqual({issuerId: 'Mosip Issuer', configurationId: 'mDL x/y'});
  });

  it('ignores other links and incomplete ones', () => {
    expect(parseCredmanAddLink('openid-credential-offer://?x=1')).toBeNull();
    expect(parseCredmanAddLink('credissuer-credman://add?issuer=a')).toBeNull();
    expect(parseCredmanAddLink(null)).toBeNull();
  });
});
