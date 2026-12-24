import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: ['./scripts/buildSourceFile.mjs'],
    include: ['src/main/sources/engines/{sabotage,discovery}.test.ts', 'src/main/sources/engines/spreadsheet/*.test.{mjs,ts}', 'src/main/sources/engines/{byPosition,layout}.test.mjs'],
    // The field matrix puts hundreds of values through whole writes: too slow to run per mutation.
    exclude: ['**/fieldMatrix*.test.mjs'],
    maxWorkers: 1,
    fileParallelism: false,
  },
})
