// Agent question slideout — where a question shows (outside its window or over it), how it is answered, skipped, declined, replied to in the chat or timed out, and what the user sees meanwhile — Phase 15d (REQ-030–REQ-043); Phase 21a (REQ-025, the shared slide-out frame)
// Test Plan: panel-consistency §4.6, §5.3, external-tools §4.4.9
// Board fixture (board-test.ts) with its actor terminal. Questions come from a real `cooperate ask`
// in that terminal or from a scripted faux Pi (fixtures/faux-pi.ts) calling ask_user; where
// neither can produce a state (several askers, stopped groups, other request kinds) the test
// injects interrupt:state snapshots into the renderer. Windows are placed through __cateE2E.
// The T-I- cases are the real-app side of the plan's component cases (native Browser views,
// culling, focus). The AUX-15d cases (Test Plan §4.6.16) keep fixed design gaps from coming
// back (Panel Consistency Design Gaps DGAP-044–DGAP-062) and capture evidence for
// design-spec-verify (fixtures/slideout-evidence.ts), measuring redline values in five themes.

import type { Locator } from '@playwright/test'
import { test, expect } from './fixtures/board-test'
import { createHumanBoard, type BoardFixture } from './fixtures/board'
import type { CodingMessage } from '../src/agent/renderer/codingStore'
import { bringNodeIntoView, focusHiddenWindow, seedTerminal } from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'
import { cate, readyTerminal, runInCateTerminal, runCate } from './fixtures/workspace-cli-terminal'

// Slideouts open beside their window only when the canvas has room; these
// tests place windows for a full-width canvas, so the left sidebar is hidden.
test.beforeEach(async ({ boardFixture: f }) => { await f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', true)) })

test('T-E-029 a question about an open card comes out of the board\'s right edge without moving the board or its card pane, overlays when there is no room, and outlives a Needs You dismiss',
  { annotation: { type: 'covers', description: 'T-E-031, T-E-038' } },
  async ({ boardFixture: f }) => {
    const boardRecord = await createHumanBoard(f, 'Slideout board')
    const card = await f.add(boardRecord.id, 'Choose a plan')
    const { nodeId, panelId } = await f.showPanel()
    await f.page.evaluate(id => { window.__cateE2E!.resetViewport(); window.__cateE2E!.moveNode(id, { x: 320, y: 100 }); window.__cateE2E!.resizeNode(id, { width: 640, height: 500 }) }, nodeId)
    const board = f.boardPanel()
    const node = f.page.locator(`[data-node-id="${nodeId}"]`)
    const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'Which plan should I use?' })
    // The glow element exists only while its window has a status.
    const glowOf = (id: string) => f.page.evaluate(id => document.querySelector<HTMLElement>(`[data-glow-for="${id}"]`)?.style.boxShadow ?? '', id)
    let asking!: ReturnType<typeof runInCateTerminal>

    await test.step('a terminal agent asks about the open card: the slideout comes out of the board\'s right edge and nothing in the board moves', async () => {
      await board.getByRole('button', { name: 'Choose a plan', exact: true }).click()
      const cardPane = board.getByRole('complementary', { name: 'Card details' })
      await expect(cardPane).toBeVisible()
      const cardBefore = await cardPane.boundingBox()
      const before = await board.boundingBox()
      await expect.poll(async () => await runCate(f.page, f.terminal, 'panel', 'list', '--json')).toContain(panelId)
      asking = runInCateTerminal(f.page, f.terminal, cate('ask', 'Which plan should I use?', '--card', card.id), 100000); void asking.catch(() => undefined)
      await expect.poll(async () => (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.length ? 'pending' : await f.page.evaluate(id => window.__cateE2E!.terminalText(id), f.terminal)).toBe('pending')
      await expect(slideout).toBeVisible()
      await expect(slideout).toHaveAttribute('data-placement', 'outside')
      expect(await board.boundingBox()).toEqual(before)
      expect(await cardPane.boundingBox()).toEqual(cardBefore)
      await slideout.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
      const box = (await node.boundingBox())!, question = (await slideout.boundingBox())!
      expect(question.x).toBeCloseTo(box.x + box.width + 6, 0)
    })

    await test.step('Needs You and the glow show on the board, not on the asking terminal; ✕ turns both off and the slideout stays', async () => {
      await expect(node.locator('[data-window-title] [data-panel-needs-input]')).toBeVisible()
      await expect.poll(() => glowOf(nodeId)).toContain('var(--status-needs-input)')
      await expect(f.page.locator(`[data-node-id="${f.terminal}"] [data-window-title] [data-panel-needs-input]`)).toHaveCount(0)
      expect(await glowOf(f.terminal)).not.toContain('var(--status-needs-input)')
      await node.locator('[data-window-title] [data-panel-needs-input]').hover()
      await node.locator('[data-window-title] [data-needs-you-dismiss]').click()
      await expect(node.locator('[data-window-title] [data-panel-needs-input]')).toHaveCount(0)
      await expect.poll(() => glowOf(nodeId)).not.toContain('var(--status-needs-input)')
      await expect(slideout).toBeVisible()
    })

    await test.step('with no room the slideout overlays the board without moving the camera; after a pan it slides outside only once the pan stops', async () => {
      const camera = await f.page.evaluate(() => window.__cateE2E!.viewport())
      await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 750, y: 100 }), nodeId)
      await expect(slideout).toHaveAttribute('data-placement', 'overlay')
      expect(await f.page.evaluate(() => window.__cateE2E!.viewport())).toEqual(camera)
      const placementDuringPan = await f.page.evaluate(async () => {
        const forms = []
        for (let x = 0; x >= -430; x -= 43) { window.__cateE2E!.setViewport({ x, y: 0 }); await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); forms.push(document.querySelector('[data-question-slideout]')?.getAttribute('data-placement')) }
        return forms
      })
      expect(placementDuringPan).toEqual(Array(11).fill('overlay'))
      await expect(slideout).toHaveAttribute('data-placement', 'outside')
    })

    await test.step('the typed answer reaches the terminal and the slideout leaves', async () => {
      await slideout.getByRole('textbox').fill('Use plan A')
      await slideout.getByRole('button', { name: 'Send', exact: true }).click()
      expect((await asking).output).toContain('Use plan A')
      await expect(slideout).toHaveCount(0)
    })
  })

test('T-I-081 a real Browser shows its snapshot under a neighbour\'s outside slideout and under its own overlay, and a docked page is cut to the uncovered part',
  { annotation: { type: 'covers', description: 'T-I-082, INV-07' } },
  async ({ boardFixture: f }) => {
  const terminalPanelId = await f.page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)!.panelId!, f.terminal)
  const { writeFileSync } = await import('node:fs')
  const path = await import('node:path')
  const file = path.join(f.workspace, 'slideout-native.html')
  writeFileSync(file, '<html><title>Slideout native geometry</title><body style="background:#abc"><h1>Native page</h1><button>Still usable</button></body></html>')
  const url = `file://${file}`
  const { panelId } = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'new-panel', url, '--json')) as { panelId: string }
  await runCate(f.page, f.terminal, 'browser', 'wait', '--load', 'load', '--panel', panelId)
  const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
  await f.page.evaluate(id => {
    const canvas = window.__cateE2E!
    canvas.setZoom(1)
    canvas.resetViewport()
    canvas.moveNode(id, { x: 900, y: 100 })
    canvas.resizeNode(id, { width: 640, height: 500 })
  }, nodeId)
  await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
  const native = () => f.app.evaluate(({ BrowserWindow }, target) => {
    for (const win of BrowserWindow.getAllWindows()) for (const child of win.contentView.children) {
      const view = child as import('electron').WebContentsView
      if (view.webContents?.getURL() === target) return { bounds: view.getBounds(), visible: view.getVisible() }
    }
    return null
  }, url)
  await expect.poll(native).toMatchObject({ visible: true })
  await f.page.evaluate(()=>{const state=window as unknown as {__reportedPanels:string[]};state.__reportedPanels=[];window.electronAPI.onWindowPanelsChanged(panels=>{state.__reportedPanels=panels.map(p=>p.panelId)})})
  const editor = await f.page.evaluate(() => {
    const h=window.__cateE2E!,node=h.createEditor({x:320,y:100});h.resizeNode(node,{width:500,height:500});return h.nodes().find(n=>n.id===node)!.panelId!
  })
  await f.page.evaluate(({editor,terminal})=>{const h=window.__cateE2E!;h.resetViewport();h.moveNode(h.nodeForPanel(editor)!,{x:320,y:100});h.moveNode(terminal,{x:320,y:700})},{editor,terminal:f.terminal})
  await f.page.waitForFunction(id=>(window as unknown as {__reportedPanels:string[]}).__reportedPanels.includes(id),editor)
  let earlyResult: unknown
  const neighborAsk=runInCateTerminal(f.page,f.terminal,cate('ask','Check the neighboring editor','--panel',editor),100000);void neighborAsk.then(result=>{earlyResult=result},error=>{earlyResult=String(error)})
  const neighborSheet=f.page.locator('[data-question-slideout]').filter({hasText:'Check the neighboring editor'})
  await expect.poll(async()=>earlyResult ?? (await neighborSheet.count()>0),{timeout:15000}).toBe(true)
  await expect(neighborSheet).toHaveAttribute('data-placement','outside')
  await expect.poll(async()=>(await native())?.visible).toBe(false)
  await expect(f.page.locator(`[data-panel-host="${panelId}"] [data-browser-native-view] img`)).toBeVisible()
  // INV-07: the editor's outside slideout lies over the Browser next to it, which keeps its box and shows its snapshot.
  await neighborSheet.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)))
  const neighborBox=(await neighborSheet.boundingBox())!,browserBox=(await f.page.locator(`[data-node-id="${nodeId}"]`).boundingBox())!
  expect(neighborBox.x+neighborBox.width).toBeGreaterThan(browserBox.x+100);expect(neighborBox.x).toBeLessThan(browserBox.x)
  expect(await neighborSheet.getAttribute('data-question-slideout')).not.toContain(panelId)
  expect(await f.page.evaluate(id=>window.__cateE2E!.nodes().find(n=>n.id===id)!.origin,nodeId)).toEqual({x:900,y:100})
  await neighborSheet.getByRole('textbox').fill('Checked');await neighborSheet.getByRole('button',{name:'Send',exact:true}).click();expect((await neighborAsk).output).toContain('Checked')
  await expect.poll(async()=>(await native())?.visible).toBe(true)
  const before = await f.page.locator(`[data-node-id="${nodeId}"]`).boundingBox()
  const asking = runInCateTerminal(f.page, f.terminal, cate('ask', 'Review this native page', '--panel', panelId), 100000); void asking.catch(() => undefined)
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'Review this native page' })
  await expect(slideout).toHaveAttribute('data-placement', 'overlay')
  await expect.poll(async () => (await native())?.visible).toBe(false)
  await expect(f.page.locator(`[data-panel-host="${panelId}"] [data-browser-native-view] img`)).toBeVisible()
  expect(await f.page.locator(`[data-node-id="${nodeId}"]`).boundingBox()).toEqual(before)
  await f.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), panelId)
  await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
  await expect(slideout).toHaveAttribute('data-placement', 'overlay')
  await expect.poll(async () => (await native())?.visible).toBe(true)
  await expect(async () => {
    const bounds = (await native())!.bounds
    const sheet = (await slideout.boundingBox())!
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(Math.ceil(sheet.x))
    expect(bounds.width).toBeGreaterThan(100)
  }).toPass()
  await slideout.getByRole('textbox').fill('Reviewed')
  await slideout.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(slideout).toHaveCount(0)
  await expect.poll(async () => (await native())?.visible).toBe(true)
  await f.page.evaluate(id => { window.__cateE2E!.showCanvas(); window.__cateE2E!.focusPanel(id) }, terminalPanelId)
  expect((await asking).output).toContain('Reviewed')
})

