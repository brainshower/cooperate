// Passage replies — sending separately and dictating editable replies — Phase 26a (REQ-013)
// Test Plan: agent-ui-redesign §4.2
// Use two real drag selections with a scripted provider, or a fixture microphone and speech server.
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { expect, test } from '@playwright/test'
import { launchBoardFixture } from './fixtures/board'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { launchVoiceFixture } from './fixtures/voice-app'
import { focusPanel, openPiGate } from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'
import { selectPassage } from './fixtures/passage'

let close: (()=>Promise<void>)|undefined

test.afterEach(async()=>{await close?.();close=undefined})

test('T-E-26.1.08 Add marks a passage and Send now sends only the second reply',async()=>{
  const f=await launchBoardFixture()
  close=()=>f.close()
  await installFauxResponder(f,`context=>{
    const users=context.messages.filter(m=>m.role==='user')
    if(users.length===1)return fauxAssistantMessage('First passage.\\n\\nSecond passage.')
    const last=JSON.stringify(users.at(-1))
    return fauxAssistantMessage(last.includes('Second passage.') && last.includes('Send this') && !last.includes('Keep this') && !last.includes('First passage.')?'Only the second arrived.':'Unexpected reply.')
  }`)
  const {surface}=await startPiPanel(f,{x:380,y:60},'Please give two examples.')
  const toolbar=f.page.locator('[data-reply-toolbar]')
  const field=toolbar.getByPlaceholder('Add your reply')
  const card=surface.locator('[data-reply-card]')

  await test.step('queue the first reply',async()=>{
    await selectPassage(f.page,surface.getByText('First passage.',{exact:true}))
    await toolbar.getByRole('button',{name:'Reply',exact:true}).click()
    await expect(field).toBeVisible()
    await field.fill('Keep this')
    await toolbar.getByRole('button',{name:'Add to replies'}).click()
    await expect(card).toContainText('First passage.')
    await expect(surface.locator('[data-pi-transcript]')).toContainText('Reply 1')
  })

  await test.step('send the second separately',async()=>{
    await selectPassage(f.page,surface.getByText('Second passage.',{exact:true}))
    await toolbar.getByRole('button',{name:'Reply',exact:true}).click()
    await field.fill('Send this')
    await toolbar.getByRole('button',{name:'Send now'}).click()
    await expect(surface.getByText('Only the second arrived.')).toBeVisible({timeout:E2E_TIMEOUT_30000_MS})
    await expect(card).toHaveCount(1)
    await expect(card).toContainText('Keep this')
  })
})

test('T-E-26.1.09 Reply by voice starts dictation and leaves editable text after stopping',async()=>{
  const f=await launchVoiceFixture({transcript:'Please check the total'})
  close=()=>f.close()
  await openPiGate(f.app)
  const {panelId,nodeId}=await f.page.evaluate(()=>window.__cateE2E!.seedCateAgentChat({x:400,y:80},[
    {id:'a',type:'assistant',text:'A short summary.',streaming:false},
  ]))
  await bringNodeIntoView(f.page,nodeId,{x:360,y:100})
  await focusPanel(f.page,panelId)
  const toolbar=f.page.locator('[data-reply-toolbar]')

  await test.step('select and speak',async()=>{
    await selectPassage(f.page,f.page.getByText('A short summary.',{exact:true}))
    const button=toolbar.getByRole('button',{name:'Reply by voice'})
    await expect(button).toBeVisible()
    await button.click()
    await expect(toolbar.locator('[data-composer-dictation]')).toHaveAccessibleName(/Stop/)
    await expect.poll(()=>f.fake.messages.filter(Buffer.isBuffer).length).toBeGreaterThan(0)
  })

  await test.step('stop and edit the result',async()=>{
    await toolbar.locator('[data-composer-dictation]').click()
    const field=toolbar.getByPlaceholder('Add your reply')
    await expect(field).toHaveValue('Please check the total')
    await field.fill('Check again')
    await expect(field).toHaveValue('Check again')
  })
})
