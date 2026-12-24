// Quick chat — selection reports, questions and reading back — Phase 26 (REQ-034, REQ-036, REQ-038, REQ-039, REQ-040, REQ-044, REQ-045)
// Test Plan: agent-ui-redesign §4.7 and §4.8
// Drag over a scripted answer. The provider runs the board command inside a fresh workspace.
import {test,expect} from './fixtures/board-test'
import type {BoardFixture} from './fixtures/board'
import {installFauxResponder,startPiPanel,focusPanel} from './fixtures/faux-pi'
import {selectPassage} from './fixtures/passage'

// Board creation can open a panel. Wait for both its removal and the
// corresponding cross-window route update before testing a fresh Open.
async function closeBoardWindows(f:BoardFixture){
  const ids=await f.page.evaluate(()=>{
    const panels=window.__cateE2E!.panelIdsOfType('kanban')
    for(const id of panels) window.__cateE2E!.closePanel(id)
    return panels
  })
  await f.page.waitForFunction(closed=>!window.__cateE2E!.panelIdsOfType('kanban').length &&
    !window.__cateE2E!.windowPanelRoutes().some(route=>closed.includes(route.panelId)),ids)
}

async function report(f:BoardFixture,instruction='Put this on the launch board'){
  await installFauxResponder(f,`ctx=>{
    const text=JSON.stringify(ctx.messages)
    if(!text.includes('${instruction}'))return fauxAssistantMessage('Prepare the orbital beacon.')
    if(ctx.messages.at(-1).role==='toolResult')return fauxAssistantMessage('Added the beacon to Launch.' )
    if(text.includes('Use a missing board'))return fauxAssistantMessage([
      fauxToolCall('ask_user',{reason:'blocked',narrative:'There is no sticky board.',questions:[{question:'Where instead?',options:[{label:'Create one'},{label:'Use notes'}]}]},{id:'alternative'})
    ])
    if(text.includes('Ask before filing'))return fauxAssistantMessage([
      {type:'text',text:'I found two teams that fit.'},
      fauxToolCall('ask_user',{narrative:'Both are free this week.',questions:[{question:'Which team?',options:[{label:'Flight'},{label:'Ground'}]}]},{id:'assign'})
    ])
    if(text.includes('Long report'))return fauxAssistantMessage('Detailed finding. '.repeat(140)+'Final finding.')
    return fauxAssistantMessage([fauxToolCall('board_create',{name:'Launch'},{id:'make-launch'})])
  }`,500)
  const source=await startPiPanel(f,{x:380,y:60},'What should we prepare?')
  await selectPassage(f.page,source.surface.getByText('Prepare the orbital beacon.',{exact:true}))
  const field=f.page.getByLabel('Tell the agent what to do with this')
  await expect(field).toBeVisible()
  await field.fill(instruction)
  await f.page.evaluate(()=>{
    const observer=new MutationObserver(()=>{
      if(document.querySelector('[data-testid=quick-step][data-live=true]')){
        document.body.dataset.sawLiveStep='yes'
        observer.disconnect()
      }
    })
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-live']})
  })
  await f.page.getByRole('button',{name:'Do it',exact:true}).click()
  const panel=f.page.locator('[data-quick-floating]')
  await expect(panel).toContainText(instruction)
  return {panel,source}
}

