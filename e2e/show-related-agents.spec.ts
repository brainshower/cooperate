// Agent activity — connections, real agent access and platform shortcuts — Phase 14 (REQ-001–REQ-014)
// Test Plan: window-relations §4
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { readyActorTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { focusPanel, installFauxResponder, overviewOf, startPiPanel, writeRole } from './fixtures/faux-pi'
import { relationChord } from './fixtures/show-related'
import { pressInGuest } from './fixtures/context'

let f: BoardFixture
let server: http.Server | undefined

test.afterEach(async () => {
  await f?.close()
  await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve())
  server = undefined
})

async function launch() {
  server = http.createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end('<html><head><title>Relation evidence</title></head><body><h1>Verified relation evidence</h1></body></html>')
  })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  f = await launchBoardFixture()
  await f.page.evaluate(async () => {
    await window.electronAPI.settingsSet('cliBrowserControlEnabled', true)
    await window.electronAPI.settingsSet('cliBrowserReadEnabled', true)
    window.__cateE2E!.setZoom(1)
  })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const relations = () => f.page.evaluate(() => window.__cateE2E!.relations())
const nodeOf = (panelId: string) => f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
/** Turn Show Agent Activity on with the chord; selection plays no part (item 1). */
async function turnOn() {
  await f.page.keyboard.press(relationChord)
  await expect.poll(relations).not.toBeNull()
}
/** Record every pulse the mode shows from now on. */
const logPulses = () => f.page.evaluate(() => {
  const seen = new Map<string, unknown>()
  Object.assign(window, { pulseLog: seen })
  const read = () => { for (const pulse of window.__cateE2E!.relations()?.pulses ?? []) seen.set(pulse.id, pulse) }
  setInterval(read, 50)
})
const loggedPulses = () => f.page.evaluate(() => [...(window as unknown as { pulseLog: Map<string, { verb: string; from: string; to: string; actorId: string }> }).pulseLog.values()])

test('T-E-016 / A-E-15 a real terminal-hosted agent driving a browser: the mode draws nothing for it', async () => {
  const url = await launch()
  const terminal = await readyActorTerminal(f.page, { x: 900, y: 80 })
  await turnOn()
  await f.page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { relationPulsesSeen: seen })
    new MutationObserver(() => document.querySelectorAll('[data-relation-pulse]').forEach(el => seen.push(el.getAttribute('data-relation-pulse')!)))
      .observe(document.body, { subtree: true, childList: true })
  })
  const browser = (JSON.parse(await runCate(f.page, terminal, 'browser', 'open', url, '--json')) as { panelId: string }).panelId
  await expect.poll(() => nodeOf(browser), { timeout: 20_000 }).toBeTruthy()
  await focusPanel(f, browser)
  expect(await pressInGuest(f.app, url, { key: 'a', modifiers: [] })).toBe(true)
  // Held on past a whole pulse's lifetime: no connection from the terminal agent, and no pulse ever.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the full negative window for duplicate dispatch or an unintended late pulse; absence has no completion event.
  await f.page.waitForTimeout(1600)
  const view = (await relations())!
  expect(view).not.toBeNull()
  expect(view.connections.filter(c => c.agentNodeId === terminal || c.otherNodeId === terminal)).toEqual([])
  expect(view.connections).toEqual([])
  expect(view.pulses).toEqual([])
  expect(await f.page.evaluate(() => (window as unknown as { relationPulsesSeen: string[] }).relationPulsesSeen)).toEqual([])
})

