import { BRAND } from '../../shared/brand'
import { QuestionSlideoutHost } from '../questionSlideout/QuestionSlideout'
// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Interrupt, WorkspaceState } from '../../shared/types'
import { releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { setActivePanel } from '../lib/activePanel'
import { useAppStore } from '../stores/appStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { useChatsStore } from '../stores/chatsStore'
import { useCateAgentStore } from '../../agent/renderer/agentChatStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { NeedsInputSection, revealInterrupt } from '../interrupts/NeedsInputSection'

const sharedSearchProbe = vi.hoisted(() => ({ render: vi.fn() }))
vi.mock('../shared/SearchField', async importOriginal => {
  const actual = await importOriginal<typeof import('../shared/SearchField')>()
  const react = await import('react')
  return { ...actual, default: (props: React.ComponentProps<typeof actual.default>) => { sharedSearchProbe.render(props); return react.createElement(actual.default, props) } }
})

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const actor = { id: 'terminal:one', displayName: 'Ada', kind: 'agent' as const, color: '#123456' }
const ask = (overrides: Partial<Interrupt> = {}): Interrupt => ({
  id: 'ask', actor, workspaceId: 'ws-a', askerPanelId: 'terminal-a', source: 'cate-ask',
  reason: 'disambiguate-input', blocking: true, reversibility: 'reversible', tier: 'active',
  affordances: { accept: true, decline: true, cancel: true },
  payload: { questions: [{ text: 'Which source?\nPlease be precise.' }] }, createdAt: 1_000,
  state: 'pending', ...overrides,
})
const workspace = (id: string, name: string, panels: WorkspaceState['panels'] = {}): WorkspaceState => ({
  id, name, color: '#999999', rootPath: `/${id}`, panels,
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  sharedSearchProbe.render.mockClear()
  vi.useFakeTimers()
  vi.setSystemTime(61_000)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  useWindowPanelStore.setState({ panels: [] })
  useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: {} })
  useAppStore.setState({
    selectedWorkspaceId: 'ws-a',
    workspaces: [workspace('ws-a', 'Alpha'), workspace('ws-b', 'Beta')],
    selectWorkspace: async (id: string) => { useAppStore.setState({ selectedWorkspaceId: id }); return true },
  } as never)
  useSettingsStore.setState({ sidebarLayout: { left: ['workspaces'], right: ['cateAgent', 'explorer', 'git', 'search'] } } as never)
  useUIStore.setState({
    activeLeftSidebarView: 'workspaces', activeRightSidebarView: null,
    leftSidebarHidden: false, rightSidebarHidden: true,
  })
  ;(window as unknown as { electronAPI: Partial<Window['electronAPI']> }).electronAPI = {
    interruptClear: vi.fn().mockResolvedValue(undefined),
    interruptRespond: vi.fn().mockResolvedValue(undefined),
    focusWindowPanel: vi.fn().mockResolvedValue(undefined),
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  releaseWorkspaceDockStore('ws-a')
  releaseWorkspaceDockStore('ws-b')
  setActivePanel(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('T-U-5B.2.115 map join uses the existing nonblocking Needs Input row and answer form', async () => {
  const record = ask({ id: 'join-new', askerPanelId: undefined, source: 'ask_user', reason: 'join-request', blocking: false,
    narrative: 'The human assigned me to compare the sources.', payload: { mapId: 'map_123456', mapName: 'Plan' } })
  act(() => { useInterruptStore.setState({ pending: [record] }); root.render(<><NeedsInputSection /><QuestionSlideoutHost /></>) })
  const row = host.querySelector('[data-interrupt-id="join-new"]')!
  expect(row.textContent).toContain('Ada asks to join map Plan')
  expect(row.querySelector('[data-actor-dot]')).not.toBeNull()
  expect(row.querySelector('[data-reason-chip]')?.textContent).toBe('join-request')
  expect(row.textContent).toContain('1m')
  expect(row.querySelector('[data-interrupt-narrative]')?.classList.contains('line-clamp-2')).toBe(true)
  const panel = document.createElement('div'); panel.dataset.panelHost = 'map-panel'; panel.dataset.workspaceId = 'ws-a'; host.append(panel)
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { 'map-panel': { id: 'map-panel', type: 'map', mapId: 'map_123456', title: 'Plan' } as never })] })
  await act(async () => { await revealInterrupt(record.id) })
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('Ada asks to join map Plan')
  expect(dialog.textContent).toContain(record.narrative)
  const accept = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Accept')!
  expect(accept.disabled).toBe(false)
  act(() => accept.click())
  expect(window.electronAPI.interruptRespond).toHaveBeenCalledWith({ id: record.id, resolution: 'accept' })
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: [record.id] }))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

