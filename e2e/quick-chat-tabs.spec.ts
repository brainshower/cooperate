// Quick chat — choosing and resizing on a board without a canvas — Phase 26 (REQ-036)
// Test Plan: agent-ui-redesign §4.7
// A scratch board opens after the fixture's canvas is closed.
import { test, expect } from './fixtures/board-test'
import {installFauxResponder} from './fixtures/faux-pi'
import type { BoardMutationResult } from '../src/shared/boards'

test('T-E-26.2.04 two board chats share one resizable picker pane in tabs only',async({boardFixture})=>{
  const {app,page} = boardFixture
  await installFauxResponder(boardFixture, `ctx=>{
    if(ctx.messages.at(-1).role==='toolResult')return fauxAssistantMessage('Assignment recorded.')
    if(JSON.stringify(ctx.messages).includes('Assign a team'))return fauxAssistantMessage([
      fauxToolCall('ask_user',{questions:[{question:'Which team?',options:[{label:'Flight'},{label:'Ground'}]}]},{id:'assign'})
    ])
    return fauxAssistantMessage('Beacon orbit confirmed. '.repeat(12)+'Flight clear.')
  }`,25)
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler('dialog:confirmCloseCanvas')
    ipcMain.handle('dialog:confirmCloseCanvas',()=> 'close')
  })
  // Arrange: tabs only (the canvas closed), and a board opened from search.
  await page.evaluate(()=>{
    window.__cateE2E!.createDockEditor('center')
    for(const id of window.__cateE2E!.panelIdsOfType('canvas')) window.__cateE2E!.closePanel(id)
  })
  await page.evaluate(async()=>{
    const workspaceId = window.__cateE2E!.selectedWorkspaceId()!
    const result = await window.electronAPI.boardOp({workspaceId,operation:'create',args:{name:'Orbit', visibility:'workspace'}}) as BoardMutationResult
    await window.electronAPI.boardOp({workspaceId,operation:'add',args:{board:result.board!.id,title:'Launch orbital beacon'}})
    window.__cateE2E!.openWorkspaceSearch('orbital beacon')
  })
  const overlay = page.getByTestId('workspace-search-overlay')
  await overlay.getByRole('button',{name:'Ranked mode'}).click()
  await overlay.locator('[data-search-query]').press('Enter')
  await overlay.locator('[data-item-kind="card"] .ws-headline').dblclick()
  await expect(page.locator('[data-canvas-container]')).toHaveCount(0)
  await expect(boardFixture.boardPanel()).toBeVisible()
  const open = page.locator('[data-attach-chat]:visible')
  const pane = page.locator('[data-attached-chat]')
  const draft=pane.locator('textarea:visible').first()

  await test.step('Open two quick chats on the board tab: both share the side pane',async()=>{
    await open.click()
    await expect(pane).toBeVisible()
    await draft.fill('First draft')
    await open.click()
    await expect(draft).toHaveValue('')
    await draft.fill('Confirm flight')
    await pane.getByRole('button',{name:'Send',exact:true}).click()
  })

  await test.step('Switch between them with the drop-down: nothing floats and there is no line',async()=>{
    await pane.getByRole('button',{name:/1 of 2/}).click()
    await expect(pane.getByRole('option')).toHaveCount(2)
    await expect(pane.getByRole('option').first()).toContainText('Working')
    await pane.getByRole('option').last().click()
    await expect(pane.getByRole('button',{name:/2 of 2/})).toBeVisible()
    await expect(page.locator('[data-quick-line],[data-quick-floating]')).toHaveCount(0)
    await expect(draft).toHaveValue('First draft')
    await pane.getByRole('button',{name:/2 of 2/}).click()
    await expect(pane.getByRole('option').first()).toContainText('Done',{timeout:30000})
    await pane.getByRole('option').first().click()
    await expect(pane.getByText(/Flight clear/)).toBeVisible()
    await expect.soft(pane.locator('header [data-window-button]')).toHaveCSS('border-radius','8px')
    await expect.soft(pane.getByText(/Flight clear/)).toHaveCSS('line-height','24px')
  })

  await test.step('Resize the side pane from its separator',async()=>{
    const width = (await pane.boundingBox())!.width
    await page.getByRole('separator',{name:'Resize quick chat'}).press('ArrowLeft')
    await expect.poll(async()=> (await pane.boundingBox())!.width).toBeGreaterThan(width)
  })

  await test.step('Answer a question in the pane and read it back after the reply',async()=>{
    await draft.fill('Assign a team')
    await pane.getByRole('button',{name:'Send',exact:true}).click()
    await pane.getByText('Ground',{exact:true}).click()
    await expect(pane.getByText('Assignment recorded.')).toBeVisible()
    const answer = pane.locator('[data-ask-answers]')
    await expect(answer).toContainText('Which team?')
    await expect(answer.getByRole('radio',{name:'Ground'})).toBeChecked()
  })
})
