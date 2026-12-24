import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Pinned upstream files are fetched only at asset preparation time.
export const models = [
  {
    id: 'mp-face-detector',
    path: 'face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
    size: 229746,
    sha256: 'b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f',
  },
  {
    id: 'mp-face-landmarker',
    path: 'face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    size: 3758596,
    sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  },
  {
    id: 'mp-pose-lite',
    path: 'pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
    size: 5777746,
    sha256: '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
  },
  {
    id: 'mp-hand-landmarker',
    path: 'hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
    size: 7819105,
    sha256: 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1',
  },
  {
    id: 'mp-holistic',
    path: 'holistic_landmarker/holistic_landmarker/float16/1/holistic_landmarker.task',
    size: 13683609,
    sha256: 'e2dab61191e2dcd0a15f943d8e3ed1dce13c82dfa597b9dd39f562975a50c3f8',
  },
  {
    id: 'mp-object-lite0',
    path: 'object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite',
    size: 7254339,
    sha256: '4b59100025bea1235a84c1038879a6cccc9f6c49f5e41144e91e74d99e780993',
  },
]
export const runtime = [
  {
    id: 'mpJs',
    name: 'vision_wasm_module_internal.js',
    sha256: '359a23ccd39f2f4184bc5938d5788c859eff7f0760c36dc29b5facc3522210c8',
  },
  {
    id: 'mpWasm',
    name: 'vision_wasm_module_internal.wasm',
    sha256: '9551169cf8ba633aef26ce709ec4fc9084540b119706440f66ce8f967418cf1a',
  },
]
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const runtimeDir = 'node_modules/@mediapipe/tasks-vision'
export const sourceDir = 'model-sources/mediapipe'

export async function prepareMediaPipe() {
  for (const { name, sha256 } of runtime) {
    if (digest(await readFile(path.join(runtimeDir, 'wasm', name))) !== sha256)
      throw new Error('MediaPipe 运行库版本不匹配，请检查 npm 依赖和摘要')
  }
  await mkdir(sourceDir, { recursive: true })
  for (const model of models) {
    const file = path.join(sourceDir, path.basename(model.path))
    const bytes = await readFile(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (bytes && digest(bytes) === model.sha256) continue
    const response = await fetch('https://storage.googleapis.com/mediapipe-models/' + model.path, {
      signal: AbortSignal.timeout(120000),
    })
    if (!response.ok) throw new Error(model.id + ' 下载失败 ' + response.status)
    const data = new Uint8Array(await response.arrayBuffer())
    if (data.length !== model.size || digest(data) !== model.sha256)
      throw new Error(model.id + ' 模型校验失败')
    await writeFile(file, data)
    console.log('Downloaded', model.id)
  }
}
