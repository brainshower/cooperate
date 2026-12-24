// Artifacts — opening and placement, on the canvas and without one, and Ask the agent to fix — Phase 18, stage 2-artifacts, 2a (REQ-005, REQ-006, REQ-008, REQ-009, REQ-010)
// Test Plan: artifacts §4.1.5, §4.1.6, §4.2.1, §4.2.2, §4.2.3
// The agent is real Pi on the faux provider: each prompt carries the tool calls
// it should make (SCRIPT:[…]), so the chat makes real artifact_* calls in a real
// session. Each test has its own app (boardFixture from fixtures/board-test).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test as boardTest, expect } from './fixtures/board-test'
import type { BoardFixture } from './fixtures/board'
import { installFauxResponder, startPiPanel, focusPanel } from './fixtures/faux-pi'
import { runInCateTerminal, cate } from './fixtures/workspace-cli-terminal'
import { createArtifact, frameText, nodeOf, viewer, viewerPanels } from './fixtures/artifact'
import { send, toolResult, turnsDone } from './fixtures/extensions'

/** Runs the prompt's SCRIPT tool calls in order, then says "done". Any other
 *  prompt (Ask the agent to fix) gets a plain reply. */
const RESPONDER = `(context) => {
  const messages = context.messages
  let last = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { last = i; break }
  const content = messages[last]?.content
  const text = typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('')
  const match = text.match(/SCRIPT:(\\[[\\s\\S]*\\])/)
  if (!match) return fauxAssistantMessage('I will fix it.')
  const calls = JSON.parse(match[1])
  const done = messages.slice(last + 1).filter(message => message.role === 'toolResult').length
  if (done < calls.length) return fauxAssistantMessage([fauxToolCall(calls[done].name, calls[done].args, { id: 'call-' + last + '-' + done })])
  return fauxAssistantMessage('done')
}`

type Call = { name: string; args: Record<string, unknown> }
const script = (calls: Call[]) => `SCRIPT:${JSON.stringify(calls)}`
const make = (label: string, folder: string, body: string): Call[] => [
  { name: 'artifact_create', args: { label, folder } },
  { name: 'write', args: { path: `.cooperate/artifacts/${folder}/artifact.jsx`, content: body } },
]
const heading = (text: string) => `export default function A() { return <h1>${text}</h1> }\n`

/** Each test's own app (closed by the board fixture after the test, so a failure
 *  keeps its evidence), with the scripted agent installed. */
const test = boardTest.extend<{ f: BoardFixture }>({
  f: async ({ boardFixture }, runFixture) => {
    await installFauxResponder(boardFixture, RESPONDER)
    await runFixture(boardFixture)
  },
})

const overlap = (a: { origin: { x: number; y: number }; size: { width: number; height: number } }, b: typeof a) =>
  a.origin.x < b.origin.x + b.size.width && b.origin.x < a.origin.x + a.size.width && a.origin.y < b.origin.y + b.size.height && b.origin.y < a.origin.y + a.size.height
/** How a placed node sits against the panel it was opened from: beside means level
 *  with it on one axis (overlapping there) and at most a 120 px gap on the other, as
 *  the beside-the-caller placement leaves it (REQ-008.1). Any free spot to the right
 *  of or below the caller is not enough. */
async function placedBeside(f: BoardFixture, anchorPanel: string, placedPanel: string) {
  const [anchor, placed] = await Promise.all([nodeOf(f.page, anchorPanel), nodeOf(f.page, placedPanel)])
  if (!anchor || !placed) return { found: false }
  const a = { left: anchor.origin.x, right: anchor.origin.x + anchor.size.width, top: anchor.origin.y, bottom: anchor.origin.y + anchor.size.height }
  const b = { left: placed.origin.x, right: placed.origin.x + placed.size.width, top: placed.origin.y, bottom: placed.origin.y + placed.size.height }
  const gapX = Math.max(b.left - a.right, a.left - b.right)
  const gapY = Math.max(b.top - a.bottom, a.top - b.bottom)
  const overlapsX = gapX < 0
  const overlapsY = gapY < 0
  return { found: true, overlapping: overlapsX && overlapsY, levelOnOtherAxis: overlapsX !== overlapsY, gapUpTo120: Math.max(gapX, gapY) <= 120 }
}
const BESIDE = { found: true, overlapping: false, levelOnOtherAxis: true, gapUpTo120: true }

