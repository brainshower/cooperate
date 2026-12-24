// @vitest-environment jsdom
// Phase 23 sub-phase 1, REQ-004 / REQ-005 / REQ-009 / REQ-010: the connection
// card over a remote workspace's canvas (Frontend Build Spec C-1). Each state's
// title, server label, explanation and buttons; the actions they run; the
// reconnect countdown; no Delete and no internal words in any state.
// Test Plans: remote-connection §4.2.2, remote-connection §4.3.1, remote-connection §4.4.2, remote-connection §4.4.3, always-on-server §4.1.1, always-on-server §4.1.3, always-on-server-fixes §4.3.2, always-on-server-fixes §4.5.3, remote-works-like-local §4.5.10
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import type { RuntimeStatus, WorkspaceState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { RuntimeLockOverlay, secondsUntilNextTry } from './RuntimeLockOverlay'
import { useChooserStore } from '../chooser/chooserStore'
import en from '../../shared/i18n/locales/en/common.json'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initialApp = useAppStore.getState()
const retryRuntime = vi.fn(async () => true)
const installRuntime = vi.fn(async () => true)
let host: HTMLDivElement
let root: Root

const connection = { kind: 'server' as const, runtimeId: 'srv_1', host: '192.0.2.108', user: 'fixture-user', port: 2222, remotePath: '/fixture/local-account/proj' }
const server = { setUpCopy: true, localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true }

function draw(runtime: RuntimeStatus | undefined, extra: Partial<WorkspaceState> = {}) {
  const ws = { id: 'r', name: 'remote', color: '', rootPath: 'cooperate-runtime://srv_1/fixture/local-account/proj', panels: {}, worktrees: [], connection, runtime, ...extra } as unknown as WorkspaceState
  act(() => { useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: 'r' } as never) })
  act(() => root.render(<RuntimeLockOverlay />))
}
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const buttons = () => Array.from(host.querySelectorAll('button')).map(b => b.textContent?.trim())
const button = (name: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === name)!
const card = () => $('[data-runtime-card]')!
const shortTime = (ms: number) => new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(ms)

beforeEach(() => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAppStore.setState({ retryRuntime, installRuntime, localRuntimePhase: 'connected' } as never)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAppStore.setState(initialApp, true)
  vi.useRealTimers()
})

/** Every state the card can show, with what each must render. */
const states: Array<{ name: string; runtime: RuntimeStatus; title: string; explanation?: string; buttons: string[] }> = [
  {
    name: 'not set up',
    runtime: { phase: 'missing', error: 'Runtime not installed on host', server },
    title: "CoOperate isn't set up on this server yet",
    explanation: "Set up copies the CoOperate server program to this server. It runs only while you're connected. Nothing in your folders changes.",
    buttons: ['Set up'],
  },
  {
    name: 'setting up',
    runtime: { phase: 'installing' },
    title: 'Setting up this server…',
    explanation: 'This takes a few seconds the first time.',
    buttons: [],
  },
  { name: 'connecting', runtime: { phase: 'connecting' }, title: 'Connecting to this server…', buttons: [] },
  {
    name: "can't reach",
    runtime: { phase: 'unreachable', error: 'ssh: connect to host 192.0.2.108 port 22: Operation timed out' },
    title: "Can't reach this server",
    buttons: ['Retry'],
  },
  {
    name: 'update needed on the server',
    runtime: { phase: 'updateNeeded', updateNeeded: { side: 'server', serverRelease: '0.1.0-dev.12', localRelease: '0.1.0-dev.18' } },
    title: 'Update CoOperate on this server',
    explanation: 'This server has CoOperate 0.1.0-dev.12, which is too old for 0.1.0-dev.18 on this computer. This computer can\'t copy its own because of incompatible processor architectures. Update CoOperate there, then try again.',
    buttons: ['Retry'],
  },
  {
    name: 'update needed on this computer',
    runtime: { phase: 'updateNeeded', updateNeeded: { side: 'computer', serverRelease: '0.2.0', localRelease: '0.1.0-dev.18' } },
    title: 'Update CoOperate on this computer',
    explanation: 'This server has CoOperate 0.2.0, which is too new for 0.1.0-dev.18 on this computer. Update CoOperate on this computer, then try again.',
    buttons: ['Retry'],
  },
  {
    name: 'update needed, no CoOperate on the server',
    runtime: { phase: 'updateNeeded', updateNeeded: { side: 'server', localRelease: '0.1.0-dev.18' } },
    title: 'Update CoOperate on this server',
    explanation: "This computer can't set up fixture-user@192.0.2.108. Install CoOperate there, then try again.",
    buttons: ['Retry'],
  },
  {
    name: "doesn't work, server older",
    runtime: { phase: 'incompatible', incompatible: { serverRelease: '0.1.0-dev.12', localRelease: '0.1.0-dev.18', newer: 'computer' } },
    title: "This server's CoOperate doesn't work with this computer",
    explanation: "This server has CoOperate 0.1.0-dev.12, which doesn't work with 0.1.0-dev.18 on this computer. Set up copies this computer's server program there and leaves its own CoOperate as it is. Or update CoOperate there and try again.",
    buttons: ['Set up', 'Retry'],
  },
  {
    name: "doesn't work, server newer",
    runtime: { phase: 'incompatible', incompatible: { serverRelease: '0.2.0', localRelease: '0.1.0-dev.18', newer: 'server' } },
    title: "This server's CoOperate doesn't work with this computer",
    explanation: "This server has CoOperate 0.2.0, which is newer than CoOperate 0.1.0-dev.18 on this computer and doesn't work with it. Update CoOperate on this computer, or Set up to copy this computer's server program there.",
    buttons: ['Set up', 'Retry'],
  },
  {
    name: 'reconnecting',
    runtime: { phase: 'reconnecting', droppedAt: Date.UTC(2026, 11, 4, 20, 6), nextAttemptAt: Date.now() + 20_000 },
    title: 'Reconnecting to this server…',
    buttons: ['Reconnect now'],
  },
]

