// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
const tones = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock('../../../renderer/voice/tones', () => ({ playTone: tones.play, observeVoiceSounds: vi.fn() }))
vi.mock('../../../renderer/context/liveReads', () => ({ liveReads: () => ({}) }))
const captured = vi.hoisted(() => ({ kind: 'node' as 'node' | 'card' | 'workspace' }))
vi.mock('../../../renderer/context/capture', async () => {
  const fixtures = await import('./test-support/voiceFixtures')
  return { capture: vi.fn(async () => fixtures.captureRecord(fixtures.envelope(captured.kind, captured.kind === 'card' ? 'Draft release notes' : 'Beta feedback triage'))) }
})
import type { SpeechResult } from '../../../shared/voice'
import type { Interrupt } from '../../../shared/types'
import { buildContextToken, parsePromptedText } from '../../../shared/contextCapture'
import type { VoiceRecordingTurn } from '../../../renderer/voice/voiceRuntime'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import { useAnswerSessions } from '../../../renderer/interrupts/answerSessions'
import { useCodingStore, type CodingMessage } from '../codingStore'
import { attachPasted } from '../contextAttachments'
import { directAgentKey } from '../directChatSession'
import { useVoiceSetupStore } from './voiceSetup'
import { installVoiceConversations, restoreCancelled, retryAgent, retryInterrupted, retrySpeech, sendComposer, voiceInternals, voiceMessage } from './voiceConversations'
import { setInclude, setOfferInclude, useVoiceModeStore, type VoiceTurn } from './voiceStore'
import { transcribingText, voiceThread } from './voiceThread'
import { watchedChatId } from './watched'
import { agentEvents, envelope, MODEL, panelOf, ROOT, seedVoice, stubVoiceElectron, voiceChat, voiceRecord, WS, type Api } from './test-support/voiceFixtures'

let api: Api
let uninstall: () => void
beforeEach(() => { captured.kind = 'node'; api = stubVoiceElectron(); seedVoice([]); uninstall = installVoiceConversations(); tones.play.mockClear() })
afterEach(() => { uninstall(); vi.useRealTimers() })

const wait = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms))
const result = (transcript: string, patch: Partial<SpeechResult> = {}): SpeechResult => ({ transcript, service: 'deepgram', model: 'nova-3', audioMs: 2500, firstWordMs: 200, finalizeMs: 150, ...patch })
function recorded(turn: VoiceTurn, settings: Record<string, unknown> = {}): VoiceRecordingTurn & { recording: { release: ReturnType<typeof vi.fn> } } {
  return { mode: turn.mode, sessionId: 'session-1', startedAt: turn.startedAt, stoppedAt: turn.startedAt + 2500, target: { workspaceId: WS, target: null, voice: turn },
    recording: { sessionId: 'session-1', release: vi.fn(async () => {}), start: vi.fn(), finish: vi.fn(), cancel: vi.fn(),
      settings: { voiceSoundsEnabled: true, voiceFinishedChime: 'soft', voiceSendImmediately: true, voiceSpeechChain: [{ service: 'deepgram' }], ...settings } } as never }
}
const begin = async (mode: 'new' | 'continue') => await voiceInternals.bridge.begin(mode, WS) as VoiceTurn
const messages = (chatId: string): CodingMessage[] => useCodingStore.getState().panels[panelOf(chatId)]?.messages ?? []
const userTexts = (chatId: string): string[] => messages(chatId).flatMap(message => message.type === 'user' ? [message.text] : [])
/** What was prompted or steered: the session key and the message. */
const sentTo = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.map(call => call.slice(0, 2))
const rows = () => api.voiceLogTurn.mock.calls.map(([value]) => (value as { row: Record<string, unknown> }).row)
/** The key was pressed again: the controller moves to finalizing. */
function sent(turn: VoiceTurn): void { useVoiceModeStore.setState({ recording: null, transcribing: { ...turn, sessionId: 'session-1', sentAt: turn.startedAt + 2500 } }) }

test('T-U-071 a sent ⌘⌃S creates a sidebar chat with a voice record and makes it watched; its session key is cate-direct:<chatId>', async () => {
  const before = Date.now()
  const turn = await begin('new')
  expect(useChatsStore.getState().getChats(ROOT)).toStrictEqual([])
  await voiceInternals.bridge.completed(recorded(turn), result('Add a bugs child under this node.'), false)
  const chats = useChatsStore.getState().getChats(ROOT)
  expect(chats).toHaveLength(1)
  const chat = chats[0]
  // §7.5
  expect(chat.voice).toStrictEqual({ model: { provider: 'google', id: 'gemini-3.6-flash' }, thinkingLevel: 'low', createdVia: 'key', lastActiveAt: expect.any(Number), seenFinishedAt: expect.any(Number), overviewAutoOpened: false, lastOutcome: 'running' })
  expect(chat.voice!.lastActiveAt).toBeGreaterThanOrEqual(before)
  expect(chat.model).toStrictEqual({ provider: 'google', model: 'gemini-3.6-flash' })
  // A sidebar chat, never a canvas panel's (INV-09).
  expect(chat.hostPanelId).toBeUndefined()
  expect(chat.workerManaged).toBeUndefined()
  expect(watchedChatId(WS)).toBe(chat.id)
  expect(api.projectChatsSave).toHaveBeenCalled()
  // The session: created under the chat's key, as a voice chat, then prompted.
  expect(directAgentKey(chat.id)).toBe(`cate-direct:${chat.id}`)
  expect(api.agentCreate).toHaveBeenCalledTimes(1)
  expect(api.agentCreate.mock.calls[0][0]).toMatchObject({
    panelId: `cate-direct:${chat.id}`, workspaceId: WS, cwd: ROOT, workspaceRoot: ROOT, model: { provider: 'google', model: 'gemini-3.6-flash' },
    voice: { thinkingLevel: 'low', rootPath: ROOT, chatId: chat.id },
  })
  expect(api.agentCreate.mock.calls[0][0].askerPanelId).toBeUndefined()
  expect(api.agentPrompt).toHaveBeenCalledTimes(1)
  expect(api.agentPrompt.mock.calls[0][0]).toBe(`cate-direct:${chat.id}`)
  // The renderer sets no level of its own: main sets it before the first prompt (REQ-020 c3).
  expect(api.agentSetThinkingLevel).not.toHaveBeenCalled()
  expect(api.agentCreate.mock.invocationCallOrder[0]).toBeLessThan(api.agentPrompt.mock.invocationCallOrder[0])
  // The audio is released once the agent has the words (INV-02).
})

test('T-U-071 ⌘⌃S always sends its capture: the message carries the pill and the block', async () => {
  const turn = await begin('new')
  await voiceInternals.bridge.completed(recorded(turn), result('Add a bugs child under this node.'), false)
  const chat = useChatsStore.getState().getChats(ROOT)[0]
  const prompted = api.agentPrompt.mock.calls[0][1] as string
  const parsed = parsePromptedText(prompted)
  expect(parsed.typed).toBe('@context[node:n1 "Beta feedback triage"] Add a bugs child under this node.')
  expect(parsed.blocks).toHaveLength(1)
  expect(parsed.blocks[0].envelope).toStrictEqual(envelope('node'))
  expect(api.agentPrompt.mock.calls[0][4]).toStrictEqual([envelope('node')])
  expect(userTexts(chat.id)).toStrictEqual([prompted])
  expect(voiceMessage('words', envelope('workspace'))).toBe('words')
  expect(voiceMessage('words', null)).toBe('words')
})

