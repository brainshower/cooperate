import React, { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentFailure } from '../../../shared/agentOverview'
import { AgentHeader } from './AgentHeader'
import { CateAgentPanelChrome } from '../AgentPanelChrome'
import { useTeamStore } from '../../../renderer/stores/teamStore'
import { useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import type { TeamNode } from '../../../shared/types'
import { ChatThread } from '../ChatThread'
import { useCodingStore, type CodingMessage } from '../codingStore'
import { WS, click, overview, render, seed, seedWorkspace, stubElectron, type Rendered } from '../test-support/overviewFixtures'
import { useAppStore } from '../../../renderer/stores/appStore'

let view: Rendered | undefined
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} }); stubElectron(); Element.prototype.scrollIntoView = vi.fn() })
afterEach(() => { view?.unmount(); view = undefined; vi.useRealTimers(); vi.unstubAllGlobals() })

it('T-I-044 T-U-26.1.14 T-U-26.1.17 T-U-26.1.74 puts status and controls in one row and offers team pause only with a team', async () => {
  const data = overview({ status: 'working', pause: 'pausing' })
  const lead = { id: data.actor.id, displayName: 'Lead', kind: 'agent', role: 'researcher', color: '#123', createdAt: '' } as const
  const worker = { ...lead, id: 'worker', parentActorId: lead.id }
  const installTeam = (children: TeamNode[]) => useTeamStore.setState({
    workspaces: { [WS]: { ownerActors: [lead, worker], roots: [{ actor: lead, children }] } },
  })
  const previousTeam = useTeamStore.getState()
  const previousInterrupts = useInterruptStore.getState()
  const previousApp = useAppStore.getState()
  const pause = vi.fn(async () => ({ workspace: false, teams: [lead.id], actors: [] }))
  stubElectron({ pauseSet: pause })
  seed(data)
  seedWorkspace({ board: { id: 'board', title: 'Research board', type: 'kanban' } })
  installTeam([])
  try {
    view = render(<CateAgentPanelChrome workspaceId={WS} actorId={lead.id} overview={data} />)
    const region = view.host.querySelector('[data-cate-agent-header-block]')!
    expect(region.children).toHaveLength(1)
    expect(region.querySelectorAll('[data-header-line]')).toHaveLength(1)
    expect(region.querySelector('[data-panel-header], [data-owner-dot]')).toBeNull()
    const left = region.querySelector('[data-header-left]')!
    const right = region.querySelector('[data-header-right]')!
    expect([...left.children].map(node => node.textContent)).toStrictEqual(['Working', 'researcher', 'pausing…', data.activity, expect.any(String)])
    expect([...right.querySelectorAll('button')].map(node => node.getAttribute('aria-label'))).toStrictEqual(['Take a stats snapshot', 'In this chat'])

    act(() => installTeam([{ actor: worker, children: [] }]))
    // The same controls fit at the collapse threshold.
    for (const narrow of [false, true]) {
      const chrome = (marked: boolean) => <CateAgentPanelChrome workspaceId={WS} actorId={lead.id}
        overview={data} narrow={narrow}
        timeline={marked ? { open: false, toggle: vi.fn() } : undefined}
        reading={{ view: { width: 'medium', details: 'hidden' }, available: narrow ? 360 : 800, fontSize: 16, onChange: vi.fn() }}/>
      act(() => view!.root.render(chrome(true)))
      act(() => installTeam([{ actor: worker, children: [] }]))
      const controls = [...region.querySelectorAll('button')]
      expect(controls.map(node => node.getAttribute('aria-label'))).toStrictEqual(['Timeline','Pause','Find in this chat','View: details and width','In this chat'])
      expect(controls.every(node => node.tabIndex === 0 && !node.disabled)).toBe(true)
      expect(region.textContent).not.toContain(data.actor.name)
      act(() => view!.root.render(chrome(false)))
      expect(region.querySelector('[aria-label="Timeline"]')).toBeNull()
    }
    act(() => view!.root.render(<CateAgentPanelChrome workspaceId={WS} actorId={lead.id} overview={data}/>))
    const teamPause = right.querySelector('[aria-label="Pause"]')!
    expect([...right.querySelectorAll('button')]).toStrictEqual([right.querySelector('[data-stat-line]'), teamPause, right.querySelector('[data-slideout-button]')])
    await act(async () => click(teamPause))
    expect(pause).toHaveBeenCalledExactlyOnceWith({ workspaceId: WS, scope: { team: lead.id }, paused: true })

    act(() => useInterruptStore.setState({ pending: [{
      id: 'q', actor: lead, state: 'pending', workspaceId: WS, askerPanelId: 'lead-panel',
      surfaceId: 'board', source: 'ask_user', reason: 'disambiguate-input',
    }] as never }))
    expect([...left.children].slice(0, 4).map(node => node.textContent)).toStrictEqual(['Waiting for you', 'Questions on Research board ↗', 'researcher', 'pausing…'])
  } finally {
    act(() => {
      useTeamStore.setState(previousTeam, true)
      useInterruptStore.setState(previousInterrupts, true)
      useAppStore.setState(previousApp, true)
    })
  }
})

