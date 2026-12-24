// @vitest-environment jsdom
// Test Plan: voice-interface §4.3.4
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../../../renderer/voice/tones', () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
vi.mock('../../../renderer/context/liveReads', () => ({ liveReads: () => ({}) }))
vi.mock('../../../renderer/context/capture', () => ({ capture: vi.fn(async (source: string) => ({ envelope: { capturedAt: 't', path: [{ kind: 'workspace', id: 'ws', label: 'W' }, { kind: 'node', id: 'n1', label: 'Beta' }], rendering: { panel: { id: 'p', type: 'map' }, location: null } }, seq: 1, source, assemblyMs: 1, windowId: 1, readoutFocused: false })) }))
import type { SpeechResult } from '../../../shared/voice'
import type { VoiceRecordingTurn } from '../../../renderer/voice/voiceRuntime'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useCodingStore } from '../codingStore'
import { installVoiceConversations, newConversation, prepareWorkspace, registerVoiceChat, sendToConversation, voiceInternals } from './voiceConversations'
import { useVoiceModeStore, type VoiceTurn } from './voiceStore'
import { resetWatchedMemory, resolveWatched, restoreWatched, watchConversation, watchedChatId } from './watched'
import { agentEvents, panelOf, ROOT, seedVoice, stubVoiceElectron, voiceChat, voiceRecord, WS, type Api } from './test-support/voiceFixtures'

let api: Api
let uninstall: () => void
beforeEach(() => { api = stubVoiceElectron(); seedVoice([voiceChat('a'), voiceChat('b')], { watched: 'a' }); uninstall = installVoiceConversations() })
afterEach(() => { uninstall(); vi.useRealTimers() })

const wait = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms))
const result = (transcript: string): SpeechResult => ({ transcript, service: 'deepgram', model: 'nova-3', audioMs: 2500, firstWordMs: 200, finalizeMs: 150 })
function recorded(turn: VoiceTurn, settings: Record<string, unknown> = {}): VoiceRecordingTurn {
  return { mode: turn.mode, sessionId: 'session-1', startedAt: turn.startedAt, stoppedAt: turn.startedAt + 2500, target: { workspaceId: WS, target: null, voice: turn },
    recording: { sessionId: 'session-1', release: vi.fn(async () => {}), start: vi.fn(), finish: vi.fn(), cancel: vi.fn(),
      settings: { voiceSoundsEnabled: true, voiceFinishedChime: 'soft', voiceSendImmediately: true, voiceSpeechChain: [{ service: 'deepgram' }], ...settings } } as never }
}

test('T-U-076 the watched conversation changes on a sent ⌘⌃S, on +, on a history pick and on a card click', async () => {
  expect(watchedChatId(WS)).toBe('a')
  // ⌘⌃S, sent.
  const turn = await voiceInternals.bridge.begin('new', WS) as VoiceTurn
  expect(watchedChatId(WS)).toBe('a')
  await voiceInternals.bridge.completed(recorded(turn), result('Add a bugs child under this node.'), false)
  const created = useChatsStore.getState().getChats(ROOT).at(-1)!
  expect(created.voice?.createdVia).toBe('key')
  expect(watchedChatId(WS)).toBe(created.id)
  expect(api.projectChatsWatchedSet).toHaveBeenLastCalledWith(ROOT, created.id)
  // +
  const plus = (await newConversation(WS, ROOT))!
  expect(watchedChatId(WS)).toBe(plus.id)
  // A voice row in the nav and a stack card click go through the same door.
  watchConversation(WS, ROOT, 'b', 'nav')
  expect(watchedChatId(WS)).toBe('b')
  watchConversation(WS, ROOT, 'a', 'card')
  expect(watchedChatId(WS)).toBe('a')
  expect(api.projectChatsWatchedSet).toHaveBeenLastCalledWith(ROOT, 'a')
})

test('T-U-076 a recording that is not sent does not change it: cancelled, nothing heard, or stopped by silence with no words', async () => {
  for (const end of ['cancelled', 'empty', 'silent'] as const) {
    const turn = await voiceInternals.bridge.begin('new', WS) as VoiceTurn
    if (end === 'cancelled') await voiceInternals.bridge.cancelled(recorded(turn))
    if (end === 'empty') await voiceInternals.bridge.completed(recorded(turn), result(''), false)
    if (end === 'silent') await voiceInternals.bridge.completed(recorded(turn), result(''), true)
    expect(watchedChatId(WS), end).toBe('a')
    expect(useChatsStore.getState().getChats(ROOT), end).toHaveLength(2)
  }
  expect(api.agentPrompt).not.toHaveBeenCalled()
})

