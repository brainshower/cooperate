// Scripted real Pi for the Phase 9.2 header / slide-out specs. The provider is
// the faux extension pattern of `e2e/agent-status.spec.ts` (writeFauxExtension
// dropped into the project's agent folder, `<projectDirName>/<agentDirName>/extensions/`, model faux/faux-1), with one
// context-driven responder so a parent and its workers can share one script.

import { expect, test } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Locator, Page } from 'playwright'
import { writeFauxExtension } from '../../src/test/piHarness/fauxExtension'
import type { AgentOverview } from '../../src/shared/agentOverview'
import type { BoardFixture } from './board'
import { bringNodeIntoView } from './electron-app'
import { dockPanelTestId } from './window-tabs'
import { E2E_TIMEOUT_20000_MS } from './timeouts'
import { AGENT_DIR, PROJECT_AGENT_DIR } from '../../src/shared/brandFolders'

type HeaderFixture = Pick<BoardFixture, 'workspace' | 'userData' | 'page' | 'app'>

/** Install a faux provider whose every response is `responder(context)` — a JS
 *  arrow function source using `fauxAssistantMessage`, `fauxText`, `fauxToolCall`. */
export async function installFauxResponder(f: HeaderFixture, responder: string, tokensPerSecond = 100): Promise<void> {
  // Provider bookkeeping must stay outside the watched workspace: otherwise
  // its own context/pending files appear as agent edits in the overview.
  const scripts = path.join(f.userData, '.header-provider')
  await fs.mkdir(scripts, { recursive: true })
  const file = await writeFauxExtension(scripts, [{ type: 'message', text: 'placeholder' }], tokensPerSecond, 8)
  const extensions = path.join(f.workspace, PROJECT_AGENT_DIR, 'extensions')
  await fs.mkdir(extensions, { recursive: true })
  const source = (await fs.readFile(file, 'utf8'))
    .replace("from '@earendil-works/pi-ai'", `from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}`)
    .replace('faux.setResponses(responses)', `faux.setResponses(Array.from({ length: 60 }, () => ${responder}))`)
  await fs.writeFile(path.join(extensions, 'header-faux.ts'), source)
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'faux', model: 'faux-1' }))
  await openFauxGate(f)
}

/** The composer needs a connected provider; report faux as connected, as
 *  `openPiGate` (fixtures/context-app.ts) does for its fixture provider. */
export async function openFauxGate(f: HeaderFixture): Promise<void> {
  await f.app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('auth:status')
    ipcMain.handle('auth:status', () => [{ id: 'faux', connected: true }])
    ipcMain.removeHandler('auth:verify')
    ipcMain.handle('auth:verify', () => ({ id: 'faux', health: 'ok' }))
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
  })
}

export async function writeRole(f: HeaderFixture, name: string, spawnTools = 'read'): Promise<void> {
  const roles = path.join(f.userData, AGENT_DIR, 'profile', 'agents')
  await fs.mkdir(roles, { recursive: true })
  await fs.writeFile(path.join(roles, `${name}.md`), `---\nname: ${name}\ndescription: Header fixture\ntools: ${spawnTools}\nspawnTools: ${spawnTools}\nmodel: faux/faux-1\n---\nComplete the assigned check.\n`)
}

export async function overviewOf(f: HeaderFixture, actorId: string): Promise<AgentOverview | undefined> {
  return f.page.evaluate(id => window.__cateE2E!.agentOverview(id), actorId)
}

/** Bring a panel's canvas node into view and focus it the way a click would. */
export async function focusPanel(f: HeaderFixture, panelId: string, at = { x: 360, y: 140 }): Promise<Locator> {
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
  expect(nodeId, `canvas node for ${panelId}`).toBeTruthy()
  await bringNodeIntoView(f.page, nodeId!, at)
  const node = f.page.getByTestId(`canvas-node-${nodeId}`)
  const overlay = node.getByTestId('unfocused-overlay')
  if (await overlay.count() && await overlay.evaluate(element => getComputedStyle(element).pointerEvents !== 'none')) await overlay.click({ position: { x: 20, y: 20 } })
  return f.page.getByTestId(`panel-host-${panelId}`)
}

/** A Pi Agent panel opened and prompted the way a person does: the panel, then
 *  the first message typed into its composer (this mints the chat and actor). */
export async function startPiPanel(f: HeaderFixture, point: { x: number; y: number }, prompt: string, onChat?: (actorId: string) => Promise<void>) {
  const panelId = await f.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), point)
  const surface = await focusPanel(f, panelId)
  const composer = surface.getByTestId('chat-composer-input')
  await expect(composer).toBeVisible({ timeout: E2E_TIMEOUT_20000_MS })
  await composer.fill(prompt)
  await composer.press('Enter')
  let chatId: string | null = null
  await expect.poll(async () => (chatId = await f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId)), { timeout: E2E_TIMEOUT_20000_MS }).toBeTruthy()
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const actorId = `cate-agent:${workspaceId}:cate-direct:${chatId}`
  await onChat?.(actorId)
  return { panelId, chatId: chatId!, actorId, surface }
}

