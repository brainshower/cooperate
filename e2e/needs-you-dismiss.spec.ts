// Needs You dismissal — the header pill's ✕, the sidebar row and chat-row dismiss, and the end-of-turn question flag — Phase 15 (REQ-016, REQ-017, REQ-018)
// Test Plan: panel-consistency §4.3.2–§4.3.4
// The board fixture (fixtures/board-test.ts), one app per test. Terminal asks are
// real `cooperate ask` runs in the fixture's actor terminals; Pi asks and end-of-turn
// questions come from a scripted real Pi (faux provider, fixtures/faux-pi.ts).

import { windowTab } from './fixtures/window-tabs'
import { test, expect } from './fixtures/board-test'
import { cate, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { expandWorkspaceTree } from './fixtures/board'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Interrupt } from '../src/shared/types'
import { launchTeamFixture } from './fixtures/team'
import { settleCamera } from './fixtures/camera'
import { bringNodeIntoView } from './fixtures/electron-app'

let team: Awaited<ReturnType<typeof launchTeamFixture>> | undefined

test.afterEach(async () => { team?.release(); await team?.close(); team = undefined })

test('T-E-012 dismiss clears alerts, preserves both asks, and new asks alert again', { annotation: { type: 'covers', description: 'T-E-013' } }, async ({ boardFixture: f }) => {
  const other = await f.terminalActor('Second asker')
  const panelId = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId!, f.terminal)
  const node = f.page.locator(`[data-node-id="${f.terminal}"]`)
  const sidebarDot = f.page.locator(`[data-window-row="${panelId}"] [data-agent-status="needs-input"]`)
  await f.page.evaluate(id => { window.__cateE2E!.resetViewport(); window.__cateE2E!.moveNode(id, { x: 360, y: 180 }) }, f.terminal)
  const recordList = () => JSON.parse(readFileSync(path.join(f.userData, 'agent/interrupts.json'), 'utf8')) as Interrupt[]
  const start = (terminal: string, question: string) => { const promise = runInCateTerminal(f.page, terminal, cate('ask', question, '--panel', panelId), 100000); void promise.catch(() => undefined); return promise }
  const pill = windowTab(f.page, panelId).locator('[data-panel-needs-input]')
  const dismiss = node.locator('[data-needs-you-dismiss]')
  let firstSettled = false, secondSettled = false

  const { first, second } = await test.step('two terminal agents ask about one window: pill, sidebar dot and glow are on', async () => {
    await expect.poll(async () => runCate(f.page, f.terminal, 'panel', 'list', '--json')).toContain(panelId)
    await expect.poll(async () => runCate(f.page, other.terminal, 'panel', 'list', '--json')).toContain(panelId)
    const first = start(f.terminal, 'First dismiss question'); void first.then(() => { firstSettled = true })
    const second = start(other.terminal, 'Second dismiss question'); void second.then(() => { secondSettled = true })
    await expect.poll(() => recordList().filter(r => r.state === 'pending')).toHaveLength(2)
    await expect(pill).toBeVisible()
    await expect(node).toHaveClass(/interrupt-await/)
    await expandWorkspaceTree(f.page)
    await expect(sidebarDot).toBeVisible()
    return { first, second }
  })

  await test.step('hovering the pill shows ✕', async () => {
    await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
    await f.page.mouse.move(5, 5)
    await pill.hover()
    await expect(dismiss).toBeVisible()
    const button = (await pill.boundingBox())!
    const close = (await dismiss.boundingBox())!
    expect(close.x - button.x).toBeCloseTo(button.width, 0)
  })

  await test.step('✕ turns off the pill, the sidebar dot and the glow; both asks stay pending, seen and unanswered', async () => {
    await dismiss.click()
    await expect(pill).toHaveCount(0)
    await expect(node).not.toHaveClass(/interrupt-await/)
    await expect(sidebarDot).toHaveCount(0)
    await expect.poll(() => recordList().filter(r => r.state === 'pending' && r.seenAt !== undefined)).toHaveLength(2)
    expect(firstSettled).toBe(false); expect(secondSettled).toBe(false)
  })

  await test.step('both asks are still listed in Needs Input and answerable', async () => {
    const needsInput = f.page.getByRole('region', { name: 'Needs Input', exact: true })
    await expect(needsInput.locator('[data-interrupt-id]')).toHaveCount(2)
    for (const question of ['First dismiss question', 'Second dismiss question']) {
      const row = needsInput.locator('[data-interrupt-id]').filter({ hasText: question })
      await row.getByRole('button', { name: /Reveal/ }).click()
      const form = f.page.getByRole('dialog').filter({ hasText: question })
      await form.getByRole('textbox', { name: `Answer: ${question}`, exact: true }).fill('Still answerable')
      await form.getByRole('button', { name: 'Send', exact: true }).click()
    }
    expect((await first).output).toContain('Still answerable'); expect((await second).output).toContain('Still answerable')
  })

  await test.step('T-E-013: a new ask after the dismiss turns Needs You back on', async () => {
    const third = start(f.terminal, 'Fresh question after dismissal')
    await expect(pill).toBeVisible()
    const fresh = (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.find(r => JSON.stringify(r).includes('Fresh question after dismissal'))!
    expect(fresh).toBeTruthy()
    expect(fresh.seenAt).toBeUndefined()
    await f.page.evaluate(id => window.electronAPI.interruptClear({ id }), fresh.id)
    await third
  })
})

