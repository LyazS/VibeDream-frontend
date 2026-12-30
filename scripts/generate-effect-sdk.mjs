// 仅生成文档。效果接口不进入 run_js 的可调用签名表。
import { readFile } from 'node:fs/promises'
import { format, resolveConfig } from 'prettier'
import ts from 'typescript'

const declaration = '../docs/custom-effect-js-sdk.d.ts'
const guide = await readFile('../docs/custom-effect-js-sdk.md', 'utf8')
const source = await readFile(declaration, 'utf8')
const ast = ts.createSourceFile(declaration, source, ts.ScriptTarget.Latest, true)
const types = new Map()
const members = new Map()
const related = new Map()
// 预先提取签名引用的描述符，避免 Worker 在每次查询时解析签名或把返回句柄的全部方法内联。
const aliases = new Map(
  ast.statements.filter(ts.isTypeAliasDeclaration).map((node) => [node.name.text, node.type]),
)
function collectTypes(key, node) {
  const names = new Set()
  function visit(child) {
    if (ts.isTypeReferenceNode(child)) {
      const name = child.typeName.getText()
      if (aliases.has(name) && name !== key && !names.has(name)) {
        names.add(name)
        visit(aliases.get(name))
      }
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  if (names.size) related.set(key, [...names])
}
const examples = []
const topics = new Map()
const sections = guide.split(/^## /m).slice(1)
for (const section of sections) {
  const [, key, title, body] = section.match(/^`([\w-]+)` (.+)\n([\s\S]+)$/)
  if (topics.has(key)) throw Error('重复的帮助主题 ' + key)
  topics.set(key, title + '\n\n' + body.trim())
}

function note(node) {
  return node.jsDoc?.[0]?.comment ?? ''
}
for (const node of ast.statements) {
  if (ts.isTypeAliasDeclaration(node)) {
    collectTypes(node.name.text, node.type)
    types.set(node.name.text, [note(node), node.getText()].filter(Boolean).join('\n'))
    continue
  }
  if (!ts.isInterfaceDeclaration(node)) continue
  const group = node.name.text
  const prefix = { RenderGraph: 'rg', Context: 'ctx' }[group] ?? group
  const signatures = []
  for (const item of node.members) {
    const key = prefix + '.' + item.name.text
    const form = key + source.slice(item.name.end, item.end)
    collectTypes(key, item)
    signatures.push(item.getText() + (ts.isPropertySignature(item) ? ' // ' + note(item) : ''))
    const page = [form, note(item)]
    if (ts.isMethodSignature(item)) {
      const example = ts.getJSDocTags(item).find((tag) => tag.tagName.text === 'example')?.comment
      if (!example?.includes('.' + item.name.text + '(') || !note(item))
        throw Error(key + ' 缺说明或示例')
      examples.push('{ ' + example + ' }')
      page.push('示例 ' + example)
    }
    members.set(key, page.join('\n'))
  }
  const header = node.getText().split('{')[0]
  types.set(group, [note(node), header + '{', ...signatures.map((s) => '  ' + s), '}'].join('\n'))
}

// 单独校验效果 API 示例，避免把 PTC、DOM 和 Node 的全局变量引入声明。
const config = {
  target: ts.ScriptTarget.ES2022,
  types: [],
  lib: ['lib.es2022.d.ts'],
  strict: true,
  noEmit: true,
}
const host = ts.createCompilerHost(config)
const getSourceFile = host.getSourceFile
const file = 'effect-examples.ts'
const prelude = `
declare const ctx: Context, pass: Pass, input: Texture, mesh: Mesh, program: string
declare const vertices: VertexBuffer, buffer: BufferHandle, draw: DrawCell, font: string
declare const glyphs: GlyphCell, title: TextCell, icon: VectorDocument, path: VectorDocument, layer: VectorCell
`
host.getSourceFile = (path, ...args) =>
  path === file
    ? ts.createSourceFile(path, prelude + examples.join('\n'), config.target)
    : getSourceFile(path, ...args)
const errors = ts.getPreEmitDiagnostics(ts.createProgram([declaration, file], config, host))
if (errors.length) throw Error(ts.formatDiagnostics(errors, host))

const pages = new Map([...topics, ...types, ...members])
related.set('GlyphCell', ['GlyphRun'])

for (const prefix of ['rg', 'ctx']) {
  const lines = [...members]
    .filter(([key]) => key.startsWith(prefix + '.'))
    .map(([, page]) => 'effect-js/' + page.split('\n')[0])
  pages.set(prefix, lines.join('\n'))
}
const typeGroups = [
  ['runtime', '清单与执行环境', 'EffectConfig Parameter Setup Render Context Slot RenderGraph'],
  ['values', '向量、矩阵与颜色', 'Vec2 Vec3 Vec4 Color Matrix'],
  [
    'resources',
    '纹理、网格与资源',
    'FilterMode WrapMode TextureOptions TargetOptions Resource Texture Lut Mesh Sampler BufferType BufferOptions VertexBuffer IndexBuffer VertexLayout MeshOptions ProgramOptions FontOptions GlyphOptions SvgOptions PathOptions',
  ],
  [
    'drawing',
    '绘制参数与状态',
    'DepthState RasterState BlendFactor BlendEquation TextBlend Blend Uniform DrawUpdate DrawOptions TextStyle TextOptions GlyphTransform VectorOptions',
  ],
  [
    'handles',
    '绘制与资源句柄',
    'BufferHandle Pass DrawCell TextCell GlyphRun GlyphCell VectorDocument VectorCell',
  ],
]
const typeIndex = []
for (const [key, title, names] of typeGroups) {
  const path = 'types/' + key
  typeIndex.push('effect-js/' + path + ' · ' + title)
  pages.set(
    path,
    names
      .split(' ')
      .map((name) => 'effect-js/' + name)
      .join('、'),
  )
}
pages.set('types', typeIndex.join('\n'))
pages.set(
  '',
  [
    ...[...topics].map(([name, value]) => 'effect-js/' + name + ' · ' + value.split('\n')[0]),
    'effect-js/rg · 渲染图与资源方法',
    'effect-js/ctx · 当前帧字段',
    'effect-js/types · 类型与句柄',
  ].join('\n'),
)

const output = 'src/core/agent/ptc/sdk/effectHelp.generated.ts'
const content =
  '// 由 npm run generate:ptc-sdk 从 docs/custom-effect-js-sdk.md 和 .d.ts 生成。\n' +
  'export const effectPages: Record<string,string> = ' +
  JSON.stringify(Object.fromEntries(pages)) +
  '\nexport const effectRelated: Record<string, string[]> = ' +
  JSON.stringify(Object.fromEntries(related))
const manual = [
  '# 效果包 JavaScript API 参考',
  '[效果包 JavaScript · Effect Runtime]',
  '由 `npm run generate:ptc-sdk` 从[编程指南](custom-effect-js-sdk.md)和[独立声明](custom-effect-js-sdk.d.ts)生成。共 ' +
    members.size +
    ' 个方法与帧字段。在 run_js 中用 `outputText(help("effect-js"))` 查目录，用 `outputText(help("effect-js/rg.renderTarget"))` 查单项。示例片段写在效果模块中，假设所用句柄已经创建。',
  '## ' + topics.get('overview'),
  '## 成员',
]
for (const [name, page] of members) manual.push('### ' + name, '```text\n' + page + '\n```')
manual.push('## 类型与句柄')
for (const [name, page] of types) manual.push('### ' + name, '```text\n' + page + '\n```')

export async function generateEffectSdk(generate) {
  await generate(
    output,
    await format(content, { ...(await resolveConfig(output)), filepath: output }),
  )
  await generate('../docs/custom-effect-js-reference.md', manual.join('\n\n') + '\n')
}
