// Workspace Configuration — grid style, corrupt-config recovery, a missing folder,
// per-workspace outside images, and the Claude Code status file — Phase 17
// (REQ-021, REQ-022, REQ-024, REQ-028, REQ-031)
// Test Plan: settings-reorg §4.3
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchApp, closeApp, seedTerminal, type LaunchResult } from './fixtures/electron-app'
import { readyTerminal } from './fixtures/workspace-cli-terminal'
import { openInstead } from './fixtures/workspace-switch'
import { makeTestTemp } from '../src/test/testTempFolder'

// T-E-012 renames the workspace folder, so it runs in its own app.
test.describe('missing workspace folder', () => {
let app: LaunchResult, temp: string, workspaceId: string
const open = async (screen: 'global' | 'workspace', section?: string, anchor?: string) => {
  await app.mainWindow.evaluate(({ screen, section, anchor, workspaceId }) => window.__cateE2E!.openSettings(screen === 'global' ? { screen, section: section as never, anchor } : { screen, section: section as never, anchor, workspaceId }), { screen, section, anchor, workspaceId })
}

test.beforeAll(async () => {
  temp = makeTestTemp('settings-reorg-')
  const project = path.join(temp, 'project'), home = path.join(temp, 'home')
  await fs.mkdir(project); await fs.mkdir(home)
  app = await launchApp({ env: { CATE_E2E_SKILLS_HOME: home, PI_OFFLINE: '1' } })
  await expect.poll(() => app.mainWindow.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60000 }).toMatchObject({ phase: 'connected' })
  const opening = app.mainWindow.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), project)
  await app.mainWindow.getByRole('button', { name: 'Trust and open', exact: true }).click({ timeout: 10000 }).catch(() => {})
  expect(await opening).toBe(true)
  workspaceId = await app.mainWindow.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
})

test.afterAll(async () => { if (app) await closeApp(app.electronApp); if (temp) await fs.rm(temp, { recursive: true, force: true }) })

test('T-E-012 a missing workspace folder disables controls and reports its path', async () => {
  const page = app.mainWindow, project = path.join(temp, 'project'), moved = path.join(temp, 'moved')
  await page.evaluate(() => window.__cateE2E!.closeSettings())
  // Let the workspace finish setting up first: a write still in flight would recreate the moved folder.
  await expect.poll(async () => {
    const files = await fs.readdir(path.join(project, '.cooperate')).catch(() => [] as string[])
    return files.includes('session.json') && files.includes('skills.json') && !files.some(name => name.endsWith('.tmp'))
  }, { timeout: 30000 }).toBe(true)
  await fs.rename(project, moved)
  try {
    await open('workspace', 'voice')
    const rootPath = await page.evaluate(id => window.__cateE2E!.workspaceList().find(w => w.id === id)?.rootPath, workspaceId)
    expect(rootPath).toBeTruthy()
    await expect(page.locator('[role=dialog]')).toContainText(`Can't find ${rootPath}.`)
    await expect(page.locator('[data-anchor="keep-a-voice-log"] [role="switch"]')).toBeDisabled()
  } finally { await fs.rm(project, { recursive: true, force: true }); await fs.rename(moved, project) }
})

})

type App = LaunchResult & { temp: string; roots: string[] }

/** An isolated profile and home, plus one empty folder per name for workspaces. */
async function launchWithFolders(names: string[], env: Record<string, string> = {}): Promise<App> {
  const temp = await fs.realpath(makeTestTemp('workspace-config-'))
  const home = path.join(temp, 'home'), userData = path.join(temp, 'userData')
  await fs.mkdir(home); await fs.mkdir(userData)
  const roots = names.map(name => path.join(temp, name))
  for (const root of roots) await fs.mkdir(root)
  const app = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1', CATE_E2E_SKILLS_HOME: home, ...env } })
  await expect.poll(() => app.mainWindow.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60000 })
    .toMatchObject({ phase: 'connected' })
  return { ...app, temp, roots }
}

/** Give the selected workspace (or a new one called `name`) a folder, through the trust prompt. */
async function openFolder(page: LaunchResult['mainWindow'], root: string, name?: string): Promise<string> {
  await page.evaluate(() => window.__cateE2E!.closeSettings())
  if (name) {
    const id = await page.evaluate(name => window.__cateE2E!.addWorkspace(name), name)
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), id)
  }
  const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), root)
  await page.getByRole('button', { name: 'Trust and open', exact: true }).click({ timeout: 10000 }).catch(() => {})
  expect(await opening).toBe(true)
  return page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
}

