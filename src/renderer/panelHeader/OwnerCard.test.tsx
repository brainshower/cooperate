import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OwnerCard, type OwnerCardData } from './OwnerCard'
import { OwnerZone } from './OwnerZone'
import { PanelHeader } from './PanelHeader'
import { actors, board } from '../kanban/fixtures.test-support'
import { usePauseStore } from '../stores/pauseStore'
import { useTeamStore } from '../stores/teamStore'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div'); document.body.append(host)
let root = createRoot(host)
const data = (): OwnerCardData => ({ actors, presentation: { dot: actors[1] }, owner: actors[1].id, creator: actors[0].id, createdAt: board.created_at, participants: actors.map(a => a.id), worked: [], visibility: 'private', history: [] })
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve() }) }
it('shows the child name as the heading and its immediate parent as owner', () => {
  const input = data()
  const parent = { ...actors[1], displayName: 'Blog Skills Tools Audit' }
  const child = { ...actors[1], id: 'child', displayName: 'topic-research-test-3', parentActorId: parent.id }
  input.actors = [actors[0], parent, child]
  input.owner = child.id
  input.presentation = { dot: child, parentDot: parent }
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  const header = host.querySelector('[data-owner-section="Owner"]')!
  expect(header.querySelector('.font-semibold')?.textContent).toBe(child.displayName)
  expect(header.textContent).toContain(`Owner · ${parent.displayName}`)
  expect(header.textContent).not.toContain('sub-agent of')
  expect(header.textContent).toContain(`Started by ${parent.displayName}`)
  expect(header.textContent).toContain('Created by Matt')
})
it.each([['agent', 'agent'], ['human', 'person']] as const)('preserves the parentless %s owner label', (kind, label) => {
  const input = data()
  input.presentation = { dot: { ...actors[1], kind, parentActorId: undefined } }
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  expect(host.querySelector('[data-owner-section="Owner"]')?.textContent).toContain(`Owner · ${label}`)
})
vi.mock('../interrupts/NeedsInputSection', () => ({ revealInterrupt: vi.fn() }))
beforeEach(() => { useTeamStore.setState({ workspaces: {} }); usePauseStore.setState({ workspaces: {} }); window.electronAPI = {} as never })
afterEach(() => { act(() => root.unmount()); root = createRoot(host) })
it('T-I-013 / T-I-016 / T-I-019 / T-U-019: section order, labeled facts, capability lines and empty sections', () => {
  const input = data(); input.presentation.dot = { ...actors[1], role: 'researcher', workerLaunch: { systemPrompt: '', allowedTools: ['browser_*', 'ask_user'] } }
  input.history = Array.from({ length: 25 }, (_, i) => ({ actor: actors[1].id, timestamp: new Date(Date.parse(board.created_at) - i * 1000).toISOString(), label: `write ${24 - i}` }))
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  expect([...host.querySelectorAll('[data-owner-section]')].map(el => el.getAttribute('data-owner-section'))).toStrictEqual(['Owner', 'Role', 'Contributors', 'History'])
  expect(host.querySelector('[data-role-name]')?.textContent).toBe('researcher')
  expect([...host.querySelectorAll('[data-capability-line]')].map(el => el.textContent)).toStrictEqual(["✕Can't edit files", '✓Uses the browser', "✕Can't change boards", "✕Can't change maps", '✓Asks you', "✕Can't start sub-agents"])
  expect(host.textContent).toContain("Can't edit files"); expect(host.textContent).toContain('Uses the browser')
  expect(host.textContent).toContain('Created by Matt'); expect(host.querySelectorAll('time')).toHaveLength(20)
  expect([...host.querySelectorAll('[data-owner-history-row] > span.min-w-0')].map(el => el.textContent)).toStrictEqual(Array.from({ length: 20 }, (_, i) => `write ${24 - i}`))
  act(() => root.render(<OwnerCard data={data()} onClose={() => {}} trigger={null} />))
  expect(host.querySelector('[data-owner-section="Role"]')).toBeNull(); expect(host.querySelector('[data-owner-section="History"]')).toBeNull()
})
it('T-I-014: outside click and Escape close an occluding dialog', () => {
  const close = vi.fn()
  act(() => root.render(<OwnerCard data={data()} onClose={close} trigger={null} />))
  expect(host.querySelector('[role="dialog"][data-browser-occluder]')).not.toBeNull()
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  act(() => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  expect(close).toHaveBeenCalledTimes(2)
})
it('T-I-021 / T-I-026: owner tag, visibility, no editing for a viewer', () => {
  act(() => root.render(<OwnerCard data={{ ...data(), onInvite: vi.fn(), onRemove: vi.fn(), canManage: false }} onClose={() => {}} trigger={null} />))
  expect(host.textContent).toContain('Private'); expect(host.textContent).toContain('owner')
  expect(host.querySelector('button')).toBeNull()
})
it('T-I-006 / T-I-022 / T-I-005 / T-I-009: pending owner read keeps user-only invite stable; toggle closes', async () => {
  window.electronAPI.teamState = vi.fn(() => new Promise<import('../../shared/types').TeamState>(() => {}))
  await act(async () => root.render(<PanelHeader identity="Board" owner={<OwnerZone workspaceId="ws" panelId="p" kind="board" actors={actors} record={{ ...board, owner: actors[0].id, created_by: actors[0].id }} history={[]} canManage onInvite={vi.fn()} onRemove={vi.fn()} />} />))
  expect(host.querySelector('[data-owner-dot]')).toBeNull()
  await click(host.querySelector('[aria-label="Invite contributors"]')!)
  expect([...host.querySelectorAll('[data-owner-section]')].map(el => el.getAttribute('data-owner-section'))).toStrictEqual(['Contributors'])
  expect(host.textContent).not.toContain('Unclaimed')
  await click(host.querySelector('[aria-label="Invite contributors"]')!)
  expect(host.querySelector('[role="dialog"]')).toBeNull()
})
it('T-I-023 / T-I-024: picker excludes humans, ended actors and members; double click invites once', async () => {
  const invite = vi.fn().mockResolvedValue({ ok: true })
  const input = data(); input.actors = [...actors, { ...actors[1], id: 'new', displayName: 'Scout' }, { ...actors[1], id: 'ended', displayName: 'Ended', endedAt: 'today' }]; input.canManage = true; input.onInvite = invite
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  await click([...host.querySelectorAll('button')].find(el => el.textContent === '＋ Invite')!)
  const row = [...host.querySelectorAll('button')].find(el => el.textContent === 'Scout')!
  expect(row).toBeTruthy(); expect(host.textContent).not.toContain('Ended')
  await act(async () => { row.click(); row.click(); await Promise.resolve() })
  expect(invite).toHaveBeenCalledExactlyOnceWith('new')
  expect(host.querySelector('[aria-label="Filter contributors"]')).toBeNull()
})
it('T-I-025: removing assigned contributor needs confirmation; owner has no remove button', async () => {
  const remove = vi.fn().mockResolvedValue({ ok: true })
  const input = data(); input.owner = actors[0].id; input.canManage = true; input.onRemove = remove; input.assigned = { [actors[1].id]: 3 }
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  expect(host.querySelector('[aria-label="Remove contributor Matt"]')).toBeNull()
  await click(host.querySelector('[aria-label="Remove contributor Alice"]')!)
  expect(host.textContent).toContain('Remove Alice? 3 cards become unassigned.')
  expect(remove).not.toHaveBeenCalled()
  await click([...host.querySelectorAll('button')].find(el => el.textContent === 'Remove')!)
  expect(remove).toHaveBeenCalledExactlyOnceWith(actors[1].id)
})
it('T-I-006 / T-I-008 / T-I-017 / T-I-018: pending read is stable, live color push updates card and subagent pause targets root team', async () => {
  const child = { ...actors[1], id: 'child', displayName: 'Scout', parentActorId: actors[1].id, role: 'researcher' }
  window.electronAPI.pauseSet = vi.fn().mockResolvedValue({ workspace: false, teams: [actors[1].id], actors: [] })
  useTeamStore.getState().setState('ws', { roots: [{ actor: actors[1], children: [{ actor: child, children: [] }] }] })
  await act(async () => root.render(<PanelHeader identity="Board" owner={<OwnerZone workspaceId="ws" panelId="p" kind="board" actors={[...actors, child]} record={{ ...board, owner: child.id }} history={[]} canManage onInvite={vi.fn()} onRemove={vi.fn()} />} />))
  expect(host.querySelectorAll('[aria-label="Pause"]')).toHaveLength(1)
  await click(host.querySelector('[aria-label="Pause"]')!)
  expect(window.electronAPI.pauseSet).toHaveBeenCalledWith({ workspaceId: 'ws', scope: { team: actors[1].id }, paused: true })
  await click(host.querySelector('[data-owner-dot]')!)
  expect(host.querySelectorAll('[aria-label^="Resume"], [aria-label="Pause"]')).toHaveLength(1)
  expect(host.querySelector('[role="dialog"] [aria-label^="Resume"], [role="dialog"] [aria-label="Pause"]')).toBeNull()
  act(() => useTeamStore.getState().setState('ws', { roots: [], ownerActors: [{ ...child, color: '#d05c5c' }] }))
  expect((host.querySelector('[data-owner-dot] [data-owner-mark]') as HTMLElement).style.background).toBe('rgb(208, 92, 92)')
  expect((host.querySelector('[data-owner-section="Owner"] [data-owner-mark]') as HTMLElement).style.background).toBe('rgb(208, 92, 92)')
  expect(host.querySelector('[aria-label="Pause"]')).toBeNull()
})
it('removed historical contributors stay listed and can be invited again', async () => {
  const input = data(); input.owner = actors[0].id; input.participants = [actors[0].id]; input.worked = [actors[1].id]; input.canManage = true; input.onInvite = vi.fn(); input.onRemove = vi.fn()
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  expect(host.textContent).toContain('Alice')
  expect(host.querySelector('[aria-label="Remove contributor Alice"]')).toBeNull()
  await click([...host.querySelectorAll('button')].find(el => el.textContent === '＋ Invite')!)
  expect(host.querySelector('[aria-label="Filter contributors"]')).not.toBeNull()
  expect([...host.querySelectorAll('button')].some(el => el.textContent === 'Alice')).toBe(true)
})
it('Map invite records tag the participant, not the inviting caller', async () => {
  const guest = { ...actors[1], id: 'guest', displayName: 'Scout' }
  await act(async () => root.render(<PanelHeader identity="Map" owner={<OwnerZone workspaceId="ws" panelId="p" kind="map" actors={[...actors, guest]} record={{ ...board, participants: [...board.participants, guest.id] }} history={[{ actor: actors[0].id, action: 'participant-added', participant: guest.id, ts: board.created_at }]} canManage onInvite={vi.fn()} onRemove={vi.fn()} />} />))
  await click(host.querySelector('[data-owner-dot]')!)
  const row = [...host.querySelectorAll('[data-owner-section="Contributors"] .group')].find(el => el.textContent?.includes('Scout'))!
  expect(row.textContent).toContain('invited')
})

it('T-I-013: parentless owners show only a recorded starter; legacy owners stay unknown', () => {
  const input = data()
  const render = (startedBy?: import('../../shared/types').Actor['startedBy']) => {
    input.presentation.dot = { ...actors[1], parentActorId: undefined, startedBy }
    act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  }
  render({ kind: 'actor', actorId: actors[0].id })
  expect(host.textContent).toContain('Started by Matt')
  render({ kind: 'extension' })
  expect(host.textContent).toContain('Started by an extension')
  render({ kind: 'background' })
  expect(host.textContent).toContain('Started by a background process')
  render()
  expect(host.textContent).not.toContain('Started by')
})

it('T-I-023: picker excludes a nonparticipant human and owner, filters names and shows subagent chain', async () => {
  const input = data(); input.participants = []; input.canManage = true; input.onInvite = vi.fn()
  input.actors = [...actors, { ...actors[1], id: 'child', displayName: 'Scout', parentActorId: actors[1].id }]
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  await click([...host.querySelectorAll('button')].find(el => el.textContent === '＋ Invite')!)
  const picker = host.querySelector('[data-owner-section] div[data-browser-occluder]')!
  expect([...picker.querySelectorAll('button')].map(el => el.textContent)).toStrictEqual(['ScoutAlice › Scout'])
  const filter = picker.querySelector('input')!
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'missing'); filter.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(picker.querySelector('button')).toBeNull()
})
it('T-I-024 / T-I-021: pushed invitation tags clear after work; subagent parent dots, owner tag and visibility', () => {
  const input = data(); input.canManage = true
  const child = { ...actors[1], id: 'child', displayName: 'Scout', parentActorId: actors[1].id }
  input.actors = [...actors, child]; input.participants = [...input.participants!, child.id]; input.invited = [child.id]
  const render = () => act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  render()
  const rows = () => [...host.querySelectorAll('[data-owner-section="Contributors"] .group')]
  const row = () => rows().find(el => el.textContent?.includes('Scout'))!
  expect(row().textContent).toContain('invited'); expect(row().querySelector('[data-owner-parent]')).not.toBeNull()
  expect(rows().find(el => el.textContent?.includes('Alice'))?.textContent).toBe('Aliceowner')
  input.worked = [child.id]; input.visibility = 'workspace'; render()
  expect(row().textContent).not.toContain('invited'); expect(row().textContent).toContain('Alice › Scout')
  expect(host.textContent).toContain('Workspace')
})
it('T-I-025: Cancel keeps assignment; unassigned contributor removes immediately; singular confirm', async () => {
  const remove = vi.fn().mockResolvedValue({ ok: true })
  const input = data(); input.owner = actors[0].id; input.canManage = true; input.onRemove = remove; input.assigned = { [actors[1].id]: 1 }
  const render = () => act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  render(); await click(host.querySelector('[aria-label="Remove contributor Alice"]')!)
  expect(host.textContent).toContain('1 card becomes unassigned.')
  await click([...host.querySelectorAll('button')].find(el => el.textContent === 'Cancel')!)
  expect(remove).not.toHaveBeenCalled(); expect(host.textContent).not.toContain('becomes unassigned')
  input.assigned = {}; render(); await click(host.querySelector('[aria-label="Remove contributor Alice"]')!)
  expect(remove).toHaveBeenCalledExactlyOnceWith(actors[1].id)
})

