import {claimPathPointersToJsonPath} from '../../shared/openID4VP/OpenID4VPHelper';
import {
  DisclosuresByRequest,
  MatchingVcsResult,
  MatchResult,
  VCInfo,
} from '../../shared/openID4VP/openid4vp.types';

/**
 * The claims each DCQL credential query asks of each card it matched, keyed by query id and then
 * VC key. A DCQL request names the exact claims to disclose, so they are not the holder's to pick.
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
    const byVc: Record<string, string[]> = {};
    match.matchingVcs?.forEach(({matchingVcInfo, matchedClaims}) => {
      const paths = (matchedClaims ?? []).map(claim =>
        claimPathPointersToJsonPath(claim.path),
      );
      byVc[matchingVcInfo.vcKey] = Array.from(
        new Set([...(byVc[matchingVcInfo.vcKey] ?? []), ...paths]),
      );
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
