import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  define: {
    'import.meta.env.VITE_API_CAPABILITIES': JSON.stringify('media.indexing'),
  },
  test: {
    environment: 'node',
    globals: true,
    include: [
      'test/asset-module.test.ts',
      'test/text-asset.test.ts',
      'test/media-persistence.test.ts',
      'test/media-analysis.test.ts',
      'test/preview-playback.test.ts',
      'test/source-texture-uploader.test.ts',
      'test/timeline-items-buffer-manager.test.ts',
      'test/timeline-clip-runtime.test.ts',
      'test/timeline-frame-capture.test.ts',
      'test/video-thumbnail-runtime.test.ts',
    ],
  },
})
