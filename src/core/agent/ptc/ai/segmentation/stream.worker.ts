import { reportProgress, serveStream } from '../runtime/serve'
import { streamMasks } from './masks'
import type { StreamInput } from './streamProtocol'

serveStream(
  ({ backend, ...job }: StreamInput) =>
    streamMasks(job, backend, new AbortController().signal, reportProgress),
  { transfer: (alpha) => [alpha.buffer] },
)
