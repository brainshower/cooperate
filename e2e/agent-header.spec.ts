// Agent window titles and status rows, plus the Voice header and overview — Window Top Declutter (REQ-019, REQ-020) and Phase 9.2 (REQ-027, REQ-028, REQ-029, REQ-031, REQ-037; Voice REQ-042)
// Test Plans: pi-agent-panel §4.2.1, §4.2.2, §4.2.3, §4.2.11, window-top-declutter §4.5.1, §4.5.2, agent-ui-redesign §4.4.1
// T-E-016 also proves Voice REQ-041 c2 and REQ-042 c1 (Voice Interface Test Plan
// §4.5.1); that plan's own short IDs are not used here, so it is not named above.
// Phase 26a REQ-015: T-E-26.1.27 uses T-E-009's completed team to check the count in In this chat.
// A scripted real Pi (faux provider, fixtures/faux-pi.ts) on the board fixture: one
// responder plays the primary and its workers. Status transitions are recorded with a
// MutationObserver (recordHeader) so fast ones are not missed by polling. The goal
// limit test drives real key presses and insertText, which only a real Chromium text
// field shows (caret, code points); the limit's rules themselves are unit-tested
// (T-U-067).

import { E2E_TIMEOUT_120000_MS, E2E_TIMEOUT_15000_MS, E2E_TIMEOUT_180000_MS, E2E_TIMEOUT_20000_MS, E2E_TIMEOUT_30000_MS, E2E_TIMEOUT_60000_MS, E2E_TIMEOUT_90000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, observedWindowTab, installFauxResponder, overviewOf, recordHeader, recordTabSwitch, startPiPanel, writeRole } from './fixtures/faux-pi'
import { addSiblingWindowTab } from './fixtures/window-tabs'
import { readyVoice } from './fixtures/voice-mode'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

// One responder for primaries and workers. A worker's first user message is
// its task; a primary's is what the person typed.
const RESPONDER = `(context) => {
  const firstUser = JSON.stringify(context.messages.find(message => message.role === 'user') ?? '')
  const results = context.messages.filter(message => message.role === 'toolResult')
  if (firstUser.includes('HEADER_WORK')) return fauxAssistantMessage('Checking the source carefully. '.repeat(120))
  // ask_user keeps the worker open (a plain question would end its turn and return).
  if (firstUser.includes('EDIT_WORK')) return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Which currency should I report in?', options: [{ label: 'EUR' }] }] }, { id: 'ask-1' })])
  if (firstUser.includes('TEAM')) {
    if (results.length === 0) return fauxAssistantMessage([fauxText('Planning the comparison carefully. '.repeat(60)), fauxToolCall('set_goal', { goal: 'Compare payment providers for launch' }, { id: 'goal-1' })])
    if (results.length === 1) return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [
      { name: 'Header Alpha', role: 'header-worker', goal: 'Check source alpha', task: 'HEADER_WORK alpha' },
      { name: 'Header Beta', role: 'header-worker', goal: 'Check source beta', task: 'HEADER_WORK beta' },
    ] }, { id: 'spawn-1' })])
    // spawn_agent waits for its workers; their results return as its tool result
    // and the parent works on them in the same turn (long enough to observe).
    return fauxAssistantMessage('Summarising the returned results. '.repeat(40))
  }
  if (firstUser.includes('EDIT')) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [
      { name: 'Editable Worker', role: 'header-worker', goal: 'Check the EU fee tables', task: 'EDIT_WORK tables' },
    ] }, { id: 'spawn-edit' })])
    return fauxAssistantMessage('Delegated.')
  }
  if (firstUser.includes('ASK')) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('set_goal', { goal: 'Pick the first launch region' }, { id: 'goal-a' })])
    if (results.length === 1) return fauxAssistantMessage([fauxToolCall('read', { path: 'alpha.md' }, { id: 'read-a' })])
    return fauxAssistantMessage('I read the notes. Which region should I check first?')
  }
  if (firstUser.includes('PLAN')) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('set_goal', { goal: 'Plan the second launch' }, { id: 'goal-b' })])
    return fauxAssistantMessage('Planned.')
  }
  return fauxAssistantMessage('Ready.')
}`

