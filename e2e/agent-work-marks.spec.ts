// Work marks — opening work, following a board, selecting and copying text, and step wording — Phase 26a (REQ-004, REQ-007, REQ-008, REQ-015)
// Test Plan: agent-ui-redesign §4.1.7, §4.1.8
// Seed a stored board read and reply, then use real pointer and keyboard events.
import { test, expect, type Locator } from '@playwright/test'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel } from './fixtures/faux-pi'
import { E2E_TIMEOUT_3000_MS } from './fixtures/timeouts'
import type { BoardMutationResult } from '../src/shared/boards'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

async function arrange() {
  f = await launchBoardFixture()
  const { panelId } = await f.page.evaluate(async () => {
    const api = window.__cateE2E!
    const workspaceId = api.selectedWorkspaceId()!
    const {board} = await window.electronAPI.boardOp({workspaceId,operation:'create',args:{name:'Research'}}) as BoardMutationResult
    return api.seedCateAgentChat({x:400,y:80},[
      {type:'user',id:'q',text:'Check the board.'},
      {type:'tool',id:'read',toolCallId:'check',name:'board_read',status:'success',args:{board:board!.id},result:JSON.stringify({board})},
      {type:'assistant',id:'reply',text:'The board is ready for your notes.',streaming:false,stopReason:'stop'},
    ])
  })
  const host = await focusPanel(f,panelId)
  const paragraph = host.getByText('The board is ready for your notes.')
  await expect(paragraph).toBeVisible()
  return {paragraph,panelId,mark:host.getByRole('button',{name:/What the agent did: Worked/})}
}

test('T-E-26.1.05 hovering and keyboard activation reveal the work and its link opens the board', async () => {
  const {paragraph,mark} = await arrange()

  await test.step('hover the paragraph and then the mark',async () => {
    await paragraph.hover()
    await expect(mark).toHaveCSS('opacity','1')
    await mark.hover()
    await expect(f.page.getByRole('tooltip')).toContainText('Read the board Research')
    await f.page.keyboard.press('Escape')
  })

  await test.step('return to the mark with Tab and pin with Enter',async () => {
    await mark.focus()
    await f.page.keyboard.press('Shift+Tab')
    await f.page.keyboard.press('Tab')
    await expect(mark).toBeFocused()
    await f.page.keyboard.press('Enter')
    await expect(f.page.getByRole('dialog',{name:/Worked/})).toBeVisible()
  })

  await test.step('follow the name and open the board',async () => {
    await f.page.getByRole('dialog',{name:/Worked/}).getByText('Research',{exact:true}).click()
    await expect(f.boardPanel()).toBeVisible()
    await expect(f.page.locator('[data-node-id]').filter({has:f.boardPanel()})).toContainText('Research')
  })
})

test('T-E-26.1.06 dragging from the reply across the mark keeps the selection without a work box', async () => {
  const {paragraph,mark} = await arrange()
  await paragraph.hover()
  await expect(mark).toHaveCSS('opacity','1')
  const text = (await paragraph.boundingBox())!
  const bar = (await mark.boundingBox())!
  const mouse = f.page.mouse
  await mouse.move(text.x+110,text.y+8)
  await mouse.down()
  await mouse.move(bar.x+bar.width/2,bar.y+bar.height/2,{steps:12})
  // eslint-disable-next-line playwright/no-wait-for-timeout -- a forbidden opening has no signal, cover the complete 450 ms hover delay.
  await f.page.waitForTimeout(600)
  await expect(mark).toHaveAttribute('aria-expanded','false')
  await mouse.up()
  await expect.poll(() => f.page.evaluate(() => getSelection()?.toString())).toContain('your notes.')
  await expect(f.page.getByRole('tooltip')).toHaveCount(0)
})

