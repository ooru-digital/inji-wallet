import {StateFrom} from 'xstate';
import {
  getFaceAttribute,
  getMosipLogo,
  photoOrUndefined,
} from '../../components/VC/common/VCUtils';
import {VCMetadata} from '../../shared/VCMetadata';
import {qrLoginMachine} from './QrLoginMachine';
import {Credential} from '../VerifiableCredential/VCMetaMachine/vc';

type State = StateFrom<typeof qrLoginMachine>;

export function selectMyVcs(state: State) {
  return state.context.myVcs;
}

export function selectIsWaitingForData(state: State) {
  return state.matches('waitingForData');
}

export function selectDomainName(state: State) {
  return state.context.domainName;
}

export function selectIsLinkTransaction(state: State) {
  return state.matches('linkTransaction');
}

export function selectIsloadMyVcs(state: State) {
  return state.matches('loadMyVcs');
}

export function selectIsShowingVcList(state: State) {
  return state.matches('showvcList');
}

export function selectIsisVerifyingIdentity(state: State) {
  return state.matches('faceAuth');
}

export function selectIsInvalidIdentity(state: State) {
  return state.matches('invalidIdentity');
}

export function selectIsShowError(state: State) {
  return state.matches('ShowError');
}

export function selectIsRequestConsent(state: State) {
  return state.matches('requestConsent');
}

export function selectIsSendingAuthenticate(state: State) {
  return state.matches('sendingAuthenticate');
}

export function selectIsSendingConsent(state: State) {
  return state.matches('sendingConsent');
}

export function selectIsVerifyingSuccesful(state: State) {
  return state.matches('success');
}

export function selectCredential(state: State): Credential {
  const credential =
    state.context.selectedVc?.verifiableCredential?.credential ||
    state.context.selectedVc?.credential;
  return credential ? [credential] : credential;
}

export function selectVerifiableCredentialData(state: State) {
  const vcMetadata = new VCMetadata(state.context.selectedVc?.vcMetadata);
  return [
    {
      vcMetadata: vcMetadata,
      issuer: vcMetadata.issuer,
      issuerLogo:
        state.context.selectedVc?.verifiableCredential?.issuerLogo ||
        getMosipLogo(),
      // The card's own `face` first (what QR login always used), then the same photo lookup as
      // the other sharing flows (any photo field name, any card format), then `biometrics.face`.
      // Reading only `face` left most cards without a photo, so the face check confirmed a live
      // person but not that it was the card's holder. An empty value counts as missing.
      face:
        photoOrUndefined(
          state.context.selectedVc?.verifiableCredential?.credential
            ?.credentialSubject?.face,
        ) ??
        getFaceAttribute(
          state.context.selectedVc?.verifiableCredential,
          // The stored card carries its format at the top level (as the Bluetooth share reads it),
          // though QR login's VC type doesn't declare it.
          (state.context.selectedVc as {format?: string} | undefined)?.format ||
            vcMetadata.format,
          // Own photo fields only: a nested person's photo isn't the holder's.
          false,
        ) ??
        photoOrUndefined(
          state.context.selectedVc?.credential?.biometrics?.face,
        ),
      wellKnown: state.context.selectedVc?.verifiableCredential?.wellKnown,
    },
  ];
}

export function selectLinkTransactionResponse(state: State) {
  return state.context.linkTransactionResponse;
}

export function selectEssentialClaims(state: State) {
  return state.context.essentialClaims;
}

export function selectVoluntaryClaims(state: State) {
  return state.context.voluntaryClaims;
}

export function selectLogoUrl(state: State) {
  return state.context.logoUrl;
}

export function selectClientName(state: State) {
  return state.context.clientName;
}

export function selectErrorMessage(state: State) {
  return state.context.errorMessage;
}

export function selectIsSharing(state: State) {
  return state.context.isSharing;
}

export function selectIsQrLoginViaDeepLink(state: State) {
  return state.context.isQrLoginViaDeepLink;
}

export function selectIsFaceVerificationConsent(state: State) {
  return state.matches('faceVerificationConsent');
}
