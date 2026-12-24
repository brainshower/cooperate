// Chat events — spawn card, return cards, close line, goal rows and the Return in chat jump — Phase 9.3 (REQ-039–REQ-042, REQ-045)
// Test Plan: pi-agent-panel §4.3.2–§4.3.5, §4.3.8
// A scripted real Pi parent (faux provider, one context-driven responder) spawns two
// workers that each ask a question and report done or failed; the questions are answered
// through the interrupt IPC. The first test walks the whole timeline in the parent's chat,
// live and after a reload, also one made with another workspace selected; the second declines the spawn; the third has the parent itself
// re-goal, wait for and close a worker. The first test also covers the accepted spawn
// batch (T-E-022), a person's goal edit (T-E-023), Return in chat (T-E-020)
// and View usage summary (T-E-024). Four independent theme cases check the
// shape of the return cards and typography of the close line (T-E-052).
// Goal rows are activity rows since Agent Activity Rows (Smaller Features), not boxed
// cards. Event card visuals are design-spec-verify's.

import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { E2E_TIMEOUT_10000_MS, E2E_TIMEOUT_120000_MS, E2E_TIMEOUT_180000_MS, E2E_TIMEOUT_30000_MS, E2E_TIMEOUT_60000_MS, E2E_TIMEOUT_90000_MS } from './fixtures/timeouts'
import { test, expect, type Locator } from '@playwright/test'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, overviewOf, startPiPanel, writeRole } from './fixtures/faux-pi'
import { trustAndOpenWorkspace } from './fixtures/workspace-trust'
import type { WindowPanelReport } from '../src/shared/types'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

const responder = `(context) => {
  const first = JSON.stringify(context.messages.find(m => m.role === 'user'))
  const results = context.messages.filter(m => m.role === 'toolResult')
  if (first.includes('EVENT_WORK')) {
    if (!results.length) return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: first.includes('FAIL') ? 'Finish beta?' : 'Finish alpha?', options: [{ label: 'Yes' }] }] }, { id: 'permission' })])
    if (results.length === 1) return fauxAssistantMessage([fauxToolCall('report_outcome', { outcome: first.includes('FAIL') ? 'failed' : 'done', summary: 'Checked **sources** and the '+String.fromCharCode(96)+'report'+String.fromCharCode(96) }, { id: 'outcome' })])
    return fauxAssistantMessage('Finished checking.')
  }
  if (!results.length) return fauxAssistantMessage([fauxToolCall('spawn_agent', { timeoutMs: first.includes('REGOAL') ? 1 : undefined, workers: [
    { name: 'Events Done', role: 'event-worker', narrative: 'Check the two sources independently', goal: 'Check alpha', task: 'EVENT_WORK DONE' },
    { name: 'Events Failed', role: 'event-worker', narrative: 'Check the two sources independently', goal: 'Check beta', task: 'EVENT_WORK FAIL' }
  ] }, { id: 'event-spawn' })])
  if (first.includes('REGOAL')) {
    const spawn = JSON.parse(results[0].content.find(c => c.type === 'text').text)
    const workers = spawn.spawnResults.filter(w => w.started)
    if (results.length === 1) return fauxAssistantMessage([fauxToolCall('set_goal', { actorId: workers[1].actorId, goal: 'Check revised beta for launch' }, { id: 're-goal' })])
    if (results.length === 2) return fauxAssistantMessage([fauxToolCall('agent_wait', { workerIds: workers.map(w => w.actorId) }, { id: 'wait' })])
    if (results.length === 3) return fauxAssistantMessage([fauxToolCall('close_panel', { panelId: 'Events Failed' }, { id: 'close' })])
  }
  return fauxAssistantMessage('Results received.')
}`
async function launch() {
  f = await launchBoardFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await installFauxResponder(f, responder)
  await writeRole(f, 'event-worker', 'ask_user, report_outcome')
}

