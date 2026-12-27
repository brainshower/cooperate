import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { engineTestFiles, stressTestFiles } from './scripts/engineTests.mjs'

// Two environments, as two projects (`environmentMatchGlobs` is deprecated in
// Vitest 3 and removed in 4):
//   - node:  .test.ts and .test.mjs
//   - jsdom: .test.tsx (components, and the drag harness, which renders a real
//            React tree and simulates real mouse events through useDragOp)
// The standard for these tests: .agents/skills/unit-tests/references/standard.md.

/** The node and jsdom projects for a set of test files, sharing the root config. */
export function testProjects(include: string[], exclude: string[]) {
  return [
    {
      extends: true,
      test: { name: 'node', environment: 'node', include: include.filter((glob) => !glob.endsWith('.tsx')), exclude },
    },
    {
      extends: true,
      test: {
        name: 'jsdom',
        environment: 'jsdom',
        include: include.filter((glob) => glob.endsWith('.tsx')),
        exclude,
        setupFiles: ['src/test/testingLibrarySetup.ts'],
      },
    },
  ]
}

export const include = ['src/**/*.test.ts', 'src/main/sources/**/*.test.mjs', 'src/main/actions/**/*.test.mjs', 'src/**/*.test.tsx', 'scripts/**/*.test.mjs', 'e2e/fixtures/**/*.test.ts']
// The engine and stress suites run only through `npm run test:engines`, and the timeline
// replay suites only through config/vitest.timeline.config.ts.
export const exclude = ['**/*.replay.test.ts', '**/*.stress.test.ts', ...stressTestFiles, ...engineTestFiles, '**/node_modules/**', 'scripts/harnessJournal!(Reference).test.mjs']

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      // The real electron-log BLOCKS at module eval under vitest (it wires up
      // Electron IPC that never resolves), so any test whose import graph reaches
      // the logger would hang the worker — and CI. Route both entry points to an
      // inert stub. Production builds use electron-vite's config, not this one.
      'electron-log/renderer': path.resolve(__dirname, 'src/test/electronLogStub.ts'),
      'electron-log/main': path.resolve(__dirname, 'src/test/electronLogStub.ts'),
      'electron-log': path.resolve(__dirname, 'src/test/electronLogStub.ts'),
      // The vendored subagent extension runs inside pi, where pi-tui is
      // available. Unit tests exercise its orchestration without that runtime.
      '@earendil-works/pi-tui': path.resolve(__dirname, 'src/test/piTuiStub.ts'),
    },
  },
  test: {
    globalSetup: ['./scripts/buildSourceFile.mjs'],
    // Each project sets its own files. A project that extends the root adds to the root's
    // include list rather than replacing it, so the root has none; configs that build on
    // this one (config/vitest.engines.config.ts, scripts/mutation/runSabotages.mjs) import `include`,
    // `exclude` and `testProjects` instead.
    projects: testProjects(include, exclude),
    // Mocks, stubbed globals and stubbed environment variables are undone before each
    // test, so no test inherits another's. A stub one file needs for all its tests is set
    // in beforeEach. (expect.requireAssertions follows once the tests that assert nothing
    // at run time are fixed: the unit test review plan, §4.4.)
    restoreMocks: true,
    // A hosted CI runner is several times slower than a developer's computer, and a
    // test that times out partway leaves its module mocks to the next one. CI gets
    // more time; here the defaults (5 s and 10 s) still flag a slow test early.
    testTimeout: process.env.CI ? 20_000 : 5_000,
    hookTimeout: process.env.CI ? 30_000 : 10_000,
    unstubGlobals: true,
    unstubEnvs: true,
    setupFiles: ['src/test/localStorageShim.ts', 'src/test/i18nSetup.ts', 'src/renderer/drag/__tests__/setup.ts'],
  },
})
