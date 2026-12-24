// Test Plan: voice-interface §4.3.9
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
const tones = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock('../../../renderer/voice/tones', () => ({ playTone: tones.play, observeVoiceSounds: vi.fn() }))
import { FinishedRow, formatFinishedDuration } from './FinishedRow'
import { installVoiceConversations, registerVoiceChat, sendToConversation } from './voiceConversations'
import { agentEvents, panelOf, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Api, type Rendered } from './test-support/voiceFixtures'

let api: Api
let uninstall: () => void
let views: Rendered[] = []
beforeEach(() => { api = stubVoiceElectron(); seedVoice([voiceChat('c1')], { watched: 'c1' }); uninstall = installVoiceConversations(); tones.play.mockClear() })
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = []; vi.useRealTimers() })

test('T-U-086 "✓ Finished · 3.4 s": send to settled, seconds to one decimal', () => {
  expect(formatFinishedDuration(3400)).toBe('3.4 s')
  expect(formatFinishedDuration(3449)).toBe('3.4 s')
  expect(formatFinishedDuration(3450)).toBe('3.5 s')
  expect(formatFinishedDuration(950)).toBe('0.9 s')
  expect(formatFinishedDuration(0)).toBe('0.0 s')
  expect(formatFinishedDuration(61_230)).toBe('61.2 s')
  const view = render(<FinishedRow durationMs={3400} />); views.push(view)
  const row = view.host.querySelector('[data-voice-finished]')!
  expect(row.textContent).toBe('Finished3.4 s')
  expect(row.querySelector('svg')).not.toBeNull()
  expect(row.querySelector('.activity-verb')!.textContent).toBe('Finished')
  expect(row.querySelector('[data-voice-finished-duration]')!.textContent).toBe('3.4 s')
  // No action count and no sound marker (Build Spec C-17).
  expect(row.querySelector('[data-activity-family]')).not.toBeNull()
})

test('T-U-086 a settled turn appends the Finished row with its duration and requests the finished chime once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-09-29T14:02:00.000Z'))
  const chat = voiceChat('c1')
  registerVoiceChat(chat, WS, ROOT)
  await sendToConversation(chat, WS, ROOT, 'Add a bugs child under this node.')
  agentEvents.working('c1')
  vi.setSystemTime(new Date('2026-09-29T14:02:01.000Z'))
  agentEvents.tool('c1', 't1', 'map_apply', { map: 'm' })
  agentEvents.reply('c1', 'Added Bugs under Beta feedback triage.')
  vi.setSystemTime(new Date('2026-09-29T14:02:03.400Z'))
  agentEvents.settled('c1')
  // Later store changes for the same settled turn add nothing.
  agentEvents.settled('c1')
  await vi.advanceTimersByTimeAsync(200)
  expect(api.agentAppendVoiceEvent).toHaveBeenCalledTimes(1)
  expect(api.agentAppendVoiceEvent).toHaveBeenCalledWith(panelOf('c1'), { kind: 'voice-finished', at: expect.any(String), durationMs: 3400 })
  expect(tones.play.mock.calls.map(([name]) => name)).toStrictEqual(['finished'])
  expect(tones.play).toHaveBeenCalledWith('finished', { enabled: true, chime: 'soft' })
})

test('T-U-086 no Finished row and no chime for a turn that failed, was stopped, or ends with a question', async () => {
  const chat = voiceChat('c1')
  registerVoiceChat(chat, WS, ROOT)
  for (const [state, reply, tone] of [['failed', 'partial', 'failed'], ['aborted', 'partial', null], ['settled', 'Which region should I check first?', 'needs-you']] as const) {
    tones.play.mockClear(); api.agentAppendVoiceEvent.mockClear()
    await sendToConversation(chat, WS, ROOT, 'Do the thing.')
    agentEvents.working('c1')
    agentEvents.reply('c1', reply, state === 'failed' ? 'error' : 'stop')
    agentEvents.settled('c1', state, state === 'failed' ? 'provider error 500' : undefined)
    await settle(80)
    expect(api.agentAppendVoiceEvent, state).not.toHaveBeenCalled()
    expect(tones.play.mock.calls.map(([name]) => name), state).toStrictEqual(tone ? [tone] : [])
  }
})
