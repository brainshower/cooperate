// @vitest-environment jsdom
// Remote Connection — a remote workspace is saved in the session as soon as it
// holds its connection — Phase 23, sub-phase 1 (REQ-002, REQ-019 c6)
// Test Plans: remote-connection §4.1.2, always-on-server §4.7.1
// A reload a second after connecting must restore the workspace. The autosave's idle
// debounce keeps waiting while connect statuses arrive, so the connect asks for a save
// at once (sessionSaveNow.ts) and the autosave runs it straight away.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

const saveSession = vi.fn(async () => {})
vi.mock('./sessionSave', () => ({ saveSession: () => saveSession() }))

import { useAppStore } from '../../stores/appStore'
import { useWorkspaceTrustStore } from '../../stores/workspaceTrustStore'
import { setupAutoSave, beginRestoreQuiescence } from './sessionAutosave'
import { requestSessionSaveNow } from './sessionSaveNow'

let teardown: (() => void) | null = null
let releaseEnsure!: (value: { ok: boolean }) => void
const connection = { kind: 'server', runtimeId: 'srv_new', host: 'mbp', user: 'u', remotePath: '/p/new' }

beforeEach(() => {
  vi.useFakeTimers()
  saveSession.mockClear()
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = {
    onSessionFlushSave: vi.fn(() => () => {}),
    sessionFlushSaveDone: vi.fn(),
    runtimeConnect: vi.fn(async () => ({ ok: true, runtimeId: 'srv_new', rootPath: 'cooperate-runtime://srv_new/p/new', connection })),
    workspaceUpdate: vi.fn(async (id: string, changes: Record<string, unknown>) => ({ ok: true, workspace: { id, name: 'mbp', color: '', ...changes } })),
    // The probe takes a while (statuses stream meanwhile).
    runtimeEnsure: vi.fn(() => new Promise((resolve) => { releaseEnsure = resolve })),
  }
  useWorkspaceTrustStore.setState({ requestTrust: () => Promise.resolve(true) })
  useAppStore.setState({ workspaces: [{ id: 'ws-1', name: 'Workspace', color: '', rootPath: '', panels: {} } as never], selectedWorkspaceId: 'ws-1' })
  teardown = setupAutoSave()
})

afterEach(() => {
  teardown?.()
  teardown = null
  vi.useRealTimers()
})

describe('REQ-002 a just-connected remote workspace survives a reload', () => {
  it('T-U-23.1.06 the session is saved once the workspace holds its connection, before the probe ends and with no idle wait', async () => {
    const connecting = useAppStore.getState().connectRemoteWorkspace('ws-1', { kind: 'server', host: 'mbp', user: 'u', remotePath: '/p/new' } as never)
    await vi.waitFor(() => expect(window.electronAPI.runtimeEnsure).toHaveBeenCalled())
    expect(saveSession).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().workspaces[0]).toMatchObject({ rootPath: 'cooperate-runtime://srv_new/p/new', connection })
    releaseEnsure({ ok: true })
    await connecting.catch(() => {})
  })

  // Always-On Server REQ-026 AC5 with GAP-044: joining a server app keeps the same order:
  // the workspace holds its connection (and is saved) at once; "do you trust this folder"
  // is asked only once the server is reached, so the server can answer it; a "no" takes
  // the connection back off the workspace.
  it('T-I-23.2.26 a joined server: saved before the probe ends; trust asked after it, of the server; a "no" undoes the record', async () => {
    const joined = { ...connection, serverId: 'srv-identity' }
    const api = window.electronAPI as unknown as Record<string, ReturnType<typeof vi.fn>>
    api.runtimeConnect.mockResolvedValue({ ok: true, runtimeId: 'srv_new', rootPath: 'cooperate-runtime://srv_new/p/new', connection: joined })
    const asked: unknown[] = []
    let answer!: (trusted: boolean) => void
    useWorkspaceTrustStore.setState({ requestTrust: (_locator: unknown, conn: unknown) => { asked.push(conn); return new Promise<boolean>((resolve) => { answer = resolve }) } } as never)
    const connecting = useAppStore.getState().connectRemoteWorkspace('ws-1', { kind: 'server', host: 'mbp', user: 'u', remotePath: '/p/new', serverId: 'srv-identity' } as never)
    await vi.waitFor(() => expect(api.runtimeEnsure).toHaveBeenCalled())
    expect(saveSession).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().workspaces[0]).toMatchObject({ rootPath: 'cooperate-runtime://srv_new/p/new', connection: joined })
    expect(asked).toStrictEqual([])
    releaseEnsure({ ok: true })
    await vi.waitFor(() => expect(asked).toStrictEqual([joined]))
    answer(false)
    await expect(connecting).resolves.toBe(false)
    expect(useAppStore.getState().workspaces[0]).toMatchObject({ rootPath: '' })
    expect(useAppStore.getState().workspaces[0].connection).toBeUndefined()
    expect(api.workspaceUpdate).toHaveBeenLastCalledWith('ws-1', expect.objectContaining({ rootPath: '', connection: { kind: 'local' } }))
  })

  it('T-U-23.1.06 a save asked for while a restore hydrates is not run (half-built state is never saved)', () => {
    const end = beginRestoreQuiescence()
    requestSessionSaveNow()
    expect(saveSession).not.toHaveBeenCalled()
    end()
  })
})
