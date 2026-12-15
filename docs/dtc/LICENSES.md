# Third-party code used for ICAO DTC

| Library                                                     | Version          | Licence  | Where   | How it is used                                                              |
| ----------------------------------------------------------- | ---------------- | -------- | ------- | --------------------------------------------------------------------------- |
| JMRTD (`org.jmrtd:jmrtd`)                                   | 0.8.11           | LGPL-3.0 | Android | Unmodified, linked as a Gradle dependency (no source copied into this repo) |
| SCUBA (`net.sf.scuba:scuba-sc-android`, `scuba-smartcards`) | 0.1.2            | LGPL-3.0 | Android | Unmodified, linked as a Gradle dependency                                   |
| EJBCA CVC (`org.ejbca.cvc:cert-cvc`, via JMRTD)             | 1.4.13           | LGPL-2.1 | Android | Unmodified, transitive dependency                                           |
| Bouncy Castle (`bcprov-jdk18on`)                            | 1.87 (via JMRTD) | MIT      | Android | Unmodified                                                                  |

LGPL obligations: we ship these libraries as separate, unmodified JARs inside the APK, so a user can
replace them. The APK's NOTICE / third-party notices must list them with their licence text before
release (`THIRD-PARTY-NOTICES.txt`). TODO before the first store release.

JJ2000 (`edu.ucar:jj2000` 5.2, Apache-2.0) decodes JPEG 2000 portraits on Android.

iOS will use NFCPassportReader (MIT) once the iOS reader lands.

## Build notes

- `android.jetifier.ignorelist=bcprov-jdk18on` in `android/gradle.properties`: Bouncy Castle 1.87
  contains Java 25 class files (multi-release JAR) that Jetifier cannot parse.
- JMRTD's `bcpkix-jdk18on` is excluded: the app already ships `bcpkix-jdk15to18`, and both carry
  the same classes. `bcutil-jdk18on` was already excluded app-wide.

## Trust list (CSCA certificates)

- `android/app/src/main/assets/dtc/cscas.json`: 621 CSCA certificates (123 States and
  organisations) from the BSI German Master List `DE_ML_2026-12-03`, CMS signature checked with
  OpenSSL before extraction; each entry keeps its SHA-256, checked again at load. BSI's terms:
  the list must not be used for advertising or to suggest cooperation with BSI.
- `shared/dtc/trust/cscaBundle.ts`: India's CSCA from the same list (JS side, for iOS later).
- To be added: the ICAO PKD master list (downloaded by a person from download.pkd.icao.int,
  which needs its terms accepted), merged into the same asset with its source recorded.
- Revocation: the issuing CSCA's CRL is fetched at verification time from the CSCA's CRL
  Distribution Points (India: pkddownload1/2.icao.int, indpkd.mea.gov.in), signature-checked and
  cached until nextUpdate. Only the country's list is requested; nothing about the passport.
