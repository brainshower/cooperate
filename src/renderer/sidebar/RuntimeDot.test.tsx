// @vitest-environment jsdom
// T-U-23.1.41 — the runtime dot (phase 23 C-12). T-I-23.2.33 — a joined server's
// states: hover text and colour per Always-On Server Build Spec C-3 (REQ-003 AC6).
// Test Plans: remote-connection §4.3.1, always-on-server §4.1.3, always-on-server-fixes §4.3.2
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

const runtime = vi.hoisted(() => ({ value: { status: 'local', error: undefined as string | undefined } as Record<string, unknown> }))
vi.mock('../lib/workspace/workspaceRuntime', () => ({ workspaceRuntime: () => runtime.value }))

import type { WorkspaceState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { RuntimeDot } from './RuntimeDot'
import { useServerUpdateStore } from '../stores/serverUpdateStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const ws = { id: 'r', name: 'remote' } as WorkspaceState
const retryRuntime = vi.fn()
const installRuntime = vi.fn()
const selectWorkspace = vi.fn(async () => {})
const initial = useAppStore.getState()
const draw = (status: string, error?: string) => { runtime.value = { status, error }; act(() => root.render(<RuntimeDot workspace={ws} />)) }
const dot = () => host.querySelector<HTMLButtonElement>('[data-runtime-dot]')

function hoverText() {
  act(() => {
    dot()!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    vi.advanceTimersByTime(300)
  })
  return document.querySelector('[role="tooltip"]')!.textContent
}

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  useAppStore.setState({ retryRuntime, installRuntime, selectWorkspace } as never)
  retryRuntime.mockClear(); installRuntime.mockClear(); selectWorkspace.mockClear()
  useServerUpdateStore.setState({ stages: {}, work: {}, blocked: {} })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); useAppStore.setState(initial, true) })

test('a local or healthy workspace shows nothing', () => {
  draw('local'); expect(dot()).toBeNull()
  draw('connected'); expect(dot()).toBeNull()
})

test('T-U-23.1.41 reconnecting is amber, clickable, and runs Reconnect now', () => {
  draw('reconnecting', 'Runtime connection lost')
  expect(dot()!.disabled).toBe(false)
  expect(dot()!.className).toContain('bg-amber-400')
  expect(dot()!.getAttribute('aria-label')).toBe('Reconnecting to this server. Click to try now.')
  act(() => dot()!.click())
  expect(retryRuntime).toHaveBeenCalledWith('r')
  expect(installRuntime).not.toHaveBeenCalled()
})

test('T-U-23.1.41 setting up and connecting are disabled and do nothing', () => {
  for (const [status, tip] of [['installing', 'Setting up this server…'], ['connecting', 'Connecting to this server…']]) {
    draw(status)
    expect(dot()!.disabled).toBe(true)
    expect(dot()!.className).toContain('animate-pulse')
    expect(hoverText()).toBe(tip)
    act(() => dot()!.click())
  }
  expect(retryRuntime).not.toHaveBeenCalled()
  expect(installRuntime).not.toHaveBeenCalled()
})

test('T-U-23.1.41 not set up is red and sets up', () => {
  draw('missing', 'Runtime not installed on host')
  expect(dot()!.className).toContain('bg-red-500')
  // Main's reason is not shown: it may hold internal words.
  expect(hoverText()).toBe('CoOperate isn\'t set up on this server. Click to set up.')
  act(() => dot()!.click())
  expect(installRuntime).toHaveBeenCalledWith('r')
  expect(retryRuntime).not.toHaveBeenCalled()
})

test('T-U-23.1.41 doesn\'t work, update needed and can\'t reach retry and never set up; the first two are amber as their cards\' icons are (Matt, 2026-12-08)', () => {
  const cases: Array<[string, string | undefined, string, 'amber' | 'red']> = [
    ['incompatible', 'daemon too old', 'This server\'s CoOperate doesn\'t work with this computer. Click to try again.', 'amber'],
    ['updateNeeded', 'daemon too old', 'CoOperate needs an update to connect. Click to try again.', 'amber'],
    ['unreachable', 'Operation timed out', 'Can\'t reach this server: Operation timed out. Click to try again.', 'red'],
    ['unreachable', undefined, 'Can\'t reach this server. Click to try again.', 'red'],
    ['disconnected', undefined, 'Can\'t reach this server. Click to try again.', 'red'],
  ]
  for (const [status, error, tip, colour] of cases) {
    draw(status, error)
    expect(dot()!.className, status).toContain(colour === 'amber' ? 'bg-amber-400' : 'bg-red-500')
    expect(dot()!.className, status).not.toContain(colour === 'amber' ? 'bg-red-500' : 'bg-amber-400')
    expect(dot()!.disabled).toBe(false)
    expect(hoverText()).toBe(tip)
    act(() => dot()!.click())
  }
  expect(retryRuntime).toHaveBeenCalledTimes(cases.length)
  expect(installRuntime).not.toHaveBeenCalled()
})

