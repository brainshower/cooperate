// Voice keys — native dispatch, mode preservation, cancellation and Enter delivery — Phase 11.1–11.2 (REQ-010, REQ-011, REQ-018, REQ-019, REQ-023)
// Test Plan: voice-interface §4.2, §4.8
import {test,expect} from '@playwright/test'
import http from 'node:http'
import {launchVoiceFixture,voiceChord,ptyWrites} from './fixtures/voice-app'
import {agentInput,card,launchVoiceMode,selectNothing,turnLog,voiceChats} from './fixtures/voice-mode'
import {openFile,editorSelect,focusPanel,panelIdOfNode,guestPageHtml,clickIntoGuest} from './fixtures/context-app'
import {pressInGuest,guestEval,type Chord} from './fixtures/context'
function guestVoiceChord(key: string): Chord {
  const modifiers: Chord['modifiers'] = process.platform === 'darwin' ? ['meta', 'control'] : ['control', 'alt']
  if (key === 'x') modifiers.push('shift')
  return { key: key === 'a' ? 'a' : 'v', modifiers }
}
let f:Awaited<ReturnType<typeof launchVoiceFixture>>

// Voice mode records only once it has a model (REQ-019 c3): the faux one.
test.beforeEach(async()=>{f=await launchVoiceMode({script:{transcript:'testing one two three Cate voice'},wav:'testing.wav'})})

test.afterEach(async()=>{await f?.close()})

const count=()=>f.page.evaluate(()=>Object.values(window.__cateE2E!.voiceKeyDeliveries()).reduce((a,b)=>a+b,0))
async function cancel() {
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
  await f.page.keyboard.press('Escape')
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(false)
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceState().kind)).toBe('idle')
}

test('T-E-007 all three keys arrive exactly once from canvas, editor and terminal', { annotation: { type: 'requirement', description: 'REQ-001: The voice keys shall start one recording from the canvas, editor or terminal.' } }, async()=>{
  const editor=await openFile(f.page,f.file('keys.txt','unchanged'),{x:700,y:100})
  const surfaces = [
    async () => f.page.evaluate(() => { window.__cateE2E!.clearPanelFocus(); (document.activeElement as HTMLElement)?.blur() }),
    async () => { await focusPanel(f.page, editor.panelId); await editorSelect(f.page, editor.panelId, { line: 1, column: 2 }) },
    async () => { await focusPanel(f.page, await panelIdOfNode(f.page, f.terminal)); await f.page.locator(`[data-node-id="${f.terminal}"] .xterm-helper-textarea`).focus() },
  ]
  for (const focus of surfaces) {
    await focus()
    const writes=await ptyWrites(f)
    const before=await f.page.evaluate(id=>window.__cateE2E!.terminalText(id),f.terminal)
    for(const key of ['s','x','a']) {
      const initial=await count()
      await f.page.keyboard.press(voiceChord(key))
      await expect.poll(count).toBe(initial+1)
      await cancel();expect(await count()).toBe(initial+1)
    }
    expect(await ptyWrites(f)).toEqual(writes)
    expect(await f.page.evaluate(id=>window.__cateE2E!.terminalText(id),f.terminal)).toBe(before)
    expect(await f.page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)).toBe('unchanged')
  }
})

