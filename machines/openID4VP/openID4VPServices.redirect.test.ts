import {openID4VPServices} from './openID4VPServices';

const mockOpenURLInSelectedBrowser = jest.fn();
jest.mock('../../shared/browserUtils', () => ({
  openURLInSelectedBrowser: (url: string) => mockOpenURLInSelectedBrowser(url),
}));
jest.mock('../../shared/openID4VP/OpenID4VP', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('../../shared/vciClient/VciClient', () => ({
  __esModule: true,
  default: {},
}));

const redirectTo = (redirectUri: unknown) =>
  openID4VPServices({}).redirectToVerifier(
    {},
    {
      data: {redirect_uri: redirectUri},
    },
  )();

describe('redirect to the verifier after sharing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(jest.fn());
  });

  it.each(['https://verifier.example/done?id=1', 'http://localhost:3000/done'])(
    'opens the web page %s',
    async uri => {
      await redirectTo(uri);
      expect(mockOpenURLInSelectedBrowser).toHaveBeenCalledWith(uri);
    },
  );

  it.each([
    'intent://scan/#Intent;scheme=zxing;package=com.example;end',
    'tel:+15551234567',
    'sms:+15551234567',
    'file:///data/data/app/secret',
    'content://com.example.provider/data',
    'someapp://action',
    'javascript:alert(1)',
    'not a url',
  ])('does not open %s', async uri => {
    await redirectTo(uri);
    expect(mockOpenURLInSelectedBrowser).not.toHaveBeenCalled();
  });
});
