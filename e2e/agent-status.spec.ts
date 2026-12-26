// Agent status — one status per agent, shown alike in the overview, the canvas glow, tab and sidebar dots and `cooperate agent overview` — Phase 9.1 (REQ-005–REQ-008, REQ-012, REQ-014, REQ-016, REQ-021–REQ-025)
// Test Plan: pi-agent-panel §4.1
// Real Pi with a scripted faux provider (writeFauxExtension in the workspace's
// extensions folder); chats are started through the composer where a test checks a
// panel's status. Status words, glow strength and dots are compared with
// __cateE2E.agentOverview / panelStatus and with the computed status tokens. The terminal
// permission-wait case (T-E-002) is proven in ask-channel.spec.ts.

import { E2E_TIMEOUT_30000_MS, E2E_TIMEOUT_60000_MS } from './fixtures/timeouts'
import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { expandWorkspaceTree, launchBoardFixture, type BoardFixture } from './fixtures/board'
import { writeFauxExtension, type FauxStep } from '../src/test/piHarness/fauxExtension'
import { cate, readyTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import type { AgentOverview } from '../src/shared/agentOverview'
import { bringNodeIntoView } from './fixtures/electron-app'
import { focusPanel, installFauxResponder, openFauxGate, startPiPanel, writeRole } from './fixtures/faux-pi'
import { dockPanelTestId, addSiblingWindowTab } from './fixtures/window-tabs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

let f: BoardFixture
async function installProvider(steps: FauxStep[]) {
  const scripts = path.join(f.workspace, '.status-provider')
  await fs.mkdir(scripts, { recursive: true })
  const file = await writeFauxExtension(scripts, steps, 100, 8)
  const extensions = path.join(f.workspace, '.cooperate/agent/extensions')
  await fs.mkdir(extensions, { recursive: true })
  const source = (await fs.readFile(file, 'utf8')).replace("from '@earendil-works/pi-ai'", `from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}`)
  await fs.writeFile(path.join(extensions, 'status-faux.ts'), source)
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'faux', model: 'faux-1' }))
}
async function overview(actorId: string): Promise<AgentOverview | undefined> { return f.page.evaluate(id => window.__cateE2E!.agentOverview(id), actorId) }
// A panel shows the status of the chats it hosts; a session keyed by the panel id
// (the createCateAgent shortcut) is not tied to the panel. Tests that check panel
// status start the chat the way a person does, through the composer.
async function startChat(prompt: string, onChat?: (actorId: string) => Promise<void>) {
  await openFauxGate(f)
  const { panelId, actorId, chatId } = await startPiPanel(f, { x: 1000, y: 80 }, prompt, onChat)
  return { panelId, actorId, session: `cate-direct:${chatId}` }
}

const markIds = /^agent-status-/
const pillIds = /^(?:needs-you-pill|panel-needs-input-pill)$/
const gates: string[] = []
let closeSource: (() => Promise<void>) | undefined

const canvasNode = (id: string) => f.page.getByTestId(`canvas-node-${id}`)
const title = (page: Page | Locator, id: string) => page.getByTestId(dockPanelTestId(id))
const mark = (scope: Page | Locator, status: string) => scope.getByTestId(`agent-status-${status}`)
const marks = (scope: Page | Locator) => scope.getByTestId(markIds)
const windowRowMarks = (id: string | RegExp) => f.page.getByTestId(/^window-row-/).getByTestId(id)
const windowRow = (id: string) => f.page.getByTestId(`window-row-${id}`)
const panelStatus = (id: string) => f.page.evaluate(panel => window.__cateE2E!.panelStatus(panel), id)

function responseGate(name: string) {
  const file = path.join(f.userData, name)
  gates.push(file)
  return {
    release: () => fs.writeFile(file, 'release'),
    wait: `const fs = await import('node:fs/promises')
      while (!await fs.stat(${JSON.stringify(file)}).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })) await new Promise(resolve => setTimeout(resolve, 100))`,
  }
}

async function grantSpawn(actorId: string) {
  await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actorId)
}

test.afterEach(async () => {
  try {
    await Promise.all(gates.splice(0).map(file => fs.writeFile(file, 'release')))
    await closeSource?.()
  } finally {
    closeSource = undefined
    await f?.close()
  }
})

// Phase 10 REQ-024: the glow's zoom compensation moved from inline numbers to
// calc(px / var(--zoom)) in CSS, so the on-screen contract (Build Spec §B.5:
// blur and spread divided by the zoom) is asserted on the COMPUTED box-shadow.
function glowHasLengths(computed: string, blur: number, spread: number): boolean {
  return [...computed.matchAll(/0px 0px ([\d.]+)px ([\d.]+)px/g)].some(m => Math.abs(Number(m[1]) - blur) < 0.05 && Math.abs(Number(m[2]) - spread) < 0.05)
}