// The faux-Pi agent asks through ask_user with these arguments whenever the person's latest
// message asks it to choose a source and that ask has no answer yet (after a first prompt
// of its own when it starts with another one); otherwise it answers with every tool result
// it received, so its chat shows what it was told.
async function startAskingAgent(f: BoardFixture, route: string, args: Record<string, unknown>, firstPrompt = 'Ask me to choose a source') {
  const { installFauxResponder, startPiPanel } = await import('./fixtures/faux-pi')
  await installFauxResponder(f, `context => { const last = context.messages.map(m => m.role).lastIndexOf('user'); const asking = last >= 0 && JSON.stringify(context.messages[last].content).includes('Ask me to choose a source') && !context.messages.slice(last + 1).some(m => m.role === 'toolResult'); return asking ? fauxAssistantMessage([fauxToolCall('ask_user', ${JSON.stringify(args)}, {id:'slideout-${route}-' + last})]) : context.messages.some(m => m.role === 'toolResult') ? fauxAssistantMessage('RESULT: ' + JSON.stringify(context.messages.filter(m => m.role === 'toolResult').map(m => m.content))) : fauxAssistantMessage('Ready to review the board.') }`)
  return startPiPanel(f, { x: 200, y: 100 }, firstPrompt)
}
const sourceQuestion = (route: string) => ({ question: `Pick a source for ${route}`, options: [{ label: 'Archive' }, { label: 'Current' }] })
const openRequests = async (f: BoardFixture) => (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.filter(r => r.reason !== 'inform')

test('T-E-033 an answer sent from the slideout reaches the faux-Pi agent as "The user answered", and the slideout leaves', async ({ boardFixture: f }) => {
  const { surface } = await startAskingAgent(f, 'send', { questions: [sourceQuestion('send')] })
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'Pick a source for send' })
  await expect(slideout).toBeVisible()
  await slideout.getByRole('radio', { name: 'Archive', exact: true }).click()
  await slideout.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(slideout).toHaveCount(0)
  await expect(surface).toContainText('The user answered')
  expect(await openRequests(f)).toHaveLength(0)
})

test('T-E-034 a reply typed in the agent\'s chat settles a question shown on the board\'s detached window, and the agent receives the reply with what was already picked',
  { annotation: { type: 'covers', description: 'T-E-030' } },
  async ({ boardFixture: f }) => {
    await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
    const board = await f.create('Reply target')
    const card = await f.add(board.id, 'Review source')
    const concernedPanel = (await f.showPanel()).panelId
    await f.page.evaluate(id => { const h = window.__cateE2E!; h.resetViewport(); h.moveNode(h.nodeForPanel(id)!, { x: 780, y: 100 }); h.resizeNode(h.nodeForPanel(id)!, { width: 640, height: 500 }) }, concernedPanel)
    const { surface, panelId, actorId } = await startAskingAgent(f, 'reply', { panelId: concernedPanel, cardId: card.id, questions: [sourceQuestion('reply')] }, 'Prepare to review the board')
    const composer = (placeholder: string) => surface.getByPlaceholder(placeholder)

    await test.step('the agent, with its chat in view, asks about a card: the question shows on the board, not in the agent\'s chat', async () => {
      await expect(surface).toContainText('Ready to review the board.')
      await runCate(f.page, f.terminal, 'board', 'invite', board.id, actorId)
      await composer('Message the agent…').fill('Ask me to choose a source')
      await composer('Message the agent…').press('Enter')
      await expect(f.page.locator('[data-question-slideout]')).toHaveAttribute('data-question-slideout', new RegExp(concernedPanel))
      await expect(surface.locator('[data-panel-needs-input]')).toHaveCount(0)
    })

    const questionPage = await test.step('the board moves to its own window and its question goes with it', async () => {
      const existing = new Set(f.app.windows())
      await f.page.evaluate(id => window.__cateE2E!.detachPanel(id), concernedPanel)
      await expect.poll(() => f.app.windows().some(p => !existing.has(p) && p.url().includes('type=dock'))).toBe(true)
      const dock = f.app.windows().find(p => !existing.has(p) && p.url().includes('type=dock'))!
      await dock.waitForFunction(() => window.__cateE2E?.ready)
      await f.page.evaluate(id => { const h = window.__cateE2E!; h.resetViewport(); h.moveNode(h.nodeForPanel(id)!, { x: 320, y: 100 }) }, panelId)
      return dock
    })

    const slideout = questionPage.locator('[data-question-slideout]').filter({ hasText: 'Pick a source for reply' })

    await test.step('a choice is picked, and the agent\'s chat points at the board instead of showing the question', async () => {
      await expect(slideout).toBeVisible()
      await slideout.getByRole('radio', { name: 'Archive', exact: true }).click()
      await expect(slideout).toHaveAttribute('data-question-slideout', new RegExp(concernedPanel))
      await expect(surface.locator('[data-panel-needs-input]')).toHaveCount(0)
      await expect(surface).toContainText('Questions on Reply target')
    })

    await test.step('a reply typed in the chat settles the question, and the agent receives the reply and the picked answer', async () => {
      await f.page.bringToFront()
      await composer('Or reply here instead of answering the questions…').fill('Use the newer source')
      await composer('Or reply here instead of answering the questions…').press('Enter')
      await expect(slideout).toHaveCount(0)
      await expect(surface).toContainText('The user replied in the chat instead')
      await expect(surface).toContainText('Use the newer source')
      await expect(surface).toContainText('Already picked')
      expect(await openRequests(f)).toHaveLength(0)
    })
  })

test('T-E-035 Skip for now tells the faux-Pi agent to carry on with its best judgement, the slideout leaves, and its next question gets a slideout again', async ({ boardFixture: f }) => {
  const { surface } = await startAskingAgent(f, 'skip', { questions: [sourceQuestion('skip')] })
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'Pick a source for skip' })

  await test.step('the person skips the question from the ⋯ menu: the agent is told to use its best judgement and the slideout leaves', async () => {
    await expect(slideout).toBeVisible()
    await slideout.getByRole('button', { name: 'More', exact: true }).click()
    await slideout.getByRole('menuitem', { name: 'Skip for now', exact: true }).click()
    await expect(slideout).toHaveCount(0)
    await expect(surface).toContainText('best judgement')
    expect(await openRequests(f)).toHaveLength(0)
  })

  await test.step('the person asks again in the chat: the agent may ask again, and its question gets a slideout', async () => {
    const composer = surface.getByPlaceholder('Message the agent…')
    await composer.fill('Ask me to choose a source again')
    await composer.press('Enter')
    await expect(slideout).toBeVisible()
    await slideout.getByRole('radio', { name: 'Archive', exact: true }).click()
    await slideout.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(slideout).toHaveCount(0)
    await expect(surface).toContainText('The user answered')
  })
})

test('T-E-041 Decline to answer tells the faux-Pi agent not to ask again, and the slideout leaves', async ({ boardFixture: f }) => {
  const { surface } = await startAskingAgent(f, 'decline', { questions: [sourceQuestion('decline')] })
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'Pick a source for decline' })
  await expect(slideout).toBeVisible()
  await slideout.getByRole('button', { name: 'More', exact: true }).click()
  await slideout.getByRole('menuitem', { name: 'Decline to answer', exact: true }).click()
  await expect(slideout).toHaveCount(0)
  await expect(surface).toContainText('Do not ask this again')
  expect(await openRequests(f)).toHaveLength(0)
})

test('T-E-036 an ask_user with a short time limit counts down, then stops waiting with the picked answer kept and Copy offered', async ({ boardFixture: f }) => {
  const { surface } = await startAskingAgent(f, 'timeout', { questions: [sourceQuestion('timeout')], timeoutSeconds: 8, onTimeout: 'proceed' })
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'Pick a source for timeout' })
  await expect(slideout).toBeVisible()
  await slideout.getByRole('radio', { name: 'Archive', exact: true }).click()
  // The countdown line ticks each second while the agent waits.
  const limit = slideout.locator('[data-time-limit]')
  await expect(limit).toContainText('carries on without answers in')
  const shown = await limit.textContent()
  await expect(limit).not.toHaveText(shown!)
  await expect(slideout).toContainText('stopped waiting', { timeout: 15000 })
  await expect(slideout).toContainText('Archive')
  await expect(slideout.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
  await slideout.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(slideout).toHaveCount(0)
  await expect(surface).toContainText('No answer within')
  expect(await openRequests(f)).toHaveLength(0)
})

// The eight apps a question can be about (Panel Consistency Requirements: Kanban, Browser,
// Map, Editor, Document, Pi, Terminal and a sub-agent's window), and what each test checks.
// askAbout gives six of them content scrolled to its middle: a board with more cards than
// the window shows, the agent and sub-agent chats with a long transcript, an Editor file
// longer than the window, the Document's PDF page and the Terminal's scrollback. The
// Browser and the Map are checked for their box only: the Browser's page is a native view,
// outside the window's DOM, and the map pans by transform, so it has no scroll position.
const slideoutApps = [
  { kind: 'Kanban', checked: 'box size and scroll position', scrolls: true },
  { kind: 'Browser', checked: 'box size', scrolls: false },
  { kind: 'Map', checked: 'box size', scrolls: false },
  { kind: 'Editor', checked: 'box size and scroll position', scrolls: true },
  { kind: 'Document', checked: 'box size and scroll position', scrolls: true },
  { kind: 'Pi', checked: 'box size and scroll position', scrolls: true },
  { kind: 'Terminal', checked: 'box size and scroll position', scrolls: true },
  { kind: 'sub-agent', checked: 'box size and scroll position', scrolls: true },
] as const
type SlideoutApp = typeof slideoutApps[number]['kind']

