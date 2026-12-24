import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import {DEFAULT_SETTINGS} from '../../../shared/types'
const fake=vi.hoisted(()=>({result:{transcript:'dictated',service:'deepgram',model:'nova-3',audioMs:1000,finalizeMs:1} as unknown,startError:null as unknown,insert:vi.fn(()=>true),target:{kind:'fixture'},real:false}))
vi.mock('../../voice/recordingPipeline',async importActual=>{
  const actual=await importActual<typeof import('../recordingPipeline')>()
  class Fake {
    sessionId=crypto.randomUUID();settings={...DEFAULT_SETTINGS}
    start=async()=>{if(fake.startError) throw fake.startError}
    finish=async(released:()=>void)=>{released();return fake.result}
    cancel=async()=>{};release=async()=>{}
  }
  // `fake.real` runs the shipped pipeline, so setup tests see its tone and IPC order.
  return {SpeechRecording:function(settings:typeof DEFAULT_SETTINGS,mode:'dictate') {return fake.real?new actual.SpeechRecording(settings,mode):new Fake()}}
})
vi.mock('../../voice/tones',()=>({playTone:vi.fn()}))
vi.mock('./target',()=>({captureDictationTarget:()=>fake.target,editableField:()=>false}))
vi.mock('./insert',()=>({insertDictation:fake.insert}))
vi.mock('../../hooks/useShortcuts',()=>({computeTerminalHasFocus:()=>false}))
vi.mock('../../lib/editor/activeEditorRegistry',()=>({getActiveEditorSnapshot:()=>null}))
import {runVoiceAction,voiceController,useVoiceUIStore,retryDictation,closeDictation} from '../voiceRuntime'
import {playTone} from '../tones'
import {useAppStore} from '../../stores/appStore'
beforeEach(()=>{
 fake.startError=null;fake.real=false;vi.mocked(playTone).mockClear();fake.insert.mockReset().mockReturnValue(true)
 fake.result={transcript:'dictated',service:'deepgram',model:'nova-3',audioMs:1000,finalizeMs:1}
 Object.defineProperty(window,'electronAPI',{configurable:true,value:{voiceLogTurn:vi.fn(async()=>{}),voiceRetry:vi.fn(async()=>fake.result),voiceGuestTarget:vi.fn(async()=>true)}})
 vi.spyOn(document,'hasFocus').mockReturnValue(true)
 useVoiceUIStore.setState({text:'',error:null,empty:false,retrying:false,pendingDictations:[]})
})
afterEach(async()=>{await voiceController.cancel();closeDictation();vi.useRealTimers();vi.restoreAllMocks()})

