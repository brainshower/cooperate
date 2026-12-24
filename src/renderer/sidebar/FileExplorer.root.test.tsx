// Files tree — workspace root, file visibility, and navigation behavior
// Test Plan: file-date-time §1
// NO-TRACE: Other cases cover existing Files tree behavior.
// @vitest-environment jsdom
import { act } from 'react'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FileExplorer } from './FileExplorer'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { useNavStore } from '../nav/navStore'
import { normalizeNavSidebar } from '../../shared/navSidebar'
import { useUIStore } from '../stores/uiStore'
import { setClipboard } from './fileClipboard'
import type { FileTreeNode } from '../../shared/types'
import { enqueueWorkspaceSync } from '../lib/workspace/workspaceSync'

const watch = vi.hoisted(() => ({ listener: null as null | (() => void) }))
vi.mock('../lib/fs/fsWatchManager', () => ({ watchFsRoot: (_root: string, listener: () => void) => { watch.listener = listener; return () => { watch.listener = null } } }))
vi.mock('../stores/gitStatusStore', () => ({ useGitTreeFor: () => undefined }))
const node = (path: string, isDirectory = false): FileTreeNode => ({
  path, name: path.split('/').pop()!, isDirectory, isExpanded: false, children: [], fileExtension: isDirectory ? '' : 'txt',
})
let container: HTMLDivElement
let root: Root
let directories: Map<string, FileTreeNode[]>
let api: {
  fsReadDir: ReturnType<typeof vi.fn>; fsMkdir: ReturnType<typeof vi.fn>; fsWriteFile: ReturnType<typeof vi.fn>
  fsDelete: ReturnType<typeof vi.fn>; fsRename: ReturnType<typeof vi.fn>; fsCopy: ReturnType<typeof vi.fn>
  settingsSet: ReturnType<typeof vi.fn>
  showContextMenu: ReturnType<typeof vi.fn>; onWorkspaceConfigChanged: () => () => void
  terminalClipboardWrite: ReturnType<typeof vi.fn>
  getPathForFile: ReturnType<typeof vi.fn>; confirmImportEntries: ReturnType<typeof vi.fn>; fsImportEntries: ReturnType<typeof vi.fn>
}
const find = (selector: string) => {
  const element = container.querySelector<HTMLElement>(selector)
  expect(element, selector).not.toBeNull()
  return element!
}
const row = (path = '/repo') => find(`[data-filepath="${path}"]`)
const click = async (element: Element, options: MouseEventInit = {}) => {
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, ...options })) })
}
const key = async (value: string, element = find('[data-sidebar-keynav]')) => {
  await act(async () => { element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true })) })
}
const input = async (value: string, selector = 'input[placeholder="folder name"]') => {
  const element = find(selector) as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return element
}
const menu = async (element: Element, id: string) => {
  api.showContextMenu.mockResolvedValueOnce(id)
  await act(async () => { element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
}
const drag = async (element: Element, type: string, values: Record<string, string> = {}, files: File[] = []) => {
  const dataTransfer = {
    types: files.length ? ['Files'] : Object.keys(values), files, dropEffect: 'none',
    getData: (mime: string) => values[mime] ?? '',
  }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  await act(async () => { element.dispatchEvent(event) })
  return { event, dataTransfer }
}
const render = async (path = '/repo', activeFilePath?: string) => {
  await act(async () => { root.render(<FileExplorer rootPath={path} activeFilePath={activeFilePath} />) })
}

beforeEach(async () => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0 })
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: () => {}, configurable: true })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  useSettingsStore.setState({ fileExplorerShowDotFiles: false, fileExplorerShowModifiedTimes: false })
  useAppStore.setState({ selectedWorkspaceId: 'ws' })
  useNavStore.setState({ nav: normalizeNavSidebar(undefined), loaded: false })
  useUIStore.getState().revealInFileTree(null)
  setClipboard([])
  directories = new Map([
    ['/repo', [node('/repo/docs', true), node('/repo/a.txt')]],
    ['/repo/docs', [node('/repo/docs/deep', true), node('/repo/docs/b.txt')]],
    ['/repo/docs/deep', [node('/repo/docs/deep/c.txt')]],
    ['/other', [node('/other/z.txt')]],
  ])
  api = {
    fsReadDir: vi.fn(async (path: string) => directories.get(path) ?? []),
    fsMkdir: vi.fn(async (path: string) => {
      const parent = path.slice(0, path.lastIndexOf('/'))
      directories.set(parent, [...directories.get(parent) ?? [], node(path, true)])
    }),
    fsWriteFile: vi.fn().mockResolvedValue(undefined), fsDelete: vi.fn().mockResolvedValue(undefined),
    fsRename: vi.fn().mockResolvedValue(undefined), fsCopy: vi.fn().mockResolvedValue(undefined),
    settingsSet: vi.fn().mockResolvedValue(undefined),
    showContextMenu: vi.fn(), onWorkspaceConfigChanged: () => () => {},
    terminalClipboardWrite: vi.fn().mockResolvedValue(undefined),
    getPathForFile: vi.fn().mockReturnValue('/outside/incoming.txt'),
    confirmImportEntries: vi.fn().mockResolvedValue('copy'),
    fsImportEntries: vi.fn().mockResolvedValue({ created: ['/repo/incoming.txt'], failed: 0 }),
  }
  Object.defineProperty(window, 'electronAPI', { value: api, configurable: true })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await render()
})

