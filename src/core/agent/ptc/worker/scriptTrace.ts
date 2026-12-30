import { getLineInfo, parse, type AnyNode, type Identifier, type Pattern } from 'acorn'
import { sdkGlobalNames } from '../shared/protocol'
import type { RunFailure, ScriptFrame } from '../shared/sdk.generated'

// Each strict body gets a private VM filename. Never interpolate a user path into executable code.
const prefix = '__ptcRun(function(options){\n"use strict";\n'
const suffix = '\n})'
const lineOffset = 2
const maxSource = 2 * 1024 ** 2
type Source = { file: string; text: string; starts: number[]; functions: Span[] }
type Span = { start: number; end: number; name: string }

function snippet(line: string, column: number) {
  const start = Math.max(0, column - 100)
  return line.slice(start, start + 200).trim()
}

function conflictMessage(name: string) {
  return `“${name}”是 PTC SDK 保留的全局名称，请换用其他名称。本次脚本未执行。`
}

function inspectBody(text: string, body: AnyNode) {
  let conflict: Identifier | undefined
  // 只检查声明引入的名字。解构中的属性名、默认值表达式和普通读取均可引用 SDK。
  function bind(pattern?: Pattern | null) {
    if (!pattern || (conflict && pattern.start >= conflict.start)) return
    switch (pattern.type) {
      case 'Identifier':
        if (sdkGlobalNames.has(pattern.name)) conflict = pattern
        break
      case 'ObjectPattern':
        for (const p of pattern.properties) bind(p.type === 'Property' ? p.value : p.argument)
        break
      case 'ArrayPattern':
        for (const item of pattern.elements) bind(item)
        break
      case 'AssignmentPattern':
        bind(pattern.left)
        break
      case 'RestElement':
        bind(pattern.argument)
    }
  }

  const functions: Span[] = []
  // QuickJS 将赋给属性的箭头函数标作 <anonymous>，保留赋值位置的名字供回溯。
  function indexFunction(key: AnyNode, fn?: AnyNode | null) {
    if (text.length > maxSource) return
    if (fn?.type === 'ArrowFunctionExpression' || fn?.type === 'FunctionExpression') {
      const name = text.slice(key.start - prefix.length, key.end - prefix.length)
      if (/^[\w$.]{1,96}$/.test(name))
        functions.push({ start: fn.start - prefix.length, end: fn.end - prefix.length, name })
    }
  }

  const nodes = [body]
  while (nodes.length) {
    const node = nodes.pop()!
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        bind(node.id)
        for (const param of node.params) bind(param)
        break
      case 'ClassDeclaration':
      case 'ClassExpression':
        bind(node.id)
        break
      case 'CatchClause':
        bind(node.param)
        break
      case 'VariableDeclarator':
        bind(node.id)
        indexFunction(node.id, node.init)
        break
      case 'AssignmentExpression':
        indexFunction(node.left, node.right)
        break
      case 'Property':
        indexFunction(node.key, node.value)
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const part of child) if (part?.type) nodes.push(part)
      } else if (child?.type) nodes.push(child)
    }
  }
  return { conflict, functions }
}