test('T-U-074 changing voiceModel applies to the next turn of an existing chat and survives reopening', async () => {
  const first = await begin('new')
  await voiceInternals.bridge.completed(recorded(first), result('First conversation.'), false)
  const existing = useChatsStore.getState().getChats(ROOT)[0]
  // The user picks another model in Settings → Voice.
  const sonnet = { provider: 'anthropic', id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', contextWindow: 200_000, reasoning: true, thinkingLevels: ['off', 'low', 'high'] as const }
  api.agentListModels.mockResolvedValue([MODEL, sonnet])
  useSettingsStore.setState({ voiceModel: { provider: 'anthropic', id: 'claude-sonnet-4-6' } })
  // The earlier reply keeps its original model; the next turn switches.
  const again = await begin('continue')
  agentEvents.working(existing.id); agentEvents.reply(existing.id, 'Done.'); agentEvents.settled(existing.id)
  await wait()
  await voiceInternals.bridge.completed(recorded(again), result('And one more thing.'), false)
  expect(useChatsStore.getState().getChat(ROOT, existing.id)).toMatchObject({ model: { provider: 'anthropic', model: sonnet.id }, voice: { model: { provider: 'anthropic', id: sonnet.id }, thinkingLevel: 'off' } })
  expect(useCodingStore.getState().panels[panelOf(existing.id)].model).toStrictEqual({ provider: 'anthropic', model: sonnet.id })
  expect(messages(existing.id).find(message => message.type === 'assistant')).toMatchObject({ text: 'Done.', model: MODEL.id })
  expect(api.agentSetModel).toHaveBeenCalledWith(panelOf(existing.id), { provider: sonnet.provider, model: sonnet.id })
  expect(api.agentSetThinkingLevel).toHaveBeenCalledWith(panelOf(existing.id), 'off')
  expect(api.agentSetModel.mock.invocationCallOrder[0]).toBeLessThan(api.agentSetThinkingLevel.mock.invocationCallOrder[0])
  expect(api.agentSetThinkingLevel.mock.invocationCallOrder[0]).toBeLessThan(api.agentPrompt.mock.invocationCallOrder[1])
  agentEvents.working(existing.id); agentEvents.reply(existing.id, 'Claude reply.'); agentEvents.settled(existing.id)
  await wait()
  expect(rows().at(-1)).toMatchObject({ model: 'anthropic/claude-sonnet-4-6', thinkingLevel: 'off' })
  const saved = useChatsStore.getState().getChat(ROOT, existing.id)!
  expect(api.projectChatsSave.mock.calls.at(-1)![1]).toStrictEqual(expect.arrayContaining([expect.objectContaining({ id: saved.id, model: saved.model, voice: saved.voice })]))
  useChatsStore.getState().patchChat(ROOT, saved.id, { sessionFile: '/repo/voice-session.jsonl' })
  const history = messages(saved.id)
  api.agentLoadSessionMessages.mockResolvedValue(history)
  useCodingStore.getState().dispose(panelOf(saved.id))
  await retryAgent(WS, ROOT, saved.id, 'After reopening.')
  expect(api.agentCreate.mock.calls.at(-1)![0]).toMatchObject({ model: saved.model, sessionFile: '/repo/voice-session.jsonl', voice: { thinkingLevel: 'off' } })
  expect(messages(saved.id)).toStrictEqual(expect.arrayContaining(history))
  // The next new conversation runs the new model at its lowest level: off.
  const next = await begin('new')
  await voiceInternals.bridge.completed(recorded(next), result('Second conversation.'), false)
  const created = useChatsStore.getState().getChats(ROOT).at(-1)!
  expect(created.id).not.toBe(existing.id)
  expect(created).toMatchObject({ model: { provider: 'anthropic', model: 'claude-sonnet-4-6' }, voice: { model: { provider: 'anthropic', id: 'claude-sonnet-4-6' }, thinkingLevel: 'off' } })
  expect(api.agentCreate.mock.calls.at(-1)![0]).toMatchObject({ model: { provider: 'anthropic', model: 'claude-sonnet-4-6' }, voice: { thinkingLevel: 'off', chatId: created.id } })
  expect(useVoiceSetupStore.getState().setup.model?.id).toBe('claude-sonnet-4-6')
})

test('T-U-082 send → the "Transcribing…" message → the words, in place', async () => {
  const turn = await begin('new')
  sent(turn)
  const pending = useVoiceModeStore.getState().transcribing!
  // While the words are on their way: one user row, reading Transcribing…, with the pill.
  const thread = voiceThread([], { capture: pending.capture!.envelope, at: pending.sentAt! })
  expect(thread).toHaveLength(1)
  expect(thread[0]).toMatchObject({ type: 'user', transcribing: true })
  expect(parsePromptedText((thread[0] as { text: string }).text).typed).toBe(`@context[node:n1 "Beta feedback triage"] ${transcribingText()}`)
  expect(transcribingText()).toBe('Transcribing…')
  await voiceInternals.bridge.completed(recorded(turn), result('Add a bugs child under this node.'), false)
  // The words arrived: the pending message is gone and the real one is in the thread.
  expect(useVoiceModeStore.getState().transcribing).toBeNull()
  const chat = useChatsStore.getState().getChats(ROOT)[0]
  expect(userTexts(chat.id)).toHaveLength(1)
  expect(parsePromptedText(userTexts(chat.id)[0]).typed).toBe('@context[node:n1 "Beta feedback triage"] Add a bugs child under this node.')
  expect(voiceThread(messages(chat.id), null).some(row => row.type === 'user' && row.transcribing)).toBe(false)
})

test.each(['model', 'thinking', 'unavailable'])('a failed %s selection blocks the prompt; retry uses current Settings', async failure => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  const sonnet = { provider: 'anthropic', id: 'claude-sonnet-4-6', label: 'Claude', contextWindow: 200_000, reasoning: true, thinkingLevels: ['off', 'low'] as const }
  api.agentListModels.mockResolvedValue([MODEL, sonnet])
  useSettingsStore.setState({ voiceModel: { provider: sonnet.provider, id: sonnet.id } })
  if (failure === 'model') api.agentSetModel.mockRejectedValueOnce(new Error('Model not found'))
  if (failure === 'thinking') api.agentSetThinkingLevel.mockRejectedValueOnce(new Error('Cannot set thinking level'))
  const turn = await begin('continue')
  if (failure === 'unavailable') api.agentListModels.mockResolvedValue([MODEL])
  await voiceInternals.bridge.completed(recorded(turn), result('Use Claude.'), false)
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', chatId: 'c1' })
  expect(useChatsStore.getState().getChat(ROOT, 'c1')?.voice?.model).toStrictEqual({ provider: MODEL.provider, id: MODEL.id })
  // The retry must resolve the current choice, rather than a cached failure.
  const next = { provider: 'test', id: 'next', label: 'Next', contextWindow: 1000, reasoning: false }
  api.agentListModels.mockResolvedValue([MODEL, next])
  useSettingsStore.setState({ voiceModel: { provider: next.provider, id: next.id } })
  await retryAgent(WS, ROOT, 'c1', 'Use Claude.')
  expect(api.agentPrompt).toHaveBeenCalledOnce()
  expect(api.agentSetModel).toHaveBeenLastCalledWith(panelOf('c1'), { provider: next.provider, model: next.id })
  expect(useChatsStore.getState().getChat(ROOT, 'c1')?.voice).toMatchObject({ model: { provider: next.provider, id: next.id }, thinkingLevel: null })
})

