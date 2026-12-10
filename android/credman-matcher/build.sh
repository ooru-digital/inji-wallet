#!/usr/bin/env bash
# Builds the Credential Manager matchers into the app's assets:
#   issuance_matcher.wasm         - "Save to CredIssuer Wallet" for an issuer's offer
#   inline_issuance_matcher.wasm  - "Add <card>" when a verifier asks for a card the wallet can get
#
# Needs wasi-sdk (https://github.com/WebAssembly/wasi-sdk/releases, built with wasi-sdk-34):
#   WASI_SDK=/path/to/wasi-sdk-34.0-arm64-macos ./build.sh
# Then run the matchers against sample requests with a fake Credential Manager host:
#   node test.mjs ../app/src/main/assets/credman/issuance_matcher.wasm
#   node test_inline.mjs ../app/src/main/assets/credman/inline_issuance_matcher.wasm
# Commit the rebuilt .wasm files together with any change to the .c sources.
set -euo pipefail

cd "$(dirname "$0")"
: "${WASI_SDK:?Set WASI_SDK to the wasi-sdk directory}"

ASSETS=../app/src/main/assets/credman
mkdir -p "$ASSETS"

for name in issuance_matcher inline_issuance_matcher; do
  OUT="$ASSETS/$name.wasm"
  "$WASI_SDK/bin/clang" \
    --target=wasm32-wasip1 \
    --sysroot="$WASI_SDK/share/wasi-sysroot" \
    -Oz -flto -Wall -Wextra ${EXTRA_CFLAGS:-} \
    -Wl,--allow-undefined -Wl,--strip-all -Wl,--gc-sections \
    -o "$OUT" \
    "$name.c" wasi_stubs.c third_party/cJSON/cJSON.c
  echo "Built $OUT ($(wc -c <"$OUT" | tr -d ' ') bytes)"
  # The matcher sandbox only provides these WASI functions; a module importing anything else
  # fails to load and the wallet silently isn't listed.
  node -e '
    const allowed = new Set(["fd_close", "fd_fdstat_get", "fd_seek", "fd_write", "proc_exit"]);
    const m = new WebAssembly.Module(require("fs").readFileSync(process.argv[1]));
    const bad = WebAssembly.Module.imports(m)
      .filter(i => i.module === "wasi_snapshot_preview1" && !allowed.has(i.name))
      .map(i => i.name);
    if (bad.length) { console.error("Unsupported WASI imports: " + bad.join(", ")); process.exit(1); }
  ' "$OUT"
done
