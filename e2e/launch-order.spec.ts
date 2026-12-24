// What loads first at launch — Phase: none, a smaller feature
// NO-TRACE: requested directly (Matt, 2026-12-01); UI Performance REQ-022 covers the order nodes mount in. The queue's
// rules (other windows, pauses, limits, remote workspaces) are proven in src/renderer/lib/loading and
// src/main/windowLoading.test.ts.
// One app (extension fixture) per test, with scripted chats, some made several megabytes long while the app is closed.
// fixtures/launch-order-recorder.cjs records in which order the next launch mounts and shows things.
import { test, expect } from '@playwright/test'
import { appendFileSync, chmodSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { EXTENSION_AGENT, launchExtensionFixture, quitCleanly, type ExtensionFixture } from './fixtures/extensions'
import { launchApp } from './fixtures/electron-app'
import { focusPanel, installFauxResponder, openFauxGate, startPiPanel } from './fixtures/faux-pi'
import { PROJECT_DIR, AGENT_DIR } from '../src/shared/brandFolders'

let f: ExtensionFixture

test.beforeEach(async () => { f = await launchExtensionFixture(); await installFauxResponder(f, EXTENSION_AGENT) })

test.afterEach(async () => { await f?.close() })

/** A hidden chat is so much longer than the one in view that only reading it explains what was read. */
const SHOWN_MB = 2, LONG_MB = 12
const FILE_MB = 4

/** The saved chat whose first message is `said`. */
function chatFile(said: string): string {
  const dir = path.join(f.workspace, PROJECT_DIR, AGENT_DIR, 'sessions')
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(name => path.join(dir, name)).find(name => statSync(name).isFile() && name.endsWith('.jsonl') && readFileSync(name, 'utf8').includes(said))!
}

/** Add a message to a saved chat, as another app that has it open would. */
function add(said: string, message: object): void {
  const file = chatFile(said)
  const parentId = (JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1)!) as { id: string }).id
  appendFileSync(file, JSON.stringify({ type: 'message', id: `${statSync(file).size}`.padStart(8, '0'), parentId, timestamp: new Date().toISOString(), message: { ...message, timestamp: Date.now() } }) + '\n')
}

/** Make a saved chat about `mb` megabytes long, as tool results would. */
function lengthen(said: string, mb: number): void {
  const text = 'made up line\n'.repeat(80_000)
  for (let i = 0; i < mb; i++) add(said, { role: 'toolResult', toolCallId: `c${i}`, toolName: 'read', content: [{ type: 'text', text }], isError: false })
}

/** A chat of this canvas or tab, answered and saved. */
async function chat(point: { x: number; y: number }, said: string) {
  const made = await startPiPanel(f, point, said)
  await expect(made.surface.locator('[data-message-role="assistant"]')).not.toHaveCount(0, { timeout: 30_000 })
  const savedAs = () => f.page.evaluate(async ({ root, id }) => (await window.electronAPI.projectChatsLoad(root)).find(item => item.id === id)?.sessionFile ?? '', { root: f.workspace, id: made.chatId })
  await expect.poll(savedAs, { timeout: 15_000, message: 'the chat is saved' }).not.toBe('')
  return made
}

const canvases = () => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
/** Make another canvas, which is then the one showing. */
async function secondCanvas(): Promise<string> {
  const before = await canvases()
  await f.page.evaluate(() => window.__cateE2E!.createCanvasPanel({ x: 100, y: 100 }))
  const made = (await canvases()).find(id => !before.includes(id))!
  await expect(f.page.locator(`[data-canvas-panel-id="${made}"]`)).toBeVisible()
  await expect(f.page.locator('[data-canvas-panel-id]')).toHaveCount(1)
  return made
}
const tab = (panelId: string) => f.page.locator(`.dock-tab-bar [data-tab-panel-id="${panelId}"]`).first()
const messages = (panelId: string, role = 'user') => f.page.locator(`[data-panel-host="${panelId}"] [data-message-role="${role}"]`)

let log = ''
async function relaunch(): Promise<void> {
  log = path.join(f.home, 'launch-order.log')
  writeFileSync(log, '')
  const launched = await launchApp({
    userDataDir: f.userData, homeDir: f.home, firstPaint: '[data-app-sidebar="left"]',
    env: { ZDOTDIR: '/tmp/emptyzdot', PI_OFFLINE: '1', LAUNCH_ORDER_FILE: log }, mainPreload: [path.join(__dirname, 'fixtures', 'launch-order-recorder.cjs')],
  })
  f.app = launched.electronApp
  f.page = launched.mainWindow
  await openFauxGate(f)
}
const recorded = () => readFileSync(log, 'utf8').trim().split('\n')
const megabytes = () => recorded().reduce((sum, line) => sum + (line.startsWith('bytes ') ? Number(line.slice(6)) : 0), 0) / 1e6
/** Whether this chat's agent is running. */
const agentRuns = (chatId: string) => f.page.evaluate(id => window.electronAPI.agentGetState(`cate-direct:${id}`).then(state => !!state, () => false), chatId)

