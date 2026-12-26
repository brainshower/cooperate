// @vitest-environment jsdom
// A window's start reads what to reopen from the sessions and the history, never the old
// lists — Phase 23.4 (REQ-025; Spec §7.5; Gaps GAP-033)
// Test Plan: remote-works-like-local §4.5.4
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSnapshot, WorkspaceInfo } from '../../../shared/types'
import { formatLocator } from '../../../shared/runtimeLocator'

const trusted = vi.hoisted(() => ({ answer: (_root: string): boolean => true, asked: [] as string[] }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }))
vi.mock('../../stores/workspaceTrustStore', () => ({
  ensureProjectTrusted: async (root: string) => { trusted.asked.push(root); return trusted.answer(root) },
}))

import { loadSession } from './sessionLoad'

const SITE = formatLocator({ runtimeId: 'srv_abc', path: '/Users/sam/site' })
const OLD = formatLocator({ runtimeId: 'srv_old', path: '/Users/sam/old' })
const joined = { kind: 'server' as const, runtimeId: 'srv_abc', host: 'home-mac.local', user: 'sam', remotePath: '/Users/sam/site', serverId: 'srv-id-1' }
const notJoined = { kind: 'server' as const, runtimeId: 'srv_old', host: 'old.local', user: 'sam', remotePath: '/Users/sam/old' }
const siteLayout: SessionSnapshot = { workspaceId: 'ws-site', workspaceName: 'site', rootPath: SITE, connection: joined, panels: { t1: { id: 't1', type: 'terminal', title: 'Terminal' } as never } }

type ReopenInfo = Awaited<ReturnType<typeof window.electronAPI.workspaceReopenInfo>>
const api = {
  workspaceReopenInfo: vi.fn(async (_roots: string[] | null): Promise<ReopenInfo> => ({ roots: [], servers: [] })),
  workspaceSessionsDrop: vi.fn(async () => {}),
  projectStateLoad: vi.fn(async (root: string) => ({ workspace: { version: 1, name: root.split('/').pop(), panels: {} }, session: null })),
  sidebarSessionGet: vi.fn(async () => null),
}

beforeEach(() => {
  vi.clearAllMocks()
  trusted.answer = () => true
  trusted.asked = []
  ;(window as unknown as { electronAPI: typeof api }).electronAPI = api
})

describe('a start that reopens the previous session', () => {
  it('T-U-23.4.26 asks main for the newest session (no roots) and reopens its folders from their files and its server workspace from its saved layout', async () => {
    api.workspaceReopenInfo.mockResolvedValueOnce({ roots: ['/work/notes', SITE], servers: [{ rootPath: SITE, name: 'site', connection: joined, snapshot: siteLayout }] })
    const session = await loadSession()
    expect(api.workspaceReopenInfo).toHaveBeenCalledWith(null)
    expect(session?.workspaces.map(ws => [ws.rootPath, ws.workspaceName])).toStrictEqual([['/work/notes', 'notes'], [SITE, 'site']])
    expect(session?.workspaces[1].panels).toStrictEqual(siteLayout.panels)
    expect(api.projectStateLoad).toHaveBeenCalledTimes(1)
    expect(api.projectStateLoad).toHaveBeenCalledWith('/work/notes')
    // A joined folder is asked about on its server once joined, not here.
    expect(trusted.asked).toStrictEqual(['/work/notes'])
  })

  it('T-U-23.4.26 a server workspace with no layout saved here reopens by its name and connection, to be filled from its server', async () => {
    api.workspaceReopenInfo.mockResolvedValueOnce({ roots: [OLD], servers: [{ rootPath: OLD, name: 'old', connection: notJoined }] })
    const session = await loadSession()
    expect(session?.workspaces).toStrictEqual([{ workspaceName: 'old', rootPath: OLD, connection: notJoined }])
  })

  it('T-U-23.4.26 nothing saved, or main can\'t be asked: nothing is reopened', async () => {
    await expect(loadSession()).resolves.toBeNull()
    api.workspaceReopenInfo.mockRejectedValueOnce(new Error('no handler'))
    await expect(loadSession()).resolves.toBeNull()
    expect(api.projectStateLoad).not.toHaveBeenCalled()
  })

  it('T-U-23.4.26 a folder or server workspace declined at the start is not read and leaves the saved sessions; the others open', async () => {
    trusted.answer = root => root !== '/work/untrusted' && root !== OLD
    api.workspaceReopenInfo.mockResolvedValueOnce({ roots: ['/work/untrusted', '/work/notes', OLD], servers: [{ rootPath: OLD, name: 'old', connection: notJoined }] })
    const session = await loadSession()
    expect(session?.workspaces.map(ws => ws.rootPath)).toStrictEqual(['/work/notes'])
    expect(api.projectStateLoad).not.toHaveBeenCalledWith('/work/untrusted')
    expect(api.workspaceSessionsDrop.mock.calls).toStrictEqual([['/work/untrusted'], [OLD]])
  })
})

describe('the chooser\'s and a window\'s own workspaces', () => {
  it('T-U-23.4.26 the chooser\'s roots are asked for as given; a server workspace with nothing saved here is left to the chooser', async () => {
    api.workspaceReopenInfo.mockResolvedValueOnce({ roots: [OLD, SITE], servers: [{ rootPath: OLD, name: 'old', connection: notJoined }, { rootPath: SITE, name: 'site', connection: joined, snapshot: siteLayout }] })
    const session = await loadSession(undefined, { roots: [OLD, SITE] })
    expect(api.workspaceReopenInfo).toHaveBeenCalledWith([OLD, SITE])
    expect(session?.workspaces.map(ws => ws.rootPath)).toStrictEqual([SITE])
  })

  it('T-U-23.4.26 a window\'s own server workspace takes its saved layout under the window\'s id for it', async () => {
    const owned: WorkspaceInfo[] = [{ id: 'ws-now', name: 'site', rootPath: SITE, connection: joined } as WorkspaceInfo]
    api.workspaceReopenInfo.mockResolvedValueOnce({ roots: [SITE], servers: [{ rootPath: SITE, name: 'site', connection: joined, snapshot: siteLayout }] })
    const session = await loadSession(owned)
    expect(api.workspaceReopenInfo).toHaveBeenCalledWith([SITE])
    expect(session?.workspaces.map(ws => ws.workspaceId)).toStrictEqual(['ws-now'])
  })
})

// Requirement: REQ-002: When copied sessions share an ID, the app shall restore both roots independently.
it('T-I-940 rebinds copied sessions and their searches to distinct workspace IDs', async () => {
  const roots = ['/work/original', '/work/copy']
  api.workspaceReopenInfo.mockResolvedValueOnce({ roots, servers: [] })
  const saved = {
    workspace: { version: 1, name: 'Plan', panels: { s: { type: 'search', search: { workspaceId: 'old', query: 'q' } } } },
    session: { version: 1, panels: {}, workspaceId: 'copied' },
  }
  api.projectStateLoad.mockResolvedValueOnce(saved as never).mockResolvedValueOnce(saved as never)
  const session = await loadSession()
  expect(session?.workspaces.map(ws => ws.rootPath)).toStrictEqual(roots)
  expect(new Set(session?.workspaces.map(ws => ws.workspaceId)).size).toBe(2)
  expect(session?.workspaces.map(ws => ws.panels?.s.search?.workspaceId)).toStrictEqual(session?.workspaces.map(ws => ws.workspaceId))
})