/** The scroll position of each of the window's scrollers that askAbout marked, and of its
 *  Monaco editor, so a jump in any of them, or a scroller that is rebuilt and loses its
 *  place, shows. Monaco does not scroll by overflow: it moves its lines by minus its
 *  scrollTop and scrollLeft (`.lines-content`'s top and left), which is read here. */
const scrollPositions = (panel: Locator) => panel.evaluate(host => [
  ...Array.from(host.querySelectorAll<HTMLElement>('[data-e2e-scroller]'), el => ({ top: el.scrollTop, left: el.scrollLeft })),
  ...Array.from(host.querySelectorAll<HTMLElement>('.monaco-editor .lines-content'), el => ({ top: -(parseFloat(el.style.top) || 0) + 0, left: -(parseFloat(el.style.left) || 0) + 0 })),
])

/** Opens the app's window alone at 320,100 (640×500) with its scrollers (and an Editor's
 *  Monaco view) scrolled to their middle, then has an agent ask "Review <app>" about it with the choices Approve and Revise,
 *  and returns once the slideout shows outside the window. A terminal agent asks with
 *  `cooperate ask` from the board fixture's terminal; the sub-agent is a faux-Pi worker that asks
 *  through ask_user as it starts, so its window is placed while its question is already out.
 *  `before` is the window's box and scroll positions before the question (for the sub-agent:
 *  as placed). `delivered` reads where the answer arrives: the CLI's output, or the worker's chat. */
async function askAbout(f: BoardFixture, kind: SlideoutApp) {
  const place = async (panelId: string) => {
    await f.page.evaluate(({ id, terminal }) => {
      const h = window.__cateE2E!
      h.setZoom(1)
      h.resetViewport()
      for (const node of h.nodes()) h.moveNode(node.id, { x: node.panelId === id ? 320 : 3000, y: 100 })
      const node = h.nodeForPanel(id)!; h.resizeNode(node, { width: 640, height: 500 }); h.focusPanel(id)
      // Keep the command terminal mounted for the CLI completion reader (unless it is the target).
      if (h.nodes().find(n => n.id === terminal)!.panelId !== id) h.moveNode(terminal, { x: 320, y: 700 })
    }, { id: panelId, terminal: f.terminal })
    await settleCamera(f.page)
  }
  // Marks each element of the window's content that the person can scroll (overflow auto or
  // scroll, with more content than room) and scrolls it to its middle, so a reset shows.
  const scrollToMiddle = (panel: Locator) => panel.evaluate(async host => {
    for (const el of host.querySelectorAll<HTMLElement>('*')) {
      const style = getComputedStyle(el)
      const scrolls = /auto|scroll/.test(`${style.overflowY} ${style.overflowX}`) && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
      if (!scrolls || el.closest('[data-question-slideout]')) continue
      el.dataset.e2eScroller = ''
      el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2); el.scrollLeft = Math.floor((el.scrollWidth - el.clientWidth) / 2)
    }
    for (let frame = 0; frame < 2; frame++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
  const prompt = `Review ${kind}`
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: prompt })
  const measure = async (panel: Locator) => ({ box: (await panel.boundingBox())!, scroll: await scrollPositions(panel) })

  if (kind === 'sub-agent') {
    const { installFauxResponder, writeRole } = await import('./fixtures/faux-pi')
    // The worker writes a long note before it asks, so its chat has a transcript to scroll.
    const note = Array.from({ length: 30 }, (_, i) => `Source note ${i + 1}. ` + 'The worker reads each source before asking for a review. '.repeat(3)).join('\n\n')
    await installFauxResponder(f, `context => context.messages.some(m => m.role === 'toolResult') ? fauxAssistantMessage('RESULT: ' + JSON.stringify(context.messages.filter(m => m.role === 'toolResult').map(m => m.content))) : fauxAssistantMessage([fauxText(${JSON.stringify(note)}), fauxToolCall('ask_user',{questions:[{question:${JSON.stringify(prompt)},options:[{label:'Approve'},{label:'Revise'}]}]},{id:'review'})])`, 5000)
    await writeRole(f, 'slideout-worker', 'read, ask_user')
    await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), f.actor.id)
    const worker = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'spawn', '--role', 'slideout-worker', '--host', 'pi', '--goal', 'Review sources', '--task', 'Ask for a review', '--name', 'Slideout worker')) as { panelId: string }
    await place(worker.panelId)
    const panel = f.page.locator(`[data-panel-host="${worker.panelId}"]`)
    await expect(slideout).toHaveAttribute('data-placement', 'outside')
    await expect(panel.locator('[data-pi-transcript]')).toContainText('Source note 30.')
    // A chat follows new messages until the person scrolls it with the wheel or keys; a scroll
    // set by code alone is layout, so the answer's reply would move it. Scroll as a person does
    // first, so the chat holds the reading place and only the slideout could move it.
    await panel.locator('[data-pi-transcript]').hover()
    await f.page.mouse.wheel(0, -600)
    await scrollToMiddle(panel)
    await expect(panel.getByRole('button', { name: 'Scroll to bottom' })).toBeVisible()
    return { panelId: worker.panelId, panel, slideout, before: await measure(panel), delivered: () => panel.innerText() }
  }

  const panelId = await openApp(f, kind)
  await place(panelId)
  const panel = f.page.locator(`[data-panel-host="${panelId}"]`)
  // A PDF page takes its size once it has rendered; scrolling before that is lost.
  // The page's canvas, not the page thumbnails' canvases beside it.
  if (kind === 'Document') await expect(panel.locator('[data-pdf-viewer] canvas')).toHaveAttribute('style', /width: \d+(\.\d+)?px/)
  // A PDF opens fitted to its window, so there is nothing to scroll. Zooming in (which leaves
  // fit) makes the page larger than the window, as for a person reading it up close.
  if (kind === 'Document') {
    const scroller = panel.locator('[data-pdf-viewer] canvas').locator('xpath=..')
    await panel.locator('[data-pdf-controls-trigger]').hover()
    for (let i = 0; i < 2; i++) await panel.getByRole('button', { name: 'Zoom in' }).click()
    await expect.poll(() => scroller.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  }
  // The whole board and the whole transcript are on screen before they are scrolled.
  if (kind === 'Kanban') await expect(panel).toContainText('Keep this card open 24')
  if (kind === 'Pi') await expect(panel.locator('[data-pi-transcript]')).toContainText('Paragraph 24.')
  // The Editor scrolls through Monaco: its line 100 of 200 is revealed in the middle.
  if (kind === 'Editor') {
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorSelect(id, { line: 100, column: 1 }), panelId)).toBe(true)
    await expect.poll(async () => (await scrollPositions(panel)).some(position => position.top > 0)).toBe(true)
  }
  if (kind === 'Terminal') {
    // Wait for xterm's real scrollback layout before tagging its scroller.
    const viewport = panel.locator('.xterm-viewport')
    await expect.poll(() => viewport.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await viewport.evaluate(el => { (el as HTMLElement).dataset.e2eScroller = '' })
    const ended = viewport.evaluate(el => new Promise<void>(resolve => el.addEventListener('scrollend', () => resolve(), { once: true })))
    // xterm's screen canvas receives the wheel; its viewport sits underneath.
    await panel.locator('.xterm').hover()
    await f.page.mouse.wheel(0, -300)
    await ended
  } else await scrollToMiddle(panel)
  const before = await measure(panel)
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.terminalText(id), f.terminal)).not.toBeNull()
  await expect.poll(async () => runCate(f.page, f.terminal, 'panel', 'list', '--json')).toContain(panelId)
  const asking = runInCateTerminal(f.page, f.terminal, cate('ask', prompt, '--panel', panelId, '--choice', 'Approve', '--choice', 'Revise'), 100000); void asking.catch(() => undefined)
  await expect(slideout).toHaveAttribute('data-placement', 'outside')
  return { panelId, panel, slideout, before, delivered: async () => (await asking).output }
}

/** Opens one of the seven windows a terminal agent asks about, and returns its panel id. */
async function openApp(f: BoardFixture, kind: Exclude<SlideoutApp, 'sub-agent'>): Promise<string> {
  const { writeFileSync, readFileSync } = await import('node:fs')
  const path = await import('node:path')
  switch (kind) {
    case 'Kanban': {
      // More cards than the 500px window shows, so the board scrolls.
      const board = await f.create('Visual board')
      await f.page.evaluate(async board => {
        const workspaceId = window.__cateE2E!.selectedWorkspaceId()
        for (let i = 1; i <= 24; i++) await window.electronAPI.boardOp({ workspaceId, operation: 'add', args: { board, title: `Keep this card open ${i}` } })
      }, board.id)
      return (await f.showPanel()).panelId
    }
    case 'Pi': {
      // A chat with a long transcript, so the agent window scrolls.
      const messages: CodingMessage[] = Array.from({ length: 25 }, (_, i) => ({ type: 'assistant', id: `text-${i}`, text: `Paragraph ${i}. ` + 'Long content for the scroll check. '.repeat(10), streaming: false }))
      return (await f.page.evaluate(messages => window.__cateE2E!.seedCateAgentChat({ x: 320, y: 100 }, messages), messages)).panelId
    }
    case 'Editor': {
      // A file twice as long as the window, so Monaco scrolls.
      const source = path.join(f.workspace, 'slideout-source.ts'); writeFileSync(source, Array.from({ length: 200 }, (_, i) => `// line ${i + 1}`).join('\n'))
      return f.page.evaluate(source => window.__cateE2E!.openFile(source, { x: 320, y: 100 }), source)
    }
    case 'Browser': {
      const html = path.join(f.workspace, 'slideout.html'); writeFileSync(html, '<html><body>Slideout page</body></html>')
      return JSON.parse(await runCate(f.page, f.terminal, 'browser', 'new-panel', `file://${html}`, '--json')).panelId as string
    }
    case 'Terminal': {
      // Keep the target separate from the asking terminal: CLI replies must not
      // become new output in the scroll position this case is measuring.
      const nodeId = await readyTerminal(f.page, seedTerminal, { x: 320, y: 100 })
      await f.page.evaluate(id => window.__cateE2E!.writeTerminal(id,
        'i=1; while [ "$i" -le 80 ]; do printf "Source note %s\\n" "$i"; i=$((i+1)); done\r'), nodeId)
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.terminalText(id), nodeId)).toContain('Source note 80')
      return f.page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)!.panelId!, nodeId)
    }
    default: {
      const pdf = path.join(f.workspace, 'slideout.pdf')
      writeFileSync(pdf, readFileSync(path.resolve('src/runtime/extract/fixtures/workspace-two-pages.pdf')))
      return f.page.evaluate(({ kind, pdf }) => {
        const h = window.__cateE2E!, at = { x: 320, y: 100 }
        const id = kind === 'Map' ? h.createRelationResource('map', at) : h.openFile(pdf, at)
        return h.nodes().find(n => n.id === id || n.panelId === id)?.panelId ?? id
      }, { kind, pdf })
    }
  }
}

