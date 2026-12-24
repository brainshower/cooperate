// Isolated desktop quit and restore — git monitor, clean quit, session flush, relaunch — Phase: none, a smaller feature
// NO-TRACE: an end-to-end smoke path with no single requirement; it proves a plain folder can be
// git-init'd, an agent panel created, a clean quit (exit 0) flushes the session, and a relaunch
// restores the panel.
// The flush is proven by what it saves, not by a log line (the renderer's "Session flush save
// confirmed" line went with 102dcacf1): the panel is created just before the quit, before any
// autosave, so workspace.json holds it only if the quit asked the window to save and waited.
import { test, expect } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, existsSync, realpathSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { launchApp, closeApp, focusHiddenWindow } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

test('AUX-git-monitor-quit isolated desktop: plain folder, git init, agent panels, quit and restore', async () => {
  const root = makeTestTemp('quit-polling-check-')
  const userDataDir = path.join(root, 'user-data')
  mkdirSync(path.join(root, 'workspace'))
  const workspace = realpathSync(path.join(root, 'workspace'))
  let launched = await launchApp({ userDataDir, env: { NODE_ENV: 'development' } })
  let output = ''
  launched.electronApp.process().stdout?.on('data', chunk => { output += chunk })
  launched.electronApp.process().stderr?.on('data', chunk => { output += chunk })
  try {
    const page = launched.mainWindow
    const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 5000 }).catch(() => {})
    expect(await opened).toBe(true)
    await page.evaluate(() => window.electronAPI.settingsSet('warnBeforeQuit', false))
    await focusHiddenWindow(launched.electronApp, page)
    await expect.poll(() => launched.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())).toBe(true)
    let observedBranch = ''
    await page.exposeFunction('monitorBranchSeen', (branch: string) => { observedBranch = branch })
    await page.evaluate(() => window.electronAPI.onGitBranchUpdate((_workspaceId, branch) => { void (window as unknown as { monitorBranchSeen(branch: string): Promise<void> }).monitorBranchSeen(branch) }))
    await page.evaluate(root => window.electronAPI.gitMonitorStart(window.__cateE2E!.selectedWorkspaceId(), root), workspace)
    // Give the monitor time to poll the workspace once before asserting no poll failed; no "first
    // poll done" signal is exposed, so this is a fixed wait — the branch-update poll below is the
    // real proof the monitor works.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- first-poll wait, no signal exposed
    await page.waitForTimeout(2500)
    expect(output).not.toContain('git monitor poll failed')
    execFileSync('git', ['-C', workspace, 'init', '-b', 'smoke-branch'])
    await expect.poll(() => observedBranch, { timeout: 15000 }).toBe('smoke-branch')
    const panelId = await page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 100, y: 100 }))
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId === id), panelId)).toBe(true)
    // Quit at once: the panel is newer than the last autosave (500 ms idle), so only the quit's
    // session flush can put it in workspace.json.
    const child = launched.electronApp.process()
    await launched.electronApp.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) })
    await expect.poll(() => child.exitCode, { timeout: 10000 }).toBe(0)
    expect(output).not.toMatch(/\[chat-event\] (close|end):|Runtime disposed|No runtime registered|git monitor poll failed/)
    expect(existsSync(path.join(workspace, '.cooperate', 'session.json'))).toBe(true)
    const saved = readFileSync(path.join(workspace, '.cooperate', 'workspace.json'), 'utf8')
    expect(saved).toContain(panelId)
    launched = await launchApp({ userDataDir, env: { NODE_ENV: 'development' } })
    await expect.poll(() => launched.mainWindow.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId === id), panelId), { timeout: 15000 }).toBe(true)
  } finally {
    // closeApp is safe on an already-exited app (it returns early), so no guard is needed.
    await closeApp(launched.electronApp)
    rmSync(root, { recursive: true, force: true })
  }
})
