/* Per-JSRuntime allocation accounting for Bellard QuickJS / Wasm32.
 * Included by quickjs-emscripten c/interface.c after quickjs.h.
 * See NOTICE.md for upstream versions and the inspiration for the reserve.
 */
#ifndef LC_QJS_ALLOCATOR_H
#define LC_QJS_ALLOCATOR_H
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <stdbool.h>
#if defined(__APPLE__)
#include <malloc/malloc.h>
#else
#include <malloc.h>
#endif

#ifndef LC_OOM_HEADROOM
#define LC_OOM_HEADROOM ((size_t)65536)
#endif

typedef struct {
    size_t peak;
    size_t refusals;
    size_t reserve_allocs;
    bool in_oom;
} LCHeap;

static size_t lc_usable_size(const void *p) {
    if (!p) return 0;
#if defined(__APPLE__)
    return malloc_size(p);
#else
    return malloc_usable_size((void *)p);
#endif
}

static size_t lc_soft_limit(size_t cap) {
    if (cap == SIZE_MAX) return cap; /* Bellard uses -1 for no limit. */
    return cap > 2 * LC_OOM_HEADROOM ? cap - LC_OOM_HEADROOM : cap / 2;
}

/* The allocator's opaque data and JSMallocState belong to this runtime only.
 * Both the requested and the actual usable sizes must fit. Subtract before
 * comparing so large requests cannot wrap around on wasm32. */
static bool lc_fits(JSMallocState *s, size_t old, size_t next) {
    LCHeap *h = (LCHeap *)s->opaque;
    if (next <= old) return true;
    const size_t cap = h->in_oom ? s->malloc_limit : lc_soft_limit(s->malloc_limit);
    const size_t delta = next - old;
    return s->malloc_size <= cap && delta <= cap - s->malloc_size;
}

static void *lc_refuse(JSMallocState *s) {
    LCHeap *h = (LCHeap *)s->opaque;
    h->in_oom = true;
    if (h->refusals != SIZE_MAX) h->refusals++;
    return NULL;
}

static void lc_commit(JSMallocState *s, size_t old, size_t actual) {
    LCHeap *h = (LCHeap *)s->opaque;
    s->malloc_size = s->malloc_size - old + actual;
    if (s->malloc_size > h->peak) h->peak = s->malloc_size;
    if (actual <= old) return;
    const size_t soft = lc_soft_limit(s->malloc_limit);
    if (s->malloc_size <= soft) {
        /* Hysteresis: constructing an InternalError takes several separate
         * allocations. A single small one fitting below the soft limit
         * must not re-arm the reserve halfway through reporting the OOM. */
        const size_t margin = soft / 2 < LC_OOM_HEADROOM ? soft / 2 : LC_OOM_HEADROOM;
        if (s->malloc_size <= soft - margin) h->in_oom = false;
    } else if (h->reserve_allocs != SIZE_MAX) {
        h->reserve_allocs++;
    }
}

/* Stage growing reallocations in a new block so that a padding-induced
 * rejection can preserve the old pointer and contents. Only committed
 * usable bytes are billed; this does not bound transient Wasm memory. */
static void *lc_replace(JSMallocState *s, void *p, size_t old, size_t n) {
    if (!lc_fits(s, old, n)) return lc_refuse(s);
    void *next = malloc(n);
    if (!next) return lc_refuse(s);
    const size_t actual = lc_usable_size(next);
    if (actual < n || !lc_fits(s, old, actual)) {
        free(next);
        return lc_refuse(s);
    }
    if (p) {
        memcpy(next, p, old);
        free(p);
    } else {
        s->malloc_count++;
    }
    lc_commit(s, old, actual);
    return next;
}

static void *lc_malloc(JSMallocState *s, size_t n) {
    return lc_replace(s, NULL, 0, n ? n : 1);
}

static void lc_free(JSMallocState *s, void *p) {
    if (!p) return;
    s->malloc_size -= lc_usable_size(p);
    s->malloc_count--;
    free(p);
}

static void *lc_realloc(JSMallocState *s, void *p, size_t n) {
    if (!n) {
        lc_free(s, p);
        return NULL;
    }
    if (!p) return lc_malloc(s, n);
    const size_t old = lc_usable_size(p);
    if (n == old) return p;
    if (n < old) {
        /* Emscripten dlmalloc shrinks in place. A shrink must be allowed
         * even when the host has lowered the limit below current usage. */
        void *next = realloc(p, n);
        if (!next) return p; /* keeping the larger allocation is valid */
        lc_commit(s, old, lc_usable_size(next));
        return next;
    }
    return lc_replace(s, p, old, n);
}

static const JSMallocFunctions lc_allocators = {
    .js_malloc = lc_malloc,
    .js_free = lc_free,
    .js_realloc = lc_realloc,
    .js_malloc_usable_size = lc_usable_size,
};
#endif
