// Test Plan: voice-interface §4.3.2
import { act } from 'react'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useTeamStore } from '../../../renderer/stores/teamStore'
import type { SubAgentSummary } from '../../../shared/agentOverview'
import { installVoiceConversations } from './voiceConversations'
import { overviewHasContent, VoiceRowOne } from './VoiceRowOne'
import { VoiceView } from './VoiceView'
import { watchedChatId } from './watched'
import { actorOf, click, overviewFor, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Api, type Rendered } from './test-support/voiceFixtures'

let api: Api
let views: Rendered[] = []
let uninstall: () => void
beforeEach(() => { api = stubVoiceElectron(); seedVoice([voiceChat('c1')], { watched: 'c1' }); uninstall = installVoiceConversations(); useTeamStore.setState({ workspaces: {} } as never) })
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = [] })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }
const worker = { actor: { id: 'w1', name: 'Worker', host: 'pi', parentId: actorOf('c1'), workspaceId: WS }, status: 'working', goal: 'g', activity: null, activityKind: null, since: new Date().toISOString(), startedAt: new Date().toISOString(), stalled: false, windowOpen: true, canReopen: false } as SubAgentSummary

function row(props: Partial<Parameters<typeof VoiceRowOne>[0]> = {}) {
  const handlers = { onNew: vi.fn(), onToggleOverview: vi.fn() }
  const host = show(<VoiceRowOne workspaceId={WS} overviewOpen={false} {...handlers} {...props} />)
  return { host, row: host.querySelector<HTMLElement>('[data-voice-row-one]')!, ...handlers }
}

// Voice Chats in Nav T-U-1B.4.01 (REQ-011 c1): History left row one; the nav lists every conversation.
test('T-U-068 T-U-1B.4.01 Voice · + · overview, in that order; no History button, no tabs and no attribution badge', () => {
  const { row: element, onNew } = row()
  expect(element.querySelector('.voice-row-title')!.textContent).toBe('Voice')
  const order = [...element.children].map(child => child.getAttribute('class')?.split(' ')[0] ?? child.tagName)
  expect(order[0]).toBe('voice-row-title')
  expect(order[1]).toBe('voice-row-spacer')
  const controls = [...element.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))
  expect(controls).toStrictEqual(['New conversation', 'In this chat'])
  expect(element.querySelector('[data-voice-history-button], [data-voice-history-back]')).toBeNull()
  expect(element.textContent).not.toContain('History')
  expect(element.hasAttribute('data-history')).toBe(false)
  expect(element.querySelector('[role="tablist"], [role="tab"], [data-chat-tab], [data-tab-panel-id]')).toBeNull()
  expect(element.querySelector('[data-attribution-badge], [data-panel-attribution]')).toBeNull()
  click(element.querySelector('[data-voice-plus]'))
  expect(onNew).toHaveBeenCalledOnce()
})

test('T-U-068 pause shows only when the watched conversation has sub-agents', () => {
  const alone = row({ actorId: actorOf('c1'), overview: overviewFor('c1') })
  expect([...alone.row.querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? button.textContent)).toStrictEqual(['New conversation', 'In this chat'])
  // A team of two: Phase 9's TeamPauseControl, between + and the overview button.
  useTeamStore.setState({ workspaces: { [WS]: { roots: [{ actor: { id: actorOf('c1') }, children: [{ actor: { id: 'w1' }, children: [] }] }] } } } as never)
  const team = row({ actorId: actorOf('c1'), overview: overviewFor('c1', { subAgents: [worker] }) })
  const labels = [...team.row.querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? button.getAttribute('title') ?? 'pause')
  expect(labels).toHaveLength(3)
  expect(labels[0]).toBe('New conversation')
  expect(labels[2]).toBe('In this chat')
  // No conversation watched: no pause, whatever the workspace holds.
  expect(row({ actorId: undefined }).row.querySelectorAll('button')).toHaveLength(2)
})