test('T-E-017 / A-E-16 a real Pi agent opens, drives and reads a browser, reads an editor and spawns a worker, with the sidebar never opened: the connections exist with the mode on, and new events pulse', async () => {
  test.setTimeout(150_000)
  const url = await launch()
  await fs.writeFile(path.join(f.workspace, 'relations.md'), '# Verified editor evidence\n')
  const editor = (JSON.parse(await runCate(f.page, f.terminal, 'editor', 'open', 'relations.md', '--json')) as { panelId: string }).panelId
  await writeRole(f, 'relation-worker', 'read, ask_user')
  await installFauxResponder(f, `(context) => {
    const firstUser = JSON.stringify(context.messages.find(message => message.role === 'user') ?? '')
    const results = context.messages.filter(message => message.role === 'toolResult')
    if (firstUser.includes('RELATION_WORKER')) return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Which source should I verify?', options: [{ label: 'Local source' }] }] }, { id: 'worker-question' })])
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('browser_open', { url: ${JSON.stringify(url)} }, { id: 'relation-open' })])
    if (results.length === 1) return fauxAssistantMessage([fauxToolCall('browser_read', {}, { id: 'relation-browser-read' })])
    if (results.length === 2) return fauxAssistantMessage([fauxToolCall('read', { path: 'relations.md' }, { id: 'relation-file-read' })])
    if (results.length === 3) return fauxAssistantMessage([fauxToolCall('spawn_agent', { timeoutMs: 50, workers: [{ name: 'Relation worker', role: 'relation-worker', goal: 'Verify evidence', task: 'RELATION_WORKER verify source' }] }, { id: 'relation-spawn' })])
    return fauxAssistantMessage('Verified the browser and editor; the worker is awaiting a source.')
  }`)
  // Observe the whole run, including fast UI transitions, rather than only its final state.
  await f.page.evaluate(() => {
    const probe = { opened: false }
    Object.assign(window, { __relationSidebarProbe: probe })
    const read = () => { probe.opened ||= !!document.querySelector('[data-slideout], [data-cate-agent-host="sidebar"]') }
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, attributes: true })
    read()
  })
  // On before the agent starts: everything it does is new activity.
  await turnOn()
  await logPulses()
  const pi = await startPiPanel(f, { x: 1000, y: 80 }, 'RELATION_PARENT verify the browser and file', async actorId => {
    await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actorId)
  })
  await expect.poll(async () => (await overviewOf(f, pi.actorId))?.subAgents.map(sub => sub.status), { timeout: 60_000 }).toEqual(['needs-input'])
  expect(await relations()).not.toBeNull()
  await expect.poll(async () => (await relations())?.connections.map(connection => connection.verbs)).toEqual(expect.arrayContaining([
    ['read'], ['read', 'drove'], ['spawned'],
  ]))
  const overview = (await overviewOf(f, pi.actorId))!
  const browser = overview.resources.find(resource => resource.type === 'browser')!
  expect(browser.history.map(event => event.kind)).toContain('read')
  expect(browser.history.map(event => event.kind)).toContain('write')
  const browserNode = await nodeOf(browser.panelId!)
  const workerNode = await nodeOf(overview.subAgents[0].actor.panelId!)
  const editorNode = await nodeOf(editor)
  expect((await relations())!.connections).toEqual(expect.arrayContaining([
    expect.objectContaining({ otherNodeId: browserNode, verbs: ['read', 'drove'], heads: { agent: true, other: true } }),
    expect.objectContaining({ otherNodeId: editorNode, verbs: ['read'], heads: { agent: true, other: false } }),
    expect.objectContaining({ otherNodeId: workerNode, verbs: ['spawned'], heads: { agent: false, other: true } }),
  ]))
  const piNode = await nodeOf(pi.panelId)
  await expect.poll(async () => (await loggedPulses()).map(p => [p.verb, p.from, p.to])).toEqual(expect.arrayContaining([
    ['drove', piNode, browserNode], ['read', browserNode, piNode], ['read', editorNode, piNode], ['spawned', piNode, workerNode],
  ]))
  expect((await loggedPulses()).filter(p => p.from === piNode || p.to === piNode).every(p => p.actorId === pi.actorId)).toBe(true)
  expect(await f.page.evaluate(() => (window as unknown as { __relationSidebarProbe: { opened: boolean } }).__relationSidebarProbe.opened)).toBe(false)
})

test('T-E-032 (A1 REQ-014) with the mode on and a real Pi agent, reading an open editor sends one read pulse editor → agent; work done before opening sends none', async () => {
  test.setTimeout(150_000)
  await launch()
  await fs.writeFile(path.join(f.workspace, 'relations.md'), '# Pulse evidence\n')
  const editor = (JSON.parse(await runCate(f.page, f.terminal, 'editor', 'open', 'relations.md', '--json')) as { panelId: string }).panelId
  // Each user turn reads the file once, then answers.
  await installFauxResponder(f, `(context) => {
    const last = context.messages.map(message => message.role).lastIndexOf('user')
    const results = context.messages.slice(last).filter(message => message.role === 'toolResult')
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('read', { path: 'relations.md' }, { id: 'pulse-read-' + last })])
    return fauxAssistantMessage('Read it.')
  }`)
  const pi = await startPiPanel(f, { x: 1000, y: 80 }, 'PULSE_FIRST read the file')
  await expect.poll(async () => (await overviewOf(f, pi.actorId))?.files.length ?? 0, { timeout: 60_000 }).toBeGreaterThan(0)
  await expect.poll(async () => (await overviewOf(f, pi.actorId))?.status, { timeout: 60_000 }).not.toBe('working')
  await turnOn()
  const piNode = await nodeOf(pi.panelId), editorNode = await nodeOf(editor)
  await expect.poll(async () => (await relations())?.connections.map(c => c.otherNodeId)).toContain(editorNode)
  // Work recorded before the view opened is the baseline: nothing pulses.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the full negative window for duplicate dispatch or an unintended late pulse; absence has no completion event.
  await f.page.waitForTimeout(800)
  expect((await relations())!.pulses).toEqual([])
  await logPulses()
  // A second turn.
  const composer = pi.surface.locator('textarea').first()
  await composer.fill('PULSE_SECOND read it again')
  await composer.press('Enter')
  await expect.poll(async () => (await loggedPulses()).map(p => [p.verb, p.from, p.to]), { timeout: 60_000 })
    .toContainEqual(['read', editorNode, piNode])
  await expect.poll(async () => (await overviewOf(f, pi.actorId))?.status, { timeout: 60_000 }).not.toBe('working')
  expect((await loggedPulses()).filter(p => p.verb === 'read' && p.from === editorNode && p.to === piNode)).toHaveLength(1)
  expect(await relations()).not.toBeNull()
})
