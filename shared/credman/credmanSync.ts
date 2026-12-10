import {NativeModules} from 'react-native';
import {isAndroid} from '../constants';
import {VCFormat, isSdJwtFormat} from '../VCFormat';
import {VCMetadata} from '../VCMetadata';
import type {VC} from '../../machines/VerifiableCredential/VCMetaMachine/vc';

/**
 * Mirrors the wallet's cards into the native Credential Manager store (Android only), so that
 * any verifier calling the Digital Credentials API / CredentialManager.getCredential can be
 * offered them in the system bottom sheet. Matching against the verifier's DCQL / ISO request
 * happens in Credential Manager with the claims registered for each card; nothing here is
 * specific to a credential type.
 *
 * Only mso_mdoc and SD-JWT VC cards are sent: Credential Manager has no matcher or response
 * format for ldp_vc.
 */

type CredmanCard = {
  id: string;
  format: string;
  credential: string;
  title?: string;
  subtitle?: string;
};

type CredmanNative = {
  syncCredentials: (cards: CredmanCard[]) => Promise<void>;
  clear: () => Promise<void>;
};

const native = (): CredmanNative | undefined =>
  (NativeModules as {CredmanPresentation?: CredmanNative}).CredmanPresentation;

const SYNC_DELAY_MS = 500;
let pending: ReturnType<typeof setTimeout> | undefined;

export function cardsForCredman(
  myVcsMetadata: VCMetadata[] | undefined,
  myVcs: Record<string, VC> | undefined,
): CredmanCard[] {
  const cards: CredmanCard[] = [];
  for (const raw of myVcsMetadata ?? []) {
    const metadata = raw instanceof VCMetadata ? raw : new VCMetadata(raw);
    const format = metadata.format;
    if (format !== VCFormat.mso_mdoc && !isSdJwtFormat(format)) {
      continue;
    }
    const id = metadata.getVcKey();
    const credential = (
      myVcs?.[id]?.verifiableCredential as {credential?: unknown} | undefined
    )?.credential;
    if (typeof credential !== 'string' || credential.length === 0) {
      continue;
    }
    cards.push({
      id,
      format,
      credential,
      title: metadata.credentialType || undefined,
      subtitle: metadata.issuerName || undefined,
    });
  }
  return cards;
}

/**
 * Schedules a sync of the current cards. Called on every change to the card list, so calls are
 * coalesced; the native side also skips the work when nothing changed.
 */
export function scheduleCredmanSync(
  myVcsMetadata: VCMetadata[] | undefined,
  myVcs: Record<string, VC> | undefined,
): void {
  if (!isAndroid() || !native()) {
    return;
  }
  const cards = cardsForCredman(myVcsMetadata, myVcs);
  if (pending) {
    clearTimeout(pending);
  }
  pending = setTimeout(() => {
    pending = undefined;
    native()!
      .syncCredentials(cards)
      .then(() => console.log(`[credman] synced ${cards.length} card(s)`))
      .catch(e => console.warn('[credman] sync failed', e?.message ?? e));
  }, SYNC_DELAY_MS);
}

export function clearCredman(): void {
  if (!isAndroid() || !native()) {
    return;
  }
  if (pending) {
    clearTimeout(pending);
    pending = undefined;
  }
  native()!
    .clear()
    .catch(e => console.warn('[credman] clear failed', e?.message ?? e));
}
