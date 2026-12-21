import {NativeEventEmitter, NativeModules} from 'react-native';
import {__AppId} from '../GlobalVariables';
import {
  SelectedCredentialForVPSharing,
  VC,
} from '../../machines/VerifiableCredential/VCMetaMachine/vc';
import {
  claimPathPointersToJsonPath,
  isDcqlFlow,
  jsonLdCanonicalize,
  loadWalletConfig,
} from './OpenID4VPHelper';
import {defaultWalletConfig} from './walletConfig/WalletConfig';
import {jsonLdExpand, parseJSON} from '../Utils';
import {VCFormat} from '../VCFormat';
import {getVcKey, VCMetadata} from '../VCMetadata';
import {JSONPath} from 'jsonpath-plus';
import {matchesFilter} from '../../machines/openID4VP/presentationFilter';
import {
  getIssuerAuthenticationAlorithmForMdocVC as getIssuerAuthenticationAlgorithmForMdocVC,
  getMdocAuthenticationAlorithm as getMdocAuthenticationAlgorithm,
} from '../../components/VC/common/VCUtils';
import {isIOS} from '../constants';
import {getDisclosuresForPath} from '../claimsPathMatching';
import {filterMdocCredentialForSharing} from './mdocDisclosures';
import {assertSupportedClientIdPrefix} from './clientIdPrefix';
import {expandUnsignedRequestUri} from './expandUnsignedRequestUri';
import {normalizeAuthorizationRequest} from './normalizeAuthorizationRequest';
import {
  ClaimDisclosurePath,
  CredentialSetOption,
  DisclosuresByRequest,
  MatchingVcsResult,
  MatchingVCsResultForDcql,
  MatchingVCsResultForPresentationExchangeRequest,
  MatchResult,
  VCInfo,
  VcWithMatchedClaims,
} from './openid4vp.types';

const emitter = new NativeEventEmitter(NativeModules.InjiOpenID4VP);

class OpenID4VP {
  private static instance: OpenID4VP | undefined;
  // The wallet config the instance's SDK was set up with, to tell when it has changed.
  private static instanceWalletConfigKey: string | undefined;
  // client_ids of the trusted (pre-registered) verifiers in the last loaded wallet config.
  private static trustedVerifierClientIds: ReadonlySet<string> = new Set();
  private static setupQueue: Promise<unknown> = Promise.resolve();
  // Added once for the app's lifetime, even when setting the SDK up fails and is tried again.
  private static jsonLdListenersAdded = false;
  private InjiOpenID4VP = NativeModules.InjiOpenID4VP;

  private constructor() {
    if (isIOS() && !OpenID4VP.jsonLdListenersAdded) {
      this.addJsonLdCanonicalizerCallback();
      this.addJsonLdExpanderCallback();
      OpenID4VP.jsonLdListenersAdded = true;
    }
  }

  /** Sets the native SDK up. Rejects when it can't be, e.g. the wallet config is invalid. */
  private async initSdk(walletConfig: Record<string, any>) {
    await this.InjiOpenID4VP.initSdk(__AppId.getValue(), walletConfig);
  }

  private addJsonLdCanonicalizerCallback = () => {
    // The event name is this module's own, and the reply carries the request's id, so it never
    // answers a VCI canonicalisation request.
    emitter.addListener(
      'onOpenID4VPJsonLdCanonicalize',
      async ({requestId, data}: {requestId: string; data: string}) => {
        try {
          const result = await jsonLdCanonicalize(data);
          this.InjiOpenID4VP.sendJsonLdCanonicalizeResultFromJS(
            requestId,
            result,
          );
        } catch (error) {
          console.error('Error during canonicalization ', error);
          this.InjiOpenID4VP.notifyCanonicalizationFailureFromJS(
            requestId,
            'server_error',
            'An error occurred during JSON-LD canonicalization',
          );
        }
      },
    );
  };

  private addJsonLdExpanderCallback = () => {
    emitter.addListener(
      'onJsonLdExpand',
      async ({requestId, data}: {requestId: string; data: any}) => {
        try {
          const result = await jsonLdExpand(data);
          this.InjiOpenID4VP.sendJsonLdExpandResultFromJS(requestId, result);
        } catch (error) {
          console.error('Error during JSON-LD expansion: ', error);
          this.InjiOpenID4VP.notifyJsonLdExpansionFailureFromJS(
            requestId,
            'server_error',
            'An error occurred during JSON-LD expansion',
          );
        }
      },
    );
  };