test('changing Settings while a turn runs leaves steering on its existing model', async () => {
  const first = await begin('new')
  await voiceInternals.bridge.completed(recorded(first), result('First.'), false)
  const chat = useChatsStore.getState().getChats(ROOT)[0]
  agentEvents.working(chat.id)
  const turn = await begin('continue')
  useSettingsStore.setState({ voiceModel: { provider: 'anthropic', id: 'claude-sonnet-4-6' } })
  await voiceInternals.bridge.completed(recorded(turn), result('Steer.'), false)
  expect(api.agentSteer.mock.calls[0][5]).toStrictEqual([envelope('node')])
  expect(sentTo(api.agentSteer).map(([panel, text]) => [panel, parsePromptedText(text as string).typed])).toStrictEqual([[panelOf(chat.id), '@context[node:n1 "Beta feedback triage"] Steer.']])
  expect(api.agentSetModel).not.toHaveBeenCalled()
  expect(useChatsStore.getState().getChat(ROOT, chat.id)?.voice?.model.id).toBe(MODEL.id)
})

test('T-U-082 send immediately on → the transcript is prompted as soon as it arrives', async () => {
  const turn = await begin('new')
  const recording = recorded(turn)
  await voiceInternals.bridge.completed(recording, result('  Add a bugs child under this node.  '), false)
  expect(api.agentPrompt).toHaveBeenCalledTimes(1)
  expect(parsePromptedText(api.agentPrompt.mock.calls[0][1] as string).typed).toBe('@context[node:n1 "Beta feedback triage"] Add a bugs child under this node.')
  const chat = useChatsStore.getState().getChats(ROOT)[0]
  expect(useCodingStore.getState().panels[panelOf(chat.id)].draft).toBe('')
  expect(recording.recording.release).toHaveBeenCalled()
  // The row is written when the turn settles, not before (REQ-033 c2).
  expect(api.voiceLogTurn).not.toHaveBeenCalled()
  agentEvents.working(chat.id)
  agentEvents.tool(chat.id, 't1', 'map_apply', { ops: [{ title: 'Bugs', op: 'add', parent: 'n1' }], map: 'm' })
  agentEvents.reply(chat.id, 'Added Bugs under Beta feedback triage.')
  agentEvents.settled(chat.id)
  await wait()
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toMatchObject({
    v: 1, mode: 'new', service: 'deepgram', sttModel: 'nova-3', model: 'google/gemini-3.6-flash', thinkingLevel: 'low', chatId: chat.id,
    transcript: 'Add a bugs child under this node.', contextSent: true, context: envelope('node'), outcome: 'finished',
    toolCalls: [{ name: 'map_apply', args: { map: 'm', ops: [{ op: 'add', parent: 'n1', title: 'Bugs' }] }, outcome: 'ok' }],
    timings: { audioMs: 2500, firstWordMs: 200, finalizeMs: 150, sendToFirstActionMs: expect.any(Number), turnMs: expect.any(Number) },
  })
  expect(api.voiceLogTurn.mock.calls[0][0].workspaceId).toBe(WS)
})

test('T-U-082 send immediately off → the transcript and the pill wait in the composer, unsent', async () => {
  const turn = await begin('new')
  sent(turn)
  const recording = recorded(turn, { voiceSendImmediately: false })
  await voiceInternals.bridge.completed(recording, result('Add a bugs child under this node.'), false)
  // The "Transcribing…" message is removed; nothing is in the thread.
  expect(useVoiceModeStore.getState().transcribing).toBeNull()
  const chat = useChatsStore.getState().getChats(ROOT)[0]
  expect(watchedChatId(WS)).toBe(chat.id)
  expect(messages(chat.id)).toStrictEqual([])
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(api.agentSteer).not.toHaveBeenCalled()
  const slice = useCodingStore.getState().panels[panelOf(chat.id)]
  expect(slice.draft).toBe('@context[node:n1 "Beta feedback triage"] Add a bugs child under this node.')
  expect(slice.draftContext.map(item => item.envelope)).toStrictEqual([envelope('node')])
  expect(recording.recording.release).toHaveBeenCalled()
  expect(api.voiceLogTurn).not.toHaveBeenCalled()
  // The user edits, adds a reference pill, and sends both captures with the recording.
  const pasted = envelope('card', 'Draft release notes')
  const store = useCodingStore.getState()
  store.setDraft(panelOf(chat.id), '@context[node:n1 "Beta feedback triage"] Add a Bugs child under this node.')
  store.setDraftContext(panelOf(chat.id), attachPasted(slice.draftContext, [pasted], { standalone: true }))
  await expect(sendComposer(chat, WS, ROOT)).resolves.toBe(true)
  const prompted = parsePromptedText(api.agentPrompt.mock.calls[0][1] as string)
  expect(prompted.typed).toBe(`@context[node:n1 "Beta feedback triage"] Add a Bugs child under this node. ${buildContextToken(pasted)}`)
  expect(prompted.blocks.map(block => block.envelope)).toStrictEqual([envelope('node'), pasted])
  expect(api.agentPrompt.mock.calls[0][4]).toStrictEqual([envelope('node'), pasted])
  expect(useCodingStore.getState().panels[panelOf(chat.id)].draft).toBe('')
  agentEvents.working(chat.id); agentEvents.reply(chat.id, 'Added.'); agentEvents.settled(chat.id)
  await wait()
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toMatchObject({ mode: 'new', transcript: 'Add a Bugs child under this node.', contextSent: true, outcome: 'finished' })
  // With nothing of voice's in the composer, the composer's own send runs.
  await expect(sendComposer(chat, WS, ROOT)).resolves.toBe(false)
})

test('T-U-082 an empty transcript → nothing sent, the strip, and no conversation', async () => {
  for (const transcript of ['', '   ', '\n']) {
    const turn = await begin('new')
    sent(turn)
    const recording = recorded(turn)
    await voiceInternals.bridge.completed(recording, result(transcript), false)
    expect(useVoiceModeStore.getState().strip).toStrictEqual({ kind: 'empty', wsId: WS })
    expect(useVoiceModeStore.getState().transcribing).toBeNull()
    expect(recording.recording.release).toHaveBeenCalled()
  }
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(api.agentCreate).not.toHaveBeenCalled()
  expect(useChatsStore.getState().getChats(ROOT)).toStrictEqual([])
  expect(tones.play.mock.calls.map(([name]) => name)).toStrictEqual(['failed', 'failed', 'failed'])
  // Written at once: the turn ended here.
  expect(rows().map(row => [row.outcome, row.transcript, row.contextSent])).toStrictEqual([['empty', '', false], ['empty', '', false], ['empty', '', false]])
  expect(rows()[0].context).toStrictEqual(envelope('node'))
  expect(rows()[0]).not.toHaveProperty('chatId')
})