async function closeWithFolders(app: App): Promise<void> {
  await closeApp(app.electronApp)
  await fs.rm(app.temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

/** Open a canvas panel and move it into its own window; returns the panel id and that window. */
async function detachedCanvas(app: App): Promise<{ canvasId: string; dock: LaunchResult['mainWindow'] }> {
  const page = app.mainWindow
  const before = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
  await page.evaluate(point => window.__cateE2E!.createCanvasPanel(point), { x: 260, y: 200 })
  let canvasId = ''
  await expect.poll(async () => {
    const after = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
    return (canvasId = after.find(id => !before.includes(id)) ?? '')
  }).not.toBe('')
  await expect(page.locator(`[data-canvas-panel-id="${canvasId}"]`)).toBeVisible()
  const existing = new Set(app.electronApp.windows())
  expect(await page.evaluate(id => window.__cateE2E!.detachPanel(id), canvasId)).toBe(true)
  const isDock = (window: LaunchResult['mainWindow']) => !existing.has(window) && window.url().includes('type=dock')
  await expect.poll(() => app.electronApp.windows().some(isDock), { timeout: 15000 }).toBe(true)
  const dock = app.electronApp.windows().find(isDock)!
  await dock.waitForFunction(() => window.__cateE2E?.ready === true)
  await expect(dock.locator(`[data-canvas-panel-id="${canvasId}"]`)).toBeVisible()
  return { canvasId, dock }
}

/** The grid each canvas under `scope` draws: 'lines' or 'dots' per grid layer found. */
function gridStyles(page: LaunchResult['mainWindow'], scope = '[data-canvas-panel-id]'): Promise<string[]> {
  return page.evaluate(scope => [...document.querySelectorAll<HTMLElement>(`${scope} div`)]
    .map(element => element.style.backgroundImage)
    .filter(image => image.includes('--grid-line') || image.includes('--grid-dot'))
    .map(image => (image.includes('--grid-dot') ? 'dots' : 'lines')), scope)
}

test('T-E-010 the grid style is saved in the workspace file, and a hand edit '
  + 'updates the canvas and a second window of the workspace', async () => {
  const app = await launchWithFolders(['project'])
  try {
    const page = app.mainWindow, root = app.roots[0]
    const workspaceId = await openFolder(page, root)
    const { dock } = await detachedCanvas(app)
    await expect.poll(() => gridStyles(page)).toEqual(['lines'])
    await expect.poll(() => gridStyles(dock)).toEqual(['lines'])
    await page.evaluate(
      workspaceId => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId, section: 'appearance' }),
      workspaceId,
    )
    await page.getByRole('radio', { name: 'Dots', exact: true }).click()
    const file = path.join(root, '.cooperate/workspace-config.json')
    await expect.poll(async () => JSON.parse(await fs.readFile(file, 'utf8').catch(() => '{}')).appearance?.gridStyle)
      .toBe('dots')
    await page.evaluate(() => window.__cateE2E!.closeSettings())
    await expect.poll(() => gridStyles(page)).toEqual(['dots'])
    await expect.poll(() => gridStyles(dock)).toEqual(['dots'])
    // Edit the file by hand, as a person in another editor would.
    const saved = JSON.parse(await fs.readFile(file, 'utf8'))
    await fs.writeFile(file, JSON.stringify({ ...saved, appearance: { ...saved.appearance, gridStyle: 'lines' } }))
    await expect.poll(() => gridStyles(page), { timeout: 10000 }).toEqual(['lines'])
    await expect.poll(() => gridStyles(dock), { timeout: 10000 }).toEqual(['lines'])
  } finally { await closeWithFolders(app) }
})