test('keeps overlapping dictations pending until each delivers its own outcome', async () => {
 const firstField = document.createElement('textarea'), secondField = document.createElement('textarea')
 const originalTarget = fake.target
 const originalResult = fake.result
 const pending = () => useVoiceUIStore.getState().pendingDictations
 let first!: (outcome: unknown) => void, second!: (outcome: unknown) => void
 try {
  fake.target = {kind:'field', element:firstField} as typeof fake.target
  await runVoiceAction('dictate')
  fake.result = new Promise(resolve => { first = resolve })
  const stoppingFirst = runVoiceAction('dictate')
  expect(pending()).toMatchObject([{element:firstField}])

  fake.target = {kind:'field', element:secondField} as typeof fake.target
  await runVoiceAction('dictate')
  fake.result = new Promise(resolve => { second = resolve })
  const stoppingSecond = runVoiceAction('dictate')
  expect(pending()).toMatchObject([{element:firstField},{element:secondField}])

  first(originalResult)
  await stoppingFirst
  expect(fake.insert).toHaveBeenCalledWith(expect.objectContaining({element:firstField}), 'dictated')
  expect(pending()).toMatchObject([{element:secondField}])

  second({kind:'network',reason:'Offline'})
  await stoppingSecond
  expect(pending()).toStrictEqual([])
  expect(useVoiceUIStore.getState().error?.failure.kind).toBe('network')
 } finally {
  fake.target = originalTarget
 }
})
test.each([{name:'no key',keys:{deepgram:'missing',groq:'missing'},mic:'granted',failure:{kind:'not-set-up',reason:'Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models'}},
  {name:'mic denied',keys:{deepgram:'stored',groq:'missing'},mic:'denied',failure:{kind:'mic-blocked',reason:'Microphone blocked'}},
  {name:'mic restricted',keys:{deepgram:'stored',groq:'missing'},mic:'restricted',failure:{kind:'mic-blocked',reason:'Microphone blocked'}}])('T-U-061 setup failure never starts: no start tone, no recording state, failed tone once: $name',async({keys,mic,failure})=>{
 fake.real=true
 const api={voiceLogTurn:vi.fn(async()=>{}),voiceKeyStatus:vi.fn(async()=>keys),voiceMicAccess:vi.fn(async()=>mic),
   voiceRequestMicAccess:vi.fn(async()=>mic),voiceStart:vi.fn(async()=>null),voiceRelease:vi.fn(async()=>{})}
 Object.defineProperty(window,'electronAPI',{configurable:true,value:api})
 const getUserMedia=vi.fn();vi.stubGlobal('navigator',{...navigator,mediaDevices:{getUserMedia}})
 const states:string[]=[];const off=voiceController.subscribe(()=>states.push(voiceController.getSnapshot().kind))
 await runVoiceAction('dictate')
 off();vi.unstubAllGlobals()
 expect(states).not.toContain('recording');expect(voiceController.getSnapshot().kind).toBe('idle')
 expect(vi.mocked(playTone).mock.calls.map(call=>call[0])).toStrictEqual(['failed'])
 expect(api.voiceRequestMicAccess).not.toHaveBeenCalled();expect(api.voiceStart).not.toHaveBeenCalled();expect(getUserMedia).not.toHaveBeenCalled()
 expect(useVoiceUIStore.getState().error).toMatchObject({failure});expect(fake.insert).not.toHaveBeenCalled()
})
test('T-U-062 retry reuses retained audio and the original target even after focus moves',async()=>{
 fake.result={kind:'auth',service:'deepgram',reason:'Deepgram rejected the API key'}
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 const error=useVoiceUIStore.getState().error;expect(error?.failure.kind).toBe('auth')
 fake.result={transcript:'recovered',service:'deepgram',model:'nova-3',audioMs:1000,finalizeMs:1}
 const other=document.createElement('input');document.body.append(other);other.focus()
 const retry = retryDictation()
 expect(useVoiceUIStore.getState().pendingDictations).toMatchObject([{sessionId:error!.turn.sessionId}])
 await retry
 expect(useVoiceUIStore.getState().pendingDictations).toStrictEqual([])
 expect(window.electronAPI.voiceRetry).toHaveBeenCalledExactlyOnceWith({sessionId:error!.turn.sessionId})
 expect(fake.insert).toHaveBeenCalledWith(fake.target,'recovered')
 expect(useVoiceUIStore.getState().error).toBeNull();other.remove()
})
test('retry inserts into the guest captured on the first key, even when the stop key comes from a different guest',async()=>{
 fake.result={kind:'network',reason:'Offline'}
 await runVoiceAction('dictate',true,'guest','original')
 await runVoiceAction('dictate',true,'guest','other')
 expect(window.electronAPI.voiceGuestTarget).toHaveBeenCalledWith({id:'other',action:'release'})
 expect(window.electronAPI.voiceGuestTarget).not.toHaveBeenCalledWith({id:'original',action:'release'})
 fake.result={transcript:'recovered',service:'deepgram',model:'nova-3',audioMs:1000,finalizeMs:1}
 await retryDictation()
 expect(window.electronAPI.voiceGuestTarget).toHaveBeenLastCalledWith({id:'original',action:'insert',text:'recovered'})
 expect(fake.insert).not.toHaveBeenCalled()
 expect(useVoiceUIStore.getState().text).toBe('')
})
test('a guest edit that cannot be applied preserves the transcript alongside earlier fallback text',async()=>{
 useVoiceUIStore.setState({text:'earlier'})
 vi.mocked(window.electronAPI.voiceGuestTarget).mockImplementation(async request=>request.action!=='insert')
 await runVoiceAction('dictate',true,'guest','original')
 await runVoiceAction('dictate')
 expect(useVoiceUIStore.getState().text).toBe('earlier\n\ndictated')
 expect(fake.insert).not.toHaveBeenCalled()
})
test('keeps progress through guest insertion and clears it before turn logging finishes', async () => {
 const previousWorkspace = useAppStore.getState().selectedWorkspaceId
 useAppStore.setState({selectedWorkspaceId:'guest-workspace'})
 let finishInsert!: (inserted: boolean) => void, finishLog!: () => void
 const insertion = new Promise<boolean>(resolve => {finishInsert = resolve})
 const logging = new Promise<void>(resolve => {finishLog = resolve})
 vi.mocked(window.electronAPI.voiceGuestTarget).mockImplementation(request => request.action === 'insert' ? insertion : Promise.resolve(true))
 vi.mocked(window.electronAPI.voiceLogTurn).mockReturnValue(logging)
 await runVoiceAction('dictate',true,'guest','original')
 const stopped = runVoiceAction('dictate')
 try {
  await vi.waitFor(() => expect(window.electronAPI.voiceGuestTarget).toHaveBeenCalledWith({id:'original',action:'insert',text:'dictated'}))
  expect(useVoiceUIStore.getState().pendingDictations).toHaveLength(1)
  finishInsert(false)
  await vi.waitFor(() => expect(window.electronAPI.voiceLogTurn).toHaveBeenCalledOnce())
  expect(useVoiceUIStore.getState().pendingDictations).toStrictEqual([])
  expect(useVoiceUIStore.getState().text).toBe('dictated')
 } finally {
  finishInsert(false);finishLog();await stopped
  useAppStore.setState({selectedWorkspaceId:previousWorkspace})
 }
})
test('T-U-059 T-U-062 missing targets get a popup, cancellation inserts nothing, and empty feedback expires at 3 seconds',async()=>{
 fake.insert.mockReturnValue(false)
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 expect(useVoiceUIStore.getState().text).toBe('dictated')
 expect(useVoiceUIStore.getState().pendingDictations).toStrictEqual([])
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 expect(useVoiceUIStore.getState().text).toBe('dictated\n\ndictated')
 fake.insert.mockClear();await runVoiceAction('dictate');await voiceController.cancel();expect(fake.insert).not.toHaveBeenCalled()
 closeDictation();vi.useFakeTimers();fake.result={transcript:'',service:'deepgram',model:'nova-3',audioMs:1000,finalizeMs:1}
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 expect(useVoiceUIStore.getState().empty).toBe(true);expect(fake.insert).not.toHaveBeenCalled()
 expect(useVoiceUIStore.getState().pendingDictations).toStrictEqual([])
 await vi.advanceTimersByTimeAsync(2999);expect(useVoiceUIStore.getState().empty).toBe(true)
 await vi.advanceTimersByTimeAsync(1);expect(useVoiceUIStore.getState().empty).toBe(false)
})

