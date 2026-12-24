// @vitest-environment jsdom
// Navigation Consolidation, phase 3: the Files right-click
// menu's full item list for a file and for a folder, per the spec's Files
// section:
//   file:   Open on canvas, Open as tab, Rename…, Copy, Paste, Copy path,
//           Copy relative path, Copy name, reveal in the file manager, Delete.
//   folder: New file…, New folder…, then the same items without the Open entries.
// Test Plan: window-top-declutter §4.1.3
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  canvas: vi.fn<() => string | null>(() => 'canvas-1'),
  openInBrowser: vi.fn(),
}))
vi.mock('../lib/workspace/canvasAccess', () => ({ getPreferredWorkspaceCanvasPanelId: h.canvas }))
vi.mock('./openExplorerFiles', async importOriginal => ({ ...await importOriginal<typeof import('./openExplorerFiles')>(), openExplorerFileInBrowser: h.openInBrowser }))

import type { NativeContextMenuItem } from '../../shared/electron-api'
import { t } from '../../shared/i18n'
import { fileManagerLabel } from '../lib/fileManagerLabel'
import { FileTreeNode } from './FileTreeNode'
import { HostWindowContext } from '../lib/hostWindow'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let container: HTMLDivElement | undefined
afterEach(() => {
  if (root) act(() => root!.unmount())
  container?.remove()
  root = undefined
  container = undefined
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
  h.canvas.mockReturnValue('canvas-1')
  h.openInBrowser.mockClear()
})

function renderNode({ isDirectory = false, path, selected = [], hostWin = window, onFileOpen = vi.fn() }: { isDirectory?: boolean; path?: string; selected?: string[]; hostWin?: Window; onFileOpen?: (paths: string[], where?: string) => void } = {}) {
  path ??= isDirectory ? '/repo/src' : '/repo/src/a.ts'
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const name = path.split('/').pop()!
  const node = { name, path, isDirectory, isExpanded: false, children: [], fileExtension: isDirectory ? '' : name.split('.').at(-1)! }
  act(() => root!.render(<HostWindowContext.Provider value={{ win: hostWin, doc: hostWin.document }}><FileTreeNode
    node={node} depth={0} selectedPaths={new Set(selected)} expandedPaths={new Set()}
    childrenCache={new Map()} loadingPaths={new Set()} rootPath="/repo" workspaceId="ws"
    onSelect={vi.fn()} onFileOpen={onFileOpen} onToggleExpand={vi.fn()} onExpand={vi.fn()}
  /></HostWindowContext.Provider>))
  return container.querySelector<HTMLElement>('[data-filepath]')!
}

async function menuFor(row: HTMLElement, choice: string | null = null): Promise<NativeContextMenuItem[]> {
  const showContextMenu = vi.fn(async (_items: NativeContextMenuItem[]) => choice)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { showContextMenu }
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); await Promise.resolve() })
  expect(showContextMenu).toHaveBeenCalledTimes(1)
  return showContextMenu.mock.calls[0][0]
}
const labels = (items: NativeContextMenuItem[]) => items.filter(item => item.type !== 'separator').map(item => item.label)
const ids = (items: NativeContextMenuItem[]) => items.filter(item => item.type !== 'separator').map(item => item.id)

const FILE_ITEMS = ['Open on Canvas', 'Open as Tab', 'Rename…', 'Copy', 'Paste', 'Copy Path', 'Copy Relative Path', 'Copy Name', fileManagerLabel(t), 'Delete']
const FOLDER_ITEMS = ['New File…', 'New Folder…', 'Rename…', 'Copy', 'Paste', 'Copy Path', 'Copy Relative Path', 'Copy Name', fileManagerLabel(t), 'Delete']

