import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { tmpdir } from 'os'
import { testTempFolder } from '../test/testTempFolder'

const dirRef = { current: tmpdir() }

vi.mock('electron', () => ({
  app: { getPath: () => dirRef.current },
}))
vi.mock('./logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('chokidar', () => ({ watch: () => ({ on: vi.fn(), close: vi.fn() }) }))

let counter = 0

beforeEach(() => {
  dirRef.current = path.join(testTempFolder(), `workspace-state-${process.pid}-${counter++}`)
  fs.mkdirSync(dirRef.current, { recursive: true })
})

afterEach(() => {
  fs.rmSync(dirRef.current, { recursive: true, force: true })
})

describe('remote workspace state', () => {
  it('loads only entries using the current runtime contract', async () => {
    const current = {
      locator: 'cooperate-runtime://server-1/home/user/repo',
      connection: {
        kind: 'server',
        runtimeId: 'server-1',
        host: 'example.test',
        user: 'dev',
        remotePath: '/home/user/repo',
      },
      snapshot: { version: 2, workspaceId: 'ws', workspaceName: 'repo' },
    }
    fs.writeFileSync(path.join(dirRef.current, 'remote-workspaces.json'), JSON.stringify({
      workspaces: [
        current,
        { ...current, locator: 'cate-companion://server-1/home/user/repo' },
        { ...current, connection: { kind: 'local' } },
        { ...current, snapshot: null },
      ],
    }))

    vi.resetModules()
    const { getRemoteProjects } = await import('./workspaceStateStore')
    expect(getRemoteProjects()).toStrictEqual([current])
  })
})

describe('left sidebar state in sidebar.json', () => {
  const read = () => JSON.parse(fs.readFileSync(path.join(dirRef.current, 'sidebar.json'), 'utf8'))

  it('saves and loads the sidebar state, and saving the workspace order keeps it', async () => {
    vi.resetModules()
    const store = await import('./workspaceStateStore')
    const nav = { width: 300, hidden: ['windows' as const], byRoot: { '/a': { files: { open: true, height: 240 } } }, navigator: { two: { columns: [300, 500] as [number, number], stack: { files: 200 } }, side: { chats: 320 } } }
    store.setNavSidebar(nav)
    store.setSidebarSession({ order: ['/a'], selected: '/a' })
    store.flushWorkspaceStateSync()
    expect(read()).toMatchObject({ session: { order: ['/a'], selected: '/a' }, nav })
    expect(store.getNavSidebar()).toStrictEqual(nav)
    expect(store.getSidebarSession()).toStrictEqual({ order: ['/a'], selected: '/a' })
    // And the other way round: saving the sidebar keeps the order.
    store.setNavSidebar({ ...nav, width: 320 })
    expect(store.getSidebarSession()).toStrictEqual({ order: ['/a'], selected: '/a' })
  })

  it('loads an older file with no sidebar state as the defaults, and a corrupt one without failing', async () => {
    fs.writeFileSync(path.join(dirRef.current, 'sidebar.json'), JSON.stringify({ session: { order: ['/a'], selected: '/a' } }))
    vi.resetModules()
    let store = await import('./workspaceStateStore')
    expect(store.getNavSidebar()).toStrictEqual({ width: 280, hidden: ['artifacts'], byRoot: {}, navigator: { two: { stack: {} }, side: {} } })
    expect(store.getSidebarSession()).toStrictEqual({ order: ['/a'], selected: '/a' })

    fs.writeFileSync(path.join(dirRef.current, 'sidebar.json'), JSON.stringify({ nav: { width: -4, hidden: 'all', byRoot: { '/a': { files: 'open' } } } }))
    vi.resetModules()
    store = await import('./workspaceStateStore')
    expect(store.getNavSidebar()).toStrictEqual({ width: 220, hidden: ['artifacts'], byRoot: { '/a': {} }, navigator: { two: { stack: {} }, side: {} } })
    expect(store.getSidebarSession()).toBeNull()
  })

  it('normalizes what the renderer sends before saving it', async () => {
    vi.resetModules()
    const store = await import('./workspaceStateStore')
    store.setNavSidebar({ width: 9000, hidden: ['bogus'], byRoot: {} } as never)
    expect(store.getNavSidebar()).toStrictEqual({ width: 520, hidden: [], byRoot: {}, navigator: { two: { stack: {} }, side: {} } })
  })
})
