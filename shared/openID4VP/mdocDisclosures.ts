import {Buffer} from 'buffer';

import {CborRaw, encodeCbor} from '../mdoc/cborEncodeMinimal';
import {
  buildDisclosedNameSpaces,
  IndexedIssuerSignedItem,
  parseIssuerSignedCredential,
  ParsedIssuerSignedCredential,
} from '../mdoc/presentment/issuerSigned';

/** DCQL mdoc claim path tokens, or a legacy dotted `<namespace>.<element>` string. */
export type MdocClaimPath = string | Array<string | number | null>;

/**
 * Resolves a DCQL mdoc claim path to the credential element. Paths are `[namespace,
 * elementIdentifier]` — matched as that exact pair, never rebuilt into a dotted string
 * (namespaces may themselves contain dots).
 */
function findElementForClaimPath(
  credential: ParsedIssuerSignedCredential,
  path: MdocClaimPath,
): IndexedIssuerSignedItem | null {
  if (Array.isArray(path)) {
    const namespace = path[0];
    const elementIdentifier = path[1];
    if (typeof namespace !== 'string' || typeof elementIdentifier !== 'string') {
      return null;
    }
    return credential.elements.get(namespace)?.get(elementIdentifier) ?? null;
  }

  // Legacy dotted paths from older callers/tests: prefer the longest matching namespace.
  let match: IndexedIssuerSignedItem | null = null;
  let matchedNamespaceLength = -1;
  for (const [namespace, byElement] of credential.elements.entries()) {
    if (
      namespace.length > matchedNamespaceLength &&
      path.startsWith(`${namespace}.`)
    ) {
      const item = byElement.get(path.slice(namespace.length + 1));
      if (item) {
        match = item;
        matchedNamespaceLength = namespace.length;
      }
    }
  }
  return match;
}

function encodeLikeOriginal(bytes: Uint8Array, original: string): string {
  const base64 = Buffer.from(bytes).toString('base64');
  return /[+/=]/.test(original)
    ? base64
    : base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The stored mso_mdoc credential cut down to the requested claims, as a bare `IssuerSigned`.
 *
 * OpenID4VP 1.0 §6.4.1 forbids disclosing elements that were not requested, and the native
 * library copies whatever `IssuerSigned` it is given into the DeviceResponse. Disclosed items
 * keep the issuer's original bytes so their digests still match the MSO. With no claims
 * requested, only `issuerAuth` is sent.
 */
export function filterMdocCredentialForSharing(
  compact: string,
  claimPaths: MdocClaimPath[] | undefined,
): string {
  const credential = parseIssuerSignedCredential(compact, '');

  const disclosed = new Map<string, IndexedIssuerSignedItem>();
  claimPaths?.forEach(path => {
    const item = findElementForClaimPath(credential, path);
    if (item) {
      disclosed.set(`${item.namespace}\u0000${item.elementIdentifier}`, item);
    }
  });

  const issuerSigned = new Map<string, unknown>();
  const nameSpaces = buildDisclosedNameSpaces([...disclosed.values()]);
  if (nameSpaces.size > 0) {
    issuerSigned.set('nameSpaces', nameSpaces);
  }
  issuerSigned.set('issuerAuth', new CborRaw(credential.issuerAuthEncoded));

  return encodeLikeOriginal(encodeCbor(issuerSigned), compact);
}
