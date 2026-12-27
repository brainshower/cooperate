// Remote Connection — what a dropped connection does to terminals and the agent's chat — Phase 23, sub-phase 1 (REQ-011, REQ-012, REQ-013)
// Test Plan: remote-connection §4.5.1, §4.5.2, §4.5.3
// One app per test (fixtures/remote-connection.ts: a fresh profile and home), with one
// workspace connected to the E2E loopback server (`e2e@cate-e2e-loopback`). The drop
// and failing reconnect attempts come from the main E2E hook (`runtimeE2eFault`,
// CATE_E2E=1 only): `drop` kills the live connection's server program, `failNext` makes
// the next attempts fail the way OpenSSH reports a refused connection. The reconnect
// schedule is the real one (2 s first, then 4 s, …).
// The agent is a scripted real Pi on the server (fixtures/faux-pi.ts, the faux provider
// installed in the server folder's agent extensions). Its first answer is short, so the
// chat has saved history on the server; its second streams slowly so the drop lands
// mid-turn. The chat card is Build Spec §C-7. A second T-E-23.1.09 test drops the
// connection during a chat's first message, before Pi has saved anything: Try again
// starts the chat afresh and resends it.
// The terminals are real shells on the loopback server; their ended state and the
// Start a new session bar are Build Spec §C-6. The harness reads a terminal's whole
// xterm buffer (`terminalText`) and its readiness (`terminalStartupState`).
import { test, expect } from '@playwright/test'
import { card as runtimeCard, connectLoopback, fill, launchRemoteFixture, SERVER_LABEL, type RemoteFixture } from './fixtures/remote-connection'
import panels from '../src/shared/i18n/locales/en/panels.json'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import agent from '../src/shared/i18n/locales/en/agent.json'
import { readFileSync } from 'node:fs'
import { BRAND } from '../src/shared/brand'
import settings from '../src/shared/i18n/locales/en/settings.json'

let f: RemoteFixture

// The first answer is short; every later one streams for a long time.
const RESPONDER = `(context) => context.messages.filter(message => message.role === 'user').length === 1
  ? fauxAssistantMessage('The build log has three warnings.')
  : fauxAssistantMessage('Reading the build log line by line. '.repeat(400))`

/** Whether the server folder's chat list names a saved chat file that exists. */
function savedChatFileExists(root: string): boolean {
  try {
    const list = JSON.parse(readFileSync(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), 'utf8')) as { chats: Array<{ sessionFile?: string }> }
    const file = list.chats[0]?.sessionFile
    // The chat list names files inside the workspace relative to its folder.
    return !!file && existsSync(path.resolve(root, file))
  } catch { return false }
}

test.afterEach(async () => {
  await f?.close()
})

test('T-E-23.1.09 the agent working when the connection drops stops within 2 s and says so; after reconnecting, Retry sends again', async () => {
  test.setTimeout(150_000)
  // Arrange: a chat in a workspace on the server, its agent at work on a second message.
  f = await launchRemoteFixture()
  const root = f.serverFolder()
  const { workspaceId, runtimeId } = await connectLoopback(f.page, root)
  await installFauxResponder({ app: f.app, page: f.page, userData: f.userData, workspace: root }, RESPONDER, 20)
  const { surface } = await startPiPanel({ app: f.app, page: f.page, userData: f.userData, workspace: root }, { x: 1000, y: 80 }, 'Summarize the build log')
  await expect(surface.getByText('The build log has three warnings.')).toBeVisible({ timeout: 30_000 })
  await expect(surface.locator('[data-agent-header="working"]')).toHaveCount(0, { timeout: 10_000 })
  const composer = surface.locator('textarea').first()
  await composer.fill('List each warning')
  await composer.press('Enter')
  await expect(surface.locator('[data-agent-header="working"]').first()).toBeVisible({ timeout: 30_000 })
  await expect(surface.getByText('Reading the build log line by line.').first()).toBeVisible({ timeout: 30_000 })
  const card = surface.getByRole('alert')
  const retry = card.getByRole('button', { name: settings.connections.retry })

  await test.step('the connection drops: within 2 s the chat stops working and says why', async () => {
    // The first reconnect attempt fails, so the workspace stays disconnected for a while.
    expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'failNext', runtimeId: id, as: 'unreachable', count: 1 }), runtimeId)).toEqual({ ok: true })
    expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
    const dropped = Date.now()
    await expect(card).toContainText(fill(agent.errors.connectionDropped, { server: SERVER_LABEL }), { timeout: 2_000 })
    await expect(surface.locator('[data-agent-header="working"]')).toHaveCount(0, { timeout: Math.max(1, 2_000 - (Date.now() - dropped)) })
    expect(Date.now() - dropped, 'the notice and the end of working arrive within 2 s').toBeLessThanOrEqual(2_000)
    await expect(card.getByRole('button')).toHaveText([settings.connections.retry])
    await expect(surface).not.toContainText(/unknown reason|Retries exhausted/i)
    // The cut-off answer stays as it was, with no streaming cursor left blinking in it (C-7).
    await expect(surface.getByText('Reading the build log line by line.').first()).toBeVisible()
    await expect(surface.locator('span.animate-pulse.inline-block')).toHaveCount(0)
    // Retry waits for the workspace to be connected again.
    await expect(retry).toBeDisabled()
  })

  await test.step('the workspace reconnects: Retry resends the message and the agent works again', async () => {
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
    await expect(retry).toBeEnabled()
    await retry.click()
    // The chat comes back from its saved history on the server, and the agent works on the message again.
    await expect(surface.locator('[data-agent-header="working"]').first()).toBeVisible({ timeout: 30_000 })
    await expect(surface.getByText('The build log has three warnings.')).toBeVisible()
    await expect(surface.getByText('List each warning', { exact: true }).last()).toBeVisible()
    await expect(surface).not.toContainText(/unknown reason|Retries exhausted/i)
  })
})