async function launch() {
  f = await launchBoardFixture()
  await installFauxResponder(f, RESPONDER)
  await writeRole(f, 'header-worker', 'read, ask_user')
  await fs.writeFile(path.join(f.workspace, 'alpha.md'), '# Alpha notes\n')
}
const grantSpawn = async (actorId: string) => { await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actorId) }

test('T-E-009 during a team run the parent title shows its goal and the status row shows Working, Waiting on its sub-agents by name, then Working after they return; workers show their goals; at 360px the chip collapses to its dot', { annotation: [
  { type: 'plan', description: 'pi-agent-panel' },
  { type: 'covers', description: 'T-E-26.1.27' },
  { type: 'requirement-source', description: 'REQ-027: pi-agent-panel' },
  { type: 'requirement-source', description: 'REQ-015: agent-ui-redesign' },
  { type: 'requirement', description: 'REQ-015: When a chat has two completed sub-agents, the toolbar shall show no dot.' },
  { type: 'requirement', description: 'REQ-015: When the user opens In this chat for a chat with two completed sub-agents, the Sub-agents section shall show a count of two.' },
  { type: 'requirement', description: 'REQ-027: When an agent has a goal, the window header shall show the goal in its title.' },
  { type: 'requirement', description: 'REQ-027: While a parent runs a team turn, the status row shall show Working with activity before delegation and Working again after the workers return.' },
  { type: 'requirement', description: 'REQ-027: While a parent waits for its sub-agents, the activity line shall name those sub-agents.' },
  { type: 'requirement', description: 'REQ-027: When the canvas window is 360 pixels wide, the status chip shall collapse to its dot.' },
  { type: 'requirement', description: 'REQ-027: While the agent window is on the canvas, the status line shall stay on one line.' }
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  await launch()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const panelId = await f.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 1000, y: 80 })
  const header = f.page.getByTestId('panel-host-' + String(panelId))
  const history = await recordHeader(f, panelId)
  const surface = await focusPanel(f, panelId)
  await surface.getByTestId('chat-composer-input').fill('TEAM compare the providers')
  await surface.getByTestId('chat-composer-input').press('Enter')
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId), { timeout: E2E_TIMEOUT_20000_MS }).toBeTruthy()
  const chatId = await f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId)
  const actorId = `cate-agent:${await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())}:cate-direct:${chatId}`
  await grantSpawn(actorId)

  await test.step('the parent and workers show their goals in their window titles', async () => {
    await expect(observedWindowTab(f.page, panelId)).toContainText('Compare payment providers for launch', { timeout: E2E_TIMEOUT_30000_MS })
    // An actor can appear in the overview before its window is registered.
    await expect.poll(async () => (await overviewOf(f, actorId))?.subAgents.filter(item => item.actor.panelId).length ?? 0, { timeout: E2E_TIMEOUT_60000_MS }).toBe(2)
    const workers = (await overviewOf(f, actorId))!.subAgents
    for (const [name, goal] of [['Header Alpha', 'Check source alpha'], ['Header Beta', 'Check source beta']]) {
      const worker = workers.find(item => item.actor.name === name)!
      await expect(observedWindowTab(f.page, worker.actor.panelId!)).toContainText(goal)
    }
  })

  await test.step('the parent header went Working, then Waiting on both sub-agents by name, then Working again', async () => {
    await expect.poll(async () => (await overviewOf(f, actorId))?.subAgents.every(item => item.status === 'closed'), { timeout: E2E_TIMEOUT_90000_MS }).toBe(true)
    await expect.poll(async () => (await overviewOf(f, actorId))?.status, { timeout: E2E_TIMEOUT_60000_MS }).toBe('idle')
    const seen = await history()
    const firstWorking = seen.findIndex(entry => entry.startsWith('working|Working|') && entry.length > 'working|Working|'.length)
    const waiting = seen.findIndex(entry => entry.startsWith('waiting-on-sub-agents|Waiting on sub-agents|Waiting on 2 sub-agents · ') && entry.includes('Header Alpha') && entry.includes('Header Beta'))
    expect(firstWorking, seen.join('\n')).toBeGreaterThanOrEqual(0)
    expect(waiting, seen.join('\n')).toBeGreaterThan(firstWorking)
    expect(seen.slice(waiting + 1).some(entry => entry.startsWith('working|Working|')), seen.join('\n')).toBe(true)
  })

  await test.step('at the 360px minimum the status chip collapses to its dot', async () => {
    const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
    await f.page.evaluate(id => window.__cateE2E!.resizeNode(id!, { width: 360, height: 480 }), nodeId)
    const chip = header.getByTestId('status-chip')
    await expect(chip).toHaveText('')
    await expect(chip.getByTestId(/^agent-status-idle$/)).toHaveCount(1)
    await expect(header.getByTestId('agent-header')).toHaveCSS('flex-wrap', 'nowrap')
  })

  await test.step('T-E-26.1.27 the completed workers count appears in Sub-agents', async () => {
    const button = surface.getByTestId('slideout-button')
    await expect(button).toHaveText('')
    await expect(button.getByTestId('slideout-badge')).toHaveCount(0)
    await button.click()
    const subAgents = surface.getByRole('complementary', { name: 'In this chat' }).getByRole('button', { name: /^Sub-agents\b/ })
    await expect(subAgents.getByTestId('section-count')).toHaveText('2')
  })
})

