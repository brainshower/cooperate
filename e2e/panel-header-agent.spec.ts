// Agent and worker window titles, composer focus, name errors, role, ownership, pause and Needs You — Window Top Declutter (REQ-019–REQ-021) and Panel Consistency, Phase 15c (REQ-028, REQ-011, REQ-010, REQ-016, REQ-017)
// Test Plan: panel-consistency §4.2.7, §4.2.8, §4.3.3, §4.5.8, §4.5.10
// Test Plan: window-top-declutter §4.5, §4.6
// The board fixture and scripted provider bring a real agent and worker to known
// states. The theme loops retain the status and owner redlines in AUX-15c.03 and AUX-15c.04.
import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { launchBoardFixture, expandWorkspaceTree, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder } from './fixtures/faux-pi'
import { windowTab } from './fixtures/window-tabs'
import { answerNativeMenus, menuIds, menusShown } from './fixtures/nativeMenu'

let fixture: BoardFixture | undefined

test.afterEach(async () => { await fixture?.close(); fixture = undefined })

/** The five themes design-spec-verify checks (AUX-15c.03, AUX-15c.04). */
const designThemes = ['dark-cold', 'dark-warm', 'clay-light', 'light-subtle', 'one-light'] as const

test('T-E-025 an editable window title names a new agent, shows its goal once set, and leaves the question reachable after dismissal',
  { annotation: [
    { type: 'plan', description: 'panel-consistency' },
    { type: 'covers', description: 'T-E-024, AUX-15c.03' },
  ] },
  async () => {
  const f = fixture = await launchBoardFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await installFauxResponder(f, `(context) => context.messages.some(m => m.role === 'toolResult') ? fauxAssistantMessage('Done.') : fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Choose a region', options: [{ label: 'EU' }] }] }, { id: 'q' })])`)
  const panelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 500, y: 140 }))
  const surface = await focusPanel(f, panelId)
  const title = windowTab(f.page, panelId)
  const header = surface.locator('[data-agent-header]')
  const rename = title.getByRole('textbox', { name: 'Rename' })
  const pill = header.locator('[data-panel-needs-input]')
  const answer = f.page.getByRole('dialog').filter({ hasText: 'Choose a region' })
  const evidence = test.info().outputPath('design-evidence')
  mkdirSync(evidence, { recursive: true })
  const measurements: unknown[] = []

  await test.step('name the agent before its first prompt', async () => {
    await expect(header).toHaveCSS('height', '35px')
    await expect(surface.locator('[data-panel-header], .pi-goal-row')).toHaveCount(0)
    await expect(title).toContainText('Agent 1')
    await title.locator('.truncate').last().dblclick()
    await expect(rename).toBeFocused()
    await expect(rename).toHaveValue('Agent 1')
    await rename.fill('Header Researcher')
    await rename.press('Enter')
    await expect(title).toContainText('Header Researcher')
    const composer = surface.locator('textarea').first()
    await composer.fill('Ask me')
    await composer.press('Enter')
    await expect(title.locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Header Researcher', { timeout: 30000 })
  })

  await test.step('rename the started window to set its goal', async () => {
    await title.locator('.truncate').last().dblclick()
    await rename.fill('Compare regions')
    await rename.press('Enter')
    await expect(title).toContainText('Compare regions')
    await expect(title.locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Header Researcher')
  })

  await test.step('the question shows Needs You in the one status row', async () => {
    await expect(header.locator('[data-owner-dot]')).toHaveCount(0)
    await expect(pill).toBeVisible()
    for (const theme of designThemes) {
      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      await f.page.mouse.move(1000, 20)
      const restLeft = (await pill.boundingBox())!.x
      await pill.hover()
      await expect(header.locator('[data-needs-you-dismiss]')).toBeVisible()
      expect((await pill.boundingBox())!.x).toBeCloseTo(restLeft, 1)
      const contentLeft = await header.evaluate(el => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft))
      expect((await pill.boundingBox())!.x).toBeGreaterThanOrEqual(contentLeft)
      measurements.push({ theme, values: await surface.evaluate(el => Object.fromEntries(['[data-header-line]', '[data-panel-needs-input]', '[data-needs-you-dismiss]'].map(selector => { const node = el.querySelector(selector)!; const s = getComputedStyle(node); return [selector, { height: s.height, width: s.width, fontSize: s.fontSize, color: s.color, radius: s.borderRadius }] }))) })
      await surface.screenshot({ path: path.join(evidence, `Agent-needs-you.${theme}.png`) })
    }
  })

  await test.step('dismissing it leaves a quiet Waiting for you chip, which opens the question', async () => {
    await surface.locator('[data-agent-header] [data-needs-you-dismiss]').click()
    await expect(surface.getByRole('button', { name: 'Waiting for you', exact: true })).toBeVisible()
    // AUX-15c.03 (DGAP-042): the quiet chip is 20px high, 6px radius, 10.5px text.
    for (const theme of designThemes) {
      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      const chip = surface.locator('[data-status-chip="waiting-on-user"] > span')
      await expect(chip).toHaveCSS('height', '20px')
      await expect(chip).toHaveCSS('border-radius', '6px')
      await expect(chip).toHaveCSS('font-size', '10.5px')
      await surface.screenshot({ path: path.join(evidence, `Agent-waiting.${theme}.png`) })
    }
    writeFileSync(path.join(evidence, 'agent.json'), JSON.stringify(measurements, null, 2))
    await surface.getByRole('button', { name: 'Waiting for you', exact: true }).click()
    await expect(answer).toBeVisible()
  })
})