test('AUX-launch-order what is in view loads first, pages out of view follow, and a hidden canvas has its chats read without starting them', async () => {
  test.setTimeout(150_000)
  const [first] = await canvases()
  const pages: string[] = []
  for (const y of [0, 900]) { await f.page.evaluate(at => window.__cateE2E!.createBrowser({ x: 7_000, y: at }), y) }
  pages.push(...await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('browser')))
  const inView = await chat({ x: 60, y: 520 }, 'the chat in view')
  const second = await secondCanvas()
  const hidden = await chat({ x: 60, y: 120 }, 'the chat on the hidden canvas')
  await tab(first).click()
  await focusPanel(f, inView.panelId)
  await quitCleanly(f.app)
  lengthen('the chat in view', SHOWN_MB)
  lengthen('the chat on the hidden canvas', LONG_MB)
  await relaunch()

  await expect(messages(inView.panelId)).not.toHaveCount(0, { timeout: 30_000 })
  for (const id of pages) await expect.poll(() => recorded().includes(`mounted ${id}`), { timeout: 20_000 }).toBe(true)
  const order = recorded().filter(line => !line.startsWith('bytes '))
  for (const id of pages) expect(order.indexOf(`mounted ${id}`)).toBeGreaterThan(order.indexOf(`shown ${inView.panelId}`))

  await expect.poll(megabytes, { timeout: 20_000, message: 'the hidden chat is read' }).toBeGreaterThan(SHOWN_MB + LONG_MB)
  expect(recorded()).not.toContain(`mounted ${hidden.panelId}`)
  await expect.poll(() => agentRuns(inView.chatId), { timeout: 20_000, message: 'the agent in view starts' }).toBe(true)
  expect(await agentRuns(hidden.chatId)).toBe(false)
  const before = megabytes()
  await tab(second).click()
  await expect(messages(hidden.panelId)).not.toHaveCount(0, { timeout: 5_000 })
  expect(megabytes() - before).toBeLessThan(LONG_MB / 2)
  await expect.poll(() => agentRuns(hidden.chatId), { timeout: 20_000, message: 'its agent starts once it is selected' }).toBe(true)
  await expect(f.page.locator(`[data-panel-host="${hidden.panelId}"]`)).not.toContainText('No model selected')
})

test('AUX-launch-order-changed a hidden chat or file that another app changed, or a chat that cannot be read any more, after it was read ahead', async () => {
  test.setTimeout(150_000)
  const [first] = await canvases()
  const changed = await chat({ x: 60, y: 120 }, 'the chat another app changes')
  const unreadable = await chat({ x: 900, y: 120 }, 'the chat nobody can read')
  const file = path.join(f.workspace, 'notes.txt')
  writeFileSync(file, 'made up line\n'.repeat(FILE_MB * 80_000))
  const editor = await f.page.evaluate(at => window.__cateE2E!.openFile(at, { x: 60, y: 900 }), file)
  await secondCanvas()
  await quitCleanly(f.app)
  lengthen('the chat another app changes', LONG_MB)
  lengthen('the chat nobody can read', LONG_MB)
  await relaunch()
  await expect.poll(megabytes, { timeout: 30_000 }).toBeGreaterThan(2 * LONG_MB + FILE_MB)
  add('the chat another app changes', { role: 'user', content: 'added by another app' })
  writeFileSync(file, 'changed by another app\n')
  const unreadableFile = chatFile('the chat nobody can read')
  chmodSync(unreadableFile, 0)
  try {
    await tab(first).click()
    await focusPanel(f, changed.panelId)
    await expect(messages(changed.panelId).filter({ hasText: 'added by another app' })).toHaveCount(1, { timeout: 15_000 })
    await focusPanel(f, editor)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), editor), { timeout: 15_000 }).toBe('changed by another app\n')
    await focusPanel(f, unreadable.panelId)
    await expect(f.page.locator(`[data-panel-host="${unreadable.panelId}"]`).getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 15_000 })
  } finally { chmodSync(unreadableFile, 0o600) }
})

test('AUX-launch-order-tabs with no canvas the tab showing loads first; the page of a hidden tab follows and the chat of a hidden tab is read without starting it', async () => {
  test.setTimeout(150_000)
  const [canvas] = await canvases()
  const shown = await chat({ x: 60, y: 120 }, 'the chat in the tab showing')
  const hidden = await chat({ x: 900, y: 120 }, 'the chat in the hidden tab')
  await f.page.evaluate(() => window.__cateE2E!.createBrowser({ x: 60, y: 900 }))
  const [page] = await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('browser'))
  for (const id of [page, hidden.panelId, shown.panelId]) await f.page.evaluate(panelId => window.__cateE2E!.movePanelToZone(panelId, 'center'), id)
  await f.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
  await tab(shown.panelId).click()
  const savedTab = () => { const { panelIds, activeIndex } = JSON.parse(readFileSync(path.join(f.workspace, PROJECT_DIR, 'workspace.json'), 'utf8')).dockState.zones.center.layout; return panelIds[activeIndex] }
  await expect.poll(savedTab, { timeout: 15_000, message: 'the tabs are saved' }).toBe(shown.panelId)
  await quitCleanly(f.app)
  lengthen('the chat in the tab showing', SHOWN_MB)
  lengthen('the chat in the hidden tab', LONG_MB)
  await relaunch()

  await expect(messages(shown.panelId)).not.toHaveCount(0, { timeout: 30_000 })
  expect(await canvases()).toEqual([])
  await expect.poll(() => recorded().includes(`mounted ${page}`), { timeout: 20_000 }).toBe(true)
  const order = recorded().filter(line => !line.startsWith('bytes '))
  expect(order.indexOf(`mounted ${page}`)).toBeGreaterThan(order.indexOf(`shown ${shown.panelId}`))
  await expect.poll(megabytes, { timeout: 20_000, message: 'the hidden chat is read' }).toBeGreaterThan(SHOWN_MB + LONG_MB)
  expect(await agentRuns(hidden.chatId)).toBe(false)
  const before = megabytes()
  await tab(hidden.panelId).click()
  await expect(messages(hidden.panelId)).not.toHaveCount(0, { timeout: 5_000 })
  expect(megabytes() - before).toBeLessThan(LONG_MB / 2)
})
