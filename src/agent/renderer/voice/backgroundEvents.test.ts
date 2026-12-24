// @vitest-environment jsdom
// Voice Interface Test Plan §4.4.5 — background events (REQ-038).
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
const tones = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock(import('../../../renderer/voice/tones'), () => ({ playTone: tones.play, observeVoiceSounds: vi.fn() }))
import type { Interrupt } from '../../../shared/types'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import { handleCodingEvent, useCodingStore } from '../codingStore'
import { arrivals, createAnnouncer, toneOf } from './backgroundEvents'
import { cardModels } from './conversationCards'
import { deckOf, freshFront, frontKey, isSeen, stackOrder } from './stackModel'
import { installVoiceConversations, registerVoiceChat, sendToConversation } from './voiceConversations'
import { useVoiceModeStore } from './voiceStore'
import { watchedChatId } from './watched'
import { actorOf, agentEvents, overviewFor, panelOf, ROOT, seedVoice, stubVoiceElectron, voiceChat, WS, type Api } from './test-support/voiceFixtures'

let api: Api
let uninstall: () => void
beforeEach(() => {
  api = stubVoiceElectron()
  seedVoice([voiceChat('watched'), voiceChat('a'), voiceChat('b')], { watched: 'watched' })
  uninstall = installVoiceConversations()
  for (const id of ['watched', 'a', 'b']) registerVoiceChat(useChatsStore.getState().getChat(ROOT, id)!, WS, ROOT)
  tones.play.mockClear()
})
afterEach(() => { uninstall(); vi.useRealTimers() })

const wait = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms))
const played = () => tones.play.mock.calls.map(([name]) => name)
const chat = (id: string) => useChatsStore.getState().getChat(ROOT, id)!
async function turn(id: string, reply: string, state: 'settled' | 'failed' = 'settled') {
  await sendToConversation(chat(id), WS, ROOT, 'Do the thing.')
  agentEvents.working(id)
  agentEvents.reply(id, reply, state === 'failed' ? 'error' : 'stop')
  agentEvents.settled(id, state, state === 'failed' ? 'provider error 500' : undefined)
  await wait()
}
const ask = (id: string, questionId: string) => handleCodingEvent(panelOf(id), { type: 'extension_ui_request', id: questionId, method: 'input', title: 'Which region first?' } as never)
const interrupt = (id: string, chatId: string, patch: Partial<Interrupt> = {}): Interrupt => ({
  id, actor: { id: actorOf(chatId), displayName: 'Voice', kind: 'agent', color: '#fff' }, workspaceId: WS, askerPanelId: panelOf(chatId),
  source: 'pi', reason: 'authorize', blocking: true, reversibility: 'reversible', tier: 'ask', affordances: { accept: true, decline: true },
  payload: { mapId: 'map_1', mapName: 'Q4 Launch Plan' }, createdAt: Date.now(), state: 'pending', ...patch,
} as Interrupt)

test('T-U-106 each event has its own tone', () => {
  expect([toneOf('finished'), toneOf('failed'), toneOf('needs-you')]).toStrictEqual(['finished', 'failed', 'needs-you'])
  expect(arrivals(['q1'], ['q1', 'q2'])).toStrictEqual(['q2'])
  expect(arrivals(['q1', 'q2'], ['q2'])).toStrictEqual([])
})

test('T-U-106 one tone per transition: a second signal for the same transition plays nothing', () => {
  const play = vi.fn()
  const announcer = createAnnouncer({ play, currentWorkspace: () => WS })
  expect(announcer.announce({ wsId: WS, chatId: 'a', event: 'finished', key: 'settled:1' })).toBe(true)
  expect(announcer.announce({ wsId: WS, chatId: 'a', event: 'finished', key: 'settled:1' })).toBe(false)
  // The question, seen once as an open dialog and once as an interrupt.
  expect(announcer.announce({ wsId: WS, chatId: 'a', event: 'needs-you', key: 'ask:q1' })).toBe(true)
  expect(announcer.announce({ wsId: WS, chatId: 'a', event: 'needs-you', key: 'ask:q1' })).toBe(false)
  // The next transition of the same kind plays again, and so does another conversation's.
  expect(announcer.announce({ wsId: WS, chatId: 'a', event: 'finished', key: 'settled:2' })).toBe(true)
  expect(announcer.announce({ wsId: WS, chatId: 'b', event: 'finished', key: 'settled:1' })).toBe(true)
  expect(play.mock.calls.map(([name]) => name)).toStrictEqual(['finished', 'needs-you', 'finished', 'finished'])
})

test('T-U-106 a background finish plays the chime once, and the watched conversation\'s own finish plays it too', async () => {
  await turn('a', 'Added Bugs under Beta feedback triage.')
  expect(played()).toStrictEqual(['finished'])
  // More store changes for the settled turn add nothing.
  agentEvents.settled('a')
  await wait()
  expect(played()).toStrictEqual(['finished'])
  await turn('watched', 'Done.')
  expect(played()).toStrictEqual(['finished', 'finished'])
  // Seen only where it was watched (REQ-036 c1).
  expect(isSeen(chat('a').voice)).toBe(false)
  expect(isSeen(chat('watched').voice)).toBe(true)
})