test('T-U-23.1.41 no tooltip says runtime, daemon or host', () => {
  for (const status of ['installing', 'connecting', 'reconnecting', 'missing', 'incompatible', 'updateNeeded', 'unreachable', 'disconnected']) {
    draw(status)
    expect(hoverText()).not.toMatch(/runtime|daemon|\bhost\b/i)
  }
  // Not even when main's reason is in its own words: the card shows that one.
  for (const error of ['Runtime handshake timed out', 'Runtime handshake timed out. Daemon output: node: not found', 'runtime process exited (code 1)']) {
    draw('unreachable', error)
    expect(hoverText()).toBe('Can\'t reach this server. Click to try again.')
    expect(hoverText()).not.toMatch(/runtime|daemon/i)
  }
})

test('T-U-23.1.41 a reason that ends with a full stop gets one full stop, not two', () => {
  draw('unreachable', 'SSH authentication failed for "mbp". OpenSSH reported: mbp: Permission denied (publickey).')
  expect(hoverText()).toBe('Can\'t reach this server: SSH authentication failed for "mbp". OpenSSH reported: mbp: Permission denied (publickey). Click to try again.')
  expect(hoverText()).not.toContain('..')
})

// Always-On Server Build Spec C-3: a joined server too old to join is something to do at the server, not a failure.
test('C-3 a joined server\'s update choice and its wait are amber and show the card; updating is busy; an update on this computer is amber too, with a retry', () => {
  const joinedUpdate = (work: unknown[] | undefined, side = 'server') => {
    runtime.value = { status: 'updateNeeded', updateNeeded: { side, joined: true, localRelease: '2', serverRelease: '1', ...(work ? { work, updateReady: true } : {}) } }
    act(() => root.render(<RuntimeDot workspace={ws} />))
  }
  joinedUpdate([{ kind: 'chat', name: 'Plan', state: 'answering' }])
  expect(dot()!.className).toContain('bg-amber-400')
  expect(dot()!.className).not.toContain('animate-pulse')
  expect(hoverText()).toBe('CoOperate on this server needs an update. Click to see what\'s running.')
  act(() => dot()!.click())
  expect(selectWorkspace).toHaveBeenCalledWith('r')
  expect(retryRuntime).not.toHaveBeenCalled()

  // The offer (nothing running) is a choice too.
  joinedUpdate([])
  expect(dot()!.className).toContain('bg-amber-400')

  // Waiting until idle: still the choice's dot, whatever the retries show meanwhile.
  act(() => useServerUpdateStore.setState({ stages: { r: 'waiting' } }))
  runtime.value = { status: 'connecting' }
  act(() => root.render(<RuntimeDot workspace={ws} />))
  expect(dot()!.className).toContain('bg-amber-400')
  expect(dot()!.disabled).toBe(false)

  // Updating: busy, as setting up, in the card's own words.
  act(() => useServerUpdateStore.setState({ stages: { r: 'updating' } }))
  expect(dot()!.disabled).toBe(true)
  expect(dot()!.className).toContain('animate-pulse')
  expect(hoverText()).toBe('Updating CoOperate on this server…')

  // A server that couldn't list its work: its card's icon is amber, so the dot is
  // amber with a retry (§B.4.8; Design Gaps DGAP-006). An update on this computer:
  // amber too, as its card's icon is (Matt, 2026-12-08), and it retries.
  act(() => useServerUpdateStore.setState({ stages: {} }))
  joinedUpdate(undefined)
  expect(dot()!.className).toContain('bg-amber-400')
  joinedUpdate([], 'computer')
  expect(dot()!.className).toContain('bg-amber-400')
  expect(dot()!.className).not.toContain('bg-red-500')
  act(() => dot()!.click())
  expect(retryRuntime).toHaveBeenCalledWith('r')
})