it('T-I-015: converted panel sources contain no legacy badge, owner pill or creator button', async () => {
  const { readFileSync } = await import('node:fs')
  for (const path of ['src/renderer/panels/KanbanPanel.tsx', 'src/renderer/map/MapView.tsx']) {
    const source = readFileSync(path, 'utf8')
    expect(source).not.toMatch(/data-panel-owner-badge|PanelAttributionBadge|OwnerPill|CreatorButton/)
    const sheet = source.slice(source.indexOf('<SettingsSheet'), source.indexOf('</SettingsSheet>'))
    expect(sheet).not.toMatch(/title="(?:Owner|Contributors|Role|History)"|Created by/)
  }
})

it('T-U-008: an invited-only agent does not reveal an owner dot', async () => {
  await act(async () => root.render(<PanelHeader identity="Board" owner={<OwnerZone workspaceId="ws" panelId="p" kind="board" actors={actors} record={{ ...board, owner: actors[0].id, created_by: actors[0].id, participants: actors.map(actor => actor.id) }} history={[{ actor: actors[0].id, action: 'participant-added', participant: actors[1].id, ts: board.created_at }]} canManage onInvite={vi.fn()} onRemove={vi.fn()} />} />))
  expect(host.querySelector('[data-owner-dot]')).toBeNull()
  expect(host.querySelector('[aria-label="Invite contributors"]')).not.toBeNull()
})