test('T-U-106 a background failure plays the failed tone once and raises no strip over the watched conversation', async () => {
  await turn('a', 'partial', 'failed')
  expect(played()).toStrictEqual(['failed'])
  expect(useVoiceModeStore.getState().strip).toBeNull()
})

test('T-U-106 a background question plays the needs-you tone once: at the end of a turn, as an open question, or as an approval', async () => {
  await turn('a', 'Which region should I check first?')
  expect(played()).toStrictEqual(['needs-you'])
  tones.play.mockClear()

  // An open question arrives as a dialog and as an interrupt: one tone.
  await sendToConversation(chat('b'), WS, ROOT, 'Check the launch regions.')
  agentEvents.working('b')
  ask('b', 'q1')
  expect(useCodingStore.getState().panels[panelOf('b')].uiRequests.map(request => request.id)).toStrictEqual(['q1'])
  expect(played()).toStrictEqual(['needs-you'])
  useInterruptStore.setState({ pending: [interrupt('int-1', 'b', { reason: 'ask', dialogId: 'q1', payload: { questions: [{ question: 'Which region first?' }] } } as never)] })
  expect(played()).toStrictEqual(['needs-you'])
  // The store changing again for the same records plays nothing.
  useInterruptStore.setState({ pending: [...useInterruptStore.getState().pending] })
  expect(played()).toStrictEqual(['needs-you'])

  // An approval has no dialog; it is a transition of its own.
  useInterruptStore.setState({ pending: [...useInterruptStore.getState().pending, interrupt('int-2', 'b')] })
  expect(played()).toStrictEqual(['needs-you', 'needs-you'])
  // Not an ask: a notice, a merged record and a resolved one play nothing; nor does another panel's.
  useInterruptStore.setState({ pending: [...useInterruptStore.getState().pending,
    interrupt('int-3', 'b', { blocking: false }), interrupt('int-4', 'b', { mergedInto: 'int-2' }), interrupt('int-5', 'b', { state: 'resolved' } as never),
    interrupt('int-6', 'b', { askerPanelId: 'panel-9', actor: { id: 'terminal:9', displayName: 'Shell', kind: 'agent', color: '#fff' } })] })
  expect(played()).toStrictEqual(['needs-you', 'needs-you'])
})

test('T-U-106 none of it changes the watched conversation', async () => {
  const before = api.projectChatsWatchedSet.mock.calls.length
  await turn('a', 'Done.')
  await turn('b', 'partial', 'failed')
  await turn('a', 'Which region should I check first?')
  useInterruptStore.setState({ pending: [interrupt('int-1', 'b')] })
  expect(played()).toStrictEqual(['finished', 'failed', 'needs-you', 'needs-you'])
  expect(watchedChatId(WS)).toBe('watched')
  expect(api.projectChatsWatchedSet).toHaveBeenCalledTimes(before)
})

test('T-U-106 while folded, an outranking event moves to the front; the deck stays folded', async () => {
  useSettingsStore.setState({ voiceDeckFolded: true })
  const order = () => {
    const chats = useChatsStore.getState().getChats(ROOT)
    return stackOrder(cardModels(chats, useAgentOverviewStore.getState().workspaces[WS] ?? [], WS).map(card => card.conversation), watchedChatId(WS))
  }
  const overviews = (a: Parameters<typeof overviewFor>[1], b: Parameters<typeof overviewFor>[1]) =>
    useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('watched', { status: 'idle' }), overviewFor('a', a), overviewFor('b', b)] } })

  overviews({ status: 'working', since: new Date(1000).toISOString() }, { status: 'working', since: new Date(2000).toISOString() })
  expect(deckOf(order())!.front.chatId).toBe('b')
  let previous = { key: frontKey(order(), true), fresh: freshFront({ key: null, fresh: null }, order(), true) }
  expect(previous).toStrictEqual({ key: 'b:working', fresh: null })

  // a finishes in the background: a finish outranks working.
  await turn('a', 'Done.')
  overviews({ status: 'idle', since: new Date(3000).toISOString() }, { status: 'working', since: new Date(2000).toISOString() })
  expect(deckOf(order())!.front.chatId).toBe('a')
  expect(freshFront(previous, order(), true)).toBeNull()
  previous = { key: frontKey(order(), true), fresh: null }

  // b asks: a question outranks a finish, and is marked fresh.
  await turn('b', 'Which region should I check first?')
  overviews({ status: 'idle', since: new Date(3000).toISOString() }, { status: 'needs-input', since: new Date(4000).toISOString() })
  expect(deckOf(order())!.front.chatId).toBe('b')
  expect(freshFront(previous, order(), true)).toBe('b')
  expect(played()).toStrictEqual(['finished', 'needs-you'])

  // Nothing unfolded it, and nothing was watched.
  expect(useSettingsStore.getState().voiceDeckFolded).toBe(true)
  expect(api.settingsSet).not.toHaveBeenCalledWith('voiceDeckFolded', expect.anything())
  expect(watchedChatId(WS)).toBe('watched')
})
