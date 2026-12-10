import {NativeModules} from 'react-native';
import {CACHED_API} from '../api';
import {isAndroid} from '../constants';
import {VCFormat, isSdJwtFormat} from '../VCFormat';
import {
  Protocols,
  getDisplayObjectForCurrentLanguage,
} from '../openId4VCI/Utils';
import type {displayType} from '../../machines/Issuers/IssuersMachine';

/**
 * "Add on this device" in Android Credential Manager's sheet: tells the native side which cards
 * the wallet's issuers offer, so a verifier asking for one the wallet doesn't hold sees
 * "CredIssuer Wallet - Add <card>". Built from each issuer's OpenID4VCI metadata (mdoc docType /
 * SD-JWT vct), so whatever the issuers offer (Aadhaar included, once an issuer offers it) is
 * covered without naming any credential here.
 *
 * Picking the entry opens the wallet on a `credissuer-credman://add?issuer=…&configuration=…`
 * link; see {@link parseCredmanAddLink}.
 */

export const CREDMAN_ADD_LINK_PREFIX = 'credissuer-credman://add';

export type CredmanAddRequest = {issuerId: string; configurationId: string};

type Obtainable = {
  issuerId: string;
  configurationId: string;
  format: string;
  type: string;
  name: string;
  issuerName?: string;
};

type CredmanIssuanceNative = {
  setObtainableCredentials: (items: Obtainable[]) => Promise<void>;
};

const native = (): CredmanIssuanceNative | undefined =>
  (NativeModules as {CredmanPresentation?: CredmanIssuanceNative})
    .CredmanPresentation;

type IssuerListItem = {
  issuer_id: string;
  protocol?: string;
  credential_issuer_host?: string;
  display?: displayType[];
};

type CredentialConfiguration = {
  format?: string;
  doctype?: string;
  vct?: string;
  display?: displayType[];
  credential_metadata?: {display?: displayType[]};
};

const displayName = (display?: displayType[]) =>
  (display?.length && getDisplayObjectForCurrentLanguage(display)?.name) ||
  undefined;

/** The cards one issuer's metadata offers in a format Credential Manager can match. */
export function obtainableFromIssuer(
  issuer: IssuerListItem,
  wellknown: {credential_configurations_supported?: object} | undefined,
): Obtainable[] {
  const supported = (wellknown?.credential_configurations_supported ??
    {}) as Record<string, CredentialConfiguration>;
  const issuerName = displayName(issuer.display);
  const result: Obtainable[] = [];
  for (const [configurationId, configuration] of Object.entries(supported)) {
    const format = configuration?.format;
    const type =
      format === VCFormat.mso_mdoc
        ? configuration.doctype
        : isSdJwtFormat(format)
        ? configuration.vct
        : undefined;
    if (!format || !type) {
      continue;
    }
    result.push({
      issuerId: issuer.issuer_id,
      configurationId,
      format,
      type,
      name:
        displayName(
          configuration.display ?? configuration.credential_metadata?.display,
        ) ?? configurationId,
      issuerName,
    });
  }
  return result;
}

/**
 * Cards the wallet gets from outside its issuer list. Aadhaar is downloaded through the Aadhaar
 * app's "Add to wallet" (Credential Manager create), so it has no issuer entry to read it from.
 */
export const AADHAAR_APP_SOURCE = 'uidai-aadhaar-app';
const OBTAINABLE_OUTSIDE_ISSUER_LIST: Obtainable[] = [
  {
    issuerId: AADHAAR_APP_SOURCE,
    configurationId: 'in.gov.uidai.aadhaar.1',
    format: VCFormat.mso_mdoc,
    type: 'in.gov.uidai.aadhaar.1',
    name: 'Aadhaar',
  },
];

let refreshed = false;

/**
 * Sends the obtainable cards to the native side, once per app run. Uses the same cached requests
 * as the issuer list, so this costs a network round trip only for metadata not seen recently.
 */
export async function refreshCredmanObtainable(): Promise<void> {
  if (refreshed || !isAndroid() || !native()) {
    return;
  }
  refreshed = true;
  try {
    const issuers = ((await CACHED_API.fetchIssuers()) ??
      []) as IssuerListItem[];
    const obtainable: Obtainable[] = [...OBTAINABLE_OUTSIDE_ISSUER_LIST];
    for (const issuer of issuers) {
      const host = issuer.credential_issuer_host;
      if (issuer.protocol === Protocols.OTP || !host) {
        continue;
      }
      try {
        const wellknown = await CACHED_API.fetchIssuerWellknownConfig(
          host,
          host,
          true,
        );
        obtainable.push(...obtainableFromIssuer(issuer, wellknown));
      } catch (e) {
        console.warn(
          `[credman] no metadata for issuer ${issuer.issuer_id}`,
          (e as Error)?.message ?? e,
        );
      }
    }
    await native()!.setObtainableCredentials(obtainable);
    console.log(`[credman] ${obtainable.length} obtainable card type(s)`);
  } catch (e) {
    // Tried again on the next app run.
    refreshed = false;
    console.warn('[credman] obtainable refresh failed', (e as Error)?.message ?? e);
  }
}

/** The issuer and credential configuration of an "Add <card>" link, or null. */
export function parseCredmanAddLink(
  url: string | null | undefined,
): CredmanAddRequest | null {
  if (!url?.startsWith(CREDMAN_ADD_LINK_PREFIX)) {
    return null;
  }
  const query = url.split('?')[1] ?? '';
  const params: Record<string, string> = {};
  for (const pair of query.split('&')) {
    const [key, value = ''] = pair.split('=');
    if (key) {
      params[decodeURIComponent(key)] = decodeURIComponent(
        value.replace(/\+/g, ' '),
      );
    }
  }
  return params.issuer && params.configuration
    ? {issuerId: params.issuer, configurationId: params.configuration}
    : null;
}
