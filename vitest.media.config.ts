import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  define: {
    'import.meta.env.VITE_API_CAPABILITIES': JSON.stringify('media,other'),
  },
  test: {
    environment: 'node',
    globals: true,
    include: [
      'test/asset-module.test.ts',
      'test/text-asset.test.ts',
      'test/media-persistence.test.ts',
      'test/project-content-load.test.ts',
      'test/music-analysis.test.ts',
      'test/manual-editing.test.ts',
      'test/preview-playback.test.ts',
      'test/source-texture-uploader.test.ts',
      'test/timeline-items-buffer-manager.test.ts',
      'test/timeline-clip-runtime.test.ts',
      'test/subject-tracking.test.ts',
      'test/subject-segmentation.test.ts',
      'test/clip-overlay.test.ts',
      'test/timeline-frame-capture.test.ts',
      'test/timeline-divisions.test.ts',
      'test/video-thumbnail-runtime.test.ts',
      'test/library-name.test.ts',
      'test/timeline-layer-order.test.ts',
      'test/media-import-names.test.ts',
    ],
  },
})
