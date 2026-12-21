import {
  EmitterSubscription,
  NativeEventEmitter,
  NativeModules,
} from 'react-native';
import {__AppId} from '../GlobalVariables';
import {
  SelectedCredentialsForVPSharing,
  VerifiableCredential,
} from '../../machines/VerifiableCredential/VCMetaMachine/vc';
import {
  getWalletConfig,
  jsonLdCanonicalize,
} from '../openID4VP/OpenID4VPHelper';
import {WALLET_REDIRECT_URI} from '../constants';
import {resolveWalletClientId} from '../openId4VCI/clientAssertion';

const emitter = new NativeEventEmitter(NativeModules.InjiVciClient);

export type VciClientErrorResponse = {
  code?: string;
  message?: string;
  issuerErrorCode?: string;
  issuerErrorMessage?: string;
};
class VciClient {
  private static instance: VciClient;
  private InjiVciClient = NativeModules.InjiVciClient;
  private flowListeners: EmitterSubscription[] = [];

  private constructor() {
    this.InjiVciClient.init(__AppId.getValue());
  }

  /**
   * A cancelled download's native call never settles, so its `finally` never removes its
   * listeners; without this they would keep forwarding the next download's events.
   */
  private replaceFlowListeners(listeners: EmitterSubscription[]) {
    this.flowListeners.forEach(listener => listener.remove());
    this.flowListeners = listeners;
  }

  static getInstance(): VciClient {
    if (!VciClient.instance) {
      VciClient.instance = new VciClient();
    }
    return VciClient.instance;
  }

  // iOS only: the event name is this module's own, and the reply carries the request's id, so it
  // never answers an OpenID4VP canonicalisation request.
  private addJsonLdCanonicalizerCallback = (): EmitterSubscription =>
    emitter.addListener(
      'onVciJsonLdCanonicalize',
      ({requestId, data}: {requestId: string; data: string}) => {
        jsonLdCanonicalize(data)
          .then(result => {
            this.InjiVciClient.sendJsonLdCanonicalizeResultFromJS(
              requestId,
              result,
            );
          })
          .catch(error => {
            this.InjiVciClient.notifyCanonicalizationFailureFromJS(
              requestId,
              'server_error',
              'An error occurred during JSON-LD canonicalization',
            );
            console.error('Error during JSON-LD canonicalization: ', error);
          });
      },
    );

  async sendProof(jwt: string) {
    this.InjiVciClient.sendProofFromJS(jwt);
  }

  async sendSelectedCredentialsForVPSharing(
    credentials: SelectedCredentialsForVPSharing,
  ) {
    this.InjiVciClient.sendSelectedCredentialsForVPSharingFromJS(credentials);
  }

  async sendSignedVP(vpTokenSigningResult: object) {
    await this.InjiVciClient.sendVPTokenSigningResultFromJS(
      vpTokenSigningResult,
    );
  }

  async sendAuthCode(authCode: string) {
    this.InjiVciClient.sendAuthCodeFromJS(authCode);
  }

  async sendTxCode(code: string) {
    this.InjiVciClient.sendTxCodeFromJS(code);
  }

  async sendIssuerConsent(consent: boolean) {
    this.InjiVciClient.sendIssuerTrustResponseFromJS(consent);
  }

  async sendTokenResponse(json: string) {
    this.InjiVciClient.sendTokenResponseFromJS(json);
  }

  async generateTokenDPoPProof(dpopNonce: string): Promise<string> {
    return await this.InjiVciClient.generateTokenDPoPProof(dpopNonce);
  }

  async getIssuerMetadata(issuerUri: string): Promise<object> {
    const response = await this.InjiVciClient.getIssuerMetadata(issuerUri);
    return JSON.parse(response);
  }

