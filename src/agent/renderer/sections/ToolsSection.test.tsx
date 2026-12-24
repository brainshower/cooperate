// @vitest-environment jsdom
// Test Plan: external-tools §4.7.1
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import type { ToolCallEvent } from '../../../shared/externalTools/types'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { ToolsSection, useToolOverviewRows } from './ToolsSection'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('T-I-21b.3.01 shows one row per tool with live, waiting and failure state and hides when empty', () => {
  const rootElement = document.createElement('div')
  const root = createRoot(rootElement)
  function Fixture() { return <ToolsSection rows={useToolOverviewRows('agent', 'tools-section-test')} /> }
  act(() => root.render(<Fixture />))
  try {
    expect(rootElement.querySelector('[data-section="tools"]')).toBeNull()
    const event: ToolCallEvent = {
      id: 'first', at: 1, actorId: 'agent', callerKind: 'agent', panelId: 'panel',
      color: '#cccccc', workspaceId: 'tools-section-test', toolId: 'demo', service: 'Demo',
      action: 'read_item', verbKind: 'read', via: 'tool', phase: 'failed',
    }
    act(() => useAgentOverviewStore.getState().putTools(event.workspaceId, [
      event,
      { ...event, id: 'second', at: 2, action: 'send_item', phase: 'waiting-question', interruptId: 'question' },
      { ...event, id: 'third', at: 3, toolId: 'other', service: 'Other', phase: 'end' },
      { ...event, id: 'terminal', callerKind: 'terminal', toolId: 'terminal', phase: 'end' },
    ]))
    expect(rootElement.querySelectorAll('[data-overview-tool]')).toHaveLength(2)
    const live = rootElement.querySelector('[data-overview-tool="demo"]')
    expect(live?.hasAttribute('data-live')).toBe(true)
    expect(live?.querySelector('[data-needs-you-pill]')?.getAttribute('aria-label')).toBe('Needs You')
    expect(live?.textContent).toMatch(/Demo.*send item.*1 failed.*now/)
    expect(rootElement.querySelector('[data-overview-tool="other"]')?.textContent).toContain('1 call')
  } finally {
    act(() => root.unmount())
    useAgentOverviewStore.setState({ toolsByWorkspace: {} })
  }
})
