import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceConfigStore } from '../stores/workspaceConfigStore'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'
import CanvasBackgroundImage from './CanvasBackgroundImage'
import CanvasGrid from './CanvasGrid'
import { createCanvasStore } from '../stores/canvasStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { WorkspaceAppearance } from '../settings/WorkspaceSettings'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initialSettingsState = useWorkspaceConfigStore.getState()

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useWorkspaceConfigStore.setState({ workspaces: { ws: { editable: true, config: resolveWorkspaceConfig({ version: 1, appearance: { backgroundImage: 'builtin:hillside', backgroundImageOpacity: 1 } }) } } })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useWorkspaceConfigStore.setState(initialSettingsState, true)
})

describe(CanvasBackgroundImage, () => {
  it('uses the theme scrim token so themes can opt out', () => {
    act(() => root.render(<CanvasBackgroundImage workspaceId="ws" />))

    const scrim = host.firstElementChild?.lastElementChild as HTMLDivElement
    expect(scrim.style.backgroundColor).toBe('var(--canvas-backdrop-scrim)')
  })

  it('phase17 T-I-080 a missing image shows the grid and the not-found note, keeping its path', async () => {
    const saved = '/Users/me/Pictures/gone.png'
    const change = vi.fn(async () => {})
    useWorkspaceConfigStore.setState({
      load: async () => {},
      change,
      workspaces: {
        ws: {
          editable: true,
          config: resolveWorkspaceConfig({ version: 1, appearance: { backgroundImage: saved } }),
        },
      },
    })
    const read = vi.fn(async () => null)
    Object.assign(window, { electronAPI: { ...window.electronAPI, readCanvasBackgroundImage: read } })
    await act(async () => root.render(
      <>
        <div data-canvas>
          <CanvasStoreProvider store={createCanvasStore()}>
            <CanvasBackgroundImage workspaceId="ws" />
            <CanvasGrid workspaceId="ws" containerWidth={400} containerHeight={300} />
          </CanvasStoreProvider>
        </div>
        <div data-settings><WorkspaceAppearance workspaceId="ws" /></div>
      </>,
    ))
    expect(read).toHaveBeenCalledWith(saved, 'ws')
    const canvas = host.querySelector('[data-canvas]')!
    // No wallpaper layer, so the workspace's default grid lines show.
    expect(canvas.querySelector('[aria-hidden]')).toBeNull()
    const grid = canvas.querySelector<HTMLDivElement>('div[style*="background-image"]')!
    expect(grid.style.backgroundImage).toContain('linear-gradient')
    expect(host.querySelector('[data-settings]')!.textContent)
      .toContain(`Can't find ${saved}, so the default grid is shown.`)
    expect(useWorkspaceConfigStore.getState().workspaces.ws.config.appearance.backgroundImage).toBe(saved)
    expect(change).not.toHaveBeenCalled()
  })
})
