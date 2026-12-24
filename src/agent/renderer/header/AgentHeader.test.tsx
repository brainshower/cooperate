import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../../renderer/interrupts/NeedsInputSection', () => ({ revealInterrupt: vi.fn(async () => {}) }))
import { revealInterrupt } from '../../../renderer/interrupts/NeedsInputSection'
import { useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import type { AgentOverview } from '../../../shared/agentOverview'
import { AgentHeader } from './AgentHeader'
import { SlideOutButton, slideOutBadge } from './SlideOutButton'
import { MIN, NOW, WS, ago, click, hoverTooltip, key, overview, render, seed, stubElectron, subAgent, type Rendered } from '../test-support/overviewFixtures'

let view: Rendered | undefined
beforeEach(() => { stubElectron(); useInterruptStore.setState({ pending: [], resolvedIds: [] }); vi.mocked(revealInterrupt).mockClear() })
afterEach(() => { view?.unmount(); view = undefined; vi.useRealTimers() })

function header(data: AgentOverview, props: Partial<React.ComponentProps<typeof AgentHeader>> = {}) {
  seed(data)
  view = render(<div data-cate-agent-host="panel"><AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} {...props} /></div>)
  return view.host
}
const chip = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-status-chip] > span')

describe('AgentHeader (REQ-027)', () => {
  it('T-U-063 renders each status with its chip word and token, the pill for needs input, pause, stall and closed', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
    for (const [status, word, token] of [['working', 'Working', 'status-working'], ['waiting-on-sub-agents', 'Waiting on sub-agents', 'status-waiting'], ['failed', 'Failed', 'status-failed'], ['idle', 'Idle', 'text-secondary']] as const) {
      const host = header(overview({ status }))
      expect(chip(host)!.textContent).toBe(word)
      expect(chip(host)!.style.color).toBe(`var(--${token})`)
      view!.unmount(); view = undefined
    }
    let host = header(overview({ status: 'needs-input', activity: 'Which option do you want?', activityKind: 'question' }))
    expect(host.querySelector('[data-status-chip]')).toBeNull()
    expect(host.querySelector('[data-panel-needs-input]')!.getAttribute('aria-label')).toBe('Needs You')
    view!.unmount(); view = undefined

    host = header(overview({ status: 'working', pause: 'pausing' }))
    const line = host.querySelector('[data-header-left]')!
    expect(line.children[1].textContent).toBe('pausing…')
    expect(host.querySelector('[data-header-time]')!.textContent).toBe('4m')
    view!.unmount(); view = undefined

    host = header(overview({ status: 'working', stalled: true, lastActivityAt: ago(30 * MIN) }))
    expect(host.querySelector('[data-stall-chip]')!.textContent).toBe('quiet 30m')
    expect(host.querySelector('[data-header-time]')).toBeNull()
    view!.unmount(); view = undefined

    host = header(overview({ status: 'closed', outcome: 'failed', since: ago(18 * MIN), activity: 'Returned a partial comparison', activityKind: 'result', failure: { source: 'turn-error', text: 'Provider error' } }))
    expect(chip(host)!.textContent).toBe('Closed · failed')
    expect(chip(host)!.style.color).toBe('var(--status-failed)')
    expect(host.querySelector('[data-header-activity]')!.textContent).toBe('Returned a partial comparison')
    expect(host.querySelector('[data-header-time]')!.textContent).toBe('18m ago')
    view!.unmount(); view = undefined

    host = header(overview({ status: 'closed', outcome: 'done' }))
    expect(chip(host)!.textContent).toBe('Closed · done')
    expect(chip(host)!.style.color).toBe('var(--text-muted)')
    view!.unmount(); view = undefined

  })

  it('T-I-042 never renders a goal row or editor in a canvas window', () => {
    for (const goal of [null, 'Compare three payment providers']) {
      const host = header(overview({ status: 'idle', goal }))
      expect(host.querySelector('[data-header-goal], .pi-goal-row, [data-goal-pencil]')).toBeNull()
      view!.unmount(); view = undefined
    }
  })

  it('T-I-047 hides idle time, preserves active time and Quiet, and keeps elapsed time for closed agents', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
    for (const [status, expected] of [
      ['idle', undefined], ['working', '4m'], ['waiting-on-user', '4m'],
      ['waiting-on-sub-agents', '4m'], ['needs-input', '4m'], ['closed', '4m ago'],
    ] as const) {
      const host = header(overview({ status, activity: null }))
      expect(host.querySelector('[data-header-time]')?.textContent).toBe(expected)
      view!.unmount(); view = undefined
    }
    const host = header(overview({ status: 'working', stalled: true, lastActivityAt: ago(30 * MIN) }))
    expect(host.querySelector('[data-stall-chip]')?.textContent).toBe('quiet 30m')
    expect(host.querySelector('[data-header-time]')).toBeNull()
  })

  it('T-I-045 collapses the chip and hides tokens at narrow widths, while taking a snapshot', async () => {
    const snapshot = vi.fn(async () => ({ entryId: 'snapshot' }))
    stubElectron({ agentSnapshotStats: snapshot })
    Element.prototype.scrollIntoView = vi.fn()
    const data = overview({ status: 'working' })
    data.stats.context = { used: 33, window: 100 }
    seed(data)
    const tree = (narrow: boolean, withContext = true) => <div data-cate-agent-host="panel">
      <AgentHeader workspaceId={WS} actorId={data.actor.id} overview={withContext ? data : { ...data, stats: { ...data.stats, context: undefined } }} narrow={narrow} />
      <div data-pi-transcript><div data-message-id="snapshot">Snapshot</div></div>
    </div>
    view = render(tree(false))
    expect(chip(view.host)?.textContent).toBe('Working')
    expect(view.host.querySelector('[data-stat-line]')?.textContent).toContain('9.1k')
    act(() => view!.root.render(tree(true)))
    const status = view.host.querySelector('[data-status-chip]')!
    expect(status.textContent).toBe('')
    expect(status.querySelector('[data-agent-status="working"]')).not.toBeNull()
    const stats = view.host.querySelector<HTMLButtonElement>('[data-stat-line]')!
    expect(stats.textContent).toBe('33%')
    await act(async () => stats.click())
    expect(snapshot).toHaveBeenCalledExactlyOnceWith('lead')
    expect(view.host.querySelector('[data-message-id="snapshot"][data-jump-highlight]')).not.toBeNull()
    act(() => view!.root.render(tree(true, false)))
    expect(stats.textContent).toBe('')
    expect(stats.querySelector('svg')).not.toBeNull()
    expect(stats.disabled).toBe(false)
  })

  it('T-U-064 the slide-out badge counts sub-agents; orange for needs input, red for failed-open, orange wins, none without sub-agents', () => {
    expect(slideOutBadge([])).toBeNull()
    expect(slideOutBadge([subAgent({ id: 'a' }), subAgent({ id: 'b', status: 'closed', outcome: 'done' })])).toStrictEqual({ count: 2, tone: 'neutral' })
    expect(slideOutBadge([subAgent({ id: 'a', status: 'needs-input' })])).toStrictEqual({ count: 1, tone: 'needs-input' })
    expect(slideOutBadge([subAgent({ id: 'closed-window', status: 'failed', windowOpen: false })])).toStrictEqual({ count: 1, tone: 'neutral' })
    expect(slideOutBadge([subAgent({ id: 'a', status: 'failed', windowOpen: true })])).toStrictEqual({ count: 1, tone: 'failed' })
    expect(slideOutBadge([subAgent({ id: 'a', status: 'failed', windowOpen: true }), subAgent({ id: 'b', status: 'needs-input' })])!.tone).toBe('needs-input')
    view = render(<SlideOutButton open={false} onToggle={() => {}} subAgents={[subAgent({ id: 'a', status: 'failed', windowOpen: true }), subAgent({ id: 'b' })]} />)
    const badge = view.host.querySelector<HTMLElement>('[data-slideout-badge]')!
    expect(badge.textContent).toBe('2')
    expect(badge.style.background).toBe('var(--status-failed)')
    view.unmount(); view = render(<SlideOutButton open={false} onToggle={() => {}} subAgents={[]} />)
    expect(view.host.querySelector('[data-slideout-badge]')).toBeNull()
  })

  it('T-U-120 slide-out button is a focusable toggle; activity shows its full text in the app Tooltip; the glyph follows activityKind', () => {
    let open = false
    const toggle = vi.fn(() => { open = !open })
    view = render(<SlideOutButton open={open} onToggle={toggle} subAgents={[]} />)
    const button = view.host.querySelector<HTMLButtonElement>('[data-slideout-button]')!
    expect(button.tagName).toBe('BUTTON')
    expect(button.tabIndex).toBe(0)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    key(button, 'Enter'); key(button, ' ')
    expect(toggle).toHaveBeenCalledTimes(2)
    act(() => view!.root.render(<SlideOutButton open onToggle={toggle} subAgents={[]} />))
    expect(button.getAttribute('aria-expanded')).toBe('true')
    view.unmount(); view = undefined

    const longActivity = `Running ${'npm run build && '.repeat(12)}`
    const host = header(overview({ goal: 'Compare Stripe, Adyen and Mollie fees for EU card payments and recommend one for the shop launch', activity: longActivity, activityKind: 'browser' }))
    expect(host.querySelector('[title]')).toBeNull()
    expect(hoverTooltip(host.querySelector('[data-header-activity]')!)).toBe(longActivity)
    expect(host.querySelector('[data-activity-glyph]')!.getAttribute('data-activity-glyph')).toBe('browser')
    view!.unmount(); view = undefined
    for (const kind of ['thinking', 'map', 'search', 'reply', 'tool'] as const) {
      const undrawn = header(overview({ activity: 'Thinking', activityKind: kind }))
      expect(undrawn.querySelector('[data-activity-glyph]')).toBeNull()
      view!.unmount(); view = undefined
    }
  })

  it('T-I-033 T-U-121 a question-flag-only needs input shows no count and jumps to the final assistant message instead of revealing', () => {
    const data = overview({ status: 'needs-input', activity: 'Which one?', activityKind: 'question' })
    seed(data)
    view = render(<div data-cate-agent-host="panel">
      <AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} />
      <div data-pi-transcript>
        <div data-message-id="a1" data-message-role="assistant">Earlier</div>
        <div data-message-id="u1" data-message-role="user">Reply</div>
        <div data-message-id="a2" data-message-role="assistant">Which one?</div>
      </div>
    </div>)
    const pill = view.host.querySelector<HTMLButtonElement>('[data-panel-needs-input]')!
    expect(pill.getAttribute('aria-label')).toBe('Needs You')
    expect(pill.textContent).toBe('Needs You')
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    click(pill)
    expect(revealInterrupt).not.toHaveBeenCalled()
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(view.host.querySelector('[data-message-id="a2"]')!.hasAttribute('data-jump-highlight')).toBe(true)
    expect(view.host.querySelector('[data-message-id="a1"]')!.hasAttribute('data-jump-highlight')).toBe(false)

    // With interrupt records the count-free pill reveals the first.
    view.unmount(); view = undefined
    useInterruptStore.setState({ pending: [
      { id: 'q1', state: 'pending', actor: { id: 'lead' } },
      { id: 'q2', state: 'pending', actor: { id: 'lead' } },
    ] as never, resolvedIds: [] })
    const host = header(data)
    const counted = host.querySelector<HTMLButtonElement>('[data-panel-needs-input]')!
    expect(counted.getAttribute('aria-label')).toBe('Needs You')
    click(counted)
    expect(revealInterrupt).toHaveBeenCalledWith('q1')
  })
})
it('T-I-074 waiting-on-user shows a quiet clickable chip and opens its still-pending question', () => {
  const data = overview({ status: 'waiting-on-user' })
  useInterruptStore.setState({ pending: [{ id: 'seen-question', actor: { id: data.actor.id }, state: 'pending', seenAt: 10 }] as never })
  const host = header(data)
  expect(host.querySelector('[data-panel-needs-input]')).toBeNull()
  const waiting = host.querySelector<HTMLButtonElement>('[aria-label="Waiting for you"]')!
  expect(waiting.textContent).toBe('Waiting for you')
  expect(waiting.querySelector<HTMLElement>('[data-agent-status]')!.style.color).toBe('var(--status-needs-input)')
  click(waiting)
  expect(revealInterrupt).toHaveBeenCalledWith('seen-question')
})
it('T-I-033 T-I-069 three-question status pill has no count; hover Dismiss never reveals and normal click opens the first question', async () => {
  const dismissAPI = vi.fn(async () => ({ seen: [], failed: [] }))
  stubElectron({ needsYouDismiss: dismissAPI })
  const data = overview({ status: 'needs-input', activity: 'Which one?', activityKind: 'question' })
  useInterruptStore.setState({ pending: ['q1', 'q2', 'q3'].map(id => ({ id, state: 'pending', actor: { id: data.actor.id } })) as never })
  const host = header(data)
  const pill = host.querySelector<HTMLButtonElement>('[data-panel-needs-input]')!
  expect(pill.textContent).toBe('Needs You')
  expect(pill.getAttribute('aria-label')).toBe('Needs You')
  expect(pill.querySelector('[data-needs-you-count]')).toBeNull()
  click(pill)
  expect(revealInterrupt).toHaveBeenCalledExactlyOnceWith('q1')
  vi.mocked(revealInterrupt).mockClear()
  const wrap = host.querySelector<HTMLElement>('[data-needs-you-pill]')!
  const dismiss = wrap.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')!
  expect(dismiss.style.display).toBe('none')
  act(() => wrap.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  expect(dismiss.style.display).toBe('inline-flex')
  await act(async () => dismiss.click())
  expect(dismissAPI).toHaveBeenCalledExactlyOnceWith(data.actor.panelId)
  expect(revealInterrupt).not.toHaveBeenCalled()
})

it('T-I-020: role follows status, its portal lists runtime capabilities, and no-role has no chip', async () => {
  const { useTeamStore } = await import('../../../renderer/stores/teamStore')
  const host = header(overview({ status: 'working' }))
  expect(host.querySelector('[data-role-chip]')).toBeNull()
  act(() => useTeamStore.setState({ workspaces: { [WS]: { roots: [], ownerActors: [{ id: 'lead', kind: 'agent', displayName: 'Lead', role: 'researcher', color: 'blue', createdAt: '', workerLaunch: { allowedTools: ['read', 'browser', 'ask_user'] } } as never], ownerGrants: { lead: [] } } } }))
  const role = host.querySelector<HTMLElement>('[data-role-chip]')!
  expect(role.previousElementSibling?.getAttribute('data-status-chip')).toBe('working')
  act(() => role.focus())
  expect(document.body.querySelector('[data-role-popover]')).not.toBeNull()
  expect(document.body.querySelectorAll('[data-role-popover] [data-capability-line]')).toHaveLength(6)
  expect(document.body.querySelector('[data-role-popover]')?.textContent).toContain("Can't edit files")
})

it('T-I-099 Questions on names a concerned window in another renderer and reveals that interrupt', async () => {
  const { useWindowPanelStore } = await import('../../../renderer/stores/windowPanelStore')
  useWindowPanelStore.setState({ panels: [{ panelId:'remote-board',workspaceId:WS,type:'kanban',title:'Research board',boardId:'b' }] as never })
  useInterruptStore.setState({pending:[{id:'remote-question',actor:{id:'lead',displayName:'Lead',kind:'agent',color:'#123'},workspaceId:WS,askerPanelId:'own',surfaceId:'remote-board',source:'ask_user',reason:'disambiguate-input',state:'pending',createdAt:1,blocking:true,reversibility:'reversible',tier:'active',affordances:{accept:true},payload:{questions:[{text:'Choose'}]}}]})
  try {
    const host=header(overview({status:'needs-input'}))
    expect(host.textContent).toContain('Questions on Research board ↗')
    const link=[...host.querySelectorAll('button')].find(b=>b.textContent?.includes('Questions on'))!
    click(link);expect(revealInterrupt).toHaveBeenCalledWith('remote-question')
  } finally { useWindowPanelStore.setState({panels:[]}) }
})

// Phase 23 DGAP-012 (Build Spec C-8): a model server that couldn't be reached reads
// in the header as the chat card says it, not as the raw "Connection error.".
it('T-I-23.1.15 the failed header says an unreachable model server in the card\'s plain words; other failures unchanged', async () => {
  const { useCodingStore } = await import('../codingStore')
  const actorId = 'cate-agent:ws:panel-c8'
  const model = { provider: 'custom-openai-lab', model: 'llama', method: 'custom' as const, endpointName: 'Lab server' }
  const failed = (code: 'providerUnreachable' | 'authFailed', place?: { server: string; address?: string }) => {
    useCodingStore.getState().init('panel-c8')
    useCodingStore.getState().loadMessages('panel-c8', [{ type: 'system', id: 'e1', kind: 'error', text: 'Connection error.', failureCode: code, failingModel: model, ...(place ? { failurePlace: place } : {}) }])
    view?.unmount()
    const host = header(overview({ id: actorId, status: 'failed', activity: 'Connection error.', activityKind: 'error', failure: { source: 'turn-error', text: 'Connection error.', code } }))
    return host.querySelector('[data-header-activity]')?.textContent
  }
  // Remote, a loopback address: the card's sentence, without the loopback sentence (one line).
  expect(failed('providerUnreachable', { server: 'me@build-box', address: 'http://127.0.0.1:8000' })).toBe("The server me@build-box couldn't reach http://127.0.0.1:8000.")
  // Local: the card's local sentence.
  expect(failed('providerUnreachable')).toBe("Can't reach Lab server right now.")
  // Another failure keeps what the header showed before.
  expect(failed('authFailed')).toBe('Connection error.')
})