export function createScriptTrace() {
  let run = 0,
    retained = 0
  const sources = new Map<number, Source>()
  function frame(id: number, line: number, column: number, rawName: string): ScriptFrame {
    const source = sources.get(id)
    const functionName = rawName || '<anonymous>'
    const result: ScriptFrame = {
      run: id,
      file: source?.file ?? '<unavailable>',
      line,
      functionName,
    }
    if (column > 0) result.column = column
    if (source) {
      const offset = source.starts[line - 1]
      if (offset !== undefined) {
        const text = source.text.slice(offset, source.starts[line])
        // QuickJS 按 Unicode 码点计列，Acorn 和字符串下标使用 UTF-16。
        if (column > 0 && /[\uD800-\uDBFF]/.test(text.slice(0, column - 1))) {
          let index = 0
          for (let i = 1; i < column && index < text.length; i++)
            index += text.codePointAt(index)! > 0xffff ? 2 : 1
          column = index + 1
          result.column = column
        }
        result.snippet = snippet(text, column)
        if (functionName === '<anonymous>' || functionName === 'anonymous') {
          const index = offset + Math.max(0, column - 1)
          result.functionName = '<script>'
          for (const fn of source.functions)
            if (fn.start <= index && index < fn.end) result.functionName = fn.name
        }
      }
    }
    return result
  }
  function prepare(text: string, file: string, executionCount: number) {
    run = executionCount
    const program = prefix + text + suffix
    // Check the wrapper before evaluating it. The script must remain entirely inside the function.
    try {
      const ast = parse(program, { ecmaVersion: 'latest', sourceType: 'script' })
      const stmt = ast.body[0]
      const call =
        stmt?.type === 'ExpressionStatement' && stmt.expression.type === 'CallExpression'
          ? stmt.expression
          : undefined
      const fn = call?.arguments[0]
      if (
        ast.body.length !== 1 ||
        call?.arguments.length !== 1 ||
        fn?.type !== 'FunctionExpression' ||
        fn.start !== '__ptcRun('.length ||
        fn.end !== program.length - 1
      )
        throw Error('脚本需要是完整的同步函数体')
      // 只检查脚本体，跳过宿主包装函数的 options 形参。超出源码缓存上限也必须检查。
      const { conflict, functions } = inspectBody(text, fn.body)
      if (conflict)
        throw Object.assign(new SyntaxError(conflictMessage(conflict.name)), {
          loc: getLineInfo(program, conflict.start),
        })
      if (text.length <= maxSource) {
        const starts = [0]
        for (const m of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g))
          starts.push(m.index + m[0].length)
        sources.set(run, { text, file, starts, functions })
        retained += text.length
        while (sources.size > 128 || retained > maxSource) {
          const oldest = sources.keys().next().value!
          retained -= sources.get(oldest)!.text.length
          sources.delete(oldest)
        }
      }
      return { program, filename: 'ptc-' + run + '.js' }
    } catch (e) {
      const loc = (e as { loc?: { line: number; column: number } }).loc
      const lines = text.split(/\r\n|[\n\r\u2028\u2029]/)
      const sourceLine = loc ? loc.line - lineOffset : 1
      const line = Math.min(lines.length, Math.max(1, sourceLine))
      const lineText = lines[line - 1]!
      // 缺少右括号等错误可能指向包装函数的结尾。
      const column = sourceLine > lines.length ? lineText.length + 1 : (loc?.column ?? 0) + 1
      const message = e instanceof Error ? e.message.replace(/ \(\d+:\d+\)$/, '') : '语法错误'
      // 顶层 const options 等与包装形参冲突，Acorn 会在产生 AST 前就报重名。
      const duplicate = /^Identifier '([^']+)' has already been declared$/.exec(message)?.[1]
      const failure: RunFailure = {
        code: 'js_syntax',
        message: duplicate && sdkGlobalNames.has(duplicate) ? conflictMessage(duplicate) : message,
        line,
        frames: [
          {
            run,
            file,
            line,
            column,
            functionName: '<script>',
            snippet: snippet(lineText, column),
          },
        ],
      }
      return { failure }
    }
  }
  function attach(failure: RunFailure, stack = '') {
    const frames: ScriptFrame[] = []
    for (const match of stack.matchAll(
      /^\s*at (?:(.*?) \()?ptc-(\d+)\.js:(\d+)(?::(\d+))?\)?\s*$/gm,
    )) {
      const [, name, id, ln, col] = match
      if (name === '<eval>' || Number(ln) <= lineOffset || Number(id) > run) continue
      frames.push(frame(Number(id), Number(ln) - lineOffset, Number(col), name ?? '<script>'))
      if (frames.length === 8) break
    }
    if (frames.length) {
      failure.frames = frames
      failure.line = frames[0]!.line
    }
    return failure
  }
  return { prepare, attach }
}
