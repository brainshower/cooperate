// New window framing — actual size, the prior zoom and tabs-only workspaces
// Test Plan: hotkey-review §4.4.1
// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { centerFrontTab, getWorkspaceCanvasOps } from '../../lib/workspace/canvasAccess'
import { releaseWorkspaceDockStore } from '../../lib/workspace/dockRegistry'
import { useAppStore } from '../appStore'
import { createDefaultWorkspace } from '../appStore/helpers'
import { focusFraming } from './focusFraming'

const view = { width: 1200, height: 800 }
const initial = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(initial, true)
  releaseWorkspaceDockStore('tabs')
})

// Requirement: REQ-021: When a new window is placed, the view shall centre it at the smaller of actual size and padded fit without reducing the prior zoom.
test.each([
  { previousZoom: 0.4, width: 600, expected: 1 },
  { previousZoom: 1.5, width: 600, expected: 1.5 },
  { previousZoom: 0.4, width: 1800, expected: 0.6 },
  { previousZoom: 0.7, width: 2160, expected: 0.7 },
])('T-U-27C.7.01 centres a $width-wide window from $previousZoom at $expected', ({ previousZoom, width, expected }) => {
  const rect = { origin: { x: -50, y: 100 }, size: { width, height: 400 } }
  const { zoom, offset } = focusFraming(rect, view, undefined, { previousZoom })
  expect(zoom).toBeCloseTo(expected)
  expect(offset.x + (width / 2 - 50) * zoom).toBeCloseTo(600)
  expect(offset.y + 300 * zoom).toBeCloseTo(400)
})

// Requirement: REQ-021: When the actual-size target changes, the view shall use that target for a window that fits.
test('T-U-27C.7.02 changing the actual-size target changes the opening zoom', () => {
  const rect = { origin: { x: 0, y: 0 }, size: { width: 600, height: 400 } }
  const target = focusFraming(rect, view, undefined, { previousZoom: 0.4, actualSizeZoom: 1.25 })
  expect(target.zoom).toBe(1.25)
})

// Requirement: REQ-021: When the workspace has only tabs, a new window shall open as a tab without creating a canvas.
test('T-U-27C.7.03 opens a tab with no camera in a tabs-only workspace', () => {
  const ws = createDefaultWorkspace('Tabs', '', 'tabs')
  useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: ws.id })
  const first = useAppStore.getState().createEditor(ws.id)
  expect(centerFrontTab(ws.id)).toBe(first)

  const next = useAppStore.getState().createTerminal(ws.id)
  expect(next).not.toBe(first)
  expect(centerFrontTab(ws.id)).toBe(next)
  expect(getWorkspaceCanvasOps(ws.id)).toBeNull()
})
