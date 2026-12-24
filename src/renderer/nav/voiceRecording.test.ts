// @vitest-environment jsdom
// Voice Chats in Nav REQ-010: what the nav knows of a running recording.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { voiceController } from '../voice/voiceRuntime'
import { useVoiceModeStore, type VoiceTurn } from '../../agent/renderer/voice/voiceStore'
import { recordingClock, useNavVoiceRecording, type NavVoiceRecording } from './voiceRecording'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let seen: NavVoiceRecording | null = null
function Probe() { seen = useNavVoiceRecording(); return null }
function read(state: Record<string, unknown>, turn: Partial<VoiceTurn> | null): NavVoiceRecording | null {
  vi.spyOn(voiceController, 'getSnapshot').mockReturnValue(state as never)
  useVoiceModeStore.setState({ recording: turn as VoiceTurn | null })
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(Probe)))
  act(() => root.unmount())
  return seen
}
afterEach(() => { vi.restoreAllMocks(); useVoiceModeStore.setState({ recording: null }) })

describe(useNavVoiceRecording, () => {
  it('T-U-1B.3.11 nothing while idle, nothing for a dictation, and nothing once the recording is over — sent and being transcribed, cancelled or failed', () => {
    expect(read({ kind: 'idle' }, null)).toBeNull()
    expect(read({ kind: 'recording', mode: 'dictate', seconds: 4 }, null)).toBeNull()
    // A dictation while an old voice turn is still in the store: still nothing.
    expect(read({ kind: 'recording', mode: 'dictate', seconds: 4 }, { acts: 'continue', chatId: 'c1' })).toBeNull()
    // Sent: the recorder is finalizing, then idle while the words are transcribed.
    expect(read({ kind: 'finalizing', mode: 'new' }, { acts: 'new', chatId: null })).toBeNull()
    expect(read({ kind: 'idle' }, { acts: 'continue', chatId: 'c1' })).toBeNull()
  })

  it('a new conversation\'s recording names no row; a continue recording names the conversation it lands in, with its seconds', () => {
    expect(read({ kind: 'recording', mode: 'new', seconds: 4 }, { acts: 'new', chatId: null })).toStrictEqual({ mode: 'new', chatId: null, seconds: 4 })
    expect(read({ kind: 'recording', mode: 'continue', seconds: 7 }, { acts: 'continue', chatId: 'c1' })).toStrictEqual({ mode: 'continue', chatId: 'c1', seconds: 7 })
  })

  it('the continue key with nothing to continue records a new conversation: it is shown as new', () => {
    expect(read({ kind: 'recording', mode: 'continue', seconds: 1 }, { acts: 'new', chatId: null })).toStrictEqual({ mode: 'new', chatId: null, seconds: 1 })
  })
})

describe(recordingClock, () => {
  it('reads m:ss, and never negative or fractional', () => {
    expect([0, 4, 59, 60, 61, 125, 600].map(recordingClock)).toStrictEqual(['0:00', '0:04', '0:59', '1:00', '1:01', '2:05', '10:00'])
    expect(recordingClock(-3)).toBe('0:00')
    expect(recordingClock(7.9)).toBe('0:07')
  })
})
