import { test as base } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { closeApp, launchApp } from './electron-app'
import { chooserProfile, seedProfile, type ChooserProfile } from './workspace-chooser'

export const test = base.extend<{ navigationApp: { app: ElectronApplication; page: Page; profile: ChooserProfile; primary: string } }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires an object pattern to declare fixture dependencies.
  navigationApp: async ({}, provide) => {
    const profile = chooserProfile()
    const primary = profile.folder('Primary workspace')
    seedProfile(profile.userDataDir, { trusted: [primary] })
    const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: profile.userDataDir })
    try {
      await page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
      await provide({ app, page, profile, primary })
    } finally {
      await closeApp(app)
      profile.remove()
    }
  },
})
