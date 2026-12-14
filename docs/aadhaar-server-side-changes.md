# Aadhaar in CredIssuer Wallet: server-side changes

Last updated: 2026-12-14

## Summary

Downloading Aadhaar into CredIssuer Wallet needs no CredIssuer server. The wallet talks directly to the Aadhaar app on the phone, and UIDAI's own servers do the issuing. The server-side work is:

- requests to UIDAI;
- one optional config endpoint on our side;
- Digital Credentials API support in our verifier backend, so a shared Aadhaar can actually be verified.

| Change                                                                     | Owner                                    | Needed for                                             | Need       |
| -------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------ | ---------- |
| Allowlist our wallet app and confirm keys, certificates and payload format | UIDAI (we request)                       | Download                                               | Required   |
| Serve UIDAI's public keys from a config endpoint                           | CredIssuer backend                       | Key rotation without an app release                    | Optional   |
| Wallet backend for the download itself                                     | CredIssuer backend                       | Nothing: the flow is app-to-app                        | Not needed |
| Digital Credentials API request and response endpoints                     | credflow-api (or a demo.snapkyc backend) | Verifying an Aadhaar shared through Credential Manager | Required   |
| Trust UIDAI's mdoc signing certificate                                     | Verifier backend                         | Same                                                   | Required   |

The Aadhaar data never reaches a CredIssuer server during download. It is decrypted on the phone with a key that never leaves the phone's keystore.

## How the download works

```mermaid
sequenceDiagram
    participant A as Aadhaar app (Pehchaan)
    participant C as Credential Manager (Android)
    participant W as CredIssuer Wallet (on the phone)
    participant U as UIDAI servers
    A->>C: 1. Add to wallet (issuer_state)
    C->>W: 2. User picks CredIssuer Wallet
    Note over W: 3. Keystore key + attestation,<br/>request encrypted to UIDAI
    W->>A: 4. Opens uidai.gov.in link with the request
    A->>U: 5. User authenticates, request sent
    Note over U: 6. Checks attestation and issues the credential
    U->>A: 7. Signed response
    A->>W: 8. wallet://launch?credential_response=...
    Note over W: 9. Verify UIDAI signature,<br/>decrypt, store on the phone
```

The wallet's own work (steps 3 and 9) happens on the phone. The only server involved is UIDAI's, and the wallet reaches it only through the Aadhaar app. This flow is UIDAI's own design, not OpenID4VCI. It follows UIDAI's sample wallet.

## UIDAI side: what to request

The download only works once UIDAI's servers accept our wallet. Everything below is on UIDAI's side; our part is sending the details and getting answers.

| Item                        | What we send or ask                                                                                                                            | Why it matters                                                                                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App allowlisting            | Package `io.ooru.credissuerwallet` and the SHA-256 of the release signing certificate (plus the internal-test certificate, if testers use one) | The request carries `clientPackage`, and the key attestation names our app and its signer. UIDAI's server can reject unknown wallets.                                                                                  |
| Key attestation policy      | Which security level they require (StrongBox, TEE), and whether they check the attested package and signer                                     | The wallet proves its key with an Android key attestation whose challenge is `issuer_state`. Phones without StrongBox fall back to TEE.                                                                                |
| Encryption and signing keys | Which key set to use with the Play Store Aadhaar app (Pehchaan), and how new keys are announced (a JWKS URL or email)                          | Two sets exist: the prod set in UIDAI's sample wallet (`kid` `uidai-63a021b4…` / `uidai-05261932…`) and the set UIDAI sent us (`uidai-8d61f582…` / `uidai-4b4d722d…`). The wallet ships both and uses prod by default. |
| Staging environment         | A staging build of Pehchaan and test Aadhaar numbers, if the second key set is for staging                                                     | The Play Store app is production only; we can't test against staging keys without UIDAI's staging app.                                                                                                                 |
| Response payload format     | The layout of the decrypted `encrypted_credential_payload` (mdoc `IssuerSigned`, a full `DeviceResponse`, CBOR or base64)                      | UIDAI's sample never parses it. We need it to store the card.                                                                                                                                                          |
| mdoc device key             | Which key goes into the mdoc's `deviceKey`                                                                                                     | The request only sends an RSA encryption key. Presenting an mdoc needs an EC device key (ES256) for DeviceAuth. Without it, the Aadhaar can't be shared with proof of possession.                                      |
| Issuer certificates         | UIDAI's mdoc signing certificate chain (IACA and document signer) for prod and staging                                                         | Verifiers need it to check `issuerAuth` (see the verifier section).                                                                                                                                                    |
| Element names               | The exact data element identifiers in `in.gov.uidai.aadhaar.1`                                                                                 | demo.snapkyc requests snake_case (`resident_name`, `age_above18`); UIDAI's published spec uses CamelCase (`ResidentName`, `AgeAbove18`).                                                                               |

