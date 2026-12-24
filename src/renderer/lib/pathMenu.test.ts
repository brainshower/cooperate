// @vitest-environment jsdom
// Test Plan: remote-works-like-local §4.7.1
import { describe, expect, it, vi } from 'vitest'
import { formatLocator } from '../../shared/runtimeLocator'
import { createPathMenu, folderChain, titlePathLabel } from './pathMenu'

describe('title path menu', () => {
  it('T-U-007 lists the file through home or the root on POSIX and Windows', () => {
    expect(folderChain('/home/alex/project/a.md', '/home/alex')).toStrictEqual([
      { label: 'a.md', path: '/home/alex/project/a.md' },
      { label: 'project', path: '/home/alex/project' },
      { label: 'Home', path: '/home/alex' },
    ])
    expect(folderChain('/tmp/project/a.md', '/home/alex').map(entry => entry.path)).toStrictEqual([
      '/tmp/project/a.md', '/tmp/project', '/tmp', '/',
    ])
    expect(folderChain('C:\\Users\\Alex\\a.md', 'c:/users/alex').map(entry => entry.path)).toStrictEqual([
      'C:\\Users\\Alex\\a.md', 'C:\\Users\\Alex',
    ])
    expect(folderChain('D:\\docs\\a.md', 'C:\\Users\\Alex').at(-1)?.path).toBe('D:\\')
    expect(titlePathLabel('/home/alex/project/a.md', '/home/alex')).toBe('~/project/a.md')
  })

  it('T-U-008 remote locators omit local actions and Navigator stays disabled outside its own root', () => {
    const locator = formatLocator({ runtimeId: 'remote-1', path: '/work/a.md' })
    const options = { locator, host: window, includeChain: true }
    const inRoot = createPathMenu({ ...options, root: formatLocator({ runtimeId: 'remote-1', path: '/work' }) })
    expect(inRoot.items.map(item => item.id)).toStrictEqual(['path:navigator', 'path:download', 'path:copy'])
    expect(inRoot.items[0].enabled).toBe(true)
    expect(createPathMenu({ ...options, root: '/work' }).items[0].enabled).toBe(false)
    const outside = createPathMenu({ locator: '/work-extra/a.md', root: '/work', host: window })
    expect(outside.items.map(({ id, enabled }) => [id, enabled])).toStrictEqual([
      ['path:navigator', false], ['path:reveal', undefined], ['path:copy', undefined],
    ])
  })

  it('T-I-23.4.31 a file on another computer has Download… in Reveal\u2019s slot; a folder (a terminal\u2019s) and a local file have none (REQ-041)', async () => {
    const locator = formatLocator({ runtimeId: 'remote-1', path: '/work/report.pdf' })
    const menu = createPathMenu({ locator, workspaceId: 'ws-remote', host: window })
    expect(menu.items.find(item => item.id === 'path:download')?.label).toBe('Download…')
    expect(createPathMenu({ locator: formatLocator({ runtimeId: 'remote-1', path: '/work' }), host: window, isFolder: true }).items.map(item => item.id)).not.toContain('path:download')
    expect(createPathMenu({ locator: '/work/report.pdf', host: window }).items.map(item => item.id)).not.toContain('path:download')
    const fileDownload = vi.fn().mockResolvedValue({ ok: true, path: '/tmp/report.pdf' })
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { fileDownload, onFileDownloadState: vi.fn(() => () => {}) }
    try {
      await menu.run('path:download')
      expect(fileDownload).toHaveBeenCalledWith(locator, 'ws-remote')
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI
    }
  })
})