  async requestCredentialByOffer(
    credentialOffer: string,
    getTxCode: (
      inputMode: string | undefined,
      description: string | undefined,
      length: number | undefined,
    ) => void,
    getProofJwt: (
      credentialIssuer: string,
      cNonce: string | null,
      proofSigningAlgosSupported: string[] | null,
      cryptographicBindingMethodsSupported: string[] | null,
      proofTypesSupported: string[] | null,
    ) => void,
    navigateToAuthView: (authorizationEndpoint: string) => void,
    requestTokenResponse: (tokenRequest: object) => void,
    requestTrustIssuerConsent: (
      credentialIssuer: string,
      issuerDisplay: object[],
    ) => void,
    handlePresentationRequest: (presentationRequest: object) => void,
    signPresentation: (vpTokenSigningRequest: object) => void,
  ): Promise<any> {
    const proofListener = emitter.addListener(
      'onRequestProof',
      ({
        credentialIssuer,
        cNonce,
        proofSigningAlgorithmsSupported,
        cryptographicBindingMethodsSupported,
        proofTypesSupported,
      }) => {
        getProofJwt(
          credentialIssuer,
          cNonce,
          JSON.parse(proofSigningAlgorithmsSupported),
          JSON.parse(cryptographicBindingMethodsSupported ?? '[]'),
          JSON.parse(proofTypesSupported ?? '[]'),
        );
      },
    );

    const presentationRequestListener = emitter.addListener(
      'onPresentationRequest',
      ({presentationRequest}) => {
        handlePresentationRequest(JSON.parse(presentationRequest));
      },
    );

    const signVPListener = emitter.addListener(
      'onRequestSignedVPToken',
      ({vpTokenSigningRequest}) => {
        signPresentation(vpTokenSigningRequest);
      },
    );

    const authListener = emitter.addListener(
      'onRequestAuthCode',
      ({authorizationUrl}) => {
        navigateToAuthView(authorizationUrl);
      },
    );

    const txCodeListener = emitter.addListener(
      'onRequestTxCode',
      ({inputMode, description, length}) => {
        getTxCode(inputMode, description, length);
      },
    );

    const tokenResponseListener = emitter.addListener(
      'onRequestTokenResponse',
      ({tokenRequest}) => {
        requestTokenResponse(tokenRequest);
      },
    );

    const trustIssuerListener = emitter.addListener(
      'onCheckIssuerTrust',
      ({credentialIssuer, issuerDisplay}) => {
        requestTrustIssuerConsent(credentialIssuer, JSON.parse(issuerDisplay));
      },
    );

    const listeners = [
      proofListener,
      authListener,
      txCodeListener,
      tokenResponseListener,
      trustIssuerListener,
      presentationRequestListener,
      signVPListener,
      this.addJsonLdCanonicalizerCallback(),
    ];
    this.replaceFlowListeners(listeners);

    let response = '';
    try {
      const clientMetadata = {
        clientId: resolveWalletClientId(),
        redirectUri: WALLET_REDIRECT_URI,
      };
      const openId4VpWalletConfig = await getWalletConfig();
      response = await this.InjiVciClient.requestCredentialByOffer(
        credentialOffer,
        JSON.stringify(clientMetadata),
        openId4VpWalletConfig,
      );
    } catch (error) {
      console.error('Error requesting credential by offer:', error);
      const errorResponse: VciClientErrorResponse = {
        code: error?.code ?? 'UNKNOWN_ERROR',
        message: error?.message ?? 'An unknown error occurred',
        issuerErrorCode: error?.userInfo?.issuerErrorCode,
        issuerErrorMessage: error?.userInfo?.issuerErrorDescription,
      };
      throw errorResponse;
    } finally {
      listeners.forEach(listener => listener.remove());
    }

    const parsedResponse = JSON.parse(response);
    return {
      credential: {
        credential: parsedResponse.credential,
      } as VerifiableCredential,
      credentialConfigurationId: parsedResponse.credentialConfigurationId ?? '',
      credentialIssuer: parsedResponse.credentialIssuer ?? '',
    };
  }

  async requestCredentialFromTrustedIssuer(
    credentialIssuerUri: string,
    credentialConfigurationId: string,
    clientMetadata: object,
    getProofJwt: (
      credentialIssuer: string,
      cNonce: string | null,
      proofSigningAlgosSupported: string[] | null,
      cryptographicBindingMethodsSupported: string[] | null,
      proofTypesSupported: string[] | null,
    ) => void,
    navigateToAuthView: (authorizationEndpoint: string) => void,
    requestTokenResponse: (tokenRequest: object) => void,
    handlePresentationRequest: (presentationRequest: object) => void,
    signPresentation: (vpTokenSigningRequest: object) => void,
  ): Promise<any> {
    const proofListener = emitter.addListener(
      'onRequestProof',
      ({
        credentialIssuer,
        cNonce,
        proofSigningAlgorithmsSupported,
        cryptographicBindingMethodsSupported,
        proofTypesSupported,
      }) => {
        getProofJwt(
          credentialIssuer,
          cNonce,
          JSON.parse(proofSigningAlgorithmsSupported),
          JSON.parse(cryptographicBindingMethodsSupported ?? '[]'),
          JSON.parse(proofTypesSupported ?? '[]'),
        );
      },
    );

    const presentationRequestListener = emitter.addListener(
      'onPresentationRequest',
      ({presentationRequest}) => {
        handlePresentationRequest(JSON.parse(presentationRequest));
      },
    );

    const signVPListener = emitter.addListener(
      'onRequestSignedVPToken',
      ({vpTokenSigningRequest}) => {
        signPresentation(vpTokenSigningRequest);
      },
    );

    const authListener = emitter.addListener(
      'onRequestAuthCode',
      ({authorizationUrl}) => {
        navigateToAuthView(authorizationUrl);
      },
    );

    const tokenResponseListener = emitter.addListener(
      'onRequestTokenResponse',
      ({tokenRequest}) => {
        requestTokenResponse(tokenRequest);
      },
    );

    const listeners = [
      proofListener,
      authListener,
      tokenResponseListener,
      presentationRequestListener,
      signVPListener,
      this.addJsonLdCanonicalizerCallback(),
    ];
    this.replaceFlowListeners(listeners);

    let response = '';
    try {
      const openId4VpWalletConfig = await getWalletConfig();
      response = await this.InjiVciClient.requestCredentialFromTrustedIssuer(
        credentialIssuerUri,
        credentialConfigurationId,
        JSON.stringify(clientMetadata),
        openId4VpWalletConfig,
      );
    } catch (error) {
      console.error('Error requesting credential from trusted issuer:', error);
      const errorResponse: VciClientErrorResponse = {
        code: error?.code ?? 'UNKNOWN_ERROR',
        message: error?.message ?? 'An unknown error occurred',
        issuerErrorCode: error?.userInfo?.issuerErrorCode,
        issuerErrorMessage: error?.userInfo?.issuerErrorDescription,
      };
      throw errorResponse;
    } finally {
      listeners.forEach(listener => listener.remove());
    }

    const parsedResponse = JSON.parse(response);
    return {
      credential: {
        credential: parsedResponse.credential,
      } as VerifiableCredential,
      credentialConfigurationId: parsedResponse.credentialConfigurationId ?? '',
      credentialIssuer: parsedResponse.credentialIssuer ?? '',
    };
  }

  abortPresentationFlow(error: {code: string; message: string}) {
    console.debug(`message ${error.message}`);
    this.InjiVciClient.abortPresentationFlowFromJS(error.code, error.message);
  }
}

export default VciClient;
