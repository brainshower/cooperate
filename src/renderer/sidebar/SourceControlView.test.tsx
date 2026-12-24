// @vitest-environment jsdom
// Navigation Consolidation, phase 3: the Changes rows' hover
// buttons, the branch menu's New branch… / Delete branch… and remote list,
// the ⋯ menu's Refresh and Worktrees, and a row's Open changes.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'

const h = vi.hoisted(() => ({ snapshot: {} as Record<string, unknown>, refresh: vi.fn(), openFiles: vi.fn(), worktrees: [] as unknown[] }))
vi.mock('../stores/gitStatusStore', () => ({
  useGitStatusSnapshot: () => h.snapshot,
  gitStatusStore: { refresh: h.refresh },
  workspaceIdForRoot: () => 'ws',
}))
vi.mock('../stores/useWorktrees', () => ({ useWorktrees: () => h.worktrees }))
vi.mock('./openExplorerFiles', () => ({ openExplorerFiles: h.openFiles }))

import type { NativeContextMenuItem } from '../../shared/electron-api'
import { useAppStore } from '../stores/appStore'
import { SourceControlView } from './SourceControlView'
import { enqueueWorkspaceSync } from '../lib/workspace/workspaceSync'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const createDiffEditor = vi.fn()
const branches = [
  { name: 'main', current: true, isRemote: false },
  { name: 'feature', current: false, isRemote: false },
  { name: 'remotes/origin/release', current: false, isRemote: true },
]
const api = {
  showContextMenu: vi.fn<(items: NativeContextMenuItem[]) => Promise<string | null>>(),
  gitFindRepos: vi.fn(async () => ['/repo']),
  gitLog: vi.fn(async () => [{ hash: 'abcdef1234', message: 'init', author_name: 'me', date: new Date().toISOString() }]),
  gitStage: vi.fn(async () => {}), gitUnstage: vi.fn(async () => {}), gitDiscardFile: vi.fn(async () => {}),
  gitBranchList: vi.fn(async () => ({ branches })),
  gitBranchCreate: vi.fn(async () => {}), gitBranchDelete: vi.fn(async () => {}), gitCheckout: vi.fn(async () => {}),
}
const file = (path: string, index: string, working_dir: string) => ({ path, index, working_dir })
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const press = async (el: Element | null) => { await act(async () => { (el as HTMLElement).click() }); await flush() }
const inRow = (path: string, label: string) => $(`[data-change-row="${path}"]`)!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
async function draw(files = [file('a.ts', ' ', 'M'), file('b.ts', 'M', ' ')]) {
  h.snapshot = { isRepo: true, statusFiles: files, branch: 'main', ahead: 0, behind: 0 }
  await act(async () => { root.render(<SourceControlView rootPath="/repo" />) })
  await flush()
}
const rightClick = async (selector: string) => act(async () => { $(selector)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); await new Promise(r => setTimeout(r, 0)) })
const moreMenu = async (id: string) => { api.showContextMenu.mockResolvedValueOnce(id); await press($('[data-changes-menu]')) }
async function openBranches() { await press($('[data-changes-branch]')) }
const setInput = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  vi.clearAllMocks()
  h.worktrees = []
  api.showContextMenu.mockResolvedValue(null)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  useAppStore.setState({ selectedWorkspaceId: 'ws', createDiffEditor } as never)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

test('waits for workspace registration before discovering repos', async () => {
  let registered!: () => void
  const registration = new Promise<void>(resolve => { registered = resolve })
  const sync = enqueueWorkspaceSync('test registration', () => registration)
  try {
    await draw()
    expect(api.gitFindRepos).not.toHaveBeenCalled()
  } finally {
    await act(async () => { registered(); await sync })
  }
  expect(api.gitFindRepos).toHaveBeenCalledWith('/repo', undefined, 'ws')
})

