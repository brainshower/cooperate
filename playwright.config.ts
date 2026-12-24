import { defineConfig } from '@playwright/test'

const engineSpecs = ['extension-help', 'extension-mcp-source', 'extension-migration', 'extension-skills', 'source-cli', 'source-finding', 'source-item-bindings', 'source-new-file', 'source-write-safety'].map(name => '**/' + name + '.spec.ts')

export default defineConfig({
  testDir: './e2e',
  // Plain Node ESM is shared with the CLI; do not rewrite import.meta as CJS.
  build: { external: ['**/scripts/perf/*.mjs', '**/scripts/profile/*.mjs', '**/scripts/profile-report.mjs'] },
  // The four perf specs assert FPS / spawn-rate thresholds that depend on the
  // host's raw speed, so they are a local regression tool, never part of a
  // feature gate. They are opt-in: ignored unless E2E_INCLUDE_PERF=1
  // (`test:e2e:perf`, and scripts/perf-run.mjs sets it for perf:baseline /
  // perf:compare, since testIgnore applies even to a file named on the CLI).
  // E2E_SKIP_PERF=1 remains an explicit exclude that wins over the include.
  testIgnore: ['**/fixtures/**/*.test.ts', ...(process.env.E2E_INCLUDE_PERF === '1' && !process.env.E2E_SKIP_PERF
    ? []
    : ['**/perf-stress.spec.ts', '**/worktree-territory-perf.spec.ts', '**/canvas-gestures-perf.spec.ts', '**/perf-loop.spec.ts']),
    // Independent profile lane; testIgnore also applies to an explicit CLI file.
    ...(process.env.E2E_INCLUDE_PROFILE === '1' && !process.env.E2E_SKIP_PERF ? [] : ['**/perf-leak-*.spec.ts', '**/perf-profile-*.spec.ts']),
    // Extension source specs beyond the everyday four (source-connect, source-write,
    // source-undo, source-outside-edits) run only through `npm run test:engines:e2e`,
    // when an engine, the action runner or file safety changes.
    ...(process.env.E2E_ENGINES === '1' ? [] : engineSpecs),
  ],
  // `test:engines:e2e` runs only that group.
  ...(process.env.E2E_ENGINES === '1' ? { testMatch: engineSpecs } : {}),
  // @focus tests take real OS focus, which brings the app in front of whoever is using
  // the machine. They run only on request: `npm run test:e2e:focus` (E2E_REAL_FOCUS=1).
  grepInvert: process.env.E2E_REAL_FOCUS === '1' ? undefined : /@focus/,
  // Generous per-test cap: the content-search specs do up to two cold-daemon
  // settles (ripgrep spawn) of up to 30s each, which can stack under full-suite
  // load on a busy CI runner.
  timeout: 120_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  // The windowless e2e harness throttles the renderer's rAF loop, which makes a
  // few node-creation / animation-settle waits timing-sensitive. Retry twice on
  // CI so a transient timing flake doesn't redden an otherwise-green run; locally
  // keep 0 so flakes surface immediately.
  retries: process.env.CI ? 2 : 0,
  // Made once per command: a live voice run's one budget ledger (REQ-009 c3), and the
  // run's one runtime root, shared by every worker.
  globalSetup: ['./e2e/voice-live.setup.ts', './e2e/runtime-root.setup.ts'],
  reporter: [['list']],
  projects: [{ name: 'electron' }],
})
