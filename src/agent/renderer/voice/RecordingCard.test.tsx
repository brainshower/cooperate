import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../../../renderer/voice/tones', () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
import { barHeight, LEVEL_BARS, RecordingCard } from './RecordingCard'
import { click, envelope, render, seedVoice, stubVoiceElectron, voiceChat, WS, type Rendered } from './test-support/voiceFixtures'
import { useAppStore } from '../../../renderer/stores/appStore'
import { useUIStore } from '../../../renderer/stores/uiStore'
import { voiceController } from '../../../renderer/voice/voiceRuntime'
import { installVoiceConversations, recordingCardShown, voiceInternals } from './voiceConversations'
import { useVoiceSetupStore } from './voiceSetup'
import { useVoiceModeStore, type VoiceTurn } from './voiceStore'

let views: Rendered[] = []
afterEach(() => { views.forEach(view => view.unmount()); views = []; vi.useRealTimers() })

function card(props: Partial<Parameters<typeof RecordingCard>[0]> = {}) {
  const handlers = { onToggleInclude: vi.fn(), onSend: vi.fn(), onCancel: vi.fn() }
  const view = render(<RecordingCard acts="new" capture={envelope('node')} included level={0.05} seconds={6} sendKey="⌘⌃S" {...handlers} {...props} />)
  views.push(view)
  return { host: view.host, root: view.host.querySelector<HTMLElement>('[data-voice-card]')!, ...handlers }
}

it('T-U-079 new: "New conversation" in the new-mode colour, with the capture as a pill', () => {
  const { root } = card()
  expect(root.getAttribute('data-voice-mode')).toBe('new')
  expect(root.querySelector('[data-voice-mode-label]')!.textContent).toBe('New conversation')
  const pill = root.querySelector('[data-testid="context-pill"]')!
  expect(pill.getAttribute('data-attached')).toBe('true')
  expect(pill.textContent).toBe('nodeBeta feedback triage')
  expect(root.querySelector('[data-voice-include]')).toBeNull()
})

it('T-U-079 continue: "Continuing" in the continue-mode colour, with the capture as an include chip', () => {
  const { root, onToggleInclude } = card({ acts: 'continue', capture: envelope('card', 'Draft release notes'), included: false, sendKey: '⌘⌃X' })
  expect(root.getAttribute('data-voice-mode')).toBe('continue')
  expect(root.querySelector('[data-voice-mode-label]')!.textContent).toBe('Continuing')
  const chip = root.querySelector('[data-voice-include]')!
  expect(chip.getAttribute('data-included')).toBe('false')
  expect(chip.textContent).toBe('+cardDraft release notes')
  expect(root.querySelector('[data-testid="context-pill"]')).toBeNull()
  click(chip)
  expect(onToggleInclude).toHaveBeenCalledWith(true)
})

it('T-U-079 the red dot, fifteen level bars and a whole-second timer', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const { root } = card({ seconds: 61, level: 0.1 })
  expect(root.querySelectorAll('[data-recording-dot]')).toHaveLength(1)
  const bars = [...root.querySelectorAll<HTMLElement>('[data-voice-level-bar]')]
  expect(bars).toHaveLength(LEVEL_BARS)
  expect(bars).toHaveLength(15)
  expect(root.querySelector('[data-voice-timer]')!.textContent).toBe('1:01')
  // Newest on the right, one sample every 100 ms; bars run from 4 to 18 px.
  expect(bars.map(bar => bar.style.height)).toStrictEqual(Array.from({ length: 15 }, () => '4px'))
  act(() => { vi.advanceTimersByTime(100) })
  const after = [...root.querySelectorAll<HTMLElement>('[data-voice-level-bar]')].map(bar => bar.style.height)
  expect(after.slice(0, 14)).toStrictEqual(Array.from({ length: 14 }, () => '4px'))
  expect(after[14]).toBe(`${barHeight(0.1)}px`)
  expect(barHeight(0)).toBe(4)
  expect(barHeight(1)).toBe(18)
  expect(barHeight(0.1)).toBeGreaterThan(4)
  expect(barHeight(0.1)).toBeLessThanOrEqual(18)
})

it("T-U-079 Send carries the starting key's hint, Cancel carries Esc, and neither takes focus", () => {
  const input = document.createElement('input'); document.body.append(input); input.focus()
  const { root, onSend, onCancel } = card({ acts: 'continue', sendKey: '⌘⌃X' })
  const send = root.querySelector<HTMLButtonElement>('[data-voice-send]')!
  const cancel = root.querySelector<HTMLButtonElement>('[data-voice-cancel]')!
  expect(send.textContent).toBe('Send⌘⌃X')
  expect(send.querySelector('kbd')!.textContent).toBe('⌘⌃X')
  expect(cancel.textContent).toBe('CancelEsc')
  expect(cancel.querySelector('kbd')!.textContent).toBe('Esc')
  for (const button of [send, cancel]) {
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => { button.dispatchEvent(down) })
    expect(down.defaultPrevented).toBe(true)
  }
  click(send); click(cancel)
  expect(onSend).toHaveBeenCalledOnce()
  expect(onCancel).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(input)
  input.remove()
  // A rebound key shows as bound; Linux shows its own form.
  expect(card({ sendKey: 'Ctrl+Alt+S' }).root.querySelector('[data-voice-send] kbd')!.textContent).toBe('Ctrl+Alt+S')
})

