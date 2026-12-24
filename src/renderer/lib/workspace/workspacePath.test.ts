// @vitest-environment jsdom
// T-U-23.3.11, T-I-23.3.11 — a panel's file named for its workspace, and every binary
// reader asking with that name (Always-On Server Fixes REQ-009 AC2, AC3, AC5; Spec §7.5).
// Test Plan: always-on-server-fixes §4.4.1
//
// A joined (or remote) workspace's root is a locator on its server. A file reaches a
// panel as a locator from the file tree, but as a bare path on the server from the
// agent's activity links, its Needs input targets and other server records (task A0.3).
// Every binary reader (the document panel, read-ahead, the media player, the PDF pages
// window) reads the panel's own file, so naming it when the panel is made is the fix.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import { panelFilePath } from './workspacePath'
import { formatLocator } from '../../../shared/runtimeLocator'
import { mediaUrl } from '../../../shared/media/mediaTypes'
import { useAppStore } from '../../stores/appStore'
import { openFileAsPanel } from '../fs/fileRouting'
import { readPanelAhead } from '../loading/readAhead'
import { __resetReadAheadForTest } from '../loading/readAheadStore'
import { projectFilesToSnapshot } from './sessionSerialize'
import { revealInterruptResource } from '../../interrupts/NeedsInputSection'
import { openFile as openOverviewFile } from '../../../agent/renderer/sections/navigation'
import type { WorkspaceState } from '../../../shared/types'

const SERVER_ROOT = '/Users/someone/server project'
const joinedRoot = formatLocator({ runtimeId: 'srv_test', path: SERVER_ROOT })
const onServer = (rel: string) => formatLocator({ runtimeId: 'srv_test', path: `${SERVER_ROOT}/${rel}` })

describe('T-U-23.3.11 panelFilePath names a panel file for its workspace', () => {
  it('a joined workspace: a bare path on the server becomes its locator', () => {
    expect(panelFilePath(joinedRoot, `${SERVER_ROOT}/docs/sample.pdf`)).toBe(onServer('docs/sample.pdf'))
  })
  it('a joined workspace: a path relative to the root becomes its locator', () => {
    expect(panelFilePath(joinedRoot, 'docs/sample.pdf')).toBe(onServer('docs/sample.pdf'))
  })
  it('a joined workspace: a locator stays as it is', () => {
    expect(panelFilePath(joinedRoot, onServer('docs/sample.pdf'))).toBe(onServer('docs/sample.pdf'))
  })
  it('a server path outside the root is still the server\'s, never this computer\'s', () => {
    expect(panelFilePath(joinedRoot, '/tmp/elsewhere.pdf')).toBe(formatLocator({ runtimeId: 'srv_test', path: '/tmp/elsewhere.pdf' }))
  })
  it('a local workspace is unchanged (AC5)', () => {
    expect(panelFilePath('/Users/someone/local', '/Users/someone/local/a.pdf')).toBe('/Users/someone/local/a.pdf')
    expect(panelFilePath('/Users/someone/local', 'a.pdf')).toBe('a.pdf')
  })
  it('no workspace root: the path is kept', () => {
    expect(panelFilePath(undefined, '/x/a.pdf')).toBe('/x/a.pdf')
  })
})

describe('T-I-23.3.11 every binary reader of a joined workspace asks with the locator', () => {
  const initial = useAppStore.getState()
  const fsReadBinaryUpTo = vi.fn(async () => new Uint8Array([1]).buffer)
  beforeEach(() => {
    __resetReadAheadForTest()
    fsReadBinaryUpTo.mockClear()
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { fsReadBinaryUpTo }
    useAppStore.setState({
      workspaces: [{ id: 'ws', name: 'Joined', color: '', rootPath: joinedRoot, panels: {}, connection: { kind: 'server', serverId: 'srv_test' } }] as unknown as WorkspaceState[],
      selectedWorkspaceId: 'ws',
    })
  })
  afterEach(() => useAppStore.setState(initial, true))

  const panel = (id: string) => useAppStore.getState().workspaces[0].panels[id]

  // The agent's activity link gives the file as the server's bare path.
  for (const file of ['sample.pdf', 'memo.docx', 'photo.png']) {
    it(`${file}: the panel opened from a bare server path holds the locator, and read-ahead reads it there`, async () => {
      const id = openFileAsPanel('ws', `${SERVER_ROOT}/${file}`, { x: 0, y: 0 })
      expect(panel(id).filePath).toBe(onServer(file))
      await readPanelAhead('ws', panel(id))
      expect(fsReadBinaryUpTo).toHaveBeenCalledWith(onServer(file), 'ws', expect.any(Number))
    })
  }

  for (const file of ['clip.mp4', 'talk.mp3']) {
    it(`${file}: the media player streams the server's file`, () => {
      const id = openFileAsPanel('ws', `${SERVER_ROOT}/${file}`, { x: 0, y: 0 })
      expect(mediaUrl('ws', panel(id).filePath!)).toBe(mediaUrl('ws', onServer(file)))
    })
  }

  it('a file of this computer\'s own, given on purpose (a drop from the file manager), is kept', () => {
    const id = openFileAsPanel('ws', '/Users/me/Desktop/local.pdf', { x: 0, y: 0 }, undefined, undefined, { thisComputer: true })
    expect(panel(id).filePath).toBe('/Users/me/Desktop/local.pdf')
  })

  it('a Needs input target names the server\'s file', async () => {
    useAppStore.setState({ selectWorkspace: async () => {} } as never)
    await revealInterruptResource({ id: 'q', workspaceId: 'ws', payload: {}, concernedWindow: { type: 'document', filePath: `${SERVER_ROOT}/sample.pdf` } } as never)
    const ids = Object.keys(useAppStore.getState().workspaces[0].panels)
    expect(ids.map(id => panel(id).filePath)).toEqual([onServer('sample.pdf')])
  })

  it('the agent\'s overview file row opens the server\'s file, and a second click finds the same panel', async () => {
    await openOverviewFile('ws', `${SERVER_ROOT}/notes.md`, undefined, true)
    await openOverviewFile('ws', `${SERVER_ROOT}/notes.md`, undefined, true).catch(() => undefined)
    const files = Object.values(useAppStore.getState().workspaces[0].panels).map(p => p.filePath)
    expect(files).toEqual([onServer('notes.md')])
  })

  it('a restored or live layout\'s file, saved as a bare server path, comes back as the locator', () => {
    const snapshot = projectFilesToSnapshot(
      { version: 1, panels: { doc: { type: 'document', title: 'sample.pdf', filePath: `${SERVER_ROOT}/sample.pdf` } } } as never,
      null,
      joinedRoot,
    )
    expect(snapshot.panels?.doc.filePath).toBe(onServer('sample.pdf'))
  })
})