test('T-U-076 a background finish, failure or Needs You never changes it', async () => {
  for (const chat of useChatsStore.getState().getChats(ROOT)) registerVoiceChat(chat, WS, ROOT)
  await expect(sendToConversation(voiceChat('b'), WS, ROOT, 'Summarize the release notes.')).resolves.toBe('prompted')
  expect(watchedChatId(WS)).toBe('a')
  // b finishes in the background.
  agentEvents.working('b'); agentEvents.reply('b', 'Summarized.'); agentEvents.settled('b')
  await wait()
  expect(watchedChatId(WS)).toBe('a')
  // b fails in the background.
  await sendToConversation(voiceChat('b'), WS, ROOT, 'Again.')
  agentEvents.working('b'); agentEvents.reply('b', '', 'error'); agentEvents.settled('b', 'failed', 'provider error')
  await wait()
  expect(watchedChatId(WS)).toBe('a')
  // …and its failure is not the watched conversation's strip.
  expect(useVoiceModeStore.getState().strip).toBeNull()
  // b asks a question.
  await sendToConversation(voiceChat('b'), WS, ROOT, 'Check the regions.')
  agentEvents.working('b')
  useCodingStore.getState().addUiRequest(panelOf('b'), { id: 'q1', method: 'input', title: 'cate-ask-user:{"questions":[{"question":"Which region?"}]}' } as never)
  await wait()
  expect(watchedChatId(WS)).toBe('a')
  agentEvents.reply('b', 'Which region should I check first?'); agentEvents.settled('b')
  await wait()
  expect(watchedChatId(WS)).toBe('a')
  expect(api.projectChatsWatchedSet).not.toHaveBeenCalled()
  // A summary or a guard report from main changes nothing either.
  voiceInternals.followAgentEvent({ panelId: panelOf('b'), event: { type: 'cate_voice_summary', summary: 'Summarized the release notes' } })
  voiceInternals.followAgentEvent({ panelId: panelOf('b'), event: { type: 'cate_voice_guard', record: { toolName: 'map_apply', argsHash: 'abc' } } })
  expect(watchedChatId(WS)).toBe('a')
  expect(useChatsStore.getState().getChat(ROOT, 'b')!.voice).toMatchObject({ summary: 'Summarized the release notes', lastGuardedCall: { toolName: 'map_apply', argsHash: 'abc' } })
})

test('T-U-077 remembered per workspace across a restart', async () => {
  // A restart: nothing is watched in memory; the chats file remembers b.
  seedVoice([voiceChat('a', { voice: voiceRecord({ lastActiveAt: 900 }) }), voiceChat('b', { voice: voiceRecord({ lastActiveAt: 100 }) })])
  api.projectChatsWatchedGet.mockResolvedValue('b')
  expect(watchedChatId(WS)).toBeNull()
  await expect(restoreWatched(WS, ROOT)).resolves.toBe('b')
  expect(watchedChatId(WS)).toBe('b')
  // Another workspace has its own.
  seedVoice([voiceChat('x')])
  api.projectChatsWatchedGet.mockResolvedValue('x')
  await restoreWatched('other-ws', '/other')
  expect(watchedChatId(WS)).toBeNull()
})

test('T-U-077 with none remembered, the most recently active voice conversation', async () => {
  const chats = [
    voiceChat('old', { voice: voiceRecord({ lastActiveAt: 100 }) }),
    voiceChat('recent', { voice: voiceRecord({ lastActiveAt: 900 }) }),
    voiceChat('middle', { voice: voiceRecord({ lastActiveAt: 500 }) }),
    { id: 'typed', title: 'typed chat', createdAt: 5, updatedAt: 9999 },
    voiceChat('panel', { hostPanelId: 'agent-panel', voice: voiceRecord({ lastActiveAt: 5000 }) }),
  ]
  expect(resolveWatched(chats, null, null)).toBe('recent')
  // What is remembered wins; what is already watched wins over both.
  expect(resolveWatched(chats, null, 'old')).toBe('old')
  expect(resolveWatched(chats, 'middle', 'old')).toBe('middle')
  // A remembered conversation that no longer exists, or moved to a panel, is not watched.
  expect(resolveWatched(chats, null, 'gone')).toBe('recent')
  expect(resolveWatched(chats, 'panel', 'panel')).toBe('recent')
  // A typed chat is never watched: typed chats live in the left sidebar.
  expect(resolveWatched([chats[3]], null, null)).toBeNull()
  expect(resolveWatched(chats, 'typed', 'typed')).toBe('recent')
  expect(resolveWatched([], null, null)).toBeNull()

  seedVoice(chats)
  resetWatchedMemory()
  api.projectChatsWatchedGet.mockResolvedValue(null)
  await prepareWorkspace(WS, ROOT)
  expect(watchedChatId(WS)).toBe('recent')
})

test('T-U-078 ⌘⌃X with no conversation behaves as ⌘⌃S: a new conversation, the capture sent', async () => {
  seedVoice([])
  const turn = await voiceInternals.bridge.begin('continue', WS) as VoiceTurn
  // The key is remembered for the turn log; the recording acts, and shows, as new.
  expect(turn).toMatchObject({ mode: 'continue', acts: 'new', chatId: null, include: true })
  expect(useVoiceModeStore.getState().recording).toMatchObject({ acts: 'new', include: true })
  await voiceInternals.bridge.completed(recorded(turn), result('Add a bugs child under this node.'), false)
  const chats = useChatsStore.getState().getChats(ROOT)
  expect(chats).toHaveLength(1)
  expect(chats[0].voice?.createdVia).toBe('key')
  expect(watchedChatId(WS)).toBe(chats[0].id)
  const prompted = api.agentPrompt.mock.calls[0][1] as string
  expect(prompted.startsWith('@context[node:n1 "Beta"] Add a bugs child under this node.')).toBe(true)
  expect(prompted).toContain('<cate-context ref="node:n1"')
  // Logged as the key that was pressed, with its capture sent.
  await wait(10)
  agentEvents.working(chats[0].id); agentEvents.reply(chats[0].id, 'Added Bugs.'); agentEvents.settled(chats[0].id)
  await wait()
  expect(api.voiceLogTurn).toHaveBeenCalledTimes(1)
  expect(api.voiceLogTurn.mock.calls[0][0].row).toMatchObject({ mode: 'continue', contextSent: true, outcome: 'finished', chatId: chats[0].id })
  // A typed chat is not a voice conversation, so with only one there is nothing to continue.
  seedVoice([{ id: 'typed', title: 'typed chat', createdAt: 1, updatedAt: 1 }], { watched: 'typed' })
  await expect(voiceInternals.bridge.begin('continue', WS)).resolves.toMatchObject({ acts: 'new', chatId: null })
})
