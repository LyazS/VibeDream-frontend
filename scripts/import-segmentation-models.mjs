import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const root = resolve(process.argv[2] ?? '../../lightcut-test')
const dest = 'model-sources/segmentation'
async function copy(path, id, expected) {
  const bytes = await readFile(resolve(root, path))
  if (createHash('sha256').update(bytes).digest('hex') !== expected)
    throw Error('模型校验失败 ' + path)
  await writeFile(dest + '/' + id + '.onnx', bytes)
}
for (const [model, hash] of Object.entries({
  mobilenetv3: '88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828',
  resnet50: '25db300fcb6ee27f941a1b52c97856e8d1f13c7f35817f81a612f89af0e8a85c',
}))
  await copy('人像分割/public/models/rvm_' + model + '_fp32.onnx', 'mask-rvm-' + model, hash)
for (const model of ['edgetam', 'sam2.1-bplus']) {
  for (const size of [512, 1024]) {
    const dir = '通用分割/public/models/' + model + (size === 512 ? '/512' : '')
    const id = 'mask-' + model + '-' + size
    const manifest = JSON.parse(await readFile(dest + '/' + id + '.json', 'utf8'))
    for (const graph of ['encoder', 'decoder', 'memory', 'attention']) {
      const file = graph + '.onnx'
      await copy(dir + '/' + file, id + '-' + graph, manifest.files[file].sha256)
    }
  }
}