import MapView, { resetMapSessionHints } from './MapView'
import Breadcrumb from './Breadcrumb'
import { SlideOut } from '../../agent/renderer/slideout/SlideOut'
import MapPanel from '../panels/MapPanel'
import { mapSnapshot, mapActors, node } from './fixtures.test-support'
import { requestResourceRevealConfirmed } from '../shared/resourceReveal'
import { subscribeToMapState, useMapStore } from './mapStore'
import { getMapPanelMemory } from './panelMemory'
const action = vi.fn(), markRead = vi.fn()
beforeEach(() => { action.mockReset(); markRead.mockReset(); resetMapSessionHints() })
async function renderMap(data = mapSnapshot(), key = 'one') { await act(async () => { root.render(<MapView key={key} snapshot={data} actors={mapActors} writable sessionKey={data.map.id} onAction={action} onMarkRead={markRead} />) }) }
async function drillNode(title: string) { const target = [...host.querySelectorAll('[data-node-face]')].find(item => item.querySelector('[data-node-title]')?.textContent === title)!; expect(target).toBeTruthy(); await act(async () => target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))) }
async function click(element: Element | null | undefined) { expect(element).toBeTruthy(); await act(async () => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
function button(label: string) { return [...host.querySelectorAll('button')].find(item => item.getAttribute('aria-label') === label || item.textContent === label) ?? [...document.querySelectorAll('[role="menu"] button')].find(item => item.getAttribute('aria-label') === label || item.textContent === label) }
async function key(value: string, element: Element | null = host.querySelector('section[aria-label="Map"]'), options: KeyboardEventInit = {}) { expect(element).toBeTruthy(); await act(async () => { element!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options })) }) }
async function input(element: HTMLInputElement | HTMLTextAreaElement | null, value: string) { expect(element).toBeTruthy(); await act(async () => { Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(element, value); element!.dispatchEvent(new Event('input', { bubbles: true })) }) }
const face = (id: string) => host.querySelector<HTMLElement>(`[data-node-id="${id}"]`)
const ids = () => [...host.querySelectorAll('[data-node-id]')].map(item => item.getAttribute('data-node-id'))
async function submit() { await act(async () => { host.querySelector('form[aria-label="Add node"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) }) }
async function menu(id: string) { await act(async () => { face(id)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) }) }

it('T-U-5B.2.42 Levels offers exactly 1, 2, 3 and cannot extend the automatic bands', async () => { await renderMap(); expect([...host.querySelectorAll('[aria-label="Levels"] button')].map(item => item.textContent)).toStrictEqual(['1', '2', '3']); await click(button('3')); expect(ids()).toStrictEqual(['alpha', 'beta', 'gamma', 'zeta']); await key('4'); expect(ids()).not.toContain('delta') })
it('T-U-5B.2.43 N live root children render N columns', async () => { await renderMap(mapSnapshot([node('one'), node('two'), node('hidden', null, { hidden: true })])); expect(host.querySelectorAll('[data-map-column]')).toHaveLength(2) })
it('T-U-5B.2.44 expanded children stay as indented rows in the same column', async () => { await renderMap(); await click(button('Expand beta')); await click(button('Expand gamma')); expect(face('delta')!.closest('[data-map-column]')).toBe(face('alpha')!.closest('[data-map-column]')); expect((face('delta')!.closest('[data-map-row]') as HTMLElement).style.marginLeft).toBe('30px') })
it('T-U-5B.2.45 tiers below first are sibling rows rather than nested boxes', async () => { await renderMap(); await click(button('3')); expect(face('beta')!.closest('[data-map-row]')!.parentElement).toBe(face('gamma')!.closest('[data-map-row]')!.parentElement); expect(face('gamma')!.getAttribute('data-chrome')).toBe('outline'); expect(face('gamma')!.className).toContain('border-subtle'); expect(face('gamma')!.parentElement!.className).not.toMatch(/border|rounded/) })
it('T-U-5B.2.46 collapsed parent has closed caret and live child count', async () => { await renderMap(); expect(button('Expand beta')?.getAttribute('aria-expanded')).toBe('false'); expect(face('beta')!.querySelector('[data-child-count]')?.textContent).toBe('1') })
it('T-U-5B.2.47 expanded parent has open caret and hides count', async () => { await renderMap(); await click(button('Expand beta')); expect(button('Collapse beta')?.getAttribute('aria-expanded')).toBe('true'); expect(face('beta')!.querySelector('[data-child-count]')).toBeNull() })
it('T-U-5B.2.48 childless face retains gutter without caret or count', async () => { await renderMap(); expect(face('zeta')!.querySelector('[data-caret-gutter]')?.className).toContain('w-[9px]'); expect(face('zeta')!.querySelector('[data-caret-gutter] button')).toBeNull(); expect(face('zeta')!.querySelector('[data-child-count]')).toBeNull() })
it('T-U-5B.2.49 all three states hold on section headers', async () => { await renderMap(); expect(face('alpha')!.getAttribute('data-chrome')).toBe('section'); expect(face('alpha')!.querySelector('[data-child-count]')).toBeNull(); await click(button('Collapse alpha')); expect(face('alpha')!.querySelector('[data-child-count]')?.textContent).toBe('1'); expect(button('Expand alpha')).toBeTruthy(); expect(face('zeta')!.getAttribute('data-chrome')).toBe('section'); expect(face('zeta')!.querySelector('[data-caret-gutter] button')).toBeNull() })
const commented = (unread: number | null = null) => mapSnapshot([node('one', null, { comments: [{ author: 'human:one', timestamp: '2026-09-16T00:00:00Z', text: 'Finding' }], firstUnreadIndex: unread }), node('two', 'one')])
it('T-U-5B.2.50 read thread marker is muted and has no comment count', async () => { await renderMap(commented()); const marker = face('one')!.querySelector('[data-thread-marker]')!; expect(marker.getAttribute('class')).toContain('text-muted'); expect(marker.textContent).toBe(''); expect(marker.getAttribute('aria-label')).toBe('Comments') })
it('edits the node title without drilling, cancels with Escape and accepts untitled nodes', async () => {
  await renderMap()
  const row = face('alpha')!
  const wrapper = row.closest<HTMLElement>('[data-map-drag-face]')!
  await act(async () => row.querySelector('[data-node-title]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(wrapper.draggable).toBe(false)
  const field = row.querySelector('input')!
  await input(field, 'discard')
  await key('Escape', field)
  expect(action).not.toHaveBeenCalled()
  expect(wrapper.draggable).toBe(true)
  await click(row.querySelector('[aria-label="Edit title"]'))
  await input(row.querySelector('input'), '')
  await act(async () => row.querySelector('input')!.blur())
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'edit', args: { id: 'alpha', title: '' } })
  expect(ids()).toContain('alpha')
})

it('T-U-5B.2.51 unread marker uses filled panel accent independently of pending', async () => { await renderMap({ ...commented(0), handoff: { incoming: { id: 'batch', cursor: 'cursor', actor: 'pi', count: 1, items: [{ id: 'one', title: 'one', verb: 'commented' }] } } }); const marker = face('one')!.querySelector('[data-thread-marker]')!; expect(marker.getAttribute('class')).toContain('text-[var(--panel-map)]'); expect(marker.getAttribute('aria-label')).toBe('Unread comments'); const filled = marker.innerHTML; await renderMap(commented()); expect(face('one')!.querySelector('[data-thread-marker]')!.innerHTML).not.toBe(filled) })
it('T-U-5B.2.53 hints stack vertically', async () => { await renderMap(commented()); await click(button('Collapse one')); const hints = face('one')!.querySelector('[data-face-hints]')!; expect(hints.className).toContain('flex-col'); expect(hints.children).toHaveLength(2) })
it('T-U-5B.2.54 third band uses same caret/count behavior as section', async () => { await renderMap(); await click(button('3')); expect(button('Expand gamma')?.getAttribute('aria-expanded')).toBe('false'); const hints = face('gamma')!.querySelector('[data-face-hints]')!.innerHTML; await drillNode('beta'); await click(button('1')); expect(face('gamma')!.querySelector('[data-face-hints]')!.innerHTML).toBe(hints); expect(button('Expand gamma')).toBeTruthy() })
it.each(['buttons', 'shortcuts'])('T-U-5B.2.55 Levels %s reset branch overrides and allow subsequent caret expansion', async control => {
  await renderMap()
  const selectLevel = async (level: string) => control === 'buttons' ? click(button(level)) : key(level)
  await click(button('Expand beta'))
  await click(button('Expand gamma'))
  expect(ids()).toContain('delta')
  await click(button('Collapse alpha'))
  await click(button('Expand alpha'))
  await selectLevel('1')
  expect(ids()).toStrictEqual(['alpha', 'zeta'])
  await click(button('Expand alpha'))
  expect(ids()).toStrictEqual(['alpha', 'beta', 'zeta'])
  expect(button('1')?.getAttribute('aria-pressed')).toBe('true')
  await selectLevel('1')
  expect(ids()).toStrictEqual(['alpha', 'zeta'])
  await selectLevel('2')
  expect(ids()).toStrictEqual(['alpha', 'beta', 'zeta'])
  await click(button('Collapse alpha'))
  expect(ids()).toStrictEqual(['alpha', 'zeta'])
  await selectLevel('2')
  expect(ids()).toStrictEqual(['alpha', 'beta', 'zeta'])
  await selectLevel('3')
  expect(ids()).toStrictEqual(['alpha', 'beta', 'gamma', 'zeta'])
  await selectLevel('2')
  expect(ids()).toStrictEqual(['alpha', 'beta', 'zeta'])
  expect(host.querySelector('[aria-label="Map path"]')?.textContent).toBe('Research (2 children)')
  expect(action).not.toHaveBeenCalled()
})
it.each(['buttons', 'shortcuts'])('Levels %s reset relative tiers while preserving drill, details and Back history', async control => {
  await renderMap()
  await click(button('Expand beta'))
  await drillNode('beta')
  await click(button('Expand delta'))
  await click(face('gamma'))
  const details = host.querySelector('[aria-label="Node details"]')
  expect(details).toBeTruthy()
  const selectLevel = async (level: string) => control === 'buttons' ? click(button(level)) : key(level)
  await selectLevel('1')
  expect(ids()).toStrictEqual(['gamma'])
  await selectLevel('2')
  expect(ids()).toStrictEqual(['gamma', 'delta'])
  await selectLevel('3')
  expect(ids()).toStrictEqual(['gamma', 'delta', 'epsilon'])
  await click(button('Collapse gamma'))
  await selectLevel('3')
  expect(ids()).toStrictEqual(['gamma', 'delta', 'epsilon'])
  expect(host.querySelector('[aria-label="Node details"]')).toBe(details)
  expect(face('gamma')?.getAttribute('aria-selected')).toBe('true')
  expect(host.querySelector('[aria-label="Map path"]')?.textContent).toContain('beta')
  await click(button('Back'))
  expect(ids()).toStrictEqual(['alpha', 'beta', 'gamma', 'zeta'])
  expect(button('2')?.getAttribute('aria-pressed')).toBe('true')
  expect(action).not.toHaveBeenCalled()
})
it('T-U-5B.2.56 drill re-roots with children as full-width columns and breadcrumb', async () => { await renderMap(); await drillNode('beta'); expect(ids()).toStrictEqual(['gamma', 'delta']); expect(face('gamma')!.getAttribute('data-chrome')).toBe('section'); expect(face('gamma')!.closest('[data-map-column]')?.className).toContain('w-[250px]'); expect(host.querySelector('[aria-label="Map path"]')?.textContent).toContain('Research›alpha›beta') })
it('T-U-5B.2.57 first opening is Levels 2 without hand-opened branches', async () => { await renderMap(); expect(button('2')?.getAttribute('aria-pressed')).toBe('true'); expect(ids()).toStrictEqual(['alpha', 'beta', 'zeta']) })
it('T-U-5B.2.58 open true is consumed on first real open', async () => { const data = mapSnapshot(); data.nodes[1].open = true; await renderMap(data); expect(ids()).toContain('gamma') })
it('T-U-5B.2.59 second opening ignores open true and resets view', async () => { const data = mapSnapshot(); data.nodes[1].open = true; await renderMap(data); expect(ids()).toContain('gamma'); await drillNode('beta'); await click(button('3')); await renderMap(data, 'two'); expect(button('2')?.getAttribute('aria-pressed')).toBe('true'); expect(ids()).toStrictEqual(['alpha', 'beta', 'zeta']) })
it('T-U-5B.2.60 four and twenty sections arrive identically', async () => { for (const count of [4, 20]) { const nodes = Array.from({ length: count }, (_, i) => [node(`s${i}`), node(`c${i}`, `s${i}`), node(`g${i}`, `c${i}`)]).flat(); await renderMap(mapSnapshot(nodes), String(count)); expect(host.querySelectorAll('[data-map-column]')).toHaveLength(count); expect(ids()).toHaveLength(count * 2); expect(button('2')?.getAttribute('aria-pressed')).toBe('true') } })
it('T-U-5B.2.61 drill pushes previous view onto stack', async () => { await renderMap(); await click(button('Expand beta')); await drillNode('beta'); expect(host.querySelector('[aria-label="Map path"]')?.textContent).toContain('beta'); await click(button('Back')); expect(ids()).toContain('gamma'); expect(button('Back')).toBeUndefined() })
it('T-U-5B.2.62 long breadcrumb folds based on available width keeping root and last two', async () => { vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(130); const segments = ['Root', 'First long ancestor', 'Second long ancestor', 'Near', 'Here'].map((title, i) => ({ id: i ? String(i) : null, title })); act(() => root.render(<Breadcrumb segments={segments} count={4} onNavigate={vi.fn()} />)); expect(host.textContent).toBe('Root›…›Near›Here (4 children)'); await click(button('Expand map path')); expect(host.querySelector('[aria-label="Full map path"]')?.textContent).toContain('First long ancestor') })
it('T-U-5B.2.63 no back control when stack is empty', async () => { await renderMap(); expect(button('Back')).toBeUndefined(); await drillNode('alpha'); expect(button('Back')).toBeTruthy() })
it('T-U-5B.2.64 breadcrumb carries current live child count', async () => { await renderMap(); expect(host.querySelector('[aria-label="Map path"]')?.textContent).toContain('(2 children)'); await drillNode('alpha'); expect(host.querySelector('[aria-label="Map path"]')?.textContent).toContain('(1 child)') })
it('T-U-5B.2.66 map cards omit creator attribution at every level regardless of actor count', async () => {
  for (const actorCount of [0, 1, 2]) {
    await renderMap(mapSnapshot(undefined, { actorCount }))
    await click(button('3'))
    for (const id of ['alpha', 'beta', 'gamma']) {
      expect(face(id)!.querySelector('[data-attribution]')).toBeNull()
      expect(face(id)!.textContent).not.toContain('Ada')
      expect(face(id)!.querySelector('.rounded-full')).toBeNull()
    }
  }
})
it('T-U-5B.2.67 node details show the creator below timestamps and update when selecting another node', async () => {
  await renderMap(mapSnapshot([node('one'), node('two', null, { author: 'human:one' })]))
  await click(face('one'))
  const pane = host.querySelector('[aria-label="Node details"]')!
  const attribution = pane.querySelector('[data-attribution]')!
  expect(attribution?.textContent).toBe('Created by Ada')
  expect(attribution.querySelector('.rounded-full')).toBeTruthy()
  expect(pane.querySelector('[data-created-line]')?.nextElementSibling).toBe(attribution)
  await click(face('two'))
  expect(host.querySelector('[aria-label="Node details"] [data-attribution]')?.textContent).toBe('Created by Matt')
})
it('T-U-5B.2.68 node creator attribution remains available read-only with missing actor information', async () => {
  const data = mapSnapshot([node('known'), node('unregistered', null, { author: 'agent:missing' }), node('unknown', null, { author: undefined })])
  await act(async () => { root.render(<MapView snapshot={data} actors={mapActors} writable={false} sessionKey={data.map.id} onAction={action} onMarkRead={markRead} />) })
  for (const [id, name] of [['known', 'Ada'], ['unregistered', 'agent:missing'], ['unknown', 'Unknown author']]) {
    await click(face(id))
    expect(host.querySelector('[aria-label="Node details"] [data-attribution]')?.textContent).toBe(`Created by ${name}`)
  }
})
it('creator removal preserves child counts and unread comment hints', async () => {
  const data = commented(0); data.actorCount = 2
  await renderMap(data); await click(button('Collapse one'))
  const hints = face('one')!.querySelector('[data-face-hints]')!
  expect(hints.querySelector('[data-child-count]')?.textContent).toBe('1')
  expect(hints.querySelector('[aria-label="Unread comments"]')).toBeTruthy()
  expect(face('one')!.querySelector('[data-attribution]')).toBeNull()
})
it('T-U-5B.2.73 plus at every tier creates a sibling after that node, including empty title', async () => { await renderMap(); await click(button('3')); for (const id of ['alpha', 'beta', 'gamma']) { await click(button(`Add a sibling of ${id}`)); await submit(); expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: id === 'alpha' ? null : id === 'beta' ? 'alpha' : 'beta', after: id, title: '' } }) } })
it('T-U-5B.2.73 section sibling composer is a new column after the whole section', async () => {
  await renderMap()
  const columns = host.querySelector('[data-map-columns]')!
  const originalCount = columns.querySelectorAll('[data-map-column]').length
  await click(button('Add a sibling of alpha'))
  const composerColumn = host.querySelector('[aria-label="New node title"]')!.closest('[data-map-column]')!
  expect(composerColumn).not.toBeNull()
  expect(columns.querySelectorAll('[data-map-column]')).toHaveLength(originalCount + 1)
  expect(composerColumn.parentElement).toBe(columns)
  expect(composerColumn.previousElementSibling).toBe(face('alpha')!.closest('[data-map-column]'))
  expect(composerColumn.nextElementSibling).toBe(face('zeta')!.closest('[data-map-column]'))
  expect(host.querySelector('[data-map-composer-row]')).toBeNull()
  dragEvent(face('zeta')!.closest('[draggable]')!, 'dragstart')
  dragEvent(host.querySelector('[data-map-scroll]')!, 'dragover')
  dragEvent(face('zeta')!.closest('[draggable]')!, 'dragend')
  await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: null, after: 'alpha', title: '' } })
})
it.each(['', 'Discard me'])('T-U-5B.2.75 panel-focused Esc cancels composer draft %s before details or selection', async draft => {
  await renderMap()
  await click(face('beta'))
  await click(button('Add a sibling of beta'))
  await input(host.querySelector('[aria-label="New node title"]'), draft)
  const panel = host.querySelector<HTMLElement>('section[aria-label="Map"]')!
  panel.focus()
  expect(document.activeElement).toBe(panel)
  await key('Escape', panel)
  expect(host.querySelector('[aria-label="New node title"]')).toBeNull()
  expect(host.querySelector('[aria-label="Node details"]')).not.toBeNull()
  expect(face('beta')!.getAttribute('aria-selected')).toBe('true')
  expect(action).not.toHaveBeenCalled()
  await click(button('Add a sibling of beta'))
  expect((host.querySelector('[aria-label="New node title"]') as HTMLInputElement).value).toBe('')
})
it('T-U-5B.2.74 Enter commits and composer remains for next sibling', async () => { await renderMap(); await click(button('Add a sibling of beta')); await input(host.querySelector('[aria-label="New node title"]'), 'First'); await submit(); expect(action).toHaveBeenCalledWith({ operation: 'add', args: { parent: 'alpha', after: 'beta', title: 'First' } }); expect((host.querySelector('[aria-label="New node title"]') as HTMLInputElement)?.value).toBe(''); await input(host.querySelector('[aria-label="New node title"]'), 'Second'); await submit(); expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'alpha', after: 'beta', title: 'Second' } }) })
it('T-U-5B.2.75 Esc closes composer without creating', async () => { await renderMap(); await click(button('Add a sibling of beta')); await input(host.querySelector('[aria-label="New node title"]'), 'Discard me'); await key('Escape', host.querySelector('[aria-label="New node title"]')); expect(host.querySelector('[aria-label="New node title"]')).toBeNull(); expect(action).not.toHaveBeenCalled() })
it('T-U-5B.2.76 removing leaf archives without confirmation', async () => { await renderMap(); await menu('zeta'); await click(button('Archive')); expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'archive', args: { id: 'zeta' } }) })
it('T-U-5B.2.77 removing branch confirms and names contained descendants', async () => { await renderMap(); await menu('beta'); await click(button('Archive')); const dialog = host.querySelector('[role="dialog"]')!; expect(dialog.textContent).toContain('beta and the 4 nodes under it?'); expect(action).not.toHaveBeenCalled(); await click(button('Archive subtree')); expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'archive', args: { id: 'beta' } }) })
it('T-U-5B.2.78 remove never deletes and cancellation writes nothing', async () => { await renderMap(); await menu('alpha'); expect(document.querySelector('[role="menu"]')!.textContent).not.toContain('Delete'); await click(button('Archive')); await click(button('Cancel')); expect(action).not.toHaveBeenCalled(); await menu('zeta'); await click(button('Archive')); expect(action.mock.calls.map(([request]) => request.operation)).toStrictEqual(['archive']) })
const relatedData = () => { const data = mapSnapshot(); data.nodes[1].related = [{ id: 'zeta', title: 'zeta', path: 'Research › Elsewhere › zeta', note: 'Contrast' }]; return data }
it('T-U-5B.2.81 related row shows title and note without ancestor path and inline unlink', async () => { await renderMap(relatedData()); await click(face('beta')); const row = host.querySelector('[data-related-row]')!; expect(row.textContent).not.toContain('Research›Elsewhere'); expect(row.textContent).toContain('zeta'); expect(button('Unlink zeta')?.querySelector('svg')).toBeTruthy(); await click(button('Unlink zeta')); expect(action).toHaveBeenCalledWith({ operation: 'unlink', args: { a: 'beta', b: 'zeta' } }) })
it('T-U-5B.2.82 refused picker candidates remain visible with reason', async () => { await renderMap(); await click(face('beta')); await click(button('Add related')); const picker = host.querySelector('[aria-label="Related"] input') as HTMLInputElement; await input(picker, 'alpha'); const option = host.querySelector('[aria-label="Related"] [role="option"]') as HTMLButtonElement; expect(option.textContent).toContain('alpha'); expect(option.textContent).toContain('Cannot link an ancestor or descendant'); expect(option.disabled).toBe(true); await input(picker, 'beta'); expect(host.querySelector('[aria-label="Related"] [role="option"]')?.textContent).toContain('Cannot link a node to itself'); expect(action).not.toHaveBeenCalled() })
it('T-U-5B.2.83 picker uses same title-only search and result keyboard interaction', async () => { const data = mapSnapshot(); data.nodes[5].description = 'Body-only query'; await renderMap(data); await click(face('beta')); await click(button('Add related')); expect(sharedSearchProbe.render.mock.calls.some(([props]) => props.records.some((record: { refusal?: string }) => record.refusal))).toBe(true); const picker = host.querySelector('[aria-label="Related"] input') as HTMLInputElement; expect(picker.getAttribute('aria-label')).toBe('Search cards'); await input(picker, 'Body-only query'); expect(host.querySelector('[aria-label="Related"] [role="option"]')).toBeNull(); await input(picker, 'zeta'); await key('Enter', picker); expect(host.querySelector('[aria-label="Related note"]')).toBeTruthy() })
it('T-U-5B.2.84 note opens at creation and existing notes use atomic unlink-link edit', async () => { await renderMap(); await click(face('beta')); await click(button('Add related')); await input(host.querySelector('[aria-label="Related"] input'), 'zeta'); await click(host.querySelector('[aria-label="Related"] [role="option"]')); expect(host.querySelector('[aria-label="Related note"]')).toBeTruthy(); await input(host.querySelector('[aria-label="Related note"]'), 'Why related'); await act(async () => { host.querySelector('[aria-label="Related note"]')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) }); expect(action).toHaveBeenCalledWith({ operation: 'link', args: { a: 'beta', b: 'zeta', note: 'Why related' } }); await renderMap(relatedData()); await click(button('Note for zeta')); const note = host.querySelector<HTMLInputElement>('input[aria-label="Note for zeta"]')!; await input(note, 'New shared note'); await act(async () => { note.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) }); expect(action).toHaveBeenLastCalledWith({ operation: 'apply', args: { ops: [{ op: 'unlink', a: 'beta', b: 'zeta' }, { op: 'link', a: 'beta', b: 'zeta', note: 'New shared note' }] } }) })
it('T-U-5B.2.85 related data appears only in RELATED, with spaced right-aligned Archive', async () => { await renderMap(relatedData()); await click(face('beta')); expect(host.querySelector('[data-pane-row="state"]')?.textContent).not.toContain('related'); expect(host.querySelectorAll('[data-related-row]')).toHaveLength(1); expect(host.querySelector('[aria-label="Related"]')?.textContent).toContain('RELATED'); expect(host.querySelector('[data-pane-row="state"]')?.className).toContain('mt-[8px]'); expect(button('Archive')?.className).not.toContain('ml-auto'); expect(host.querySelectorAll('[data-pane-row]')).toHaveLength(2) })
it('T-U-5B.2.103 archived nodes render muted in place and toggle is per map', async () => { const data = mapSnapshot([node('alpha'), node('beta', 'alpha', { hidden: true, archived_at: '2026-09-16' }), node('gamma', 'beta', { hidden: true })]); await renderMap(data); expect(ids()).toStrictEqual(['alpha']); await click(button('Archived')); expect(ids()).toStrictEqual(['alpha', 'beta']); expect(face('beta')!.className).toContain('opacity-40'); expect(face('beta')!.closest('[data-map-column]')).toBe(face('alpha')!.closest('[data-map-column]')); await renderMap({ ...data, map: { ...data.map, id: 'another' } }, 'other'); expect(ids()).toStrictEqual(['alpha']) })
it.each(['Title', 'Description', 'Comment', 'New node title'])('T-U-5B.1.91 %s Esc reverts, stops, retains pane and focuses inside for next rung', async surface => { await renderMap(); await click(face('beta')); if (surface === 'Description') await click(host.querySelector('[data-body-preview]')); if (surface === 'New node title') await click(button('Add a sibling of beta')); const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${surface}"]`)!; field.focus(); await input(field, 'Discard this edit'); await key('Escape', field); expect(action).not.toHaveBeenCalled(); expect(host.querySelector('[aria-label="Node details"]')).toBeTruthy(); expect(host.querySelector('section[aria-label="Map"]')!.contains(document.activeElement)).toBe(true); expect(document.activeElement).not.toBe(field); if (surface === 'Title') expect(field.value).toBe('beta'); await key('Escape', document.activeElement); expect(host.querySelector('[aria-label="Node details"]')).toBeNull(); expect(face('beta')!.getAttribute('aria-selected')).toBe('true'); await key('Escape', document.activeElement); expect(face('beta')!.getAttribute('aria-selected')).toBe('false') })

it('T-U-5B.2.88 per-map patches preserve siblings and beat an initial fetch including deletion', async () => {
  let receive!: Parameters<Window['electronAPI']['onMapState']>[0], resolve!: (payload: import('../../shared/mapBridge').MapStatePayload) => void
  const base = { workspaceId: 'ws', actors: mapActors, humanActorId: 'human:one' }
  window.electronAPI.onMapState = vi.fn(callback => { receive = callback; return vi.fn() })
  window.electronAPI.mapState = vi.fn(() => new Promise<import('../../shared/mapBridge').MapStatePayload>(done => { resolve = done }))
  useMapStore.setState({ workspaces: {} })
  const stop = subscribeToMapState('ws'), old = mapSnapshot(), fresh = mapSnapshot(undefined, { actorCount: 2 })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  receive({ ...base, maps: { one: fresh } }); receive({ ...base, maps: {}, removedMapId: 'gone' })
  await act(async () => { resolve({ ...base, maps: { one: old, untouched: old, gone: old } }); await Promise.resolve() })
  expect(Object.keys(useMapStore.getState().workspaces.ws.maps).sort()).toStrictEqual(['one', 'untouched'])
  expect(useMapStore.getState().workspaces.ws.maps.one.actorCount).toBe(2)
  receive({ ...base, maps: { added: old } }); expect(Object.keys(useMapStore.getState().workspaces.ws.maps).sort()).toStrictEqual(['added', 'one', 'untouched'])
  receive({ ...base, maps: {}, removedMapId: 'added' }); expect(useMapStore.getState().workspaces.ws.maps.added).toBeUndefined()
  stop(); receive({ ...base, maps: {}, removedMapId: 'one' }); expect(useMapStore.getState().workspaces.ws.maps.one).toBeTruthy()
})
it('T-U-5B.2.59 unavailable state never consumes hints and unread boundary survives mark broadcast', async () => {
  const data = commented(0); data.nodes[0].open = true
  let receive!: Parameters<Window['electronAPI']['onMapState']>[0]
  const base = { workspaceId: 'ws-a', actors: mapActors, humanActorId: 'human:one', maps: {} }
  useMapStore.setState({ workspaces: {} })
  window.electronAPI.onMapState = vi.fn(callback => { receive = callback; return vi.fn() })
  window.electronAPI.mapState = vi.fn().mockResolvedValue(base)
  window.electronAPI.mapMarkRead = vi.fn().mockResolvedValue(undefined)
  await act(async () => { root.render(<MapPanel workspaceId="ws-a" panelId="panel" mapId="map-one" />) })
  expect(host.textContent).toContain('Map unavailable')
  await act(async () => { receive({ ...base, maps: { 'map-one': data } }) })
  expect(ids()).toStrictEqual(['one', 'two'])
  await click(button('1')); expect(ids()).toStrictEqual(['one'])
  await click(face('one')); expect(host.querySelector('[data-unread-divider]')).toBeTruthy()
  expect(window.electronAPI.mapMarkRead).toHaveBeenCalledWith({ workspaceId: 'ws-a', mapId: 'map-one', node: 'one', index: 0 })
  const read = { ...data, nodes: data.nodes.map(item => ({ ...item, firstUnreadIndex: null })) }
  await act(async () => { receive({ ...base, maps: { 'map-one': read } }) })
  expect(face('one')!.querySelector('[data-thread-marker]')?.getAttribute('aria-label')).toBe('Comments')
  expect(host.querySelector('[data-unread-divider]')).toBeTruthy()
  await click(button('Close node details')); await click(face('one')); expect(host.querySelector('[data-unread-divider]')).toBeNull()
})
it('an item added since the map was last shown is revealed once the panel has loaded, not refused against the old copy', async () => {
  // The store still holds the map as a closed panel last saw it; "zeta" was added since.
  const base = { workspaceId: 'ws-a', actors: mapActors, humanActorId: 'human:one' }
  useMapStore.setState({ workspaces: { 'ws-a': { ...base, maps: { 'map-one': mapSnapshot([node('alpha')]) } } } })
  let load!: (payload: import('../../shared/mapBridge').MapStatePayload) => void
  window.electronAPI.onMapState = vi.fn(() => vi.fn())
  window.electronAPI.mapState = vi.fn(() => new Promise<import('../../shared/mapBridge').MapStatePayload>(done => { load = done }))
  const result = requestResourceRevealConfirmed('panel', 'zeta')
  let settled = false
  void result.then(() => { settled = true })
  await act(async () => { root.render(<MapPanel workspaceId="ws-a" panelId="panel" mapId="map-one" />) })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(settled).toBe(false)
  await act(async () => { load({ ...base, maps: { 'map-one': mapSnapshot([node('alpha'), node('zeta')]) } }); await vi.advanceTimersByTimeAsync(0) })
  await expect(result).resolves.toBe(true)
  expect(face('zeta')!.getAttribute('aria-selected')).toBe('true')
})
it('T-U-5B.2.61 Home and lateral search restore exact prior root and both expansion overrides', async () => {
  await renderMap(); await click(button('Expand beta')); await click(button('Collapse alpha')); await drillNode('zeta'); await key('0'); expect(button('3')?.getAttribute('aria-pressed')).toBe('true'); expect(ids()).toContain('gamma'); await click(button('Back')); expect(ids()).toStrictEqual([]); await click(button('Back')); expect(ids()).toStrictEqual(['alpha', 'zeta']); await click(button('Expand alpha')); expect(ids()).toContain('gamma')
  await drillNode('zeta'); await input(host.querySelector('[data-map-navigation] input'), 'gamma'); await click(host.querySelector('[role="option"]')); expect(host.querySelector('[aria-label="Map path"]')?.textContent).toContain('alpha'); expect(face('gamma')?.getAttribute('aria-selected')).toBe('true'); await click(button('Back')); expect(ids()).toStrictEqual([])
})
it('T-U-5B.2.85 pane has unlabeled shared markdown, children, related, comments, resetting clock and width', async () => { await renderMap(); await click(face('beta')); expect(host.querySelector('[aria-label="Body"] h3')).toBeNull(); expect([...host.querySelectorAll('aside h3')].map(item => item.textContent)).toStrictEqual(['CHILDREN (1)', 'RELATED (0)', 'COMMENTS (0)']); expect(host.querySelector('aside')!.textContent).not.toContain('beta.node.md'); expect((host.querySelector('aside') as HTMLElement).style.minWidth).toBe('340px'); expect(button('Show timing')).toBeUndefined(); expect(host.querySelector('[data-created-line]')?.textContent).toContain('Created'); /* REQ-028 AC 9 was removed in full; neither agent-request affordance remains. */ expect(button('Ask agent to fill body')).toBeUndefined(); expect(button('Propose children')).toBeUndefined(); await click(button('Close node details')); await click(face('beta')); expect(button('Show timing')).toBeUndefined() })
it('T-U-5B.2.55 scoped keys preserve text, unbound forward, and change only the map', async () => { await renderMap(); await click(face('beta')); const panel = host.querySelector<HTMLElement>('section[aria-label="Map"]')!; await act(async () => panel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))); expect(document.activeElement).toBe(panel); await key('1', host.querySelector('input[aria-label="Title"]')); expect(button('2')?.getAttribute('aria-pressed')).toBe('true'); await key('ArrowRight'); expect(ids()).toContain('gamma'); await key('ArrowLeft'); expect(ids()).not.toContain('gamma'); await key('0', document.body); expect(button('2')?.getAttribute('aria-pressed')).toBe('true'); await key(']', panel, { ctrlKey: true }); expect(button('Back')).toBeUndefined(); await key('f', panel, { ctrlKey: true }); expect(document.activeElement).toBe(host.querySelector('[data-map-navigation] input')) })
it('T-U-5B.1.91 Escape in edit leaves open search intact, next Escape closes search only', async () => { await renderMap(); await click(face('beta')); await input(host.querySelector('[data-map-navigation] input'), 'zeta'); const title = host.querySelector<HTMLInputElement>('[aria-label="Title"]')!; title.focus(); await input(title, 'Uncommitted'); await key('Escape', title); expect(host.querySelector('[role="listbox"]')).toBeTruthy(); await key('Escape', document.activeElement); expect(host.querySelector('[role="listbox"]')).toBeNull(); expect(host.querySelector('aside')).toBeTruthy(); expect(action).not.toHaveBeenCalled() })
function dragEvent(target: Element, name: string, x = 0, y = 0) { const event = new Event(name, { bubbles: true, cancelable: true }); const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }; Object.defineProperties(event, { dataTransfer: { value: transfer }, clientX: { value: x }, clientY: { value: y } }); act(() => target.dispatchEvent(event)); return transfer }
it('the final empty-child control precedes the end drop target and dropping there creates a sibling', async () => {
  await renderMap(mapSnapshot([node('alpha'), node('beta', 'alpha'), node('zeta')]))
  await click(button('3'))
  const add = button('Add a child to beta')!
  const end = add.parentElement!.nextElementSibling
  expect(end).toBeTruthy()
  expect(add.parentElement!.previousElementSibling).toBe(face('beta')!.parentElement)
  dragEvent(face('zeta')!.parentElement!, 'dragstart')
  dragEvent(end!, 'dragover')
  expect(end!.querySelector('[data-drop-indicator]')).toBeTruthy()
  dragEvent(end!, 'drop')
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { id: 'zeta', parent: 'alpha', after: 'beta' } })
})
it('T-U-5B.2.80 invalid self or descendant drag draws no indicator or write', async () => { await renderMap(); dragEvent(face('alpha')!.parentElement!, 'dragstart'); const transfer = dragEvent(face('beta')!.parentElement!, 'dragover'); expect(transfer.dropEffect).toBe('none'); expect(host.querySelector('[data-drop-indicator]')).toBeNull(); dragEvent(face('beta')!.parentElement!, 'drop'); expect(action).not.toHaveBeenCalled() })
it('T-U-5B.2.79 one drag dispatch changes parent and order with prepend available', async () => { await renderMap(); dragEvent(face('zeta')!.parentElement!, 'dragstart'); const gap = face('beta')!.closest('[data-map-row]')!.querySelector('[data-drop-gap]')!; dragEvent(gap, 'dragover', 15); expect(host.querySelector('[data-drop-indicator]')?.getAttribute('data-landing-parent')).toBe('alpha'); dragEvent(gap, 'drop'); expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { id: 'zeta', parent: 'alpha', after: null } }) })