test('T-E-007 a sub-agent started from a role shows its role chip and capabilities, its parent\'s dot and one pause, and its narrow sidebar chat row keeps its name',
  { annotation: [
    { type: 'plan', description: 'panel-consistency' },
    { type: 'covers', description: 'T-I-064, T-I-018, T-E-050, AUX-15c.04' },
  ] },
  async () => {
  const { startPiPanel, writeRole, overviewOf } = await import('./fixtures/faux-pi')
  const f = fixture = await launchBoardFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const evidence = test.info().outputPath('design-evidence')
  mkdirSync(evidence, { recursive: true })
  const rows: unknown[] = []

  const { lead, child } = await test.step('the lead starts a worker from the header-reader role', async () => {
    await writeRole(f, 'header-reader', 'read, ask_user')
    await installFauxResponder(f, `(context) => {
      const first = JSON.stringify(context.messages.find(m => m.role === 'user') ?? '')
      const results = context.messages.filter(m => m.role === 'toolResult')
      if (first.includes('CHILD_TASK')) return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Worker region?', options: [{ label: 'EU' }] }] }, { id: 'child-question' })])
      if (results.length === 0) return fauxAssistantMessage([fauxToolCall('set_goal', { goal: 'Delegate region research' }, { id: 'goal' })])
      if (results.length === 1) return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [{ name: 'Regional Research Worker', role: 'header-reader', goal: 'Research regional details', task: 'CHILD_TASK research' }] }, { id: 'spawn' })])
      return fauxAssistantMessage('Done.')
    }`, 40)
    const lead = await startPiPanel(f, { x: 900, y: 100 }, 'Delegate', async id => { await f.page.evaluate(actorId => window.__cateE2E!.actorCapabilityGrant(actorId, 'spawn'), id) })
    // The worker is listed a moment before its window is; wait for both.
    await expect.poll(async () => (await overviewOf(f, lead.actorId))?.subAgents[0]?.actor.panelId ?? '', { timeout: 45000 }).not.toBe('')
    return { lead, child: (await overviewOf(f, lead.actorId))!.subAgents[0] }
  })

  const surface = await focusPanel(f, child.actor.panelId!)
  const title = windowTab(f.page, child.actor.panelId!)
  const header = surface.locator('[data-agent-header]')
  const chip = surface.locator('[data-role-chip]')
  const statusPill = surface.locator('[data-agent-header] [data-panel-needs-input]')
  const statusDismiss = surface.locator('[data-agent-header] [data-needs-you-dismiss]')
  const parentRow = f.page.locator(`[data-chat-row="${lead.chatId}"]`)

  await test.step('its header shows its parent\'s dot, one pause and its role chip', async () => {
    await expect(title.locator('[data-owner-dot]')).toHaveAttribute('aria-label', /^Owner: .* › Regional Research Worker · Header-reader$/)
    await expect(title.locator('[data-owner-parent]')).toHaveCount(1)
    await expect(header.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(1)
    await expect(header.getByRole('button', { name: 'Pause team', exact: true })).toHaveCount(0)
    await expect(chip).toHaveText('header-reader')
  })

  const row = await test.step('in a 240px sidebar its chat row nests under its lead and offers only Pause worker', async () => {
    await f.page.evaluate(() => window.__cateE2E!.setNavSidebarWidth(240))
    await expandWorkspaceTree(f.page)
    await expect(parentRow.locator('[data-chat-workers="1"]')).toBeVisible()
    let workerChatId: string | undefined
    await expect.poll(async () => (workerChatId = await f.page.evaluate(id => window.__cateE2E!.chatList().find(chat => chat.hostPanelId === id)?.id, child.actor.panelId!))).toBeTruthy()
    const row = f.page.locator(`[data-chat-row="${workerChatId}"]`)
    // The group opens by itself while a worker's window is open (ChatList.tsx groupOpen).
    await expect(parentRow.locator('[data-chat-workers]')).toHaveAttribute('aria-expanded', 'true')
    await expect(row).toBeVisible()
    // Single pause on the worker's row too: Pause worker, never Pause team.
    await answerNativeMenus(f.app)
    await row.click({ button: 'right' })
    await expect.poll(async () => (await menusShown(f.app)).length).toBe(1)
    const workerMenu = menuIds((await menusShown(f.app))[0])
    expect(workerMenu).toContain('pause-worker')
    expect(workerMenu).not.toContain('pause-team')
    return row
  })

  await test.step('its role chip and owner card list the role\'s capabilities, and the narrow chat rows show needs you without squeezing the name', async () => {
    for (const theme of designThemes) {
      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      await focusPanel(f, child.actor.panelId!)
      await chip.hover()
      const popup = f.page.locator('[data-role-popover]')
      await expect(popup).toBeVisible()
      await expect(popup.locator('[data-capability-line]')).toHaveCount(6)
      await expect(popup).toContainText("Can't edit files")
      // AUX-15c.04 (DGAP-038): the role chip is 20px high with a 6px radius.
      await expect(chip).toHaveCSS('height', '20px')
      await expect(chip).toHaveCSS('border-radius', '6px')
      await f.page.screenshot({ path: path.join(evidence, `Sub-agent-role.${theme}.png`) })
      rows.push({ theme, role: await chip.evaluate(el => { const s = getComputedStyle(el); return { height: s.height, border: s.border, radius: s.borderRadius, fontSize: s.fontSize } }) })
      await title.locator('[data-owner-dot]').click()
      const card = f.page.getByRole('dialog', { name: 'Owner card' })
      await expect(card.locator('[data-owner-section="Role"] [data-capability-line]')).toHaveCount(6)
      await surface.screenshot({ path: path.join(evidence, `Sub-agent-owner.${theme}.png`) })
      await f.page.keyboard.press('Escape')
      await focusPanel(f, child.actor.panelId!)
      // AUX-15c.04 (DGAP-042, DGAP-043): the status pill keeps its left edge on hover, the role chip moves 22px right, the pill is 24px high and its ✕ 22px wide.
      await f.page.mouse.move(1000, 20)
      const restLeft = (await statusPill.boundingBox())!.x
      const roleLeft = (await chip.boundingBox())!.x
      await statusPill.hover()
      await expect(statusDismiss).toBeVisible()
      const contentLeft = await surface.locator('[data-agent-header]').evaluate(el => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft))
      expect((await statusPill.boundingBox())!.x).toBeCloseTo(restLeft, 1)
      expect((await statusPill.boundingBox())!.x).toBeGreaterThanOrEqual(contentLeft)
      expect((await chip.boundingBox())!.x - roleLeft).toBeCloseTo(22, 1)
      await expect(statusPill).toHaveCSS('height', '24px')
      await expect(statusDismiss).toHaveCSS('width', '22px')
      await surface.screenshot({ path: path.join(evidence, `Sub-agent-needs-you.${theme}.png`) })
      // T-E-050: the worker's chat row and its parent's show needs you; the worker's row is
      // narrow, and hovering it shows ✕ without moving the name, which keeps at least 50px.
      await expect(row).toBeVisible()
      await expect(row).toContainText('Research regional details')
      await expect(row.locator('[data-needs-you]')).toBeVisible()
      await expect(row.locator('[data-chat-tone="needs-you"]')).toBeVisible()
      await expect(parentRow.locator('[data-needs-you]')).toBeVisible()
      expect((await row.boundingBox())!.width).toBeLessThan(250)
      const name = row.locator('[data-chat-title]')
      await f.page.mouse.move(1000, 20)
      await expect(row.locator('[data-needs-you-dismiss]')).toBeHidden()
      const before = await name.boundingBox()
      await row.hover()
      await expect(row.locator('[data-needs-you-dismiss]')).toBeVisible()
      const hovered = await name.boundingBox()
      expect(hovered!.x).toBeCloseTo(before!.x, 1)
      expect(before!.width).toBeGreaterThanOrEqual(50)
      rows.push({ theme, chatRow: await row.boundingBox(), name: before, chip: await row.locator('[data-needs-you]').boundingBox(), dismiss: await row.locator('[data-needs-you-dismiss]').boundingBox() })
      await row.screenshot({ path: path.join(evidence, `Chat-row.${theme}.png`) })
    }
  })

  await test.step('dismissing from the worker\'s own window clears the chip and dot on both chat rows, and the worker\'s row keeps its width', async () => {
    const rowWidthBeforeDismiss = (await row.boundingBox())!.width
    await focusPanel(f, child.actor.panelId!)
    await statusPill.hover()
    await statusDismiss.click()
    await expect.poll(async () => (await overviewOf(f, child.actor.id))?.status).toBe('waiting-on-user')
    for (const theme of designThemes) {
      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      await expect(row.locator('[data-needs-you]')).toHaveCount(0)
      await expect(row.locator('[data-chat-tone="needs-you"]')).toHaveCount(0)
      await expect(parentRow.locator('[data-needs-you]')).toHaveCount(0)
      await expect(parentRow.locator('[data-chat-tone="needs-you"]')).toHaveCount(0)
      expect((await row.boundingBox())!.width).toBeCloseTo(rowWidthBeforeDismiss, 1)
      const nameTextWidth = await row.locator('[data-chat-title]').evaluate(el => el.clientWidth)
      expect(nameTextWidth).toBeGreaterThanOrEqual(50)
      rows.push({ theme, afterDismiss: { rowWidth: (await row.boundingBox())!.width, nameTextWidth } })
      // AUX-15c.04: the quiet chip is 20px high with a 6px radius.
      const quiet = surface.locator('[data-status-chip="waiting-on-user"] > span')
      await expect(quiet).toHaveCSS('height', '20px')
      await expect(quiet).toHaveCSS('border-radius', '6px')
      await surface.screenshot({ path: path.join(evidence, `Sub-agent-waiting.${theme}.png`) })
      await row.screenshot({ path: path.join(evidence, `Chat-row-waiting.${theme}.png`) })
    }
    writeFileSync(path.join(evidence, 'sub-agent.json'), JSON.stringify(rows, null, 2))
  })
})

