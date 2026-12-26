// @vitest-environment jsdom
// Files tree — Unfiled and filed workspace items
// Test Plans: stacked-navigation §2, file-date-time §1
// NO-TRACE: Existing cases exercise item navigation and filing.
// Files lists what the user made: artifacts and extension items not yet in a
// workspace folder sit in Unfiled; one in a folder is one entry there. A click
// opens it as a file opens; Show Contents shows its files; a drag onto a folder
// files or moves it through its own Keep, never a plain rename.
import { act } from 'react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
import type { ArtifactSummary } from '../../shared/artifacts'
import type { ExtensionItemView, ExtensionView } from '../../shared/extensionData'
import type { FileTreeNode } from '../../shared/types'

const mocks = vi.hoisted(() => ({ openThing: vi.fn(async () => 'panel') }))
vi.mock('../lib/fs/fsWatchManager', () => ({ watchFsRoot: () => () => {} }))
vi.mock('../stores/gitStatusStore', () => ({ useGitTreeFor: () => undefined }))
vi.mock('../nav/openThing', () => ({ openThing: mocks.openThing, openThingAt: vi.fn() }))
vi.mock('./ThingIcon', () => ({ ThingIcon: () => <span data-thing-icon /> }))

import { FileExplorer } from './FileExplorer'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { useNavStore } from '../nav/navStore'
import { normalizeNavSidebar } from '../../shared/navSidebar'
import { useUIStore } from '../stores/uiStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { resetArtifactLists } from '../artifacts/artifactList'
import { resetExtensionItemLists } from '../extensions/extensionItemList'
import { useTreeCollapseStore } from './treeCollapse'
import { CATE_FILE_MIME, CATE_FILES_MIME } from '../drag/fileDragPayload'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const node = (path: string, isDirectory = false): FileTreeNode => ({
  path, name: path.split('/').pop()!, isDirectory, isExpanded: false, children: [], fileExtension: isDirectory ? '' : path.split('.').pop() ?? '',
})
const UNFILED_BOARD = '/repo/.cooperate/extensions/sticky-notes/itm_000001'
const item = (id: string, name: string, patch: Partial<ExtensionItemView> = {}): ExtensionItemView => ({
  id, name, kind: 'board', extension: 'sticky-notes', savedIn: 'workspace', path: `.cooperate/extensions/sticky-notes/${id}`,
  archived: false, missing: false, readOnly: null, ...patch,
})
const artifact = (id: string, label: string, patch: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id, label, folder: `.cooperate/artifacts/${label.toLowerCase().replace(/\W+/g, '-')}`, file: 'artifact.jsx', kind: 'jsx', creatorChat: null,
  createdAt: 'a', updatedAt: 'a', ready: true, open: false, kept: false, ...patch,
})
const STICKY_NOTES = { id: 'sticky-notes', name: 'Sticky Notes', icon: 'note', removed: false,
  itemKinds: [{ kind: 'board', label: 'board', plural: 'boards', actions: ['rename', 'archive', 'delete'], single: false, records: ['note'] }] } as unknown as ExtensionView

let container: HTMLDivElement
let root: Root
let directories: Map<string, FileTreeNode[]>
let items: ExtensionItemView[]
let artifacts: ArtifactSummary[]
let api: Record<string, unknown>
const itemListeners = new Set<(payload: unknown) => void>()
const fn = (name: string) => api[name] as ReturnType<typeof vi.fn>
const itemChanged = (itemId: string) => act(async () => {
  for (const listener of itemListeners) listener({ workspaceId: 'ws', itemId, kind: 'changed' })
  await new Promise(resolve => setTimeout(resolve, 200))
})
const $ = (selector: string) => container.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)]
const find = (selector: string) => { const element = $(selector); expect(element, selector).not.toBeNull(); return element! }
const click = (element: Element, options: MouseEventInit = {}) => act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, ...options })) })
const rightClick = (element: Element, choice: string | null) => act(async () => {
  fn('showContextMenu').mockResolvedValueOnce(choice)
  element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
})
const key = (value: string) => act(async () => { find('[data-sidebar-keynav]').dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true })) })
const drop = (element: Element, paths: string[]) => act(async () => {
  const values: Record<string, string> = { [CATE_FILE_MIME]: paths[0], [CATE_FILES_MIME]: JSON.stringify(paths) }
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { types: Object.keys(values), files: [], dropEffect: 'none', getData: (mime: string) => values[mime] ?? '' } })
  element.dispatchEvent(event)
})
const render = (props: { inRepo?: boolean } = {}) => act(async () => { root.render(<FileExplorer rootPath="/repo" {...props} />) })
const unfiledNames = () => $$('[data-unfiled] [data-thing-name]').map(name => name.textContent)

