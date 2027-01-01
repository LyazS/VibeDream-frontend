# LightCut PTC QuickJS Asyncify

This local build uses [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten)
with Bellard QuickJS. It keeps the original JS entry points and FFI. The patched C bridge
installs per-runtime allocation accounting and reserves space for reporting out-of-memory
errors. The engine marks native syntax and allocation errors on the error object and
exports LC_RunErrorCode for the PTC runtime. The allocator is adapted to Bellard's JSMallocState and takes inspiration from
[quickjs-wasi](https://github.com/vercel-labs/quickjs-wasi/blob/5a7a0eeda87c99542f8cf3095b6d61ecfa755977/c/interface.c#L285-L422).

The MIT licenses are included alongside this notice. Only live allocations made through
QuickJS's allocator callbacks count toward the quota. Host buffers, allocator metadata,
temporary copies and total Wasm linear memory are outside it.
