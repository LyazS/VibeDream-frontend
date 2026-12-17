# 片段主体跟踪模型

从实验项目的 `browser_models` 复制以下四个导出文件到此目录。模型本体不提交 Git。
使用带动态多点输入的 SAM 解码器。TGTrack 两档均使用 5 个模板。S224 使用 112×112 模板和 224×224 搜索图，B384 使用 192×192 模板和 384×384 搜索图。

```sh
# 在 LightCut-frontend/ 下
cp ../../lightcut-test/browser_models/sam2/sam2.1-hiera-tiny-{encoder,decoder}.onnx model-sources/tracking/
cp ../../lightcut-test/browser_models/tgtrack/tgtrack-{s224,b384}.onnx model-sources/tracking/
npm run assets:prepare
npm run assets:verify
```

开发服务器优先读取本地已准备的跟踪模型分片。生产构建从 VITE_ASSET_BASE_URL 对应的资源库加载。更新模型时，须先验证输入输出、WebGPU 和 WASM 推理结果，按项目资源发布流程发布不可变分片后再部署前端。
