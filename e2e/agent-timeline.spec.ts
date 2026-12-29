// Timeline — updates, placement, errors and navigation — Phase 26a (REQ-001, REQ-002, REQ-023, REQ-029, REQ-030, REQ-031)
// Test Plan: agent-ui-redesign §4.1.1 and §4.6
// A fresh faux provider per workspace and scripted auxiliary responses, one per six sends.
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { test, expect, type Locator } from '@playwright/test'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { answer } from '../src/shared/timeline/fixtures'

let f:BoardFixture

test.afterEach(async()=>{await f?.close()})

async function arrange(fail=false) {
  const replies=fail?['fail']:[answer(6,[1]),answer(12,[7],5)]
  f=await launchBoardFixture({env:{CATE_E2E_TIMELINE:JSON.stringify(replies)}})
  await installFauxResponder(f,`context=>fauxAssistantMessage('Reply number '+context.messages.filter(m=>m.role==='user').length+'. '+ 'Detailed notes. '.repeat(10))`)
  const chat=await startPiPanel(f,{x:400,y:80},'Question 1')
  await expect(chat.surface.getByRole('button',{name:'Timeline',exact:true})).toBeVisible()
  await expect(chat.surface.getByText(/^Reply number 1\./)).toBeVisible({timeout:E2E_TIMEOUT_30000_MS})
  return chat
}

async function sendThrough(host:Locator,total:number) {
  const field=host.locator('[data-chat-composer-input]')
  for (let i=2;i<=total;i++) {
    await field.fill('Question '+i)
    await field.press('Enter')
    await expect(host.getByText(new RegExp('^Reply number '+i+'\\.'))).toBeVisible({timeout:E2E_TIMEOUT_30000_MS})
    // The next question goes in once this turn has finished, so each one starts its own turn.
    await expect(host.locator('[data-agent-header]')).toHaveAttribute('data-agent-header','idle',{timeout:E2E_TIMEOUT_30000_MS})
  }
}
const pane=(host:Locator)=>host.locator('[data-timeline-pane]')
const toggle=(host:Locator)=>host.getByRole('button',{name:'Timeline',exact:true})
const entries=(host:Locator)=>pane(host).locator('[data-timeline-entry]')

test('T-E-26.1.17 after repeated failures a muted line opens Timeline settings',async()=>{
  const {surface}=await arrange(true)

  await test.step('continue for eighteen messages',async()=>{
    await sendThrough(surface,18)
    await toggle(surface).click()
    await expect(pane(surface)).toContainText("the model didn't answer")
  })

  await test.step('open the timeline setting',async()=>{
    await pane(surface).getByRole('button', { name: 'Change the model in Global Settings', exact: true }).click()
    await expect(f.page.getByRole('switch',{name:'Timeline'})).toBeInViewport()
  })
})

test('T-E-26.1.18 twelve messages produce two entries to the left, alongside In this chat or over a narrow conversation',async()=>{
  const {surface,panelId}=await arrange()
  const resize=async(width:number)=>f.page.evaluate(({id,width})=>{
    const api=window.__cateE2E!
    api.resizeNode(api.nodeForPanel(id)!,{width,height:600})
  },{id:panelId,width})
  const area=surface.locator('[data-reading-area]')

  await test.step('dock the timeline',async()=>{
    await resize(1000)
    await sendThrough(surface,12)
    const before=await area.evaluate(el=>el.clientWidth)
    await toggle(surface).click()
    await expect(entries(surface)).toHaveCount(2)
    await expect.poll(()=>area.evaluate(el=>el.clientWidth)).toBe(before-320)
    await expect.poll(()=>area.evaluate(el=>el.getBoundingClientRect().left)).toBeGreaterThan((await pane(surface).boundingBox())!.x)
  })

  await test.step('open both panes and narrow the window',async()=>{
    await surface.getByRole('button',{name:'In this chat',exact:true}).click()
    await expect(surface.locator('[data-slideout]')).toBeVisible()
    await expect(pane(surface)).toBeVisible()
    const right=surface.locator('[data-slideout]')
    const chat=(await area.boundingBox())!
    const left=(await pane(surface).boundingBox())!
    expect(left.x+left.width).toBeLessThanOrEqual(chat.x+1)
    expect((await right.boundingBox())!.x).toBeGreaterThanOrEqual(chat.x+chat.width-1)
    await toggle(surface).click()
    await expect(pane(surface)).toHaveCount(0)
    await resize(600)
    await toggle(surface).click()
    await expect(pane(surface)).toHaveCSS('position','absolute')
    await expect.poll(()=>area.evaluate(el=>el.clientWidth)).toBeGreaterThan(590)
    const reading=(await area.boundingBox())!
    const narrow=(await pane(surface).boundingBox())!
    expect(Math.abs(narrow.x-reading.x)).toBeLessThan(2)
    expect(narrow.x+narrow.width).toBeLessThan(reading.x+reading.width)
    expect(narrow.width).toBeGreaterThan(150)
  })
})

