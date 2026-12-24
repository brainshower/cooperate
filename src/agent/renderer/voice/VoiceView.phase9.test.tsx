// Phase 9's right-sidebar requirements (REQ-037), held by the Voice view now
// that it has the Cate Agent view's place: the same header, the overview — as
// the flyout beside the sidebar since Voice REQ-041 amended REQ-037 — and
// status published for the sidebar's conversations.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
vi.mock(import('../../../renderer/voice/tones'), () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
vi.mock('../../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
import { PiAgentFrame } from '../PiAgentFrame'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useStatusStore } from '../../../renderer/stores/statusStore'
import { useSlideOutPrefs, useSlideOutOpen } from '../slideout/slideOutPrefs'
import { click, overview, render, seed, subAgent, type Rendered } from '../test-support/overviewFixtures'
import { installVoiceConversations } from './voiceConversations'
import { watchConversation } from './watched'
import { SIDEBAR_STATUS_KEY, VoiceView } from './VoiceView'
import { ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, voiceRecord, WS } from './test-support/voiceFixtures'

/** A conversation that has opened the overview by itself before (Voice
 *  REQ-042): here only the button opens it, as Phase 9 has it. */
const seen = (id: string) => voiceChat(id, { voice: voiceRecord({ overviewAutoOpened: true }) })

const ACTOR = `cate-agent:${WS}:cate-direct:side`
let views: Rendered[] = []
let uninstall: () => void
beforeEach(() => {
  stubVoiceElectron()
  useSlideOutOpen.setState({ panels: {} })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-cate-agent-host') === 'sidebar' ? 340 : this.getAttribute('data-cate-agent-host') === 'panel' ? 360 : 0 })
  // The flyout anchors to the sidebar's box; jsdom measures nothing, so the sidebar reports one.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = this.hasAttribute('data-sidebar-scrollarea') ? { top: 0, bottom: 1000, left: 1260, right: 1600 } : { top: 0, bottom: 0, left: 0, right: 0 }
    return { ...box, width: box.right - box.left, height: box.bottom - box.top, x: box.left, y: box.top, toJSON() {} } as DOMRect
  })
  seedVoice([seen('side')], { watched: 'side' })
  useSlideOutPrefs.setState({ collapsed: [] })
  seed(overview({ id: ACTOR, name: 'Side', status: 'needs-input', activity: 'Which region should I check first?', activityKind: 'question',
    subAgents: [subAgent({ id: 'w1' })], files: [{ path: '/repo/a.md', marker: 'read', writeDeleted: false, lastAt: new Date().toISOString(), history: [] }] }))
  uninstall = installVoiceConversations()
})
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = []; vi.useRealTimers(); vi.restoreAllMocks() })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }
async function sidebar() { const host = show(<div data-sidebar-scrollarea><VoiceView wsId={WS} rootPath={ROOT} /></div>); await settle(20); return host }
const flyout = () => document.body.querySelector<HTMLElement>('[data-slideout]')