function startTeam(prompt: string) {
  return startPiPanel(f, { x: 1000, y: 80 }, prompt, async id => {
    await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), id)
  })
}

async function answerWorkers(workerIds: string[]) {
  const pending = () => f.page.evaluate(() => window.electronAPI.interruptState())
  await expect.poll(async () => (await pending()).pending.filter(item => workerIds.includes(item.actor.id)).length).toBe(workerIds.length)
  for (const item of (await pending()).pending.filter(item => workerIds.includes(item.actor.id))) {
    await f.page.evaluate(id => window.electronAPI.interruptRespond({ id, resolution: 'accept', answer: { choices: [['Yes']] } }), item.id)
  }
}

const returnTitles = ['Events Done returned · done', 'Events Failed returned · failed']

async function expectReturns(surface: Locator) {
  const returns = surface.getByTestId('chat-event-return')
  await expect(returns).toHaveCount(2, { timeout: E2E_TIMEOUT_60000_MS })
  for (const title of returnTitles) await expect(returns.filter({ hasText: title })).toHaveCount(1)
}

function userMessages(surface: Locator) {
  return surface.getByTestId('message-role-user')
}

// windowPanelSync caps its debounce at one second, even during ongoing updates.
const MAX_PANEL_REPORT_DEBOUNCE_MS = 1_000

async function expectSavedLayout(ids: string[], expected: boolean[]) {
  // A raw renderer reload reads the saved layout, so wait for the worker windows to be recorded.
  await expect.poll(() => f.page.evaluate(async ({ root, ids }) => {
    const state = await window.electronAPI.projectStateLoad(root)
    return ids.map(id => Boolean(state?.workspace.panels?.[id]))
  }, { root: f.workspace, ids }), { timeout: E2E_TIMEOUT_10000_MS, message: 'saved parent and worker panels before reload' }).toStrictEqual(expected)
}

async function expectRestoredLayout(ids: string[], expected: boolean[]) {
  await expect.poll(() => f.page.evaluate(ids =>
    ids.map(id => Boolean(window.__cateE2E?.nodeForPanel(id))), ids),
  { timeout: E2E_TIMEOUT_10000_MS, message: 'restored parent and worker panels' }).toStrictEqual(expected)
}

async function holdNextWorkspaceCreate(workspaceId: string) {
  return f.app.evaluateHandle(({ ipcMain }, workspaceId) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const createChannel = 'workspace:create'
    const reportChannel = 'window:panelsReport'
    const create = handlers.get(createChannel)!
    const report = handlers.get(reportChannel)!
    let senderId: number | undefined
    let release = () => {}
    const ready = new Promise<void>(resolve => { release = resolve })
    const reports: string[][] = []

    ipcMain.removeHandler(createChannel)
    ipcMain.handle(createChannel, async (event, options: { id?: string } | undefined) => {
      if (senderId === undefined && options?.id === workspaceId) {
        senderId = event.sender.id
        await ready
      }
      return create(event, options)
    })
    ipcMain.removeHandler(reportChannel)
    ipcMain.handle(reportChannel, (event, panels: WindowPanelReport[], unloaded?: string[]) => {
      if (event.sender.id === senderId) reports.push(panels.map(panel => panel.panelId))
      return report(event, panels, unloaded)
    })
    return {
      arrived: () => senderId !== undefined,
      reports,
      restore: () => {
        ipcMain.removeHandler(createChannel)
        ipcMain.handle(createChannel, create)
        ipcMain.removeHandler(reportChannel)
        ipcMain.handle(reportChannel, report)
        release()
      },
    }
  }, workspaceId)
}

