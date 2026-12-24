// Agent new chat — ranked starting points and editable picks — Phase 26a (REQ-016, REQ-017, REQ-021)
// Test Plan: agent-ui-redesign §4.5
// Each case opens a fresh canvas. The faux provider records the real model context.
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import type { BoardMutationResult } from '../src/shared/boards'

let f:BoardFixture

test.beforeEach(async()=>{ f=await launchBoardFixture() })

test.afterEach(async()=>{ await f?.close() })

async function newPanel() {
  const id=await f.page.evaluate(()=>window.__cateE2E!.createCateAgentPanel({x:900,y:40}))
  return focusPanel(f,id)
}

const contextFile=()=>path.join(f.userData,'.header-provider','faux-model-context.json')

test('T-E-26.1.13 a nearby map ranks above an in-flight card and two examples',{
  annotation:{type:'covers',description:'T-I-26.1.05, T-I-26.1.06'},
},async()=>{
  // Arrange real board, map and chat services over the fixture workspace.
  await installFauxResponder(f,"() => fauxAssistantMessage('Unexpected call')")
  await f.page.evaluate(async()=>{
    const api=window.__cateE2E!
    const workspaceId=api.selectedWorkspaceId()!
    const {board}=await window.electronAPI.boardOp({workspaceId,operation:'create',args:{name:'Launch'}}) as BoardMutationResult
    await window.electronAPI.boardOp({workspaceId,operation:'add',args:{board:board!.id,column:'In-flight',title:'Pricing'}})
    const {map}=await window.electronAPI.mapOp({workspaceId,operation:'create',args:{name:'Markets'}}) as {map:{id:string}}
    api.createRelationResource('map',{x:10,y:40},map.id)
  })
  // Act and assert the order once the index answers.
  const panel=await newPanel()
  await expect(panel.locator('[data-starter]')).toHaveText([
    'Keep working on the map Markets','Finish Pricing on Launch',
    /Gather the AI news/,/Build an extension/,
  ])
  const column = panel.locator('[data-question-composer]')
  const first = panel.locator('[data-starter]').first()
  const box = (await column.boundingBox())!
  const line = (await first.boundingBox())!
  expect(Math.abs(line.x - box.x)).toBeLessThan(2)
  expect(Math.abs(line.width - box.width)).toBeLessThan(2)
  await expect(readFile(contextFile())).rejects.toMatchObject({code:'ENOENT'})
})

test('T-E-26.1.14 picking a private chat shows its goal and sends only its last reply with the new request',{
  annotation:{type:'covers',description:'T-I-26.1.07'},
},async()=>{
  // Arrange a stored private conversation with distinct user and assistant text.
  await installFauxResponder(f,`context=>{
    const text=JSON.stringify(context.messages)
    if(!text.includes('ORIGINAL_REQUEST')) return fauxAssistantMessage('Follow-up received')
    if(!context.messages.some(m=>m.role==='toolResult')) return fauxAssistantMessage([{type:'text',text:'EARLIER_PRIVATE_NOTE'},fauxToolCall('set_goal',{goal:'Fix menus'},{id:'set'})])
    return fauxAssistantMessage('First result.\\nSecond result.\\nFinal result.')
  }`)
  const old=await startPiPanel(f,{x:10,y:40},'ORIGINAL_REQUEST')
  await expect(old.surface.getByText(/Final result\./).first()).toBeVisible({timeout:E2E_TIMEOUT_30000_MS})
  await f.page.evaluate(async({root,id})=>{
    const chats=await window.electronAPI.projectChatsLoad(root)
    await window.electronAPI.projectChatsSave(root,chats.map(c=>c.id===id?{...c,private:true,goal:'Fix menus'}:c),true)
  },{root:f.workspace,id:old.chatId})
  const panel=await newPanel()

  await test.step('Pick the goal and inspect the reply card',async()=>{
    const line=panel.locator('[data-starter]').first()
    await expect(line).toHaveText('Continue fixing menus')
    expect(await f.page.evaluate(async({root,id})=>(await window.electronAPI.projectChatsLoad(root)).find(chat=>chat.id===id)?.private,{root:f.workspace,id:old.chatId})).toBe(true)
    await line.click()
    await expect(panel.locator('[data-reply-card]')).toContainText('First result.')
    await expect(panel.getByRole('textbox',{name:'Reply 1'})).toHaveValue('Continue fixing menus')
  })

  await test.step('Send the reply and check the prompt captured by the provider',async()=>{
    await panel.getByText('Send 1 reply',{exact:true}).click()
    await expect(panel.getByText('Follow-up received')).toBeVisible({timeout:E2E_TIMEOUT_30000_MS})
    const context=JSON.parse(await readFile(contextFile(),'utf8'))
    const prompt=JSON.stringify(context)
    expect(prompt).toContain('First result.')
    expect(prompt).toContain('Final result.')
    expect(prompt).toContain('Continue fixing menus')
    expect(prompt).not.toContain('ORIGINAL_REQUEST')
    expect(prompt).not.toContain('EARLIER_PRIVATE_NOTE')
  })
})

test('T-E-26.1.15 choosing a map replaces the extension request and removes its mode',async()=>{
  await installFauxResponder(f,"() => fauxAssistantMessage('Unexpected call')")
  const panel=await newPanel()
  const chip=panel.getByRole('button',{name:'Remove Build an extension mode'})

  await test.step('Pick the extension example',async()=>{
    await panel.getByRole('button',{name:/Build an extension: a timer/}).click()
    await expect(chip).toBeVisible()
  })

  await test.step('Switch to the map example',async()=>{
    await panel.getByRole('button',{name:/Research how open-source/}).click()
    await expect(panel.getByRole('textbox').first()).toHaveValue(/^Research how open-source/)
    await expect(chip).toHaveCount(0)
  })
})

// T-E-26.1.23 and T-E-26.1.24 guard the keyboard focus and composer placement fixes (DGAP-014/015).
test('T-E-26.1.23 tabbing between starting points shows a keyboard focus ring', async () => {
  await installFauxResponder(f, "() => fauxAssistantMessage('Unused')")
  const panel = await newPanel()
  const points = panel.locator('[data-starter]')
  await points.first().focus()
  await f.page.keyboard.press('Tab')
  await expect(points.nth(1)).toBeFocused()
  await expect(points.nth(1)).not.toHaveCSS('box-shadow', 'none')
  await expect(points.first()).toHaveCSS('box-shadow', 'none')
})

test('T-E-26.1.24 the message box stays in place on first send with details hidden', async () => {
  await installFauxResponder(f, "() => fauxAssistantMessage('Received the message')")
  const panel = await newPanel()
  const input = panel.getByRole('textbox').first()
  await expect(panel.locator('[data-starter]').first()).toBeVisible()
  await input.fill('Hello')
  const before = (await input.boundingBox())!
  await input.press('Enter')
  await expect(panel.getByText('Received the message', { exact: true }).first()).toBeVisible()
  const after = (await input.boundingBox())!
  expect(Math.abs(before.y - after.y)).toBeLessThan(2)
})
