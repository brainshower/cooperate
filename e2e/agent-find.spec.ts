// Agent Find — keyboard routing and highlights in a long conversation — Phase 26a (REQ-014)
// Test Plan: agent-ui-redesign §4.3
// A stored conversation and a separate editor in a fresh board workspace.
import { test, expect } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel } from './fixtures/faux-pi'
import { openFile } from './fixtures/context-app'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

async function arrange() {
  f=await launchBoardFixture()
  const {panelId}=await f.page.evaluate(()=>window.__cateE2E!.seedCateAgentChat({x:340,y:60},
    Array.from({length:60},(_,i)=>({type:'assistant' as const,id:String(i),text:i===2?'Basil and basil seeds':'Garden notes '+i,streaming:false}))))
  return focusPanel(f,panelId)
}

test('T-E-26.1.10 Find scrolls to an early match, shows its count and yellow highlight, and Escape clears both',async()=>{
  const host=await arrange()
  const early=host.getByText('Basil and basil seeds')
  const input=host.getByRole('textbox',{name:'Find in this chat'})

  await test.step('search from the end of the conversation',async()=>{
    await expect(host.getByText('Garden notes 59')).toBeInViewport()
    await expect(early).not.toBeInViewport()
    await host.locator('[data-pi-transcript]').press('ControlOrMeta+f')
    await expect(input).toBeFocused()
    await input.fill('basil')
    await expect(host.getByText('1 of 2')).toBeVisible()
    await expect(early).toBeInViewport()
    await expect.poll(() => early.evaluate(el => ({
      current: Array.from(CSS.highlights.get('chat-current') ?? [], range => range.toString()),
      others: CSS.highlights.get('chat-match')?.size,
      fill: getComputedStyle(el,'::highlight(chat-current)').backgroundColor,
    }))).toStrictEqual({current:['Basil'],others:1,fill:'rgb(250, 204, 21)'})
  })

  await test.step('close Find',async()=>{
    await input.press('Escape')
    await expect(input).toBeHidden()
    await expect.poll(() => f.page.evaluate(() => CSS.highlights.has('chat-current') || CSS.highlights.has('chat-match'))).toBe(false)
  })
})

test('T-E-26.1.11 the editor beside a chat keeps its own Find shortcut',async()=>{
  const host=await arrange()
  await expect(host.getByRole('button',{name:'Find in this chat'})).toBeVisible()
  const file=join(f.workspace,'notes.ts')
  await writeFile(file,'const quantity = 42')
  const {panelId}=await openFile(f.page,file,{x:1020,y:60})
  const editor=await focusPanel(f,panelId)
  // Monaco's editing surface and open find widget use these stable classes.
  await editor.locator('.monaco-editor').first().click()
  await f.page.keyboard.press('ControlOrMeta+f')
  await expect(editor.locator('.find-widget.visible')).toBeVisible()
  await expect(host.getByRole('textbox',{name:'Find in this chat'})).toHaveCount(0)
})
