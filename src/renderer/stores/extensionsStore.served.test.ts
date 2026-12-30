// @vitest-environment jsdom
// Always-On Server REQ-030 AC12 (Parked 39 A), Build Spec C-19 "Where its state comes from
// while joined": the served overlay. A workspace joined to a server that serves its extensions
// names, offers and draws the server's extensions, never this computer's list; Settings' own
// list (`installed`) is untouched.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionView, ServedExtensions, ServedExtensionView } from '../../shared/extensionData'
import { useAppStore } from './appStore'
import { ensureExtensionsStarted, extensionsFor, resetServedExtensionsForTests, useExtensionView, useExtensionsStore } from './extensionsStore'
import { workspaceMenuExtensions } from '../extensions/extensionCreateMenu'
import { extensionGlyph, extensionIdentity } from '../extensions/extensionIdentity'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const kinds: ExtensionView['itemKinds'] = [{ kind: 'board', label: 'board', plural: 'boards', actions: ['new', 'open'], single: false, records: [] }]

function own(id: string, overrides: Partial<ExtensionView> = {}): ExtensionView {
  return { id, name: `Own ${id}`, icon: 'note', version: 1, state: 'ready', origin: 'agent', removed: false, whenToUse: '', howTo: null, serverBacked: false,
    access: [], buildChat: null, buildWorkspace: null, declared: { name: id, icon: 'note', whenToUse: '' }, itemKinds: kinds, recordKinds: [], ...overrides }
}
function onServer(id: string, overrides: Partial<ServedExtensionView> = {}): ServedExtensionView {
  return { id, name: `Server ${id}`, icon: 'kanban', version: 9, state: 'ready', removed: false, whenToUse: '', serverBacked: true,
    itemKinds: kinds, recordKinds: [], origin: 'agent', panel: 'main', ...overrides }
}

let answers: Record<string, ServedExtensions>
let changed: ((payload: { workspaceId?: string }) => void) | undefined
const api = {
  extensionList: vi.fn(async () => []),
  extensionInstalled: vi.fn(async () => useExtensionsStore.getState().installed),
  extensionApprovals: vi.fn(async () => []),
  onExtensionsChanged: vi.fn(() => () => {}),
  extensionServedViews: vi.fn(async (workspaceId: string) => answers[workspaceId] ?? { kind: 'local' }),
  onExtensionServedViewsChanged: vi.fn((listener: (payload: { workspaceId?: string }) => void) => { changed = listener; return () => {} }),
}

const joined = { kind: 'server', runtimeId: 'srv-1', host: 'box', port: 22, remotePath: '/w', serverId: 'srv-id', serverName: 'home-mac' }

beforeEach(() => {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  api.extensionServedViews.mockClear()
  resetServedExtensionsForTests()
  changed = undefined
  answers = { joined: { kind: 'served', views: [onServer('server-only'), onServer('both', { name: 'Both (server)' })] } }
  useExtensionsStore.setState({ installed: [own('laptop-only'), own('both', { name: 'Both (laptop)' })], entries: [], installedLoaded: true })
  useAppStore.setState({ selectedWorkspaceId: 'joined', workspaces: [
    { id: 'joined', rootPath: 'cooperate-runtime://srv-1/w', connection: joined, panels: {} },
    { id: 'local', rootPath: '/work', panels: {} },
  ] } as never)
})

async function read(workspaceId = 'joined') {
  await act(async () => { await useExtensionsStore.getState().refreshServed(workspaceId) })
}

