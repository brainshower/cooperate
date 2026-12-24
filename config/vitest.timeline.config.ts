import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { include: ['src/**/*.replay.test.ts'] },
})
