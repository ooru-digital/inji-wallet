import NetInfo from '@react-native-community/netinfo';
import {NativeModules} from 'react-native';
import Cloud from '../../shared/CloudBackupAndRestoreUtils';
import getAllConfigurations, {CACHED_API} from '../../shared/api';
import {
  fetchKeyPair,
  generateKeyPair,
} from '../../shared/cryptoutil/cryptoUtil';
import {
  assertJwtProofTypeSupported,
  constructProofJWT,
  selectBindingMethod,
  selectCredentialRequestKey,
  hasKeyPair,
  updateCredentialInformation,
  verifyCredentialData,
} from '../../shared/openId4VCI/Utils';
import VciClient from '../../shared/vciClient/VciClient';
import {sendTokenRequest} from '../../shared/openId4VCI/TokenService';
import {
  ClientAuthentication,
  getClientAssertionConfig,
  resolveWalletClientId,
} from '../../shared/openId4VCI/clientAssertion';
import {DEFAULT_BINDING_METHOD} from '../../shared/openId4VCI/BindingMethods';
import {
  getCredentialConfigurationNames,
  getOfferedCredentialConfigurationIds,
  isCredentialOfferAlreadyUsed,
  withOfferInline,
  credentialIssuerOfInlineOffer,
  readOfferInline,
} from '../../shared/openId4VCI/credentialOffer';
import {
  IssuanceError,
  IssuanceFailure,
  isCredentialRequestRejected,
  isCredentialStepFailure,
  credentialFailureSummary,
} from '../../shared/openId4VCI/issuanceFailure';
import {displayType, issuerType} from './IssuersMachine';
import {getItem, setItem} from '../store';
import {
  API_CACHED_STORAGE_KEYS,
  AuthorizationType,
} from '../../shared/constants';
import {createCacheObject, isCacheExpired} from '../../shared/Utils';
import {VerificationResult} from '../../shared/vcjs/verifyCredential';
import {sign} from '@noble/secp256k1';
import {
  attachIssuerQrCode,
  resolveCredissuerCredentialId,
} from '../../shared/credissuer/credentialsApi';
import {withCredentialDisplay} from '../../shared/openId4VCI/credentialDisplay';
import {forgetPresentmentKey} from '../../shared/mdoc/presentmentKeyCache';

/**
 * The issuer's metadata for the download in progress, requested as soon as the download says who
 * the issuer is (its trust consent or proof request). It then arrives while the holder
 * authenticates and the issuer signs, instead of being fetched again after the credential. The
 * consent screen and the caching step share the one request.
 */
const issuerMetadataRequests = new Map<string, Promise<issuerType>>();

/** Metadata that came from the wallet's cache, which the caching step must not save again. */
const metadataFromCache = new WeakSet<object>();

/**
 * The issuer's metadata cached by an earlier download or card, if it is less than an hour old.
 * It can be a megabyte, so a fresh copy saves downloading it again.
 */
async function freshCachedIssuerMetadata(
  issuer: string,
): Promise<issuerType | undefined> {
  const cached = await getItem(
    API_CACHED_STORAGE_KEYS.fetchIssuerWellknownConfig(issuer),
    null,
    '',
  ).catch(() => null);
  if (
    cached?.response &&
    typeof cached.cachedTime === 'number' &&
    !isCacheExpired(cached.cachedTime)
  ) {
    metadataFromCache.add(cached.response);
    return cached.response;
  }
  return undefined;
}

export function requestIssuerMetadata(issuer: string): Promise<issuerType> {
  const pending = issuerMetadataRequests.get(issuer);
  if (pending) {
    return pending;
  }
  const request = freshCachedIssuerMetadata(issuer).then(
    cached =>
      cached ??
      (VciClient.getInstance().getIssuerMetadata(
        issuer,
      ) as Promise<issuerType>),
  );
  issuerMetadataRequests.set(issuer, request);
  // A failed request isn't kept, so the next caller asks again.
  request.catch(() => forgetIssuerMetadataRequest(issuer, request));
  return request;
}

/** A newer download may have stored its own request under the same issuer; that one stays. */
function forgetIssuerMetadataRequest(
  issuer: string,
  request: Promise<issuerType>,
) {
  if (issuerMetadataRequests.get(issuer) === request) {
    issuerMetadataRequests.delete(issuer);
  }
}