test('T-U-082 a speech failure keeps the audio; Retry transcribes it again and the turn continues', async () => {
  const turn = await begin('new')
  sent(turn)
  const recording = recorded(turn)
  await voiceInternals.bridge.failed(recording, { kind: 'auth', service: 'deepgram', reason: 'Deepgram rejected the API key' })
  expect(useVoiceModeStore.getState()).toMatchObject({ transcribing: null, strip: { kind: 'speech', failure: { kind: 'auth' }, retrying: false } })
  expect(recording.recording.release).not.toHaveBeenCalled()
  expect(rows().map(row => [row.outcome, row.failure])).toStrictEqual([['failed', 'auth']])
  // Retry fails again: the strip stays, with the new reason.
  api.voiceRetry.mockResolvedValueOnce({ kind: 'network', service: 'deepgram', reason: "Couldn't reach Deepgram" })
  await retrySpeech()
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'speech', failure: { kind: 'network' }, retrying: false })
  expect(api.agentPrompt).not.toHaveBeenCalled()
  // Retry succeeds: the user does not speak again.
  await retrySpeech()
  expect(api.voiceRetry).toHaveBeenLastCalledWith({ sessionId: 'session-1' })
  expect(useVoiceModeStore.getState().strip).toBeNull()
  expect(api.agentPrompt).toHaveBeenCalledTimes(1)
  expect(parsePromptedText(api.agentPrompt.mock.calls[0][1] as string).typed).toBe('@context[node:n1 "Beta feedback triage"] Add a bugs child under this node.')
  expect(recording.recording.release).toHaveBeenCalled()
  // A missing key or a blocked microphone is a state of the view, not a strip.
  const blocked = recorded(await begin('new'))
  await voiceInternals.bridge.failed(blocked, { kind: 'not-set-up', service: 'deepgram', reason: 'Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models' })
  expect(useVoiceModeStore.getState().strip).toBeNull()
  expect(useVoiceModeStore.getState().recording).toBeNull()
  expect(blocked.recording.release).toHaveBeenCalled()
})

test('T-U-083 ⌘⌃X to a finished conversation → a prompt, however old it is', async () => {
  const chat = voiceChat('c1', { voice: voiceRecord({ lastActiveAt: Date.now() - 30 * 24 * 3600_000 }) })
  seedVoice([chat], { watched: 'c1' })
  captured.kind = 'workspace'
  const turn = await begin('continue')
  expect(turn).toMatchObject({ acts: 'continue', chatId: 'c1' })
  await voiceInternals.bridge.completed(recorded(turn), result('Now add a features child.'), false)
  expect(api.agentPrompt).toHaveBeenCalledTimes(1)
  expect(sentTo(api.agentPrompt)).toStrictEqual([['cate-direct:c1', 'Now add a features child.']])
  expect(api.agentSteer).not.toHaveBeenCalled()
  expect(userTexts('c1')).toStrictEqual(['Now add a features child.'])
  expect(useChatsStore.getState().getChats(ROOT)).toHaveLength(1)
})

test('T-U-083 ⌘⌃X to a working conversation → steer, shown as the Pi chat shows a steer', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const first = await begin('continue')
  await voiceInternals.bridge.completed(recorded(first), result('Split this into bugs and features.'), false)
  agentEvents.working('c1')
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Actually, call it defects.'), false)
  expect(api.agentSteer).toHaveBeenCalledTimes(1)
  expect(sentTo(api.agentSteer)).toStrictEqual([['cate-direct:c1', 'Actually, call it defects.']])
  expect(api.agentPrompt).toHaveBeenCalledTimes(1)
  expect(userTexts('c1')).toStrictEqual(['Split this into bugs and features.', 'Actually, call it defects.'])
  expect(useCodingStore.getState().panels['cate-direct:c1'].messages.at(-1)).toMatchObject({ delivery: 'sending', id: api.agentSteer.mock.calls[0][3] })
  // One row per recording: the steer joins the running turn, and
  // each recording is logged when that turn settles, with the calls made after it.
  expect(api.voiceLogTurn).not.toHaveBeenCalled()
  agentEvents.tool('c1', 't-steer', 'map_apply', { ops: [{ op: 'edit', id: 'n1', title: 'Defects' }] })
  agentEvents.reply('c1', 'Renamed.'); agentEvents.settled('c1')
  await wait()
  expect(rows().map(row => [row.mode, row.transcript, row.outcome, (row.toolCalls as unknown[]).length])).toStrictEqual([
    ['continue', 'Split this into bugs and features.', 'finished', 0],
    ['continue', 'Actually, call it defects.', 'finished', 1],
  ])
  expect(rows()[1]).toMatchObject({ chatId: 'c1', contextSent: false, toolCalls: [{ name: 'map_apply', outcome: 'ok' }], timings: { sendToFirstActionMs: expect.any(Number), turnMs: expect.any(Number) } })
})

test('T-U-083 ⌘⌃S never steers: with a conversation working, it starts another beside it', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  const first = await begin('continue')
  await voiceInternals.bridge.completed(recorded(first), result('Split this into bugs and features.'), false)
  agentEvents.working('c1')
  const turn = await begin('new')
  expect(turn).toMatchObject({ acts: 'new', chatId: null })
  await voiceInternals.bridge.completed(recorded(turn), result('Summarize the release notes.'), false)
  expect(api.agentSteer).not.toHaveBeenCalled()
  expect(api.agentStop).not.toHaveBeenCalled()
  const chats = useChatsStore.getState().getChats(ROOT)
  expect(chats).toHaveLength(2)
  expect(api.agentPrompt.mock.calls.map(call => call[0])).toStrictEqual(['cate-direct:c1', `cate-direct:${chats[1].id}`])
  // The first keeps running.
  expect(useCodingStore.getState().panels[panelOf('c1')].running).toBe(true)
  expect(userTexts('c1')).toHaveLength(1)
})

test('T-U-083 ⌘⌃X includes its capture by default; toggling it off prevents sending', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'card'
  const plain = await begin('continue')
  expect(plain.include).toBe(true)
  setInclude(false)
  await voiceInternals.bridge.completed(recorded(plain), result('Move it to done.'), false)
  expect(api.agentPrompt.mock.calls[0][1]).toBe('Move it to done.')
  expect(api.agentPrompt.mock.calls[0][4]).toBeUndefined()
  expect(api.agentAppendVoiceEvent).not.toHaveBeenCalled()
  agentEvents.working('c1'); agentEvents.reply('c1', 'Which card?'); agentEvents.settled('c1')
  await wait()
  // Logged either way, and marked not sent.
  expect(rows()[0]).toMatchObject({ mode: 'continue', contextSent: false, context: envelope('card', 'Draft release notes'), outcome: 'needs-input' })

  const included = await begin('continue')
  expect(included.include).toBe(true)
  await voiceInternals.bridge.completed(recorded(included), result('Move this one to done.'), false)
  const prompted = parsePromptedText(api.agentPrompt.mock.calls[1][1] as string)
  expect(prompted.typed).toBe('@context[card:c1 "Draft release notes"] Move this one to done.')
  expect(prompted.blocks.map(block => block.envelope)).toStrictEqual([envelope('card', 'Draft release notes')])
  await wait(10)
  expect(api.agentAppendVoiceEvent).toHaveBeenCalledWith('cate-direct:c1', { kind: 'voice-context', at: expect.any(String) })
  // The marker goes on the message that carried the capture, and only on it.
  agentEvents.event('c1', { kind: 'voice-context', at: new Date().toISOString() })
  const thread = voiceThread(messages('c1'))
  expect(thread.filter(row => row.type === 'user').map(row => [(row as { voiceContext?: boolean }).voiceContext ?? false])).toStrictEqual([[false], [true]])
  expect(thread.some(row => row.type === 'event' && row.event.kind === 'voice-context')).toBe(false)
})

