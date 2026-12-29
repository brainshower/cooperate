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

test('T-E-26.1.34 Find outlines the matched words in a Full width chat on a light theme', {
  annotation: { type: 'requirement', description: 'REQ-014: When Find selects a match in a Full width chat on a light theme, the outline shall surround the matched words.' },
}, async()=>{
  const host=await arrange()
  await f.page.evaluate(()=>window.__cateE2E!.setTheme('cooperate-light'))

  await test.step('choose Full width',async()=>{
    await host.getByTestId('agent-view-button').click()
    await f.page.getByTestId('agent-width-full').click()
    await f.page.keyboard.press('Escape')
  })

  await test.step('search for a word',async()=>{
    await host.getByTestId('pi-transcript').press('ControlOrMeta+f')
    await host.getByRole('textbox',{name:'Find in this chat'}).fill('basil')
    await expect(host.getByText('1 of 2')).toBeVisible()
  })

  // How far the outline is from the match, and whether the theme draws it.
  await expect.poll(()=>host.getByTestId('chat-find-ring').evaluate(ring=>{
    const [match]=[...CSS.highlights.get('chat-current')!] as Range[]
    const words=match.getBoundingClientRect()
    const box=ring.getBoundingClientRect()
    return {
      off:[box.left-words.left,box.top-words.top,box.right-words.right,box.bottom-words.bottom].map(px=>Math.abs(Math.round(px))),
      colour:getComputedStyle(ring).outlineColor,
    }
  })).toStrictEqual({off:[0,0,0,0],colour:'rgb(202, 138, 4)'})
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
