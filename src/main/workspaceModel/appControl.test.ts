// =============================================================================
// Always-On Server Test Plan T-I-23.2.23 (REQ-020 AC2, REQ-021 AC1 rule 3
// "window closed"), with the app's real wiring: appControl.ts's registered
// handlers, the real window registry (`onWindowClosed`), the real window-panel
// union and `windowShowsFolder`, and the joined server's real control service
// (`createScreenServices` with the real control model) reached where
// `callServer` would send it. Only the socket between the two apps is left out.
//   - the joining app's window on a joined workspace closes while another
//     window keeps the app running: the server's window gets control; a window
//     showing the workspace again takes it back;
//   - this app's own window on a folder another screen controls: main refuses
//     a person's keys into its terminals, and lets the agent's through.
// =============================================================================

import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { ipc.handlers.set(channel, fn) }, on: () => {} },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
}))
vi.mock('../logger', () => ({ default: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../projectWorkspaceStore', () => ({ updateWorkspaceFromModel: async () => {} }))
vi.mock('../serve/computerName', () => ({ computerNameNow: () => 'Server Copy' }))

const JOINED_ROOT = 'srv_test:/srv/project'
const LOCAL_ROOT = '/Users/someone/local-project'
const workspaces = vi.hoisted(() => [] as Array<{ id: string; rootPath: string }>)
vi.mock('../workspaceManager', () => ({
  listWorkspaces: () => workspaces,
  workspaceUsingRoot: (root: string) => workspaces.find(ws => ws.rootPath === root),
  getWorkspaceInfo: (id: string) => workspaces.find(ws => ws.id === id),
}))
vi.mock('../../shared/runtimeLocator', async importOriginal => {
  const real = await importOriginal<typeof import('../../shared/runtimeLocator')>()
  return {
    ...real,
    parseLocator: (raw: string) => raw.startsWith('srv_test:') ? { runtimeId: 'srv_test', path: raw.slice(9) } : { runtimeId: real.LOCAL_RUNTIME_ID, path: raw },
    isLocalLocator: (raw: string) => !raw.startsWith('srv_test:'),
  }
})

// The joined server: its control service for this app's screen, called where callServer sends.
const server = vi.hoisted(() => ({ call: null as null | ((service: string, method: string, args: unknown[]) => Promise<unknown>) }))
vi.mock('../serve/joinedServer', () => ({
  servesLayout: () => true,
  joinedServeFor: (id: string) => id === 'ws-joined' ? { workspaceId: id } : undefined,
  callServer: async (_joined: unknown, service: string, method: string, args: unknown[]) => {
    const answer = await server.call!(service, method, args) as { ok: boolean; value?: unknown }
    return answer.value
  },
}))

const typing = vi.hoisted(() => ({ gate: null as null | ((workspaceId: string) => boolean) }))
vi.mock('../ipc/terminal', () => ({ setPersonTypingGate: (gate: (workspaceId: string) => boolean) => { typing.gate = gate } }))

import { createScreenServices, type ServedDeps } from '../serve/chatsServed'
import { createWorkspaceControl, SERVER_SCREEN } from './control'
import { registerWindow } from '../windowRegistry'
import { setWindowPanels } from '../windowPanels'
import { registerControlHandlers, unattendedCloseHolders, UNSAVED_ASK_MS, workspaceControl } from './appControl'
import { CONTROL_UNSAVED_ELSEWHERE } from '../../shared/ipc-channels'

const SERVER_FOLDER = '/srv/project'

class FakeWindow extends EventEmitter {
  destroyed = false
  webContents = { send: () => {}, id: 0 }
  constructor(readonly id: number) { super(); this.webContents.id = id }
  isDestroyed() { return this.destroyed }
  close() { this.destroyed = true; this.emit('closed') }
}

function serverSide() {
  const serverShows = { value: true }
  const control = createWorkspaceControl({ serverShows: () => serverShows.value, serverName: () => 'Server Copy' })
  const deps = { control, workspaceFor: async () => ({ id: 'ws-1', rootPath: SERVER_FOLDER }) } as unknown as ServedDeps
  const services = createScreenServices({ screenId: 'joining', slot: 1, name: 'Joining Copy', kind: 'computer', folder: SERVER_FOLDER }, deps)
  void services.subscribe(() => {})
  server.call = (service, method, args) => services.call(service, method, args) as Promise<unknown>
  return { control, serverShows }
}

beforeEach(() => {
  workspaces.length = 0
  workspaces.push({ id: 'ws-joined', rootPath: JOINED_ROOT }, { id: 'ws-local', rootPath: LOCAL_ROOT })
  registerControlHandlers()
})

describe('T-I-23.2.23 control with the app\'s real window wiring', () => {
  // First: before any window has closed in this file (the watch keeps what it sent).
  it('a window whose last panel on the joined workspace closed, the window still open, keeps control (only a window closing sends it away)', async () => {
    const { control } = serverSide()
    const win = new FakeWindow(201)
    registerWindow(win as never, 'main')
    setWindowPanels(201, [{ panelId: 'p-joined', type: 'terminal', title: 'Terminal', workspaceId: 'ws-joined' } as never])
    setWindowPanels(201, [{ panelId: 'p-local', type: 'terminal', title: 'Terminal', workspaceId: 'ws-local' } as never])
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(control.holder(SERVER_FOLDER)).toBe('joining')
    win.close()
  })

  it('the joining app\'s window on the joined workspace closes, another window keeping the app: the server window gets control; a window on it again takes it back (REQ-021 rule 3)', async () => {
    const { control } = serverSide()
    expect(control.holder(SERVER_FOLDER)).toBe('joining')

    const joinedWindow = new FakeWindow(101)
    const otherWindow = new FakeWindow(102)
    registerWindow(joinedWindow as never, 'main')
    registerWindow(otherWindow as never, 'main')
    setWindowPanels(101, [{ panelId: 'p-joined', type: 'terminal', title: 'Terminal', workspaceId: 'ws-joined' } as never])
    setWindowPanels(102, [{ panelId: 'p-local', type: 'terminal', title: 'Terminal', workspaceId: 'ws-local' } as never])
    await Promise.resolve()
    expect(control.holder(SERVER_FOLDER), 'a window showing it keeps control').toBe('joining')

    joinedWindow.close()
    await vi.waitFor(() => expect(control.holder(SERVER_FOLDER)).toBe(SERVER_SCREEN))
    expect(control.view(SERVER_FOLDER, SERVER_SCREEN)).toStrictEqual({ inControl: true, holderName: null, lost: false })

    // The other window shows the joined workspace now: it takes control, as joining does.
    setWindowPanels(102, [{ panelId: 'p-local', type: 'terminal', title: 'Terminal', workspaceId: 'ws-local' }, { panelId: 'p-joined', type: 'terminal', title: 'Terminal', workspaceId: 'ws-joined' }] as never)
    await vi.waitFor(() => expect(control.holder(SERVER_FOLDER)).toBe('joining'))
    otherWindow.close()
  })

  it('this app\'s window on a local folder another screen controls: a person\'s keys into its terminals are refused in main; in control they go (REQ-020 AC2)', () => {
    expect(typing.gate, 'the gate is installed').not.toBeNull()
    const win = new FakeWindow(301)
    registerWindow(win as never, 'main')
    setWindowPanels(301, [{ panelId: 'p-local', type: 'terminal', title: 'Terminal', workspaceId: 'ws-local' } as never])
    expect(typing.gate!('ws-local'), 'nobody joined: the window types').toBe(true)
    workspaceControl.joined(LOCAL_ROOT, 'laptop', 'Work Laptop')
    expect(typing.gate!('ws-local'), 'a joined screen holds control: refused').toBe(false)
    expect(typing.gate!('ws-joined'), 'a joined workspace\'s terminals are refused on its server, not here').toBe(true)
    expect(workspaceControl.take(LOCAL_ROOT, SERVER_SCREEN)).toBe(true)
    expect(typing.gate!('ws-local'), 'taken back: the window types').toBe(true)
    workspaceControl.left('laptop')
    win.close()
  })
})

describe('T-I-23.3.31 a joined screen\'s close asks which screens have unsaved edits with a short deadline', () => {
  const ask = (panelIds: string[]) => ipc.handlers.get(CONTROL_UNSAVED_ELSEWHERE)!({}, JOINED_ROOT, panelIds) as Promise<unknown>
  const timed = async (panelIds: string[]) => {
    const start = Date.now()
    const found = await ask(panelIds)
    return { found, ms: Date.now() - start }
  }

  it('the server answers: its screens are named', async () => {
    server.call = async () => ({ ok: true, value: [{ name: 'Server Copy', isServer: true, panelIds: ['p-1'] }] })
    expect((await timed(['p-1'])).found).toStrictEqual([{ name: 'Server Copy', isServer: true, panelIds: ['p-1'] }])
  })

  it('a join that never answers (down or slow): nothing is known once the deadline passes, so the close goes on unasked', async () => {
    server.call = () => new Promise(() => {})
    const { found, ms } = await timed(['p-1'])
    expect(found).toStrictEqual([])
    expect(ms, 'no longer than the deadline, with a little slack').toBeLessThan(UNSAVED_ASK_MS + 750)
    expect(ms).toBeGreaterThanOrEqual(UNSAVED_ASK_MS - 50)
    expect(UNSAVED_ASK_MS, 'about a second or two').toBeLessThanOrEqual(2_000)
  })

  it('the join drops while asked (the call fails): nothing known at once; rejoined, the server answers again', async () => {
    server.call = async () => { throw new Error('the connection closed') }
    const dropped = await timed(['p-1'])
    expect(dropped.found).toStrictEqual([])
    expect(dropped.ms).toBeLessThan(UNSAVED_ASK_MS)
    server.call = async () => ({ ok: true, value: [{ name: 'Server Copy', isServer: true, panelIds: ['p-1'] }] })
    expect((await timed(['p-1'])).found).toStrictEqual([{ name: 'Server Copy', isServer: true, panelIds: ['p-1'] }])
  })
})

describe('T-U-23.3.23 a close no person makes, with a joined screen in control of this app\'s folder (GAP-039)', () => {
  it('names every screen with unsaved edits in the panels, this app\'s windows too, only while a joined screen holds control', () => {
    const win = new FakeWindow(401)
    registerWindow(win as never, 'main')
    setWindowPanels(401, [{ panelId: 'ed-server', type: 'editor', title: 'notes.txt', workspaceId: 'ws-local' } as never])
    workspaceControl.joined(LOCAL_ROOT, 'laptop', 'Work Laptop')
    workspaceControl.reportUnsaved(LOCAL_ROOT, 'laptop', 'w1', ['ed-laptop'])
    workspaceControl.reportUnsaved(LOCAL_ROOT, SERVER_SCREEN, 'w2', ['ed-server'])
    try {
      expect(workspaceControl.holder(LOCAL_ROOT)).toBe('laptop')
      expect(unattendedCloseHolders('ws-local', ['ed-laptop'])).toStrictEqual(['Work Laptop'])
      expect(unattendedCloseHolders('ws-local', ['ed-server']), 'this app\'s own window counts: nobody may be there to be asked').toStrictEqual(['Server Copy'])
      expect(unattendedCloseHolders('ws-local', ['ed-laptop', 'ed-server']).sort()).toStrictEqual(['Server Copy', 'Work Laptop'])
      expect(unattendedCloseHolders('ws-local', ['ed-clean']), 'nobody edited it').toStrictEqual([])
      expect(unattendedCloseHolders('ws-joined', ['ed-laptop']), 'a joined workspace: its server decides').toStrictEqual([])
      expect(workspaceControl.take(LOCAL_ROOT, SERVER_SCREEN)).toBe(true)
      expect(unattendedCloseHolders('ws-local', ['ed-laptop']), 'this app\'s windows in control: asked there, as built').toStrictEqual([])
    } finally {
      workspaceControl.forgetUnsaved(SERVER_SCREEN, 'w2')
      workspaceControl.left('laptop')
    }
    expect(unattendedCloseHolders('ws-local', ['ed-server']), 'nobody joined').toStrictEqual([])
    win.close()
  })
})
