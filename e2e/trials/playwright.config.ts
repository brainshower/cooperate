// Measurement trials: not tests. They run only when named through this config
// (`npm run trial:browser-pictures`), never in an e2e suite: the default config's
// test match takes `*.spec.ts` only, and a trial asserts no thresholds. Each trial
// writes its measurements as JSON for a write-up.
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.trial.ts',
  timeout: 30 * 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // The run's one runtime root, as the e2e suite makes it.
  globalSetup: ['../runtime-root.setup.ts'],
  reporter: [['list']],
  projects: [{ name: 'electron' }],
})
