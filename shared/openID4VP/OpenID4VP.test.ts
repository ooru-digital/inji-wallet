import {NativeModules} from 'react-native';

jest.mock('../GlobalVariables', () => ({__AppId: {getValue: () => 'app'}}));
jest.mock('../../components/VC/common/VCUtils', () => ({}));
const mockIsIOS = jest.fn(() => false);
jest.mock('../constants', () => ({isIOS: () => mockIsIOS()}));
jest.mock('../VCMetadata', () => ({
  getVcKey: (vc: {vcMetadata: {id: string}}) => vc.vcMetadata.id,
  VCMetadata: {
    fromVcMetadataString: (metadata: {id: string}) => ({
      getVcKey: () => metadata.id,
    }),
  },
}));

const mockLoadWalletConfig = jest.fn();
const mockIsDcqlFlow = jest.fn(() => false);
const mockJsonLdCanonicalize = jest.fn((data: string) =>
  Promise.resolve(`canonical:${data}`),
);
jest.mock('./OpenID4VPHelper', () => ({
  loadWalletConfig: mockLoadWalletConfig,
  isDcqlFlow: (request: unknown) => mockIsDcqlFlow(request),
  jsonLdCanonicalize: mockJsonLdCanonicalize,
  claimPathPointersToJsonPath: (path: Array<string | number | null>) =>
    path.filter(token => typeof token === 'string').join('.'),
}));

const mockFilterMdocCredentialForSharing = jest.fn(
  (_credential: string, claims: string[]) => `filtered:${claims.join(',')}`,
);
jest.mock('./mdocDisclosures', () => ({
  filterMdocCredentialForSharing: (credential: string, claims: string[]) =>
    mockFilterMdocCredentialForSharing(credential, claims),
}));

const mockJsonLdExpand = jest.fn();
jest.mock('../Utils', () => ({
  ...jest.requireActual('../Utils'),
  jsonLdExpand: (data: unknown) => mockJsonLdExpand(data),
}));

const nativeOpenID4VP = {
  initSdk: jest.fn(),
  authenticateVerifier: jest.fn(() => Promise.resolve('{}')),
  sendErrorToVerifier: jest.fn(),
  sendJsonLdCanonicalizeResultFromJS: jest.fn(),
  notifyCanonicalizationFailureFromJS: jest.fn(),
  sendJsonLdExpandResultFromJS: jest.fn(),
  notifyJsonLdExpansionFailureFromJS: jest.fn(),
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

  it('reloads the wallet config per request, and keeps the SDK while it is unchanged', async () => {
    mockLoadWalletConfig.mockResolvedValue(fetched([verifier]));
    const OpenID4VP = loadOpenID4VP();

    await OpenID4VP.authenticateVerifier('request-1');
    await OpenID4VP.authenticateVerifier('request-2');

    expect(mockLoadWalletConfig).toHaveBeenCalledTimes(2);
    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(1);
  });

  it('picks up a verifier added to the list after the first request', async () => {
    const added = {client_id: 'added-verifier'};
    mockLoadWalletConfig
      .mockResolvedValueOnce(fetched([verifier]))
      .mockResolvedValueOnce(fetched([verifier, added]));
    const OpenID4VP = loadOpenID4VP();

    await OpenID4VP.authenticateVerifier('request-1');
    await OpenID4VP.authenticateVerifier('request-2');

    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(2);
    expect(nativeOpenID4VP.initSdk).toHaveBeenLastCalledWith('app', {
      trusted_verifiers: [verifier, added],
    });
  });

  it('sets the SDK up with the fetched list once the fetch recovers', async () => {
    mockLoadWalletConfig
      .mockResolvedValueOnce(fallback)
      .mockResolvedValueOnce(fetched([verifier]));
    const OpenID4VP = loadOpenID4VP();

    await OpenID4VP.authenticateVerifier('request-1');
    await OpenID4VP.authenticateVerifier('request-2');

    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(2);
    expect(nativeOpenID4VP.initSdk).toHaveBeenLastCalledWith('app', {
      trusted_verifiers: [verifier],
    });
  });

  it('reports a failed fetch, instead of rejecting every verifier, when verifiers are validated', async () => {
    mockLoadWalletConfig.mockResolvedValue({
      walletConfig: {trusted_verifiers: [], validate_trusted_verifier: true},
      trustedVerifiersFetched: false,
    });
    const OpenID4VP = loadOpenID4VP();

    await expect(
      OpenID4VP.authenticateVerifier('request-1'),
    ).rejects.toMatchObject({
      code: 'api error - could not fetch the trusted verifiers',
    });
    expect(nativeOpenID4VP.initSdk).not.toHaveBeenCalled();
    expect(nativeOpenID4VP.authenticateVerifier).not.toHaveBeenCalled();
  });

  it('sets one SDK up for two concurrent first requests', async () => {
    mockLoadWalletConfig.mockResolvedValue(fetched([verifier]));
    const OpenID4VP = loadOpenID4VP();

    await Promise.all([
      OpenID4VP.authenticateVerifier('request-1'),
      OpenID4VP.authenticateVerifier('request-2'),
    ]);

    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(1);
    expect(nativeOpenID4VP.authenticateVerifier).toHaveBeenCalledTimes(2);
  });

  it('does not reload the config in the middle of a request', async () => {
    mockLoadWalletConfig.mockResolvedValue(fallback);
    const OpenID4VP = loadOpenID4VP();

    await OpenID4VP.authenticateVerifier('request-1');
    await OpenID4VP.sendErrorToVerifier('message', 'code');

    expect(mockLoadWalletConfig).toHaveBeenCalledTimes(1);
    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(1);
  });
});