for (const { kind, checked, scrolls } of slideoutApps) {
  test(`T-I-076 a question on the ${kind} window leaves its ${checked} unchanged, outside and as an overlay, with the chrome captured in five themes`, async ({ boardFixture: f }, info) => {
    test.setTimeout(120000)
    const { captureSlideout } = await import('./fixtures/slideout-evidence')
    const { panelId, panel, slideout, before, delivered } = await askAbout(f, kind)
    // Precondition: the window has content scrolled away from its start (none for the Browser and the Map).
    expect(before.scroll.some(position => position.top > 0 || position.left > 0), `the ${kind} window has a scroll position to keep`).toBe(scrolls)

    await test.step('outside the window, the slideout leaves its box and scroll position as they were', async () => {
      expect(await panel.boundingBox()).toEqual(before.box)
      expect(await scrollPositions(panel)).toEqual(before.scroll)
      await captureSlideout(f.page, slideout, `${kind}-outside`, info)
    })

    const overlaid = await test.step('with no room beside it, the slideout overlays the window and its size and scroll position stay', async () => {
      const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
      await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 750, y: 100 }), nodeId)
      await expect(slideout).toHaveAttribute('data-placement', 'overlay')
      const box = (await panel.boundingBox())!
      expect({ width: box.width, height: box.height }).toEqual({ width: before.box.width, height: before.box.height })
      expect(await scrollPositions(panel)).toEqual(before.scroll)
      await captureSlideout(f.page, slideout, `${kind}-overlay`, info)
      return box
    })

    await test.step('Approve is sent: the slideout leaves, the window keeps its box and scroll position, and the answer arrives', async () => {
      await slideout.getByRole('radio', { name: 'Approve', exact: true }).click()
      await slideout.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(slideout).toHaveCount(0)
      expect(await panel.boundingBox()).toEqual(overlaid)
      expect(await scrollPositions(panel)).toEqual(before.scroll)
      await expect.poll(delivered).toContain('Approve')
    })
  })
}

// Visual state driver: injects renderer snapshots only. Protocol correctness is
// covered above through the real CLI/Pi paths; these records exercise every C-26–32 state.
test('AUX-15d.01 grouped questions and every request kind render in the slideout with their redline sizes and colors in five themes', async ({ boardFixture: f }, info) => {
  test.setTimeout(180000)
  const { captureSlideout } = await import('./fixtures/slideout-evidence')
  const { panelId, chatId } = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 320, y: 100 }, []))
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
  await f.page.evaluate(id => { const h = window.__cateE2E!; h.resetViewport(); h.resizeNode(id, { width: 640, height: 750 }) }, nodeId)
  // The board fixture's terminal occupies the requested spot. Frame the chat at its actual location.
  await bringNodeIntoView(f.page, nodeId, { x: 320, y: 100 })
  type I = import('../src/shared/types').Interrupt
  const base: I = { id: 'visual', actor: { id: 'visual-agent', displayName: 'Joe', kind: 'agent', color: '#ff6368' }, workspaceId, surfaceId: panelId,
    source: 'ask_user', reason: 'disambiguate-input', createdAt: Date.now(), state: 'pending', blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true, decline: true, cancel: true },
    narrative: 'Please help me choose the next step.', payload: { questions: [{ text: 'Choose the source', choices: ['Archive', 'Current'] }, { text: 'Which checks?', choices: ['Links', 'Dates'], multi: true }, { text: 'Anything else?' }] } }
  const inject = (pending: I[], resolved: I[] = []) => f.app.evaluate(({ BrowserWindow }, state) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('interrupt:state', state)
  }, { pending, resolved, resolvedIds: resolved.map(r => r.id) })
  const sheet = f.page.locator('[data-question-slideout]')
  await inject([base])
  await expect(sheet).toBeVisible()
  await captureSlideout(f.page, sheet, 'Questions-resting', info)
  await sheet.getByRole('radio', { name: 'Archive', exact: true }).click()
  await captureSlideout(f.page, sheet, 'Questions-collapsed', info)
  await captureSlideout(f.page, sheet, 'Questions-collapsed-hover', info, {
    prepare: () => sheet.locator('[data-question]').first().hover(),
    check: ({ agent }) => expect(sheet.getByRole('button', { name: 'Change', exact: true })).toHaveCSS('color', agent),
  })
  await sheet.getByRole('button', { name: 'Change', exact: true }).click()
  await sheet.getByRole('button', { name: '＋ Add a note', exact: true }).first().click()
  await sheet.getByRole('textbox', { name: 'Answer: Choose the source', exact: true }).fill('Keep the earlier context')
  const sourceAnswer = sheet.getByRole('textbox', { name: 'Answer: Choose the source', exact: true })
  await captureSlideout(f.page, sheet, 'Questions-open-answered', info, {
    prepare: () => sourceAnswer.focus(),
    check: ({ agent }) => expect(sourceAnswer).toHaveCSS('border-color', agent),
  })
  await sheet.getByRole('checkbox', { name: 'Dates', exact: true }).click()
  await expect(sheet.getByRole('checkbox',{name:'Dates',exact:true})).toHaveAttribute('aria-checked','true')
  await captureSlideout(f.page, sheet, 'Questions-multiple', info)
  await sheet.getByRole('button', { name: 'More', exact: true }).click()
  await sheet.getByRole('menuitem', { name: 'Skip for now', exact: true }).click()
  const keep = sheet.getByRole('button', { name: 'Keep', exact: true })
  await captureSlideout(f.page, sheet, 'Discard-confirm', info, {
    check: async () => { await expect(keep).toHaveCSS('border-width', '1px'); await expect(keep).toHaveCSS('border-radius', '5px') },
  })
  await keep.click()
  await sheet.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(sheet.getByRole('alert')).toBeVisible()
  await captureSlideout(f.page, sheet, 'Send-error', info)
  const ann: I = { ...base, id: 'visual-ann', actor: { ...base.actor, id: 'ann', displayName: 'Ann' }, createdAt: base.createdAt + 1, narrative: undefined, payload: { questions: [{ text: 'Approve the follow-up?', choices: ['Yes', 'No'] }] } }
  await inject([base, ann]); await captureSlideout(f.page, sheet, 'Multiple-askers', info)
  const sal:I={...ann,id:'visual-sal',actor:{...ann.actor,id:'sal',displayName:'Sal'},createdAt:ann.createdAt+1}
  await inject([base,ann,sal]);await captureSlideout(f.page,sheet,'Three-askers',info)
  // A stopped group's Copy buttons keep their small padding.
  const stoppedCopy = async () => { for (const copy of await sheet.getByRole('button', { name: 'Copy', exact: true }).all()) await expect(copy).toHaveCSS('padding', '2px 8px') }
  await inject([base,ann],[{...sal,state:'cancelled',resolution:'cancel'}])
  await inject([ann], [{ ...base, state: 'expired', resolution: 'timeout', timeoutMs: 300000 }]); await captureSlideout(f.page, sheet, 'Stopped-group', info, { check: stoppedCopy })
  await inject([], [{ ...ann, state: 'cancelled', resolution: 'cancel' }]); await captureSlideout(f.page, sheet, 'Stopped-alone', info, { check: stoppedCopy })
  await sheet.getByRole('button', { name: 'Close', exact: true }).click()
  const models = Array.from({length:7}, (_,i) => ({provider:'faux',id:`model-${i}`,label:`Model ${i}`,contextWindow:128000,reasoning:false}))
  const variants: [string, Partial<I>][] = [
    ['Time-limit', {createdAt:Date.now(),timeoutMs:252000}],
    ['About-closed', {surfaceId:'closed-browser',askerPanelId:panelId,concernedWindow:{type:'browser',title:'Archive browser',url:'https://archive.example'}}],
    ['No-note', {narrative:undefined}],
    ['Login', { reason:'acquire', payload:{site:'archive.example',panelId} }],
    ['Join-board', { reason:'join-request', payload:{boardId:'visual-board',boardName:'Research'} }],
    ['Join-map', { reason:'join-request', payload:{mapId:'visual-map',mapName:'Sources'} }],
    ['Join-applied', { reason:'join-request', payload:{boardId:'visual-board',boardName:'Research'}, joinApproval:{answeredBy:'human',applied:true} }],
    ['Panel-return', { reason:'claim-return-request', payload:{panelId}, affordances:{accept:true,decline:true} }],
    ['Terminal-control', { reason:'claim-return-request', payload:{panelId,initialClaim:true}, affordances:{accept:true,decline:true} }],
    ['Authorize-small', { reason:'authorize', payload:{questions:[{text:'Which model?',choices:models.slice(0,3).map(m=>`${m.provider}/${m.id}`),modelPicker:models.slice(0,3),suggestedModel:'faux/model-0'}]} }],
  ]
  for (const [label, patch] of variants) {
    const record = {...base,...patch,id:label}
    await inject([record]); await captureSlideout(f.page,sheet,label,info)
    await inject([], [{...record,state:'cancelled',resolution:'cancel'}]); await expect(sheet).toHaveCount(0)
  }
  // A sub-agent authorization with more than five models also opens its model list.
  const authorize: I = { ...base, id: 'Authorize-model', reason:'authorize', payload:{questions:[{text:'Joe wants to spawn 2 workers in this workspace.\n1. Researcher · faux/model-0 — reads pricing pages\n2. Reviewer · faux/model-1 — checks dates',choices:['Allow','Do not allow']},{text:'Which model?',choices:models.map(m=>`${m.provider}/${m.id}`),modelPicker:models,suggestedModel:'faux/model-0'}]} }
  await inject([authorize]); await captureSlideout(f.page, sheet, 'Authorize-model', info, {
    check: async () => {
      const picker = sheet.locator('[data-worker-model-picker]')
      await expect(picker).toHaveCSS('height', '30px'); await expect(picker).toHaveCSS('font-size', '12.5px'); await expect(picker).toHaveCSS('padding-left', '10px'); await expect(picker).toContainText('Suggested')
      const details = sheet.locator('[data-worker-details]')
      await expect(details).toHaveCSS('font-size', '12px'); await expect(details).toHaveCSS('line-height', '18.6px'); await expect(details).toHaveCSS('margin-left', '31px')
    },
  })
  await sheet.getByRole('button',{name:/Model 0/}).click(); await expect(f.page.getByText('First available',{exact:true})).toBeVisible(); await captureSlideout(f.page, sheet, 'Model-list', info, { menu: false })
  await inject([], [{...authorize,state:'cancelled',resolution:'cancel'}]); await expect(sheet).toHaveCount(0)
  // Extension dialogs: the agent's request event, then the record main would publish for it.
  const showExtension = async (method: 'select' | 'confirm' | 'input', questions: { text: string; choices?: string[] }[]) => {
    const id = `Extension-${method}`
    await f.app.evaluate(({BrowserWindow}, {agentKey,id,method}) => {
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('coding:event',{panelId:agentKey,event:{type:'extension_ui_request',id,method,title:'Extension approval',message:'Review the extension request.',placeholder:'Describe the change',options:['One','Two']}})
    },{agentKey:`cate-direct:${chatId}`,id,method})
    const record: I = {...base,id,source:'extension-dialog',dialogId:id,narrative:undefined,payload:{questions}}
    await inject([record]); await captureSlideout(f.page,sheet,id,info)
    await expect(sheet).toContainText('Extension approval')
    return record
  }
  const cancel = async (record: I) => { await inject([],[{...record,state:'cancelled',resolution:'cancel'}]); await expect(sheet).toHaveCount(0) }
  await cancel(await showExtension('select', [{ text: 'Choose one', choices: ['One','Two'] }]))
  const confirm = await showExtension('confirm', [])
  await expect(sheet.getByRole('textbox')).toHaveCount(0)
  await cancel(confirm)
  await cancel(await showExtension('input', [{ text: 'Your response' }]))
})