test('T-E-012 two artifacts open beside the canvas chat without overlapping; reopening one keeps the user’s focus', async ({ f }) => {
  const { panelId: chat, chatId, surface } = await startPiPanel(f, { x: 60, y: 520 }, script([
    ...make('First chart', 'first-chart', heading('First chart')), { name: 'artifact_open', args: { artifact: 'first-chart' } },
    ...make('Second chart', 'second-chart', heading('Second chart')), { name: 'artifact_open', args: { artifact: 'second-chart' } },
  ]))

  const [first, second] = await test.step('the agent makes and opens two artifacts', async () => {
    await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(2)
    return viewerPanels(f.page)
  })

  await test.step('both open beside the chat, apart from each other', async () => {
    await expect.poll(() => placedBeside(f, chat, first), { message: 'the first artifact is beside the chat' }).toMatchObject(BESIDE)
    await expect.poll(() => placedBeside(f, chat, second), { message: 'the second artifact is beside the chat' }).toMatchObject(BESIDE)
    const [a, b] = await Promise.all([nodeOf(f.page, first), nodeOf(f.page, second)])
    expect(overlap(a!, b!)).toBe(false)
    await expect.poll(() => frameText(f.app, f.page, first).catch(() => ''), { timeout: 10_000 }).toContain('First chart')
  })

  await test.step('the agent reuses the first artifact while focus stays in the chat', async () => {
    await expect(turnsDone(surface)).toHaveCount(1, { timeout: 30_000 })
    await focusPanel(f, chat)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(chat)
    await send(surface, script([{ name: 'artifact_open', args: { artifact: 'first-chart' } }]))
    await expect(turnsDone(surface)).toHaveCount(2, { timeout: 30_000 })
    expect(await toolResult(f.page, chatId, 'artifact_open', 2)).toMatchObject({ opened: true, label: 'First chart' })
    expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId()), 'the existing viewer must leave focus in the chat').toBe(chat)
    expect((await viewerPanels(f.page)).sort()).toEqual([first, second].sort())
  })
})

test('T-E-019 a second chat that changes and shows an artifact opens nothing', async ({ f }) => {
  const { surface: firstSurface } = await startPiPanel(f, { x: 60, y: 520 }, script([
    ...make('Shared chart', 'shared-chart', heading('Shared v1')), { name: 'artifact_show', args: { artifact: 'shared-chart' } },
  ]))
  const sharedFile = path.join(f.workspace, '.cooperate/artifacts/shared-chart/artifact.jsx')
  // The first chat has finished, with v1 on disk, before the second starts: otherwise v1 could land after v2.
  await expect(turnsDone(firstSurface)).toHaveCount(1, { timeout: 30_000 })
  await expect.poll(() => (existsSync(sharedFile) ? readFileSync(sharedFile, 'utf8') : '')).toContain('Shared v1')
  const { surface: otherSurface } = await startPiPanel(f, { x: 900, y: 1200 }, script([
    { name: 'write', args: { path: '.cooperate/artifacts/shared-chart/artifact.jsx', content: heading('Shared v2') } },
    { name: 'artifact_show', args: { artifact: 'shared-chart' } },
  ]))
  // The second chat really changed and showed it: its script ran to the end.
  // The file may not exist yet: a thrown read would end the poll, so a missing file reads as empty.
  await expect.poll(() => (existsSync(sharedFile) ? readFileSync(sharedFile, 'utf8') : ''), { timeout: 30_000 }).toContain('Shared v2')
  await expect(turnsDone(otherSurface)).toHaveCount(1, { timeout: 30_000 })
  expect(await viewerPanels(f.page)).toEqual([])
})