  /**
   * Calls run one at a time, so two concurrent first calls set up one SDK, and a request never
   * starts while another call is still setting the SDK up.
   */
  private static getInstance(startingRequest = false): Promise<OpenID4VP> {
    const instance = OpenID4VP.setupQueue.then(() =>
      OpenID4VP.prepareInstance(startingRequest),
    );
    OpenID4VP.setupQueue = instance.catch(() => undefined);
    return instance;
  }

  /**
   * Each new verifier request (`startingRequest`) reloads the wallet config, as the trusted
   * verifier list and the validation flag may have changed, and sets the SDK up again when they
   * have. Other calls reuse the SDK: setting it up again in the middle of a request would drop
   * that request's state.
   */
  private static async prepareInstance(
    startingRequest: boolean,
  ): Promise<OpenID4VP> {
    if (OpenID4VP.instance && !startingRequest) {
      return OpenID4VP.instance;
    }
    // Checked explicitly so an absent native module reports itself, rather than surfacing as
    // "Cannot read property 'initSdk' of undefined" from the constructor below — an error with
    // no .code/.userInfo, which is exactly the shape that reached setAuthenticationError as a
    // bare "undefined" with nothing in logcat (the module's own Log.d never runs either).
    if (NativeModules.InjiOpenID4VP == null) {
      throw new Error(
        'InjiOpenID4VP native module is not available. Registered native modules: ' +
          Object.keys(NativeModules).sort().join(', '),
      );
    }
    const {walletConfig, trustedVerifiersFetched} = await loadWalletConfig();
    OpenID4VP.trustedVerifierClientIds = new Set(
      (Array.isArray(walletConfig.trusted_verifiers)
        ? walletConfig.trusted_verifiers
        : []
      )
        .map((verifier: any) => verifier?.client_id)
        .filter((id: unknown): id is string => typeof id === 'string'),
    );
    if (!trustedVerifiersFetched && walletConfig.validate_trusted_verifier) {
      // With an empty list every verifier would be rejected as untrusted: say the list couldn't
      // be fetched instead.
      throw Object.assign(new Error('Could not fetch the trusted verifiers'), {
        code: 'api error - could not fetch the trusted verifiers',
      });
    }
    const walletConfigKey = JSON.stringify(walletConfig);
    if (
      OpenID4VP.instance &&
      walletConfigKey === OpenID4VP.instanceWalletConfigKey
    ) {
      return OpenID4VP.instance;
    }
    const openID4VP = OpenID4VP.instance ?? new OpenID4VP();
    try {
      await openID4VP.initSdk(walletConfig);
    } catch (error) {
      // The native side has dropped its SDK, so no instance is kept: the next call tries again.
      OpenID4VP.instance = undefined;
      OpenID4VP.instanceWalletConfigKey = undefined;
      throw error;
    }
    OpenID4VP.instance = openID4VP;
    OpenID4VP.instanceWalletConfigKey = walletConfigKey;
    return openID4VP;
  }

