import {
  ErrorMessage,
  getDisplayObjectForCurrentLanguage,
  Issuers_Key_Ref,
  OIDCErrors,
  getJwtProofSigningAlgorithms,
} from '../../shared/openId4VCI/Utils';
import {
  EXPIRED_VC_ERROR_CODE,
  MY_VCS_STORE_KEY,
  NO_INTERNET,
  REQUEST_TIMEOUT,
  isIOS,
  AuthorizationType,
  OVP_ERROR_CODE,
  OVP_ERROR_MESSAGES,
} from '../../shared/constants';
import {assign, send, spawn} from 'xstate';
import {pure} from 'xstate/lib/actions';
import {StoreEvents} from '../store';
import {BackupEvents} from '../backupAndRestore/backup/backupMachine';
import {getVCMetadata, VCMetadata} from '../../shared/VCMetadata';
import {findCredentialsOfSameType} from '../../shared/credentialIdentity';
import {isHardwareKeystoreExists} from '../../shared/cryptoutil/cryptoUtil';
import {ActivityLogEvents} from '../activityLog';
import {reportError} from '../../shared/crashlytics';
import {
  getEndEventData,
  getImpressionEventData,
  sendEndEvent,
  sendImpressionEvent,
} from '../../shared/telemetry/TelemetryUtils';
import {TelemetryConstants} from '../../shared/telemetry/TelemetryConstants';
import {NativeModules} from 'react-native';
import {VCActivityLog} from '../../components/ActivityLogEvent';
import {isNetworkError, parseJSON, VCShareFlowType} from '../../shared/Utils';
import {issuerType} from './IssuersMachine';
import {RevocationStatus} from '../../shared/vcVerifier/VcVerifier';
import {logState} from '../../shared/commonUtil';
import {createOpenID4VPMachine} from '../openID4VP/openID4VPMachine';
import VciClient from '../../shared/vciClient/VciClient';
import {IssuanceFailure} from '../../shared/openId4VCI/issuanceFailure';
import {getFaceAttribute} from '../../components/VC/common/VCUtils';
import {prefetchPortraits} from '../../shared/snapKyc/compressFaceImage';
import {withCredentialDisplay} from '../../shared/openId4VCI/credentialDisplay';
import {forgetPresentmentKey} from '../../shared/mdoc/presentmentKeyCache';

const {RNSecureKeystoreModule} = NativeModules;

// Failures that end the download with their own message rather than the generic one.
const ISSUANCE_FAILURE_ERROR_MESSAGES: Partial<
  Record<IssuanceFailure, ErrorMessage>
> = {
  [IssuanceFailure.PRE_AUTHORIZED_CODE_INVALID]:
    ErrorMessage.PRE_AUTHORIZED_CODE_INVALID,
  [IssuanceFailure.OFFER_ALREADY_USED]: ErrorMessage.OFFER_ALREADY_USED,
  [IssuanceFailure.ISSUER_COULD_NOT_ISSUE]: ErrorMessage.ISSUER_COULD_NOT_ISSUE,
  [IssuanceFailure.RATE_LIMITED]: ErrorMessage.TOO_MANY_REQUESTS,
};

