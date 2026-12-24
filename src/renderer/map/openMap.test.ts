// Artifacts REQ-008.3 (T-U-021): an agent-opened map or board lands beside the
// agent's chat — in a split when the chat is a tab.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ panels: {} as Record<string, { id: string; type: string; mapId?: string; boardId?: string }>, createMap: vi.fn(() => 'map-panel'), createKanban: vi.fn(() => 'board-panel'), initializePanelCreatorActorId: vi.fn() }))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', panels: h.panels }], createMap: h.createMap, createKanban: h.createKanban, initializePanelCreatorActorId: h.initializePanelCreatorActorId }) } }))
vi.mock(import('../lib/workspace/resourceOpen'), () => ({ pulseResourcePanel: vi.fn() }))
vi.mock('../lib/workspace/besideOrigin', () => ({
  resolveOriginPanel: vi.fn(async (_ws: string, panelId?: string) => panelId),
  placementBesideOrigin: vi.fn((_ws: string, origin: string | undefined, type: string) => origin ? { target: 'dock', stackId: `beside-${origin}`, split: 'right', focus: false, type } : { target: 'canvas', focus: false }),
}))

import { openBoardPanel, openMapPanel } from './openMap'
import { pulseResourcePanel } from '../lib/workspace/resourceOpen'

beforeEach(() => { h.panels = {}; h.createMap.mockClear(); h.createKanban.mockClear(); h.initializePanelCreatorActorId.mockClear() })

describe('agent-opened maps and boards', () => {
  it('T-U-021 a map opened from a chat tab goes into a split beside it', async () => {
    await openMapPanel({ workspaceId: 'ws', mapId: 'map_1', actorId: 'actor', panelId: 'chat-tab' })
    expect(h.createMap).toHaveBeenCalledWith('ws', 'map_1', undefined, expect.objectContaining({ target: 'dock', stackId: 'beside-chat-tab', split: 'right', focus: false }))
  })

  it('T-U-021 a board opened from a chat gets the same placement', async () => {
    await openBoardPanel({ workspaceId: 'ws', boardId: 'brd_1', actorId: 'actor', panelId: 'chat-tab' })
    expect(h.createKanban).toHaveBeenCalledWith('ws', 'brd_1', undefined, expect.objectContaining({ stackId: 'beside-chat-tab', type: 'kanban' }))
  })

  it('an already open map is pulsed, not duplicated', async () => {
    h.panels = { existing: { id: 'existing', type: 'map', mapId: 'map_1' } }
    await expect(openMapPanel({ workspaceId: 'ws', mapId: 'map_1', actorId: 'actor' })).resolves.toBe('existing')
    expect(pulseResourcePanel).toHaveBeenCalledWith('existing')
    expect(h.createMap).not.toHaveBeenCalled()
  })

  it('without a caller panel the map opens in the background placement', async () => {
    await openMapPanel({ workspaceId: 'ws', mapId: 'map_2', actorId: 'actor' })
    expect(h.createMap).toHaveBeenCalledWith('ws', 'map_2', undefined, { target: 'canvas', focus: false })
  })

  it('a new board or map panel records the agent that opened it; an open one keeps its own creator', async () => {
    await openBoardPanel({ workspaceId: 'ws', boardId: 'brd_1', actorId: 'agent:lead' })
    await openMapPanel({ workspaceId: 'ws', mapId: 'map_1', actorId: 'agent:lead' })
    expect(h.initializePanelCreatorActorId.mock.calls).toEqual([['ws', 'board-panel', 'agent:lead'], ['ws', 'map-panel', 'agent:lead']])
    h.initializePanelCreatorActorId.mockClear()
    h.panels = { existing: { id: 'existing', type: 'kanban', boardId: 'brd_1' } }
    await openBoardPanel({ workspaceId: 'ws', boardId: 'brd_1', actorId: 'agent:other' })
    expect(h.initializePanelCreatorActorId).not.toHaveBeenCalled()
  })
})
