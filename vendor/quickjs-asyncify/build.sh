#!/usr/bin/env bash
# 仅在更新 PTC 引擎时运行。应用安装和构建直接使用已提交的 npm 包。
set -euo pipefail
cd "$(dirname "$0")"
vendor="$PWD"
# 可选的项目本地工具链，只在本次编译的子进程中生效。
if [[ -f .local/env.sh ]]; then
  source .local/env.sh
fi
upstream=$(node -p "require('./build-deps/package.json').dependencies['@jitl/quickjs-wasmfile-release-asyncify']")
archive_sha=cf3f2aa0d27ab3be9c1599682c2815de6ad8e9498daeca6eecd2434850b6c4b1
revision=3

work=$(mktemp -d "${TMPDIR:-/tmp}/lightcut-quickjs.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/upstream"
archive=".local/quickjs-emscripten-$upstream.tar.gz"
if [[ ! -f "$archive" ]]; then
  archive="$work/source.tar.gz"
  curl --fail --location --retry 3 --show-error --silent \
    "https://codeload.github.com/justjake/quickjs-emscripten/tar.gz/refs/tags/v$upstream" \
    --output "$archive"
fi
echo "$archive_sha  $archive" | shasum -a 256 --check
tar -xzf "$archive" --strip-components 1 -C "$work/upstream"
patch -d "$work/upstream" -p1 -F 0 -i "$vendor/interface.diff"
patch -d "$work/upstream" -p1 -F 0 -i "$vendor/error-code.diff"
cp lc-allocator.h "$work/upstream/c/"

variant="$work/upstream/packages/variant-quickjs-wasmfile-release-asyncify"
sdk=$(sed -n 's/^EMSDK_VERSION=//p' "$variant/Makefile")
if [[ -z "$sdk" ]] || ! emcc --version | head -n 1 | grep -F " $sdk"; then
  echo "需要上游 Makefile 指定的 Emscripten $sdk，请先激活对应的 emsdk。" >&2
  exit 1
fi

cp build-deps/{package.json,npm-shrinkwrap.json} "$work/"
npm ci --prefix "$work" --ignore-scripts --no-audit --no-fund
export PATH="$work/node_modules/.bin:$PATH"
make -C "$variant" 'GENERATE_TS=ASYNCIFY=true tsx ../../scripts/generate.ts' "EMCC=$(command -v emcc)" EXPORTS

# 沿用同一版本的 FFI 和 JS 入口，整套替换 emcc 产物，避免混用不同构建的加载器。
stage="$work/package"
cp -R "$work/node_modules/@jitl/quickjs-wasmfile-release-asyncify" "$stage"
for suffix in wasm mjs cjs browser.mjs cloudflare.cjs; do
  cp "$variant/dist/emscripten-module.$suffix" "$stage/dist/"
done
mkdir -p "$stage/allocator-src" "$vendor/dist"
cp interface.diff error-code.diff lc-allocator.h "$stage/allocator-src/"
cp NOTICE.md quickjs-wasi.LICENSE "$stage/"
cd "$stage"
npm pkg set "version=$upstream-lightcut.$revision" 'description=LightCut PTC QuickJS Asyncify with per-runtime memory accounting'
npm pkg set --json private=true 'files=["LICENSE","dist","allocator-src","NOTICE.md","quickjs-wasi.LICENSE"]'
npm pkg delete scripts
npm pack --ignore-scripts --pack-destination "$vendor/dist"
