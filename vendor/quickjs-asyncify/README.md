# LightCut PTC 的 QuickJS Asyncify

主编辑器通过 `package.json` 的 `file:` 依赖加载本目录的版本化 npm 包。开发、CI 和生产构建都使用这份预编译产物，无需安装 Emscripten。只有 [PTC 虚拟机](../../src/core/agent/ptc/worker/vm.ts) 使用此包。自定义效果继续使用官方同步版。

当前版本为 `0.32.0-lightcut.3`，基于 [quickjs-emscripten v0.32.0](https://github.com/justjake/quickjs-emscripten/tree/v0.32.0) 的 Bellard QuickJS。源码和依赖按以下方式维护。

| 文件 | 用途 |
| --- | --- |
| [lc-allocator.h](lc-allocator.h) | 按 Runtime 记录存活分配、上限、峰值和拒绝次数 |
| [interface.diff](interface.diff) | 修改上游 `c/interface.c`，通过 `JS_NewRuntime2` 注册分配器，公开统计字段，确保状态存活到最后一次释放 |
| [error-code.diff](error-code.diff) | 在原生异常对象上标记分配失败和语法错误，通过 LC_RunErrorCode 读取既有错误码 |
| [build.sh](build.sh) | 下载并校验上游归档，应用补丁，调用上游 Asyncify Makefile，打包到本目录的 `dist/` |
| [构建依赖](build-deps/package.json) 和 [锁文件](build-deps/npm-shrinkwrap.json) | 固定与源码对应的上游包和符号生成工具，仅供重新编译时使用 |
| [来源和授权](NOTICE.md) | 上游项目与分配策略的参考来源 |

## 内存口径

[PTC 配置](../../src/core/agent/ptc/shared/memory.ts) 将每个 Runtime 的 JS 堆上限设为 64 MiB，包含 64 KiB 的异常处理预留。分配前检查请求量，提交前再核对 `malloc_usable_size()`，释放时归还额度。扩容失败时保留旧数据。扩容期间新旧块短暂共存，实际峰值可能高于计费量。

普通分配超出软上限时首先被拒绝，此后异常对象和报告代码可以使用剩余预留空间。占用回落并留出余量后再重置预留状态，避免构造异常过程中途关闭预留。脚本可以捕获 OOM 并释放对象。未捕获时，PTC 返回 `memory_exceeded` 并关闭本轮 VM。预留不保证反复捕获并继续申请内存时始终能生成异常。

`runtime.computeMemoryUsage()` 的 `malloc_size` 与限额使用同一口径，供 `debug.memory().jsBytes`、运行结果和内存看板使用。`memory_used_size` 是引擎对对象占用的估算。定制字段还包括普通上限 `lc_soft_limit`、计费峰值 `lc_peak_bytes`、拒绝次数 `lc_refusals` 和动用预留的分配次数 `lc_reserve_allocs`。

引擎标记随异常对象存活，不读取 JS 的 name、code 或 message，也不根据历史拒绝次数推断本次错误。捕获内存异常后仍可继续执行，只有原异常逃出脚本才按内存耗尽收尾。

总 Wasm 线性内存、宿主传入的缓冲区和浏览器进程内存不在 JS 堆计费范围内。图像与数组继续使用独立的媒体额度。

## 重新编译与升级

可以把本机工具链放在本目录的 `.local/` 下，Git 会忽略该目录。构建脚本会在子进程内加载可选的 `.local/env.sh`，用于设置 `PATH`、`EM_CONFIG` 和 `JAVA_HOME`。如果存在 `.local/quickjs-emscripten-0.32.0.tar.gz`，脚本会复用当前版本的源码包。无论使用本地包还是下载的包，解压前都会校验 SHA-256。

1. 在主编辑器目录使用 Node.js 22.12+ 和 npm。准备 Bash、make、curl、tar、patch、shasum，激活[上游 Makefile](https://github.com/justjake/quickjs-emscripten/blob/v0.32.0/packages/variant-quickjs-wasmfile-release-asyncify/Makefile) 指定的 Emscripten 5.0.1。上游启用了 Closure Compiler，Apple Silicon 上没有兼容的原生版本时可使用 Java 17。
2. 只改分配器或补丁时，递增 `build.sh` 的 `revision`。升级上游时，先在 `build-deps/` 用 npm 更新精确依赖和 shrinkwrap，核对新 tag 的源码和 SHA-256，再更新脚本中的 `archive_sha`。检查 C API、补丁上下文、FFI、Asyncify 导入列表和 SDK 版本。若升级共享的 `quickjs-emscripten-core`，同时验证同步版兼容性。
3. 运行下列命令。脚本在临时目录构建，保留同版 npm 包的 JS 接口和 FFI，并整体替换 Wasm 和配套加载器。常规构建不会改写已接入的包。

```bash
npm run build:quickjs-asyncify
```

4. 将 `vendor/quickjs-asyncify/dist/` 生成的新版本 `.tgz` 移到本目录，将主编辑器 `package.json` 中 `@jitl/quickjs-wasmfile-release-asyncify` 的 `file:` 路径更新为新文件。执行 `npm install`，然后运行以下检查。请将新包和源码改动一并提交，确认新包生效后删除不再引用的旧包。

```bash
npm run test:agent-socket -- test/agent-ptc-memory.test.ts
npm run test:agent-socket
npm run test:custom-effects
npm run build
npm run lint
```

[内存回归测试](../../test/agent-ptc-memory.test.ts) 覆盖跨轮次累计、等待宿主、释放后再分配、小对象耗尽时的异常预留和关闭后跳过用量查询。发布前还应在浏览器中核对 Worker 加载的 Wasm 与包内 `dist/emscripten-module.wasm` 一致，并验证未捕获 OOM 后可以创建新 VM。
