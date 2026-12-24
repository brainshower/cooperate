// Phase 13 switcher E2E fixture (Test Plan §2.3, §3): one running Cate with a
// rooted workspace (browser guests only load with a root), a second folder waiting in the
// ⌘O history for a test that opens it in another window, a local http server
// that serves key-recording guest pages (every keydown the PAGE receives goes
// into window.__keys), and the seeding helpers the switcher specs share.
//
// Launch mirrors e2e/browser-partitions.spec.ts, the spec that seeds browsers
// from the plain harness.

import { expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import http from 'node:http'
import path from 'node:path'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { closeApp, launchApp, removeTempFolders, seedTerminal } from './electron-app'
import { historyEntry, quitCleanly, seedProfile } from './workspace-chooser'
import { clickIntoGuest } from './context-app'
import { makeTestTemp } from '../../src/test/testTempFolder'

export interface SwitcherFixture {
  app: ElectronApplication
  page: Page
  /** The copy's profile folder (the faux model provider keeps its scripts here). */
  userData: string
  workspace: string
  /** A key-recording guest page; `name` becomes its <title>. */
  pageUrl(name: string, linkTo?: string): string
  /** Seed a browser window at `point` on the page `url`; waits for its guest. */
  browser(url: string, point: { x: number; y: number }): Promise<{ panelId: string; nodeId: string }>
  editor(point: { x: number; y: number }): Promise<{ panelId: string; nodeId: string }>
  addWorkspaceWithEditor(name: string): Promise<{ workspaceId: string; panelId: string }>
  terminal(point: { x: number; y: number }): Promise<{ panelId: string; nodeId: string }>
  restart(): Promise<void>
  close(): Promise<void>
}

export function recorderPageHtml(title: string, linkTo?: string): string {
  const link = linkTo ? `<a style="position:absolute;top:10px;left:10px" href="/page?name=${encodeURIComponent(linkTo)}">Read the next page</a>` : ''
  return `<!doctype html><html><head><title>${title}</title></head><body><h1 id="probe">${title}</h1><p>Click here.</p>${link}`
    + '<script>window.__keys = []; window.addEventListener("keydown", (event) => { window.__keys.push(event.key) }, true)</script></body></html>'
}

/** The name of the fixture's second folder, the one in the history that no window shows. */
export const SECOND_FOLDER_NAME = 'Second folder'

export async function launchSwitcherFixture(): Promise<SwitcherFixture> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(recorderPageHtml(url.searchParams.get('name') ?? 'Guest', url.searchParams.get('link') ?? undefined))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const userData = makeTestTemp('switcher-userdata-')
  const workspace = realpathSync(makeTestTemp('switcher-workspace-'))
  // A folder the copy has opened before and isn't showing: in the history and trusted,
  // never opened by this copy, so no window holds it.
  const secondParent = realpathSync(makeTestTemp('switcher-second-'))
  const secondFolder = path.join(secondParent, SECOND_FOLDER_NAME)
  mkdirSync(secondFolder)
  seedProfile(userData, { history: [historyEntry(secondFolder, 60)], trusted: [secondFolder] })
  const launch = () => launchApp({
    userDataDir: userData,
    env: { CATE_E2E_AGENT_SHELL: '1', ZDOTDIR: '/tmp/emptyzdot' },
  })
  let { electronApp: app, mainWindow: page } = await launch()
  const close = async () => {
    await closeApp(app)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    removeTempFolders(userData, workspace, secondParent)
  }
  try {
    const native = await app.browserWindow(page)
    await native.evaluate((win) => win.setBounds({ width: 1600, height: 1000 }))
    await native.dispose()
    // The copy's start workspace (test-only: dropped when another is chosen, never saved)
    // becomes an ordinary workspace by taking the fixture's folder. Its start folder stays
    // in the history holding this workspace's old state; tests open SECOND_FOLDER_NAME,
    // never that entry.
    const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    // These specs place windows across a full-width canvas; the left sidebar,
    // open by default, would push the right-hand windows off-screen. A test
    // about the sidebar opens it itself.
    await page.evaluate(() => { const h = window.__cateE2E!; h.setSidebarHidden('left', true); h.showCanvas(); h.setZoom(1); h.resetViewport() })

    const nodeOf = async (hint: string): Promise<string> =>
      page.waitForFunction((h) => window.__cateE2E!.nodes().find((n) => n.id === h || n.panelId === h)?.id ?? null, hint, { timeout: 15_000 })
        .then((handle) => handle.jsonValue() as Promise<string>)
    const panelOf = async (nodeId: string): Promise<string> =>
      page.evaluate((id) => window.__cateE2E!.nodes().find((n) => n.id === id)?.panelId ?? '', nodeId)

    const browser = async (url: string, point: { x: number; y: number }) => {
      const panelId = await page.evaluate(({ at, target }) => window.__cateE2E!.createBrowser(at, target), { at: point, target: url })
      const nodeId = await nodeOf(panelId)
      await expect.poll(() => page.evaluate((id) => window.__cateE2E!.browserReady(id), panelId), { timeout: 30_000 }).toBe(true)
      await expect.poll(() => app.evaluate(({ webContents }, prefix) => webContents.getAllWebContents().some((c) => !c.isDestroyed() && c.getURL().startsWith(prefix)), url), { timeout: 15_000 }).toBe(true)
      return { panelId, nodeId }
    }
    const editor = async (point: { x: number; y: number }) => {
      const hint = await page.evaluate((at) => window.__cateE2E!.createEditor(at), point)
      const nodeId = await nodeOf(hint)
      await expect(page.locator(`[data-node-id="${nodeId}"]`)).toBeVisible()
      return { panelId: await panelOf(nodeId), nodeId }
    }
    const terminal = async (point: { x: number; y: number }) => {
      const nodeId = await seedTerminal(page, point)
      return { panelId: await panelOf(nodeId), nodeId }
    }
    const addWorkspaceWithEditor = async (name: string) => {
      const root = path.join(workspace, name)
      mkdirSync(root)
      const workspaceId = await page.evaluate(async () => {
        const harness = window.__cateE2E!
        const id = harness.addWorkspace()
        await harness.selectWorkspace(id)
        return id
      })
      const opened = page.evaluate(folder => window.__cateE2E!.setWorkspaceRoot(folder), root)
      await page.getByRole('button', { name: 'Trust and open' }).click()
      expect(await opened).toBe(true)
      const { panelId } = await editor({ x: 160, y: 140 })
      return { workspaceId, panelId }
    }
    const pageUrl = (name: string, linkTo?: string) => {
      const params = new URLSearchParams({ name })
      if (linkTo) params.set('link', linkTo)
      return `${origin}/page?${params}`
    }
    return {
      get app() { return app },
      get page() { return page },
      userData, workspace, pageUrl, browser, editor, addWorkspaceWithEditor, terminal, close,
      async restart() {
        await quitCleanly(app)
        await closeApp(app)
        const started = await launch()
        app = started.electronApp
        page = started.mainWindow
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}

/** Pause the next main window's renderer while the old Navigator view is still visible.
 *  `open` is the gesture that opens the window (the chooser's "New window", Remote Works
 *  Like Local REQ-026 AC4); once main has made it, it gets the focus event a person's
 *  click would give it (hidden windows only receive simulated focus in tests), so a
 *  following Navigator starts its handoff to it. */
export async function holdNextMainWindow(app: ElectronApplication, open: () => Promise<unknown>): Promise<() => Promise<Page>> {
  const prior = new Set(app.windows())
  const known = await app.evaluate(({ BrowserWindow }) => {
    const scope = globalThis as typeof globalThis & { releaseSwitcherWindow?: () => void }
    const loadFile = BrowserWindow.prototype.loadFile
    BrowserWindow.prototype.loadFile = function (...args) {
      BrowserWindow.prototype.loadFile = loadFile
      return new Promise<void>((resolve, reject) => {
        scope.releaseSwitcherWindow = () => {
          delete scope.releaseSwitcherWindow
          void loadFile.apply(this, args).then(resolve, reject)
        }
      })
    }
    return BrowserWindow.getAllWindows().map(win => win.id)
  })
  await open()
  await expect.poll(() => app.evaluate(({ BrowserWindow }, ids) => {
    const next = BrowserWindow.getAllWindows().find(win => !ids.includes(win.id))
    if (!next) return false
    next.emit('focus')
    return true
  }, known)).toBe(true)
  await expect.poll(() => app.evaluate(() =>
    typeof (globalThis as typeof globalThis & { releaseSwitcherWindow?: () => void }).releaseSwitcherWindow,
  )).toBe('function')
  const newMain = () => app.windows().find(page => !prior.has(page) && page.url().includes('type=main'))
  return async () => {
    await app.evaluate(() => {
      (globalThis as typeof globalThis & { releaseSwitcherWindow?: () => void }).releaseSwitcherWindow!()
    })
    await expect.poll(() => !!newMain()).toBe(true)
    return newMain()!
  }
}

/** The visible workspace name lives in the collapsed heading or the selected local row. */
export function currentWorkspaceButton(page: Page) {
  return page.locator('[data-nav-workspaces-toggle][aria-expanded="false"], [data-nav-workspace-id][aria-current="true"]')
}

/** A handoff can briefly leave both old and new Navigator pages alive. */
export async function navigatorShowing(app: ElectronApplication, workspaceName: string): Promise<Page> {
  let matching: Page | undefined
  await expect.poll(async () => {
    const views = app.windows().filter(page => page.url() === 'about:blank')
    for (const page of views) {
      const button = currentWorkspaceButton(page).filter({ hasText: workspaceName })
      if (await button.isVisible().catch(() => false)) {
        matching = page
        break
      }
    }
    return !!matching
  }).toBe(true)
  return matching!
}

/** Give a browser guest the keyboard the way a person does: click into it. */
export async function focusGuest(f: SwitcherFixture, url: string, panelId: string): Promise<void> {
  await expect.poll(() => clickIntoGuest(f.app, url), { timeout: 15_000 }).toBe(true)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId()), { timeout: 5_000 }).toBe(panelId)
}

export async function clickVisibleGuest(f: SwitcherFixture, url: string): Promise<void> {
  // The URL can finish loading before the native view gets its final bounds
  // and is shown after the canvas settles.
  await expect.poll(() => f.app.evaluate(({ BrowserWindow }, target) =>
    BrowserWindow.getAllWindows().flatMap(win => win.contentView.children)
      .map(child => child as import('electron').WebContentsView)
      .some(view => view.webContents?.getURL() === target && view.getVisible()), url),
  { message: 'the browser guest is visible before sending input' }).toBe(true)
  expect(await clickIntoGuest(f.app, url)).toBe(true)
}
