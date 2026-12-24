import { defineConfig } from 'vitest/config'
import base, { testProjects } from '../../vitest.config'

// The IPC handlers' Stryker run (unit test review, risky area IPC): only the handler
// tests, with the aliases and setup of `npm test`.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    projects: testProjects([
      'src/main/ipc/capture.test.ts',
      'src/main/ipc/clickedFiles.test.ts',
      'src/main/ipc/dialogs.test.ts',
      'src/main/ipc/media.test.ts',
    ], ['**/node_modules/**']),
  },
})
