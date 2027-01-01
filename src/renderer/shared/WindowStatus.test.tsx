// @vitest-environment jsdom
// WindowStatus — the bar, the count and the size on screen of what a window shows while it loads
// Test Plan: window-loading-status §1
// What fits at each size is CSS, which jsdom doesn't lay out: e2e/window-loading-status.spec.ts proves it.
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createCanvasStore } from '../stores/canvasStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { LoadingStatus } from './WindowStatus'

const loading = (count?: { done: number; total: number; share: number }) =>
  <LoadingStatus data-testid="status" title="Loading Board from Studio…" name="Board" count={count} reloading={false} onReload={vi.fn<() => void>()} />

describe('the progress', () => {
  // Requirement (draft): REQ-002: When the number of files is known, the status shall show a bar with its share and the count; when it isn't, the bar shall have no value.
  it('T-U-001 shows a share and a count when the files are known, and neither when they are not', () => {
    const { rerender } = render(loading({ done: 22, total: 29, share: 0.75 }))
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75')
    expect(screen.getByText('22 of 29').textContent).toBe('22 of 29')

    rerender(loading())
    expect(screen.queryByRole('progressbar')?.hasAttribute('aria-valuenow')).toBe(false)
    expect(screen.queryByText(/ of /)).toBeNull()
  })
})

// Requirement (draft): REQ-005: While the canvas is zoomed out, the status shall keep its size on screen; at 100% and above, and outside a canvas, it shall be drawn as any other content.
describe('T-U-002 the size on screen', () => {
  const box = () => screen.getByTestId('window-status-box').style

  it.each([[0.5, '50%', 'scale(2)'], [0.1, '10%', 'scale(10)']])('is laid out smaller and drawn back at a zoom of %d', (zoomLevel, size, transform) => {
    const store = createCanvasStore()
    store.setState({ zoomLevel })
    render(<CanvasStoreProvider store={store}>{loading()}</CanvasStoreProvider>)
    expect([box().width, box().height, box().transform]).toStrictEqual([size, size, transform])
  })

  it.each([1, 2])('is not resized at a zoom of %d', zoomLevel => {
    const store = createCanvasStore()
    store.setState({ zoomLevel })
    render(<CanvasStoreProvider store={store}>{loading()}</CanvasStoreProvider>)
    expect([box().width, box().transform]).toStrictEqual(['100%', 'scale(1)'])
  })

  it('is not resized outside a canvas', () => {
    render(loading())
    expect([box().width, box().transform]).toStrictEqual(['100%', 'scale(1)'])
  })
})