/** A terminal in the selected (remote) workspace, once its shell is running. */
async function remoteTerminal(page: Page, point: { x: number; y: number }): Promise<{ nodeId: string; panelId: string; ptyId: string }> {
  const nodeId = await page.evaluate(p => window.__cateE2E!.createTerminal(p), point)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.terminalStartupState(id).ready, nodeId), { timeout: 30_000 }).toBe(true)
  const { panelId, ptyId } = await page.evaluate(id => window.__cateE2E!.terminalStartupState(id), nodeId)
  return { nodeId, panelId, ptyId: ptyId! }
}
const terminalText = (page: Page, nodeId: string) => page.evaluate(id => window.__cateE2E!.terminalText(id) ?? '', nodeId)
const startupState = (page: Page, nodeId: string) => page.evaluate(id => window.__cateE2E!.terminalStartupState(id), nodeId)
const endedBar = (page: Page, panelId: string) => page.locator(`[data-terminal-panel-id="${panelId}"] [data-terminal-ended-bar]`)
const escapeRegex = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const ENDED_LINE = new RegExp(panels.terminal.ended.separator
  .split(/(\{\{\w+\}\})/)
  .map(part => part === '{{server}}' ? escapeRegex(SERVER_LABEL) : part === '{{time}}' ? '\\S' : escapeRegex(part))
  .join(''))
const NEW_SESSION_PREFIX = panels.terminal.ended.newSession.split('{{time}}')[0]

test('T-E-23.1.09 a drop during a chat\'s first message: after reconnecting, Try again starts the chat afresh and the reply arrives', async () => {
  test.setTimeout(150_000)
  // Arrange: a new chat whose first answer streams slowly; once the agent has started
  // once, every later answer is short (the mark lives in this test's app data).
  f = await launchRemoteFixture()
  const root = f.serverFolder()
  const { workspaceId, runtimeId } = await connectLoopback(f.page, root)
  const answeredOnce = path.join(f.userData, 'first-answer-started')
  await installFauxResponder({ app: f.app, page: f.page, userData: f.userData, workspace: root }, `(context) => {
    try { readFileSync(${JSON.stringify(answeredOnce)}); return fauxAssistantMessage('The build log has three warnings.') }
    catch { writeFileSync(${JSON.stringify(answeredOnce)}, '1'); return fauxAssistantMessage('Reading the build log line by line. '.repeat(400)) }
  }`, 20)
  const { surface } = await startPiPanel({ app: f.app, page: f.page, userData: f.userData, workspace: root }, { x: 1000, y: 80 }, 'Summarize the build log')
  await expect(surface.getByText('Reading the build log line by line.').first()).toBeVisible({ timeout: 30_000 })
  const card = surface.getByRole('alert')
  const retry = card.getByRole('button', { name: settings.connections.retry })

  // Act: the connection drops mid-answer; once it is back, Try again.
  expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
  await expect(card).toContainText(fill(agent.errors.connectionDropped, { server: SERVER_LABEL }), { timeout: 2_000 })
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
  await retry.click()

  // Assert: the reply arrives, with no "history could not be loaded" or unknown-reason notice,
  // and the server's chat list now names a saved file that exists.
  await expect(surface.getByText('The build log has three warnings.')).toBeVisible({ timeout: 30_000 })
  await expect(surface).not.toContainText(agent.chat.notices.historyRetry)
  await expect(surface).not.toContainText(agent.chat.notices.transcriptLoadFailed)
  await expect(surface).not.toContainText(/unknown reason/i)
  await expect.poll(() => savedChatFileExists(root), { timeout: 15_000, message: 'the chat list names the new saved file' }).toBe(true)
})