test('T-E-051 a duplicate agent name leaves the title field editable with an inline error and starts no agent', async () => {
  const f = fixture = await launchBoardFixture()
  await installFauxResponder(f, `() => fauxAssistantMessage('Ready.')`)
  const firstId = await f.page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 500, y: 140 }))
  await focusPanel(f, firstId)
  const first = windowTab(f.page, firstId)
  await first.locator('.truncate').last().dblclick()
  await first.getByRole('textbox', { name: 'Rename' }).fill('Taken Researcher')
  await first.getByRole('textbox', { name: 'Rename' }).press('Enter')
  await expect(first.locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Taken Researcher', { timeout: 30_000 })
  const actorIds = () => f.page.evaluate(() => window.electronAPI.actorList().then(actors => actors.map(actor => actor.id).sort()))
  const actorsBefore = await actorIds()
  const secondId = await f.page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 1200, y: 140 }))
  await focusPanel(f, secondId)
  const second = windowTab(f.page, secondId)
  await second.locator('.truncate').last().dblclick()
  const field = second.getByRole('textbox', { name: 'Rename' })
  await field.fill('Taken Researcher')
  await field.press('Enter')

  await expect(f.page.getByRole('alert').filter({ hasText: /Taken Researcher.*already taken/ })).toBeVisible()
  await expect(field).toHaveValue('Taken Researcher')
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  const failed = await field.evaluate(el => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--status-failed)'
    el.parentElement!.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
  await expect(field).toHaveCSS('border-bottom-color', failed)
  await expect(field).toBeEditable()
  expect(await actorIds()).toEqual(actorsBefore)
  expect(await f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), secondId)).toBeFalsy()
  await field.fill('Available Researcher')
  await field.press('Enter')
  await expect(second).toContainText('Available Researcher')
})

test('T-E-026 typing a first message keeps focus in the composer without a name field', {
  annotation: { type: 'plan', description: 'window-top-declutter' },
}, async () => {
  const f = fixture = await launchBoardFixture()
  await installFauxResponder(f, `() => fauxAssistantMessage('I received the complete message.')`)
  const panelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 500, y: 140 }))
  const surface = await focusPanel(f, panelId)
  const composer = surface.locator('textarea').first()
  await expect(windowTab(f.page, panelId)).toContainText('Agent 1')
  await composer.click()
  await f.page.keyboard.type('Check the launch notes')
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue('Check the launch notes')
  await expect(surface.getByRole('textbox', { name: 'Chat name' })).toHaveCount(0)
  await f.page.keyboard.press('Enter')
  await expect(surface.getByText('I received the complete message.')).toBeVisible({ timeout: 30_000 })
  await expect(windowTab(f.page, panelId)).toContainText('Agent 1')
})