const question = (id: string, questions: unknown[]) => ({ id, method: 'input', title: `cate-ask-user:${JSON.stringify({ questions })}` }) as never
const interrupt = (dialogId: string, questions: { text: string; choices?: string[] }[]): Interrupt => ({
  id: `int-${dialogId}`, dialogId, state: 'pending', source: 'ask_user', workspaceId: WS, createdAt: 1, actor: { id: 'a', displayName: 'Voice', kind: 'agent', workspaceId: WS },
  affordances: { accept: true, cancel: true, decline: true }, payload: { questions },
}) as unknown as Interrupt

async function asking(questions: unknown[], choices?: string[]) {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const first = await begin('continue')
  await voiceInternals.bridge.completed(recorded(first), result('Check the launch regions.'), false)
  agentEvents.working('c1')
  useCodingStore.getState().addUiRequest(panelOf('c1'), question('q1', questions))
  useInterruptStore.setState({ pending: [interrupt('q1', [{ text: 'Which region should I check first?', ...(choices ? { choices } : {}) }])] } as never)
  api.agentPrompt.mockClear()
}

test('T-U-084 an open free-text ask_user: the answer is filled and submitted (send immediately on)', async () => {
  await asking([{ question: 'Which region should I check first?' }])
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Start with Europe.'), false)
  expect(api.interruptRespond).toHaveBeenCalledTimes(1)
  expect(api.interruptRespond).toHaveBeenCalledWith({ id: 'int-q1', resolution: 'accept', answer: { choices: [[]], text: 'Start with Europe.' } })
  // prompt and steer refuse while a dialog is open: neither is called, and no words are lost.
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(api.agentSteer).not.toHaveBeenCalled()
  expect(useVoiceModeStore.getState().strip).toBeNull()
  // The answering recording has its own row, written when the turn it answered settles.
  useCodingStore.getState().resolveUiRequest(panelOf('c1'), 'q1')
  agentEvents.reply('c1', 'Checking Europe first.'); agentEvents.settled('c1')
  await wait()
  expect(rows().map(row => [row.transcript, row.outcome])).toStrictEqual([['Check the launch regions.', 'finished'], ['Start with Europe.', 'finished']])
  expect(rows()[1]).toMatchObject({ mode: 'continue', chatId: 'c1', contextSent: false })
})

test('T-U-084 options with allowOther accept free text too', async () => {
  await asking([{ question: 'Which region should I check first?', options: [{ label: 'Europe' }, { label: 'Asia' }], allowOther: true }], ['Europe', 'Asia'])
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('South America.'), false)
  expect(api.interruptRespond).toHaveBeenCalledWith({ id: 'int-q1', resolution: 'accept', answer: { choices: [[]], text: 'South America.' } })
})

test('T-U-084 send immediately off: the answer is filled, not submitted', async () => {
  await asking([{ question: 'Which region should I check first?' }])
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn, { voiceSendImmediately: false }), result('Start with Europe.'), false)
  expect(api.interruptRespond).not.toHaveBeenCalled()
  expect(api.agentPrompt).not.toHaveBeenCalled()
  // Its row says the words wait on the user.
  expect(rows().map(row => [row.transcript, row.outcome])).toStrictEqual([['Start with Europe.', 'needs-input']])
  // It waits in the question's own answer field.
  const { presentAnswer } = await import('../../../renderer/interrupts/answerSessions')
  presentAnswer(useInterruptStore.getState().pending[0], 'host')
  expect(useAnswerSessions.getState().sessions.find(session => session.record.id === 'int-q1')?.draft).toStrictEqual({ selected: [[]], texts: ['Start with Europe.'], modelTouched: false })
})

test('T-U-084 options only: the transcript waits in the draft and nothing is submitted', async () => {
  await asking([{ question: 'Which region should I check first?', options: [{ label: 'Europe' }, { label: 'Asia' }] }], ['Europe', 'Asia'])
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Europe, I think.'), false)
  expect(api.interruptRespond).not.toHaveBeenCalled()
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(api.agentSteer).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels[panelOf('c1')].draft).toBe('Europe, I think.')
  expect(userTexts('c1')).toStrictEqual(['Check the launch regions.'])
})

test('T-U-084 a question at the end of a turn, with no dialog, is answered by an ordinary prompt', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const first = await begin('continue')
  await voiceInternals.bridge.completed(recorded(first), result('Check the launch regions.'), false)
  agentEvents.working('c1'); agentEvents.reply('c1', 'Which region should I check first?'); agentEvents.settled('c1')
  await wait()
  expect(tones.play.mock.calls.map(([name]) => name)).toStrictEqual(['needs-you'])
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Start with Europe.'), false)
  expect(sentTo(api.agentPrompt).at(-1)).toStrictEqual(['cate-direct:c1', 'Start with Europe.'])
  expect(api.interruptRespond).not.toHaveBeenCalled()
  expect(api.agentSteer).not.toHaveBeenCalled()
})