  static async authenticateVerifier(urlEncodedAuthorizationRequest: string) {
    // Each step is attributed, because a throw anywhere in here previously arrived at
    // setAuthenticationError as an indistinguishable "undefined". getInstance() in particular
    // builds the wallet config and sets the SDK up, none of which is otherwise visible from the
    // failure.
    let step = 'expandUnsignedRequestUri';
    try {
      // redirect_uri + unsigned request_uri: fetch and restated by value so the native
      // SDK's "no signed request_uri for redirect_uri" rule does not block the suite.
      // Wallet metadata is attached when request_uri_method=post (OpenID4VP §5.10).
      // redirect_uri requests cannot be signed (§5.9.3), so omit signing algs (§5.10).
      const {
        request_object_signing_alg_values_supported: _signingAlgs,
        ...walletMetadataForRedirectUri
      } = defaultWalletConfig;
      const expanded = await expandUnsignedRequestUri(
        urlEncodedAuthorizationRequest,
        {walletMetadata: walletMetadataForRedirectUri},
      );
      const authorizationRequest = normalizeAuthorizationRequest(expanded);

      // Loads the wallet config first: the prefix check needs its trusted verifier ids.
      step = 'getInstance (walletConfig / initSdk)';
      const openID4VP = await OpenID4VP.getInstance(true);

      step = 'assertSupportedClientIdPrefix';
      assertSupportedClientIdPrefix(
        authorizationRequest,
        OpenID4VP.trustedVerifierClientIds,
      );

      step = 'InjiOpenID4VP.authenticateVerifier (native)';
      const authenticationResponse =
        await openID4VP.InjiOpenID4VP.authenticateVerifier(
          authorizationRequest,
        );

      step = 'JSON.parse of native response';
      return JSON.parse(authenticationResponse);
    } catch (e: any) {
      console.error(
        `[OpenID4VP] authenticateVerifier failed at step: ${step}`,
        '\n  name:',
        e?.name,
        '\n  message:',
        e?.message,
        '\n  code:',
        e?.code,
        '\n  stack:',
        e?.stack,
      );
      throw e;
    }
  }

  static async getMatchingCredentials(
    vpRequest: object,
    availableWalletCredentials: VC[],
  ): Promise<MatchingVcsResult> {
    const presentationDefinition = vpRequest['presentation_definition'];
    if (presentationDefinition) {
      const result = getVcsMatchingPresentationExchangeAuthRequest(
        vpRequest,
        availableWalletCredentials,
      );
      return {
        matchingVCs: result.matchingVCs,
        requestedClaims: result.requestedClaims,
        purpose: result.purpose,
        success: result.success,
      } as MatchingVCsResultForPresentationExchangeRequest;
    } else {
      const openID4VP = await OpenID4VP.getInstance();
      const idToCredentialMap: Record<string, VC> = {};
      availableWalletCredentials.forEach(vc => {
        idToCredentialMap[vc.vcMetadata.id] = vc;
      });

      const updatedAvailableWalletCredentials: {
        format: string;
        credentialId: string;
        credential: any;
      }[] = availableWalletCredentials.map(vcData => {
        const credentialFormat = vcData.vcMetadata.format;
        return {
          format: credentialFormat,
          credentialId: vcData.vcMetadata.id,
          credential: vcData.verifiableCredential.credential,
        };
      });

      const matchingCredentialsResult =
        await openID4VP.InjiOpenID4VP.getMatchingCredentials(
          vpRequest,
          updatedAvailableWalletCredentials,
        );

      const result = parseJSON(matchingCredentialsResult);
      const requestedClaims: Set<string> = new Set<string>();
      const filteredCredentialSetOptions = result.success
        ? filterSatisfiableCredentialSetOptions(
            result.queryMatches ?? {},
            result.credentialSets ?? [],
          )
        : result.credentialSets;

      const updatedMatchingVCs: Record<string, MatchResult> = {};
      Object.entries(result.queryMatches ?? {}).forEach(
        ([queryId, queryMatch]: [string, any]) => {
          if (queryMatch && Array.isArray(queryMatch.matchingCredentials)) {
            updatedMatchingVCs[queryId] = {
              matchingVcs: queryMatch.matchingCredentials.map(
                (matchedCredential: any) => {
                  const credentialData =
                    idToCredentialMap[matchedCredential.credentialId];
                  return {
                    matchingVcInfo: new VCInfo(
                      getVcKey(credentialData),
                      credentialData.vcMetadata,
                    ),
                    matchedClaims: matchedCredential.matchingClaims,
                  } as VcWithMatchedClaims;
                },
              ),
              allowMultipleCredentials:
                queryMatch.allowMultipleCredentials === true,
            };
          } else if (queryMatch.failedClaims) {
            console.warn(
              'Failed claims - ',
              JSON.stringify(queryMatch.failedClaims, null, 2),
            );
            (queryMatch.failedClaims as any[]).forEach(failedClaim => {
              requestedClaims.add(getClaimName(failedClaim.claim.path));
            });
          }
        },
      );

      return {
        matchingVCs: updatedMatchingVCs,
        success: result.success,
        requestedClaims,
        purpose: '',
        credentialSetOptions: filteredCredentialSetOptions,
      } as MatchingVCsResultForDcql;
    }
  }

