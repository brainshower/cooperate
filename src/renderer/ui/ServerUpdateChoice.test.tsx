// @vitest-environment jsdom
// T-I-23.2.07 — the update choice on the connection card (Always-On Server
// REQ-005 AC2, AC3; Build Spec C-1, C-2). A joined server too old for this
// computer's join contract, that said what runs there: with work running the
// card lists its chats and terminals and offers "Wait until it's idle" or
// "Update now and stop this work"; with nothing running, only "Update now".
// Then each choice's card (waiting, updating) and what the server answered
// (can't update from here, no answer), and the wait itself: asked again while
// busy, updated once idle, and connected by itself afterwards. A server that
// couldn't say what runs there keeps the plain update card; nothing is guessed.
// No update ready on the server (every build today): Retry only, no list, no
// Wait and no Update now (AC6). T-I-23.2.31 — an update the server's own quit
// gate stopped: the card says it didn't update and why, with Retry (AC7).
// The server is stubbed at the IPC: nothing is updated or installed.
// Test Plan: always-on-server §4.1.5
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import type { RuntimeStatus, ServerUpdateResult, ServerWorkItem, WorkspaceState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { chooseServerUpdate, endServerUpdate, RECONNECT_POLL_MS, UPDATING_GIVE_UP_MS, useServerUpdateStore, WAIT_POLL_MS } from '../stores/serverUpdateStore'
import { RuntimeLockOverlay } from './RuntimeLockOverlay'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initialApp = useAppStore.getState()
const retryRuntime = vi.fn(async () => true)
/** The wait's automatic retries: each passes through connecting (no list) and
 *  comes back refused with the server's list. */
const ensureWorkspaceRuntime = vi.fn(async (_wsId: string, _opts?: { origin?: string }) => {
  // The terminal's process has ended on the server.
  showStatus({ phase: 'connecting' })
  showStatus(tooOld(RUNNING.slice(1)))
  return false
})
function showStatus(runtime: RuntimeStatus) {
  useAppStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, runtime })) }) as never)
}
const updateJoinedServer = vi.fn(async (_connection: unknown, _stopWork: boolean): Promise<ServerUpdateResult> => 'updating')
let host: HTMLDivElement
let root: Root

const connection = { kind: 'server' as const, runtimeId: 'srv_1', host: 'home-mac', user: 'fixture-user', remotePath: '/fixture/local-account/proj', serverId: 'id-home' }
const RUNNING: ServerWorkItem[] = [
  { kind: 'terminal', name: 'Dev server', state: 'running', process: 'npm' },
  { kind: 'chat', name: 'Fix the login page', state: 'answering' },
  { kind: 'chat', name: 'Plan the release', state: 'waitingForYou' },
]

function tooOld(work: ServerWorkItem[] | undefined, extra: { updateReady?: boolean; updateBlocked?: 'chat' | 'extension' } = { updateReady: true }): RuntimeStatus {
  return {
    phase: 'updateNeeded',
    updateNeeded: { side: 'server', serverRelease: '0.1.0-dev.20', localRelease: '0.1.0-dev.29', joined: true, ...(work ? { work } : {}), ...extra },
  }
}

function draw(runtime: RuntimeStatus) {
  const ws = { id: 'r', name: 'remote', color: '', rootPath: 'cooperate-runtime://srv_1/fixture/local-account/proj', panels: {}, worktrees: [], connection, runtime } as unknown as WorkspaceState
  act(() => { useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: 'r' } as never) })
  act(() => root.render(<RuntimeLockOverlay />))
}
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const buttons = () => Array.from(host.querySelectorAll('button')).map(b => b.textContent?.trim())
const button = (name: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === name)!
const rows = () => Array.from(host.querySelectorAll('[data-work-row]')).map(row => row.textContent?.trim())
const flush = async () => { await act(async () => { await Promise.resolve() }) }

