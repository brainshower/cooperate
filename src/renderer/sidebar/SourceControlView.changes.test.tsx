// @vitest-environment jsdom
// Navigation Consolidation phase 3 step 5: the Changes section's branch
// button, ⋯ menu and row menus.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'

const h = vi.hoisted(() => ({ snapshot: {} as Record<string, unknown>, refresh: vi.fn(), openFiles: vi.fn() }))
vi.mock('../stores/gitStatusStore', () => ({
  useGitStatusSnapshot: () => h.snapshot,
  gitStatusStore: { refresh: h.refresh },
  workspaceIdForRoot: () => 'ws',
}))
vi.mock('../stores/useWorktrees', () => ({ useWorktrees: () => [] }))
vi.mock('./openExplorerFiles', () => ({ openExplorerFiles: h.openFiles }))

import type { NativeContextMenuItem } from '../../shared/electron-api'
import { useAppStore } from '../stores/appStore'
import { SourceControlView } from './SourceControlView'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const api = {
  showContextMenu: vi.fn<(items: NativeContextMenuItem[]) => Promise<string | null>>(),
  gitFindRepos: vi.fn(async () => ['/repo']),
  gitLog: vi.fn(async () => [{ hash: 'abcdef1234', message: 'init', author_name: 'me', date: new Date().toISOString() }]),
  gitStage: vi.fn(async () => {}), gitUnstage: vi.fn(async () => {}), gitDiscardFile: vi.fn(async () => {}),
  gitPull: vi.fn(async () => {}), gitPush: vi.fn(async () => {}), gitFetch: vi.fn(async () => {}),
  gitStash: vi.fn(async () => {}), gitStashPop: vi.fn(async () => {}), gitBranchList: vi.fn(async () => ({ branches: [{ name: 'main', current: true, isRemote: false }] })),
}
const file = (path: string, index: string, working_dir: string) => ({ path, index, working_dir })
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
async function draw(files = [file('a.ts', ' ', 'M'), file('b.ts', 'M', ' '), file('new.ts', '?', '?')], current: string | null = 'main') {
  h.snapshot = { isRepo: true, statusFiles: files, branch: current, ahead: 1, behind: 0 }
  await act(async () => { root.render(<SourceControlView rootPath="/repo" />) })
  await flush()
}
const rightClick = async (selector: string) => act(async () => { $(selector)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); await new Promise(r => setTimeout(r, 0)) })

beforeEach(() => {
  vi.clearAllMocks()
  api.showContextMenu.mockResolvedValue(null)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  useAppStore.setState({ selectedWorkspaceId: 'ws', createDiffEditor: vi.fn() } as never)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('branch button', () => {
  it('shows the branch and ahead count, and opens the branch list', async () => {
    await draw()
    const button = $('[data-changes-branch]')!
    expect(button.textContent).toContain('main')
    expect(button.textContent).toContain('↑1')
    expect($('[data-branch-picker]')).toBeNull()
    await act(async () => { button.click() })
    await flush()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect($('[data-branch-picker]')!.textContent).toContain('main')
  })

  it('a detached HEAD shows the short commit', async () => {
    await draw(undefined, 'HEAD')
    expect($('[data-changes-branch]')!.textContent).toContain('abcdef1')
  })
})

describe('⋯ menu', () => {
  it('runs each action', async () => {
    await draw()
    for (const [id, call] of [['pull', api.gitPull], ['push', api.gitPush], ['fetch', api.gitFetch], ['stash', api.gitStash], ['stash-pop', api.gitStashPop]] as const) {
      api.showContextMenu.mockResolvedValueOnce(id)
      await act(async () => { $<HTMLButtonElement>('[data-changes-menu]')!.click() })
      await flush()
      expect(call).toHaveBeenCalled()
    }
  })

  it('Stage all stages changed and untracked files; Unstage all unstages staged ones', async () => {
    await draw()
    api.showContextMenu.mockResolvedValueOnce('stage-all')
    await act(async () => { $<HTMLButtonElement>('[data-changes-menu]')!.click() })
    await flush()
    expect(api.gitStage.mock.calls.map(call => (call as unknown[])[1])).toStrictEqual(['a.ts', 'new.ts'])
    api.showContextMenu.mockResolvedValueOnce('unstage-all')
    await act(async () => { $<HTMLButtonElement>('[data-changes-menu]')!.click() })
    await flush()
    expect(api.gitUnstage.mock.calls.map(call => (call as unknown[])[1])).toStrictEqual(['b.ts'])
  })

  it('Commit log opens that list', async () => {
    await draw()
    expect($('[data-changes-group="commit-log"]')!.textContent).not.toContain('init')
    api.showContextMenu.mockResolvedValueOnce('commit-log')
    await act(async () => { $<HTMLButtonElement>('[data-changes-menu]')!.click() })
    await flush()
    expect($('[data-changes-group="commit-log"]')!.textContent).toContain('init')
  })

  it('a failed push shows the error inline, and it can be dismissed', async () => {
    api.gitPush.mockRejectedValueOnce(new Error('rejected: non-fast-forward'))
    await draw()
    api.showContextMenu.mockResolvedValueOnce('push')
    await act(async () => { $<HTMLButtonElement>('[data-changes-menu]')!.click() })
    await flush()
    const dismiss = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!
    expect(dismiss).not.toBeNull()
    const banner = dismiss.parentElement!.parentElement!.textContent!
    expect(banner.length).toBeGreaterThan(5)
    await act(async () => { dismiss.click() })
    expect(host.querySelector('button[aria-label="Dismiss"]')).toBeNull()
  })
})

describe('row menu', () => {
  it('offers the items for each kind of row', async () => {
    await draw()
    await rightClick('[data-change-row="a.ts"]')
    await rightClick('[data-change-row="b.ts"]')
    const menus = api.showContextMenu.mock.calls.map(call => call[0].filter(item => item.type !== 'separator').map(item => item.id))
    expect(menus).toStrictEqual([['open', 'open-changes', 'stage', 'discard'], ['open', 'open-changes', 'unstage']])
  })

  it('Open opens the file where things open; Stage stages it', async () => {
    await draw()
    api.showContextMenu.mockResolvedValueOnce('open')
    await rightClick('[data-change-row="a.ts"]')
    expect(h.openFiles).toHaveBeenCalledWith('ws', ['/repo/a.ts'], 'auto')
    api.showContextMenu.mockResolvedValueOnce('stage')
    await rightClick('[data-change-row="a.ts"]')
    expect(api.gitStage).toHaveBeenCalledWith('/repo', 'a.ts', 'ws')
  })

  it('Discard asks first: cancelling keeps the change, confirming discards it', async () => {
    await draw()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    api.showContextMenu.mockResolvedValue('discard')
    await rightClick('[data-change-row="a.ts"]')
    expect(api.gitDiscardFile).not.toHaveBeenCalled()
    await rightClick('[data-change-row="a.ts"]')
    expect(confirm.mock.calls[0][0]).toContain('a.ts')
    expect(api.gitDiscardFile).toHaveBeenCalledWith('/repo', 'a.ts', 'ws')
    confirm.mockRestore()
  })

  it('Shift-F10 opens the row menu from the keyboard', async () => {
    await draw()
    await act(async () => { $('[data-change-row="b.ts"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })) })
    expect(api.showContextMenu).toHaveBeenCalledTimes(1)
  })
})

test('several repos: each has its own branch button', async () => {
  api.gitFindRepos.mockResolvedValueOnce(['/repo/one', '/repo/two'])
  await draw()
  expect(host.querySelectorAll('[data-changes-branch]')).toHaveLength(2)
})
