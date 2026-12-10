/*
 * Credential Manager issuance matcher for CredIssuer Wallet.
 *
 * When another app (e.g. the Aadhaar app) calls CredentialManager.createCredential with a
 * CreateDigitalCredentialRequest, Android runs this WebAssembly module in a sandbox to decide
 * whether CredIssuer Wallet is offered as a place to save the credential. It reads two inputs
 * from the host:
 *   - the creation options the wallet registered (CredmanIssuanceRegistrar.kt):
 *       [int32 LE offset of the JSON][icon PNG bytes][JSON]
 *       JSON = {"display": {"title", "subtitle", "icon": {"start", "length"}},
 *               "issuer_allowlist": ["https://..."]}   // optional; absent = any issuer
 *   - the caller's request: {"requests": [{"protocol": "...", "data": {credential offer}}]}
 * and adds a single entry when any request is an OpenID4VCI credential offer.
 *
 * Any protocol starting with "openid4vci" is accepted ("openid4vci-v1", "openid4vci1.0", ...),
 * as is a request whose data carries a "credential_issuer", so the wallet is listed whatever
 * protocol identifier the issuing app settled on.
 *
 * Adapted from the provision matcher of Google's CMWallet sample (Apache-2.0,
 * https://github.com/digitalcredentialsdev/CMWallet, matcher/issuance/provision.c).
 * Build with ./build.sh.
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "third_party/cJSON/cJSON.h"

__attribute__((import_module("credman"), import_name("GetRequestSize")))
void GetRequestSize(uint32_t* size);

__attribute__((import_module("credman"), import_name("GetRequestBuffer")))
void GetRequestBuffer(void* buffer);

__attribute__((import_module("credman"), import_name("GetCredentialsSize")))
void GetCredentialsSize(uint32_t* size);

__attribute__((import_module("credman"), import_name("ReadCredentialsBuffer")))
size_t ReadCredentialsBuffer(void* buffer, size_t offset, size_t len);

__attribute__((import_module("credman"), import_name("AddStringIdEntry")))
void AddStringIdEntry(const char* cred_id, const char* icon, size_t icon_len, const char* title,
                      const char* subtitle, const char* disclaimer, const char* warning);

#define ENTRY_ID "credissuer-wallet"
#define OPENID4VCI_PREFIX "openid4vci"

/* The offer may arrive as an object or as a JSON string. */
static cJSON* offer_of(cJSON* request) {
    cJSON* data = cJSON_GetObjectItemCaseSensitive(request, "data");
    if (cJSON_IsString(data)) {
        return cJSON_Parse(cJSON_GetStringValue(data));
    }
    return cJSON_IsObject(data) ? cJSON_Duplicate(data, 1) : NULL;
}

static int issuer_allowed(cJSON* options, cJSON* offer) {
    cJSON* allowlist = cJSON_GetObjectItemCaseSensitive(options, "issuer_allowlist");
    if (!cJSON_IsArray(allowlist)) {
        return 1;
    }
    const char* issuer =
        cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(offer, "credential_issuer"));
    if (issuer == NULL) {
        return 0;
    }
    cJSON* allowed = NULL;
    cJSON_ArrayForEach(allowed, allowlist) {
        const char* value = cJSON_GetStringValue(allowed);
        if (value != NULL && strcmp(value, issuer) == 0) {
            return 1;
        }
    }
    return 0;
}

static int is_issuance_request(cJSON* request, cJSON* options) {
    const char* protocol =
        cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(request, "protocol"));
    cJSON* offer = offer_of(request);
    int is_offer = offer != NULL &&
                   cJSON_GetObjectItemCaseSensitive(offer, "credential_issuer") != NULL;
    int is_vci = protocol != NULL &&
                 strncmp(protocol, OPENID4VCI_PREFIX, strlen(OPENID4VCI_PREFIX)) == 0;
    int matched = (is_vci || is_offer) && (offer == NULL || issuer_allowed(options, offer));
    cJSON_Delete(offer);
    return matched;
}

int main(void) {
    uint32_t options_size = 0;
    GetCredentialsSize(&options_size);
    if (options_size < sizeof(int32_t)) {
        return 0;
    }
    char* options_blob = malloc(options_size);
    if (options_blob == NULL) {
        return 0;
    }
    ReadCredentialsBuffer(options_blob, 0, options_size);
    int32_t json_offset;
    memcpy(&json_offset, options_blob, sizeof(json_offset));
    if (json_offset < (int32_t)sizeof(int32_t) || (uint32_t)json_offset >= options_size) {
        return 0;
    }
    cJSON* options =
        cJSON_ParseWithLength(options_blob + json_offset, options_size - (uint32_t)json_offset);

    uint32_t request_size = 0;
    GetRequestSize(&request_size);
    char* request_blob = malloc(request_size);
    if (options == NULL || request_blob == NULL) {
        return 0;
    }
    GetRequestBuffer(request_blob);
    cJSON* dc_request = cJSON_ParseWithLength(request_blob, request_size);
    cJSON* requests = cJSON_GetObjectItemCaseSensitive(dc_request, "requests");

    cJSON* request = NULL;
    cJSON_ArrayForEach(request, requests) {
        if (!is_issuance_request(request, options)) {
            continue;
        }
        cJSON* display = cJSON_GetObjectItemCaseSensitive(options, "display");
        cJSON* icon = cJSON_GetObjectItemCaseSensitive(display, "icon");
        cJSON* start = cJSON_GetObjectItemCaseSensitive(icon, "start");
        cJSON* length = cJSON_GetObjectItemCaseSensitive(icon, "length");
        const char* icon_ptr = NULL;
        size_t icon_len = 0;
        if (cJSON_IsNumber(start) && cJSON_IsNumber(length) && start->valueint >= 0 &&
            length->valueint > 0 &&
            (uint32_t)(start->valueint + length->valueint) <= (uint32_t)json_offset) {
            icon_ptr = options_blob + start->valueint;
            icon_len = (size_t)length->valueint;
        }
        AddStringIdEntry(
            ENTRY_ID,
            icon_ptr,
            icon_len,
            cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(display, "title")),
            cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(display, "subtitle")),
            NULL,
            NULL);
        break; /* One entry for the wallet, however many requests matched. */
    }
    return 0;
}
