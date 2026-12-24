// Test Plan: panel-consistency §4.4.1
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { SettingsButton } from './SettingsButton'
import KanbanPanel from '../panels/KanbanPanel'
import MapView from '../map/MapView'
import { payload } from '../kanban/fixtures.test-support'
import { mapActors, mapSnapshot } from '../map/fixtures.test-support'
import { useBoardStore } from '../kanban/boardStore'
vi.mock(import('../interrupts/NeedsInputSection'), () => ({ revealInterrupt: vi.fn() }))
const app = vi.hoisted(() => ({ updatePanelTitle: vi.fn(), workspaces: [] }))
vi.mock('../stores/appStore', () => ({ useAppStore: Object.assign((select: (state: typeof app) => unknown) => select(app), { getState: () => app }) }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div'); document.body.append(host); let root = createRoot(host)
afterEach(() => { act(() => root.unmount()); root = createRoot(host) })
test.each(['Board', 'Map'] as const)('T-I-034 / T-I-035 / T-I-036 / T-I-037: real %s sheet sections, exclusions, viewer text, close controls and scroll isolation', async kind => {
  const state = payload()
  window.electronAPI = { boardState: vi.fn().mockResolvedValue(state), onBoardState: vi.fn(() => () => {}) } as never
  useBoardStore.setState({ workspaces: { ws: state } })
  const render = async (writable: boolean) => act(async () => root.render(kind === 'Board'
    ? <KanbanPanel workspaceId="ws" panelId="p" boardId="board:one" viewerActorId={writable ? undefined : 'reader'} />
    : <MapView snapshot={mapSnapshot()} actors={mapActors} writable={writable} sessionKey="map" onAction={vi.fn()} onMarkRead={vi.fn()} />))
  await render(true)
  const gear = host.querySelector<HTMLButtonElement>(`[aria-label="${kind} settings"]`)!
  act(() => gear.click())
  const sheet = host.querySelector<HTMLElement>('[data-settings-sheet]')!
  expect(sheet.style.width).toBe('330px'); expect(sheet.className).not.toMatch(/absolute|fixed/)
  expect([...sheet.querySelectorAll('section')].map(el => el.getAttribute('aria-label'))).toEqual(kind === 'Board' ? ['General', 'Columns', 'Activity flags', 'Storage', 'Archive'] : ['General', 'Storage', 'Archive'])
  expect(sheet.querySelector('[aria-label="Archive"] h3')).toBeNull()
  expect(sheet.textContent).not.toMatch(/Contributors|Created by|History|Owner|Role/)
  expect(sheet.children[1].className).toContain('overflow-y-auto')
  expect(sheet.parentElement?.children.length).toBeGreaterThan(1)
  act(() => host.querySelector<HTMLButtonElement>(`[aria-label="Close ${kind.toLowerCase()} settings"]`)!.click())
  expect(host.querySelector('[data-settings-sheet]')).toBeNull()
  act(() => gear.click()); act(() => gear.click())
  expect(host.querySelector('[data-settings-sheet]')).toBeNull()
  await render(false); act(() => gear.click())
  const viewer = host.querySelector('[data-settings-sheet]')!
  expect(viewer.querySelector('input,textarea')).toBeNull()
  expect(viewer.textContent).toContain('Research')
  expect(viewer.textContent).not.toMatch(/Move to project|Archive|Contributors|Created by|History|Owner|Role/)
  act(() => viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(host.querySelector('[data-settings-sheet]')).toBeNull()
})

test('T-I-035 a panel with no settings sections exposes no gear', () => {
  act(() => root.render(<SettingsButton sections={[]} label="Empty settings" onClick={vi.fn()} />))
  expect(host.querySelector('button')).toBeNull()
  act(() => root.render(<SettingsButton sections={['General']} label="Settings" onClick={vi.fn()} />))
  expect(host.querySelector('[aria-label="Settings"]')).not.toBeNull()
})
