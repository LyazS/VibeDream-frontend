# 片段主体跟踪模型

在 `LightCut-frontend/` 下执行以下命令，从官方权重重建本目录的 4 张 FP32 ONNX 图。

```sh
bash scripts/export-onnx/run.sh --download --model tgtrack-s224 --model tgtrack-b384 --model sam2.1-hiera-tiny
```

两个 TGTrack 版本均使用 5 个模板。S224 使用 112 × 112 模板和 224 × 224 搜索图，B384 使用 192 × 192 模板和 384 × 384 搜索图。SAM Tiny 的解码器支持动态多点及框选。

原始权重在 `upstream.local/`，ONNX 文件直接写入本目录，模型本体不提交 Git。完整的分片生成、WASM / WebGPU 实测和升级步骤见 [导出脚本说明](../../scripts/export-onnx/README.md)。
