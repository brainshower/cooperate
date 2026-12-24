// Always-On Server T-I-23.2.25 (Q-13, GAP-032): a terminal of a workspace joined to a
// server app runs there, and its output is kept there. This computer saves none of its
// scrollback in its own TerminalLogs/, and replays none from there; a terminal of this
// computer's own workspace is saved and replayed as before.
// Test Plan: always-on-server §4.7.1
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  workspaces: [] as Array<{ id: string; connection?: unknown }>,
  entries: new Map<string, { workspaceId: string; terminal: { write: (data: string) => void } }>(),
}))

vi.mock('../../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: h.workspaces }) } }))
vi.mock('./terminalRegistry', () => ({
  terminalRegistry: {
    serializeTerminalState: () => 'saved screen',
    getEntry: (panelId: string) => h.entries.get(panelId),
  },
}))

const { captureAndSaveScrollback } = await import('./captureAndSaveScrollback')
const { pendingTerminalStarts } = await import('./registryState')
const { replayTerminalLog } = await import('../workspace/sessionRestore')

const joined = { kind: 'server', runtimeId: 'srv_home', host: 'home-mac', user: '', serverId: 'srv_home_id' }
const api = { terminalScrollbackSave: vi.fn(async () => {}), terminalLogRead: vi.fn(async () => 'from this computer') }

beforeEach(() => {
  h.workspaces = [{ id: 'ws-joined', connection: joined }, { id: 'ws-here', connection: { kind: 'local' } }]
  h.entries.clear()
  api.terminalScrollbackSave.mockClear()
  api.terminalLogRead.mockClear()
  vi.stubGlobal('window', { electronAPI: api })
})

describe('T-I-23.2.25 terminal logs of a joined workspace', () => {
  it('scrollback: a joined workspace\'s terminal is not saved here; one of this computer\'s is', async () => {
    expect(captureAndSaveScrollback({ workspaceId: 'ws-joined' } as never, 'panel-j')).toBeUndefined()
    expect(api.terminalScrollbackSave).not.toHaveBeenCalled()
    await captureAndSaveScrollback({ workspaceId: 'ws-here' } as never, 'panel-h')
    expect(api.terminalScrollbackSave).toHaveBeenCalledWith('panel-h', 'saved screen')
  })

  it('replay: a new shell in a joined workspace gets nothing from this computer\'s logs; one of this computer\'s does', async () => {
    const writes: string[] = []
    h.entries.set('panel-j', { workspaceId: 'ws-joined', terminal: { write: data => writes.push(data) } })
    pendingTerminalStarts.set('panel-j', { kind: 'restore', replayFromId: 'panel-j' })
    await replayTerminalLog('panel-j')
    expect(api.terminalLogRead).not.toHaveBeenCalled()
    expect(writes).toEqual([])
    expect(pendingTerminalStarts.has('panel-j')).toBe(false)

    h.entries.set('panel-h', { workspaceId: 'ws-here', terminal: { write: data => writes.push(data) } })
    pendingTerminalStarts.set('panel-h', { kind: 'restore', replayFromId: 'panel-h' })
    await replayTerminalLog('panel-h')
    expect(api.terminalLogRead).toHaveBeenCalledWith('panel-h')
    expect(writes[0]).toBe('from this computer')
  })
})