test('T-E-23.1.07 a terminal whose connection drops says its session ended, keeps its text and starts nothing; Start a new session gives a working shell under "New session"', async () => {
  test.setTimeout(120_000)
  // Arrange: a remote terminal that printed a marker. The shell expands it, so the
  // marker in the buffer is the shell's output, not the typed command.
  f = await launchRemoteFixture()
  const { workspaceId, runtimeId } = await connectLoopback(f.page, f.serverFolder())
  const terminal = await remoteTerminal(f.page, { x: 80, y: 80 })
  expect(await f.page.evaluate(({ id, data }) => window.__cateE2E!.writeTerminal(id, data), { id: terminal.nodeId, data: 'echo MARKER-$((40+2))\r' })).toBe(true)
  await expect.poll(() => terminalText(f.page, terminal.nodeId), { timeout: 15_000 }).toContain('MARKER-42')
  const bar = endedBar(f.page, terminal.panelId)
  const start = bar.getByRole('button', { name: panels.terminal.ended.startNew })

  await test.step('the connection drops: the terminal says its session ended, and Start a new session waits for the connection', async () => {
    // The first reconnect attempt fails, so the workspace stays disconnected for a few seconds.
    expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'failNext', runtimeId: id, as: 'unreachable', count: 1 }), runtimeId)).toEqual({ ok: true })
    expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
    await expect(bar).toBeVisible({ timeout: 10_000 })
    await expect(bar).toContainText(panels.terminal.ended.explanation)
    await expect(runtimeCard(f.page, 'reconnecting')).toBeVisible()
    await expect(start).toBeDisabled()
    const text = await terminalText(f.page, terminal.nodeId)
    expect(text.match(new RegExp(ENDED_LINE.source, 'g')), text).toHaveLength(1)
    expect(text).toContain('MARKER-42')
    expect(await startupState(f.page, terminal.nodeId)).toMatchObject({ ready: false, ptyId: terminal.ptyId })
  })

  await test.step('the workspace reconnects: still ended, nothing restarted, and Start a new session is available', async () => {
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
    await expect(start).toBeEnabled()
    await expect(bar).toBeVisible()
    expect(await startupState(f.page, terminal.nodeId)).toMatchObject({ ready: false, ptyId: terminal.ptyId })
    expect(await terminalText(f.page, terminal.nodeId)).not.toContain(NEW_SESSION_PREFIX)
  })

  await test.step('Start a new session: a working shell under "New session", with the marker still above', async () => {
    await start.click()
    await expect(bar).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(() => startupState(f.page, terminal.nodeId).then(s => s.ready), { timeout: 15_000 }).toBe(true)
    expect((await startupState(f.page, terminal.nodeId)).ptyId).not.toBe(terminal.ptyId)
    expect(await f.page.evaluate(({ id, data }) => window.__cateE2E!.writeTerminal(id, data), { id: terminal.nodeId, data: 'echo AFTER-$((1+1))\r' })).toBe(true)
    await expect.poll(() => terminalText(f.page, terminal.nodeId), { timeout: 15_000 }).toContain('AFTER-2')
    const text = await terminalText(f.page, terminal.nodeId)
    const marker = text.indexOf('MARKER-42')
    const ended = text.search(ENDED_LINE)
    const fresh = text.indexOf(NEW_SESSION_PREFIX)
    expect(marker, text).toBeGreaterThanOrEqual(0)
    expect(ended, text).toBeGreaterThan(marker)
    expect(fresh, text).toBeGreaterThan(ended)
    expect(text.indexOf('AFTER-2'), text).toBeGreaterThan(fresh)
  })
})

test('T-E-23.1.08 after a drop and reconnect, a new terminal\'s output never appears in the ended terminal, and typing in the ended one reaches no shell', async () => {
  test.setTimeout(120_000)
  // Arrange: terminal A ends with the dropped connection; terminal B starts after the reconnect.
  f = await launchRemoteFixture()
  const root = f.serverFolder()
  const { workspaceId, runtimeId } = await connectLoopback(f.page, root)
  const a = await remoteTerminal(f.page, { x: 80, y: 80 })
  expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
  await expect(endedBar(f.page, a.panelId)).toBeVisible({ timeout: 10_000 })
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
  const b = await remoteTerminal(f.page, { x: 900, y: 80 })
  expect(b.ptyId).not.toBe(a.ptyId)

  await test.step('B prints: its output shows in B only', async () => {
    expect(await f.page.evaluate(({ id, data }) => window.__cateE2E!.writeTerminal(id, data), { id: b.nodeId, data: 'echo FROM-B-$((2+3))\r' })).toBe(true)
    await expect.poll(() => terminalText(f.page, b.nodeId), { timeout: 15_000 }).toContain('FROM-B-5')
    expect(await terminalText(f.page, a.nodeId)).not.toContain('FROM-B-5')
  })

  await test.step('the person types a command into A: no shell runs it', async () => {
    await f.page.locator(`[data-terminal-panel-id="${a.panelId}"] .xterm-helper-textarea`).focus()
    await f.page.keyboard.type('touch typed-in-a\r')
    // B runs a command after it: once B has answered, a shell that got the typing would have run it too.
    expect(await f.page.evaluate(({ id, data }) => window.__cateE2E!.writeTerminal(id, data), { id: b.nodeId, data: 'echo SENTINEL-$((3+4))\r' })).toBe(true)
    await expect.poll(() => terminalText(f.page, b.nodeId), { timeout: 15_000 }).toContain('SENTINEL-7')
    expect(existsSync(path.join(root, 'typed-in-a')), 'a file the typed command would make').toBe(false)
    expect(await terminalText(f.page, b.nodeId)).not.toContain('typed-in-a')
    expect(await terminalText(f.page, a.nodeId)).not.toContain('SENTINEL-7')
  })
})
