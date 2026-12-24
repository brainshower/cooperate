// @vitest-environment jsdom
// Test Plan: voice-interface §4.3.6
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
const order = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock('../../../renderer/voice/tones', () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
vi.mock('../../../renderer/context/liveReads', () => ({ liveReads: () => ({ live: true }) }))
vi.mock('../../../renderer/context/capture', () => ({
  // The real capture() reads synchronously before its first await; the spy
  // records the moment of that read.
  capture: vi.fn((source: string) => { order.calls.push(`capture:${source}`); return Promise.resolve({ envelope: { capturedAt: 't', path: [{ kind: 'workspace', id: 'ws', label: 'W' }, { kind: 'node', id: 'n1', label: 'Beta' }], rendering: { panel: { id: 'p', type: 'map' }, location: null } }, seq: 1, source, assemblyMs: 1, windowId: 1, readoutFocused: false }) }),
}))
import { capture } from '../../../renderer/context/capture'
import { useUIStore } from '../../../renderer/stores/uiStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { hasSelection, takeVoiceCapture } from './voiceCapture'
import { installVoiceConversations, voiceInternals } from './voiceConversations'
import { useVoiceModeStore, type VoiceTurn } from './voiceStore'
import { envelope, ROOT, seedVoice, stubVoiceElectron, voiceChat, WS } from './test-support/voiceFixtures'

let uninstall: () => void
let unwatch: () => void
beforeEach(() => {
  order.calls = []
  stubVoiceElectron()
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  uninstall = installVoiceConversations()
  unwatch = useUIStore.subscribe((state, previous) => {
    if (state.rightSidebarHidden !== previous.rightSidebarHidden) order.calls.push(`sidebar:hidden=${state.rightSidebarHidden}`)
    if (state.leftSidebarHidden !== previous.leftSidebarHidden) order.calls.push(`left:hidden=${state.leftSidebarHidden}`)
    if (state.activeRightSidebarView !== previous.activeRightSidebarView) order.calls.push(`sidebar:view=${state.activeRightSidebarView}`)
    if (state.activeLeftSidebarView !== previous.activeLeftSidebarView) order.calls.push(`left:view=${state.activeLeftSidebarView}`)
  })
})
afterEach(() => { uninstall(); unwatch() })

test("T-U-080 the capture (source 'voice') is taken synchronously in the key handler, before the sidebar store changes", async () => {
  expect(useUIStore.getState().rightSidebarHidden).toBe(true)
  const started = voiceInternals.bridge.begin('new', WS)
  // Still inside the key handler's task: the read is done, and only then did the sidebar open.
  expect(order.calls).toStrictEqual(['capture:voice', 'sidebar:hidden=false', 'sidebar:view=cateAgent'])
  expect(capture).toHaveBeenCalledTimes(1)
  expect(vi.mocked(capture).mock.calls[0][0]).toBe('voice')
  const turn = await started as VoiceTurn
  expect(turn.capture?.source).toBe('voice')
  expect(turn.capture?.envelope.path.at(-1)).toMatchObject({ kind: 'node', id: 'n1' })
  // The capture is held with the recording.
  expect(useVoiceModeStore.getState().recording?.capture).toBe(turn.capture)
  expect(order.calls.filter(call => call.startsWith('capture'))).toHaveLength(1)
})

test('T-U-080 ⌘⌃X takes it the same way, on the right rail even when an old layout put Voice on the left', async () => {
  useSettingsStore.setState({ sidebarLayout: { left: ['cateAgent', 'explorer'], right: ['git'] } } as never)
  useUIStore.setState({ leftSidebarHidden: true, rightSidebarHidden: true, activeRightSidebarView: null })
  order.calls = []
  const started = voiceInternals.bridge.begin('continue', WS)
  expect(order.calls).toStrictEqual(['capture:voice', 'sidebar:hidden=false', 'sidebar:view=cateAgent'])
  const turn = await started as VoiceTurn
  expect(turn).toMatchObject({ mode: 'continue', acts: 'continue', chatId: 'c1', include: true, rootPath: ROOT })
  expect(useUIStore.getState().leftSidebarHidden).toBe(true)
})

test('T-U-080 a capture that fails never blocks the recording: it is "nothing selected"', async () => {
  vi.mocked(capture).mockImplementationOnce(() => { throw new Error('contributor crashed') })
  await expect(takeVoiceCapture().ready).resolves.toBeNull()
  vi.mocked(capture).mockRejectedValueOnce(new Error('enrichment failed'))
  await expect(takeVoiceCapture().ready).resolves.toBeNull()
  vi.mocked(capture).mockImplementationOnce(() => { throw new Error('contributor crashed') })
  const turn = await voiceInternals.bridge.begin('new', WS) as VoiceTurn
  expect(turn.capture).toBeNull()
})

test('T-U-080 a capture of the workspace alone is nothing selected', () => {
  expect(hasSelection(envelope('node'))).toBe(true)
  expect(hasSelection(envelope('card'))).toBe(true)
  expect(hasSelection(envelope('workspace'))).toBe(false)
  // A canvas with no panel focused on it is the surface, not a selection.
  const canvas = { ...envelope('workspace'), path: [{ kind: 'workspace' as const, id: 'ws', label: 'W' }, { kind: 'canvas' as const, id: 'c', label: 'Canvas' }] }
  expect(hasSelection(canvas)).toBe(false)
  expect(hasSelection({ ...canvas, path: [...canvas.path, { kind: 'terminal' as const, id: 't', label: 'zsh' }] })).toBe(true)
  expect(hasSelection(null)).toBe(false)
  expect(hasSelection(undefined)).toBe(false)
})
