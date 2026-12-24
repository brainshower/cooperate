// Agent terminal control — the canvas agent types into a terminal it opens through the cooperate CLI, and drives an existing terminal with its named terminal tools after the user grants ownership, both with terminal-agent input off — Phase 15 (REQ-043, REQ-044)
// Test Plan: panel-consistency §4.6.15
// (the access half is also Settings Reorg REQ-017 c3, T-E-007 in terminal-agents-access.spec.ts)
// Real Pi on a scripted faux provider (writeFauxExtension, installed into the workspace's
// extensions folder) in an Agent window created through the harness; the prompt is sent
// over IPC. The board fixture gives each test its own app, workspace and profile. Results
// are read from the files the typed commands write, the Pi session file and the terminal
// text. Pi always has full access to CoOperate: the terminal-agent permission boxes
// (Global Settings → Terminal agents) limit only agents run in terminals, so Pi's terminal
// input works with the Terminal Control box off.

import { expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { settleCamera } from './fixtures/camera'
import { E2E_TIMEOUT_60000_MS, E2E_TIMEOUT_180000_MS } from './fixtures/timeouts'
import { writeFauxExtension } from '../src/test/piHarness/fauxExtension'

let f: BoardFixture | undefined

test.afterEach(async () => { await f?.close(); f = undefined })

async function launchFixture(): Promise<BoardFixture> {
  f = await launchBoardFixture()
  return f
}

test('T-E-044 the canvas agent opens a terminal through cate, types into it and reads the result with terminal-agent input off', {
  annotation: [{ type: 'requirement', description: 'REQ-044: When terminal-agent input is off, the built-in agent shall be able to use a terminal it opens.' }],
}, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  const f = await launchFixture()
  expect(await f.page.evaluate(() => window.electronAPI.settingsGet('cliTerminalInputEnabled'))).toBe(false)
  const scripts = path.join(f.workspace, '.terminal-control-provider')
  await mkdir(scripts)
  const extension = await writeFauxExtension(scripts, [
    {
      type: 'tool', name: 'bash',
      args: { command: 'panel=$(cooperate panel create terminal); cooperate panel claim "$panel"; cooperate terminal type "printf PI_SMOKE_OK > pi-smoke.out"; cooperate terminal press enter; sleep 1; cat pi-smoke.out' },
      resultIncludes: 'PI_SMOKE_OK',
      then: 'Terminal input worked.',
    },
  ])
  const source = (await readFile(extension, 'utf8'))
    .replace("from '@earendil-works/pi-ai'", `from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}`)
  const extensions = path.join(f.workspace, '.cooperate/agent/extensions')
  await mkdir(extensions, { recursive: true })
  await writeFile(path.join(extensions, 'terminal-control-faux.ts'), source)

  await f.app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('auth:status')
    ipcMain.handle('auth:status', () => [{ id: 'faux', connected: true }])
    ipcMain.removeHandler('auth:verify')
    ipcMain.handle('auth:verify', () => ({ id: 'faux', health: 'ok' }))
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
  })
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'faux', model: 'faux-1' }))
  const panelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgent({ x: 850, y: 100 }))
  await f.page.evaluate(async id => {
    await window.electronAPI.agentSetModel(id, { provider: 'faux', model: 'faux-1' })
    await window.electronAPI.agentPrompt(id, 'Run a harmless command in a terminal panel you create.')
  }, panelId)

  const pending = path.join(scripts, 'faux-pending.json')
  await expect.poll(() => existsSync(pending) ? readFile(pending, 'utf8') : '', { timeout: E2E_TIMEOUT_60000_MS }).toBe('0')
  // 8057003f: a native agent opens an ordinary terminal without the spawn
  // approval, so the turn settles with no authorize request raised.
  expect(await f.page.evaluate(async () => (await window.electronAPI.interruptState()).pending)).toHaveLength(0)
  const sessionFile = (await f.page.evaluate(id => window.electronAPI.agentGetState(id), panelId)).sessionFile
  expect(sessionFile).toBeTruthy()
  const transcript = await readFile(sessionFile!, 'utf8')
  expect(transcript).not.toContain('terminal-input-disabled')
  expect(transcript).toContain('Terminal input worked.')
  expect(await readFile(path.join(f.workspace, 'pi-smoke.out'), 'utf8')).toBe('PI_SMOKE_OK')
  // The setting was never turned on: the input went through as Pi.
  expect(await f.page.evaluate(() => window.electronAPI.settingsGet('cliTerminalInputEnabled'))).toBe(false)
  // The created terminal was claimed: `cooperate panel claim` printed its ownership.
  expect(await readFile(sessionFile!, 'utf8')).toMatch(/\\"ok\\":true,\\"panelId\\":/)
  expect(existsSync(path.join(f.workspace, '.agents'))).toBe(false)
  expect(await f.page.evaluate(id => window.electronAPI.agentGetCommands(id), panelId))
    .toStrictEqual(expect.arrayContaining([expect.objectContaining({
      name: 'skill:cooperate-cli', source: 'skill',
      path: path.join(f.workspace, '.cooperate/agent/skills/cooperate-cli/SKILL.md'),
    })]))
  // Phase 12 D2: the terminal protocol is cooperate-terminal's appended section.
  expect(await readFile(path.join(scripts, 'faux-final-system-prompt.txt'), 'utf8'))
    .toContain('## Terminals\n\nCanvas terminals are shells the user can see.')
  expect(await readFile(path.join(f.workspace, '.cooperate/agent/skills/cooperate-cli/SKILL.md'), 'utf8'))
    .toContain('terminal-input-disabled')
})