describe('The sidebar Pi chat in the Voice view (Phase 9 REQ-037)', () => {
  it('T-I-048 hides only the idle clock and keeps the stacked goal and activity layout', async () => {
    const data = overview({ id: ACTOR, status: 'idle', activity: null })
    seed(data)
    const host = await sidebar()
    const header = host.querySelector('[data-voice-header]')!
    expect(header.querySelector('[data-status-chip="idle"]')?.textContent).toBe('Finished')
    expect(header.querySelector('[data-header-goal]')?.textContent).toBe(data.goal)
    expect(header.querySelector('[data-stat-line]')).not.toBeNull()
    expect(header.querySelector('[data-header-time], [data-stall-chip]')).toBeNull()
    act(() => seed({ ...data, status: 'working', activity: 'Reading the brief', activityKind: 'file' }))
    expect(header.querySelector('[data-header-line] [data-header-time]')).not.toBeNull()
    expect(header.querySelector('[data-header-activity-line]')?.textContent).toBe('Reading the brief')
  })

  it('T-U-081 renders the header and the overview flyout for the watched chat, publishes status, and puts the activity on its own line', async () => {
    const host = await sidebar()
    expect(host.querySelector('[data-cate-agent-host="sidebar"]')).not.toBeNull()
    expect(host.querySelector('[data-cate-agent-host="sidebar"] [data-cate-agent-header-block] [data-header-goal]')!.textContent).toBe('Compare three payment providers')
    expect(host.querySelector('[data-panel-needs-input]')).not.toBeNull()
    // Activity on its own line below the status line; time at the status line's right end.
    const line = host.querySelector('[data-header-activity-line]')!
    expect(line.textContent).toBe('Which region should I check first?')
    expect(host.querySelector('[data-header-line] [data-header-activity]')).toBeNull()
    expect(host.querySelector('[data-header-line] .ml-auto [data-header-time]')).not.toBeNull()
    click(host.querySelector('[data-slideout-button]'))
    // Voice REQ-041 c2: the overview is a flyout beside the sidebar, not an overlay inside it.
    expect(host.querySelector('[data-slideout]')).toBeNull()
    expect(flyout()!.getAttribute('data-slideout')).toBe('flyout')
    expect(useStatusStore.getState().workspaces[WS]?.terminals[SIDEBAR_STATUS_KEY]?.agentState).toBe('waitingForInput')

    // Render at a stubbed 360px canvas width; jsdom does not measure geometry.
    const panel = show(<PiAgentFrame workspaceId={WS} actorId={ACTOR}><div /></PiAgentFrame>)
    expect(panel.querySelector('[data-header-activity-line]')).toBeNull()
    expect(panel.querySelector('[data-header-line] [data-header-activity]')!.textContent).toBe('Which region should I check first?')
  })

  it('T-U-105 the sidebar view draws no canvas glow and no dock-tab dot for its chats', async () => {
    const host = await sidebar()
    expect(host.querySelector('[data-glow-for]')).toBeNull()
    expect(host.querySelector('[data-tab-panel-id]')).toBeNull()
    // Its published status is keyed to no panel, so no canvas node or dock tab can read it.
    expect(SIDEBAR_STATUS_KEY).toBe('cate-agent-sidebar')
    const panels = (useChatsStore.getState().chatsByRoot[ROOT] ?? []).map(chat => chat.hostPanelId)
    expect(panels).not.toContain(SIDEBAR_STATUS_KEY)
  })

  it('T-U-126 with the flyout closed no section renders under the header; open, the sections render only in the flyout, without the agent name', async () => {
    const host = await sidebar()
    expect(document.body.querySelector('[data-section]')).toBeNull()
    click(host.querySelector('[data-slideout-button]'))
    expect(host.querySelector('[data-section]')).toBeNull()
    const sections = [...document.body.querySelectorAll('[data-section]')]
    expect(sections.map(section => section.getAttribute('data-section'))).toEqual(['sub-agents', 'files'])
    for (const section of sections) expect(section.closest('[data-slideout="flyout"]')).not.toBeNull()
    expect([...document.body.querySelectorAll('[data-section-title]')].map(title => title.textContent)).toEqual(['Sub-agents', 'Files'])
    act(() => { flyout()!.querySelector<HTMLElement>('[aria-label="Close In this chat"]')!.click() })
  })
})

test('T-U-081 keeps the sidebar drawer open when the watched conversation changes, and swaps its sections', async () => {
  const other = `cate-agent:${WS}:cate-direct:second`
  seedVoice([seen('side'), seen('second')], { watched: 'side' })
  seed(overview({ id: ACTOR, subAgents: [subAgent({ id: 'first-worker' })] }),
    overview({ id: other, subAgents: [subAgent({ id: 'second-worker' })] }))
  const host = await sidebar()
  click(host.querySelector('[data-slideout-button]'))
  await settle(30)
  expect(flyout()!.querySelector('[data-sub-agent-row="first-worker"]')).not.toBeNull()
  act(() => watchConversation(WS, ROOT, 'second', 'card'))
  await settle(10)
  expect(flyout()?.getAttribute('data-slideout-open')).toBe('true')
  expect(flyout()!.querySelector('[data-sub-agent-row="second-worker"]')).not.toBeNull()
  expect(flyout()!.querySelector('[data-sub-agent-row="first-worker"]')).toBeNull()
  act(() => watchConversation(WS, ROOT, 'side', 'card'))
  await settle(10)
  expect(flyout()?.getAttribute('data-slideout-open')).toBe('true')
  expect(flyout()!.querySelector('[data-sub-agent-row="first-worker"]')).not.toBeNull()
  click(flyout()!.querySelector('[aria-label="Close In this chat"]'))
  act(() => watchConversation(WS, ROOT, 'second', 'card'))
  await settle(10)
  expect(flyout()?.getAttribute('data-slideout-open')).not.toBe('true')
})