beforeEach(() => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { runtimeUpdateJoinedServer: updateJoinedServer }
  updateJoinedServer.mockImplementation(async () => 'updating')
  useAppStore.setState({ retryRuntime, ensureWorkspaceRuntime, localRuntimePhase: 'connected' } as never)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  endServerUpdate('r')
  useAppStore.setState(initialApp, true)
  vi.useRealTimers()
})

describe('T-I-23.2.07 the update choice (REQ-005 AC2, AC3)', () => {
  it('work running: lists the chats, then the terminals, with the choice to wait or update now', () => {
    draw(tooOld(RUNNING))
    expect($('[data-card-title]')!.textContent).toBe('Update CoOperate on this server to connect')
    expect($('[data-card-explanation]')!.textContent).toContain('0.1.0-dev.20, which is too old for 0.1.0-dev.29')
    expect(rows()).toStrictEqual(['Fix the login pageanswering', 'Plan the releasewaiting for you', 'Dev serverrunning npm'])
    expect(buttons()).toStrictEqual(["Wait until it's idle", 'Update now and stop this work'])
    expect(button('Update now and stop this work').className).toContain('text-status-failed')
    // The list sits between the explanation and the buttons (Build Spec C-1 anatomy).
    const order = Array.from(host.querySelectorAll('[data-card-explanation], [data-card-work], [data-card-buttons]')).map(el => el.getAttribute('data-card-work') !== null ? 'work' : el.hasAttribute('data-card-buttons') ? 'buttons' : 'explanation')
    expect(order).toStrictEqual(['explanation', 'work', 'buttons'])
  })

  it('nothing running: the offer only, one button and no list', () => {
    draw(tooOld([]))
    expect($('[data-card-explanation]')!.textContent).toContain('Nothing is running there')
    expect($('[data-card-work]')).toBeNull()
    expect(buttons()).toStrictEqual(['Update now'])
  })

  it('"Update now": the server is asked to update, stopping its work; the card shows it updating, with no buttons', async () => {
    draw(tooOld([]))
    act(() => button('Update now').click())
    await flush()
    expect(updateJoinedServer).toHaveBeenCalledWith(connection, true)
    expect($('[data-runtime-card]')!.getAttribute('data-update-stage')).toBe('updating')
    expect($('[data-card-title]')!.textContent).toBe('Updating CoOperate on this server…')
    expect(host.querySelectorAll('button')).toHaveLength(0)
  })

  it('more than four: four rows, then "and N more"', () => {
    const many: ServerWorkItem[] = Array.from({ length: 6 }, (_, i) => ({ kind: 'chat', name: `Chat ${i + 1}`, state: 'answering' }))
    draw(tooOld(many))
    expect(rows()).toHaveLength(5)
    expect(rows()[4]).toBe('and 2 more')
  })

  it('untitled work is named by its kind; nothing internal is shown', () => {
    draw(tooOld([{ kind: 'chat', name: '', state: 'answering' }, { kind: 'terminal', name: '', state: 'running' }]))
    expect(rows()).toStrictEqual(['Agentanswering', 'Terminalrunning'])
    expect($('[data-runtime-card]')!.textContent).not.toMatch(/srv_|\.sock|runtime|daemon|E[A-Z]{3,}/)
  })

  it('a server that couldn\'t say what runs there keeps the plain update card: Retry only, no list', () => {
    draw(tooOld(undefined))
    expect($('[data-card-title]')!.textContent).toBe('Update CoOperate on this server')
    expect($('[data-card-work]')).toBeNull()
    expect(buttons()).toStrictEqual(['Retry'])
  })

  it('no update ready on the server (every build today): install words naming this computer\'s release, Retry only, no list (AC6)', () => {
    for (const work of [RUNNING, []]) {
      vi.clearAllMocks()
      draw(tooOld(work, {}))
      expect($('[data-card-title]')!.textContent).toBe('Update CoOperate on this server to connect')
      expect($('[data-card-explanation]')!.textContent).toBe('This server has CoOperate 0.1.0-dev.20, which is too old for 0.1.0-dev.29 on this computer. Install CoOperate 0.1.0-dev.29 or newer on that computer, then try again.')
      expect($('[data-card-work]')).toBeNull()
      expect(buttons()).toStrictEqual(['Retry'])
      expect($('[data-card-icon]')!.getAttribute('class')).toContain('text-status-waiting')
      act(() => button('Retry').click())
      expect(retryRuntime).toHaveBeenCalledWith('r')
      expect(updateJoinedServer).not.toHaveBeenCalled()
    }
  })

  it('the server turns out to have no update ready after all: the no-update-ready card, and Retry goes back to the server as it is', async () => {
    updateJoinedServer.mockImplementation(async () => 'unavailable')
    draw(tooOld([]))
    act(() => button('Update now').click())
    await flush()
    expect($('[data-card-explanation]')!.textContent).toBe('This server has CoOperate 0.1.0-dev.20, which is too old for 0.1.0-dev.29 on this computer. Install CoOperate 0.1.0-dev.29 or newer on that computer, then try again.')
    expect(buttons()).toStrictEqual(['Retry'])
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
    expect(useServerUpdateStore.getState().stages.r).toBeUndefined()
  })

  it('no address answers the update: it says so, with Retry', async () => {
    updateJoinedServer.mockImplementation(async () => 'unreachable')
    draw(tooOld([]))
    act(() => button('Update now').click())
    await flush()
    expect($('[data-card-explanation]')!.textContent).toBe("This server didn't answer the update. Try again.")
    expect(buttons()).toStrictEqual(['Retry'])
  })
})

