/*
 * Credential Manager "add on this device" matcher for CredIssuer Wallet.
 *
 * When a verifier asks for a credential the wallet doesn't hold but one of its issuers offers,
 * this adds an inline issuance entry ("CredIssuer Wallet - Add <card>") under "Add on this
 * device" in the system sheet. Cards the wallet already holds are listed by multipaz's matcher
 * (CredmanWalletStore); this one never lists a held card.
 *
 * Inputs from the host:
 *   - the registered blob (CredmanInlineIssuanceRegistrar.kt):
 *       [int32 LE offset of the JSON][icon PNG bytes][JSON]
 *       JSON = {"title": "CredIssuer Wallet", "icon": {"start", "length"},
 *               "entries": [{"id", "format", "type", "subtitle"}]}
 *     where type is the mdoc docType or the SD-JWT VC vct, and the native side has already left
 *     out every type the wallet holds.
 *   - the verifier's request: {"requests": [{"protocol", "data"}]} (or legacy "providers").
 *
 * Only OpenID4VP requests are read (unsigned, signed, multisigned), through their DCQL query:
 * credentials[].format with meta.doctype_value (mso_mdoc) or meta.vct_values (SD-JWT VC). An
 * entry is added for each obtainable card any requested credential matches.
 *
 * Request handling follows Google's CMWallet sample (Apache-2.0,
 * https://github.com/digitalcredentialsdev/CMWallet, matcher/openid4vp1_0.c).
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

__attribute__((import_module("credman"), import_name("AddInlineIssuanceEntry")))
void AddInlineIssuanceEntry(const char* cred_id, const char* icon, size_t icon_len,
                            const char* title, const char* subtitle);

#ifdef CREDMAN_DIAG
#include <stdio.h>
__attribute__((import_module("credman"), import_name("AddStringIdEntry")))
void AddStringIdEntry(const char* cred_id, const char* icon, size_t icon_len, const char* title,
                      const char* subtitle, const char* disclaimer, const char* warning);
#endif

#define OPENID4VP_PREFIX "openid4vp"
#define MAX_ENTRIES 64

static int b64url_value(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '-' || c == '+') return 62;
    if (c == '_' || c == '/') return 63;
    return -1;
}

/* Decodes base64url (padding optional) into a NUL-terminated buffer; NULL on bad input. */
static char* b64url_decode(const char* in, size_t len) {
    char* out = malloc(len * 3 / 4 + 4);
    if (out == NULL) return NULL;
    size_t n = 0;
    uint32_t acc = 0;
    int bits = 0;
    for (size_t i = 0; i < len; i++) {
        if (in[i] == '=') break;
        int v = b64url_value(in[i]);
        if (v < 0) {
            free(out);
            return NULL;
        }
        acc = (acc << 6) | (uint32_t)v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[n++] = (char)((acc >> bits) & 0xff);
        }
    }
    out[n] = '\0';
    return out;
}

/* The payload of a compact JWS, parsed as JSON. */
static cJSON* jws_payload(const char* jws) {
    if (jws == NULL) return NULL;
    const char* start = strchr(jws, '.');
    if (start == NULL) return NULL;
    start++;
    const char* end = strchr(start, '.');
    if (end == NULL) return NULL;
    char* json = b64url_decode(start, (size_t)(end - start));
    if (json == NULL) return NULL;
    cJSON* parsed = cJSON_Parse(json);
    free(json);
    return parsed;
}

/* The OpenID4VP request object of one DC API request, or NULL. Caller deletes. */
static cJSON* openid4vp_request(cJSON* request) {
    const char* protocol =
        cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(request, "protocol"));
    if (protocol == NULL || strncmp(protocol, OPENID4VP_PREFIX, strlen(OPENID4VP_PREFIX)) != 0) {
        return NULL;
    }
    cJSON* data = cJSON_GetObjectItemCaseSensitive(request, "data");
    if (data == NULL) {
        data = cJSON_GetObjectItemCaseSensitive(request, "request"); /* legacy "providers" */
    }
    cJSON* parsed = cJSON_IsString(data) ? cJSON_Parse(cJSON_GetStringValue(data))
                                         : cJSON_Duplicate(data, 1);
    if (parsed == NULL) return NULL;

    cJSON* inner = cJSON_GetObjectItemCaseSensitive(parsed, "request");
    cJSON* decoded = NULL;
    if (cJSON_IsString(inner)) { /* signed: compact JWS */
        decoded = jws_payload(cJSON_GetStringValue(inner));
    } else if (cJSON_IsObject(inner)) { /* multisigned: JWS JSON serialization */
        const char* payload =
            cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(inner, "payload"));
        if (payload != NULL) {
            char* json = b64url_decode(payload, strlen(payload));
            if (json != NULL) {
                decoded = cJSON_Parse(json);
                free(json);
            }
        }
    }
    if (decoded != NULL) {
        cJSON_Delete(parsed);
        return decoded;
    }
    return parsed;
}

static int is_sd_jwt(const char* format) {
    return format != NULL && (strcmp(format, "dc+sd-jwt") == 0 || strcmp(format, "vc+sd-jwt") == 0);
}

