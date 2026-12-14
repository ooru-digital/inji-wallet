import {Buffer} from 'buffer';

import {CborRaw, encodeCbor} from '../mdoc/cborEncodeMinimal';
import {
  buildDisclosedNameSpaces,
  IndexedIssuerSignedItem,
  parseIssuerSignedCredential,
  ParsedIssuerSignedCredential,
} from '../mdoc/presentment/issuerSigned';

/**
 * Resolves a claim path joined with dots (`<namespace>.<elementIdentifier>`) to the credential's
 * element. Namespaces contain dots themselves (`org.iso.18013.5.1`), so the path is matched
 * against the namespaces the credential actually has rather than split.
 */
function findElementForPath(
  credential: ParsedIssuerSignedCredential,
  path: string,
): IndexedIssuerSignedItem | null {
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
  claimPaths: string[] | undefined,
): string {
  const credential = parseIssuerSignedCredential(compact, '');

  const disclosed = new Map<string, IndexedIssuerSignedItem>();
  claimPaths?.forEach(path => {
    const item = findElementForPath(credential, path);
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