test('T-E-027 an agent-owned terminal keeps the owner and team controls while its question appears in Needs Input', async () => {
  team = await launchTeamFixture('hold')
  const f = team
  const board = await f.create(); const card = await f.add(board.id, 'Team task')
  await f.spawn(card.id, 'Team worker')
  const panelId = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId!, f.terminal)
  await f.page.evaluate(id => { window.__cateE2E!.resetViewport(); window.__cateE2E!.moveNode(id, { x: 360, y: 180 }) }, f.terminal)
  await expect(async () => {
    const claim = await runInCateTerminal(f.page, f.terminal, cate('panel', 'claim', panelId))
    expect(claim.code, claim.output).toBe(0)
  }).toPass({ timeout: 10_000 })
  await bringNodeIntoView(f.page, f.terminal)

  const title = windowTab(f.page, panelId)
  const owner = title.locator('[data-owner-dot]')
  const pause = title.getByRole('button', { name: 'Pause', exact: true })
  const pill = title.locator('[data-panel-needs-input]')
  await expect(owner).toBeVisible()
  await expect(pause).toBeVisible()
  // Layout offsets keep this a check of the controls inside the header as the canvas pans.
  const layout = (control: typeof owner) => control.evaluate(element => {
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = element as HTMLElement
    return { offsetLeft, offsetTop, offsetWidth, offsetHeight }
  })
  const ownerBefore = await layout(owner)
  const pauseBefore = await layout(pause)
  const question = 'Question from the owner'
  const asking = runInCateTerminal(f.page, f.terminal, cate('ask', question, '--panel', panelId), 100000)
  void asking.catch(() => undefined)
  await expect(f.page.getByRole('region', { name: 'Needs Input', exact: true })).toContainText(question)
  await expect(pill).toHaveCount(0)
  expect(await layout(owner)).toEqual(ownerBefore)
  expect(await layout(pause)).toEqual(pauseBefore)

  const pending = (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.find(record => record.surfaceId === panelId)!
  await f.page.evaluate(id => window.electronAPI.interruptClear({ id }), pending.id)
  await asking
})

test('T-E-014 dismissing from the sidebar window row clears the header pill and the glow', async ({ boardFixture: f }) => {
  const panelId = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId!, f.terminal)
  const node = f.page.locator(`[data-node-id="${f.terminal}"]`)
  const headerPill = windowTab(f.page, panelId).locator('[data-panel-needs-input]')
  const windowRow = f.page.locator(`[data-window-row="${panelId}"]`)
  const asking = runInCateTerminal(f.page, f.terminal, cate('ask', 'Dismiss from sidebar', '--panel', panelId), 100000); void asking.catch(() => undefined)

  await test.step('a terminal ask lights the header pill, the glow and the window row\'s dot', async () => {
    await expect.poll(async () => JSON.stringify((await f.page.evaluate(() => window.electronAPI.interruptState())).pending)).toContain('Dismiss from sidebar')
    await f.page.evaluate(id => { window.__cateE2E!.resetViewport(); window.__cateE2E!.moveNode(id, { x: 360, y: 180 }) }, f.terminal)
    await expect(headerPill).toBeVisible()
    await expect(node).toHaveClass(/interrupt-await/)
    await expandWorkspaceTree(f.page)
    await expect(windowRow.locator('[data-agent-status="needs-input"]')).toBeVisible()
  })

  await test.step('✕ on the hovered window row clears the header pill and the glow, and the ask stays pending as seen', async () => {
    await windowRow.hover()
    await windowRow.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await expect(headerPill).toHaveCount(0)
    await expect(node).not.toHaveClass(/interrupt-await/)
    const pending = await f.page.evaluate(() => window.electronAPI.interruptState())
    expect(pending.pending).toHaveLength(1)
    expect(pending.pending[0].seenAt).toBeDefined()
    await f.page.evaluate(id => window.electronAPI.interruptClear({ id }), pending.pending[0].id)
    await asking
  })
})

