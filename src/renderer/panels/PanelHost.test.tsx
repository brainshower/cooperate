import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const registryMocks = vi.hoisted(() => ({
  getPanelDef: vi.fn(),
  renderPanelComponent: vi.fn(),
}))

vi.mock('./registry', () => registryMocks)
vi.mock('./PanelSuspense', () => ({
  PanelSuspense: ({ children }: { children: React.ReactNode }) => children,
}))

import { PanelHost } from './PanelHost'
import type { PanelRenderContext } from './registry'
import type { PanelState } from '../../shared/types'

let host: HTMLDivElement
let root: Root

function panel(id: string, type: PanelState['type']): PanelState {
  return { id, type, title: id } as PanelState
}

beforeEach(() => {
  vi.clearAllMocks()
  registryMocks.getPanelDef.mockReturnValue({ canLiveOnCanvas: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('PanelHost', () => {
  it('renders nothing for a missing panel record', () => {
    act(() => {
      root.render(<PanelHost panelId="missing" panels={{}} workspaceId="ws-1" />)
    })

    expect(host.innerHTML).toBe('')
    expect(registryMocks.renderPanelComponent).not.toHaveBeenCalled()
  })

  it('blocks a nested panel type that cannot live on a canvas', () => {
    registryMocks.getPanelDef.mockReturnValue({ canLiveOnCanvas: false })
    const panels = { nested: panel('nested', 'canvas') }

    act(() => {
      root.render(
        <PanelHost
          panelId="nested"
          panels={panels}
          workspaceId="ws-1"
          allowCanvas={false}
        />,
      )
    })

    expect(host.innerHTML).toBe('')
    expect(registryMocks.renderPanelComponent).not.toHaveBeenCalled()
  })

  it('routes workspace, node, and zoom context through a nested canvas render', () => {
    const panels = {
      canvas: panel('canvas', 'canvas'),
      child: panel('child', 'editor'),
    }
    registryMocks.renderPanelComponent.mockImplementation((record: PanelState, context: PanelRenderContext) => {
      if (record.id === 'canvas') {
        return <div>{context.renderPanelContent?.('child', 'child-node', 2)}</div>
      }
      return <span>Child editor</span>
    })

    act(() => {
      root.render(
        <PanelHost
          panelId="canvas"
          panels={panels}
          workspaceId="ws-1"
          nodeId="canvas-node"
          zoomLevel={0.75}
        />,
      )
    })

    expect(host.textContent).toBe('Child editor')
    expect(registryMocks.renderPanelComponent).toHaveBeenCalledTimes(2)
    expect(registryMocks.renderPanelComponent.mock.calls[0][1]).toMatchObject({
      workspaceId: 'ws-1',
      nodeId: 'canvas-node',
      zoomLevel: 0.75,
    })
    expect(registryMocks.renderPanelComponent.mock.calls[1][1]).toMatchObject({
      workspaceId: 'ws-1',
      nodeId: 'child-node',
      zoomLevel: 2,
    })
  })

  it('T-U-065 converted Pi Agent and Terminal panels render no legacy Needs You strip; its header has no TeamUsageBadge', async () => {
    const { useInterruptStore } = await import('../interrupts/interruptStore')
    registryMocks.renderPanelComponent.mockImplementation((record: PanelState) => <span data-content={record.id} />)
    const pending = (panelId: string) => ({ id: `q-${panelId}`, state: 'pending', workspaceId: 'ws-1', askerPanelId: panelId, actor: { id: 'a' } })
    act(() => useInterruptStore.setState({ pending: [pending('pi'), pending('term')] as never, resolvedIds: [] }))
    const panels = { pi: panel('pi', 'cateAgent'), term: panel('term', 'terminal') }
    act(() => root.render(<><PanelHost panelId="pi" panels={panels} workspaceId="ws-1" /><PanelHost panelId="term" panels={panels} workspaceId="ws-1" /></>))
    const pi = host.querySelector('[data-panel-host="pi"]')!
    const term = host.querySelector('[data-panel-host="term"]')!
    expect(pi.querySelector('[data-panel-needs-input]')).toBeNull()
    expect(term.querySelectorAll('[data-panel-needs-input]')).toHaveLength(0)
    // REQ-027 AC1: the header no longer mounts TeamUsageBadge, even for a lead
    // with a team (the case where the badge used to render).
    const { useTeamStore } = await import('../stores/teamStore')
    const { CateAgentPanelChrome } = await import('../../agent/renderer/AgentPanelChrome')
    Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: {} })
    const worker = { actor: { id: 'worker', kind: 'agent', displayName: 'Worker', color: '#fff', createdAt: 'now', host: 'pi' }, usage: { input: 1, output: 1, total: 2 }, children: [] }
    act(() => useTeamStore.getState().setState('ws-1', { usage: worker.usage, unmetered: 0, roots: [{ ...worker, actor: { ...worker.actor, id: 'lead' }, workers: 1, children: [worker] }] } as never))
    act(() => root.render(<CateAgentPanelChrome workspaceId="ws-1" actorId="lead" />))
    expect(host.querySelector('[data-agent-header]')).not.toBeNull()
    expect(host.querySelector('[data-panel-header]')).toBeNull()
    expect(host.querySelector('[data-team-usage]')).toBeNull()
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: [] }))
  })
})

it.each(['kanban', 'map', 'extension', 'artifact'] as const)('T-I-030: %s does not mount a separate Needs You row for a waiting question', async type => {
  const { useInterruptStore } = await import('../interrupts/interruptStore')
  const id = 'waiting-panel'
  useInterruptStore.setState({ pending: [{ id: 'q', state: 'pending', workspaceId: 'ws-1', askerPanelId: id, actor: { id: 'a' } }] as never })
  try {
    registryMocks.renderPanelComponent.mockReturnValue(<div data-panel-body />)
    act(() => root.render(<PanelHost panelId={id} panels={{ [id]: panel(id, type) }} workspaceId="ws-1" />))
    expect(host.querySelector('[data-panel-body]')).not.toBeNull()
    expect(host.querySelector('[data-panel-host] [data-panel-needs-input]')).toBeNull()
  } finally { useInterruptStore.setState({ pending: [] }) }
})
