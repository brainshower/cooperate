import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MapPanel from './MapPanel'
import KanbanPanel from './KanbanPanel'
import { useMapStore } from '../map/mapStore'
import { useBoardStore } from '../kanban/boardStore'
import { payload } from '../kanban/fixtures.test-support'
import { mapSnapshot } from '../map/fixtures.test-support'
vi.mock(import('../map/MapView'), () => ({ default: () => <div>Map content</div> }))
vi.mock(import('../kanban/BoardView'), () => ({ default: () => <div>Board content</div> }))
vi.mock('../interrupts/ParticipationRequests', () => ({ default: () => null }))
vi.mock('../shared/PendingStrip', () => ({ default: () => null, handoffTouches: () => false, handoffSections: () => [] }))
let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.useFakeTimers()
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  useMapStore.setState({ workspaces: {} }); useBoardStore.setState({ workspaces: {} })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })
for (const kind of ['map', 'board'] as const) describe(`${kind} loading UI`, () => {
  const name = kind === 'map' ? 'Map' : 'Board'
  const empty = () => kind === 'map' ? { workspaceId: 'ws', maps: {}, actors: [], humanActorId: 'human:one' } : { ...payload(), boards: [] }
  const full = () => kind === 'map' ? { ...empty(), maps: { 'map-one': mapSnapshot() } } : payload()
  function setup(request: ReturnType<typeof vi.fn>) {
    let receive!: (value: unknown) => void
    window.electronAPI = { [`${kind}State`]: request, [kind === 'map' ? 'onMapState' : 'onBoardState']: (callback: typeof receive) => { receive = callback; return () => {} }, boardReadMarks: async () => ({}) } as never
    return (value: unknown) => receive(value)
  }
  async function render() { await act(async () => root.render(kind === 'map' ? <MapPanel workspaceId="ws" panelId="p" mapId="map-one" /> : <KanbanPanel workspaceId="ws" panelId="p" boardId="board:one" />)) }
  async function retry() {
    const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Retry')
    expect(button).toBeDefined()
    await act(async () => button!.click())
  }
  it('shows a load failure and retries without reopening the panel', async () => {
    setup(vi.fn().mockRejectedValueOnce(new Error('IPC unavailable')).mockResolvedValueOnce(full()))
    await render()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('IPC unavailable')
    expect(host.textContent).not.toContain(`Loading ${kind}…`)
    await retry()
    expect(host.textContent).toContain(`${name} content`)
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
  it('shows unavailable for a missing resource and allows retry', async () => {
    setup(vi.fn().mockResolvedValueOnce(empty()).mockResolvedValueOnce(full()))
    await render(); expect(host.textContent).toContain(`${name} unavailable`)
    await retry(); expect(host.textContent).toContain(`${name} content`)
  })
  it('shows a retryable timeout instead of loading forever', async () => {
    setup(vi.fn(() => new Promise(() => {})))
    await render(); expect(host.textContent).toContain(`Loading ${kind}`)
    await act(async () => vi.advanceTimersByTimeAsync(30_000))
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/timed out/i)
    expect(host.textContent).not.toContain(`Loading ${kind}…`)
  })
  it.each(['rejected', 'pending', 'timed-out'])('recovers when the requested resource arrives by broadcast: %s', async phase => {
    const receive = setup(phase === 'rejected' ? vi.fn().mockRejectedValue(new Error('Offline')) : vi.fn(() => new Promise(() => {})))
    await render()
    if (phase === 'timed-out') await act(async () => vi.advanceTimersByTimeAsync(30_000))
    await act(async () => receive(full()))
    expect(host.textContent).toContain(`${name} content`)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(30_000))
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
  if (kind === 'map') it('does not declare a map unavailable when only a sibling is broadcast', async () => {
    const receive = setup(vi.fn(() => new Promise(() => {})))
    await render()
    await act(async () => receive({ ...empty(), maps: { sibling: mapSnapshot() } }))
    expect(host.textContent).toContain('Loading map…')
  })
  it('retains cached content when a new fetch fails', async () => {
    if (kind === 'map') useMapStore.setState({ workspaces: { ws: full() as never } })
    else useBoardStore.setState({ workspaces: { ws: payload() } })
    setup(vi.fn().mockRejectedValue(new Error('Offline')))
    await render()
    expect(host.textContent).toContain(`${name} content`)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Offline')
  })
})
