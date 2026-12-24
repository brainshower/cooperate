// T-U-23.2.28 — the server switch, "Let other computers connect to this one
// through {{appName}}" (Always-On Server REQ-029 AC1, AC4, AC5, AC6, AC8, AC9).
// Phase 23 sub-phase 2 (Always-On Server), Test Plan §4.2.7:
// always-on-server
import { rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestTemp } from '../../test/testTempFolder'

vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const serveSwitch = await import('./serveSwitch')
const serveState = await import('./serveState')
const { createJoinServer } = await import('./joinServer')
const { serveSocketPath } = await import('./serveRoot')
const { ensureServerId, fileSetUpMarkStore } = await import('./serverIdentity')
const { createScreenServices } = await import('./chatsServed')
const { DEFAULT_SETTINGS } = await import('../../shared/types')

const posixOnly = process.platform === 'win32'
const made: string[] = []

afterEach(() => {
  serveSwitch.resetServeSwitchForTests()
  serveState.resetServeStateForTests()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Send one frame to the server's socket and read lines until it closes. */
function exchange(socketPath: string, frame: object): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const lines: Array<Record<string, unknown>> = []
    let buffered = ''
    const socket = net.createConnection(socketPath)
    socket.on('data', chunk => {
      buffered += chunk.toString('utf8')
      for (let nl = buffered.indexOf('\n'); nl >= 0; nl = buffered.indexOf('\n')) {
        lines.push(JSON.parse(buffered.slice(0, nl)) as Record<string, unknown>)
        buffered = buffered.slice(nl + 1)
        if (lines.length === 1) socket.write(`${JSON.stringify(frame)}\n`)
      }
    })
    socket.on('error', reject)
    socket.on('close', () => resolve(lines))
  })
}