describe('the served overlay', () => {
  it('is the server\'s list for a joined workspace, and this computer\'s for a local one', async () => {
    await read()
    const state = useExtensionsStore.getState()
    const joinedList = extensionsFor(state, 'joined')
    expect(joinedList.kind).toBe('served')
    expect(joinedList.list.map(view => [view.id, view.name])).toStrictEqual([['server-only', 'Server server-only'], ['both', 'Both (server)']])
    expect(extensionsFor(state, 'local')).toStrictEqual({ kind: 'local', list: state.installed })
    // Settings' own list stays this computer's.
    expect(state.installed.map(view => view.id)).toStrictEqual(['laptop-only', 'both'])
  })

  it('waits, never falling back to this computer\'s list, before the list is read and while the server can\'t be reached', async () => {
    expect(extensionsFor(useExtensionsStore.getState(), 'joined')).toStrictEqual({ kind: 'waiting', list: [] })
    answers.joined = { kind: 'unreachable' }
    await read()
    expect(extensionsFor(useExtensionsStore.getState(), 'joined').kind).toBe('waiting')
    const identity = extensionIdentity(useExtensionsStore.getState(), 'laptop-only', extensionsFor(useExtensionsStore.getState(), 'joined'))
    expect(identity).toMatchObject({ loaded: false, removed: false, notOnServer: false })
  })

  it('names an extension the server hasn\'t as not on the server, whatever this computer has', async () => {
    await read()
    const state = useExtensionsStore.getState()
    const where = extensionsFor(state, 'joined')
    expect(extensionIdentity(state, 'laptop-only', where)).toMatchObject({ notOnServer: true, loaded: true, served: true })
    expect(extensionIdentity(state, 'both', where)).toMatchObject({ name: 'Both (server)', icon: 'kanban', notOnServer: false })
    expect(extensionGlyph('laptop-only').removed).toBe(true)
  })

  it('is an older server\'s workspace: this computer\'s list (AC11)', async () => {
    answers.joined = { kind: 'local' }
    await read()
    expect(extensionsFor(useExtensionsStore.getState(), 'joined').kind).toBe('local')
  })

  it('reads the list again when main says it changed (a rejoin, a change on the server), and an older answer never wins', async () => {
    ensureExtensionsStarted()
    await read()
    answers.joined = { kind: 'served', views: [onServer('new-one')] }
    await act(async () => { changed?.({ workspaceId: 'joined' }); await Promise.resolve(); await Promise.resolve() })
    expect(extensionsFor(useExtensionsStore.getState(), 'joined').list.map(view => view.id)).toStrictEqual(['new-one'])
    // Two reads in flight: the later one's answer stands even when the earlier one lands last.
    let slow!: (value: ServedExtensions) => void
    api.extensionServedViews.mockReturnValueOnce(new Promise(resolve => { slow = resolve }))
    const first = useExtensionsStore.getState().refreshServed('joined')
    answers.joined = { kind: 'served', views: [onServer('latest')] }
    await read()
    await act(async () => { slow({ kind: 'served', views: [onServer('stale')] }); await first })
    expect(extensionsFor(useExtensionsStore.getState(), 'joined').list.map(view => view.id)).toStrictEqual(['latest'])
  })

  it('keeps the server\'s name and icon for an open panel while the join is down, the frame still waiting and opening again (C-19 row 8)', async () => {
    ensureExtensionsStarted()
    await read()
    const epoch = useExtensionsStore.getState().servedEpochs.joined ?? 0
    // The join drops: the list is forgotten (reset) and the server can't be reached.
    answers.joined = { kind: 'unreachable' }
    await act(async () => { changed?.({ workspaceId: 'joined', reset: true } as never); await Promise.resolve(); await Promise.resolve() })
    const state = useExtensionsStore.getState()
    const where = extensionsFor(state, 'joined')
    expect(where.kind).toBe('waiting')
    expect(where.list).toStrictEqual([])
    expect(state.servedEpochs.joined).toBe(epoch + 1)
    expect(extensionIdentity(state, 'both', where)).toMatchObject({ name: 'Both (server)', icon: 'kanban', loaded: false, removed: false, notOnServer: false })
    expect(extensionGlyph('both', 'joined')).toMatchObject({ removed: false })
    expect(extensionGlyph('both', 'joined').Icon).not.toBe(extensionGlyph('never-anywhere', 'joined').Icon)
    // The menus still offer nothing meanwhile.
    expect(workspaceMenuExtensions('joined')).toStrictEqual([])
    // Back, and the server's list no longer has it: the kept name goes with the new list.
    answers.joined = { kind: 'served', views: [onServer('server-only')] }
    await act(async () => { changed?.({ workspaceId: 'joined', reset: true } as never); await Promise.resolve(); await Promise.resolve() })
    const after = useExtensionsStore.getState()
    expect(extensionIdentity(after, 'both', extensionsFor(after, 'joined'))).toMatchObject({ notOnServer: true, loaded: true, name: undefined })
    // Down again: only what the server's last list had is kept.
    answers.joined = { kind: 'unreachable' }
    await act(async () => { changed?.({ workspaceId: 'joined', reset: true } as never); await Promise.resolve(); await Promise.resolve() })
    const again = useExtensionsStore.getState()
    expect(extensionIdentity(again, 'both', extensionsFor(again, 'joined')).icon).toBeNull()
    expect(extensionIdentity(again, 'server-only', extensionsFor(again, 'joined')).icon).toBe('kanban')
  })
})

