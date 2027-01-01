// 在主仓库更新契约时运行。编辑器独立构建只依赖生成物。
import ts from 'typescript'
import { createHash } from 'node:crypto'
import { generateEffectSdk } from './generate-effect-sdk.mjs'
import { createServer } from 'vite'
import { readFile, writeFile } from 'node:fs/promises'
import { format, resolveConfig } from 'prettier'

const source = await readFile('../docs/agent-js-sdk.d.ts', 'utf8')
const ast = ts.createSourceFile('sdk.d.ts', source, ts.ScriptTarget.Latest, true)
const aliases = new Map()
const entries = new Map()
const params = new Map()
function add(name, node) {
  const signature = source.slice(node.name.end, node.end).trim()
  const item = entries.get(name) ?? { min: Infinity, max: 0, signatures: [], types: new Set() }
  item.min = Math.min(
    item.min,
    node.parameters.filter((p) => !p.questionToken && !p.dotDotDotToken).length,
  )
  item.max = node.parameters.some((p) => p.dotDotDotToken)
    ? null
    : Math.max(item.max, node.parameters.length)
  item.signatures.push(signature)
  const args = params.get(name) ?? []
  node.parameters.forEach((p, i) => {
    const names = (args[i] ??= new Set())
    names.add((p.dotDotDotToken ? '...' : '') + p.name.getText())
  })
  params.set(name, args)
  entries.set(name, item)
}
for (const node of ast.statements) {
  if (ts.isTypeAliasDeclaration(node)) aliases.set(node.name.text, node)
  if (ts.isFunctionDeclaration(node)) add(node.name.text, node)
  if (ts.isInterfaceDeclaration(node) && node.name.text.endsWith('Module')) {
    const module = node.name.text.replace(/Module$/, '').toLowerCase()
    for (const method of node.members)
      if (ts.isMethodSignature(method)) add(module + '.' + method.name.text, method)
  }
}
const writer = ast.statements.find(
  (node) => ts.isInterfaceDeclaration(node) && node.name.text === 'VideoWriter',
)
aliases.set('VideoWriter', writer)
function collect(text, names) {
  for (const name of text.matchAll(/\b\w+\b/g)) {
    const node = aliases.get(name[0])
    if (!node || names.has(name[0])) continue
    names.add(name[0])
    collect((node.type ?? node).getText(), names)
  }
}
const shortForms = Object.fromEntries(
  [...params].map(([name, args]) => [
    name,
    args
      .map(
        (names, i) =>
          [...names].join('|') +
          (i >= entries.get(name).min && entries.get(name).max !== null ? '?' : ''),
      )
      .join(', '),
  ]),
)
const types = new Set()
const methods = []
for (const [name, item] of entries) {
  for (const s of item.signatures) {
    methods.push(JSON.stringify(name) + s)
    collect(s, item.types)
  }
  item.types = [...item.types]
  for (const type of item.types) types.add(type)
}
const definitions = Object.fromEntries([...types].map((key) => [key, aliases.get(key).getText()]))
collect('RunJsArgs RunOutput RunFailure', types)
const file = 'src/core/agent/ptc/shared/sdk.generated.ts'
const manifestPath = 'src/core/agent/ptc/shared/computeManifest.ts'
const version = createHash('sha256')
  .update(source)
  .update(await readFile(manifestPath))
  .digest('hex')
  .slice(0, 16)
// 错误码的运行时白名单和 TS 类型来自同一份 SDK 声明。
function stringLiterals(node) {
  if (ts.isUnionTypeNode(node)) return node.types.flatMap(stringLiterals)
  if (ts.isTypeReferenceNode(node)) return stringLiterals(aliases.get(node.typeName.getText()).type)
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) return [node.literal.text]
  throw Error('错误码必须是字符串字面量联合类型')
}
const content = [
  '// 由 npm run generate:ptc-sdk 从 docs/agent-js-sdk.d.ts 生成。',
  'export const sdkVersion = ' + JSON.stringify(version),
  ...['arrayTag', 'matTag', 'timelineSourceTag', 'frameTag'].map(
    (key) => 'export declare const ' + key + ': unique symbol',
  ),
  ...[...aliases].filter(([key]) => types.has(key)).map(([, node]) => 'export ' + node.getText()),
  'export interface Sdk {\n' + methods.join('\n') + '\n}',
  'export const runErrorCodes: readonly string[] = ' +
    JSON.stringify(stringLiterals(aliases.get('RunErrorCode').type)),
  'export const shortForms = ' + JSON.stringify(shortForms),
  'export const signatures = ' + JSON.stringify(Object.fromEntries(entries)),
  'export const definitions: Record<string,string> = ' + JSON.stringify(definitions),
].join('\n')
const formatted = await format(content, { ...(await resolveConfig(file)), filepath: file })
await generate(file, formatted)
await generateEffectSdk(generate)

async function generate(path, content) {
  if (process.argv.includes('--check')) {
    if ((await readFile(path, 'utf8')) !== content)
      throw Error(path + ' 已过期，请重新执行 npm run generate:ptc-sdk')
  } else await writeFile(path, content)
}

