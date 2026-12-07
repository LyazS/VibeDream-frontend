import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: [
      'test/type-safety.test.ts',
      'test/media-persistence.test.ts',
      'test/asset-registry.test.ts',
      'test/lut-asset.test.ts',
    ],
  },
})
