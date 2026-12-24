import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['scripts/harnessJournal*.test.mjs'],
    exclude: ['scripts/harnessJournalReference.test.mjs'],
    pool: 'forks',
    // As vitest.config.ts: stubs are undone before each test.
    unstubGlobals: true,
    unstubEnvs: true,
  }
})
