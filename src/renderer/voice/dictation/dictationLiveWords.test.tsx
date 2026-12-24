// Voice Models Test Plan T-I-013 (the runtime's side), T-I-014 (what the page is sent), T-I-015: words as you speak in dictation —
// typed at the cursor while recording and settled by the final text, or shown in the pill when there
// is nowhere to type (Build Spec C-09, C-10); cancel takes them away. The recording and the cursor are
// stand-ins; the words arrive through the window's live-words store, as main's event puts them there.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import {DEFAULT_SETTINGS} from '../../../shared/types'
const fake=vi.hoisted(()=>({result:{transcript:'The final text.',service:'speech-server',model:'speech-model-small',audioMs:1000,finalizeMs:1} as unknown,
  target:null as unknown,insert:vi.fn(()=>true),
  live:{update:vi.fn((_words:unknown)=>true),finish:vi.fn((_text:string)=>true),clear:vi.fn()}}))
vi.mock('../../voice/recordingPipeline',()=>{
  class Fake {
    sessionId=crypto.randomUUID();settings={...DEFAULT_SETTINGS}
    start=async()=>{}
    finish=async(released:()=>void)=>{released();return fake.result}
    cancel=async()=>{};release=async()=>{}
  }
  return {SpeechRecording:function() {return new Fake()}}
})
vi.mock('../../voice/tones',()=>({playTone:vi.fn()}))
vi.mock('./target',()=>({captureDictationTarget:()=>fake.target,editableField:()=>false}))
vi.mock('./insert',()=>({insertDictation:fake.insert}))
vi.mock('./liveInsert',()=>({startLiveInsert:()=>fake.live}))
vi.mock('../../hooks/useShortcuts',()=>({computeTerminalHasFocus:()=>false}))
vi.mock('../../lib/editor/activeEditorRegistry',()=>({getActiveEditorSnapshot:()=>null}))
import {runVoiceAction,voiceController,useVoiceUIStore,closeDictation,retryDictation} from '../voiceRuntime'
import {useLiveWords} from '../liveWords'

const guestTarget=vi.fn(async(_request:unknown)=>true)
beforeEach(()=>{
  fake.target=null;fake.insert.mockReset().mockReturnValue(true)
  fake.live.update.mockReset().mockReturnValue(true);fake.live.finish.mockReset().mockReturnValue(true);fake.live.clear.mockReset()
  guestTarget.mockReset().mockResolvedValue(true)
  fake.result={transcript:'The final text.',service:'speech-server',model:'speech-model-small',audioMs:1000,finalizeMs:1}
  Object.defineProperty(window,'electronAPI',{configurable:true,value:{voiceLogTurn:vi.fn(async()=>{}),voiceGuestTarget:guestTarget}})
  vi.spyOn(document,'hasFocus').mockReturnValue(true)
  useVoiceUIStore.setState({text:'',error:null,empty:false,retrying:false,pendingDictations:[],pillWords:''})
  useLiveWords.setState({bySession:{}})
})
afterEach(async()=>{await voiceController.cancel();closeDictation();vi.restoreAllMocks()})

const sessionId=()=>{const state=voiceController.getSnapshot();if(state.kind!=='recording') throw new Error('not recording');return state.sessionId}
let seq=0
function say(settled:string,unsettled:string,id=sessionId()) {
  seq++
  useLiveWords.setState(state=>({bySession:{...state.bySession,[id]:{sessionId:id,seq,settled,unsettled}}}))
}

test('T-I-013 with a cursor the words are typed there, not in the pill, and the final text replaces them', async () => {
  fake.target={kind:'field',element:document.createElement('textarea'),start:0,end:0}
  await runVoiceAction('dictate')
  say('','first')
  say('first','second')
  expect(fake.live.update.mock.calls.map(([words])=>words)).toStrictEqual([{sessionId:expect.any(String),seq:expect.any(Number),settled:'',unsettled:'first'},
    expect.objectContaining({settled:'first',unsettled:'second'})])
  expect(useVoiceUIStore.getState().pillWords).toBe('')
  await runVoiceAction('dictate')
  expect(fake.live.finish).toHaveBeenCalledExactlyOnceWith('The final text.')
  expect(fake.insert).not.toHaveBeenCalled()
  expect(useVoiceUIStore.getState().text).toBe('')
})

test('T-I-015 with no cursor nothing is typed: the pill shows the latest words, and the pop-up gets the final text', async () => {
  await runVoiceAction('dictate')
  say('','first')
  expect(useVoiceUIStore.getState().pillWords).toBe('first')
  say('first words','and the latest')
  expect(useVoiceUIStore.getState().pillWords).toBe('first words and the latest')
  expect(fake.live.update).not.toHaveBeenCalled()
  fake.insert.mockReturnValue(false)
  await runVoiceAction('dictate')
  expect(useVoiceUIStore.getState().pillWords).toBe('')
  expect(useVoiceUIStore.getState().text).toBe('The final text.')
})

test('T-I-015 a box that goes away while speaking: typing stops and the pill takes over', async () => {
  fake.target={kind:'field',element:document.createElement('textarea'),start:0,end:0}
  await runVoiceAction('dictate')
  say('','first')
  fake.live.update.mockReturnValue(false)
  say('first','second')
  expect(useVoiceUIStore.getState().pillWords).toBe('first second')
  say('first second','third')
  expect(fake.live.update).toHaveBeenCalledTimes(2)
  fake.live.finish.mockReturnValue(false)
  await runVoiceAction('dictate')
  expect(useVoiceUIStore.getState().text).toBe('The final text.')
})