test('T-I-080 a sidebar chat\'s question overlays it above its chat box, and a reply in that chat settles it', async ({ boardFixture: f }, info) => {
  test.setTimeout(180000)
  const { installFauxResponder } = await import('./fixtures/faux-pi')
  const { captureSlideout } = await import('./fixtures/slideout-evidence')
  await installFauxResponder(f, `context => context.messages.some(m => m.role === 'toolResult') ? fauxAssistantMessage('RESULT: ' + JSON.stringify(context.messages.filter(m => m.role === 'toolResult').map(m => m.content))) : fauxAssistantMessage([fauxToolCall('ask_user',{questions:[{question:'Choose a source',options:[{label:'Archive'},{label:'Current'}]}]},{id:'source'})])`)
  const sheet=f.page.locator('[data-question-slideout]').filter({hasText:'Choose a source'})
  const { readyVoice }=await import('./fixtures/voice-mode');await readyVoice(f)
  await f.page.evaluate(()=>window.__cateE2E!.showRightSidebarView('cateAgent'))
  const sidebar=f.page.locator('[data-cate-agent-host="sidebar"]')
  await sidebar.locator('textarea').first().fill('Ask for a source');await sidebar.locator('textarea').first().press('Enter')
  await expect(sheet).toHaveAttribute('data-placement','overlay')
  const chatbox=sidebar.locator('[data-voice-composer]')
  await expect(async()=>{const s=(await sheet.boundingBox())!,c=(await chatbox.boundingBox())!,header=(await sidebar.locator('[data-voice-row-one]').boundingBox())!;expect(s.y).toBeCloseTo(header.y+header.height,0);expect(s.y+s.height).toBeLessThanOrEqual(c.y+1)}).toPass({timeout:10000})
  await captureSlideout(f.page,sheet,'Sidebar-overlay',info)
  await chatbox.getByPlaceholder('Or reply here instead of answering the questions…').fill('Use the current source')
  await chatbox.getByPlaceholder('Or reply here instead of answering the questions…').press('Enter')
  await expect(sheet).toHaveCount(0);await expect(sidebar).toContainText('The user replied in the chat instead')
})

test('T-E-032 two agents ask about one board in numbered groups and Send settles both', async ({boardFixture:f})=>{
  const guest=await f.terminalActor('Ann')
  await f.create('Shared questions',['--visibility','workspace']);const {panelId,nodeId}=await f.showPanel()
  await f.page.evaluate(({nodeId,a,b})=>{const h=window.__cateE2E!;h.resetViewport();h.moveNode(nodeId,{x:320,y:100});h.resizeNode(nodeId,{width:640,height:500});h.moveNode(a,{x:320,y:700});h.moveNode(b,{x:900,y:700})},{nodeId,a:f.terminal,b:guest.terminal})
  for(const terminal of [f.terminal,guest.terminal]) await expect.poll(async()=>runCate(f.page,terminal,'panel','list','--json')).toContain(panelId)
  const first=runInCateTerminal(f.page,f.terminal,cate('ask','First board question','--panel',panelId),60000);void first.catch(()=>undefined)
  const second=runInCateTerminal(f.page,guest.terminal,cate('ask','Second board question','--panel',panelId),60000);void second.catch(()=>undefined)
  const sheet=f.page.locator('[data-question-slideout]')
  await expect(sheet).toHaveCount(1);await expect(sheet.locator('[data-question-group]')).toHaveCount(2)
  await expect(sheet.locator('[data-question-number]')).toHaveText(['1','2'])
  await sheet.getByRole('textbox',{name:'Answer: First board question',exact:true}).fill('First answer')
  await sheet.getByRole('textbox',{name:'Answer: Second board question',exact:true}).fill('Second answer')
  await sheet.getByRole('button',{name:'Send',exact:true}).click()
  expect((await first).output).toContain('First answer');expect((await second).output).toContain('Second answer');await expect(sheet).toHaveCount(0)
})

const designThemes = ['dark-cold', 'dark-warm', 'clay-light', 'light-subtle', 'one-light'] as const

for (const theme of designThemes) {
  test(`AUX-15d.02 slideout entry and departure animate for 200ms in ${theme}`,async({boardFixture:f},info)=>{
    const {writeFileSync}=await import('node:fs')
    await f.page.evaluate(t=>window.__cateE2E!.setTheme(t),theme)
    const {panelId,workspaceId}=await f.page.evaluate(()=>{const h=window.__cateE2E!,node=h.createEditor({x:320,y:100});h.resetViewport();h.moveNode(node,{x:320,y:100});h.resizeNode(node,{width:640,height:500});return {panelId:h.nodes().find(n=>n.id===node)!.panelId!,workspaceId:h.selectedWorkspaceId()}})
    // Record each slideout's animation as it starts, and its position on every frame while it runs.
    await f.page.evaluate(()=>{
      const seen=new WeakSet<Element>(),samples:unknown[]=[]
      Object.assign(window,{__slideoutMotion:samples})
      new MutationObserver(()=>{
        for(const el of document.querySelectorAll<HTMLElement>('[data-question-slideout],[data-slideout-leaving]')) {
          const animation=el.getAnimations()[0]
          if(seen.has(el)||!animation)continue
          seen.add(el)
          const frames:{time:number|null;x:number;transform:string}[]=[]
          samples.push({leaving:el.hasAttribute('data-slideout-leaving'),duration:animation.effect?.getTiming().duration,frames})
          const sample=()=>{frames.push({time:typeof animation.currentTime==='number'?animation.currentTime:null,x:el.getBoundingClientRect().x,transform:getComputedStyle(el).transform});if(animation.playState==='running')requestAnimationFrame(sample)}
          requestAnimationFrame(sample)
        }
      }).observe(document.body,{childList:true,subtree:true})
    })
    const record:import('../src/shared/types').Interrupt={id:theme,actor:{id:'motion',displayName:'Joe',kind:'agent',color:'#ff6368'},workspaceId,surfaceId:panelId,source:'ask_user',reason:'disambiguate-input',state:'pending',blocking:true,reversibility:'reversible',tier:'active',createdAt:Date.now(),affordances:{accept:true},payload:{questions:[{text:'Review the motion'}]}}
    await injectState(f,[record]);const sheet=f.page.locator('[data-question-slideout]');await expect(sheet).toBeVisible()
    await f.page.screenshot({path:info.outputPath(`motion-entry-${theme}.png`)})
    await settle(sheet)
    await injectState(f,[],[{...record,state:'answered',resolution:'accept'}])
    await f.page.screenshot({path:info.outputPath(`motion-exit-${theme}.png`)})
    await expect(f.page.locator('[data-slideout-leaving]')).toHaveCount(0)
    const samples=await f.page.evaluate(()=> (window as unknown as {__slideoutMotion:{leaving:boolean;duration:number;frames:{x:number;transform:string}[]}[]}).__slideoutMotion.splice(0))
    writeFileSync(info.outputPath(`motion-${theme}.json`),JSON.stringify(samples,null,2))
    // One entry and one departure, each 200ms, each moving the slideout more than 100px while painted.
    expect(samples.map(s=>({leaving:s.leaving,duration:s.duration}))).toEqual([{leaving:false,duration:200},{leaving:true,duration:200}])
    const travel=samples.map(sample=>{const painted=sample.frames.filter(frame=>frame.transform);return {paintedFrames:painted.length>2,moved:Math.abs(painted.at(-1)!.x-painted[0].x)>100}})
    expect(travel).toEqual([{paintedFrames:true,moved:true},{paintedFrames:true,moved:true}])
  })
}