test('T-E-018 after the user closes an artifact and asks for a change, it reopens beside the chat showing the change at once', async ({ f }) => {
  const { panelId: chat, surface } = await startPiPanel(f, { x: 60, y: 520 }, script([
    ...make('Reopen me', 'reopen-me', heading('Version one')), { name: 'artifact_open', args: { artifact: 'reopen-me' } },
  ]))

  await test.step('the agent opens the artifact, and the user closes it', async () => {
    await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(1)
    const [opened] = await viewerPanels(f.page)
    await expect.poll(() => frameText(f.app, f.page, opened).catch(() => ''), { timeout: 10_000 }).toContain('Version one')
    await f.page.evaluate(id => window.__cateE2E!.closePanel(id), opened)
    await expect.poll(() => viewerPanels(f.page)).toEqual([])
  })

  // The agent keeps working after artifact_open, so the end of its turn cannot be
  // what shows the change: the marker file appears only when that work is done.
  const turnEnding = path.join(f.workspace, 'reopen-turn-ending')

  await test.step('the user asks for a change', async () => {
    await focusPanel(f, chat)
    await send(surface, `Make it say version two. ${script([
      { name: 'write', args: { path: '.cooperate/artifacts/reopen-me/artifact.jsx', content: heading('Version two') } },
      { name: 'artifact_open', args: { artifact: 'reopen-me' } },
      { name: 'bash', args: { command: 'sleep 8 && touch reopen-turn-ending' } },
    ])}`)
  })

  await test.step('it reopens beside the chat, showing the change while the turn still runs', async () => {
    await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(1)
    const [again] = await viewerPanels(f.page)
    await expect.poll(() => placedBeside(f, chat, again), { message: 'the reopened artifact is beside the chat' }).toMatchObject(BESIDE)
    // `open` marked the new file ready: the reopened viewer shows the change while the turn is still running.
    await expect.poll(() => frameText(f.app, f.page, again).catch(() => ''), { intervals: [100], timeout: 5_000 }).toContain('Version two')
    expect(existsSync(turnEnding), 'the agent\'s turn is still running').toBe(false)
    await expect.poll(() => existsSync(turnEnding), { timeout: 30_000 }).toBe(true)
  })
})

test('T-E-051 a file the agent writes without show stays hidden until its turn ends, then shows', async ({ f }) => {
  const { panelId: chat, surface } = await startPiPanel(f, { x: 60, y: 520 }, script([
    ...make('Turn end', 'turn-end', heading('Shown first')), { name: 'artifact_open', args: { artifact: 'turn-end' } },
  ]))
  await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(1)
  const [opened] = await viewerPanels(f.page)
  await expect.poll(() => frameText(f.app, f.page, opened).catch(() => ''), { timeout: 10_000 }).toContain('Shown first')
  const file = path.join(f.workspace, '.cooperate/artifacts/turn-end/artifact.jsx')
  const turnEnding = path.join(f.workspace, 'fallback-turn-ending')

  await test.step('a turn writes the file and never calls artifact_show or artifact_open', async () => {
    await focusPanel(f, chat)
    await send(surface, script([
      { name: 'write', args: { path: '.cooperate/artifacts/turn-end/artifact.jsx', content: heading('Written, never shown') } },
      { name: 'bash', args: { command: 'sleep 6 && touch fallback-turn-ending' } },
    ]))
    await expect.poll(() => readFileSync(file, 'utf8'), { timeout: 30_000 }).toContain('Written, never shown')
  })

  await test.step('while the turn runs, the viewer keeps the ready version', async () => {
    // The file has changed and the turn is still running: the viewer keeps the ready version (INV-03).
    // eslint-disable-next-line playwright/no-wait-for-timeout -- gives a wrongly pushed version time to reach the viewer while the bash step still runs; nothing signals its absence
    await f.page.waitForTimeout(2500)
    expect(existsSync(turnEnding), 'the agent\'s turn is still running').toBe(false)
    expect(await frameText(f.app, f.page, opened)).toContain('Shown first')
  })

  await test.step('the turn ends: the latest file shows', async () => {
    // The turn ends: the latest file becomes the ready version (REQ-005.3).
    await expect.poll(() => existsSync(turnEnding), { timeout: 30_000 }).toBe(true)
    await expect.poll(() => frameText(f.app, f.page, opened).catch(() => ''), { timeout: 15_000 }).toContain('Written, never shown')
  })
})

