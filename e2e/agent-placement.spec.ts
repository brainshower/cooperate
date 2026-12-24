// Pi Agent Panel — sub-agent placement — Phase 9.1 (REQ-001, REQ-026)
// Test Plan: pi-agent-panel §4.1.26
// A real Pi parent, scripted through a faux extension, spawns a batch of three workers
// with goals; the test reads the canvas nodes and checks the batch sits in one row to
// the right of the parent, top-aligned, without taking focus (REQ-026 c2, c3, c6). The
// column, blocked-side and fallback rules are unit-tested (T-U-061, T-U-062).

import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { writeFauxExtension } from '../src/test/piHarness/fauxExtension'

const workers = ['First researcher', 'Second researcher', 'Third researcher']
  .map(name => ({ name, goal: `Research for ${name}` }))

let f: BoardFixture
let parentPanelId: string | undefined
let actorId: string

test.beforeEach(async () => {
  f = await launchBoardFixture()
  const scripts = path.join(f.workspace, '.placement-provider')
  await fs.mkdir(scripts)
  const provider = await writeFauxExtension(scripts, [{
    type: 'tool',
    name: 'spawn_agent',
    args: {
      workers: workers.map(worker => ({ ...worker, role: 'researcher', task: 'Wait for the human', model: 'faux/faux-1' })),
      timeoutMs: 1,
    },
    resultIncludes: '',
    then: 'The workers have started.',
  }])
  let source = (await fs.readFile(provider, 'utf8')).replace("from '@earendil-works/pi-ai'", `from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}`)
  const worker = [{ type: 'tool', name: 'ask_user', args: { questions: [{ question: 'Ready to continue?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, resultIncludes: '', then: 'Done.' }]
  source = source.replace('const specs = JSON.parse', `const specs = process.env.COOPERATE_ALLOWED_TOOLS ? ${JSON.stringify(worker)} : JSON.parse`)
  const extensions = path.join(f.workspace, '.cooperate/agent/extensions')
  await fs.mkdir(extensions, { recursive: true })
  await fs.writeFile(path.join(extensions, 'placement-faux.ts'), source)
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'faux', model: 'faux-1' }))
  const panelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgent({ x: 1100, y: 80 }))
  parentPanelId = panelId
  actorId = await f.page.evaluate(id => `cate-agent:${window.__cateE2E!.selectedWorkspaceId()}:${id}`, panelId)
  await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actorId)
})

test.afterEach(async () => {
  // Await the real team's shutdown before removing its workspace: the workers are
  // still waiting in ask_user when the placement assertions end.
  try {
    if (parentPanelId) await f.page.evaluate(panelId => window.electronAPI.agentDispose(panelId, {
      stopCodingAgents: true, workspaceId: window.__cateE2E!.selectedWorkspaceId(),
    }), parentPanelId)
  } finally {
    parentPanelId = undefined
    await f?.close()
  }
})

test('T-E-008 a real Pi parent spawns three goal-bearing workers in a row without stealing focus', {
  annotation: [
    { type: 'requirement', description: 'REQ-026: When a parent spawns a batch of workers with space on its right, the system shall place the workers in a top-aligned row at the standard canvas gap.' },
    { type: 'requirement', description: 'REQ-026: When the agent opens worker panels, the system shall preserve the active panel.' },
    { type: 'requirement', description: 'REQ-001: When a parent spawns a worker with a valid goal, the system shall retain that goal on the worker.' },
  ],
}, async () => {
  const panelId = parentPanelId!
  const focused = await f.page.evaluate(() => window.__cateE2E!.activePanelId())
  expect(focused).toBeTruthy()

  const overview = await test.step('the parent spawns three workers with the supplied goals', async () => {
    await f.page.evaluate(id => window.electronAPI.agentPrompt(id, 'Research three competitors in parallel'), panelId)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.agentOverview(id)?.subAgents.length, actorId), { timeout: E2E_TIMEOUT_30000_MS }).toBe(3)
    const overview = await f.page.evaluate(id => window.__cateE2E!.agentOverview(id)!, actorId)
    const observed = overview.subAgents.map(child => ({ name: child.actor.name, goal: child.goal }))
    expect(observed.sort((a, b) => a.name.localeCompare(b.name))).toStrictEqual(workers)
    return overview
  })

  await test.step('the workers form a top-aligned row at the standard gap to the right of the parent', async () => {
    const layout = await f.page.evaluate(({ panelId, childIds }) => {
      const nodes = window.__cateE2E!.nodes()
      const parent = nodes.find(node => node.id === window.__cateE2E!.nodeForPanel(panelId))!
      const children = childIds.map(id => nodes.find(node => node.id === window.__cateE2E!.nodeForPanel(id))!).sort((a, b) => a.origin.x - b.origin.x)
      return { parent, children }
    }, { panelId, childIds: overview.subAgents.map(child => child.actor.panelId!) })
    expect(layout.children).toHaveLength(3)
    expect(layout.children.map(child => child.origin.y)).toStrictEqual(Array(3).fill(layout.parent.origin.y))
    const precedingNodes = [layout.parent, ...layout.children]
    const gaps = layout.children.map((child, index) => {
      const previous = precedingNodes[index]
      return child.origin.x - (previous.origin.x + previous.size.width)
    })
    // The batch row uses the standard 40-pixel canvas gap.
    expect(gaps).toStrictEqual([40, 40, 40])
  })

  expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(focused)
})
