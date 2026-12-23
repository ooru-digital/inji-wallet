import {
  accessKeyFromManualEntry,
  checkDigit,
  displayDateToYymmdd,
  formatYymmdd,
  isValidYymmdd,
  maskDocumentNumber,
  parseTd3,
} from './mrz';

// ICAO 9303-4 Appendix A specimen ("Utopia", fictitious holder).
const LINE1 = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<';
const LINE2 = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';

describe('checkDigit', () => {
  it('matches the ICAO specimen', () => {
    expect(checkDigit('L898902C3')).toBe(6);
    expect(checkDigit('740812')).toBe(2);
    expect(checkDigit('120415')).toBe(9);
    expect(checkDigit('ZE184226B<<<<<')).toBe(1);
  });

  it('rejects characters outside the MRZ alphabet', () => {
    expect(() => checkDigit('ab')).toThrow();
  });
});

describe('parseTd3', () => {
  it('parses the specimen', () => {
    expect(parseTd3(LINE1, LINE2)).toEqual({
      documentCode: 'P',
      issuingState: 'UTO',
      surname: 'ERIKSSON',
      givenNames: 'ANNA MARIA',
      documentNumber: 'L898902C3',
      nationality: 'UTO',
      dateOfBirth: '740812',
      sex: 'F',
      dateOfExpiry: '120415',
      personalNumber: 'ZE184226B',
    });
  });

  it.each([
    ['document number', LINE2.slice(0, 9) + '7' + LINE2.slice(10)],
    ['date of birth', LINE2.slice(0, 19) + '3' + LINE2.slice(20)],
    ['date of expiry', LINE2.slice(0, 27) + '1' + LINE2.slice(28)],
    ['personal number', LINE2.slice(0, 42) + '2' + LINE2.slice(43)],
    ['composite', LINE2.slice(0, 43) + '1'],
  ])('rejects a wrong %s check digit', (_, line2) => {
    expect(parseTd3(LINE1, line2)).toBeNull();
  });

  it('rejects wrong lengths and non-passport documents', () => {
    expect(parseTd3(LINE1.slice(1), LINE2)).toBeNull();
    expect(parseTd3('I' + LINE1.slice(1), LINE2)).toBeNull();
  });
});

describe('dates', () => {
  it('validates calendar dates', () => {
    expect(isValidYymmdd('000229')).toBe(true);
    expect(isValidYymmdd('010229')).toBe(false);
    expect(isValidYymmdd('991301')).toBe(false);
    expect(isValidYymmdd('99120')).toBe(false);
  });

  it('converts printed dates to YYMMDD', () => {
    expect(displayDateToYymmdd('12/08/1974')).toBe('740812');
    expect(displayDateToYymmdd('12-08-1974')).toBe('740812');
    expect(displayDateToYymmdd('12081974')).toBe('740812');
    expect(displayDateToYymmdd('31/02/1974')).toBeNull();
    expect(displayDateToYymmdd('1974')).toBeNull();
  });

  it('formats YYMMDD for display', () => {
    expect(formatYymmdd('340415', true)).toBe('15/04/2034');
    expect(formatYymmdd('740812', false)).toBe('12/08/1974');
  });
});

describe('accessKeyFromManualEntry', () => {
  it('builds the access key', () => {
    expect(
      accessKeyFromManualEntry({
        documentNumber: ' l898 902c3 ',
        dateOfBirth: '12/08/1974',
        dateOfExpiry: '15/04/2034',
      }),
    ).toEqual({
      key: {
        documentNumber: 'L898902C3',
        dateOfBirth: '740812',
        dateOfExpiry: '340415',
      },
    });
  });

  it('reports each bad field', () => {
    expect(
      accessKeyFromManualEntry({
        documentNumber: '',
        dateOfBirth: '31/02/1990',
        dateOfExpiry: '',
      }),
    ).toEqual({
      errors: {
        documentNumber: 'required',
        dateOfBirth: 'invalid',
        dateOfExpiry: 'required',
      },
    });
    expect(
      accessKeyFromManualEntry({
        documentNumber: 'ABCDEFGHIJK',
        dateOfBirth: '01/01/1990',
        dateOfExpiry: '01/01/2030',
      }),
    ).toEqual({errors: {documentNumber: 'invalid'}});
  });
});

it('masks the document number', () => {
  expect(maskDocumentNumber('L898902C3')).toBe('••••••2C3');
  expect(maskDocumentNumber('AB')).toBe('AB');
});
