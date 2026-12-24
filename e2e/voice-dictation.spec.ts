import { test,expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { launchVoiceFixture,startDictation,stopDictation,ptyWrites,voiceChord } from './fixtures/voice-app'
import { openFile,editorSelect,focusPanel,openPiGate,detachToWindow,focusWindowOf } from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'
let f:Awaited<ReturnType<typeof launchVoiceFixture>>
/** The board fixture's terminal (f.terminal is its node id). */
const terminalPanel=()=>f.page.evaluate(id=>window.__cateE2E!.nodes().find(node=>node.id===id)!.panelId,f.terminal)
test.beforeEach(async()=>{f=await launchVoiceFixture()})
test.afterEach(async()=>{await f?.close()})
test('T-E-009 T-E-010 T-E-014 editor dictation preserves focus, inserts once, undoes once and logs the turn',async()=>{
  await f.page.evaluate(()=>window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId:window.__cateE2E!.selectedWorkspaceId(), section: 'voice' }))
  await expect(f.page.getByRole('button',{name:'Open log',exact:true})).toBeDisabled()
  await f.page.evaluate(()=>window.__cateE2E!.closeSettings())
  const editor=await openFile(f.page,f.file('dictation.txt','before '),{x:400,y:100})
  await bringNodeIntoView(f.page,editor.nodeId,{x:400,y:160})
  await focusPanel(f.page,editor.panelId)
  await editorSelect(f.page,editor.panelId,{line:1,column:8})
  await startDictation(f)
  expect(await f.page.evaluate(()=>!!document.activeElement?.closest('.monaco-editor'))).toBe(true)
  expect(await f.page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)).toBe('before ')
  await stopDictation(f)
  await expect.poll(()=>f.page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)).toBe('before testing one two three Cate voice')
  await expect(f.page.locator('.cate-dictation-inserted')).toBeVisible()
  await expect(f.page.locator('.cate-dictation-inserted')).toHaveCount(0,{timeout:3000})
  await f.page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z')
  await expect.poll(()=>f.page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)).toBe('before ')
  const log=path.join(f.workspace,'.cooperate/voice/turns.jsonl')
  // The row is written after the insert.
  const read=async()=>(await readFile(log,'utf8').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line))
  await expect.poll(async()=>(await read()).length).toBe(1)
  const rows=await read();expect(rows[0]).toMatchObject({mode:'dictate',outcome:'inserted',context:null,transcript:'testing one two three Cate voice'})
  await f.page.evaluate(()=>window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId:window.__cateE2E!.selectedWorkspaceId(), section: 'voice' }))
  await expect(f.page.getByRole('button',{name:'Open log',exact:true})).toBeEnabled()
  await f.page.getByRole('button',{name:'Open log',exact:true}).click()
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.editorPaths())).toContain(log)
})
test('T-E-012 terminal dictation uses a persistent copyable popup',async()=>{
  await focusPanel(f.page,await terminalPanel())
  const writes=await ptyWrites(f)
  const before=await f.page.evaluate(id=>window.__cateE2E!.terminalText(id),f.terminal)
  await startDictation(f);await stopDictation(f)
  const popup=f.page.getByTestId('dictation-popup')
  await expect(popup).toContainText('testing one two three Cate voice')
  expect(await ptyWrites(f)).toEqual(writes)
  expect(await f.page.evaluate(id=>window.__cateE2E!.terminalText(id),f.terminal)).toBe(before)
  await popup.getByRole('button',{name:'Copy text'}).click()
  await expect.poll(()=>f.app.evaluate(({clipboard})=>clipboard.readText())).toBe('testing one two three Cate voice')
  await expect(popup).toBeVisible()
  await popup.getByRole('button',{name:'Close dictation'}).click();await expect(popup).toHaveCount(0)
})

