import {Buffer} from 'buffer';

/**
 * The ICAO DTC Virtual Component (DTC-VC) for an eMRTD bound DTC (DTC Type 1), as specified in
 * ICAO TR "Digital Travel Credentials (DTC) – Virtual Component Data Structure and PKI
 * Mechanisms", version 1.2 (October 2020), §2.1.3–2.1.4:
 *
 *   DTCContentInfo ::= SEQUENCE {
 *     version        Version,                              -- v1(1)
 *     dtcData        DTCData,
 *     dtcTBS         [0] EXPLICIT DTCTBSValues OPTIONAL,   -- MUST NOT be present if eMRTD bound
 *     dtcSignerInfo  [1] EXPLICIT DTCSignerInfo OPTIONAL } -- MUST NOT be present if eMRTD bound
 *
 *   DTCData ::= SEQUENCE {
 *     dtcSOD  [0] IMPLICIT OCTET STRING OPTIONAL,  -- MUST be present if eMRTD bound
 *     dtcDG1  [1] IMPLICIT OCTET STRING,
 *     dtcDG2  [2] IMPLICIT OCTET STRING,
 *     dtcDG3 .. dtcDG16  [3]..[16] IMPLICIT OCTET STRING OPTIONAL,
 *     ...,
 *     dtcSecurityInfo [22] EXPLICIT ... OPTIONAL,  -- MUST NOT be present if eMRTD bound
 *     dtcOtherInfos   [23] EXPLICIT ... OPTIONAL } -- MUST NOT be present if eMRTD bound
 *
 * Each OCTET STRING holds the file exactly as read from the chip (Doc 9303-10 encoding), so the
 * verifier checks it with the passport's own SOD and the issuing State's CSCA. DER encoded.
 *
 * DG3 and DG4 (fingerprints, iris) are never put in a DTC-VC by this wallet.
 */

/** Chip files by name, base64: SOD, DG1, DG2 and any of DG5–DG16. */
export type DtcVcFiles = {SOD: string; DG1: string; DG2: string} & Partial<
  Record<string, string>
>;

const VERSION_V1 = 1;
const TAG_SEQUENCE = 0x30;
const TAG_INTEGER = 0x02;
/** Context-specific, primitive: [n] IMPLICIT OCTET STRING for n < 31. */
const contextTag = (n: number) => 0x80 | n;

/** The context tag number of each file in DTCData. */
const FILE_TAGS: Record<string, number> = {SOD: 0};
for (let n = 1; n <= 16; n++) FILE_TAGS[`DG${n}`] = n;
const NEVER_INCLUDED = new Set(['DG3', 'DG4']);

function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let l = length; l > 0; l >>= 8) bytes.unshift(l & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

function tlv(tag: number, value: Uint8Array): Uint8Array {
  const header = [tag, ...derLength(value.length)];
  const out = new Uint8Array(header.length + value.length);
  out.set(header, 0);
  out.set(value, header.length);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The DER DTCContentInfo of an eMRTD bound DTC, base64. Fields in tag order, as DER requires. */
export function encodeDtcContentInfo(files: DtcVcFiles): string {
  for (const required of ['SOD', 'DG1', 'DG2']) {
    if (!files[required]) {
      throw new Error(`A DTC-VC needs ${required}`);
    }
  }
  const entries = Object.entries(files)
    .filter(([name, value]) => {
      if (!value) return false;
      if (NEVER_INCLUDED.has(name)) return false;
      return name in FILE_TAGS;
    })
    .sort(([a], [b]) => FILE_TAGS[a] - FILE_TAGS[b]);
  const dtcData = tlv(
    TAG_SEQUENCE,
    concat(
      entries.map(([name, value]) =>
        tlv(contextTag(FILE_TAGS[name]), Buffer.from(value!, 'base64')),
      ),
    ),
  );
  const version = tlv(TAG_INTEGER, new Uint8Array([VERSION_V1]));
  return Buffer.from(tlv(TAG_SEQUENCE, concat([version, dtcData]))).toString(
    'base64',
  );
}

type Tlv = {tag: number; value: Uint8Array; end: number};

function readTlv(bytes: Uint8Array, at: number): Tlv {
  if (at + 2 > bytes.length) throw new Error('DTC-VC is truncated');
  const tag = bytes[at];
  if ((tag & 0x1f) === 0x1f) throw new Error('Unexpected multi-byte tag');
  let length = bytes[at + 1];
  let start = at + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4) throw new Error('Unsupported length');
    length = 0;
    for (let i = 0; i < count; i++) length = (length << 8) | bytes[start + i];
    start += count;
  }
  const end = start + length;
  if (end > bytes.length) throw new Error('DTC-VC is truncated');
  return {tag, value: bytes.subarray(start, end), end};
}

/**
 * The chip files of an eMRTD bound DTC-VC, base64. Rejects other DTC types (they carry a DTC
 * signature this wallet doesn't verify yet), versions other than v1, and DG3/DG4.
 */
export function decodeDtcContentInfo(base64: string): DtcVcFiles {
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  const outer = readTlv(bytes, 0);
  if (outer.tag !== TAG_SEQUENCE || outer.end !== bytes.length) {
    throw new Error('Not a DTCContentInfo');
  }
  const version = readTlv(outer.value, 0);
  if (
    version.tag !== TAG_INTEGER ||
    version.value.length !== 1 ||
    version.value[0] !== VERSION_V1
  ) {
    throw new Error('Unsupported DTC-VC version');
  }
  const data = readTlv(outer.value, version.end);
  if (data.tag !== TAG_SEQUENCE) throw new Error('Missing DTCData');
  if (data.end !== outer.value.length) {
    // dtcTBS / dtcSignerInfo: an eMRTD-PC or PC bound DTC.
    throw new Error('Only eMRTD bound DTCs are supported');
  }
  const byTag = new Map(Object.entries(FILE_TAGS).map(([k, v]) => [v, k]));
  const files: Record<string, string> = {};
  let lastTag = -1;
  for (let at = 0; at < data.value.length; ) {
    const field = readTlv(data.value, at);
    at = field.end;
    const number = field.tag & 0x1f;
    const name = byTag.get(number);
    if ((field.tag & 0xe0) !== 0x80 || !name) {
      // [22] dtcSecurityInfo / [23] dtcOtherInfos: not eMRTD bound.
      throw new Error('Only eMRTD bound DTCs are supported');
    }
    if (number <= lastTag) throw new Error('DTCData fields out of order');
    lastTag = number;
    if (NEVER_INCLUDED.has(name)) throw new Error(`${name} is not accepted`);
    files[name] = Buffer.from(field.value).toString('base64');
  }
  if (!files.SOD || !files.DG1 || !files.DG2) {
    throw new Error('A DTC-VC needs SOD, DG1 and DG2');
  }
  return files as DtcVcFiles;
}
