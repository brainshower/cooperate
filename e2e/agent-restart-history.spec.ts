// Pi Agent Panel — a chat survives quitting and relaunching — Phase 9.3 (REQ-050)
// Test Plan: pi-agent-panel §4.3.11
// A scripted real Pi (faux provider, fixtures/faux-pi.ts) in its own workspace and
// user-data folder. Cate is quit the way a user does and must exit 0, then relaunched
// on the same folders; the chat's session file is read from .cooperate/chats.json. Restored
// workspace access is integration-tested (sessionRestore.integration.test.ts).

import { E2E_TIMEOUT_30000_MS, E2E_TIMEOUT_45000_MS, E2E_TIMEOUT_180000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { focusPanel, installFauxResponder, openFauxGate, startPiPanel } from './fixtures/faux-pi'
import { trustAndOpenWorkspace } from './fixtures/workspace-trust'

// The running app (none between the quit and the relaunch) and the test's folders.
let app: ElectronApplication | undefined
let folders: string[]

test.beforeEach(() => {
  folders = []
})

test.afterEach(async () => {
  try {
    if (app) await closeApp(app)
  } finally {
    app = undefined
    for (const folder of folders.splice(0)) await fs.rm(folder, { recursive: true, force: true })
  }
})

test('T-E-040 quitting and relaunching restores a Pi conversation and continues the same session', {
  annotation: [
    { type: 'requirement', description: 'REQ-050: When the user relaunches after a clean quit, the system shall show the same chat with its saved transcript.' },
    { type: 'requirement', description: 'REQ-050: When the user sends a message in the restored chat, the system shall append the new turn to the original session file while preserving the saved conversation.' },
  ],
}, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cate-restore-e2e-')))
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'cate-restore-userdata-'))
  folders = [workspace, userData]
  const env = { PI_OFFLINE: '1' }
  const first = await launchApp({ userDataDir: userData, env })
  app = first.electronApp
  const f = { app, page: first.mainWindow, workspace, userData }
  await trustAndOpenWorkspace(f.page, workspace)
  await installFauxResponder(f, `(context) => {
    const users = context.messages.filter(message => message.role === 'user')
    return fauxAssistantMessage(users.length > 1 ? 'Continued with the earlier conversation.' : 'Saved before quitting.')
  }`)
  const chat = await startPiPanel(f, { x: 400, y: 80 }, 'Remember the restart conversation')
  await expect(chat.surface.getByTestId('pi-transcript')).toContainText('Saved before quitting.', { timeout: E2E_TIMEOUT_45000_MS })
  const quitting = first.electronApp

  await test.step('the user quits Cate and it exits cleanly', async () => {
    // Quit the way a user does (answering any quit question) and require a clean
    // exit, so before-quit persistence runs; relaunch gets a fresh Electron and daemon.
    const child = quitting.process()
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await quitting.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => electronApp.quit(), 0)
    })
    expect(await exited, 'Cate must quit cleanly').toBe(0)
    app = undefined
  })

  const saved = JSON.parse(await fs.readFile(path.join(workspace, '.cooperate/chats.json'), 'utf8'))
  const sessionFile: string = saved.chats.find((row: { id: string }) => row.id === chat.chatId)?.sessionFile ?? ''
  expect(sessionFile).not.toBe('')
  // The chat list names files inside the workspace relative to its folder.
  const transcriptFile = path.resolve(workspace, sessionFile)
  const before = await fs.readFile(transcriptFile, 'utf8')
  expect(before).toContain('Remember the restart conversation')
  expect(before).toContain('Saved before quitting.')

  const view = await test.step('after relaunch the chat shows its saved transcript on the same chat', async () => {
    const second = await launchApp({ userDataDir: userData, env })
    app = second.electronApp
    const resumed = { ...f, app, page: second.mainWindow }
    await openFauxGate(resumed)
    const restored = await focusPanel(resumed, chat.panelId)
    const transcript = restored.getByTestId('pi-transcript')
    await expect(transcript).toContainText('Saved before quitting.', { timeout: E2E_TIMEOUT_30000_MS })
    await expect(transcript).toContainText('Remember the restart conversation')
    expect(await resumed.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), chat.panelId)).toBe(chat.chatId)
    return restored
  })

  await test.step('the restored chat continues in the same saved session', async () => {
    const composer = view.getByTestId('chat-composer-input')
    await expect(composer).toBeEnabled()
    await composer.fill('Continue the earlier conversation')
    await composer.press('Enter')
    await expect(view.getByTestId('pi-transcript')).toContainText('Continued with the earlier conversation.', { timeout: E2E_TIMEOUT_45000_MS })
    const resumedChats = JSON.parse(await fs.readFile(path.join(workspace, '.cooperate/chats.json'), 'utf8'))
    expect(resumedChats.chats.find((row: { id: string }) => row.id === chat.chatId).sessionFile).toBe(sessionFile)
    const after = await fs.readFile(transcriptFile, 'utf8')
    expect(after.startsWith(before)).toBe(true)
    expect(after).toContain('Continue the earlier conversation')
  })
})
