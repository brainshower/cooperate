import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { release: vi.fn(), entries: () => [] } }))
import { useAppStore } from './appStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from './canvasStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { useActivePanelStore } from '../lib/activePanel'
import { attachRequestPointers, requestPointerSnapshot, useRequestPointerStore } from './requestPointerStore'
import { PULSE_CLOSE_MS, PULSE_FADE_MS, PULSE_TRAVEL_MS, useShowRelatedStore } from './showRelatedStore'
import type { Interrupt, PanelState } from '../../shared/types'

let canvas: ReturnType<typeof getOrCreateCanvasStoreForPanel>
let release: () => void
const panel = (id: string, type: PanelState['type'] = 'terminal'): PanelState => ({ id, type, title: id, isDirty: false, owner: null, creatorActorId: 'human:test' })
const node = (id: string, x: number) => ({ id, origin: { x, y: 0 }, size: { width: 400, height: 300 }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs' as const, id: `tabs-${id}`, panelIds: [id], activeIndex: 0 } })
const request = (extra: Partial<Interrupt> = {}): Interrupt => ({ id: 'r1', actor: { id: 'agent:a', displayName: 'A', kind: 'agent', color: '#e07' }, workspaceId: 'ws',
  source: 'cate-ask', reason: 'claim-return-request', state: 'pending', askerPanelId: 'chat', surfaceId: 'term', payload: { panelId: 'term' }, createdAt: 0, ...extra } as Interrupt)
const pointers = () => useRequestPointerStore.getState().byCanvas.canvas ?? []

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { electronAPI: {} }))
  useActivePanelStore.setState({ activePanelId: 'canvas' })
  canvas = getOrCreateCanvasStoreForPanel('canvas')
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'Test', color: '', rootPath: '/test',
    panels: { canvas: panel('canvas', 'canvas'), chat: panel('chat', 'cateAgent'), term: panel('term'), other: panel('other') } } as never] })
  canvas.setState({ nodes: { chat: node('chat', 0), term: node('term', 600), other: node('other', 1200) } })
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  release = attachRequestPointers('canvas', 'ws')
})
afterEach(() => {
  release()
  useShowRelatedStore.getState().close(); vi.runOnlyPendingTimers()
  releaseCanvasStoreForPanel('canvas')
  vi.useRealTimers(); vi.unstubAllGlobals()
})

describe('requestPointerStore', () => {
  it('holds a pointer from the agent window to the requested window while the request waits, with the activity mode off', () => {
    expect(useShowRelatedStore.getState().view).toBeNull()
    useInterruptStore.setState({ pending: [request()] })
    expect(pointers()).toStrictEqual([expect.objectContaining({ from: 'chat', to: 'term', expiresAt: Infinity })])
    vi.advanceTimersByTime(10 * 60_000)
    expect(pointers()).toHaveLength(1)
    expect(requestPointerSnapshot().canvas).toStrictEqual([expect.objectContaining({ id: 'request:r1', held: true, closing: false })])
  })

  it('also draws it with the activity mode on', () => {
    useShowRelatedStore.getState().open('canvas')
    expect(useShowRelatedStore.getState().view).not.toBeNull()
    useInterruptStore.setState({ pending: [request()] })
    expect(pointers().map(p => p.to)).toStrictEqual(['term'])
  })

  // Accept, decline and cancel all reach the renderer the same way: the record leaves `pending`.
  it('fades the pointer once the request leaves pending, then drops it', () => {
    useInterruptStore.setState({ pending: [request()] })
    vi.advanceTimersByTime(PULSE_TRAVEL_MS + 100)
    useInterruptStore.setState({ pending: [] })
    expect(pointers()[0].expiresAt).toBe(Date.now() + PULSE_FADE_MS)
    vi.advanceTimersByTime(PULSE_FADE_MS)
    expect(pointers()).toStrictEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('treats a request in resolvedIds as answered before main drops it from pending', () => {
    useInterruptStore.setState({ pending: [request()] })
    useInterruptStore.setState({ resolvedIds: ['r1'] })
    expect(Number.isFinite(pointers()[0].expiresAt)).toBe(true)
  })

  it('closes the pointer when the requested window closes and does not reopen it', () => {
    useInterruptStore.setState({ pending: [request()] })
    const { term: _closed, ...rest } = canvas.getState().nodes
    canvas.setState({ nodes: rest })
    expect(pointers()[0]).toMatchObject({ closingAt: Date.now(), expiresAt: Date.now() + PULSE_CLOSE_MS })
    vi.advanceTimersByTime(PULSE_CLOSE_MS)
    expect(pointers()).toStrictEqual([])
    expect(canvas.getState().nodes.term).toBeUndefined()
  })

  it('draws nothing for a request about a window that is not on the canvas', () => {
    useInterruptStore.setState({ pending: [request({ surfaceId: 'elsewhere', payload: { panelId: 'elsewhere' } })] })
    expect(pointers()).toStrictEqual([])
    expect(Object.keys(canvas.getState().nodes)).toStrictEqual(['chat', 'term', 'other'])
  })

  it('stops following and forgets its pointers on release, leaving no timers', () => {
    useInterruptStore.setState({ pending: [request()] })
    useInterruptStore.setState({ pending: [] })
    release()
    expect(useRequestPointerStore.getState().byCanvas.canvas).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    useInterruptStore.setState({ pending: [request({ id: 'r2' })] })
    expect(useRequestPointerStore.getState().byCanvas.canvas).toBeUndefined()
  })

  it('attaches nothing for a canvas with no store', () => {
    const stop = attachRequestPointers('missing', 'ws')
    useInterruptStore.setState({ pending: [request()] })
    expect(useRequestPointerStore.getState().byCanvas.missing).toBeUndefined()
    stop()
  })
})