async function reportAfterOpeningTerminal() {
  return f.page.evaluate(async timeout => {
    let terminalId = ''
    let stop = () => {}
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const panels = await new Promise<WindowPanelReport[]>((resolve, reject) => {
        stop = window.electronAPI.onWindowPanelsChanged(panels => {
          if (panels.some(panel => panel.panelId === terminalId)) resolve(panels)
        })
        timer = setTimeout(() => reject(new Error('the new terminal never reached main')), timeout)
        const node = window.__cateE2E!.createTerminal({ x: 80, y: 80 })
        terminalId = window.__cateE2E!.nodes().find(candidate => candidate.id === node)!.panelId!
      })
      return { terminalId, panels }
    } finally {
      stop()
      clearTimeout(timer)
    }
  }, E2E_TIMEOUT_30000_MS)
}

async function workerGoal(panelId: string, goal: string) {
  const host = f.page.getByTestId(`panel-host-${panelId}`)
  const changed = host.getByTestId('chat-event-goal')
    .filter({ hasText: goal })
  await expect(changed).toHaveCount(1)
  return changed
}

test('T-E-018 two workers return as two cards with no close line until a window closes, live and after reload',
  { annotation: [
    { type: 'covers', description: 'T-E-020, T-E-022, T-E-023, T-E-024' },
    { type: 'requirement', description: 'REQ-039: When the parent spawns two workers successfully, the system shall show one spawn card with a live status dot and a Go to window action for each worker.' },
    { type: 'requirement', description: 'REQ-040: When the two workers return, the parent chat shall show their outcomes as separate return cards in place of raw delivery rows live and after reload.' },
    { type: 'requirement', description: 'REQ-040: When a worker’s window remains open during a reload of its slowly restored workspace, the parent chat shall omit a close line for that worker.' },
    { type: 'requirement', description: 'REQ-040: When a worker’s workspace is deferred during a reload with another workspace selected, the parent chat shall omit a close line for its still-open worker window.' },
    { type: 'requirement', description: 'REQ-040: When the user closes a returned worker’s window, the parent chat shall record one close line naming the worker and attributing the close to the user.' },
    { type: 'requirement', description: 'REQ-041: When a person changes a worker’s goal, the system shall show the change in the worker’s chat with attribution to the person and no goal row in the parent’s chat.' },
    { type: 'requirement', description: 'REQ-042: When the user chooses Return in chat on a worker’s row, the system shall jump to and highlight that worker’s return card.' },
    { type: 'requirement', description: 'REQ-045: When the user chooses View usage summary for a finished worker, the system shall jump to and highlight its Final stats.' }
  ] },
  async () => {
    test.setTimeout(E2E_TIMEOUT_180000_MS)
    await launch()
    const parent = await startTeam('EVENT_TEAM')

    const { workers, worker } = await test.step('the parent spawns two workers: one spawn card with two worker lines', async () => {
      await expect.poll(async () => (await overviewOf(f, parent.actorId))?.subAgents.length, { timeout: E2E_TIMEOUT_60000_MS }).toBe(2)
      await f.page.evaluate(id => { const node = window.__cateE2E!.nodeForPanel(id); window.__cateE2E!.resizeNode(node!, { width: 820, height: 760 }) }, parent.panelId)
      const workers = (await overviewOf(f, parent.actorId))!.subAgents
      await expect(parent.surface.getByTestId('spawn-card')).toHaveCount(1)
      await expect(parent.surface.getByTestId(/^spawn-worker-/)).toHaveCount(2)
      // Each worker's dot follows its question to Needs You (T-E-022).
      for (const { actor } of workers) {
        const line = parent.surface.getByTestId(`spawn-worker-${actor.id}`)
        await expect(line.getByTestId(/^agent-status-needs-input$/)).toHaveCount(1, { timeout: E2E_TIMEOUT_30000_MS })
        await expect(line.getByRole('button', { name: 'Go to window', exact: true })).toBeVisible()
      }
      await expect(parent.surface.getByTestId('chat-event-goal')).toHaveCount(0)
      return { workers, worker: workers.find(w => w.actor.name === 'Events Failed')! }
    })

    await test.step('a person changes a worker goal: "by you" in the worker chat, nothing in the parent chat', async () => {
      await f.page.evaluate(id => window.electronAPI.agentSetGoal(id, 'Check the revised beta'), worker.actor.id)
      // "by <name>" sits in the row's expanded detail.
      const humanGoal = await workerGoal(worker.actor.panelId!, 'Check the revised beta')
      await expect(humanGoal).toContainText('Changed goal')
      await expect(humanGoal).toContainText('Check the revised beta')
      // The worker's panel sits off-screen on the canvas, so the chevron is clicked through the DOM.
      await humanGoal.getByRole('button', { name: 'Expand details', exact: true }).dispatchEvent('click')
      await expect(humanGoal).toContainText('by you')
      await expect(parent.surface.getByTestId('chat-event-goal')).toHaveCount(0)
    })

    await test.step('both workers return: two return cards with their outcomes, no raw delivery rows, no close line', async () => {
      await answerWorkers(workers.map(({ actor }) => actor.id))
      await expectReturns(parent.surface)
      // The summary goes through the chat's Markdown renderer: its inline code is code.
      const returns = parent.surface.getByTestId('chat-event-return')
      const code = returns.getByTestId('chat-markdown-code')
      await expect(code).toHaveText(['report', 'report'])
      await expect(parent.surface.getByTestId('chat-event-close')).toHaveCount(0)
      // The only user row is the first prompt: the marked worker deliveries are hidden.
      await expect(userMessages(parent.surface)).toHaveCount(1)
    })

    await test.step('View usage summary in the finished worker jumps to its Final stats', async () => {
      const finished = await focusPanel(f, worker.actor.panelId!)
      const failedFinalHeading = /Assignment failed|Saved usage snapshot · recorded as failed/i
      const finalStats = finished.getByTestId('chat-event-snapshot')
        .filter({ hasText: failedFinalHeading })
      await expect(finalStats).toHaveCount(1)
      await finished.getByRole('button', { name: 'View usage summary', exact: true }).click()
      const message = finished.getByTestId(/^message-id-/)
        .filter({ has: f.page.getByTestId('chat-event-snapshot').filter({ hasText: failedFinalHeading }) })
      await expect(message).toHaveAttribute('data-jump-highlight', 'true')
    })

    await test.step('Return in chat on the worker row jumps to that worker\'s return card', async () => {
      await focusPanel(f, parent.panelId)
      await parent.surface.getByTestId('slideout-button').click()
      const row = parent.surface.getByTestId('sub-agent-row-' + String(worker.actor.id))
      await row.getByTestId('sub-agent-toggle').click()
      await row.getByRole('button', { name: 'Return in chat', exact: true }).click()
      const target = f.page.getByTestId('chat-event-return').filter({ hasText: 'Events Failed returned' })
      const message = parent.surface.getByTestId(/^message-id-/)
        .filter({ has: target })
      await expect(message).toHaveAttribute('data-jump-highlight', 'true')
      const highlightCount = await parent.surface.evaluate(surface => {
        const descendants = document.createTreeWalker(surface, NodeFilter.SHOW_ELEMENT)
        let count = 0
        while (descendants.nextNode()) {
          if ((descendants.currentNode as Element).hasAttribute('data-jump-highlight')) count++
        }
        return count
      })
      expect(highlightCount).toBe(1)
      await expect(message.getByTestId('chat-event-return')).toContainText('Events Failed returned')
    })

    await test.step('Go to window on a worker line brings that worker\'s panel into view and makes it active', async () => {
      const workerNode = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.actor.panelId!))!
      await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 5000, y: 4000 }), workerNode)
      await focusPanel(f, parent.panelId)
      // Off-screen nodes are culled, so "out of view" is either absent or outside the window.
      const node = f.page.getByTestId(`canvas-node-${workerNode}`)
      const inView = () => node.evaluateAll(nodes => nodes.some(element => {
        const rect = element.getBoundingClientRect()
        return rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight
      }))
      expect(await inView()).toBe(false)
      const workerLine = parent.surface.getByTestId(`spawn-worker-${worker.actor.id}`)
      await workerLine.getByRole('button', { name: 'Go to window', exact: true }).click()
      await expect.poll(inView, { timeout: E2E_TIMEOUT_10000_MS }).toBe(true)
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(worker.actor.panelId)
      await focusPanel(f, parent.panelId)
    })

    const panelIds = [parent.panelId, ...workers.map(({ actor }) => actor.panelId!)]
    const afterClose = panelIds.map(id => id !== worker.actor.panelId)
    const workersWorkspace = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const survivingPanelId = workers.find(({ actor }) => actor.name === 'Events Done')!.actor.panelId!

    await test.step('after reload with the worker window still open, both returns persist without a close line', async () => {
      const allOpen = panelIds.map(() => true)
      await expectSavedLayout(panelIds, allOpen)
      await f.page.clock.install()
      // Hold the first matching workspace:create during restore while the renderer has time to report its partial layout.
      const gate = await holdNextWorkspaceCreate(workersWorkspace)
      try {
        await f.page.reload({ waitUntil: 'domcontentloaded' })
        await expect.poll(() => gate.evaluate(gate => gate.arrived()), {
          timeout: E2E_TIMEOUT_10000_MS, message: 'selected workspace restore reached main',
        }).toBe(true)
        await f.page.clock.runFor(MAX_PANEL_REPORT_DEBOUNCE_MS)
        // Flush prior invocations from the same renderer before reading the reports at main.
        await f.page.evaluate(() => window.electronAPI.sidebarSessionGet())
        const reports = await gate.evaluate(gate => gate.reports)
        expect(reports.filter(panels => panelIds.some(id => !panels.includes(id))),
          'no incomplete panel inventory while selected workspace restoration is held').toStrictEqual([])
      } finally {
        await gate.evaluate(gate => gate.restore())
        await gate.dispose()
      }
      await expectRestoredLayout(panelIds, allOpen)
      await expect.poll(() => f.page.evaluate(ids => {
        const routes = window.__cateE2E!.windowPanelRoutes()
        return ids.every(id => routes.some(panel => panel.panelId === id))
      }, panelIds)).toBe(true)
      const restored = await focusPanel(f, parent.panelId)
      await expectReturns(restored)
      await expect(restored.getByTestId('chat-event-close')).toHaveCount(0)
      await expect(userMessages(restored)).toHaveCount(1)
    })

    await test.step('closing the worker window adds one close line "window closed by you"', async () => {
      await f.page.evaluate(id => window.__cateE2E!.closePanel(id), worker.actor.panelId!)
      const close = parent.surface.getByTestId('chat-event-close')
      await expect(close).toHaveCount(1)
      await expect(close).toContainText('Events Failed')
      await expect(close).toContainText('window closed by you')
    })

    await test.step('after another reload the parent chat shows the same two returns and one close line', async () => {
      await expectSavedLayout(panelIds, afterClose)
      await f.page.reload()
      await expectRestoredLayout(panelIds, afterClose)
      const restored = await focusPanel(f, parent.panelId)
      await expectReturns(restored)
      const close = restored.getByTestId('chat-event-close')
      await expect(close).toHaveCount(1)
      await expect(close).toContainText('Events Failed')
      await expect(close).toContainText('window closed by you')
      await expect(userMessages(restored)).toHaveCount(1)
    })

    await test.step('a reload while another workspace is selected adds no close line for the open worker window', async () => {
      // The workers' workspace comes back listed but deferred until it is selected.
      const otherRoot = path.join(f.userData, 'other-workspace')
      mkdirSync(otherRoot)
      const otherWorkspace = await f.page.evaluate(() => window.__cateE2E!.addWorkspace('Other'))
      await f.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), otherWorkspace)
      await trustAndOpenWorkspace(f.page, otherRoot)
      await expect.poll(async () => (await f.page.evaluate(() => window.electronAPI.sidebarSessionGet()))?.selected).toBe(otherRoot)
      await f.page.reload()
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E?.selectedWorkspaceId())).toBe(otherWorkspace)
      // The canvas shown is the other workspace's, without the parent's window.
      expect(await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), parent.panelId)).toBeNull()
      // In the first main union containing the newly opened terminal, the deferred worker is still present.
      const { terminalId, panels } = await reportAfterOpeningTerminal()
      expect(panels.find(panel => panel.panelId === terminalId)?.workspaceId).toBe(otherWorkspace)
      expect(panels.find(panel => panel.panelId === survivingPanelId)?.workspaceId).toBe(workersWorkspace)
      await f.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), workersWorkspace)
      await expectRestoredLayout(panelIds, afterClose)
      const restored = await focusPanel(f, parent.panelId)
      await expectReturns(restored)
      const close = restored.getByTestId('chat-event-close')
      await expect(close).toHaveCount(1)
      await expect(close).toContainText('Events Failed')
      await expect(close).toContainText('window closed by you')
      await expect(userMessages(restored)).toHaveCount(1)
    })
  })