import { openMapPanel } from './openMap'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { buildWorkspaceFile, projectFilesToSnapshot } from '../lib/workspace/sessionSerialize'
import type { SessionSnapshot } from '../../shared/types'
it('T-U-5B.2.86 map panel id round-trips through workspace persistence', () => { const data: SessionSnapshot = { workspaceId: 'ws', workspaceName: 'Test', rootPath: '/repo', panels: { one: { id: 'one', type: 'map', title: 'Research', isDirty: false, owner: null, creatorActorId: 'human:one', mapId: 'map-one' } } }; const restored = projectFilesToSnapshot(JSON.parse(JSON.stringify(buildWorkspaceFile(data, '/repo'))), null, '/repo'); expect(restored.panels?.one.mapId).toBe('map-one'); expect(restored.panels?.one.type).toBe('map') })
it('reuses an already open map by resource identity', async () => {
  const create = vi.spyOn(useAppStore.getState(), 'createMap').mockReturnValue('created-map')
  const identity = { title: 'Research', isDirty: false, owner: null, creatorActorId: 'human:one' }
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { map: { ...identity, id: 'map', type: 'map', mapId: 'map-one' } })] })
  expect(await openMapPanel({ workspaceId: 'ws-a', mapId: 'map-one', actorId: 'agent:one' })).toBe('map')
  expect(create).not.toHaveBeenCalled()
})
it('T-U-5B.2.88 opened map prioritizes physical origin canvas, right placement and no focus/lifetime owner', async () => {
  const create = vi.spyOn(useAppStore.getState(), 'createMap').mockReturnValue('created-map')
  const canvas = getOrCreateCanvasStoreForPanel('map-test-canvas')
  canvas.setState({ nodes: { origin: { id: 'origin', origin: { x: 100, y: 200 }, size: { width: 600, height: 400 }, dockLayout: { type: 'tabs', id: 'leaf', panelIds: ['physical'], activeIndex: 0 }, zIndex: 1 } } } as never)
  const identity = { title: '', isDirty: false, owner: null, creatorActorId: 'human:one' }
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { 'map-test-canvas': { ...identity, id: 'map-test-canvas', type: 'canvas' }, physical: { ...identity, id: 'physical', type: 'terminal' } })] })
  window.electronAPI.actorList = vi.fn().mockResolvedValue([{ id: 'agent:one', currentTarget: { id: 'other' } }])
  try {
    await openMapPanel({ workspaceId: 'ws-a', mapId: 'map-one', actorId: 'agent:one', panelId: 'physical' })
    // Artifacts REQ-008.3: the chat's placement group on its canvas, as artifacts and boards use.
    expect(create).toHaveBeenCalledExactlyOnceWith('ws-a', 'map-one', undefined, expect.objectContaining({ target: 'canvas', focus: false, canvasPanelId: 'map-test-canvas', placementGroupId: 'physical', size: { width: 1120, height: 580 } }))
    expect(window.electronAPI.actorList).not.toHaveBeenCalled()
  } finally { releaseCanvasStoreForPanel('map-test-canvas') }
})
it('T-U-5B.2.103 pane hides and counts archived related targets then shows them muted in place', async () => { const data = relatedData(); data.nodes[5].hidden = true; data.nodes[5].archived_at = '2026-09-16'; await renderMap(data); await click(face('beta')); expect(host.querySelector('[data-related-row]')).toBeNull(); expect(host.querySelector('[aria-label="Related"]')?.textContent).toContain('1 related node is archived'); expect(host.querySelector('[data-pane-row="state"]')?.textContent).not.toContain('related'); await click(button('Show')); expect(host.querySelector('[data-related-row]')?.className).toContain('opacity-40'); expect(host.querySelector('[aria-label="Related"]')?.textContent).not.toContain('is archived'); expect(host.querySelector('[data-pane-row="state"]')?.textContent).not.toContain('related') })
it('T-U-5B.2.79 same drag gap changes landing parent and indent with horizontal pointer position', async () => { await renderMap(); await click(button('3')); vi.spyOn(host.querySelector<HTMLElement>('[data-map-column]')!, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 250 } as DOMRect); dragEvent(face('zeta')!.parentElement!, 'dragstart'); const gap = face('gamma')!.closest('[data-map-row]')!.querySelector('[data-drop-gap]')!; dragEvent(gap, 'dragover', 15); expect(host.querySelector<HTMLElement>('[data-drop-indicator]')?.style.marginLeft).toBe('0px'); expect(host.querySelector('[data-drop-indicator]')?.getAttribute('data-landing-parent')).toBe('alpha'); dragEvent(gap, 'dragover', 30); expect(host.querySelector<HTMLElement>('[data-drop-indicator]')?.style.marginLeft).toBe('15px'); expect(host.querySelector('[data-drop-indicator]')?.getAttribute('data-landing-parent')).toBe('beta'); dragEvent(gap, 'dragover', 15); dragEvent(gap, 'drop'); expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { id: 'zeta', parent: 'alpha', after: 'beta' } }) })
it('T-U-5B.2.74 composer stays by its target and modified Enter commits and closes', async () => { await renderMap(); await click(button('Add a sibling of beta')); expect(host.querySelector('[aria-label="New node title"]')!.closest('[data-map-column]')).toBe(face('beta')!.closest('[data-map-column]')); await input(host.querySelector('[aria-label="New node title"]'), 'Committed child'); await key('Enter', host.querySelector('[aria-label="New node title"]'), { ctrlKey: true }); expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'add', args: { parent: 'alpha', after: 'beta', title: 'Committed child' } }); expect(host.querySelector('[aria-label="New node title"]')).toBeNull(); expect(document.activeElement).toBe(host.querySelector('section[aria-label="Map"]')) })
it('T-U-5B.2.81 related rows omit even deep ancestor paths', async () => { const data = relatedData(); data.nodes[1].related[0].path = 'Research › First › Second › Third › Near › zeta'; await renderMap(data); await click(face('beta')); expect(host.querySelector('[data-related-row]')?.textContent).not.toContain('Research›…›Third›Near'); expect(host.querySelector('[data-related-row]')?.textContent?.match(/zeta/g)).toHaveLength(1) })