for (const theme of designThemes) {
  test(`AUX-15d.03 the resize edge shows its accent line on hover and drag, and the ⋯ tooltip, menu hover and asker tooltip show, in ${theme}`,async({boardFixture:f},info)=>{
    const {mkdirSync,writeFileSync}=await import('node:fs'),path=await import('node:path')
    await f.page.evaluate(()=>{const state=window as unknown as {__reportedPanels:string[]};state.__reportedPanels=[];window.electronAPI.onWindowPanelsChanged(panels=>{state.__reportedPanels=panels.map(p=>p.panelId)})})
    const board=await f.create('Affordance board'),card=await f.add(board.id,'Review details')
    const {nodeId,panelId}=await f.showPanel()
    await f.page.evaluate(id=>{const h=window.__cateE2E!;h.resetViewport();h.resizeNode(id,{width:640,height:600})},nodeId)
    await bringNodeIntoView(f.page, nodeId, { x: 320, y: 100 })
    await f.page.waitForFunction(id=>(window as unknown as {__reportedPanels:string[]}).__reportedPanels.includes(id),panelId)
    await f.page.evaluate(id=>window.__cateE2E!.setTheme(id),theme)
    const asking=runInCateTerminal(f.page,f.terminal,cate('ask','Review the details','--card',card.id,'--panel',panelId),60000);void asking.catch(()=>undefined)
    const sheet=f.page.locator('[data-question-slideout]');await expect(sheet).toBeVisible()
    await settle(sheet)
    const folder=info.outputPath('design-evidence');mkdirSync(folder,{recursive:true});const measurements:unknown[]=[]
    const pageCapture=async(label:string)=>{
      await f.page.screenshot({path:path.join(folder,`${label}.${theme}.png`)})
      await sheet.screenshot({path:path.join(folder,`${label}.${theme}.slideout.png`)})
      measurements.push({theme,label,styles:await f.page.evaluate(()=>[...document.querySelectorAll('[data-slideout-resize], [data-slideout-resize] > div > div, body > div.fixed.pointer-events-none, [role=menuitem]')].map(el=>{const s=getComputedStyle(el);return {text:el.textContent,width:s.width,height:s.height,cursor:s.cursor,background:s.background,opacity:s.opacity,color:s.color,fontSize:s.fontSize,padding:s.padding,border:s.border}}))})
    }
    const edge=sheet.locator('[data-slideout-resize]')
    const accent=await probe(f.page,'backgroundColor','rgb(var(--agent-rgb) / .9)')
    // The accent line is the edge's inner bar (no role or test id of its own).
    const line=edge.locator(':scope > div > div')

    await test.step('hovering the resize edge shows a 6px column-resize edge with its accent line', async () => {
      await edge.hover()
      await expect(edge).toHaveCSS('width','6px');await expect(edge).toHaveCSS('cursor','col-resize')
      await expect(line).toHaveCSS('background-color',accent)
      await pageCapture('Resize-hover')
    })

    await test.step('dragging the edge keeps the accent line, and a double-click restores the 330px width', async () => {
      const edgeBox=(await edge.boundingBox())!;await f.page.mouse.move(edgeBox.x+3,edgeBox.y+30);await f.page.mouse.down();await f.page.mouse.move(edgeBox.x-10,edgeBox.y+40)
      await expect(f.page.locator('body')).toHaveClass(/canvas-interacting/);await expect(line).toHaveCSS('background-color',accent);await pageCapture('Resize-drag')
      await f.page.mouse.up();await edge.dblclick();await expect(sheet).toHaveCSS('width','330px')
    })

    // The tooltip renders in a portal on the body (no role of its own).
    const tooltip=f.page.locator('body > div.fixed.pointer-events-none')

    await test.step('hovering ⋯ shows its More tooltip, and a menu item shows its hover', async () => {
      const more=sheet.getByRole('button',{name:'More',exact:true});await more.hover()
      await expect(tooltip).toContainText('More');await pageCapture('More-tooltip')
      await more.click();const item=sheet.getByRole('menuitem',{name:'Skip for now',exact:true});await item.hover();await pageCapture('Menu-hover');await more.click()
    })

    await test.step('hovering the asker\'s name shows its tooltip', async () => {
      await sheet.locator('.font-semibold').filter({hasText:'Board Owner'}).hover()
      await expect(tooltip).toContainText('Board Owner');await pageCapture('Asker-tooltip')
    })

    writeFileSync(path.join(folder,`Affordances.${theme}.json`),JSON.stringify(measurements,null,2))
    await sheet.getByRole('textbox').fill('Reviewed');await sheet.getByRole('button',{name:'Send',exact:true}).click();expect((await asking).output).toContain('Reviewed')
  })
}

// Overlay form, animation, styling and partial-send cases for the slideout.
// Renderer snapshots are injected where the CLI cannot produce the state.
type SlideoutRecord = import('../src/shared/types').Interrupt
const injectState = (f: { app: import('@playwright/test').ElectronApplication }, pending: SlideoutRecord[], resolved: SlideoutRecord[] = []) => f.app.evaluate(({ BrowserWindow }, state) => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send('interrupt:state', state)
}, { pending, resolved, resolvedIds: resolved.map(r => r.id) })
const question = (workspaceId: string, surfaceId: string, patch: Partial<SlideoutRecord> = {}): SlideoutRecord => ({ id: 'follow-up', actor: { id: 'follow-up-agent', displayName: 'Joe', kind: 'agent', color: '#ff6368' }, workspaceId, surfaceId,
  source: 'ask_user', reason: 'disambiguate-input', createdAt: Date.now(), state: 'pending', blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true, decline: true, cancel: true },
  payload: { questions: [{ text: 'Choose the source', choices: ['Archive', 'Current'] }, { text: 'Anything else?' }] }, ...patch })
const settle = (sheet: import('@playwright/test').Locator) => sheet.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
const probe = (page: import('@playwright/test').Page, property: 'color' | 'backgroundColor', value: string) => page.evaluate(({ property, value }) => {
  const el = document.createElement('div'); el.style[property] = value; document.body.append(el); const out = getComputedStyle(el)[property]; el.remove(); return out
}, { property, value })

/** An editor window alone at 320,100 (640×500), the window a follow-up question is about. */
const placeEditor = (f: BoardFixture) => f.page.evaluate(() => { const h = window.__cateE2E!, node = h.createEditor({ x: 320, y: 100 }); h.resetViewport(); h.moveNode(node, { x: 320, y: 100 }); h.resizeNode(node, { width: 640, height: 500 }); return { nodeId: node, panelId: h.nodes().find(n => n.id === node)!.panelId!, workspaceId: h.selectedWorkspaceId() } })
const slideoutBorders = (sheet: Locator) => sheet.evaluate(el => { const s = getComputedStyle(el); return { top: s.borderTopWidth, right: s.borderRightWidth, bottom: s.borderBottomWidth, left: s.borderLeftWidth, leftColor: s.borderLeftColor, bottomColor: s.borderBottomColor, radius: s.borderRadius } })

for (const theme of designThemes) {
  test(`AUX-15d.04 a switched overlay keeps only its left hairline in ${theme}`, async ({ boardFixture: f }) => {
    await f.page.evaluate(t => window.__cateE2E!.setTheme(t), theme)
    const { panelId, nodeId, workspaceId } = await placeEditor(f)
    await injectState(f, [question(workspaceId, panelId)])
    const sheet = f.page.locator('[data-question-slideout]')
    const subtle = await probe(f.page, 'color', 'var(--border-subtle)')

    await test.step('outside the window, the slideout has a full 1px border with all corners rounded', async () => {
      await expect(sheet).toHaveAttribute('data-placement', 'outside'); await settle(sheet)
      expect(await slideoutBorders(sheet)).toEqual({ top: '1px', right: '1px', bottom: '1px', left: '1px', leftColor: subtle, bottomColor: subtle, radius: '12px' })
    })

    await test.step('moved to an overlay by a window move, it keeps the left hairline and follows the lower-right corner', async () => {
      await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 750, y: 100 }), nodeId)
      await expect(sheet).toHaveAttribute('data-placement', 'overlay'); await settle(sheet)
      expect(await slideoutBorders(sheet)).toMatchObject({ top: '0px', right: '0px', bottom: '0px', left: '1px', leftColor: subtle, radius: '0px 0px 11px' })
    })

    await test.step('moved back outside, it has its full border again', async () => {
      await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 320, y: 100 }), nodeId)
      await expect(sheet).toHaveAttribute('data-placement', 'outside'); await settle(sheet)
      expect(await slideoutBorders(sheet)).toMatchObject({ top: '1px', right: '1px', bottom: '1px', left: '1px', leftColor: subtle })
    })
  })
}

test('AUX-15d.04 the form change slides for 200ms after the canvas settles, and entry is clipped to the window edge', async ({ boardFixture: f }) => {
  const { panelId, nodeId, workspaceId } = await placeEditor(f)
  // Record each slideout animation as it starts, and every frame's offset from its window.
  await f.page.evaluate(id => {
    const state = { animations: [] as { id: string; duration: unknown; easing: unknown; keyframes: { transform?: unknown; clipPath?: unknown }[]; placement: string | null }[], frames: [] as { placement: string | null; offset: number; switching: boolean }[] }
    Object.assign(window, { __slideoutFollowUp: state })
    const seen = new WeakSet<Animation>()
    const tick = () => {
      const el = document.querySelector<HTMLElement>('[data-question-slideout]'), node = document.querySelector<HTMLElement>(`[data-node-id="${id}"]`)
      if (el && node) {
        for (const a of el.getAnimations()) if (!seen.has(a)) { seen.add(a); const effect = a.effect as KeyframeEffect; state.animations.push({ id: a.id, duration: effect.getTiming().duration, easing: effect.getTiming().easing, keyframes: effect.getKeyframes().map(k => ({ transform: k.transform, clipPath: k.clipPath })), placement: el.getAttribute('data-placement') }) }
        state.frames.push({ placement: el.getAttribute('data-placement'), offset: Math.round(el.getBoundingClientRect().left - node.getBoundingClientRect().right), switching: el.getAnimations().some(a => a.id === 'slideout-form-switch') })
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, nodeId)
  const take = () => f.page.evaluate(() => { const s = (window as unknown as { __slideoutFollowUp: { animations: { id: string; duration: unknown; easing: unknown; keyframes: { transform?: unknown; clipPath?: unknown }[]; placement: string | null }[]; frames: { placement: string | null; offset: number; switching: boolean }[] } }).__slideoutFollowUp; return { animations: s.animations.splice(0), frames: s.frames.splice(0) } })
  await injectState(f, [question(workspaceId, panelId)])
  const sheet = f.page.locator('[data-question-slideout]')
  await expect(sheet).toHaveAttribute('data-placement', 'outside'); await settle(sheet)
  // The part still behind the window's edge is clipped, so nothing sweeps across the window.
  const entry = (await take()).animations[0]
  expect(entry).toMatchObject({ duration: 200, easing: 'ease-in-out', placement: 'outside' })
  expect(entry.keyframes[0]).toMatchObject({ transform: 'translateX(-100%)' }); expect(String(entry.keyframes[0].clipPath)).toMatch(/inset\(-60px -60px -60px 100%\)/)
  const subtle = await probe(f.page, 'color', 'var(--border-subtle)')
  expect(await slideoutBorders(sheet)).toEqual({ top: '1px', right: '1px', bottom: '1px', left: '1px', leftColor: subtle, bottomColor: subtle, radius: '12px' })
  // By a window move: 200ms ease-in-out, with frames between the two forms (+6 outside, −330 overlay).
  await take()
  await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 750, y: 100 }), nodeId)
  await expect(sheet).toHaveAttribute('data-placement', 'overlay'); await settle(sheet)
  const moved = await take()
  expect(moved.animations).toEqual([expect.objectContaining({ id: 'slideout-form-switch', duration: 200, easing: 'ease-in-out', placement: 'overlay' })])
  expect(new Set(moved.frames.filter(frame => frame.switching && frame.offset < -5 && frame.offset > -325).map(frame => frame.offset)).size).toBeGreaterThan(2)
  expect(moved.frames.at(-1)).toMatchObject({ placement: 'overlay', offset: -330, switching: false })
  // By a pan: nothing moves while the canvas does; the slide starts once it has settled.
  const during = await f.page.evaluate(async () => {
    const out: { placement: string | null; switching: boolean }[] = []
    for (let x = 0; x >= -430; x -= 43) { window.__cateE2E!.setViewport({ x, y: 0 }); await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); const el = document.querySelector('[data-question-slideout]')!; out.push({ placement: el.getAttribute('data-placement'), switching: el.getAnimations().length > 0 }) }
    return out
  })
  expect(during.every(frame => frame.placement === 'overlay' && !frame.switching)).toBe(true)
  await take()
  await expect(sheet).toHaveAttribute('data-placement', 'outside'); await settle(sheet)
  const panned = await take()
  expect(panned.animations).toEqual([expect.objectContaining({ id: 'slideout-form-switch', duration: 200, placement: 'outside' })])
  expect(new Set(panned.frames.filter(frame => frame.switching && frame.offset < -5 && frame.offset > -325).map(frame => frame.offset)).size).toBeGreaterThan(2)
  expect(panned.frames.at(-1)).toMatchObject({ placement: 'outside', offset: 6, switching: false })
  expect(await slideoutBorders(sheet)).toMatchObject({ top: '1px', right: '1px', bottom: '1px', left: '1px' })
})

