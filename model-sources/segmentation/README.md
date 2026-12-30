# 主体分割模型

在 `LightCut-frontend/` 下执行以下命令，从官方权重生成两组主体分割图。权重放在 `upstream.local/`，ONNX 文件和本地分片不纳入 Git。

```sh
bash scripts/export-onnx/run.sh --download --model edgetam --model sam2.1-bplus
```

完整的分片生成、WASM / WebGPU 实测及升级步骤见 [导出脚本说明](../../scripts/export-onnx/README.md)。模型在用户预览或处理时由 Worker 加载，推理图的 SHA-256 在下载与读取缓存时校验。播放、截图、导出只需要工程中的 WebM。

旧实验项目仍可用 `node scripts/import-segmentation-models.mjs <lightcut-test 路径>` 导入。它会覆盖本地 ONNX。本目录两个 JSON 清单只校验旧实验版本，新导出文件的摘要由资源生成脚本写入本地清单。

## 人像

[RVM 代码仓库](https://github.com/PeterL1n/RobustVideoMatting) 标注 GPL-3.0，许可证副本见 [RVM-LICENSE.txt](RVM-LICENSE.txt)。原始 FP32 ONNX 来自 [v1.0.0 发布页](https://github.com/PeterL1n/RobustVideoMatting/releases/tag/v1.0.0)，文件名为 `rvm_mobilenetv3_fp32.onnx` 和 `rvm_resnet50_fp32.onnx`。在本目录分别保存为 `mask-rvm-mobilenetv3.onnx` 和 `mask-rvm-resnet50.onnx`。本次核对未找到单独说明这两份预训练权重再分发范围的条款。对外发布资源前需确认权重授权范围。本地生成和校验不执行上传。

## 自选主体

EdgeTAM 和 SAM 2.1 Hiera Base Plus 的来源、版权及改动见 [NOTICE.txt](NOTICE.txt) 和 [LICENSE](LICENSE)。由仓库内脚本各自导出四张 FP32 ONNX 图，采用固定网格、分块注意力、实数旋转位置编码、动态点提示以及首帧和上一帧记忆。图片与视频统一使用 1024 × 1024 网格。点选只加载编码器与解码器，传播时再加载记忆与注意力模型。单帧快速点选使用 [Tiny](../tracking/README.md)。
