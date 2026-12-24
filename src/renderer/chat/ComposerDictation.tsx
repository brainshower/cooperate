import { Tooltip } from '../ui/Tooltip'
import React from 'react'
import { CircleNotch, Microphone, Stop } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { speechChainReady } from '../../shared/voice'
import { runVoiceAction, usePendingDictation, voiceController } from '../voice/voiceRuntime'

/** Dictation availability depends on speech setup, not the voice-agent model. */
export function ComposerDictation({ textareaRef, disabled }: { textareaRef: React.RefObject<HTMLTextAreaElement>; disabled: boolean }) {
  const t = useT()
  const chain = useSettingsStore(state => state.voiceSpeechChain)
  const [available, setAvailable] = React.useState(false)
  const [micBlocked, setMicBlocked] = React.useState(false)
  const state = React.useSyncExternalStore(voiceController.subscribe, voiceController.getSnapshot)
  const target = state.kind === 'recording' && state.mode === 'dictate' ? state.target?.target : null
  const recording = !!target && 'element' in target && target.element === textareaRef.current
  const pendingForField = usePendingDictation(textareaRef)
  const pending = pendingForField && !recording

  React.useEffect(() => {
    let live = true
    let sequence = 0
    const refresh = () => {
      const current = ++sequence
      if (!window.electronAPI?.voiceKeyStatus || !window.electronAPI?.voiceMicAccess) { setAvailable(false); return }
      void Promise.all([window.electronAPI.voiceKeyStatus(), window.electronAPI.voiceMicAccess()]).then(([keys, mic]) => {
        if (live && current === sequence) {
          const blocked = mic === 'denied' || mic === 'restricted'
          setMicBlocked(blocked)
          setAvailable(speechChainReady(chain, keys) && !blocked)
        }
      }).catch(() => { if (live && current === sequence) setAvailable(false) })
    }
    refresh()
    const offKeys = window.electronAPI?.onVoiceKeyStatusChanged?.(refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = micBlocked ? window.setInterval(refresh, 1500) : undefined
    return () => { live = false; offKeys?.(); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); window.clearInterval(timer) }
  }, [chain, micBlocked])

  if (!available && !recording && !pending) return null
  const label = t(recording ? 'chat:replies.stopPromptDictation' : pending ? 'context:dictation.pill.transcribing' : 'chat:replies.dictate')
  return <Tooltip label={label} action={recording || pending ? undefined : 'dictate'}><button type="button" data-composer-dictation aria-label={label}
    disabled={disabled || pending || (state.kind !== 'idle' && !recording)}
    onMouseDown={event => event.preventDefault()}
    onClick={() => { textareaRef.current?.focus({ preventScroll: true }); void runVoiceAction('dictate') }}
    className={`w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full text-secondary hover:text-primary hover:bg-hover-strong ${pending ? '' : 'disabled:opacity-30'} ${recording ? 'bg-hover-strong text-primary' : ''}`}>
    {recording ? <Stop size={13} weight="fill" /> : pending ? <CircleNotch size={16} className="motion-safe:animate-spin" aria-hidden /> : <Microphone size={16} />}
  </button></Tooltip>
}
