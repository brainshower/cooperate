import { describe, expect, it } from 'vitest'
import { advanceRequestPointers, requestPointerId, requestPointers, type RequestPointerInput } from './requestPointers'
import { PULSE_CLOSE_MS, PULSE_FADE_MS, PULSE_TRAVEL_MS } from './pulse'
import type { CanvasNodeState, DockLayoutNode, Interrupt, PanelState } from '../../../../shared/types'

const node = (id: string, panelIds: string[], i = 0): CanvasNodeState => ({ id, origin: { x: i * 400, y: 0 }, size: { width: 300, height: 200 }, zOrder: i, creationIndex: i,
  dockLayout: { type: 'tabs', id: `${id}-tabs`, panelIds, activeIndex: 0 } } as CanvasNodeState)
const panel = (id: string, extra: Partial<PanelState> = {}): PanelState => ({ id, type: 'terminal', title: id, isDirty: false, owner: null, creatorActorId: 'human:me', ...extra } as PanelState)
const record = (extra: Partial<Interrupt> = {}): Interrupt => ({ id: 'r1', actor: { id: 'agent:a', displayName: 'A', kind: 'agent', color: '#e07' }, workspaceId: 'ws',
  source: 'cate-ask', reason: 'claim-return-request', state: 'pending', askerPanelId: 'chat', surfaceId: 'term', payload: { panelId: 'term' }, createdAt: 0, ...extra } as Interrupt)

function input(pending: Interrupt[], over: Partial<RequestPointerInput> = {}): RequestPointerInput {
  const nodes = { n1: node('n1', ['chat'], 0), n2: node('n2', ['term', 'board', 'map', 'item'], 1) }
  return {
    workspaceId: 'ws', pending, nodes,
    panels: { chat: panel('chat', { type: 'cateAgent' }), term: panel('term'), board: panel('board', { type: 'kanban', boardId: 'b1' }), map: panel('map', { type: 'map', mapId: 'm1' }),
      item: panel('item', { type: 'extension', extensionItemId: 'i1' }), docked: panel('docked') },
    liveLayout: id => (nodes as Record<string, CanvasNodeState>)[id]?.dockLayout as DockLayoutNode ?? null,
    askerHost: () => undefined,
    ...over,
  }
}

describe(requestPointers, () => {
  it('points from the asking agent window to the requested panel on the canvas', () => {
    const { pulses, pendingIds } = requestPointers(input([record()]))
    expect(pulses).toStrictEqual([expect.objectContaining({ id: requestPointerId('r1'), from: 'n1', to: 'n2', verb: 'requestAccess', actorId: 'agent:a', color: '#e07', fadeFrom: Infinity, expiresAt: Infinity })])
    expect([...pendingIds]).toStrictEqual(['r1'])
  })

  it.each([
    ['board', { boardId: 'b1', boardName: 'Plan' }],
    ['map', { mapId: 'm1', mapName: 'Map' }],
    ['extension item', { itemId: 'i1', itemName: 'Notes', extensionId: 'x', recordPlural: 'notes' }],
  ])('points at the window of a %s join request', (_kind, payload) => {
    const { pulses } = requestPointers(input([record({ reason: 'join-request', surfaceId: undefined, askerPanelId: undefined, payload: payload as Interrupt['payload'] })], { askerHost: () => 'chat' }))
    expect(pulses.map(p => [p.from, p.to])).toStrictEqual([['n1', 'n2']])
  })

  it('draws nothing when the requested window is not open, or only in the tab area', () => {
    for (const surfaceId of ['gone', 'docked']) {
      const { pulses, pendingIds } = requestPointers(input([record({ surfaceId, payload: { panelId: surfaceId } })]))
      expect(pulses).toStrictEqual([])
      expect(pendingIds.has('r1')).toBe(true)
    }
  })

  it('draws nothing when the asking agent has no window on the canvas', () => {
    expect(requestPointers(input([record({ askerPanelId: undefined })])).pulses).toStrictEqual([])
    expect(requestPointers(input([record({ askerPanelId: 'docked' })])).pulses).toStrictEqual([])
  })

  it('draws nothing when both windows are tabs of one node', () => {
    const nodes = { n1: node('n1', ['chat', 'term']) }
    expect(requestPointers(input([record()], { nodes, liveLayout: id => id === 'n1' ? nodes.n1.dockLayout as DockLayoutNode : null })).pulses).toStrictEqual([])
  })

  it('skips answered, merged, other-workspace and unrelated requests', () => {
    const skipped = [
      record({ id: 'answered', state: 'answered' }), record({ id: 'merged', mergedInto: 'r0' }), record({ id: 'other', workspaceId: 'ws2' }),
      record({ id: 'question', reason: 'question' }), record({ id: 'resolved' }),
    ]
    const { pulses, pendingIds } = requestPointers(input(skipped, { resolvedIds: ['resolved'] }))
    expect(pulses).toStrictEqual([])
    expect(pendingIds.size).toBe(0)
  })

  it('gives each of two agents its own pointer in its own colour', () => {
    const b = record({ id: 'r2', actor: { id: 'agent:b', displayName: 'B', kind: 'agent', color: '#0a7' }, askerPanelId: 'chat2' })
    const nodes = { n1: node('n1', ['chat']), n2: node('n2', ['term'], 1), n3: node('n3', ['chat2'], 2) }
    const base = input([record(), b])
    const { pulses } = requestPointers({ ...base, nodes, panels: { ...base.panels, chat2: panel('chat2', { type: 'cateAgent' }) }, liveLayout: id => (nodes as Record<string, CanvasNodeState>)[id]?.dockLayout as DockLayoutNode })
    expect(pulses.map(p => [p.from, p.to, p.color])).toStrictEqual([['n1', 'n2', '#e07'], ['n3', 'n2', '#0a7']])
  })
})

