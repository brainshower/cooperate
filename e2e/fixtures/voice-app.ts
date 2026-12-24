import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launchContextFixture, focusWindowOf } from './context-app'
import { startVoiceFake, type SpeechScript } from './voiceFakes'
/** `deepgramKey: false` starts with no speech key saved; `env` adds to the app's environment
 *  (`GROQ_API_KEY: ''` keeps a Groq key in the person's environment out of the test). */
export async function launchVoiceFixture(script:SpeechScript={transcript:'testing one two three Cate voice'},options:{wav?:string;env?:Record<string,string>;deepgramKey?:boolean}={}) {
  const fake=await startVoiceFake(script)
  const f=await launchContextFixture({chromiumArgs:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${path.resolve(__dirname,'voice',options.wav ?? 'testing.wav')}`],env:{CATE_E2E_SPEECH_ENDPOINT:fake.endpoint,...options.env}})
  await f.app.evaluate(({ipcMain})=>{
    const root=globalThis as unknown as {__voicePtyWrites?:{terminalId:string;data:string}[];__voicePcmFrames?:number}
    root.__voicePtyWrites=[]
    root.__voicePcmFrames=0
    const handlers=(ipcMain as unknown as {_invokeHandlers:Map<string,(...args:unknown[])=>unknown>})._invokeHandlers
    const write=handlers.get('terminal:write')!
    ipcMain.removeHandler('terminal:write')
    ipcMain.handle('terminal:write',(event,terminalId:string,data:string)=>{
      root.__voicePtyWrites!.push({terminalId,data});return write(event,terminalId,data)
    })
    // Counts the PCM a window sends for a speech server in the chain (a signal that audio was captured).
    const pcm=handlers.get('voice:pcm')!
    ipcMain.removeHandler('voice:pcm')
    ipcMain.handle('voice:pcm',(event,request:unknown)=>{root.__voicePcmFrames!++;return pcm(event,request)})
    for(const channel of ['voice:micAccess','voice:requestMicAccess']) {ipcMain.removeHandler(channel);ipcMain.handle(channel,()=> 'granted')}
  })
  if(options.deepgramKey!==false) expect(await f.page.evaluate(()=>window.electronAPI.voiceKeySet({id:'deepgram',key:'fixture-speech-key',skipCheck:true})),
    'the fake speech key must be saved before using the Voice UI').toEqual({result:'saved'})
  await f.page.evaluate(async()=>{
    await window.electronAPI.workspaceConfigChange(window.__cateE2E!.selectedWorkspaceId(),{section:'voice',value:{keepLog:true}})
  })
  await focusWindowOf(f.app,f.page)
  return {...f,fake,close:async()=>{await f.close();await fake.close()}}
}
// Historical scenarios use s and x to name the new and continue gestures.
export const voiceChord=(key='a')=>`${process.platform==='darwin'?'Meta+Control':'Control+Alt'}+${key === 's' ? 'v' : key === 'x' ? 'Shift+v' : key}`
export async function startDictation(f:Awaited<ReturnType<typeof launchVoiceFixture>>) {
  await f.page.keyboard.press(voiceChord())
  await expect(f.page.getByTestId('dictation-pill')).toBeVisible()
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(true)
  await expect.poll(()=>f.fake.messages.filter(Buffer.isBuffer).length).toBeGreaterThan(0)
}
export async function stopDictation(f:Awaited<ReturnType<typeof launchVoiceFixture>>) {
  await f.page.keyboard.press(voiceChord())
  await expect(f.page.getByTestId('dictation-pill')).toHaveCount(0)
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceMicLive())).toBe(false)
  await expect.poll(()=>f.page.evaluate(()=>window.__cateE2E!.voiceState().kind)).toBe('idle')
}

export async function ptyWrites(f:Awaited<ReturnType<typeof launchVoiceFixture>>) {
  return f.app.evaluate(()=>[...((globalThis as unknown as {__voicePtyWrites:{terminalId:string;data:string}[]}).__voicePtyWrites)])
}

/** PCM frames the window has sent for a speech server so far. */
export async function pcmFrames(f:Awaited<ReturnType<typeof launchVoiceFixture>>) {
  return f.app.evaluate(()=>(globalThis as unknown as {__voicePcmFrames:number}).__voicePcmFrames)
}

/** A user's own model server as an AI-models Custom endpoint, saved directly (arrange only). */
export async function seedSpeechEndpoint(f:Awaited<ReturnType<typeof launchVoiceFixture>>,endpoint:{id:string;name:string;address:string;key?:string;speechModels:string[]}) {
  await f.page.evaluate(async({id,name,address,key,speechModels})=>{
    await window.electronAPI.agentCustomModelsSave({id,name,baseUrl:address,apiKey:key??'',models:[],speechModels})
  },endpoint)
  await expect.poll(async()=>(await f.page.evaluate(()=>window.electronAPI.voiceKeyStatus())).endpoints?.map(e=>e.id),
    'the endpoint must reach the speech status before Voice uses it').toContain(endpoint.id)
}

/** The speech chain, saved and shown in this window (arrange only). */
export async function setSpeechChain(f:Awaited<ReturnType<typeof launchVoiceFixture>>,chain:import('../../src/shared/voice').SpeechChainEntry[]) {
  await f.page.evaluate(async chain=>{
    await window.electronAPI.settingsSet('voiceSpeechChain',chain)
    window.__cateE2E!.setVoiceSettings({voiceSpeechChain:chain})
  },chain)
}

/** Adds a Custom endpoint through Connections → AI models, as a person does: name, address and
 *  key, then Save once the server has answered (connected, rejected, or not reached). */
export async function addEndpointInConnections(f:Awaited<ReturnType<typeof launchVoiceFixture>>,endpoint:{name:string;address:string;key?:string},answer:RegExp=/^Connected\./) {
  await test.step(`add the ${endpoint.name} endpoint in Connections`,async()=>{
    await f.page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'connections',anchor:'custom-endpoints'}))
    const section=f.page.locator('[data-anchor="custom-endpoints"]')
    await section.getByRole('button',{name:'Add',exact:true}).click()
    const form=section.locator('.connection-endpoint-form')
    await form.getByLabel('Name',{exact:true}).fill(endpoint.name)
    await form.getByLabel('Server address',{exact:true}).fill(endpoint.address)
    if(endpoint.key) await form.getByLabel('API key',{exact:true}).fill(endpoint.key)
    // Leaving a field looks the server up again; let that settle so Save doesn't move under the click.
    await f.page.keyboard.press('Tab')
    await expect(form.getByText('Asking the server for its models…',{exact:true})).toHaveCount(0,{timeout:15_000})
    await expect(form.locator('.connection-endpoint-found, [role="alert"], #endpoint-baseUrl-error').filter({hasText:answer})).toBeVisible({timeout:15_000})
    await form.getByRole('button',{name:'Save',exact:true}).click()
    await expect(section.locator('[data-endpoint-id]').filter({hasText:endpoint.name})).toBeVisible()
  },{box:true})
}
