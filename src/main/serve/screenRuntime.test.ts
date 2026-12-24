// Always-On Server T-I-23.2.25 (REQ-026 AC5, GAP-032): the server's side of a joined
// screen's terminal. Whatever env a screen sends (an older or altered joining app may
// still send its CLI endpoint, token and agent credential), the shell on the server is
// started without any of the names this app hands its processes, so it can't reach the
// screen's app or act as one of the screen's agents; other env is kept.
// Test Plans: always-on-server §4.11.1, always-on-server-fixes §4.5.3
import { describe, expect, it, vi } from 'vitest'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { createTerminalHub } from '../workspaceModel/terminals'
import type { Runtime } from '../runtime/types'
import { screenRuntime, screenTerminalEnv } from './screenRuntime'

function backEnd() {
  const create = vi.fn(async (options: { id?: string }) => ({ id: options.id ?? 'pty-1', pid: 1, shell: '/bin/sh' }))
  return { create, runtime: { id: 'local', process: { create, kill: vi.fn(), write: vi.fn() } } as unknown as Runtime }
}

describe('a screen\'s terminal on the server carries none of the screen\'s CLI', () => {
  it('the attack case: a screen sends its CLI endpoint, token and agent credential; the server\'s shell gets none', async () => {
    const { create, runtime } = backEnd()
    const screen = screenRuntime(() => runtime, { slot: 1, backEndScope: 'local', folder: '/srv/project', terminals: createTerminalHub(), mayType: () => true })
    await screen.runtime.process.create({
      cols: 80, rows: 24, cwd: '/srv/project', panelId: 'panel-1',
      env: {
        [ENV_NAMES.API]: 'http://127.0.0.1:4100', [ENV_NAMES.TOKEN]: 'laptop-token',
        [ENV_NAMES.ACTOR_TOKEN]: 'laptop-agent', [ENV_NAMES.CLI_SESSION_ID]: 'session', [ENV_NAMES.PANEL_ID]: 'panel-1',
        EDITOR: 'vim',
      },
    } as never, () => {}, () => {})
    const env = (create.mock.calls[0][0] as { env?: Record<string, string> }).env
    expect(env).toStrictEqual({ EDITOR: 'vim' })
  })

  it('nothing left: no env at all; none sent: none', () => {
    expect(screenTerminalEnv({ [ENV_NAMES.API]: 'x', [ENV_NAMES.TOKEN]: 'y' })).toBeUndefined()
    expect(screenTerminalEnv(undefined)).toBeUndefined()
  })
})

// GAP-046: a screen starts no extension server on the server and opens no listener
// there, whoever is in control; the back end is never asked.
describe('a screen starts no extension server and opens no listener on the server', () => {
  function serverBackEnd() {
    const start = vi.fn(async () => ({ id: 's', pid: 1, port: 7001 }))
    const stop = vi.fn()
    const listen = vi.fn(async () => ({ port: 4100 }))
    const stopListen = vi.fn()
    const open = vi.fn(async () => {})
    const runtime = { id: 'local', server: { start, stop }, tunnel: { listen, stopListen, open } } as unknown as Runtime
    return { start, stop, listen, stopListen, open, runtime }
  }
  const startOptions = { id: 'extsrv_x', command: ['node', 'server.js'], cwd: '/ext', env: { [ENV_NAMES.API]: 'http://127.0.0.1:4100', [ENV_NAMES.TOKEN]: 'laptop-token' } }

  it.each([['in control', true], ['not in control', false]])('T-I-23.2.47 the attack case, %s: server.start is refused and the back end starts nothing', async (_label, inControl) => {
    const back = serverBackEnd()
    const screen = screenRuntime(() => back.runtime, { slot: 1, backEndScope: 'local', folder: '/srv/project', mayType: () => inControl })
    await expect(screen.runtime.server.start(startOptions as never, () => {}, () => {})).rejects.toMatchObject({ code: 'extension-server-server-only' })
    expect(back.start).not.toHaveBeenCalled()
  })

  it.each([['in control', true], ['not in control', false]])('T-I-23.2.47 the attack case, %s: tunnel.listen is refused and no listener is opened on the server', async (_label, inControl) => {
    const back = serverBackEnd()
    const screen = screenRuntime(() => back.runtime, { slot: 1, backEndScope: 'local', folder: '/srv/project', mayType: () => inControl })
    await expect(screen.runtime.tunnel.listen('cateapi-x', () => {}, () => {}, () => {})).rejects.toMatchObject({ code: 'listener-server-only' })
    expect(back.listen).not.toHaveBeenCalled()
  })

  it('stopping changes nothing on the server: a screen can\'t stop a server or listener it never started', () => {
    const back = serverBackEnd()
    const screen = screenRuntime(() => back.runtime, { slot: 1, backEndScope: 'local' })
    screen.runtime.server.stop('extsrv_server_own')
    screen.runtime.tunnel.stopListen('cateapi-server-own')
    expect(back.stop).not.toHaveBeenCalled()
    expect(back.stopListen).not.toHaveBeenCalled()
  })

  it('the normal case: a tunnel to a port on the server still opens (a browser or panel connection), and release stops no listener', async () => {
    const back = serverBackEnd()
    const screen = screenRuntime(() => back.runtime, { slot: 1, backEndScope: 'local' })
    await screen.runtime.tunnel.open('c1', 3000, () => {}, () => {})
    expect(back.open).toHaveBeenCalledWith('c1', 3000, expect.any(Function), expect.any(Function))
    await screen.release()
    expect(back.stopListen).not.toHaveBeenCalled()
  })
})

