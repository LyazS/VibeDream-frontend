# 从官方权重导出主体模型

在 `LightCut-frontend/` 下使用 Bash、curl、uv 和 Python 3.11。导出在 CPU 上进行，无需 CUDA。
首次导出会下载固定提交的 [TGTrack](https://github.com/wtg1/TGTrack)、[CLIP](https://github.com/openai/CLIP) 和 [EdgeTAM](https://github.com/facebookresearch/EdgeTAM) 源码。EdgeTAM 仓库也包含匹配的 SAM 2.1 配置和实现。

```bash
# 下载缺少的官方权重并导出全部 12 张图
bash scripts/export-onnx/run.sh --download

# 后续可只重建指定模型，允许重复 --model
bash scripts/export-onnx/run.sh --model tgtrack-s224 --model edgetam
```

不带 `--download` 时只使用已有检查点。五个检查点合计约 4.67 GB，导出结果约 1.13 GB，分片另占空间。
[export.py](export.py) 固定了源码归档和检查点的 SHA-256。已有权重摘要不符时停止，保留原文件。
`.onnx-export.local/` 缓存环境、上游源码与示例视频。权重放在下表输出目录的 `upstream.local/` 中。这些目录和导出的 ONNX 都已被 Git 忽略。

| --model | 官方权重 | model-sources 下的输出 |
| --- | --- | --- |
| tgtrack-s224 | [S224](https://huggingface.co/wwwttt1127/TGTrack/tree/main/checkpoints/train/tgtrack/tgtrack_s224) | tracking/tgtrack-s224.onnx |
| tgtrack-b384 | [B384](https://huggingface.co/wwwttt1127/TGTrack/tree/main/checkpoints/train/tgtrack/tgtrack_b384) | tracking/tgtrack-b384.onnx |
| sam2.1-hiera-tiny | [SAM Tiny](https://huggingface.co/facebook/sam2.1-hiera-tiny) | tracking/sam2.1-hiera-tiny-{encoder,decoder}.onnx |
| edgetam | [EdgeTAM](https://huggingface.co/facebook/EdgeTAM) | segmentation/mask-edgetam-1024-{encoder,decoder,memory,attention}.onnx |
| sam2.1-bplus | [SAM Base Plus](https://huggingface.co/facebook/sam2.1-hiera-base-plus) | segmentation/mask-sam2.1-bplus-1024-{encoder,decoder,memory,attention}.onnx |

## 在浏览器验收

使用仓库的 Node.js 环境和前端依赖。生成完整本地资源清单还需要 [RVM](../../model-sources/segmentation/README.md)、音乐分析模型和 DSP。准备好这些资源后执行以下命令。

```bash
node scripts/generate-model-manifest.mjs --local-only
npm run assets:verify

# 使用上游随附的双人运动视频。先运行 WASM，再在支持 WebGPU 的设备上运行 GPU 测试。
export LIGHTCUT_SUBJECT_SAMPLES="$PWD/.onnx-export.local/EdgeTAM-7711e012a30a2402c4eaab637bdb00a521302c91/notebooks/videos"
MASK_GPU='' npm run test:filesystem:browser -- subject-models.spec.ts --workers=1
MASK_GPU=1 npm run test:filesystem:browser -- subject-models.spec.ts --workers=1
```

`--local-only` 保留现有分片，只写本地资源和 `.model-assets/manifests/models/latest.json` 等本地清单。重启 Vite 后，开发模式从这份清单使用跟踪、分割模型以及配套的 ORT。生产构建继续使用 Git 中的 `src/generated/model-manifest.ts`。发布新模型前，按项目流程重新执行 `npm run assets:prepare` 和 `npm run assets:verify`，核对授权、摘要及资源桶后再发布。以上导出与测试命令均不会上传资源。

[浏览器回归](../../test/browser/subject-models.spec.ts) 使用真实 Worker 和 ONNX Runtime Web，禁止从远端读取模型。TGTrack 解码 MP4 前六帧并检查目标位置、位移与置信度。分割从配套视频帧点选，加入框选、正点和负点后验证二值蒙版。快速路径由 Tiny 选区交给 EdgeTAM，精细路径全程用 Base Plus。两条路径都检查首帧一致性、后五帧的人体采样点、另一人的排除点和选区重心移动。该测试用于检查接口与跟随行为，无法代表全数据集精度。

## 升级时核对

- [tracker.py](tracker.py) 读取训练快照时使用受限反序列化，严格加载网络参数。预计算无文本提示的 CLIP 特征，保留五模板、六通道输入和 Hann 窗。尺寸及张量顺序对应 [tracking/models.ts](../../src/core/agent/ptc/ai/tracking/models.ts)。
- [segmentation.py](segmentation.py) 固定 1024 × 1024 图像与批次 1，点数动态。Tiny 在图内补提示占位，另外两个模型由 [inference.worker.ts](../../src/core/agent/ptc/ai/segmentation/inference.worker.ts) 补位。
- [video.py](video.py) 保留锚帧和上一帧，首步重复锚帧并使用相同的位置编码。EdgeTAM 每帧有 512 个记忆 token，Base Plus 有 4096 个。实数旋转编码跳过全局 token 和对象指针。
- [graph.py](graph.py) 使用 FP32 和 ONNX opset 17。按查询维度分块，每块仍访问全部键。导出时检查 Split / Concat 的缓冲区数量，并逐图比较 PyTorch 与 CPU ONNX Runtime 的输出。只有同一检查点下的所有图通过校验，才会替换对应的本地文件。
- 更换源码或权重时同步更新 [export.py](export.py) 的提交、路径与摘要，核对 [requirements.txt](requirements.txt) 及上游示例路径。重跑两种浏览器后端。旧实验导出的摘要仅用于核验旧文件。
