// In this chat — media navigation from the slide-out — Phase 26a (REQ-015)
// Test Plan: agent-ui-redesign §4.4
// A synthetic captured frame near the beginning of a stored conversation.
import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel } from './fixtures/faux-pi'

let f: BoardFixture

test.afterEach(async()=>{await f?.close()})

test('T-E-26.1.12 Media jumps to a frame, outlines it and opens its image in a window',async()=>{
  f=await launchBoardFixture()
  const path=join(f.workspace,'frame.png')
  await writeFile(path,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64'))
  const {panelId,chatId}=await f.page.evaluate(path=>window.__cateE2E!.seedCateAgentChat({x:360,y:80},[
    {type:'tool',name:'media_frame',id:'frame',toolCallId:'capture',args:{path:'example.mov'},result:JSON.stringify({frames:[{time:2,timeLabel:'0:02',path},{time:7,timeLabel:'0:07',path}]}),status:'success'},
    ...Array.from({length:40},(_,i)=>({type:'assistant' as const,id:String(i),text:'Comment '+i,streaming:false})),
  ]),path)
  const host=await focusPanel(f,panelId)
  const pane=host.locator('[data-section="media"]')
  const frame=host.locator('[data-message-id="frame"] [data-frame-thumbnail]').nth(1)

  await test.step('jump to the captured frame',async()=>{
    const toggle=host.getByRole('button',{name:'In this chat',exact:true})
    await expect(toggle).toBeVisible()
    await toggle.click()
    await expect(pane).toContainText('Media')
    await expect(frame).not.toBeInViewport()
    await pane.getByRole('button',{name:'0:07'}).click()
    await expect(frame).toHaveAttribute('data-jump-highlight','true')
    await expect(frame).toBeInViewport()
  })

  await test.step('open the image',async()=>{
    await pane.getByRole('button',{name:'Open in its own window'}).nth(1).click()
    await expect(f.page.locator('[data-ghost-candidate]').first()).toBeVisible()
    await f.page.keyboard.press('Enter')
    await expect(f.page.locator('[data-image-viewer]')).toBeVisible()
  })

  await test.step('open a later inline diagram in a second image window',async()=>{
    await focusPanel(f,panelId)
    await f.page.evaluate(id=>{
      const api=window.__cateE2E!
      api.setCateAgentChatMessages(id,[...api.cateAgentChatMessages(id),
        {type:'assistant',id:'diagram',streaming:false,text:'```mermaid\ngraph LR\nA-->B\n```'},
      ])
    },chatId)
    await expect(pane.getByRole('button',{name:'Diagram'}).locator('img')).toBeVisible()
    await pane.getByRole('button',{name:'Open in its own window'}).nth(2).click()
    await expect(f.page.locator('[data-ghost-candidate]').first()).toBeVisible()
    await f.page.keyboard.press('Enter')
    await expect(f.page.locator('[data-image-viewer] img[alt="Diagram"]')).toBeVisible()
  })
})
