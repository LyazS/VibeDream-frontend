import { smoothTrack, type Samples } from './smoothing'

self.onmessage = ({ data }: MessageEvent<Samples>) => {
  const result = smoothTrack(data)
  self.postMessage(result, { transfer: [result.buffer] })
}