beforeEach(async () => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0 })
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: () => {}, configurable: true })
  mocks.openThing.mockClear()
  useSettingsStore.setState({ fileExplorerShowDotFiles: false, fileExplorerShowModifiedTimes: false })
  useAppStore.setState({ selectedWorkspaceId: 'ws' })
  useNavStore.setState({ nav: normalizeNavSidebar(undefined), loaded: false })
  useUIStore.getState().revealInFileTree(null)
  useExtensionsStore.setState({ installed: [STICKY_NOTES], installedLoaded: true })
  useTransientNoticeStore.setState({ notice: null })
  useTreeCollapseStore.setState({ collapsed: new Set() })
  resetArtifactLists(); resetExtensionItemLists(); itemListeners.clear()
  directories = new Map([
    ['/repo', [node('/repo/docs', true), node('/repo/planning', true), node('/repo/README.md')]],
    ['/repo/docs', [node('/repo/docs/q3-revenue', true), node('/repo/docs/notes.md')]],
    ['/repo/docs/q3-revenue', [node('/repo/docs/q3-revenue/artifact.jsx')]],
    ['/repo/planning', [node('/repo/planning/launch-wall', true), node('/repo/planning/launch-plan.md')]],
    ['/repo/planning/launch-wall', [node('/repo/planning/launch-wall/.history', true), node('/repo/planning/launch-wall/records', true), node('/repo/planning/launch-wall/item.yaml')]],
    [UNFILED_BOARD, [node(`${UNFILED_BOARD}/.history`, true), node(`${UNFILED_BOARD}/records`, true), node(`${UNFILED_BOARD}/item.yaml`)]],
  ])
  items = [
    item('itm_000001', 'Q4 planning'),
    item('itm_000002', 'Launch wall', { savedIn: 'folder', path: 'planning/launch-wall' }),
    item('itm_000003', 'Old board', { archived: true }),
  ]
  artifacts = [artifact('art_000001', 'Vendor comparison'), artifact('art_000002', 'Q3 revenue', { kept: true, folder: 'docs/q3-revenue' })]
  api = {
    settingsSet: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    fsItemModifiedTimes: vi.fn<typeof window.electronAPI.fsItemModifiedTimes>().mockResolvedValue([]),
    fsReadDir: vi.fn(async (path: string) => directories.get(path) ?? []),
    fsRename: vi.fn().mockResolvedValue(undefined), fsDelete: vi.fn().mockResolvedValue(undefined),
    showContextMenu: vi.fn(), onWorkspaceConfigChanged: () => () => {},
    extensionItems: vi.fn(async () => items), onExtensionItemsChanged: (listener: (payload: unknown) => void) => { itemListeners.add(listener); return () => { itemListeners.delete(listener) } },
    artifactList: vi.fn(async () => artifacts), onArtifactChanged: () => () => {},
    extensionItemAction: vi.fn(async (request: { action: string }) => request.action === 'deleteInfo'
      ? { name: 'Q4 planning', kindLabel: 'board', counts: [], savedIn: 'workspace', gitFolder: null, folder: null, pointing: [] } : { ok: true }),
    artifactRelocate: vi.fn(async () => ({ ok: true, folder: 'x' })),
  }
  Object.defineProperty(window, 'electronAPI', { value: api, configurable: true })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useAppStore.setState({ selectedWorkspaceId: '' })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
})