// Use the same metadata as the Worker, without running the editor or loading OpenCV.
const server = await createServer({
  configFile: false,
  envFile: false,
  publicDir: false,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  logLevel: 'error',
})
try {
  const { localMethods, localForms, cvConstants } = await server.ssrLoadModule('/' + manifestPath)
  const { localTypes, referencedTypes } = await server.ssrLoadModule(
    '/src/core/agent/ptc/sdk/computeHelp.ts',
  )
  // 在生成期反查类型的可见来源。本地计算类型有额外注释，优先使用。
  const typeUsers = Object.create(null)
  for (const key of Object.keys(localMethods))
    for (const type of referencedTypes(localForms(key).join(' ')))
      (typeUsers[type] ??= []).push(key)
  for (const [key, entry] of entries)
    for (const type of entry.types) (typeUsers[type] ??= []).push(key)
  const usersPath = 'src/core/agent/ptc/sdk/typeUsers.generated.ts'
  await generate(
    usersPath,
    await format(
      '// 由 npm run generate:ptc-sdk 生成。\nexport const typeUsers: Record<string,string[]> = ' +
        JSON.stringify(typeUsers),
      { ...(await resolveConfig(usersPath)), filepath: usersPath },
    ),
  )
  const { sdkHelp } = await server.ssrLoadModule('/src/core/agent/ptc/sdk/help.ts')
  for (const name of Object.keys(localMethods))
    if (entries.has(name)) throw Error('重复的 SDK 方法 ' + name)
  const { capabilitySnapshot } = await server.ssrLoadModule(
    '/src/core/agent/ptc/shared/capabilitySnapshot.ts',
  )
  const { page } = sdkHelp(
    capabilitySnapshot(() => true, {
      image: ['media.png', 'media.jpg', 'media.webp'],
      video: ['media.webm'],
    }),
  )
  const members = [
    ...entries.keys(),
    ...Object.keys(localMethods),
    ...Object.keys(cvConstants).map((k) => 'cv.' + k),
    'options',
    'media.TIMELINE',
    'VideoWriter.write',
    'VideoWriter.close',
    'VideoWriter.abort',
  ]
  const typeNames = Object.keys(typeUsers).sort()
  const declared = Object.keys(localMethods)
  function moduleType(module) {
    const body = []
    for (const key of declared) {
      if (key.slice(0, key.lastIndexOf('.')) !== module) continue
      body.push(
        '/** ' + localMethods[key].note + ' */',
        ...localForms(key).map((form) => key.split('.').at(-1) + form),
      )
    }
    if (module === 'np')
      for (const sub of ['linalg', 'random']) body.push(sub + ': ' + moduleType('np.' + sub))
    if (module === 'cv')
      for (const [key, value] of Object.entries(cvConstants)) body.push(key + ': ' + value)
    return 'Readonly<{\n' + body.join('\n') + '\n}>'
  }
  const declarations = [
    '// 由 npm run generate:ptc-sdk 生成，与 agent-js-sdk.d.ts 一同使用。',
    ...Object.entries(localTypes)
      .filter(([name]) => !aliases.has(name))
      .map(([, decl]) => decl),
    ...['cv', 'np', 'debug'].map((key) => 'declare const ' + key + ': ' + moduleType(key)),
  ]
  const localFile = '../docs/agent-js-local.d.ts'
  await generate(
    localFile,
    await format(declarations.join('\n'), { ...(await resolveConfig(file)), filepath: localFile }),
  )
  const config = {
    target: ts.ScriptTarget.ES2022,
    types: [],
    lib: ['lib.es2022.d.ts'],
    strict: true,
    noEmit: true,
  }
  // Type-check the published examples against the generated declarations, without emitting files.
  const examples = [
    'declare const rgba: Frame, gray: Gray8, next: Gray8, binary: Gray8;',
    ...declared.map((key) => '/* ' + key + ' */ { ' + localMethods[key].example + ' }'),
  ].join('\n')
  const host = ts.createCompilerHost(config)
  const getSourceFile = host.getSourceFile
  const testFile = 'ptc-examples.ts'
  host.getSourceFile = (path, ...args) =>
    path === testFile
      ? ts.createSourceFile(path, examples, config.target)
      : getSourceFile(path, ...args)
  const program = ts.createProgram(
    ['../docs/agent-js-sdk.d.ts', testFile],
    { ...config, noImplicitAny: false },
    host,
  )
  const errors = ts.getPreEmitDiagnostics(program)
  if (errors.length)
    throw Error(
      ts.formatDiagnostics(errors, {
        getCanonicalFileName: (x) => x,
        getCurrentDirectory: process.cwd,
        getNewLine: () => '\n',
      }),
    )

  const section = (name, text) => '### ' + name + '\n\n```text\n' + text + '\n```'
  const groups = Map.groupBy(members, (n) =>
    n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : '全局',
  )
  const manual = [
    '# PTC 全量接口参考',
    '由 `npm run generate:ptc-sdk` 根据运行时帮助生成。共 ' +
      members.length +
      ' 个成员。实际可用范围由本轮权限和编码器决定。用 `outputText(help())` 查看根目录，按名称查询签名和示例。示例所用素材、快照和图像需事先准备。详见[调用约定](agent-js-sdk.md#全局对象)。',
    [...groups.keys(), '类型目录']
      .map((n) => '[' + n + '](#' + n.toLowerCase().replaceAll('.', '') + ')')
      .join(' · '),
  ]
  for (const [group, names] of groups) {
    manual.push('## ' + group)
    const key = group === '全局' ? 'global' : group
    if (page(key) && group !== 'VideoWriter') manual.push('```text\n' + page(key) + '\n```')
    for (const key of names) manual.push(section(key, page(key)))
  }
  manual.push('## 类型目录', ...typeNames.map((n) => section(n, page(n))))
  await generate('../docs/agent-js-reference.md', manual.join('\n\n') + '\n')
} finally {
  await server.close()
}