describe('the card names the server by its computer name (DGAP-032)', () => {
  it('Reconnecting shows the server\'s computer name, not the connection address, once the server has said it', () => {
    draw({ phase: 'reconnecting', droppedAt: Date.UTC(2026, 11, 4, 20, 6), nextAttemptAt: Date.now() + 20_000 } as RuntimeStatus,
      { connection: { ...connection, host: 'cate-e2e-loopback', user: undefined, serverId: 'srv-id', serverName: 'Server Copy' } } as never)
    expect($('[data-card-title]')!.textContent).toBe('Reconnecting to this server…')
    expect($('[data-card-label]')!.textContent).toBe('Server Copy')
    expect(host.textContent).not.toContain('cate-e2e-loopback')
  })

  it('falls back to the address when the server hasn\'t said its name', () => {
    draw({ phase: 'reconnecting', droppedAt: Date.UTC(2026, 11, 4, 20, 6), nextAttemptAt: Date.now() + 20_000 } as RuntimeStatus,
      { connection: { ...connection, serverName: '' } } as never)
    expect($('[data-card-label]')!.textContent).toBe('fixture-user@192.0.2.108')
  })
})

describe('T-I-23.1.03 each state renders its title, server label, explanation and buttons', () => {
  for (const state of states) {
    it(`T-I-23.1.03 ${state.name}`, () => {
      draw(state.runtime)
      expect($('[data-card-title]')!.textContent).toBe(state.title)
      expect($('[data-card-label]')!.textContent).toBe('fixture-user@192.0.2.108')
      if (state.explanation) expect($('[data-card-explanation]')!.textContent).toBe(state.explanation)
      expect(buttons()).toStrictEqual(state.buttons)
      // Delete appears in no state (REQ-004 AC3).
      expect(host.textContent).not.toMatch(/delete/i)
      // The order never changes: icon, title, label, explanation/reason, buttons.
      const order = Array.from(card().children).map(el =>
        el.hasAttribute('data-card-icon') ? 'icon'
          : el.hasAttribute('data-card-title') ? 'title'
            : el.hasAttribute('data-card-label') ? 'label'
              : el.hasAttribute('data-card-explanation') || el.hasAttribute('data-card-reason') ? 'body'
                : el.hasAttribute('data-card-buttons') ? 'buttons' : '?')
      const expected = ['icon', 'title', 'label', ...(order.includes('body') ? ['body'] : []), ...(state.buttons.length ? ['buttons'] : [])]
      expect(order).toStrictEqual(expected)
      expect(card().className).toContain('w-[300px]')
    })
  }

  it("T-I-23.1.03 no state's text says runtime, daemon or host; main's reason shows only on can't reach", () => {
    for (const state of states) {
      draw(state.runtime)
      const shown = Array.from(card().children)
        .filter(el => !el.hasAttribute('data-card-label') && !el.hasAttribute('data-card-reason'))
        .map(el => el.textContent).join(' ')
      expect(shown, state.name).not.toMatch(/runtime|daemon|\bhost\b|cooperate-runtime:/i)
    }
    // Main's reason on a not-set-up workspace ("Runtime not installed on host") is not shown.
    draw(states[0].runtime)
    expect($('[data-card-reason]')).toBeNull()
  })

  it("T-I-23.1.03 can't reach shows the technical reason small and capped; the explanation is not capped", () => {
    draw({ phase: 'unreachable', error: 'ssh: connect to host 192.0.2.108 port 22: Operation timed out' })
    const reason = $('[data-card-reason]')!
    expect(reason.textContent).toBe('ssh: connect to host 192.0.2.108 port 22: Operation timed out')
    expect(reason.className).toContain('max-h-20')
    expect(reason.className).toContain('text-[11px]')
    draw(states[7].runtime)
    expect($('[data-card-explanation]')!.className).not.toMatch(/max-h/)
    expect($('[data-card-explanation]')!.className).toContain('leading-[16.5px]')
  })

  it('T-I-23.1.03 setting up and connecting show a spinner and no button', () => {
    for (const phase of ['installing', 'connecting'] as const) {
      draw({ phase })
      expect(host.querySelectorAll('button')).toHaveLength(0)
      expect($('[data-card-icon]')!.getAttribute('class')).toContain('animate-spin')
    }
  })

  it("T-I-23.1.03 mismatch icons are amber; can't reach is red", () => {
    for (const s of [states[4], states[7]]) {
      draw(s.runtime)
      expect($('[data-card-icon]')!.getAttribute('class')).toContain('text-status-waiting')
    }
    draw(states[3].runtime)
    expect($('[data-card-icon]')!.getAttribute('class')).toContain('text-status-failed')
  })

  it("T-I-23.1.03 a first connect that can't reach yet has no stored connection: no button (a changed address is a new server, added from the chooser)", () => {
    draw({ phase: 'unreachable', error: 'Could not resolve hostname' }, { connection: undefined })
    expect(buttons()).toStrictEqual([])
    expect($('[data-card-label]')).toBeNull()
  })

  it('T-I-23.1.03 the legacy disconnected phase reads as can\'t reach, with no Delete', () => {
    draw({ phase: 'disconnected', error: 'gone' })
    expect($('[data-card-title]')!.textContent).toBe("Can't reach this server")
    expect(buttons()).toStrictEqual(['Retry'])
  })

  it('T-I-23.1.03 a WSL server is named by its distro', () => {
    draw({ phase: 'connecting' }, { connection: { kind: 'wsl', runtimeId: 'srv_w', distro: 'Ubuntu', distroPath: '/home/me' } as never })
    expect($('[data-card-label]')!.textContent).toBe('Ubuntu')
  })
})