test('T-E-008 same-key and cross-key sends preserve the starting voice mode; Escape releases capture', { annotation: { type: 'requirement', description: 'REQ-001: The cross-key send gesture shall preserve the original recording mode.' } }, async()=>{
  test.setTimeout(180_000)
  await selectNothing(f.page)
  let turns=0
  for(const [start,stop,mode,shown] of [['s','s','new','new'],['x','x','continue','continue'],['s','x','new','new']]) {
    await f.page.keyboard.press(voiceChord(start))
    await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
    // INV-03: a live voice-mode mic always has the recording card on screen,
    // with the red dot, in the mode it started in. The interim pill is gone.
    await expect(card(f.page)).toBeVisible();await expect(card(f.page).locator('[data-recording-dot]')).toBeVisible()
    await expect(card(f.page)).toHaveAttribute('data-voice-mode',shown)
    await expect(f.page.getByTestId('dictation-pill')).toHaveCount(0)
    expect((await f.page.evaluate(()=>window.__cateE2E!.voiceState())).mode).toBe(mode)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- Hold the recording for a defined utterance duration before sending with the second key; duration is test input.
    await f.page.waitForTimeout(350)
    await f.page.keyboard.press(voiceChord(stop))
    await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceState().kind)).toBe('idle')
    await expect(card(f.page)).toHaveCount(0)
    expect(await f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(false)
    // Sent in the mode it started in, whichever voice key ended it.
    turns++
    await expect.poll(()=>turnLog(f).then(rows=>rows.length),{timeout:45_000}).toBe(turns)
  }
  const inputs=await agentInput(f.app),chats=await voiceChats(f.page)
  expect(inputs.map(input=>input.text)).toEqual(Array.from({length:3},()=>'testing one two three Cate voice'))
  // new, continue (the first conversation), new.
  expect(chats).toHaveLength(2)
  expect(inputs.map(input=>input.panelId)).toEqual([`cate-direct:${chats[0].id}`,`cate-direct:${chats[0].id}`,`cate-direct:${chats[1].id}`])
  expect((await turnLog(f)).map(row=>[row.mode,row.outcome])).toEqual([['new','finished'],['continue','finished'],['new','finished']])
  await f.page.keyboard.press(voiceChord('s'));await cancel()
  await expect(card(f.page)).toHaveCount(0)
  await expect(f.page.getByTestId('dictation-pill')).toHaveCount(0)
  await expect(f.page.getByTestId('dictation-popup')).toHaveCount(0)
})

test('T-E-007 hostile browser guests forward each voice key once and consume Escape', { annotation: { type: 'requirement', description: 'REQ-001: The guests shall forward each voice key once and consume Escape.' } }, async()=>{
  const server=http.createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(guestPageHtml(true))})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const url=`http://127.0.0.1:${(server.address() as {port:number}).port}/`
  try {
    const id=await f.page.evaluate(url=>window.__cateE2E!.createBrowser({x:700,y:100},url),url)
    await expect.poll(()=>f.page.evaluate(id=>window.__cateE2E!.browserReady(id),id),{timeout:30000}).toBe(true)
    await expect.poll(()=>f.app.evaluate(({webContents},url)=>webContents.getAllWebContents().some(w=>w.getURL().startsWith(url)),url)).toBe(true)
    for(const [key,action] of [['s','voiceNew'],['x','voiceContinue'],['a','dictate']]) {
      await clickIntoGuest(f.app,url)
      const before=await count()
      expect(await pressInGuest(f.app,url,guestVoiceChord(key))).toBe(true)
      await expect.poll(count).toBe(before+1)
      await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
      expect(await pressInGuest(f.app,url,{key:'Escape',modifiers:[]})).toBe(true)
      await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(false)
      expect((await f.page.evaluate(()=>window.__cateE2E!.voiceKeyDeliveries()))[`${action}:guest`]).toBe(1)
    }
  } finally {server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))}
})

// eslint-disable-next-line e2e/case-id -- Preserve the plan's immutable legacy Escape case ID; this running-app check supplements its unit coverage.
test('T-U-050 Escape during a recording cancels it and leaves the context readout open',async()=>{
  const editor=await openFile(f.page,f.file('escape.txt','some text'),{x:700,y:100})
  await focusPanel(f.page,editor.panelId);await editorSelect(f.page,editor.panelId,{line:1,column:2})
  await f.page.keyboard.press(voiceChord('e'))
  const readout=f.page.getByTestId('context-readout')
  await expect(readout).toBeVisible()
  await f.page.keyboard.press(voiceChord('a'))
  await expect(f.page.getByTestId('dictation-pill')).toBeVisible()
  await cancel()
  await expect(f.page.getByTestId('dictation-pill')).toHaveCount(0)
  await expect(readout).toBeVisible()
  await f.page.keyboard.press('Escape')
  await expect(readout).toHaveCount(0)
})


