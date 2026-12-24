// Actor lifecycle — startup, activity overrides and ending terminal agents — Phase 2.5 (REQ-042, REQ-043, REQ-045, REQ-046, REQ-051, REQ-056)
// Test Plan: phase-2-actors-and-ownership §4.5
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { closeApp, launchApp } from './fixtures/electron-app'
import { cate, readyActorTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { makeTestTemp } from '../src/test/testTempFolder'


interface Fixture {
  app: ElectronApplication
  page: Page
  terminal: string
  userData: string
  workspace: string
}

async function fixture(): Promise<Fixture> {
  const userData = makeTestTemp('lifecycle-userdata-')
  const workspace = realpathSync(makeTestTemp('lifecycle-workspace-'))
  const bin = path.join(workspace, '.e2e-bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec /bin/sh -i\n')
  chmodSync(path.join(bin, 'claude'), 0o755)
  const { electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: userData,
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, CATE_E2E_AGENT_SHELL: '1' },
  })
  try {
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), {
      timeout: 60_000,
    }).toMatchObject({ phase: 'connected' })
    const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    const terminal = await readyActorTerminal(page, { x: 120, y: 120 })
    return { app, page, terminal, userData, workspace }
  } catch (error) {
    await cleanup({ app, page, terminal: '', userData, workspace })
    throw error
  }
}

async function cleanup(value: Fixture): Promise<void> {
  await closeApp(value.app)
  rmSync(value.userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  rmSync(value.workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

test('T-E-2.5.01 agent-created panel is visible, owned, and destroyed by its close', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  try {
    const created = JSON.parse(await runCate(
      f.page, f.terminal, 'browser', 'open', 'data:text/html,<main>lifecycle</main>', '--json',
    )) as { panelId: string }
    await expect.poll(() => f.page.evaluate(
      (id) => window.__cateE2E!.panelIdentity(id), created.panelId,
    )).toMatchObject({ owner: expect.stringMatching(/^agent:/) })

    await runCate(f.page, f.terminal, 'browser', 'close', '--panel', created.panelId)
    await expect.poll(() => f.page.evaluate(
      (id) => window.__cateE2E!.nodeForPanel(id), created.panelId,
    )).toBeNull()
  } finally {
    await cleanup(f)
  }
})

test('T-E-2.5.02 human force-release preserves panel identity and history while clearing owner', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  try {
    const actor = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'whoami', '--json')) as { id: string }
    const created = JSON.parse(await runCate(
      f.page, f.terminal, 'browser', 'open',
      'data:text/html,<title>Keep</title><main>preserved</main>', '--name', 'keep-me', '--json',
    )) as { panelId: string }
    await runCate(f.page, f.terminal, 'panel', 'rename', created.panelId, 'kept-name')
    const before = await f.page.evaluate((id) => window.__cateE2E!.panelIdentity(id), created.panelId)
    const historyBefore = JSON.parse(await runCate(
      f.page, f.terminal, 'panel', 'history', created.panelId, '--json',
    )) as unknown[]
    const agentOverride = await runInCateTerminal(
      f.page, f.terminal, cate('panel', 'force-release', created.panelId, '--force'),
    )
    expect(agentOverride.code).toBe(1)
    expect(agentOverride.output).toContain('first-party-only')
    await f.page.evaluate((id) => window.__cateE2E!.actorActivitySet(id, 'idle'), actor.id)

    expect(await f.page.evaluate(
      (panelId) => window.__cateE2E!.forceReleasePanel(panelId), created.panelId,
    )).toEqual({ ok: true })
    await expect.poll(() => f.page.evaluate(
      (id) => window.__cateE2E!.panelIdentity(id), created.panelId,
    )).toMatchObject({ name: 'kept-name', owner: null, creatorActorId: before!.creatorActorId })
    const historyAfter = JSON.parse(await runCate(
      f.page, f.terminal, 'panel', 'history', created.panelId, '--json',
    )) as Array<Record<string, unknown>>
    expect(historyAfter.slice(0, -1)).toEqual(historyBefore)
    expect(historyAfter.at(-1)).toMatchObject({ kind: 'ownership-change', action: 'force-released', previousOwner: actor.id, nextOwner: null })
  } finally {
    await cleanup(f)
  }
})

test('T-E-2.5.03 human UI close prompts for an active holder and cancel preserves the panel', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  try {
    const actor = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'whoami', '--json')) as { id: string, displayName: string }
    const created = JSON.parse(await runCate(
      f.page, f.terminal, 'browser', 'open', 'data:text/html,<main>do not close</main>', '--json',
    )) as { panelId: string }
    await f.page.evaluate((id) => window.__cateE2E!.actorActivitySet(id, 'active'), actor.id)

    // The prompt is a native dialog (src/main/ipc/actors.ts), unreadable through the
    // page: record what main would show it and answer Cancel, as quitCleanly answers quit.
    await f.app.evaluate(({ dialog }) => {
      const state = globalThis as unknown as { __closeDialogs?: Array<Record<string, unknown>> }
      state.__closeDialogs = []
      dialog.showMessageBox = (async (...args: unknown[]) => {
        state.__closeDialogs!.push(args.at(-1) as Record<string, unknown>)
        return { response: 0, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })

    const decision = await f.page.evaluate(
      (panelId) => window.electronAPI.actorConfirmPanelClose(
        window.__cateE2E!.panelIdentity(panelId) ? window.__cateE2E!.selectedWorkspaceId() : '',
        panelId,
      ),
      created.panelId,
    )
    expect(decision).toBe(false)

    const dialogs = await f.app.evaluate(() => (
      globalThis as unknown as { __closeDialogs?: Array<Record<string, unknown>> }
    ).__closeDialogs ?? [])
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]!.title).toBe('Interrupt active actor?')
    expect(dialogs[0]!.message).toContain(`Interrupt ${actor.displayName} (agent)?`)
    expect(dialogs[0]!.message).toContain('Activity: active')
    expect(dialogs[0]!.buttons).toEqual(['Cancel', 'Continue'])
    expect(await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), created.panelId)).not.toBeNull()
  } finally {
    await cleanup(f)
  }
})

test('T-E-2.5.04 human UI termination ends the process while preserving its panel and buffer', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  try {
    const actor = JSON.parse(await runCate(
      f.page, f.terminal, 'agent', 'whoami', '--json',
    )) as { id: string }
    await runInCateTerminal(f.page, f.terminal, "printf 'termination-buffer-marker\\n'")
    await f.page.evaluate(() => window.__cateE2E!.actorConfirmResponseSet(true))

    const result = await f.page.evaluate(
      ({ workspaceId, actorId }) => window.electronAPI.actorTerminate(workspaceId, actorId),
      {
        workspaceId: await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId()),
        actorId: actor.id,
      },
    )

    expect(result).toMatchObject({ ok: true, actorId: actor.id, process: 'terminal' })
    await expect(f.page.locator(`[data-node-id="${f.terminal}"]`)).toHaveCount(1)
    await expect.poll(
      () => f.page.evaluate((id) => window.__cateE2E!.terminalText(id), f.terminal),
    ).toContain('[Process ended]')
    expect(await f.page.evaluate(
      (id) => window.__cateE2E!.terminalText(id), f.terminal,
    )).toContain('termination-buffer-marker')
  } finally {
    await cleanup(f)
  }
})