test('T-E-26.2.06 acting on a passage shows connected steps and an opening board card',async({boardFixture:f})=>{
  const {panel}=await report(f)
  // A perfectly horizontal SVG path has zero bounding-box height.
  const line=f.page.locator('[data-quick-line]')
  await expect(line).toHaveAttribute('stroke-width','2')
  expect(await line.evaluate(el=>(el as SVGPathElement).getTotalLength())).toBeGreaterThan(20)
  await expect(panel.getByTestId('quick-step').first()).toHaveAttribute('data-live','false',{timeout:30000})
  await expect(panel).toContainText('Added the beacon to Launch.')
  await expect(f.page.locator('body')).toHaveAttribute('data-saw-live-step','yes')
  await closeBoardWindows(f)
  await expect(f.boardPanel()).toHaveCount(0)
  await panel.getByRole('button',{name:'Open Launch'}).click()
  await expect(f.page.getByText(/Pick a spot/)).toBeVisible()
  await f.page.keyboard.press('Enter')
  await expect(f.boardPanel()).toBeVisible()
  await expect(f.page.locator('[data-dock-panel-id],[data-window-title]').getByText('Launch',{exact:true}).first()).toBeVisible()
})

test('T-E-26.2.07 the report keeps the answered question and note open',async({boardFixture:f})=>{
  const {panel}=await report(f,'Ask before filing')
  await panel.getByText('Flight',{exact:true}).click()
  await panel.getByRole('button',{name:'Change',exact:true}).click()
  await panel.getByRole('button',{name:/Add a note/}).click()
  await panel.getByRole('textbox').fill('Before noon')
  await panel.getByRole('button',{name:'Send',exact:true}).click()
  await expect(panel).toContainText('Added the beacon to Launch.',{timeout:30000})
  await expect(panel.getByText('Before noon',{exact:false})).toBeVisible()
  await expect(panel).toContainText('Flight')
})

test('T-E-26.2.08 the outcome opens the board and Show reads the closed report',async({boardFixture:f})=>{
  const {panel,source}=await report(f)
  await expect(panel).toContainText('Added the beacon to Launch.',{timeout:30000})
  await panel.getByRole('button',{name:'Close',exact:true}).click()
  await expect(source.surface).toContainText('You asked “Put this on the launch board”')
  await focusPanel(f,source.panelId)
  await closeBoardWindows(f)
  await expect(f.boardPanel()).toHaveCount(0)
  await source.surface.getByText('Launch',{exact:true}).click()
  await expect(f.page.getByText(/Pick a spot/)).toBeVisible()
  await f.page.keyboard.press('Enter')
  await expect(f.boardPanel()).toBeVisible()
  await expect(f.page.locator('[data-dock-panel-id],[data-window-title]').getByText('Launch',{exact:true}).first()).toBeVisible()
  await focusPanel(f,source.panelId)
  await source.surface.getByRole('button',{name:'Show',exact:true}).click()
  await expect(panel).toContainText('Added the beacon to Launch.')
  await expect(panel.getByRole('textbox')).toHaveCount(0)
  await source.surface.getByRole('button',{name:'In this chat',exact:true}).click()
  await expect(source.surface.locator('[data-slideout]')).toContainText('Launch')
})

test('T-E-26.2.03 a long report scrolls under the pinned footer',async({boardFixture:f})=>{
  const {panel}=await report(f,'Long report')
  await expect(panel).toContainText('Final finding.',{timeout:30000})
  const footer=panel.getByRole('button',{name:'Continue in a quick chat'})
  const before=await footer.boundingBox()
  const body=panel.getByTestId('quick-chat-report').locator('..')
  await expect(footer).toBeInViewport()
  const start=await body.evaluate(el=>el.scrollTop)
  await body.hover()
  await f.page.mouse.wheel(0,-400)
  await expect.poll(()=>body.evaluate(el=>el.scrollTop)).toBeLessThan(start)
  await expect(footer).toBeInViewport()
  expect(await footer.boundingBox()).toEqual(before)
})

async function closeSource(f:BoardFixture){
  const {panel,source}=await report(f)
  await expect(panel).toContainText('Added the beacon to Launch.',{timeout:30000})
  await panel.getByRole('button',{name:'Close',exact:true}).click()
  await expect(panel).toHaveCount(0)
  await f.page.evaluate(id=>window.__cateE2E!.closePanel(id),source.panelId)
  await expect(source.surface).toHaveCount(0)
  await closeBoardWindows(f)
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.panelIdsOfType('kanban'))).toEqual([])
  const row=f.page.locator(`[data-chat-row="${source.chatId}"]`)
  await expect(row).toBeVisible()
  return {source,row}
}