const OPENID4VP_REF_ID = 'Presentation_During_Issuance_OpenID4VP_Service';
export const IssuersActions = (model: any) => {
  return {
    setVerificationResult: assign({
      vcMetadata: (context: any, event: any) =>
        new VCMetadata({
          ...context.vcMetadata,
          isVerified: true,
          isExpired: event.data.verificationErrorCode == EXPIRED_VC_ERROR_CODE,
          isRevoked: event.data.isRevoked,
          lastKnownStatusTimestamp: new Date().toISOString(),
          revokedOn:
            event.data.isRevoked === RevocationStatus.TRUE
              ? new Date().toISOString()
              : '',
        }),
    }),
    resetVerificationResult: assign({
      vcMetadata: (context: any) =>
        new VCMetadata({
          ...context.vcMetadata,
          isVerified: false,
          isExpired: false,
          isRevoked: RevocationStatus.FALSE,
        }),
    }),
    setIssuers: model.assign({
      issuers: (_: any, event: any) => event.data as issuerType[],
    }),
    setLoadingReasonAsDownloadingCredentials: model.assign({
      loadingReason: 'downloadingCredentials',
    }),
    setLoadingReasonAsPreparingRequest: model.assign({
      loadingReason: 'preparingRequest',
    }),
    setLoadingReasonAsSettingUp: model.assign({
      loadingReason: 'settingUp',
    }),
    resetLoadingReason: model.assign({
      loadingReason: null,
    }),
    resetAuthorization: model.assign({
      authorizationType: AuthorizationType.IMPLICIT,
      authorizationSuccess: false,
    }),
    setSelectedCredentialType: model.assign({
      selectedCredentialType: (_: any, event: any) => event.credType,
      wellknownKeyTypes: (_: any, event: any) =>
        getJwtProofSigningAlgorithms(event.credType),
      proofTypesSupported: (_: any, event: any) =>
        Object.keys(event.credType.proof_types_supported ?? {}),
      cryptographicBindingMethods: (_: any, event: any) =>
        (event.credType.cryptographic_binding_methods_supported ??
          []) as string[],
    }),
    setSupportedCredentialTypes: model.assign({
      supportedCredentialTypes: (_: any, event: any) => event.data,
    }),
    resetSelectedCredentialType: model.assign({
      selectedCredentialType: {},
    }),
    setCredentialTypeListDownloadFailureError: model.assign({
      errorMessage: (_: any, event: any) => {
        if (isNetworkError(event.data.message)) {
          return ErrorMessage.NO_INTERNET;
        }
        return ErrorMessage.CREDENTIAL_TYPE_DOWNLOAD_FAILURE;
      },
    }),

    setError: model.assign({
      errorMessage: (_: any, event: any) => {
        const error: string = event.data?.message ?? String(event.data ?? '');
        console.error(`Error occurred while ${event.type} -> `, error);
        const failureMessage =
          ISSUANCE_FAILURE_ERROR_MESSAGES[
            event.data?.failure as IssuanceFailure
          ];
        if (failureMessage) {
          return failureMessage;
        }
        if (error.includes(NO_INTERNET)) {
          return ErrorMessage.NO_INTERNET;
        }
        if (isNetworkError(error)) {
          return ErrorMessage.NETWORK_REQUEST_FAILED;
        }
        if (error.includes(REQUEST_TIMEOUT)) {
          return ErrorMessage.REQUEST_TIMEDOUT;
        }
        // Every credential download failure lands here. The user's own connection problems
        // (above) aren't reported; the rest go to Crashlytics as non-fatal, with the failed step.
        reportError(event.data, `Credential download failed: ${event.type}`);
        if (
          error.includes(
            OIDCErrors.AUTHORIZATION_ENDPOINT_DISCOVERY
              .GRANT_TYPE_NOT_SUPPORTED,
          )
        ) {
          return ErrorMessage.AUTHORIZATION_GRANT_TYPE_NOT_SUPPORTED;
        }
        return ErrorMessage.GENERIC;
      },
    }),
    resetError: model.assign({
      errorMessage: '',
    }),

    // The card list couldn't be opened, so the new card wasn't saved (credflow-api#5900).
    setCardNotSavedError: model.assign({
      errorMessage: () => ErrorMessage.CARD_NOT_SAVED,
    }),

    loadKeyPair: assign({
      publicKey: (_, event: any) => event.data?.publicKey as string,
      privateKey: (context: any, event: any) =>
        event.data?.privateKey
          ? event.data.privateKey
          : (context.privateKey as string),
    }),
    getKeyPairFromStore: send(StoreEvents.GET(Issuers_Key_Ref), {
      to: (context: any) => context.serviceRefs.store,
    }),
    sendBackupEvent: send(BackupEvents.DATA_BACKUP(true), {
      to: (context: any) => context.serviceRefs.backup,
    }),
    storeKeyPair: async (context: any) => {
      const keyType = context.keyType;
      if ((keyType != 'ES256' && keyType != 'RS256') || isIOS())
        await RNSecureKeystoreModule.storeGenericKey(
          context.publicKey,
          context.privateKey,
          keyType,
        );
      // Once the new key is stored, nothing read before it may be kept.
      forgetPresentmentKey();
    },

    storeVerifiableCredentialMeta: send(
      context => StoreEvents.PREPEND(MY_VCS_STORE_KEY, context.vcMetadata),
      {
        to: (context: any) => context.serviceRefs.store,
      },
    ),

    setMetadataInCredentialData: (context: any) => {
      context.credentialWrapper = {
        ...context.credentialWrapper,
        vcMetadata: context.vcMetadata,
      };
    },

    setVCMetadata: assign({
      vcMetadata: (context: any) => {
        return getVCMetadata(context, context.keyType);
      },
    }),

    /**
     * Records the credential already in the wallet that has the same specific type as the one just
     * downloaded, so the user can be offered "keep both" or "replace".
     *
     * `myVcs` is read straight off the vcMeta actor because it already holds every decrypted VC in
     * memory (VCMetaActions `setMyVcs`), so this costs no extra storage reads.
     */
    setDuplicateCredentials: assign((context: any) => {
      try {
        const storedVcs =
          context.serviceRefs?.vcMeta?.getSnapshot()?.context?.myVcs ?? {};
        const existing = findCredentialsOfSameType(context, storedVcs);

        return {
          ...context,
          duplicateVcMetadatas: existing.map((vc: any) =>
            VCMetadata.fromVC(vc.vcMetadata),
          ),
          // Nothing is pre-ticked: the user picks what to replace, so a stray tap can never
          // delete a card they never looked at.
          selectedDuplicateVcKeys: [],
        };
      } catch (error) {
        // Never block a legitimate download because the check itself broke.
        console.error('[duplicate-check] failed, allowing download', error);
        return {
          ...context,
          duplicateVcMetadatas: [],
          selectedDuplicateVcKeys: [],
        };
      }
    }),

    resetDuplicateCredentials: model.assign({
      duplicateVcMetadatas: [],
      selectedDuplicateVcKeys: [],
    }),

    toggleDuplicateSelection: model.assign({
      selectedDuplicateVcKeys: (context: any, event: any) =>
        context.selectedDuplicateVcKeys.includes(event.vcKey)
          ? context.selectedDuplicateVcKeys.filter(
              (vcKey: string) => vcKey !== event.vcKey,
            )
          : [...context.selectedDuplicateVcKeys, event.vcKey],
    }),

    checkAllDuplicates: model.assign({
      selectedDuplicateVcKeys: (context: any) =>
        context.duplicateVcMetadatas.map((metadata: VCMetadata) =>
          metadata.getVcKey(),
        ),
    }),

    uncheckAllDuplicates: model.assign({
      selectedDuplicateVcKeys: [],
    }),

    // Deletes both the metadata entries and the credential data — the same store event the kebab
    // menu's "remove from wallet" uses (VCItemActions `removeVcItem`). REMOVE_ITEMS batches them,
    // so several cards are one write and one STORE_RESPONSE rather than a race of many.
    removeSelectedDuplicatesFromStorage: send(
      (context: any) =>
        StoreEvents.REMOVE_ITEMS(
          MY_VCS_STORE_KEY,
          context.selectedDuplicateVcKeys,
        ),
      {
        to: (context: any) => context.serviceRefs.store,
      },
    ),

    // REMOVE_VC_FROM_CONTEXT carries a single card, so `pure` emits one send per selection —
    // preferred over adding a plural event to the vcMeta machine for this one caller.
    removeSelectedDuplicatesFromVcMetaContext: pure((context: any) =>
      context.duplicateVcMetadatas
        .filter((metadata: VCMetadata) =>
          context.selectedDuplicateVcKeys.includes(metadata.getVcKey()),
        )
        .map((metadata: VCMetadata) =>
          send(
            {type: 'REMOVE_VC_FROM_CONTEXT', vcMetadata: metadata},
            {to: (ctx: any) => ctx.serviceRefs.vcMeta},
          ),
        ),
    ),

    storeVerifiableCredentialData: send(
      (context: any) => {
        const vcMetadata = context.vcMetadata;
        const credentialWrapper = context.credentialWrapper;
        const storableData = {
          ...credentialWrapper,
          verifiableCredential: {
            ...credentialWrapper.verifiableCredential,
          },
        };
        return StoreEvents.SET(vcMetadata.getVcKey(), {
          ...storableData,
          vcMetadata: vcMetadata,
        });
      },
      {
        to: (context: any) => context.serviceRefs.store,
      },
    ),

    storeVcMetaContext: send(
      context => {
        return {
          type: 'VC_ADDED',
          vcMetadata: context.vcMetadata,
        };
      },
      {
        to: (context: any) => context.serviceRefs.vcMeta,
      },
    ),

    storeVcsContext: send(
      (context: any) => {
        return {
          type: 'VC_DOWNLOADED',
          vcMetadata: context.vcMetadata,
          vc: context.credentialWrapper,
        };
      },
      {
        to: context => context.serviceRefs.vcMeta,
      },
    ),

    setSelectedKey: model.assign({
      keyType: (_: any, event: any) => event.data.keyType,
      bindingMethod: (_: any, event: any) => event.data.bindingMethod,
    }),

    setSelectedIssuers: model.assign({
      selectedIssuer: (context: any, event: any) => {
        return context.issuers.find(issuer => issuer.issuer_id === event.id);
      },
    }),
    resetSelectedIssuer: model.assign({
      selectedIssuer: () => ({} as issuerType),
    }),
    updateIssuerFromWellknown: model.assign({
      selectedIssuer: (context: any, event: any) => ({
        ...context.selectedIssuer,
        credential_endpoint: event.data.credential_endpoint,
        credential_configurations_supported:
          event.data.credential_configurations_supported,
        display: context.selectedIssuer.display ?? event.data.display,
        authorization_servers: event.data.authorization_servers,
      }),
      selectedIssuerWellknownResponse: (_: any, event: any) => {
        return event.data;
      },
    }),
    setCredential: model.assign({
      credential: (_: any, event: any) => event.data.credential,
    }),
    setQrData: model.assign({
      qrData: (_: any, event: any) => event.data,
    }),
    setCredentialOfferIssuer: model.assign({
      selectedIssuer: (_: any, event: any) => {
        return event.issuer;
      },
    }),
    setAccessToken: model.assign({
      accessToken: (_: any, event: any) => {
        return event.data.access_token;
      },
    }),
    setCNonce: model.assign({
      cNonce: (_: any, event: any) => {
        return event.cNonce;
      },
    }),
    // The issuer the offer download got the card from. It used to be set only by a trust prompt or
    // a proof request during the download; when neither came (an issuer already trusted, a card
    // without proof), it stayed as it was, so the next step asked for the metadata of {} or of an
    // earlier download's issuer (credflow-api#5637). The download's own result is used first.
    setCredentialOfferIssuerFromDownload: model.assign({
      credentialOfferCredentialIssuer: (context: any, event: any) => {
        const fromDownload = event.data?.credentialIssuer;
        if (typeof fromDownload === 'string' && fromDownload) {
          return fromDownload;
        }
        return typeof context.credentialOfferCredentialIssuer === 'string'
          ? context.credentialOfferCredentialIssuer
          : '';
      },
    }),
    setCredentialConfigurationId: model.assign({
      credentialConfigurationId: (_: any, event: any) => {
        return event.data.credentialConfigurationId;
      },
    }),
    setCredentialOfferCredentialType: model.assign({
      selectedCredentialType: (context: any, event: any) => {
        let credentialTypes: Array<{id: string; [key: string]: any}> = [];
        const credentialConfigurationId = context.credentialConfigurationId;
        const issuerMetadata = context.selectedIssuerWellknownResponse;
        if (
          issuerMetadata.credential_configurations_supported[
            credentialConfigurationId
          ]
        ) {
          credentialTypes.push({
            id: credentialConfigurationId,
            ...withCredentialDisplay(
              issuerMetadata.credential_configurations_supported[
                credentialConfigurationId
              ],
            ),
          });
          return credentialTypes[0];
        }
      },
    }),
    setAuthorizationTypeAsPresentation: model.assign({
      authorizationType: AuthorizationType.OPENID4VP_PRESENTATION,
    }),
    setPresentationAuthorizationSuccess: model.assign({
      authorizationSuccess: true,
    }),
    supportedCredentialTypes: (context: any, event: any) => {
      return event.credentialTypes;
    },
    accessToken: (context: any, event: any) => {
      return event.accessToken;
    },
    cNonce: (context: any, event: any) => {
      return event.cNonce;
    },

    setRequestTxCode: model.assign({
      isTransactionCodeRequested: (_: any, event: any) => {
        return true;
      },
    }),

    resetRequestTxCode: model.assign({
      isTransactionCodeRequested: (_: any, event: any) => {
        return false;
      },
    }),
    setCredentialOfferIssuerWellknownResponse: model.assign({
      selectedIssuer: (_: any, event: any) => {
        return event.data;
      },
      selectedIssuerWellknownResponse: (_: any, event: any) => {
        return event.data;
      },
    }),
    setWellknwonKeyTypes: model.assign({
      wellknownKeyTypes: (_: any, event: any) => {
        return event.proofSigningAlgosSupported;
      },
      cryptographicBindingMethods: (_: any, event: any) =>
        event.cryptographicBindingMethodsSupported ?? [],
      proofTypesSupported: (_: any, event: any) =>
        event.proofTypesSupported ?? [],
    }),
    setSelectedCredentialIssuer: model.assign({
      credentialOfferCredentialIssuer: (_: any, event: any) => {
        return event.issuer;
      },
    }),
    setTokenRequestObject: model.assign({
      tokenRequestObject: (_: any, event: any) => {
        return parseJSON(event.tokenRequest);
      },
    }),
    setTokenResponseObject: model.assign({
      tokenResponse: (_: any, event: any) => {
        return event.data;
      },
    }),
    setSelectedIssuerId: model.assign({
      selectedIssuerId: (_: any, event: any) => event.id,
    }),
    setTxCode: model.assign({
      txCode: (_: any, event: any) => {
        return event.txCode;
      },
    }),
    setTxCodeVerifying: model.assign({
      isTxCodeVerifying: true,
    }),
    // A wrong or expired code is cleared so the holder starts fresh; after a rate limit the code
    // they typed is kept so they can send it again once the limit lifts.
    setTxCodeFailure: model.assign({
      isTransactionCodeRequested: true,
      txCodeError: (_: any, event: any) =>
        event.data?.failure === IssuanceFailure.TX_CODE_REQUIRED
          ? ''
          : event.data?.failure,
      txCodeAttemptsRemaining: (_: any, event: any) =>
        event.data?.attemptsRemaining ?? null,
      txCodeInputResetKey: (context: any, event: any) =>
        event.data?.failure === IssuanceFailure.RATE_LIMITED
          ? context.txCodeInputResetKey
          : context.txCodeInputResetKey + 1,
      isTxCodeVerifying: false,
    }),
    // Closes the code screen and forgets any failure shown on it.
    resetTxCodeEntry: model.assign({
      isTransactionCodeRequested: false,
      txCodeError: '',
      txCodeAttemptsRemaining: null,
      isTxCodeVerifying: false,
    }),
    setTxCodeOnTokenRequest: model.assign({
      tokenRequestObject: (context: any, event: any) => ({
        ...context.tokenRequestObject,
        txCode: event.txCode,
      }),
    }),
    removeTxCodeFromTokenRequest: model.assign({
      tokenRequestObject: (context: any) => {
        const {txCode: _txCode, ...tokenRequest} = context.tokenRequestObject;
        return tokenRequest;
      },
    }),
    setRequestConsentToTrustIssuer: model.assign({
      isConsentRequested: (_: any, event: any) => {
        return true;
      },
    }),
    resetTrustedIssuerConsentStatus: model.assign({
      trustedIssuerConsentStatus: () => {
        return 'idle';
      },
    }),
    setTrustedIssuerConsentInProgress: model.assign({
      trustedIssuerConsentStatus: () => {
        return 'loading';
      },
    }),
    setTrustedIssuerConsentSuccess: model.assign({
      trustedIssuerConsentStatus: () => {
        return 'success';
      },
    }),
    setTxCodeDisplayDetails: model.assign({
      txCodeInputMode: (_: any, event: any) => event.inputMode,
      txCodeDescription: (_: any, event: any) => event.description,
      txCodeLength: (_: any, event: any) => event.length,
    }),
    setIssuerDisplayDetails: model.assign({
      issuerLogo: (_: any, event: any) => {
        const displayArray = event.issuerDisplay;
        const display = displayArray
          ? getDisplayObjectForCurrentLanguage(displayArray)
          : undefined;

        return display?.logo?.url ?? '';
      },
      issuerName: (_: any, event: any) => {
        const displayArray = event.issuerDisplay;
        const display = displayArray
          ? getDisplayObjectForCurrentLanguage(displayArray)
          : undefined;
        return display?.name ?? '';
      },
    }),

    setOfferedCredentialTypeNames: model.assign({
      offeredCredentialTypeNames: (_: any, event: any) => event.data,
    }),
    resetOfferedCredentialTypeNames: model.assign({
      offeredCredentialTypeNames: () => [],
    }),

    setCredentialOfferFlowType: model.assign({
      isCredentialOfferFlow: (_: any, event: any) => {
        return true;
      },
    }),

    resetCredentialOfferFlowType: model.assign({
      isCredentialOfferFlow: (_: any, event: any) => {
        return false;
      },
    }),

    resetRequestConsentToTrustIssuer: model.assign({
      isConsentRequested: (_: any, event: any) => {
        return false;
      },
    }),
    setVerifiableCredential: model.assign({
      verifiableCredential: (_: any, event: any) => {
        return event.data.verifiableCredential;
      },
    }),
    setCredentialWrapper: model.assign({
      credentialWrapper: (_: any, event: any) => {
        return event.data;
      },
    }),
    setPublicKey: assign({
      publicKey: (_, event: any) => {
        if (!isHardwareKeystoreExists) {
          return event.data.publicKey as string;
        }
        return event.data.publicKey as string;
      },
    }),

    setPrivateKey: assign({
      privateKey: (_, event: any) => event.data.privateKey as string,
    }),

    // A photo given as a link is saved now, so a later face check does not wait for the download.
    prefetchCardPortrait: (context: any) => {
      prefetchPortraits([
        getFaceAttribute(
          context.credentialWrapper?.verifiableCredential,
          context.vcMetadata?.format,
        ),
      ]);
    },

    logDownloaded: send(
      context => {
        const vcMetadata = context.vcMetadata;
        return ActivityLogEvents.LOG_ACTIVITY(
          VCActivityLog.getLogFromObject({
            _vcKey: vcMetadata.getVcKey(),
            type: 'VC_DOWNLOADED',
            timestamp: Date.now(),
            deviceName: '',
            issuer:
              context.selectedIssuer.credential_issuer_host ??
              context.credentialOfferCredentialIssuer,
            credentialConfigurationId: context.selectedCredentialType.id,
            ...VCActivityLog.namesFrom(vcMetadata),
          }),
          context.selectedIssuerWellknownResponse,
        );
      },
      {
        to: (context: any) => context.serviceRefs.activityLog,
      },
    ),
    sendSuccessEndEvent: (context: any) => {
      sendEndEvent(
        getEndEventData(
          TelemetryConstants.FlowType.vcDownload,
          TelemetryConstants.EndEventStatus.success,
          {'VC Key': context.keyType},
        ),
      );
    },

    sendErrorEndEvent: (context: any) => {
      sendEndEvent(
        getEndEventData(
          TelemetryConstants.FlowType.vcDownload,
          TelemetryConstants.EndEventStatus.failure,
          {'VC Key': context.keyType},
        ),
      );
    },

    sendImpressionEvent: () => {
      sendImpressionEvent(
        getImpressionEventData(
          TelemetryConstants.FlowType.vcDownload,
          TelemetryConstants.Screens.issuerList,
        ),
      );
    },

    sendPresentationAuthorizationImpressionEvent: () => {
      sendImpressionEvent(
        getImpressionEventData(
          TelemetryConstants.FlowType.presentationAuthorizationForVcDownload,
          TelemetryConstants.Screens.issuerList,
        ),
      );
    },

    updateVerificationErrorMessage: assign({
      verificationErrorMessage: (_, event: any) => {
        return (event.data as Error).message;
      },
    }),

    resetVerificationErrorMessage: model.assign({
      verificationErrorMessage: () => '',
    }),

    resetQrData: model.assign({
      qrData: () => '',
    }),

    sendDownloadingFailedToVcMeta: send(
      (_: any) => ({
        type: 'VC_DOWNLOADING_FAILED',
      }),
      {
        to: context => context.serviceRefs.vcMeta,
      },
    ),

    setOpenId4VPRef: assign({
      OpenId4VPRef: (context: any) => {
        const service = spawn(
          createOpenID4VPMachine(context.serviceRefs),
          OPENID4VP_REF_ID,
        );
        if (__DEV__) {
          service.subscribe(logState);
        }
        return service;
      },
    }),

    sendVPScanData: (context, event) => {
      return context.OpenId4VPRef.send({
        type: 'AUTHENTICATE_VIA_PRESENTATION',
        presentationRequest: event.presentationRequest,
        flowType: VCShareFlowType.OPENID4VP_AUTHORIZATION,
      });
    },

    sendSignedVP: (context, event) => {
      const vpTokenSigningResult = event.signedVPToken.data;
      VciClient.getInstance().sendSignedVP(vpTokenSigningResult);
    },

    sendVPConsentReject: () => {
      console.error('User declined to share VP for issuance authorization');
      VciClient.getInstance().abortPresentationFlow({
        code: OVP_ERROR_CODE.DECLINED,
        message: OVP_ERROR_MESSAGES.DECLINED,
      });
    },

    sendPresentationAuthorizationError: (_, event) => {
      console.error(
        'PRESENTATION_AUTHORIZATION_ERROR for issuance authorization',
      );
      VciClient.getInstance().abortPresentationFlow({
        code: 'PRESENTATION_AUTHORIZATION_ERROR',
        message: event.error,
      });
    },
  };
};
