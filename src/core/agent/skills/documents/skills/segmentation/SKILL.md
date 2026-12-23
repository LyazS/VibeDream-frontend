# 抠像与视频蒙版

先明确要保留谁、处理哪段、交付什么。以当前 `help()` 中可用的接口为准。只在需要时读取补充页。

- 指定多人或发生交叉遮挡时，读 `print(fs.readText('/__internal__/skills/segmentation/multi-subject.md').content)`。
- 空帧、跟丢、轮廓突变或资源不足时，读 `print(fs.readText('/__internal__/skills/segmentation/troubleshooting.md').content)`。

## 选最短路径

| 目标 | 做法 |
| --- | --- |
| 视频中全部人物 | `ai.segmentPortrait(path, { start, stop })`，保留 0–255 透明度，不做二值化 |
| 单张图或单帧的指定主体 | `ai.selectSubject(image, { box, points })`，给框或前景点即可，可加排除点 |
| 视频中的指定人物或物体 | 选一张可靠的锚帧蒙版，调用 `ai.segmentSubject` 传播 |
| 只要位置或运动轨迹 | `ai.trackSubject` 输出框和分数。仅在需要定位或核对漂移时辅助分割 |

## 指定主体

1. 从 `clip.get(id)` 取素材路径和源区间。使用 30 fps 源帧号和左闭右开区间，裁剪片段按 `[sourceStart, sourceStop)` 处理。先抽查首尾、动作和切镜附近。不同镜头分别选锚帧，检测切点无需切分时间线。
2. 选主体清晰且与邻人分开的帧。坐标对应旋正后的原素材，放大裁剪预览时把坐标换回原图。框为 `[x,y,width,height]`。优先复用已有同帧非空二值蒙版。新选区先核对主体，`box` 为 null 时检查 mask。
3. 先在难点附近试一小段，例如 16–32 帧，按实际移动和耗时调整。默认 fast，小目标、边界不清可局部试 precise。用已验证的区间继续向两侧扩展，稳定镜头加长区间。避免逐帧重新点选、全片重复跟踪与分割。
4. 每段记录帧范围、空帧、面积异常与抽查结果。保留通过检查的结果，只重算问题区间。优先 `print` 简短统计，`show` 只看锚帧、疑点和少量边界帧，避免重复发图。

下面只预览一段。通过 options 提供 path、start、stop、frame 和 box。锚帧必须在区间内。点和框只传给单帧选择，传播仅接收同帧、原尺寸、非空的 0/255 Gray8 蒙版作为选区。

```js
const { path, start, stop, frame, box } = options
const image = media.readVisual(path, frame)
let seed
try {
  seed = ai.selectSubject(image, { box }).mask
} finally {
  cv.release(image)
}
try {
  const masks = ai.segmentSubject(path, { frame, mask: seed, start, stop })
  for (const { frame: i, mask } of masks) {
    try {
      if (i === start || i === frame || i === stop - 1) show('源帧 ' + i, mask)
    } finally {
      cv.release(mask)
    }
  }
} finally {
  cv.release(seed)
}
```

## 交付

只预览无需创建资产。需要保存蒙版时用 `fs.createVideo` 创建 30 fps、`pixelFormat: 'gray8'` 的 WebM，按源帧升序写入，输出帧号为源帧号减去导出起点。流和写入器都在同一次 run_js 内消费完，成功 close，放弃时 abort。普通视频黑底预览不具备透明通道。只有任务涉及效果包时才查渲染指南。

按交付目标回读，蒙版用 `media.readVisual(path, i, { pixelFormat: 'gray8' })`。检查帧数、尺寸、首尾、分段接缝及遮挡前后。说明未解决的缺帧、粘连和遮挡，区分已保存的资产和已应用的时间线效果。
