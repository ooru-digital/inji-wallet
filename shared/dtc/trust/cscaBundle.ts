/**
 * Country Signing CA certificates (CSCA) the wallet trusts, for the "issuing country trusted" step
 * of passive authentication (ICAO Doc 9303-11 §5.1, 9303-12): the Document Signer certificate in a
 * passport's SOD must be signed by its country's CSCA.
 *
 * Source: the German Master List published by BSI (DE_ML_2026-12-03, CMS signature checked),
 * https://www.bsi.bund.de/SharedDocs/Downloads/DE/BSI/ElekAusweise/CSCA/GermanMasterList.html
 * BSI's terms: no advertising with the list and no suggestion of cooperation with BSI.
 *
 * This bundled list is a stopgap until the backend trust bundle (PLAN §3.6) fetches and checks
 * master lists itself. To add a certificate, take it from a master list whose signature you have
 * checked and record its SHA-256 fingerprint here; the test recomputes it.
 */
export type TrustedCsca = {
  /** ICAO alpha-2 country of the certificate's subject. */
  country: string;
  subject: string;
  notAfter: string;
  /** SHA-256 of the DER certificate, hex. */
  sha256: string;
  /** The DER certificate, base64. */
  der: string;
};

export const TRUSTED_CSCAS: TrustedCsca[] = [
  {
    country: 'IN',
    subject:
      'CN=CSCA-India,OU=PSP Division,OU=Ministry of External Affairs,O=Government of India,ST=Delhi,C=IN',
    notAfter: '2039-02-26',
    sha256: '1d40ff3bf25caccc9c11bb71bae2202e42fc0f5f1536ae2774f878a50b9cc8d6',
    der:
      'MIIFkDCCBTagAwIBAgIRAKB1ebE03UveNqJJ3BTmvnwwCgYIKoZIzj0EAwIwgY4xCzAJBgNVBAYTAklO' +
      'MQ4wDAYDVQQIDAVEZWxoaTEcMBoGA1UECgwTR292ZXJubWVudCBvZiBJbmRpYTElMCMGA1UECwwcTWlu' +
      'aXN0cnkgb2YgRXh0ZXJuYWwgQWZmYWlyczEVMBMGA1UECwwMUFNQIERpdmlzaW9uMRMwEQYDVQQDDApD' +
      'U0NBLUluZGlhMB4XDTIzMDcyNjEwMDA0NFoXDTM5MDIyNjEwMzA0NFowgY4xCzAJBgNVBAYTAklOMQ4w' +
      'DAYDVQQIDAVEZWxoaTEcMBoGA1UECgwTR292ZXJubWVudCBvZiBJbmRpYTElMCMGA1UECwwcTWluaXN0' +
      'cnkgb2YgRXh0ZXJuYWwgQWZmYWlyczEVMBMGA1UECwwMUFNQIERpdmlzaW9uMRMwEQYDVQQDDApDU0NB' +
      'LUluZGlhMIIBSzCCAQMGByqGSM49AgEwgfcCAQEwLAYHKoZIzj0BAQIhAP////8AAAABAAAAAAAAAAAA' +
      'AAAA////////////////MFsEIP////8AAAABAAAAAAAAAAAAAAAA///////////////8BCBaxjXYqjqT' +
      '57PrvVV2mIa8ZR0GsMxTsPY7zjw+J9JgSwMVAMSdNgiG5wSTamZ44ROdJreBn36QBEEEaxfR8uEsQkf4' +
      'vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZP40Li/hp/m47n60p8D54WK84zV2sxXs7LtkBoN79R9QIhAP//' +
      '//8AAAAA//////////+85vqtpxeehPO5ysL8YyVRAgEBA0IABFUg7OXrirDEEBayEVhaiNDICswQmRfs' +
      'KDChJl0xxtRBxsQCSKrUuutgk+8E1sodUjODejMObjkcjeTUcxPfTAqjggJ9MIICeTCB6QYDVR0gBIHh' +
      'MIHeMIHbBgdggmRkAQcKMIHPMIHMBggrBgEFBQcCAjCBvwyBvFRoaXMgQ2VydGlmaWNhdGUgaXMgUm9v' +
      'dCBUcnVzdCBBbmNob3IgKENTQ0EpIGZvciBFbGVjdHJvbmljIE1hY2hpbmUgUmVhZGFibGUgVHJhdmVs' +
      'IERvY3VtZW50cyAoZU1SVEQpIGludGVuZGVkIGZvciBEb2N1bWVudCBTaWduZXJzLCBMRFMyIFNpZ25l' +
      'cnMsIEJhciBDb2RlIFNpZ25lcnMgYW5kIEFsbCBpc3N1YW5jZSBQb2xpY2VzMC4GA1UdEgQnMCWBEWlu' +
      'ZHBrZEBtZWEuZ292LmlupBAwDjEMMAoGA1UEBwwDSU5EMC4GA1UdEQQnMCWBEWluZHBrZEBtZWEuZ292' +
      'LmlupBAwDjEMMAoGA1UEBwwDSU5EMA4GA1UdDwEB/wQEAwIBBjASBgNVHRMBAf8ECDAGAQH/AgEAMIGZ' +
      'BgNVHR8EgZEwgY4wgYuggYiggYWGKmh0dHBzOi8vcGtkZG93bmxvYWQxLmljYW8uaW50L0NSTHMvSU5E' +
      'LmNybIYqaHR0cHM6Ly9wa2Rkb3dubG9hZDIuaWNhby5pbnQvQ1JMcy9JTkQuY3JshitodHRwOi8vaW5k' +
      'cGtkLm1lYS5nb3YuaW4vQ1JMcy9JbmRpYUNTQ0EuY3JsMCsGA1UdEAQkMCKADzIwMjMwNzI2MTAwMDQ0' +
      'WoEPMjAyODA3MjYxNTI1MjFaMB8GA1UdIwQYMBaAFH15aEowpbgRrL72jrsmBo3JMHh1MB0GA1UdDgQW' +
      'BBR9eWhKMKW4Eay+9o67JgaNyTB4dTAKBggqhkjOPQQDAgNIADBFAiBvWBUNkbm7mVKVka9G7+QOse3H' +
      '7UlOf5pHNT7OVJfzJwIhAMJQLxmp9AmaK6VjEIOk/FRWnCsx7eQL2sSx3PPX0BHy',
  },
];

/** The trusted CSCA certificates, base64 DER, as the passport reader's verifyPassive takes them. */
export function trustedCscaCertificates(): string[] {
  return TRUSTED_CSCAS.map(csca => csca.der);
}
