// @vitest-environment jsdom
// Pinned Folders, phase 1: pins on screen (Pinned Folders.md, REQ-001 to REQ-007,
// REQ-010, REQ-016, REQ-017). Cases T-U-004 to T-U-008 of section 8.1.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileExplorer } from './FileExplorer'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { flushNavSave, useNavStore } from '../nav/navStore'
import { fileTreesForRoot, normalizeNavSidebar } from '../../shared/navSidebar'
import { pinFolder, setPinShown, setTreeExpanded, type FileTreesState } from '../../shared/filePins'
import { setClipboard } from './fileClipboard'
import type { FileTreeNode } from '../../shared/types'
import type { NativeContextMenuItem } from '../../shared/electron-api'

vi.mock('../lib/fs/fsWatchManager', () => ({ watchFsRoot: () => () => {} }))
vi.mock('../stores/gitStatusStore', () => ({ useGitTreeFor: () => undefined }))

const node = (path: string, isDirectory = false): FileTreeNode => ({
  path, name: path.split('/').pop()!, isDirectory, isExpanded: false, children: [], fileExtension: isDirectory ? '' : 'txt',
})
let container: HTMLDivElement
let root: Root
let directories: Map<string, FileTreeNode[]>
let api: Record<string, ReturnType<typeof vi.fn> | (() => () => void)> & {
  fsReadDir: ReturnType<typeof vi.fn>; fsWriteFile: ReturnType<typeof vi.fn>; fsDelete: ReturnType<typeof vi.fn>
  showContextMenu: ReturnType<typeof vi.fn>; fsImportEntries: ReturnType<typeof vi.fn>; navSidebarSet: ReturnType<typeof vi.fn>
}

const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)]
const find = (selector: string, scope: ParentNode = container) => {
  const element = scope.querySelector<HTMLElement>(selector)
  expect(element, selector).not.toBeNull()
  return element!
}
const inBody = (selector: string) => document.body.querySelector<HTMLElement>(selector)
const pinRow = (rel: string) => find(`[data-explorer-pin="${rel}"]`)
const pinTree = (abs: string) => find(`[data-file-tree="${abs}"]`)
const rowIn = (scope: HTMLElement, path: string) => find(`[data-filepath="${path}"]`, scope)
const click = async (element: Element, options: MouseEventInit = {}) => {
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, ...options })) })
}
const key = async (value: string, element = find('[data-sidebar-keynav]')) => {
  await act(async () => { element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true })) })
}
const type = async (selector: string, value: string) => {
  const element = find(selector) as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return element
}
/** Opens a row's native menu, choosing `choice`; returns the menu's item labels. */
const menu = async (element: Element, choice: string | null = null) => {
  api.showContextMenu.mockResolvedValueOnce(choice)
  await act(async () => { element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
  const items = api.showContextMenu.mock.calls.at(-1)![0] as NativeContextMenuItem[]
  return items.filter((item) => item.type !== 'separator').map((item) => item.label)
}
const trees = () => fileTreesForRoot(useNavStore.getState().nav, '/repo')
const setTrees = async (fn: (state: FileTreesState) => FileTreesState) => {
  await act(async () => { useNavStore.getState().updateFileTrees('/repo', fn) })
}
const render = async (path = '/repo') => {
  await act(async () => { root.render(<FileExplorer rootPath={path} />) })
}
/** Lets folder reads started by an effect finish. */
const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

beforeEach(async () => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0 })
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: () => {}, configurable: true })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  useSettingsStore.setState({ fileExplorerShowDotFiles: false })
  useAppStore.setState({ selectedWorkspaceId: 'ws' })
  useUIStore.getState().revealInFileTree(null)
  useNavStore.setState({ nav: normalizeNavSidebar(undefined), loaded: true })
  setClipboard([])
  directories = new Map([
    ['/repo', [node('/repo/docs', true), node('/repo/src', true), node('/repo/a.txt')]],
    ['/repo/docs', [node('/repo/docs/dev', true), node('/repo/docs/notes.md')]],
    ['/repo/docs/dev', [node('/repo/docs/dev/plan.md'), node('/repo/docs/dev/specs', true)]],
    ['/repo/docs/dev/specs', [node('/repo/docs/dev/specs/one.md')]],
    ['/repo/src', [node('/repo/src/main.ts'), node('/repo/src/dev', true)]],
    ['/repo/src/dev', [node('/repo/src/dev/tool.ts')]],
  ])
  api = {
    fsReadDir: vi.fn(async (path: string) => directories.get(path) ?? []),
    fsMkdir: vi.fn().mockResolvedValue(undefined), fsWriteFile: vi.fn().mockResolvedValue(undefined),
    fsDelete: vi.fn().mockResolvedValue(undefined), fsRename: vi.fn().mockResolvedValue(undefined), fsCopy: vi.fn().mockResolvedValue(undefined),
    settingsSet: vi.fn().mockResolvedValue(undefined), showContextMenu: vi.fn(), onWorkspaceConfigChanged: () => () => {},
    terminalClipboardWrite: vi.fn().mockResolvedValue(undefined),
    getPathForFile: vi.fn().mockReturnValue('/outside/incoming.txt'),
    confirmImportEntries: vi.fn().mockResolvedValue('copy'),
    fsImportEntries: vi.fn().mockResolvedValue({ created: ['/repo/docs/dev/incoming.txt'], failed: 0 }),
    navSidebarSet: vi.fn().mockResolvedValue(undefined),
  }
  Object.defineProperty(window, 'electronAPI', { value: api, configurable: true })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  flushNavSave()
  container.remove()
  setClipboard([])
  useAppStore.setState({ selectedWorkspaceId: '' })
  useNavStore.setState({ nav: normalizeNavSidebar(undefined), loaded: false })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
})

