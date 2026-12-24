// Running terminals — the count that keeping awake and the quit question read, per runtime
// Test Plan: always-on-server §4.2.5
// Keeping awake counts this computer's own running terminals, never a joined server's. The
// activity scan fills the record that `getRunningTerminals` reads; with a runtime given,
// only that runtime's terminals count.
//
// The terminal registry (`./terminal`) is faked: its terminals only come from spawning a PTY
// on a runtime, so this file lists them directly. Each fake runtime answers the activity scan
// from `terminals.activity`.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtyActivity, Runtime } from '../runtime/types'

const terminals = vi.hoisted(() => ({
  runtimeOf: new Map<string, string>(),
  activity: new Map<string, PtyActivity['activity']>(),
  listeners: [] as Array<() => void>,
}))

vi.mock(import('electron'), () => ({ app: { on: () => {} }, ipcMain: { on: () => {} } }) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({ sendToWindow: () => {}, broadcastToAll: () => {}, isAnyWindowFocused: () => true }))
vi.mock(import('./terminal'), () => {
  const runtimes = new Map<string, Runtime>()
  const runtimeFor = (runtimeId: string): Runtime => {
    const runtime = runtimes.get(runtimeId) ?? {
      process: {
        scanActivity: async (ids: string[]) => Object.fromEntries(ids.map(id => [id, {
          activity: terminals.activity.get(id) ?? { type: 'idle' }, agentName: null, agentPresent: false,
        }])),
      },
    } as unknown as Runtime
    runtimes.set(runtimeId, runtime)
    return runtime
  }
  return {
    getTerminalIds: () => [...terminals.runtimeOf.keys()],
    terminalRuntimeOf: (id: string) => terminals.runtimeOf.get(id),
    getRuntimeForTerminal: (id: string) => {
      const runtimeId = terminals.runtimeOf.get(id)
      return runtimeId === undefined ? null : runtimeFor(runtimeId)
    },
    getTerminalOwner: () => 1,
    onTerminalSessionsChanged: (listener: () => void) => { terminals.listeners.push(listener); return () => {} },
  }
})

const { getRunningTerminals, registerHandlers } = await import('./shell')

/** Open (or close) terminals, then let one activity scan run. */
async function terminalsChange(): Promise<void> {
  for (const listener of terminals.listeners) listener()
  await vi.advanceTimersByTimeAsync(1_100)
}

beforeAll(() => {
  registerHandlers()
})

beforeEach(() => {
  vi.useFakeTimers()
  terminals.runtimeOf.set('t-here', 'local')
  terminals.runtimeOf.set('t-server', 'srv_joined')
  terminals.activity.set('t-here', { type: 'running', processName: 'node-here' })
  terminals.activity.set('t-server', { type: 'running', processName: 'node-server' })
})

afterEach(async () => {
  terminals.runtimeOf.clear()
  terminals.activity.clear()
  await terminalsChange()
  vi.useRealTimers()
})

// Covers: T-U-23.2.12
// Requirement: REQ-010: While a terminal runs a foreground process, the keep-awake count for a runtime shall include that terminal only for the runtime that hosts it.
describe('getRunningTerminals', () => {
  it.each([
    ['local', [{ processName: 'node-here' }]],
    ['srv_joined', [{ processName: 'node-server' }]],
    ['srv_other', []],
  ])('counts for runtime %s only the running terminals it hosts', async (runtimeId, expected) => {
    await terminalsChange()

    expect(getRunningTerminals(runtimeId)).toStrictEqual(expected)
  })

  it('counts every running terminal when no runtime is given', async () => {
    await terminalsChange()

    expect(getRunningTerminals()).toStrictEqual([{ processName: 'node-here' }, { processName: 'node-server' }])
  })

  it('leaves out a terminal whose shell is idle', async () => {
    terminals.activity.set('t-here', { type: 'idle' })

    await terminalsChange()

    expect(getRunningTerminals('local')).toStrictEqual([])
  })

  it('leaves out a terminal once it has closed', async () => {
    await terminalsChange()
    terminals.runtimeOf.delete('t-here')

    await terminalsChange()

    expect(getRunningTerminals()).toStrictEqual([{ processName: 'node-server' }])
  })
})
