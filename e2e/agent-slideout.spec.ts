// Agent panel overview (the slide-out) — open, resize and close; sub-agent, resource and file rows — Phase 9.2 (REQ-016, REQ-027, REQ-031, REQ-032, REQ-033, REQ-034, REQ-035, REQ-037; Voice REQ-043)
// Test Plans: pi-agent-panel §4.2.5, §4.2.6, §4.2.7, §4.2.9, agent-ui-redesign §4.1.7, §4.4.1
// Phase 26a REQ-007, REQ-015: T-E-26.1.22 (a Sub-agents row's spawn shortcut) is a step in T-E-013,
// which builds the live team the row needs. T-E-26.1.28 uses that team's pending questions.
// A scripted real Pi (faux provider, fixtures/faux-pi.ts) on the board fixture, one
// agent panel per test. The slide-out is opened from the header button and driven by
// pointer and keyboard; layout is read from the real Chromium layout. Workers, the
// browser and the editor are moved through the harness so "out of view" is
// deterministic. T-E-028 also checks the section boxes of Voice REQ-043 (Voice
// Interface Test Plan §4.5.3); that plan's own short IDs are not used here, so it is
// not named on the Test Plan line. The unit cases T-U-073 (truncation) and T-U-035 /
// T-U-078 (recording, dispatch) are below E2E.

