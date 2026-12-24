import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    setupFiles:['./scripts/mutation/ruleWorkerCoverage.ts'],
    globalSetup: ['./scripts/buildSourceFile.mjs'],
    include: ['src/main/actions/*.test.{mjs,ts}', 'src/main/sources/{fileSafety,safeWrite,copyNames,hold,workspaceUndo}.test.{mjs,ts}', 'src/main/sources/engines/{byPosition,choices,rules}.test.{mjs,ts}'],
    // The full extension corpus and deliberate original-source sabotage have separate gates.
    exclude: ['**/runnerSabotage.test.mjs', '**/extensionExamples.test.ts', '**/pocExamples.test.mjs'],
    maxWorkers: 1,
    fileParallelism: false,
  },
})
