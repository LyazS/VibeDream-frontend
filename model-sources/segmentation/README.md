# 主体分割模型

在主编辑器目录执行以下命令。导入命令接受相邻实验目录的路径，默认值为 `../../lightcut-test`。它读取 `人像分割/public/models` 与 `通用分割/public/models`，逐一验证权重和图文件的 SHA-256，再写入当前目录。ONNX 文件和本地分片不纳入 Git。

```sh
node scripts/import-segmentation-models.mjs
npm run assets:prepare
npm run assets:verify
```

若音乐、跟踪模型与 DSP 已就绪，可直接运行 `node scripts/generate-model-manifest.mjs` 生成资源清单。开发服务器从本机 `.model-assets` 读取分片。生产构建使用 `VITE_ASSET_BASE_URL`，不要把分片复制到 Pages。模型在用户预览或处理时由 Worker 加载，推理图的 SHA-256 在下载与读取缓存时校验。播放、截图、导出只需要工程中的 WebM。

## 人像

[RVM 代码仓库](https://github.com/PeterL1n/RobustVideoMatting) 标注 GPL-3.0，许可证副本见 [RVM-LICENSE.txt](RVM-LICENSE.txt)。原始 FP32 ONNX 来自 [v1.0.0 发布页](https://github.com/PeterL1n/RobustVideoMatting/releases/tag/v1.0.0)，文件名为 `rvm_mobilenetv3_fp32.onnx` 和 `rvm_resnet50_fp32.onnx`。本次核对未找到单独说明这两份预训练权重再分发范围的条款。对外发布资源前需确认权重授权范围。本地生成和校验不执行上传。

## 自选主体

EdgeTAM 和 SAM 2.1 Hiera Base Plus 的来源、版权及改动见 [NOTICE.txt](NOTICE.txt) 和 [LICENSE](LICENSE)。由相邻实验目录的 `通用分割/scripts/export.py` 导出为四张 FP32 ONNX 图，采用固定网格、分块注意力、实数旋转位置编码、动态点提示以及首帧和上一帧记忆。两个 JSON 清单记录各模型的检查点和导出文件摘要。图片与视频统一使用 1024 × 1024 网格。点选只加载编码器与解码器，传播时再加载记忆与注意力模型。单帧快速点选使用 [Tiny](../tracking/README.md)。
