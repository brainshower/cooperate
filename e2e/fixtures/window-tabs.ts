import { expect, test, type Page } from '@playwright/test'
import { mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PROJECT_DIR } from '../../src/shared/brandFolders'
import type { ProjectPanelRef } from '../../src/shared/types'
import { closeApp, launchApp, removeTempFolders } from './electron-app'
import { chooseNativeMenu } from './board-test'

/** The same panel identity covers its single-window title or its tab. */
export function dockPanelTestId(panelId: string): RegExp {
  const literal = panelId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^dock-(?:tab-)?panel-id-${literal}$`)
}

export function windowTab(page: Page, panelId: string) {
  return page.locator(`[data-dock-panel-id="${panelId}"]`)
}

export function windowStack(page: Page, panelId: string) {
  // A canvas is itself inside a dock stack. The innermost containing stack owns this tab.
  return page.locator('[data-dock-stack-id]').filter({ has: windowTab(page, panelId) }).last()
}

export function panelTitle(panel: import('playwright').Locator) {
  return panel.locator('xpath=ancestor::*[@data-dock-stack-id][1]').locator(':scope > .dock-tab-bar')
}

export async function openOutlineFromTitle(app: import('playwright').ElectronApplication, editor: import('playwright').Locator) {
  const title = panelTitle(editor)
  const toggle = title.getByRole('button', { name: 'Outline', exact: true })
  await expect(title.locator('button[aria-label="Outline"]')).toHaveCount(1)
  if (await toggle.isVisible()) {
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  } else {
    await chooseNativeMenu({ app }, 'Outline')
    await title.getByRole('button', { name: 'More controls', exact: true }).click()
  }
}

export async function addSiblingWindowTab(page: Page, panelId: string, label: 'New Agent Chat' | 'New Browser') {
  return test.step(`open a sibling tab with ${label}`, async () => {
    const stack = windowStack(page, panelId)
    await stack.getByRole('button', { name: label, exact: true }).click()
    await expect(stack.locator('[data-tab-panel-id]')).toHaveCount(2)
    return await stack.locator(`[data-tab-panel-id]:not([data-tab-panel-id="${panelId}"])`).getAttribute('data-tab-panel-id') as string
  }, { box: true })
}

export async function launchSavedWindow(panelId: string, panel: ProjectPanelRef, seed?: (directory: string) => Promise<void>) {
  const workspace = await realpath(await mkdtemp(path.join(os.tmpdir(), 'cooperate-window-tabs-')))
  const userData = await mkdtemp(path.join(os.tmpdir(), 'cooperate-window-tabs-profile-'))
  const directory = path.join(workspace, PROJECT_DIR)
  await mkdir(directory)
  await writeFile(path.join(directory, 'workspace.json'), JSON.stringify({
    version: 1, name: 'Saved window', color: '', panels: { [panelId]: panel },
    dockState: {
      zones: {
        left: { position: 'left', visible: false, size: 0, layout: null },
        right: { position: 'right', visible: false, size: 0, layout: null },
        bottom: { position: 'bottom', visible: false, size: 0, layout: null },
        center: {
          position: 'center', visible: true, size: 0,
          layout: { type: 'tabs', id: 'saved-window', panelIds: [panelId], activeIndex: 0 },
        },
      },
    },
  }))
  await seed?.(directory)
  const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  const close = async () => { await closeApp(app); removeTempFolders(userData, workspace) }
  try {
    const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click()
    expect(await opening).toBe(true)
    return { app, page, workspace, userData, close }
  } catch (error) {
    await close()
    throw error
  }
}