test('T-E-045 after Grant ownership the canvas agent drives an existing terminal with its named terminal tools, never its shell, with terminal-agent input off', {
  annotation: [
    { type: 'requirement', description: 'REQ-043: When the agent asks for control of an existing terminal, the app shall show the ownership request at the requesting chat.' },
    { type: 'requirement', description: 'REQ-044: When ownership is granted, the built-in agent shall be able to use the existing terminal.' },
  ],
}, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  const f = await launchFixture()
  const nodeId = await f.page.evaluate(() => window.__cateE2E!.createTerminal({ x: 500, y: 140 }))
  const terminalId = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)?.panelId ?? id, nodeId)
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.terminalPtyId(id), nodeId)).toBeTruthy()
  const scripts = path.join(f.workspace, '.named-terminal-provider')
  await mkdir(scripts)
  const command = `printf PI_VISIBLE_OK > ${path.join(f.workspace, 'pi-visible.out')}`
  const extension = await writeFauxExtension(scripts, [
    { type: 'tool', name: 'terminal_select', args: { panelId: terminalId }, resultIncludes: terminalId, then: 'Selected.', continue: true },
    { type: 'tool', name: 'terminal_read', args: {}, resultIncludes: terminalId, then: 'Read.', continue: true },
    { type: 'tool', name: 'terminal_acquire', args: { narrative: 'Run a harmless command in this visible terminal' }, resultIncludes: 'interruptId', then: 'Waiting for ownership.' },
    { type: 'tool', name: 'terminal_read', args: {}, resultIncludes: terminalId, then: 'Read again.', continue: true },
    { type: 'tool', name: 'terminal_type', args: { text: command }, resultIncludes: terminalId, then: 'Typed.', continue: true },
    { type: 'tool', name: 'terminal_press', args: { key: 'enter' }, resultIncludes: terminalId, then: 'Pressed.', continue: true },
    { type: 'tool', name: 'terminal_read', args: {}, resultIncludes: 'PI_VISIBLE_OK', then: 'Visible terminal received the command.' },
  ])
  const source = (await readFile(extension, 'utf8'))
    .replace("from '@earendil-works/pi-ai'", `from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}`)
  const extensions = path.join(f.workspace, '.cooperate/agent/extensions')
  await mkdir(extensions, { recursive: true })
  await writeFile(path.join(extensions, 'named-terminal-faux.ts'), source)
  await f.app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('auth:status')
    ipcMain.handle('auth:status', () => [{ id: 'faux', connected: true }])
    ipcMain.removeHandler('auth:verify')
    ipcMain.handle('auth:verify', () => ({ id: 'faux', health: 'ok' }))
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
  })
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'faux', model: 'faux-1' }))
  const piId = await f.page.evaluate(() => window.__cateE2E!.createCateAgent({ x: 1000, y: 100 }))
  await f.page.evaluate(async id => {
    await window.electronAPI.agentSetModel(id, { provider: 'faux', model: 'faux-1' })
    await window.electronAPI.agentPrompt(id, 'Use the existing visible terminal for a harmless command.')
  }, piId)
  const request = f.page.getByRole('region', { name: 'Needs Input' }).getByTestId('needs-input-request')
    .filter({ hasText: 'claim-return-request' })
  await expect(request).toHaveCount(1)
  await request.getByRole('button', { name: /^Reveal/ }).click()
  const sheet = f.page.getByTestId('question-slideout').filter({ hasText: 'Run a harmless command in this visible terminal' })
  await expect(sheet).toBeVisible()
  await settleCamera(f.page)
  await expect(sheet).toHaveAttribute('data-question-slideout',
    (await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())) + ':' + piId)
  await sheet.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const approve = sheet.getByTestId('question-primary-action')
  await expect(approve).toHaveText('Grant ownership')
  await approve.click()
  const sessionFile = (await f.page.evaluate(id => window.electronAPI.agentGetState(id), piId)).sessionFile
  expect(sessionFile).toBeTruthy()
  // Pi always has full access: with the terminal-agent Terminal Control box
  // off (the default), the granted terminal still takes Pi's input.
  expect(await f.page.evaluate(() => window.electronAPI.settingsGet('cliTerminalInputEnabled'))).toBe(false)
  const output = path.join(f.workspace, 'pi-visible.out')
  await expect.poll(() => existsSync(output) ? readFile(output, 'utf8') : '', { timeout: E2E_TIMEOUT_60000_MS }).toBe('PI_VISIBLE_OK')
  expect(await f.page.evaluate(id => window.__cateE2E!.terminalText(id), nodeId)).toContain('pi-visible.out')
  const active = JSON.parse(await readFile(path.join(scripts, 'faux-active-tools.json'), 'utf8')) as string[]
  expect(active).toStrictEqual(expect.arrayContaining(['terminal_list', 'terminal_select', 'terminal_read', 'terminal_acquire', 'terminal_type', 'terminal_press', 'terminal_release']))
  const transcript = await readFile(sessionFile!, 'utf8')
  expect(transcript).not.toContain('terminal-input-disabled')
  // Pi 0.87 (b8632b9e) stores every tool declaration, bash included, in a
  // system message in the session file, so the tools the agent CALLED are read from
  // its assistant messages rather than matched as text over the whole file.
  const called = transcript.split('\n').filter(Boolean).map(line => JSON.parse(line) as { message?: { role?: string; content?: unknown } })
    .filter(entry => entry.message?.role === 'assistant' && Array.isArray(entry.message.content))
    .flatMap(entry => (entry.message!.content as Array<{ type?: string; name?: string }>).filter(part => part.type === 'toolCall').map(part => part.name))
  expect(called).toStrictEqual(expect.arrayContaining(['terminal_select', 'terminal_type', 'terminal_press']))
  expect(called).not.toContain('bash')
  expect(called.every(name => name?.startsWith('terminal_')), called.join(', ')).toBe(true)
})
