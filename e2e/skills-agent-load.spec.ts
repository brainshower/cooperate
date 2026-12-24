// Workspace Skills — which skills a chat loads: the settings file at launch, workspace and Global switches, and an idle chat picking up a skill — Phase 16 (REQ-003, REQ-005, REQ-019, REQ-032)
// Test Plan: workspace-skills §4.1.3, §4.3.8, §4.7.1
// Skills are real folders in the fixture workspace and home (skills-app.ts), and
// each chat is real Pi on the scripted provider (faux-pi.ts). What a chat loaded
// is read from its commands (`agentGetCommands`, `skill:<name>`).
// One app per test (skills fixture, closed in afterEach so a failure keeps its evidence).
import { test, expect } from '@playwright/test'
import path from 'node:path'
import fs from 'node:fs/promises'
import { launchSkillsApp } from './fixtures/skills-app'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'

let f: Awaited<ReturnType<typeof launchSkillsApp>>

test.beforeEach(async () => {
  f = await launchSkillsApp()
})

test.afterEach(async () => {
  await f?.close()
})

test('T-E-001 newly started chats load the selected set and idle chats pick up additions', { annotation: { type: 'covers', description: 'T-I-083' } }, async () => {
  const file = await f.skill(path.join(f.workspace, '.agents/skills'), 'demo')
  await installFauxResponder(
    f,
    '() => fauxAssistantMessage([fauxText("Ready")])',
  )
  const commands = (chatId: string) =>
    f.page.evaluate(
      (id) => window.electronAPI.agentGetCommands(`cate-direct:${id}`),
      chatId,
    )
  const settingsFile = path.join(f.workspace, '.cooperate/agent/settings.json')

  await test.step('a chat started with the skill on loads it, and the settings file lists its folder', async () => {
    const chat = await startPiPanel(f, { x: 200, y: 180 }, 'Say ready')
    await expect
      .poll(async () => (await commands(chat.chatId)).map((c) => c.name), {
        timeout: 20000,
      })
      .toContain('skill:demo')
    const settings = JSON.parse(await fs.readFile(settingsFile, 'utf8'))
    expect(settings.skills).toContain(path.join(f.workspace, '.agents/skills'))
  })

  const second = await test.step('switched off, the skill is excluded in the settings file and a new chat does not load it', async () => {
    const scan = await f.page.evaluate(
      (scope) => window.electronAPI.skillsScopeCheck(scope),
      f.scope,
    )
    expect(scan.ok).toBe(true)
    const changed = await f.page.evaluate(
      ({ scope, file }) =>
        window.electronAPI.skillsScopeChange(scope, {
          type: 'switch',
          filePath: file,
          enabled: false,
        }),
      { scope: f.scope, file },
    )
    expect(changed.ok).toBe(true)
    const chat = await startPiPanel(f, { x: 650, y: 180 }, 'Say ready')
    await expect(
      chat.surface.getByText('Ready', { exact: true }),
    ).toBeVisible({ timeout: 20000 })
    // The chat's commands are loaded once the always-on cooperate-cli skill is listed.
    await expect
      .poll(() => commands(chat.chatId), { timeout: 20000 })
      .toContainEqual(expect.objectContaining({ name: 'skill:cooperate-cli' }))
    await expect
      .poll(() => commands(chat.chatId), { timeout: 20000 })
      .not.toContainEqual(expect.objectContaining({ name: 'skill:demo' }))
    // REQ-002 c5: the launch wrote `-<absolute path of its SKILL.md>` for the switched-off skill.
    const settings = JSON.parse(await fs.readFile(settingsFile, 'utf8'))
    expect(settings.skills).toContainEqual(expect.stringMatching(/^-\/.*\/\.agents\/skills\/demo\/SKILL\.md$/))
    return chat
  })

  await test.step('switched on again, the idle chat picks the skill up without a message', async () => {
    const messagesBefore = await second.surface
      .locator('[data-message-id]')
      .count()
    await f.page.evaluate(
      ({ scope, file }) =>
        window.electronAPI.skillsScopeChange(scope, {
          type: 'switch',
          filePath: file,
          enabled: true,
        }),
      { scope: f.scope, file },
    )
    await expect
      .poll(() => commands(second.chatId), { timeout: 20000 })
      .toContainEqual(expect.objectContaining({ name: 'skill:demo' }))
    await expect(second.surface.locator('[data-message-id]')).toHaveCount(
      messagesBefore,
    )
  })
})