describe('the menus while joined (AC12, Parked 39 A)', () => {
  it('list the server\'s extensions, its programs included, and not this computer\'s', async () => {
    await read()
    expect(workspaceMenuExtensions('joined').map(extension => extension.id)).toStrictEqual(['server-only', 'both'])
    expect(workspaceMenuExtensions('joined').find(extension => extension.id === 'both')!.name).toBe('Both (server)')
  })

  it('offer nothing while the server\'s list isn\'t here, and this computer\'s list in a local workspace', async () => {
    expect(workspaceMenuExtensions('joined')).toStrictEqual([])
    expect(workspaceMenuExtensions('local').map(extension => extension.id)).toStrictEqual(['laptop-only', 'both'])
  })
})

describe('the New… and Open… dialogs while joined (AC12)', () => {
  it('read the server\'s extension, kinds and all, for a joined workspace; this computer\'s for a local one', async () => {
    await read()
    const seen: Record<string, string | undefined> = {}
    function Probe({ id, workspaceId }: { id: string; workspaceId: string }) {
      seen[`${workspaceId}/${id}`] = useExtensionView(id, workspaceId)?.name
      return null
    }
    const element = document.createElement('div')
    const root = createRoot(element)
    await act(async () => {
      root.render(React.createElement(React.Fragment, null,
        React.createElement(Probe, { id: 'server-only', workspaceId: 'joined' }),
        React.createElement(Probe, { id: 'both', workspaceId: 'joined' }),
        React.createElement(Probe, { id: 'laptop-only', workspaceId: 'joined' }),
        React.createElement(Probe, { id: 'both', workspaceId: 'local' })))
    })
    expect(seen).toStrictEqual({ 'joined/server-only': 'Server server-only', 'joined/both': 'Both (server)', 'joined/laptop-only': undefined, 'local/both': 'Both (laptop)' })
    act(() => root.unmount())
  })
})

// Remote Window Loading: a busy link made one read of the list fail, and its windows stayed blank.
describe('a list that couldn\'t be read', () => {
  const kind = () => extensionsFor(useExtensionsStore.getState(), 'joined').kind
  const reads = () => api.extensionServedViews.mock.calls.length
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  beforeEach(() => { vi.useFakeTimers(); return () => { resetServedExtensionsForTests(); vi.useRealTimers() } })

  it('is asked for again by itself, less and less often, until the server answers', async () => {
    const list = answers.joined
    answers.joined = { kind: 'unreachable' }
    await read()
    await pass(2_000)
    expect(reads()).toBe(2)
    await pass(3_999)
    expect(reads()).toBe(2)
    answers.joined = list
    await pass(1)
    expect(kind()).toBe('served')
    await pass(120_000)
    expect(reads()).toBe(3)
  })

  it('is not asked for again on its own account once something else read it', async () => {
    const list = answers.joined
    answers.joined = { kind: 'unreachable' }
    await read()
    answers.joined = list
    await read()
    await pass(120_000)
    expect(reads()).toBe(2)
  })

  it('is not asked for again for a workspace that was closed', async () => {
    answers.joined = { kind: 'unreachable' }
    await read()
    act(() => useAppStore.setState({ workspaces: [] } as never))
    await pass(120_000)
    expect(reads()).toBe(1)
  })
})
