// What voice mode needs before it can record (REQ-019 c2): a usable entry in the
// speech chain, the microphone, and a model it may run.
import { useEffect } from 'react'
import { create } from 'zustand'
import type { AppSettings, CodingModelDescriptor, CodingThinkingLevel } from '../../../shared/types'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { resolveVoiceModel, voiceThinking } from '../../../renderer/voice/voiceModel'
import { speechChainReady } from '../../../shared/voice'

export type VoiceSetupState = 'loading' | 'ready' | 'no-key' | 'mic-blocked' | 'no-model'
export interface VoiceSetup {
  state: VoiceSetupState
  model: CodingModelDescriptor | null
  thinkingLevel: CodingThinkingLevel | null
}

const LOADING: VoiceSetup = { state: 'loading', model: null, thinkingLevel: null }

export async function readVoiceSetup(settings: Pick<AppSettings, 'voiceSpeechChain' | 'voiceModel'> = useSettingsStore.getState()): Promise<VoiceSetup> {
  const [keys, mic, models] = await Promise.all([
    window.electronAPI.voiceKeyStatus(), window.electronAPI.voiceMicAccess(),
    window.electronAPI.agentListModels().catch(() => [] as CodingModelDescriptor[]),
  ])
  const model = resolveVoiceModel(models, settings.voiceModel)
  const thinkingLevel = model ? voiceThinking(model).level : null
  const state: VoiceSetupState = !speechChainReady(settings.voiceSpeechChain, keys) ? 'no-key'
    : mic === 'denied' || mic === 'restricted' ? 'mic-blocked'
      : model ? 'ready' : 'no-model'
  return { state, model, thinkingLevel }
}

export const useVoiceSetupStore = create<{ setup: VoiceSetup }>(() => ({ setup: LOADING }))

let reading = 0
export async function refreshVoiceSetup(): Promise<VoiceSetup> {
  const turn = ++reading
  try {
    const setup = await readVoiceSetup()
    if (turn === reading) useVoiceSetupStore.setState({ setup })
    return setup
  } catch {
    return useVoiceSetupStore.getState().setup
  }
}

export function useVoiceSetup(): VoiceSetup {
  const setup = useVoiceSetupStore(state => state.setup)
  const chain = useSettingsStore(state => state.voiceSpeechChain)
  const model = useSettingsStore(state => state.voiceModel)
  useEffect(() => {
    void refreshVoiceSetup()
    const refresh = () => { void refreshVoiceSetup() }
    const offKeys = window.electronAPI.onVoiceKeyStatusChanged?.(refresh)
    const offAuth = window.electronAPI.onAuthChanged?.(refresh)
    // Microphone access is changed in System Settings, outside Cate.
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { offKeys?.(); offAuth?.(); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [chain, model])
  // GAP-027: macOS tells an app nothing when its microphone access changes,
  // and the window need not lose focus while the user changes it. While the
  // view shows "Microphone blocked", look again every moment.
  const blocked = setup.state === 'mic-blocked'
  useEffect(() => {
    if (!blocked) return
    const timer = setInterval(() => { void refreshVoiceSetup() }, MIC_RECHECK_MS)
    return () => clearInterval(timer)
  }, [blocked])
  return setup
}

/** How often a blocked microphone is looked at again. */
export const MIC_RECHECK_MS = 1500
