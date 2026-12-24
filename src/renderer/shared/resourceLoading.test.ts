// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { subscribeToMapState, useMapStore } from '../map/mapStore'
import { subscribeToBoardState, useBoardStore } from '../kanban/boardStore'
import { payload } from '../kanban/fixtures.test-support'
import { mapSnapshot } from '../map/fixtures.test-support'
import { syncCreateToMain, awaitWorkspaceSync } from '../stores/appStore/helpers'

const cleanups: (() => void)[] = []
afterEach(() => { cleanups.splice(0).forEach(stop => stop()); vi.useRealTimers(); useMapStore.setState({ workspaces: {} }); useBoardStore.setState({ workspaces: {} }) })
const mapPayload = () => ({ workspaceId: 'ws', maps: { 'map-one': mapSnapshot() }, actors: [], humanActorId: 'human:one' })
for (const kind of ['map', 'board'] as const) describe(`${kind} request lifecycle`, () => {
  const state = () => kind === 'map' ? useMapStore.getState().workspaces.ws : useBoardStore.getState().workspaces.ws
  const data = () => kind === 'map' ? mapPayload() : payload()
  const subscribe = kind === 'map' ? subscribeToMapState : subscribeToBoardState
  function setup(request: ReturnType<typeof vi.fn>) {
    let receive!: (value: unknown) => void
    const unsubscribe = vi.fn()
    window.electronAPI = { [`${kind}State`]: request, [kind === 'map' ? 'onMapState' : 'onBoardState']: (callback: typeof receive) => { receive = callback; return unsubscribe } } as never
    return { receive: (value: unknown) => receive(value), unsubscribe }
  }
  async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve() }

  it('waits for workspace registration before fetching', async () => {
    const request = vi.fn().mockResolvedValue(data()); setup(request)
    let finish!: (value: unknown) => void
    window.electronAPI.workspaceCreate = vi.fn(() => new Promise(resolve => { finish = resolve })) as never
    void syncCreateToMain({ id: 'ws', name: 'WS', rootPath: '/repo' } as never)
    const stop = subscribe('ws'); cleanups.push(stop)
    await flush()
    const callsBeforeReady = request.mock.calls.length
    finish({ ok: true, workspace: { id: 'ws' } }); await awaitWorkspaceSync(); await flush()
    expect(callsBeforeReady).toBe(0)
    expect(state()).toStrictEqual(data())
  })

  it('reports rejection and a new subscription recovers', async () => {
    setup(vi.fn().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(data()))
    const onError = vi.fn(), onReady = vi.fn()
    const stop = subscribe('ws', { onError, onReady }); cleanups.push(stop)
    await flush(); expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Unavailable' }))
    stop(); cleanups.push(subscribe('ws', { onError, onReady })); await flush()
    expect(state()).toStrictEqual(data()); expect(onReady).toHaveBeenCalledOnce()
  })

  it('times out and ignores a late result after retry', async () => {
    vi.useFakeTimers()
    let finish!: (value: unknown) => void
    setup(vi.fn().mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce(data()))
    const onError = vi.fn()
    const stop = subscribe('ws', { onError }); cleanups.push(stop)
    await flush(); await vi.advanceTimersByTimeAsync(30_000)
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/timed out/i) }))
    stop(); cleanups.push(subscribe('ws')); await flush()
    finish(kind === 'map' ? { ...mapPayload(), maps: {} } : { ...payload(), boards: [] }); await flush()
    expect(state()).toStrictEqual(data())
  })

  it('bounds the readiness wait and does not fetch after timing out', async () => {
    vi.useFakeTimers()
    const request = vi.fn().mockResolvedValue(data()); setup(request)
    let finish!: (value: unknown) => void
    window.electronAPI.workspaceCreate = vi.fn(() => new Promise(resolve => { finish = resolve })) as never
    void syncCreateToMain({ id: 'ws', name: 'WS', rootPath: '/repo' } as never)
    const onError = vi.fn()
    cleanups.push(subscribe('ws', { onError })); await flush()
    await vi.advanceTimersByTimeAsync(30_000)
    finish({ ok: true }); await awaitWorkspaceSync(); await flush()
    expect(onError).toHaveBeenCalledOnce(); expect(request).not.toHaveBeenCalled(); expect(state()).toBeUndefined()
  })

  it('keeps another panel subscribed when one unmounts and preserves newer broadcasts', async () => {
    const listeners = new Set<(value: unknown) => void>()
    const finishes: ((value: unknown) => void)[] = []
    const request = vi.fn(() => new Promise(resolve => finishes.push(resolve)))
    setup(request)
    window.electronAPI[kind === 'map' ? 'onMapState' : 'onBoardState'] = ((callback: (value: unknown) => void) => { listeners.add(callback); return () => listeners.delete(callback) }) as never
    const first = subscribe('ws'); const second = subscribe('ws'); cleanups.push(first, second)
    await flush(); first()
    const latest = data()
    if ('maps' in latest) latest.maps['map-one'].map.name = 'Newer map'
    else latest.boards[0].board = { ...latest.boards[0].board, name: 'Newer board' }
    listeners.forEach(receive => receive(latest))
    finishes.forEach(finish => finish(data())); await flush()
    expect(state()).toStrictEqual(latest); expect(listeners.size).toBe(1)
  })

  it('unsubscribes and cancels pending fetch callbacks on unmount', async () => {
    vi.useFakeTimers()
    let finish!: (value: unknown) => void
    const { receive, unsubscribe } = setup(vi.fn(() => new Promise(resolve => { finish = resolve })))
    const onError = vi.fn(), onReady = vi.fn()
    const stop = subscribe('ws', { onError, onReady }); await flush(); stop()
    finish(data()); receive(data()); await vi.advanceTimersByTimeAsync(30_000)
    expect(state()).toBeUndefined(); expect(onReady).not.toHaveBeenCalled(); expect(onError).not.toHaveBeenCalled(); expect(unsubscribe).toHaveBeenCalledOnce()
  })
})
