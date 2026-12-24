import { useEffect, useReducer, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { CircleNotch } from '@phosphor-icons/react'
import { IS_MAC } from '../../lib/platform'
import { MAC_CHROME_HEIGHT } from '../../shells/MacWindowChrome'
import { useUIStore } from '../../stores/uiStore'
import { voiceController,useVoiceUIStore,retryDictation,closeDictation,disposeVoiceRuntime } from '../voiceRuntime'
import { DictationPill } from './DictationPill'
import { DictationPopup } from './DictationPopup'
import './dictation.css'
import { useT } from '../../i18n'

const SLOW_DICTATION_MS = 3_000

export function DictationHost() {
  const t=useT()
  const state=useSyncExternalStore(voiceController.subscribe,voiceController.getSnapshot)
  const ui=useVoiceUIStore()
  const pendingSince = ui.pendingDictations[0]?.since
  const [, refreshProgress] = useReducer(count => count + 1, 0)
  useEffect(() => {
    if (pendingSince === undefined) return
    const remaining = pendingSince + SLOW_DICTATION_MS - Date.now()
    if (remaining <= 0) return
    const timer = window.setTimeout(refreshProgress, remaining)
    return () => window.clearTimeout(timer)
  }, [pendingSince])
  const progress = pendingSince === undefined ? '' : t(Date.now() - pendingSince >= SLOW_DICTATION_MS
    ? 'context:dictation.pill.stillTranscribing' : 'context:dictation.pill.transcribing')
  useEffect(()=>{
    const recordingKey=(event:KeyboardEvent)=>{
      if(event.key==='Escape' && voiceController.escape()) {event.preventDefault();event.stopImmediatePropagation()}
      if(event.key==='Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
        && !event.isComposing && event.keyCode!==229 && voiceController.getSnapshot().kind==='recording') {
        event.preventDefault();event.stopImmediatePropagation()
        if(!event.repeat) voiceController.send()
      }
    }
    const offEscape=window.electronAPI.onVoiceEscape?.(()=>voiceController.escape())
    const offSend=window.electronAPI.onVoiceSend?.(()=>voiceController.send())
    window.addEventListener('keydown',recordingKey,true)
    window.addEventListener('beforeunload',disposeVoiceRuntime)
    return ()=>{offEscape?.();offSend?.();window.removeEventListener('keydown',recordingKey,true);window.removeEventListener('beforeunload',disposeVoiceRuntime)}
  },[])
  // Dictation only. A voice-mode recording shows its card in the Voice view
  // (REQ-022); Escape cancels and Enter sends from here, whatever else is open.
  const recording=state.kind==='recording' && state.mode==='dictate'
  const visible = recording || ui.empty || ui.text || ui.error || ui.notice || progress
  return createPortal(<>
    <span className="sr-only" role="status">{progress}</span>
    {visible && <div className="dictation-host" style={{top:(IS_MAC?MAC_CHROME_HEIGHT:28)+12}}>
      {ui.notice && <div role="status" className="dictation-pill">{ui.notice}</div>}
      {(recording || ui.empty)&&<DictationPill empty={ui.empty} level={recording?state.level:0} seconds={recording?state.seconds:0} words={recording?ui.pillWords:''} onCancel={()=>void voiceController.cancel()}/>}
      {progress && <div className="dictation-pill is-processing" data-dictation-processing aria-hidden="true">
        <CircleNotch size={14} className="shrink-0 motion-safe:animate-spin" />
        <span>{progress}</span>
      </div>}
      {(ui.text || ui.error)&&<DictationPopup text={ui.text} error={ui.error?{
        reason:ui.error.failure.kind==='not-set-up'
          ?t('context:dictation.popup.notSetUp')
          :ui.error.failure.reason,
        micBlocked:ui.error.failure.kind==='mic-blocked',
        setup:['not-set-up','mic-blocked'].includes(ui.error.failure.kind),
      }:undefined}
        retrying={ui.retrying} onClose={closeDictation} onRetry={()=>void retryDictation()}
        onSettings={()=> {
          const kind = ui.error?.failure.kind
          if (kind === 'mic-blocked') void window.electronAPI.voiceOpenMicSettings()
          else useUIStore.getState().openSettings({
            screen: 'global',
            section: kind === 'not-set-up' ? 'connections' : 'voice',
            anchor: kind === 'not-set-up' ? 'voice' : undefined,
          })
        }}
        onCopy={text=>void window.electronAPI.terminalClipboardWrite(text)}/>}
    </div>}
  </>,document.body)
}