test('T-E-005 global skill off in workspace A stays on in B; Global off excludes it from new chats', async () => {
  const file = await f.skill(
    path.join(f.home, '.agents/skills'),
    'global-demo',
  )
  await installFauxResponder(
    f,
    '() => fauxAssistantMessage([fauxText("Ready")])',
  )
  const skills = (chatId: string) =>
    f.page.evaluate(
      async (id) =>
        (await window.electronAPI.agentGetCommands(`cate-direct:${id}`))
          .map((c) => c.name)
          .filter((n) => n.startsWith('skill:'))
          .sort(),
      chatId,
    )
  // The skills every workspace is seeded with for the built-in agent (seedWorkspaceCliSkill.ts BUNDLED_SKILLS), sorted.
  const builtIn = ['skill:cooperate-artifact', 'skill:cooperate-build-extension', 'skill:cooperate-cli', 'skill:cooperate-design', 'skill:cooperate-pptx', 'skill:cooperate-research']

  await test.step('switched off under From Global in workspace A, it stays on in Global, and a new chat in A does not load it', async () => {
    await f.open()
    await f.page
      .getByRole('switch', { name: 'Use global-demo', exact: true })
      .click()
    await expect(
      f.page.getByRole('switch', { name: 'Use global-demo', exact: true }),
    ).toHaveAttribute('aria-checked', 'false')
    await f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'ai', anchor: 'global-skills' }))
    await expect(
      f.page.getByRole('switch', { name: 'Use global-demo', exact: true }),
    ).toHaveAttribute('aria-checked', 'true')
    await f.page.evaluate(() => window.__cateE2E!.closeSettings())
    const a = await startPiPanel(f, { x: 200, y: 180 }, 'Say ready')
    await expect(a.surface.getByText('Ready', { exact: true })).toBeVisible({
      timeout: 20000,
    })
    await expect
      .poll(() => skills(a.chatId), { timeout: 20000 })
      .toEqual(builtIn)
  })

  await test.step('a new chat in workspace B loads it', async () => {
    const workspaceB = path.join(path.dirname(f.workspace), 'workspace-b')
    await fs.mkdir(workspaceB)
    const id = await f.page.evaluate(() =>
      window.__cateE2E!.addWorkspace('Workspace B'),
    )
    await f.page.evaluate((id) => window.__cateE2E!.selectWorkspace(id), id)
    const opening = f.page.evaluate(
      (root) => window.__cateE2E!.setWorkspaceRoot(root),
      workspaceB,
    )
    await f.page
      .getByRole('button', { name: 'Trust and open', exact: true })
      .click({ timeout: 10000 })
      .catch(() => undefined)
    expect(await opening).toBe(true)
    await installFauxResponder(
      { ...f, workspace: workspaceB },
      '() => fauxAssistantMessage([fauxText("Ready")])',
    )
    const b = await startPiPanel(f, { x: 200, y: 180 }, 'Say ready')
    await expect(b.surface.getByText('Ready', { exact: true })).toBeVisible({
      timeout: 20000,
    })
    await expect
      .poll(() => skills(b.chatId), { timeout: 20000 })
      .toEqual([...builtIn, 'skill:global-demo'])
  })

  await test.step('switched off on the Global tab, a new chat does not load it, and its file is unchanged', async () => {
    await f.open()
    await f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'ai', anchor: 'global-skills' }))
    await f.page
      .getByRole('switch', { name: 'Use global-demo', exact: true })
      .click()
    await expect(
      f.page.getByRole('switch', { name: 'Use global-demo', exact: true }),
    ).toHaveAttribute('aria-checked', 'false')
    await f.page.evaluate(() => window.__cateE2E!.closeSettings())
    const globallyOff = await startPiPanel(f, { x: 650, y: 180 }, 'Say ready')
    await expect(
      globallyOff.surface.getByText('Ready', { exact: true }),
    ).toBeVisible({ timeout: 20000 })
    await expect
      .poll(() => skills(globallyOff.chatId), { timeout: 20000 })
      .toEqual(builtIn)
    expect(await fs.readFile(file, 'utf8')).toContain('global-demo')
  })
})
