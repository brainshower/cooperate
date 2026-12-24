import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { UpdatedIndicator } from './UpdatedIndicator'
import { WindowNeedsInputIndicator, TerminalPanelRow } from '../sidebar/WorkspacePanelRow'
import { useAppStore } from '../stores/appStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { useBoardStore } from '../kanban/boardStore'
import { useMapStore } from '../map/mapStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { revealPanel } from '../lib/workspace/panelReveal'
import type { Interrupt } from '../../shared/types'

vi.mock(import('../lib/workspace/panelReveal'), () => ({ revealPanel: vi.fn(async () => true) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
const incoming = { id: 'batch', cursor: 'cursor', actor: 'agent:one', count: 1, items: [{ id: 'item', title: 'Changed', verb: 'edited' as const }] }
const initialApp = useAppStore.getState()
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  useBoardStore.setState({ workspaces: {} }); useMapStore.setState({ workspaces: {} })
  useWindowPanelStore.setState({ panels: [] })
  vi.clearAllMocks()
})
afterEach(() => {
  act(() => root.unmount()); host.remove()
  useAppStore.setState(initialApp)
})
for (const kind of ['board', 'map'] as const) {
  const resource = kind === 'board' ? { boardId: 'resource' } : { mapId: 'resource' }
  const panel = { id: 'panel', type: kind === 'board' ? 'kanban' : 'map', ...resource }
  const prepare = () => {
    useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', panels: { panel } }] as never })
    const boards = { workspaceId: 'ws', actors: [], humanActorId: 'human:one', boards: [{ board: { id: 'resource' }, handoff: { incoming } }] }
    const maps = { workspaceId: 'ws', actors: [], humanActorId: 'human:one', maps: { resource: { map: { id: 'resource' }, handoff: { incoming } } } }
    useBoardStore.setState({ workspaces: { ws: boards } } as never)
    useMapStore.setState({ workspaces: { ws: maps } } as never)
    window.electronAPI = { onBoardState: vi.fn(() => vi.fn()), boardState: vi.fn(async () => boards),
      onMapState: vi.fn(() => vi.fn()), mapState: vi.fn(async () => maps) } as never
  }
  test(`${kind}: header shows a quiet Updated control and opens the changed thread without acknowledging it`, async () => {
    prepare()
    await act(async () => root.render(<UpdatedIndicator workspaceId="ws" panelId="panel" resourceId="resource" kind={kind} incoming={incoming} />))
    const button = host.querySelector<HTMLButtonElement>('[data-panel-updated]')!
    expect(button.textContent).toBe('Updated')
    expect(button.style.color).toBe(kind === 'board' ? 'var(--panel-kanban)' : 'var(--panel-map)')
    expect(host.querySelector('[data-panel-needs-input]')).toBeNull()
    await act(async () => button.click())
    expect(revealPanel).toHaveBeenCalledExactlyOnceWith('ws', 'panel', { target: kind === 'board' ? { cardId: 'item' } : { nodeId: 'item' } })
    expect(host.querySelector('[data-panel-updated]')).not.toBeNull()
  })
  test(`${kind}: a local sidebar row finds reply attention through resource identity`, async () => {
    prepare()
    const reply = { id: 'reply', workspaceId: 'ws', actor: { id: 'agent:one' }, reason: 'comment-reply', source: 'system', state: 'pending', payload: { message: 'Answer', ...resource }, affordances: { cancel: true } } as Interrupt
    useInterruptStore.setState({ pending: [reply] })
    await act(async () => root.render(<TerminalPanelRow panel={panel as never} indent={false} agentState={undefined} hasPorts={false} onClick={() => {}} />))
    expect(host.querySelector('[data-agent-status="needs-input"]')).not.toBeNull()
    expect(host.querySelector('[data-panel-updated]')).toBeNull()
    act(() => useInterruptStore.setState({ pending: [{ ...reply, seenAt: 1 }] }))
    expect(host.querySelector('[data-agent-status="needs-input"]')).toBeNull()
    expect(host.querySelector('[data-panel-updated]')).not.toBeNull()
  })
  test(`${kind}: detached sidebar uses resource state, prioritizes Needs You, and follows acknowledgement broadcasts`, async () => {
    prepare()
    useAppStore.setState({ workspaces: [{ id: 'ws', panels: {} }] as never })
    useWindowPanelStore.setState({ panels: [{ ...panel, panelId: 'panel', workspaceId: 'ws', ownerWindowId: 2 }] as never })
    await act(async () => root.render(<WindowNeedsInputIndicator panelId="panel" workspaceId="ws" />))
    expect(host.querySelector('[data-panel-updated]')).not.toBeNull()
    const reply = { id: 'reply', workspaceId: 'ws', actor: { id: 'agent:one' }, reason: 'comment-reply', source: 'system', state: 'pending', payload: { message: 'Answer', ...resource }, affordances: { cancel: true } } as Interrupt
    act(() => useInterruptStore.setState({ pending: [reply] }))
    expect(host.querySelector('[data-panel-updated]')).toBeNull()
    act(() => useInterruptStore.setState({ pending: [{ ...reply, seenAt: 1 }] }))
    expect(host.querySelector('[data-panel-updated]')).not.toBeNull()
    act(() => {
      if (kind === 'board') useBoardStore.setState({ workspaces: { ws: { boards: [{ board: { id: 'resource' }, handoff: {} }] } } } as never)
      else useMapStore.setState({ workspaces: { ws: { maps: { resource: { map: { id: 'resource' }, handoff: {} } } } } } as never)
    })
    expect(host.querySelector('[data-panel-updated]')).toBeNull()
  })
}
