// Workspace Skills — the Settings → Skills screen: switches, folders, the row menu, From Global, problems, generated copies, failure notes and the catalog panel — Phase 16 (REQ-005, REQ-013, REQ-014, REQ-017, REQ-018, REQ-019, REQ-021, REQ-022, REQ-023, REQ-025, REQ-028); Phase 17 Settings Reorg (REQ-025); Phase 20 CoOperate Rename (REQ-023)
// Test Plans: workspace-skills §4.1.5, §4.3.2, §4.3.6, §4.3.8, §4.3.10, §4.3.11, §4.4.3, §4.5.2, settings-reorg §4.3.5, cooperate-rename §4.3.6
// The two plans share short IDs (T-E-002 – T-E-009, T-I-034, T-I-047, T-I-050, T-I-062), so every test names its plan.
// Skills are real folders in the fixture workspace and home (skills-app.ts); the check runs the real
// pi loader. The screen is opened with `__cateE2E.openSettings`. `CATE_E2E_SKILLS_FAIL_NEXT` makes the
// next skills operation of that name fail in main. One app per test (closed in afterEach).
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchSkillsApp } from './fixtures/skills-app'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import settingsText from '../src/shared/i18n/locales/en/settings.json'

const fileManager = process.platform === 'darwin' ? 'Reveal in Finder'
  : process.platform === 'win32' ? 'Reveal in File Explorer'
    : 'Open Containing Folder'

let f: Awaited<ReturnType<typeof launchSkillsApp>>
async function openGlobalSkills() {
  await f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'ai', anchor: 'global-skills' }))
  await expect(f.page.locator('[data-anchor=global-skills]')).toBeVisible()
  await expect(f.page.getByText('Checking skills…', { exact: true })).toHaveCount(0, { timeout: 20000 })
}

test.beforeEach(async () => {
  f = await launchSkillsApp()
})

test.afterEach(async () => {
  await f?.close()
})

test('T-E-002 a workspace and a global switch turned off are still off after a clean restart, and neither SKILL.md changed', { annotation: { type: 'plan', description: 'workspace-skills' } }, async () => {
  const file = await f.skill(path.join(f.workspace, '.agents/skills'), 'demo')
  const before = await fs.readFile(file, 'utf8')
  const globalFile = await f.skill(path.join(f.home, '.agents/skills'), 'global-demo')
  const globalBefore = await fs.readFile(globalFile, 'utf8')
  await f.open()
  await expect(
    f.page.getByRole('switch', { name: 'Use demo', exact: true }),
  ).toBeVisible({ timeout: 20000 })
  await expect(
    f.page.getByRole('switch', { name: 'Use cooperate-cli', exact: true }),
  ).toHaveCount(0)
  await f.page.getByRole('switch', { name: 'Use demo', exact: true }).click()
  await expect
    .poll(
      async () =>
        JSON.parse(
          await fs.readFile(
            path.join(f.workspace, '.cooperate/workspace-config.json'),
            'utf8',
          ),
        ).skills.off,
    )
    .toContain('.agents/skills/demo/SKILL.md')
  expect(await fs.readFile(file, 'utf8')).toBe(before)
  await openGlobalSkills()
  const globalSwitch = f.page.getByRole('switch', { name: 'Use global-demo', exact: true })
  await expect(globalSwitch).toHaveAttribute('aria-checked', 'true', { timeout: 20000 })
  await globalSwitch.click()
  await expect(globalSwitch).toHaveAttribute('aria-checked', 'false')
  expect(await fs.readFile(globalFile, 'utf8')).toBe(globalBefore)
  await f.restart()
  await f.open()
  await expect(
    f.page.getByRole('switch', { name: 'Use demo', exact: true }),
  ).toHaveAttribute('aria-checked', 'false')
  await openGlobalSkills()
  await expect(
    f.page.getByText('~/.agents/skills/', { exact: true }),
  ).toBeVisible()
  await expect(
    f.page.getByRole('switch', { name: 'Use global-demo', exact: true }),
  ).toHaveAttribute('aria-checked', 'false')
  expect(await fs.readFile(file, 'utf8')).toBe(before)
  expect(await fs.readFile(globalFile, 'utf8')).toBe(globalBefore)
})

