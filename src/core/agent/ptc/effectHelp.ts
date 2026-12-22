import { effectPages, effectRelated } from './effectHelp.generated'

const label = '[效果包 JavaScript · Effect Runtime]'

// 只在 Worker 中组装本次查询。帮助页不注册为 PTC 方法，也不随每次请求跨线程传输。
export function effectHelp(name: string) {
  if (name !== 'effect-js' && !name.startsWith('effect-js/')) return undefined
  const key = name === 'effect-js' ? 'overview' : name.slice('effect-js/'.length)
  if (!Object.hasOwn(effectPages, key)) return undefined
  const related = effectRelated[key] ?? []
  return [label, effectPages[key], ...related.map((type) => effectPages[type])].join('\n')
}