it('T-U-079 no transcript and no instruction text: the card holds only its own words', () => {
  const { root } = card({ ...({ transcript: 'PRIVATE INTERIM WORDS', interim: 'PRIVATE' } as object) })
  expect(root.textContent).toBe('New conversationnodeBeta feedback triage0:06Send⌘⌃SCancelEsc')
  expect(root.textContent).not.toContain('PRIVATE')
  // Nothing selected: no pill, no chip, and no "Nothing selected" text (REQ-023 c4).
  for (const capture of [null, envelope('workspace')]) {
    for (const acts of ['new', 'continue'] as const) {
      const bare = card({ capture, acts }).root
      expect(bare.querySelector('[data-voice-card-context]')).toBeNull()
      expect(bare.textContent).toBe(`${acts === 'new' ? 'New conversation' : 'Continuing'}0:06Send⌘⌃SCancelEsc`)
    }
  }
})

// INV-03: the microphone is live only while its card shows. Whatever
// hides the card mid-recording cancels the recording. History is gone (Voice
// Chats in Nav REQ-011 c2, T-U-1B.4.02): with the view shown, in the turn's
// workspace and set up, nothing else hides the card.
it.each([
  ['the sidebar hides', () => useUIStore.getState().setRightSidebarHidden(true)],
  ['the rail switches view', () => useUIStore.getState().setActiveRightSidebarView('explorer' as never)],
  ['the workspace changes', () => useAppStore.setState({ selectedWorkspaceId: 'other' })],
  ['the view falls back to a setup state', () => useVoiceSetupStore.setState({ setup: { state: 'mic-blocked', model: null, thinkingLevel: null } })],
])('T-U-079 T-U-1B.4.02 the card shows while the view is shown, and the recording is cancelled when %s', async (_trigger, hide) => {
  stubVoiceElectron(); seedVoice([voiceChat('c1')], { watched: 'c1' })
  const uninstall = installVoiceConversations()
  const cancel = vi.spyOn(voiceController, 'cancel').mockResolvedValue()
  let state: Record<string, unknown> = { kind: 'idle' }
  vi.spyOn(voiceController, 'getSnapshot').mockImplementation(() => state as never)
  try {
    // Key-down: the Voice view is shown, then the recording starts with its card.
    const turn = await voiceInternals.bridge.begin('continue', WS) as VoiceTurn
    expect(recordingCardShown(turn)).toBe(true)
    state = { kind: 'recording', mode: 'continue', sessionId: 's1', startedAt: 1, level: 0, seconds: 1 }
    useVoiceModeStore.setState({ recording: { ...turn } })
    expect(cancel).not.toHaveBeenCalled()
    hide()
    expect(recordingCardShown(turn)).toBe(false)
    expect(cancel).toHaveBeenCalledTimes(1)
    // A dictation has no card here: hiding the view never cancels it.
    cancel.mockClear(); useVoiceModeStore.setState({ recording: null })
    state = { kind: 'recording', mode: 'dictate', sessionId: 's2', startedAt: 1, level: 0, seconds: 1 }
    useUIStore.getState().setRightSidebarHidden(true)
    expect(cancel).not.toHaveBeenCalled()
  } finally { uninstall(); vi.restoreAllMocks() }
})

// Voice Models Test Plan T-I-016: the recording card with words as you speak (Build Spec C-12).
it('T-I-016 with the setting on, the words sit between the level line and the buttons, the tail a step dimmer', () => {
  const { root } = card({ words: { settled: 'Look at the board and tell me', unsettled: 'which question is open' } })
  const words = root.querySelector<HTMLElement>('[data-voice-card-words]')!
  expect(words.tagName).toBe('P')
  expect(words.getAttribute('aria-live')).toBe('polite')
  expect(words.textContent).toBe('Look at the board and tell me which question is open')
  expect(words.querySelector('[data-voice-card-unsettled]')!.textContent).toBe('which question is open')
  expect(words.previousElementSibling!.className).toBe('voice-reccard-level')
  expect(words.nextElementSibling!.className).toBe('voice-reccard-actions')
})

it('T-I-016 with the setting on and nothing heard yet, the words block is there and empty', () => {
  const { root } = card({ words: null })
  expect(root.querySelector('[data-voice-card-words]')!.textContent).toBe('')
})

it('T-I-016 with the setting off the card is today\'s: no words block', () => {
  const { root } = card()
  expect(root.querySelector('[data-voice-card-words]')).toBeNull()
  expect([...root.children].map(child => child.className)).toStrictEqual(['voice-reccard-mode', 'voice-reccard-context', 'voice-reccard-level', 'voice-reccard-actions'])
})