test('T-E-015 switching a skill off in Workspace → Skills saves it in the workspace config and a new chat does not load it',
  { annotation: { type: 'plan', description: 'settings-reorg' } }, async () => {
  const file = await f.skill(path.join(f.workspace, '.agents/skills'), 'demo')
  await installFauxResponder(f, '() => fauxAssistantMessage([fauxText("Ready")])')
  const commands = (chatId: string) => f.page.evaluate(
    id => window.electronAPI.agentGetCommands(`cate-direct:${id}`), chatId,
  )
  // Control: while the skill is on, a new chat loads it.
  const before = await startPiPanel(f, { x: 200, y: 180 }, 'Say ready')
  await expect.poll(async () => (await commands(before.chatId)).map(c => c.name), { timeout: 20000 })
    .toContain('skill:demo')
  await f.open()
  const toggle = f.page.getByRole('switch', { name: 'Use demo', exact: true })
  await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 20000 })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  const config = path.join(f.workspace, '.cooperate/workspace-config.json')
  await expect.poll(async () => JSON.parse(await fs.readFile(config, 'utf8').catch(() => '{}')).skills?.off)
    .toContain('.agents/skills/demo/SKILL.md')
  await f.page.evaluate(() => window.__cateE2E!.closeSettings())
  const after = await startPiPanel(f, { x: 650, y: 180 }, 'Say ready')
  await expect(after.surface.getByText('Ready', { exact: true })).toBeVisible({ timeout: 20000 })
  // The chat's commands are loaded once the always-on cooperate-cli skill is listed.
  await expect.poll(() => commands(after.chatId), { timeout: 20000 })
    .toContainEqual(expect.objectContaining({ name: 'skill:cooperate-cli' }))
  expect((await commands(after.chatId)).map(c => c.name)).not.toContain('skill:demo')
  expect(await fs.readFile(file, 'utf8')).toContain('name: demo')
})

test('T-E-003 adds a folder through the native dialog and removes only the configuration', { annotation: [{ type: 'covers', description: 'T-I-034' }, { type: 'plan', description: 'workspace-skills' }] }, async () => {
  const folder = path.join(f.workspace, 'extra')
  const file = await f.skill(folder, 'folder-demo')
  await f.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    })
  }, folder)
  await f.open()
  await f.page
    .getByRole('button', { name: '+ Add folder…', exact: true })
    .click()
  await expect(
    f.page.getByRole('switch', { name: 'Use folder-demo', exact: true }),
  ).toBeVisible({ timeout: 20000 })
  // The trash icon shows on hover over its folder row (REQ-013 c7).
  const folderRow = f.page.locator('.skills-folder').filter({ hasText: 'extra' })
  await folderRow.hover()
  await folderRow
    .getByRole('button', { name: 'Remove extra', exact: true })
    .click()
  await expect(
    f.page.getByRole('switch', { name: 'Use folder-demo', exact: true }),
  ).toHaveCount(0, { timeout: 20000 })
  expect(await fs.readFile(file, 'utf8')).toContain('folder-demo')
})

test('T-E-004 opens a checked skill in the editor and expands only one row', { annotation: { type: 'plan', description: 'workspace-skills' } }, async () => {
  const description = 'A useful skill description. '.repeat(20)
  const file = await f.skill(path.join(f.workspace, '.agents/skills'), 'demo', description)
  await f.skill(path.join(f.workspace, '.agents/skills'), 'second', description)
  await f.open()
  await f.page.getByRole('button', { name: 'demo', exact: true }).click()
  await expect(f.page.locator('.skill-description').filter({ hasText: 'Show less' })).toContainText(description.trim())
  await f.page.getByRole('button', { name: 'second', exact: true }).click()
  await expect(f.page.getByRole('button', { name: 'Show less', exact: true })).toHaveCount(1)
  await expect(f.page.locator('.skill-preview')).toHaveCount(0)
  const row = f.page
    .locator('[data-skill]')
    .filter({ has: f.page.getByRole('button', { name: 'demo', exact: true }) })
  await row.hover()
  await row.getByRole('button', { name: 'More', exact: true }).click()
  await f.page
    .getByRole('button', { name: 'Open in editor', exact: true })
    .click()
  await expect(f.page.locator('[data-settings-dialog]')).toHaveCount(0)
  await expect(f.page.locator('.monaco-editor').first()).toBeVisible({
    timeout: 20000,
  })
  const expected = await fs.realpath(file)
  await expect.poll(async () => {
    const opened = await f.page.evaluate(() => window.__cateE2E!.editorPaths())
    return Promise.all(opened.map(p => fs.realpath(p).catch(() => p)))
  }).toContain(expected)
})