test('T-E-26.2.09 Show opens alone after the original window closes and links still work',async({boardFixture:f})=>{
  const {source,row}=await closeSource(f)
  await row.click()
  await expect(f.page.getByText(/Pick a spot/)).toBeVisible()
  await f.page.keyboard.press('Enter')
  const reopened=await f.page.evaluate(id=>window.__cateE2E!.chatList().find(c=>c.id===id)?.hostPanelId,source.chatId)
  expect(reopened).toBeTruthy()
  await focusPanel(f,reopened!)
  await f.page.getByRole('button',{name:'Show',exact:true}).click()
  const archived=f.page.locator('[data-attached-chat]')
  await expect(archived).toContainText('This is an archived quick chat.')
  await expect(f.page.locator('[data-quick-floating]')).toHaveCount(1)
  await expect(f.page.locator('[data-quick-line]')).toHaveCount(0)
  await archived.getByRole('button',{name:'Open Launch'}).click()
  await expect(f.page.getByText(/Pick a spot/)).toBeVisible()
  await f.page.keyboard.press('Enter')
  await expect(f.boardPanel()).toBeVisible()
  await expect(f.page.locator('[data-dock-panel-id],[data-window-title]').getByText('Launch',{exact:true}).first()).toBeVisible()
})

test('T-E-26.2.05 Show uses the agent side pane after the original window closes',async({boardFixture:f})=>{
  const {source}=await closeSource(f)
  await f.page.evaluate(id=>window.__cateE2E!.openChat(id,true),source.chatId)
  await f.app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler('dialog:confirmCloseCanvas')
    ipcMain.handle('dialog:confirmCloseCanvas',()=> 'close')
  })
  await f.page.evaluate(()=>{for(const id of window.__cateE2E!.panelIdsOfType('canvas'))window.__cateE2E!.closePanel(id)})
  await expect(f.page.locator('[data-canvas-container]')).toHaveCount(0)
  const host=await f.page.evaluate(id=>window.__cateE2E!.chatList().find(c=>c.id===id)?.hostPanelId,source.chatId)
  expect(host).toBeTruthy()
  const stack=f.page.locator('[data-dock-stack-id]').filter({has:f.page.locator(`[data-dock-panel-id="${host}"]`)})
  await stack.getByRole('button',{name:'Show',exact:true}).click()
  const archived=stack.locator('[data-attached-chat]')
  await expect(archived).toContainText('This is an archived quick chat.')
  await expect(f.page.locator('[data-quick-floating]')).toHaveCount(0)
  await expect(f.page.locator('[data-quick-line]')).toHaveCount(0)
  await archived.getByRole('button',{name:'Open Launch'}).click()
  await expect(f.boardPanel()).toBeVisible()
  await expect(f.page.locator('[data-dock-panel-id],[data-window-title]').getByText('Launch',{exact:true}).first()).toBeVisible()
})