test('T-U-096 auto-stop: "Stopped after 2 min of silence" with the words in the composer, unsent', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'card'
  for (const service of ['deepgram', 'groq'] as const) {
    api.agentPrompt.mockClear(); api.voiceLogTurn.mockClear(); tones.play.mockClear()
    useCodingStore.getState().setDraft(panelOf('c1'), '')
    const turn = await begin('continue')
    sent(turn)
    // The speech session finalizes first, so Groq's audio is transcribed before the words are placed.
    const recording = recorded(turn, { voiceSpeechChain: [{ service }] })
    const words = result('Add a bugs child', { service, model: service === 'groq' ? 'whisper-large-v3-turbo' : 'nova-3', ...(service === 'groq' ? { firstWordMs: undefined } : {}) })
    await voiceInternals.bridge.completed(recording, words, true)
    expect(useVoiceModeStore.getState().strip, service).toStrictEqual({ kind: 'auto-stop', wsId: WS })
    expect(useVoiceModeStore.getState().transcribing).toBeNull()
    expect(useCodingStore.getState().panels[panelOf('c1')].draft).toBe('Add a bugs child')
    // INV-04: auto-stop never sends, even with send immediately on.
    expect(api.agentPrompt).not.toHaveBeenCalled()
    expect(api.agentSteer).not.toHaveBeenCalled()
    expect(userTexts('c1')).toStrictEqual([])
    expect(recording.recording.release).toHaveBeenCalled()
    // The stop tone is the recording's own; no failed tone is added.
    expect(tones.play).not.toHaveBeenCalled()
    // No row yet — the words wait with the recording, as with send immediately off.
    expect(rows()).toHaveLength(0)
    // The capture it was offered stays a chip in the composer.
    expect(useVoiceModeStore.getState().offers.c1).toMatchObject({ include: true, turn: { acts: 'continue' } })
  }
  setOfferInclude('c1', false)
  expect(useVoiceModeStore.getState().offers.c1.include).toBe(false)
  setOfferInclude('c1', true)
  // Sent from the composer, the recording is logged once, with a listed outcome.
  await expect(sendComposer(voiceChat('c1'), WS, ROOT)).resolves.toBe(true)
  expect(parsePromptedText(api.agentPrompt.mock.calls[0][1] as string).blocks.map(block => block.envelope)).toStrictEqual([envelope('card', 'Draft release notes')])
  agentEvents.working('c1'); agentEvents.reply('c1', 'Added.'); agentEvents.settled('c1')
  await wait()
  expect(rows().map(row => [row.mode, row.transcript, row.outcome, row.service])).toStrictEqual([['continue', 'Add a bugs child', 'finished', 'groq']])
  // Auto-stopped with nothing heard: `empty`.
  api.voiceLogTurn.mockClear()
  await voiceInternals.bridge.completed(recorded(await begin('continue')), result(''), true)
  expect(rows().map(row => row.outcome)).toStrictEqual(['empty'])
})

test('T-U-096 auto-stop of a new conversation with words: they wait in a new conversation\'s composer; with none, nothing is made', async () => {
  const silent = await begin('new')
  await voiceInternals.bridge.completed(recorded(silent), result(''), true)
  expect(useChatsStore.getState().getChats(ROOT)).toStrictEqual([])
  expect(useVoiceModeStore.getState().strip).toStrictEqual({ kind: 'auto-stop', wsId: WS })
  const turn = await begin('new')
  await voiceInternals.bridge.completed(recorded(turn), result('Add a bugs child under this node.'), true)
  const chat = useChatsStore.getState().getChats(ROOT)[0]
  expect(useCodingStore.getState().panels[panelOf(chat.id)].draft).toBe('@context[node:n1 "Beta feedback triage"] Add a bugs child under this node.')
  expect(api.agentPrompt).not.toHaveBeenCalled()
})

test('T-U-096 cancelled: Restore within 5 s puts the words so far in the composer; after 5 s the strip and the words are gone', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const turn = await begin('continue')
  const recording = recorded(turn)
  await voiceInternals.bridge.cancelled(recording)
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'cancelled' })
  expect(rows().map(row => row.outcome)).toStrictEqual(['cancelled'])
  expect(recording.recording.release).not.toHaveBeenCalled()
  api.voiceRetry.mockResolvedValueOnce(result('Add a bugs'))
  await vi.advanceTimersByTimeAsync(4000)
  await restoreCancelled()
  expect(useVoiceModeStore.getState().strip).toBeNull()
  expect(useCodingStore.getState().panels[panelOf('c1')].draft).toBe('Add a bugs')
  expect(api.agentPrompt).not.toHaveBeenCalled()
  // Not restored: gone after 5 s, and the recording released.
  const second = recorded(await begin('continue'))
  await voiceInternals.bridge.cancelled(second)
  await vi.advanceTimersByTimeAsync(4999)
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'cancelled' })
  await vi.advanceTimersByTimeAsync(2)
  expect(useVoiceModeStore.getState().strip).toBeNull()
  expect(second.recording.release).toHaveBeenCalled()
  await restoreCancelled()
  expect(useCodingStore.getState().panels[panelOf('c1')].draft).toBe('Add a bugs')
})

test('T-U-096 Retry after an agent failure re-sends the message; Retry after a quit re-sends only the last user message and clears the marker', async () => {
  const chat = voiceChat('c1', { voice: voiceRecord({ interrupted: { at: 5, lastUserMessage: 'Add a bugs child under this node.' } }) })
  seedVoice([chat], { watched: 'c1' })
  useCodingStore.getState().init(panelOf('c1'))
  const saved: CodingMessage[] = [{ type: 'user', id: 'u0', text: 'An earlier request.' }, { type: 'assistant', id: 'a0', text: 'Done.', streaming: false }, { type: 'user', id: 'u1', text: 'Add a bugs child under this node.' }]
  useCodingStore.getState().loadMessages(panelOf('c1'), saved)
  // The session restarts from the saved conversation, which holds the same messages.
  api.agentLoadSessionMessages.mockResolvedValue(saved)
  await expect(retryInterrupted(WS, ROOT, chat)).resolves.toBe('prompted')
  expect(sentTo(api.agentPrompt)).toStrictEqual([['cate-direct:c1', 'Add a bugs child under this node.']])
  expect(useChatsStore.getState().getChat(ROOT, 'c1')!.voice).not.toHaveProperty('interrupted')
  expect(userTexts('c1').at(-1)).toBe('Add a bugs child under this node.')
  agentEvents.working('c1'); agentEvents.reply('c1', '', 'error'); agentEvents.settled('c1', 'failed', 'fetch failed')
  await wait()
  const strip = useVoiceModeStore.getState().strip
  expect(strip).toMatchObject({ kind: 'agent', chatId: 'c1', text: 'Add a bugs child under this node.' })
  // The thread already shows the message — a retry adds no second copy.
  const shown = userTexts('c1').length
  expect(shown).toBe(2) // the quit retry added none either
  await wait(120)
  const retriedAt = Date.now()
  await expect(retryAgent(WS, ROOT, 'c1', 'Add a bugs child under this node.')).resolves.toBe('prompted')
  expect(sentTo(api.agentPrompt).at(-1)).toStrictEqual(['cate-direct:c1', 'Add a bugs child under this node.'])
  expect(useVoiceModeStore.getState().strip).toBeNull()
  expect(userTexts('c1')).toHaveLength(shown)
  // The retried turn is not settled by the earlier failure, and it is timed from the retry's send.
  await wait()
  expect(api.agentAppendVoiceEvent.mock.calls.filter(([, event]) => (event as { kind: string }).kind === 'voice-finished')).toStrictEqual([])
  agentEvents.working('c1'); await wait(30); agentEvents.reply('c1', 'Added Bugs.'); agentEvents.settled('c1')
  await wait()
  const finished = api.agentAppendVoiceEvent.mock.calls.filter(([, event]) => (event as { kind: string }).kind === 'voice-finished').map(([, event]) => event as { durationMs: number })
  expect(finished).toHaveLength(1)
  expect(finished[0].durationMs).toBeGreaterThanOrEqual(30)
  expect(finished[0].durationMs).toBeLessThanOrEqual(Date.now() - retriedAt)
})