test('T-E-010 T-E-011 native card and Pi fields retain the original target and one undo',async()=>{
  const board=await f.create(),card=await f.add(board.id,'Dictation card')
  await f.showPanel();await f.boardPanel().locator(`[data-card-id="${card.id}"]`).click()
  const field=f.boardPanel().getByRole('textbox',{name:'Comment',exact:true})
  await field.click();await startDictation(f)
  await expect(field).toBeFocused()
  await stopDictation(f)
  await expect(field).toHaveValue('testing one two three Cate voice')
  await expect(field).toHaveClass(/cate-dictation-field/)
  await expect(field).not.toHaveClass(/cate-dictation-field/,{timeout:3000})
  await field.press(process.platform==='darwin'?'Meta+z':'Control+z');await expect(field).toHaveValue('')
  await openPiGate(f.app)
  const pi=await f.page.evaluate(()=>window.__cateE2E!.seedCateAgentChat({x:750,y:100},[]))
  await bringNodeIntoView(f.page,pi.nodeId,{x:400,y:150})
  await focusPanel(f.page,pi.panelId)
  const composer=f.page.locator(`[data-panel-host="${pi.panelId}"] textarea`).first()
  await composer.click();await startDictation(f)
  await stopDictation(f)
  await expect(composer).toHaveValue('testing one two three Cate voice')
  // The agent chat box rings its rounded box, not the bare textarea (Voice Models DGAP-017).
  const composerBox=f.page.locator(`[data-panel-host="${pi.panelId}"] [data-dictation-ring-host]`)
  await expect(composerBox).toHaveClass(/cate-dictation-field/)
  await expect(composerBox).not.toHaveClass(/cate-dictation-field/,{timeout:3000})
  await composer.press(process.platform==='darwin'?'Meta+z':'Control+z');await expect(composer).toHaveValue('')
  await composer.click();await startDictation(f)
  const editor=await openFile(f.page,f.file('other.txt','unchanged'),{x:1000,y:300})
  await focusPanel(f.page,editor.panelId);await editorSelect(f.page,editor.panelId,{line:1,column:1})
  await stopDictation(f)
  await expect(composer).toHaveValue('testing one two three Cate voice')
  expect(await f.page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)).toBe('unchanged')
})
test('T-E-013 failed service retries retained audio into the original field',async()=>{
  await openPiGate(f.app)
  const pi=await f.page.evaluate(()=>window.__cateE2E!.seedCateAgentChat({x:450,y:100},[]))
  await bringNodeIntoView(f.page,pi.nodeId,{x:400,y:150});await focusPanel(f.page,pi.panelId)
  const composer=f.page.locator(`[data-panel-host="${pi.panelId}"] textarea`).first()
  await f.page.evaluate(async()=>{
    await window.electronAPI.authSaveApiKey({ id: 'groq', key: 'fake-groq-key', skipCheck:true })
    await window.electronAPI.settingsSet('voiceSpeechChain',[{service:'groq'}])
    window.__cateE2E!.setVoiceSettings({voiceSpeechChain:[{service:'groq'}]})
  })
  f.fake.script.status=401
  await composer.click()
  // Groq buffers locally; there is no websocket audio to wait for.
  await f.page.keyboard.press(voiceChord())
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
  await f.page.waitForTimeout(350);await stopDictation(f)
  await expect(f.page.getByTestId('dictation-popup')).toContainText('Groq rejected the API key')
  await expect(composer).toHaveValue('')
  const sounds=await f.page.evaluate(()=>window.__cateE2E!.voiceSounds())
  f.fake.script.status=200
  await f.page.getByRole('button',{name:'Retry',exact:true}).click()
  await expect(composer).toHaveValue('testing one two three Cate voice')
  await expect(f.page.getByTestId('dictation-popup')).toHaveCount(0)
  expect(await f.page.evaluate(()=>window.__cateE2E!.voiceSounds())).toEqual(sounds)
  expect(f.fake.requests).toHaveLength(2)
})

test('T-E-009 detached editor records and inserts in its own window',async()=>{
  const editor=await openFile(f.page,f.file('detached.txt',''),{x:450,y:100})
  const page=await detachToWindow(f.app,f.page,editor.panelId)
  await focusWindowOf(f.app,page)
  await editorSelect(page,editor.panelId,{line:1,column:1})
  const dock={...f,page}
  await startDictation(dock)
  await expect(f.page.getByTestId('dictation-pill')).toHaveCount(0)
  await expect(page.getByTestId('dictation-pill')).toBeVisible()
  await stopDictation(dock)
  await expect.poll(()=>page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)).toBe('testing one two three Cate voice')
  await page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z')
  await expect.poll(()=>page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)).toBe('')
})