test('T-E-26.1.19 the Timeline pane stays in the tab without a canvas',async()=>{
  const {surface,panelId}=await arrange()

  await test.step('move to the centre and close the canvas',async()=>{
    await f.page.evaluate(id=>{
      const api=window.__cateE2E!
      api.movePanelToZone(id,'center')
      api.closePanel(api.panelIdsOfType('canvas')[0])
    },panelId)
    await expect(f.page.locator('[data-canvas-area]')).toHaveCount(0)
    await toggle(surface).click()
    await expect(f.page.locator('[data-dock-zone="center"] [data-timeline-pane]')).toContainText('The timeline starts after your first few messages.')
    await expect(pane(surface)).not.toHaveCSS('position','fixed')
  })
})

test('T-E-26.1.31 Full width keeps the timeline shading and its text inside the chat', {
  annotation: { type: 'requirement', description: 'REQ-002: While Full width is selected and Timeline is docked, the chat shall keep its reading gutters and contain the timeline shading without horizontal scrolling.' },
}, async () => {
  const {surface, panelId} = await arrange()
  await sendThrough(surface, 6)
  await f.page.evaluate(id => {
    const api = window.__cateE2E!
    api.resizeNode(api.nodeForPanel(id)!, {width:1100, height:700})
  }, panelId)
  await toggle(surface).click()
  await expect(entries(surface)).toHaveCount(1)

  await surface.getByTestId('agent-view-button').click()
  await f.page.getByTestId('agent-width-full').click()
  await f.page.keyboard.press('Escape')

  const transcript = surface.getByTestId('pi-transcript')
  const reply = surface.getByTestId('message-role-assistant').filter({ hasText: 'Reply number 6.' })
  await expect(reply).toBeVisible()
  // Layout pixels, so the canvas zoom doesn't matter.
  await expect.poll(() => reply.evaluate(el => {
    const area = el.closest<HTMLElement>('[data-pi-transcript]')!
    const scale = area.getBoundingClientRect().width / area.offsetWidth
    const bounds = area.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const shade = el.parentElement!.getBoundingClientRect()
    return {
      reply: [(box.left - bounds.left) / scale, (bounds.right - box.right) / scale].map(Math.round),
      shading: [(shade.left - bounds.left) / scale, (bounds.right - shade.right) / scale].map(Math.round),
    }
  })).toStrictEqual({reply:[52, 52],shading:[32, 32]})
  expect(await transcript.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('T-E-26.1.32 a narrow Full width chat shows the whole timeline shading without scrolling sideways', {
  annotation: { type: 'requirement', description: 'REQ-002: While Full width is selected in a narrow window with Timeline open, the chat shall show the whole shading, align its text with the column and not scroll sideways.' },
}, async () => {
  const {surface, panelId} = await arrange()
  await sendThrough(surface, 6)
  await surface.getByTestId('agent-view-button').click()
  await f.page.getByTestId('agent-width-full').click()
  await f.page.keyboard.press('Escape')
  await focusPanel(f, panelId)
  await toggle(surface).click()
  await expect(entries(surface)).toHaveCount(1)
  await f.page.evaluate(id => {
    const api = window.__cateE2E!
    api.resizeNode(api.nodeForPanel(id)!, {width:390, height:700})
  }, panelId)
  await expect.poll(() => surface.getByTestId('agent-reading-area').evaluate(el => el.clientWidth)).toBeLessThanOrEqual(390)

  const reply = surface.getByTestId('message-role-assistant').filter({ hasText: 'Reply number 6.' })
  // Layout pixels, so the canvas zoom doesn't matter. Hidden is what the scroll area cuts off on each side.
  await expect.poll(() => reply.evaluate(el => {
    const area = el.closest<HTMLElement>('[data-pi-transcript]')!
    const bounds = area.getBoundingClientRect()
    const scale = bounds.width / area.offsetWidth
    const left = bounds.left + area.clientLeft * scale
    const shade = el.parentElement!.getBoundingClientRect()
    const column = el.closest('[data-reading-column]')!.getBoundingClientRect()
    const text = el.getBoundingClientRect()
    return {
      hidden: [left - shade.left, shade.right - left - area.clientWidth * scale].map(px => Math.max(0, Math.round(px / scale))),
      textInset: [text.left - column.left, column.right - text.right].map(px => Math.round(px / scale)),
      sideways: area.scrollWidth - area.clientWidth,
    }
  })).toStrictEqual({hidden:[0, 0], textInset:[0, 0], sideways:0})
})

test('T-E-26.1.20 clicking and pressing Enter jump to the start of a shaded part',async()=>{
  const {surface}=await arrange()
  await sendThrough(surface,12)
  await toggle(surface).click()
  const first=entries(surface).first()
  const second=entries(surface).nth(1)
  const part=(index:number)=>surface.locator('[data-timeline-part]').nth(index)
  const colors=(row:Locator)=>row.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).boxShadow])
  const aligned=async(index:number)=>{
    await f.page.mouse.move(1,1)
    await expect.poll(()=>part(index).evaluate(el=>Math.abs(el.getBoundingClientRect().top-el.closest('[data-pi-transcript]')!.getBoundingClientRect().top))).toBeLessThan(24)
  }
  await expect(part(1)).toBeAttached()

  await test.step('click the first part' ,async()=>{
    await expect(entries(surface)).toHaveCount(2)
    const rest=await first.evaluate(el=>getComputedStyle(el).boxShadow)
    await first.click()
    await expect(surface.getByText('Question 1',{exact:true})).toBeInViewport()
    await aligned(0)
    await expect(first).toHaveAttribute('aria-current','true')
    await expect(first).not.toHaveCSS('box-shadow',rest)
    await expect(first).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)')
  })

  await test.step('move to the second part by keyboard',async()=>{
    const before=await colors(part(1))
    const entryBefore=await colors(second)
    const selected=await colors(part(0))
    await second.press('Enter')
    await aligned(1)
    for (const i of [0,1]) {
      expect((await colors(part(0)))[i]).not.toBe(selected[i])
      expect((await colors(part(1)))[i]).not.toBe(before[i])
      expect((await colors(second))[i]).not.toBe(entryBefore[i])
    }
    await expect(surface.getByText('Question 7',{exact:true})).toBeInViewport()
    await expect(second).toHaveAttribute('aria-current','true')
  })
})

test('T-E-26.1.30 timeline shading hugs each prompt while replies keep the reading width', {
  annotation: [{
    type: 'requirement',
    description: 'REQ-001: When Timeline is open, the tint shall follow both edges of the prompt with 16px above its text bubble.',
  }],
}, async () => {
  const {surface} = await arrange()
  await sendThrough(surface, 6)
  await toggle(surface).click()
  await expect(entries(surface)).toHaveCount(1)
  const tint = surface.getByTestId('timeline-prompt').filter({ hasText: 'Question 6' })
  const prompt = tint.getByTestId('user-message-text')
  const reply = surface.getByTestId('message-role-assistant').filter({ hasText: 'Reply number 6.' })
  await expect(prompt).toBeVisible()
  await expect.poll(async () => {
    const box = (await tint.boundingBox())!
    const bubble = (await prompt.boundingBox())!
    return [bubble.x - box.x, box.width - bubble.width, bubble.y - box.y].map(Math.round)
  }).toStrictEqual([0, 0, 16])
  await expect(tint).toHaveCSS('margin-bottom', '10px')
  expect((await reply.boundingBox())!.width).toBeGreaterThan((await prompt.boundingBox())!.width)
})
