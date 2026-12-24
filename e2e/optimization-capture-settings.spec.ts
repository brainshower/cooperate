// Optimization capture settings — Phase 24a (REQ-001, REQ-002, REQ-003, REQ-004, REQ-010, REQ-012, REQ-033, REQ-034, REQ-035)
// Test Plan: optimization-capture §4.10.0
// Each test uses a hidden app instance and a disposable folder. The native folder dialog is stubbed.
import { expect, test, type ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { closeApp, launchApp } from './fixtures/electron-app'
import { BRAND } from '../src/shared/brand'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication
let scratch: string
let journal: string
let testHome: string

async function chooseFolder(file: string | null) {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async (_parent, options) => {
      Reflect.set(globalThis, 'testJournalPickerDefault', options?.defaultPath)
      return { canceled: folder === null, filePaths: folder === null ? [] : [folder] }
    }) as typeof dialog.showOpenDialog
  }, file)
}

async function eventsOnDisk() {
  const runs = path.join(journal, 'runs')
  const days = await readdir(runs).catch(() => [])
  return (await Promise.all(days.map(async day => {
    const dir = path.join(runs, day)
    const names = await readdir(dir)
    return Promise.all(names.map(file => readFile(path.join(dir, file), 'utf8')))
  }))).flat().flatMap(text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind: string }))
}

test.beforeEach(async () => {
  scratch = makeTestTemp('e2e-journal-')
  journal = path.join(scratch, 'journal')
  testHome = path.join(scratch, 'home')
  await mkdir(journal)
  await mkdir(testHome)
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  await rm(scratch, { force: true, recursive: true })
})

test('T-E-24.1.01 cancel leaves capture off and choosing a folder starts the journal', async () => {
  const launched = await launchApp({ homeDir: testHome, env: { CATE_E2E_JOURNAL_ROOT: scratch, CATE_E2E_COMPUTER_NAME: 'Test Computer', PI_OFFLINE: '1' } })
  app = launched.electronApp
  const page = launched.mainWindow
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
  const capture = page.getByRole('switch', { name: 'Optimization capture' })

  await test.step('Cancel the first folder picker', async () => {
    await chooseFolder(null)
    await capture.click()
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'testJournalPickerDefault')))
      .toBe(path.join(testHome, BRAND.name + ' Harness Journal'))
    await expect(capture).not.toBeChecked()
    expect(await readdir(journal)).toEqual([])
  })

  await test.step('Confirm a disposable journal folder', async () => {
    await chooseFolder(journal)
    await capture.click()
    await expect(capture).toBeChecked()
    await expect(page.getByRole('status').filter({ hasText: 'Recording' })).toBeVisible()
    await expect(page.getByText('Nothing yet', { exact: true })).toBeVisible()
    expect(await readFile(path.join(journal, 'README.md'), 'utf8')).toContain('Schema version 1')
    expect(await readFile(path.join(journal, 'schema', 'events.schema.json'), 'utf8')).toContain('run.start')
    expect((await eventsOnDisk())[0]?.kind).toBe('run.start')
  })
})

test('T-E-24.1.02 journal folder notes reflect the selected workspace and git repository', async () => {
  const workspace = path.join(scratch, 'Synthetic workspace')
  const workspaceJournal = path.join(workspace, 'journal')
  const repository = path.join(scratch, 'repository')
  const synced = path.join(testHome, 'Dropbox', 'synthetic-journal')
  await Promise.all([mkdir(workspaceJournal, { recursive: true }), mkdir(repository), mkdir(synced, { recursive: true })])
  execFileSync('git', ['init', '--quiet', repository])
  execFileSync('git', ['-C', repository, 'remote', 'add', 'origin', 'https://example.invalid/synthetic.git'])
  const launched = await launchApp({ homeDir: testHome, env: { CATE_E2E_JOURNAL_ROOT: scratch, CATE_E2E_COMPUTER_NAME: 'Test Computer', PI_OFFLINE: '1' } })
  app = launched.electronApp
  const page = launched.mainWindow
  const open = page.evaluate(folder => window.__cateE2E!.setWorkspaceRoot(folder), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click()
  expect(await open).toBe(true)
  const details = page.locator('[data-anchor="optimization-capture-folder"]')
  const note = page.locator('.settings-capture-folder-note')

  await test.step('Warn that agents can access a journal inside the open workspace', async () => {
    await chooseFolder(workspaceJournal)
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
    await page.getByRole('switch', { name: 'Optimization capture', exact: true }).click()
    await expect(note).toContainText('This folder is inside the workspace Synthetic workspace')
    await expect(note).toHaveCount(1)
  })

  await test.step('Show the git remote note when the journal is in a repository with a remote', async () => {
    await chooseFolder(repository)
    await details.getByRole('button', { name: 'Change…' }).click()
    await expect(note).toContainText('This folder is in a git repository with a remote.')
    await expect(note).toHaveCount(1)
  })

  await test.step('Warn about the journal in a synthetic cloud-sync folder', async () => {
    await chooseFolder(synced)
    await details.getByRole('button', { name: 'Change…' }).click()
    await expect(note).toContainText('This folder is synced by Dropbox.')
    await expect(note).toHaveCount(1)
  })

  await test.step('Show no folder note for the plain journal folder', async () => {
    await chooseFolder(journal)
    await details.getByRole('button', { name: 'Change…' }).click()
    await expect(details).toContainText(journal)
    await expect(note).toHaveCount(0)
  })
})

test('T-E-24.1.03 a missing journal folder pauses capture and restoring it records the gap', async () => {
  const launched = await launchApp({ homeDir: testHome, env: { CATE_E2E_JOURNAL_ROOT: scratch, CATE_E2E_COMPUTER_NAME: 'Test Computer', PI_OFFLINE: '1' } })
  app = launched.electronApp
  const page = launched.mainWindow
  const displaced = path.join(scratch, 'displaced')
  await chooseFolder(journal)
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
  await page.getByRole('switch', { name: 'Optimization capture' }).click()
  const recording = page.getByRole('status').filter({ hasText: 'Recording' })
  await expect(recording).toBeVisible()

  await test.step('Make the journal folder unavailable', async () => {
    await rename(journal, displaced)
    await expect(page.getByRole('status').filter({ hasText: 'Paused: folder not available' })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('Capture is paused: the journal folder is not available.', { exact: true })).toBeVisible()
    await expect(page.getByText(/For developers improving/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Reveal in|Open Containing Folder/ })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Clear journal…' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Change…' })).toBeEnabled()
    expect(await readdir(scratch)).not.toContain('journal')
  })

  await test.step('Restore the folder', async () => {
    await rename(displaced, journal)
    await expect(recording).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText(/For developers improving/)).toBeVisible()
    await expect.poll(async () => (await eventsOnDisk()).some(event => event.kind === 'journal.gap')).toBe(true)
  })
})


