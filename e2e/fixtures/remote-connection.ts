// Remote connection E2E fixture (phase 23, sub-phase 1; Test Plan §2.3, §3): one
// running app with a fresh profile and home, and the E2E loopback server
// (`cate-e2e-loopback`, src/main/runtime/transports/e2eLoopbackTransport.ts): the
// app's own connect path to a `cooperate-runtime://` root, with a server program
// of its own and a server home inside the test's app data, never the real
// `~/.cooperate`. Only the transport is not SSH.
//
// Server folders are temp folders on this machine, seeded with a chat list
// (`.cooperate/chats.json`) before the workspace connects. Faults (a dropped
// connection, attempts that fail) go through the main hook
// `window.electronAPI.runtimeE2eFault` (CATE_E2E=1 only).
//
// Connecting goes through the harness's `connectRemoteTarget` (what the app driver's
// `connect` uses: a new workspace, the address as typed). `openRemoteWorkspace`
// (fixtures/extensions.ts) isn't used: it answers the trust prompt itself, and
// T-E-23.1.03 has to stop at it.

import { expect } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { closeApp, launchApp, removeTempFolders } from './electron-app'
import { REMOTE_LOOPBACK_HOST } from './extensions'
import { BRAND } from '../../src/shared/brand'
import common from '../../src/shared/i18n/locales/en/common.json'
import dialogs from '../../src/shared/i18n/locales/en/dialogs.json'
import workspace from '../../src/shared/i18n/locales/en/workspace.json'
import { makeTestTemp } from '../../src/test/testTempFolder'

/** The server as the person entered it: what the UI shows for it. */
export const SERVER_LABEL = `e2e@${REMOTE_LOOPBACK_HOST}`
const LOCATOR_SCHEME = `${BRAND.pinned.runtimeLocatorScheme}://`

/** English UI text with `{{appName}}` and the given values filled in. */
export function fill(text: string, values: Record<string, string | number> = {}): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => key === 'appName' ? BRAND.name : String(values[key]))
}
export const text = { card: common.runtimeLock, trust: dialogs.workspaceTrust, server: workspace.serverSection, nav: workspace.sidebar.nav, connect: common.remoteConnect, actions: common.actions }

export interface RemoteFixture {
  app: ElectronApplication
  page: Page
  userData: string
  /** A folder "on the server" holding `chats` (titles) in its chat list; no chat list when omitted. */
  serverFolder(chats?: Array<{ id: string; title: string }>): string
  /** The release folders holding server program copies on the loopback server (its home, inside this test's app data). */
  serverCopies(): string[]
  /** Quit the app as a person does (any quit question answered Quit), require a clean
   *  exit so everything saved on quit is saved, and launch it again on the same profile
   *  and home. `app` and `page` are the new ones afterwards. */
  restart(): Promise<void>
  close(): Promise<void>
}

export async function launchRemoteFixture(): Promise<RemoteFixture> {
  const userData = makeTestTemp('remote-userdata-')
  const home = realpathSync(makeTestTemp('remote-home-'))
  const folders: string[] = []
  const launch = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, homeDir: home })
    const native = await app.browserWindow(page)
    await native.evaluate(win => win.setBounds({ width: 1600, height: 1000 }))
    await native.dispose()
    return { app, page }
  }
  const fixture: RemoteFixture = {
    ...await launch(), userData,
    async restart() {
      const child = fixture.app.process()
      const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
      await fixture.app.evaluate(({ app: electronApp, dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
        setTimeout(() => electronApp.quit(), 0)
      })
      expect(await exited, 'the app must quit cleanly').toBe(0)
      Object.assign(fixture, await launch())
    },
    serverFolder(chats) {
      const root = realpathSync(makeTestTemp('remote-server-'))
      folders.push(root)
      if (chats) {
        mkdirSync(path.join(root, BRAND.pinned.projectDirName), { recursive: true })
        writeFileSync(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), JSON.stringify({
          version: 1,
          chats: chats.map((chat, index) => ({ ...chat, createdAt: 1, updatedAt: 2 + index })),
        }))
      }
      return root
    },
    serverCopies() {
      const copies = path.join(userData, 'e2e-loopback-home', BRAND.pinned.homeDirName, 'runtime')
      return existsSync(copies) ? readdirSync(copies) : []
    },
    async close() {
      await closeApp(fixture.app)
      removeTempFolders(userData, home, ...folders)
    },
  }
  return fixture
}

/** The connection card over the canvas (Build Spec C-1); `state` is its phase. */
export function card(page: Page, state?: string): Locator {
  return page.locator(state ? `[data-runtime-card="${state}"]` : '[data-runtime-card]')
}

/** The chat list's row for a chat id. */
export function chatRow(page: Page, id: string): Locator {
  return page.locator(`[data-nav-chats] [data-chat-row="${id}"]`)
}

/** The runtime id inside a remote root (`<scheme>://<runtimeId>/<path>`). */
export function runtimeIdOf(rootPath: string): string {
  expect(rootPath.startsWith(LOCATOR_SCHEME), rootPath).toBe(true)
  return rootPath.slice(LOCATOR_SCHEME.length).split('/')[0]
}

/**
 * Start connecting a new workspace to `root` on the loopback server, as the Connect
 * form does from the address typed (`e2e@cate-e2e-loopback`). Settles once the trust
 * prompt is answered and the connect ends.
 */
export function startConnect(page: Page, root: string): Promise<{ workspaceId: string; ok: boolean }> {
  return page.evaluate(args => window.__cateE2E!.connectRemoteTarget(args), { target: SERVER_LABEL, remotePath: root })
}

/** Answers the trust prompt if one is asked before `connecting` settles. A folder
 *  joined on a server app that already trusts it asks nothing (Always-On Server
 *  REQ-026 AC5: answered once, on the server). */
export async function trustIfAsked<T>(page: Page, connecting: Promise<T>): Promise<T> {
  const trustButton = page.getByRole('button', { name: text.trust.trustAndOpen })
  const settled = connecting.then(() => 'settled' as const, () => 'settled' as const)
  const shown = trustButton.waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'shown' as const, () => 'settled' as const)
  if (await Promise.race([shown, settled]) === 'shown') await trustButton.click()
  return connecting
}

/** Connect a new workspace to `root`, trusting it at the prompt if asked. Returns its ids once connected. */
export async function connectLoopback(page: Page, root: string): Promise<{ workspaceId: string; runtimeId: string }> {
  const { workspaceId, ok } = await trustIfAsked(page, startConnect(page, root))
  expect(ok).toBe(true)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
  const rootPath = await page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.rootPath, workspaceId)
  return { workspaceId, runtimeId: runtimeIdOf(rootPath) }
}