test('T-E-028 after a chat-row dismiss, the agent window\'s "Waiting for you" chip still opens the ask and answers it',{ annotation: { type: 'covers', description: 'T-E-047' } },async({boardFixture:f})=>{
  await installFauxResponder(f,`context => context.messages.some(m => m.role === 'toolResult') ? fauxAssistantMessage('Received your answer.') : fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Choose a source for dismissal', options: [{label:'First'},{label:'Second'}] }] }, {id:'dismiss-ask'})])`)
  const {actorId,chatId,panelId,surface}=await startPiPanel(f,{x:360,y:180},'Ask me for a source')
  await expect.poll(()=>f.page.evaluate(id=>window.__cateE2E!.agentOverview(id)?.status,actorId)).toBe('needs-input')
  const question='Choose a source for dismissal'
  const dialog=f.page.getByRole('dialog').filter({hasText:question})
  await expandWorkspaceTree(f.page)
  // The chat's row in the sidebar chat list: "needs you", dismissed from the × on its chip.
  const row=f.page.locator(`[data-chat-row="${chatId}"]`)
  await expect(row.locator('[data-needs-you]')).toBeVisible()
  await row.hover()
  await row.locator('[data-needs-you-dismiss]').click()
  await expect.poll(()=>f.page.evaluate(id=>window.__cateE2E!.agentOverview(id)?.status,actorId)).toBe('waiting-on-user')
  await expect(row.locator('[data-needs-you]')).toHaveCount(0)
  await expect(row.locator('[data-chat-tone="needs-you"]')).toHaveCount(0)
  await expect(surface.getByRole('button',{name:'Waiting for you',exact:true})).toBeVisible()
  await expect(surface.locator('[data-panel-needs-input]')).toHaveCount(0)
  await expect(f.page.locator('[role="button"][title] [data-agent-status="needs-input"]')).toHaveCount(0)
  await expect(f.page.locator('[data-window-needs-dismiss]')).toHaveCount(0)
  const nodeId=await f.page.evaluate(id=>window.__cateE2E!.nodeForPanel(id),panelId)
  await expect.poll(()=>f.page.locator(`[data-glow-for="${nodeId}"]`).evaluate(el=>(el as HTMLElement).style.boxShadow)).not.toContain('var(--status-needs-input)')
  const pending=await f.page.evaluate(()=>window.electronAPI.interruptState())
  expect(pending.pending).toHaveLength(1);expect(pending.pending[0].seenAt).toBeDefined()
  await expect(f.page.getByRole('region',{name:'Needs Input',exact:true})).toContainText(question)
  // The quiet "Waiting for you" link in the Pi window still answers the ask.
  await surface.getByRole('button',{name:'Waiting for you',exact:true}).click()
  await expect(dialog).toBeVisible()
  await settleCamera(f.page)
  // The slideout can stay beside the window until the camera has settled long
  // enough to switch to an overlay. Wait for it to fit and finish moving.
  await expect(dialog).toBeInViewport({ ratio: 1 })
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)))
  await dialog.getByRole('radio',{name:'First',exact:true}).click()
  await dialog.getByRole('button',{name:'Send',exact:true}).click()
  await expect.poll(()=>f.page.evaluate(()=>window.electronAPI.interruptState())).toMatchObject({pending:[]})
  await expect(surface).toContainText('Received your answer.')
})

test('T-E-015 question-flag-only dismiss returns the agent to Idle without another turn, and the next question lights Needs You again', async ({ boardFixture: f }) => {
  // Every reply ends in a question; none asks through an interrupt.
  await installFauxResponder(f, `context => JSON.stringify(context.messages.at(-1)).includes('Compare these options') ? fauxAssistantMessage('I have reviewed the alternatives. Which option do you want?') : fauxAssistantMessage('Noted. Should I also compare the costs?')`)
  const { panelId, actorId, surface: panel } = await startPiPanel(f, { x: 360, y: 180 }, 'Compare these options')
  const overview = () => f.page.evaluate(id => window.__cateE2E!.agentOverview(id), actorId)
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
  const glow = f.page.locator(`[data-glow-for="${nodeId}"]`)
  const pill = panel.locator('[data-panel-needs-input]')

  await test.step('a turn ending in a question lights Needs You with no interrupt', async () => {
    await expect.poll(overview).toMatchObject({ status: 'needs-input' })
    await expect(pill).toBeVisible()
    expect((await f.page.evaluate(() => window.electronAPI.interruptState())).pending).toHaveLength(0)
  })

  await test.step('dismiss clears the pill and the glow and returns the agent to Idle', async () => {
    await pill.hover()
    await panel.locator('[data-needs-you-dismiss]').click()
    await expect.poll(overview).toMatchObject({ status: 'idle' })
    await expect(pill).toHaveCount(0)
    await expect.poll(() => glow.evaluate(el => (el as HTMLElement).style.boxShadow)).not.toContain('var(--status-needs-input)')
  })

  await test.step('a new prompt whose reply ends in a question brings Needs You back', async () => {
    const composer = panel.locator('textarea').first()
    await composer.fill('Go with the first option')
    await composer.press('Enter')
    await expect(panel).toContainText('Should I also compare the costs?')
    await expect.poll(overview).toMatchObject({ status: 'needs-input' })
    await expect(pill).toBeVisible()
    await expect.poll(() => glow.evaluate(el => (el as HTMLElement).style.boxShadow)).toContain('var(--status-needs-input)')
  })
})