describe('OpenID4VP SDK setup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(jest.fn());
  });

  it('does not keep an instance whose SDK failed to set up, and tries again', async () => {
    mockLoadWalletConfig.mockResolvedValue(fetched([verifier]));
    nativeOpenID4VP.initSdk.mockRejectedValueOnce(new Error('bad config'));
    const OpenID4VP = loadOpenID4VP();

    await expect(OpenID4VP.authenticateVerifier('request-1')).rejects.toThrow(
      'bad config',
    );
    expect(nativeOpenID4VP.authenticateVerifier).not.toHaveBeenCalled();

    await OpenID4VP.authenticateVerifier('request-2');
    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(2);
    expect(nativeOpenID4VP.authenticateVerifier).toHaveBeenCalledTimes(1);
  });

  it('drops the instance when setting the SDK up again fails', async () => {
    mockLoadWalletConfig.mockResolvedValue(fallback);
    const OpenID4VP = loadOpenID4VP();
    await OpenID4VP.authenticateVerifier('request-1');

    mockLoadWalletConfig.mockResolvedValue(fetched([verifier]));
    nativeOpenID4VP.initSdk.mockRejectedValueOnce(new Error('bad config'));
    await expect(OpenID4VP.authenticateVerifier('request-2')).rejects.toThrow(
      'bad config',
    );

    // The same config as the failed attempt is set up again, as nothing is kept from it.
    await OpenID4VP.authenticateVerifier('request-3');
    expect(nativeOpenID4VP.initSdk).toHaveBeenCalledTimes(3);
    expect(nativeOpenID4VP.authenticateVerifier).toHaveBeenCalledTimes(2);
  });
});