test('T-E-011 a corrupt config file at launch shows the banner, '
  + 'is kept aside as .corrupt-<ts>, and defaults apply', async () => {
  const temp = await fs.realpath(makeTestTemp('config-corrupt-'))
  const project = path.join(temp, 'project'), userData = path.join(temp, 'userData')
  await fs.mkdir(path.join(project, '.cooperate'), { recursive: true }); await fs.mkdir(userData)
  await fs.writeFile(path.join(project, '.cooperate/workspace-config.json'), '{"appearance":{"gridStyle":"dots"')
  const { electronApp, mainWindow: page } = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  try {
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60000 })
      .toMatchObject({ phase: 'connected' })
    const workspaceId = await openFolder(page, project)
    let kept = ''
    await expect.poll(async () => {
      kept = (await fs.readdir(path.join(project, '.cooperate')))
        .find(file => /^workspace-config\.json\.corrupt-.+/.test(file)) ?? ''
      return kept
    }).not.toBe('')
    await page.evaluate(
      workspaceId => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId, section: 'appearance' }),
      workspaceId,
    )
    await expect(page.locator('[role=dialog]')).toContainText(
      `This workspace's configuration file couldn't be read, so defaults are in use. The old file was kept as ${kept}.`,
    )
    await expect(page.getByRole('radio', { name: 'Grid lines', exact: true })).toHaveAttribute('aria-checked', 'true')
    await page.evaluate(() => window.__cateE2E!.closeSettings())
    await expect.poll(() => gridStyles(page)).toEqual(['lines'])
    expect(await fs.readFile(path.join(project, '.cooperate', kept), 'utf8')).toBe('{"appearance":{"gridStyle":"dots"')
  } finally {
    await closeApp(electronApp)
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

/** A valid 1×1 PNG with `tag` after its end chunk, so each image's bytes and data URL differ. */
function taggedPng(tag: string): Buffer {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
  return Buffer.concat([Buffer.from(png, 'base64'), Buffer.from(tag)])
}

/** How many layers under `scope` draw exactly this image. */
function imageLayers(page: LaunchResult['mainWindow'], bytes: Buffer, scope: string): Promise<number> {
  const url = `data:image/png;base64,${bytes.toString('base64')}`
  return page.evaluate(({ url, scope }) => [...document.querySelectorAll<HTMLElement>(`${scope} div`)]
    .filter(element => element.style.backgroundImage.includes(url)).length, { url, scope })
}

test('T-E-014 two workspaces keep their own outside images; a nested canvas '
  + "and a detached window draw their workspace's background", async () => {
  const app = await launchWithFolders(['alpha', 'beta', 'pictures'])
  try {
    const page = app.mainWindow, [alpha, beta, pictures] = app.roots
    const images = { alpha: taggedPng('alpha'), beta: taggedPng('beta'), later: taggedPng('later') }
    for (const [name, bytes] of Object.entries(images)) await fs.writeFile(path.join(pictures, `${name}.png`), bytes)
    const backgrounds = path.join(app.temp, 'userData/canvas-backgrounds')
    const savedImage = async (root: string) => JSON.parse(
      await fs.readFile(path.join(root, '.cooperate/workspace-config.json'), 'utf8').catch(() => '{}'),
    ).appearance?.backgroundImage as string | undefined
    const chooseImage = async (workspaceId: string, file: string) => {
      await app.electronApp.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      }, file)
      await page.evaluate(
        workspaceId => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId, section: 'appearance' }),
        workspaceId,
      )
      await page.locator('[data-anchor="background-image"]').getByRole('button', { name: 'Choose image…' }).first().click({ timeout: 10000 })
    }
    const alphaId = await openFolder(page, alpha)
    await chooseImage(alphaId, path.join(pictures, 'alpha.png'))
    await expect.poll(() => savedImage(alpha)).toMatch(/canvas-backgrounds/)
    const alphaCopy = (await savedImage(alpha))!
    await page.evaluate(() => window.__cateE2E!.closeSettings())
    const betaId = await openInstead(page, beta, { name: 'Beta' })
    await chooseImage(betaId, path.join(pictures, 'beta.png'))
    await expect.poll(() => savedImage(beta)).toMatch(/canvas-backgrounds/)
    const betaCopy = (await savedImage(beta))!
    expect(betaCopy).not.toBe(alphaCopy)
    // Changing Alpha's image leaves Beta's copy in place.
    await page.evaluate(() => window.__cateE2E!.closeSettings())
    await openInstead(page, alpha, { id: alphaId })
    await chooseImage(alphaId, path.join(pictures, 'later.png'))
    await expect.poll(() => savedImage(alpha)).not.toBe(alphaCopy)
    expect(await fs.readFile(betaCopy)).toEqual(images.beta)
    expect((await fs.readdir(backgrounds)).map(file => path.join(backgrounds, file))).toContain(betaCopy)
    expect(await savedImage(beta)).toBe(betaCopy)
    await page.evaluate(() => window.__cateE2E!.closeSettings())
    // Alpha's nested canvas and its detached window draw Alpha's image, never Beta's.
    const { canvasId, dock } = await detachedCanvas(app)
    const nested = `[data-canvas-panel-id="${canvasId}"]`
    await expect.poll(() => imageLayers(dock, images.later, nested)).toBe(1)
    expect(await imageLayers(dock, images.beta, nested)).toBe(0)
    await expect.poll(() => imageLayers(page, images.later, '[data-canvas-panel-id]')).toBeGreaterThan(0)
    const before = await page.evaluate(() => {
      const ids = window.__cateE2E!.panelIdsOfType('canvas')
      window.__cateE2E!.createCanvasPanel({ x: 700, y: 200 })
      return ids
    })
    let inPlace = ''
    await expect.poll(async () => {
      const after = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
      return (inPlace = after.find(id => !before.includes(id)) ?? '')
    }).not.toBe('')
    await expect.poll(() => imageLayers(page, images.later, `[data-canvas-panel-id="${inPlace}"]`)).toBe(1)
    expect(await imageLayers(page, images.beta, `[data-canvas-panel-id="${inPlace}"]`)).toBe(0)
    // Beta's own canvas draws Beta's image.
    await openInstead(page, beta, { id: betaId })
    await expect.poll(() => imageLayers(page, images.beta, '[data-canvas-panel-id]')).toBeGreaterThan(0)
  } finally { await closeWithFolders(app) }
})