/**
 * The authorization-server issuer identifier that owns this token request.
 * Prefers the SDK-selected identifier when the bridge carries it, otherwise the
 * `authorization_servers` entry that matches the token endpoint, then the first
 * advertised server, then the Credential Issuer (OID4VCI 1.0 section 12.2.4).
 */
function resolveAssertionAudience(
  issuerMetadata: any,
  credentialIssuer: string | undefined,
  tokenRequestObject: any,
): string | undefined {
  const selected = tokenRequestObject?.authorizationServer;
  if (typeof selected === 'string' && selected) {
    return selected;
  }

  const authServers = Array.isArray(issuerMetadata?.authorization_servers)
    ? issuerMetadata.authorization_servers.filter(
        (server: unknown): server is string =>
          typeof server === 'string' && server.length > 0,
      )
    : [];
  const tokenEndpoint =
    typeof tokenRequestObject?.tokenEndpoint === 'string'
      ? tokenRequestObject.tokenEndpoint
      : undefined;

  if (tokenEndpoint && authServers.length > 0) {
    const matches = authServers.filter(server => {
      const prefix = server.endsWith('/') ? server : `${server}/`;
      return tokenEndpoint === server || tokenEndpoint.startsWith(prefix);
    });
    if (matches.length > 0) {
      return matches.reduce((longest, server) =>
        server.length > longest.length ? server : longest,
      );
    }
  }

  return authServers[0] ?? credentialIssuer;
}

/**
 * The private_key_jwt client authentication for this download's token request, or null when none
 * is configured. The assertion's audience is the authorization server that owns the token
 * endpoint for this request.
 */
async function resolveClientAuthentication(
  context: any,
): Promise<ClientAuthentication | null> {
  const config = getClientAssertionConfig();
  if (!config) {
    return null;
  }
  // Catalogue flow: the fetched well-known response carries credential_issuer and
  // authorization_servers; selectedIssuer only has the catalogue fields plus a copy of the latter.
  const issuerMetadata = context.isCredentialOfferFlow
    ? await requestIssuerMetadata(context.credentialOfferCredentialIssuer)
    : {...context.selectedIssuer, ...context.selectedIssuerWellknownResponse};
  const credentialIssuer =
    issuerMetadata?.credential_issuer ??
    (context.isCredentialOfferFlow
      ? context.credentialOfferCredentialIssuer
      : context.selectedIssuer?.credential_issuer_host);
  const audience = resolveAssertionAudience(
    issuerMetadata,
    credentialIssuer,
    context.tokenRequestObject,
  );
  if (typeof audience !== 'string' || !audience) {
    throw new Error(
      'Cannot authenticate the token request: the authorization server is unknown',
    );
  }
  return {...config, audience};
}

/** Counts offer downloads, so one that was replaced while fetching its offer stops there. */
let latestOfferDownload = 0;