describe('OpenID4VP presentation definition matching', () => {
  const ldpFormat = {ldp_vc: {proof_type: ['Ed25519Signature2020']}};
  const card = (id: string, subject: object) => ({
    format: 'ldp_vc',
    vcMetadata: {id},
    verifiableCredential: {
      credential: {
        proof: {type: 'Ed25519Signature2020'},
        credentialSubject: subject,
      },
    },
  });
  const descriptor = (id: string, claim: string, group?: string[]) => ({
    id,
    format: ldpFormat,
    group,
    constraints: {fields: [{path: [`$.credentialSubject.${claim}`]}]},
  });
  const nameCard = card('name-card', {name: 'Ada'});

  async function match(presentationDefinition: object, cards: object[]) {
    const OpenID4VP = loadOpenID4VP();
    return OpenID4VP.getMatchingCredentials(
      {presentation_definition: presentationDefinition},
      cards,
    );
  }

  it('fails when a required descriptor has no match', async () => {
    const result = await match(
      {
        input_descriptors: [
          descriptor('name', 'name'),
          descriptor('degree', 'degree'),
        ],
      },
      [nameCard],
    );

    expect(Object.keys(result.matchingVCs)).toEqual(['name']);
    expect(result.success).toBe(false);
  });

  it('succeeds when every descriptor has a match', async () => {
    const result = await match(
      {
        input_descriptors: [
          descriptor('name', 'name'),
          descriptor('degree', 'degree'),
        ],
      },
      [nameCard, card('degree-card', {degree: 'BSc'})],
    );

    expect(result.success).toBe(true);
  });

  it('checks the claims when no format is named', async () => {
    const byName = {
      input_descriptors: [
        {
          id: 'name',
          constraints: {fields: [{path: ['$.credentialSubject.name']}]},
        },
      ],
    };

    const withName = await match(byName, [nameCard]);
    expect(withName.success).toBe(true);
    expect(withName.matchingVCs.name).toHaveLength(1);

    const withoutName = await match(byName, [
      card('degree-card', {degree: 'BSc'}),
    ]);
    expect(withoutName.success).toBe(false);
  });

  it('still requires a named format and the claims to match', async () => {
    const otherFormat = {
      input_descriptors: [
        {
          ...descriptor('name', 'name'),
          format: {mso_mdoc: {alg: ['ES256']}},
        },
      ],
    };
    expect((await match(otherFormat, [nameCard])).success).toBe(false);

    const wrongClaim = {input_descriptors: [descriptor('degree', 'degree')]};
    expect((await match(wrongClaim, [nameCard])).success).toBe(false);
  });

  it('applies a pick rule to its group', async () => {
    const definition = (count: number) => ({
      submission_requirements: [{rule: 'pick', from: 'A', count}],
      input_descriptors: [
        descriptor('name', 'name', ['A']),
        descriptor('degree', 'degree', ['A']),
      ],
    });

    expect((await match(definition(1), [nameCard])).success).toBe(true);
    expect((await match(definition(2), [nameCard])).success).toBe(false);
  });

  it('applies an all rule to its group only', async () => {
    const result = await match(
      {
        submission_requirements: [{rule: 'all', from: 'A'}],
        input_descriptors: [
          descriptor('name', 'name', ['A']),
          descriptor('degree', 'degree', ['B']),
        ],
      },
      [nameCard],
    );

    expect(result.success).toBe(true);
  });

  it('applies nested requirements', async () => {
    const result = await match(
      {
        submission_requirements: [
          {
            rule: 'pick',
            count: 1,
            from_nested: [
              {rule: 'all', from: 'A'},
              {rule: 'all', from: 'B'},
            ],
          },
          {rule: 'all', from: 'B'},
        ],
        input_descriptors: [
          descriptor('name', 'name', ['A']),
          descriptor('degree', 'degree', ['B']),
        ],
      },
      [nameCard],
    );

    // The nested pick holds through group A, but the second requirement needs group B.
    expect(result.success).toBe(false);
  });
});