describe('row buttons on hover', () => {
  it('a changed row has Stage and Discard; a staged row has only Unstage', async () => {
    await draw()
    expect(inRow('a.ts', 'Stage file')).not.toBeNull()
    expect(inRow('a.ts', 'Discard changes')).not.toBeNull()
    expect(inRow('a.ts', 'Unstage file')).toBeNull()
    expect(inRow('b.ts', 'Unstage file')).not.toBeNull()
    expect(inRow('b.ts', 'Stage file')).toBeNull()
    expect(inRow('b.ts', 'Discard changes')).toBeNull()
  })

  it('the buttons are hidden until the row is hovered or has keyboard focus within', async () => {
    await draw()
    const row = $('[data-change-row="a.ts"]')!
    expect(row.className.split(' ')).toContain('group')
    const box = inRow('a.ts', 'Stage file')!.closest('div.hidden')!
    expect(box.className.split(' ')).toStrictEqual(expect.arrayContaining(['hidden', 'group-hover:flex', 'group-focus-within:flex']))
    expect(row.contains(box)).toBe(true)
  })

  it('Stage stages the file without opening it; Unstage unstages', async () => {
    await draw()
    await press(inRow('a.ts', 'Stage file'))
    expect(api.gitStage).toHaveBeenCalledWith('/repo', 'a.ts', 'ws')
    await press(inRow('b.ts', 'Unstage file'))
    expect(api.gitUnstage).toHaveBeenCalledWith('/repo', 'b.ts', 'ws')
    // The click belongs to the button, not the row (which opens the diff).
    expect(createDiffEditor).not.toHaveBeenCalled()
    expect(h.refresh).toHaveBeenCalled()
  })

  it('Discard asks first: cancelling changes nothing; confirming discards', async () => {
    await draw()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await press(inRow('a.ts', 'Discard changes'))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][0]).toContain('a.ts')
    expect(api.gitDiscardFile).not.toHaveBeenCalled()
    expect(api.gitStage).not.toHaveBeenCalled()
    await press(inRow('a.ts', 'Discard changes'))
    expect(api.gitDiscardFile).toHaveBeenCalledWith('/repo', 'a.ts', 'ws')
    expect(createDiffEditor).not.toHaveBeenCalled()
    confirm.mockRestore()
  })

  it('a failed discard shows the error inline and keeps the row', async () => {
    api.gitDiscardFile.mockRejectedValueOnce(new Error('index.lock exists'))
    await draw()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    await press(inRow('a.ts', 'Discard changes'))
    expect(host.textContent).toContain('index.lock exists')
    expect($('[data-change-row="a.ts"]')).not.toBeNull()
    confirm.mockRestore()
  })
})

describe('branch menu', () => {
  it('lists local and remote branches', async () => {
    await draw()
    await openBranches()
    const picker = $('[data-branch-picker]')!
    expect(api.gitBranchList).toHaveBeenCalledWith('/repo', 'ws')
    expect(picker.textContent).toContain('main')
    expect(picker.textContent).toContain('feature')
    expect(picker.textContent).toContain('Remote')
    expect(picker.textContent).toContain('origin/release')
  })

  it('switching to a remote branch checks out its local name and closes the menu', async () => {
    await draw()
    await openBranches()
    const remote = [...$('[data-branch-picker]')!.querySelectorAll<HTMLElement>('div')].find(el => el.textContent === 'origin/release')!
    await press(remote)
    expect(api.gitCheckout).toHaveBeenCalledWith('/repo', 'release', 'ws')
    expect($('[data-branch-picker]')).toBeNull()
  })

  it('New branch… creates the typed branch and closes the menu', async () => {
    await draw()
    await openBranches()
    await press($('[data-branch-picker] button[aria-label="New branch"]'))
    const input = $<HTMLInputElement>('[data-branch-picker] input[placeholder="New branch name..."]')!
    setInput(input, '  topic/x  ')
    await press($('[data-branch-picker] button[aria-label="Create branch"]'))
    expect(api.gitBranchCreate).toHaveBeenCalledWith('/repo', 'topic/x', undefined, 'ws')
    expect($('[data-branch-picker]')).toBeNull()
  })

  it('New branch… with a blank name creates nothing; Cancel goes back to the list', async () => {
    await draw()
    await openBranches()
    await press($('[data-branch-picker] button[aria-label="New branch"]'))
    setInput($<HTMLInputElement>('[data-branch-picker] input[placeholder="New branch name..."]')!, '   ')
    await press($('[data-branch-picker] button[aria-label="Create branch"]'))
    expect(api.gitBranchCreate).not.toHaveBeenCalled()
    await press($('[data-branch-picker] button[aria-label="Cancel"]'))
    expect($('[data-branch-picker] input[placeholder="Filter branches..."]')).not.toBeNull()
  })

  it('a failed create shows the error and keeps the menu open', async () => {
    api.gitBranchCreate.mockRejectedValueOnce(new Error('already exists'))
    await draw()
    await openBranches()
    await press($('[data-branch-picker] button[aria-label="New branch"]'))
    setInput($<HTMLInputElement>('[data-branch-picker] input[placeholder="New branch name..."]')!, 'feature')
    await press($('[data-branch-picker] button[aria-label="Create branch"]'))
    expect($('[data-branch-picker]')!.textContent).toContain('already exists')
  })

  it('Delete branch… deletes that branch without switching to it; the current branch has no Delete', async () => {
    await draw()
    await openBranches()
    const deletes = [...$('[data-branch-picker]')!.querySelectorAll<HTMLButtonElement>('button[aria-label="Delete branch"]')]
    // Only "feature": not the current branch, and not remote branches.
    expect(deletes).toHaveLength(1)
    await press(deletes[0])
    expect(api.gitBranchDelete).toHaveBeenCalledWith('/repo', 'feature', undefined, 'ws')
    expect(api.gitCheckout).not.toHaveBeenCalled()
    // The list is reloaded after a delete.
    expect(api.gitBranchList).toHaveBeenCalledTimes(2)
  })

  it('a failed delete shows the error in the menu', async () => {
    api.gitBranchDelete.mockRejectedValueOnce(new Error('not fully merged'))
    await draw()
    await openBranches()
    await press($('[data-branch-picker] button[aria-label="Delete branch"]'))
    expect($('[data-branch-picker]')!.textContent).toContain('not fully merged')
  })

  it('Delete branch shows on keyboard focus as well as hover, and branch rows can take focus', async () => {
    await draw()
    await openBranches()
    const del = $('[data-branch-picker] button[aria-label="Delete branch"]')!
    expect(del.className.split(' ')).toStrictEqual(expect.arrayContaining(['hidden', 'group-hover:block', 'group-focus-within:block']))
    const branchRow = del.closest('[data-branch-row]') as HTMLElement
    expect(branchRow.tabIndex).toBe(0)
    expect(branchRow.getAttribute('role')).toBe('button')
  })
})