test('T-E-017 with Claude Code Off a new terminal leaves no status file CoOperate added '
  + 'and the missing-status notice does not show', async () => {
  test.setTimeout(180_000)
  const app = await launchWithFolders(['project', 'bin'], { ZDOTDIR: '/tmp/emptyzdot' })
  try {
    const page = app.mainWindow, [root, bin] = app.roots
    // A stand-in `claude` process: the activity scan names it by its executable's name.
    const claude = path.join(bin, 'claude')
    await fs.symlink('/bin/sleep', claude)
    await fs.mkdir(path.join(root, '.claude'))
    const workspaceId = await openFolder(page, root)
    const configFile = path.join(root, '.cooperate/workspace-config.json')
    const statusFile = path.join(root, '.claude/settings.local.json')
    const ourStatusFile = () => fs.readFile(statusFile, 'utf8').then(text => text.includes('cooperate-hook'), () => false)
    const setClaudeCode = async (mode: 'Auto' | 'On' | 'Off') => {
      await page.evaluate(
        workspaceId => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId, section: 'terminal-agents' }),
        workspaceId,
      )
      await page.locator('[data-anchor="claude-code"]').getByRole('radio', { name: mode, exact: true }).click()
      await expect.poll(async () => JSON.parse(await fs.readFile(configFile, 'utf8').catch(() => '{}'))
        .terminalAgents?.status?.['claude-code']).toBe(mode.toLowerCase())
      await page.evaluate(() => window.__cateE2E!.closeSettings())
    }
    // On: a terminal makes CoOperate add its status file.
    await setClaudeCode('On')
    await readyTerminal(page, seedTerminal, { x: 80, y: 80 })
    await expect.poll(ourStatusFile, { timeout: 20000 }).toBe(true)
    // Off: the next terminal removes it and adds none.
    await setClaudeCode('Off')
    const terminal = await readyTerminal(page, seedTerminal, { x: 520, y: 80 })
    await expect.poll(ourStatusFile, { timeout: 20000 }).toBe(false)
    expect(await page.evaluate(
      ({ nodeId, command }) => window.__cateE2E!.writeTerminal(nodeId, command),
      { nodeId: terminal, command: `'${claude}' 600\r` },
    )).toBe(true)
    const notice = page.locator(`[data-node-id="${terminal}"] [data-terminal-setup-notice]`)
    // Give the activity scan time to see the running `claude` before checking the notice is absent.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- negative-over-time wait: confirming the missing-status notice did NOT appear has no completion signal; the fixed pause lets the activity scan run before the absence is asserted.
    await page.waitForTimeout(4000)
    await expect(notice).toHaveCount(0)
    // Control: with Auto the same running process gets the notice, since no status file exists.
    await setClaudeCode('Auto')
    await expect(notice).toBeVisible({ timeout: 20000 })
    await expect(notice).toContainText("Claude Code isn't reporting its status in this workspace.")
    await setClaudeCode('Off')
    await expect(notice).toHaveCount(0)
    await readyTerminal(page, seedTerminal, { x: 80, y: 420 })
    // eslint-disable-next-line playwright/no-wait-for-timeout -- negative-over-time wait: a fresh terminal with Claude Code Off must NOT create a status file; the fixed pause gives any (wrong) write time to land before the absence is asserted.
    await page.waitForTimeout(1000)
    expect(await ourStatusFile()).toBe(false)
  } finally { await closeWithFolders(app) }
})
