import { modelDirectory } from './helpDirectory'
import type { ModelTool } from '../../transport/AgentClient'
import { sdkGlobalNames, type Authorize } from '../shared/protocol'

function describeRunJs(allow: Authorize) {
  return `在独立的一次性 QuickJS 环境中执行同步 JavaScript。raw 和 file 都按同步函数体执行，顶层 await 会触发语法错误。SDK 直接返回结果，例如 const f = media.readVisual(path, 0)。失败用 try/catch。
${modelDirectory(allow)}
SDK 保留名称为 ${[...sdkGlobalNames].join('、')}。任何作用域的变量、参数、函数或类都不能使用这些名称，否则整段脚本不会执行。按需用解构别名，例如 const {clip: item} = row。
outputText(...values) 用空格分隔参数，末尾换行，对象和数组用紧凑 JSON，数组句柄只显示元数据。outputImage("原始画面",frame) 每次展示一张图，首参必须是非空图注。视频用 media.readVisual(path, 源帧号)，图片用 media.readVisual(path)。OpenCV 和数值运算查 help("cv")、help("np")。顶层 return 不发送内容。不要返回 Promise 或创建后台任务。
fs.write(path,value) 写入资产库，不自动展示。父目录须存在，文本和 JSON 新建或整篇覆盖，不检查版本，工程撤销无法找回。局部修改前先读全文。fs.write 还可新建图片或 NPY。删除前核对目标，媒体和非空目录删除不可撤销。
用 outputText(help()) 查看根目录，每次只展开一层。将目录中的名称传给 help，例如 outputText(help("global"))。可直接用 outputText(help("cv.connectedComponents")) 查签名、限制、返回结构和示例。直接使用全局模块，无需 import 或 require。
数组和帧号从 0 开始。每次从头执行，快照和句柄仅本次有效。跨次用 JSON 参数传递必要数据，编辑前重读工程。globalThis 不可用，全局对象已冻结。options 仅在本次脚本中有效。用 help("debug") 查本地调试。`
}

export const runJsParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['description', 'script'],
  properties: {
    description: {
      type: 'string',
      minLength: 1,
      description: '用用户的语言简短说明本次操作，作为标题。',
    },
    script: {
      type: 'string',
      minLength: 1,
      description:
        'raw 传同步函数体，file 传工程内独立 .js 文件的绝对路径。两种模式都直接调用 SDK，不要使用 await。',
    },
    mode: { type: 'string', enum: ['raw', 'file'], default: 'raw' },
    options: { type: 'object', description: '传给本次脚本的 JSON 对象。' },
    timeoutMs: { type: 'integer', minimum: 1, maximum: 600000, default: 120000 },
  },
}

export function createRunJsDefinition(allow: Authorize): ModelTool {
  return {
    name: 'run_js',
    description: describeRunJs(allow),
    parameters: runJsParameters,
  }
}