test('AUX-15d.05 focus rings, tabular numbers, answer gap, hover fill, asker line, stopped ✕, narrow rows and the plain field match the redline', async ({ boardFixture: f }) => {
  const { panelId, nodeId, workspaceId, terminalPanel } = await f.page.evaluate(terminal => {
    const h = window.__cateE2E!
    h.resetViewport()
    h.moveNode(terminal, { x: 320, y: 800 })
    const node = h.createEditor({ x: 320, y: 100 })
    h.resizeNode(node, { width: 640, height: 640 })
    return { nodeId: node, panelId: h.nodes().find(n => n.id === node)!.panelId!, workspaceId: h.selectedWorkspaceId(), terminalPanel: h.nodes().find(n => n.id === terminal)!.panelId! }
  }, f.terminal)
  const joe = question(workspaceId, panelId, { askerPanelId: terminalPanel, source: 'cate-ask', timeoutMs: 600000 })
  const ann = question(workspaceId, panelId, { id: 'follow-up-ann', actor: { id: 'follow-up-ann', displayName: 'Ann', kind: 'agent', color: '#30d158' }, createdAt: joe.createdAt + 1, payload: { questions: [{ text: 'Approve the follow-up?', choices: ['Yes', 'No'] }] } })
  await injectState(f, [joe, ann])
  const sheet = f.page.locator('[data-question-slideout]')
  await expect(sheet).toBeVisible(); await settle(sheet)
  const focus = await probe(f.page, 'color', 'var(--border-focus)'), agent = await probe(f.page, 'color', 'rgb(var(--agent-rgb))')
  // Focus that follows a key press is keyboard focus, so :focus-visible applies.
  const ring = async (control: import('@playwright/test').Locator) => {
    await f.page.keyboard.press('Shift'); await control.focus()
    return control.evaluate(el => { const s = getComputedStyle(el); return { focused: el === document.activeElement && el.matches(':focus-visible'), style: s.outlineStyle, width: s.outlineWidth, offset: s.outlineOffset, color: s.outlineColor } })
  }
  const expected = { focused: true, style: 'solid', width: '2px', offset: '1px', color: focus }
  expect(await ring(sheet.getByRole('radio', { name: 'Archive', exact: true }))).toEqual(expected)
  expect(await ring(sheet.getByRole('button', { name: 'Open terminal ↗', exact: true }))).toEqual(expected)
  expect(await ring(sheet.getByRole('button', { name: '＋ Add a note', exact: true }).first())).toEqual(expected)
  expect(await ring(sheet.getByRole('button', { name: 'Choose the source', exact: true }))).toEqual(expected)
  expect(await ring(sheet.getByRole('button', { name: 'More', exact: true }))).toEqual(expected)
  await sheet.getByRole('button', { name: 'More', exact: true }).click()
  for (const item of ['Skip for now', 'Decline to answer']) expect(await ring(sheet.getByRole('menuitem', { name: item, exact: true }))).toEqual(expected)
  await f.page.keyboard.press('Escape')
  // Numbers and the asker line.
  for (const number of await sheet.locator('[data-question-number]').all()) expect(await number.evaluate(el => getComputedStyle(el).fontVariantNumeric)).toContain('tabular-nums')
  const asker = sheet.locator('[data-asker-line]').first()
  expect(await asker.evaluate(el => { const dot = el.querySelector('[data-asker-dot]')!.getBoundingClientRect(), name = el.querySelector('.font-semibold')!.getBoundingClientRect(); return Math.abs(dot.top + dot.height / 2 - (name.top + name.height / 2)) })).toBeLessThanOrEqual(0.75)
  // Answer, then the collapsed and reopened hover fills.
  const block = sheet.locator('[data-question]').first()
  await sheet.getByRole('radio', { name: 'Archive', exact: true }).click()
  await expect(block).toHaveAttribute('data-collapsed', 'true')
  expect(await ring(block.getByRole('button', { name: 'Change', exact: true }))).toEqual(expected)
  expect(await ring(sheet.getByRole('button', { name: 'Send', exact: true }))).toEqual(expected)
  const answer = block.locator('[data-question-answer]')
  await expect(answer).toHaveCSS('display', 'flex'); await expect(answer).toHaveCSS('column-gap', '6px')
  expect(await answer.evaluate(el => { const [tick, text] = [...el.children].map(child => { const range = document.createRange(); range.selectNodeContents(child); return range.getBoundingClientRect() }); return Math.round((text.left - tick.right) * 10) / 10 })).toBe(6)
  const fill = (percent: number) => probe(f.page, 'backgroundColor', `color-mix(in srgb, var(--status-working) ${percent}%, transparent)`)
  await block.hover(); await expect(block).toHaveCSS('background-color', await fill(14))
  await block.getByRole('button', { name: 'Change', exact: true }).click()
  await expect(block).toHaveAttribute('data-collapsed', 'false')
  await block.hover(); await expect(block).toHaveCSS('background-color', await fill(8))
  // No grip, and the field grows with its content.
  const field = sheet.getByRole('textbox', { name: 'Answer: Anything else?', exact: true })
  await expect(field).toHaveCSS('resize', 'none'); await expect(field).toHaveCSS('min-height', '52px')
  const short = (await field.boundingBox())!.height
  await field.fill('one\ntwo\nthree\nfour\nfive\nsix')
  await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThan(short + 40)
  expect(await field.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true)
  // A 260px window narrows the overlay; every row stays on one line and the dot keeps its 8px.
  await f.page.evaluate(id => { const h = window.__cateE2E!; h.moveNode(id, { x: 1100, y: 100 }); h.resizeNode(id, { width: 260, height: 640 }) }, nodeId)
  await expect(sheet).toHaveAttribute('data-placement', 'overlay'); await settle(sheet)
  expect((await sheet.boundingBox())!.width).toBeLessThanOrEqual(262)
  const narrow = await sheet.evaluate(el => {
    const line = el.querySelector('[data-asker-line]')!, limit = el.querySelector<HTMLElement>('[data-time-limit]')!
    const box = (item: Element) => { const range = document.createRange(); range.selectNodeContents(item); return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size }
    return { dot: getComputedStyle(line.querySelector('[data-asker-dot]')!).width, nameLines: box(line.querySelector('.font-semibold')!), askedLines: box(line.querySelector('.text-muted')!), linkLines: box(line.querySelector('button')!), limitLines: box(limit), limitHeight: getComputedStyle(limit).height, limitWrap: getComputedStyle(limit).whiteSpace }
  })
  expect(narrow).toEqual({ dot: '8px', nameLines: 1, askedLines: 1, linkLines: 1, limitLines: 1, limitHeight: '26px', limitWrap: 'nowrap' })
  await f.page.evaluate(id => { const h = window.__cateE2E!; h.moveNode(id, { x: 320, y: 100 }); h.resizeNode(id, { width: 640, height: 640 }) }, nodeId)
  // Joe stops waiting with a draft while Ann still waits.
  await injectState(f, [ann], [{ ...joe, state: 'expired', resolution: 'timeout' }])
  const remove = sheet.getByRole('button', { name: "Remove Joe's stopped answers", exact: true })
  await expect(remove).toHaveText('✕'); await expect(remove).toHaveCSS('font-size', '11px'); await expect(remove).toHaveCSS('color', agent)
  await injectState(f, [], [{ ...joe, state: 'expired', resolution: 'timeout' }, { ...ann, state: 'cancelled', resolution: 'cancel' }])
})

