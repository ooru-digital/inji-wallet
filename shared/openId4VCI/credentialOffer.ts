import type {displayType} from '../../machines/Issuers/IssuersMachine';
import {getDisplayObjectForCurrentLanguage} from './Utils';
import {withCredentialDisplay} from './credentialDisplay';

const OFFER_FETCH_TIMEOUT_MS = 5000;
export const CREDENTIAL_OFFER_SCHEME = 'openid-credential-offer://';

/**
 * Whether a scanned QR is an issuer's credential offer, rather than a verifier's request. The
 * offer is either the `openid-credential-offer://` scheme or any link carrying the offer inline
 * (`credential_offer=`) or by reference (`credential_offer_uri=`).
 */
export function isCredentialOffer(qrCode: string): boolean {
  if (qrCode.startsWith(CREDENTIAL_OFFER_SCHEME)) {
    return true;
  }
  try {
    const params = parseQueryParams(qrCode);
    return !!(params.credential_offer || params.credential_offer_uri);
  } catch {
    // A QR that isn't a link can hold a stray `%`, which decodeURIComponent rejects.
    return false;
  }
}

/** The last by-reference offer fetched, shared by the download and its consent screen. */
let fetchedOffer: {uri: string; request: Promise<unknown>} | undefined;

function fetchOfferByReference(uri: string): Promise<unknown> {
  if (fetchedOffer?.uri !== uri) {
    const request = fetchOfferUri(uri, response => response.json());
    fetchedOffer = {uri, request};
    request.catch(() => {
      if (fetchedOffer?.request === request) {
        fetchedOffer = undefined;
      }
    });
  }
  return fetchedOffer.request;
}

/**
 * The scanned offer, with a by-reference offer replaced by its content so the VCI library doesn't
 * fetch it again and the consent screen reuses this fetch. The scanned offer is returned unchanged
 * when the fetch fails or doesn't return an offer, and the library then reports the failure.
 */
export async function withOfferInline(offer: string): Promise<string> {
  return (await readOfferInline(offer)).offer;
}

/**
 * As withOfferInline, and says whether the offer was fetched from the issuer here. Fetching a
 * by-reference offer claims it on the issuer's side.
 */
export async function readOfferInline(
  offer: string,
): Promise<{offer: string; fetched: boolean}> {
  const unchanged = {offer, fetched: false};
  const uri = parseQueryParams(offer).credential_offer_uri;
  if (!uri?.startsWith('https://')) {
    return unchanged;
  }
  // A new download asks the issuer again, in case the offer was claimed since.
  fetchedOffer = undefined;
  const request = fetchOfferByReference(uri);
  try {
    const offerObject = (await request) as {
      credential_issuer?: unknown;
    } | null;
    if (typeof offerObject?.credential_issuer !== 'string') {
      // Not an offer (an error answer); the consent screen must not reuse it. A newer download
      // may have cached its own fetch meanwhile, which stays.
      if (fetchedOffer?.request === request) {
        fetchedOffer = undefined;
      }
      return unchanged;
    }
    return {
      offer: `${CREDENTIAL_OFFER_SCHEME}?credential_offer=${encodeURIComponent(
        JSON.stringify(offerObject),
      )}`,
      fetched: true,
    };
  } catch {
    return unchanged;
  }
}

/**
 * The `credential_configuration_ids` of a scanned credential offer, which the VCI library leaves out
 * of the trust callback. The offer is either inline (`credential_offer=`) or by reference
 * (`credential_offer_uri=`); a by-reference offer reuses the download's fetch. Only https links
 * are fetched, with a timeout.
 */
export async function getOfferedCredentialConfigurationIds(
  offer: string,
): Promise<string[]> {
  const params = parseQueryParams(offer);
  let offerObject: {credential_configuration_ids?: unknown};
  if (params.credential_offer) {
    offerObject = JSON.parse(params.credential_offer);
  } else if (params.credential_offer_uri) {
    if (!params.credential_offer_uri.startsWith('https://')) {
      return [];
    }
    offerObject = (await fetchOfferByReference(
      params.credential_offer_uri,
    )) as typeof offerObject;
  } else {
    return [];
  }
  const ids = offerObject?.credential_configuration_ids;
  return Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === 'string')
    : [];
}

/**
 * The `credential_issuer` of an offer given inline (`credential_offer=`), as `withOfferInline`
 * returns it; '' when there is none. Used when the download's result doesn't name its issuer.
 */
export function credentialIssuerOfInlineOffer(offer: string): string {
  try {
    const inline = parseQueryParams(offer).credential_offer;
    const issuer = inline ? JSON.parse(inline)?.credential_issuer : undefined;
    return typeof issuer === 'string' ? issuer : '';
  } catch {
    return '';
  }
}

/**
 * Display names, in the current language, of the given credential configurations from the
 * issuer's metadata. Configurations without a display name are left out.
 */
export function getCredentialConfigurationNames(
  issuerMetadata: {credential_configurations_supported?: object},
  configurationIds: string[],
): string[] {
  const supported = (issuerMetadata?.credential_configurations_supported ??
    {}) as Record<
    string,
    {display?: displayType[]; credential_metadata?: {display?: displayType[]}}
  >;
  return configurationIds
    .map(id => {
      const configuration = supported[id];
      if (!configuration) {
        return '';
      }
      // The same rule as the issuer's type list (an empty top-level display counts as absent).
      const display = withCredentialDisplay(configuration).display as
        | displayType[]
        | undefined;
      // Display metadata is optional; without a name, the configuration's ID stands in.
      return (
        (display && getDisplayObjectForCurrentLanguage(display)?.name) || id
      );
    })
    .filter((name): name is string => !!name);
}

/**
 * Whether a by-reference offer has already been claimed: the issuer answers 409, or an
 * `invalid_offer` body under any status (CredIssuer sends it with a 200). Asked after a download
 * fails, because the VCI library drops the issuer's answer when it can't read the offer. Any doubt
 * answers false.
 */
export async function isCredentialOfferAlreadyUsed(
  offer: string,
): Promise<boolean> {
  const offerUri = parseQueryParams(offer).credential_offer_uri;
  if (!offerUri?.startsWith('https://')) {
    return false;
  }
  try {
    return await fetchOfferUri(offerUri, async response => {
      if (response.status === 409) {
        return true;
      }
      const body = await response.json().catch(() => null);
      return body?.error === 'invalid_offer';
    });
  } catch {
    return false;
  }
}

/** Fetches an offer link, giving up after OFFER_FETCH_TIMEOUT_MS including reading the body. */
async function fetchOfferUri<T>(
  uri: string,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OFFER_FETCH_TIMEOUT_MS);
  try {
    return await read(
      await fetch(uri, {
        headers: {Accept: 'application/json'},
        signal: controller.signal,
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

function parseQueryParams(url: string): Record<string, string> {
  const queryStart = url.indexOf('?');
  if (queryStart === -1) {
    return {};
  }
  const params: Record<string, string> = {};
  url
    .slice(queryStart + 1)
    .split('&')
    .forEach(pair => {
      const separator = pair.indexOf('=');
      if (separator === -1) {
        return;
      }
      const key = decodeURIComponent(pair.slice(0, separator));
      params[key] = decodeURIComponent(
        pair.slice(separator + 1).replace(/\+/g, ' '),
      );
    });
  return params;
}
