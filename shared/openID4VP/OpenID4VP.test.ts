import {NativeModules} from 'react-native';

jest.mock('../GlobalVariables', () => ({__AppId: {getValue: () => 'app'}}));
jest.mock('../../components/VC/common/VCUtils', () => ({}));
jest.mock('../constants', () => ({isIOS: () => false}));

const mockLoadWalletConfig = jest.fn();
jest.mock('./OpenID4VPHelper', () => ({
  loadWalletConfig: mockLoadWalletConfig,
  isDcqlFlow: jest.fn(),
  jsonLdCanonicalize: jest.fn(),
}));

const nativeOpenID4VP = {
  initSdk: jest.fn(),
  authenticateVerifier: jest.fn(() => Promise.resolve('{}')),
  sendErrorToVerifier: jest.fn(),
};
NativeModules.InjiOpenID4VP = nativeOpenID4VP;

const fetched = (verifiers: object[]) => ({
  walletConfig: {trusted_verifiers: verifiers},
  trustedVerifiersFetched: true,
});
const fallback = {
  walletConfig: {trusted_verifiers: []},
  trustedVerifiersFetched: false,
};
const verifier = {client_id: 'verifier'};

// A fresh module per test, so each starts without a cached instance.
function loadOpenID4VP() {
  let OpenID4VP: any;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    OpenID4VP = require('./OpenID4VP').default;
  });
  return OpenID4VP;
}

describe('OpenID4VP trusted verifier list', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(jest.fn());
  });

  it('keeps the SDK set up with a fetched list', async () => {
    mockLoadWalletConfig.mockResolvedValue(fetched([verifier]));
    const OpenID4VP = loadOpenID4VP();

    await OpenID4VP.authenticateVerifier('request-1');
    await OpenID4VP.authenticateVerifier('request-2');

    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(1);
    expect(mockLoadWalletConfig).toHaveBeenCalledTimes(1);
  });

  it('sets the SDK up again with the fetched list once the fetch recovers', async () => {
    mockLoadWalletConfig
      .mockResolvedValueOnce(fallback)
      .mockResolvedValueOnce(fetched([verifier]));
    const OpenID4VP = loadOpenID4VP();

    await OpenID4VP.authenticateVerifier('request-1');
    await OpenID4VP.authenticateVerifier('request-2');
    await OpenID4VP.authenticateVerifier('request-3');

    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(2);
    expect(nativeOpenID4VP.initSdk).toHaveBeenLastCalledWith('app', {
      trusted_verifiers: [verifier],
    });
    // Recovered, so the third request reuses the SDK.
    expect(mockLoadWalletConfig).toHaveBeenCalledTimes(2);
  });

  it('keeps trying while the fetch still fails', async () => {
    mockLoadWalletConfig.mockResolvedValue(fallback);
    const OpenID4VP = loadOpenID4VP();

    await OpenID4VP.authenticateVerifier('request-1');
    await OpenID4VP.authenticateVerifier('request-2');

    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(2);
    expect(mockLoadWalletConfig).toHaveBeenCalledTimes(2);
  });

  it('does not set the SDK up again in the middle of a request', async () => {
    mockLoadWalletConfig.mockResolvedValue(fallback);
    const OpenID4VP = loadOpenID4VP();

    await OpenID4VP.authenticateVerifier('request-1');
    await OpenID4VP.sendErrorToVerifier('message', 'code');

    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(1);
  });
});