  static async prepareCredentialsForVPSharing(
    vpRequest: object,
    selectedVCs: Record<string, VC[]>,
    selectedDisclosuresByRequest: DisclosuresByRequest,
  ) {
    return this.processSelectedVCs(
      vpRequest,
      selectedVCs,
      selectedDisclosuresByRequest,
    );
  }

  static async constructUnsignedVPToken(
    vpRequest: object,
    selectedVCs: Record<string, VC[]>,
    selectedDisclosuresByRequest: DisclosuresByRequest,
  ) {
    const openID4VP = await OpenID4VP.getInstance();
    const unSignedVpTokens =
      await openID4VP.InjiOpenID4VP.constructUnsignedVPToken(
        this.processSelectedVCs(
          vpRequest,
          selectedVCs,
          selectedDisclosuresByRequest,
        ),
      );
    return parseJSON(unSignedVpTokens);
  }

  static async shareVerifiablePresentation(
    vpTokenSigningResultMap: Record<string, any>,
  ) {
    const openID4VP = await OpenID4VP.getInstance();

    const verifierResponse =
      await openID4VP.InjiOpenID4VP.shareVerifiablePresentation(
        vpTokenSigningResultMap,
      );
    return parseJSON(verifierResponse);
  }

  static async sendErrorToVerifier(errorMessage: string, errorCode: string) {
    const openID4VP = await OpenID4VP.getInstance();

    return openID4VP.InjiOpenID4VP.sendErrorToVerifier(errorMessage, errorCode);
  }

  private static processSelectedVCs(
    vpRequest: object,
    selectedVCs: Record<string, VC[]>,
    selectedDisclosuresByRequest: DisclosuresByRequest,
  ) {
    const updatedSelectedVCs: Record<
      string,
      Array<SelectedCredentialForVPSharing>
    > = {};
    const isDcqlRequestFlow = isDcqlFlow(vpRequest);
    Object.entries(selectedVCs).forEach(([credentialRequestId, vcsArray]) => {
      updatedSelectedVCs[credentialRequestId] = vcsArray.map(credential => {
        const credentialFormat = credential.vcMetadata.format;
        return {
          format: credentialFormat,
          credentialId: credential.vcMetadata.id,
          credential: this.extractCredential(
            credential,
            credentialFormat,
            // Only the claims for the request this card was selected for.
            selectedDisclosuresByRequest?.[credentialRequestId]?.[
              VCMetadata.fromVcMetadataString(credential.vcMetadata).getVcKey()
            ],
            isDcqlRequestFlow,
          ),
        };
      });
    });
    return updatedSelectedVCs;
  }

  private static extractCredential(
    vcData: VC,
    credentialFormat: string,
    selectedDisclosures: any,
    isDcqlRequestFlow = true,
  ) {
    if (credentialFormat === VCFormat.mso_mdoc && isDcqlRequestFlow) {
      return filterMdocCredentialForSharing(
        vcData.verifiableCredential.credential,
        selectedDisclosures,
      );
    }
    if (
      credentialFormat === VCFormat.mso_mdoc ||
      credentialFormat === VCFormat.ldp_vc
    ) {
      return vcData.verifiableCredential.credential;
    }
    const isSelectivelyDisclosableCredential =
      credentialFormat === VCFormat.vc_sd_jwt ||
      credentialFormat === VCFormat.dc_sd_jwt;
    if (isSelectivelyDisclosableCredential && isDcqlRequestFlow) {
      return this.processSdJwtVcForSharing(vcData, selectedDisclosures);
    } else if (isSelectivelyDisclosableCredential) {
      return this.processSdJwtVcForSharingWithSdClaimsOnly(
        vcData,
        selectedDisclosures,
      );
    }
  }