static int same_format(const char* a, const char* b) {
    if (a == NULL || b == NULL) return 0;
    return strcmp(a, b) == 0 || (is_sd_jwt(a) && is_sd_jwt(b));
}

/* Whether a DCQL credential query asks for this obtainable card. */
static int query_wants(cJSON* query, cJSON* entry) {
    const char* format = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(query, "format"));
    const char* entry_format =
        cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(entry, "format"));
    const char* entry_type = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(entry, "type"));
    if (!same_format(format, entry_format) || entry_type == NULL) return 0;

    cJSON* meta = cJSON_GetObjectItemCaseSensitive(query, "meta");
    if (strcmp(format, "mso_mdoc") == 0) {
        const char* doctype =
            cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(meta, "doctype_value"));
        return doctype != NULL && strcmp(doctype, entry_type) == 0;
    }
    cJSON* vcts = cJSON_GetObjectItemCaseSensitive(meta, "vct_values");
    cJSON* vct = NULL;
    cJSON_ArrayForEach(vct, vcts) {
        const char* value = cJSON_GetStringValue(vct);
        if (value != NULL && strcmp(value, entry_type) == 0) return 1;
    }
    return 0;
}

int main(void) {
    uint32_t blob_size = 0;
    GetCredentialsSize(&blob_size);
    if (blob_size < sizeof(int32_t)) return 0;
    char* blob = malloc(blob_size + 1);
    if (blob == NULL) return 0;
    ReadCredentialsBuffer(blob, 0, blob_size);
    blob[blob_size] = '\0';
    int32_t json_offset;
    memcpy(&json_offset, blob, sizeof(json_offset));
    if (json_offset < (int32_t)sizeof(int32_t) || (uint32_t)json_offset >= blob_size) return 0;
    cJSON* config = cJSON_ParseWithLength(blob + json_offset, blob_size - (uint32_t)json_offset);
    cJSON* entries = cJSON_GetObjectItemCaseSensitive(config, "entries");
    int entry_count = cJSON_GetArraySize(entries);
    if (entry_count <= 0) return 0;
    if (entry_count > MAX_ENTRIES) entry_count = MAX_ENTRIES;

    uint32_t request_size = 0;
    GetRequestSize(&request_size);
    char* request_blob = malloc(request_size + 1);
    if (request_blob == NULL) return 0;
    GetRequestBuffer(request_blob);
    request_blob[request_size] = '\0';
    cJSON* dc_request = cJSON_ParseWithLength(request_blob, request_size);
    cJSON* requests = cJSON_GetObjectItemCaseSensitive(dc_request, "requests");
    if (requests == NULL) requests = cJSON_GetObjectItemCaseSensitive(dc_request, "providers");

    int wanted[MAX_ENTRIES] = {0};
    cJSON* request = NULL;
    cJSON_ArrayForEach(request, requests) {
        cJSON* vp = openid4vp_request(request);
        cJSON* credentials = cJSON_GetObjectItemCaseSensitive(
            cJSON_GetObjectItemCaseSensitive(vp, "dcql_query"), "credentials");
        cJSON* query = NULL;
        cJSON_ArrayForEach(query, credentials) {
            for (int i = 0; i < entry_count; i++) {
                if (!wanted[i] && query_wants(query, cJSON_GetArrayItem(entries, i))) wanted[i] = 1;
            }
        }
        cJSON_Delete(vp);
    }

    const char* title = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(config, "title"));
    cJSON* icon = cJSON_GetObjectItemCaseSensitive(config, "icon");
    cJSON* start = cJSON_GetObjectItemCaseSensitive(icon, "start");
    cJSON* length = cJSON_GetObjectItemCaseSensitive(icon, "length");
    const char* icon_ptr = NULL;
    size_t icon_len = 0;
    if (cJSON_IsNumber(start) && cJSON_IsNumber(length) && start->valueint >= 0 &&
        length->valueint > 0 &&
        (uint32_t)(start->valueint + length->valueint) <= (uint32_t)json_offset) {
        icon_ptr = blob + start->valueint;
        icon_len = (size_t)length->valueint;
    }
#ifdef CREDMAN_DIAG
    {
        int matched = 0;
        for (int i = 0; i < entry_count; i++) matched += wanted[i];
        char diag[160];
        snprintf(diag, sizeof(diag), "diag: entries=%d matched=%d requests=%d reqsize=%u",
                 entry_count, matched, cJSON_GetArraySize(requests), (unsigned)request_size);
        AddStringIdEntry("credissuer-diag", icon_ptr, icon_len, "CredIssuer Wallet (diag)", diag, NULL, NULL);
    }
#endif
    for (int i = 0; i < entry_count; i++) {
        if (!wanted[i]) continue;
        cJSON* entry = cJSON_GetArrayItem(entries, i);
        const char* id = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(entry, "id"));
        if (id == NULL) continue;
        AddInlineIssuanceEntry(
            id, icon_ptr, icon_len, title,
            cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(entry, "subtitle")));
    }
    return 0;
}
