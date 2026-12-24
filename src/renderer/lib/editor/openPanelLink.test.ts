// The window's half of a link clicked in an extension panel (Panel Links
// REQ-003, REQ-004, REQ-006; panel-links §4.1).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const REMOTE_ROOT = 'cooperate-runtime://srv_a1/srv/proj'
const store = vi.hoisted(() => ({
  createBrowser: vi.fn(() => 'browser-1'),
  workspaces: [
    { id: 'ws', rootPath: '/ws/root' },
    { id: 'remote', rootPath: 'cooperate-runtime://srv_a1/srv/proj' },
    { id: 'folderless', rootPath: '' },
  ],
}))
vi.mock('../../stores/appStore', () => ({ useAppStore: { getState: () => store } }))
const revealPanel = vi.hoisted(() => vi.fn(async () => true))
vi.mock(import('../workspace/panelReveal'), () => ({ revealPanel }))
const placement = vi.hoisted(() => ({ value: undefined as unknown, asked: [] as unknown[][] }))
vi.mock('../../workspaceSearch/pinnedPlacement', () => ({ linkTargetPlacement: (...args: unknown[]) => { placement.asked.push(args); return placement.value } }))
const openTarget = vi.hoisted(() => vi.fn(async () => 'opened' as 'opened' | 'missing'))
vi.mock(import('./openMarkdownLink'), () => ({ openMarkdownLinkTarget: openTarget }))

const fsHomeDirectory = vi.fn(async (_rootPath: string): Promise<string | undefined> => '/Users/dev')

import { openPanelLink } from './openPanelLink'

beforeEach(() => {
  store.createBrowser.mockClear()
  revealPanel.mockClear()
  openTarget.mockClear()
  openTarget.mockResolvedValue('opened')
  placement.value = undefined
  placement.asked = []
  fsHomeDirectory.mockReset().mockImplementation(async rootPath => rootPath.startsWith('cooperate-runtime://') ? '/home/dev' : '/Users/dev')
  vi.stubGlobal('window', { electronAPI: { fsHomeDirectory } })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('openPanelLink — web links', () => {
  it('T-U-016 opens a new browser panel of the user\'s own, placed beside the link\'s panel, and shows it', async () => {
    placement.value = { target: 'canvas', canvasPanelId: 'c1', position: { x: 1380, y: 300 } }
    await expect(openPanelLink('ws', 'https://acme.com/pricing', 'board-panel')).resolves.toEqual({ ok: true, panelId: 'browser-1' })
    expect(placement.asked).toEqual([['ws', 'board-panel', 'browser']])
    expect(store.createBrowser).toHaveBeenCalledWith('ws', 'https://acme.com/pricing', undefined, { target: 'canvas', canvasPanelId: 'c1', position: { x: 1380, y: 300 } })
    expect(revealPanel).toHaveBeenCalledWith('ws', 'browser-1', { retry: true })
  })

  it('T-U-016 opens it as a new tab when there is no canvas, and a second click opens a second panel', async () => {
    await openPanelLink('ws', 'https://acme.com')
    await openPanelLink('ws', 'https://acme.com')
    expect(store.createBrowser.mock.calls).toEqual([
      ['ws', 'https://acme.com', undefined, { target: 'dock', zone: 'center' }],
      ['ws', 'https://acme.com', undefined, { target: 'dock', zone: 'center' }],
    ])
  })
})

describe('openPanelLink — paths', () => {
  it('T-U-017 resolves a path from the workspace root first, then as written, keeping the jump', async () => {
    await expect(openPanelLink('ws', '/docs/spec.md#L40', 'board-panel')).resolves.toEqual({ ok: true })
    expect(openTarget).toHaveBeenLastCalledWith('ws', ['/ws/root/docs/spec.md', '/docs/spec.md'], { line: 40 }, undefined, 'board-panel')
    await openPanelLink('ws', 'docs/spec.md#setup')
    expect(openTarget).toHaveBeenLastCalledWith('ws', ['/ws/root/docs/spec.md'], { heading: 'setup' }, undefined, undefined)
    await openPanelLink('ws', 'docs/My%20Notes.md')
    expect(openTarget).toHaveBeenLastCalledWith('ws', ['/ws/root/docs/My Notes.md'], undefined, undefined, undefined)
    expect(fsHomeDirectory).not.toHaveBeenCalled()
  })

  it('T-U-017 ~ is the home folder of this computer for a local workspace', async () => {
    await expect(openPanelLink('ws', '~/Desktop/brief.pdf')).resolves.toEqual({ ok: true })
    expect(fsHomeDirectory).toHaveBeenCalledWith('/ws/root')
    expect(openTarget).toHaveBeenLastCalledWith('ws', ['/ws/root/Users/dev/Desktop/brief.pdf', '/Users/dev/Desktop/brief.pdf'], undefined, undefined, undefined)
  })

  it('T-U-017 ~ is the remote computer\'s home folder for a remote workspace, and stays on that computer', async () => {
    await expect(openPanelLink('remote', '~/notes/a.md#L2')).resolves.toEqual({ ok: true })
    expect(fsHomeDirectory).toHaveBeenCalledWith(REMOTE_ROOT)
    expect(openTarget).toHaveBeenLastCalledWith('remote',
      ['cooperate-runtime://srv_a1/srv/proj/home/dev/notes/a.md', 'cooperate-runtime://srv_a1/home/dev/notes/a.md'], { line: 2 }, undefined, undefined)
  })

  it('T-U-018 a home folder that cannot be found answers not-found and opens nothing', async () => {
    fsHomeDirectory.mockResolvedValueOnce(undefined)
    await expect(openPanelLink('ws', '~/a.md')).resolves.toEqual({ ok: false, code: 'not-found' })
    fsHomeDirectory.mockRejectedValueOnce(new Error('runtime offline'))
    await expect(openPanelLink('remote', '~')).resolves.toEqual({ ok: false, code: 'not-found' })
    expect(openTarget).not.toHaveBeenCalled()
  })

  it('T-U-018 says when no file or folder is there', async () => {
    openTarget.mockResolvedValue('missing')
    await expect(openPanelLink('ws', 'nope.md')).resolves.toEqual({ ok: false, code: 'not-found' })
  })
})

describe('openPanelLink — refusals', () => {
  it('T-U-018 refuses what is not a web link or a path, and a workspace with no folder', async () => {
    await expect(openPanelLink('ws', 'javascript:alert(1)')).resolves.toEqual({ ok: false, code: 'bad-link' })
    await expect(openPanelLink('ws', 'cooperate:board/b1')).resolves.toEqual({ ok: false, code: 'bad-link' })
    await expect(openPanelLink('ws', undefined)).resolves.toEqual({ ok: false, code: 'bad-link' })
    await expect(openPanelLink('folderless', 'a.md')).resolves.toEqual({ ok: false, code: 'no-workspace' })
    await expect(openPanelLink('unknown-workspace', 'a.md')).resolves.toEqual({ ok: false, code: 'no-workspace' })
    expect(openTarget).not.toHaveBeenCalled()
    expect(store.createBrowser).not.toHaveBeenCalled()
  })
})