test('T-E-054 with a panel directly to the right of the chat, the artifact opens below the chat without overlapping', async ({ f }) => {
  const { panelId: chat, surface } = await startPiPanel(f, { x: 60, y: 520 }, 'hello')
  const chatNode = (await nodeOf(f.page, chat))!
  // Fill the place to the chat's right, where the artifact would otherwise go.
  const taken = { x: chatNode.origin.x + chatNode.size.width + 40, y: chatNode.origin.y }
  const blockerNodeId = await f.page.evaluate(at => window.__cateE2E!.createEditor(at), taken)
  await f.page.evaluate(({ id, origin }) => window.__cateE2E!.moveNode(id, origin), { id: blockerNodeId, origin: taken })
  const nodeById = (id: string) => f.page.evaluate(nodeId => window.__cateE2E!.nodes().find(node => node.id === nodeId) ?? null, id)
  expect((await nodeById(blockerNodeId))?.origin).toEqual(taken)
  await focusPanel(f, chat)
  await send(surface, script([...make('Below the chat', 'below-the-chat', heading('Below')), { name: 'artifact_open', args: { artifact: 'below-the-chat' } }]))
  await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(1)
  const [opened] = await viewerPanels(f.page)
  const [chatNow, blockerNode, artifactNode] = await Promise.all([nodeOf(f.page, chat), nodeById(blockerNodeId), nodeOf(f.page, opened)])
  expect(artifactNode!.origin.y).toBeGreaterThanOrEqual(chatNow!.origin.y + chatNow!.size.height)
  expect(artifactNode!.origin.x).toBe(chatNow!.origin.x)
  expect(overlap(artifactNode!, chatNow!)).toBe(false)
  expect(overlap(artifactNode!, blockerNode!)).toBe(false)
})

test('T-E-008 Ask the agent to fix posts a visible user message in the creator chat and waits for a new version', async ({ f }) => {
  const { panelId: chat } = await startPiPanel(f, { x: 60, y: 520 }, script([
    ...make('Fragile', 'fragile', 'export default function A() { return <div>\n'), { name: 'artifact_open', args: { artifact: 'fragile' } },
  ]))
  await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(1)
  const [opened] = await viewerPanels(f.page)
  await expect(viewer(f.page, opened)).toHaveAttribute('data-artifact-status', 'broken', { timeout: 15_000 })
  const fix = viewer(f.page, opened).getByRole('button', { name: 'Ask the agent to fix' })
  // REQ-006.3: the message is the user's own, in a user row of the creator chat, naming the artifact and quoting the error.
  const userRow = f.page.locator(`[data-panel-host="${chat}"] [data-message-role="user"]`).filter({ hasText: "Fragile didn't load:" })

  await test.step('the user focuses the agent-opened viewer and presses Ask the agent to fix', async () => {
    // An agent-opened node sits under its unfocused overlay: the user clicks the
    // node first, then the button with the real pointer.
    await focusPanel(f, opened)
    await fix.click()
    await expect(fix).toBeDisabled()
  })

  await test.step('the request shows in the creator chat as the user\'s message', async () => {
    await expect(userRow).toHaveCount(1, { timeout: 15_000 })
    await expect(userRow).toContainText('Please fix it.')
  })

  await test.step('the button stays off until the user views the new broken version', async () => {
    // Still disabled on the same broken version, until the next ready version, which
    // is still broken here: then the button is back.
    await expect(fix).toBeDisabled()
    writeFileSync(path.join(f.workspace, '.cooperate/artifacts/fragile/artifact.jsx'), 'export default function A() { return <span>\n')
    const shown = await runInCateTerminal(f.page, f.terminal, cate('artifact', 'open', 'fragile'))
    expect(shown.code, shown.output).toBe(0)
    await viewer(f.page, opened).getByRole('button', { name: 'View update' }).click()
    await expect(viewer(f.page, opened)).toHaveAttribute('data-artifact-status', 'broken', { timeout: 15_000 })
    await expect(fix).toBeEnabled({ timeout: 15_000 })
    await expect(userRow).toHaveCount(1)
  })
})