test('AUX-voice.enter-terminal Enter sends all three recording modes with terminal focus without writing to the PTY', { annotation: { type: 'requirement', description: 'REQ-001: The Enter key in a terminal shall send the recording without typing into the shell.' } }, async()=>{
  test.setTimeout(180_000)
  let turns=0
  for(const [key,mode] of [['s','new'],['x','continue'],['a','dictate']]) {
    await focusPanel(f.page,await panelIdOfNode(f.page,f.terminal))
    await f.page.locator(`[data-node-id="${f.terminal}"] .xterm-helper-textarea`).focus()
    const writes=await ptyWrites(f)
    const audioBefore=f.fake.messages.filter(Buffer.isBuffer).length
    await f.page.keyboard.press(voiceChord(key))
    await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
    await expect.poll(()=>f.fake.messages.filter(Buffer.isBuffer).length).toBeGreaterThan(audioBefore)
    await f.page.keyboard.press('Enter')
    await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceState().kind)).toBe('idle')
    expect(await f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(false)
    turns++
    await expect.poll(()=>turnLog(f).then(rows=>rows.length),{timeout:45_000}).toBe(turns)
    expect((await turnLog(f)).at(-1)).toMatchObject({mode,outcome:mode==='dictate'?'popup':'finished'})
    expect(await ptyWrites(f)).toEqual(writes)
  }
  const inputs=await agentInput(f.app)
  expect(inputs).toHaveLength(2)
  expect(inputs[0].text).toContain('testing one two three Cate voice')
  expect(inputs[0].text).toContain('<cate-context')
  expect(inputs[1].text.split('\n\n')[0]).toMatch(/^@context\[terminal:[^\]]+\] testing one two three Cate voice$/)
  expect(inputs[1].text).toContain('<cate-context')
  await expect(f.page.getByTestId('dictation-popup')).toContainText('testing one two three Cate voice')
})

test('AUX-voice.enter-browser Enter sends all three recording modes from a focused browser guest without reaching its page', { annotation: { type: 'requirement', description: 'REQ-001: The Enter key in a guest shall send the recording without reaching the page.' } }, async()=>{
  test.setTimeout(180_000)
  const server=http.createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<html><body><textarea autofocus></textarea><script>window.enterCount=0;window.addEventListener("keydown",e=>{if(e.key==="Enter")window.enterCount++},true)</script></body></html>')})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const url=`http://127.0.0.1:${(server.address() as {port:number}).port}/`
  try {
    const id=await f.page.evaluate(url=>window.__cateE2E!.createBrowser({x:700,y:100},url),url)
    await expect.poll(()=>f.page.evaluate(id=>window.__cateE2E!.browserReady(id),id),{timeout:30000}).toBe(true)
    let turns=0
    for(const [key,mode] of [['s','new'],['x','continue'],['a','dictate']]) {
      await clickIntoGuest(f.app,url)
      const audioBefore=f.fake.messages.filter(Buffer.isBuffer).length
      expect(await pressInGuest(f.app,url,guestVoiceChord(key))).toBe(true)
      await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
      await expect.poll(()=>f.fake.messages.filter(Buffer.isBuffer).length).toBeGreaterThan(audioBefore)
      expect(await pressInGuest(f.app,url,{key:'Enter',modifiers:[]})).toBe(true)
      await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceState().kind)).toBe('idle')
      turns++
      await expect.poll(()=>turnLog(f).then(rows=>rows.length),{timeout:45_000}).toBe(turns)
      expect((await turnLog(f)).at(-1)).toMatchObject({mode,outcome:mode==='dictate'?'popup':'finished'})
      expect(await guestEval(f.app,url,'window.enterCount')).toBe(0)
    }
  } finally {server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))}
})