const returnThemes = [
  { theme: 'dark-cold', surface: '#18181a' },
  { theme: 'dark-warm', surface: '#1d1c1a' },
  { theme: 'clay-light', surface: '#f5f3ed' },
  { theme: 'one-light', surface: '#fafafa' },
]
for (const { theme, surface } of returnThemes) {
  test(`T-E-052 return cards and the close line keep their shape in ${theme}`,
    { annotation: { type: 'requirement', description: 'REQ-040: When worker returns and a window close appear in the parent chat, the system shall show the return cards with a 10px radius and the close line as a 12px Agents activity row.' } },
    async () => {
      test.setTimeout(E2E_TIMEOUT_120000_MS)
      await launch()
      const parent = await startTeam('EVENT_TEAM')
      await expect.poll(async () => (await overviewOf(f, parent.actorId))?.subAgents.length, { timeout: E2E_TIMEOUT_60000_MS }).toBe(2)
      const workers = (await overviewOf(f, parent.actorId))!.subAgents
      const worker = workers.find(worker => worker.actor.name === 'Events Failed')!
      await answerWorkers(workers.map(({ actor }) => actor.id))
      await expectReturns(parent.surface)
      await f.page.evaluate(id => window.__cateE2E!.closePanel(id), worker.actor.panelId!)
      const close = parent.surface.getByTestId('chat-event-close')
      const activity = close.getByTestId(/^activity-family-agents$/)
      await expect(close).toHaveCount(1)

      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      await expect.poll(() => f.page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--surface-0').trim())).toBe(surface)
      for (const title of returnTitles) {
        const card = parent.surface.getByTestId('chat-event-return').filter({ hasText: title })
        await card.scrollIntoViewIfNeeded()
        await expect(card).toHaveCSS('border-radius', '10px')
      }
      await expect(activity).toHaveAttribute('data-activity-family', 'agents')
      await expect(activity).toHaveCSS('font-size', '12px')
    })
}

test('T-E-017 declined authorization lists both not-started workers and creates no sub-agent rows', { annotation: { type: 'requirement', description: 'REQ-039: When the user declines authorization to spawn workers, the system shall list both not-started workers and create no sub-agent rows.' } }, async () => {
  test.setTimeout(E2E_TIMEOUT_90000_MS)
  await launch()
  const parent = await startPiPanel(f, { x: 1000, y: 80 }, 'EVENT_TEAM decline')
  await expect.poll(async () => (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.length, { timeout: E2E_TIMEOUT_30000_MS }).toBeGreaterThan(0)
  const pending = (await f.page.evaluate(() => window.electronAPI.interruptState())).pending
  for (const item of pending) await f.page.evaluate(id => window.electronAPI.interruptRespond({ id, resolution: 'decline' }), item.id)
  const spawn = parent.surface.getByTestId('spawn-card')
  await expect(spawn).toContainText('Spawned 0 of 2', { timeout: E2E_TIMEOUT_30000_MS })
  const lines = spawn.getByTestId('spawn-not-started-worker')
  await expect(lines).toHaveCount(2)
  for (const name of ['Events Done', 'Events Failed']) {
    const line = lines.filter({ has: f.page.getByText(name, { exact: true }) })
    await expect(line).toContainText('Not started')
    await expect(line.getByRole('button', { name: 'Go to window', exact: true })).toHaveCount(0)
  }
  await expect(parent.surface.getByTestId('button')).toHaveCount(0)
  expect((await overviewOf(f, parent.actorId))?.subAgents).toStrictEqual([])
  await parent.surface.getByTestId('slideout-button').click()
  await expect(parent.surface.getByTestId(/^sub-agent-row-/)).toHaveCount(0)
})

test('T-E-019 the parent re-goals a worker: one goal row in each chat, then it waits and closes the worker window itself',
  { annotation: [
    { type: 'covers', description: 'T-I-019' },
    { type: 'requirement', description: 'REQ-041: When a parent changes a worker’s goal, the system shall show the goal change in both chats with the worker and parent named in the parent’s expanded detail and the old goal struck through.' },
    { type: 'requirement', description: 'REQ-040: When the parent waits for its workers and then closes a worker’s window, the system shall show their return cards without raw delivery rows and one close line attributed to the parent.' }
  ] },
  async () => {
    test.setTimeout(E2E_TIMEOUT_120000_MS)
    await launch()
    const parent = await startTeam('REGOAL_TEAM')

    const workers = await test.step('the parent\'s chat shows one goal row "for Events Failed, by <parent>" with the old goal', async () => {
      const goal = parent.surface.getByTestId('chat-event-goal')
      await expect(goal).toHaveCount(1, { timeout: E2E_TIMEOUT_60000_MS })
      // The row shows "Changed goal <goal>"; its expanded detail shows "for <worker>, by <name>".
      await expect(goal).toContainText('Changed goal')
      await goal.getByRole('button', { name: 'Expand details', exact: true }).click()
      const parentName = (await overviewOf(f, parent.actorId))!.actor.name
      await expect(goal).toContainText(`for Events Failed, by ${parentName}`)
      await expect(goal.getByText('Check beta', { exact: true })).toHaveCSS('text-decoration-line', 'line-through')
      return (await overviewOf(f, parent.actorId))!.subAgents
    })

    await test.step('the worker\'s own chat shows the new goal', async () => {
      const beta = workers.find(w => w.actor.name === 'Events Failed')!
      const goal = await workerGoal(beta.actor.panelId!, 'Check revised beta for launch')
      await expect(goal).toContainText('Changed goal')
    })

    await test.step('the parent waits on its workers; their returns arrive through the wait', async () => {
      await expect.poll(async () => (await overviewOf(f, parent.actorId))?.status).toBe('waiting-on-sub-agents')
      await answerWorkers(workers.map(({ actor }) => actor.id))
      await expect(parent.surface.getByTestId('chat-event-return')).toHaveCount(2, { timeout: E2E_TIMEOUT_30000_MS })
      await expect(userMessages(parent.surface)).toHaveCount(1)
    })

    await test.step('the parent closes the worker window: exactly one close line "window closed by <parent>"', async () => {
      await expect(parent.surface.getByTestId('chat-event-close')).toHaveCount(1, { timeout: E2E_TIMEOUT_30000_MS })
      await expect(parent.surface.getByTestId('chat-event-close')).toContainText(`window closed by ${(await overviewOf(f, parent.actorId))!.actor.name}`)
      // The accepted set_goal rendered no tool card of its own (REQ-041 c6).
      await expect(parent.surface.getByTestId(/^tool-call-id-re-goal$/)).toHaveCount(0)
    })
  })
