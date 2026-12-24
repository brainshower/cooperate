// The Workspace Chooser's fixture (Remote Works Like Local REQ-020 to REQ-026): a copy's
// profile seeded with a history, saved sessions and trusted folders, real folders in a
// temporary work folder, the chooser's parts, the main windows, and a clean quit so what
// CoOperate saves on quit is saved. Windows stay off screen (launchApp).
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp, removeTempFolders, type StartOption } from './electron-app'
import type { HistoryEntry, SavedSession } from '../../src/shared/workspaceChooser'
import { makeTestTemp } from '../../src/test/testTempFolder'

export interface ChooserProfile {
  userDataDir: string
  workDir: string
  /** A real folder in the work folder (made), by its realpath. */
  folder(name: string): string
  remove(): void
}

export function chooserProfile(): ChooserProfile {
  const userDataDir = realpathSync(makeTestTemp('e2e-chooser-data-'))
  const workDir = realpathSync(makeTestTemp('e2e-chooser-work-'))
  return {
    userDataDir,
    workDir,
    folder: name => {
      const folder = path.join(workDir, name)
      mkdirSync(folder, { recursive: true })
      return folder
    },
    remove: () => removeTempFolders(userDataDir, workDir),
  }
}

/** A history entry for a folder here, opened `minutesAgo` minutes ago. */
export function historyEntry(rootPath: string, minutesAgo: number, extra: Partial<HistoryEntry> = {}): HistoryEntry {
  return { rootPath, name: path.basename(rootPath), canvases: [], lastOpened: Date.now() - minutesAgo * 60_000, ...extra }
}

/** A saved session of these windows: each a list of roots (the last one shown), or its
 *  roots and the one it shows. */
export function savedSession(minutesAgo: number, ...windows: Array<string[] | { roots: string[]; shown: string }>): SavedSession {
  return {
    savedAt: Date.now() - minutesAgo * 60_000,
    windows: windows.map(window => Array.isArray(window)
      ? { workspaces: window, selected: window[window.length - 1] }
      : { workspaces: window.roots, selected: window.shown }),
  }
}

/** Write the copy's history, sessions and trusted folders, as CoOperate keeps them. */
export function seedProfile(userDataDir: string, seed: { history?: HistoryEntry[]; sessions?: SavedSession[]; trusted?: string[] }): void {
  writeFileSync(path.join(userDataDir, 'workspace-history.json'), JSON.stringify({ seeded: true, entries: seed.history ?? [] }))
  writeFileSync(path.join(userDataDir, 'sessions.json'), JSON.stringify({ seeded: true, sessions: seed.sessions ?? [] }))
  writeFileSync(path.join(userDataDir, 'trusted-projects.json'), JSON.stringify({ projects: seed.trusted ?? [] }))
}

export async function launchCopy(profile: ChooserProfile, start?: StartOption): Promise<{ app: ElectronApplication; page: Page }> {
  const { electronApp, mainWindow } = await launchApp({ userDataDir: profile.userDataDir, ...(start ? { start } : {}) })
  return { app: electronApp, page: mainWindow }
}

/** Quit as a person does (a question answered Quit), so the session is saved; exit 0. */
export async function quitCleanly(app: ElectronApplication): Promise<void> {
  const child = app.process()
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  await app.evaluate(({ app: electronApp, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => electronApp.quit(), 0)
  })
  expect(await exited, 'CoOperate must quit cleanly').toBe(0)
}

/** The chooser's parts in a window. */
export function chooser(page: Page) {
  const card = page.locator('[data-chooser]')
  return {
    card,
    groups: page.locator('[data-chooser-group]'),
    row: (name: string) => page.locator('[data-chooser-row]').filter({ has: page.locator('[data-chooser-row-name]', { hasText: new RegExp(`^${name}$`) }) }),
    rows: page.locator('[data-chooser-row]'),
    openButton: page.locator('[data-chooser-open]'),
  }
}

/** The main windows' pages (detached windows left out). */
export function mainPages(app: ElectronApplication): Page[] {
  return app.windows().filter(page => !new URL(page.url()).searchParams.get('type') || new URL(page.url()).searchParams.get('type') === 'main')
}

/** What a main window has, as main keeps it for the sessions: its roots, and the one it shows. */
export async function windowWorkspaces(page: Page): Promise<{ roots: string[]; shown: string | null }> {
  await page.waitForFunction(() => window.__cateE2E?.ready === true)
  return page.evaluate(async () => {
    const data = await window.electronAPI.chooserData()
    const harness = window.__cateE2E!
    const shown = harness.workspaceList().find(workspace => workspace.id === harness.selectedWorkspaceId())?.rootPath ?? null
    return { roots: data.open.filter(item => item.thisWindow).map(item => item.rootPath), shown }
  })
}
