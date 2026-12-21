import {
  ClaimDisclosurePath,
  DisclosuresByRequest,
  MatchingVcsResult,
  MatchResult,
  VCInfo,
} from './openid4vp.types';

function pathKey(path: ClaimDisclosurePath): string {
  return Array.isArray(path) ? JSON.stringify(path) : path;
}

/**
 * The claims each DCQL credential query asks of each card it matched, keyed by query id and then
 * VC key. A DCQL request names the exact claims to disclose, so they are not the holder's to pick.
 * Paths stay as DCQL path-pointer arrays (especially for mdoc `[namespace, elementIdentifier]`).
 * Kept per query: a card matched by two queries discloses, for each, only that query's claims.
 * Returns undefined for presentation-definition requests, where the holder picks them.
 */
export function toDcqlDisclosuresByRequest(
  matchingVcsResult: MatchingVcsResult | undefined,
): DisclosuresByRequest | undefined {
  const matches: Array<[string, VCInfo[] | MatchResult]> = Object.entries(
    matchingVcsResult?.matchingVCs ?? {},
  );
  if (
    matches.length === 0 ||
    matches.some(([, match]) => Array.isArray(match))
  ) {
    return undefined;
  }
  const disclosuresByRequest: DisclosuresByRequest = {};
  (matches as Array<[string, MatchResult]>).forEach(([queryId, match]) => {
    const byVc: Record<string, ClaimDisclosurePath[]> = {};
    match.matchingVcs?.forEach(({matchingVcInfo, matchedClaims}) => {
      const paths = (matchedClaims ?? []).map(claim => claim.path);
      const merged = [...(byVc[matchingVcInfo.vcKey] ?? []), ...paths];
      const seen = new Set<string>();
      byVc[matchingVcInfo.vcKey] = merged.filter(path => {
        const key = pathKey(path);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    });
    disclosuresByRequest[queryId] = byVc;
  });
  return disclosuresByRequest;
}

/**
 * The disclosures to share for each card the holder selected, per request it was selected for:
 * that query's claims for a DCQL request, otherwise the claims the holder picked on the card.
 */
export function selectedDisclosuresByRequest(
  selectedVcKeysByRequest: Record<string, string[]>,
  dcqlDisclosuresByRequest: DisclosuresByRequest | undefined,
  holderPickedDisclosuresByVc: Record<string, string[]>,
): DisclosuresByRequest {
  const disclosures: DisclosuresByRequest = {};
  Object.entries(selectedVcKeysByRequest).forEach(([requestId, vcKeys]) => {
    disclosures[requestId] = {};
    vcKeys.forEach(vcKey => {
      disclosures[requestId][vcKey] =
        (dcqlDisclosuresByRequest
          ? dcqlDisclosuresByRequest[requestId]?.[vcKey]
          : holderPickedDisclosuresByVc[vcKey]) ?? [];
    });
  });
  return disclosures;
}