import { ToolCreationProvider, ToolCreationButtons, useToolCreation } from '../canvas/ToolCreation'
let creationApi: ReturnType<typeof useToolCreation>
function CreationProbe() { creationApi = useToolCreation(); return <ToolCreationButtons empty /> }
it('T-U-5B.2.86 canvas creation and reopen use map adapters and preserve origin canvas', async () => {
  const create = vi.spyOn(useAppStore.getState(), 'createMap').mockReturnValue('created-map')
  window.electronAPI.boardState = vi.fn().mockResolvedValue({ workspaceId: 'ws-a', boards: [], templates: [] })
  window.electronAPI.mapState = vi.fn().mockResolvedValue({ workspaceId: 'ws-a', maps: { 'map-one': mapSnapshot() }, actors: mapActors, humanActorId: 'human:one' })
  window.electronAPI.mapOpen = vi.fn().mockResolvedValue({ mapId: 'external' })
  window.electronAPI.mapOp = vi.fn().mockResolvedValue({ ok: true, map: { id: 'new-map' } })
  await act(async () => root.render(<ToolCreationProvider workspaceId="ws-a" canvasPanelId="source-canvas"><CreationProbe /></ToolCreationProvider>))
  expect(host.textContent).toContain('New map…'); expect(host.textContent).toContain('Open map…')
  const menus = await creationApi.menus(); expect(menus.find(menu => menu.label === 'Map')?.submenu).toStrictEqual([{ id: 'tool:map:new', label: 'New map…' }, { id: 'tool:map:open', label: 'Open map…' }, { id: 'tool:map:existing:map-one', label: 'Research' }])
  await act(async () => { await creationApi.act('tool:map:existing:map-one', { x: 10, y: 20 }) })
  expect(create).toHaveBeenLastCalledWith('ws-a', 'map-one', { x: 10, y: 20 }, { target: 'canvas', canvasPanelId: 'source-canvas' })
  await act(async () => { await creationApi.act('tool:map:open') }); expect(window.electronAPI.mapOpen).toHaveBeenCalledWith({ workspaceId: 'ws-a' }); expect(create).toHaveBeenLastCalledWith('ws-a', 'external', undefined, { target: 'canvas', canvasPanelId: 'source-canvas' })
  await act(async () => { await creationApi.act('tool:map:new') }); await input(document.querySelector('[aria-label="New map name"]'), 'My research'); await act(async () => { document.querySelector('form[aria-label="New map"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) }); expect(window.electronAPI.mapOp).toHaveBeenCalledWith({ workspaceId: 'ws-a', operation: 'create', args: { name: 'My research' } }); expect(create).toHaveBeenLastCalledWith('ws-a', 'new-map', undefined, { target: 'canvas', canvasPanelId: 'source-canvas' }); expect(document.querySelector('form[aria-label="New map"]')).toBeNull()
})
it('T-U-5B.2.84 related note Escape restores committed note without dispatch or closing pane', async () => { await renderMap(relatedData()); await click(face('beta')); await click(button('Note for zeta')); const note = host.querySelector<HTMLInputElement>('input[aria-label="Note for zeta"]')!; note.focus(); await input(note, 'Discarded note'); await key('Escape', note); expect(note.value).toBe('Contrast'); expect(action).not.toHaveBeenCalled(); expect(host.querySelector('aside')).toBeTruthy(); expect(document.activeElement).toBe(host.querySelector('aside')) })

it.each([false, true])('T-U-5B.1.91 related picker Escape owns its search rung with header search %s', async headerOpen => {
  await renderMap(); await click(face('beta'))
  if (headerOpen) await input(host.querySelector('[data-map-navigation] input'), 'zeta')
  await click(button('Add related'))
  const search = host.querySelector<HTMLInputElement>('[aria-label="Related"] input')!
  search.focus(); await input(search, 'zeta'); await key('Escape', search)
  expect(host.querySelector('[aria-label="Related"] input')).toBeNull()
  expect(host.querySelector('aside')).toBeTruthy()
  expect(face('beta')!.getAttribute('aria-selected')).toBe('true')
  expect(host.querySelector('section[aria-label="Map"]')!.contains(document.activeElement)).toBe(true)
  expect(!!host.querySelector('[data-map-navigation] [role="listbox"]')).toBe(headerOpen)
  expect(action).not.toHaveBeenCalled()
  await key('Escape', document.activeElement)
  if (headerOpen) { expect(host.querySelector('[data-map-navigation] [role="listbox"]')).toBeNull(); expect(host.querySelector('aside')).toBeTruthy(); await key('Escape', document.activeElement) }
  expect(host.querySelector('aside')).toBeNull()
  expect(face('beta')!.getAttribute('aria-selected')).toBe('true')
  await key('Escape', document.activeElement)
  expect(face('beta')!.getAttribute('aria-selected')).toBe('false')
  expect(action).not.toHaveBeenCalled()
})

import DockTabStack from '../docking/DockTabStack'
import { DockStoreProvider } from '../stores/DockStoreContext'
import { createDockStore } from '../stores/dockStore'
import { selectVisibleNodeIds } from '../stores/canvasStore'
import { keepMountedOffscreenPanelIds } from '../panels/keepMountedPanels'
import type { PanelState, CanvasNodeState } from '../../shared/types'
it.each(['tab', 'offscreen'] as const)('T-U-5B.2.121 actual %s mount policy retains view and drafts until panel closes', async mode => {
  const panels: Record<string, PanelState> = { map: { id: 'map', type: 'map', title: 'Research', isDirty: false, owner: null, creatorActorId: 'human:one' }, other: { id: 'other', type: 'editor', title: 'Other', isDirty: false, owner: null, creatorActorId: 'human:one' } }
  const dock = createDockStore()
  const stack = { type: 'tabs' as const, id: 'stack', panelIds: ['map', 'other'], activeIndex: 0 }
  const canvasNode: CanvasNodeState = { id: 'canvas-map', origin: { x: 0, y: 0 }, size: { width: 800, height: 600 }, zOrder: 0, creationIndex: 0, dockLayout: stack }
  async function render(hidden = false, closed = false) {
    const visible = selectVisibleNodeIds({ nodes: { [canvasNode.id]: canvasNode }, viewportOffset: { x: hidden ? -100000 : 0, y: 0 }, zoomLevel: 1, containerSize: { width: 1000, height: 800 }, selection: [], selectionActive: false }, keepMountedOffscreenPanelIds(panels))
    await act(async () => { root.render(<DockStoreProvider store={dock}>{!closed && (mode === 'tab' || visible.includes(canvasNode.id)) && <DockTabStack stack={{ ...stack, activeIndex: mode === 'tab' && hidden ? 1 : 0 }} zone="center" getPanel={id => panels[id]} getPanelTitle={id => panels[id].title} renderPanel={id => id === 'map' ? <MapView snapshot={mapSnapshot()} actors={mapActors} writable sessionKey="lifetime" onAction={action} onMarkRead={markRead} /> : <div>Other</div>} />}</DockStoreProvider>) })
  }
  await render()
  await click(button('Expand beta')); await drillNode('alpha'); await click(button('3')); await click(button('Collapse gamma'))
  await click(face('beta')); await input(host.querySelector('[aria-label="Comment"]'), 'Unsent comment')
  await click(button('Add a sibling of beta')); await input(host.querySelector('[aria-label="New node title"]'), 'Unsent child')
  await click(host.querySelector('[data-body-preview]')); await input(host.querySelector('[aria-label="Description"]'), 'Unsent body')
  const map = host.querySelector('section[aria-label="Map"]')
  const before = ids()
  await render(true)
  expect(host.querySelector('section[aria-label="Map"]')).toBe(map)
  await render()
  expect(ids()).toStrictEqual(before); expect(button('Back')).toBeTruthy(); expect(button('3')?.getAttribute('aria-pressed')).toBe('true')
  expect(host.querySelector<HTMLInputElement>('[aria-label="New node title"]')?.value).toBe('Unsent child')
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')?.value).toBe('Unsent comment')
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Description"]')?.value).toBe('Unsent body')
  expect(action).not.toHaveBeenCalled()
  await render(false, true); await render()
  expect(button('Back')).toBeUndefined(); expect(button('2')?.getAttribute('aria-pressed')).toBe('true'); expect(host.querySelector('[aria-label="New node title"]')).toBeNull(); expect(host.querySelector('aside')).toBeNull()
})

async function lifetimeFixture() {
  const data = relatedData()
  const panel = (id: string): PanelState => ({ id, type: 'map', mapId: data.map.id, title: 'Research', owner: null, creatorActorId: 'human:one', isDirty: false })
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { one: panel('one'), two: panel('two') }), workspace('ws-b', 'Beta', { one: panel('one') })] })
  const payload = (workspaceId: string) => ({ workspaceId, maps: { [data.map.id]: data }, actors: mapActors, humanActorId: 'human:one' })
  useMapStore.setState({ workspaces: { 'ws-a': payload('ws-a'), 'ws-b': payload('ws-b') } })
  window.electronAPI.onMapState = vi.fn(() => vi.fn())
  window.electronAPI.mapState = vi.fn(async ({ workspaceId }) => useMapStore.getState().workspaces[workspaceId])
  window.electronAPI.mapOp = vi.fn().mockResolvedValue({ ok: true })
  window.electronAPI.mapMarkRead = vi.fn().mockResolvedValue(undefined)
  async function mount(panelId = 'one', workspaceId = 'ws-a', mapId = data.map.id) { await act(async () => { root.render(<MapPanel workspaceId={workspaceId} panelId={panelId} mapId={mapId} />) }) }
  async function hide() { await act(async () => root.render(null)) }
  return { data, panel, mount, hide }
}
it('T-U-5B.2.121 ancestor remount preserves all map drafts and pane state without durable storage', async () => {
  const f = await lifetimeFixture(); await f.mount()
  const browserWrite = vi.spyOn(Storage.prototype, 'setItem')
  await click(button('Expand beta')); await drillNode('alpha'); await click(button('3')); await click(button('Collapse gamma')); await click(face('beta'))
  await input(host.querySelector('[aria-label="Comment"]'), 'Retained comment'); await click(button('Add a sibling of beta')); await input(host.querySelector('[aria-label="New node title"]'), 'Retained child')
  await input(host.querySelector('[data-map-navigation] input'), 'gamma'); await click(button('Add related')); await input(host.querySelector('[aria-label="Related"] input[aria-label="Search cards"]'), 'zeta')
  const before = ids(); await f.hide(); await f.mount()
  expect(ids()).toStrictEqual(before); expect(button('Back')).toBeTruthy(); expect(button('3')?.getAttribute('aria-pressed')).toBe('true')
  for (const [label, value] of [['Comment', 'Retained comment'], ['New node title', 'Retained child']]) expect(host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)?.value).toBe(value)
  expect(host.querySelector<HTMLInputElement>('[data-map-navigation] input')?.value).toBe('gamma'); expect(host.querySelector<HTMLInputElement>('[aria-label="Related"] input[aria-label="Search cards"]')?.value).toBe('zeta')
  await click(host.querySelector('[aria-label="Related"] [role="option"]')); await input(host.querySelector('[aria-label="Related note"]'), 'Retained new note')
  await f.hide(); await f.mount(); expect(host.querySelector<HTMLInputElement>('[aria-label="Related note"]')?.value).toBe('Retained new note')
  await input(host.querySelector('[aria-label="Title"]'), 'Retained title'); await click(button('Note for zeta')); await input(host.querySelector('input[aria-label="Note for zeta"]'), 'Retained existing note')
  await f.hide(); await f.mount()
  expect(host.querySelector<HTMLInputElement>('[aria-label="Title"]')?.value).toBe('Retained title'); expect(host.querySelector<HTMLInputElement>('[aria-label="Note for zeta"]')?.value).toBe('Retained existing note')
  expect(window.electronAPI.mapOp).not.toHaveBeenCalled(); expect(browserWrite).not.toHaveBeenCalled()
  const ws = useAppStore.getState().workspaces[0]
  expect(JSON.stringify(buildWorkspaceFile({ workspaceId: ws.id, workspaceName: ws.name, rootPath: ws.rootPath, panels: ws.panels }, '/ws-a'))).not.toContain('Retained')
})
it('T-U-5B.2.121 same-map panels and same panel ids in different workspaces retain independent views', async () => {
  const f = await lifetimeFixture(); await f.mount(); await click(button('3')); await click(face('beta')); await input(host.querySelector('[aria-label="Comment"]'), 'Only first panel')
  await f.mount('two'); expect(button('2')?.getAttribute('aria-pressed')).toBe('true'); expect(host.querySelector('aside')).toBeNull(); await click(button('1'))
  await f.mount('one', 'ws-b'); expect(button('2')?.getAttribute('aria-pressed')).toBe('true'); expect(host.querySelector('aside')).toBeNull()
  await f.mount(); expect(button('3')?.getAttribute('aria-pressed')).toBe('true'); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')?.value).toBe('Only first panel')
  await f.mount('two'); expect(button('1')?.getAttribute('aria-pressed')).toBe('true')
})
it.each(['panel', 'record', 'workspace', 'map binding'] as const)('T-U-5B.2.121 hidden %s removal discards instance drafts even when ids are reused', async reason => {
  const f = await lifetimeFixture(); await f.mount(); await click(button('3')); await click(face('beta')); await input(host.querySelector('[aria-label="Comment"]'), 'Must be discarded')
  await f.hide(); await f.mount(); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')?.value).toBe('Must be discarded'); await f.hide()
  const original = useAppStore.getState().workspaces
  await act(async () => {
    if (reason === 'panel') useAppStore.getState().closePanel('ws-a', 'one')
    else if (reason === 'record') useAppStore.getState().removePanelRecord('ws-a', 'one')
    else if (reason === 'workspace') useAppStore.setState({ workspaces: original.filter(ws => ws.id !== 'ws-a') })
    else useAppStore.setState({ workspaces: original.map(ws => ws.id === 'ws-a' ? { ...ws, panels: { ...ws.panels, one: { ...ws.panels.one, mapId: 'another-map' } } } : ws) })
    useAppStore.setState({ workspaces: original })
  })
  await f.mount(); expect(button('2')?.getAttribute('aria-pressed')).toBe('true'); expect(host.querySelector('aside')).toBeNull()
})
it('T-U-5B.2.121 explicit pane close and node change discard remembered pane drafts', async () => {
  const f = await lifetimeFixture(); await f.mount(); await click(face('beta')); await input(host.querySelector('[aria-label="Comment"]'), 'Old pane'); await click(host.querySelector('[data-body-preview]')); await input(host.querySelector('[aria-label="Description"]'), 'Old body')
  await f.hide(); await f.mount(); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')?.value).toBe('Old pane')
  await click(button('Close node details')); await click(face('beta')); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')?.value).toBe(''); expect(host.querySelector('[aria-label="Description"]')).toBeNull()
  await input(host.querySelector('[aria-label="Comment"]'), 'Discard on node change'); await click(face('zeta')); await click(face('beta')); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')?.value).toBe('')
  await f.hide(); await f.mount(); expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')?.value).toBe('')
})
it('T-U-5B.2.59 T-U-5B.2.121 an untouched arrival view keeps first-open hints through ancestor remount', async () => {
  const f = await lifetimeFixture(); f.data.nodes.find(node => node.id === 'beta')!.open = true
  await f.mount(); expect(ids()).toContain('gamma'); await f.hide(); await f.mount(); expect(ids()).toContain('gamma')
})