describe('Files right-click menu', () => {
  it.each([
    ['copy-path', '/repo/src/a.ts', '/repo/src/a.ts'],
    ['copy-rel-path', '/repo/src/a.ts', 'src/a.ts'],
    ['copy-name', '/repo/src/a.ts', 'a.ts'],
    ['copy-path', 'cooperate-runtime://box/repo/a.ts', '/repo/a.ts'],
    ['copy-rel-path', 'cooperate-runtime://box/repo/a.ts', '/repo/a.ts'],
  ])('copies %s for %s using Electron', async (choice, path, expected) => {
    const row = renderNode({ path })
    const write = vi.fn().mockResolvedValue(undefined)
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { showContextMenu: vi.fn().mockResolvedValue(choice), terminalClipboardWrite: write }
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(write).toHaveBeenCalledWith(expected)
  })

  it('reports a failed clipboard write in the host window', async () => {
    const hostWin = { document, alert: vi.fn() } as unknown as Window
    const row = renderNode({ hostWin })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { showContextMenu: vi.fn().mockResolvedValue('copy-path'), terminalClipboardWrite: vi.fn().mockRejectedValue(new Error('failed')) }
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(hostWin.alert).toHaveBeenCalledWith('Could not copy to the clipboard. Please try again.')
    log.mockRestore()
  })
  // A file's menu also has New File… and New Folder… (they create beside the
  // file), as today's Explorer does; the spec's list now includes them.
  it('a file offers exactly the spec\'s items, plus New File… and New Folder… for its folder', async () => {
    const items = await menuFor(renderNode())
    expect([...labels(items)].sort()).toStrictEqual([...FILE_ITEMS, 'New File…', 'New Folder…'].sort())
  })

  it('a file offers every item the spec lists (Open entries first)', async () => {
    const items = await menuFor(renderNode())
    expect(labels(items)).toStrictEqual(expect.arrayContaining(FILE_ITEMS))
    expect(ids(items).slice(0, 2)).toStrictEqual(['open', 'open-as-tab'])
    expect(ids(items).at(-1)).toBe('delete')
  })

  it('a folder offers New file…, New folder…, then the same items without the Open entries', async () => {
    const items = await menuFor(renderNode({ isDirectory: true }))
    expect(labels(items).slice(0, 2)).toStrictEqual(['New File…', 'New Folder…'])
    expect([...labels(items)].sort()).toStrictEqual([...FOLDER_ITEMS].sort())
    expect(ids(items)).not.toContain('open')
    expect(ids(items)).not.toContain('open-as-tab')
  })

  it('never starts or ends with a separator, nor doubles one', async () => {
    for (const isDirectory of [false, true]) {
      const items = await menuFor(renderNode({ isDirectory }))
      expect(items[0].type).not.toBe('separator')
      expect(items.at(-1)?.type).not.toBe('separator')
      items.forEach((item, i) => { if (item.type === 'separator') expect(items[i + 1]?.type).not.toBe('separator') })
      act(() => root!.unmount()); container!.remove(); root = undefined
    }
  })

  it('with no canvas, Open on Canvas is there but disabled; Open as Tab stays enabled', async () => {
    h.canvas.mockReturnValue(null)
    const items = await menuFor(renderNode())
    expect(items.find(item => item.id === 'open')?.enabled).toBe(false)
    expect(items.find(item => item.id === 'open-as-tab')?.enabled).not.toBe(false)
  })

  it.each(['index.html', 'index.HTM'])('offers browser and editor placements for %s', async (name) => {
    const items = await menuFor(renderNode({ path: `/repo/${name}` }))
    expect(labels(items).slice(0, 2)).toStrictEqual(['Open in Browser', 'Open in Editor'])
    for (const item of items.slice(0, 2)) {
      expect(labels(item.submenu!)).toStrictEqual(['On Canvas', 'As Tab'])
      expect(item.submenu![0].enabled).toBe(true)
    }
  })

  it('disables both HTML canvas choices when the workspace has no canvas', async () => {
    h.canvas.mockReturnValue(null)
    const items = await menuFor(renderNode({ path: '/repo/index.html' }))
    for (const item of items.slice(0, 2)) {
      expect(item.submenu![0].enabled).toBe(false)
      expect(item.submenu![1].enabled).not.toBe(false)
    }
  })

  it.each([
    ['open-browser-on-canvas', 'canvas', true],
    ['open-browser-as-tab', 'tab', true],
    ['open', 'canvas', false],
    ['open-as-tab', 'tab', false],
  ])('routes HTML action %s to the chosen view and placement', async (choice, where, browser) => {
    const path = '/repo/My #page.html'
    const open = vi.fn()
    await menuFor(renderNode({ path, onFileOpen: open }), choice)
    if (browser) {
      expect(h.openInBrowser).toHaveBeenCalledWith('ws', path, where)
      expect(open).not.toHaveBeenCalled()
    } else {
      expect(open).toHaveBeenCalledWith([path], where)
      expect(h.openInBrowser).not.toHaveBeenCalled()
    }
  })

  it.each([
    { path: 'cooperate-runtime://box/repo/index.html' },
    { path: '/repo/index.html', selected: ['/repo/index.html', '/repo/a.ts'] },
    { path: '/repo/index.html', isDirectory: true },
  ])('keeps the existing menu for %j', async (node) => {
    const items = await menuFor(renderNode(node))
    expect(items.every(item => item.submenu === undefined)).toBe(true)
  })

  it('Paste is disabled with nothing copied', async () => {
    const items = await menuFor(renderNode())
    expect(items.find(item => item.id === 'paste')?.enabled).toBe(false)
  })

  it('T-I-007 uses the platform file-manager label', async () => {
    const url = location.href
    try {
      history.replaceState(null, '', '?platform=win32')
      const items = await menuFor(renderNode())
      expect(items.find(item => item.id === 'reveal')).toMatchObject({
        label: 'Reveal in File Explorer',
      })
      expect(items.find(item => item.id === 'reveal')?.accelerator).toBeUndefined()
    } finally {
      history.replaceState(null, '', url)
    }
  })

  it('T-I-007 omits file-manager reveal on a remote file', async () => {
    const items = await menuFor(renderNode({ path: 'cooperate-runtime://box/repo/a.ts' }))
    expect(ids(items)).not.toContain('reveal')
    expect(ids(items)).toStrictEqual(expect.arrayContaining(['open', 'open-as-tab', 'rename', 'copy', 'paste', 'copy-path', 'copy-rel-path', 'copy-name', 'delete']))
  })

  it('a multi-selection names the count on Open, Copy and Delete', async () => {
    const items = await menuFor(renderNode({ selected: ['/repo/src/a.ts', '/repo/src/b.ts'] }))
    expect(items.find(item => item.id === 'open')?.label).toBe('Open 2 Files on Canvas')
    expect(items.find(item => item.id === 'open-as-tab')?.label).toBe('Open 2 Files as Tabs')
    expect(items.find(item => item.id === 'copy')?.label).toBe('Copy 2 Items')
    expect(items.find(item => item.id === 'delete')?.label).toBe('Delete 2 Items')
  })

  describe('Download… (Remote Works Like Local REQ-041, T-I-23.4.31)', () => {
    it('a file in a server workspace offers Download… in Reveal\u2019s slot, and choosing it downloads that file', async () => {
      const path = 'cooperate-runtime://box/repo/report.pdf'
      const row = renderNode({ path })
      const fileDownload = vi.fn().mockResolvedValue({ ok: true, path: '/tmp/report.pdf' })
      const showContextMenu = vi.fn(async (_items: NativeContextMenuItem[]) => 'download')
      ;(window as unknown as { electronAPI: unknown }).electronAPI = { showContextMenu, fileDownload, onFileDownloadState: vi.fn(() => () => {}) }
      await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); await Promise.resolve() })
      const items = showContextMenu.mock.calls[0][0]
      expect(items.find(item => item.id === 'download')?.label).toBe('Download…')
      // Where Reveal sits for a local file: after New File… / New Folder…, before Copy.
      expect(ids(items).slice(ids(items).indexOf('new-folder') + 1, ids(items).indexOf('copy'))).toStrictEqual(['download'])
      expect(fileDownload).toHaveBeenCalledWith(path, 'ws')
    })

    it('a folder in a server workspace has no Download…', async () => {
      const items = await menuFor(renderNode({ path: 'cooperate-runtime://box/repo/src', isDirectory: true }))
      expect(ids(items)).not.toContain('download')
    })

    it('a file in a local workspace has no Download… (it is already on this computer)', async () => {
      const items = await menuFor(renderNode())
      expect(ids(items)).not.toContain('download')
      expect(ids(items)).toContain('reveal')
    })
  })
})