test.each([
  ['copy-path', '/repo'],
  ['copy-rel-path', 'repo'],
])('copies the workspace root for %s', async (choice, expected) => {
  await menu(row(), choice)
  expect(api.terminalClipboardWrite).toHaveBeenCalledWith(expected)
})

test('preserves the remote workspace root when copying its path', async () => {
  const remote = 'cooperate-runtime://box/repo'
  await render(remote)
  await menu(row(remote), 'copy-path')
  expect(api.terminalClipboardWrite).toHaveBeenCalledWith(remote)
  await menu(row(remote), 'copy-rel-path')
  expect(api.terminalClipboardWrite).toHaveBeenLastCalledWith('repo')
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setClipboard([])
  useAppStore.setState({ selectedWorkspaceId: '' })
  useUIStore.getState().revealInFileTree(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
})

test('highlights the active file by path without expanding folders or selecting it', async () => {
  directories.get('/repo/docs')!.push(node('/repo/docs/a.txt'))
  const current = () => container.querySelector<HTMLElement>('[aria-current="true"]')
  const folder = row('/repo/docs')
  const sameName = row('/repo/a.txt')
  await click(sameName, { metaKey: true })
  await render('/repo', '/repo/docs/./a.txt')
  expect(folder.getAttribute('aria-expanded')).toBe('false')
  expect(current()).toBeNull()

  await click(folder)
  await click(sameName, { metaKey: true })
  const match = row('/repo/docs/a.txt')
  expect(current()).toBe(match)
  expect(match.classList.contains('bg-surface-selected')).toBe(true)
  expect(match.getAttribute('aria-selected')).toBe('false')
  expect(sameName.getAttribute('aria-selected')).toBe('true')

  await render()
  expect(current()).toBeNull()
  expect(sameName.getAttribute('aria-selected')).toBe('true')
})

test('waits for workspace registration and skips a stale root after switching', async () => {
  let finish!: () => void
  const sync = enqueueWorkspaceSync('test', () => new Promise<void>(resolve => { finish = resolve }))
  await act(async () => { await Promise.resolve() })
  api.fsReadDir.mockClear()
  await render('/other')
  expect(api.fsReadDir).not.toHaveBeenCalled()
  await render('/repo')
  expect(api.fsReadDir).not.toHaveBeenCalled()
  await act(async () => { finish(); await sync })
  expect(api.fsReadDir).toHaveBeenCalledExactlyOnceWith('/repo', 'ws', true)
})

test('shows an accessible pinned root and indents its children', () => {
  expect(row().getAttribute('aria-label')).toBe('repo')
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(row().title).toBe('/repo')
  expect(find('[data-explorer-list]').contains(row())).toBe(false)
  expect(row('/repo/docs').style.paddingLeft).toBe('24px')
})

test('collapses to root selection while preserving descendant expansion', async () => {
  await click(row('/repo/docs'))
  await click(row('/repo/docs/deep'))
  await click(row('/repo/docs/deep/c.txt'))
  await click(find('button[aria-label="Collapse repo"]'))
  expect(row().getAttribute('aria-selected')).toBe('true')
  expect(container.querySelector('[data-filepath="/repo/docs"]')).toBeNull()
  await click(find('button[aria-label="Expand repo"]'))
  expect(row('/repo/docs/deep/c.txt')).toBeTruthy()
})

test('selects root without toggling expansion and creates a root folder via the toolbar', async () => {
  await click(row('/repo/docs'))
  await click(row())
  expect(row().getAttribute('aria-expanded')).toBe('true')
  await click(find('button[aria-label="New Folder"]'))
  const edit = await input('new-root')
  expect(edit.closest('div')!.style.paddingLeft).toBe('24px')
  await key('Enter', edit)
  expect(api.fsMkdir).toHaveBeenCalledWith('/repo/new-root', 'ws')
  expect(row('/repo/new-root')).toBeTruthy()
})

test.each(['root', 'background'] as const)('creates at root from the %s menu despite nested selection', async (target) => {
  await click(row('/repo/docs'))
  await click(row('/repo/docs/deep'))
  await menu(target === 'root' ? find('[data-explorer-root] span[data-root-name]') : find('[data-explorer-list]'), 'new-folder')
  await key('Enter', await input('new-root'))
  expect(api.fsMkdir).toHaveBeenCalledWith('/repo/new-root', 'ws')
})

test('retains subfolder creation and cancels without a filesystem change', async () => {
  await click(row('/repo/docs'))
  await click(find('button[aria-label="New Folder"]'))
  await key('Escape', await input('cancelled'))
  expect(api.fsMkdir).not.toHaveBeenCalled()
  await click(find('button[aria-label="New Folder"]'))
  await key('Enter', await input('nested'))
  expect(api.fsMkdir).toHaveBeenCalledWith('/repo/docs/nested', 'ws')
})

test('creates root files and folders even in an empty collapsed workspace', async () => {
  directories.set('/repo', [])
  await click(find('button[aria-label="Reload"]'))
  expect(row()).toBeTruthy()
  await click(find('button[aria-label="Collapse repo"]'))
  await click(find('button[aria-label="New File"]'))
  expect(row().getAttribute('aria-expanded')).toBe('true')
  await key('Enter', await input('readme.txt', 'input[placeholder="file name"]'))
  expect(api.fsWriteFile).toHaveBeenCalledWith('/repo/readme.txt', '', 'ws')
  await click(find('button[aria-label="New Folder"]'))
  await key('Enter', await input('first'))
  expect(row('/repo/first')).toBeTruthy()
})

test('navigates between root and children with arrows and Enter', async () => {
  await click(row())
  await key('ArrowRight')
  expect(row('/repo/docs').className).toContain('bg-surface-selected')
  await key('ArrowLeft')
  expect(row().getAttribute('aria-selected')).toBe('true')
  await key('Enter')
  expect(row().getAttribute('aria-expanded')).toBe('false')
  await key('ArrowRight')
  await key('ArrowDown')
  expect(row('/repo/docs').className).toContain('bg-surface-selected')
  await key('ArrowUp')
  expect(row().getAttribute('aria-selected')).toBe('true')
})

test('never includes root in modifier selections or destructive operations', async () => {
  await click(row(), { metaKey: true })
  await key('Delete')
  expect(window.confirm).not.toHaveBeenCalled()
  expect(api.fsDelete).not.toHaveBeenCalled()
  expect(row().draggable).toBe(false)
  await click(row('/repo/docs'), { shiftKey: true })
  await click(row('/repo/a.txt'), { metaKey: true })
  expect(row().getAttribute('aria-selected')).toBe('false')
  await key('Delete')
  expect(api.fsDelete.mock.calls.map(call => call[0])).toStrictEqual(['/repo/docs', '/repo/a.txt'])
})

test('keeps root available during filtering and restores collapsed state afterward', async () => {
  await click(find('button[aria-label="Collapse repo"]'))
  await click(find('button[aria-label="Filter Files"]'))
  await input('a.txt', 'input[placeholder="Filter by name"]')
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(row('/repo/a.txt')).toBeTruthy()
  await input('no-such-file', 'input[placeholder="Filter by name"]')
  expect(row()).toBeTruthy()
  expect(container.textContent).toContain('No matches')
  await key('Escape', find('input[placeholder="Filter by name"]'))
  expect(row().getAttribute('aria-expanded')).toBe('false')
})

test('expands root when revealing a descendant', async () => {
  await click(find('button[aria-label="Collapse repo"]'))
  await act(async () => { useUIStore.getState().revealInFileTree('/repo/docs/deep/c.txt') })
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(row('/repo/docs/deep/c.txt').className).toContain('bg-surface-selected')
})

test('resets root and pending creation when switching workspace', async () => {
  await click(row())
  await click(find('button[aria-label="New Folder"]'))
  await input('unfinished')
  await render('/other')
  expect(row('/other').getAttribute('aria-expanded')).toBe('true')
  expect(row('/other').getAttribute('aria-selected')).toBe('false')
  expect(container.querySelector('input[placeholder="folder name"]')).toBeNull()
  expect(api.fsMkdir).not.toHaveBeenCalled()
  await click(find('button[aria-label="Collapse other"]'))
  await render('/repo')
  expect(row().getAttribute('aria-expanded')).toBe('true')
})

test.each(['root', 'background'] as const)('moves multiple nested items to %s and protects root and already-root items', async (target) => {
  await click(find('button[aria-label="Collapse repo"]'))
  const element = target === 'root' ? row() : find('[data-explorer-list]')
  const payload = { 'application/cate-files': JSON.stringify(['/repo/docs/deep', '/repo/docs/b.txt', '/repo/a.txt', '/repo']) }
  const over = await drag(element, 'dragover', payload)
  expect(over.event.defaultPrevented).toBe(true)
  expect(over.dataTransfer.dropEffect).toBe('move')
  expect(row().getAttribute('data-root-drop-active')).toBe('true')
  await drag(element, 'drop', payload)
  expect(api.fsRename.mock.calls).toStrictEqual([
    ['/repo/docs/deep', '/repo/deep', 'ws'], ['/repo/docs/b.txt', '/repo/b.txt', 'ws'],
  ])
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(row().getAttribute('data-root-drop-active')).toBe('false')
})

test('accepts single-path drags and safely ignores malformed payloads', async () => {
  await drag(row(), 'drop', { 'application/cate-file': '/repo/docs/b.txt' })
  expect(api.fsRename).toHaveBeenCalledWith('/repo/docs/b.txt', '/repo/b.txt', 'ws')
  api.fsRename.mockClear()
  await drag(row(), 'drop', { 'application/cate-files': '{invalid' })
  expect(api.fsRename).not.toHaveBeenCalled()
})

test('clears root hover when a drag leaves or is cancelled', async () => {
  const payload = { 'application/cate-file': '/repo/docs/b.txt' }
  await drag(row(), 'dragenter', payload)
  expect(row().getAttribute('data-root-drop-active')).toBe('true')
  await drag(row(), 'dragleave', payload)
  expect(row().getAttribute('data-root-drop-active')).toBe('false')
  await drag(row(), 'dragover', payload)
  await drag(document.body, 'dragend', payload)
  expect(row().getAttribute('data-root-drop-active')).toBe('false')
})

test('routes OS imports and subfolder internal drops without bubbling to the app', async () => {
  const bubbled = vi.fn()
  document.body.addEventListener('drop', bubbled)
  await drag(row(), 'drop', {}, [new File(['hello'], 'incoming.txt')])
  expect(api.fsImportEntries).toHaveBeenCalledWith(['/outside/incoming.txt'], '/repo', 'copy', 'ws')
  expect(bubbled).not.toHaveBeenCalled()
  await drag(find('[data-explorer-list]'), 'drop', {}, [new File(['hello'], 'incoming.txt')])
  expect(api.fsImportEntries).toHaveBeenLastCalledWith(['/outside/incoming.txt'], '/repo', 'copy', 'ws')
  await drag(row('/repo/docs'), 'drop', { 'application/cate-file': '/repo/a.txt' })
  expect(api.fsRename).toHaveBeenCalledWith('/repo/a.txt', '/repo/docs/a.txt', 'ws')
  await drag(row('/repo/docs'), 'drop', {}, [new File(['hello'], 'incoming.txt')])
  expect(api.fsImportEntries).toHaveBeenLastCalledWith(['/outside/incoming.txt'], '/repo/docs', 'copy', 'ws')
  expect(bubbled).not.toHaveBeenCalled()
  document.body.removeEventListener('drop', bubbled)
})

test('pastes into root despite descendant selection and omits destructive root menu actions', async () => {
  await click(row('/repo/docs'))
  setClipboard(['/repo/a.txt'])
  await menu(row(), 'paste')
  expect(api.fsCopy).toHaveBeenCalledWith('/repo/a.txt', '/repo', 'ws')
  const ids = api.showContextMenu.mock.calls[0][0].map((item: { id?: string }) => item.id)
  expect(ids).not.toContain('delete')
  expect(ids).not.toContain('rename')
  expect(ids).not.toContain('copy')
})

test('ignores an old workspace read that finishes after switching roots', async () => {
  let finish!: (entries: FileTreeNode[]) => void
  api.fsReadDir.mockReturnValueOnce(new Promise<FileTreeNode[]>(resolve => { finish = resolve }))
  await click(find('button[aria-label="Reload"]'))
  await render('/other')
  await act(async () => { finish([node('/repo/stale.txt')]) })
  expect(row('/other/z.txt')).toBeTruthy()
  expect(container.querySelector('[data-filepath="/repo/stale.txt"]')).toBeNull()
})

test('does not highlight root when dragging over a subfolder', async () => {
  const payload = { 'application/cate-file': '/repo/a.txt' }
  await drag(row('/repo/docs'), 'dragover', payload)
  expect(row().getAttribute('data-root-drop-active')).toBe('false')
})

test('returns hidden filter selection to root when clearing a filter restores collapse', async () => {
  await click(find('button[aria-label="Collapse repo"]'))
  await click(find('button[aria-label="Filter Files"]'))
  await input('docs', 'input[placeholder="Filter by name"]')
  await click(row('/repo/docs'))
  await key('Escape', find('input[placeholder="Filter by name"]'))
  expect(row().getAttribute('aria-expanded')).toBe('false')
  expect(row().getAttribute('aria-selected')).toBe('true')
  await click(find('button[aria-label="New Folder"]'))
  await key('Enter', await input('after-filter'))
  expect(row('/repo/after-filter')).toBeTruthy()
})

const addDotEntries = async () => {
  directories.get('/repo')!.unshift(node('/repo/.config', true), node('/repo/.env'))
  directories.set('/repo/.config', [node('/repo/.config/config.txt')])
  directories.get('/repo/docs')!.push(node('/repo/docs/.nested'))
  await click(find('button[aria-label="Reload"]'))
}
const dotFilesButton = () => screen.getByRole('button', { name: /^(Show|Hide) dot files and folders$/ })
const toggleDots = () => click(dotFilesButton())

test('hides dot entries at every level and preserves expanded children across toggles', async () => {
  await addDotEntries()
  expect(container.querySelector('[data-filepath="/repo/.env"]')).toBeNull()
  await click(row('/repo/docs'))
  await key('ArrowRight')
  expect(container.querySelector('[data-filepath="/repo/docs/.nested"]')).toBeNull()
  await toggleDots()
  expect(row('/repo/.env')).toBeTruthy()
  expect(row('/repo/docs/.nested')).toBeTruthy()
  await click(row('/repo/.config'))
  await key('ArrowRight')
  expect(row('/repo/.config/config.txt')).toBeTruthy()
  const reads = api.fsReadDir.mock.calls.length
  await toggleDots()
  expect(container.querySelector('[data-filepath="/repo/.config/config.txt"]')).toBeNull()
  await toggleDots()
  expect(row('/repo/.config/config.txt')).toBeTruthy()
  expect(api.fsReadDir).toHaveBeenCalledTimes(reads)
  await render('/other')
  expect(dotFilesButton()).toHaveAttribute('aria-pressed', 'true')
})

test('excludes dot entries from filtering, keyboard navigation and range selection', async () => {
  await addDotEntries()
  await click(row())
  await key('ArrowDown')
  expect(row('/repo/docs').getAttribute('aria-selected')).toBe('true')
  await click(row('/repo/a.txt'), { shiftKey: true })
  expect([...container.querySelectorAll('[aria-selected="true"]')].map(el => el.getAttribute('data-filepath')))
    .toStrictEqual(['/repo/docs', '/repo/a.txt'])
  await click(find('button[aria-label="Filter Files"]'))
  await input('.env', 'input[placeholder="Filter by name"]')
  expect(container.textContent).toContain('No matches')
  await toggleDots()
  expect(row('/repo/.env')).toBeTruthy()
  await toggleDots()
  expect(container.textContent).toContain('No matches')
})

test('removes hidden selections and their range anchor before file actions', async () => {
  await addDotEntries()
  await toggleDots()
  await click(row('/repo/.env'))
  await toggleDots()
  await key('Delete')
  expect(api.fsDelete).not.toHaveBeenCalled()
  await click(row('/repo/a.txt'), { shiftKey: true })
  expect([...container.querySelectorAll('[aria-selected="true"]')].map(el => el.getAttribute('data-filepath')))
    .toStrictEqual(['/repo/a.txt'])
})

test('enables dot visibility when explicitly revealing a hidden descendant', async () => {
  await addDotEntries()
  await act(async () => { useUIStore.getState().revealInFileTree('/repo/.config/config.txt') })
  expect(useSettingsStore.getState().fileExplorerShowDotFiles).toBe(true)
  expect(row('/repo/.config/config.txt').getAttribute('aria-selected')).toBe('true')
})

test('shows the empty state when the root contains only hidden dot entries', async () => {
  directories.set('/repo', [node('/repo/.env')])
  await click(find('button[aria-label="Reload"]'))
  expect(container.textContent).toContain('No files found')
  await toggleDots()
  expect(row('/repo/.env')).toBeTruthy()
  expect(container.textContent).not.toContain('No files found')
})

test('phase17 T-I-088 workspace-config changes reload only this workspace tree and retain its dot-file control',async()=>{
 let changed!:Parameters<typeof window.electronAPI.onWorkspaceConfigChanged>[0]
 api.onWorkspaceConfigChanged=((listener:typeof changed)=>{changed=listener;return()=>{}}) as never
 act(()=>root.unmount());root=createRoot(container);await render()
 api.fsReadDir.mockClear()
 const {resolveWorkspaceConfig}=await import('../../shared/workspaceConfig')
 const config=resolveWorkspaceConfig({version:1,files:{excluded:['build']}})
 await act(async()=>changed({workspaceId:'other',config}))
 expect(api.fsReadDir).not.toHaveBeenCalled()
 await act(async()=>changed({workspaceId:'ws',config:resolveWorkspaceConfig({version:1,appearance:{gridStyle:'dots'}})}))
 expect(api.fsReadDir).not.toHaveBeenCalled()
 directories.set('/repo',[node('/repo/updated.txt'),node('/repo/.env')])
 await act(async()=>changed({workspaceId:'ws',config}))
 expect(api.fsReadDir).toHaveBeenCalledWith('/repo', 'ws', true)
 expect(container.textContent).toContain('updated.txt')
 api.fsReadDir.mockClear()
 await act(async()=>changed({workspaceId:'ws',config}))
 expect(api.fsReadDir).not.toHaveBeenCalled()
 expect(container.querySelector('[data-filepath="/repo/.env"]')).toBeNull()
 await toggleDots()
 expect(container.querySelector('[data-filepath="/repo/.env"]')).toBeTruthy()
 expect(container.textContent).toContain('updated.txt')
})


test('refreshes created files without collapsing expanded folders and ignores stale reads', async () => {
  await click(row('/repo/docs'))
  await click(row('/repo/docs/deep'))
  let finishOld!: (value: FileTreeNode[]) => void
  api.fsReadDir.mockReturnValueOnce(new Promise<FileTreeNode[]>(resolve => { finishOld = resolve }))
  await act(async () => { watch.listener!(); await new Promise(resolve => setTimeout(resolve, 180)) })
  directories.set('/repo', [...directories.get('/repo')!, node('/repo/new.txt')])
  directories.set('/repo/docs/deep', [...directories.get('/repo/docs/deep')!, node('/repo/docs/deep/agent.txt')])
  await act(async () => { watch.listener!(); await new Promise(resolve => setTimeout(resolve, 180)) })
  expect(row('/repo/new.txt')).toBeTruthy()
  expect(row('/repo/docs/deep/agent.txt')).toBeTruthy()
  expect(row('/repo/docs').getAttribute('aria-expanded')).toBe('true')
  expect(row('/repo/docs/deep').getAttribute('aria-expanded')).toBe('true')
  await act(async () => { finishOld([node('/repo/docs', true)]) })
  expect(row('/repo/new.txt')).toBeTruthy()
  expect(row('/repo/docs/deep/agent.txt')).toBeTruthy()
})

test('reconciles a new file when no watcher event arrives', async () => {
  await click(row('/repo/docs'))
  directories.set('/repo/docs', [...directories.get('/repo/docs')!, node('/repo/docs/created.txt')])
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)) })
  expect(row('/repo/docs/created.txt')).toBeTruthy()
  expect(row('/repo/docs').getAttribute('aria-expanded')).toBe('true')
})

