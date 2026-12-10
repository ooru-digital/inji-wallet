// To bring back the Add to Wallet sheet, uncomment every block marked "Add to Wallet sheet"
// below and add `useState` back to this import.
import React, {useEffect, useRef, useState} from 'react';
import {Column} from '../../components/ui';
import {Theme} from '../../components/ui/styleUtils';
import {HomeRouteProps} from '../../routes/routeTypes';
import {MyVcsTab} from './MyVcsTab';
import {ViewVcModal} from './ViewVcModal';
import {useHomeScreen} from './HomeScreenController';
import {TabRef} from './HomeScreenMachine';
import {ActorRefFrom} from 'xstate';
import {ErrorMessageOverlay} from '../../components/MessageOverlay';
import {NfcTapShare} from './NfcTapShare';
import {Linking} from 'react-native';
import {BannerNotificationContainer} from '../../components/BannerNotificationContainer';
import {VCItemMachine} from '../../machines/VerifiableCredential/VCItemMachine/VCItemMachine';
import {VerifiableCredential} from '../../machines/VerifiableCredential/VCMetaMachine/vc';
import {IssuerScreenTabEvents} from '../../machines/Issuers/IssuersMachine';
import type {IssuersScreenParams} from '../Issuers/IssuersScreen';
import {BOTTOM_TAB_ROUTES} from '../../routes/routesConstants';
import {CREDENTIAL_OFFER_SCHEME} from '../../shared/openId4VCI/credentialOffer';
import {
  AADHAAR_APP_SOURCE,
  CredmanAddRequest,
  parseCredmanAddLink,
} from '../../shared/credman/credmanIssuance';
import {AddToWalletSheet} from '../../components/addCredential/AddToWalletSheet';

// getInitialURL keeps returning the launch link for the life of the process, and HomeScreen
// remounts after a logout, so the launch link must only be handled once.
let isInitialUrlHandled = false;