test('T-I-003 production session removes a stale subagent extension before Pi loads its tools', { annotation: [
  { type: 'requirement', description: "REQ-005: When a new CoOperate agent session starts with a stale cate-subagent extension in its workspace, the system shall delete the stale extension directory." },
  { type: 'requirement', description: "REQ-005: When the new CoOperate agent session lists its active tools, the system shall omit subagent." },
] }, async () => {
  f = await launchBoardFixture()
  await installProvider([{ type: 'message', text: 'Ready.' }])
  const stale = path.join(f.workspace, '.cooperate/agent/extensions/cate-subagent')
  await fs.mkdir(stale, { recursive: true })
  await fs.writeFile(path.join(stale, 'index.ts'), 'throw new Error("Stale subagent extension must not load")')
  const panelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgent({ x: 1000, y: 80 }))
  await f.page.evaluate(id => window.electronAPI.agentPrompt(id, 'List available capabilities'), panelId)
  await expect.poll(async () => JSON.parse(await fs.readFile(path.join(f.workspace, '.status-provider/faux-active-tools.json'), 'utf8'))).toContain('spawn_agent')
  const active = JSON.parse(await fs.readFile(path.join(f.workspace, '.status-provider/faux-active-tools.json'), 'utf8'))
  expect(active).not.toContain('subagent')
  await expect(fs.stat(stale)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('T-E-006 a question, a failure and recovery show the same status in the overview, the zoomed-out canvas glow and the window tab dot', { annotation: [
  { type: 'requirement', description: "REQ-007: When a settled agent reply ends in a question, the system shall show its final sentence as the needs-input activity." },
  { type: 'requirement', description: "REQ-008: When the model provider fails the turn, the system shall include the provider error in the agent overview's failure." },
  { type: 'requirement', description: "REQ-024: While the agent needs input, the system shall render its canvas glow in the needs-input colour." },
  { type: 'requirement', description: "REQ-024: While the agent has failed, the system shall render its canvas glow in the failed colour." },
  { type: 'requirement', description: "REQ-024: When the agent recovers to idle, the system shall clear its canvas status glow." },
  { type: 'requirement', description: "REQ-024: While a node has a status glow, the glow shall allow pointer events to pass through it." },
  { type: 'requirement', description: "REQ-024: While a node shows the needs-input canvas glow, the node shall omit the attention outline." },
  { type: 'requirement', description: "REQ-024: While the canvas is zoomed out, the system shall divide the glow lengths by the zoom." },
  { type: 'requirement', description: "REQ-025: When a tab's agent needs input or has failed, the system shall show the corresponding tab mark." },
  { type: 'requirement', description: "REQ-025: When the tab's agent returns to idle, the system shall clear its status mark." },
] }, async () => {
  f = await launchBoardFixture()
  await installProvider([
    { type: 'message', text: 'I have checked the evidence and compared the options. Which option do you want?' },
    { type: 'message', stopReason: 'error', errorMessage: 'Scripted provider failure' },
    { type: 'message', text: 'The requested work is complete.' },
  ])
  const { panelId, actorId, session } = await startChat('Compare these options')
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
  expect(nodeId).toBeTruthy()
  await f.page.evaluate(() => window.__cateE2E!.setZoom(.3))
  const glow = f.page.getByTestId('glow-for-' + String(nodeId))
  const tab = title(f.page, panelId)

  await test.step('the comparison ends in a question', async () => {
    await expect.poll(() => overview(actorId)).toMatchObject({ status: 'needs-input', activity: 'Which option do you want?' })
    await expect(glow).toHaveCSS('pointer-events', 'none')
    expect(await glow.evaluate(el => (el as HTMLElement).style.boxShadow)).toContain('var(--status-needs-input)')
    expect(glowHasLengths(await glow.evaluate(el => getComputedStyle(el).boxShadow), 34 / .3, 10 / .3)).toBe(true)
    expect(await canvasNode(nodeId!).evaluate(el => (el as HTMLElement).style.outline)).toBe('')
    await expect.poll(() => panelStatus(panelId)).toBe('needs-input')
    await expect(mark(tab, 'needs-input')).toHaveCount(1)
  })

  await test.step('the retry replaces the question with a failure', async () => {
    await f.page.evaluate(id => window.electronAPI.agentPrompt(id, 'Try the unavailable provider'), session)
    await expect.poll(() => overview(actorId)).toMatchObject({ status: 'failed', failure: { text: 'Scripted provider failure' } })
    await expect.poll(() => glow.evaluate(el => (el as HTMLElement).style.boxShadow)).toContain('var(--status-failed)')
    await expect.poll(() => panelStatus(panelId)).toBe('failed')
    await expect(mark(tab, 'failed')).toHaveCount(1)
    await expect(mark(tab, 'needs-input')).toHaveCount(0)
  })

  await test.step('the successful retry clears the failure', async () => {
    await f.page.evaluate(id => window.electronAPI.agentPrompt(id, 'Recover'), session)
    await expect.poll(() => overview(actorId)).toMatchObject({ status: 'idle' })
    await expect.poll(() => panelStatus(panelId)).toBe('idle')
    await expect.poll(async () => await glow.count() ? glow.evaluate(el => (el as HTMLElement).style.boxShadow) : '').not.toContain('--status-')
    await expect(marks(tab)).toHaveCount(0)
  })
})

test('T-E-003 each window tab shows its own Needs You or Working mark and clears when idle', { annotation: [
  { type: 'requirement', description: "REQ-012: While the active agent tab is working and a background tab needs input, the canvas window shall show the needs-input glow." },
  { type: 'requirement', description: "REQ-012: When both agent tabs return to idle, the canvas window shall clear its status glow." },
  { type: 'requirement', description: "REQ-025: While agent tabs in the same canvas window have different statuses, the system shall show each tab's own non-idle mark." },
  { type: 'requirement', description: "REQ-025: While a background agent tab needs input, the Navigator shall show its needs-input mark." },
  { type: 'requirement', description: "REQ-025: When both agent tabs return to idle, the Navigator shall clear their status marks." },
  { type: 'requirement', description: "REQ-025: When both agent tabs return to idle, the system shall clear each tab's status mark." },
] }, async () => {
  f = await launchBoardFixture()
  const gate = responseGate('release-sibling-response')
  await installFauxResponder(f, `async context => {
    const prompt = JSON.stringify(context.messages.at(-1))
    if (prompt.includes('Review the evidence')) {
      ${gate.wait}
      return fauxAssistantMessage('I reviewed the source evidence.')
    }
    return fauxAssistantMessage(prompt.includes('Answer the question') ? 'The source is selected.' : 'Which source should I use?')
  }`)
  const panelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgent({ x: 1000, y: 80 }))
  const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
  await bringNodeIntoView(f.page, nodeId, { x: 360, y: 100 })
  const panel = canvasNode(nodeId)
  const composer = panel.getByTestId('chat-composer-input')
  const send = panel.getByRole('button', { name: 'Send', exact: true })
  const chats = () => f.page.evaluate(root => window.electronAPI.projectChatsLoad(root), f.workspace)
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const actor = (chat: string) => `cate-agent:${workspaceId}:cate-direct:${chat}`
  const glow = f.page.getByTestId('glow-for-' + String(nodeId))
  const rows = f.page.getByTestId(/^nav-section-body-windows$/)
  const stackMarks = panel.getByTestId(/^dock-(?:tab-)?panel-id-/).getByTestId(markIds)

  const first = await test.step('the first tab asks which source to use', async () => {
    await composer.fill('Ask about the source')
    await send.click()
    await expect.poll(chats).toHaveLength(1)
    const first = (await chats())[0]
    await expect.poll(() => overview(actor(first.id))).toMatchObject({ status: 'needs-input' })
    return first.id
  })

  const { second, secondPanel } = await test.step('the active sibling works while the first tab needs input', async () => {
    const secondPanel = await addSiblingWindowTab(f.page, panelId, 'New Agent Chat')
    await composer.fill('Review the evidence')
    await send.click()
    await expect.poll(chats).toHaveLength(2)
    const second = (await chats()).find(chat => chat.id !== first)!.id
    await expect.poll(() => overview(actor(second))).toMatchObject({ status: 'working' })
    await expect.poll(() => panelStatus(panelId)).toBe('needs-input')
    await expect.poll(() => glow.evaluate(el => (el as HTMLElement).style.boxShadow)).toContain('--status-needs-input')
    await expect(mark(title(f.page, panelId), 'needs-input')).toHaveCount(1)
    await expect(mark(title(f.page, secondPanel), 'working')).toHaveCount(1)
    await expandWorkspaceTree(f.page)
    await expect(mark(rows, 'needs-input')).toHaveCount(1)
    await expect(mark(windowRow(panelId), 'needs-input')).toHaveCount(1)
    await expect(mark(windowRow(secondPanel), 'working')).toHaveCount(1)
    return { second, secondPanel }
  })

  await test.step('answering the question and finishing the work clears both tabs', async () => {
    await gate.release()
    await f.page.evaluate(id => window.electronAPI.agentPrompt(`cate-direct:${id}`, 'Answer the question'), first)
    await expect.poll(() => overview(actor(first))).toMatchObject({ status: 'idle' })
    await expect.poll(() => overview(actor(second))).toMatchObject({ status: 'idle' })
    await expect.poll(() => panelStatus(panelId)).toBe('idle')
    await expect.poll(async () => await glow.count() ? glow.evaluate(el => (el as HTMLElement).style.boxShadow) : '').not.toContain('--status-')
    await expect(stackMarks).toHaveCount(0)
    await expect(marks(windowRow(panelId))).toHaveCount(0)
    await expect(marks(windowRow(secondPanel))).toHaveCount(0)
    await expect(marks(rows)).toHaveCount(0)
  })
})

test('T-E-004 overview CLI matches the read-only renderer hook and remains readable while paused', { annotation: [
  { type: 'requirement', description: "REQ-021: When an actor runs cooperate agent overview with a worker's name, the CLI shall return that worker's overview as JSON." },
  { type: 'requirement', description: "REQ-021: When an actor reads a worker's overview through the CLI, the returned JSON shall match the renderer overview's public fields." },
  { type: 'requirement', description: "REQ-021: While the calling actor is paused, the CLI shall still return the requested agent overview." },
] }, async () => {
  f = await launchBoardFixture()
  const source = path.join(f.workspace, 'source.txt')
  await fs.writeFile(source, 'Source evidence for the worker')
  await writeRole(f, 'status-reader')
  await installFauxResponder(f, `context => {
    if (JSON.stringify(context.messages.find(message => message.role === 'user')).includes('STATUS_FILE_WORKER')) {
      if (context.messages.some(message => message.role === 'toolResult')) return fauxAssistantMessage('I read the source.')
      return fauxAssistantMessage([fauxToolCall('read', { path: ${JSON.stringify(source)} }, { id: 'read-source' })])
    }
    if (context.messages.some(message => message.role === 'toolResult')) return fauxAssistantMessage('The worker checked the source.')
    return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [
      { name: 'Source Reader', role: 'status-reader', goal: 'Compare source evidence', task: 'STATUS_FILE_WORKER' },
    ] }, { id: 'spawn-source-reader' })])
  }`)
  const { actorId } = await startChat('Delegate the source check', grantSpawn)
  await expect.poll(() => overview(actorId), { timeout: E2E_TIMEOUT_60000_MS }).toMatchObject({
    subAgents: [expect.objectContaining({ actor: expect.objectContaining({ name: 'Source Reader', parentId: actorId }) })],
  })
  const worker = (await overview(actorId))!.subAgents[0].actor
  await expect.poll(() => overview(worker.id), { timeout: E2E_TIMEOUT_60000_MS }).toMatchObject({
    goal: 'Compare source evidence', status: 'closed', files: [expect.objectContaining({ marker: 'read' })],
  })
  await expect.poll(() => overview(actorId)).toMatchObject({ status: 'idle' })

  await test.step('the CLI returns the renderer overview for the named worker', async () => {
    const cli = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'overview', worker.name))
    // The CLI wire format drops undefined and the renderer's two localization fields.
    const { activityRef: _ref, cannotReopenCode: _code, ...english } = (await overview(worker.id))!
    expect(cli).toStrictEqual(JSON.parse(JSON.stringify(english)))
  })

  await test.step('the same caller can read the worker after workspace pause', async () => {
    const write = cate('board', 'create', 'Pause write probe')
    expect((await runInCateTerminal(f.page, f.terminal, write)).code).toBe(0)
    await f.page.evaluate(async () => {
      await window.electronAPI.pauseSet({ workspaceId: window.__cateE2E!.selectedWorkspaceId(), scope: 'workspace', paused: true })
    })
    await expect.poll(() => overview(f.actor.id)).toMatchObject({ pause: 'paused' })
    const refused = await runInCateTerminal(f.page, f.terminal, write)
    expect(refused.code, refused.output).not.toBe(0)
    expect(refused.output).toMatch(/paused/i)
    const paused = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'overview', worker.id))
    expect(paused).toMatchObject({ goal: 'Compare source evidence', pause: 'paused' })
  })
})