describe('T-I-23.2.07 waiting until the server is idle (REQ-005 AC3)', () => {
  it('waits while busy (the list refreshed), updates once idle, and the card goes when it connects', async () => {
    vi.useFakeTimers()
    let busy = 2
    updateJoinedServer.mockImplementation(async (_c, stopWork) => (stopWork ? 'updating' : busy-- > 0 ? 'busy' : 'updating'))
    draw(tooOld(RUNNING))
    act(() => button("Wait until it's idle").click())
    await flush()
    // Waiting: the live list, and only "Update now and stop this work".
    expect($('[data-card-title]')!.textContent).toBe('Waiting for this server to finish its work…')
    expect(buttons()).toStrictEqual(['Update now and stop this work'])
    expect(updateJoinedServer).toHaveBeenLastCalledWith(connection, false)
    // The list refreshed by an automatic retry, which never starts the server app.
    expect(ensureWorkspaceRuntime).toHaveBeenCalledWith('r', { origin: 'restore' })
    expect(rows()).toStrictEqual(['Fix the login pageanswering', 'Plan the releasewaiting for you'])
    // While a refresh passes through connecting the last list stays on the card.
    act(() => showStatus({ phase: 'connecting' }))
    expect(rows()).toHaveLength(2)
    expect(buttons()).toStrictEqual(['Update now and stop this work'])
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_POLL_MS) })
    expect(updateJoinedServer).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_POLL_MS) })
    expect(updateJoinedServer).toHaveBeenCalledTimes(3)
    expect(updateJoinedServer.mock.calls.every(([, stopWork]) => stopWork === false)).toBe(true)
    expect($('[data-update-stage="updating"]')).not.toBeNull()
    // Reconnects by itself; once connected the choice is forgotten.
    ensureWorkspaceRuntime.mockImplementationOnce(async () => {
      showStatus({ phase: 'connected' })
      return true
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(RECONNECT_POLL_MS) })
    expect($('[data-runtime-card]')).toBeNull()
    expect(useServerUpdateStore.getState().stages.r).toBeUndefined()
  })

  it('"Update now and stop this work" while waiting ends the wait and updates at once', async () => {
    vi.useFakeTimers()
    updateJoinedServer.mockImplementation(async (_c, stopWork) => (stopWork ? 'updating' : 'busy'))
    draw(tooOld(RUNNING))
    act(() => button("Wait until it's idle").click())
    await flush()
    act(() => button('Update now and stop this work').click())
    await flush()
    expect(updateJoinedServer).toHaveBeenLastCalledWith(connection, true)
    expect($('[data-update-stage="updating"]')).not.toBeNull()
    const calls = updateJoinedServer.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 3) })
    // The wait asks no more.
    expect(updateJoinedServer).toHaveBeenCalledTimes(calls)
  })

  it('closing the workspace abandons the wait: nothing more is asked', async () => {
    vi.useFakeTimers()
    updateJoinedServer.mockImplementation(async () => 'busy')
    draw(tooOld(RUNNING))
    const waiting = chooseServerUpdate('r', false)
    await flush()
    act(() => { useAppStore.setState({ workspaces: [], selectedWorkspaceId: null } as never) })
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 3) })
    await waiting
    expect(updateJoinedServer).toHaveBeenCalledTimes(1)
  })
})