describe('T-I-23.1.04 the buttons run their actions', () => {
  it('T-I-23.1.04 Set up sets up; Retry retries', async () => {
    draw(states[0].runtime)
    act(() => button('Set up').click())
    expect(installRuntime).toHaveBeenCalledWith('r')

    draw(states[3].runtime)
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
  })

  it('T-I-23.1.04 update needed: Retry connects once and never sets up', () => {
    draw(states[4].runtime)
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledTimes(1)
    expect(installRuntime).not.toHaveBeenCalled()
  })
})

describe('T-I-23.1.22 doesn\'t work with this computer', () => {
  it('T-I-23.1.22 Set up starts the set-up; Retry connects once', () => {
    for (const s of [states[7], states[8]]) {
      vi.clearAllMocks()
      draw(s.runtime)
      act(() => button('Set up').click())
      expect(installRuntime).toHaveBeenCalledWith('r')
      act(() => button('Retry').click())
      expect(retryRuntime).toHaveBeenCalledTimes(1)
    }
  })
})

describe('T-I-23.1.10 update needed names the side to update', () => {
  it('T-I-23.1.10 each side and the no-CoOperate wording, all with Retry', () => {
    for (const s of [states[4], states[5], states[6]]) {
      draw(s.runtime)
      expect($('[data-card-title]')!.textContent).toBe(s.title)
      expect($('[data-card-explanation]')!.textContent).toBe(s.explanation)
      expect(buttons()).toStrictEqual(['Retry'])
    }
  })
})