it.each(['incoming', 'outgoing'] as const)('T-U-5B.3.42 T-U-5B.3.43 T-U-5B.3.44 %s marks clear on both canvas and pane without hiding conversation', async direction => {
  const data = commented(0)
  data.handoff = { [direction]: { id: 'batch', cursor: 'cursor', actor: 'pi', count: 1, items: [{ id: 'one', title: 'one', verb: 'commented' }] } }
  await renderMap(data)
  expect(face('one')!.hasAttribute('data-handoff-accent')).toBe(true)
  expect(face('one')!.getAttribute('data-handoff-direction')).toBe(direction)
  expect(face('one')!.style.borderLeftWidth).toBe('2px')
  expect(face('one')!.style.borderLeftColor).toBe(direction === 'outgoing' ? 'var(--text-muted)' : 'var(--panel-map)')
  expect(face('one')!.textContent).not.toMatch(/commented|moved|new/)
  await click(face('one'))
  expect(host.querySelector('aside')!.hasAttribute('data-handoff-accent')).toBe(true); expect(host.querySelector<HTMLElement>('aside')!.style.boxShadow).toBe('')
  expect(host.querySelector('[data-changed-section="comments"]')).toBeTruthy(); const mark = host.querySelector<HTMLElement>('[data-changed-section="comments"]')!; expect(mark.style.boxShadow).toBe(''); expect(mark.style.borderLeftWidth).toBe('2px'); expect(mark.style.paddingLeft).toBe('9px'); expect(mark.style.background).toBe('var(--surface-2)')
  expect(host.querySelector('[data-changed-section="body"]')).toBeNull()
  for (const section of ['body', 'children']) {
    await renderMap({ ...data, handoff: { [direction]: { ...data.handoff![direction]!, sectionMarks: { one: ['identity', 'state', section] }, items: [] } } })
    expect(host.querySelector(`[data-changed-section="${section}"]`)).toBeTruthy()
    expect(host.querySelectorAll('[data-changed-section]')).toHaveLength(1)
    expect(host.querySelector('[data-changed-section="identity"], [data-changed-section="state"]')).toBeNull()
  }
  await renderMap({ ...data, handoff: {} })
  expect(face('one')!.hasAttribute('data-handoff-accent')).toBe(false)
  expect(host.querySelector('aside')!.hasAttribute('data-handoff-accent')).toBe(false)
  expect(face('one')!.querySelector('[data-thread-marker]')!.getAttribute('aria-label')).toBe('Unread comments')
})
it('map Review opens touched nodes and dispatches seen only after the last item', async () => {
  await renderMap({ ...commented(), handoff: { incoming: { id: 'batch', cursor: 'cursor', actor: 'pi', count: 2, items: [{ id: 'one', title: 'one', verb: 'edited' }, { id: 'two', title: 'two', verb: 'added' }] } } })
  await click(face('one'))
  await click(button('Review')); expect(host.querySelector<HTMLInputElement>('[aria-label="Title"]')!.value).toBe('one'); expect(action).not.toHaveBeenCalled()
  await click(button('Review')); expect(host.querySelector<HTMLInputElement>('[aria-label="Title"]')!.value).toBe('two'); expect(action).toHaveBeenCalledWith({ operation: 'seen', args: { map: mapSnapshot().map.id, id: 'cursor' } })
})
it('map release retries with an explicitly selected owner role/model and preserves the note', async () => {
  const f = await lifetimeFixture()
  f.data.handoff = { outgoing: { id: 'batch', cursor: 'cursor', actor: 'pi', count: 1, items: [{ id: 'beta', title: 'beta', verb: 'edited' }] } }
  window.electronAPI.teamSpawnOptions = vi.fn().mockResolvedValue({ roles: [{ name: 'researcher' }], models: [{ provider: 'test', id: 'model', label: 'Test model' }] })
  window.electronAPI.mapOp = vi.fn().mockResolvedValueOnce({ ok: false, code: 'owner-required', message: 'Choose a role and model for the new owner' }).mockResolvedValue({ ok: true })
  await f.mount(); await click(button('Release')); await input(host.querySelector('[aria-label="Release note"]'), 'Check this'); await click(button('Send'))
  expect(host.querySelector('[role="dialog"]')).toBeNull()
  expect(host.querySelector('[aria-label="Choose release owner"]')).toBeTruthy()
  for (const [label, value] of [['Owner role', 'researcher'], ['Owner model', 'test/model']]) await act(async () => { const select = host.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!; select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await act(async () => { host.querySelector('[aria-label="Choose release owner"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  expect(window.electronAPI.mapOp).toHaveBeenLastCalledWith({ workspaceId: 'ws-a', operation: 'release', args: { map: f.data.map.id, note: 'Check this', role: 'researcher', model: 'test/model' } })
  expect(host.querySelector('[aria-label="Choose release owner"]')).toBeNull()
})

it('T-U-5B.3.51 Children stays visible on leaves and lists parent children as reveal buttons', async () => {
  await renderMap(); await click(face('zeta'))
  expect(host.querySelector('[aria-label="Children"]')?.textContent).toContain('No children')
  expect(host.querySelectorAll('[aria-label="Children"] button')).toHaveLength(0)
  await click(face('beta'))
  const children = host.querySelector('[aria-label="Children"]')!
  expect(children.textContent).not.toContain('No children')
  expect([...children.querySelectorAll('button')].map(item => item.textContent)).toStrictEqual(['↳gamma'])
  await click(children.querySelector('button'))
  expect(face('gamma')?.getAttribute('aria-selected')).toBe('true')
})


it('design sibling composer occupies its level after the visible subtree', async () => {
  await renderMap(); await click(button('3')); await click(button('Add a sibling of beta'))
  const composer = host.querySelector<HTMLElement>('[data-map-composer-row]')!
  expect(composer.style.marginLeft).toBe('0px')
  expect(composer.previousElementSibling?.querySelector('[data-node-id]')?.getAttribute('data-node-id')).toBe('gamma')
  expect(composer.querySelector('form')?.className).toContain('w-full')
})
it('a sibling composer suppresses the insertion bar at its position even when it targets another level', async () => {
  await renderMap(mapSnapshot([node('root'), node('first', 'root'), node('last', 'root')]))
  await click(button('3'))
  const row = () => face('first')!.closest('[data-map-row]')!
  expect(row().querySelector('[data-map-insertion]')).toBeTruthy()
  await click(button('Add a sibling of first'))
  expect(row().querySelector('[data-map-insertion]')).toBeNull()
  expect(host.querySelector('[data-map-composer-row]')?.previousElementSibling).toBe(row())
  await key('Escape', host.querySelector('[aria-label="New node title"]'))
  expect(row().querySelector('[data-map-insertion]')).toBeTruthy()
})
it('selected-level insertion bars prepend, insert between siblings, and append at their exact positions', async () => {
  for (const level of [2, 3]) {
    const data = mapSnapshot(level === 2
      ? [node('parent'), node('first', 'parent'), node('last', 'parent')]
      : [node('root'), node('parent', 'root'), node('first', 'parent'), node('last', 'parent')])
    await renderMap(data, `slots-${level}`); await click(button(String(level)))
    const bars = () => [...host.querySelectorAll('[data-map-insertion]')]
    expect(bars()).toHaveLength(3)
    for (const [index, after] of [null, 'first', 'last'].entries()) {
      await click(bars()[index])
      expect(bars()).toHaveLength(2)
      const composer = host.querySelector('[data-map-composer-row]')!
      expect(composer.previousElementSibling?.querySelector('[data-node-id]')?.getAttribute('data-node-id')).toBe(after ?? 'parent')
      await input(host.querySelector('[aria-label="New node title"]'), 'Inserted'); await submit()
      expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'parent', after, title: 'Inserted' } })
      await key('Escape', host.querySelector('[aria-label="New node title"]'))
      expect(bars()).toHaveLength(3)
    }
  }
})
it('insertion bars follow selected levels and stay after expanded sibling subtrees', async () => {
  await renderMap(); await click(button('3')); await click(button('Expand gamma'))
  const bars = () => [...host.querySelectorAll('[data-map-insertion]')]
  expect(bars()).toHaveLength(2)
  expect(bars()[1].closest('[data-map-row]')?.querySelector('[data-node-id]')?.getAttribute('data-node-id')).toBe('delta')
  await click(bars()[1]); await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'beta', after: 'gamma', title: '' } })
  await key('Escape', host.querySelector('[aria-label="New node title"]'))
  await click(button('2'))
  expect(bars()).toHaveLength(3)
  await click(button('Collapse alpha')); expect(bars()).toHaveLength(1)
  await click(button('1')); expect(bars()).toHaveLength(0)
})
it('first-position drafts survive remount and level changes, then advance after successful insertion', async () => {
  const data = mapSnapshot([node('parent'), node('last', 'parent')])
  useAppStore.setState({ workspaces: [workspace('ws-a', 'Alpha', { 'map-slots': { id: 'map-slots', type: 'map', mapId: data.map.id } as never })] })
  const memory = getMapPanelMemory('ws-a', 'map-slots', data.map.id)!
  const render = async (key: string, snapshot = data) => {
    await act(async () => { root.render(<MapView key={key} snapshot={snapshot} actors={mapActors} writable sessionKey="slot-memory" memory={memory} onAction={action} onMarkRead={markRead} />) })
  }
  await render('before')
  await click(host.querySelector('[data-map-insertion]'))
  await input(host.querySelector('[aria-label="New node title"]'), 'First')
  expect(memory.composer.value).toStrictEqual({ parent: 'parent', after: null })
  await render('after')
  expect(host.querySelector<HTMLInputElement>('[aria-label="New node title"]')?.value).toBe('First')
  await click(button('3'))
  action.mockResolvedValueOnce({ ok: true, node: { id: 'first' } })
  await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'parent', after: null, title: 'First' } })
  await render('after', mapSnapshot([...data.nodes, node('first', 'parent')]))
  await input(host.querySelector('[aria-label="New node title"]'), 'Second')
  await key('Enter', host.querySelector('[aria-label="New node title"]'), { ctrlKey: true })
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'parent', after: 'first', title: 'Second' } })
  expect(host.querySelector('form[aria-label="Add node"]')).toBeNull()
})
it('drilled and archived lists expose only their visible selected-level insertion slots', async () => {
  const data = mapSnapshot([node('root'), node('parent', 'root'), node('first', 'parent'), node('hidden', 'parent', { hidden: true, archived_at: '2026-09-16' }), node('last', 'parent')])
  await renderMap(data); await drillNode('root')
  const bars = () => [...host.querySelectorAll('[data-map-insertion]')]
  expect(bars()).toHaveLength(3)
  await click(bars()[0]); await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'parent', after: null, title: '' } })
  await key('Escape', host.querySelector('[aria-label="New node title"]'))
  await click(button('Archived')); expect(bars()).toHaveLength(4)
  await click(button('Collapse parent')); expect(bars()).toHaveLength(0)
})
it('composer backgrounds match the target card level for siblings, children, and drilled views', async () => {
  await renderMap(); await click(button('3'))
  const background = () => host.querySelector<HTMLElement>('form[aria-label="Add node"]')!.style.backgroundColor
  for (const [id, surface] of [['alpha', '4'], ['beta', '2'], ['gamma', '0']]) {
    await click(button(`Add a sibling of ${id}`))
    expect(background()).toBe(`var(--surface-${surface})`)
    await key('Escape', host.querySelector('[aria-label="New node title"]'))
  }
  await menu('gamma'); await click(button('Add a child'))
  expect(background()).toBe('var(--surface-0)')
  await key('Escape', host.querySelector('[aria-label="New node title"]'))
  await drillNode('alpha')
  await click(button('Add a sibling of beta'))
  expect(background()).toBe('var(--surface-4)')
  await key('Escape', host.querySelector('[aria-label="New node title"]'))
  await menu('beta'); await click(button('Add a child'))
  expect(background()).toBe('var(--surface-2)')
})
it('empty-child controls align with the target child and open its matching composer', async () => {
  await renderMap(mapSnapshot([node('one'), node('two'), node('leaf', 'two')]))
  await click(button('3'))
  for (const [id, indent, surface] of [['one', '0px', '2'], ['leaf', '15px', '0']]) {
    await click(button(id === 'one' ? '2' : '3'))
    const add = button(`Add a child to ${id}`)!
    expect((add as HTMLElement).style.marginLeft).toBe(indent)
    await click(add)
    const composer = host.querySelector<HTMLElement>('form[aria-label="Add node"]')!
    expect(composer.style.backgroundColor).toBe(`var(--surface-${surface})`)
    expect(composer.parentElement!.style.marginLeft).toBe(indent)
    await key('Escape', host.querySelector('[aria-label="New node title"]'))
  }
})
it('named sibling menu anchors insertion after the chosen subtree and empty box creates its first child', async () => {
  await renderMap(); await menu('beta'); await click(button('Add a sibling below')); await input(host.querySelector('[aria-label="New node title"]'), 'Sibling'); await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'alpha', after: 'beta', title: 'Sibling' } })
  await key('Escape', host.querySelector('[aria-label="New node title"]')); await click(button('Add a child to zeta')); await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'zeta', after: null, title: '' } })
})