describe('T-I-23.2.31 an update the server\'s own quit gate stopped (REQ-005 AC7)', () => {
  const blockedAfterUpdate = async (gate: 'chat' | 'extension' | undefined) => {
    vi.useFakeTimers()
    // The server's restart was stopped: each retry still finds the old release,
    // now saying which gate held (or nothing).
    ensureWorkspaceRuntime.mockImplementation(async () => {
      showStatus(tooOld([], { updateReady: true, ...(gate ? { updateBlocked: gate } : {}) }))
      return false
    })
    draw(tooOld([]))
    act(() => button('Update now').click())
    await flush()
    expect($('[data-update-stage="updating"]')).not.toBeNull()
  }

  it('a chat still answering in a window there: it didn\'t update, because of that chat, with Retry', async () => {
    await blockedAfterUpdate('chat')
    await act(async () => { await vi.advanceTimersByTimeAsync(RECONNECT_POLL_MS) })
    expect($('[data-update-stage="blocked"]')).not.toBeNull()
    expect($('[data-card-title]')!.textContent).toBe("CoOperate on this server didn't update")
    expect($('[data-card-explanation]')!.textContent).toBe('A chat open in a window there is still answering, and it kept CoOperate from restarting. Try again when it has finished.')
    expect(buttons()).toStrictEqual(['Retry'])
    expect($('[data-card-work]')).toBeNull()
    expect($('[data-card-icon]')!.getAttribute('class')).toContain('text-status-waiting')
    // Nothing more is asked of the server: the gate holds.
    const asked = updateJoinedServer.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(RECONNECT_POLL_MS * 4) })
    expect(updateJoinedServer).toHaveBeenCalledTimes(asked)
    // Retry joins again (back to the update card).
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
    expect(useServerUpdateStore.getState().stages.r).toBeUndefined()
  })

  it('an extension there with unsaved changes: its own words', async () => {
    await blockedAfterUpdate('extension')
    await act(async () => { await vi.advanceTimersByTimeAsync(RECONNECT_POLL_MS) })
    expect($('[data-card-explanation]')!.textContent).toBe("An extension open there has changes that aren't saved yet, and they kept CoOperate from restarting. Save or close it on that computer, then try again.")
    expect(buttons()).toStrictEqual(['Retry'])
  })

  it('no answer why within the five-minute wait: the general words', async () => {
    await blockedAfterUpdate(undefined)
    await act(async () => { await vi.advanceTimersByTimeAsync(UPDATING_GIVE_UP_MS - 10 * RECONNECT_POLL_MS) })
    expect($('[data-update-stage="updating"]')).not.toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(11 * RECONNECT_POLL_MS) })
    expect($('[data-update-stage="blocked"]')).not.toBeNull()
    expect($('[data-card-explanation]')!.textContent).toBe('Something on that computer kept CoOperate from restarting. Try again, or update CoOperate there.')
    expect(buttons()).toStrictEqual(['Retry'])
  })
})
