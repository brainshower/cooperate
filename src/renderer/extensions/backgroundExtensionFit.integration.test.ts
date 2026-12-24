// Background extension fitting — a moved item leaves the camera alone
// Test Plan: hotkey-review §4.4.1
// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { useAppStore } from '../stores/appStore'
import { createDefaultWorkspace } from '../stores/appStore/helpers'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { openExtensionItemPanel } from './openExtensionItem'

const initial = useAppStore.getState()
const workspaceId = 'extension-fit'
let canvasId: string

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
  releaseCanvasStoreForPanel(canvasId)
  releaseWorkspaceDockStore(workspaceId)
  useAppStore.setState(initial, true)
})

// jsdom has no Electron webview. Supply its live overflow measurement over the guest IPC boundary.
function mountGuest(nodeId: string, panelId: string, width: () => number) {
  const frame = document.createElement('div')
  frame.dataset.nodeId = nodeId
  Object.defineProperty(frame, 'currentCSSZoom', { value: 1 })
  const guest = document.createElement('webview')
  guest.dataset.extensionPanelId = panelId
  Object.defineProperties(guest, {
    clientWidth: { get: width },
    clientHeight: { value: 400 },
    currentCSSZoom: { value: 1 },
  })
  Object.assign(guest, {
    send(_channel: string, requestId: unknown) {
      const size = { width: Math.max(0, 1400 - guest.clientWidth), height: 0 }
      guest.dispatchEvent(Object.assign(new Event('ipc-message'), {
        channel: 'cate:panelContentMeasured', args: [{ requestId, size }],
      }))
      return Promise.resolve()
    },
  })
  frame.append(guest)
  document.body.append(frame)
}

const request = {
  requestId: 'open', workspaceId, extensionId: 'planning', extensionPanelId: 'main',
  itemId: 'schedule', itemName: 'Schedule', recordId: null, focus: false, byAgent: true,
}

async function prepareCanvas(alreadyOpen: boolean) {
  vi.useFakeTimers()
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('requestAnimationFrame', undefined)
  const workspace = createDefaultWorkspace('Planning', '', workspaceId)
  useAppStore.setState({ workspaces: [workspace], selectedWorkspaceId: workspaceId })
  canvasId = useAppStore.getState().createCanvas(workspaceId)
  const canvas = getOrCreateCanvasStoreForPanel(canvasId)
  canvas.getState().setContainerSize({ width: 1000, height: 800 })
  canvas.getState().setZoomAndOffset(1, { x: 24, y: 16 })
  if (alreadyOpen) await openExtensionItemPanel(request)
  return canvas
}

// Requirement: REQ-021: When a background extension fit moves a window outside the view, the canvas shall preserve the user's zoom and position.
test.each([false, true])('T-I-27C.7.08 fitting a background extension preserves the camera (already open: %s)', async alreadyOpen => {
  const canvas = await prepareCanvas(alreadyOpen)
  const opening = openExtensionItemPanel({ ...request, fit: true })
  await vi.advanceTimersByTimeAsync(0)

  // While the guest loads, another window occupies the space needed for growth.
  const [node] = Object.values(canvas.getState().nodes)
  const beside = { x: node.origin.x + node.size.width + 20, y: node.origin.y }
  canvas.getState().addNode('neighbor', 'editor', beside, { width: 500, height: 900 }, true, false)
  const panelId = Object.values(useAppStore.getState().workspaces[0].panels).find(panel => panel.type === 'extension')!.id
  mountGuest(node.id, panelId, () => canvas.getState().nodes[node.id].size.width)
  await vi.runAllTimersAsync()

  await expect(opening).resolves.toMatchObject({ panelId, alreadyOpen, fit: { status: 'fitted', capped: false } })
  const fitted = canvas.getState().nodes[node.id]
  expect(fitted.origin).not.toStrictEqual(node.origin)
  expect(fitted.size.width).toBe(1400)
  expect(canvas.getState()).toMatchObject({ zoomLevel: 1, viewportOffset: { x: 24, y: 16 } })
})
