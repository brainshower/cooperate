import {test,expect} from '@playwright/test'
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {launchContextFixture,openFile,focusPanel,editorSelect,focusWindowOf} from './fixtures/context-app'
import {bringNodeIntoView} from './fixtures/electron-app'
import {voiceChord} from './fixtures/voice-app'
import {LiveBudget} from '../src/main/voice/__live__/liveBudget'

// Normal E2E runs discover this test but never contact a provider.
test.skip(process.env.CATE_LIVE_VOICE !== '1','Live voice requires explicit opt-in')
// One ledger for the whole gate command (REQ-009 c3): every test's app counts
// its requests into it inside the adapters, so the caps hold across the run —
// a full run is 2 Deepgram (T-A-003, T-A-004) and 2 brain (T-A-004). The
// global setup makes it once per command (e2e/voice-live.setup.ts), so a
// worker replaced after a failure keeps counting into the same ledger; a
// retry would spend the budget again, so this file never retries.
test.describe.configure({retries:0})
const LEDGER=process.env.CATE_LIVE_VOICE_LEDGER ?? ''
test.beforeAll(()=>{ if(!LEDGER) throw new Error('CATE_LIVE_VOICE=1 needs the command\'s ledger (CATE_LIVE_VOICE_LEDGER from the global setup)') })
test('T-A-003 (11.1) live Deepgram dictation inserts into Monaco as one undoable edit',async()=>{
  const key=process.env.DEEPGRAM_API_KEY
  if(!key) throw new Error('Missing Deepgram environment credential')
  const budget=new LiveBudget([key,process.env.GROQ_API_KEY ?? '',process.env.GOOGLE_API_KEY ?? ''],LEDGER)
  const f=await launchContextFixture({chromiumArgs:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${path.resolve(__dirname,'fixtures/voice/dictate.wav')}%noloop`],
    env:{CATE_LIVE_VOICE:'1',CATE_LIVE_VOICE_LEDGER:LEDGER,DEEPGRAM_API_KEY:key}})
  try {
    await f.app.evaluate(({ipcMain})=>{
      for(const channel of ['voice:micAccess','voice:requestMicAccess']) {ipcMain.removeHandler(channel);ipcMain.handle(channel,()=> 'granted')}
    })
    await focusWindowOf(f.app,f.page)
    const editor=await openFile(f.page,f.file('live-dictation.txt',''),{x:450,y:100})
    await bringNodeIntoView(f.page,editor.nodeId,{x:400,y:150});await focusPanel(f.page,editor.panelId)
    await editorSelect(f.page,editor.panelId,{line:1,column:1})
    budget.speech('deepgram',3500)
    await f.page.keyboard.press(voiceChord())
    await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
    await f.page.waitForTimeout(3300)
    await f.page.keyboard.press(voiceChord())
    await expect.poll(()=>f.page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId),{timeout:15000}).toMatch(/recording.*registered/i)
    expect(await f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(false)
    const transcript=await f.page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)
    await f.page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z')
    await expect.poll(()=>f.page.evaluate(id=>window.__cateE2E!.editorText(id),editor.panelId)).toBe('')
    console.log(budget.redact(`Deepgram editor transcript: ${transcript}`))
    console.log(budget.redact(JSON.stringify({requestsMade:budget.made().map(request=>`${request.kind}:${request.what}`)})))
  } catch(error) {throw new Error(budget.redact(error instanceof Error?error.message:String(error)))}
  finally {await f.close()}
  budget.assertWithin()
})

// ---- Stage 11.2-A -------------------------------------------------------------
import {readMapFiles} from './fixtures/map'
import {agentInput,card,makeMapThroughUi,messagesOf,micLive,turnLog,view,voiceChats} from './fixtures/voice-mode'

test('T-A-004 (11.2) live: a map node selected, ⌘⌃S with add-bugs.wav through Deepgram to the real voice model adds a child under the node',async()=>{
  test.setTimeout(240_000)
  const deepgram=process.env.DEEPGRAM_API_KEY,google=process.env.GOOGLE_API_KEY
  if(!deepgram || !google) throw new Error('Missing Deepgram or Google environment credential')
  // The gate command's one ledger; the adapters and the voice turn count into it (REQ-009 c3).
  const ledger=LEDGER
  const budget=new LiveBudget([deepgram,google,process.env.GROQ_API_KEY ?? ''],ledger)
  const f=await launchContextFixture({chromiumArgs:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${path.resolve(__dirname,'fixtures/voice/add-bugs.wav')}%noloop`],
    // Pi reads Google's key as GEMINI_API_KEY. Both keys live in this environment only.
    env:{CATE_LIVE_VOICE:'1',CATE_LIVE_VOICE_LEDGER:ledger,DEEPGRAM_API_KEY:deepgram,GEMINI_API_KEY:google}})
  const report:Record<string,unknown>={}
  let made='',within:ReturnType<typeof budget.made>=[]
  try {
    await f.app.evaluate(({ipcMain})=>{
      for(const channel of ['voice:micAccess','voice:requestMicAccess']) {ipcMain.removeHandler(channel);ipcMain.handle(channel,()=> 'granted')}
    })
    await f.page.evaluate(()=>window.electronAPI.workspaceConfigChange(window.__cateE2E!.selectedWorkspaceId(),{section:'voice',value:{keepLog:true}}))
    await focusWindowOf(f.app,f.page)
    const models=await f.page.evaluate(()=>window.electronAPI.agentListModels())
    const brain=models.find(model=>model.provider==='google' && model.id==='gemini-3.6-flash')
    expect(brain,'Gemini 3.6 Flash is connected').toBeTruthy()
    // The map as a user makes it — New map…, typed nodes, a click. No
    // participation is arranged: the voice agent acts with the human's access.
    const map=await makeMapThroughUi(f,'Q4 Launch Plan','Q4 Launch','Beta feedback triage')
    const beta=(await readMapFiles(map.folder)).nodes.find(node=>node.frontmatter.title==='Beta feedback triage')!.frontmatter.id as string
    await focusPanel(f.page,map.panelId)
    budget.speech('deepgram',2500);budget.brain()
    await f.page.keyboard.press(voiceChord('s'))
    await expect(card(f.page)).toBeVisible({timeout:15_000})
    await expect.poll(()=>micLive(f.page)).toBe(true)
    await f.page.waitForTimeout(3000)
    await f.page.keyboard.press(voiceChord('s'))
    await expect(card(f.page)).toHaveCount(0)
    expect(await micLive(f.page)).toBe(false)
    await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1,{timeout:90_000})
    const chat=(await voiceChats(f.page))[0]
    const messages=await messagesOf(f.page,chat.id)
    // The row is written after the turn settles.
    await expect.poll(()=>turnLog(f).then(rows=>rows.length),{timeout:10_000}).toBe(1)
    const [row]=await turnLog(f)
    const reply=[...messages].reverse().find(message=>message.type==='assistant' && message.text.trim()) as {text:string;usage?:unknown;model?:string}|undefined
    const tools=messages.filter(message=>message.type==='tool').map(message=>message.type==='tool'?{name:message.name,status:message.status}:null)
    Object.assign(report,{transcript:row?.transcript,timings:row?.timings,outcome:row?.outcome,model:row?.model,thinkingLevel:row?.thinkingLevel,
      tools,reply:reply?.text,usage:messages.flatMap(message=>message.type==='assistant' && message.usage?[message.usage]:[]),
      prompts:(await agentInput(f.app).catch(()=>[])).length})
    // What the service heard.
    // Deepgram hears the synthesized "bugs" as "buds" on some runs; the near-homophone is the service's hearing.
    expect(row.transcript.toLowerCase()).toMatch(/bu[gd]s/)
    expect(row.transcript.toLowerCase()).toMatch(/child|node/)
    // The agent acted on what was selected: a child under the node.
    expect(tools.filter(tool=>tool?.name==='map_apply' && tool.status==='success').length).toBeGreaterThanOrEqual(1)
    const nodes=(await readMapFiles(map.folder)).nodes.map(node=>node.frontmatter)
    const added=nodes.filter(node=>node.parent===beta)
    expect(added.length).toBeGreaterThanOrEqual(1)
    expect(String(added[0].title).toLowerCase()).toContain('bug')
    // The reply: at most two sentences, no markdown, and it names the node.
    expect(reply,'a reply').toBeTruthy()
    const text=reply!.text.trim()
    expect(text.split(/(?<=[.!?])\s+/).filter(Boolean).length).toBeLessThanOrEqual(2)
    expect(text).not.toMatch(/[*_`#]|^\s*[-•]\s|\n\s*\d+\.\s/m)
    expect(text.toLowerCase()).toContain('beta feedback triage')
    // The turn-log row.
    expect(row).toMatchObject({mode:'new',service:'deepgram',sttModel:'nova-3',model:'google/gemini-3.6-flash',contextSent:true,outcome:'finished',chatId:chat.id})
    expect(row.context?.path.at(-1)).toMatchObject({kind:'node',id:beta})
    // In the same turn, with no join request raised or approved.
    expect(tools.filter(tool=>tool?.name==='map_join')).toEqual([])
    expect(await f.page.evaluate(()=>window.electronAPI.interruptState().then(state=>state.pending.filter(record=>record.reason==='join-request').length))).toBe(0)
    expect(row.toolCalls?.some(call=>call.name==='map_apply' && call.outcome==='ok')).toBe(true)
    expect(JSON.stringify(row)).not.toContain(deepgram);expect(JSON.stringify(row)).not.toContain(google)
    // The summary's one-shot settles on its own; give it a moment to be counted.
    await f.page.waitForTimeout(8000)
    report.summary=(await voiceChats(f.page))[0].voice?.summary ?? null
  } catch(error) {
    throw new Error(budget.redact(error instanceof Error?error.message:String(error)))
  } finally {
    report.requests=budget.made().map(request=>`${request.kind}:${request.what}`)
    console.log(budget.redact(`T-A-004 ${JSON.stringify(report)}`))
    await f.close()
    try {made=readFileSync(ledger,'utf8')} catch {/* No request was made. */}
    within=budget.made()
  }
  // The budget holds whether or not the turn passed.
  expect(made.includes(deepgram) || made.includes(google),'the ledger holds no key').toBe(false)
  expect(within.filter(request=>request.kind==='deepgram').length).toBeLessThanOrEqual(2)
  expect(within.filter(request=>request.kind!=='brain').length).toBeLessThanOrEqual(4)
  expect(within.filter(request=>request.kind==='brain').length).toBeLessThanOrEqual(2)
})