// T-E-26.2.10 to T-E-26.2.14 guard the Phase 26 gap fixes in closing and reading back a report
// (Agent UI Redesign Gaps.md): GAP-028 and GAP-033 for an ordinary question,
// GAP-028 and GAP-032 for a blocked ask, GAP-035 and GAP-036 for the order read back,
// GAP-037 and GAP-038 for the line left after Continue.
test('T-E-26.2.10 the header closes a report waiting on an ordinary question as unfinished, even after a lead-in sentence, and Show reads the question as not answered',async({boardFixture:f})=>{
  const {panel,source}=await report(f,'Ask before filing')

  await test.step('the report waits on its question after a lead-in, the narrative inside the form',async()=>{
    await expect(panel.getByText('Flight',{exact:true})).toBeVisible()
    await expect(panel).toContainText(/I found two teams that fit\.[\s\S]*The agent is asking[\s\S]*Both are free this week\.[\s\S]*Which team\?/)
  })

  await test.step('closing it from the header reads as unfinished',async()=>{
    const close=panel.getByRole('button',{name:'Close quick chat',exact:true})
    await expect(close).toBeEnabled()
    await close.click()
    await expect(panel).toHaveCount(0)
    await expect(source.surface).toContainText('Closed before it finished')
    await expect(source.surface).not.toContainText("Couldn't do it")
  })

  await test.step('Show reads the question as closed before answering, with no error line',async()=>{
    await source.surface.getByRole('button',{name:'Show',exact:true}).click()
    await expect(panel).toContainText('This is an archived quick chat.')
    await expect(panel).toContainText('Not answered')
    await expect(panel).toContainText('You closed the chat before answering.')
    await expect(panel).not.toContainText('You skipped these')
    await expect(panel).not.toContainText('This operation was aborted')
  })

  await test.step('Show keeps the lead-in and the narrative before the question, in the order they were written',async()=>{
    await expect(panel).toContainText(/I found two teams that fit\.[\s\S]*Both are free this week\.[\s\S]*Which team\?[\s\S]*Not answered/)
  })
})

test('T-E-26.2.14 a quick chat closed while asking after Continue reads its question back as not answered',async({boardFixture:f})=>{
  const {panel,source}=await report(f,'Ask before filing')

  await test.step('Continue moves the waiting question into the chat layout, after its lead-in and narrative',async()=>{
    await expect(panel.getByText('Flight',{exact:true})).toBeVisible()
    await panel.getByRole('button',{name:'Continue in a quick chat',exact:true}).click()
    await expect(panel.getByRole('textbox')).toBeVisible()
    await expect(panel.getByText('Which team?',{exact:true})).toBeVisible()
    await expect(panel).toContainText(/I found two teams that fit\.[\s\S]*Both are free this week\.[\s\S]*Which team\?/)
  })

  await test.step('closing it from the header reads as unfinished',async()=>{
    await panel.getByRole('button',{name:'Close quick chat',exact:true}).click()
    await expect(panel).toHaveCount(0)
    await expect(source.surface).toContainText('Closed before it finished')
  })

  await test.step('Show reads the question as closed before answering, with no error line',async()=>{
    await source.surface.getByRole('button',{name:'Show',exact:true}).click()
    await expect(panel).toContainText('This is an archived quick chat.')
    await expect(panel).toContainText('Not answered')
    await expect(panel).toContainText('You closed the chat before answering.')
    await expect(panel).not.toContainText('This operation was aborted')
  })

  await test.step('Show keeps the lead-in and the narrative before the question, in the order they were written',async()=>{
    await expect(panel).toContainText(/I found two teams that fit\.[\s\S]*Both are free this week\.[\s\S]*Which team\?[\s\S]*Not answered/)
  })
})

test('T-E-26.2.11 closing a report asking for an alternative preserves its reason, and Show reads it back before the question',async({boardFixture:f})=>{
  const {panel,source}=await report(f,'Use a missing board')

  await test.step('the open report gives its reason once, before the form',async()=>{
    await expect(panel.getByText('Create one',{exact:true})).toBeVisible()
    await expect(panel.getByText('There is no sticky board.',{exact:true})).toHaveCount(1)
    await expect(panel).toContainText(/There is no sticky board\.[\s\S]*The agent is asking[\s\S]*Where instead\?/)
  })

  await test.step('closing it keeps the reason on the after-Close line',async()=>{
    await panel.getByRole('button',{name:'Close quick chat',exact:true}).click()
    await expect(panel).toHaveCount(0)
    await expect(source.surface).toContainText("Couldn't do it: There is no sticky board.")
  })

  await test.step('Show reads the closed report back with the reason before its question, not answered',async()=>{
    await source.surface.getByRole('button',{name:'Show',exact:true}).click()
    await expect(panel).toContainText('This is an archived quick chat.')
    const reason=panel.getByText('There is no sticky board.',{exact:true})
    await expect(reason).toHaveCount(1)
    await expect(panel).toContainText(/There is no sticky board\.[\s\S]*Where instead\?/)
    await expect(panel).toContainText('You closed the chat before answering.')
    await expect(panel).not.toContainText('This operation was aborted')
  })
})