test('T-E-010 switching window tabs shows each chat’s goal and files while the background tab keeps its status', { annotation: [
  { type: 'plan', description: 'pi-agent-panel' },
  { type: 'requirement', description: 'REQ-028: When the user switches agent window tabs, the window shall display the selected chat’s goal and overview together in the same render.' },
  { type: 'requirement', description: 'REQ-028: While a background chat needs input, the tab shall retain its needs-input status mark.' },
  { type: 'requirement', description: 'REQ-031: When the user returns to a chat with its overview open, the window shall show that chat’s open overview.' }
] }, async () => {
  await launch()
  const { panelId, actorId: askActor, surface } = await startPiPanel(f, { x: 1000, y: 80 }, 'ASK which region first')
  await expect.poll(async () => (await overviewOf(f, askActor))?.status, { timeout: E2E_TIMEOUT_30000_MS }).toBe('needs-input')
  await expect.poll(async () => (await overviewOf(f, askActor))?.files.length).toBe(1)
  await surface.getByTestId('slideout-button').click()
  await expect(surface.getByTestId('file-row').filter({ hasText: 'alpha.md' })).toBeVisible()

  const secondId = await addSiblingWindowTab(f.page, panelId, 'New Agent Chat')
  const second = f.page.getByTestId('panel-host-' + String(secondId))
  const askTab = observedWindowTab(f.page, panelId)

  await test.step('the new tab has its own goal and empty slide-out', async () => {
    await second.getByTestId('chat-composer-input').fill('PLAN the second launch')
    await second.getByTestId('chat-composer-input').press('Enter')
    await expect(observedWindowTab(f.page, secondId)).toContainText('Plan the second launch', { timeout: E2E_TIMEOUT_30000_MS })
    await second.getByTestId('slideout-button').click()
    await expect(second.getByTestId('slideout-empty')).toBeVisible()
    await expect(askTab.getByTestId(/^agent-status-needs-input$/)).toHaveCount(1)
  })

  await test.step('returning to the first tab restores its own goal and files', async () => {
    const firstFrame = await recordTabSwitch(f.page, secondId, panelId)
    await askTab.click()
    expect(await firstFrame()).toStrictEqual({ title: 'Pick the first launch region', files: ['alpha.md'], empty: false, overview: true, previousMounted: false })
    await expect(askTab).toContainText('Pick the first launch region')
    await expect(surface.getByTestId('file-row').filter({ hasText: 'alpha.md' })).toBeVisible()
    await expect(second).toHaveCount(0)
    const secondFrame = await recordTabSwitch(f.page, panelId, secondId)
    await observedWindowTab(f.page, secondId).click()
    expect(await secondFrame()).toStrictEqual({ title: 'Plan the second launch', files: [], empty: true, overview: true, previousMounted: false })
    await expect(askTab.getByTestId(/^agent-status-needs-input$/)).toHaveCount(1)
    await expect(second.getByTestId('slideout-empty')).toBeVisible()
  })
})