  private static processSdJwtVcForSharingWithSdClaimsOnly(
    vcData: VC,
    selectedDisclosures: ClaimDisclosurePath[],
  ): string {
    if (!vcData?.verifiableCredential?.credential) {
      throw new Error('Invalid VC: missing credential');
    }

    const compact = vcData.verifiableCredential.credential;
    const [jwt] = compact.split('~');

    const pathToDisclosures: Record<string, string[]> =
      vcData.verifiableCredential?.processedCredential.pathToDisclosures || {};

    const disclosureSet = new Set<string>();
    selectedDisclosures?.forEach(path => {
      const key = disclosurePathKey(path);
      const disclosures = pathToDisclosures[key];
      if (disclosures) {
        disclosures.forEach(d => disclosureSet.add(d));
      }
    });

    return disclosureSet.size > 0
      ? [jwt, ...disclosureSet].join('~') + '~'
      : jwt + '~';
  }

  private static processSdJwtVcForSharing(
    vcData: VC,
    claimsPath: ClaimDisclosurePath[],
  ): string {
    if (!vcData?.verifiableCredential?.credential) {
      throw new Error('Invalid VC: missing credential');
    }

    const compact = vcData.verifiableCredential.credential;
    const [jwt] = compact.split('~');

    const pathToDisclosures: Record<string, string[]> =
      vcData.verifiableCredential?.processedCredential.pathToDisclosures || {};

    const disclosureSet = new Set<string>();
    claimsPath?.forEach(path => {
      const disclosures = getDisclosuresForPath(
        pathToDisclosures,
        disclosurePathKey(path),
      );
      if (disclosures) {
        disclosures.forEach(d => disclosureSet.add(d));
      }
    });

    return disclosureSet.size > 0
      ? [jwt, ...disclosureSet].join('~') + '~'
      : jwt + '~';
  }
}

function disclosurePathKey(path: ClaimDisclosurePath): string {
  return Array.isArray(path) ? claimPathPointersToJsonPath(path) : path;
}

export default OpenID4VP;

function decodeDidJwk(didJwk: string) {
  const encoded = didJwk.replace('did:jwk:', '').split('#')[0];
  const json = Buffer.from(encoded, 'base64').toString('utf-8');
  return JSON.parse(json);
}

function getVcsMatchingPresentationExchangeAuthRequest(
  vpRequest: object,
  availableWalletCredentials: VC[],
): MatchingVCsResultForPresentationExchangeRequest {
  const vcs = availableWalletCredentials;
  const matchingVCs: Record<string, VCInfo[]> = {};
  const requestedClaimsByVerifier = new Set<string>();

  const presentationDefinition = vpRequest['presentation_definition'];

  const inputDescriptors = presentationDefinition['input_descriptors'];
  let hasFormatOrConstraints = false;

  vcs.forEach(vc => {
    inputDescriptors.forEach(
      (inputDescriptor: {
        format: any;
        constraints?: {fields?: any[]};
        id: string | number;
      }) => {
        const format = inputDescriptor.format ?? presentationDefinition.format;
        const fields = inputDescriptor.constraints?.fields;
        hasFormatOrConstraints =
          hasFormatOrConstraints ||
          format !== undefined ||
          fields !== undefined;

        // A descriptor that names no format accepts any format; one that does must match it.
        const isFormatAccepted =
          format === undefined ||
          areVCFormatAndProofTypeMatchingRequest(format, vc);
        if (!isFormatAccepted) {
          inputDescriptors.forEach(
            (inputDescriptor: {constraints: {fields: {path: any[]}[]}}) => {
              if (inputDescriptor.constraints?.fields) {
                inputDescriptor.constraints.fields.forEach(
                  (field: {path: any[]}) => {
                    if (field.path) {
                      field.path.forEach(path => {
                        try {
                          const pathArray = JSONPath.toPathArray(path);
                          const claimName = pathArray[pathArray.length - 1];
                          requestedClaimsByVerifier.add(claimName);
                        } catch (error) {
                          console.error('Error parsing path:', path, error);
                        }
                      });
                    }
                  },
                );
              }
            },
          );
          return;
        }
        // The format is accepted, so the claim constraints, if any, decide.
        const shouldInclude =
          !fields ||
          isVCMatchingRequestConstraints(
            inputDescriptor.constraints,
            vc,
            requestedClaimsByVerifier,
          );

        if (shouldInclude) {
          if (!matchingVCs[inputDescriptor.id]) {
            matchingVCs[inputDescriptor.id] = [];
          }
          matchingVCs[inputDescriptor.id].push(
            new VCInfo(getVcKey(vc), vc.vcMetadata),
          );
        }
      },
    );
  });

  if (!hasFormatOrConstraints && inputDescriptors.length > 0) {
    matchingVCs[inputDescriptors[0].id] = vcs.map(
      vc => new VCInfo(getVcKey(vc), vc.vcMetadata),
    );
  }

  const matchedDescriptorIds = new Set(
    Object.entries(matchingVCs)
      .filter(([, value]) => Array.isArray(value) && value.length > 0)
      .map(([id]) => id),
  );
  const success = hasFormatOrConstraints
    ? satisfiesPresentationDefinition(
        presentationDefinition,
        matchedDescriptorIds,
      )
    : matchedDescriptorIds.size > 0;

  return {
    success,
    matchingVCs,
    requestedClaims: requestedClaimsByVerifier,
    purpose: presentationDefinition.purpose ?? '',
  };
}