test('T-E-013 an agent-opened board and map land beside the chat', async ({ f }) => {
  const { panelId: chat } = await startPiPanel(f, { x: 60, y: 520 }, script([
    { name: 'board_create', args: { name: 'Beside board' } },
    { name: 'map_create', args: { name: 'Beside map' } },
  ]))
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban')), { timeout: 30_000 }).toHaveLength(1)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('map')), { timeout: 30_000 }).toHaveLength(1)
  const [board] = await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban'))
  const [map] = await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('map'))
  await expect.poll(() => placedBeside(f, chat, board), { message: 'the board is beside the chat' }).toMatchObject(BESIDE)
  await expect.poll(() => placedBeside(f, chat, map), { message: 'the map is beside the chat' }).toMatchObject(BESIDE)
})

test('T-E-014 cooperate artifact open from a terminal opens beside the terminal, or on the current canvas without it', async ({ f }) => {
  const run = (...args: string[]) => runInCateTerminal(f.page, f.terminal, cate(...args))

  await test.step('opened from the terminal: beside it', async () => {
    const created = await run('artifact', 'create', 'From terminal', '--folder', 'from-terminal', '--json')
    expect(created.code).toBe(0)
    expect((await run('artifact', 'open', 'from-terminal')).code).toBe(0)
    await expect.poll(() => viewerPanels(f.page)).toHaveLength(1)
    const [opened] = await viewerPanels(f.page)
    const terminalPanel = await f.page.evaluate(nodeId => window.__cateE2E!.nodes().find(node => node.id === nodeId)?.panelId ?? nodeId, f.terminal)
    await expect.poll(() => placedBeside(f, terminalPanel, opened), { message: 'the artifact is beside the terminal' }).toMatchObject(BESIDE)
    await f.page.evaluate(id => window.__cateE2E!.closePanel(id), opened)
    await expect.poll(() => viewerPanels(f.page)).toEqual([])
  })

  await test.step('with its placement group gone: on the current canvas', async () => {
    // A placement group that no longer exists: the active canvas.
    const result = await runInCateTerminal(f.page, f.terminal, `COOPERATE_PLACEMENT_GROUP=gone-panel ${cate('artifact', 'open', 'from-terminal')}`)
    expect(result.code).toBe(0)
    await expect.poll(() => viewerPanels(f.page)).toHaveLength(1)
    const [fallback] = await viewerPanels(f.page)
    expect((await f.page.evaluate(id => window.__cateE2E!.panelLocation(id), fallback))?.kind).toBe('canvas')
  })
})