test('T-E-26.2.12 a couldn\'t-do-it report continued and answered in the chat leaves a line about what it did, and Show keeps the reply in the chat',async({boardFixture:f})=>{
  const {panel,source}=await report(f,'Use a missing board')
  // The report part of a quick chat; what follows Continue is drawn after it.
  const kept=panel.locator('[data-testid=quick-chat-report]')

  await test.step('Continue, then picking an alternative, lets the agent do the work in the chat',async()=>{
    await expect(panel.getByText('Create one',{exact:true})).toBeVisible()
    await panel.getByRole('button',{name:'Continue in a quick chat',exact:true}).click()
    await expect(panel.getByRole('textbox')).toBeVisible()
    await panel.getByText('Create one',{exact:true}).click()
    await expect(panel).toContainText('Added the beacon to Launch.',{timeout:30000})
    await expect(kept).not.toContainText('Added the beacon to Launch.')
  })

  await test.step('closing it leaves a line about what the chat did',async()=>{
    await panel.getByRole('button',{name:'Close quick chat',exact:true}).click()
    await expect(panel).toHaveCount(0)
    await expect(source.surface).toContainText(/Added the beacon to Launch\.\s*·\s*Show/)
    await expect(source.surface).not.toContainText("Couldn't do it")
  })

  await test.step('Show reads the reply back in the chat, after the report and its reason',async()=>{
    await source.surface.getByRole('button',{name:'Show',exact:true}).click()
    await expect(panel).toContainText('This is an archived quick chat.')
    await expect(panel).toContainText(/There is no sticky board\.[\s\S]*Where instead\?[\s\S]*Added the beacon to Launch\./)
    await expect(panel.getByText('There is no sticky board.',{exact:true})).toHaveCount(1)
    await expect(kept).not.toContainText('Added the beacon to Launch.')
  })
})

test('T-E-26.2.13 a report continued and answered in the chat leaves a line about what it did, not its lead-in',async({boardFixture:f})=>{
  const {panel,source}=await report(f,'Ask before filing')
  // The report part of a quick chat; what follows Continue is drawn after it.
  const kept=panel.locator('[data-testid=quick-chat-report]')

  await test.step('Continue, then picking a team, lets the agent do the work in the chat',async()=>{
    await expect(panel.getByText('Flight',{exact:true})).toBeVisible()
    await panel.getByRole('button',{name:'Continue in a quick chat',exact:true}).click()
    await expect(panel.getByRole('textbox')).toBeVisible()
    await panel.getByText('Flight',{exact:true}).click()
    await expect(panel).toContainText('Added the beacon to Launch.',{timeout:30000})
  })

  await test.step('closing it leaves a line about what the chat did',async()=>{
    await panel.getByRole('button',{name:'Close quick chat',exact:true}).click()
    await expect(panel).toHaveCount(0)
    await expect(source.surface).toContainText(/Added the beacon to Launch\.\s*·\s*Show/)
    await expect(source.surface).not.toContainText('I found two teams that fit.')
  })

  await test.step('Show reads the reply back in the chat, after the report',async()=>{
    await source.surface.getByRole('button',{name:'Show',exact:true}).click()
    await expect(panel).toContainText('This is an archived quick chat.')
    await expect(panel).toContainText(/I found two teams that fit\.[\s\S]*Which team\?[\s\S]*Added the beacon to Launch\./)
    await expect(kept).not.toContainText('Added the beacon to Launch.')
  })
})