it('named sibling composer advances its anchor after each successful Enter', async () => {
  action.mockResolvedValueOnce({ ok: true, node: { id: 'first' } })
  await renderMap(); await menu('beta'); await click(button('Add a sibling below')); await input(host.querySelector('[aria-label="New node title"]'), 'First'); await submit()
  await renderMap(mapSnapshot([...mapSnapshot().nodes, node('first', 'alpha')])); await input(host.querySelector('[aria-label="New node title"]'), 'Second'); await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: 'alpha', after: 'first', title: 'Second' } })
})
function mapDragGeometry() {
  const columns = [...host.querySelectorAll<HTMLElement>('[data-map-column]')]
  columns.forEach((column, c) => {
    const left = c * 266
    vi.spyOn(column, 'getBoundingClientRect').mockReturnValue({ left, right: left + 250, width: 250 } as DOMRect)
    column.querySelectorAll<HTMLElement>('[data-map-drag-face]').forEach((row, r) => {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ left, right: left + 250, top: 10 + r * 40, bottom: 40 + r * 40, width: 250, height: 30 } as DOMRect)
    })
  })
  const row = host.querySelector<HTMLElement>('[data-map-columns]')!
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ left: 0, width: columns.length * 266 - 16 } as DOMRect)
}
function mapDragAt(x: number, y: number) {
  const transfer = { dropEffect: '', setData: vi.fn(), effectAllowed: '' }
  const event = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  act(() => host.querySelector('[data-map-scroll]')!.dispatchEvent(event))
  return transfer
}
it('reorders a whole header at any band slot, including its own outer thirds, without refusal', async () => {
  await renderMap(); mapDragGeometry()
  dragEvent(face('alpha')!.parentElement!, 'dragstart')
  expect((face('alpha') as HTMLElement).style.opacity).toBe('0.45')
  expect(mapDragAt(10, 25).dropEffect).toBe('move')
  mapDragAt(800, 25)
  expect(host.querySelectorAll('[data-drop-indicator]')).toHaveLength(1)
  expect(host.querySelector('[data-drop-orientation="vertical"]')).toBeTruthy()
  dragEvent(host.querySelector('[data-map-scroll]')!, 'drop')
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { id: 'alpha', parent: null, after: 'zeta' } })
})
it.each(['beta', 'gamma'])('promotes %s to a new column and rotates the sole indicator across the boundary', async id => {
  await renderMap(); await click(button('3')); mapDragGeometry()
  dragEvent(face(id)!.parentElement!, 'dragstart')
  mapDragAt(270, 42)
  expect(host.querySelector('[data-drop-orientation="vertical"]')).toBeNull()
  mapDragAt(258, 25)
  expect(host.querySelectorAll('[data-drop-indicator]')).toHaveLength(1)
  expect(host.querySelector('[data-drop-orientation="vertical"]')?.getAttribute('data-landing-parent')).toBe('')
  dragEvent(host.querySelector('[data-map-scroll]')!, 'drop')
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { id, parent: null, after: 'alpha' } })
})
it('deliberately demotes a header through a central third and refuses its own descendant', async () => {
  await renderMap(); await click(button('3')); mapDragGeometry()
  dragEvent(face('alpha')!.parentElement!, 'dragstart')
  expect(mapDragAt(125, 65).dropEffect).toBe('none')
  expect(host.querySelector('[data-drop-indicator]')).toBeNull()
  expect((face('beta') as HTMLElement).style.borderLeftColor).toBe('var(--activity-orange)')
  expect(mapDragAt(391, 25).dropEffect).toBe('move')
  expect(host.querySelector('[data-drop-indicator]')).toBeNull()
  expect((face('zeta') as HTMLElement).style.borderLeftColor).toBe('var(--panel-map)')
  dragEvent(host.querySelector('[data-map-scroll]')!, 'drop')
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { id: 'alpha', parent: 'zeta', after: null } })
})
it('whole-column demotion to level 3 uses the same single move write', async () => {
  await renderMap(mapSnapshot([node('alpha'), node('beta', 'alpha'), node('zeta'), node('target', 'zeta')]))
  mapDragGeometry(); dragEvent(face('alpha')!.parentElement!, 'dragstart')
  expect(mapDragAt(391, 65).dropEffect).toBe('move')
  expect(host.querySelector('[data-drop-indicator]')).toBeNull()
  dragEvent(host.querySelector('[data-map-scroll]')!, 'drop')
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { id: 'alpha', parent: 'target', after: null } })
})
it('ambiguous promotion defaults immediately after its old column', async () => {
  await renderMap(mapSnapshot([node('alpha'), node('beta', 'alpha'), node('middle'), node('zeta')]))
  mapDragGeometry()
  vi.spyOn(face('middle')!.parentElement!, 'getBoundingClientRect').mockReturnValue({ left: 266, right: 516, top: 10, bottom: 20, width: 250, height: 10 } as DOMRect)
  dragEvent(face('beta')!.parentElement!, 'dragstart'); mapDragAt(391, 30)
  dragEvent(host.querySelector('[data-map-scroll]')!, 'drop')
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { id: 'beta', parent: null, after: 'alpha' } })
})