export function observedWindowTab(page: Page, panelId: string) {
  return page.getByTestId(dockPanelTestId(panelId))
}

interface HeaderRecording {
  seen: readonly string[]
  stop: () => void
}

/** Record every distinct (status · chip · activity) the header of `panelId` shows. */
export async function recordHeader(f: HeaderFixture, panelId: string): Promise<() => Promise<readonly string[]>> {
  await f.page.evaluate(id => {
    const state = window as Window & { __agentHeaderRecording?: HeaderRecording }
    const seen: string[] = []
    const recording: HeaderRecording = { seen, stop: () => observer.disconnect() }
    const read = () => {
      const panel = document.querySelector(`[data-testid="panel-host-${CSS.escape(id)}"]`)
      const header = panel?.querySelector('[data-testid="agent-header"]')
      const chip = header?.querySelector('[data-testid="status-chip"]')
      const activity = header?.querySelector('[data-testid="header-activity"]')
      if (!header) return
      const entry = `${header.getAttribute('data-agent-header')}|${chip?.textContent ?? ''}|${activity?.textContent ?? ''}`
      if (seen.at(-1) !== entry) seen.push(entry)
    }
    const observer = new MutationObserver(read)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    state.__agentHeaderRecording = recording
    read()
  }, panelId)
  return () => f.page.evaluate(() => {
    const state = window as Window & { __agentHeaderRecording?: HeaderRecording }
    const recording = state.__agentHeaderRecording!
    recording.stop()
    delete state.__agentHeaderRecording
    return recording.seen
  })
}

interface TabSwitchFrame {
  title: string | undefined
  files: string[]
  empty: boolean
  overview: boolean
  previousMounted: boolean
}

type TabSwitchResult = { frame: TabSwitchFrame } | { error: string }
const TAB_SWITCH_FRAME_TIMEOUT_MS = 5_000

/** Sample the first destination render from the actual tab click. The overview
 * content must already be mounted, even while its opening width animates. */
export async function recordTabSwitch(page: Page, previousId: string, destinationId: string) {
  const tab = observedWindowTab(page, destinationId)
  await tab.evaluate((target, { previousId, destinationId, timeout }) => {
    const state = window as Window & { __tabSwitchResult?: TabSwitchResult }
    delete state.__tabSwitchResult
    const panel = (id: string) => document.querySelector(`[data-testid="panel-host-${CSS.escape(id)}"]`)
    target.addEventListener('click', () => {
      let pending: number
      const deadline = window.setTimeout(() => {
        cancelAnimationFrame(pending)
        state.__tabSwitchResult = { error: 'The destination panel did not mount after its tab was clicked' }
      }, timeout)
      const sample = () => {
        const destination = panel(destinationId)
        if (!destination) {
          pending = requestAnimationFrame(sample)
          return
        }
        clearTimeout(deadline)
        const title = target.querySelector('[data-testid="dock-tab-title"]')
        const drawer = destination.querySelector('[data-testid="slideout-docked"], [data-testid="slideout-overlay"]')
        const files = Array.from(drawer?.querySelectorAll('[data-testid^="file-action-"]') ?? [])
        state.__tabSwitchResult = { frame: {
          title: title?.textContent?.trim(),
          files: files.map(row => row.getAttribute('data-testid')!.split('/').at(-1)!),
          empty: !!drawer?.querySelector('[data-testid="slideout-empty"]'),
          overview: !!drawer,
          previousMounted: !!panel(previousId),
        } }
      }
      pending = requestAnimationFrame(sample)
    }, { capture: true, once: true })
  }, { previousId, destinationId, timeout: TAB_SWITCH_FRAME_TIMEOUT_MS })
  return async () => {
    const result = await page.waitForFunction(() => (window as Window & { __tabSwitchResult?: TabSwitchResult }).__tabSwitchResult)
    const snapshot = await result.jsonValue()
    await result.dispose()
    if (!snapshot) throw new Error('The destination tab frame was not captured')
    if ('error' in snapshot) throw new Error(snapshot.error)
    return snapshot.frame
  }
}

/** Existing chats keep their own view, independent of the default for new chats. */
export function setChatDetails(page: Page, choice: 'Shown' | 'Hidden', scope: Page | Locator = page) {
  return test.step(`Set Details to ${choice} in the open chat`, async () => {
    await scope.getByRole('button', { name: 'View: details and width' }).click()
    await page.getByRole('radio', { name: choice, exact: true }).click()
    await page.keyboard.press('Escape')
  }, { box: true })
}
