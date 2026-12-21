import { parse, type Node, type Program } from 'acorn'
import { normalizeEffectPackagePath } from '../../config'

function diagnostic(path: string, node: Node, message: string): Error {
  const start = node.loc!.start
  return new Error(`${path}:${start.line}:${start.column + 1} ${message}`)
}

/** 检查所有语法分支，包含从未调用的函数。只在函数边界内允许 await。 */
function checkSyntax(path: string, node: Node, inFunction = false): void {
  if (node.type === 'ImportExpression') throw diagnostic(path, node, '不支持动态 import()')
  if (
    !inFunction &&
    (node.type === 'AwaitExpression' ||
      (node.type === 'ForOfStatement' && 'await' in node && node.await))
  ) {
    throw diagnostic(path, node, '不支持顶层 await')
  }
  const nested =
    inFunction ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) if (item?.type) checkSyntax(path, item, nested)
    } else if (child?.type) {
      checkSyntax(path, child, nested)
    }
  }
}

function parseModule(path: string, source: string): Program {
  try {
    return parse(source, { sourceType: 'module', ecmaVersion: 'latest', locations: true })
  } catch (error) {
    const position = (error as { loc?: { line: number; column: number } }).loc
    const at = position ? `:${position.line}:${position.column + 1}` : ''
    throw new Error(`${path}${at} ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** QuickJS 的加载器只看本次入口可达的静态边和已核对的源码，不持有目录访问能力。 */
export function collectModules(
  entry: string,
  files: Readonly<Record<string, string | Uint8Array>>,
  declared: ReadonlySet<string>,
) {
  const modules = new Map<string, string>()
  const imports = new Map<string, Map<string, string>>()
  function visit(path: string, importer?: { path: string; node: Node }): void {
    if (modules.has(path)) return
    const issue = (message: string) =>
      importer ? diagnostic(importer.path, importer.node, message) : new Error(message)
    if (imports.has(path)) throw issue(`循环依赖: ${path}`)
    if (!declared.has(path)) throw issue(`JavaScript 模块未在 config.json files 中声明: ${path}`)
    const source = files[path]
    if (typeof source !== 'string') throw issue(`JavaScript 模块缺失或正文不是文本: ${path}`)
    const edges = new Map<string, string>()
    imports.set(path, edges)
    const ast = parseModule(path, source)
    checkSyntax(path, ast)
    for (const node of ast.body) {
      if (
        node.type !== 'ImportDeclaration' &&
        node.type !== 'ExportAllDeclaration' &&
        node.type !== 'ExportNamedDeclaration'
      )
        continue
      if (!node.source) continue
      const name = String(node.source.value)
      if (!name.startsWith('./') || !name.endsWith('.js') || node.attributes?.length) {
        throw diagnostic(path, node, `仅支持包内 ./ 开头的 .js 静态导入: ${name}`)
      }
      const relative = name.slice(2)
      const target = path.slice(0, path.lastIndexOf('/') + 1) + relative
      try {
        if (normalizeEffectPackagePath(relative) !== relative) throw new Error(`无效路径: ${name}`)
      } catch (error) {
        throw diagnostic(path, node, error instanceof Error ? error.message : String(error))
      }
      edges.set(name, target)
      visit(target, { path, node })
    }
    modules.set(path, source)
  }

  if (!entry.endsWith('.js') || normalizeEffectPackagePath(entry) !== entry) {
    throw new Error(`JavaScript 入口必须是包内 .js 文件: ${entry}`)
  }
  visit(entry)
  return {
    load(path: string): string {
      const source = modules.get(path)
      if (source === undefined) throw new Error(`未声明的模块: ${path}`)
      return source
    },
    resolve(base: string, name: string): string {
      const path = imports.get(base)?.get(name)
      if (!path) throw new Error(`未声明的导入: ${base} → ${name}`)
      return path
    },
  }
}
