/*
 * Local definitions of the WASI functions wasi-libc uses but Credential Manager's matcher sandbox
 * doesn't provide.
 *
 * The sandbox offers only fd_close, fd_fdstat_get, fd_seek, fd_write and proc_exit (the WASI
 * imports of Google's own matchers). A module importing anything else fails to load, and the wallet
 * is then silently left out of the sheet. wasi-libc still references random_get (malloc's seed)
 * and clock_time_get (stdio locking); defining them here makes the linker use these instead of
 * importing them. build.sh checks that no other WASI import is left.
 */
#include <stdint.h>
#include <string.h>

#define WASI_ERRNO_SUCCESS 0

int32_t __imported_wasi_snapshot_preview1_random_get(int32_t buf, int32_t buf_len) {
    /* Only seeds malloc's heap-corruption check; a matcher has nothing to protect with it. */
    memset((void*)(uintptr_t)buf, 0x5a, (size_t)buf_len);
    return WASI_ERRNO_SUCCESS;
}

int32_t __imported_wasi_snapshot_preview1_clock_time_get(int32_t clock_id, int64_t precision,
                                                         int32_t time_out) {
    (void)clock_id;
    (void)precision;
    *(uint64_t*)(uintptr_t)time_out = 0;
    return WASI_ERRNO_SUCCESS;
}