describe('⋯ menu: Refresh and Worktrees', () => {
  it('Refresh refreshes the git status and reloads the commit log', async () => {
    await draw()
    h.refresh.mockClear(); api.gitLog.mockClear()
    await moreMenu('refresh')
    expect(h.refresh).toHaveBeenCalledWith('/repo')
    expect(api.gitLog).toHaveBeenCalledWith('/repo', 30, 'ws')
  })

  it('a failed log reload on Refresh does not crash the view', async () => {
    await draw()
    api.gitLog.mockRejectedValueOnce(new Error('git missing'))
    await moreMenu('refresh')
    expect($('[data-change-row="a.ts"]')).not.toBeNull()
  })

  it('Worktrees opens the worktree list', async () => {
    h.worktrees = [
      { path: '/repo', branch: 'main', label: 'main', isCurrent: true, isOrphan: false },
      { path: '/wt/feature', branch: 'feature', label: 'feature-wt', isCurrent: false, isOrphan: false },
      { path: '/wt/gone', branch: 'gone', label: 'gone-wt', isCurrent: false, isOrphan: true },
    ]
    await draw()
    const group = $('[data-changes-group="worktrees"]')!
    expect(group.textContent).not.toContain('feature-wt')
    await moreMenu('worktrees')
    expect(group.textContent).toContain('feature-wt')
    expect(group.textContent).toContain('main')
    // Orphaned worktrees are not listed.
    expect(group.textContent).not.toContain('gone-wt')
  })

  it('Worktrees with no worktrees does nothing and does not crash', async () => {
    await draw()
    await moreMenu('worktrees')
    expect($('[data-changes-group="worktrees"]')).toBeNull()
    expect($('[data-change-row="a.ts"]')).not.toBeNull()
  })
})

describe('row menu: Open changes', () => {
  it('opens the working-tree diff for a changed row', async () => {
    await draw()
    api.showContextMenu.mockResolvedValueOnce('open-changes')
    await rightClick('[data-change-row="a.ts"]')
    expect(createDiffEditor).toHaveBeenCalledWith('ws', '/repo/a.ts', 'working')
  })

  it('opens the staged diff for a staged row', async () => {
    await draw()
    api.showContextMenu.mockResolvedValueOnce('open-changes')
    await rightClick('[data-change-row="b.ts"]')
    expect(createDiffEditor).toHaveBeenCalledWith('ws', '/repo/b.ts', 'staged')
  })

  it('a dismissed row menu opens nothing', async () => {
    await draw()
    api.showContextMenu.mockResolvedValueOnce(null)
    await rightClick('[data-change-row="a.ts"]')
    expect(createDiffEditor).not.toHaveBeenCalled()
    expect(h.openFiles).not.toHaveBeenCalled()
  })
})
