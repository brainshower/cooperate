// File tree menus — shortcuts sent to the native menu on macOS and Linux
// Test Plan: hotkey-review §4.2.3
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pinFolder } from '../../shared/filePins'
import { flushNavSave, useNavStore } from '../nav/navStore'
import { useAppStore } from '../stores/appStore'
import { FileExplorer } from './FileExplorer'

const url = location.href
const app = useAppStore.getState()
const nav = useNavStore.getState()
afterEach(() => {
  flushNavSave()
  useNavStore.setState(nav, true)
  useAppStore.setState(app, true)
  history.replaceState(null, '', url)
})

function setupTree(platform: string, pinned = false) {
  history.replaceState(null, '', '?platform=' + platform)
  const showContextMenu = vi.fn<Window['electronAPI']['showContextMenu']>().mockResolvedValue(null)
  vi.stubGlobal('electronAPI', {
    showContextMenu,
    fsReadDir: async path => path === '/repo' ? ['a.txt', 'b.txt', 'docs'].map(name => ({
      name, path: '/repo/' + name, isDirectory: name === 'docs', fileExtension: name === 'docs' ? '' : 'txt',
      isExpanded: false, children: [],
    })) : [],
    gitIsRepo: async () => false,
    fsWatchStart: async () => {},
    fsWatchStop: async () => {},
    onFsWatchEvent: () => () => {},
    onWorkspaceConfigChanged: () => () => {},
    navSidebarSet: async () => {},
  } satisfies Partial<Window['electronAPI']>)
  useAppStore.setState({ selectedWorkspaceId: 'ws' })
  useNavStore.setState({ loaded: true })
  if (pinned) useNavStore.getState().updateFileTrees('/repo', state => pinFolder(state, 'docs'))
  render(<FileExplorer rootPath="/repo" />)
  const user = userEvent.setup()
  return {
    user,
    menu: async (name: string) => {
      const target = await screen.findByRole('treeitem', { name })
      await user.pointer({ keys: '[MouseRight]', target })
      return showContextMenu.mock.calls[0][0]
    },
  }
}

// Requirement: REQ-013: When a file tree menu opens, it shall show plain Delete for deletion and omit shortcuts for commands without a working tree binding.
describe('T-U-27B.3.06 file tree menus show only working shortcuts', () => {
  it.each(['darwin', 'linux'])('shows only Delete for one file on %s', async platform => {
    const { menu } = setupTree(platform)
    const items = await menu('a.txt')

    expect(items.map(item => item.id)).toStrictEqual(expect.arrayContaining([
      'reveal', 'copy', 'paste', 'rename', 'copy-path', 'copy-rel-path',
    ]))
    expect(items.filter(item => item.accelerator)).toStrictEqual([
      expect.objectContaining({ id: 'delete', accelerator: 'Delete' }),
    ])
  })

  it.each(['darwin', 'linux'])('shows plain Delete for the whole selection on %s', async platform => {
    const { user, menu } = setupTree(platform)
    await user.keyboard('{Control>}')
    await user.click(await screen.findByRole('treeitem', { name: 'a.txt' }))
    await user.click(screen.getByRole('treeitem', { name: 'b.txt' }))
    await user.keyboard('{/Control}')
    const items = await menu('b.txt')

    expect(items.filter(item => item.accelerator)).toStrictEqual([
      expect.objectContaining({ label: 'Delete 2 Items', accelerator: 'Delete' }),
    ])
  })

  it.each([
    ['darwin', 'repo'], ['linux', 'repo'],
    ['darwin', 'docs'], ['linux', 'docs'],
  ])('omits unsupported shortcuts on %s for the top row of %s', async (platform, name) => {
    const { menu } = setupTree(platform, true)
    const items = await menu(name)

    expect(items.map(item => item.id)).toStrictEqual(expect.arrayContaining([
      'reveal', 'paste', 'copy-path', 'copy-rel-path',
    ]))
    expect(items.filter(item => item.accelerator)).toStrictEqual([])
  })
})
