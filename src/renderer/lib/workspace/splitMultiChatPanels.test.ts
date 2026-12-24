// @vitest-environment jsdom
// Test Plan: window-top-declutter §4.4.2
import { describe, expect, it } from 'vitest'
import type { CanvasNodeState, Chat, DockTabStack, PanelState } from '../../../shared/types'
import { splitSavedPanelTabs } from './splitSavedPanelTabs'
import { createDockStore } from '../../stores/dockStore'

const old = { id: 'agent', type: 'cateAgent', title: 'Agent', isDirty: false, owner: null, creatorActorId: 'human:test' } satisfies PanelState
const chat = (id: string, hostPanelId = old.id): Chat => ({
  id, hostPanelId, title: id, createdAt: 1, updatedAt: 1, goal: `Goal of ${id}`,
  worktreeId: `worktree-${id}`, sessionFile: `/repo/${id}.jsonl`,
})
const stack: DockTabStack = { type: 'tabs', id: 'saved-stack', panelIds: [old.id], activeIndex: 0 }

function dockSnapshot() {
  const dock = createDockStore().getState()
  dock.dockPanel(old.id, 'right')
  const snapshot = dock.getSnapshot()
  return { ...snapshot, zones: { ...snapshot.zones, right: { ...snapshot.zones.right, layout: stack } } }
}

describe('restoring saved chat windows', () => {
  it('T-U-010 keeps chat order, metadata and selection within the original stack', () => {
    const chats = [chat('first'), chat('second'), chat('third')]
    const nodes = { canvas: { node: { id: 'node', dockLayout: stack } as CanvasNodeState } }
    const result = splitSavedPanelTabs({ [old.id]: old }, undefined, nodes, chats)
    const migrated = result.canvases.canvas.node.dockLayout as DockTabStack
    expect(migrated.id).toBe(stack.id)
    expect(migrated.panelIds).toStrictEqual(result.chats.map(record => record.hostPanelId))
    expect(migrated.panelIds).toHaveLength(3)
    expect(migrated.panelIds[0]).toBe(old.id)
    expect(migrated.activeIndex).toBe(2)
    expect(migrated.panelIds.map(id => result.panels[id].initialChatId)).toStrictEqual(['first', 'second', 'third'])
    expect(result.chats.map(({ hostPanelId, splitFromPanelId, ...record }) => record))
      .toStrictEqual(chats.map(({ hostPanelId, ...record }) => record))
    expect(chats.map(record => record.hostPanelId)).toStrictEqual([old.id, old.id, old.id])
  })

  it('T-U-011 leaves orphan chats alone and safely repeats a complete or interrupted split', () => {
    const panels = { [old.id]: old }
    const dock = dockSnapshot()
    const chats = [chat('one'), chat('orphan', 'missing')]
    const same = splitSavedPanelTabs(panels, dock, {}, chats)
    expect(same.panels).toBe(panels)
    expect(same.dockState).toBe(dock)
    expect(same.chats).toBe(chats)

    const split = splitSavedPanelTabs(panels, dock, {}, [...chats, chat('two')])
    expect(split.chats[1]).toBe(chats[1])
    const complete = splitSavedPanelTabs(split.panels, split.dockState, {}, split.chats)
    expect(complete.panels).toBe(split.panels)
    expect(complete.chats).toBe(split.chats)
    expect(complete.dockState).toBe(split.dockState)

    const interrupted = splitSavedPanelTabs(panels, dock, {}, split.chats)
    expect(interrupted.dockState).toStrictEqual(split.dockState)
    expect(interrupted.panels).toStrictEqual(split.panels)
    expect(interrupted.chats).toBe(split.chats)
  })
})