describe('Unfiled', () => {
  // Requirement: REQ-006: When leaving Unfiled with ArrowDown, the tree shall open the first visible item on Enter.
  it('T-I-002 transfers keyboard navigation from the Unfiled header to the first item', async () => {
    await render()
    const user = userEvent.setup()
    const header = screen.getByRole('treeitem', { name: /Unfiled/i })
    header.focus()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(mocks.openThing).toHaveBeenCalledWith('ws', expect.objectContaining({ id: 'itm_000001' }), 'auto')
    expect(header.getAttribute('aria-expanded')).toBe('true')
  })

  // Requirement: REQ-012: Keyboard activation shall toggle Unfiled and retain focus on the header.
  it('T-I-004 collapses and reopens Unfiled from the keyboard without losing focus', async () => {
    await render()
    const user = userEvent.setup()
    const header = screen.getByRole('treeitem', { name: /Unfiled/i })
    header.focus()
    await user.keyboard('{Enter}')
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(header.matches(':focus')).toBe(true)
    expect(unfiledNames()).toStrictEqual([])
    await user.keyboard(' ')
    expect(unfiledNames()).toStrictEqual(['Q4 planning', 'Vendor comparison'])
    expect(header.matches(':focus')).toBe(true)
  })

  it('lists the items and artifacts not in a workspace folder, by name, with a count; archived ones are left out', async () => {
    await render()
    expect(unfiledNames()).toStrictEqual(['Q4 planning', 'Vendor comparison'])
    expect(find('[data-unfiled-count]').textContent).toBe('2')
    expect($('[data-unfiled] [data-thing-name]')?.closest('[data-thing]')?.getAttribute('data-thing')).toBe('item')
  })

  it('says "(not in git)" only in a git repo', async () => {
    await render({ inRepo: true })
    expect(find('[data-unfiled-not-in-git]').textContent).toBe('(not in git)')
    await render({ inRepo: false })
    expect($('[data-unfiled-not-in-git]')).toBeNull()
  })

  it('is not there when everything is filed', async () => {
    items = [item('itm_000002', 'Launch wall', { savedIn: 'folder', path: 'planning/launch-wall' })]
    artifacts = []
    await render()
    expect($('[data-unfiled]')).toBeNull()
  })

  it('collapses and stays collapsed', async () => {
    await render()
    await click(find('[data-unfiled-header]'))
    expect(unfiledNames()).toStrictEqual([])
    expect(find('[data-unfiled-header]').getAttribute('aria-expanded')).toBe('false')
    await render()
    expect(unfiledNames()).toStrictEqual([])
  })

  it('a click opens the thing as a file opens; ⌥-click opens it as a tab', async () => {
    await render()
    await click(find(`[data-filepath="${UNFILED_BOARD}"]`))
    expect(mocks.openThing).toHaveBeenLastCalledWith('ws', expect.objectContaining({ id: 'itm_000001', kind: 'item' }), 'auto')
    await click(find('[data-thing-id="art_000001"]'), { altKey: true })
    expect(mocks.openThing).toHaveBeenLastCalledWith('ws', expect.objectContaining({ id: 'art_000001', kind: 'artifact' }), 'tab')
  })

  it('takes no drop: a filed thing never goes back', async () => {
    await render()
    await drop(find('[data-unfiled-header]'), ['/repo/planning/launch-wall'])
    await drop(find(`[data-filepath="${UNFILED_BOARD}"]`), ['/repo/README.md'])
    expect(fn('extensionItemAction')).not.toHaveBeenCalled()
    expect(fn('fsRename')).not.toHaveBeenCalled()
  })
})

describe('a filed thing in its folder', () => {
  const openPlanning = async () => { await click(find('[data-filepath="/repo/planning"]')) }

  it('is one entry with its own name, not a folder of files', async () => {
    await render()
    await openPlanning()
    const entry = find('[data-filepath="/repo/planning/launch-wall"]')
    expect(entry.dataset.thing).toBe('item')
    expect(entry.querySelector('[data-thing-name]')?.textContent).toBe('Launch wall')
    expect(entry.getAttribute('aria-expanded')).toBeNull()
    expect($('[data-filepath="/repo/planning/launch-wall/item.yaml"]')).toBeNull()
    await click(entry)
    expect(mocks.openThing).toHaveBeenLastCalledWith('ws', expect.objectContaining({ id: 'itm_000002' }), 'auto')
    expect($('[data-filepath="/repo/planning/launch-wall/item.yaml"]')).toBeNull()
  })

  it('opens from the keyboard with Enter', async () => {
    await render()
    await openPlanning()
    await click(find('[data-filepath="/repo/planning/launch-wall"]'), { metaKey: true })
    mocks.openThing.mockClear()
    await key('Enter')
    expect(mocks.openThing).toHaveBeenCalledWith('ws', expect.objectContaining({ id: 'itm_000002' }), 'auto')
  })

  it('Show Contents opens it like a folder in place (dot entries hidden as usual); Hide Contents folds it again', async () => {
    await render()
    await openPlanning()
    const entry = () => find('[data-filepath="/repo/planning/launch-wall"]')
    await rightClick(entry(), 'show-contents')
    expect(fn('showContextMenu').mock.calls.at(-1)![0].map((entry: { id?: string }) => entry.id)).toContain('show-contents')
    expect($('[data-filepath="/repo/planning/launch-wall/item.yaml"]')).not.toBeNull()
    expect($('[data-filepath="/repo/planning/launch-wall/records"]')).not.toBeNull()
    expect($('[data-filepath="/repo/planning/launch-wall/.history"]')).toBeNull()
    expect(entry().getAttribute('aria-expanded')).toBe('true')
    await rightClick(entry(), 'hide-contents')
    expect(fn('showContextMenu').mock.calls.at(-1)![0].map((entry: { id?: string }) => entry.id)).toContain('hide-contents')
    expect($('[data-filepath="/repo/planning/launch-wall/item.yaml"]')).toBeNull()
  })

  it('Show Contents works for an unfiled thing too', async () => {
    await render()
    await rightClick(find(`[data-filepath="${UNFILED_BOARD}"]`), 'show-contents')
    expect($(`[data-filepath="${UNFILED_BOARD}/item.yaml"]`)).not.toBeNull()
    expect($(`[data-filepath="${UNFILED_BOARD}/.history"]`)).toBeNull()
  })

  it('a filed artifact is one entry in its folder too', async () => {
    await render()
    await click(find('[data-filepath="/repo/docs"]'))
    const entry = find('[data-filepath="/repo/docs/q3-revenue"]')
    expect(entry.dataset.thing).toBe('artifact')
    expect(entry.querySelector('[data-thing-name]')?.textContent).toBe('Q3 revenue')
  })
})

