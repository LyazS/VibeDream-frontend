import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: [
      'test/custom-effect-config.test.ts',
      'test/custom-effect-subject-tracks.test.ts',
      'test/custom-effect-graph.test.ts',
      'test/custom-effect-project-format.test.ts',
      'test/custom-effect-history.test.ts',
      'test/custom-effect-lua.test.ts',
      'test/custom-effect-registry.test.ts',
      'test/custom-effect-package.test.ts',
      'test/custom-effect-export.test.ts',
      'test/custom-effect-pass.test.ts',
      'test/custom-effect-text.test.ts',
      'test/custom-effect-source-policy.test.ts',
      'test/custom-effect-slot-plan.test.ts',
      'test/custom-effect-slot-binding.test.ts',
      'test/custom-effect-slot-drop.test.ts',
    ],
  },
})
