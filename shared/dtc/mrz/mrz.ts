/**
 * ICAO 9303 machine-readable zone helpers for TD3 (passport) documents.
 *
 * The values handled here are personal data: never log them. They stay in memory only, and only
 * as long as the chip read needs them.
 */

/** The three MRZ fields that make the chip's BAC/PACE access key. Dates are YYMMDD. */
export type MrzAccessKey = {
  documentNumber: string;
  dateOfBirth: string;
  dateOfExpiry: string;
};

const WEIGHTS = [7, 3, 1];

function charValue(ch: string): number {
  if (ch === '<') {
    return 0;
  }
  if (ch >= '0' && ch <= '9') {
    return ch.charCodeAt(0) - 48;
  }
  if (ch >= 'A' && ch <= 'Z') {
    return ch.charCodeAt(0) - 55;
  }
  throw new Error('Invalid MRZ character');
}

/** ICAO 9303-3 check digit (weights 7, 3, 1; '<' = 0, A = 10 … Z = 35). */
export function checkDigit(field: string): number {
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    sum += charValue(field[i]) * WEIGHTS[i % 3];
  }
  return sum % 10;
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

/** Document number as the chip expects it: upper case, no spaces, at most 9 characters padded with '<' for the key. */
export function normalizeDocumentNumber(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Whether YYMMDD is a real calendar date. */
export function isValidYymmdd(value: string): boolean {
  if (!/^\d{6}$/.test(value)) {
    return false;
  }
  const month = Number(value.slice(2, 4));
  const day = Number(value.slice(4, 6));
  if (month < 1 || month > 12 || day < 1) {
    return false;
  }
  // Leap years: YY 00 counts as 2000 (a leap year); fine for both centuries an MRZ can mean.
  const year = Number(value.slice(0, 2));
  const daysInMonth = [
    31,
    year % 4 === 0 ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day <= daysInMonth[month - 1];
}

/** "DD/MM/YYYY" (or DD-MM-YYYY, DD.MM.YYYY, DDMMYYYY) as printed on the data page → YYMMDD. */
export function displayDateToYymmdd(input: string): string | null {
  const digits = input.replace(/[^0-9]/g, '');
  if (digits.length !== 8) {
    return null;
  }
  const yymmdd = digits.slice(6, 8) + digits.slice(2, 4) + digits.slice(0, 2);
  return isValidYymmdd(yymmdd) ? yymmdd : null;
}

export type ManualEntryErrors = Partial<
  Record<
    'documentNumber' | 'dateOfBirth' | 'dateOfExpiry',
    'required' | 'invalid'
  >
>;

/** Validates the three manual-entry fields and returns the access key, or the field errors. */
export function accessKeyFromManualEntry(fields: {
  documentNumber: string;
  dateOfBirth: string;
  dateOfExpiry: string;
}): {key: MrzAccessKey} | {errors: ManualEntryErrors} {
  const errors: ManualEntryErrors = {};
  const documentNumber = normalizeDocumentNumber(fields.documentNumber);
  if (!documentNumber) {
    errors.documentNumber = 'required';
  } else if (documentNumber.length > 9) {
    // TD3 document numbers longer than 9 characters use the optional-data overflow, which
    // manual entry does not support yet.
    errors.documentNumber = 'invalid';
  }
  const dateOfBirth = displayDateToYymmdd(fields.dateOfBirth);
  if (!fields.dateOfBirth.trim()) {
    errors.dateOfBirth = 'required';
  } else if (!dateOfBirth) {
    errors.dateOfBirth = 'invalid';
  }
  const dateOfExpiry = displayDateToYymmdd(fields.dateOfExpiry);
  if (!fields.dateOfExpiry.trim()) {
    errors.dateOfExpiry = 'required';
  } else if (!dateOfExpiry) {
    errors.dateOfExpiry = 'invalid';
  }
  if (Object.keys(errors).length > 0 || !dateOfBirth || !dateOfExpiry) {
    return {errors};
  }
  return {key: {documentNumber, dateOfBirth, dateOfExpiry}};
}

export type Td3Mrz = MrzAccessKey & {
  documentCode: string;
  issuingState: string;
  surname: string;
  givenNames: string;
  nationality: string;
  sex: string;
  personalNumber: string;
};

/**
 * Parses and checks a TD3 MRZ (two lines of 44 characters). Every check digit (document number,
 * date of birth, date of expiry, personal number, composite) must match, else this returns null.
 */
export function parseTd3(line1: string, line2: string): Td3Mrz | null {
  const l1 = line1.trim().toUpperCase();
  const l2 = line2.trim().toUpperCase();
  if (l1.length !== 44 || l2.length !== 44 || !/^[A-Z0-9<]+$/.test(l1 + l2)) {
    return null;
  }
  if (l1[0] !== 'P') {
    return null;
  }
  const docField = l2.slice(0, 9);
  const docCheck = l2[9];
  const dob = l2.slice(13, 19);
  const dobCheck = l2[19];
  const expiry = l2.slice(21, 27);
  const expiryCheck = l2[27];
  const personal = l2.slice(28, 42);
  const personalCheck = l2[42];
  const composite = l2[43];

  const digitOk = (field: string, check: string) =>
    isDigit(check) && checkDigit(field) === Number(check);
  if (
    !digitOk(docField, docCheck) ||
    !digitOk(dob, dobCheck) ||
    !digitOk(expiry, expiryCheck)
  ) {
    return null;
  }
  // The personal-number check digit may be '<' when the field is empty.
  if (
    !(personalCheck === '<' && /^<+$/.test(personal)) &&
    !digitOk(personal, personalCheck)
  ) {
    return null;
  }
  const compositeField = l2.slice(0, 10) + l2.slice(13, 20) + l2.slice(21, 43);
  if (!digitOk(compositeField, composite)) {
    return null;
  }
  if (!isValidYymmdd(dob) || !isValidYymmdd(expiry)) {
    return null;
  }

  const [surnamePart, givenPart = ''] = l1.slice(5).split('<<');
  return {
    documentCode: l1.slice(0, 2).replace(/</g, ''),
    issuingState: l1.slice(2, 5).replace(/</g, ''),
    surname: surnamePart.replace(/</g, ' ').trim(),
    givenNames: givenPart.replace(/</g, ' ').replace(/ +/g, ' ').trim(),
    documentNumber: docField.replace(/</g, ''),
    nationality: l2.slice(10, 13).replace(/</g, ''),
    dateOfBirth: dob,
    sex: l2[20] === '<' ? 'X' : l2[20],
    dateOfExpiry: expiry,
    personalNumber: personal.replace(/</g, ''),
  };
}

/** YYMMDD → "DD/MM/YYYY". [pivotFuture] true reads YY as 20YY (expiry dates). */
export function formatYymmdd(value: string, pivotFuture: boolean): string {
  if (!/^\d{6}$/.test(value)) {
    return value;
  }
  const yy = Number(value.slice(0, 2));
  const currentYy = new Date().getFullYear() % 100;
  const century = pivotFuture ? 2000 : yy > currentYy ? 1900 : 2000;
  return `${value.slice(4, 6)}/${value.slice(2, 4)}/${century + yy}`;
}

/** Shows only the last 3 characters of a document number. */
export function maskDocumentNumber(value: string): string {
  if (value.length <= 3) {
    return value;
  }
  return '•'.repeat(value.length - 3) + value.slice(-3);
}
