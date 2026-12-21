jest.mock('../../shared/vciClient/VciClient', () => ({
  __esModule: true,
  default: {getInstance: () => ({})},
}));
jest.mock('../openID4VP/openID4VPMachine', () => ({
  createOpenID4VPMachine: jest.fn(),
  openID4VPMachine: {},
  OpenID4VPEvents: {},
}));

import {interpret} from 'xstate';
import {waitFor} from 'xstate/lib/waitFor';
import {IssuersMachine} from './IssuersMachine';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

// The offer's issuer used to start as {} and was set only by a trust prompt or a proof request.
// Without either, the next step asked for the metadata of {} ("got an object"), or of an earlier
// download's issuer (credflow-api#5637).
describe('IssuersMachine: the offer download knows its issuer', () => {
  function start(download: (sendBack: any) => Promise<object>) {
    const issuersAsked: unknown[] = [];
    const service = interpret(
      IssuersMachine.withConfig({
        services: {
          downloadCredentialFromOffer: () => (sendBack: any) =>
            download(sendBack) as any,
          cacheIssuerWellknown: (context: any) => {
            issuersAsked.push(context.credentialOfferCredentialIssuer);
            return new Promise(jest.fn());
          },
        },
      }),
    ).start();
    return {service, issuersAsked};
  }

  function scanOffer(service: any) {
    service.send('SCAN_CREDENTIAL_OFFER_QR_CODE');
    service.send({type: 'QR_CODE_SCANNED', data: 'openid-credential-offer://'});
  }

  it('uses the issuer from the download when no trust prompt or proof request came', async () => {
    const {service, issuersAsked} = start(async () => ({
      credential: {credential: {}},
      credentialConfigurationId: 'HealthID',
      credentialIssuer: 'https://issuer.example',
    }));
    scanOffer(service);
    await flush();
    await flush();
    expect(issuersAsked).toEqual(['https://issuer.example']);
    service.stop();
  });

  it('never keeps the issuer of an earlier download', async () => {
    let call = 0;
    const {service, issuersAsked} = start(async sendBack => {
      call++;
      if (call === 1) {
        // The first download hears from issuer A, then fails.
        sendBack({type: 'PROOF_REQUEST', issuer: 'https://a.example'});
        throw new Error('download failed');
      }
      // The second gets no events and doesn't name its issuer.
      return {credential: {credential: {}}, credentialConfigurationId: 'X'};
    });
    scanOffer(service);
    // Each step is checked before the next, so the second scan can't be skipped silently.
    await waitFor(service, state => state.matches('error'), {timeout: 2000});
    service.send('CANCEL');
    service.send('RESET_ERROR');
    expect(service.state.matches('error')).toBe(false);
    scanOffer(service);
    await waitFor(
      service,
      state => state.matches('cachingCredentialOfferIssuerWellknown'),
      {timeout: 2000},
    );
    // The second download's lookup ran once, with the cleared value, not issuer A's.
    expect(issuersAsked).toEqual(['']);
    service.stop();
  });
});