it('REQ-025 AC6 empty map and section sibling retain a root creation path without titlebar plus', async () => {
  action.mockResolvedValueOnce({ ok: true, node: { id: 'first' } })
  await renderMap(mapSnapshot([]))
  expect(host.querySelector('[data-title-controls]')?.textContent).not.toContain('+')
  await click(button('Add the first node')); await input(host.querySelector('[aria-label="New node title"]'), 'First'); await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: null, title: 'First' } })
  await renderMap(mapSnapshot([node('first')]))
  await input(host.querySelector('[aria-label="New node title"]'), 'Next'); await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: null, after: 'first', title: 'Next' } })
  await key('Escape', host.querySelector('[aria-label="New node title"]'))
  await click(button('Add a sibling of first')); await submit()
  expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: null, after: 'first', title: '' } })
})
it('REQ-025 AC6 childless L1 and L2 boxes and named child menu create the first child', async () => {
  await renderMap(mapSnapshot([node('one'), node('two'), node('leaf', 'two')]))
  await click(button('3'))
  for (const id of ['one', 'leaf']) {
    await click(button(id === 'one' ? '2' : '3'))
    const box = button(`Add a child to ${id}`)
    act(() => { (box as HTMLButtonElement).focus(); vi.advanceTimersByTime(250) })
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Add a child')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => { box!.dispatchEvent(enter) })
    expect(enter.defaultPrevented).toBe(false)
    await click(box); await submit()
    expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: id, after: null, title: '' } })
    expect(button(`Add a child to ${id}`)).toBeUndefined()
    await key('Escape', host.querySelector('[aria-label="New node title"]'))
    expect(button(`Add a child to ${id}`)).toBeTruthy()
    await menu(id); await click(button('Add a child')); await submit()
    expect(action).toHaveBeenLastCalledWith({ operation: 'add', args: { parent: id, title: '' } })
    await key('Escape', host.querySelector('[aria-label="New node title"]'))
  }
})
it('empty-child controls follow expansion and are hidden in read-only maps', async () => {
  const data = mapSnapshot([node('one'), node('two'), node('leaf', 'two')])
  await renderMap(data)
  await click(button('3'))
  expect(button('Add a child to leaf')).toBeTruthy()
  expect(button('Add a child to two')).toBeUndefined()
  await click(button('Collapse two'))
  expect(button('Add a child to leaf')).toBeUndefined()
  await click(button('Expand two'))
  expect(button('Add a child to leaf')).toBeTruthy()
  await act(async () => { root.render(<MapView key="one" snapshot={data} actors={mapActors} writable={false} sessionKey={data.map.id} onAction={action} onMarkRead={markRead} />) })
  expect(host.querySelector('[data-empty-children]')).toBeNull()
  expect(host.textContent).not.toContain('No children yet')
})
it('changed-section accents leave section headings out, and deleting a comment sends its timestamp guard', async () => {
  const data = relatedData(); data.nodes[1].comments = [{ author: 'system:cate', text: 'System note', timestamp: '2026-09-17T12:00:00Z' }]
  data.handoff = { incoming: { id: 'batch', cursor: 'cursor', actor: 'pi', count: 1, items: [], sectionMarks: { beta: ['comments', 'related', 'children'] } } }
  await renderMap(data); await click(face('beta'))
  for (const section of ['comments', 'related', 'children']) expect(host.querySelector(`[data-changed-section="${section}"] h3`)).toBeNull()
  expect(host.querySelector('[data-changed-section="related"] [aria-label="Add related"]')).toBeNull()
  await click(button(`Delete comment by ${BRAND.name}`))
  expect(action).toHaveBeenLastCalledWith({ operation: 'uncomment', args: { id: 'beta', index: 0, timestamp: '2026-09-17T12:00:00Z', author: 'system:cate', text: 'System note' } })
})