test('T-I-047 a workspace winner overrides Global, switching it off restores the global row, and switching that off here leaves it on for another folder', { annotation: { type: 'plan', description: 'workspace-skills' } }, async () => {
  await f.skill(path.join(f.workspace, '.agents/skills'), 'shared')
  await f.skill(path.join(f.home, '.agents/skills'), 'shared')
  // The workspace row and the From Global row, by their files.
  const workspaceRow = f.page.locator('[data-skill$="/workspace/.agents/skills/shared/SKILL.md"]')
  const globalRow = f.page.locator('[data-skill$="/home/.agents/skills/shared/SKILL.md"]')
  await f.open()
  await expect(
    workspaceRow.getByText('Overrides global', { exact: true }),
  ).toBeVisible({ timeout: 20000 })
  await expect(
    globalRow.getByText('Overridden by workspace skill', { exact: true }),
  ).toBeVisible()
  await workspaceRow
    .getByRole('switch', { name: 'Use shared', exact: true })
    .click()
  await expect(
    f.page.getByText('Overridden by workspace skill', { exact: true }),
  ).toHaveCount(0)
  await expect(
    globalRow.getByRole('switch', { name: 'Use shared', exact: true }),
  ).toBeEnabled()
  await globalRow
    .getByRole('switch', { name: 'Use shared', exact: true })
    .click()
  await expect
    .poll(
      async () =>
        JSON.parse(
          await fs.readFile(
            path.join(f.workspace, '.cooperate/workspace-config.json'),
            'utf8',
          ),
        ).skills.globalOff,
    )
    .toContain(path.join(f.home, '.agents/skills/shared/SKILL.md'))
  const other = path.join(f.workspace, 'other')
  await fs.mkdir(other)
  const checked = await f.page.evaluate(
    (cwd) => window.electronAPI.skillsScopeCheck({ scope: 'workspace', cwd }),
    other,
  )
  expect(
    checked.ok &&
      checked.value.result?.ok &&
      checked.value.result.skills.find(
        (s) => s.scope === 'global' && s.name === 'shared',
      )?.loaded,
  ).toBe(true)
})

test('T-E-006 malformed headers are shown on their row and a rescan clears fixed problems', { annotation: [{ type: 'covers', description: 'T-I-050' }, { type: 'plan', description: 'workspace-skills' }] }, async () => {
  const file = await f.skill(
    path.join(f.workspace, '.agents/skills'),
    'Draft_Helper',
    '',
  )
  await f.skill(path.join(f.workspace, '.agents/skills'), 'no-description', '')
  await fs.writeFile(
    file,
    '---\nname: Draft_Helper\ndescription: Repair header\n\nExample: body\nNote: more\n',
  )
  const row = (name: string) => f.page.locator('[data-skill]').filter({
    has: f.page.getByRole('button', { name, exact: true }),
  })
  await f.open()
  await expect(
    row('Draft_Helper').getByText("The header block isn't closed — add --- after line 3.", {
      exact: true,
    }),
  ).toBeVisible({ timeout: 20000 })
  await expect(
    f.page
      .locator('.skill-note')
      .filter({ hasText: "The header block isn't closed" }),
  ).toHaveCount(1)
  await expect(
    row('no-description').getByText('Missing a description.', { exact: true }),
  ).toBeVisible()
  // Edit closes Settings and opens the broken file (T-I-050).
  await row('Draft_Helper').getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(f.page.locator('[data-settings-dialog]')).toHaveCount(0)
  await expect(f.page.locator('.monaco-editor').first()).toBeVisible({
    timeout: 20000,
  })
  const expected = await fs.realpath(file)
  await expect.poll(async () => {
    const opened = await f.page.evaluate(() => window.__cateE2E!.editorPaths())
    return Promise.all(opened.map(p => fs.realpath(p).catch(() => p)))
  }).toContain(expected)
  await f.open()
  await expect(f.page.getByText('Not loading', { exact: true }).first()).toBeVisible()
  await f.skill(path.join(f.workspace, '.agents/skills'), 'Draft_Helper')
  await f.skill(path.join(f.workspace, '.agents/skills'), 'no-description')
  await f.page.getByRole('button', { name: 'Rescan', exact: true }).click()
  await expect(f.page.getByText('Not loading', { exact: true })).toHaveCount(
    0,
    { timeout: 20000 },
  )
})

