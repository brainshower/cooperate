import React,{act} from 'react'
import {createRoot} from 'react-dom/client'
import { expect, vi, test } from 'vitest'
const fake=vi.hoisted(()=>({recording:false,escape:vi.fn(),send:vi.fn(),idle:{kind:'idle'} as Record<string,unknown>,ui:{text:'',error:null,empty:false,retrying:false}}))
const progress=vi.hoisted(()=>({ pendingDictations:[] as Array<{sessionId:string;since:number}> }))
vi.mock('../voiceRuntime',()=>({
  voiceController:{subscribe:()=>()=>{},getSnapshot:()=>fake.idle,escape:()=>{fake.escape();return fake.recording},send:()=>{fake.send();return fake.idle.kind==='recording'},cancel:async()=>{}},
  useVoiceUIStore:()=>({...fake.ui,...progress}),retryDictation:async()=>{},closeDictation:()=>{},disposeVoiceRuntime:()=>{},
}))
import {DictationHost} from './DictationHost'
import {SpeechRecording} from '../recordingPipeline'
import {useUIStore} from '../../stores/uiStore'
import type {AppSettings} from '../../../shared/types'

test('replaces the recording UI with progress and announces a longer wait after three seconds',()=>{
  vi.useFakeTimers()
  Object.defineProperty(window,'electronAPI',{configurable:true,value:{}})
  const host=document.createElement('div');document.body.append(host)
  const root=createRoot(host)
  const render=()=>act(()=>root.render(<DictationHost/>))
  const indicator=()=>document.querySelector('[data-dictation-processing]')
  try {
    fake.idle={kind:'recording',mode:'dictate',level:0.2,seconds:2}
    render()
    expect(document.querySelector('[data-recording-dot]')).not.toBeNull()
    fake.idle={kind:'finalizing',mode:'dictate'}
    progress.pendingDictations=[{sessionId:'first',since:Date.now()}]
    render()
    expect(indicator()?.textContent).toBe('Turning speech into text…')
    expect(document.querySelector('.sr-only[role="status"]')?.textContent).toBe('Turning speech into text…')
    expect(document.querySelector('[data-recording-dot]')).toBeNull()
    act(()=>vi.advanceTimersByTime(2_999))
    expect(indicator()?.textContent).toBe('Turning speech into text…')
    act(()=>vi.advanceTimersByTime(1))
    expect(indicator()?.textContent).toBe('Still turning speech into text…')
    progress.pendingDictations=[]
    render()
    expect(indicator()).toBeNull()
  } finally {
    act(()=>root.unmount());host.remove();fake.idle={kind:'idle'};progress.pendingDictations=[];vi.useRealTimers()
  }
})
test('T-U-050 Escape during a recording is consumed: prevented, and seen by no later listener',()=>{
  Object.defineProperty(window,'electronAPI',{configurable:true,value:{}})
  const host=document.createElement('div');document.body.append(host)
  const root=createRoot(host);act(()=>root.render(<DictationHost/>))
  const later=vi.fn(),bubble=vi.fn()
  window.addEventListener('keydown',later,true);document.body.addEventListener('keydown',bubble)
  const press=()=>{const event=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});document.body.dispatchEvent(event);return event}
  fake.recording=true
  expect(press().defaultPrevented).toBe(true)
  expect(later).not.toHaveBeenCalled();expect(bubble).not.toHaveBeenCalled()
  fake.recording=false
  expect(press().defaultPrevented).toBe(false)
  expect(later).toHaveBeenCalledOnce();expect(bubble).toHaveBeenCalledOnce()
  window.removeEventListener('keydown',later,true);document.body.removeEventListener('keydown',bubble)
  act(()=>root.unmount());host.remove()
})
test('a voice-mode recording shows no pill and no pop-up; a dictation recording shows the pill',()=>{
  Object.defineProperty(window,'electronAPI',{configurable:true,value:{}})
  const host=document.createElement('div');document.body.append(host)
  for(const mode of ['new','continue']) {
    fake.idle={kind:'recording',mode,sessionId:'s',startedAt:0,level:0.2,seconds:2}
    const root=createRoot(host);act(()=>root.render(<DictationHost/>))
    expect(document.querySelector('[data-testid="dictation-pill"]')).toBeNull()
    expect(document.querySelector('[data-testid="dictation-popup"]')).toBeNull()
    expect(document.querySelector('.dictation-host')).toBeNull()
    act(()=>root.unmount())
  }
  fake.idle={kind:'recording',mode:'dictate',sessionId:'s',startedAt:0,level:0.2,seconds:2}
  const root=createRoot(host);act(()=>root.render(<DictationHost/>))
  expect(document.querySelector('[data-testid="dictation-pill"]')!.textContent).toContain('Dictating')
  act(()=>root.unmount());host.remove();fake.idle={kind:'idle'}
})