import { E2E_TIMEOUT_10000_MS, E2E_TIMEOUT_120000_MS, E2E_TIMEOUT_150000_MS, E2E_TIMEOUT_15000_MS, E2E_TIMEOUT_30000_MS, E2E_TIMEOUT_60000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { chooseNativeMenu } from './fixtures/board-test'
import { focusPanel, installFauxResponder, openFauxGate, observedWindowTab, overviewOf, startPiPanel, writeRole } from './fixtures/faux-pi'
import { readyVoice } from './fixtures/voice-mode'

let f: BoardFixture
let server: http.Server | undefined

test.afterEach(async () => { await f?.close(); await new Promise(resolve => server ? server.close(resolve) : resolve(undefined)); server = undefined })

function responder(url: string) {
  return `(context) => {
  const firstUser = JSON.stringify(context.messages.find(message => message.role === 'user') ?? '')
  const results = context.messages.filter(message => message.role === 'toolResult')
  if (firstUser.includes('SLIDE_WORK')) return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Which market first?', options: [{ label: 'EU' }] }] }, { id: 'ask-1' })])
  if (firstUser.includes('TEAM')) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('spawn_agent', { timeoutMs: 50, workers: [
      { name: 'Slide Alpha', role: 'slide-worker', goal: 'Check market alpha', task: 'SLIDE_WORK alpha' },
      { name: 'Slide Beta', role: 'slide-worker', goal: 'Check market beta', task: 'SLIDE_WORK beta' },
    ] }, { id: 'spawn-1' })])
    return fauxAssistantMessage('The workers are asking about markets.\\n\\n' + 'Market comparison background.\\n\\n'.repeat(36))
  }
  if (firstUser.includes('OPEN_EDITOR')) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('bash', { command: 'cooperate editor open alpha.md' }, { id: 'editor-1' })])
    return fauxAssistantMessage('Opened the alpha editor.')
  }
  if (firstUser.includes('TOUCH')) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('browser_open', { url: ${JSON.stringify(url)} }, { id: 'open-1' })])
    if (results.length === 1) return fauxAssistantMessage([fauxToolCall('read', { path: 'alpha.md' }, { id: 'read-1' })])
    return fauxAssistantMessage('Read the notes and the page.')
  }
  return fauxAssistantMessage('Ready.')
}`
}

async function launch() {
  server = http.createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end('<html><head><title>Fees page</title></head><body><h1>Fees</h1></body></html>') })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  f = await launchBoardFixture()
  await f.page.evaluate(async () => { await window.electronAPI.settingsSet('cliBrowserControlEnabled', true); await window.electronAPI.settingsSet('cliBrowserReadEnabled', true) })
  await installFauxResponder(f, responder(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`))
  await writeRole(f, 'slide-worker', 'read, ask_user')
  await fs.writeFile(path.join(f.workspace, 'alpha.md'), '# Alpha notes\n')
  await f.page.evaluate(() => window.__cateE2E!.setZoom(1))
}
const grantSpawn = async (actorId: string) => { await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actorId) }
const width = (locator: ReturnType<BoardFixture['page']['locator']>) => locator.evaluate(element => Math.round(element.getBoundingClientRect().width / (window.__cateE2E!.zoom() || 1)))

test('T-E-012 the overview opens, resizes by drag without animating and closes; another agent panel opens at the remembered width; a narrow panel overlays and Esc closes it', { annotation: [
  { type: 'requirement', description: 'REQ-031: When an agent window opens, the overview shall initially be closed.' },
  { type: 'requirement', description: 'REQ-031: When the overview first opens in a wide window, the overview shall open docked at 286 pixels.' },
  { type: 'requirement', description: 'REQ-031: While an overview has no entries, the overview shall show its empty-state message.' },
  { type: 'requirement', description: 'REQ-031: While the user drags the overview edge, the overview shall follow the pointer without a width animation.' },
  { type: 'requirement', description: 'REQ-031: When the user clicks the overview’s Close button, the agent window shall close the overview.' },
  { type: 'requirement-source', description: 'REQ-015: agent-ui-redesign' },
  { type: 'requirement', description: 'REQ-015: While In this chat is open in an agent window, the close button shall be named Close In this chat.' },
  { type: 'requirement', description: 'REQ-031: When an overview opens in another agent window, the overview shall reuse the width last set by the user.' },
  { type: 'requirement', description: 'REQ-031: When an overview opens in a 470-pixel agent window, the overview shall overlay the chat at the remembered width.' },
  { type: 'requirement', description: 'REQ-031: When the user presses Escape with the overview overlaid, the window shall close the overview.' },
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_120000_MS)
  await launch()
  const first = await f.page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 400, y: 80 }))
  const second = await f.page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 400, y: 700 }))

  await test.step('open the overview, drag its edge 60px wider, close it', async () => {
    const surface = await focusPanel(f, first)
    const button = surface.getByTestId('slideout-button')
    const slideout = surface.getByTestId(/^slideout-(?:docked|overlay)$/)
    await expect(button).toBeVisible()
    await expect(slideout).toHaveCount(0)
    await button.click()
    await expect(slideout).toHaveAttribute('data-slideout', 'docked')
    await expect.poll(() => width(slideout)).toBe(286)
    await expect(surface.getByTestId('slideout-empty')).toHaveText('Sub-agents, resources and files this agent uses will appear here.')
    const handle = surface.getByTestId(/^dock-resize-handle-horizontal$/)
    const box = (await handle.boundingBox())!
    await f.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await f.page.mouse.down()
    // The E2E build zeroes transition durations, so read the declared motion.
    const motion = () => slideout.evaluate(element => (element as HTMLElement).style.transition)
    await expect.poll(motion).toBe('none')
    await f.page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2, { steps: 6 })
    await expect.poll(() => width(slideout)).toBe(346)
    await expect.poll(motion).toBe('none')
    await f.page.mouse.up()
    await expect.poll(() => width(slideout)).toBe(346)
    await expect.poll(motion).toBe('width 200ms ease-in-out')
    const close = slideout.getByRole('button', { name: 'Close In this chat', exact: true })
    await expect(close).toBeVisible()
    await close.click()
    await expect(slideout).toHaveCount(0)
  })

  const surface = f.page.getByTestId('panel-host-' + String(second))

  await test.step('another agent panel opens its overview at the remembered width', async () => {
    await focusPanel(f, second)
    await surface.getByTestId('slideout-button').click()
    const slideout = surface.getByTestId(/^slideout-(?:docked|overlay)$/)
    await expect.poll(() => width(slideout)).toBe(346)
    const close = slideout.getByRole('button', { name: 'Close In this chat', exact: true })
    await expect(close).toBeVisible()
    await close.click()
    await expect(slideout).toHaveCount(0)
  })

  await test.step('a 470px panel overlays the chat at the same width, and Esc closes it', async () => {
    const node = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), second)
    await f.page.evaluate(id => window.__cateE2E!.resizeNode(id!, { width: 470, height: 480 }), node)
    await surface.getByTestId('slideout-button').click()
    await expect(surface.getByTestId(/^slideout-(?:docked|overlay)$/)).toHaveAttribute('data-slideout', 'overlay')
    await expect(surface.getByTestId(/^slideout-(?:docked|overlay)$/)).toHaveCSS('position', 'absolute')
    await expect.poll(() => width(surface.getByTestId(/^slideout-(?:docked|overlay)$/))).toBe(346)
    await f.page.keyboard.press('Escape')
    await expect(surface.getByTestId(/^slideout-(?:docked|overlay)$/)).toHaveCount(0)
  })
})

test('T-E-013 two sub-agent rows expand together; Pause pauses one questioning worker and not its questioning sibling; Resume; Go to window reveals the worker', { annotation: [
  { type: 'plan', description: 'pi-agent-panel' },
  { type: 'covers', description: 'T-E-26.1.22' },
  { type: 'covers', description: 'T-E-26.1.28' },
  { type: 'requirement-source', description: 'REQ-033: pi-agent-panel' },
  { type: 'requirement-source', description: 'REQ-035: pi-agent-panel' },
  { type: 'requirement-source', description: 'REQ-007: agent-ui-redesign' },
  { type: 'requirement-source', description: 'REQ-015: agent-ui-redesign' },
  { type: 'requirement', description: 'REQ-033: While the user hovers or focuses a reachable worker row, the row shall show its Go to window shortcut.' },
  { type: 'requirement', description: 'REQ-033: When the user expands a second worker row, the overview shall keep the first row expanded.' },
  { type: 'requirement', description: 'REQ-033: When the user pauses a questioning worker from its row, the system shall pause only that worker.' },
  { type: 'requirement', description: 'REQ-033: When the user resumes an actor-paused worker from its row, the system shall lift that actor pause.' },
  { type: 'requirement', description: 'REQ-035: When the user chooses Go to window for an open worker, the canvas shall reveal its window.' },
  { type: 'requirement', description: 'REQ-015: When the user clicks Spawn in chat for a worker whose spawn row is hidden, the conversation shall scroll that worker’s work mark into view.' },
  { type: 'requirement', description: 'REQ-015: While a sub-agent needs input with chat details hidden, the toolbar shall show an orange dot with no number.' },
  { type: 'requirement', description: 'REQ-007: When the user follows the Spawn in chat shortcut with details hidden, the corresponding work mark shall become visible.' },
  { type: 'requirement', description: 'REQ-007: When the user follows the Spawn in chat shortcut with details hidden, the work box shall open pinned.' },
  { type: 'requirement', description: 'REQ-007: When the pinned work box opens from Spawn in chat, the box shall outline the step that spawned the worker.' },
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_150000_MS)
  await launch()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'hidden'))
  const { panelId, actorId, surface } = await startPiPanel(f, { x: 400, y: 80 }, 'TEAM check two markets', grantSpawn)
  await expect.poll(async () => (await overviewOf(f, actorId))?.subAgents.map(item => item.status), { timeout: E2E_TIMEOUT_60000_MS }).toStrictEqual(['needs-input', 'needs-input'])
  const [first, second] = (await overviewOf(f, actorId))!.subAgents
  await focusPanel(f, panelId)
  const button = surface.getByTestId('slideout-button')

  await test.step('T-E-26.1.28 a pending question marks the button with an unnumbered orange dot', async () => {
    const dot = button.getByTestId('slideout-badge')
    await expect(dot).toBeVisible()
    await expect(dot).toHaveAttribute('data-slideout-badge', 'needs-input')
    await expect(dot).toHaveText('')
    await expect(button).toHaveAccessibleDescription('A sub-agent needs your input')
    await button.hover()
    await expect(f.page.getByRole('tooltip', { name: 'A sub-agent needs your input' })).toBeVisible()
  })

  await button.click()
  const row = (id: string) => surface.getByTestId('sub-agent-row-' + String(id))

  await test.step('the Go to window shortcut shows on hover and on focus; both rows expand', async () => {
    const collapsed = row(first.actor.id).getByTestId('sub-agent-toggle')
    const shortcut = row(first.actor.id).getByTestId('go-to-shortcut')
    await f.page.mouse.move(5, 5)
    await surface.getByTestId('slideout-button').focus()
    await expect(shortcut).toBeHidden()
    await collapsed.hover()
    await expect(shortcut).toBeVisible()
    await f.page.mouse.move(5, 5)
    await collapsed.focus()
    await expect(shortcut).toBeVisible()
    await row(first.actor.id).getByTestId('sub-agent-toggle').click({ position: { x: 60, y: 12 } })
    await row(second.actor.id).getByTestId('sub-agent-toggle').click({ position: { x: 60, y: 12 } })
    await expect(row(first.actor.id)).toHaveAttribute('data-expanded', 'true')
    await expect(row(second.actor.id)).toHaveAttribute('data-expanded', 'true')
  })

  await test.step('T-E-26.1.22 the spawn shortcut pins the hidden step for this worker', async () => {
    await expect(surface.getByText('The workers are asking about markets.', { exact: true })).toBeVisible({ timeout: E2E_TIMEOUT_30000_MS })
    const spawnCallId = 'spawn-1'
    const target = f.page.getByTestId(`work-mark-target-${spawnCallId}`)
    await expect(target).toHaveCount(1)
    const transcript = surface.getByTestId('pi-transcript')
    const mark = transcript.getByTestId('work-mark').filter({ has: target })
    await expect(mark).toBeAttached()
    await transcript.hover()
    const distance = await transcript.evaluate(element => element.scrollHeight)
    await f.page.mouse.wheel(0, distance)
    await expect(mark).not.toBeInViewport()
    const spawn = row(first.actor.id).getByRole('button', { name: 'Spawn in chat', exact: true })
    await expect(spawn).toBeEnabled()
    await spawn.click()

    const box = f.page.getByTestId('work-box')
    await expect(box).toHaveAttribute('role', 'dialog')
    await expect(mark).toHaveAttribute('aria-expanded', 'true')
    await expect(mark).toHaveCSS('opacity', '1')
    await expect(mark).toBeInViewport()
    const highlighted = box.getByTestId(`work-step-${spawnCallId}`)
    await expect(highlighted).toBeVisible()
    await expect(highlighted).toHaveAttribute('data-jump-highlight', spawnCallId)
    await f.page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
    await expect(mark).toHaveAttribute('aria-expanded', 'false')
  })

  await test.step('Pause on the first row pauses that worker only; Resume lifts it', async () => {
    await focusPanel(f, panelId)
    const pause = row(first.actor.id).getByTestId(/^row-pause-pause$/)
    await expect(pause).toBeVisible()
    await expect(pause).toBeEnabled()
    await pause.click()
    await expect.poll(async () => (await overviewOf(f, first.actor.id))?.pause, { timeout: E2E_TIMEOUT_10000_MS }).toMatch(/^(pausing|paused)$/)
    expect((await overviewOf(f, second.actor.id))?.pause).toBeUndefined()
    // The sibling's row still offers Pause, not Resume.
    await expect(row(second.actor.id).getByTestId(/^row-pause-pause$/)).toBeVisible()
    await expect(row(first.actor.id).getByTestId(/^(?:small-chip-pause|row-pause-resume)$/)).toHaveCount(1)
    const resume = row(first.actor.id).getByTestId(/^row-pause-resume$/)
    await expect(resume).toBeEnabled()
    await resume.click()
    await expect.poll(async () => (await overviewOf(f, first.actor.id))?.pause, { timeout: E2E_TIMEOUT_10000_MS }).toBeUndefined()
    await expect(pause).toBeVisible()
    await expect(pause).toBeEnabled()
  })

  await test.step('Go to window brings a worker moved far away back into view', async () => {
    const workerNode = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), second.actor.panelId!)
    await f.page.evaluate(id => window.__cateE2E!.moveNode(id!, { x: 5000, y: 4000 }), workerNode)
    await focusPanel(f, panelId)
    // Off-screen nodes are culled, so "out of view" is either absent or outside the window.
    const inView = (id: string) => f.page.getByTestId(`canvas-node-${id}`).evaluateAll(nodes => {
      const rect = nodes[0]?.getBoundingClientRect()
      return !!rect && rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight
    })
    expect(await inView(workerNode!)).toBe(false)
    await row(second.actor.id).getByTestId('go-to-button').click()
    await expect.poll(() => inView(workerNode!), { timeout: E2E_TIMEOUT_10000_MS }).toBe(true)
  })
})

test('T-E-014 a resource row reveals its panel; a file row opens an editor right of the agent; Open as tab opens it in the center dock', { annotation: [
  { type: 'requirement', description: 'REQ-035: When the user clicks a resource row for an open panel, the canvas shall reveal that panel.' },
  { type: 'requirement', description: 'REQ-034: While the user hovers or focuses a file row, the row shall show its More button.' },
  { type: 'requirement', description: 'REQ-034: When the user right-clicks an overview file row, the menu shall offer Open as tab.' },
  { type: 'requirement', description: 'REQ-035: When the user clicks an unopened file with free space to the right, the canvas shall open the file beside the agent on the right.' },
  { type: 'requirement', description: 'REQ-035: When the user chooses Open as tab for an overview file, the center dock shall open that file.' },
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_150000_MS)
  await launch()
  const { panelId, actorId, surface } = await startPiPanel(f, { x: 400, y: 80 }, 'TOUCH the page and notes')
  await expect.poll(async () => { const item = await overviewOf(f, actorId); return [item?.status, item?.resources.length, item?.files.length] }, { timeout: E2E_TIMEOUT_60000_MS }).toStrictEqual(['idle', 1, 1])
  const overview = (await overviewOf(f, actorId))!
  const browserPanel = overview.resources[0].panelId!
  const filePath = path.join(f.workspace, 'alpha.md')
  const filePanel = () => f.page.evaluate(file => window.__cateE2E!.panelForFile(file), filePath)
  const agentNode = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id), panelId)
  await focusPanel(f, panelId)
  await surface.getByTestId('slideout-button').click()
  const slideout = surface.getByTestId(/^slideout-(?:docked|overlay)$/)

  await test.step('a click on the resource row pans the canvas to the browser moved far away', async () => {
    const inView = (id: string) => f.page.getByTestId(`canvas-node-${id}`).evaluateAll(nodes => {
      const rect = nodes[0]?.getBoundingClientRect()
      return !!rect && rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight
    })
    const browserNode = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), browserPanel)
    await f.page.evaluate(id => window.__cateE2E!.moveNode(id!, { x: 5000, y: 4000 }), browserNode)
    await focusPanel(f, panelId)
    expect(await inView(browserNode!)).toBe(false)
    await surface.getByTestId('resource-action').click()
    await expect.poll(() => inView(browserNode!), { timeout: E2E_TIMEOUT_10000_MS }).toBe(true)
  })

  const editorNode = await test.step('the file row shows ⋯ on hover and focus; a plain click opens an editor right of the agent', async () => {
    await focusPanel(f, panelId)
    // The open state belongs to the panel, not to the mounted node, so the
    // overview is still open after the canvas panned away and back.
    await expect(slideout).toBeVisible()
    const fileRow = surface.getByTestId(`file-action-${filePath}`)
    const more = fileRow.getByTestId('file-more')
    await f.page.mouse.move(5, 5)
    await surface.getByTestId('slideout-button').focus()
    await expect(more).toBeHidden()
    await fileRow.hover()
    await expect(more).toBeVisible()
    await f.page.mouse.move(5, 5)
    await fileRow.focus()
    await expect(more).toBeVisible()
    expect(await filePanel()).toBeNull()
    await fileRow.click()
    const beside = async () => {
      const editorId = await filePanel()
      const nodes = await f.page.evaluate(() => window.__cateE2E!.nodes())
      return nodes.find(node => node.panelId === editorId && node.panelId !== panelId && node.panelId !== browserPanel && node.origin.x >= agentNode!.origin.x + agentNode!.size.width && node.origin.y === agentNode!.origin.y)
    }
    await expect.poll(async () => (await beside())?.panelId ?? null, { timeout: E2E_TIMEOUT_10000_MS }).not.toBeNull()
    const editor = (await beside())!
    const editorPanel = f.page.getByTestId(`panel-host-${editor.panelId}`)
    await expect(editorPanel).toBeVisible()
    await expect(editorPanel).toHaveAttribute('data-panel-type', 'editor')
    const content = editorPanel.getByTestId('editor-source').getByRole('textbox', { name: 'Editor content', exact: true })
    await expect(content).toBeVisible()
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), editor.panelId)).toBe('# Alpha notes\n')
    return editor
  })

  await test.step('Open as tab from the file row\'s menu opens a new editor in the center dock', async () => {
    await f.page.evaluate(id => window.__cateE2E!.closePanel(id), editorNode.panelId)
    // Closing reports inventory asynchronously; wait until navigation can no longer reveal the old panel.
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.windowPanelRoutes().some(panel => panel.panelId === id), editorNode.panelId)).toBe(false)
    await expect.poll(filePanel).toBeNull()
    await focusPanel(f, panelId)
    await expect(slideout).toBeVisible()
    // Select the offered action at the native popup boundary without showing it.
    await chooseNativeMenu({ app: f.app }, 'Open as tab')
    await surface.getByTestId(`file-action-${filePath}`).click({ button: 'right' })
    await expect.poll(filePanel, { timeout: E2E_TIMEOUT_10000_MS }).not.toBeNull()
    const openedId = await filePanel()
    const center = f.page.getByTestId(/^dock-zone-center$/)
    await expect(center.getByTestId(`dock-tab-panel-id-${openedId}`)).toContainText('alpha.md')
    const editor = center.getByTestId(`panel-host-${openedId}`)
    await expect(editor).toHaveAttribute('data-panel-type', 'editor')
    const content = editor.getByTestId('editor-source').getByRole('textbox', { name: 'Editor content', exact: true })
    await expect(content).toBeVisible()
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), openedId!)).toBe('# Alpha notes\n')
  })
})

const overviewThemes = [
  { theme: 'dark-cold', surface: 'rgb(31, 31, 34)' },
  { theme: 'dark-warm', surface: 'rgb(35, 34, 32)' },
  { theme: 'clay-light', surface: 'rgb(237, 234, 226)' },
  { theme: 'one-light', surface: 'rgb(240, 240, 241)' },
]

for (const scenario of overviewThemes) {
  test(`T-E-028 ${scenario.theme} preserves the overview layout, file name and status header at narrow widths`, { annotation: [
    { type: 'requirement', description: 'REQ-032: When the overview reaches 240 pixels, the file row shall preserve visible portions of the start and extension after the folder gives way.' },
    { type: 'requirement', description: 'REQ-032: When the file section lacks room for its summary, the section header shall drop the summary as a whole.' },
    { type: 'requirement', description: 'REQ-032: While the overview is at minimum width, the file access markers shall keep a legible width.' },
    { type: 'requirement', description: 'REQ-032: While a resource is in use, the resource header shall show the live-access summary.' },
    { type: 'requirement', description: 'REQ-027: When the canvas window reaches 360 pixels, the status chip shall collapse to its dot.' },
    { type: 'requirement', description: 'REQ-033: When an open worker failure row is expanded, the overview shall show the failure in a separate result-style box.' },
    { type: 'requirement', description: 'REQ-033: When a closed worker has a failed result, the expanded overview row shall show the failure inside the result.' },
    { type: 'requirement-source', description: 'REQ-043: voice-interface' },
    { type: 'requirement', description: 'REQ-043: While overview sections appear in an agent window, the overview shall render separate section boxes 22 pixels apart.' },
    { type: 'requirement', description: 'REQ-037: While the status header appears in the right sidebar, the header shall use the sidebar surface.' },
  ] }, async () => {
    test.setTimeout(E2E_TIMEOUT_150000_MS)
    f = await launchBoardFixture()
    await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
    await f.page.evaluate(theme => window.__cateE2E!.setTheme(theme), scenario.theme)
    const seeded = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 400, y: 80 }, [{ id: 'user', type: 'user', text: 'Design fixture' }]))
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const actorId = `cate-agent:${workspaceId}:cate-direct:${seeded.chatId}`
    const now = new Date().toISOString()
    // The sidebar's Pi chat is in the Voice view since Phase 11.2-A, which draws
    // the header of the watched conversation once it has a goal: a conversation
    // made with +, and an overview for its agent.
    await readyVoice(f)
    await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
    await f.page.getByTestId('voice-plus').click()
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.voiceWatchedChatId()), { timeout: E2E_TIMEOUT_15000_MS }).toBeTruthy()
    const sidebarChat = await f.page.evaluate(() => window.__cateE2E!.voiceWatchedChatId())
    const sidebarSnapshot = {
      actor: { id: `cate-agent:${workspaceId}:cate-direct:${sidebarChat}`, name: 'Voice', host: 'pi', workspaceId },
      status: 'working', goal: 'Compare payment providers', activity: 'Reading the comparison', activityKind: 'file', since: now, lastActivityAt: now, stalled: false,
      stats: { models: [], messages: { user: 1, agent: 1 }, toolCalls: 1, startedAt: now }, subAgents: [], resources: [], files: [],
    }
    const snapshot = {
      actor: { id: actorId, name: 'Lead', host: 'pi', workspaceId, panelId: seeded.panelId },
      status: 'working', goal: 'Compare payment providers', activity: 'Reading the comparison', activityKind: 'file', since: now, lastActivityAt: now, stalled: false,
      stats: { models: [], messages: { user: 1, agent: 1 }, toolCalls: 1, startedAt: now },
      subAgents: [
        { actor: { id: 'failed-open', name: 'Long researcher name that must truncate', host: 'pi', workspaceId }, status: 'failed', goal: 'Research', activity: 'Error', activityKind: 'error', since: now, startedAt: now, stalled: false, windowOpen: true, canReopen: false, failure: { source: 'turn-error', text: 'Provider error' } },
        { actor: { id: 'failed-closed', name: 'Closed worker', host: 'pi', workspaceId }, status: 'closed', outcome: 'failed', goal: 'Research', activity: null, activityKind: null, since: now, startedAt: now, stalled: false, windowOpen: false, canReopen: false, result: { outcome: 'failed', summary: 'Partial result' }, failure: { source: 'reported', text: 'Lookup failed' } },
      ],
      resources: [{ key: 'panel:term', type: 'terminal', name: 'build', access: 'write', live: 'write', lastAt: now, open: true, history: [] }],
      files: [{ path: path.join(f.workspace, 'docs/research/payments/quarterly-payments-comparison.md'), marker: 'read', writeDeleted: false, lastAt: now, history: [] },
        ...['write', 'edit', 'deleted'].map(marker => ({ path: path.join(f.workspace, `${marker}.md`), marker, writeDeleted: false, lastAt: now, history: [] }))],
    }
    // This fixture owns the overview for its lifetime. Main's real 100ms ticks
    // must not replace the geometry snapshot between assertions or themes.
    await f.app.evaluate(({ BrowserWindow }, data) => {
      for (const win of BrowserWindow.getAllWindows()) {
        const send = win.webContents.send.bind(win.webContents)
        win.webContents.send = (channel, ...args) => {
          if (channel !== 'agentOverview:changed') send(channel, ...args)
        }
        send('agentOverview:changed', data)
        // Exercise the competing producer: this ordinary send must be muted.
        win.webContents.send('agentOverview:changed', { workspaceId: data.workspaceId, overviews: [] })
      }
    }, { workspaceId, overviews: [snapshot, sidebarSnapshot] })
    await focusPanel(f, seeded.panelId)
    const surface = f.page.getByTestId('panel-host-' + String(seeded.panelId))
    await expect(observedWindowTab(f.page, seeded.panelId)).toContainText('Compare payment providers')
    await surface.getByTestId('slideout-button').click()
    // Both failure rows are expanded once; the row state lasts while the overview stays open.
    for (const id of ['failed-open', 'failed-closed']) await surface.getByTestId('sub-agent-row-' + String(id)).getByTestId('sub-agent-toggle').click({ position: { x: 40, y: 10 } })

    await test.step('the overview keeps separate boxes and styles open and closed failures', async () => {
      await expect(surface.getByTestId(/^section-summary-resources$/)).toHaveText('W1 in use')
      await expect(surface.getByTestId('file-folder')).toHaveText('docs/research/payments/')
      // Since Voice 11.2-C (REQ-043) each section is its own box: a 1px border
      // of its own hue all round, 22px between boxes, no separator rule.
      const sections = surface.getByTestId('section')
      await expect(sections).toHaveCount(3)
      for (const section of await sections.all()) await expect(section).toHaveCSS('border-bottom-width', '1px')
      const gaps = await sections.evaluateAll(boxes => boxes.slice(1).map((box, index) =>
        box.getBoundingClientRect().top - boxes[index].getBoundingClientRect().bottom))
      expect(gaps[0]).toBeCloseTo(22, 0)
      expect(gaps[1]).toBeCloseTo(22, 0)
      for (const id of ['failed-open', 'failed-closed']) await expect(surface.getByTestId('sub-agent-row-' + String(id))).toHaveAttribute('data-expanded', 'true')
      const failure = surface.getByTestId(/^sub-agent-row-failed-open$/).getByTestId('row-failure')
      await expect(failure).toHaveCSS('background-color', scenario.surface)
      await expect(failure).toHaveCSS('border-radius', '7px')
      await expect(failure).toHaveCSS('padding', '7px 8px')
      await expect(surface.getByTestId(/^sub-agent-row-failed-closed$/).getByTestId('row-result').getByTestId('row-failure')).toHaveCount(1)
    })

    const resize = (width: number) => f.page.evaluate(({ id, width }) => window.__cateE2E!.resizeNode(id, { width, height: 720 }), { id: seeded.nodeId, width })
    const node = f.page.getByTestId(`canvas-node-${seeded.nodeId}`)
    const panelWidth = () => node.evaluate(element => (element as HTMLElement).offsetWidth)
    const chip = surface.getByTestId('status-chip')

    await test.step('the working chip keeps its text at 420, 400 and 361 pixels', async () => {
      await resize(420)
      await expect.poll(panelWidth).toBe(420)
      await expect(chip).toHaveText('Working')
      await resize(400)
      await expect.poll(panelWidth).toBe(400)
      await expect(chip).toHaveText('Working')
      await resize(361)
      await expect.poll(panelWidth).toBe(361)
      await expect(chip).toHaveText('Working')
    })

    await test.step('the working chip collapses at 360 pixels', async () => {
      await resize(360)
      await expect.poll(panelWidth).toBe(360)
      await expect(chip).toHaveText('')
    })

    await resize(900)
    await expect.poll(panelWidth).toBe(900)

    await test.step('the minimum overview width keeps the filename and access marker', async () => {
      // At the minimum drawer width the folder gives way and the extension survives.
      const handle = surface.getByTestId(/^dock-resize-handle-horizontal$/)
      const box = (await handle.boundingBox())!
      await f.page.mouse.move(box.x + 2, box.y + box.height / 2); await f.page.mouse.down()
      await f.page.mouse.move(box.x + 200, box.y + box.height / 2); await f.page.mouse.up()
      await expect.poll(() => width(surface.getByTestId(/^slideout-(?:docked|overlay)$/))).toBe(240)
      const longFile = path.join(f.workspace, 'docs/research/payments/quarterly-payments-comparison.md')
      const row = surface.getByTestId(`file-action-${longFile}`)
      const folder = row.getByTestId('file-folder')
      const start = row.getByTestId('name-start')
      const end = row.getByTestId('name-end')
      const marker = row.getByTestId('access-marker')
      expect(await folder.evaluate(element => element.getBoundingClientRect().width)).toBeLessThan(1)
      expect((await end.boundingBox())!.width).toBeGreaterThan(20)
      await expect(end).toHaveText('ison.md')
      expect(await start.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
      expect(await start.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(0)
      await expect(start).toHaveText(/^quarterly-/)
      expect((await marker.boundingBox())!.width).toBeGreaterThanOrEqual(16)
      const summary = surface.getByTestId(/^section-summary-files$/)
      expect(await summary.evaluate(element => element.getBoundingClientRect().top >= element.parentElement!.getBoundingClientRect().bottom)).toBe(true)
    })

    await openFauxGate(f)
    await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
    const sidebarHeader = f.page.getByTestId('cate-agent-host-sidebar').getByTestId('cate-agent-header-block')

    await test.step('the sidebar header uses the selected theme’s surface', async () => {
      await expect(sidebarHeader).toHaveCSS('background-color', scenario.surface)
    })
  })
}

test('T-E-029 an editor the agent opened stays listed after closing, and clicking its row reopens the file', { annotation: [
  { type: 'requirement', description: 'REQ-016: When the agent opens a resource through the CLI, the system shall record that access in its overview.' },
  { type: 'requirement', description: 'REQ-034: While a resource is a file-backed editor, the row shall display the editor type and file name.' },
  { type: 'requirement', description: 'REQ-035: When a file-backed editor closes, the overview shall retain its resource entry.' },
  { type: 'requirement', description: 'REQ-035: When the user clicks the row for a closed file-backed editor, the system shall reopen its file.' },
] }, async () => {
  await launch()
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliEditorControlEnabled', true))
  const { panelId, actorId, surface } = await startPiPanel(f, { x: 400, y: 80 }, 'OPEN_EDITOR alpha')
  await expect.poll(async () => (await overviewOf(f, actorId))?.resources.find(entry => entry.type === 'editor')?.filePath, { timeout: E2E_TIMEOUT_30000_MS }).toBe(path.join(f.workspace, 'alpha.md'))
  const resource = (await overviewOf(f, actorId))!.resources.find(entry => entry.type === 'editor')!
  await focusPanel(f, panelId)
  await surface.getByTestId('slideout-button').click()
  const row = surface.getByTestId('resource-row-' + String(resource.key))
  await expect(row.getByTestId('resource-name')).toHaveText('Editor · alpha.md')
  await f.page.evaluate(id => window.__cateE2E!.closePanel(id), resource.panelId!)
  await expect.poll(async () => (await overviewOf(f, actorId))?.resources.find(entry => entry.key === resource.key)?.open).toBe(false)
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.windowPanelRoutes().some(panel => panel.panelId === id), resource.panelId!)).toBe(false)
  await expect(row).toBeVisible()
  const closed = row.getByTestId('resource-closed')
  await expect(closed).toBeVisible()
  await expect(closed).toHaveText('closed')
  await expect(row.getByTestId('resource-name')).toHaveText('Editor · alpha.md')
  const filePath = path.join(f.workspace, 'alpha.md')
  const filePanel = () => f.page.evaluate(file => window.__cateE2E!.panelForFile(file), filePath)
  await expect.poll(filePanel).toBeNull()
  await row.getByTestId('resource-action').click()
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.editorPaths())).toContain(filePath)
  const reopenedId = await filePanel()
  const editor = f.page.getByTestId(`panel-host-${reopenedId}`)
  await expect(editor).toHaveAttribute('data-panel-type', 'editor')
  const content = editor.getByTestId('editor-source').getByRole('textbox', { name: 'Editor content', exact: true })
  await expect(content).toBeVisible()
  await expect(editor).toContainText('Alpha notes')
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), reopenedId!)).toBe('# Alpha notes\n')
})
