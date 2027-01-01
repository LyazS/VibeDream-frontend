import type { UnifiedTimeRange } from '@/core/types/timeRange'
import { reportProgress, serveTask } from '../runtime/serve'
import { detectSceneAdv } from './scene-detector-adv'

serveTask(({ file, timeRange }: { file: File; timeRange: UnifiedTimeRange }) =>
  detectSceneAdv(timeRange, file, {
    peakDetection: { minProminence: 0.03, minHeight: 0.08, minDistance: 15 },
    onProgress(current, total) {
      reportProgress({ current, total })
    },
  }),
)