test('T-E-025 cooperate agent overview <name> works from a plain human terminal with no actor identity', { annotation: [
  { type: 'requirement', description: "REQ-021: When a workspace terminal without an actor identity requests an agent's overview by name, the CLI shall return that named agent's overview as JSON." },
] }, async () => {
  f = await launchBoardFixture()
  await installProvider([{ type: 'tool', name: 'set_goal', args: { goal: 'Summarise the interview notes' }, resultIncludes: '', then: 'Ready.' }])
  const panelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgent({ x: 1000, y: 80 }))
  await f.page.evaluate(id => window.electronAPI.agentPrompt(id, 'Set the goal'), panelId)
  const actorId = await f.page.evaluate(id => `cate-agent:${window.__cateE2E!.selectedWorkspaceId()}:${id}`, panelId)
  await expect.poll(() => overview(actorId)).toMatchObject({ goal: 'Summarise the interview notes', status: 'idle' })
  const name = (await overview(actorId))!.actor.name
  // An ordinary terminal panel, not the fixture's actor-bound coding-agent terminal.
  const plain = await readyTerminal(f.page, (page, point) => page.evaluate(p => window.__cateE2E!.createTerminal(p), point), { x: 80, y: 700 })
  const whoami = await runInCateTerminal(f.page, plain, cate('agent', 'whoami'))
  expect(whoami.code, whoami.output).not.toBe(0)
  const result = await runInCateTerminal(f.page, plain, cate('agent', 'overview', name))
  expect(result.code, result.output).toBe(0)
  expect(JSON.parse(result.output)).toMatchObject({ actor: { id: actorId, name }, goal: 'Summarise the interview notes' })
})