test.describe('with no canvas', () => {
  /** Closing a canvas asks first; the answer is Close. */
  const answerCloseCanvas = (f: BoardFixture) => f.app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })

  test('T-E-015 the first artifact splits the screen beside the chat; the next opens as a tab there; a new version keeps focus', {
    annotation: { type: 'covers', description: 'T-E-016' },
  }, async ({ f }) => {
    await answerCloseCanvas(f)
    const { panelId: chat, surface } = await startPiPanel(f, { x: 60, y: 520 }, 'hello')

    const chatStack = await test.step('the chat becomes a tab and the canvas is closed', async () => {
      // The chat becomes a tab first, so closing the canvas leaves the window tabs-only.
      await f.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), chat)
      for (const canvas of await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) await f.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, chat)).toBe('dock')
      await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), chat)
      return f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), chat)
    })

    const [one, oneStack] = await test.step('the first artifact splits the screen: chat left, artifact right, chat keeps focus', async () => {
      await send(surface, script([...make('Split one', 'split-one', heading('Split one')), { name: 'artifact_open', args: { artifact: 'split-one' } }]))
      await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(1)
      const [one] = await viewerPanels(f.page)
      const oneStack = await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), one)
      expect(oneStack).not.toBe(chatStack)
      expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), chat)).toBe(chatStack)
      const [chatBox, oneBox] = await Promise.all([f.page.locator(`[data-panel-host="${chat}"]`).boundingBox(), viewer(f.page, one).boundingBox()])
      expect(oneBox!.x).toBeGreaterThanOrEqual(chatBox!.x + chatBox!.width - 2)
      expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(chat)
      return [one, oneStack] as const
    })

    const two = await test.step('the second opens as a tab in the artifact\'s stack; the user brings it to the front', async () => {
      await send(surface, script([...make('Split two', 'split-two', heading('Split two')), { name: 'artifact_open', args: { artifact: 'split-two' } }]))
      await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(2)
      const two = (await viewerPanels(f.page)).find(id => id !== one)!
      expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), two)).toBe(oneStack)
      // REQ-009 rule 2 says where it opens, not whether it comes to the front: the user's click
      // on its tab makes "split-one" the tab behind for the next step.
      await f.page.locator(`[data-tab-panel-id="${two}"]`).click()
      await expect(viewer(f.page, two)).toBeVisible()
      await expect(viewer(f.page, one)).toBeHidden()
      return two
    })

    await test.step('a new version of the tab behind changes neither focus nor the tab in front (T-E-016)', async () => {
      const active = await f.page.evaluate(() => window.__cateE2E!.activePanelId())
      await send(surface, script([
        { name: 'write', args: { path: '.cooperate/artifacts/split-one/artifact.jsx', content: heading('Split one, again') } },
        { name: 'artifact_show', args: { artifact: 'split-one' } },
      ]))
      // Three scripts have run to their end ("hello" gets a plain reply): the show call has returned.
      await expect(turnsDone(surface)).toHaveCount(3, { timeout: 30_000 })
      await expect(viewer(f.page, two)).toBeVisible()
      await expect(viewer(f.page, one)).toBeHidden()
      expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(active)
      expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), one)).toBe(oneStack)
    })

    await test.step('the user brings the tab behind forward: it has the new version', async () => {
      await f.page.locator(`[data-tab-panel-id="${one}"]`).click()
      await expect(viewer(f.page, one)).toBeVisible()
      await expect.poll(() => frameText(f.app, f.page, one).catch(() => ''), { timeout: 20_000 }).toContain('Split one, again')
    })
  })

  test('T-E-017 with no chat visible, an artifact opens as a tab in the active stack', async ({ f }) => {
    // Made from the terminal, which closes with the canvas.
    const artifact = await createArtifact(f.page, f.terminal, 'No chat')
    await answerCloseCanvas(f)
    // A tab to work in, then no canvas (closing the last tab would bring one back).
    const editor = await f.page.evaluate(() => window.__cateE2E!.createDockEditor())
    for (const canvas of await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) await f.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
    await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), editor)
    // An open request with no caller panel, as from an agent whose chat is closed.
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    await f.app.evaluate(({ BrowserWindow }, payload) => { BrowserWindow.getAllWindows()[0].webContents.send('artifact:opened', payload) },
      { workspaceId, artifactId: artifact.id, size: null })
    await expect.poll(() => viewerPanels(f.page)).toHaveLength(1)
    const [opened] = await viewerPanels(f.page)
    expect((await f.page.evaluate(id => window.__cateE2E!.panelLocation(id), opened))?.kind).toBe('dock')
    expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), opened)).toBe(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), editor))
  })
})