test('T-U-068 the overview button is dimmed until the conversation has something to show', () => {
  expect(overviewHasContent(undefined)).toBe(false)
  expect(overviewHasContent(overviewFor('c1'))).toBe(false)
  expect(overviewHasContent(overviewFor('c1', { subAgents: [worker] }))).toBe(true)
  expect(overviewHasContent(overviewFor('c1', { files: [{ path: '/repo/a.md', marker: 'read', writeDeleted: false, lastAt: '', history: [] }] as never }))).toBe(true)
  const empty = row({ actorId: actorOf('c1'), overview: overviewFor('c1') })
  expect(empty.row.querySelector('[data-voice-overview]')!.getAttribute('data-dim')).toBe('true')
  click(empty.row.querySelector('[data-slideout-button]'))
  expect(empty.onToggleOverview).not.toHaveBeenCalled()
  const full = row({ actorId: actorOf('c1'), overview: overviewFor('c1', { subAgents: [worker] }) })
  expect(full.row.querySelector('[data-voice-overview]')!.getAttribute('data-dim')).toBe('false')
  expect(full.row.querySelector('[data-slideout-badge]')!.textContent).toBe('1')
  click(full.row.querySelector('[data-slideout-button]'))
  expect(full.onToggleOverview).toHaveBeenCalledOnce()
})

test('T-U-068 + creates and watches an empty conversation, without recording', async () => {
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('c1')] } })
  const host = show(<VoiceView wsId={WS} rootPath={ROOT} />)
  await settle(10)
  expect(watchedChatId(WS)).toBe('c1')
  click(host.querySelector('[data-voice-plus]'))
  await settle(20)
  const chats = useChatsStore.getState().getChats(ROOT)
  expect(chats).toHaveLength(2)
  const created = chats[1]
  expect(created.voice).toMatchObject({ createdVia: 'plus', model: { provider: 'google', id: 'gemini-3.6-flash' }, thinkingLevel: 'low', overviewAutoOpened: false })
  expect(created.model).toStrictEqual({ provider: 'google', model: 'gemini-3.6-flash' })
  expect(watchedChatId(WS)).toBe(created.id)
  expect(api.projectChatsWatchedSet).toHaveBeenLastCalledWith(ROOT, created.id)
  // Empty: no messages, nothing prompted, no recording.
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(host.querySelector('[data-voice-card]')).toBeNull()
  expect(host.querySelector(`[data-voice-conversation="${created.id}"] [data-voice-thread-empty]`)).not.toBeNull()
  expect(host.querySelector('[data-voice-header]')).toBeNull()
  expect(host.querySelector('[data-voice-composer] textarea')).not.toBeNull()
})

test('T-U-068 every row-one button has its B.9 tooltip on hover — New conversation and In this chat', async () => {
  const { row: element } = row({ overview: overviewFor('c1', { subAgents: [worker] }) })
  const hover = async (target: Element) => {
    act(() => { target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    const tip = [...document.body.querySelectorAll<HTMLElement>('div.fixed.pointer-events-none')].at(-1)?.textContent ?? null
    act(() => { target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
    return tip
  }
  await expect(hover(element.querySelector('[data-voice-plus]')!)).resolves.toBe('New conversation')
  await expect(hover(element.querySelector('[data-voice-overview] button')!)).resolves.toBe('In this chat')
  // The span keeps its place in the row: the tooltip's wrapper takes no box.
  expect(element.querySelector('[data-voice-overview]')!.parentElement!.className).toBe('contents')
})

test('keeps the In this chat tooltip inside the right edge of the voice view',()=>{
  vi.useFakeTimers()
  try {
    const trigger=row().row.querySelector<HTMLElement>('[data-voice-overview]')!
    act(()=>trigger.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})))
    act(()=>vi.advanceTimersByTime(300))
    const tooltip=document.querySelector<HTMLElement>('[role=tooltip]')
    expect(tooltip?.textContent).toBe('In this chat')
    expect(tooltip?.style.transform).toBe('translateX(-100%)')
  } finally { vi.useRealTimers() }
})
