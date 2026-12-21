import {DeviceEventEmitter, NativeModules} from 'react-native';

jest.mock('../GlobalVariables', () => ({__AppId: {getValue: () => 'app'}}));
jest.mock('../../machines/openID4VP/openID4VPServices', () => ({
  signatureSuite: 'suite',
}));
const mockJsonLdCanonicalize = jest.fn((data: string) =>
  Promise.resolve(`canonical:${data}`),
);
jest.mock('../openID4VP/OpenID4VPHelper', () => ({
  getWalletConfig: jest.fn(() => Promise.resolve({})),
  jsonLdCanonicalize: mockJsonLdCanonicalize,
}));

const nativeClient = {
  init: jest.fn(),
  addListener: jest.fn(),
  removeListeners: jest.fn(),
  requestCredentialByOffer: jest.fn(),
  sendJsonLdCanonicalizeResultFromJS: jest.fn(),
  notifyCanonicalizationFailureFromJS: jest.fn(),
};
NativeModules.InjiVciClient = nativeClient;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const VciClient = require('./VciClient').default;

function requestByOffer(getTxCode: jest.Mock) {
  return VciClient.getInstance().requestCredentialByOffer(
    'offer',
    getTxCode,
    jest.fn(),
    jest.fn(),
    jest.fn(),
    jest.fn(),
    jest.fn(),
    jest.fn(),
  );
}

describe('VciClient listeners', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('removes its listeners once the download settles', async () => {
    nativeClient.requestCredentialByOffer.mockRejectedValueOnce(
      new Error('failed'),
    );
    jest.spyOn(console, 'error').mockImplementation(jest.fn());

    await expect(requestByOffer(jest.fn())).rejects.toMatchObject({
      message: 'failed',
    });

    expect(DeviceEventEmitter.listenerCount('onRequestTxCode')).toBe(0);
    expect(DeviceEventEmitter.listenerCount('onRequestTokenResponse')).toBe(0);
  });

  it('drops a cancelled download’s listeners when the next download starts', async () => {
    nativeClient.requestCredentialByOffer
      .mockReturnValueOnce(new Promise(jest.fn()))
      .mockResolvedValueOnce(JSON.stringify({credential: {}}));
    const cancelledTxCode = jest.fn();
    const currentTxCode = jest.fn();

    requestByOffer(cancelledTxCode);
    const current = requestByOffer(currentTxCode);
    DeviceEventEmitter.emit('onRequestTxCode', {
      inputMode: 'numeric',
      length: 6,
    });
    await current;

    expect(cancelledTxCode).not.toHaveBeenCalled();
    expect(currentTxCode).toHaveBeenCalledWith('numeric', undefined, 6);
    expect(DeviceEventEmitter.listenerCount('onRequestTxCode')).toBe(0);
  });
});

describe('VciClient JSON-LD canonicalisation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('answers its own requests with their ids, and not the OpenID4VP ones', async () => {
    nativeClient.requestCredentialByOffer.mockReturnValueOnce(
      new Promise(jest.fn()),
    );
    requestByOffer(jest.fn());

    DeviceEventEmitter.emit('onOpenID4VPJsonLdCanonicalize', {
      requestId: 'ovp-1',
      data: 'presentation',
    });
    DeviceEventEmitter.emit('onVciJsonLdCanonicalize', {
      requestId: 'vci-1',
      data: 'issuance',
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockJsonLdCanonicalize).toHaveBeenCalledTimes(1);
    expect(
      nativeClient.sendJsonLdCanonicalizeResultFromJS,
    ).toHaveBeenCalledWith('vci-1', 'canonical:issuance');
  });

  it('reports a failure against the request it belongs to', async () => {
    mockJsonLdCanonicalize.mockRejectedValueOnce(new Error('bad'));
    jest.spyOn(console, 'error').mockImplementation(jest.fn());
    nativeClient.requestCredentialByOffer.mockReturnValueOnce(
      new Promise(jest.fn()),
    );
    requestByOffer(jest.fn());

    DeviceEventEmitter.emit('onVciJsonLdCanonicalize', {
      requestId: 'vci-2',
      data: 'issuance',
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(
      nativeClient.notifyCanonicalizationFailureFromJS,
    ).toHaveBeenCalledWith(
      'vci-2',
      'server_error',
      'An error occurred during JSON-LD canonicalization',
    );
  });
});
