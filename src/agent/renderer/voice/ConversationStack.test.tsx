// Voice Interface Test Plan §4.4.1 — the stack in the view (REQ-034 c3, c4).
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
vi.mock(import('../../../renderer/voice/tones'), () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
import type { AgentOverview } from '../../../shared/agentOverview'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { VoiceStack } from './ConversationStack'
import { isSeen } from './stackModel'
import { useVoiceModeStore } from './voiceStore'
import { watchedChatId } from './watched'
import { click, overviewFor, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, voiceRecord, WS, type Api, type Rendered } from './test-support/voiceFixtures'

let api: Api
let views: Rendered[] = []
beforeEach(() => { api = stubVoiceElectron() })
afterEach(() => { views.forEach(view => view.unmount()); views = [] })

const since = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString()
const overviews = (list: AgentOverview[]) => useAgentOverviewStore.setState({ workspaces: { [WS]: list } })
function Watching() {
  return <VoiceStack wsId={WS} rootPath={ROOT} watchedId={watchedChatId(WS)} />
}
async function stack() {
  const view = render(<Watching />); views.push(view)
  await settle()
  const refresh = async () => { act(() => view.root.render(<Watching />)); await settle() }
  return { host: view.host, refresh }
}
const cards = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[data-voice-conversation-card]')].map(card => card.getAttribute('data-voice-conversation-card'))

test('T-U-102 clicking a card makes it the watched conversation; the one watched before becomes a card, because it still qualifies', async () => {
  seedVoice([voiceChat('a'), voiceChat('b')], { watched: 'a' })
  overviews([overviewFor('a', { status: 'working', since: since(30) }), overviewFor('b', { status: 'working', since: since(60) })])
  const { host, refresh } = await stack()
  expect(cards(host)).toStrictEqual(['b'])
  click(host.querySelector('[data-voice-conversation-card="b"]'))
  expect(watchedChatId(WS)).toBe('b')
  expect(api.projectChatsWatchedSet).toHaveBeenLastCalledWith(ROOT, 'b')
  await refresh()
  // a was working when the user left it.
  expect(cards(host)).toStrictEqual(['a'])
})

test('T-U-102 the one watched before does not become a card when it no longer qualifies', async () => {
  // a finished while it was watched, so it has been seen.
  seedVoice([voiceChat('a', { voice: voiceRecord({ lastActiveAt: 100, seenFinishedAt: 100 }) }), voiceChat('b')], { watched: 'a' })
  overviews([overviewFor('a', { status: 'idle' }), overviewFor('b', { status: 'needs-input', activity: 'Which region first?' })])
  const { host, refresh } = await stack()
  expect(cards(host)).toStrictEqual(['b'])
  click(host.querySelector('[data-voice-conversation-card="b"]'))
  expect(watchedChatId(WS)).toBe('b')
  await refresh()
  expect(cards(host)).toStrictEqual([])
  // With an empty stack there is no stack element at all (REQ-034 c3).
  expect(host.querySelector('[data-voice-stack]')).toBeNull()
  expect(host.querySelector('[data-voice-deck-handle]')).toBeNull()
})

test('T-U-102 clicking into a card that had finished marks it seen, so it leaves when the user moves on', async () => {
  seedVoice([voiceChat('a'), voiceChat('b', { voice: voiceRecord({ lastActiveAt: 100 }) })], { watched: 'a' })
  overviews([overviewFor('a', { status: 'working' }), overviewFor('b', { status: 'idle' })])
  const { host, refresh } = await stack()
  expect(cards(host)).toStrictEqual(['b'])
  expect(isSeen(useChatsStore.getState().getChat(ROOT, 'b')!.voice)).toBe(false)
  click(host.querySelector('[data-voice-conversation-card="b"]'))
  expect(isSeen(useChatsStore.getState().getChat(ROOT, 'b')!.voice)).toBe(true)
  await refresh()
  expect(cards(host)).toStrictEqual(['a'])
  click(host.querySelector('[data-voice-conversation-card="a"]'))
  await refresh()
  // b finished and was seen: it is not a card again.
  expect(cards(host)).toStrictEqual([])
  // It is still a conversation of the workspace, for history.
  expect(useChatsStore.getState().getChats(ROOT).map(chat => chat.id)).toStrictEqual(['a', 'b'])
})

test('T-U-102 ✓ clears a card at once and changes nothing else', async () => {
  seedVoice([voiceChat('a'), voiceChat('b'), voiceChat('c')], { watched: 'a' })
  overviews([overviewFor('a', { status: 'working' }), overviewFor('b', { status: 'idle' }), overviewFor('c', { status: 'failed', failure: { source: 'turn-error', text: 'The file is locked' } })])
  const { host, refresh } = await stack()
  expect(cards(host)).toStrictEqual(['b', 'c'])
  click(host.querySelector('[data-voice-conversation-card="c"] [data-voice-card-clear]'))
  await refresh()
  expect(cards(host)).toStrictEqual(['b'])
  expect(watchedChatId(WS)).toBe('a')
  expect(useChatsStore.getState().getChats(ROOT)).toHaveLength(3)
})

test('T-U-102 a card click watches that conversation and folds nothing, and the stack is drawn top-down with the most urgent lowest', async () => {
  seedVoice([voiceChat('w'), voiceChat('fin'), voiceChat('fail'), voiceChat('ask'), voiceChat('work')], { watched: 'w' })
  overviews([
    overviewFor('w', { status: 'idle' }), overviewFor('fin', { status: 'idle', since: since(50) }), overviewFor('fail', { status: 'failed', since: since(40) }),
    overviewFor('ask', { status: 'needs-input', since: since(30) }), overviewFor('work', { status: 'working', since: since(20) }),
  ])
  const { host } = await stack()
  // In the document the last card is the lowest: nearest the watched header.
  expect(cards(host)).toStrictEqual(['work', 'fin', 'fail', 'ask'])
  click(host.querySelector('[data-voice-conversation-card="ask"]'))
  expect(watchedChatId(WS)).toBe('ask')
  expect(useSettingsStore.getState().voiceDeckFolded).toBe(false)
})