describe('filing and moving', () => {
  it('an item moved elsewhere (a rename that takes its folder along, the agent, Move…) shows in its new folder at once', async () => {
    await render()
    await click(find('[data-filepath="/repo/planning"]'))
    expect(find('[data-filepath="/repo/planning/launch-wall"]').dataset.thing).toBe('item')
    // On disk and in the item list, Launch wall is now planning/launch-countdown.
    directories.set('/repo/planning', [node('/repo/planning/launch-countdown', true), node('/repo/planning/launch-plan.md')])
    items = items.map(entry => entry.id === 'itm_000002' ? { ...entry, name: 'Launch countdown', path: 'planning/launch-countdown' } : entry)
    await itemChanged('itm_000002')
    const moved = find('[data-filepath="/repo/planning/launch-countdown"]')
    expect(moved.dataset.thingId).toBe('itm_000002')
    expect(moved.querySelector('[data-thing-name]')!.textContent).toBe('Launch countdown')
    expect($('[data-filepath="/repo/planning/launch-wall"]')).toBeNull()
  })

  it('dropping an unfiled item on a folder files it through Keep, under its folder’s name; never a rename', async () => {
    await render()
    await drop(find('[data-filepath="/repo/docs"]'), [UNFILED_BOARD])
    expect(fn('extensionItemAction')).toHaveBeenCalledWith({ action: 'keep', workspaceId: 'ws', itemId: 'itm_000001', destination: 'docs/q4-planning' })
    expect(fn('fsRename')).not.toHaveBeenCalled()
  })

  it('dropping an unfiled artifact on the workspace root files it there', async () => {
    await render()
    await drop(find('[data-explorer-root]'), ['/repo/.cooperate/artifacts/vendor-comparison'])
    expect(fn('artifactRelocate')).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_000001', destination: 'vendor-comparison' })
    expect(fn('fsRename')).not.toHaveBeenCalled()
  })

  it('moves a filed item to another folder, numbering past a name already there', async () => {
    directories.set('/repo/docs', [...directories.get('/repo/docs')!, node('/repo/docs/launch-wall', true)])
    await render()
    await click(find('[data-filepath="/repo/docs"]'))
    await click(find('[data-filepath="/repo/planning"]'))
    await drop(find('[data-filepath="/repo/docs"]'), ['/repo/planning/launch-wall'])
    expect(fn('extensionItemAction')).toHaveBeenCalledWith({ action: 'keep', workspaceId: 'ws', itemId: 'itm_000002', destination: 'docs/launch-wall-2' })
  })

  it('a thing dragged with plain files: the thing is filed, the files move as files', async () => {
    await render()
    await drop(find('[data-filepath="/repo/docs"]'), [UNFILED_BOARD, '/repo/README.md'])
    expect(fn('extensionItemAction')).toHaveBeenCalledWith(expect.objectContaining({ action: 'keep', itemId: 'itm_000001' }))
    expect(fn('fsRename')).toHaveBeenCalledTimes(1)
    expect(fn('fsRename')).toHaveBeenCalledWith('/repo/README.md', '/repo/docs/README.md', 'ws')
  })

  it('a refused move shows one notice saying why, and nothing else changes', async () => {
    fn('extensionItemAction').mockResolvedValueOnce({ ok: false, code: 'refused', reason: 'not-empty' })
    await render()
    await drop(find('[data-filepath="/repo/docs"]'), [UNFILED_BOARD])
    expect(useTransientNoticeStore.getState().notice?.text).toMatch(/empty/i)
    expect(fn('fsRename')).not.toHaveBeenCalled()
  })

  it('Keep in workspace… from the menu asks for a folder; the folder picked is where it goes', async () => {
    fn('extensionItemAction').mockImplementation(async (request: { action: string }) => request.action === 'pickFolder' ? '/repo/planning/q4' : { ok: true })
    await render()
    await rightClick(find(`[data-filepath="${UNFILED_BOARD}"]`), 'relocate')
    expect(fn('extensionItemAction')).toHaveBeenCalledWith({ action: 'keep', workspaceId: 'ws', itemId: 'itm_000001', destination: '/repo/planning/q4' })
  })
})