test('T-I-091 one group failing leaves the other sent, with a plain reason and the failed answers kept', async ({ boardFixture: f }) => {
  await f.create('Partial send', ['--visibility', 'workspace'])
  // A newly created board can be outside the camera. Get its canvas node before arranging it.
  const board = await f.page.waitForFunction(() => {
    const h = window.__cateE2E!
    const [panelId] = h.panelIdsOfType('kanban')
    const nodeId = panelId && h.nodeForPanel(panelId)
    return nodeId ? { panelId, nodeId } : null
  }, undefined, { timeout: 15_000 })
  const { panelId, nodeId } = (await board.jsonValue())!
  await f.page.evaluate(({ nodeId, terminal }) => { const h = window.__cateE2E!; h.resetViewport(); h.moveNode(nodeId, { x: 320, y: 100 }); h.resizeNode(nodeId, { width: 640, height: 500 }); h.moveNode(terminal, { x: 320, y: 700 }) }, { nodeId, terminal: f.terminal })
  await expect(f.boardPanel()).toBeVisible()
  await expect.poll(async () => runCate(f.page, f.terminal, 'panel', 'list', '--json')).toContain(panelId)
  const asking = runInCateTerminal(f.page, f.terminal, cate('ask', 'Real board question', '--panel', panelId), 60000); void asking.catch(() => undefined)
  const sheet = f.page.locator('[data-question-slideout]')
  await expect.poll(async () => (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.some(r => r.reason !== 'inform') ? 'pending' : await f.page.evaluate(id => window.__cateE2E!.terminalText(id), f.terminal), { timeout: 30000 }).toBe('pending')
  await expect(sheet).toContainText('Real board question')
  // A second group main does not hold: its send must fail without touching the first.
  const real = (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.find(r => r.reason !== 'inform')!
  const ghost = question(real.workspaceId, panelId, { id: 'ghost', actor: { id: 'ghost-agent', displayName: 'Ann', kind: 'agent', color: '#30d158' }, createdAt: real.createdAt + 1, payload: { questions: [{ text: 'Ghost question' }] } })
  await injectState(f, [real, ghost])
  await expect(sheet.locator('[data-question-group]')).toHaveCount(2)
  await sheet.getByRole('textbox', { name: 'Answer: Real board question', exact: true }).fill('Real answer')
  await sheet.getByRole('textbox', { name: 'Answer: Ghost question', exact: true }).fill('Ghost answer')
  await sheet.getByRole('button', { name: 'Send', exact: true }).click()
  expect((await asking).output).toContain('Real answer')
  await expect(sheet.locator('[data-question-group]')).toHaveCount(1)
  const alert = sheet.getByRole('alert')
  await expect(alert).toHaveText("Couldn't send: Interrupt is not pending. Your answers are kept; press Send to try again.")
  await expect(sheet.getByRole('textbox', { name: 'Answer: Ghost question', exact: true })).toHaveValue('Ghost answer')
  await injectState(f, [], [{ ...ghost, state: 'cancelled', resolution: 'cancel' }]); await expect(sheet).toHaveCount(0)
})

test('INV-14 the Needs You pill never opens a closed window', async ({ boardFixture: f }) => {
  const { workspaceId, terminalPanel } = await f.page.evaluate(terminal => { const h = window.__cateE2E!; h.resetViewport(); h.moveNode(terminal, { x: 320, y: 100 }); h.resizeNode(terminal, { width: 640, height: 500 }); return { workspaceId: h.selectedWorkspaceId(), terminalPanel: h.nodes().find(n => n.id === terminal)!.panelId! } }, f.terminal)
  // The question is about a browser that is closed, so it comes out of the asking terminal.
  const closed = question(workspaceId, 'closed-browser', { source: 'cate-ask', askerPanelId: terminalPanel, concernedWindow: { type: 'browser', title: 'Archive browser', url: 'https://archive.example' } })
  await injectState(f, [closed])
  const sheet = f.page.locator('[data-question-slideout]')
  await expect(sheet).toContainText('About Archive browser')
  const open = async () => ({ nodes: (await f.page.evaluate(() => window.__cateE2E!.nodes().map(n => n.panelId))).sort(), windows: f.app.windows().length })
  const before = await open()
  const pill = f.page.locator(`[data-node-id="${f.terminal}"] [data-window-title] [data-panel-needs-input]`)
  await expect(pill).toBeVisible()
  // Each click gets time to open a window; nothing appears when it is right, so there is no signal to wait for.
  for (let i = 0; i < 2; i++) {
    await pill.click()
    // eslint-disable-next-line playwright/no-wait-for-timeout -- a window that must not open has no signal; 400ms covers a reveal and a window open
    await f.page.waitForTimeout(400)
  }
  expect(await open()).toEqual(before)
  await expect(sheet).toContainText('About Archive browser')
  await injectState(f, [], [{ ...closed, state: 'cancelled', resolution: 'cancel' }])
})

test('T-I-084 a window panned out of view keeps its slideout in the canvas world, and the camera stays where the user put it', async ({ boardFixture: f }) => {
  const { panelId, nodeId, workspaceId } = await f.page.evaluate(() => { const h = window.__cateE2E!, node = h.createEditor({ x: 320, y: 100 }); h.resetViewport(); h.moveNode(node, { x: 320, y: 100 }); h.resizeNode(node, { width: 640, height: 500 }); return { nodeId: node, panelId: h.nodes().find(n => n.id === node)!.panelId!, workspaceId: h.selectedWorkspaceId() } })
  await injectState(f, [question(workspaceId, panelId)])
  const sheet = f.page.locator('[data-canvas-world] [data-question-slideout]')
  await expect(sheet).toHaveAttribute('data-placement', 'outside'); await settle(sheet)
  await sheet.getByRole('radio', { name: 'Archive', exact: true }).click()
  // Far away and far zoomed out, with another window focused: the window's content is culled.
  await f.page.evaluate(terminal => { const h = window.__cateE2E!; h.focusPanel(h.nodes().find(n => n.id === terminal)!.panelId!); h.setZoom(0.25); h.setViewport({ x: -9000, y: -6000 }) }, f.terminal)
  await expect(f.page.locator(`[data-node-id="${nodeId}"]`)).toHaveCount(0)
  await expect(f.page.locator(`[data-panel-host="${panelId}"]`)).toHaveCount(0)
  const camera = await f.page.evaluate(() => window.__cateE2E!.viewport())
  // eslint-disable-next-line playwright/no-wait-for-timeout -- proves the slideout stays and the camera does not move afterwards; neither has a signal when correct
  await f.page.waitForTimeout(600)
  await expect(sheet).toHaveCount(1)
  await expect(sheet).toContainText('Choose the source'); await expect(sheet.locator('[data-question-answer]')).toContainText('Archive')
  const node = (await f.page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id), nodeId))!
  expect(await sheet.evaluate(el => ({ left: parseFloat(el.style.left), top: parseFloat(el.style.top) }))).toEqual({ left: node.origin.x + node.size.width + 6, top: node.origin.y })
  expect(await f.page.evaluate(() => window.__cateE2E!.viewport())).toEqual(camera)
  // Back in view: the same slideout, same draft, on its window again.
  await f.page.evaluate(() => { const h = window.__cateE2E!; h.resetViewport() })
  await expect(f.page.locator(`[data-node-id="${nodeId}"]`)).toHaveCount(1)
  await expect(sheet.locator('[data-question-answer]')).toContainText('Archive')
  await injectState(f, [], [{ ...question(workspaceId, panelId), state: 'cancelled', resolution: 'cancel' }])
})

test('T-I-083 keyboard focus enters the slideout only when the user is not typing elsewhere', async ({ boardFixture: f }) => {
  const { panelId, workspaceId } = await f.page.evaluate(terminal => {
    const h = window.__cateE2E!
    h.resetViewport()
    h.moveNode(terminal, { x: 320, y: 620 })
    h.resizeNode(terminal, { width: 640, height: 320 })
    const node = h.createEditor({ x: 320, y: 100 })
    h.resizeNode(node, { width: 500, height: 400 })
    return { panelId: h.nodes().find(n => n.id === node)!.panelId!, workspaceId: h.selectedWorkspaceId() }
  }, f.terminal)
  await focusHiddenWindow(f.app, f.page)
  // The user is typing a command in the terminal.
  await f.page.evaluate(terminal => { const h = window.__cateE2E!; h.focusPanel(h.nodes().find(n => n.id === terminal)!.panelId!) }, f.terminal)
  await f.page.locator(`[data-node-id="${f.terminal}"] .xterm-screen`).click({ position: { x: 40, y: 40 } }); await f.page.keyboard.type('echo still')
  await expect.poll(() => f.page.evaluate(() => document.hasFocus())).toBe(true)
  const typing = () => f.page.evaluate(id => !!document.activeElement?.matches('textarea') && !!document.activeElement.closest(`[data-node-id="${id}"]`), f.terminal)
  expect(await typing()).toBe(true)
  const sheet = f.page.locator('[data-question-slideout]')
  const inside = () => sheet.evaluate(el => el.contains(document.activeElement))
  // Typing elsewhere: the slideout arrives and leaves the keyboard alone.
  await injectState(f, [question(workspaceId, panelId, { id: 'while-typing' })])
  await expect(sheet).toBeVisible(); await settle(sheet)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- focus that must not move has no signal; 300ms outlasts the slideout's focus pass after it settles
  await f.page.waitForTimeout(300)
  expect(await inside()).toBe(false); expect(await typing()).toBe(true)
  await f.page.keyboard.type(' typing')
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.terminalText(id), f.terminal)).toContain('echo still typing')
  await injectState(f, [], [{ ...question(workspaceId, panelId, { id: 'while-typing' }), state: 'cancelled', resolution: 'cancel' }]); await expect(sheet).toHaveCount(0)
  // Not typing: the next slideout takes the keyboard.
  await f.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await injectState(f, [question(workspaceId, panelId, { id: 'idle' })])
  await expect(sheet).toBeVisible()
  await expect.poll(inside).toBe(true)
  await injectState(f, [], [{ ...question(workspaceId, panelId, { id: 'idle' }), state: 'cancelled', resolution: 'cancel' }])
})

test('T-E-21a.4.09 the existing question shares the frame, glow and fixed footer', {
  annotation: { type: 'plan', description: 'external-tools' },
}, async ({ boardFixture: f }) => {
  const { installFauxResponder, startPiPanel } = await import('./fixtures/faux-pi')
  await installFauxResponder(f, `context => context.messages.some(item => item.role === 'toolResult')
    ? fauxAssistantMessage('Answered.')
    : fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Pick a source', options:
      Array.from({ length: 14 }, (_, i) => ({ label: 'Source ' + (i + 1) })) }] })])`)
  const { panelId } = await startPiPanel(f, { x: 160, y: 100 }, 'Ask which source to use')
  const id = await f.page.evaluate(panel => {
    const harness = window.__cateE2E!
    const id = harness.nodeForPanel(panel)!
    harness.resetViewport()
    harness.moveNode(id, { x: 110, y: 110 })
    harness.resizeNode(id, { width: 530, height: 300 })
    return id
  }, panelId)
  const node = f.page.locator(`[data-node-id="${id}"]`)
  const slideout = f.page.locator('[data-question-slideout]').filter({ hasText: 'Pick a source' })
  await expect(slideout).toHaveAttribute('data-placement', 'outside')
  await slideout.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)))
  const windowBox = (await node.boundingBox())!
  const sheet = (await slideout.boundingBox())!
  expect(sheet.x - windowBox.x - windowBox.width).toBeCloseTo(6, 0)
  expect(sheet.y).toBeCloseTo(windowBox.y, 0)
  expect(sheet.height).toBeCloseTo(windowBox.height, 0)
  await expect(slideout).toHaveCSS('border-radius', '12px')
  await expect(slideout.locator('[data-slideout-header]')).toHaveCSS('height', '35px')
  const footer = slideout.locator('[data-slideout-footer]')
  await expect(footer).toHaveCSS('height', '46px')
  expect(await slideout.evaluate(element => (element as HTMLElement).style.boxShadow)).toContain('--status-needs-input')

  const previous = await footer.boundingBox()
  await slideout.locator('[data-slideout-body]').evaluate(element => { element.scrollTop = 1_000 })
  expect(await slideout.locator('[data-slideout-body]').evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  expect(await footer.boundingBox()).toEqual(previous)
})