// Always-On Server Fixes REQ-022 (two-Mac round, 2026-12-12): the server's quit closes
// its back end's connection, which ends a screen's shells with `connectionClosed`; the
// screen is told why, so it shows the dropped-connection state, not a plain exit. And a
// terminal placed later in a panel of the screen's folder is told to the screen.
describe('T-U-23.3.30 a screen\'s terminals across the server\'s quit and restart', () => {
  function endingBackEnd() {
    const exits = new Map<string, (id: string, code: number, reason?: 'connectionClosed') => void>()
    const create = vi.fn(async (options: { id?: string }, _onData: unknown, onExit: (id: string, code: number, reason?: 'connectionClosed') => void) => {
      exits.set(options.id!, onExit)
      return { id: options.id!, pid: 1, shell: '/bin/sh' }
    })
    return { exits, runtime: { id: 'local', process: { create, kill: vi.fn(), write: vi.fn() } } as unknown as Runtime }
  }

  it('a shell ended by the back end\'s connection closing reaches the screen that started it, and one following it, with that reason; one exiting on its own with none', async () => {
    const back = endingBackEnd()
    const hub = createTerminalHub()
    const starter = screenRuntime(() => back.runtime, { slot: 1, backEndScope: 'local', folder: '/srv/project', terminals: hub, mayType: () => true })
    const follower = screenRuntime(() => back.runtime, { slot: 2, backEndScope: 'local', folder: '/srv/project', terminals: hub, mayType: () => true })
    const ended: Array<[string, number, string | undefined]> = []
    await starter.runtime.process.create({ id: 'pty-a', cols: 80, rows: 24, panelId: 'panel-a' } as never, () => {}, (id, code, reason) => ended.push([`starter ${id}`, code, reason]))
    await starter.runtime.process.create({ id: 'pty-b', cols: 80, rows: 24, panelId: 'panel-b' } as never, () => {}, (id, code, reason) => ended.push([`starter ${id}`, code, reason]))
    await follower.runtime.process.attach!({ panelId: 'panel-a' }, () => {}, (id, code, reason) => ended.push([`follower ${id}`, code, reason]))
    back.exits.get('pty-a')!('pty-a', -1, 'connectionClosed')
    back.exits.get('pty-b')!('pty-b', 0)
    expect(ended).toStrictEqual([
      ['starter pty-a', -1, 'connectionClosed'],
      ['follower pty-a', -1, 'connectionClosed'],
      ['starter pty-b', 0, undefined],
    ])
  })

  it('the hub tells each placement, until the listener stops', () => {
    const hub = createTerminalHub()
    const placed: string[] = []
    const stop = hub.onPlaced((id, place) => placed.push(`${id}@${place.panelId}`))
    hub.place('pty-1', { folder: '/srv/project', panelId: 'panel-a' })
    hub.place('pty-2', { folder: '/srv/project', panelId: 'panel-a' })
    stop()
    hub.place('pty-3', { folder: '/srv/project', panelId: 'panel-b' })
    expect(placed).toStrictEqual(['pty-1@panel-a', 'pty-2@panel-a'])
  })
})