test('T-E-007 a skill\'s copy appears in .claude/skills, and unticking Claude Code under Available to removes it and leaves the canonical skill', { annotation: { type: 'plan', description: 'workspace-skills' } }, async () => {
  await fs.mkdir(path.join(f.workspace, '.claude'))
  const canonical = await f.skill(path.join(f.workspace, '.cooperate/agent/skills'), 'demo')
  await f.open()
  const copy = path.join(f.workspace, '.claude/skills/demo/SKILL.md')
  await expect
    .poll(() => fs.readFile(copy, 'utf8').catch(() => ''), { timeout: 20000 })
    .toContain('demo')
  const row = f.page
    .locator('[data-skill]')
    .filter({ has: f.page.getByRole('button', { name: 'demo', exact: true }) })
  await row.getByRole('button', { name: 'Available to', exact: true }).click()
  await f.page
    .getByRole('menuitemcheckbox', { name: 'Claude Code', exact: true })
    .click()
  await expect
    .poll(() =>
      fs.stat(copy).then(
        () => true,
        () => false,
      ),
    )
    .toBe(false)
  expect(await fs.readFile(canonical, 'utf8')).toContain('name: demo')
})

test('T-I-062 startup and skills checks preserve legacy Saved records and cache bytes', { annotation: { type: 'plan', description: 'workspace-skills' } }, async () => {
  const saved = path.join(f.userData, 'saved-skills.json'),
    cache = path.join(f.userData, 'skills-store', 'legacy')
  await fs.mkdir(cache, { recursive: true })
  const records = '{"version":1,"skills":[{"id":"legacy"}]}\n',
    bytes = Buffer.from([0, 255, 1, 16, 32])
  await fs.writeFile(saved, records)
  await fs.writeFile(path.join(cache, 'asset.bin'), bytes)
  await f.restart()
  await f.open()
  await openGlobalSkills()
  await expect(
    f.page.getByText('~/.agents/skills/', { exact: true }),
  ).toBeVisible()
  expect(await fs.readFile(saved, 'utf8')).toBe(records)
  expect(await fs.readFile(path.join(cache, 'asset.bin'))).toEqual(bytes)
})