describe('T-I-23.1.06 reconnecting', () => {
  it('T-I-23.1.06 shows the dropped-at time and a countdown that ticks each second, and Reconnect now', () => {
    vi.useFakeTimers()
    const t0 = new Date(2026, 11, 4, 20, 6, 0).getTime()
    vi.setSystemTime(t0)
    draw({ phase: 'reconnecting', droppedAt: t0, nextAttemptAt: t0 + 20_000 })
    const text = () => $('[data-card-explanation]')!.textContent
    expect(text()).toBe(`The connection dropped at ${shortTime(t0)}. Next try in 20 seconds.`)
    act(() => { vi.advanceTimersByTime(1100) })
    expect(text()).toBe(`The connection dropped at ${shortTime(t0)}. Next try in 19 seconds.`)
    act(() => { vi.advanceTimersByTime(18_000) })
    expect(text()).toBe(`The connection dropped at ${shortTime(t0)}. Next try in 1 second.`)
    const now = button('Reconnect now')
    expect(now.disabled).toBe(false)
    act(() => now.click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
    expect(installRuntime).not.toHaveBeenCalled()
  })

  it('T-I-23.1.06 while an attempt runs: "Trying now…" and Reconnect now disabled', () => {
    const t0 = Date.now()
    draw({ phase: 'reconnecting', droppedAt: t0, attempting: true })
    expect($('[data-card-explanation]')!.textContent).toBe(`The connection dropped at ${shortTime(t0)}. Trying now…`)
    expect(button('Reconnect now').disabled).toBe(true)
    expect(button('Reconnect now').className).toContain('disabled:opacity-40')
  })

  it('T-I-23.1.06 a reconnect with no dropped-at time still counts down', () => {
    draw({ phase: 'reconnecting', nextAttemptAt: Date.now() + 4_500 })
    expect($('[data-card-explanation]')!.textContent).toBe('Next try in 5 seconds.')
  })

  it('T-I-23.1.06 a reconnecting status with no schedule keeps Reconnect now usable', () => {
    draw({ phase: 'reconnecting' })
    expect($('[data-card-explanation]')!.textContent).toBe('Trying now…')
    expect(button('Reconnect now').disabled).toBe(false)
  })

  it('T-I-23.1.06 the countdown is shared: it is read from nextAttemptAt, never kept per window', () => {
    expect(secondsUntilNextTry({ nextAttemptAt: 10_000 }, 0)).toBe(10)
    expect(secondsUntilNextTry({ nextAttemptAt: 10_000 }, 9_001)).toBe(1)
    expect(secondsUntilNextTry({ nextAttemptAt: 10_000 }, 10_000)).toBeNull()
    expect(secondsUntilNextTry({ attempting: true, nextAttemptAt: 10_000 }, 0)).toBeNull()
    expect(secondsUntilNextTry({}, 0)).toBeNull()
  })
})

test('T-I-23.1.03 a local workspace keeps its spinner-only blocker; a connected one shows nothing', () => {
  useAppStore.setState({ localRuntimePhase: 'connecting' } as never)
  draw(undefined, { connection: undefined })
  expect($('[data-testid="local-runtime-loading"]')).not.toBeNull()
  expect(host.querySelectorAll('button')).toHaveLength(0)
  draw({ phase: 'connected' })
  expect(host.innerHTML).toBe('')
})

// Always-On Server (phase 23 sub-phase 2), REQ-003 AC1–AC5, REQ-001 AC2; Build Spec C-1, §E.5
// item 6. T-I-23.2.06 (rewritten 2026-12-08: the asleep card's sleep-setting line),
// T-I-23.2.29 (not installed), T-I-23.2.30 (folder open in another copy). Test Plan §4.1.3: always-on-server
describe('T-I-23.2.06 a joined server\'s card states', () => {
  const NOT_INSTALLED_BODY = en.runtimeLock.notInstalledBody.replace(/\{\{appName\}\}/g, 'CoOperate')
  const FOLDER_LOCKED_TITLE = en.runtimeLock.folderLocked.replace(/\{\{appName\}\}/g, 'CoOperate')
  const FOLDER_LOCKED_BODY = en.runtimeLock.folderLockedBody.replace(/\{\{appName\}\}/g, 'CoOperate')
  const joined = { setUpCopy: false, localRelease: '0.1.0-dev.29', processorsMatch: false, canSupply: false, joined: true }
  const joinedStates: Array<{ name: string; runtime: RuntimeStatus; title: string; explanation: string; buttons: string[]; icon: string }> = [
    {
      name: 'not running, nobody logged in there',
      runtime: { phase: 'notRunning', quit: false, error: 'Nobody is logged in on "fixture-user@192.0.2.108", so CoOperate can\'t start there', server: joined },
      title: "CoOperate isn't running on this server",
      explanation: "It can't start until someone logs in on that computer. Log in there, then try again.",
      buttons: ['Retry'],
      icon: 'text-status-waiting',
    },
    {
      name: 'not running, it was quit there',
      runtime: { phase: 'notRunning', quit: true, server: joined },
      title: "CoOperate isn't running on this server",
      explanation: 'It was quit on that computer. Start it there to carry on.',
      buttons: ['Start it there'],
      icon: 'text-status-waiting',
    },
    {
      name: "couldn't start",
      runtime: { phase: 'cantStart', server: joined },
      title: "CoOperate couldn't start on this server",
      explanation: "It stopped while starting. Try again, or open CoOperate on that computer to see what's wrong.",
      buttons: ['Retry'],
      icon: 'text-status-failed',
    },
    {
      name: 'may be asleep, first Connect (no retries)',
      runtime: { phase: 'unreachable', asleep: true, error: 'ssh: connect to host 192.0.2.108 port 22: Operation timed out' },
      title: "Can't reach this server",
      explanation: "It may be asleep or turned off. Leaving CoOperate running there keeps it awake.To keep it awake after CoOperate is quit there, turn off sleep in that computer's power settings.",
      buttons: ['Retry'],
      icon: 'text-status-failed',
    },
    {
      name: 'not installed',
      runtime: { phase: 'notInstalled', error: 'CoOperate isn\'t installed on "fixture-user@192.0.2.108"', server: joined },
      title: "CoOperate isn't installed on this server",
      explanation: NOT_INSTALLED_BODY,
      buttons: ['Retry'],
      icon: 'text-status-waiting',
    },
    {
      name: 'folder open in another copy',
      runtime: { phase: 'folderLocked', error: 'That folder is open in another copy of CoOperate on "fixture-user@192.0.2.108"', server: joined },
      title: FOLDER_LOCKED_TITLE,
      explanation: FOLDER_LOCKED_BODY,
      buttons: ['Retry'],
      icon: 'text-status-waiting',
    },
  ]

  for (const state of joinedStates) {
    it(`T-I-23.2.06 ${state.name}: its words, icon colour and buttons`, () => {
      draw(state.runtime)
      expect($('[data-card-title]')!.textContent).toBe(state.title)
      expect($('[data-card-label]')!.textContent).toBe('fixture-user@192.0.2.108')
      expect($('[data-card-explanation]')!.textContent).toBe(state.explanation)
      expect(buttons()).toStrictEqual(state.buttons)
      expect($('[data-card-icon]')!.getAttribute('class')).toContain(state.icon)
      expect(card().className).toContain('w-[300px]')
      // No internal words, ids or codes outside the reason row (AC4, INV-11).
      const shown = Array.from(card().children).filter(el => !el.hasAttribute('data-card-reason')).map(el => el.textContent).join(' ')
      expect(shown).not.toMatch(/srv_|\.sock|runtime|daemon|E[A-Z]{3,}/)
      // Nothing offers to set up or copy a server program to a joined server (INV-01).
      expect(host.textContent).not.toMatch(/set up|delete/i)
    })
  }

  it('T-I-23.2.06 not running and couldn\'t start show no reason row; may be asleep keeps it below', () => {
    draw(joinedStates[0].runtime)
    expect($('[data-card-reason]')).toBeNull()
    draw(joinedStates[3].runtime)
    expect($('[data-card-reason]')!.textContent).toBe('ssh: connect to host 192.0.2.108 port 22: Operation timed out')
  })

  it('T-I-23.2.06 may be asleep while retries go on: the countdown on its own line, ticking; Retry tries now', () => {
    vi.useFakeTimers()
    const t0 = new Date(2026, 11, 8, 9, 0, 0).getTime()
    vi.setSystemTime(t0)
    draw({ phase: 'unreachable', asleep: true, nextAttemptAt: t0 + 8_000, error: 'Operation timed out' })
    const text = () => $('[data-card-countdown]')!.textContent
    expect(text()).toBe('Next try in 8 seconds.')
    // On its own line, after the sleep setting's line.
    expect($('[data-card-countdown]')!.className).toContain('block')
    expect($('[data-card-sleep-setting] + [data-card-countdown]')).not.toBeNull()
    act(() => { vi.advanceTimersByTime(1100) })
    expect(text()).toMatch(/Next try in 7 seconds\.$/)
    expect(buttons()).toStrictEqual(['Retry'])
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
    draw({ phase: 'unreachable', asleep: true, attempting: true })
    expect(text()).toBe('Trying now…')
  })

  it('T-I-23.2.06 may be asleep names the server\'s own sleep setting by the platform its last join reported; nothing offers to change it', () => {
    const cases: Array<[string | undefined, RegExp]> = [
      ['darwin', /^To keep it awake after CoOperate is quit there, turn off sleep in System Settings on that computer\.$/],
      ['linux', /^To keep it awake after CoOperate is quit there, turn off sleep in Settings › Power on that computer\.$/],
      [undefined, /^To keep it awake after CoOperate is quit there, turn off sleep in that computer's power settings\.$/],
    ]
    for (const [platform, words] of cases) {
      draw({ phase: 'unreachable', asleep: true, error: 'Operation timed out' }, { connection: { ...connection, ...(platform ? { serverPlatform: platform } : {}) } } as never)
      const line = $('[data-card-sleep-setting]')!
      expect(line.textContent).toMatch(words)
      expect(line.className).toContain('block')
      expect(line.className).toContain('mt-1.5')
      expect(buttons()).toStrictEqual(['Retry'])
      expect(Array.from(host.querySelectorAll('button')).some(b => /sleep|setting/i.test(b.textContent ?? ''))).toBe(false)
    }
    // Only the asleep card carries the line.
    draw({ phase: 'unreachable', error: 'Permission denied' }, { connection: { ...connection, serverPlatform: 'darwin' } } as never)
    expect($('[data-card-sleep-setting]')).toBeNull()
  })

  it('T-I-23.2.29 not installed: amber, install-and-open-once words, Retry only; nothing offers Set up', () => {
    draw({ phase: 'notInstalled', server: joined })
    expect($('[data-card-title]')!.textContent).toBe("CoOperate isn't installed on this server")
    expect($('[data-card-explanation]')!.textContent).toBe(NOT_INSTALLED_BODY)
    expect($('[data-card-icon]')!.getAttribute('class')).toContain('text-status-waiting')
    expect(buttons()).toStrictEqual(['Retry'])
    expect(host.textContent).not.toMatch(/set up/i)
    expect($('[data-card-work]')).toBeNull()
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
    expect(installRuntime).not.toHaveBeenCalled()
  })

  it('T-I-23.2.30 folder open in another copy there: says so, with Retry', () => {
    draw({ phase: 'folderLocked', server: joined })
    expect($('[data-card-title]')!.textContent).toBe(FOLDER_LOCKED_TITLE)
    expect($('[data-card-explanation]')!.textContent).toBe(FOLDER_LOCKED_BODY)
    expect(buttons()).toStrictEqual(['Retry'])
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
  })

  // T-I-23.2.36 — serving off (REQ-003 AC7, REQ-029; board Card-ServingOff-After) and needs
  // xvfb (REQ-003 AC8; board Card-NoXvfb-After): amber, their words, Retry only.
  for (const [phase, title, body, must] of [
    ['servingOff', "CoOperate on this server doesn't accept connections", 'At that computer, open Global Settings › General › Server in CoOperate and turn on “Let other computers connect to this one through CoOperate”, then try again.', 'Let other computers connect to this one through CoOperate'],
    ['noXvfb', 'CoOperate needs xvfb on this server', 'Install xvfb on that computer so CoOperate can start there when no one is logged in, then try again.', 'xvfb'],
  ] as const) {
    it(`T-I-23.2.36 ${phase}: amber, its words, Retry only, no countdown, reason row or Edit`, () => {
      draw({ phase, error: phase === 'noXvfb' ? 'CoOperate needs xvfb on "fixture-user@192.0.2.108"' : 'CoOperate on "fixture-user@192.0.2.108" doesn\'t accept connections', server: joined })
      expect($('[data-card-title]')!.textContent).toBe(title)
      expect($('[data-card-explanation]')!.textContent).toBe(body)
      expect($('[data-card-explanation]')!.textContent).toContain(must)
      expect($('[data-card-icon]')!.getAttribute('class')).toContain('text-status-waiting')
      expect(buttons()).toStrictEqual(['Retry'])
      expect($('[data-card-reason]')).toBeNull()
      expect($('[data-card-work]')).toBeNull()
      expect(host.textContent).not.toMatch(/Next try|Trying now|Edit|set up/i)
      expect(host.textContent).not.toMatch(/srv_|\.sock|runtime|daemon|E[A-Z]{3,}/)
      act(() => button('Retry').click())
      expect(retryRuntime).toHaveBeenCalledWith('r')
    })
  }

  it('T-I-23.2.06 Retry and Start it there connect again (the start command), never set up', () => {
    for (const s of joinedStates.filter(state => !/asleep/.test(state.name))) {
      vi.clearAllMocks()
      draw(s.runtime)
      act(() => button(s.buttons[0]).click())
      expect(retryRuntime).toHaveBeenCalledWith('r')
      expect(installRuntime).not.toHaveBeenCalled()
    }
  })

  it('T-I-23.2.06 a joined server outside the contract (older): the update title, no word about copying', () => {
    draw({ phase: 'updateNeeded', updateNeeded: { side: 'server', serverRelease: '0.0.9', localRelease: '0.1.0-dev.29', joined: true }, server: joined })
    expect($('[data-card-title]')!.textContent).toBe('Update CoOperate on this server')
    expect($('[data-card-explanation]')).toBeNull()
    expect(host.textContent).not.toMatch(/copy|processor/i)
    expect(buttons()).toStrictEqual(['Retry'])
  })
})

// T-I-23.3.08 — the card's Local Network blocked state (Always-On Server Fixes
// REQ-008 AC2, AC5, AC6, AC7; Build Spec C-1): what the card says and offers, in
// what order; the countdown while retries go on; today's card, unchanged, for a
// block of a platform with no wording and for every unclear failure.
// (T-I-23.3.09's Connect dialog went with the old connect form: its blocked error is
// Add a server's failed step now, T-I-23.4.25.)
// Test Plan §4.3.2 (PV).
describe('Always-On Server Fixes: a clear Local Network block', () => {
  const block = { kind: 'local-network-blocked' as const, platform: 'darwin' as const }
  const reason = 'ssh: connect to host 192.0.2.108 port 22: No route to host'
  const asleepRuntime: RuntimeStatus = { phase: 'unreachable', asleep: true, error: reason }
  const blockedRuntime: RuntimeStatus = { ...asleepRuntime, networkBlock: block }
  const blockedBody = en.runtimeLock.localNetworkBlockedDarwin.replaceAll('{{appName}}', 'CoOperate')
  let opened: ReturnType<typeof vi.fn>

  beforeEach(() => {
    opened = vi.fn(async () => true)
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = { ...(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI, runtimeOpenLocalNetworkSettings: opened, runtimeWslDistros: async () => [], runtimeSshHosts: async () => [] }
  })

  it('T-I-23.3.08 blocked: can\'t reach\'s title and red icon, the setting named, its button first, Retry secondary; no reason row and no sleep line', () => {
    draw(blockedRuntime)
    expect(card().getAttribute('data-runtime-card')).toBe('localNetworkBlocked')
    expect($('[data-card-title]')!.textContent).toBe(en.runtimeLock.unreachable)
    expect($('[data-card-icon]')!.getAttribute('class')).toContain('text-status-failed')
    expect($('[data-card-explanation]')!.firstChild!.textContent).toBe(blockedBody)
    expect(blockedBody).toContain('System Settings › Privacy & Security › Local Network')
    expect(buttons()).toStrictEqual(['Open Local Network Settings', 'Retry'])
    expect($('[data-btn="open-local-network-settings"]')!.className).toContain(button('Open Local Network Settings').className)
    expect(button('Retry').className).not.toBe(button('Open Local Network Settings').className)
    expect($('[data-card-reason]')).toBeNull()
    expect($('[data-card-sleep-setting]')).toBeNull()
    expect(host.textContent).not.toMatch(/Pi\b|srv_|\.sock|runtime|daemon|E[A-Z]{3,}|the app/)
  })

  it('T-I-23.3.08 the setting\'s button opens the pane and changes nothing else; Retry retries (AC4)', () => {
    draw(blockedRuntime)
    act(() => button('Open Local Network Settings').click())
    expect(opened).toHaveBeenCalledOnce()
    expect(retryRuntime).not.toHaveBeenCalled()
    expect(card().getAttribute('data-runtime-card')).toBe('localNetworkBlocked')
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
  })

  it('T-I-23.3.08 with no stored connection, Retry is absent; the setting\'s button stays', () => {
    draw(blockedRuntime, { connection: undefined } as never)
    expect(buttons()).toStrictEqual(['Open Local Network Settings'])
  })

  it('T-I-23.3.08 while a retry is scheduled the countdown shows and counts down; during an attempt it reads "Trying now…" (AC7)', () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-10T12:00:00Z').getTime()
    vi.setSystemTime(t0)
    draw({ ...blockedRuntime, nextAttemptAt: t0 + 8_000 })
    expect(card().getAttribute('data-runtime-card')).toBe('localNetworkBlocked')
    expect($('[data-card-countdown]')!.textContent).toBe('Next try in 8 seconds.')
    act(() => { vi.advanceTimersByTime(2_000) })
    expect($('[data-card-countdown]')!.textContent).toBe('Next try in 6 seconds.')
    draw({ ...blockedRuntime, attempting: true })
    expect($('[data-card-countdown]')!.textContent).toBe(en.runtimeLock.tryingNow)
  })

  it('T-I-23.3.08 a block of a platform with no wording (Linux), and every unclear failure: today\'s card, byte for byte, with no Local Network words', () => {
    draw(asleepRuntime)
    const today = card().outerHTML
    expect($('[data-card-sleep-setting]')).not.toBeNull()
    draw({ ...asleepRuntime, networkBlock: { kind: 'local-network-blocked', platform: 'linux' } as never })
    expect(card().outerHTML).toBe(today)
    expect(host.textContent).not.toMatch(/Local Network|macOS/)
    expect($('[data-btn="open-local-network-settings"]')).toBeNull()
    draw({ phase: 'unreachable', error: 'ssh: connect to host 192.0.2.108 port 22: Connection refused' })
    expect(card().getAttribute('data-runtime-card')).toBe('unreachable')
    expect(host.textContent).not.toMatch(/Local Network|macOS/)
  })

  // Test Plan §4.3 (Remote Works Like Local REQ-030 AC2 to AC4; Build Spec C-46).
  it('T-I-23.4.26 sign-in refused: S2\'s body, Sign in again first then Retry, no Edit and no password field; Sign in again opens the chooser at its step', () => {
    useChooserStore.setState({ mode: null, step: 'list', signIn: undefined })
    draw({ phase: 'unreachable', signIn: 'refused', error: 'Permission denied (publickey).' })
    expect(card().getAttribute('data-runtime-card')).toBe('signInRefused')
    expect($('[data-card-explanation]')!.textContent).toBe("fixture-user@192.0.2.108 didn't accept this computer's sign-in. It may have been removed on the server.")
    expect(buttons()).toStrictEqual(['Sign in again', 'Retry'])
    expect(button('Sign in again').className).not.toBe(button('Retry').className)
    // Sign in again has the focus, so Return runs it (C-46).
    expect(document.activeElement).toBe(button('Sign in again'))
    expect(host.querySelector('input')).toBeNull()
    expect(host.textContent).not.toMatch(/Edit|password/i)
    // Nothing is asked until Sign in again is chosen (AC4).
    expect(useChooserStore.getState().mode).toBeNull()
    act(() => button('Sign in again').click())
    const asked = useChooserStore.getState()
    expect(asked.mode).toBe('mid-session')
    expect(asked.step).toBe('sign-in')
    expect(asked.signIn).toMatchObject({ start: { user: 'fixture-user', host: '192.0.2.108', port: 2222 }, server: 'fixture-user@192.0.2.108', need: 'refused' })
    expect(asked.signIn!.asked).toBe(false)
    // Signed in: the chooser goes and the workspace connects again.
    act(() => { void asked.signIn!.then('rec') })
    expect(retryRuntime).toHaveBeenCalledWith('r')
    expect(useChooserStore.getState().mode).toBeNull()
    act(() => button('Retry').click())
    expect(retryRuntime).toHaveBeenCalledTimes(2)
  })

  it('T-I-23.4.26 identity changed: A3\'s two texts, Retry, and Clear the saved identity, which opens the chooser with it chosen there; no Edit', () => {
    useChooserStore.setState({ mode: null, step: 'list', signIn: undefined })
    draw({ phase: 'unreachable', signIn: 'identity-changed', error: 'Host key verification failed.' })
    expect(card().getAttribute('data-runtime-card')).toBe('identityChanged')
    expect($('[data-card-explanation]')!.textContent).toContain("The fingerprint fixture-user@192.0.2.108 shows now isn't the one saved before.")
    expect($('[data-card-explanation]')!.textContent).toContain('clear the saved identity and connect again')
    expect(buttons()).toStrictEqual(['Retry', 'Clear the saved identity'])
    expect(host.textContent).not.toMatch(/Edit/)
    // Only the refusal's Sign in again takes the focus.
    expect(document.activeElement).not.toBe(button('Retry'))
    act(() => button('Clear the saved identity').click())
    expect(useChooserStore.getState().signIn).toMatchObject({ need: 'identity-changed', asked: true })
  })

  it('T-I-23.4.26 no state of the card offers Edit, and a refusal never shows without a saved server', () => {
    for (const runtime of [...states.map(state => state.runtime), { phase: 'unreachable', asleep: true } as RuntimeStatus, { phase: 'unreachable', networkBlock: block } as RuntimeStatus]) {
      draw(runtime)
      expect(buttons()).not.toContain('Edit')
    }
    draw({ phase: 'unreachable', signIn: 'refused' }, { connection: { kind: 'wsl', runtimeId: 'srv_w', distro: 'Ubuntu', distroPath: '/home/me' } as never })
    expect(buttons()).not.toContain('Sign in again')
  })
})

// Always-On Server Fixes REQ-022 (fixture-user, 2026-12-12); Build Spec C-1, the quit state's
// looking line. Test Plan §4.1: always-on-server-fixes
describe('T-U-23.3.29 the quit card says it is looking again', () => {
  const joined = { setUpCopy: false, localRelease: '0.1.0-dev.29', processorsMatch: false, canSupply: false, joined: true }

  it('T-U-23.3.29 counts down to the next look on a muted line under the text, then says it is looking; Start it there stays', () => {
    vi.useFakeTimers()
    const t0 = new Date(2026, 11, 12, 21, 0, 0).getTime()
    vi.setSystemTime(t0)
    draw({ phase: 'notRunning', quit: true, attempting: false, nextAttemptAt: t0 + 10_000, server: joined })
    const line = () => $('[data-card-countdown]')
    expect(line()!.textContent).toBe('Looking again in 10 s…')
    // Its own line inside the explanation, in the card's muted text (no new style).
    expect(line()!.className).toContain('block')
    expect($('[data-card-explanation] > [data-card-countdown]')).not.toBeNull()
    expect($('[data-card-explanation]')!.className).toContain('text-muted')
    expect($('[data-card-explanation]')!.textContent).toBe('It was quit on that computer. Start it there to carry on.Looking again in 10 s…')
    act(() => { vi.advanceTimersByTime(3_100) })
    expect(line()!.textContent).toBe('Looking again in 7 s…')
    expect(buttons()).toStrictEqual(['Start it there'])
    act(() => button('Start it there').click())
    expect(retryRuntime).toHaveBeenCalledWith('r')
    draw({ phase: 'notRunning', quit: true, attempting: true, server: joined })
    expect(line()!.textContent).toBe('Looking again…')
    expect(buttons()).toStrictEqual(['Start it there'])
  })

  it('T-U-23.3.29 no line when nothing looks: looking stopped, or the not-logged-in card', () => {
    draw({ phase: 'notRunning', quit: true, server: joined })
    expect($('[data-card-countdown]')).toBeNull()
    draw({ phase: 'notRunning', quit: false, nextAttemptAt: Date.now() + 10_000, server: joined })
    expect($('[data-card-countdown]')).toBeNull()
  })
})
