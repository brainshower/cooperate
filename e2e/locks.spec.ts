// Locks — two real actor terminals acquire, wait and hand off — Phase 5.1 (REQ-001, REQ-002, REQ-003)
// Test Plan: phase-5-multi-agent-research §4.1
import { expect, test } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { closeApp, launchApp } from './fixtures/electron-app'
import { cate, readyActorTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import type { Lock } from '../src/shared/locks'
import { makeTestTemp } from '../src/test/testTempFolder'

test('T-E-5.1.01 two actor terminals hand off a waiting lock and main lockState observes it', async () => {
  const userData = makeTestTemp('lock-userdata-')
  const workspace = realpathSync(makeTestTemp('lock-workspace-'))
  const bin = path.join(workspace, '.e2e-bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec /bin/sh -i\n')
  chmodSync(path.join(bin, 'claude'), 0o755)
  const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, env: {
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, ZDOTDIR: '/tmp/emptyzdot', CATE_E2E_AGENT_SHELL: '1', PI_OFFLINE: '1',
  } })
  try {
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
    const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    const a = await readyActorTerminal(page, { x: 100, y: 100 })
    const b = await readyActorTerminal(page, { x: 100, y: 500 })
    const first = JSON.parse(await runCate(page, a, 'lock', 'acquire', 'card:x')) as { lock: Lock }
    const lockState = () => app.evaluate(() => {
      const bridge = (globalThis as typeof globalThis & { __cateE2E: { lockState(): Lock[] } }).__cateE2E
      return bridge.lockState().filter((lock) => lock.resource === 'card:x')
    })
    const waiting = runInCateTerminal(page, b, cate('lock', 'acquire', 'card:x', '--wait', '20'), 25_000)
    await expect.poll(lockState).toMatchObject([{ id: first.lock.id, waiters: [{ actorId: expect.any(String) }] }])
    const waiterActor = (await lockState())[0].waiters[0].actorId
    expect(await runCate(page, a, 'lock', 'release', first.lock.id)).toBe('{"ok":true}')
    const result = await waiting
    expect(result.code, result.output).toBe(0)
    const acquired = JSON.parse(result.output) as { lock: Lock }
    expect(acquired.lock.holderActorId).toBe(waiterActor)
    expect(acquired.lock.id).not.toBe(first.lock.id)
    expect(await lockState()).toMatchObject([{ id: acquired.lock.id, waiters: [] }])
    await runCate(page, b, 'lock', 'release', acquired.lock.id)
    expect(await lockState()).toEqual([])
  } finally {
    await closeApp(app)
    for (const directory of [userData, workspace]) rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
