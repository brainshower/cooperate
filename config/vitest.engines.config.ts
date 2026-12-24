import { defineConfig } from 'vitest/config'
import base, { testProjects } from '../vitest.config'
import { engineTestFiles, stressTestFiles } from '../scripts/engineTests.mjs'

// `npm run test:engines`: the engine unit suites and the stress corpus, with the same
// aliases and setup as `npm test`. scripts/test-engines.mjs runs the stress suites one
// file at a time.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    projects: testProjects([...engineTestFiles, ...stressTestFiles], ['**/node_modules/**']),
    // The engine suites keep their earlier settings until their batch in the unit test
    // review (plan B.4).
    unstubGlobals: false,
    unstubEnvs: false,
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
})