test('T-U-096 Retry after the agent failed to start puts the words in the thread once, above the reply; Retry after a failure once started still adds no second copy', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  // The agent does not start: the words never reached the thread.
  api.agentCreate.mockResolvedValueOnce({ ok: false, error: 'spawn failed' })
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Add a features child.'), false)
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', chatId: 'c1', text: 'Add a features child.' })
  expect(userTexts('c1')).toStrictEqual([])
  // Retry: the message once, then the reply below it.
  await expect(retryAgent(WS, ROOT, 'c1', 'Add a features child.')).resolves.toBe('prompted')
  expect(sentTo(api.agentPrompt)).toStrictEqual([['cate-direct:c1', 'Add a features child.']])
  expect(userTexts('c1')).toStrictEqual(['Add a features child.'])
  agentEvents.working('c1'); agentEvents.reply('c1', 'Added Features.'); agentEvents.settled('c1')
  await wait()
  const thread = messages('c1').filter(message => message.type === 'user' || message.type === 'assistant').map(message => [message.type, message.type === 'user' || message.type === 'assistant' ? message.text : ''])
  expect(thread).toStrictEqual([['user', 'Add a features child.'], ['assistant', 'Added Features.']])
  // The agent fails after a successful start — the words are already there, Retry adds none.
  const again = await begin('continue')
  await voiceInternals.bridge.completed(recorded(again), result('Now a bugs child.'), false)
  expect(userTexts('c1')).toStrictEqual(['Add a features child.', 'Now a bugs child.'])
  agentEvents.working('c1'); agentEvents.reply('c1', '', 'error'); agentEvents.settled('c1', 'failed', 'fetch failed')
  await wait()
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', chatId: 'c1', text: 'Now a bugs child.' })
  await expect(retryAgent(WS, ROOT, 'c1', 'Now a bugs child.')).resolves.toBe('prompted')
  expect(userTexts('c1')).toStrictEqual(['Add a features child.', 'Now a bugs child.'])
  expect(sentTo(api.agentPrompt).at(-1)).toStrictEqual(['cate-direct:c1', 'Now a bugs child.'])
})

test('T-U-096 Retry after an intermediate tool-use reply and failure keeps one user row', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Reorganise the map.'), false)
  agentEvents.working('c1')
  agentEvents.reply('c1', 'Let me look at the map first.', 'toolUse')
  agentEvents.tool('c1', 'read-map', 'map_read', {})
  agentEvents.reply('c1', '', 'error'); agentEvents.settled('c1', 'failed', 'fetch failed')
  await wait()
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', chatId: 'c1' })
  await expect(retryAgent(WS, ROOT, 'c1', 'Reorganise the map.')).resolves.toBe('prompted')
  expect(sentTo(api.agentPrompt).at(-1)).toStrictEqual(['cate-direct:c1', 'Reorganise the map.'])
  expect(userTexts('c1')).toStrictEqual(['Reorganise the map.'])
})

test.each([
  ['confirm', { id: 'd1', method: 'confirm', title: 'Delete 14 files?' }],
  ['select', { id: 'd1', method: 'select', title: 'Trust this project?', options: ['Trust', 'Do not trust'] }],
])('T-U-084 a %s dialog is never answered by voice: "No, wait, stop" waits in the composer and nothing is submitted', async (_method, dialog) => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const first = await begin('continue')
  await voiceInternals.bridge.completed(recorded(first), result('Clean up the build folder.'), false)
  agentEvents.working('c1')
  useCodingStore.getState().addUiRequest(panelOf('c1'), dialog as never)
  useInterruptStore.setState({ pending: [{ ...interrupt('d1', []), source: 'pi-dialog', payload: { method: dialog.method, title: dialog.title } }] } as never)
  api.agentPrompt.mockClear()
  for (const sendImmediately of [true, false]) {
    useCodingStore.getState().setDraft(panelOf('c1'), '')
    const turn = await begin('continue')
    await voiceInternals.bridge.completed(recorded(turn, { voiceSendImmediately: sendImmediately }), result('No, wait, stop.'), false)
    expect(api.interruptRespond).not.toHaveBeenCalled()
    expect(api.agentPrompt).not.toHaveBeenCalled()
    expect(api.agentSteer).not.toHaveBeenCalled()
    expect(useCodingStore.getState().panels[panelOf('c1')].draft).toBe('No, wait, stop.')
  }
})

test('T-U-106 a turn that ends on an unanswered request the agent raised needs the user: no Finished row, the needs-you tone, and `needs-input`', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const first = await begin('continue')
  await voiceInternals.bridge.completed(recorded(first), result('Add me to the launch board.'), false)
  agentEvents.working('c1')
  agentEvents.tool('c1', 'j1', 'board_join', { board: 'Launch', narrative: 'Add the cards' })
  // The request is non-blocking: the agent's turn ends right after raising it.
  const join = { ...interrupt('j1', []), dialogId: undefined, reason: 'join-request', blocking: false, createdAt: Date.now(), actor: { id: `cate-agent:${WS}:cate-direct:c1`, displayName: 'Voice', kind: 'agent', workspaceId: WS }, payload: { boardId: 'brd_1', boardName: 'Launch' } }
  useInterruptStore.setState({ pending: [join] } as never)
  agentEvents.reply('c1', 'I asked to join the Launch board.'); agentEvents.settled('c1')
  await wait()
  expect(api.agentAppendVoiceEvent.mock.calls.filter(([, event]) => (event as { kind: string }).kind === 'voice-finished')).toStrictEqual([])
  expect(tones.play.mock.calls.map(([name]) => name)).toStrictEqual(['needs-you'])
  expect(rows().map(row => row.outcome)).toStrictEqual(['needs-input'])
  // An information-only record asks nothing: the next turn finishes as usual.
  useInterruptStore.setState({ pending: [{ ...join, id: 'inform-1', reason: 'inform', createdAt: Date.now() + 1 }] } as never)
  tones.play.mockClear(); api.voiceLogTurn.mockClear()
  const again = await begin('continue')
  await voiceInternals.bridge.completed(recorded(again), result('Thanks.'), false)
  useInterruptStore.setState({ pending: [{ ...join, id: 'inform-2', reason: 'inform', createdAt: Date.now() }] } as never)
  agentEvents.working('c1'); agentEvents.reply('c1', 'Done.'); agentEvents.settled('c1')
  await wait()
  expect(rows().map(row => row.outcome)).toStrictEqual(['finished'])
})

test('T-U-106 a join request left pending from an earlier turn does not hold the next one: it settles finished', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  // Still pending from a turn a minute ago: the user never answered it.
  const stale = { ...interrupt('j0', []), id: 'join-earlier', dialogId: undefined, reason: 'join-request', blocking: false, createdAt: Date.now() - 60_000, actor: { id: `cate-agent:${WS}:cate-direct:c1`, displayName: 'Voice', kind: 'agent', workspaceId: WS }, payload: { boardId: 'brd_1', boardName: 'Launch' } }
  useInterruptStore.setState({ pending: [stale] } as never)
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Rename the first column.'), false)
  agentEvents.working('c1'); agentEvents.reply('c1', 'Renamed.'); agentEvents.settled('c1')
  await wait()
  expect(rows().map(row => row.outcome)).toStrictEqual(['finished'])
  expect(api.agentAppendVoiceEvent.mock.calls.filter(([, event]) => (event as { kind: string }).kind === 'voice-finished')).toHaveLength(1)
  expect(tones.play.mock.calls.map(([name]) => name)).toContain('finished')
  expect(tones.play.mock.calls.map(([name]) => name)).not.toContain('needs-you')
})

