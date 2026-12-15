/** Dates are YYMMDD, as in the MRZ. */
export type ReadOptions = {
  documentNumber: string;
  dateOfBirth: string;
  dateOfExpiry: string;
};

export type ReadProgress = {
  step:
    | 'CONNECTING'
    | 'ACCESS_CONTROL'
    | 'READING'
    | 'CHIP_AUTH'
    | 'DONE'
    /** The chip was lost; the reader keeps listening and resumes on the next tap. */
    | 'RECONNECT';
  dataGroup?: string;
  percent?: number;
  /** On RECONNECT: how many connections in a row have read nothing new. */
  attempt?: number;
};

/** Raw chip files, base64. DG3 and DG4 are never read. */
export type LdsFiles = {
  /** Read from the chip, but not part of a DTC-VC, so absent on a stored card. */
  COM?: string;
  SOD: string;
  DG1: string;
  DG2: string;
  DG14?: string;
  DG15?: string;
};

export type ReadResult = {
  accessProtocol: 'PACE' | 'BAC';
  dataGroups: LdsFiles;
  chipAuthentication: {method: 'CA' | 'AA' | 'NONE'; success: boolean};
  readAt: string;
};

export type PassportReaderErrorCode =
  | 'NFC_UNSUPPORTED'
  | 'NFC_DISABLED'
  | 'TAG_LOST'
  /** Connections kept dropping before reading anything new: the phone needs moving. */
  | 'WEAK_SIGNAL'
  | 'ACCESS_DENIED'
  | 'UNSUPPORTED_DOCUMENT'
  | 'TIMEOUT'
  | 'CANCELLED';

/** On-device passive authentication (ICAO 9303-12). dsChainValid is null without a trust list. */
export type PassiveAuthCheck = {
  dgHashes: Record<string, boolean>;
  dgHashesValid: boolean;
  sodSignatureValid: boolean;
  dsChainValid: boolean | null;
  dsCountry: string | null;
  dsNotAfter: string | null;
  dsValidNow: boolean;
  digestAlgorithm: string;
  /**
   * The issuing CSCA's CRL on the Document Signer certificate, checked when it chained to a
   * trusted CSCA: good, revoked, or unknown (no current signed CRL). Null when not checked.
   */
  dsRevocation?: 'good' | 'revoked' | 'unknown' | null;
  /** Set when the check itself could not run (an error type name, never data). */
  error?: string | null;
};

/** What DG1 and DG2 say, for showing on the device only. */
export type PassportDetails = {
  documentCode: string;
  issuingState: string;
  surname: string;
  givenNames: string;
  nationality: string;
  documentNumber: string;
  dateOfBirth: string;
  dateOfExpiry: string;
  sex: string | null;
  photo: {mimeType: string; base64: string} | null;
};

export interface PassportReader {
  isSupported(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  openSettings(): void;
  read(
    options: ReadOptions,
    onProgress: (progress: ReadProgress) => void,
  ): Promise<ReadResult>;
  cancel(): void;
  verifyPassive(
    files: LdsFiles,
    cscasBase64: string[],
  ): Promise<PassiveAuthCheck>;
  describe(files: Pick<LdsFiles, 'DG1' | 'DG2'>): Promise<PassportDetails>;
}
