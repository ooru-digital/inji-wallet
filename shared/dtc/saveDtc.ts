import {Interpreter} from 'xstate';
import {VCFormat} from '../VCFormat';
import {VCMetadata} from '../VCMetadata';
import {MY_VCS_STORE_KEY} from '../constants';
import {UUID} from '../Utils';
import {StoreEvents} from '../../machines/store';
import {DtcEnvelope, dtcCodec, isDtcDataVerified} from './codec/DtcVcCodec';

type Actor = Pick<Interpreter<any, any, any>, 'send' | 'getSnapshot'>;

export const DTC_CREDENTIAL_CONFIGURATION_ID = 'icao_dtc_type1';

/** The stored passport cards, from the wallet's in-memory list. */
export function storedDtcs(vcMeta: Actor): DtcEnvelope[] {
  const myVcs = vcMeta.getSnapshot()?.context?.myVcs ?? {};
  return Object.values(myVcs as Record<string, any>)
    .filter(vc => vc?.vcMetadata?.format === VCFormat.icao_dtc_type1)
    .map(vc => dtcCodec.decode(vc?.verifiableCredential?.credential))
    .filter((e): e is DtcEnvelope => !!e);
}

/** Whether this passport (same issuing state and number) is already a card in the wallet. */
export function isDtcAlreadyStored(
  vcMeta: Actor,
  envelope: DtcEnvelope,
): boolean {
  const {issuing_country, document_number} = envelope.credentialSubject;
  return storedDtcs(vcMeta).some(
    stored =>
      stored.credentialSubject.issuing_country === issuing_country &&
      stored.credentialSubject.document_number === document_number,
  );
}

/**
 * Saves a passport read as a card, the same way a downloaded credential is saved: its data under
 * its own key in the encrypted store, its metadata at the front of the wallet's list, and both
 * handed to the wallet's in-memory list so Home shows it at once. Returns the card's key.
 */
export function saveDtcToWallet(
  services: {store: Actor; vcMeta: Actor},
  envelope: DtcEnvelope,
): string {
  const id = `${UUID.generate()}_passport`;
  const vcMetadata = new VCMetadata({
    id,
    requestId: id,
    timestamp: String(Date.now()),
    format: VCFormat.icao_dtc_type1,
    issuer: envelope.credentialSubject.issuing_country,
    issuerName: envelope.credentialSubject.issuing_country,
    credentialType: DTC_CREDENTIAL_CONFIGURATION_ID,
    isVerified: isDtcDataVerified(envelope),
    lastKnownStatusTimestamp: new Date().toISOString(),
  });
  const vc = {
    verifiableCredential: {
      credential: dtcCodec.toStored(envelope),
      credentialConfigurationId: DTC_CREDENTIAL_CONFIGURATION_ID,
      issuerLogo: {url: '', alt_text: ''},
      wellKnown: '',
    },
    vcMetadata,
  };
  services.store.send(StoreEvents.PREPEND(MY_VCS_STORE_KEY, vcMetadata));
  services.store.send(StoreEvents.SET(vcMetadata.getVcKey(), vc));
  services.vcMeta.send({type: 'VC_DOWNLOADED', vcMetadata, vc});
  services.vcMeta.send({type: 'VC_ADDED', vcMetadata});
  return vcMetadata.getVcKey();
}
