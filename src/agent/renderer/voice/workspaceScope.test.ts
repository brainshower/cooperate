// @vitest-environment jsdom
// Voice Interface Test Plan §4.4.7 — per-workspace scope (REQ-040).
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
const tones = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock(import('../../../renderer/voice/tones'), () => ({ playTone: tones.play, observeVoiceSounds: vi.fn() }))
import type { Chat } from '../../../shared/types'
import { useAppStore } from '../../../renderer/stores/appStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useCateAgentStore } from '../agentChatStore'
import { directAgentKey } from '../directChatSession'
import { cardModels } from './conversationCards'
import { stackOrder } from './stackModel'
import { setDeckFolded } from './stackActions'
import { installVoiceConversations, registerVoiceChat, sendToConversation } from './voiceConversations'
import { useVoiceModeStore } from './voiceStore'
import { VoiceView } from './VoiceView'
import { watchedChatId } from './watched'
import { agentEvents, click, overviewFor, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, voiceRecord, WS, type Api, type Rendered } from './test-support/voiceFixtures'

const OTHER = 'ws-2'
const OTHER_ROOT = '/other'
const A: Chat[] = [
  voiceChat('a-watched', { title: 'Split Beta feedback triage', voice: voiceRecord({ lastActiveAt: Date.now() - 60_000, seenFinishedAt: Date.now() }) }),
  voiceChat('a-working', { title: 'Find competitor pricing pages', voice: voiceRecord({ lastActiveAt: Date.now() - 30_000 }) }),
]
const B: Chat[] = [
  voiceChat('b-watched', { title: 'Draft the partner webinar invite', voice: voiceRecord({ lastActiveAt: Date.now() - 50_000, seenFinishedAt: Date.now() }) }),
  voiceChat('b-asking', { title: 'Rename the launch board columns', voice: voiceRecord({ lastActiveAt: Date.now() - 20_000 }) }),
  { id: 'b-typed', title: 'Typed in the other workspace', createdAt: Date.now() - 10_000, updatedAt: Date.now() - 10_000 },
]
const inWs = (wsId: string, chatId: string, patch: Parameters<typeof overviewFor>[1]) => {
  const overview = overviewFor(chatId, patch)
  return { ...overview, actor: { ...overview.actor, id: `cate-agent:${wsId}:${directAgentKey(chatId)}`, workspaceId: wsId } }
}

let api: Api
let uninstall: () => void
let views: Rendered[] = []
beforeEach(() => {
  api = stubVoiceElectron({ projectChatsLoad: vi.fn(async (root: string) => useChatsStore.getState().chatsByRoot[root] ?? []) })
  seedVoice(A, { watched: 'a-watched' })
  useAppStore.setState({ workspaces: [{ id: WS, rootPath: ROOT, name: 'Q4 Launch', panels: {} }, { id: OTHER, rootPath: OTHER_ROOT, name: 'Website', panels: {} }] as never, selectedWorkspaceId: WS } as never)
  useChatsStore.setState({ chatsByRoot: { [ROOT]: A, [OTHER_ROOT]: B }, loadedRoots: { [ROOT]: true, [OTHER_ROOT]: true } })
  useCateAgentStore.setState({ byWs: { [WS]: { activeChatId: 'a-watched' }, [OTHER]: { activeChatId: 'b-watched' } }, activeChatByPanel: {} })
  useAgentOverviewStore.setState({ workspaces: {
    [WS]: [inWs(WS, 'a-watched', { status: 'idle', goal: A[0].title }), inWs(WS, 'a-working', { status: 'working', goal: A[1].title, activity: 'Reading competitor-a.com/pricing' })],
    [OTHER]: [inWs(OTHER, 'b-watched', { status: 'idle', goal: B[0].title }), inWs(OTHER, 'b-asking', { status: 'needs-input', goal: B[1].title, activity: 'Which column first?' })],
  } })
  uninstall = installVoiceConversations()
  for (const chat of A) registerVoiceChat(chat, WS, ROOT)
  for (const chat of B) registerVoiceChat(chat, OTHER, OTHER_ROOT)
  tones.play.mockClear()
})
afterEach(() => { views.forEach(view => view.unmount()); views = []; uninstall() })

const wait = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms))
const stackIds = (host: Element) => [...host.querySelectorAll('[data-voice-stack] [data-voice-conversation-card], [data-voice-deck] [data-voice-conversation-card]')].map(card => card.getAttribute('data-voice-conversation-card'))
const played = () => tones.play.mock.calls.map(([name]) => name)
/** The sidebar renders the Voice view for the selected workspace. */
async function show(wsId: string, rootPath: string, view?: Rendered): Promise<Rendered> {
  act(() => { useAppStore.setState({ selectedWorkspaceId: wsId } as never) })
  const element = createElement(VoiceView, { wsId, rootPath })
  if (view) act(() => view.root.render(element))
  const shown = view ?? render(element)
  if (!view) views.push(shown)
  await settle(20)
  return shown
}
async function finishIn(chat: Chat, wsId: string, rootPath: string, reply = 'Done.') {
  await sendToConversation(chat, wsId, rootPath, 'Do the thing.')
  agentEvents.working(chat.id)
  agentEvents.reply(chat.id, reply)
  agentEvents.settled(chat.id)
  await wait()
}