## CredIssuer backend: download

No backend change is required for the download. One optional endpoint would make key rotation easier.

- **Required: nothing.** The wallet builds the request, encrypts it to UIDAI's key and receives the signed, encrypted response on the phone. No CredIssuer server is called.
- **Optional: a UIDAI key config endpoint.**
  - Today UIDAI's public keys are bundled in the app (`android/app/src/main/assets/credman/uidai_jwks_prod.json` and `uidai_jwks_staging.json`). If UIDAI rotates them, every user needs an app update.
  - A small endpoint could serve the current set. The wallet would cache it and fall back to the bundled copy.
  - It must be served over HTTPS and pinned or signed: whoever controls it can make the wallet trust a forged response.
- **Not needed: Digital Asset Links.**
  - The response comes back to the custom scheme `wallet://launch`, which needs no domain verification.
  - Another app could claim that scheme, but it would only receive a UIDAI-signed blob encrypted to our keystore key.
  - If UIDAI later moves the callback to an `https` App Link, we would host `/.well-known/assetlinks.json` on our domain.
- **Not needed: storing Aadhaar data.** The card lives only in the wallet's encrypted on-device store.

## Verifier backend: checking a shared Aadhaar

To verify an Aadhaar shared through Credential Manager, a backend must issue the request and check the response; today nothing does.

- demo.snapkyc builds the request in the browser, and marks the result verified after only decoding it.
- credflow-api verifies mdocs shared by QR code (`direct_post`), but it has no Digital Credentials API support: there is no `dc_api` response mode and no `OpenID4VPDCAPIHandover` session transcript.

**Changes, in credflow-api or a small demo.snapkyc backend:**

1. **Request endpoint** (`POST /dcapi/aadhaar/request`):
   - Create a nonce and an ephemeral P-256 key.
   - Build the request with `response_mode: dc_api.jwt` and a DCQL query for `in.gov.uidai.aadhaar.1`.
   - Store the session server-side (database or shared cache), not in one process's memory.
2. **Response endpoint** (`POST /dcapi/aadhaar/response`). Decrypt the JWE, then take the `DeviceResponse` from `vp_token`.
3. **Device authentication.** Rebuild the session transcript from `OpenID4VPDCAPIHandover` and `sha256(cbor([origin, nonce, jwk_thumbprint]))`, then verify DeviceAuth against the MSO's `deviceKey`.
4. **Issuer authentication.** Verify `issuerAuth` against UIDAI's pinned certificate chain (prod and staging). Check the value digests and the MSO validity dates.
5. **Origin check.** Accept only the site's own origin, such as `https://demo.snapkyc.com`.
6. **Claims.** Return the Aadhaar elements the page shows (name, photo, age over 18), mapped from UIDAI's element names.
7. **Front end.** Point demo.snapkyc's existing `VITE_WALLET_REQUEST_URL` hook at the request endpoint, and post the wallet's response to the response endpoint.

credflow-api uses external verifiers today (Inji Verify, walt.id); check whether they support the DC API session transcript. If they don't, steps 3 and 4 are done in credflow-api, reusing `decode_mdoc_device_response` in `verifier/utils/mdoc_device_response.py`.

## Open questions

The first two block the download; the rest block storing and verifying the card.

- [ ] Does UIDAI need to allowlist `io.ooru.credissuerwallet` and its signing certificate? (UIDAI)
- [ ] Which key set works with the Play Store Aadhaar app, and are the keys UIDAI sent us for staging? (UIDAI)
- [ ] What is the layout of the decrypted credential payload? (UIDAI, or read from the first real test run)
- [ ] Which key is bound as the mdoc `deviceKey`, given the wallet only sends an RSA encryption key? (UIDAI)
- [ ] Where do we get UIDAI's mdoc issuer certificates for prod and staging? (UIDAI)
- [ ] Are the element names snake_case or CamelCase in the real credential? (Nandeesh, from a real Aadhaar mdoc)
- [ ] Should DC API verification live in credflow-api or a separate demo.snapkyc backend? (Team decision)
- [ ] Do we want the optional UIDAI key config endpoint, or rely on app updates for key rotation? (Team decision)