test('T-E-011 a person edits a worker goal in its window title and both overviews update', { annotation: [
  { type: 'plan', description: 'pi-agent-panel' },
  { type: 'requirement', description: 'REQ-029: When the user saves an edited worker goal from its title, the worker window shall display the revised goal in its title.' },
  { type: 'requirement', description: 'REQ-029: When the user saves an edited worker goal, the worker overview shall show the revised goal.' },
  { type: 'requirement', description: 'REQ-029: When the user saves an edited worker goal, the parent overview shall show the revised goal in the worker row.' }
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_120000_MS)
  await launch()
  const { panelId, actorId, surface } = await startPiPanel(f, { x: 1000, y: 80 }, 'EDIT delegate the fee check', grantSpawn)
  await expect.poll(async () => (await overviewOf(f, actorId))?.subAgents[0]?.status, { timeout: E2E_TIMEOUT_60000_MS }).toBe('needs-input')
  const worker = (await overviewOf(f, actorId))!.subAgents[0]
  await focusPanel(f, worker.actor.panelId!)
  const goal = observedWindowTab(f.page, worker.actor.panelId!)
  await expect(goal).toContainText('Check the EU fee tables')
  await goal.getByTestId('dock-tab-title').dblclick()
  const field = goal.getByRole('textbox', { name: 'Rename' })
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Check the EU fee tables')
  await field.fill('Check the EU and UK fee tables')
  await field.press('Enter')
  await expect(goal).toContainText('Check the EU and UK fee tables')
  await expect.poll(async () => (await overviewOf(f, worker.actor.id))?.goal).toBe('Check the EU and UK fee tables')
  await expect.poll(async () => (await overviewOf(f, actorId))?.subAgents[0]?.goal).toBe('Check the EU and UK fee tables')

  await test.step('the parent overview shows the edited goal in the worker row', async () => {
    await focusPanel(f, panelId)
    await surface.getByTestId('slideout-button').click()
    const row = surface.getByTestId(`sub-agent-row-${worker.actor.id}`)
    const toggle = row.getByTestId('sub-agent-toggle')
    await toggle.press('Enter')
    await expect(row).toHaveAttribute('data-expanded', 'true')
    await expect(row.getByText('Check the EU and UK fee tables', { exact: true })).toBeVisible()
  })
})

const fullGoal = 'x'.repeat(110)
const nearLimit = 'y'.repeat(108)
const emojiGoal = 'x'.repeat(54) + '😀' + 'x'.repeat(54) + '😀'

const goalScenarios = [
  {
    title: 'typing at 110 characters keeps the Voice goal and mid-text caret',
    requirements: [
      { type: 'plan', description: 'pi-agent-panel' },
      { type: 'requirement', description: 'REQ-029: When typing would take the Voice goal past 110 characters, the editor shall keep the existing draft and caret.' },
      { type: 'requirement', description: 'REQ-029: While a 110-character goal is being edited, the editor shall display 110 / 110.' },
    ],
    draft: fullGoal,
    method: 'press' as const,
    edits: ['Z', 'Q', 'Space'].map(input => ({ input, selection: [50, 50], value: fullGoal, caret: 50, counter: '110 / 110' })),
  },
  {
    title: 'replacing one character at the limit updates the Voice goal and advances the caret',
    requirements: [
      { type: 'plan', description: 'pi-agent-panel' },
      { type: 'requirement', description: 'REQ-029: When a selection is replaced within the 110-character limit, the editor shall accept the replacement at the selection.' },
    ],
    draft: fullGoal,
    method: 'press' as const,
    edits: [{ input: 'Z', selection: [50, 51], value: 'x'.repeat(50) + 'Z' + 'x'.repeat(59), caret: 51, counter: '110 / 110' }],
  },
  {
    title: 'a commit-style insertion keeps the Voice goal and caret on overflow and inserts text that fits',
    requirements: [
      { type: 'plan', description: 'pi-agent-panel' },
      { type: 'requirement', description: 'REQ-029: When a commit-style insertion would exceed the goal limit, the editor shall keep the existing draft and caret.' },
      { type: 'requirement', description: 'REQ-029: When a commit-style insertion stays within the goal limit, the editor shall insert the text at the caret.' },
    ],
    draft: nearLimit,
    method: 'insertText' as const,
    edits: [
      { input: 'ABC', selection: [40, 40], value: nearLimit, caret: 40, counter: '108 / 110' },
      { input: 'AB', selection: [40, 40], value: nearLimit.slice(0, 40) + 'AB' + nearLimit.slice(40), caret: 42, counter: '110 / 110' },
    ],
  },
  {
    title: 'the Voice goal counts each emoji as one character and replaces it at the limit',
    requirements: [
      { type: 'plan', description: 'pi-agent-panel' },
      { type: 'requirement', description: 'REQ-029: When the Voice goal contains an emoji, the editor shall count it as one character toward the 110-character limit.' },
    ],
    draft: emojiGoal,
    method: 'press' as const,
    edits: [
      { input: 'Q', selection: [20, 20], value: emojiGoal, caret: 20, counter: '110 / 110' },
      { input: 'R', selection: [54, 56], value: 'x'.repeat(54) + 'R' + 'x'.repeat(54) + '😀', caret: 55, counter: '110 / 110' },
    ],
  },
]

