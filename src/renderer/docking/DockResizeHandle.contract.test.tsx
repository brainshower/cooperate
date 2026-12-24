// =============================================================================
// DockResizeHandle — the test contract attribute.
//
// E2E tests find a dock divider by `data-dock-resize-handle`, whose value is the
// drag direction, rather than by its styling classes (E2E Review E2E-141).
// =============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import DockResizeHandle from './DockResizeHandle'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  act(() => { root = createRoot(container) })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('DockResizeHandle contract attribute', () => {
  it.each(['horizontal', 'vertical'] as const)('a %s divider carries data-dock-resize-handle with its direction', (direction) => {
    act(() => root.render(<DockResizeHandle direction={direction} onResize={() => {}} />))
    const handles = container.querySelectorAll('[data-dock-resize-handle]')
    expect(handles).toHaveLength(1)
    expect(handles[0].getAttribute('data-dock-resize-handle')).toBe(direction)
  })
})