describe('deleting', () => {
  it('Delete on a selected item asks with the item’s own dialog; its folder is never deleted as files', async () => {
    await render()
    await click(find(`[data-filepath="${UNFILED_BOARD}"]`), { metaKey: true })
    await key('Delete')
    expect(fn('extensionItemAction')).toHaveBeenCalledWith({ action: 'deleteInfo', workspaceId: 'ws', itemId: 'itm_000001' })
    expect(fn('fsDelete')).not.toHaveBeenCalled()
    expect(window.confirm).not.toHaveBeenCalled()
    // Its own dialog, in the extension's words; confirming deletes the item as itself.
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Delete')
    expect(confirm, 'the item delete dialog').toBeDefined()
    await click(confirm!)
    expect(fn('extensionItemAction')).toHaveBeenLastCalledWith({ action: 'delete', workspaceId: 'ws', itemId: 'itm_000001' })
    expect(fn('fsDelete')).not.toHaveBeenCalled()
  })

  it('a thing picked among plain files is left alone; the files are deleted', async () => {
    await render()
    await click(find(`[data-filepath="${UNFILED_BOARD}"]`), { metaKey: true })
    await click(find('[data-filepath="/repo/README.md"]'), { metaKey: true })
    await key('Delete')
    expect(fn('fsDelete')).toHaveBeenCalledTimes(1)
    expect(fn('fsDelete')).toHaveBeenCalledWith('/repo/README.md', 'ws')
  })
})

// Requirement: REQ-004: When file timestamps are enabled, Files shall describe the backing content timestamp for named items.
test('T-I-0.1.09 the clock reveals timestamps for Unfiled and filed named items', async () => {
  const modified = new Date('2026-12-18T14:35:00Z')
  vi.mocked(window.electronAPI.fsItemModifiedTimes).mockImplementation(async (_root, targets) => targets.map(() => +modified))
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(modified)
  await render()
  const user = userEvent.setup()
  const toggle = screen.getByRole('button', { name: 'Show last-updated times' })
  const item = screen.getByRole('treeitem', { name: 'Q4 planning' })
  const artifact = screen.getByRole('treeitem', { name: 'Vendor comparison' })
  expect(item).not.toHaveAccessibleDescription(expect.stringContaining('Last updated'))
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await user.click(screen.getByRole('treeitem', { name: 'planning' }))
  await user.click(screen.getByRole('treeitem', { name: 'docs' }))

  await waitFor(() => expect(item).toHaveAccessibleDescription(`Last updated ${date}`))
  expect(artifact).toHaveAccessibleDescription(`Last updated ${date}`)
  await waitFor(() => expect(screen.getByRole('treeitem', { name: 'Launch wall' })).toHaveAccessibleDescription(`Last updated ${date}`))

  await waitFor(() => expect(screen.getByRole('treeitem', { name: 'Q3 revenue' })).toHaveAccessibleDescription(`Last updated ${date}`))
  expect(fn('fsItemModifiedTimes')).toHaveBeenCalledWith('/repo', expect.arrayContaining([
    { path: '/repo/docs/q3-revenue/artifact.jsx', kind: 'artifact' },
  ]), 'ws')

  items = items.map(entry => entry.id === 'itm_000001' ? { ...entry, missing: true } : entry)
  await act(async () => {
    for (const listener of itemListeners) listener({ workspaceId: 'ws', itemId: 'itm_000001', kind: 'changed' })
  })
  await waitFor(() => expect(item).not.toHaveAccessibleDescription(expect.stringContaining('Last updated')))

  await user.click(toggle)
  expect(artifact).not.toHaveAccessibleDescription(expect.stringContaining('Last updated'))
})
