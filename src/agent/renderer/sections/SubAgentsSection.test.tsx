import React, { act } from 'react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../../renderer/interrupts/NeedsInputSection', () => ({ revealInterrupt: vi.fn(async () => {}) }))
vi.mock('../../../renderer/lib/workspace/panelReveal', () => ({ revealPanel: vi.fn(async () => true), resolvePanelLocation: vi.fn(() => undefined) }))
import { revealInterrupt } from '../../../renderer/interrupts/NeedsInputSection'
import { revealPanel } from '../../../renderer/lib/workspace/panelReveal'
import { useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import { usePauseStore } from '../../../renderer/stores/pauseStore'
import type { SubAgentSummary } from '../../../shared/agentOverview'
import { SubAgentsSection, subAgentPauseControl } from './SubAgentsSection'
import { MIN, NOW, WS, ago, click, hoverTooltip, overview, render, seed, seedWorkspace, stubElectron, subAgent, type Rendered } from '../test-support/overviewFixtures'

let view: Rendered | undefined
let api: ReturnType<typeof stubElectron>
beforeEach(() => {
  api = stubElectron({ projectChatsLoad: vi.fn(async () => []) }); seedWorkspace()
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  usePauseStore.setState({ workspaces: {} })
  vi.mocked(revealInterrupt).mockClear(); vi.mocked(revealPanel).mockClear()
})
afterEach(() => { view?.unmount(); view = undefined; vi.useRealTimers() })

function section(...subAgents: SubAgentSummary[]) {
  seed(overview({ subAgents }))
  view = render(<SubAgentsSection actorId="lead" workspaceId={WS} />)
  return view.host
}
const row = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-sub-agent-row="${id}"]`)!
const toggle = (host: HTMLElement, id: string) => click(row(host, id).querySelector('[role="button"]'))
const dot = (host: HTMLElement, id: string) => row(host, id).querySelector<HTMLElement>('[data-agent-status]')!
const name = (host: HTMLElement, id: string) => row(host, id).querySelector<HTMLElement>('[data-sub-agent-name]')!

describe('Sub-agents section (REQ-033)', () => {
  it('T-U-074 collapsed rows: labels only when needed, closed greyed never struck, failed-open red, terminal glyph, stall hourglass, overview order', () => {
    const host = section(
      subAgent({ id: 'work' }),
      subAgent({ id: 'ask', status: 'needs-input' }),
      subAgent({ id: 'broke', status: 'failed' }),
      subAgent({ id: 'held', pause: 'paused', status: 'idle' }),
      subAgent({ id: 'shell', host: 'terminal', stalled: false }),
      subAgent({ id: 'quiet', stalled: true }),
      subAgent({ id: 'done', status: 'closed', outcome: 'done', windowOpen: false }),
      subAgent({ id: 'lost', status: 'closed', outcome: 'failed', windowOpen: false }),
    )
    expect([...host.querySelectorAll('[data-sub-agent-row]')].map(item => item.getAttribute('data-sub-agent-row')))
      .toStrictEqual(['work', 'ask', 'broke', 'held', 'shell', 'quiet', 'done', 'lost'])
    for (const item of host.querySelectorAll<HTMLElement>('[data-sub-agent-row] > [role="button"]')) expect(item.style.height).toBe('30px')
    expect(row(host, 'work').querySelector('[data-small-chip], [data-panel-needs-input]')).toBeNull()
    expect(row(host, 'ask').querySelector('[data-panel-needs-input]')).not.toBeNull()
    expect(row(host, 'broke').querySelector('[data-small-chip="failed"]')!.textContent).toBe('failed')
    expect(dot(host, 'broke').style.color).toBe('var(--status-failed)')
    expect(name(host, 'broke').style.color).toBe('var(--text-primary)')
    expect(row(host, 'held').querySelector('[data-small-chip="pause"]')!.textContent).toBe('paused')
    expect(row(host, 'shell').querySelector('[data-terminal-glyph]')).not.toBeNull()
    expect(row(host, 'work').querySelector('[data-terminal-glyph]')).toBeNull()
    expect(row(host, 'quiet').querySelector('[data-stall-hourglass]')).not.toBeNull()
    expect(row(host, 'work').querySelector('[data-stall-hourglass]')).toBeNull()
    for (const id of ['done', 'lost']) {
      expect(dot(host, id).getAttribute('data-agent-status')).toBe('closed')
      expect(name(host, id).style.color).toBe('var(--text-muted)')
      expect(name(host, id).style.textDecoration).toBe('')
      expect(row(host, id).innerHTML).not.toContain('line-through')
    }
    expect(row(host, 'done').querySelector('[data-small-chip="muted"]')!.textContent).toBe('done')
    expect(row(host, 'lost').querySelector('[data-small-chip="failed"]')!.textContent).toBe('failed')
  })

  it('T-U-075 expanded content per kind; no Stop or Terminate anywhere; no Pause on closed rows', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
    const host = section(
      subAgent({ id: 'work', goal: 'Check Stripe fees' }),
      subAgent({ id: 'ask', status: 'needs-input', activity: 'Which region?', activityKind: 'question' }),
      subAgent({ id: 'broke', status: 'failed', activity: 'Provider error', activityKind: 'error', failure: { source: 'turn-error', text: 'Provider error: 529' } }),
      subAgent({ id: 'shell', host: 'terminal', tokens: undefined, notMetered: true }),
      subAgent({ id: 'done', status: 'closed', outcome: 'done', since: ago(18 * MIN), startedAt: ago(27 * MIN), windowOpen: true, activity: 'Compared the fees', activityKind: 'result', result: { outcome: 'done', summary: 'Stripe is cheapest for EU cards.' } }),
    )
    for (const id of ['work', 'ask', 'broke', 'shell', 'done']) toggle(host, id)
    const body = (id: string) => row(host, id).querySelector<HTMLElement>('[data-sub-agent-body]')!
    expect(body('work').style.padding).toBe('2px 10px 10px 23px')
    expect(body('work').querySelector('[data-row-goal]')!.textContent).toBe('Check Stripe fees')
    expect(body('work').querySelector('[data-row-meta]')!.textContent).toBe('in state 4m9.1k tokensage 12m')
    expect(body('work').querySelector('[data-activity-glyph="browser"]')).not.toBeNull()
    expect(body('ask').querySelector('[data-row-activity]')!.textContent).toBe('“Which region?”')
    expect(body('ask').querySelector<HTMLElement>('[data-row-activity]')!.style.color).toBe('var(--status-needs-input)')
    expect(body('broke').querySelector<HTMLElement>('[data-row-activity]')!.style.color).toBe('var(--status-failed)')
    expect(body('broke').querySelector('[data-row-failure]')!.textContent).toBe('Why it failed · turn errorProvider error: 529')
    expect(body('shell').querySelector('[data-row-meta]')!.textContent).toContain('not metered')
    expect(body('done').querySelector('[data-row-meta]')!.textContent).toBe('closed 18m ago9.1k tokensran 9m')
    expect(body('done').querySelector('[data-row-result]')!.textContent).toBe('Result · doneStripe is cheapest for EU cards.')
    expect(body('done').querySelector('[data-row-pause]')).toBeNull()
    expect(body('work').querySelector('[data-row-pause="pause"]')).not.toBeNull()
    expect(host.textContent).not.toMatch(/\bStop\b|Terminate/)
    expect(host.querySelector('[aria-label="Stop"], [aria-label="Terminate"]')).toBeNull()
  })

  it('T-U-123 hourglass tooltip, Go to window shortcut rule, a row pill that reveals without toggling, and the failure source words', () => {
    const host = section(
      subAgent({ id: 'quiet', lastActivityAt: new Date(Date.now() - 30 * MIN).toISOString(), stalled: true }),
      subAgent({ id: 'open', windowOpen: true }),
      subAgent({ id: 'gone', status: 'closed', outcome: 'done', windowOpen: false, canReopen: true }),
      subAgent({ id: 'lost', status: 'closed', outcome: 'done', windowOpen: false, canReopen: false }),
      subAgent({ id: 'ask', status: 'needs-input' }),
      subAgent({ id: 'flag', status: 'needs-input', actor: { id: 'flag', name: 'flag', host: 'pi', workspaceId: WS, panelId: 'flag-panel', color: '#3b82f6' } }),
      subAgent({ id: 'reported', status: 'failed', failure: { source: 'reported', text: 'x' } }),
      subAgent({ id: 'tool', status: 'failed', failure: { source: 'tool-call', text: 'bash: exit 1' } }),
    )
    expect(hoverTooltip(row(host, 'quiet').querySelector('[data-stall-hourglass]')!)).toBe('quiet 30m')
    expect(row(host, 'open').querySelector('[data-go-to-shortcut]')!.getAttribute('aria-label')).toBe('Go to window')
    expect(row(host, 'gone').querySelector('[data-go-to-shortcut]')!.getAttribute('aria-label')).toBe('Reopen window')
    expect(row(host, 'lost').querySelector('[data-go-to-shortcut]')).toBeNull()
    // The shortcut is hidden until the row is hovered or focused (globals.css).
    expect(row(host, 'open').querySelector('[data-go-to-shortcut]')!.className).toContain('pi-row-hover')
    const css = readFileSync(path.resolve('src/renderer/styles/globals.css'), 'utf8')
    expect(css).toContain('.pi-row .pi-row-hover { display: none; }')
    expect(css).toContain('.pi-row:hover .pi-row-hover, .pi-row:focus-within .pi-row-hover, .pi-row:focus .pi-row-hover { display: inline-flex; }')
    toggle(host, 'gone')
    expect(row(host, 'gone').querySelector('[data-go-to-button]')!.textContent).toBe('Reopen window')
    toggle(host, 'lost')
    expect(row(host, 'lost').querySelector('[data-go-to-button]')).toBeNull()
    expect(row(host, 'lost').querySelector('[data-cannot-reopen]')!.textContent).toBe("Can't reopen — its saved session is no longer available.")

    act(() => useInterruptStore.setState({ pending: [{ id: 'q-ask', state: 'pending', actor: { id: 'ask' } }] as never, resolvedIds: [] }))
    click(row(host, 'ask').querySelector('[data-panel-needs-input]'))
    expect(revealInterrupt).toHaveBeenCalledWith('q-ask')
    expect(row(host, 'ask').getAttribute('data-expanded')).toBeNull()
    click(row(host, 'flag').querySelector('[data-panel-needs-input]'))
    expect(revealPanel).toHaveBeenCalledWith(WS, 'flag-panel')
    expect(row(host, 'flag').getAttribute('data-expanded')).toBeNull()

    toggle(host, 'reported'); toggle(host, 'tool')
    expect(row(host, 'reported').querySelector('[data-row-failure]')!.textContent).toContain('Why it failed · reported by the agent')
    expect(row(host, 'tool').querySelector('[data-row-failure]')!.textContent).toContain('Why it failed · last failed tool call')
  })

  it('T-U-124 an actor-paused row offers Resume; a row paused by its team, the workspace or an ancestor shows a disabled Resume naming the scope', async () => {
    const child = subAgent({ id: 'child', pause: 'paused', status: 'idle' })
    const lineage = [{ id: 'lead', name: 'Lead' }, { id: 'root', name: 'Root' }]
    const none = { workspace: false, teams: [], actors: [] }
    expect(subAgentPauseControl(child, { ...none, actors: ['child'] }, lineage)).toStrictEqual({ action: 'resume', enabled: true })
    expect(subAgentPauseControl(child, { ...none, actors: ['lead'] }, lineage)).toStrictEqual({ action: 'resume', enabled: false, tooltip: 'Paused with Lead' })
    expect(subAgentPauseControl(child, { ...none, teams: ['root'] }, lineage)).toStrictEqual({ action: 'resume', enabled: false, tooltip: 'Paused with the team' })
    expect(subAgentPauseControl(child, { ...none, workspace: true }, lineage)).toStrictEqual({ action: 'resume', enabled: false, tooltip: 'Paused with the workspace' })
    expect(subAgentPauseControl(subAgent({ id: 'child' }), none, lineage)).toStrictEqual({ action: 'pause', enabled: true })

    usePauseStore.setState({ workspaces: { [WS]: { workspace: false, teams: ['lead'], actors: ['mine'] } } })
    const host = section(subAgent({ id: 'mine', pause: 'paused', status: 'idle' }), subAgent({ id: 'team', pause: 'paused', status: 'idle' }))
    toggle(host, 'mine'); toggle(host, 'team')
    const mine = row(host, 'mine').querySelector<HTMLButtonElement>('[data-row-pause]')!
    const team = row(host, 'team').querySelector<HTMLButtonElement>('[data-row-pause]')!
    expect([mine.getAttribute('data-row-pause'), mine.disabled]).toStrictEqual(['resume', false])
    expect([team.getAttribute('data-row-pause'), team.disabled]).toStrictEqual(['resume', true])
    expect(hoverTooltip(row(host, 'team').querySelector('[data-row-pause-wrap]')!)).toBe('Paused with the team')
    await act(async () => { mine.click() })
    expect(api.pauseSet).toHaveBeenCalledWith({ workspaceId: WS, scope: { actor: 'mine' }, paused: false })
  })
})

it('Reopen with no saved chat expands the record with the exact why-line', async () => {
  const { useChatsStore } = await import('../../../renderer/stores/chatsStore')
  useChatsStore.setState({ chatsByRoot: {} })
  const host = section(subAgent({ id: 'missing-chat', status: 'closed', outcome: 'done', windowOpen: false, canReopen: true }))
  await act(async () => { click(row(host, 'missing-chat').querySelector('[data-go-to-shortcut]')) })
  expect(row(host, 'missing-chat').getAttribute('data-expanded')).toBe('true')
  expect(row(host, 'missing-chat').querySelector('[data-navigation-error]')!.textContent).toBe("Can't reopen — its saved session is no longer available.")
  expect(row(host, 'missing-chat').querySelector('[data-go-to-button]')).not.toBeNull()
})


it('T-U-089 jump actions are absent without event references and disabled only when their recorded row is not loaded', () => {
  const host = section(subAgent({ id: 'old' }), subAgent({ id: 'spawned', spawnEvent: { toolCallId: 's' } }), subAgent({ id: 'returned', spawnEvent: { toolCallId: 's2' }, returnEvent: { entryId: 'r' } }))
  for (const id of ['old', 'spawned', 'returned']) toggle(host, id)
  expect(row(host, 'old').querySelector('[aria-label="Spawn in chat"]')).toBeNull()
  expect(row(host, 'spawned').querySelector('[aria-label="Return in chat"]')).toBeNull()
  for (const label of ['Spawn in chat', 'Return in chat']) {
    const button = row(host, 'returned').querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
    expect(button.disabled).toBe(true)
    expect(hoverTooltip(button.parentElement!)).toBe('Not in the loaded chat')
  }
})
it('T-I-073 seen pending questions have muted Waiting for you text that reveals without expanding', () => {
  useInterruptStore.setState({ pending: [{ id: 'seen-question', actor: { id: 'ask' }, state: 'pending', seenAt: 10 }] as never })
  const host = section(subAgent({ id: 'ask', status: 'waiting-on-user' }))
  expect(row(host, 'ask').querySelector('[data-panel-needs-input]')).toBeNull()
  const waiting = [...row(host, 'ask').querySelectorAll('button')].find(button => button.textContent === 'Waiting for you')!
  expect(waiting.className).toContain('text-muted')
  expect(waiting.style.flexShrink).toBe('1')
  const nameStyle = name(host, 'ask').style
  expect(parseFloat(nameStyle.minWidth) - parseFloat(nameStyle.paddingRight)).toBeGreaterThanOrEqual(50)
  expect(name(host, 'ask').style.flexShrink).toBe('0')
  click(waiting)
  expect(revealInterrupt).toHaveBeenCalledWith('seen-question')
  expect(row(host, 'ask').hasAttribute('data-expanded')).toBe(false)
})
it('T-I-099 the parent\'s sub-agent row keeps the Needs You pill while its question sits on another window, and the pill reveals that question', () => {
  useInterruptStore.setState({ pending: [{ id: 'q-elsewhere', state: 'pending', actor: { id: 'ask' }, workspaceId: WS, sourceBoardId: 'board-1', surfaceId: 'board-panel' }] as never, resolvedIds: [] })
  const host = section(subAgent({ id: 'ask', status: 'needs-input' }))
  const pill = row(host, 'ask').querySelector<HTMLButtonElement>('[data-panel-needs-input]')!
  expect(pill.textContent).toBe('Needs You')
  click(pill)
  expect(revealInterrupt).toHaveBeenCalledWith('q-elsewhere')
  expect(row(host, 'ask').hasAttribute('data-expanded')).toBe(false)
})
it('T-I-032 T-I-069 three-question row keeps its name before the pill and drops the pill label on measured narrow resize', async () => {
  const callbacks = new Map<Element, (entries: Array<{ contentRect: { width: number } }>) => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: Array<{ contentRect: { width: number } }>) => void) {}
    observe(element: Element) { callbacks.set(element, this.callback) }
    disconnect() {}
  })
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(320)
  api.needsYouDismiss = vi.fn(async () => ({ seen: [], failed: [] }))
  useInterruptStore.setState({ pending: ['q1', 'q2', 'q3'].map(id => ({ id, state: 'pending', actor: { id: 'ask' } })) as never })
  try {
    const host = section(subAgent({ id: 'ask', status: 'needs-input', actor: { id: 'ask', name: 'Research assistant with a long name', host: 'pi', workspaceId: WS, panelId: 'ask-panel', color: '#3b82f6' } }))
    const agentRow = row(host, 'ask'), agentName = name(host, 'ask')
    let pill = agentRow.querySelector<HTMLButtonElement>('[data-panel-needs-input]')!
    expect(agentName.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(agentName.classList.contains('flex-1')).toBe(true)
    expect(pill.textContent).toBe('Needs You')
    expect(pill.querySelector('[data-needs-you-count]')).toBeNull()
    act(() => callbacks.get(agentRow)!([{ contentRect: { width: 240 } }]))
    pill = agentRow.querySelector('[data-panel-needs-input]')!
    expect(pill.textContent).toBe('')
    expect(pill.getAttribute('aria-label')).toBe('Needs You')
    expect(pill.querySelector('svg')).not.toBeNull()
    expect(agentName.textContent).toBe('Research assistant with a long name')
    expect(agentName.classList.contains('truncate')).toBe(true)
    expect(agentName.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    click(pill)
    expect(revealInterrupt).toHaveBeenCalledWith('q1')
    expect(agentRow.hasAttribute('data-expanded')).toBe(false)
    const wrap = agentRow.querySelector<HTMLElement>('[data-needs-you-pill]')!
    const dismiss = wrap.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')!
    expect(dismiss.style.display).toBe('none')
    act(() => wrap.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(dismiss.style.display).toBe('inline-flex')
    await act(async () => dismiss.click())
    expect(api.needsYouDismiss).toHaveBeenCalledWith({ actorId: 'ask', workspaceId: 'ws' })
    expect(agentRow.hasAttribute('data-expanded')).toBe(false)
  } finally { width.mockRestore(); vi.unstubAllGlobals() }
})