test('T-E-24.1.04 statistics match the captured turn and Clear removes the journal data only after confirmation', async () => {
  test.setTimeout(120_000)
  const userData = path.join(scratch, 'profile')
  const workspace = path.join(scratch, 'workspace')
  await mkdir(userData)
  await mkdir(workspace)
  const launched = await launchApp({
    homeDir: testHome, userDataDir: userData,
    env: { CATE_E2E_JOURNAL_ROOT: scratch, CATE_E2E_COMPUTER_NAME: 'Test Computer', PI_OFFLINE: '1' },
  })
  app = launched.electronApp
  const page = launched.mainWindow

  await test.step('Start capture and run a synthetic agent turn with one failed tool call', async () => {
    const open = page.evaluate(folder => window.__cateE2E!.setWorkspaceRoot(folder), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click()
    expect(await open).toBe(true)
    await installFauxResponder({ workspace, userData, page, app }, `context => context.messages.some(message => message.role === 'toolResult')
      ? fauxAssistantMessage('Synthetic turn complete.')
      : fauxAssistantMessage([fauxToolCall('read', { path: 'missing-synthetic-file.md' }, { id: 'capture-tool-call' })])`)
    await chooseFolder(journal)
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
    await page.getByRole('switch', { name: 'Optimization capture', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Recording' })).toBeVisible()
    await page.keyboard.press('Escape')
    const chat = await startPiPanel({ workspace, userData, page, app }, { x: 260, y: 160 }, 'Try the missing synthetic file')
    await expect(chat.surface.getByText('Synthetic turn complete.', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await eventsOnDisk()).map(event => event.kind)).toContain('agent.tool.error')
  })

  await test.step('View statistics and compare the counts with the journal indexes', async () => {
    const index = path.join(journal, 'index')
    // The writer refreshes its indexes once a minute. Wait for the captured
    // error to be indexed so the UI and assertions read the same snapshot.
    await expect.poll(async () => (await readFile(path.join(index, 'runs.jsonl'), 'utf8')).trim().split('\n')
      .filter(Boolean).some(line => (JSON.parse(line) as { toolErrors: number }).toolErrors === 1),
    { message: 'the journal has indexed the tool error', timeout: 65_000 }).toBe(true)
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
    await page.getByRole('button', { name: 'View statistics' }).click({ timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Hide statistics' })).toHaveAttribute('aria-expanded', 'true')
    const tile = (label: string) => page.locator('.settings-capture-tile').filter({ has: page.getByText(label, { exact: true }) }).locator('strong')
    await expect(tile('Tool errors')).toHaveText('1')
    const sessions = (await readFile(path.join(index, 'sessions.jsonl'), 'utf8')).trim().split('\n')
    const runs = (await readFile(path.join(index, 'runs.jsonl'), 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line) as { events: number; toolErrors: number })
    await expect(tile('Agent sessions')).toHaveText(String(sessions.length))
    await expect(tile('Events')).toHaveText(String(runs.reduce((sum, run) => sum + run.events, 0)))
    await expect(tile('Tool errors')).toHaveText(String(runs.reduce((sum, run) => sum + run.toolErrors, 0)))
  })

  await test.step('Cancel keeps the agent records and confirming Clear removes them while capture stays on', async () => {
    const clear = page.getByRole('button', { name: 'Clear journal…' })
    await clear.click()
    const confirm = page.getByRole('dialog', { name: 'Clear the journal?' })
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    expect((await eventsOnDisk()).map(event => event.kind)).toContain('agent.tool.error')
    await clear.click()
    await confirm.getByRole('button', { name: 'Clear journal', exact: true }).click()
    await expect(page.getByText('Nothing yet', { exact: true })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Recording' })).toBeVisible()
    expect((await eventsOnDisk()).map(event => event.kind)).not.toContain('agent.tool.error')
  })
})
