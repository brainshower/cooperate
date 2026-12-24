// @vitest-environment jsdom
// Phase 12.2 R5: the board and map description actions in the title strip menu.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import KanbanPanel from '../panels/KanbanPanel'
import MapView from '../map/MapView'
import { payload, detail } from '../kanban/fixtures.test-support'
import { useBoardStore } from '../kanban/boardStore'
import { mapActors, mapSnapshot } from '../map/fixtures.test-support'
const app = vi.hoisted(() => ({ updatePanelTitle: vi.fn(), createKanban: vi.fn(), workspaces: [] }))
vi.mock('../stores/appStore', () => ({ useAppStore: Object.assign((selector: (state: typeof app) => unknown) => selector(app), { getState: () => app, setState: vi.fn() }) }))
vi.mock(import('../interrupts/NeedsInputSection'), () => ({ revealInterrupt: vi.fn() }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.scrollIntoView ??= () => {}
let host: HTMLDivElement, root: Root
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  window.electronAPI = { boardState: vi.fn().mockResolvedValue(payload()), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn().mockResolvedValue(detail()), boardOp: vi.fn().mockResolvedValue({ ok: true }), boardReadMarks: vi.fn().mockResolvedValue({}) } as never
})
afterEach(() => { act(() => root.unmount()); host.remove() })
async function render(element: React.ReactNode) { await act(async () => { root.render(element); await Promise.resolve() }) }
function click(element: Element | null | undefined) { act(() => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
function type(input: HTMLInputElement, value: string) {
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
function key(input: Element, name: string) { act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) }) }
function described(text?: string) {
  const state = payload()
  state.boards[0] = { ...state.boards[0], board: { ...state.boards[0].board, ...(text ? { description: text } : {}) } }
  useBoardStore.setState({ workspaces: { ws: state } })
  vi.mocked(window.electronAPI.boardState).mockResolvedValue(state)
}
const actionButton = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[data-title-overflow-only] button')].find(button => button.textContent === label)
const editor = () => host.querySelector<HTMLInputElement>('input[aria-label="Description"]')
const board = (viewer?: string) => <KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" viewerActorId={viewer} />

test('T-U-12.2.R5.05 the description is available from the board title menu', async () => {
  described('Sources to verify before drafting')
  await render(board())
  expect(host.querySelector('[data-panel-header]')).toBeNull()
  click(actionButton('Edit description'))
  expect(editor()?.value).toBe('Sources to verify before drafting')
  key(editor()!, 'Escape')
  described()
  await render(board())
  click(actionButton('Add description'))
  expect(editor()?.value).toBe('')
})

test('T-U-12.2.R5.06 editing the board description preserves save, cancel and clear', async () => {
  described('Old purpose')
  await render(board())
  click(actionButton('Edit description'))
  const input = editor()!
  expect(input.placeholder).toBe('What is this for?')
  expect(input.style.caretColor).toBe('var(--panel-kanban)')
  type(input, 'Escape keeps the old one')
  key(input, 'Escape')
  expect(window.electronAPI.boardOp).not.toHaveBeenCalled()
  expect(editor()).toBeNull()
  click(actionButton('Edit description'))
  type(editor()!, '  New   purpose ')
  await act(async () => key(editor()!, 'Enter'))
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'settings', args: { board: 'board:one', description: 'New purpose' } })
  vi.mocked(window.electronAPI.boardOp).mockClear()
  click(actionButton('Edit description'))
  type(editor()!, '   ')
  await act(async () => key(editor()!, 'Enter'))
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'settings', args: { board: 'board:one', description: '' } })
})

test('T-U-12.2.R5.07 a read-only viewer can read a description and cannot edit it', async () => {
  described('Read-only for agents')
  await render(board('agent:reader'))
  expect(actionButton('Edit description')).toBeUndefined()
  click(actionButton('Description'))
  expect(host.querySelector('[role="dialog"][aria-label="Description"]')?.textContent).toContain('Read-only for agents')
  expect(editor()).toBeNull()
  described()
  await render(board('agent:reader'))
  expect(actionButton('Description')).toBeUndefined()
})

test('T-U-12.2.R5.08 the map description is reachable at the root and unavailable while drilled in', async () => {
  const action = vi.fn().mockResolvedValue({ ok: true })
  const data = mapSnapshot(undefined)
  data.map = { ...data.map, description: 'Report outline' }
  await render(<MapView snapshot={data} actors={mapActors} writable sessionKey="one" onAction={action} onMarkRead={vi.fn()} />)
  click(actionButton('Edit description'))
  expect(editor()?.value).toBe('Report outline')
  expect(editor()?.style.caretColor).toBe('var(--panel-map)')
  type(editor()!, 'Final outline')
  await act(async () => key(editor()!, 'Enter'))
  expect(action).toHaveBeenCalledWith({ operation: 'settings', args: { description: 'Final outline' } })
  const alpha = host.querySelector('[data-node-id="alpha"]')!
  act(() => alpha.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(actionButton('Edit description')).toBeUndefined()
  click(host.querySelector('[data-map-navigation] [aria-label="Back"]'))
  expect(actionButton('Edit description')).toBeDefined()
})

test('failed Map description saves show an error without an unhandled rejection', async () => {
  const data = mapSnapshot(); data.map = { ...data.map, description: 'Original' }
  const action = vi.fn().mockRejectedValue(new Error('Map is archived'))
  await render(<MapView snapshot={data} actors={mapActors} writable sessionKey="failure" onAction={action} onMarkRead={vi.fn()} />)
  click(actionButton('Edit description'))
  type(editor()!, 'Changed')
  await act(async () => key(editor()!, 'Enter'))
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Map is archived')
})