test('T-I-23.2.33 T-I-23.2.36 each joined-server state has its hover text and the card icon\'s colour; only can\'t reach carries the reason', () => {
  const cases: Array<[Record<string, unknown>, string | null, string, 'amber' | 'red', 'retry' | 'select']> = [
    [{ status: 'notRunning' }, null, 'CoOperate isn\'t running on this server. Click to try again.', 'amber', 'retry'],
    [{ status: 'notRunning', quit: true }, null, 'CoOperate was quit on this server. Click to start it there.', 'amber', 'retry'],
    [{ status: 'cantStart', error: 'start script exited 3' }, null, 'CoOperate couldn\'t start on this server. Click to try again.', 'red', 'retry'],
    [{ status: 'notInstalled', error: 'join-not-installed' }, null, 'CoOperate isn\'t installed on this server. Click to try again.', 'amber', 'retry'],
    [{ status: 'folderLocked', error: 'join-folder-locked' }, null, 'This folder is open in another copy of CoOperate on this server. Click to try again.', 'amber', 'retry'],
    // T-I-23.2.36 (REQ-003 AC7, AC8)
    [{ status: 'servingOff', error: 'join-serving-off' }, null, 'CoOperate on this server doesn\'t accept connections. Click to try again.', 'amber', 'retry'],
    [{ status: 'noXvfb', error: 'join-no-xvfb' }, null, 'CoOperate needs xvfb on this server. Click to try again.', 'amber', 'retry'],
    [{ status: 'updateNeeded', updateNeeded: { side: 'server', joined: true, localRelease: '2', serverRelease: '1', work: [] } }, null, 'This server needs a newer CoOperate installed there. Click to try again.', 'amber', 'retry'],
    [{ status: 'updateNeeded', updateNeeded: { side: 'server', joined: true, localRelease: '2', serverRelease: '1', work: [], updateReady: true } }, null, 'CoOperate on this server needs an update. Click to see what\'s running.', 'amber', 'select'],
    // Update ready but the server couldn't list its work: the card's amber icon (C-1 "can't list"), Retry
    [{ status: 'updateNeeded', updateNeeded: { side: 'server', joined: true, localRelease: '2', serverRelease: '1' } }, null, 'CoOperate needs an update to connect. Click to try again.', 'amber', 'retry'],
    [{ status: 'connecting' }, 'waiting', 'Waiting for this server to finish its work. Click to see what\'s running.', 'amber', 'select'],
    [{ status: 'updateNeeded' }, 'blocked', 'CoOperate on this server didn\'t update. Click to see why.', 'amber', 'select'],
    [{ status: 'unreachable', error: 'Operation timed out', asleep: true }, null, 'Can\'t reach this server: Operation timed out. Click to try again.', 'red', 'retry'],
  ]
  for (const [value, stage, tip, colour, click] of cases) {
    retryRuntime.mockClear(); selectWorkspace.mockClear()
    act(() => useServerUpdateStore.setState({ stages: stage ? { r: stage as never } : {}, blocked: stage === 'blocked' ? { r: 'chat' } : {} }))
    runtime.value = value
    act(() => root.render(<RuntimeDot workspace={ws} />))
    expect(hoverText(), tip).toBe(tip)
    expect(dot()!.getAttribute('aria-label')).toBe(tip)
    expect(dot()!.className, tip).toContain(colour === 'amber' ? 'bg-amber-400' : 'bg-red-500')
    expect(dot()!.className).not.toContain(colour === 'amber' ? 'bg-red-500' : 'bg-amber-400')
    expect(hoverText()).not.toMatch(/srv_|\.sock|join-|exited|E[A-Z]{3,}/)
    expect(dot()!.disabled).toBe(false)
    act(() => dot()!.click())
    if (click === 'select') { expect(selectWorkspace).toHaveBeenCalledWith('r'); expect(retryRuntime).not.toHaveBeenCalled() }
    else { expect(retryRuntime).toHaveBeenCalledWith('r'); expect(selectWorkspace).not.toHaveBeenCalled() }
  }
  // Updating: amber, pulsing, disabled.
  act(() => useServerUpdateStore.setState({ stages: { r: 'updating' }, blocked: {} }))
  expect(hoverText()).toBe('Updating CoOperate on this server…')
  expect(dot()!.className).toContain('bg-amber-400 animate-pulse')
  expect(dot()!.disabled).toBe(true)
})

// T-I-23.3.08 — the dot of a clear Local Network block (Always-On Server Fixes
// REQ-008 AC7; Build Spec C-3): red, the card's reason in one sentence ending
// "Click to try again.", a click retries. A block of a platform with no wording
// keeps today's can't-reach text (PV). Test Plan §4.3.2.
test('T-I-23.3.08 a clear block: a red dot whose hover text names the block, and a click retries', () => {
  const reason = 'ssh: connect to host 192.168.1.108 port 22: No route to host'
  runtime.value = { status: 'unreachable', error: reason, networkBlock: { kind: 'local-network-blocked', platform: 'darwin' } }
  act(() => root.render(<RuntimeDot workspace={ws} />))
  expect(dot()!.className).toContain('bg-red-500')
  expect(hoverText()).toBe('macOS is blocking CoOperate from your local network. Click to try again.')
  expect(dot()!.getAttribute('aria-label')).toBe(hoverText())
  act(() => dot()!.click())
  expect(retryRuntime).toHaveBeenCalledWith('r')

  runtime.value = { status: 'unreachable', error: reason, networkBlock: { kind: 'local-network-blocked', platform: 'linux' } }
  act(() => root.render(<RuntimeDot workspace={ws} />))
  expect(hoverText()).toBe(`Can't reach this server: ${reason.replace(/[.\s]+$/, '')}. Click to try again.`)
  expect(hoverText()).not.toMatch(/macOS|Local Network/)
})