test('T-I-013 cancel takes the typed words away and empties the pill', async () => {
  fake.target={kind:'field',element:document.createElement('textarea'),start:0,end:0}
  await runVoiceAction('dictate')
  say('','spoken')
  await voiceController.cancel()
  expect(fake.live.clear).toHaveBeenCalledOnce()
  expect(fake.live.finish).not.toHaveBeenCalled()
  expect(useVoiceUIStore.getState().pillWords).toBe('')
})

test('T-I-013 an empty final text takes the typed words away', async () => {
  fake.target={kind:'field',element:document.createElement('textarea'),start:0,end:0}
  fake.result={transcript:'',service:'speech-server',model:'speech-model-small',audioMs:1000,finalizeMs:1}
  await runVoiceAction('dictate')
  say('','um')
  await runVoiceAction('dictate')
  expect(fake.live.clear).toHaveBeenCalledOnce()
  expect(fake.live.finish).not.toHaveBeenCalled()
})

test('T-I-013 a whole failure keeps the words for Retry; closing the pop-up takes them away', async () => {
  fake.target={kind:'field',element:document.createElement('textarea'),start:0,end:0}
  fake.result={kind:'network',service:'speech-server',reason:'Couldn\'t reach Speech box'}
  await runVoiceAction('dictate')
  say('','spoken')
  await runVoiceAction('dictate')
  expect(useVoiceUIStore.getState().error).not.toBeNull()
  expect(fake.live.clear).not.toHaveBeenCalled()
  closeDictation()
  expect(fake.live.clear).toHaveBeenCalledOnce()
})

// Plan §7 Decision 13b: Retry keeps the typed words until the retry's text replaces them; if the
// retry fails too, they stay until the pop-up closes.
test('T-I-013 Retry keeps the typed words and its text replaces them as one edit', async () => {
  fake.target={kind:'field',element:document.createElement('textarea'),start:0,end:0}
  fake.result={kind:'network',service:'speech-server',reason:'Couldn\'t reach Speech box'}
  const retry=vi.fn(async()=>({transcript:'The retried text.',service:'speech-server',model:'speech-model-small',audioMs:1000,finalizeMs:1}))
  Object.assign(window.electronAPI,{voiceRetry:retry})
  await runVoiceAction('dictate')
  say('','spoken')
  await runVoiceAction('dictate')
  expect(useVoiceUIStore.getState().error).not.toBeNull()
  await retryDictation()
  expect(retry).toHaveBeenCalledOnce()
  expect(fake.live.clear).not.toHaveBeenCalled()
  expect(fake.live.finish).toHaveBeenCalledExactlyOnceWith('The retried text.')
  expect(fake.insert).not.toHaveBeenCalled()
  expect(useVoiceUIStore.getState().error).toBeNull()
})

test('T-I-013 a Retry that fails again leaves the typed words until the pop-up closes', async () => {
  fake.target={kind:'field',element:document.createElement('textarea'),start:0,end:0}
  fake.result={kind:'network',service:'speech-server',reason:'Couldn\'t reach Speech box'}
  Object.assign(window.electronAPI,{voiceRetry:vi.fn(async()=>({kind:'network',service:'speech-server',reason:'Still unreachable'}))})
  await runVoiceAction('dictate')
  say('','spoken')
  await runVoiceAction('dictate')
  const first=useVoiceUIStore.getState().error
  await retryDictation()
  expect(useVoiceUIStore.getState().error).not.toBe(first)
  expect(useVoiceUIStore.getState().error?.failure.kind).toBe('network')
  expect(fake.live.clear).not.toHaveBeenCalled()
  expect(fake.live.finish).not.toHaveBeenCalled()
  closeDictation()
  expect(fake.live.clear).toHaveBeenCalledOnce()
})

test('T-I-014 a web page target: the words go to the guest\'s own script with the tail to tint, then the final text replaces them there', async () => {
  document.documentElement.style.setProperty('--voice-dictate',' #2dd4bf')
  await runVoiceAction('dictate',true,'guest','guest-target')
  say('','first')
  say('first','second')
  say('first second','')
  await vi.waitFor(()=>expect(guestTarget).toHaveBeenCalledWith({id:'guest-target',action:'live',text:'first second'}))
  await runVoiceAction('dictate',true,'guest','guest-target-2')
  document.documentElement.style.removeProperty('--voice-dictate')
  expect(guestTarget.mock.calls.map(([request])=>request)).toStrictEqual([
    {id:'guest-target',action:'retain'},
    {id:'guest-target',action:'live',text:'first',tail:5,tint:'#2dd4bf'},
    {id:'guest-target',action:'live',text:'first second',tail:6,tint:'#2dd4bf'},
    {id:'guest-target',action:'live',text:'first second'},
    {id:'guest-target-2',action:'retain'},
    {id:'guest-target-2',action:'release'},
    {id:'guest-target',action:'insert',text:'The final text.'},
  ])
  expect(useVoiceUIStore.getState().pillWords).toBe('')
})

test('words for a recording that isn\'t this dictation are not typed', async () => {
  fake.target={kind:'field',element:document.createElement('textarea'),start:0,end:0}
  await runVoiceAction('dictate')
  say('','not mine','another-session')
  expect(fake.live.update).not.toHaveBeenCalled()
  expect(useVoiceUIStore.getState().pillWords).toBe('')
})