// REQ-022 c1 – c4: a failure in main shows its note on what failed, with Retry where retrying helps
// (`CATE_E2E_SKILLS_FAIL_NEXT` fails the next operation of that name in the real main process).
// Also: REQ-014 c3 (the name's tooltip is the path), REQ-005 c6 (a failed switch reverts),
// REQ-017 (a failed Reveal), REQ-018 (a click shows the description, not SKILL.md), REQ-023 (the catalog panel).
test('T-E-008 failures in main show their notes: a failed check with Retry, a failed switch reverting and a failed Reveal with no button; the path tooltip shows above Settings and Escape closes one layer at a time', { annotation: { type: 'plan', description: 'workspace-skills' } }, async () => {
  await f.skill(path.join(f.workspace, '.agents/skills'), 'demo')
  await f.open()
  const row = f.page
    .locator('[data-skill]')
    .filter({ has: f.page.getByRole('button', { name: 'demo', exact: true }) })
  const settings = f.page.locator('[data-section-id=skills]')
  const fail = async (operation: string) =>
    f.app.evaluate((_electron, op) => {
      process.env.CATE_E2E_SKILLS_FAIL_NEXT = op
    }, operation)

  await test.step('the name\'s tooltip is the path, above Settings', async () => {
    await row.getByRole('button', { name: 'demo', exact: true }).hover()
    const tooltip = f.page.getByRole('tooltip')
    await expect(tooltip).toHaveText(path.join(f.workspace, '.agents/skills/demo/SKILL.md'))
    // Top-most where it shows: a hit test at its centre finds the tooltip, and without it the
    // point is on the Settings dialog. (The tooltip takes no pointer events, so the hit test
    // turns them on for the moment it reads; stacking does not depend on them.)
    const stacking = await tooltip.evaluate((element: HTMLElement) => {
      const box = element.getBoundingClientRect()
      const x = box.left + box.width / 2
      const y = box.top + box.height / 2
      const under = document.elementFromPoint(x, y)
      element.style.pointerEvents = 'auto'
      const top = document.elementFromPoint(x, y)
      element.style.pointerEvents = ''
      return { tooltipOnTop: !!top && element.contains(top), overSettings: !!under?.closest('[data-settings-dialog]') }
    })
    expect(stacking).toEqual({ tooltipOnTop: true, overSettings: true })
  })

  await test.step('a failed check shows its note and Retry clears it', async () => {
    const note = f.page.getByText("Couldn't check skills. The list below may be out of date.", { exact: true })
    await fail('check')
    await f.page.getByRole('button', { name: 'Rescan', exact: true }).click()
    await expect(note).toBeVisible()
    await f.page.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(note).toHaveCount(0)
  })

  await test.step('a failed switch reverts with its note', async () => {
    await fail('change')
    await row.getByRole('switch').click()
    await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'true')
    await expect(row.locator('.skill-note')).toContainText("Couldn't apply this change.")
  })

  await test.step('Escape closes the row menu, not Settings', async () => {
    await row.getByRole('button', { name: 'More', exact: true }).click()
    await expect(f.page.locator('.skill-menu')).toBeVisible()
    await f.page.keyboard.press('Escape')
    await expect(f.page.locator('.skill-menu')).toHaveCount(0)
    await expect(settings).toBeVisible()
  })

  await test.step('a failed Reveal says so with no button', async () => {
    await fail('reveal')
    await row.getByRole('button', { name: 'More', exact: true }).click()
    await f.page.getByRole('button', { name: fileManager, exact: true }).click()
    await expect(row.locator('.skill-note')).toContainText("Couldn't reveal this skill. Try again.")
    await expect(row.locator('.skill-note button')).toHaveCount(0)
  })

  await test.step('a row click shows the description, not SKILL.md', async () => {
    await row.getByRole('button', { name: 'demo', exact: true }).click()
    await expect(row.locator('.skill-description')).toContainText('Useful skill')
    await expect(row.locator('.skill-preview')).toHaveCount(0)
    await expect(row).not.toContainText('Body for demo')
  })
  // The catalog step left with Phase 20 REQ-023: the catalog is hidden; its failed-add
  // note is covered by the catalog unit tests (SkillsSettings.test.tsx, switch on).
})

// REQ-013 c2, c5: only built-in folders are searched until a folder is added, on either tab;
// REQ-019 c2: a global skill reaches the workspace under From Global; REQ-025 c1: the retired
// inventory controls (search, Preview, Uninstall) stay gone; REQ-017 c2: Open in editor opens the outside file.
test('T-E-009 a .claude/skills workspace skill and a skill outside the workspace are listed once their folders are added, and the outside file opens in the editor', { annotation: { type: 'plan', description: 'workspace-skills' } }, async () => {
  const claudeFolder = path.join(f.workspace, '.claude/skills')
  await f.skill(claudeFolder, 'sidebar-demo')
  const outsideFolder = path.join(path.dirname(f.workspace), 'custom-codex/skills')
  await f.skill(outsideFolder, 'user-demo')
  const pick = (folder: string) =>
    f.app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    }, folder)
  const use = (name: string) => f.page.getByRole('switch', { name: `Use ${name}`, exact: true })
  const addFolder = f.page.getByRole('button', { name: '+ Add folder…', exact: true })
  await f.open()
  // Neither folder is built in, so nothing is listed before it is added.
  await expect(use('sidebar-demo')).toHaveCount(0)
  await expect(use('user-demo')).toHaveCount(0)
  await pick(claudeFolder)
  await addFolder.click()
  await expect(use('sidebar-demo')).toBeVisible({ timeout: 20000 })
  await expect(use('sidebar-demo')).toHaveAttribute('aria-checked', 'true')
  await openGlobalSkills()
  await pick(outsideFolder)
  await addFolder.click()
  await expect(use('user-demo')).toBeVisible({ timeout: 20000 })
  await expect(use('sidebar-demo')).toHaveCount(0)
  // The retired inventory controls stay gone on both tabs.
  await expect(f.page.getByRole('textbox', { name: 'Search skill inventory' })).toHaveCount(0)
  await expect(f.page.locator('.skills-settings').getByRole('button', { name: /^(Preview|Uninstall.*)$/ })).toHaveCount(0)
  await f.open()
  await expect(use('sidebar-demo')).toBeVisible({ timeout: 20000 })
  // The outside skill reaches the workspace through From Global.
  await expect(use('user-demo')).toBeVisible({ timeout: 20000 })
  await expect(f.page.locator('.skills-settings').getByRole('button', { name: /^(Preview|Uninstall.*)$/ })).toHaveCount(0)
  await openGlobalSkills()
  const row = f.page
    .locator('[data-skill]')
    .filter({ has: f.page.getByRole('button', { name: 'user-demo', exact: true }) })
  await row.hover()
  await row.getByRole('button', { name: 'More', exact: true }).click()
  await f.page.getByRole('button', { name: 'Open in editor', exact: true }).click()
  await expect(f.page.locator('[data-settings-dialog]')).toHaveCount(0)
  await expect(f.page.locator('.monaco-editor').first()).toContainText('Body for user-demo', { timeout: 20000 })
  expect(await fs.readFile(path.join(outsideFolder, 'user-demo/SKILL.md'), 'utf8')).toContain('Body for user-demo')
})


