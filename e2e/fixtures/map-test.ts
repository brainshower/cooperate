import { test as base, expect } from '@playwright/test'
import { launchMapFixture, type MapFixture } from './map-app'

export const test = base.extend<{ mapFixture: MapFixture }>({
  // A failure screenshot and trace come from closeApp (electron-app.ts).
  // Playwright fixtures require an object pattern even without dependencies.
  // eslint-disable-next-line no-empty-pattern
  mapFixture: async ({}, runFixture) => {
    const fixture = await launchMapFixture()
    try { await runFixture(fixture) } finally { await fixture.close() }
  },
})
export { expect }