type SubmissionRequirement = {
  rule: 'all' | 'pick';
  from?: string;
  from_nested?: SubmissionRequirement[];
  count?: number;
  min?: number;
  max?: number;
};

/**
 * Whether the wallet's matches can answer the presentation definition (DIF Presentation Exchange
 * 2.0). Without submission requirements every input descriptor needs a match; with them, each
 * requirement's rule must hold over its group of descriptors, or over its nested requirements.
 */
function satisfiesPresentationDefinition(
  presentationDefinition: any,
  matchedDescriptorIds: Set<string>,
): boolean {
  const inputDescriptors: {id: string; group?: string[]}[] =
    presentationDefinition.input_descriptors ?? [];
  const requirements: SubmissionRequirement[] | undefined =
    presentationDefinition.submission_requirements;

  if (!requirements?.length) {
    return (
      inputDescriptors.length > 0 &&
      inputDescriptors.every(descriptor =>
        matchedDescriptorIds.has(descriptor.id),
      )
    );
  }

  const isSatisfied = (requirement: SubmissionRequirement): boolean => {
    let total: number;
    let satisfied: number;
    if (requirement.from_nested) {
      total = requirement.from_nested.length;
      satisfied = requirement.from_nested.filter(isSatisfied).length;
    } else {
      const group = inputDescriptors.filter(descriptor =>
        descriptor.group?.includes(requirement.from ?? ''),
      );
      total = group.length;
      satisfied = group.filter(descriptor =>
        matchedDescriptorIds.has(descriptor.id),
      ).length;
    }

    if (requirement.rule === 'all') {
      return total > 0 && satisfied === total;
    }
    if (requirement.count !== undefined) {
      return satisfied >= requirement.count;
    }
    // A pick needs `min` (at least one by default); `max` only caps how many the holder sends.
    return satisfied >= (requirement.min ?? 1);
  };

  return requirements.every(isSatisfied);
}

function areVCFormatAndProofTypeMatchingRequest(
  requestFormat: Record<string, any> | undefined,
  vc: any,
): boolean {
  if (!requestFormat) {
    return false;
  }
  const vcFormatType = vc.format;
  if (vcFormatType === VCFormat.ldp_vc) {
    const vcProofType = vc?.verifiableCredential?.credential?.proof?.type;
    return Object.entries(requestFormat).some(
      ([type, value]) =>
        type === vcFormatType && value.proof_type.includes(vcProofType),
    );
  }

  if (vcFormatType === VCFormat.mso_mdoc) {
    try {
      const issuerAuth =
        vc.verifiableCredential.processedCredential.issuerSigned?.issuerAuth ??
        vc.verifiableCredential.processedCredential.issuerAuth;
      const issuerAuthenticationAlgorithm =
        getIssuerAuthenticationAlgorithmForMdocVC(issuerAuth[0]['1']);
      const mdocAuthenticationAlgorithm = getMdocAuthenticationAlgorithm(
        issuerAuth[2],
      );

      return Object.entries(requestFormat).some(
        ([type, value]) =>
          type === vcFormatType &&
          value.alg.includes(issuerAuthenticationAlgorithm) &&
          value.alg.includes(mdocAuthenticationAlgorithm),
      );
    } catch (error) {
      console.error('Error in processing mdoc VC format:', error);
      return false;
    }
  }

  if (
    vcFormatType === VCFormat.dc_sd_jwt ||
    vcFormatType === VCFormat.vc_sd_jwt
  ) {
    try {
      const sdJwt = vc.verifiableCredential?.credential;
      const alg = extractAlgFromSdJwt(sdJwt);

      return Object.entries(requestFormat).some(
        ([type, value]) =>
          type === vcFormatType && value['sd-jwt_alg_values']?.includes(alg),
      );
    } catch (e) {
      console.error('Error processing SD-JWT alg match:', e);
      return false;
    }
  }

  return false;
}

