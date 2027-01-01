import { serveTask } from '../runtime/serve'
import { inferMask } from './model'

serveTask(inferMask, { reusable: true, transfer: (result) => [result.alpha.buffer] })
