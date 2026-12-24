// Test Plan: toolbar-and-sidebar §4.1.8
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { ToolCreationProvider, ToolCreationButtons, useToolCreation } from './ToolCreation'
import { useUIStore } from '../stores/uiStore'
const h = vi.hoisted(() => ({ create: vi.fn(), ensure: vi.fn() }))
vi.mock(import('../lib/runAction'), () => ({ ensureWorkspaceFolder: h.ensure }))
vi.mock('../panels/registry', () => ({ getPanelDef: () => ({ create: h.create, icon: () => null }) }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
let api: ReturnType<typeof useToolCreation>
function Probe() { api = useToolCreation(); return <ToolCreationButtons empty /> }
beforeEach(() => {
  h.create.mockReset(); h.ensure.mockResolvedValue('ws')
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  window.electronAPI = {
    mapState: vi.fn().mockResolvedValue({ workspaceId: 'ws', maps: {}, actors: [], humanActorId: 'human:one' }),
    boardState: vi.fn().mockResolvedValue({ workspaceId: 'ws', boards: [
      { board: { id: 'board:closed', name: 'Closed board', archived_at: null } },
      { board: { id: 'board:archived', name: 'Archived board', archived_at: '2026-01-01' } },
    ] }),
    boardOp: vi.fn().mockResolvedValue({ ok: true, board: { id: 'board:new' } }),
    boardOpen: vi.fn().mockResolvedValue({ boardId: 'board:external' }),
  } as never
  act(() => root.render(<ToolCreationProvider workspaceId="ws" canvasPanelId="second"><Probe /></ToolCreationProvider>))
})
afterEach(() => { act(() => root.unmount()); host.remove() })
test('REQ-045 creation collects arguments and preserves the originating canvas and cursor', async () => {
  await act(async () => { await api.act('tool:board:new', { x: 123, y: 456 }) })
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('To-do → In-flight → Done')
  expect(window.electronAPI.boardState).not.toHaveBeenCalled()
  const input = dialog.querySelector('input')!
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Project plan'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => { dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await Promise.resolve() })
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'create', args: { name: 'Project plan' } })
  expect(h.create).toHaveBeenCalledWith({ workspaceId: 'ws', boardId: 'board:new', canvasPoint: { x: 123, y: 456 }, placement: { target: 'canvas', canvasPanelId: 'second' } })
  expect(dialog.isConnected).toBe(false)
})
test('REQ-045 fresh canvas menus reopen closed boards without creating a new store', async () => {
  const menus = await api.menus()
  expect(menus).toEqual([{ label: 'Board', submenu: [
    { id: 'tool:board:new', label: 'New board…' }, { id: 'tool:board:open', label: 'Open board…' },
    { id: 'tool:board:existing:board:closed', label: 'Closed board' },
    { id: 'tool:board:manage', label: 'Manage Boards…' },
  ] }, { label: 'Map', submenu: [
    { id: 'tool:map:new', label: 'New map…' }, { id: 'tool:map:open', label: 'Open map…' },
  ] }]) // REQ-008 activation adds the map without changing the board entries.
  await act(async () => { await api.act('tool:board:existing:board:closed') })
  expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ boardId: 'board:closed' }))
  expect(window.electronAPI.boardOp).not.toHaveBeenCalled()
})
test('opens board management for the originating canvas without creating a panel', async () => {
  await act(async () => { await api.act('tool:board:manage', { x: 12, y: 34 }) })
  expect(useUIStore.getState().boardManagement).toEqual({ workspaceId: 'ws', placement: { target: 'canvas', canvasPanelId: 'second' }, position: { x: 12, y: 34 } })
  expect(h.create).not.toHaveBeenCalled()
  useUIStore.setState({ boardManagement: null })
})
test('REQ-045 empty canvas offers both actions, opens a folder and handles cancellation', async () => {
  const open = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Open board…')!
  expect(host.textContent).toContain('New board…')
  await act(async () => { open.click(); await Promise.resolve() })
  expect(window.electronAPI.boardOpen).toHaveBeenCalledWith({ workspaceId: 'ws' })
  expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ boardId: 'board:external' }))
  h.create.mockClear(); vi.mocked(window.electronAPI.boardOpen).mockResolvedValue(null)
  await act(async () => { open.click(); await Promise.resolve() })
  expect(h.create).not.toHaveBeenCalled()
})
test('T-U-020 with no canvas id a chosen board and board management carry no placement, so they open as tabs', async () => {
  act(() => root.render(<ToolCreationProvider workspaceId="ws" canvasPanelId={null}><Probe /></ToolCreationProvider>))
  await act(async () => { await api.act('tool:board:existing:board:closed') })
  expect(h.create).toHaveBeenCalledWith({ workspaceId: 'ws', boardId: 'board:closed', canvasPoint: undefined, placement: undefined })
  await act(async () => { await api.act('tool:board:manage') })
  expect(useUIStore.getState().boardManagement).toEqual({ workspaceId: 'ws', placement: undefined, position: undefined })
  useUIStore.setState({ boardManagement: null })
})
