// @vitest-environment jsdom
// Changes shows a filed artifact or extension item as one entry: a click opens
// it; its menu shows its changed files on request, and stages, unstages or
// discards all of them at once.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ snapshot: {} as Record<string, unknown>, refresh: vi.fn(), openThing: vi.fn(async () => 'panel') }))
vi.mock('../stores/gitStatusStore', () => ({
  useGitStatusSnapshot: () => h.snapshot,
  gitStatusStore: { refresh: h.refresh },
  workspaceIdForRoot: () => 'ws',
}))
vi.mock(import('../stores/useWorktrees'), () => ({ useWorktrees: () => [] }))
vi.mock(import('../nav/openThing'), () => ({ openThing: h.openThing, openThingAt: vi.fn() }))
vi.mock(import('./ThingIcon'), () => ({ ThingIcon: () => <span data-thing-icon /> }))

import type { NativeContextMenuItem } from '../../shared/electron-api'
import type { ExtensionItemView } from '../../shared/extensionData'
import { useAppStore } from '../stores/appStore'
import { resetArtifactLists } from '../artifacts/artifactList'
import { resetExtensionItemLists } from '../extensions/extensionItemList'
import { SourceControlView } from './SourceControlView'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const BOARD: ExtensionItemView = { id: 'itm_000001', name: 'Launch wall', kind: 'board', extension: 'sticky-notes', savedIn: 'folder',
  path: 'planning/launch-wall', archived: false, missing: false, readOnly: null }
const api = {
  showContextMenu: vi.fn<(items: NativeContextMenuItem[]) => Promise<string | null>>(),
  gitFindRepos: vi.fn(async () => ['/repo']),
  gitLog: vi.fn(async () => []),
  gitStage: vi.fn(async () => {}), gitUnstage: vi.fn(async () => {}), gitDiscardFile: vi.fn(async () => {}),
  gitBranchList: vi.fn(async () => ({ branches: [] })),
  extensionItems: vi.fn(async () => [BOARD]), onExtensionItemsChanged: () => () => {},
  artifactList: vi.fn(async () => []), onArtifactChanged: () => () => {},
}
const file = (path: string, index: string, working_dir: string) => ({ path, index, working_dir })
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const all = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)]
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
async function draw(files: Array<ReturnType<typeof file>>) {
  h.snapshot = { isRepo: true, statusFiles: files, branch: 'main', ahead: 0, behind: 0 }
  await act(async () => { root.render(<SourceControlView rootPath="/repo" />) })
  await flush(); await flush()
}
const rightClick = (element: Element, choice: string | null) => act(async () => {
  api.showContextMenu.mockResolvedValueOnce(choice)
  element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await new Promise(resolve => setTimeout(resolve, 0))
})
/** A section's header text: its title and its count. */
const sectionHeader = (title: string) => all('div.select-none').find(div => div.textContent?.startsWith(title))
const BOARD_FILES = [
  file('planning/launch-wall/item.yaml', ' ', 'M'),
  file('planning/launch-wall/records/note_8f2a1c.md', ' ', 'M'),
  file('planning/launch-wall/records/note_91c3d0.md', ' ', 'M'),
]

beforeEach(() => {
  vi.clearAllMocks()
  resetArtifactLists(); resetExtensionItemLists()
  api.showContextMenu.mockResolvedValue(null)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'ws', rootPath: '/repo', panels: {}, color: '' }], createDiffEditor: vi.fn() } as never)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('a filed item in Changes', () => {
  it('is one entry with its name and folder; the other files stay as they were', async () => {
    await draw([file('README.md', ' ', 'M'), ...BOARD_FILES])
    const rows = all('[data-change-row], [data-change-thing]')
    expect(rows.map(row => row.dataset.changeThing ?? row.dataset.changeRow)).toEqual(['README.md', 'itm_000001'])
    const entry = $('[data-change-thing="itm_000001"]')!
    expect(entry.querySelector('[data-change-thing-name]')!.textContent).toBe('Launch wall')
    expect(entry.textContent).toContain('planning')
    expect(entry.textContent?.startsWith('M')).toBe(true)
    expect(sectionHeader('Changes')!.textContent).toBe('Changes2')
  })

  it('a click opens the item itself, not a diff', async () => {
    await draw(BOARD_FILES)
    await act(async () => { $('[data-change-thing="itm_000001"]')!.click() })
    expect(h.openThing).toHaveBeenCalledWith('ws', expect.objectContaining({ id: 'itm_000001' }), 'auto')
    expect((useAppStore.getState() as unknown as { createDiffEditor: ReturnType<typeof vi.fn> }).createDiffEditor).not.toHaveBeenCalled()
  })

  it('Show contents lists its changed files under it, each opening its diff; Hide contents folds them', async () => {
    await draw(BOARD_FILES)
    expect(all('[data-change-in-thing]')).toHaveLength(0)
    await rightClick($('[data-change-thing="itm_000001"]')!, 'show-contents')
    expect(api.showContextMenu.mock.calls.at(-1)![0].map(item => item.id)).toEqual(['open', 'show-contents', undefined, 'stage', 'discard'])
    expect(all('[data-change-in-thing]').map(row => row.dataset.changeRow)).toEqual(BOARD_FILES.map(f => f.path))
    await act(async () => { all('[data-change-in-thing]')[1].click() })
    expect((useAppStore.getState() as unknown as { createDiffEditor: ReturnType<typeof vi.fn> }).createDiffEditor)
      .toHaveBeenCalledWith('ws', '/repo/planning/launch-wall/records/note_8f2a1c.md', 'working')
    await rightClick($('[data-change-thing="itm_000001"]')!, 'hide-contents')
    expect(all('[data-change-in-thing]')).toHaveLength(0)
  })

  it('Stage stages every changed file of it', async () => {
    await draw(BOARD_FILES)
    await rightClick($('[data-change-thing="itm_000001"]')!, 'stage')
    expect(api.gitStage.mock.calls.map(call => (call as unknown[])[1])).toEqual(BOARD_FILES.map(f => f.path))
  })

  it('a staged item unstages as one', async () => {
    await draw(BOARD_FILES.map(f => file(f.path, 'A', ' ')))
    await rightClick($('[data-change-thing="itm_000001"]')!, 'unstage')
    expect(api.gitUnstage).toHaveBeenCalledTimes(3)
  })

  it('Discard asks once, naming the item, and discards all its files; cancelling discards nothing', async () => {
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await draw(BOARD_FILES)
    await rightClick($('[data-change-thing="itm_000001"]')!, 'discard')
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Launch wall'))
    expect(api.gitDiscardFile).not.toHaveBeenCalled()
    await rightClick($('[data-change-thing="itm_000001"]')!, 'discard')
    expect(api.gitDiscardFile).toHaveBeenCalledTimes(3)
  })

  it('a newly filed item is untracked: one entry, marked ?, staged as one', async () => {
    await draw([file('planning/launch-wall/item.yaml', '?', '?'), file('planning/launch-wall/README.md', '?', '?')])
    // Untracked starts folded, with one entry for the item; open it.
    expect(sectionHeader('Untracked')!.textContent).toBe('Untracked1')
    await act(async () => { sectionHeader('Untracked')!.click() })
    const row = $('[data-change-thing="itm_000001"]')!
    expect(row.textContent?.startsWith('?')).toBe(true)
    await rightClick(row, 'stage')
    expect(api.gitStage).toHaveBeenCalledTimes(2)
  })
})