function isVCMatchingRequestConstraints(
  constraints: any,
  credential: any,
  requestedClaimsByVerifier: Set<string>,
): boolean {
  if (!constraints.fields) {
    return false;
  }
  return constraints.fields.every(field => {
    return field.path.some(path => {
      const pathArray = JSONPath.toPathArray(path);
      const claimName = pathArray[pathArray.length - 1];
      requestedClaimsByVerifier.add(claimName);
      const processedCredential = fetchCredentialBasedOnFormat(credential);
      const jsonPathMatches = JSONPath({
        path: path,
        json: processedCredential,
      });
      if (!jsonPathMatches || jsonPathMatches.length === 0) {
        return false;
      }
      return jsonPathMatches.some(match => matchesFilter(match, field.filter));
    });
  });
}

function extractAlgFromSdJwt(sdJwtCompact: string): string {
  const parts = sdJwtCompact.trim().split('~');
  const jwt = parts[0];

  const jwtParts = jwt.split('.');
  if (jwtParts.length < 3) {
    throw new Error('Invalid SD-JWT format');
  }

  const headerJson = JSON.parse(base64UrlDecode(jwtParts[0]));
  if (!headerJson.alg) {
    throw new Error('Missing alg in SD-JWT header');
  }
  return headerJson.alg;
}

function base64UrlDecode(input: string): string {
  input = input.replace(/-/g, '+').replace(/_/g, '/');
  while (input.length % 4) {
    input += '=';
  }
  return Buffer.from(input, 'base64').toString('utf8');
}

function fetchCredentialBasedOnFormat(vc: any) {
  const format = vc.format;
  let credential;
  switch (format.toString()) {
    case VCFormat.ldp_vc: {
      credential = vc.verifiableCredential.credential;
      break;
    }
    case VCFormat.mso_mdoc: {
      credential = getProcessedDataForMdoc(
        vc.verifiableCredential.processedCredential,
      );
      break;
    }
    case VCFormat.vc_sd_jwt:
    case VCFormat.dc_sd_jwt: {
      credential =
        vc.verifiableCredential.processedCredential.fullResolvedPayload;
      break;
    }
  }
  return credential;
}

function getProcessedDataForMdoc(processedCredential: any) {
  const namespaces =
    processedCredential.issuerSigned?.nameSpaces ??
    processedCredential.nameSpaces;
  const processedData = {...namespaces};
  for (const ns in processedData) {
    const elementsArray = processedData[ns];
    const asObject: Record<string, any> = {};
    elementsArray.forEach((item: any) => {
      asObject[item.elementIdentifier] = item.elementValue;
    });
    processedData[ns] = asObject;
  }
  return processedData;
}

function getClaimName(claimPath: Array<string | number | null>): string {
  return (
    claimPath.findLast(
      (segment): segment is string => typeof segment === 'string',
    ) ?? ''
  );
}

function filterSatisfiableCredentialSetOptions(
  queryMatches: Record<string, any>,
  credentialSetOptions: CredentialSetOption[],
): CredentialSetOption[] {
  return credentialSetOptions
    .map(credentialSet => ({
      ...credentialSet,
      options: credentialSet.options.filter(option =>
        option.every(queryId => {
          const matchingResult = queryMatches[queryId];
          return (
            matchingResult &&
            Array.isArray(matchingResult.matchingCredentials) &&
            matchingResult.matchingCredentials.length > 0
          );
        }),
      ),
    }))
    .filter(credentialSet => credentialSet.options.length > 0);
}