test('T-U-109 switching workspace swaps the watched conversation and the stack', async () => {
  const view = await show(WS, ROOT)
  const host = view.host
  expect(host.querySelector('[data-voice-view]')!.getAttribute('data-voice-workspace')).toBe(WS)
  expect(host.querySelector('[data-voice-conversation="a-watched"]')).not.toBeNull()
  expect(stackIds(host)).toStrictEqual(['a-working'])

  await show(OTHER, OTHER_ROOT, view)
  expect(host.querySelector('[data-voice-view]')!.getAttribute('data-voice-workspace')).toBe(OTHER)
  expect(host.querySelector('[data-voice-conversation="b-watched"]')).not.toBeNull()
  expect(host.querySelector('[data-voice-conversation="a-watched"]')).toBeNull()
  expect(stackIds(host)).toStrictEqual(['b-asking'])

  // And back: each workspace kept its own watched conversation.
  await show(WS, ROOT, view)
  expect(host.querySelector('[data-voice-conversation="a-watched"]')).not.toBeNull()
  expect(stackIds(host)).toStrictEqual(['a-working'])
  expect([watchedChatId(WS), watchedChatId(OTHER)]).toStrictEqual(['a-watched', 'b-watched'])
})

test('T-U-109 a card click in one workspace changes only that workspace\'s watched conversation', async () => {
  const view = await show(OTHER, OTHER_ROOT)
  click(view.host.querySelector('[data-voice-conversation-card="b-asking"]'))
  expect([watchedChatId(WS), watchedChatId(OTHER)]).toStrictEqual(['a-watched', 'b-asking'])
  expect(api.projectChatsWatchedSet).toHaveBeenLastCalledWith(OTHER_ROOT, 'b-asking')
  expect(api.projectChatsWatchedSet).not.toHaveBeenCalledWith(ROOT, expect.anything())
})

test('T-U-109 a transition in another workspace plays no tone and changes nothing in the view', async () => {
  const view = await show(WS, ROOT)
  const before = view.host.innerHTML
  await finishIn(B[1], OTHER, OTHER_ROOT)
  await finishIn(B[1], OTHER, OTHER_ROOT, 'Which column should I rename first?')
  await settle(20)
  expect(played()).toStrictEqual([])
  expect(view.host.innerHTML).toBe(before)
  expect(useVoiceModeStore.getState().strip).toBeNull()
  expect([watchedChatId(WS), watchedChatId(OTHER)]).toStrictEqual(['a-watched', 'b-watched'])
  // The conversation there went on all the same: its turn ran and was recorded.
  expect(api.agentPrompt.mock.calls.map(call => call[0])).toStrictEqual([directAgentKey('b-asking'), directAgentKey('b-asking')])
  expect(useChatsStore.getState().getChat(OTHER_ROOT, 'b-asking')!.voice!.lastActiveAt).toBeGreaterThan(B[1].voice!.lastActiveAt)

  // The same transition in the current workspace is heard.
  await finishIn(A[1], WS, ROOT)
  expect(played()).toStrictEqual(['finished'])
})

test('T-U-109 what was missed in another workspace is not played late on coming back to it', async () => {
  await show(WS, ROOT)
  await finishIn(B[1], OTHER, OTHER_ROOT)
  expect(played()).toStrictEqual([])
  act(() => { useAppStore.setState({ selectedWorkspaceId: OTHER } as never) })
  agentEvents.settled('b-asking')
  await wait()
  expect(played()).toStrictEqual([])
  // Its card is there to be seen, unseen until the user looks.
  const order = stackOrder(cardModels(useChatsStore.getState().getChats(OTHER_ROOT), useAgentOverviewStore.getState().workspaces[OTHER], OTHER).map(card => card.conversation), watchedChatId(OTHER))
  expect(order.map(item => item.chatId)).toStrictEqual(['b-asking'])
})

test('T-U-109 the deck setting is one setting for every workspace', async () => {
  useChatsStore.setState(state => ({ chatsByRoot: { ...state.chatsByRoot,
    [ROOT]: [...A, voiceChat('a-third', { title: 'Third', voice: voiceRecord({ lastActiveAt: Date.now() }) })],
    [OTHER_ROOT]: [...B, voiceChat('b-third', { title: 'Third there', voice: voiceRecord({ lastActiveAt: Date.now() }) })] } }))
  useAgentOverviewStore.setState(state => ({ workspaces: {
    [WS]: [...state.workspaces[WS], inWs(WS, 'a-third', { status: 'working' })],
    [OTHER]: [...state.workspaces[OTHER], inWs(OTHER, 'b-third', { status: 'working' })],
  } }))
  const view = await show(WS, ROOT)
  expect(view.host.querySelector('[data-voice-stack]')).not.toBeNull()
  click(view.host.querySelector('[data-voice-deck-fold]'))
  expect(useSettingsStore.getState().voiceDeckFolded).toBe(true)
  // A plain setting: no workspace in its key or its value.
  expect(api.settingsSet).toHaveBeenLastCalledWith('voiceDeckFolded', true)
  await show(WS, ROOT, view)
  expect(view.host.querySelector('[data-voice-deck]')).not.toBeNull()
  await show(OTHER, OTHER_ROOT, view)
  expect(view.host.querySelector('[data-voice-deck]')).not.toBeNull()
  expect(view.host.querySelector('[data-voice-stack]')).toBeNull()
  expect(view.host.querySelector('[data-voice-deck] [data-voice-conversation-card]')!.getAttribute('data-voice-conversation-card')).toBe('b-asking')
  setDeckFolded(false)
  await show(WS, ROOT, view)
  expect(view.host.querySelector('[data-voice-stack]')).not.toBeNull()
})