describe('OpenID4VP JSON-LD canonicalisation on iOS', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsIOS.mockReturnValue(true);
    mockLoadWalletConfig.mockResolvedValue(fetched([]));
  });

  afterEach(() => {
    mockIsIOS.mockReturnValue(false);
  });

  it('answers its own requests with their ids, and not the VCI ones', async () => {
    // The module and the event emitter it subscribes to, from the same isolated registry.
    let OpenID4VP: any;
    let events: any;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      OpenID4VP = require('./OpenID4VP').default;
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      events = require('react-native').DeviceEventEmitter;
    });
    // A failed setup is retried without adding the listeners a second time.
    nativeOpenID4VP.initSdk.mockRejectedValueOnce(new Error('bad config'));
    await expect(OpenID4VP.authenticateVerifier('request')).rejects.toThrow();
    await OpenID4VP.authenticateVerifier('request');

    events.emit('onVciJsonLdCanonicalize', {
      requestId: 'vci-1',
      data: 'issuance',
    });
    events.emit('onOpenID4VPJsonLdCanonicalize', {
      requestId: 'ovp-1',
      data: 'presentation',
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockJsonLdCanonicalize).toHaveBeenCalledTimes(1);
    expect(
      nativeOpenID4VP.sendJsonLdCanonicalizeResultFromJS,
    ).toHaveBeenCalledWith('ovp-1', 'canonical:presentation');
  });

  it('answers each expansion request with its id, and reports failures for that id', async () => {
    let OpenID4VP: any;
    let events: any;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      OpenID4VP = require('./OpenID4VP').default;
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      events = require('react-native').DeviceEventEmitter;
    });
    await OpenID4VP.authenticateVerifier('request');

    mockJsonLdExpand
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('bad context'));
    events.emit('onJsonLdExpand', {requestId: 'expand-1', data: {}});
    await new Promise(resolve => setTimeout(resolve, 0));
    events.emit('onJsonLdExpand', {requestId: 'expand-2', data: {}});
    await new Promise(resolve => setTimeout(resolve, 0));

    // An empty expansion is passed on as is; native treats it as a credential with no types.
    expect(nativeOpenID4VP.sendJsonLdExpandResultFromJS).toHaveBeenCalledWith(
      'expand-1',
      [],
    );
    expect(
      nativeOpenID4VP.notifyJsonLdExpansionFailureFromJS,
    ).toHaveBeenCalledWith(
      'expand-2',
      'server_error',
      'An error occurred during JSON-LD expansion',
    );
  });
});

describe('OpenID4VP disclosures for selected credentials', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockIsDcqlFlow.mockReturnValue(false);
  });

  it('shares a card with only the claims of the request it was selected for', async () => {
    mockIsDcqlFlow.mockReturnValue(true);
    const OpenID4VP = loadOpenID4VP();
    const shareSdJwt = jest
      .spyOn(OpenID4VP as any, 'processSdJwtVcForSharing')
      .mockImplementation((_vc: unknown, disclosures: unknown) => disclosures);
    const card = {
      vcMetadata: {id: 'A', format: 'dc+sd-jwt'},
      verifiableCredential: {credential: 'sd-jwt'},
    };

    const shared = await OpenID4VP.prepareCredentialsForVPSharing(
      {dcql_query: {}},
      {q1: [card], q2: [card]},
      {q1: {A: ['name']}, q2: {A: ['address']}},
    );

    expect(shareSdJwt).toHaveBeenCalledTimes(2);
    expect(shared.q1[0].credential).toEqual(['name']);
    expect(shared.q2[0].credential).toEqual(['address']);
  });

  it('shares an mdoc card with only the claims the DCQL query asked for', async () => {
    mockIsDcqlFlow.mockReturnValue(true);
    const OpenID4VP = loadOpenID4VP();
    const card = {
      vcMetadata: {id: 'A', format: 'mso_mdoc'},
      verifiableCredential: {credential: 'mdoc'},
    };

    const shared = await OpenID4VP.prepareCredentialsForVPSharing(
      {dcql_query: {}},
      {q1: [card]},
      {q1: {A: ['ns.family_name', 'ns.given_name']}},
    );

    expect(mockFilterMdocCredentialForSharing).toHaveBeenCalledWith('mdoc', [
      'ns.family_name',
      'ns.given_name',
    ]);
    expect(shared.q1[0].credential).toBe(
      'filtered:ns.family_name,ns.given_name',
    );
  });

  it('shares an mdoc card unchanged for a presentation definition request', async () => {
    const OpenID4VP = loadOpenID4VP();
    mockFilterMdocCredentialForSharing.mockClear();
    const card = {
      vcMetadata: {id: 'A', format: 'mso_mdoc'},
      verifiableCredential: {credential: 'mdoc'},
    };

    const shared = await OpenID4VP.prepareCredentialsForVPSharing(
      {presentation_definition: {}},
      {d1: [card]},
      {d1: {A: ['name']}},
    );

    expect(mockFilterMdocCredentialForSharing).not.toHaveBeenCalled();
    expect(shared.d1[0].credential).toBe('mdoc');
  });
});