it.each(['board', 'map'] as const)('T-I-022: %s invite only without dot opens only Contributors', async kind => {
  const render = async (owner: string) => act(async () => root.render(<PanelHeader identity={kind} owner={<OwnerZone workspaceId="ws" panelId="p" kind={kind} actors={actors} record={{ ...board, owner, created_by: actors[0].id }} history={[]} canManage onInvite={vi.fn()} onRemove={vi.fn()} />} />))
  await render(actors[0].id)
  expect(host.querySelector('[data-owner-dot]')).toBeNull()
  await click(host.querySelector('[aria-label="Invite contributors"]')!)
  expect([...host.querySelectorAll('[data-owner-section]')].map(el => el.getAttribute('data-owner-section'))).toStrictEqual(['Contributors'])
  await click(host.querySelector('[aria-label="Invite contributors"]')!)
  await render(actors[1].id)
  expect(host.querySelector('[data-owner-dot]')).not.toBeNull()
  expect(host.querySelector('[aria-label="Invite contributors"]')).toBeNull()
})
it('T-I-023: Invite hidden when no eligible agents remain', () => {
  const input = data(); input.canManage = true; input.onInvite = vi.fn()
  input.actors = [...actors, { ...actors[1], id: 'finished', endedAt: '2026-10-04', displayName: 'Finished' }]
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  expect(host.querySelector('[data-owner-section="Contributors"]')).not.toBeNull()
  expect([...host.querySelectorAll('button')].map(el => el.textContent)).not.toContain('＋ Invite')
  expect(host.querySelector('[aria-label="Filter contributors"]')).toBeNull()
})
it('T-I-017: icon-only pause precedes dot, all state tooltips, and team of one has no pause', async () => {
  vi.useFakeTimers()
  try {
    const child = { ...actors[1], id: 'child', displayName: 'Scout', parentActorId: actors[1].id }
    useTeamStore.getState().setState('ws', { roots: [{ actor: actors[1], children: [{ actor: child, children: [] }] }] })
    await act(async () => root.render(<PanelHeader identity="Board" owner={<OwnerZone workspaceId="ws" panelId="p" kind="board" actors={[...actors, child]} record={board} history={[]} canManage onInvite={vi.fn()} onRemove={vi.fn()} />} />))
    for (const [paused, working, label] of [[false, false, 'Pause'], [true, true, 'pausing…'], [true, false, 'Resume · paused']] as const) {
      act(() => usePauseStore.getState().put('ws', { workspace: false, teams: paused ? [actors[1].id] : [], actors: [], workingActorIds: working ? [child.id] : [] }))
      const buttons = [...host.querySelectorAll('[data-header-zone="owner"] button')]
      expect(buttons).toHaveLength(2)
      expect(buttons[0].getAttribute('aria-label')).toBe(label)
      expect(buttons[1].hasAttribute('data-owner-dot')).toBe(true)
      expect(buttons[0].textContent).toBe('')
      expect(buttons[0].querySelector('svg')).not.toBeNull()
      act(() => buttons[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
      await act(async () => vi.advanceTimersByTimeAsync(300))
      expect(document.querySelector('body > div.pointer-events-none')?.textContent).toBe(label)
      act(() => buttons[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
    }
    act(() => useTeamStore.getState().setState('ws', { roots: [{ actor: actors[1], children: [] }] }))
    expect(host.querySelectorAll('[data-header-zone="owner"] button')).toHaveLength(1)
    expect(host.querySelector('[data-header-zone="owner"] button')?.hasAttribute('data-owner-dot')).toBe(true)
  } finally { vi.useRealTimers() }
})

it('T-I-022: non-record panel implementations cannot mount the record-only invite chrome', async () => {
  const { readFileSync } = await import('node:fs')
  // Bounded Phase 15 panel inventory; Pi's header lives in its chrome component.
  for (const path of ['src/renderer/panels/TerminalPanel.tsx', 'src/renderer/panels/BrowserPanel.tsx', 'src/renderer/panels/EditorPanel.tsx', 'src/renderer/panels/DocumentPanel.tsx', 'src/agent/renderer/AgentPanel.tsx', 'src/agent/renderer/AgentPanelChrome.tsx']) {
    expect(readFileSync(path, 'utf8'), path).not.toMatch(/\bOwnerZone\b|InvitePicker|Invite contributors|UserPlus/)
  }
})

it('T-I-024: Escape closes the nested invite picker before the owner card', async () => {
  const input = data(); input.participants=[]; input.owner=actors[0].id; input.canManage=true; input.onInvite=vi.fn()
  const close=vi.fn()
  act(() => root.render(<OwnerCard data={input} onClose={close} trigger={null} />))
  await click([...host.querySelectorAll('button')].find(el => el.textContent === '＋ Invite')!)
  act(() => host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})))
  expect(host.querySelector('input')).toBeNull()
  expect(close).not.toHaveBeenCalled()
  act(() => document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})))
  expect(close).toHaveBeenCalledOnce()
})


it('T-I-027: owner card and open invite picker are covered by Browser occlusion', async () => {
  const { BROWSER_OCCLUDER_SELECTOR } = await import('../panels/BrowserPanel')
  const input = { ...data(), owner: actors[0].id, participants: [], canManage: true, onInvite: vi.fn(async () => {}) }
  act(() => root.render(<OwnerCard data={input} onClose={() => {}} trigger={null} />))
  expect(host.querySelector('[aria-label="Owner card"]')?.matches(BROWSER_OCCLUDER_SELECTOR)).toBe(true)
  await click([...host.querySelectorAll('button')].find(button => button.textContent?.includes('Invite'))!)
  const field = host.querySelector('[aria-label="Filter contributors"]')!
  expect(field).not.toBeNull()
  expect(field.parentElement!.matches(BROWSER_OCCLUDER_SELECTOR)).toBe(true)
})