it.each([false, true])('map empty comments omit the content wrapper even when changed=%s', async changed => {
  const data = mapSnapshot()
  if (changed) data.handoff = { incoming: { id: 'batch', cursor: 'cursor', actor: 'pi', count: 1, items: [], sectionMarks: { beta: ['comments'] } } }
  await renderMap(data); await click(face('beta'))
  const section = host.querySelector('section[aria-label="Comments"]')!
  expect(section.textContent).toBe('COMMENTS (0)')
  expect(section.children).toHaveLength(1)
  expect(host.querySelector('[data-changed-section="comments"], [data-comment-index]')).toBeNull()
  expect(host.querySelector('[aria-label="Comment"]')).not.toBeNull()
  expect(host.querySelector('aside')!.hasAttribute('data-handoff-accent')).toBe(changed)
})

async function mouseDown(element: Element | null | undefined) { expect(element).toBeTruthy(); await act(async () => { element!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) }) }
it('T-U-5B.2.129 REQ-058 empty map space clears the selection and closes the detail pane', async () => {
  await renderMap()
  await click(face('beta'))
  expect(face('beta')!.getAttribute('aria-selected')).toBe('true')
  expect(host.querySelector('[aria-label="Node details"]')).toBeTruthy()
  await mouseDown(host.querySelector('[data-map-scroll]'))
  expect(face('beta')!.getAttribute('aria-selected')).toBe('false')
  expect(host.querySelector('[aria-label="Node details"]')).toBeNull()
  expect(action).not.toHaveBeenCalled()
})
it('T-U-5B.2.130 REQ-058 a press that lands on a node face keeps that node selected', async () => {
  await renderMap()
  await click(face('beta'))
  await mouseDown(face('beta')!.querySelector('[data-node-title]'))
  expect(face('beta')!.getAttribute('aria-selected')).toBe('true')
  expect(host.querySelector('[aria-label="Node details"]')).toBeTruthy()
})

it('T-U-110 map detail Title and search keep Escape while the overview flyout stays open', async () => {
  const data = mapSnapshot()
  function MapWithFlyout() {
    const [open, setOpen] = React.useState(true)
    return <><MapView snapshot={data} actors={mapActors} writable sessionKey={data.map.id} onAction={action} onMarkRead={markRead} />
      <SlideOut open={open} onClose={() => setOpen(false)} hostWidth={340} overlay empty={false}
        flyout={{ side: 'left', anchor: { top: 0, bottom: 900, left: 0, right: 340 }, host: null }}><p>Overview</p></SlideOut></>
  }
  await act(async () => root.render(<MapWithFlyout />))
  await act(async () => vi.advanceTimersToNextFrame())
  expect(host.querySelector('[data-slideout]')?.getAttribute('data-slideout-open')).toBe('true')
  await click(face('beta'))
  const title = host.querySelector<HTMLInputElement>('[aria-label="Title"]')!
  act(() => title.focus())
  await input(title, 'Uncommitted')
  await key('Escape', title)
  expect(title.value).toBe(data.nodes.find(node => node.id === 'beta')!.title)
  expect(host.querySelector('[data-slideout]')?.getAttribute('data-slideout-open')).toBe('true')
  expect(action).not.toHaveBeenCalled()
  await click(button('Search cards'))
  const search = host.querySelector<HTMLInputElement>('[data-map-navigation] input')!
  await input(search, 'zeta')
  expect(host.querySelector('[role="listbox"]')).not.toBeNull()
  await key('Escape', search)
  expect(host.querySelector('[role="listbox"]')).toBeNull()
  expect(host.querySelector('[data-slideout]')?.getAttribute('data-slideout-open')).toBe('true')
})

it('T-U-110 with focus on an expanded node caret in the map, one Esc closes the overview flyout', async () => {
  const data = mapSnapshot()
  function MapWithFlyout() {
    const [open, setOpen] = React.useState(true)
    return <><MapView snapshot={data} actors={mapActors} writable sessionKey={data.map.id} onAction={action} onMarkRead={markRead} />
      <SlideOut open={open} onClose={() => setOpen(false)} hostWidth={340} overlay empty={false}
        flyout={{ side: 'left', anchor: { top: 0, bottom: 900, left: 0, right: 340 }, host: null }}><p>Overview</p></SlideOut></>
  }
  await act(async () => root.render(<MapWithFlyout />))
  await act(async () => vi.advanceTimersToNextFrame())
  expect(host.querySelector('[data-slideout]')?.getAttribute('data-slideout-open')).toBe('true')
  await click(button('Expand beta'))
  const caret = button('Collapse beta') as HTMLElement
  expect(caret.getAttribute('aria-expanded')).toBe('true')
  act(() => caret.focus())
  await key('Escape', caret)
  await act(async () => vi.advanceTimersByTime(300))
  expect(host.querySelector('[data-slideout]')?.getAttribute('data-slideout-open') === 'true').toBe(false)
  // The branch stays open: the Escape went to the flyout, not the map.
  expect(button('Collapse beta')).toBeTruthy()
})
