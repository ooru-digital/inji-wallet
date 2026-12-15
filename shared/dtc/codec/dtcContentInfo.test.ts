import {Buffer} from 'buffer';
import {decodeDtcContentInfo, encodeDtcContentInfo} from './dtcContentInfo';

const b64 = (...bytes: number[]) => Buffer.from(bytes).toString('base64');
const hex = (base64: string) => Buffer.from(base64, 'base64').toString('hex');

describe('DTCContentInfo (ICAO DTC-VC, eMRTD bound)', () => {
  it('encodes version 1 and the files as context-tagged octet strings, in tag order', () => {
    const encoded = encodeDtcContentInfo({
      DG2: b64(0x75, 0x00),
      SOD: b64(0x77, 0x00),
      DG1: b64(0x61, 0x00),
      DG15: b64(0x6f, 0x00),
    });
    expect(hex(encoded)).toBe(
      '3015' + // DTCContentInfo SEQUENCE, 21 bytes
        '020101' + // version v1
        '3010' + // DTCData SEQUENCE, 4 fields of 4 bytes
        '80027700' + // [0] dtcSOD
        '81026100' + // [1] dtcDG1
        '82027500' + // [2] dtcDG2
        '8f026f00', // [15] dtcDG15
    );
  });

  it('uses long-form lengths for large files', () => {
    const photo = Buffer.alloc(300, 0xab).toString('base64');
    const encoded = encodeDtcContentInfo({
      SOD: b64(1),
      DG1: b64(2),
      DG2: photo,
    });
    expect(hex(encoded)).toContain('8282012c'); // [2], length 300
    expect(decodeDtcContentInfo(encoded).DG2).toBe(photo);
  });

  it('round-trips and leaves out COM, DG3 and DG4', () => {
    const files = {
      COM: b64(0x60),
      SOD: b64(0x77, 1),
      DG1: b64(0x61, 2),
      DG2: b64(0x75, 3),
      DG3: b64(0x63),
      DG4: b64(0x76),
      DG14: b64(0x6e, 4),
    };
    expect(decodeDtcContentInfo(encodeDtcContentInfo(files))).toEqual({
      SOD: files.SOD,
      DG1: files.DG1,
      DG2: files.DG2,
      DG14: files.DG14,
    });
  });

  it('needs SOD, DG1 and DG2', () => {
    expect(() =>
      encodeDtcContentInfo({SOD: '', DG1: b64(1), DG2: b64(2)}),
    ).toThrow('SOD');
  });

  it('rejects DTCs with a DTC signature (not eMRTD bound) and other versions', () => {
    // version 1, DTCData with SOD/DG1/DG2, then [0] dtcTBS
    const signed = b64(
      0x30,
      0x13,
      0x02,
      0x01,
      0x01,
      0x30,
      0x0c,
      0x80,
      0x02,
      0x77,
      0x00,
      0x81,
      0x02,
      0x61,
      0x00,
      0x82,
      0x02,
      0x75,
      0x00,
      0xa0,
      0x00,
    );
    expect(() => decodeDtcContentInfo(signed)).toThrow('eMRTD bound');
    const v2 = b64(
      0x30,
      0x11,
      0x02,
      0x01,
      0x02,
      0x30,
      0x0c,
      0x80,
      0x02,
      0x77,
      0x00,
      0x81,
      0x02,
      0x61,
      0x00,
      0x82,
      0x02,
      0x75,
      0x00,
    );
    expect(() => decodeDtcContentInfo(v2)).toThrow('version');
  });

  it('rejects a DTC-VC carrying DG3 or DG4', () => {
    const withDg3 = b64(
      0x30,
      0x15,
      0x02,
      0x01,
      0x01,
      0x30,
      0x10,
      0x80,
      0x02,
      0x77,
      0x00,
      0x81,
      0x02,
      0x61,
      0x00,
      0x82,
      0x02,
      0x75,
      0x00,
      0x83,
      0x02,
      0x63,
      0x00,
    );
    expect(() => decodeDtcContentInfo(withDg3)).toThrow('DG3');
  });
});