test('T-U-083 a steer the agent refuses writes a failed row carrying the steer\'s transcript', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const first = await begin('continue')
  await voiceInternals.bridge.completed(recorded(first), result('Split this into bugs and features.'), false)
  agentEvents.working('c1')
  api.agentSteer.mockRejectedValueOnce(new Error('fetch failed'))
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Actually, call it defects.'), false)
  expect(api.agentSteer).toHaveBeenCalledTimes(1)
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', chatId: 'c1', text: 'Actually, call it defects.' })
  expect(messages('c1').filter(message => message.type === 'user').at(-1)).toMatchObject({ text: 'Actually, call it defects.', delivery: 'failed' })
  // Its row is written at once, as failed, with the steer's words — not the turn's.
  expect(rows().map(row => [row.transcript, row.outcome, row.failure])).toStrictEqual([['Actually, call it defects.', 'failed', 'agent']])
})

test('T-U-096 an earlier failure does not settle the retried turn: the slice can change before the agent works, and the strip stays clear', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Add a bugs child under this node.'), false)
  agentEvents.working('c1'); agentEvents.reply('c1', '', 'error'); agentEvents.settled('c1', 'failed', 'fetch failed')
  await wait()
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', chatId: 'c1' })
  expect(rows().map(row => row.outcome)).toStrictEqual(['failed'])
  tones.play.mockClear(); api.voiceLogTurn.mockClear()
  await expect(retryAgent(WS, ROOT, 'c1', 'Add a bugs child under this node.')).resolves.toBe('prompted')
  expect(useVoiceModeStore.getState().strip).toBeNull()
  // The slice changes before the agent reports working — the lifecycle still reads
  // the earlier failure. That failure settled its own turn; it must not settle this one.
  useCodingStore.getState().setDraft(panelOf('c1'), 'typed meanwhile')
  await wait(120)
  expect(useVoiceModeStore.getState().strip).toBeNull()
  expect(rows()).toStrictEqual([])
  expect(tones.play).not.toHaveBeenCalledWith('failed', expect.anything())
  agentEvents.working('c1'); agentEvents.reply('c1', 'Added Bugs.'); agentEvents.settled('c1')
  await wait()
  expect(api.agentAppendVoiceEvent.mock.calls.filter(([, event]) => (event as { kind: string }).kind === 'voice-finished')).toHaveLength(1)
  expect(useVoiceModeStore.getState().strip).toBeNull()
})

test('T-U-100 lastOutcome is written at a finished settle and when the prompt throws', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const outcome = () => useChatsStore.getState().getChat(ROOT, 'c1')!.voice!.lastOutcome
  const turn = await begin('continue')
  await voiceInternals.bridge.completed(recorded(turn), result('Add a bugs child under this node.'), false)
  expect(outcome()).toBe('running')
  agentEvents.working('c1'); agentEvents.reply('c1', 'Added Bugs.'); agentEvents.settled('c1')
  await wait()
  expect(outcome()).toBe('finished')
  api.agentPrompt.mockRejectedValueOnce(new Error('fetch failed'))
  const again = await begin('continue')
  await voiceInternals.bridge.completed(recorded(again), result('Now a features child.'), false)
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', chatId: 'c1' })
  expect(outcome()).toBe('failed')
})

test('T-U-083 ⌘⌃X whose conversation is gone before the words arrive: they go to a new conversation, never lost', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  captured.kind = 'workspace'
  const turn = await begin('continue')
  expect(turn).toMatchObject({ acts: 'continue', chatId: 'c1' })
  // The conversation is closed while the words are on their way.
  useChatsStore.setState({ chatsByRoot: { [ROOT]: [] } })
  await voiceInternals.bridge.completed(recorded(turn), result('Now add a features child.'), false)
  const chats = useChatsStore.getState().getChats(ROOT)
  expect(chats).toHaveLength(1)
  expect(chats[0].id).not.toBe('c1')
  expect(watchedChatId(WS)).toBe(chats[0].id)
  expect(sentTo(api.agentPrompt)).toStrictEqual([[`cate-direct:${chats[0].id}`, 'Now add a features child.']])
  expect(tones.play).not.toHaveBeenCalledWith('failed', expect.anything())
})

test('provider recovery appears as an ordinary chat message and logs the successful provider', async () => {
  const turn = await begin('new')
  const attempts: NonNullable<SpeechResult['attempts']> = [
    { id: '12345678-1234-1234-1234-123456789012', at: new Date().toISOString(), service: 'deepgram', stage: 'stream', durationMs: 20, outcome: 'failed', failure: 'network' },
    { id: '12345678-1234-1234-1234-123456789013', at: new Date().toISOString(), service: 'groq', stage: 'transcription', durationMs: 30, outcome: 'success' },
  ]
  await voiceInternals.bridge.completed(recorded(turn), result('recovered words', { service: 'groq', model: 'whisper-large-v3-turbo', firstWordMs: undefined, attempts }), false)
  const chat = useChatsStore.getState().getChats(ROOT)[0]
  expect(messages(chat.id)).toContainEqual(expect.objectContaining({ type: 'system', kind: 'info', text: 'Used Groq after Deepgram failed' }))
  expect(api.agentPrompt.mock.calls[0][1]).not.toContain('Used Groq')
  agentEvents.working(chat.id)
  agentEvents.reply(chat.id, 'Done')
  agentEvents.settled(chat.id)
  await wait()
  expect(rows()[0]).toMatchObject({ service: 'groq', sttModel: 'whisper-large-v3-turbo', attempts })
})


test('shows a retried message once when the restarted session reloads a thread that lacks it', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  const panelId = panelOf('c1')
  const store = useCodingStore.getState()
  store.init(panelId)
  // Pi stopped before it received this message, so the saved conversation lacks it.
  store.loadMessages(panelId, [{ type: 'user', id: 'u0', text: 'An earlier request.' }])
  store.appendUser(panelId, 'Never delivered', 'failed')
  api.agentLoadSessionMessages.mockResolvedValue([{ type: 'user', id: 'u0', text: 'An earlier request.' }])
  await expect(retryAgent(WS, ROOT, 'c1', 'Never delivered')).resolves.toBe('prompted')
  expect(sentTo(api.agentPrompt).at(-1)).toStrictEqual(['cate-direct:c1', 'Never delivered'])
  expect(messages('c1').filter(message => message.type === 'user').map(message => message.text)).toStrictEqual(['An earlier request.', 'Never delivered'])
})

test('reuses a failed steering row on voice retry as an ordinary prompt without a stale badge', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  const panelId = panelOf('c1')
  const store = useCodingStore.getState()
  store.init(panelId)
  // A steer goes to a running session; its delivery failed.
  store.setSessionReady(panelId, true)
  const id = store.appendUser(panelId, 'correction', 'failed')
  await expect(retryAgent(WS, ROOT, 'c1', 'correction')).resolves.toBe('prompted')
  expect(messages('c1').filter(message => message.type === 'user')).toMatchObject([{ id, text: 'correction' }])
  expect(messages('c1').find(message => message.id === id)).not.toHaveProperty('delivery')
})
