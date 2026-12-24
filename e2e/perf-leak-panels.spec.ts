import { profileTest as test } from './fixtures/profileLane'
import { lifecycle, panelTypes } from './fixtures/profilePanels'
for (const type of panelTypes) test(`lifecycle: ${type}`, async ({ profile }) => {
  test.setTimeout(600_000)
  await lifecycle(profile, type)
})