test('T-E-026 a question keeps its hand mark and attention outline after detaching', { annotation: [
  { type: 'requirement', description: "REQ-025: While an agent in a canvas window needs input, the canvas title shall show a needs-input mark." },
  { type: 'requirement', description: "REQ-025: While an agent in a canvas window needs input, the canvas title shall show the two-pixel inset attention outline." },
  { type: 'requirement', description: "REQ-025: When a needs-input agent moves into a detached window, the detached title shall retain its needs-input mark." },
  { type: 'requirement', description: "REQ-025: While the detached agent needs input, the detached window shall show a two-pixel inset attention outline." },
  { type: 'requirement', description: "REQ-025: While the detached window shows its foreground attention outline, the outline shall allow pointer events through." },
] }, async () => {
  f = await launchBoardFixture()
  await installProvider([{ type: 'message', text: 'Which source should I use?' }])
  const { panelId } = await startChat('Compare sources')
  const tab = f.page.getByTestId(dockPanelTestId(panelId))
  await expect(mark(tab, 'needs-input')).toHaveCount(1)
  await expect(tab).toHaveAttribute('style', /box-shadow: inset 0 0 0 2px var\(--status-needs-input\)/)
  expect(await f.page.evaluate(id => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
  await expect.poll(() => f.app.windows().find(page => page.url().includes('type=dock'))).toBeTruthy()
  const detached = f.app.windows().find(page => page.url().includes('type=dock'))!
  const dot = mark(title(detached, panelId), 'needs-input')
  await expect(dot).toHaveCount(1)
  await expect(dot).toHaveCSS('width', '12px')
  const root = detached.getByTestId('dock-window-root')
  await expect(root).toHaveCSS('outline-width', '2px')
  await expect(root).toHaveCSS('outline-offset', '-2px')
  expect(await root.evaluate(el => {
    const style = getComputedStyle(el, '::after')
    return { outline: style.outlineWidth, offset: style.outlineOffset, pointerEvents: style.pointerEvents, zIndex: style.zIndex }
  })).toStrictEqual({ outline: '2px', offset: '-2px', pointerEvents: 'none', zIndex: '100' })
})

test('T-I-010 actual Pi browser tools record one resource with read/write history', { annotation: [
  { type: 'requirement', description: "REQ-014: When an agent reads and writes the same browser, the overview shall contain one resource entry for that browser." },
  { type: 'requirement', description: "REQ-016: While the browser write is in flight, the browser entry shall show a live write marker." },
  { type: 'requirement', description: "REQ-016: When the browser write completes, the browser entry shall clear its live marker." },
  { type: 'requirement', description: "REQ-016: When an agent has opened a browser that remains open, the overview shall record the browser resource as open." },
  { type: 'requirement', description: "REQ-016: When the agent has written the browser resource, the resource entry shall show write as its retained access." },
  { type: 'requirement', description: "REQ-016: When the agent has read and written a browser, the resource entry shall record both access kinds in its history." },
] }, async () => {
  const held = new Map<string, http.ServerResponse>()
  const respond = (response: http.ServerResponse) => {
    response.setHeader('content-type', 'text/html')
    response.end('<html><head><title>Source evidence</title></head><body><main><h1>Verified source evidence</h1><p>The fictional product costs ten dollars.</p></main></body></html>')
  }
  const release = (route: string) => {
    respond(held.get(route)!)
    held.delete(route)
  }
  let closing = false
  const server = http.createServer((request, response) => {
    const route = request.url ?? '/'
    if (!closing && (route === '/held-open' || route === '/held-navigate')) held.set(route, response)
    else respond(response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  closeSource = async () => {
    closing = true
    for (const route of held.keys()) release(route)
    await new Promise<void>(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  f = await launchBoardFixture()
  await f.page.evaluate(async () => {
    await window.electronAPI.settingsSet('cliBrowserControlEnabled', true)
    await window.electronAPI.settingsSet('cliBrowserReadEnabled', true)
  })
  const readGate = responseGate('release-browser-read')
  const openGate = responseGate('release-browser-reopen')
  const navigateGate = responseGate('release-browser-navigate')
  const readConfirmation = path.join(f.userData, 'browser-source-read')
  await writeRole(f, 'status-browser', 'browser_open, browser_read, browser_navigate')
  await installFauxResponder(f, `async context => {
    const call = (name, args, id) => fauxAssistantMessage([fauxToolCall(name, args, { id })])
    const messages = context.messages
    const user = messages.find(message => message.role === 'user')
    const results = messages.filter(message => message.role === 'toolResult')
    if (!JSON.stringify(user).includes('STATUS_BROWSER_WORKER')) {
      if (results.length) return fauxAssistantMessage('The worker checked the browser.')
      return call('spawn_agent', { workers: [
        { name: 'Browser Reader', role: 'status-browser', task: 'STATUS_BROWSER_WORKER', goal: 'Read the evidence' },
      ] }, 'spawn-browser-worker')
    }
    const browserUrl = ${JSON.stringify(url)}
    if (!results.length) return call('browser_open', { url: browserUrl }, 'open-source')
    if (results.some(result => result.isError)) return fauxAssistantMessage('A browser tool failed.')
    const { panelId } = results[0].details ?? JSON.parse(results[0].content[0].text)
    if (results.length === 1) {
      ${readGate.wait}
      return call('browser_read', { panelId, selector: 'main' }, 'read-source')
    }
    if (results.length === 2) {
      if (!JSON.stringify(results[1]).includes('Verified source evidence')) return fauxAssistantMessage('The source was missing.')
      await (await import('node:fs/promises')).writeFile(${JSON.stringify(readConfirmation)}, 'read')
      ${openGate.wait}
      return call('browser_open', { url: browserUrl + '/held-open' }, 'reopen-source')
    }
    if (results.length === 3) {
      ${navigateGate.wait}
      return call('browser_navigate', { panelId, url: browserUrl + '/held-navigate' }, 'navigate-source')
    }
    return fauxAssistantMessage('I read and navigated the source.')
  }`)
  const { actorId } = await startChat('Delegate the browser reading', grantSpawn)
  await expect.poll(() => overview(actorId), { timeout: E2E_TIMEOUT_60000_MS }).toMatchObject({
    subAgents: [expect.objectContaining({ actor: expect.objectContaining({ name: 'Browser Reader', parentId: actorId }) })],
  })
  const workerId = (await overview(actorId))!.subAgents[0].actor.id
  const browserEntry = {
    type: 'browser', access: 'write', open: true,
    history: expect.arrayContaining([
      expect.objectContaining({ kind: 'read', via: expect.objectContaining({ tool: 'cate.browser.readCommand' }) }),
      expect.objectContaining({ kind: 'write', via: expect.objectContaining({ tool: 'cate.browser.open' }) }),
    ]),
  }

  const initial = await test.step('the worker reads the local evidence in its browser', async () => {
    // The create call returns a panel before its guest finishes loading.
    await expect.poll(() => f.app.evaluate(({ webContents }, target) => {
      const guest = webContents.getAllWebContents().find(contents =>
        !contents.isDestroyed() && contents.getURL() === target)
      return guest?.executeJavaScript("document.body?.textContent ?? ''")
    }, `${url}/`), { timeout: E2E_TIMEOUT_30000_MS }).toContain('Verified source evidence')
    await readGate.release()
    await expect.poll(async () => {
      const files = await fs.readdir(f.userData)
      return files.includes(path.basename(readConfirmation)) ? fs.readFile(readConfirmation, 'utf8') : undefined
    }, { timeout: E2E_TIMEOUT_30000_MS }).toBe('read')
    await expect.poll(() => overview(workerId), { timeout: E2E_TIMEOUT_30000_MS }).toMatchObject({
      resources: [expect.objectContaining(browserEntry)],
    })
    const browser = (await overview(workerId))!.resources[0]
    expect(browser.panelId).toBeTruthy()
    await expect.poll(async () => (await overview(workerId))?.resources[0]?.live).toBeUndefined()
    return browser
  })

  await test.step('opening another URL in the same browser exposes and clears a live write', async () => {
    await openGate.release()
    await expect.poll(() => held.has('/held-open')).toBe(true)
    await expect.poll(() => overview(workerId)).toMatchObject({
      status: 'working', resources: [expect.objectContaining({ ...browserEntry, panelId: initial.panelId, live: 'write' })],
    })
    release('/held-open')
    const initialWrites = initial.history.filter(event => event.kind === 'write').length
    await expect.poll(async () => (await overview(workerId))?.resources[0]?.history.filter(event => event.kind === 'write').length).toBe(initialWrites + 1)
    await expect.poll(async () => (await overview(workerId))?.resources[0]?.live).toBeUndefined()
  })

  await test.step('explicit navigation records its own write on the same entry', async () => {
    await navigateGate.release()
    await expect.poll(() => held.has('/held-navigate')).toBe(true)
    await expect.poll(() => overview(workerId)).toMatchObject({
      status: 'working', resources: [expect.objectContaining({ panelId: initial.panelId, access: 'write', live: 'write' })],
    })
    release('/held-navigate')
    await expect.poll(() => overview(actorId)).toMatchObject({ status: 'idle' })
    await expect.poll(() => overview(workerId)).toMatchObject({
      status: 'closed', resources: [expect.objectContaining({ panelId: initial.panelId, history: expect.arrayContaining([
        expect.objectContaining({ kind: 'write', via: expect.objectContaining({ tool: 'cate.browser.open' }) }),
      ]) })],
    })
    expect((await overview(workerId))!.resources).toHaveLength(1)
    expect((await overview(workerId))!.resources[0].live).toBeUndefined()
  })
})

const needsYouThemes = [
  { theme: 'dark-cold', requirements: [
    { type: 'requirement', description: "REQ-022: While the dark-cold theme is active, the four status colour tokens shall be defined and pairwise distinct." },
    { type: 'requirement', description: "REQ-023: While the dark-cold theme is active, the agent header and blocked-card Needs You pills shall show the shared pill dimensions." },
    { type: 'requirement', description: "REQ-023: While the dark-cold theme is active, the agent header and blocked-card Needs You pills shall share their resting background." },
    { type: 'requirement', description: "REQ-023: When the user hovers over the blocked-card Needs You pill in dark-cold, the pill shall show a distinct hover background." },
  ] },
  { theme: 'dark-warm', requirements: [
    { type: 'requirement', description: "REQ-022: While the dark-warm theme is active, the four status colour tokens shall be defined and pairwise distinct." },
    { type: 'requirement', description: "REQ-023: While the dark-warm theme is active, the agent header and blocked-card Needs You pills shall show the shared pill dimensions." },
    { type: 'requirement', description: "REQ-023: While the dark-warm theme is active, the agent header and blocked-card Needs You pills shall share their resting background." },
    { type: 'requirement', description: "REQ-023: When the user hovers over the blocked-card Needs You pill in dark-warm, the pill shall show a distinct hover background." },
  ] },
  { theme: 'clay-light', requirements: [
    { type: 'requirement', description: "REQ-022: While the clay-light theme is active, the four status colour tokens shall be defined and pairwise distinct." },
    { type: 'requirement', description: "REQ-023: While the clay-light theme is active, the agent header and blocked-card Needs You pills shall show the shared pill dimensions." },
    { type: 'requirement', description: "REQ-023: While the clay-light theme is active, the agent header and blocked-card Needs You pills shall share their resting background." },
    { type: 'requirement', description: "REQ-023: When the user hovers over the blocked-card Needs You pill in clay-light, the pill shall show a distinct hover background." },
  ] },
  { theme: 'one-light', requirements: [
    { type: 'requirement', description: "REQ-022: While the one-light theme is active, the four status colour tokens shall be defined and pairwise distinct." },
    { type: 'requirement', description: "REQ-023: While the one-light theme is active, the agent header and blocked-card Needs You pills shall show the shared pill dimensions." },
    { type: 'requirement', description: "REQ-023: While the one-light theme is active, the agent header and blocked-card Needs You pills shall share their resting background." },
    { type: 'requirement', description: "REQ-023: When the user hovers over the blocked-card Needs You pill in one-light, the pill shall show a distinct hover background." },
  ] },
]

function pillMetrics(el: Element) {
  const style = getComputedStyle(el)
  const icon = Array.from(el.children).find(child => child.tagName === 'svg')!
  return { height: style.height, fontSize: style.fontSize, padding: style.padding, gap: style.gap,
    radius: style.borderRadius, background: style.backgroundColor, color: style.color,
    borderColor: style.borderColor, iconWidth: getComputedStyle(icon).width }
}

for (const scenario of needsYouThemes) {
  test(`T-E-005 shared panel/card Needs You pill, hover state and distinct status tokens in ${scenario.theme}`, { annotation: scenario.requirements }, async () => {
    f = await launchBoardFixture()
    await installProvider([{ type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Which source should I use?', options: [{ label: 'First' }, { label: 'Second' }] }] }, resultIncludes: '', then: 'Selected.' }])
    const board = await f.create('Status verification')
    const card = await f.add(board.id, 'Waiting for the source choice')
    await f.page.evaluate(async card => { await window.electronAPI.boardOp({ workspaceId: window.__cateE2E!.selectedWorkspaceId(), operation: 'setBlocked', args: { card, blockedOn: 'human' } }) }, card.id)
    const boardLocation = await f.showPanel()
    const { actorId, panelId } = await startChat('Ask for a source')
    await expect.poll(() => overview(actorId)).toMatchObject({ status: 'needs-input' })
    await expandWorkspaceTree(f.page)

    const background = await test.step('the header and blocked card render the shared pill', async () => {
      await f.page.evaluate(theme => { window.__cateE2E!.setTheme(theme); window.__cateE2E!.setZoom(.6) }, scenario.theme)
      await bringNodeIntoView(f.page, boardLocation.nodeId, { x: 340, y: 120 })
      const cardPill = f.page.getByTestId(`card-id-${card.id}`).getByTestId(pillIds)
      await expect(cardPill).toHaveCount(1)
      const host = f.page.getByTestId(`panel-host-${panelId}`)
      const headerPill = host.getByTestId('agent-header').getByTestId('panel-needs-input-pill')
      await expect(headerPill).toHaveCount(1)
      const header = await headerPill.evaluate(pillMetrics)
      const cardStyle = await cardPill.evaluate(pillMetrics)
      const dimensions = { height: '24px', fontSize: '12px', padding: '0px 9px', gap: '5px', radius: '10px', iconWidth: '14px' }
      expect(header).toMatchObject({ ...dimensions, background: cardStyle.background })
      expect(cardStyle).toMatchObject(dimensions)
      const values = await f.page.getByTestId(pillIds).evaluateAll(elements => elements.map(el => {
        const style = getComputedStyle(el)
        const icon = Array.from(el.children).find(child => child.tagName === 'svg')!
        return { height: style.height, fontSize: style.fontSize, padding: style.padding, gap: style.gap,
          radius: style.borderRadius, background: style.backgroundColor, color: style.color,
          borderColor: style.borderColor, iconWidth: getComputedStyle(icon).width }
      }))
      expect(values.length).toBeGreaterThanOrEqual(2)
      for (const value of values) expect(value).toMatchObject({ ...dimensions, background: values[0].background })
      const tokens = await f.page.evaluate(() => ['working', 'waiting', 'needs-input', 'failed'].map(name => getComputedStyle(document.documentElement).getPropertyValue(`--status-${name}`).trim()))
      for (const token of tokens) expect(token).not.toBe('')
      expect(new Set(tokens).size).toBe(4)
      return { cardPill, resting: values[0].background }
    })

    await test.step('hovering the blocked card pill changes its background', async () => {
      // Focus the board so its dim overlay does not intercept the pointer.
      await focusPanel(f, boardLocation.panelId, { x: 340, y: 120 })
      await expect(canvasNode(boardLocation.nodeId).getByTestId('unfocused-overlay')).toHaveCSS('pointer-events', 'none')
      await background.cardPill.hover()
      await expect.poll(() => background.cardPill.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(background.resting)
    })
  })
}

const failedMarkThemes = [
  { theme: 'dark-cold', surface: '#18181a', requirements: [
    { type: 'requirement', description: "REQ-024: While an agent has failed in the dark-cold theme, the canvas window shall show the failed-colour glow." },
    { type: 'requirement', description: "REQ-024: While a failed agent's canvas is zoomed in the dark-cold theme, the system shall divide the glow lengths by the zoom." },
    { type: 'requirement', description: "REQ-024: While the failed canvas glow is visible in the dark-cold theme, the glow shall allow pointer events through." },
    { type: 'requirement', description: "REQ-025: While an agent has failed in the dark-cold theme, the agent's Navigator row shall show the failed mark in the failed colour." },
    { type: 'requirement', description: "REQ-025: While an agent has failed in the dark-cold theme, the agent's window title or dock tab shall show the failed mark in the failed colour." },
    { type: 'requirement', description: "REQ-025: When a failed agent detaches under the dark-cold theme, the detached title shall retain the failed-colour mark." },
  ] },
  { theme: 'dark-warm', surface: '#1d1c1a', requirements: [
    { type: 'requirement', description: "REQ-024: While an agent has failed in the dark-warm theme, the canvas window shall show the failed-colour glow." },
    { type: 'requirement', description: "REQ-024: While a failed agent's canvas is zoomed in the dark-warm theme, the system shall divide the glow lengths by the zoom." },
    { type: 'requirement', description: "REQ-024: While the failed canvas glow is visible in the dark-warm theme, the glow shall allow pointer events through." },
    { type: 'requirement', description: "REQ-025: While an agent has failed in the dark-warm theme, the agent's Navigator row shall show the failed mark in the failed colour." },
    { type: 'requirement', description: "REQ-025: While an agent has failed in the dark-warm theme, the agent's window title or dock tab shall show the failed mark in the failed colour." },
    { type: 'requirement', description: "REQ-025: When a failed agent detaches under the dark-warm theme, the detached title shall retain the failed-colour mark." },
  ] },
  { theme: 'clay-light', surface: '#f5f3ed', requirements: [
    { type: 'requirement', description: "REQ-024: While an agent has failed in the clay-light theme, the canvas window shall show the failed-colour glow." },
    { type: 'requirement', description: "REQ-024: While a failed agent's canvas is zoomed in the clay-light theme, the system shall divide the glow lengths by the zoom." },
    { type: 'requirement', description: "REQ-024: While the failed canvas glow is visible in the clay-light theme, the glow shall allow pointer events through." },
    { type: 'requirement', description: "REQ-025: While an agent has failed in the clay-light theme, the agent's Navigator row shall show the failed mark in the failed colour." },
    { type: 'requirement', description: "REQ-025: While an agent has failed in the clay-light theme, the agent's window title or dock tab shall show the failed mark in the failed colour." },
    { type: 'requirement', description: "REQ-025: When a failed agent detaches under the clay-light theme, the detached title shall retain the failed-colour mark." },
  ] },
  { theme: 'one-light', surface: '#fafafa', requirements: [
    { type: 'requirement', description: "REQ-024: While an agent has failed in the one-light theme, the canvas window shall show the failed-colour glow." },
    { type: 'requirement', description: "REQ-024: While a failed agent's canvas is zoomed in the one-light theme, the system shall divide the glow lengths by the zoom." },
    { type: 'requirement', description: "REQ-024: While the failed canvas glow is visible in the one-light theme, the glow shall allow pointer events through." },
    { type: 'requirement', description: "REQ-025: While an agent has failed in the one-light theme, the agent's Navigator row shall show the failed mark in the failed colour." },
    { type: 'requirement', description: "REQ-025: While an agent has failed in the one-light theme, the agent's window title or dock tab shall show the failed mark in the failed colour." },
    { type: 'requirement', description: "REQ-025: When a failed agent detaches under the one-light theme, the detached title shall retain the failed-colour mark." },
  ] },
]

// The filled Phosphor XCircle starts with the circle subpath and then the cutout X.
const filledXCircle = /^M128,24A104,104,0,1,0,232,128,104\.11,104\.11,0,0,0,128,24Zm37\.66,130\.34a8,8/
function readGlyph(el: Element) {
  return {
    tag: el.tagName,
    paths: Array.from(el.children).filter(child => child.tagName === 'path').map(child => child.getAttribute('d')),
  }
}
function readFailedMark(el: Element) {
  const expected = document.createElement('span')
  expected.style.background = 'var(--status-failed)'
  document.body.append(expected)
  const token = getComputedStyle(expected).backgroundColor
  expected.remove()
  return { token, color: getComputedStyle(el).color, width: getComputedStyle(el).width }
}
function readThemeSurface() {
  return getComputedStyle(document.documentElement).getPropertyValue('--surface-0').trim()
}

for (const scenario of failedMarkThemes) {
  test(`T-E-007 a failed agent shows a red X-circle in the canvas, sidebar, dock and detached window in ${scenario.theme}`, { annotation: scenario.requirements }, async () => {
    f = await launchBoardFixture()
    await installProvider([{ type: 'message', stopReason: 'error', errorMessage: 'Live failure measurement' }])
    const { panelId, actorId } = await startChat('Fail this turn')
    await expect.poll(() => overview(actorId)).toMatchObject({ status: 'failed' })
    await expandWorkspaceTree(f.page)
    const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
    await f.page.evaluate(theme => { window.__cateE2E!.setTheme(theme); window.__cateE2E!.setZoom(1) }, scenario.theme)
    await expect.poll(() => f.page.evaluate(readThemeSurface)).toBe(scenario.surface)
    await bringNodeIntoView(f.page, nodeId, { x: 400, y: 120 })

    const glyph = { tag: 'svg', paths: [expect.stringMatching(filledXCircle)] }

    const token = await test.step('the canvas title and Navigator row show the failed X-circle', async () => {
      const dot = mark(title(f.page, panelId), 'failed')
      await expect(dot).toHaveCount(1)
      const values = await dot.evaluate(readFailedMark)
      expect(values.color).toBe(values.token)
      expect(values.width).toBe('12px')
      expect(await dot.evaluate(readGlyph)).toStrictEqual(glyph)
      const failedRows = windowRowMarks('agent-status-failed').filter({ visible: true })
      await expect(failedRows).toHaveCount(1)
      const rowDot = mark(windowRow(panelId), 'failed').filter({ visible: true })
      await expect(rowDot).toHaveCount(1)
      expect(await rowDot.evaluate(el => getComputedStyle(el).color)).toBe(values.token)
      expect(await rowDot.evaluate(readGlyph)).toStrictEqual(glyph)
      return values.token
    })

    for (const zoom of [1, .3]) {
      await test.step(`the failed glow stays sized to the screen at zoom ${zoom}`, async () => {
        await f.page.evaluate(zoom => window.__cateE2E!.setZoom(zoom), zoom)
        await bringNodeIntoView(f.page, nodeId, { x: 400, y: 120 })
        const glow = f.page.getByTestId('glow-for-' + String(nodeId))
        const measured = await glow.evaluate(el => ({ inline: (el as HTMLElement).style.boxShadow, computed: getComputedStyle(el).boxShadow, pointer: getComputedStyle(el).pointerEvents }))
        expect(measured.inline).toContain('var(--status-failed)')
        expect(glowHasLengths(measured.computed, 30 / zoom, 8 / zoom), measured.computed).toBe(true)
        expect(measured.pointer).toBe('none')
      })
    }

    await test.step('moving the panel to the right dock retains the failed X-circle', async () => {
      expect(await f.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'right'), panelId)).toBe(true)
      const dock = f.page.getByTestId(/^dock-zone-right$/)
      const dot = mark(title(dock, panelId), 'failed')
      await expect(dot).toHaveCount(1)
      expect(await dot.evaluate(readFailedMark)).toStrictEqual({ color: token, token, width: '12px' })
      expect(await dot.evaluate(readGlyph)).toStrictEqual(glyph)
    })

    await test.step('detaching the panel retains the themed failed X-circle', async () => {
      expect(await f.page.evaluate(id => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
      await expect.poll(() => f.app.windows().find(page => page.url().includes('type=dock'))).toBeTruthy()
      const detached = f.app.windows().find(page => page.url().includes('type=dock'))!
      const dot = mark(title(detached, panelId), 'failed')
      await expect(dot).toHaveCount(1)
      await detached.evaluate(theme => window.electronAPI.settingsSet('activeThemeId', theme), scenario.theme)
      await expect.poll(() => detached.evaluate(readThemeSurface)).toBe(scenario.surface)
      await expect.poll(() => dot.evaluate(el => getComputedStyle(el).color)).toBe(token)
      expect(await dot.evaluate(readFailedMark)).toStrictEqual({ color: token, token, width: '12px' })
      expect(await dot.evaluate(readGlyph)).toStrictEqual(glyph)
    })
  })
}

test('T-E-001 a parent and two real workers show the same status in the overview, the canvas glow and the sidebar rows while working, waiting and closed', { annotation: [
  { type: 'covers', description: 'T-E-027' },
  { type: 'requirement', description: "REQ-006: While the parent has yielded to two working children, the agent overviews shall report the parent waiting and those children working." },
  { type: 'requirement', description: "REQ-006: When both workers have finished and the parent has settled, the overviews shall report the workers closed and the parent idle." },
  { type: 'requirement', description: "REQ-024: While the parent waits and its workers work, the canvas shall use each node's status colour for its glow." },
  { type: 'requirement', description: "REQ-024: While waiting and working nodes are zoomed out, the system shall divide their glow lengths by the zoom." },
  { type: 'requirement', description: "REQ-024: While the waiting and working glows are visible, the glows shall allow pointer events through." },
  { type: 'requirement', description: "REQ-024: When workers close, the canvas shall retain the workers' nodes." },
  { type: 'requirement', description: "REQ-024: When the workers are closed and the parent is idle, the canvas shall show no status glow on their nodes." },
  { type: 'requirement', description: "REQ-025: While the parent waits and its workers work, the Navigator shall show the corresponding mark in each agent's row." },
  { type: 'requirement', description: "REQ-025: When the workers are closed and the parent is idle, the Navigator shall show no status mark in their rows." },
] }, async () => {
  f = await launchBoardFixture()
  const gate = responseGate('release-status-workers')
  await writeRole(f, 'status-worker')
  await installFauxResponder(f, `async context => {
    if (JSON.stringify(context.messages.find(message => message.role === 'user')).includes('CHILD_STATUS_WORK')) {
      ${gate.wait}
      return fauxAssistantMessage('I checked the source carefully.')
    }
    if (context.messages.some(message => message.role === 'toolResult')) return fauxAssistantMessage('Delegated the source checks.')
    return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [
      { name: 'Status Alpha', role: 'status-worker', goal: 'Check source alpha', task: 'CHILD_STATUS_WORK alpha' },
      { name: 'Status Beta', role: 'status-worker', goal: 'Check source beta', task: 'CHILD_STATUS_WORK beta' }
    ] }, { id: 'status-spawn' })])
  }`)
  const { panelId, actorId } = await startChat('Spawn the two status checks', grantSpawn)

  const children = await test.step('the parent waits for its two working children', async () => {
    const worker = (name: string) => expect.objectContaining({
      status: 'working', actor: expect.objectContaining({ name, parentId: actorId, panelId: expect.any(String) }),
    })
    await expect.poll(() => overview(actorId), { timeout: E2E_TIMEOUT_60000_MS }).toMatchObject({
      status: 'waiting-on-sub-agents',
      subAgents: expect.arrayContaining([worker('Status Alpha'), worker('Status Beta')]),
    })
    const children = (await overview(actorId))!.subAgents
    expect(children).toHaveLength(2)
    for (const { actor } of children) {
      await expect.poll(() => overview(actor.id)).toMatchObject({ status: 'working', actor: { id: actor.id, name: actor.name, parentId: actorId } })
    }
    return children
  })

  await expandWorkspaceTree(f.page)
  await f.page.evaluate(() => window.__cateE2E!.setZoom(.3))
  // Build Spec B.5 blur/spread per status, divided by zoom 0.3.
  const participants = [
    { id: panelId, name: 'the parent', status: 'waiting-on-sub-agents', token: 'waiting', blur: 24, spread: 4 },
    ...children.map(child => ({ id: child.actor.panelId!, name: child.actor.name, status: 'working', token: 'working', blur: 22, spread: 3 })),
  ]
  for (const { id, name, status, token, blur, spread } of participants) {
    await test.step(`${name} has its own ${status} glow and Navigator mark`, async () => {
      await expect.poll(() => panelStatus(id)).toBe(status)
      const node = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), id)
      const glow = f.page.getByTestId('glow-for-' + String(node))
      const shadow = await glow.evaluate(el => (el as HTMLElement).style.boxShadow)
      expect(shadow).toContain(`var(--status-${token})`)
      expect(glowHasLengths(await glow.evaluate(el => getComputedStyle(el).boxShadow), blur / .3, spread / .3)).toBe(true)
      await expect(glow).toHaveCSS('pointer-events', 'none')
      await expect(mark(windowRow(id), status)).toHaveCount(1)
    })
  }
  const working = windowRowMarks('agent-status-working')
  const waiting = windowRowMarks('agent-status-waiting-on-sub-agents')
  await expect(working).toHaveCount(2)
  await expect(waiting).toHaveCount(1)

  await test.step('the workers close and the settled team loses its marks and glows', async () => {
    await gate.release()
    await expect.poll(() => overview(actorId), { timeout: E2E_TIMEOUT_60000_MS }).toMatchObject({
      status: 'idle',
      subAgents: children.map(child => expect.objectContaining({ actor: expect.objectContaining({ id: child.actor.id }), status: 'closed' })),
    })
    for (const child of children) await expect.poll(() => overview(child.actor.id)).toMatchObject({ status: 'closed' })
    for (const { id } of participants) {
      const node = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), id)
      // Closed workers keep their canvas node; idle and closed carry no status glow.
      await expect(canvasNode(node!)).toHaveCount(1)
      const glow = f.page.getByTestId('glow-for-' + String(node))
      await expect.poll(async () => await glow.count() ? glow.evaluate(el => (el as HTMLElement).style.boxShadow) : '').not.toContain('--status-')
      await expect(marks(windowRow(id))).toHaveCount(0)
    }
    const teamMarks = windowRowMarks(/^(?:agent-status-working|agent-status-waiting-on-sub-agents)$/)
    await expect(teamMarks).toHaveCount(0)
  })
})

// NO-TRACE: A hidden canvas must keep the active turn and its request for input.
test('AUX-canvas-agent an agent can finish working and ask for input while its canvas tab is closed', {
  annotation: { type: 'requirement', description: 'When a canvas tab closes, its running agent shall continue and show its request for input in the sidebar.' },
}, async () => {
  f = await launchBoardFixture()
  const gate = responseGate('release-hidden-canvas')
  await installFauxResponder(f, `async () => {
    ${gate.wait}
    return fauxAssistantMessage('Which source should I use?')
  }`)
  const agent = await startPiPanel(f, { x: 400, y: 80 }, 'Review the evidence')
  await expect.poll(() => overview(agent.actorId)).toMatchObject({ status: 'working' })
  await f.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('dialog:confirmCloseCanvas')
    ipcMain.handle('dialog:confirmCloseCanvas', () => 'cancel')
  })
  const [canvas] = await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
  const view = f.page.locator(`[data-canvas-panel-id="${canvas}"]`)
  await expandWorkspaceTree(f.page)
  await windowRow(canvas).click({ button: 'middle' })
  await expect(view).toHaveCount(0)
  await expect(f.page.getByTestId('start-card')).toBeVisible()
  await gate.release()
  await expect.poll(() => overview(agent.actorId)).toMatchObject({ status: 'needs-input' })
  await expect(mark(windowRow(agent.panelId), 'needs-input')).toBeVisible()
  await expect(view).toHaveCount(0)
  await windowRow(agent.panelId).click()
  await expect(view).toBeVisible()
  await expect(agent.surface.getByTestId('pi-transcript')).toContainText('Which source should I use?')
})