export const IssuersService = () => {
  return {
    isUserSignedAlready: () => async () => {
      return await Cloud.isSignedInAlready();
    },
    downloadIssuersList: async () => {
      const trustedIssuersList = await CACHED_API.fetchIssuers();
      return trustedIssuersList;
    },
    checkInternet: async () => await NetInfo.fetch(),
    downloadIssuerWellknown: async (context: any) => {
      const wellknownResponse =
        (await VciClient.getInstance().getIssuerMetadata(
          context.selectedIssuer.credential_issuer_host,
        )) as issuerType;
      if (wellknownResponse) {
        const wellknownCacheObject = createCacheObject(wellknownResponse);
        await setItem(
          API_CACHED_STORAGE_KEYS.fetchIssuerWellknownConfig(
            context.selectedIssuer.credential_issuer_host,
          ),
          wellknownCacheObject,
          '',
        );
      }

      return wellknownResponse;
    },
    getCredentialTypes: async (context: any) => {
      const credentialTypes: Array<{id: string; [key: string]: any}> = [];
      const selectedIssuer = context.selectedIssuer;

      const keys = Object.keys(
        selectedIssuer.credential_configurations_supported,
      );

      for (const key of keys) {
        if (selectedIssuer.credential_configurations_supported[key]) {
          credentialTypes.push({
            id: key,
            ...withCredentialDisplay(
              selectedIssuer.credential_configurations_supported[key],
            ),
          });
        }
      }

      if (credentialTypes.length === 0) {
        throw new Error(
          `No credential type found for issuer ${selectedIssuer.issuer_id}`,
        );
      }
      return credentialTypes;
    },

    downloadCredential: (context: any) => async (sendBack: any) => {
      const navigateToAuthView = (authorizationEndpoint: string) => {
        sendBack({
          type: 'AUTH_ENDPOINT_RECEIVED',
          authEndpoint: authorizationEndpoint,
        });
      };
      const getProofJwt = async (
        credentialIssuer: string,
        cNonce: string | null,
        proofSigningAlgosSupported: string[] | null,
        cryptographicBindingMethodsSupported: string[] | null,
        proofTypesSupported: string[] | null,
      ) => {
        sendBack({
          type: 'PROOF_REQUEST',
          credentialIssuer: credentialIssuer,
          cNonce: cNonce,
          proofSigningAlgosSupported: proofSigningAlgosSupported,
          cryptographicBindingMethodsSupported:
            cryptographicBindingMethodsSupported,
          proofTypesSupported: proofTypesSupported,
        });
      };
      const getTokenResponse = (tokenRequest: object) => {
        sendBack({
          type: 'TOKEN_REQUEST',
          tokenRequest: tokenRequest,
        });
      };
      const handlePresentationRequest = (presentationRequest: object) => {
        sendBack({
          type: 'PRESENTATION_REQUEST',
          presentationRequest: presentationRequest,
        });
      };

      const signPresentation = (presentationRequest: object) => {
        sendBack({
          type: 'SIGN_PRESENTATION',
          presentationRequest: presentationRequest,
        });
      };

      const {credential} =
        await VciClient.getInstance().requestCredentialFromTrustedIssuer(
          context.selectedIssuer.credential_issuer_host,
          context.selectedCredentialType.id,
          {
            clientId: resolveWalletClientId(context.selectedIssuer.client_id),
            redirectUri: context.selectedIssuer.redirect_uri,
          },
          getProofJwt,
          navigateToAuthView,
          getTokenResponse,
          handlePresentationRequest,
          signPresentation,
        );
      return updateCredentialInformation(context, credential);
    },
    sendTxCode: async (context: any) => {
      await VciClient.getInstance().sendTxCode(context.txCode);
    },

    sendConsentGiven: async () => {
      await VciClient.getInstance().sendIssuerConsent(true);
    },

    sendConsentNotGiven: async () => {
      await VciClient.getInstance().sendIssuerConsent(false);
    },

    checkIssuerIdInStoredTrustedIssuers: async (context: any) => {
      const {RNSecureKeystoreModule} = NativeModules;
      try {
        return await RNSecureKeystoreModule.hasAlias(
          context.credentialOfferCredentialIssuer,
        );
      } catch (error) {
        console.error(
          `Error while checking issuer ID in trusted issuers:`,
          error,
        );
        return false;
      }
    },
    addIssuerToTrustedIssuers: async (context: any) => {
      const {RNSecureKeystoreModule} = NativeModules;
      try {
        await RNSecureKeystoreModule.storeData(
          context.credentialOfferCredentialIssuer,
          'trusted',
        );
      } catch {
        console.error('Error updating issuer trust in keystore');
        throw new Error('Error adding issuer to trusted issuers');
      }
    },
    downloadCredentialFromOffer: (context: any) => async (sendBack: any) => {
      const download = ++latestOfferDownload;
      // Never the metadata of an earlier download.
      issuerMetadataRequests.clear();
      const navigateToAuthView = (authorizationEndpoint: string) => {
        sendBack({
          type: 'AUTH_ENDPOINT_RECEIVED',
          authEndpoint: authorizationEndpoint,
        });
      };
      const getSignedProofJwt = async (
        credentialIssuer: string,
        cNonce: string | null,
        proofSigningAlgosSupported: string[] | null,
        cryptographicBindingMethodsSupported: string[] | null,
        proofTypesSupported: string[] | null,
      ) => {
        requestIssuerMetadata(credentialIssuer);
        sendBack({
          type: 'PROOF_REQUEST',
          cNonce: cNonce,
          issuer: credentialIssuer,
          proofSigningAlgosSupported: proofSigningAlgosSupported,
          cryptographicBindingMethodsSupported:
            cryptographicBindingMethodsSupported,
          proofTypesSupported: proofTypesSupported,
        });
      };

      const getTxCode = async (
        inputMode: string | undefined,
        description: string | undefined,
        length: number | undefined,
      ) => {
        sendBack({
          type: 'TX_CODE_REQUEST',
          inputMode: inputMode,
          description: description,
          length: length,
        });
      };

      const requesTrustIssuerConsent = async (
        credentialIssuer: string,
        issuerDisplay: object[],
      ) => {
        const issuerDisplayObject = issuerDisplay as displayType[];
        requestIssuerMetadata(credentialIssuer);

        sendBack({
          type: 'TRUST_ISSUER_CONSENT_REQUEST',
          issuerDisplay: issuerDisplayObject,
          issuer: credentialIssuer,
        });
      };
      const getTokenResponse = (tokenRequest: object) => {
        sendBack({
          type: 'TOKEN_REQUEST',
          tokenRequest: tokenRequest,
        });
      };

      const handlePresentationRequest = (presentationRequest: object) => {
        sendBack({
          type: 'PRESENTATION_REQUEST',
          presentationRequest: presentationRequest,
        });
      };

      const signPresentation = (presentationRequest: object) => {
        sendBack({
          type: 'SIGN_PRESENTATION',
          presentationRequest: presentationRequest,
        });
      };

      // Set once the issuer has handed over the offer. Reading the offer claims it on the issuer's
      // side, so from then on "already used" is true of every later failure and says nothing.
      let offerRead = false;
      try {
        const read = await readOfferInline(context.qrData);
        const offer = read.offer;
        offerRead = read.fetched;
        // A newer download started while this one fetched its offer. Entering the library now would
        // replace the newer download's callbacks with this one's.
        if (download !== latestOfferDownload) {
          return;
        }
        const result = await VciClient.getInstance().requestCredentialByOffer(
          offer,
          getTxCode,
          getSignedProofJwt,
          navigateToAuthView,
          getTokenResponse,
          requesTrustIssuerConsent,
          handlePresentationRequest,
          signPresentation,
        );
        // A native version that doesn't echo the issuer would leave it unknown and lose the
        // credential at the next step; the offer itself names it.
        if (result && !result.credentialIssuer) {
          result.credentialIssuer = credentialIssuerOfInlineOffer(offer);
        }
        return result;
      } catch (error) {
        // A failure at the credential request means the offer was read, by this code or, when the
        // prefetch failed, by the library itself.
        if (offerRead || isCredentialStepFailure(error)) {
          // The issuer turned down the card itself. Only its status and error code are logged:
          // its message can name claims or carry their values.
          if (isCredentialRequestRejected(error)) {
            const summary = credentialFailureSummary(error);
            console.error(
              'The issuer could not issue the credential:',
              summary,
            );
            // The error goes on to be logged too, so it carries the summary, not the message.
            throw new IssuanceError(
              `The issuer could not issue the credential: ${JSON.stringify(
                summary,
              )}`,
              IssuanceFailure.ISSUER_COULD_NOT_ISSUE,
            );
          }
          throw error;
        }
        // The offer itself couldn't be read, and the library drops the issuer's answer then,
        // so ask directly.
        if (await isCredentialOfferAlreadyUsed(context.qrData)) {
          throw new IssuanceError(
            (error as Error)?.message,
            IssuanceFailure.OFFER_ALREADY_USED,
          );
        }
        throw error;
      }
    },
    sendTokenRequest: async (context: any) => {
      const tokenRequestObject = context.tokenRequestObject;
      return await sendTokenRequest(
        tokenRequestObject,
        context.authorizationType === AuthorizationType.IMPLICIT
          ? context.selectedIssuer?.token_endpoint
          : null,
        await resolveClientAuthentication(context),
      );
    },
    sendTokenResponse: async (context: any) => {
      const tokenResponse = context.tokenResponse;
      if (!tokenResponse) {
        throw new Error(
          'Could not send token response, tokenResponse is undefined or null',
        );
      }
      return await VciClient.getInstance().sendTokenResponse(
        JSON.stringify(tokenResponse),
      );
    },

    updateCredential: async (context: any) => {
      const credential = await updateCredentialInformation(
        context,
        context.credential,
      );
      return credential;
    },

    // Both download flows (credential offer and issuer list) pass through here once the credential
    // is in context, so the token response read here is the one from this download.
    attachIssuerQrCode: async (context: any) => {
      const credentialWrapper = context.credentialWrapper;
      return await attachIssuerQrCode(
        credentialWrapper,
        resolveCredissuerCredentialId(
          context.tokenResponse,
          credentialWrapper?.verifiableCredential?.credential,
        ),
      );
    },
    fetchOfferedCredentialTypeNames: async (context: any) => {
      const configurationIds = await getOfferedCredentialConfigurationIds(
        context.qrData,
      );
      if (configurationIds.length === 0) {
        return [];
      }
      const issuerMetadata = await requestIssuerMetadata(
        context.credentialOfferCredentialIssuer,
      );
      return getCredentialConfigurationNames(issuerMetadata, configurationIds);
    },
    cacheIssuerWellknown: async (context: any) => {
      const credentialIssuer = context.credentialOfferCredentialIssuer;
      // Said plainly, rather than as the native module's type error.
      if (typeof credentialIssuer !== 'string' || !credentialIssuer) {
        throw new Error('The issuer of this credential offer is not known');
      }
      let request = requestIssuerMetadata(credentialIssuer);
      try {
        // The shared request may have started long before (at consent, before the holder
        // authenticated) and failed while this step waited on it. The credential has already
        // downloaded by now, so ask once more rather than lose it.
        const issuerMetadata = await request.catch(() => {
          request = requestIssuerMetadata(credentialIssuer);
          return request;
        });
        // A copy that came from the cache keeps its own time, or it would never expire.
        if (issuerMetadata && !metadataFromCache.has(issuerMetadata)) {
          const wellknownCacheObject = createCacheObject(issuerMetadata);
          await setItem(
            API_CACHED_STORAGE_KEYS.fetchIssuerWellknownConfig(
              credentialIssuer,
            ),
            wellknownCacheObject,
            '',
          );
        }
        return issuerMetadata;
      } finally {
        forgetIssuerMetadataRequest(credentialIssuer, request);
      }
    },
    constructProof: async (context: any) => {
      const proofJWT = await constructProofJWT(
        context.publicKey,
        context.privateKey,
        context.credentialOfferCredentialIssuer,
        null,
        context.keyType,
        context.wellknownKeyTypes,
        context.cNonce,
        context.bindingMethod,
      );
      await VciClient.getInstance().sendProof(proofJWT);
      return proofJWT;
    },
    constructAndSendProofForTrustedIssuers: async (context: any) => {
      const issuerMeta = context.selectedIssuer;
      const proofJWT = await constructProofJWT(
        context.publicKey,
        context.privateKey,
        context.selectedIssuer.credential_issuer_host,
        resolveWalletClientId(context.selectedIssuer.client_id),
        context.keyType,
        context.wellknownKeyTypes,
        context.cNonce,
        // Chosen here, not taken from context.bindingMethod: when the issuer advertises nothing
        // usable, this flow keeps the raw `jwk` header it has always sent.
        selectBindingMethod(
          context.cryptographicBindingMethods,
          DEFAULT_BINDING_METHOD.trustedIssuer,
        ),
      );
      await VciClient.getInstance().sendProof(proofJWT);
      return proofJWT;
    },

    getKeyOrderList: async (context: any) => {
      const {RNSecureKeystoreModule} = NativeModules;
      const keyOrder = JSON.parse(
        (await RNSecureKeystoreModule.getData('keyPreference'))[1],
      );

      assertJwtProofTypeSupported(context.proofTypesSupported);

      return {
        keyOrder,
        keyType: selectCredentialRequestKey(
          context.wellknownKeyTypes,
          keyOrder,
        ),
        bindingMethod: selectBindingMethod(context.cryptographicBindingMethods),
      };
    },

    generateKeyPair: async (context: any) => {
      const keypair = await generateKeyPair(context.keyType);
      // A new key replaces the one a presentment may still hold.
      forgetPresentmentKey();
      return keypair;
    },

    getKeyPair: async (context: any) => {
      if (context.keyType === '') {
        throw new Error('key type not found');
      } else if (!!(await hasKeyPair(context.keyType))) {
        return await fetchKeyPair(context.keyType);
      }
    },

    getSelectedKey: async (context: any) => {
      return context.keyType;
    },

    verifyCredential: async (context: any): Promise<VerificationResult> => {
      const {
        isCredentialOfferFlow,
        verifiableCredential,
        selectedCredentialType,
      } = context;
      if (isCredentialOfferFlow) {
        const configurations = await getAllConfigurations();
        if (configurations.disableCredentialOfferVcVerification) {
          return {
            isVerified: true,
            verificationMessage: '',
            verificationErrorCode: '',
          };
        }
      }
      const verificationResult = await verifyCredentialData(
        verifiableCredential?.credential,
        selectedCredentialType.format,
        verifiableCredential,
      );
      if (!verificationResult.isVerified) {
        throw new Error(verificationResult.verificationErrorCode);
      }

      return verificationResult;
    },
  };
};
