import {
  fileMethods,
  clipMethods,
  trackMethods,
  timelineMethods,
  mediaMethods,
  effectMethods,
  analysisMethods,
} from '../modules/routes'
import { projectMethods } from '../modules/project'
import { timeMethods } from '../modules/time'
import type { HostMethod } from '../shared/protocol'
import type { Route } from './handler'

const groups = [
  analysisMethods,
  clipMethods,
  effectMethods,
  fileMethods,
  mediaMethods,
  projectMethods,
  timeMethods,
  timelineMethods,
  trackMethods,
] as const
type MethodOf<T> = T extends unknown ? keyof T : never
type Registered = MethodOf<(typeof groups)[number]>
const table = new Map<HostMethod, Route>()
for (const routes of groups) {
  for (const [name, route] of Object.entries(routes)) {
    const method = name as Registered
    if (table.has(method)) throw Error('重复的宿主方法 ' + method)
    table.set(method, route)
  }
}
export function routeFor(method: HostMethod) {
  const registered: Registered = method
  return table.get(registered)
}
