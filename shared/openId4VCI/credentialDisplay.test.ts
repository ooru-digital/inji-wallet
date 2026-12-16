import {withCredentialDisplay} from './credentialDisplay';

// An issuer on OpenID4VCI 1.0 puts the name and logo under credential_metadata, so the wallet
// showed "VerifiableCredential" instead of the credential's name.
describe('withCredentialDisplay', () => {
  const display = [{name: 'Farmer ID Card', locale: 'en', logo: {uri: 'x'}}];

  it('takes the display from credential_metadata (OpenID4VCI 1.0)', () => {
    const config = {format: 'ldp_vc', credential_metadata: {display}};
    expect(withCredentialDisplay(config).display).toBe(display);
  });

  it('keeps a top-level display as it is', () => {
    const own = [{name: 'Own name', locale: 'en'}];
    const config = {display: own, credential_metadata: {display}};
    expect(withCredentialDisplay(config).display).toBe(own);
  });

  // Review on #122: an empty top-level display counts as absent, in every caller.
  it('takes credential_metadata when the top-level display is empty', () => {
    const config = {display: [], credential_metadata: {display}};
    expect(withCredentialDisplay(config).display).toBe(display);
  });

  it('leaves a configuration with no display anywhere unchanged', () => {
    const config = {format: 'mso_mdoc'};
    expect(withCredentialDisplay(config)).toBe(config);
    expect(withCredentialDisplay(undefined)).toBeUndefined();
  });
});