test('T-M-002 cold-start dictation exposes every service failure and recovers without a new recording',async()=>{
  await f.page.evaluate(async()=>{
    await window.electronAPI.authSaveApiKey({ id: 'groq', key: 'fake-groq-key', skipCheck:true })
    await window.electronAPI.settingsSet('voiceSpeechChain',[{service:'groq'}])
    window.__cateE2E!.setVoiceSettings({voiceSpeechChain:[{service:'groq'}]})
  })
  for(const failure of [{status:401,reason:'Groq rejected the API key'},{status:429,reason:'Groq is limiting requests right now'},
    {status:503,reason:"Groq couldn't transcribe this"},{networkError:true,reason:"Couldn't reach Groq"},{timeout:true,reason:"Groq didn't send a transcript"}]) {
    Object.assign(f.fake.script,{status:undefined,networkError:false,timeout:false},failure)
    await f.page.keyboard.press(voiceChord())
    await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
    await f.page.waitForTimeout(350);await f.page.keyboard.press(voiceChord())
    await expect(f.page.getByTestId('dictation-popup')).toContainText(failure.reason,{timeout:15000})
    expect(await f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(false)
    Object.assign(f.fake.script,{status:undefined,networkError:false,timeout:false})
    const sounds=await f.page.evaluate(()=>window.__cateE2E!.voiceSounds())
    await f.page.getByRole('button',{name:'Retry',exact:true}).click()
    await expect(f.page.getByTestId('dictation-popup')).toContainText('testing one two three Cate voice')
    expect(await f.page.evaluate(()=>window.__cateE2E!.voiceSounds())).toEqual(sounds)
    await f.page.getByRole('button',{name:'Close dictation'}).click()
  }
})

test('T-U-061 not set up and mic blocked fail on the key press with no start tone and no pill',async()=>{
  const pillSeen=()=>f.page.evaluate(()=>{
    const root=window as unknown as {__pillSeen?:boolean}
    root.__pillSeen=false
    new MutationObserver(()=>{if(document.querySelector('[data-testid="dictation-pill"]')) root.__pillSeen=true}).observe(document.body,{childList:true,subtree:true})
  })
  for(const setup of ['no-key','mic-denied']) {
    if(setup==='no-key') await f.page.evaluate(()=>window.electronAPI.voiceKeyClear({service:'deepgram'}))
    else {
      await f.page.evaluate(()=>window.electronAPI.voiceKeySet({id:'deepgram',key:'fixture-speech-key',skipCheck:true}))
      await f.app.evaluate(({ipcMain})=>{for(const channel of ['voice:micAccess','voice:requestMicAccess']) {ipcMain.removeHandler(channel);ipcMain.handle(channel,()=>'denied')}})
    }
    await pillSeen()
    const sounds=(await f.page.evaluate(()=>window.__cateE2E!.voiceSounds())).length
    await f.page.keyboard.press(voiceChord())
    const popup=f.page.getByTestId('dictation-popup')
    await expect(popup).toContainText(setup==='no-key'?'Dictation needs a speech service: a Deepgram or Groq key, or a model server with speech models.':'Microphone blocked')
    await expect(popup.getByRole('button',{name:setup==='no-key'?'Set up in Connections':'Mic settings'})).toBeVisible()
    expect((await f.page.evaluate(()=>window.__cateE2E!.voiceSounds())).slice(sounds)).toEqual(['failed'])
    expect(await f.page.evaluate(()=>(window as unknown as {__pillSeen:boolean}).__pillSeen)).toBe(false)
    expect(await f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(false)
    expect(await f.page.evaluate(()=>window.__cateE2E!.voiceState().kind)).toBe('idle')
    await popup.getByRole('button',{name:'Close dictation'}).click()
  }
})
test('T-U-060 a held dictation stays visible and copyable beside an earlier failure',async()=>{
  await focusPanel(f.page,await terminalPanel())
  f.fake.script.status=401
  // A rejected Deepgram handshake can fail before or after the mic goes live.
  await f.page.keyboard.press(voiceChord())
  const popup=f.page.getByTestId('dictation-popup')
  await expect.poll(async()=>await popup.count()>0 || await f.page.evaluate(()=>window.__cateE2E!.voiceState().kind==='recording'),{timeout:15000}).toBe(true)
  if(await f.page.evaluate(()=>window.__cateE2E!.voiceState().kind==='recording')) await f.page.keyboard.press(voiceChord())
  await expect(popup).toContainText('Deepgram rejected the API key',{timeout:15000})
  // The fake refuses the websocket upgrade for any set status, 200 included.
  f.fake.script.status=undefined
  await startDictation(f);await stopDictation(f)
  await expect(popup.locator('[data-dictation-text]')).toHaveText('testing one two three Cate voice')
  await expect(popup).toContainText('Deepgram rejected the API key')
  await expect(popup.getByRole('button',{name:'Retry',exact:true})).toBeVisible()
  await popup.getByRole('button',{name:'Copy text'}).click()
  await expect.poll(()=>f.app.evaluate(({clipboard})=>clipboard.readText())).toBe('testing one two three Cate voice')
})