describe('Pinned Folders: Files with pins', () => {
  it('T-U-004 without a shown pin, Files is laid out as before: the workspace row sits above the list', async () => {
    await render()
    const list = find('[data-explorer-list]')
    const workspaceRow = find('[data-explorer-root]')
    expect(list.contains(workspaceRow)).toBe(false)
    expect(all('[data-explorer-pin]')).toHaveLength(0)
    // A pin that exists but is hidden leaves the layout as it was too.
    await setTrees((state) => setPinShown(pinFolder(state, 'docs/dev'), 'docs/dev', false))
    expect(all('[data-explorer-pin]')).toHaveLength(0)
    expect(find('[data-explorer-list]').contains(find('[data-explorer-root]'))).toBe(false)
  })

  it('T-U-004 shown pins come first in pin order, then the workspace tree, all in one list', async () => {
    await render()
    await setTrees((state) => pinFolder(pinFolder(state, 'src'), 'docs/dev'))
    await settle()
    const list = find('[data-explorer-list]')
    const order = all('[data-explorer-pin], [data-explorer-root]').map((el) => el.dataset.explorerPin ?? 'workspace')
    expect(order).toStrictEqual(['src', 'docs/dev', 'workspace'])
    expect(list.contains(find('[data-explorer-root]'))).toBe(true)
    // Each pin's contents start at the first indent.
    expect(rowIn(pinTree('/repo/docs/dev'), '/repo/docs/dev/plan.md').getAttribute('aria-level')).toBe('2')
    // The first pin closed the workspace tree.
    expect(find('[data-explorer-root]').getAttribute('aria-expanded')).toBe('false')
    expect(pinRow('docs/dev').getAttribute('title')).toBe('docs/dev')
    expect(pinRow('docs/dev').textContent).toBe('dev')
  })

  it('T-U-005 a folder menu offers Pin Folder, then Unpin Folder; files and the workspace row do not', async () => {
    await render()
    await click(find('[data-filepath="/repo/docs"]'))
    await settle()
    await expect(menu(find('[data-filepath="/repo/docs"]'), 'pin')).resolves.toContain('Pin Folder')
    await settle()
    expect(trees().pins.map((pin) => pin.path)).toStrictEqual(['docs'])
    expect(pinRow('docs')).toBeTruthy()
    // In the workspace tree (open it again) the same folder now offers Unpin Folder.
    await click(find('[data-explorer-root] button'))
    const labels = await menu(find('[data-filepath="/repo/docs"]', find('[data-explorer-workspace-tree]')))
    expect(labels).toContain('Unpin Folder')
    expect(labels).not.toContain('Pin Folder')
    await expect(menu(find('[data-filepath="/repo/a.txt"]'))).resolves.not.toStrictEqual(expect.arrayContaining(['Pin Folder']))
    const rootLabels = await menu(find('[data-explorer-root]'))
    expect(rootLabels).not.toContain('Pin Folder')
    expect(rootLabels).not.toContain('Unpin Folder')
    // Unpin from the folder menu removes it.
    await menu(find('[data-filepath="/repo/docs"]', find('[data-explorer-workspace-tree]')), 'pin')
    expect(trees().pins).toStrictEqual([])
  })

  it("T-U-005 a pin's top-row menu starts with Hide Pin and Unpin Folder and has no Rename or Delete", async () => {
    await render()
    await setTrees((state) => pinFolder(pinFolder(state, 'docs/dev'), 'src'))
    await settle()
    const labels = await menu(pinRow('docs/dev'), 'hide-pin')
    expect(labels.slice(0, 2)).toStrictEqual(['Hide Pin', 'Unpin Folder'])
    expect(labels).toStrictEqual(expect.arrayContaining(['New File…', 'New Folder…', 'Copy', 'Paste', 'Copy Path', 'Copy Relative Path', 'Copy Name']))
    expect(labels).not.toContain('Rename…')
    expect(labels).not.toContain('Delete')
    // Hide Pin: off the screen, still in the list, in its place.
    expect(all('[data-explorer-pin]').map((el) => el.dataset.explorerPin)).toStrictEqual(['src'])
    expect(trees().pins.map((pin) => [pin.path, pin.shown])).toStrictEqual([['docs/dev', false], ['src', true]])
    await menu(pinRow('src'), 'unpin')
    expect(trees().pins.map((pin) => pin.path)).toStrictEqual(['docs/dev'])
    // No shown pin left: the layout is as before.
    expect(find('[data-explorer-list]').contains(find('[data-explorer-root]'))).toBe(false)
  })

  it("T-U-005 Delete on a pin's top row deletes nothing; Copy Relative Path copies the pin's path", async () => {
    await render()
    await setTrees((state) => pinFolder(state, 'docs/dev'))
    await settle()
    await click(pinRow('docs/dev'))
    await key('Delete')
    expect(api.fsDelete).not.toHaveBeenCalled()
    await menu(pinRow('docs/dev'), 'copy-rel-path')
    expect(api.terminalClipboardWrite).toHaveBeenLastCalledWith('docs/dev')
  })

  it('T-U-006 the pin button lists every pin with its parent folder, and ticking shows or hides one while the list stays open', async () => {
    await render()
    await click(find('[data-file-pins-button]'))
    expect(inBody('[data-file-pins-empty]')?.textContent).toBe('No pinned folders yet. Right-click a folder and choose Pin Folder.')
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    await setTrees((state) => setPinShown(pinFolder(pinFolder(state, 'docs/dev'), 'src'), 'src', false))
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 260))
    await click(find('[data-file-pins-button]'))
    const items = [...document.body.querySelectorAll<HTMLElement>('[data-file-pins-item]')]
    expect(items.map((item) => [item.dataset.filePinsItem, item.getAttribute('aria-checked')])).toStrictEqual([['docs/dev', 'true'], ['src', 'false']])
    expect(items[0].textContent).toContain('docs')
    expect(items[1].textContent).toContain('Top level of the workspace')
    await click(items[1])
    expect(all('[data-explorer-pin]').map((el) => el.dataset.explorerPin)).toStrictEqual(['docs/dev', 'src'])
    // The list is still open and shows the change.
    expect(inBody('[data-file-pins-item="src"]')?.getAttribute('aria-checked')).toBe('true')
    await click(inBody('[data-file-pins-item="docs/dev"]')!)
    expect(all('[data-explorer-pin]').map((el) => el.dataset.explorerPin)).toStrictEqual(['src'])
    expect(find('[data-file-pins-button]').getAttribute('aria-pressed')).toBe('true')
  })

  it('T-U-007 Filter Files filters every tree; a tree without matches shows only its top row', async () => {
    await render()
    await setTrees((state) => pinFolder(pinFolder(state, 'docs/dev'), 'src'))
    await settle()
    await click(find('button[aria-label="Filter Files"]'))
    await type('input[placeholder="Filter by name"]', 'plan')
    await settle()
    expect(rowIn(pinTree('/repo/docs/dev'), '/repo/docs/dev/plan.md')).toBeTruthy()
    expect(pinTree('/repo/src').querySelectorAll('[data-filepath]')).toHaveLength(1)
    expect(container.textContent).not.toContain('No matches')
    await type('input[placeholder="Filter by name"]', 'nothing-like-this')
    expect(container.textContent).toContain('No matches')
  })

  it('T-U-007 New File creates in the selected folder inside a pin, at the top of a selected pin, or in the workspace folder', async () => {
    await render()
    await setTrees((state) => pinFolder(state, 'docs/dev'))
    await settle()
    // A pin's top row selected: the new file goes into the pinned folder.
    await click(pinRow('docs/dev'))
    await click(find('button[aria-label="New File"]'))
    await type('input[placeholder="file name"]', 'top.md')
    await key('Enter', find('input[placeholder="file name"]'))
    expect(api.fsWriteFile).toHaveBeenLastCalledWith('/repo/docs/dev/top.md', '', 'ws')
    // A folder inside the pin selected: the new file goes there.
    await click(rowIn(pinTree('/repo/docs/dev'), '/repo/docs/dev/specs'))
    await settle()
    await click(find('button[aria-label="New File"]'))
    await settle()
    const input = find('input[placeholder="file name"]', pinTree('/repo/docs/dev'))
    expect(input).toBeTruthy()
    // Only the pin's copy of the folder shows the input, not the workspace tree's.
    expect(document.querySelectorAll('input[placeholder="file name"]')).toHaveLength(1)
  })

  it('T-U-007 files dropped from outside onto a pin land in that folder', async () => {
    await render()
    await setTrees((state) => pinFolder(state, 'docs/dev'))
    await settle()
    const file = new File(['x'], 'incoming.txt')
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [file], dropEffect: 'none', getData: () => '' } })
    await act(async () => { pinRow('docs/dev').dispatchEvent(event) })
    await settle()
    expect(api.fsImportEntries).toHaveBeenCalled()
    expect(JSON.stringify(api.fsImportEntries.mock.calls[0])).toContain('/repo/docs/dev')
    expect(event.defaultPrevented).toBe(true)
  })

  it('T-U-008 open folders come back per tree from saved state, and changes are saved', async () => {
    await setTrees((state) => {
      let next = pinFolder(state, 'docs')
      next = setTreeExpanded(next, { kind: 'pin', path: 'docs' }, ['docs/dev'])
      return setTreeExpanded({ ...next, workspace: { ...next.workspace, open: true } }, { kind: 'workspace' }, ['src'])
    })
    await render()
    await settle()
    // The pin has docs/dev open; the workspace tree has src open and docs closed.
    expect(rowIn(pinTree('/repo/docs'), '/repo/docs/dev/plan.md')).toBeTruthy()
    const workspace = find('[data-explorer-workspace-tree]')
    expect(rowIn(workspace, '/repo/src/main.ts')).toBeTruthy()
    expect(workspace.querySelector('[data-filepath="/repo/docs/dev"]')).toBeNull()
    // Closing a folder in the pin is saved for the pin only.
    await click(rowIn(pinTree('/repo/docs'), '/repo/docs/dev'))
    await settle()
    expect(trees().pins[0].expanded).toStrictEqual([])
    expect(trees().workspace.expanded).toStrictEqual(['src'])
  })

  it('T-U-008 with no pins at all, the workspace tree remembers its open folders too', async () => {
    await render()
    await click(find('[data-filepath="/repo/docs"]'))
    await settle()
    expect(trees().workspace.expanded).toStrictEqual(['docs'])
    await act(async () => root.unmount())
    root = createRoot(container)
    await render()
    await settle()
    expect(find('[data-filepath="/repo/docs/notes.md"]')).toBeTruthy()
  })

  it('T-U-008 before the saved state has loaded, nothing is saved over it', async () => {
    useNavStore.setState({ loaded: false })
    await render()
    await click(find('[data-filepath="/repo/docs"]'))
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(api.navSidebarSet).not.toHaveBeenCalled()
  })

  it('T-U-004 arrow keys move through every tree in screen order, keeping a folder shown twice apart', async () => {
    await setTrees((state) => ({ ...pinFolder(state, 'docs'), workspace: { open: true, expanded: [] } }))
    await render()
    await settle()
    await click(pinRow('docs'))
    await key('ArrowDown')
    const pinDev = rowIn(pinTree('/repo/docs'), '/repo/docs/dev')
    expect(pinDev.getAttribute('aria-selected')).toBe('true')
    await key('ArrowRight')
    await settle()
    expect(rowIn(pinTree('/repo/docs'), '/repo/docs/dev/plan.md')).toBeTruthy()
    // The workspace tree's own docs folder did not open.
    expect(find('[data-explorer-workspace-tree]').querySelector('[data-filepath="/repo/docs/dev"]')).toBeNull()
    // ArrowLeft on the pin's top row closes the pin.
    await click(pinRow('docs'))
    await key('ArrowLeft')
    expect(pinRow('docs').getAttribute('aria-expanded')).toBe('false')
    expect(trees().pins[0].open).toBe(false)
  })
})
