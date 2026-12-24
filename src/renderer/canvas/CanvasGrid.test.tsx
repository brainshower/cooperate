// @vitest-environment jsdom
// REQ-030 (Research §7.5): CanvasGrid handles zoom imperatively.
// Test Plan: ui-performance §4.7.2
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createCanvasStore } from '../stores/canvasStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { useWorkspaceConfigStore } from '../stores/workspaceConfigStore'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'
import CanvasGrid, { gridStep } from './CanvasGrid'

// Records every use of the global settings store, so a canvas that reads its grid
// from there instead of its workspace is caught.
const settingsReads = vi.hoisted(() => ({ count: 0 }))
vi.mock('../stores/settingsStore', async (original) => {
  const real = await original<typeof import('../stores/settingsStore')>()
  const hook = ((...args: Parameters<typeof real.useSettingsStore>) => {
    settingsReads.count++
    return real.useSettingsStore(...args)
  }) as typeof real.useSettingsStore
  return {
    ...real,
    useSettingsStore: Object.assign(hook, real.useSettingsStore, {
      getState: () => {
        settingsReads.count++
        return real.useSettingsStore.getState()
      },
    }),
  }
})
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root, commits = 0
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); commits = 0 })
afterEach(() => { act(() => root.unmount()); host.remove() })
const render = (store: ReturnType<typeof createCanvasStore>) => act(() => root.render(
  <React.Profiler id="grid" onRender={() => { commits++ }}>
    <CanvasStoreProvider store={store}><CanvasGrid workspaceId="ws" containerWidth={800} containerHeight={600} /></CanvasStoreProvider>
  </React.Profiler>,
))
const grid = () => host.querySelector('div[style*="background-image"]') as HTMLDivElement

test('T-U-088 zoom and pan never re-render the grid, and the store subscription is created once per mount', () => {
  const store = createCanvasStore()
  act(() => { useWorkspaceConfigStore.setState({ workspaces: { ws: { editable: true, config: resolveWorkspaceConfig({ version: 1, appearance: { gridStyle: 'dots' } }) } } }) })
  const subscribe = vi.spyOn(store, 'subscribe')
  render(store)
  const after = commits
  expect(subscribe).toHaveBeenCalledTimes(1)
  act(() => { for (let i = 0; i < 30; i++) store.getState().setZoom(1 + i / 50) })
  act(() => { store.getState().setViewportOffset({ x: -33, y: -21 }) })
  expect(commits).toBe(after)
  expect(subscribe).toHaveBeenCalledTimes(1)
  expect(grid().style.backgroundPosition).toBe('-33px -21px')
  expect(grid().style.backgroundSize).toBe(`${gridStep(1 + 29 / 50)}px ${gridStep(1 + 29 / 50)}px`)
})

test('T-U-089 backgroundSize at zoom 0.1 / 0.5 / 1 / 3 for dots and lines equals the LOD doubling rule', () => {
  // The pre-change values (BASE 20, doubled until the screen step reaches 16px).
  expect(gridStep(0.1)).toBe(16); expect(gridStep(0.5)).toBe(20); expect(gridStep(1)).toBe(20); expect(gridStep(3)).toBe(60)
  const expected: Record<string, string> = { '0.1': '16px 16px', '0.3': '24px 24px', '0.5': '20px 20px', '1': '20px 20px', '3': '60px 60px' }
  for (const style of ['dots', 'lines'] as const) {
    const store = createCanvasStore()
    act(() => { useWorkspaceConfigStore.setState({ workspaces: { ws: { editable: true, config: resolveWorkspaceConfig({ version: 1, appearance: { gridStyle: style } }) } } }) })
    render(store)
    for (const zoom of [0.1, 0.3, 0.5, 1, 3]) {
      act(() => { store.getState().setZoom(zoom) })
      expect(grid().style.backgroundSize, `${style} @${zoom}`).toBe(expected[String(zoom)])
      expect(gridStep(zoom)).toBe(Number(expected[String(zoom)].split('px')[0]))
    }
    expect(grid().style.backgroundImage).toContain(style === 'lines' ? 'linear-gradient' : 'radial-gradient')
  }
})

test('phase17 T-I-079 two canvases of different workspaces each draw their own workspace grid', () => {
  settingsReads.count = 0
  const workspace = (gridStyle: 'dots' | 'lines' | 'none') =>
    ({ editable: true, config: resolveWorkspaceConfig({ version: 1, appearance: { gridStyle } }) })
  act(() => {
    useWorkspaceConfigStore.setState({ workspaces: { a: workspace('dots'), b: workspace('lines') } })
  })
  const canvas = (workspaceId: string) => (
    <div data-workspace={workspaceId}>
      <CanvasStoreProvider store={createCanvasStore()}>
        <CanvasGrid workspaceId={workspaceId} containerWidth={400} containerHeight={300} />
      </CanvasStoreProvider>
    </div>
  )
  act(() => root.render(<>{canvas('a')}{canvas('b')}</>))
  const gridOf = (id: string) =>
    host.querySelector<HTMLDivElement>(`[data-workspace="${id}"] div[style*="background-image"]`)!
  expect(gridOf('a').style.backgroundImage).toContain('radial-gradient')
  expect(gridOf('b').style.backgroundImage).toContain('linear-gradient')

  // A change to one workspace redraws only that workspace's canvas.
  act(() => {
    useWorkspaceConfigStore.setState({ workspaces: { a: workspace('none'), b: workspace('lines') } })
  })
  expect(gridOf('a')).toBeNull()
  expect(gridOf('b').style.backgroundImage).toContain('linear-gradient')
  expect(settingsReads.count).toBe(0)
})