test('T-U-062 an empty successful Retry clears the failure before releasing retained audio',async()=>{
 fake.result={kind:'auth',service:'deepgram',reason:'Deepgram rejected the API key'}
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 expect(useVoiceUIStore.getState().error).not.toBeNull()
 fake.result={transcript:'',service:'deepgram',model:'nova-3',audioMs:1000,finalizeMs:1}
 await retryDictation()
 expect(useVoiceUIStore.getState().error).toBeNull()
 expect(useVoiceUIStore.getState().empty).toBe(true)
})

test('T-U-060 T-U-062 a held dictation is kept beside an earlier failure, and a later success retires a setup failure',async()=>{
 fake.result={kind:'auth',service:'deepgram',reason:'Deepgram rejected the API key'}
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 const failure=useVoiceUIStore.getState().error;expect(failure?.failure.kind).toBe('auth')
 fake.insert.mockReturnValue(false);fake.result={transcript:'held',service:'deepgram',model:'nova-3',audioMs:1000,finalizeMs:1}
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 expect(useVoiceUIStore.getState()).toMatchObject({text:'held',error:failure})
 closeDictation();fake.startError={kind:'not-set-up',reason:'Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models'}
 await runVoiceAction('dictate')
 expect(useVoiceUIStore.getState().error?.failure.kind).toBe('not-set-up')
 fake.startError=null
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 expect(useVoiceUIStore.getState()).toMatchObject({text:'held',error:null})
})

test('T-U-059 a dictation that auto-stops on silence inserts into its original target',async()=>{
 vi.useFakeTimers()
 await runVoiceAction('dictate')
 expect(voiceController.getSnapshot().kind).toBe('recording')
 await vi.advanceTimersByTimeAsync(119_900);expect(fake.insert).not.toHaveBeenCalled()
 await vi.advanceTimersByTimeAsync(200)
 expect(fake.insert).toHaveBeenCalledExactlyOnceWith(fake.target,'dictated')
 expect(voiceController.getSnapshot().kind).toBe('idle');expect(useVoiceUIStore.getState().text).toBe('')
})
test('successful provider recovery inserts only the words, shows a brief notice, and logs the actual provider', async () => {
 const previousWorkspace=useAppStore.getState().selectedWorkspaceId
 useAppStore.setState({selectedWorkspaceId:'fallback-workspace'})
 try {
 vi.useFakeTimers()
 fake.result={transcript:'recovered',service:'groq',model:'whisper-large-v3-turbo',audioMs:1000,finalizeMs:1,attempts:[
  {id:'12345678-1234-1234-1234-123456789012',at:new Date().toISOString(),service:'deepgram',stage:'stream',durationMs:10,outcome:'failed',failure:'network'},
  {id:'12345678-1234-1234-1234-123456789013',at:new Date().toISOString(),service:'groq',stage:'transcription',durationMs:10,outcome:'success'},
 ]}
 await runVoiceAction('dictate');await runVoiceAction('dictate')
 expect(fake.insert).toHaveBeenCalledWith(fake.target,'recovered')
 expect(useVoiceUIStore.getState().notice).toBe('Used Groq after Deepgram failed')
 const call=vi.mocked(window.electronAPI.voiceLogTurn).mock.calls[0][0]
 expect(call.row).toMatchObject({service:'groq',sttModel:'whisper-large-v3-turbo',attempts:expect.any(Array)})
 await vi.advanceTimersByTimeAsync(5000)
 expect(useVoiceUIStore.getState().notice).toBeNull()
 } finally { useAppStore.setState({selectedWorkspaceId:previousWorkspace}) }
})