for (const scenario of goalScenarios) {
  test(`T-E-030 ${scenario.title}`, { annotation: scenario.requirements }, async () => {
    // Arrange a fresh Voice goal and a selection within its draft.
    await launch()
    await readyVoice(f)
    await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
    const surface = f.page.getByTestId('cate-agent-host-sidebar')
    const composer = surface.getByTestId('chat-composer-input')
    await composer.fill('PLAN a goal to edit')
    await composer.press('Enter')
    const goal = surface.getByTestId('header-goal')
    await expect(goal).toHaveText('Plan the second launch', { timeout: E2E_TIMEOUT_30000_MS })
    await goal.click()
    const field = surface.getByRole('textbox', { name: 'Goal' })
    await field.fill(scenario.draft)

    // Act and assert each edit in this scenario.
    for (const edit of scenario.edits) {
      await test.step(`${scenario.method} ${edit.input}`, async () => {
        await field.evaluate((element: HTMLTextAreaElement, [start, end]) => element.setSelectionRange(start, end), edit.selection)
        await f.page.keyboard[scenario.method](edit.input)
        await expect(field).toHaveValue(edit.value)
        await expect(surface.getByTestId('goal-counter')).toHaveText(edit.counter)
        expect(await field.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toStrictEqual([edit.caret, edit.caret])
      })
    }

    await test.step('Escape retains the saved goal', async () => {
      await field.press('Escape')
      await expect(goal).toHaveText('Plan the second launch')
    })
  })
}

test('T-E-023 editing the window title updates the goal and invalid input keeps the saved goal', {
  annotation: [
    { type: 'plan', description: 'window-top-declutter' },
    { type: 'requirement', description: 'REQ-019: When the user commits a valid goal by renaming the window title, the agent shall save the new goal.' },
  { type: 'requirement', description: 'REQ-019: While the goal appears in the window title, the agent window shall omit the separate goal row.' },
  { type: 'requirement', description: 'REQ-019: When the user submits an empty or overlong goal, the window shall display a name-length error below the rename field.' },
  { type: 'requirement', description: 'REQ-019: When the user submits an empty or overlong goal, the agent shall retain the previously saved goal.' }
  ]
}, async () => {
  await launch()
  const { panelId, actorId, surface } = await startPiPanel(f, { x: 1000, y: 80 }, 'PLAN a goal to edit')
  const title = observedWindowTab(f.page, panelId)
  const field = title.getByRole('textbox', { name: 'Rename' })

  await test.step('change the goal from the window title', async () => {
    await expect(title).toContainText('Plan the second launch', { timeout: E2E_TIMEOUT_30000_MS })
    await title.getByTestId('dock-tab-title').dblclick()
    await expect(field).toBeFocused()
    await expect(field).toHaveValue('Plan the second launch')
    await field.fill('Review the launch checklist')
    await field.press('Enter')
    await expect(title).toContainText('Review the launch checklist')
    await expect.poll(async () => (await overviewOf(f, actorId))?.goal).toBe('Review the launch checklist')
    await expect(surface.getByTestId(/^(?:header-goal|goal-row)$/)).toHaveCount(0)
  })

  await test.step('reject an overlong or empty value underneath the title field', async () => {
    await title.getByTestId('dock-tab-title').dblclick()
    await field.fill('x'.repeat(111))
    await field.press('Enter')
    const error = f.page.getByRole('alert').filter({ hasText: '1–110 characters' })
    await expect(error).toBeVisible()
    expect((await error.boundingBox())!.y).toBeGreaterThanOrEqual((await field.boundingBox())!.y + (await field.boundingBox())!.height)
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    expect((await overviewOf(f, actorId))?.goal).toBe('Review the launch checklist')
    await field.press('Escape')
    await expect(error).toHaveCount(0)
    await title.getByTestId('dock-tab-title').dblclick()
    await field.fill('')
    await field.press('Enter')
    await expect(error).toBeVisible()
    expect((await error.boundingBox())!.y).toBeGreaterThanOrEqual((await field.boundingBox())!.y + (await field.boundingBox())!.height)
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    expect((await overviewOf(f, actorId))?.goal).toBe('Review the launch checklist')
    await field.press('Escape')
    await expect(error).toHaveCount(0)
    await expect(title).toContainText('Review the launch checklist')
  })
})

test('T-E-024 a working window with details shown and Timeline off has one 35px row with activity, time, stats, Find, View and In this chat in order', {
  annotation: [
    { type: 'plan', description: 'window-top-declutter' },
    { type: 'requirement', description: 'REQ-020: While an agent is working in a window with details shown and Timeline off, the header shall show one 35-pixel row with status, activity and time on the left and statistics before the overview button on the right.' },
    { type: 'requirement', description: 'REQ-020: While a windowed agent header is displayed, the status row shall omit the owner dot.' },
    { type: 'requirement', description: 'REQ-020: While a windowed agent status row is displayed, the agent window shall omit the separate panel identity header.' },
    { type: 'requirement-source', description: 'REQ-005: agent-ui-redesign' },
    { type: 'requirement', description: 'REQ-005: While a working agent window shows details with Timeline off, the status row shall place Find, View and In this chat in that order after the statistics.' },
    { type: 'requirement-source', description: 'REQ-014: agent-ui-redesign' },
    { type: 'requirement', description: 'REQ-014: While a working agent window shows details with Timeline off, the header shall offer a Find in this chat button.' }
  ]
}, async () => {
  f = await launchBoardFixture()
  await f.page.evaluate(async () => {
    await window.electronAPI.settingsSet('agentDetailsDefault', 'shown')
    await window.electronAPI.settingsSet('agentTimeline', false)
  })
  await installFauxResponder(f, `(context) => {
    const last = JSON.stringify(context.messages.filter(message => message.role === 'user').at(-1) ?? '')
    return fauxAssistantMessage(last.includes('Study the details') ? 'Checking the source carefully. '.repeat(200) : 'Ready to begin.')
  }`, 40)
  const { surface } = await startPiPanel(f, { x: 1000, y: 80 }, 'Get ready')
  const row = surface.getByTestId('agent-header')
  await expect(row).toHaveAttribute('data-agent-header', 'idle', { timeout: E2E_TIMEOUT_30000_MS })
  const stats = surface.getByTestId('stat-line')
  await expect(stats).toBeVisible()
  const composer = surface.getByTestId('chat-composer-input')
  await composer.fill('Study the details')
  await composer.press('Enter')

  await expect(row).toHaveAttribute('data-agent-header', 'working')
  const working = surface.getByTestId('agent-header')
  await expect(working.getByTestId('header-activity')).toBeVisible()
  await expect(row).toHaveCSS('height', '35px')
  await expect(surface.getByTestId('agent-header')).toHaveCount(1)
  await expect(surface.getByTestId(/^(?:panel-header|goal-row)$/)).toHaveCount(0)
  await expect(row.getByTestId('owner-dot')).toHaveCount(0)
  const left = working.getByTestId('header-left')
  const right = working.getByTestId('header-right')
  const chip = left.getByTestId('status-chip')
  const activity = left.getByTestId('header-activity')
  const clock = left.getByTestId('header-time')
  const counts = right.getByTestId('stat-line')
  const button = right.getByTestId('slideout-button')
  await expect(chip).toBeVisible()
  await expect(counts).toBeVisible()
  await expect(button).toBeVisible()
  await expect(right.getByRole('button', { name: 'Find in this chat', exact: true })).toBeVisible()
  await expect(right.getByRole('button', { name: 'View: details and width', exact: true })).toBeVisible()
  // Keep a slot for every direct child so extra controls also fail the order check.
  const groupOrder = (group: typeof left, ids: string[]) => group.evaluate((element, ids) =>
    Array.from(element.children, child => {
      const elements = document.createTreeWalker(child, NodeFilter.SHOW_ELEMENT)
      for (let current: Node | null = elements.currentNode; current; current = elements.nextNode()) {
        const id = (current as HTMLElement).dataset?.testid
        if (id && ids.includes(id)) return id
      }
      return null
    }), ids)
  const expectedLeft = ['status-chip', 'header-activity', 'header-time']
  const expectedRight = ['stat-line', 'agent-find-button', 'agent-view-button', 'slideout-button']
  const [leftOrder, rightOrder] = await Promise.all([groupOrder(left, expectedLeft), groupOrder(right, expectedRight)])
  expect(leftOrder).toStrictEqual(expectedLeft)
  expect(rightOrder).toStrictEqual(expectedRight)
  const activityRight = await activity.evaluate(element => element.lastElementChild!.getBoundingClientRect().right)
  const clockGap = (await clock.boundingBox())!.x - activityRight
  expect(clockGap).toBeCloseTo(8, 0)
  await button.click()
  await expect(surface.getByTestId(/^slideout-(?:docked|overlay)$/)).toHaveAttribute('data-slideout-open', 'true')
})

test('T-E-016 the sidebar agent chat shows the header with its activity on its own line, and its overview is a flyout beside the sidebar', { annotation: [
  { type: 'plan', description: 'pi-agent-panel' },
  { type: 'requirement', description: 'REQ-037: While the watched chat appears in the right sidebar, the header shall place activity below the status line.' },
  { type: 'requirement', description: 'REQ-037: When the watched chat’s overview opens in the right sidebar, the flyout shall sit beside that sidebar on the canvas side.' },
  { type: 'requirement-source', description: 'REQ-042: voice-interface' },
  { type: 'requirement', description: 'REQ-042: When the watched conversation receives its first overview content, the system shall open its flyout automatically.' }
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_120000_MS)
  await launch()
  // The sidebar's Pi chat is in the Voice view since Phase 11.2-A.
  await readyVoice(f)
  await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
  const view = f.page.getByTestId('cate-agent-host-sidebar')
  await expect(view).toBeVisible({ timeout: E2E_TIMEOUT_15000_MS })
  const slideout = f.page.getByTestId('slideout-flyout')
  await expect(slideout).toHaveCount(0)
  const composer = view.getByTestId('chat-composer-input')
  await composer.fill('ASK from the sidebar')
  await composer.press('Enter')
  await expect(view.getByTestId('header-goal')).toHaveText('Pick the first launch region', { timeout: E2E_TIMEOUT_30000_MS })
  await expect(view.getByTestId(/^panel-needs-input(?:-pill)?$/)).toBeVisible({ timeout: E2E_TIMEOUT_30000_MS })
  const activity = view.getByTestId('header-activity-line')
  await expect(activity).toHaveText('Which region should I check first?')
  const status = view.getByTestId('header-line')
  await expect(status.getByTestId('header-activity')).toHaveCount(0)
  const line = await status.boundingBox()
  const own = await activity.boundingBox()
  expect(own!.y).toBeGreaterThanOrEqual(line!.y + line!.height - 1)
  expect(Math.round((await view.boundingBox())!.width)).toBeLessThanOrEqual(340)
  // Since Phase 11.2-C the sidebar's overview is a flyout on the canvas side of
  // the sidebar (Voice REQ-041 c2), never an overlay inside it. The chat's
  // first content (the file it read) opens it by itself (Voice REQ-042 c1).
  await expect(slideout).toHaveAttribute('data-slideout-open', 'true')
  await expect(slideout).toHaveCSS('position', 'fixed')
  await expect(view.getByTestId(/^slideout-(?:docked|overlay|flyout)$/)).toHaveCount(0)
  const files = slideout.getByTestId('section')
  await expect(files).toBeVisible()
  await expect(files).toHaveAttribute('data-section', 'files')
  const [box, sidebar] = await Promise.all([slideout.boundingBox(), f.page.getByTestId(/^sidebar-scrollarea-right$/).boundingBox()])
  expect(Math.abs(box!.x + box!.width - sidebar!.x)).toBeLessThanOrEqual(1)
})
