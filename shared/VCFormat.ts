//This enum exposes the supported vc formats of the app

export enum VCFormat {
  ldp_vc = 'ldp_vc',
  mso_mdoc = 'mso_mdoc',
  vc_sd_jwt = 'vc+sd-jwt',
  dc_sd_jwt = 'dc+sd-jwt',
  /** ICAO Digital Travel Credential, Type 1: a passport chip read by the wallet itself. */
  icao_dtc_type1 = 'icao_dtc_type1',
}

export const isSdJwtFormat = (format?: string) =>
  format === VCFormat.vc_sd_jwt || format === VCFormat.dc_sd_jwt;
