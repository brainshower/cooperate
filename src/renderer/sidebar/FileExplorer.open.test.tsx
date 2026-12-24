// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { FileExplorer } from './FileExplorer'
import { useAppStore } from '../stores/appStore'
import { useNavStore } from '../nav/navStore'
import { normalizeNavSidebar } from '../../shared/navSidebar'

const mocks = vi.hoisted(() => ({ open: vi.fn(), watch: vi.fn(() => vi.fn()) }))
vi.mock('./openExplorerFiles', () => ({ openExplorerFiles: mocks.open }))
vi.mock('../lib/fs/fsWatchManager', () => ({ watchFsRoot: mocks.watch }))
vi.mock('../stores/gitStatusStore', () => ({ useGitTreeFor: () => undefined }))

test('Enter on a selected file uses the canvas-default Explorer open path', async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  useAppStore.setState({ selectedWorkspaceId: 'ws' })
  useNavStore.setState({ nav: normalizeNavSidebar(undefined), loaded: false })
  ;(window as any).electronAPI = {
    fsReadDir: vi.fn().mockResolvedValue([{ name: 'a.ts', path: '/repo/a.ts', isDirectory: false, isExpanded: false, children: [], fileExtension: 'ts' }]),
    onWorkspaceConfigChanged: () => vi.fn(),
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => { root.render(<FileExplorer rootPath="/repo" />) })
    const row = container.querySelector('[data-filepath="/repo/a.ts"]')!
    act(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    const tree = container.querySelector('[data-sidebar-keynav]')!
    act(() => tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(mocks.open).toHaveBeenCalledWith('ws', ['/repo/a.ts'], undefined)
  } finally {
    act(() => root.unmount())
    container.remove()
    delete (window as any).electronAPI
    useAppStore.setState({ selectedWorkspaceId: '' })
  }
})

afterEach(() => vi.clearAllMocks())

test('a click opens a file; Return opens a whole selection; Option-Return opens it as tabs', async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  useAppStore.setState({ selectedWorkspaceId: 'ws' })
  const file = (name: string) => ({ name, path: `/repo/${name}`, isDirectory: false, isExpanded: false, children: [], fileExtension: 'ts' })
  ;(window as any).electronAPI = { fsReadDir: vi.fn().mockResolvedValue([file('a.ts'), file('b.ts')]), onWorkspaceConfigChanged: () => vi.fn() }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => { root.render(<FileExplorer rootPath="/repo" />) })
    const a = container.querySelector('[data-filepath="/repo/a.ts"]')!
    const b = container.querySelector('[data-filepath="/repo/b.ts"]')!
    act(() => a.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    expect(mocks.open).toHaveBeenLastCalledWith('ws', ['/repo/a.ts'], 'auto')
    act(() => b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, metaKey: true })))
    expect(mocks.open).toHaveBeenCalledTimes(1)
    const tree = container.querySelector('[data-sidebar-keynav]')!
    act(() => tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(mocks.open).toHaveBeenLastCalledWith('ws', ['/repo/a.ts', '/repo/b.ts'], 'auto')
    act(() => tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true })))
    expect(mocks.open).toHaveBeenLastCalledWith('ws', ['/repo/a.ts', '/repo/b.ts'], 'tab')
  } finally {
    act(() => root.unmount())
    container.remove()
    delete (window as any).electronAPI
    useAppStore.setState({ selectedWorkspaceId: '' })
  }
})
