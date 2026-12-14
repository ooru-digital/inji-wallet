import {Buffer} from 'buffer';

import {CborRaw, CborTag24, encodeCbor} from '../mdoc/cborEncodeMinimal';
import {asArray, asMap, bytesEqual, decodeCbor} from '../mdoc/presentment/cbor';
import {
  decodeIssuerSignedCompact,
  parseIssuerSignedCredential,
} from '../mdoc/presentment/issuerSigned';
import {filterMdocCredentialForSharing} from './mdocDisclosures';

const PID_NAMESPACE = 'eu.europa.ec.eudi.pid.1';
const EXTRA_NAMESPACE = 'eu.europa.ec.eudi.pid.1.extra';

function issuerSignedItem(
  digestID: number,
  elementIdentifier: string,
  elementValue: unknown,
): Uint8Array {
  return encodeCbor(
    new CborTag24(
      encodeCbor(
        new Map<string, unknown>([
          ['digestID', digestID],
          ['random', new Uint8Array(16).fill(digestID)],
          ['elementIdentifier', elementIdentifier],
          ['elementValue', elementValue],
        ]),
      ),
    ),
  );
}

const items = {
  family_name: issuerSignedItem(1, 'family_name', 'Mustermann'),
  given_name: issuerSignedItem(2, 'given_name', 'Erika'),
  birth_date: issuerSignedItem(3, 'birth_date', '1964-08-12'),
  nickname: issuerSignedItem(4, 'nickname', 'Eri'),
};

function buildIssuerSigned(): Uint8Array {
  const mso = encodeCbor(
    new Map<string, unknown>([
      ['version', '1.0'],
      ['digestAlgorithm', 'SHA-256'],
      ['docType', 'eu.europa.ec.eudi.pid.1'],
    ]),
  );
  return encodeCbor(
    new Map<string, unknown>([
      [
        'nameSpaces',
        new Map<string, unknown[]>([
          [
            PID_NAMESPACE,
            [items.family_name, items.given_name, items.birth_date].map(
              raw => new CborRaw(raw),
            ),
          ],
          [EXTRA_NAMESPACE, [new CborRaw(items.nickname)]],
        ]),
      ],
      [
        'issuerAuth',
        [
          encodeCbor(new Map<number, number>([[1, -7]])),
          new Map<number, unknown>(),
          encodeCbor(new CborTag24(mso)),
          new Uint8Array(64).fill(7),
        ],
      ],
    ]),
  );
}

const base64url = (bytes: Uint8Array) =>
  Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

function disclosedElements(compact: string): Record<string, string[]> {
  const parsed = parseIssuerSignedCredential(compact, '');
  return Object.fromEntries(
    [...parsed.elements.entries()].map(([namespace, byElement]) => [
      namespace,
      [...byElement.keys()],
    ]),
  );
}

describe('filterMdocCredentialForSharing', () => {
  const stored = base64url(buildIssuerSigned());

  it('discloses only the requested elements', () => {
    const shared = filterMdocCredentialForSharing(stored, [
      [PID_NAMESPACE, 'family_name'],
      [PID_NAMESPACE, 'given_name'],
    ]);

    expect(disclosedElements(shared)).toEqual({
      [PID_NAMESPACE]: ['family_name', 'given_name'],
    });
  });

  it('keeps the issuer bytes of each disclosed item and the issuerAuth', () => {
    const shared = filterMdocCredentialForSharing(stored, [
      [PID_NAMESPACE, 'birth_date'],
    ]);

    const parsed = parseIssuerSignedCredential(shared, '');
    expect(
      bytesEqual(
        parsed.elements.get(PID_NAMESPACE)!.get('birth_date')!.raw,
        items.birth_date,
      ),
    ).toBe(true);
    expect(
      bytesEqual(
        parsed.issuerAuthEncoded,
        parseIssuerSignedCredential(stored, '').issuerAuthEncoded,
      ),
    ).toBe(true);
  });

  it('resolves elements in a namespace that extends another namespace', () => {
    const shared = filterMdocCredentialForSharing(stored, [
      [EXTRA_NAMESPACE, 'nickname'],
    ]);

    expect(disclosedElements(shared)).toEqual({
      [EXTRA_NAMESPACE]: ['nickname'],
    });
  });

  it('matches the exact namespace and element when both colliding pairs exist', () => {
    const addressLocality = issuerSignedItem(5, 'address.locality', 'Berlin');
    const locality = issuerSignedItem(6, 'locality', 'Munich');
    const mso = encodeCbor(
      new Map<string, unknown>([
        ['version', '1.0'],
        ['digestAlgorithm', 'SHA-256'],
        ['docType', 'org.example'],
      ]),
    );
    const collidingStored = base64url(
      encodeCbor(
        new Map<string, unknown>([
          [
            'nameSpaces',
            new Map<string, unknown[]>([
              ['org.example', [new CborRaw(addressLocality)]],
              ['org.example.address', [new CborRaw(locality)]],
            ]),
          ],
          [
            'issuerAuth',
            [
              encodeCbor(new Map<number, number>([[1, -7]])),
              new Map<number, unknown>(),
              encodeCbor(new CborTag24(mso)),
              new Uint8Array(64).fill(7),
            ],
          ],
        ]),
      ),
    );

    // A dotted-path matcher would pick org.example.address/locality for
    // "org.example.address.locality". Exact [namespace, element] keeps the request.
    const shared = filterMdocCredentialForSharing(collidingStored, [
      ['org.example', 'address.locality'],
    ]);

    expect(disclosedElements(shared)).toEqual({
      'org.example': ['address.locality'],
    });
  });

  it('sends only the issuerAuth when no claims were requested', () => {
    const shared = filterMdocCredentialForSharing(stored, []);

    const issuerSigned = asMap(
      decodeCbor(decodeIssuerSignedCompact(shared)),
      'IssuerSigned',
    );
    expect([...issuerSigned.keys()]).toEqual(['issuerAuth']);
    expect(asArray(issuerSigned.get('issuerAuth'), 'issuerAuth')).toHaveLength(
      4,
    );
  });

  it('ignores requested claims the credential does not have', () => {
    const shared = filterMdocCredentialForSharing(stored, [
      [PID_NAMESPACE, 'family_name'],
      [PID_NAMESPACE, 'portrait'],
      ['org.iso.18013.5.1', 'family_name'],
    ]);

    expect(disclosedElements(shared)).toEqual({
      [PID_NAMESPACE]: ['family_name'],
    });
  });

  it('keeps the base64url encoding of a base64url credential', () => {
    const shared = filterMdocCredentialForSharing(stored, [
      [PID_NAMESPACE, 'family_name'],
    ]);

    expect(shared).not.toMatch(/[+/=]/);
  });
});