test('T-E-26.1.33 the whole work mark bar shows beside a reply in a narrow Full width chat', {
  annotation: { type: 'requirement', description: 'REQ-007: While Full width is selected in a narrow window, the chat shall show the whole bar of the work mark beside the reply.' },
}, async () => {
  const {paragraph,mark,panelId} = await arrange()
  const host = f.page.getByTestId(`panel-host-${panelId}`)
  await host.getByTestId('agent-view-button').click()
  await f.page.getByTestId('agent-width-full').click()
  await f.page.keyboard.press('Escape')
  await f.page.evaluate(id => {
    const api = window.__cateE2E!
    api.resizeNode(api.nodeForPanel(id)!, {width:390, height:680})
  }, panelId)
  await expect.poll(() => host.getByTestId('agent-reading-area').evaluate(el => el.clientWidth)).toBeLessThanOrEqual(390)
  await focusPanel(f, panelId)
  await paragraph.hover()
  await expect(mark).toHaveCSS('opacity','1')
  // Room, in layout pixels, between the bar and the edge where the scroll area cuts it off.
  await expect.poll(() => mark.evaluate(el => {
    const area = el.closest<HTMLElement>('[data-pi-transcript]')!
    const bounds = area.getBoundingClientRect()
    const scale = bounds.width / area.offsetWidth
    return (el.firstElementChild!.getBoundingClientRect().left - bounds.left) / scale - area.clientLeft
  })).toBeGreaterThanOrEqual(0)
})

test('T-E-26.1.21 Tools and workspace search pin the earlier step without showing details', async () => {
  f = await launchBoardFixture()
  const { panelId, chatId } = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({x:350,y:80}, [
    { type:'user', id:'q', text:'Look up bookings.' },
    { type:'tool', name:'external_tool', args:{}, id:'calendar', status:'success', toolCallId:'call',
      externalTool:{ toolId:'calendar', service:'Calendar', action:'find_booking', group:'reads', via:'tool', outcome:'ok' } },
    { type:'tool', name:'web_fetch', args:{url:'https://example.org/travel'}, id:'travel', entryId:'read', status:'success', toolCallId:'web' },
    { type:'assistant', id:'reply', text:'No bookings found.', streaming:false },
    ...Array.from({length:40}, (_,i)=>({ type:'user' as const, id:'later'+i, text:'Later message '+i })),
  ]))
  const host = await focusPanel(f,panelId)
  const mark = host.locator('[data-work-mark]')
  const outlined = f.page.locator('[data-work-box][role="dialog"] [data-jump-highlight]')

  await test.step('follow the call from Tools', async () => {
    await host.locator('[data-slideout-button]').click()
    const tool = host.locator('[data-section="tools"] button').filter({hasText:'Calendar'})
    await expect(tool).toBeVisible()
    await expect(mark).not.toBeInViewport()
    await tool.click()
    await expect(mark).toBeInViewport()
    await expect(outlined).toHaveAttribute('data-jump-highlight','call')
    await expect(mark).toHaveCSS('opacity','1')
    await f.page.keyboard.press('Escape')
    await expect(outlined).toHaveCount(0)
  })

  await test.step('open the web result from workspace search', async () => {
    await focusPanel(f,panelId)
    await host.locator('[data-pi-transcript]').press('End')
    await expect(host.getByText('Later message 39')).toBeInViewport()
    await expect(mark).not.toBeInViewport()
    await f.page.evaluate(id => window.__cateE2E!.openWorkspaceSearch('travel', {
      hits:[{path:'', section:'web', sectionLabel:'', snippet:'travel', score:1,
        chat:{id,title:'Scroll fixture',part:'webResult',entryId:'read',toolCallId:'web'} }],
      stats:{indexed:1,total:1,failed:0,failures:[]},
    }), chatId)
    // The search result opens on its headline, independently of the row actions.
    const result = f.page.locator('[data-item-kind="chat"] .ws-headline')
    await expect(result).toBeVisible()
    await result.dblclick()
    await expect(mark).toBeInViewport()
    await expect(mark).toHaveCSS('opacity','1')
    await expect(outlined).toContainText('example.org/travel')
    await f.page.keyboard.press('Escape')
    await focusPanel(f,panelId)
    await host.getByRole('button',{name:/View: details/}).click()
    await expect(f.page.getByRole('radio',{name:'Hidden'})).toHaveAttribute('aria-checked','true')
  })
})

/** Press inside `from`, drag to the far end of `to`, and let go. */
async function dragAcross(from: Locator, to: Locator, end?: {x:number;y:number}) {
  const start = (await from.boundingBox())!
  const stop = (await to.boundingBox())!
  await f.page.mouse.move(start.x+1,start.y+start.height/2)
  await f.page.mouse.down()
  await f.page.mouse.move(stop.x+stop.width-1,stop.y+stop.height/2,{steps:10})
  if (end) await f.page.mouse.move(end.x,end.y,{steps:10})
  await f.page.mouse.up()
}