export const HomeScreen: React.FC<HomeRouteProps> = props => {
  const controller = useHomeScreen(props);
  const pendingCredentialOffer = useRef('');
  // "Add <card>" picked in Credential Manager's sheet: the issuer and card to download.
  const pendingCredmanAdd = useRef<CredmanAddRequest | null>(null);

  // The + button and Add card open the Add to Wallet sheet. The way picked there opens
  // once the sheet has closed, so the next screen doesn't slide in under it.
  const [isAddToWalletVisible, setIsAddToWalletVisible] = useState(false);
  // Refs, for the link listener: it is set up once and would otherwise see the first values.
  // The sheet counts as shown from opening until it has finished closing, however it closes.
  const isAddToWalletShown = useRef(false);
  const afterAddToWalletCloses = useRef<(() => void) | null>(null);
  const isOfferWaitingForSheet = useRef(false);
  const openAddToWallet = () => {
    isAddToWalletShown.current = true;
    setIsAddToWalletVisible(true);
  };
  const closeAddToWalletThen = (next?: () => void) => {
    // A pick made while an offer waits for the sheet to close doesn't replace the offer.
    if (next && !isOfferWaitingForSheet.current) {
      afterAddToWalletCloses.current = next;
    }
    setIsAddToWalletVisible(false);
  };
  const onAddToWalletClosed = () => {
    const next = afterAddToWalletCloses.current;
    afterAddToWalletCloses.current = null;
    isOfferWaitingForSheet.current = false;
    isAddToWalletShown.current = false;
    next?.();
  };

  // An offer that arrives while the sheet is shown takes the place of any pick and opens once
  // the sheet has gone, so the sheet isn't left over the download.
  const startCredentialOfferDownload = (url: string) => {
    pendingCredentialOffer.current = url;
    if (isAddToWalletShown.current) {
      afterAddToWalletCloses.current = controller.GOTO_ISSUERS;
      isOfferWaitingForSheet.current = true;
      setIsAddToWalletVisible(false);
    } else {
      controller.GOTO_ISSUERS();
    }
  };

  // Same path as an offer: the issuers screen opens on that issuer and picks the card.
  const startCredmanAddDownload = (request: CredmanAddRequest) => {
    pendingCredentialOffer.current = '';
    pendingCredmanAdd.current = request;
    if (isAddToWalletShown.current) {
      afterAddToWalletCloses.current = controller.GOTO_ISSUERS;
      isOfferWaitingForSheet.current = true;
      setIsAddToWalletVisible(false);
    } else {
      controller.GOTO_ISSUERS();
    }
  };

  useEffect(() => {
    const onLink = (url: string | null) => {
      if (url?.startsWith(CREDENTIAL_OFFER_SCHEME)) {
        startCredentialOfferDownload(url);
        return;
      }
      const credmanAdd = parseCredmanAddLink(url);
      // Aadhaar comes from the Aadhaar app's "Add to wallet", not an issuer here: the wallet
      // just opens until that hand-off exists.
      if (credmanAdd && credmanAdd.issuerId !== AADHAAR_APP_SOURCE) {
        startCredmanAddDownload(credmanAdd);
      }
    };

    if (!isInitialUrlHandled) {
      isInitialUrlHandled = true;
      Linking.getInitialURL().then(onLink);
    }
    const subscription = Linking.addEventListener('url', ({url}) =>
      onLink(url),
    );
    return () => subscription.remove();
  }, []);

  const scannedCredentialOffer = props.route.params?.credentialOfferUrl;
  useEffect(() => {
    if (!scannedCredentialOffer) return;
    props.navigation.setParams({credentialOfferUrl: undefined});
    startCredentialOfferDownload(scannedCredentialOffer);
  }, [scannedCredentialOffer]);

  useEffect(() => {
    if (controller.IssuersService) {
      const credentialOfferUrl = pendingCredentialOffer.current || undefined;
      if (credentialOfferUrl) {
        controller.IssuersService.send(
          IssuerScreenTabEvents.SCAN_CREDENTIAL_OFFER_QR_CODE(),
        );
        controller.IssuersService.send(
          IssuerScreenTabEvents.QR_CODE_SCANNED(credentialOfferUrl),
        );
        pendingCredentialOffer.current = '';
      }
      const credmanAdd = pendingCredmanAdd.current ?? undefined;
      pendingCredmanAdd.current = null;
      navigateToIssuers(credentialOfferUrl, credmanAdd);
    }
  }, [controller.IssuersService]);

  useEffect(() => {
    if (controller.isMinimumStorageLimitReached) {
      pendingCredentialOffer.current = '';
    }
  }, [controller.isMinimumStorageLimitReached]);

  const navigateToIssuers = (
    credentialOfferUrl?: string,
    credmanAdd?: CredmanAddRequest,
  ) => {
    const params: IssuersScreenParams = {
      service: controller.IssuersService,
      credentialOfferUrl,
      credmanAdd,
    };
    props.navigation.navigate('IssuersScreen', params);
  };

  return (
    <React.Fragment>
      <BannerNotificationContainer />
      <NfcTapShare />
      <Column fill backgroundColor={Theme.Colors.lightGreyBackgroundColor}>
        {controller.haveTabsLoaded && (
          <Column fill>
            <MyVcsTab
              isVisible={controller.activeTab === 0}
              onAddCredential={openAddToWallet}
              service={controller.tabRefs.myVcs}
              vcItemActor={controller.selectedVc}
              isViewingVc={controller.isViewingVc}
              openVcKey={props.route.params?.openVcKey}
              onVcOpened={() =>
                props.navigation.setParams({openVcKey: undefined})
              }
              highlightVcKey={props.route.params?.highlightVcKey}
              onHighlightTaken={() =>
                props.navigation.setParams({highlightVcKey: undefined})
              }
            />
          </Column>
        )}
      </Column>

      <AddToWalletSheet
        isVisible={isAddToWalletVisible}
        onScanToAdd={() =>
          closeAddToWalletThen(() =>
            props.navigation.navigate(BOTTOM_TAB_ROUTES.share),
          )
        }
        // No offer is pending, so the Issuers screen opens on its list of issuers.
        onSearchIssuers={() => closeAddToWalletThen(controller.GOTO_ISSUERS)}
        onCancel={() => closeAddToWalletThen()}
        onClosed={onAddToWalletClosed}
      />

      <ErrorMessageOverlay
        translationPath={'MyVcsTab'}
        isVisible={controller.isMinimumStorageLimitReached}
        error={'errors.storageLimitReached'}
        onDismiss={controller.DISMISS}
      />
      {controller.selectedVc && (
        <ViewVcModal
          isVisible={controller.isViewingVc}
          onDismiss={controller.DISMISS_MODAL}
          vcItemActor={controller.selectedVc}
          activeTab={controller.activeTab}
          flow="downloadedVc"
        />
      )}
    </React.Fragment>
  );
};

export interface HomeScreenTabProps {
  isViewingVc: any;
  isVisible: boolean;
  service: TabRef;
  vcItemActor: ActorRefFrom<typeof VCItemMachine>;
  vc: VerifiableCredential | Credential;
  /** The header's + button and Add card: ask how to add a credential. */
  onAddCredential?: () => void;
  /** Opens this credential's detail view as soon as its card has loaded. */
  openVcKey?: string;
  onVcOpened?: () => void;
  /** A just-downloaded credential, marked as new on the wallet home. */
  highlightVcKey?: string;
  /** Called once the home has taken it up, so it isn't applied again. */
  onHighlightTaken?: () => void;
}
