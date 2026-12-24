// Start card — canvas placement, saved layouts and command dispatch
// Test Plan: hotkey-review §4.6
import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, test, vi } from 'vitest'
import { getActivePanelId, setActivePanel } from '../lib/activePanel'
import { releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { installWorkspaceControl, resetWorkspaceControlForTests, useControlStore } from '../lib/workspace/workspaceControl'
import CanvasPanel from '../panels/CanvasPanel'
import { unregisterNodeDockStore } from '../panels/nodeDockRegistry'
import { useAppStore } from '../stores/appStore'
import { createDefaultWorkspace } from '../stores/appStore/helpers'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { useUIStore } from '../stores/uiStore'

const initial = useAppStore.getState()
const ui = useUIStore.getState()
const active = getActivePanelId()
const root = '/scratch/project'
let canvasId: string
const canvas = () => getOrCreateCanvasStoreForPanel(canvasId)
const subject = () => <CanvasPanel panelId={canvasId} workspaceId="ws" nodeId="node" />
const layouts = vi.fn<Window['electronAPI']['layoutList']>()

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('electronAPI', {
    ...window.electronAPI,
    layoutList: layouts.mockResolvedValue([]),
    agentOverviewGet: async () => [],
    onAgentOverviewChanged: () => () => {},
    onBoardState: () => () => {},
    onMapState: () => () => {},
    boardState: async () => null,
    mapState: async () => null,
  })
  useAppStore.setState({ workspaces: [createDefaultWorkspace('Start', root, 'ws')], selectedWorkspaceId: 'ws' })
  canvasId = useAppStore.getState().createCanvas('ws')
  canvas().getState().setZoomAndOffset(0.4, { x: 0, y: 0 })
  setActivePanel(canvasId)
})

afterEach(() => {
  localStorage.clear()
  resetWorkspaceControlForTests()
  for (const id of Object.keys(canvas().getState().nodes)) unregisterNodeDockStore(canvasId, id)
  setActivePanel(active)
  releaseCanvasStoreForPanel(canvasId)
  releaseWorkspaceDockStore('ws')
  useAppStore.setState(initial, true)
  useUIStore.setState(ui, true)
})

// Covers: T-U-27D.8.01
// Requirement: REQ-029: The canvas shall show the card only while the entire workspace is empty.
test('T-U-27D.8.04 disappears while another canvas has a window and returns when it closes', () => {
  const empty = useAppStore.getState().workspaces
  render(subject())
  expect(screen.getByRole('heading', { name: 'Start here' })).toBeVisible()
  act(() => {
    const other = useAppStore.getState().createCanvas('ws')
    useAppStore.getState().createEditor('ws', undefined, undefined, { target: 'canvas', canvasPanelId: other })
    releaseCanvasStoreForPanel(other)
  })
  expect(screen.queryByText('Start here')).not.toBeInTheDocument()
  act(() => useAppStore.setState({ workspaces: empty }))
  expect(screen.getByText('Start here')).toBeVisible()
})

// Requirement: REQ-029: The empty canvas shall group the start card above saved layouts.
test('T-U-27D.8.05 offers Start here before saved layouts in one group', async () => {
  layouts.mockResolvedValue(['Writing'])
  render(subject())
  await expect(screen.findByRole('button', { name: 'Writing' })).resolves.toBeVisible()
  const group = within(screen.getByTestId('empty-canvas-cards'))
  expect(group.getAllByRole('button')[0]).toHaveAccessibleName(/New agent chat/)
  expect(group.getByRole('button', { name: 'Writing' })).toBeVisible()
})

// Requirement: REQ-029: Each card shall remain available when only the other one is hidden.
test('T-U-27D.8.07 offers layouts alone with work elsewhere and Start here alone after dismissal', async () => {
  const user = userEvent.setup()
  layouts.mockResolvedValue(['Writing'])
  const empty = useAppStore.getState().workspaces
  const other = useAppStore.getState().createCanvas('ws')
  useAppStore.getState().createEditor('ws', undefined, undefined, { target: 'canvas', canvasPanelId: other })
  releaseCanvasStoreForPanel(other)
  render(subject())
  await expect(screen.findByRole('button', { name: 'Writing' })).resolves.toBeVisible()
  expect(screen.queryByText('Start here')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Continue without layout' }))
  act(() => useAppStore.setState({ workspaces: empty }))
  expect(screen.getByText('Start here')).toBeVisible()
  expect(screen.queryByText('Writing')).not.toBeInTheDocument()
})

// Requirement: REQ-030: An empty canvas shall omit the board and map text buttons.
test('T-U-27D.9.01 removes the empty canvas tool row', () => {
  render(subject())
  expect(screen.queryAllByRole('button', { name: /^(new|open) (map|board)/i })).toHaveLength(0)
})

// Requirement: REQ-029: Each action shall run the matching command and hide the card when a window opens.
// Requirement: REQ-021: A new window on a zoomed-out empty canvas shall open at actual size.
describe('T-I-27D.8.01 runs the command offered on the card', () => {
  it.each([['New agent chat', 'cateAgent'], ['New browser', 'browser'], ['New document', 'editor']])('opens %s at actual size', async (label, type) => {
    const user = userEvent.setup()
    render(subject())
    // Canvas measures zero in jsdom on mount. Supply its viewport before placing a window.
    act(() => canvas().getState().setContainerSize({ width: 1440, height: 900 }))
    await user.click(screen.getByRole('button', { name: new RegExp(label) }))
    await waitFor(() => expect(canvas().getState().zoomLevel).toBeCloseTo(1))
    expect(Object.values(useAppStore.getState().workspaces[0].panels).map(panel => panel.type)).toStrictEqual(['canvas', type])
    expect(screen.queryByText('Start here')).not.toBeInTheDocument()
  })

  it.each([['Find command', 'showCommandPalette'], ['All keyboard shortcuts', 'showShortcutHelp']] as const)('opens %s', async (label, field) => {
    const user = userEvent.setup()
    render(subject())
    await user.click(screen.getByRole('button', { name: new RegExp(label) }))
    expect(useUIStore.getState()[field]).toBe(true)
  })
})

// Requirement: REQ-029: While watching, a refused action shall nudge the control strip without creating a window.
test('T-I-27D.8.02 nudges the watching screen when creating a document is refused', async () => {
  const user = userEvent.setup()
  useControlStore.getState().set(root, { inControl: false, holderName: 'Owner', lost: false })
  onTestFinished(installWorkspaceControl(() => 'ws'))
  render(<div className="main-window-shell-root">{subject()}</div>)
  await user.click(screen.getByRole('button', { name: /New document/ }))
  expect(useControlStore.getState().nudge?.rootPath).toBe(root)
  expect(screen.getByText('Start here')).toBeVisible()
  expect(Object.keys(canvas().getState().nodes)).toHaveLength(0)
  await user.click(screen.getByRole('button', { name: /Find command/ }))
  expect(useUIStore.getState().showCommandPalette).toBe(true)
})