test('Enter owns the key only during recording; modifiers, composition and inactive states reach the focused control',()=>{
  Object.defineProperty(window,'electronAPI',{configurable:true,value:{}})
  const host=document.createElement('div');document.body.append(host)
  const field=document.createElement('textarea');document.body.append(field);field.focus()
  const root=createRoot(host);act(()=>root.render(<DictationHost/>))
  const later=vi.fn(),control=vi.fn()
  window.addEventListener('keydown',later,true);field.addEventListener('keydown',control)
  const press=(extra:KeyboardEventInit={})=>{const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...extra});field.dispatchEvent(event);return event}
  try {
    for(const mode of ['new','continue','dictate']) {
      fake.idle={kind:'recording',mode}
      fake.send.mockClear();later.mockClear();control.mockClear()
      expect(press().defaultPrevented).toBe(true)
      expect(fake.send).toHaveBeenCalledOnce()
      expect(press({repeat:true}).defaultPrevented).toBe(true)
      expect(fake.send).toHaveBeenCalledOnce()
      expect(later).not.toHaveBeenCalled();expect(control).not.toHaveBeenCalled()
      for(const extra of [{shiftKey:true},{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true},{keyCode:229}]) {
        expect(press(extra).defaultPrevented).toBe(false)
      }
      expect(fake.send).toHaveBeenCalledOnce()
    }
    for(const kind of ['idle','finalizing']) {
      fake.idle={kind};fake.send.mockClear()
      expect(press().defaultPrevented).toBe(false)
      expect(fake.send).not.toHaveBeenCalled()
    }
  } finally {
    window.removeEventListener('keydown',later,true);field.removeEventListener('keydown',control)
    act(()=>root.unmount());host.remove();field.remove();fake.idle={kind:'idle'}
  }
})

test('guest send subscription sends through the controller and is cleaned up with keyboard listeners',()=>{
  let send!:()=>void
  const offSend=vi.fn(),offEscape=vi.fn()
  Object.defineProperty(window,'electronAPI',{configurable:true,value:{onVoiceSend:(callback:()=>void)=>{send=callback;return offSend},onVoiceEscape:()=>offEscape}})
  const host=document.createElement('div');document.body.append(host)
  const root=createRoot(host);act(()=>root.render(<DictationHost/>))
  fake.send.mockClear();send();expect(fake.send).toHaveBeenCalledOnce()
  act(()=>root.unmount());host.remove()
  expect(offSend).toHaveBeenCalledOnce();expect(offEscape).toHaveBeenCalledOnce()
  fake.idle={kind:'recording'};fake.send.mockClear()
  const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})
  document.body.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false);expect(fake.send).not.toHaveBeenCalled()
  fake.idle={kind:'idle'}
})

test('phase17 T-I-106 dictation with no speech key says so and opens Connections → Voice; ' +
  'with a key there is no notice', async () => {
  const voiceKeyStatus = vi.fn(async () => ({ deepgram: 'missing', groq: 'missing' }))
  const voiceOpenMicSettings = vi.fn()
  Object.defineProperty(window, 'electronAPI', { configurable: true,
    value: { voiceKeyStatus, voiceMicAccess: async () => 'granted', voiceOpenMicSettings } })
  const settings = { voiceSpeechChain: [{ service: 'deepgram' }] } as AppSettings
  const missing = await new SpeechRecording(settings, 'dictate').preflight()
  expect(missing?.kind).toBe('not-set-up')

  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  fake.ui = { text: '', error: { failure: missing }, empty: false, retrying: false } as never
  act(() => root.render(<DictationHost/>))
  const popup = document.querySelector<HTMLElement>('[data-testid="dictation-popup"]')!
  expect(popup.querySelector('.dictation-popup-body')!.textContent)
    .toBe('Dictation needs a speech service: a Deepgram or Groq key, or a model server with speech models.')
  const setUp = popup.querySelector<HTMLButtonElement>('.dictation-popup-footer button')!
  expect(setUp.textContent).toBe('Set up in Connections')
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  act(() => setUp.click())
  expect(useUIStore.getState().settingsTarget)
    .toStrictEqual({ screen: 'global', section: 'connections', anchor: 'voice' })
  expect(voiceOpenMicSettings).not.toHaveBeenCalled()

  // With the chosen service's key saved, the check passes and nothing is shown.
  voiceKeyStatus.mockResolvedValue({ deepgram: 'stored', groq: 'missing' })
  await expect(new SpeechRecording(settings, 'dictate').preflight()).resolves.toBeNull()
  fake.ui = { text: '', error: null, empty: false, retrying: false }
  act(() => root.render(<DictationHost/>))
  expect(document.querySelector('[data-testid="dictation-popup"]')).toBeNull()
  expect(document.body.textContent).not.toContain('needs a speech service')
  act(() => root.unmount()); host.remove()
  useUIStore.setState({ showSettings: false, settingsTarget: null })
})

test('phase17 dictation with the microphone blocked offers Mic settings, which opens the ' +
  'system microphone settings rather than Connections', async () => {
  const voiceOpenMicSettings = vi.fn()
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
    voiceKeyStatus: async () => ({ deepgram: 'stored', groq: 'missing' }),
    voiceMicAccess: async () => 'denied', voiceOpenMicSettings } })
  const settings = { voiceSpeechChain: [{ service: 'deepgram' }] } as AppSettings
  const blocked = await new SpeechRecording(settings, 'dictate').preflight()
  expect(blocked?.kind).toBe('mic-blocked')

  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  fake.ui = { text: '', error: { failure: blocked }, empty: false, retrying: false } as never
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  act(() => root.render(<DictationHost/>))
  const action = document.querySelector<HTMLButtonElement>(
    '[data-testid="dictation-popup"] .dictation-popup-footer button')!
  expect(action.textContent).toBe('Mic settings')
  act(() => action.click())
  expect(voiceOpenMicSettings).toHaveBeenCalledOnce()
  expect(useUIStore.getState().settingsTarget).toBeNull()
  expect(document.body.textContent).not.toContain('Set up in Connections')
  act(() => root.unmount()); host.remove()
  fake.ui = { text: '', error: null, empty: false, retrying: false }
})
