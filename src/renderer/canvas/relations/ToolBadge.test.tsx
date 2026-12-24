// @vitest-environment jsdom
// Test Plan: external-tools §4.6.3
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import type { ToolCallEvent } from '../../../shared/externalTools/types'
import { useCanvasStoreApi } from '../../stores/CanvasStoreContext'
import { ToolBadgeLayer } from './ToolBadge'

vi.mock(import('../../stores/CanvasStoreContext'), () => ({ useCanvasStoreApi: vi.fn() }))

test('T-U-21b.2.06 renders send and delete marks and replaces the repeat count with a failure', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.setSystemTime(1200)
  const host = document.createElement('div')
  const root = createRoot(host)
  const source = { origin: { x: 20, y: 20 }, size: { width: 180, height: 180 } }
  const canvas = {
    getState: () => ({ zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, containerSize: { width: 1200, height: 700 },
      nodes: { agent: source } }),
    subscribe: () => () => {},
  }
  vi.mocked(useCanvasStoreApi).mockReturnValue(canvas as unknown as ReturnType<typeof useCanvasStoreApi>)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(185)
  const first: ToolCallEvent = {
    id: 'one', at: 10, phase: 'start', actorId: 'actor', callerKind: 'agent', color: '#667788',
    panelId: 'agent', workspaceId: 'work', toolId: 'tool', service: 'Service',
    action: 'send_notice', verbKind: 'send', via: 'tool',
  }
  const events = [first, { ...first, id: 'two', at: 20 }, { ...first, id: 'three', at: 30 }]
  const render = (calls: ToolCallEvent[]) => act(() => root.render(
    <ToolBadgeLayer closing={false} relations={[{ source: 'agent', end: 'tool', events: calls }]} />,
  ))
  try {
    render(events)
    const count = () => host.querySelector('[data-tool-badge-count]')?.textContent
    const label = () => host.querySelector<HTMLElement>('[data-tool-label]')!
    expect(label().hidden).toBe(false)
    expect(label().querySelector('[data-tool-verb-mark]')?.textContent).toBe('↗')
    expect(count()).toBe('×3')

    render(events.map(event => ({ ...event, action: 'trash_file', verbKind: 'delete' })))
    expect(label().querySelector('[data-tool-verb-mark]')?.textContent).toBe('✕')

    render([...events, { ...events[2], phase: 'failed', outcome: 'failed', at: 1190 }])
    expect(host.querySelector('[data-tool-badge]')?.getAttribute('data-tool-state')).toBe('failed')
    expect(count()).toBe('!')
    expect(host.querySelector<SVGElement>('[data-tool-part="reply-head"]')?.style.opacity).toBe('0')
    expect(Number(host.querySelector<SVGElement>('[data-tool-part="failure"]')?.style.opacity)).toBeGreaterThan(0)
  } finally {
    act(() => root.unmount())
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