test('T-E-20.1.08 Settings → Skills and Connections show no catalog or GitHub-token controls, and Settings search finds neither', async () => {
  const dialog = f.page.locator('[data-settings-dialog]')
  const skillsText = settingsText.ai.skills

  await test.step('Skills: no Browse catalog… and no Catalog sources', async () => {
    await openGlobalSkills()
    // Positive control: the global skills list is on screen.
    await expect(dialog.locator('[data-anchor=global-skills]')).toBeVisible()
    await expect(dialog.getByRole('button', { name: skillsText.list.browse, exact: true })).toHaveCount(0)
    await expect(dialog.getByText(skillsText.sources.title, { exact: true })).toHaveCount(0)
    await expect(dialog.getByText(skillsText.sources.intro, { exact: false })).toHaveCount(0)
  })

  await test.step('Connections: no GitHub token row', async () => {
    await f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'connections' }))
    await expect(dialog.locator('[data-section-id=connections]')).toBeVisible()
    await expect(dialog.locator('[data-anchor="github-token"], [data-anchor="github"]')).toHaveCount(0)
    await expect(dialog.getByText(settingsText.connections.githubToken, { exact: true })).toHaveCount(0)
    await expect(dialog.getByPlaceholder(settingsText.connections.token.pastePlaceholder)).toHaveCount(0)
  })

  const search = dialog.locator('.settings-search input')
  const noMatches = dialog.getByText(settingsText.navigation.noMatches, { exact: true })
  const results = dialog.locator('.settings-nav button')
  const otherScreen = dialog.locator('[data-other-screen]')

  await test.step('search: a setting that exists is found (control)', async () => {
    await search.fill(settingsText.general.warnBeforeQuit.label)
    await expect(results.first()).toBeVisible()
    await expect(noMatches).toHaveCount(0)
  })

  await test.step('search: "catalog" finds nothing on either screen', async () => {
    await search.fill('catalog')
    await expect(noMatches).toBeVisible()
    await expect(results).toHaveCount(0)
    await expect(otherScreen).toHaveCount(0)
  })

  await test.step('search: "GitHub" finds only the GitHub Copilot sign-in, never the catalog\'s GitHub token', async () => {
    // Test Plan T-E-20.1.08 says "GitHub" finds nothing; the GitHub Copilot sign-in
    // (an AI model, not the catalog) legitimately matches, so the check is that no
    // catalog or GitHub-token entry is among the results.
    await search.fill('GitHub')
    await expect(noMatches).toHaveCount(0)
    await expect(dialog.locator('[data-anchor="github-copilot-subscription"]')).toBeVisible()
    await expect(dialog.locator('[data-anchor="github-token"], [data-anchor="github"]')).toHaveCount(0)
    await expect(dialog.getByText(settingsText.connections.githubToken, { exact: true })).toHaveCount(0)
    await expect(otherScreen).toHaveCount(0)
  })

  await test.step('search: "GitHub token" finds nothing on either screen', async () => {
    await search.fill('GitHub token')
    await expect(noMatches).toBeVisible()
    await expect(results).toHaveCount(0)
    await expect(otherScreen).toHaveCount(0)
  })
})