describe('T-U-23.2.28 the server switch', () => {
  it('is on with no saved value, and with anything but false (AC1)', () => {
    expect(DEFAULT_SETTINGS.acceptConnections).toBe(true)
    expect(serveSwitch.servingAllowed()).toBe(true)
    for (const value of [undefined, null, 'off', 0, true]) {
      serveSwitch.setServeSwitchReader(() => value)
      expect(serveSwitch.servingAllowed(), String(value)).toBe(true)
    }
    serveSwitch.setServeSwitchReader(() => { throw new Error('unreadable') })
    expect(serveSwitch.servingAllowed()).toBe(true)
    serveSwitch.setServeSwitchReader(() => false)
    expect(serveSwitch.servingAllowed()).toBe(false)
  })

  it('is read in main on every decision, with no window: a change is seen at once and pushed to listeners (AC4, AC8)', () => {
    let saved: unknown = true
    serveSwitch.setServeSwitchReader(() => saved)
    const told: boolean[] = []
    const stop = serveSwitch.onServeSwitchChange(on => told.push(on))
    saved = false
    expect(serveSwitch.servingAllowed()).toBe(false)
    serveSwitch.serveSwitchChanged()
    saved = true
    serveSwitch.serveSwitchChanged()
    stop()
    serveSwitch.serveSwitchChanged()
    expect(told).toStrictEqual([false, true])
  })

  it('off: the computer is not marked set up as a server, not even by a keep-running start, and closing the last window quits (AC5, REQ-009 AC8, REQ-010 AC7)', () => {
    const root = makeTestTemp('switch-')
    made.push(root)
    serveState.setSetUpMarkStore(fileSetUpMarkStore(root))
    serveSwitch.setServeSwitchReader(() => false)
    serveState.enterKeepRunningMode()
    serveState.setServedScreenCount(1)
    expect(serveState.setUpAsServer()).toBe(false)
    expect(serveState.keepAppWithoutWindows()).toBe(false)
    // Across a restart: nothing was kept.
    serveState.setSetUpMarkStore(fileSetUpMarkStore(root))
    expect(serveState.setUpAsServer()).toBe(false)
    // On: the same start marks it and keeps the app.
    serveSwitch.setServeSwitchReader(() => true)
    serveState.resetServeStateForTests()
    serveState.setSetUpMarkStore(fileSetUpMarkStore(root))
    serveState.enterKeepRunningMode()
    expect(serveState.setUpAsServer()).toBe(true)
    expect(serveState.keepAppWithoutWindows()).toBe(true)
  })

  it('a copy started while off quits after its refusal, or after a while with no one, once (AC5)', () => {
    vi.useFakeTimers()
    try {
      const quit = vi.fn()
      const guard = serveSwitch.quitAfterRefusingWhileOff({ quit, idleMs: 10_000, flushMs: 200 })
      vi.advanceTimersByTime(100)
      expect(quit).not.toHaveBeenCalled()
      guard.refused()
      vi.advanceTimersByTime(200)
      expect(quit).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(20_000)
      expect(quit).toHaveBeenCalledOnce()

      const idle = vi.fn()
      serveSwitch.quitAfterRefusingWhileOff({ quit: idle, idleMs: 10_000 })
      vi.advanceTimersByTime(9_999)
      expect(idle).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(idle).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a joined screen has no way to change it: the services it can call have no settings (AC8)', async () => {
    serveSwitch.setServeSwitchReader(() => true)
    const services = createScreenServices({ screenId: 's1', slot: 1, name: 'the laptop', kind: 'computer', folder: '/w' }, {
      chats: {} as Parameters<typeof createScreenServices>[1]['chats'],
      workspaceFor: async folder => ({ id: 'w', rootPath: folder }),
    })
    for (const service of ['settings', 'serve', 'general']) {
      await expect(services.call(service as never, 'set', ['acceptConnections', false])).resolves.toMatchObject({ ok: false, error: { code: 'unknown' } })
    }
    expect(serveSwitch.servingAllowed()).toBe(true)
  })

  for (const platform of ['darwin', 'linux'] as const) {
    describe.skipIf(posixOnly)(`on ${platform} (AC9)`, () => {
      async function server(on: () => boolean) {
        const root = makeTestTemp('switch-')
        made.push(root)
        const serverId = ensureServerId(root)
        const ensureWorkspace = vi.fn(async () => {})
        const refusedOff = vi.fn()
        const join = createJoinServer({
          root, serverId, release: '9.9.9-test', platform,
          socketPath: serveSocketPath(serverId, { root, platform }),
          backEnd: () => { throw new Error('no back end in this test') },
          backEndScope: 'local',
          bridgeProgram: { node: process.execPath, program: '/nowhere/runtime.cjs' },
          ensureWorkspace,
          servingOn: on,
          onServingOffRefused: refusedOff,
        })
        await join.start()
        return { join, ensureWorkspace, refusedOff }
      }
      const joinFrame = (folder: string) => ({ t: 'join', contract: { oldest: 1, newest: 1 }, folder, screen: { name: 'the laptop', kind: 'computer' } })

      it('off refuses a join with serving-off before the contract or the folder is looked at, and opens no workspace (AC4)', async () => {
        const { join, ensureWorkspace, refusedOff } = await server(() => false)
        try {
          for (const frame of [
            joinFrame(tmpdir()),
            // A contract that doesn't fit, and a folder that isn't there: still the switch.
            { ...joinFrame('/no/such/folder'), contract: { oldest: 50, newest: 60 } },
            // A newer app's work-list request: still the switch.
            { t: 'join-work' },
          ]) {
            const lines = await exchange(join.socketPath, frame)
            expect(lines[0]).toMatchObject({ t: 'join-hello', platform })
            expect(lines[1]).toStrictEqual({ t: 'join-refused', reason: 'serving-off' })
          }
          expect(ensureWorkspace).not.toHaveBeenCalled()
          expect(refusedOff).toHaveBeenCalledTimes(3)
          expect(join.screens()).toStrictEqual([])
        } finally {
          await join.stop()
        }
      })

      it('on: the same join goes past the switch to the folder (AC3)', async () => {
        const { join, ensureWorkspace, refusedOff } = await server(() => true)
        try {
          const lines = await exchange(join.socketPath, { ...joinFrame('/no/such/folder') })
          expect(lines[1]).toStrictEqual({ t: 'join-refused', reason: 'folder' })
          expect(refusedOff).not.toHaveBeenCalled()
          expect(ensureWorkspace).not.toHaveBeenCalled()
        } finally {
          await join.stop()
        }
      })
    })
  }
})