// Requirement: REQ-001, REQ-002: When timestamps are enabled, Files shall expose localized update times for files with usable metadata.
test('T-U-0.1.03 shows accessible last-updated times only for files with valid metadata', async () => {
  const modified = Date.parse('2026-12-20T14:35:00Z')
  directories.set('/repo', [
    { ...node('/repo/docs', true), mtimeMs: modified },
    { ...node('/repo/a.txt'), mtimeMs: modified },
    node('/repo/legacy.txt'),
    { ...node('/repo/invalid.txt'), mtimeMs: Number.MAX_VALUE },
  ])
  await click(screen.getByRole('button', { name: 'Reload' }))
  const toggle = screen.getByRole('button', { name: 'Show last-updated times' })
  const file = screen.getByRole('treeitem', { name: 'a.txt' })
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(modified)
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  expect(file).toHaveTextContent('a.txt')
  expect(file).not.toHaveTextContent(date)

  const user = userEvent.setup()
  await user.click(toggle)

  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(file).toHaveTextContent(date)
  expect(file).toHaveAccessibleDescription(`Last updated ${date}`)
  expect(screen.getByRole('treeitem', { name: 'docs' })).not.toHaveAccessibleDescription()
  expect(screen.getByRole('treeitem', { name: 'legacy.txt' })).not.toHaveAccessibleDescription()
  expect(screen.getByRole('treeitem', { name: 'invalid.txt' })).not.toHaveAccessibleDescription()

  await user.click(toggle)
  expect(file).not.toHaveTextContent(date)
})

// Requirement: REQ-002: When the keyboard reaches a narrow file row, Files shall show a dismissible timestamp tooltip.
test('T-I-0.1.05 reveals a narrow file timestamp during keyboard navigation', async () => {
  const modified = Date.parse('2026-12-20T14:35:00Z')
  directories.set('/repo', [{ ...node('/repo/a.txt'), mtimeMs: modified }])
  await click(screen.getByRole('button', { name: 'Reload' }))
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Show last-updated times' }))

  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(modified)
  // JSDOM has no layout engine to apply the narrow container query.
  screen.getByText(date, { exact: true }).style.display = 'none'
  await key('ArrowDown')
  await key('ArrowDown')

  expect(screen.getByRole('tooltip', { name: `Last updated ${date}` })).toBeVisible()
  await key('Escape')
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
})