function Transcript() {
  const messages = useCodingStore(state => state.panels['failure-chat']?.messages ?? [])
  return <ChatThread messages={messages} running={false} scrollKey="failure-chat" />
}
const messages: CodingMessage[] = [
  { id: 't0', type: 'tool', toolCallId: 'call-read', name: 'read', args: {}, status: 'success', result: 'Read' },
  { id: 't1', type: 'tool', toolCallId: 'call-report', name: 'report_outcome', args: { outcome: 'failed' }, status: 'success', result: 'Could not reach the API' },
  { id: 's1', type: 'system', kind: 'error', text: 'First error' },
  { id: 't2', type: 'tool', toolCallId: 'call-bash', name: 'bash', args: {}, status: 'error', error: 'bash: exit 1' },
  { id: 's2', type: 'system', kind: 'error', text: 'Provider error' },
]

it.each([
  ['reported', { source: 'reported', text: 'Could not reach the API', toolCallId: 'call-report' }, 't1'],
  ['turn error', { source: 'turn-error', text: 'Provider error' }, 's2'],
  ['reloaded turn error', { source: 'turn-error', text: 'Reloaded provider error' }, 'a1'],
  ['tool call', { source: 'tool-call', text: 'bash: exit 1', toolCallId: 'call-bash' }, 't2'],
] as const)('T-I-015 "Why it failed" scrolls to and highlights the %s row, and the highlight clears after about 2 s', (_label, failure: AgentFailure, target) => {
  vi.useFakeTimers()
  const data = overview({ status: 'failed', activity: failure.text, activityKind: 'error', failure })
  seed(data)
  useCodingStore.setState({ panels: { 'failure-chat': { messages: _label === 'reloaded turn error' ? [...messages, { id: 'a1', type: 'assistant', text: 'Reloaded provider error', stopReason: 'error' }] : messages } } } as never)
  view = render(<div data-cate-agent-host="panel"><AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} /><Transcript /></div>)
  const link = view.host.querySelector<HTMLButtonElement>('[data-why-failed]')!
  expect(link.textContent).toBe('Why it failed')
  expect(link.style.color).toBe('var(--focus-blue)')
  click(link)
  // A row inside a folded work run opens the run first, then scrolls a frame later.
  act(() => { vi.advanceTimersToNextFrame() })
  const row = view.host.querySelector(`[data-message-id="${target}"]`)!
  expect(row.closest('[hidden]')).toBeNull()
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(row)
  expect(view.host.querySelectorAll('[data-jump-highlight]')).toHaveLength(1)
  expect(row.hasAttribute('data-jump-highlight')).toBe(true)
  act(() => { vi.advanceTimersByTime(1900) })
  expect(row.hasAttribute('data-jump-highlight')).toBe(true)
  act(() => { vi.advanceTimersByTime(200) })
  expect(row.hasAttribute('data-jump-highlight')).toBe(false)
})

it('T-I-015 a closed-failed agent keeps the link; a done agent has none', () => {
  let data = overview({ status: 'closed', outcome: 'failed', failure: { source: 'turn-error', text: 'x' } })
  seed(data)
  view = render(<div data-cate-agent-host="panel"><AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} /></div>)
  expect(view.host.querySelector('[data-why-failed]')).not.toBeNull()
  view.unmount()
  data = overview({ status: 'closed', outcome: 'done' })
  seed(data)
  view = render(<div data-cate-agent-host="panel"><AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} /></div>)
  expect(view.host.querySelector('[data-why-failed]')).toBeNull()
})
