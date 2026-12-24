import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import MapView from './MapView'
import { mapActors, mapSnapshot } from './fixtures.test-support'
import { useAppStore } from '../stores/appStore'
import { useInterruptStore } from '../interrupts/interruptStore'
const host = document.createElement('div'); document.body.append(host); let root = createRoot(host)
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
window.electronAPI = {} as never
HTMLElement.prototype.scrollIntoView ??= () => {}
afterEach(() => { act(() => root.unmount()); root = createRoot(host); useInterruptStore.setState({ pending: [], resolvedIds: [] }) })
it('T-I-022: title strip keeps Levels and Settings, with storage, rename errors and archive state', async () => {
  const data = mapSnapshot(); const action = vi.fn().mockRejectedValue(new Error('name-taken'))
  await act(async () => root.render(<MapView snapshot={data} actors={mapActors} writable sessionKey="map" onAction={action} onMarkRead={vi.fn()} />))
  expect(host.querySelector('[data-panel-header]')).toBeNull()
  expect(host.querySelector('[data-panel-dot]')).toBeNull()
  expect([...host.querySelectorAll('[data-title-controls] button:not([data-title-overflow-only] button)')].map(el => el.getAttribute('aria-label'))).toStrictEqual(['1', '2', '3', 'Map settings'])
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Map settings"]')!.click())
  expect(host.textContent).toContain('Move to project…')
  const field = host.querySelector<HTMLInputElement>('[aria-label="Map name"]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Duplicate'); field.dispatchEvent(new Event('input', { bubbles: true })); })
  await act(async () => { field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); await Promise.resolve() })
  expect(action).toHaveBeenCalledWith({ operation: 'rename', args: { name: 'Duplicate' } })
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('name-taken')
  expect(data.map.name).toBe('Research')
  await act(async () => root.render(<MapView snapshot={{ ...data, map: { ...data.map, archived_at: 'today' } }} actors={mapActors} writable sessionKey="map" onAction={action} onMarkRead={vi.fn()} />))
  expect([...host.querySelectorAll('button')].some(button => button.textContent === 'Archive map')).toBe(false)
  expect(host.querySelector('aside')?.textContent).toContain('Archived')
})
it('T-I-038 / T-I-039 / T-I-052: Map sheet and node pane exclude both ways and Escape closes the sheet inside scope', async () => {
  await act(async () => root.render(<MapView snapshot={mapSnapshot()} actors={mapActors} writable sessionKey="map" onAction={vi.fn()} onMarkRead={vi.fn()} />))
  const gear = host.querySelector<HTMLButtonElement>('[aria-label="Map settings"]')!
  const face = host.querySelector<HTMLElement>('[data-node-id="alpha"]')!
  await act(async () => face.click())
  expect(host.querySelector('[aria-label="Node details"]')).not.toBeNull()
  act(() => gear.click())
  expect(host.querySelector('[aria-label="Node details"]')).toBeNull(); expect(host.querySelector('[data-settings-sheet]')).not.toBeNull()
  await act(async () => face.click())
  expect(host.querySelector('[data-settings-sheet]')).toBeNull(); expect(host.querySelector('[aria-label="Node details"]')).not.toBeNull()
  act(() => gear.click())
  const escaped = vi.fn(); document.addEventListener('keydown', escaped)
  const sheet = host.querySelector('[data-settings-sheet]')!
  act(() => sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(host.querySelector('[data-settings-sheet]')).toBeNull(); expect(escaped).not.toHaveBeenCalled()
  document.removeEventListener('keydown', escaped)
})
it('T-I-050 / T-I-051: description and view controls precede Find; settings edits and Archive dispatch', async () => {
  const data = mapSnapshot(); data.map.description = 'Map description'
  const action = vi.fn().mockResolvedValue({ ok: true })
  await act(async () => root.render(<MapView snapshot={data} actors={mapActors} writable sessionKey="map" onAction={action} onMarkRead={vi.fn()} />))
  const navigation = host.querySelector('[data-map-navigation]')!
  expect(navigation.querySelector('[aria-label="Map path"]')?.textContent).toContain('Research')
  expect(navigation.textContent).toContain('Edit description')
  expect(host.querySelector('[data-title-controls] [aria-label="Levels"]')).not.toBeNull()
  expect([...navigation.querySelectorAll('button[aria-label="Search cards"], button[aria-pressed]')].map(el => el.getAttribute('aria-label') ?? el.textContent)).toStrictEqual(['Archived', 'Search cards'])
  const right = navigation.querySelector('button[aria-label="Search cards"]')
  await act(async () => host.querySelector('[data-node-id="alpha"]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(navigation.querySelector('button[aria-label="Search cards"]')).toBe(right)
  expect(navigation.querySelector('[aria-label="Map path"]')?.textContent).toContain('alpha')
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Map settings"]')!.click())
  const field = host.querySelector<HTMLTextAreaElement>('[aria-label="Description"]')!
  field.value = 'New description'
  await act(async () => field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  expect(action).toHaveBeenCalledWith({ operation: 'settings', args: { description: 'New description' } })
  await act(async () => [...host.querySelectorAll('button')].find(el => el.textContent === 'Archive map')!.click())
  expect(action).toHaveBeenCalledWith({ operation: 'archiveMap', args: {} })
})

it('T-I-052: pending changes remain below Map settings and node details, with review and seen actions', async () => {
  const data = mapSnapshot()
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/ws', panels: { 'map-panel': { id: 'map-panel', type: 'map', mapId: data.map.id } } }] as never })
  useInterruptStore.setState({ pending: [{ id: 'map-pending', workspaceId: 'ws', surfaceId: 'map-panel', actor: { id: 'agent:one', displayName: 'Ada', kind: 'agent', color: '#7999dd' }, source: 'notify', reason: 'inform', blocking: false, reversibility: 'reversible', tier: 'passive', affordances: {}, payload: { message: 'Review pending work', mapId: data.map.id, handoffCursor: 'cursor-1' }, createdAt: 1, state: 'pending' }] })
  data.handoff = { incoming: { id: 'changes', cursor: 'cursor-1', actor: 'agent:one', count: 1, items: [{ id: 'alpha', title: 'alpha', verb: 'edited' }] } }
  const action = vi.fn().mockResolvedValue({ ok: true })
  await act(async () => root.render(<MapView workspaceId="ws" panelId="map-panel" snapshot={data} actors={mapActors} writable sessionKey="map" onAction={action} onMarkRead={vi.fn()} />))
  const panel = host.firstElementChild!
  expect(panel.querySelectorAll('[data-panel-header] [aria-label="Needs You"]')).toHaveLength(0)
  const strip = panel.querySelector('[data-pending-strip="incoming"]')!
  expect(strip).not.toBeNull()
  expect(strip.parentElement).toBe(panel)
  expect(panel.lastElementChild).toBe(strip)
  expect(panel.querySelector('[data-title-controls]')!.contains(strip)).toBe(false)
  expect(strip.textContent).toContain('1 changes from Ada')
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Map settings"]')!.click())
  expect(host.querySelector('[data-settings-sheet]')).not.toBeNull()
  expect(panel.querySelector('[data-pending-strip="incoming"]')).toBe(strip)
  act(() => strip.querySelector<HTMLButtonElement>('[aria-label="Expand incoming changes"]')!.click())
  expect(strip.querySelector('[data-pending-change="alpha"]')?.textContent).toContain('alpha')
  await act(async () => [...strip.querySelectorAll('button')].find(button => button.textContent === 'Review')!.click())
  expect(host.querySelector('[data-settings-sheet]')).toBeNull()
  expect([...host.querySelectorAll<HTMLInputElement>('[aria-label="Node details"] input')].map(input => input.value)).toContain('alpha')
  expect(panel.querySelector('[data-pending-strip="incoming"]')).toBe(strip)
  expect(action).toHaveBeenCalledWith({ operation: 'seen', args: { map: data.map.id, id: 'cursor-1' } })
  action.mockClear()
  await act(async () => [...strip.querySelectorAll('button')].find(button => button.textContent === 'Mark seen')!.click())
  expect(action).toHaveBeenCalledWith({ operation: 'seen', args: { map: data.map.id, id: 'cursor-1' } })
})


it('inspection, search and comment read markers preserve map ownership without takeover or content writes', async () => {
  const data = mapSnapshot()
  data.nodes[0].comments = [{ text: 'Source checked', author: 'agent:one', timestamp: '2026-09-14T10:00:00Z' }]
  const action = vi.fn().mockResolvedValue({ ok: true }), markRead = vi.fn()
  window.electronAPI.panelTakeOver = vi.fn().mockResolvedValue({ ok: true })
  await act(async () => root.render(<MapView workspaceId="ws" panelId="map-panel" snapshot={data} actors={mapActors} writable sessionKey="inspection" onAction={action} onMarkRead={markRead} />))
  await act(async () => host.querySelector<HTMLElement>('[data-node-id="alpha"]')!.click())
  expect(host.querySelector('[aria-label="Node details"]')).not.toBeNull()
  expect(markRead).toHaveBeenCalledWith('alpha', 0)
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Search cards"]')!.click())
  const search = host.querySelector<HTMLInputElement>('input[aria-label="Search cards"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'zeta')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(host.querySelector('[data-node-id="zeta"]')?.getAttribute('aria-selected')).toBe('true')
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Map settings"]')!.click())
  expect(host.querySelector('[data-settings-sheet]')).not.toBeNull()
  expect(window.electronAPI.panelTakeOver).not.toHaveBeenCalled()
  expect(action).not.toHaveBeenCalled()
  expect(data.map).toMatchObject({ owner: 'agent:one', participants: ['agent:one'] })

})

it('scratch map storage moves through the folder picker and confirmation, and reports failures', async () => {
  const data = mapSnapshot(); const action = vi.fn().mockResolvedValue({ ok: true })
  const picker = vi.fn().mockResolvedValue('/project/docs/research'); window.electronAPI.openFolderDialog = picker
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  await act(async () => root.render(<MapView snapshot={data} actors={mapActors} writable sessionKey="map" onAction={action} onMarkRead={vi.fn()} />))
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Map settings"]')!.click())
  const move = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Move to project…')!
  await act(async () => move().click())
  expect(confirm).toHaveBeenCalledWith('Move this map to /project/docs/research?')
  expect(action).toHaveBeenCalledExactlyOnceWith({ operation: 'relocate', args: { map: data.map.id, path: '/project/docs/research' } })
  action.mockClear(); confirm.mockReturnValue(false)
  await act(async () => move().click()); expect(action).not.toHaveBeenCalled()
  picker.mockResolvedValue(null); confirm.mockClear()
  await act(async () => move().click()); expect(confirm).not.toHaveBeenCalled(); expect(action).not.toHaveBeenCalled()
  picker.mockResolvedValue('/project/occupied'); confirm.mockReturnValue(true); action.mockRejectedValue(new Error('folder-not-empty'))
  await act(async () => move().click()); expect(host.querySelector('[role="alert"]')?.textContent).toContain('folder-not-empty')
  picker.mockRejectedValue(new Error('picker unavailable'))
  await act(async () => move().click()); expect(host.querySelector('[role="alert"]')?.textContent).toContain('picker unavailable')
  await act(async () => root.render(<MapView snapshot={{ ...data, map: { ...data.map, class: 'project-tree', path: 'docs/research' } }} actors={mapActors} writable sessionKey="map" onAction={action} onMarkRead={vi.fn()} />))
  expect(move()).toBeUndefined(); expect(host.textContent).toContain('docs/research')
})

it('read-only map storage has no move control', async () => {
  await act(async () => root.render(<MapView snapshot={mapSnapshot()} actors={mapActors} writable canManage={false} sessionKey="map" onAction={vi.fn()} onMarkRead={vi.fn()} />))
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Map settings"]')!.click())
  expect(host.textContent).not.toContain('Move to project')
})