describe(advanceRequestPointers, () => {
  const held = () => requestPointers(input([record()]))
  const gone = (pending: boolean) => ({ pulses: [], pendingIds: new Set(pending ? ['r1'] : []) })

  it('launches a new pointer once and keeps it lit while the request waits', () => {
    const first = advanceRequestPointers([], held(), 1000)
    expect(first).toStrictEqual([expect.objectContaining({ launchedAt: 1000, expiresAt: Infinity })])
    const later = advanceRequestPointers(first, held(), 60_000)
    expect(later[0]).toBe(first[0])
    expect(advanceRequestPointers(later, null, 10_000_000)).toStrictEqual(later)
  })

  it('fades an answered request like an activity pulse, then drops it', () => {
    const lit = advanceRequestPointers([], held(), 1000)
    const fading = advanceRequestPointers(lit, gone(false), 5000)
    expect(fading[0]).toMatchObject({ fadeFrom: 5000, expiresAt: 5000 + PULSE_FADE_MS })
    expect(advanceRequestPointers(fading, null, 5000 + PULSE_FADE_MS)).toStrictEqual([])
  })

  it('starts the fade after arrival when the answer comes mid-flight', () => {
    const lit = advanceRequestPointers([], held(), 1000)
    expect(advanceRequestPointers(lit, gone(false), 1100)[0].fadeFrom).toBe(1000 + PULSE_TRAVEL_MS)
  })

  it('closes quickly when a window leaves the canvas while the request still waits', () => {
    const lit = advanceRequestPointers([], held(), 1000)
    expect(advanceRequestPointers(lit, gone(true), 2000)[0]).toMatchObject({ closingAt: 2000, expiresAt: 2000 + PULSE_CLOSE_MS })
  })

  it('follows the requested window to another node without relaunching', () => {
    const lit = advanceRequestPointers([], held(), 1000)
    const moved = advanceRequestPointers(lit, { pulses: [{ ...held().pulses[0], to: 'n9' }], pendingIds: new Set(['r1']) }, 2000)
    expect(moved[0]).toMatchObject({ to: 'n9', launchedAt: 1000, expiresAt: Infinity })
  })

  it('relaunches a pointer whose window came back while it was closing', () => {
    const closing = advanceRequestPointers(advanceRequestPointers([], held(), 1000), gone(true), 2000)
    const back = advanceRequestPointers(closing, held(), 2100)[0]
    expect(back).toMatchObject({ launchedAt: 2100, expiresAt: Infinity })
    expect(back.closingAt).toBeUndefined()
  })
})