test('T-E-26.1.25 text in the work box can be selected and copied while the box stays open', {annotation:[
  {type:'requirement',description:'REQ-007: When the user drags across the work box\'s heading and a linked step name, the system shall select that text and keep the box open.'},
  {type:'requirement',description:'REQ-007: When the user copies a selection made in the work box, the system shall put the selected text on the clipboard.'},
  {type:'requirement',description:'REQ-007: When the user clicks a linked step name without dragging, the system shall open what it names.'},
]}, async () => {
  const {mark,panelId} = await arrange()
  const selected = () => f.page.evaluate(() => getSelection()?.toString().replace(/\s+/g,' ').trim())

  await test.step('select across the heading and the board name in a pinned box', async () => {
    await mark.click()
    const box = f.page.getByRole('dialog',{name:/Worked/})
    await dragAcross(box.getByText(/^Worked /), box.getByRole('button',{name:'Research'}))
    await expect.poll(selected).toMatch(/^Worked .*Read the board Research$/)
    await expect(box).toBeVisible()
  })

  await test.step('copy the selection', async () => {
    await f.app.evaluate(({clipboard}) => clipboard.writeText('previous clipboard value'))
    await f.page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => f.app.evaluate(({clipboard}) => clipboard.readText().replace(/\s+/g,' ').trim())).toMatch(/^Worked .*Read the board Research$/)
    await f.page.keyboard.press('Escape')
    // Escape also leaves the panel: focus it again, as a person would by clicking it.
    await focusPanel(f,panelId)
  })

  await test.step('a drag that leaves a hover-opened box keeps it open and selected', async () => {
    await f.page.evaluate(() => getSelection()?.removeAllRanges())
    await mark.hover()
    const box = f.page.getByRole('tooltip')
    await expect(box).toBeVisible()
    const outside = (await box.boundingBox())!
    await dragAcross(box.getByText(/^Worked /), box.getByRole('button',{name:'Research'}), {x:outside.x+outside.width+40,y:outside.y+outside.height+40})
    await expect.poll(selected).toMatch(/^Worked .*Research$/)
    await expect(box).toBeVisible({timeout:E2E_TIMEOUT_3000_MS})
    await f.page.keyboard.press('Escape')
    await focusPanel(f,panelId)
  })

  await test.step('a plain click on the name still opens the board', async () => {
    await f.page.evaluate(() => getSelection()?.removeAllRanges())
    await mark.click()
    await f.page.getByRole('dialog',{name:/Worked/}).getByRole('button',{name:'Research'}).click()
    await expect(f.boardPanel()).toBeVisible()
  })
})

test('T-E-26.1.26 a shell command shows the agent\'s own description in the work box', {annotation:[
  {type:'requirement',description:'REQ-008: When a shell command carries the agent\'s description, the work box shall show that description in its done form.'},
  {type:'requirement',description:'REQ-008: If a shell command carries no description, then the work box shall read "Ran a command".'},
]}, async () => {
  f = await launchBoardFixture()
  const { panelId } = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({x:400,y:80},[
    {type:'user',id:'q',text:'Commit it.'},
    {type:'tool',id:'push',toolCallId:'push',name:'bash',status:'success',args:{command:'git push',description:'Commit and push the notes'},result:'done'},
    {type:'assistant',id:'pushed',text:'The notes are pushed.',streaming:false,stopReason:'stop'},
    {type:'user',id:'q2',text:'List the folder.'},
    {type:'tool',id:'list',toolCallId:'list',name:'bash',status:'success',args:{command:'ls'},result:'notes.md'},
    {type:'assistant',id:'listed',text:'The folder holds one note.',streaming:false,stopReason:'stop'},
  ]))
  const host = await focusPanel(f,panelId)
  const mark = (reply: string) => host.getByText(reply).getByRole('button',{name:/What the agent did: Worked/})

  await test.step('the described command', async () => {
    await mark('The notes are pushed.').click()
    const box = f.page.getByRole('dialog',{name:/Worked/})
    await expect(box.getByRole('listitem')).toHaveText(['Committed and pushed the notes'])
    await f.page.keyboard.press('Escape')
    await focusPanel(f,panelId)
  })

  await test.step('the command with no description', async () => {
    await mark('The folder holds one note.').click()
    await expect(f.page.getByRole('dialog',{name:/Worked/}).getByRole('listitem')).toHaveText(['Ran a command'])
  })
})
