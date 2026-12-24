// Test Plans: cooperate-rename §4.3.3, always-on-server §4.2.6, always-on-server §4.2.7, always-on-server §4.7.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { GeneralSettings } from './GeneralSettings'
import { KeepAwakeSetting } from './KeepAwakeSetting'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { setServedSettings, useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { DEFAULT_SETTINGS } from '../../shared/types'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// The update and privacy rows exist only while the build uses release services
// (shared/localBuild.ts): none today. Their kept code is tested with the switch on.
const services = vi.hoisted(() => ({ on: true }))
vi.mock(import('../../shared/localBuild'), () => ({
  IS_LOCAL_BUILD: false,
  get RELEASE_SERVICES_ENABLED() { return services.on },
  RELEASE_SERVICE_ADDRESSES: { privacyPolicyUrl: 'https://privacy.example.invalid' },
}))
let host: HTMLDivElement, root: Root
beforeEach(() => {
  services.on = true
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  useSettingsStore.setState(DEFAULT_SETTINGS)
  Object.assign(window.electronAPI, {
    actorList: vi.fn(async () => [
      { displayName: 'Matt', kind: 'human', color: '#123456', isSelf: true },
      { id: 'agent-one', displayName: 'Builder', kind: 'agent', color: '#654321', isSelf: false },
    ]),
    actorRenameSelf: vi.fn(async () => {}), actorSetColor: vi.fn(async () => ({ ok: true })),
    showContextMenu: vi.fn(async () => 'color:#654321'), settingsSet: vi.fn(async () => {}),
    getSleepSetting: vi.fn(async () => ({ reading: { state: 'sleeps', minutes: 1 }, madeByApp: false })),
  })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })
test('phase17 T-I-024 Q06 shows only the human identity, with no actor polling or terminate action', async () => {
  vi.useFakeTimers()
  await act(async () => root.render(<GeneralSettings />))
  expect(host.querySelector('input')?.value).toBe('Matt')
  expect(host.textContent).not.toContain('Builder')
  expect(host.textContent).not.toContain('Terminate')
  expect(host.textContent).not.toContain('Default shell')
  await act(async () => vi.advanceTimersByTimeAsync(6000))
  expect(window.electronAPI.actorList).toHaveBeenCalledExactlyOnceWith()
  expect(window.electronAPI.actorList).toHaveBeenCalledWith()
})
test('saves a name on blur and a color through the native palette', async () => {
  await act(async () => root.render(<GeneralSettings />))
  const input = host.querySelector('input')!
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Matthew')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(window.electronAPI.actorRenameSelf).not.toHaveBeenCalled()
  await act(async () => input.blur())
  expect(window.electronAPI.actorRenameSelf).toHaveBeenCalledWith('Matthew')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Change your color"]')!.click())
  expect(window.electronAPI.actorSetColor).toHaveBeenCalledWith(undefined, '#654321')
  expect(window.electronAPI.showContextMenu).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 'color:' })]))
})

test('phase17 T-I-023 shows own name and color, Notifications, Warn before quit, Open Files, beta updates and Privacy', async () => {
  await act(async () => root.render(<GeneralSettings />))
  expect(host.querySelector('input')?.value).toBe('Matt')
  const swatch = host.querySelector<HTMLButtonElement>('[aria-label="Change your color"] span')!
  expect(swatch.style.background).toBe('rgb(18, 52, 86)')
  const subheadings = [...host.querySelectorAll('.settings-subheading')].map(el => el.textContent)
  expect(subheadings).toStrictEqual(['Notifications', 'New workspaces', 'Quitting and updates', 'Server'])
  for (const label of [
    'Notifications',
    "Only when CoOperate isn't in front",
    'Open Files for new workspaces',
    'Warn before quit',
    'Receive beta builds',
  ]) expect(host.querySelector(`[role="switch"][aria-label="${label}"]`), label).not.toBeNull()
  const privacy = [...host.querySelectorAll('button')].find(el => el.textContent === 'Privacy policy')
  expect(privacy).toBeDefined()
  Object.assign(window.electronAPI, { openExternalUrl: vi.fn(async () => {}) })
  await act(async () => privacy!.click())
  expect(window.electronAPI.openExternalUrl).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\//))
})

// Phase 20 (CoOperate Rename), REQ-020. Test Plan: cooperate-rename
test('T-U-20.1.39 with the release services off: no beta-builds or Privacy row, and the group is just "Quitting"', async () => {
  services.on = false
  await act(async () => root.render(<GeneralSettings />))
  expect([...host.querySelectorAll('.settings-subheading')].map(el => el.textContent)).toStrictEqual(['Notifications', 'New workspaces', 'Quitting', 'Server'])
  expect(host.querySelector('[role="switch"][aria-label="Receive beta builds"]')).toBeNull()
  expect(host.querySelector('[data-anchor="updates"]')).toBeNull()
  expect(host.textContent).not.toMatch(/privacy/i)
  expect(host.querySelector('[role="switch"][aria-label="Warn before quit"]')).not.toBeNull()
})

// T-I-23.2.35 — Settings › General › Server (Always-On Server REQ-011 AC2, AC3;
// Build Spec C-11): Turn off sleep… while the computer sleeps; Turn sleep back
// on… only when the app made the change; no button when it never sleeps by the
// person's own choice; "can't be changed" with no button where not available.
describe('T-I-23.2.35 the sleep row', () => {
  const named = (name: string) => [...host.querySelectorAll('button')].find(button => button.textContent === name)
  const flushRow = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const sleepRow = async (state: unknown) => {
    Object.assign(window.electronAPI, {
      getSleepSetting: vi.fn(async () => state),
      turnOffSleep: vi.fn(async () => ({ ok: true })),
      turnSleepBackOn: vi.fn(async () => ({ ok: true })),
    })
    await act(async () => root.render(<KeepAwakeSetting />))
    await flushRow()
  }

  it('sleeps: says so and offers Turn off sleep…; after the change it says it doesn\'t, and offers it back', async () => {
    await sleepRow({ reading: { state: 'sleeps', minutes: 1 }, madeByApp: false })
    expect(host.textContent).toContain('Now: this computer sleeps after 1 minute when plugged in.')
    expect(named('Turn sleep back on…')).toBeUndefined()
    vi.mocked(window.electronAPI.getSleepSetting).mockResolvedValue({ reading: { state: 'never' }, madeByApp: true })
    await act(async () => named('Turn off sleep…')!.click())
    await flushRow()
    expect(window.electronAPI.turnOffSleep).toHaveBeenCalledExactlyOnceWith()
    expect(host.textContent).toContain("Now: this computer doesn't sleep when plugged in.")
    expect(named('Turn off sleep…')).toBeUndefined()
    expect(named('Turn sleep back on…')).toBeDefined()
  })

  it('turned off by the app: Turn sleep back on… restores it through main', async () => {
    await sleepRow({ reading: { state: 'never' }, madeByApp: true })
    vi.mocked(window.electronAPI.getSleepSetting).mockResolvedValue({ reading: { state: 'sleeps', minutes: 10 }, madeByApp: false })
    await act(async () => named('Turn sleep back on…')!.click())
    await flushRow()
    expect(window.electronAPI.turnSleepBackOn).toHaveBeenCalledExactlyOnceWith()
    expect(host.textContent).toContain('Now: this computer sleeps after 10 minutes when plugged in.')
    expect(named('Turn off sleep…')).toBeDefined()
  })

  it('never sleeps by the person\'s own choice: no button at all', async () => {
    await sleepRow({ reading: { state: 'never' }, madeByApp: false })
    expect(host.textContent).toContain("Now: this computer doesn't sleep when plugged in.")
    expect(host.querySelectorAll('button')).toHaveLength(0)
    expect(named('Turn off sleep…')).toBeUndefined()
    expect(named('Turn sleep back on…')).toBeUndefined()
  })

  it('not available (Linux before its round): says it can\'t be changed from the app, no button', async () => {
    await sleepRow({ reading: { state: 'unavailable' }, madeByApp: false })
    expect(host.textContent).toContain("This computer's sleep setting can't be changed from CoOperate.")
    expect(host.querySelectorAll('button')).toHaveLength(0)
    expect(named('Turn off sleep…')).toBeUndefined()
    expect(named('Turn sleep back on…')).toBeUndefined()
  })

  it('a change that didn\'t go through shows the notice and keeps the button', async () => {
    await sleepRow({ reading: { state: 'sleeps', minutes: 1 }, madeByApp: false })
    vi.mocked(window.electronAPI.turnOffSleep).mockResolvedValue({ ok: false, reason: 'cancelled' })
    await act(async () => named('Turn off sleep…')!.click())
    await flushRow()
    expect(useTransientNoticeStore.getState().notice?.text).toBe("Couldn't change the sleep setting. Nothing was changed.")
    expect(named('Turn off sleep…')).toBeDefined()
  })

  it('its text is one sentence with a closed "More about sleep" that opens to its four lines (REQ-011 AC6, C-11a)', async () => {
    await sleepRow({ reading: { state: 'sleeps', minutes: 1 }, madeByApp: false })
    const row = host.querySelector('[data-anchor="keep-awake"]')!
    expect(row.textContent).toContain("After you quit CoOperate fully, this computer may go to sleep, and your other computers can't reach it. Turning sleep off keeps it reachable.")
    // The long description is retired.
    expect(row.textContent).not.toContain('While this computer serves your other computers')
    const more = row.querySelector<HTMLDetailsElement>('details')!
    expect(more.open).toBe(false)
    expect(more.querySelector('summary')!.textContent).toBe('▸ More about sleep')
    await act(async () => { more.open = true; more.dispatchEvent(new Event('toggle')) })
    expect(more.querySelector('summary')!.textContent).toBe('▾ More about sleep')
    expect([...more.querySelectorAll('li')].map(li => li.textContent)).toStrictEqual([
      'While CoOperate runs and other computers can connect, it keeps this computer awake. The display can still turn off.',
      "After a full quit, this computer's own sleep setting applies again.",
      "Turning sleep off changes that setting, so this computer doesn't sleep while plugged in, even when CoOperate isn't running.",
      "The system asks for this computer's password.",
    ])
  })

  it('with the server switch off the row is not rendered, and it comes back when the switch is on (REQ-011 AC6)', async () => {
    await sleepRow({ reading: { state: 'sleeps', minutes: 1 }, madeByApp: false })
    expect(host.querySelector('[data-anchor="keep-awake"]')).not.toBeNull()
    await act(async () => root.render(<KeepAwakeSetting servingOn={false} />))
    await flushRow()
    expect(host.querySelector('[data-anchor="keep-awake"]')).toBeNull()
    expect(named('Turn off sleep…')).toBeUndefined()
    expect(host.textContent).toBe('')
    await act(async () => root.render(<KeepAwakeSetting servingOn />))
    await flushRow()
    expect(named('Turn off sleep…')).toBeDefined()
  })
})

// T-I-23.2.39 — Matt, 2026-12-08 afternoon, answer 5 (REQ-011 AC6, REQ-029 AC7;
// board Settings-Serve-Off-SleepChanged-After): the switch off and the app had
// turned sleep off: one line in the sleep row's place, with Turn sleep back on….
describe('T-I-23.2.39 the switch off, sleep turned off by the app', () => {
  const named = (name: string) => [...host.querySelectorAll('button')].find(button => button.textContent === name)
  const flushRow = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const offWith = async (state: unknown, servingOn = false) => {
    Object.assign(window.electronAPI, {
      getSleepSetting: vi.fn(async () => state),
      turnOffSleep: vi.fn(async () => ({ ok: true })),
      turnSleepBackOn: vi.fn(async () => ({ ok: true })),
    })
    await act(async () => root.render(<KeepAwakeSetting servingOn={servingOn} />))
    await flushRow()
  }

  it('one line with Turn sleep back on…, which restores it through main; then the line goes', async () => {
    await offWith({ reading: { state: 'never' }, madeByApp: true })
    const line = host.querySelector('[data-sleep-changed]')!
    expect(line.textContent).toBe('CoOperate turned off sleep on this computer, so it stays awake when plugged in.Turn sleep back on…')
    expect(host.querySelector('[data-srow]')).toBeNull()
    expect(host.querySelectorAll('button')).toHaveLength(1)
    vi.mocked(window.electronAPI.getSleepSetting).mockResolvedValue({ reading: { state: 'sleeps', minutes: 10 }, madeByApp: false })
    await act(async () => named('Turn sleep back on…')!.click())
    await flushRow()
    expect(window.electronAPI.turnSleepBackOn).toHaveBeenCalledExactlyOnceWith()
    expect(host.querySelector('[data-sleep-changed]')).toBeNull()
    expect(host.textContent).toBe('')
  })

  for (const [what, state] of [
    ['it sleeps', { reading: { state: 'sleeps', minutes: 1 }, madeByApp: false }],
    ['it never sleeps by the person\'s own choice', { reading: { state: 'never' }, madeByApp: false }],
    ['the setting is not available', { reading: { state: 'unavailable' }, madeByApp: false }],
  ] as const) {
    it(`off and ${what}: nothing in the row's place`, async () => {
      await offWith(state)
      expect(host.querySelector('[data-sleep-changed]')).toBeNull()
      expect(host.textContent).toBe('')
    })
  }

  it('on: the sleep row with its own Turn sleep back on…, and no line', async () => {
    await offWith({ reading: { state: 'never' }, madeByApp: true }, true)
    expect(host.querySelector('[data-sleep-changed]')).toBeNull()
    expect(host.querySelector('[data-anchor="keep-awake"]')).not.toBeNull()
    expect(named('Turn sleep back on…')).toBeDefined()
  })
})

// T-I-23.2.37 — the server switch (Always-On Server REQ-029 AC1, AC2, AC7; Build
// Spec C-11a; boards Settings-Serve-After, -More-After, -Off-After).
describe('T-I-23.2.37 the server switch', () => {
  const serverRows = () => {
    const heading = [...host.querySelectorAll('.settings-subheading')].find(el => el.textContent === 'Server')!
    return [...heading.nextElementSibling!.querySelectorAll('[data-srow]')]
  }
  const warnRow = () => host.querySelector('[role="switch"][aria-label="Warn before quit"]')!.closest('[data-srow]')!
  const render = async () => {
    await act(async () => root.render(<GeneralSettings />))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }

  it('on by default: first in the Server group, its sentence, a closed More about connecting with five lines; the sleep row second; the serving line under Warn before quit', async () => {
    expect(DEFAULT_SETTINGS.acceptConnections).toBe(true)
    await render()
    const rows = serverRows()
    // Then the computers that can connect, on the server's own screen (REQ-035; ServeSwitchSetting.test.tsx).
    expect(rows).toHaveLength(3)
    expect(rows[2].querySelector('[data-server-computers]')).not.toBeNull()
    const toggle = rows[0].querySelector('[role="switch"]')!
    expect(toggle.getAttribute('aria-label')).toBe('Let other computers connect to this one through CoOperate')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(rows[0].textContent).toContain("Your other computers can open this computer's workspaces in CoOperate and work in them, live.")
    expect(rows[0].querySelector('[data-serve-off-hint]')).toBeNull()
    const more = rows[0].querySelector<HTMLDetailsElement>('details')!
    expect(more.open).toBe(false)
    expect(more.querySelector('summary')!.textContent).toBe('▸ More about connecting')
    expect([...more.querySelectorAll('li')].map(li => li.textContent)).toStrictEqual([
      'They connect over SSH, with your login on this computer.',
      'Every computer sees the same canvas, chats and terminals.',
      'Work the agent starts here keeps running after they disconnect.',
      'While another computer is connected, or work is running, CoOperate keeps this computer awake. The display can still turn off.',
      'Turn this off on a computer that only connects to others, like a laptop. It then sleeps as it normally would.',
    ])
    expect(rows[1].getAttribute('data-anchor')).toBe('keep-awake')
    expect(warnRow().querySelector('[data-warn-serving]')!.textContent).toBe("Other computers can connect to this one. The warning lets you choose Quit and Keep Server Running, so their work and the agent's keep going.")
  })

  it('off: the off hint, no sleep row, no serving line under Warn before quit; toggling saves this computer\'s setting', async () => {
    await render()
    await act(async () => (serverRows()[0].querySelector<HTMLButtonElement>('[role="switch"]')!).click())
    expect(window.electronAPI.settingsSet).toHaveBeenCalledWith('acceptConnections', false)
    expect(useSettingsStore.getState().acceptConnections).toBe(false)
    const rows = serverRows()
    expect(rows).toHaveLength(2)
    expect(rows[0].querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false')
    expect(rows[0].querySelector('[data-serve-off-hint]')!.textContent).toBe("Off: other computers can't connect to this one, and CoOperate doesn't keep it awake.")
    expect(host.querySelector('[data-anchor="keep-awake"]')).toBeNull()
    expect(warnRow().querySelector('[data-warn-serving]')).toBeNull()
    // On again: the sleep row and the line are back.
    await act(async () => (serverRows()[0].querySelector<HTMLButtonElement>('[role="switch"]')!).click())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(window.electronAPI.settingsSet).toHaveBeenLastCalledWith('acceptConnections', true)
    expect(serverRows()).toHaveLength(3)
    expect(warnRow().querySelector('[data-warn-serving]')).not.toBeNull()
  })

  it('a saved off is shown off, with the sleep row hidden (no saved value counts as on)', async () => {
    useSettingsStore.setState({ acceptConnections: false })
    await render()
    expect(serverRows()).toHaveLength(2)
    expect(serverRows()[0].querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false')
  })
})

// Always-On Server Phase B, configuration-ownership.md Q-23, Test Plan T-I-23.2.42
// (the window's half): with a joined workspace in front, your name and colour are
// the server's, marked so; changes go there, never to this computer's actor; while
// the server can't be reached the row is read-only with the reason.
describe('T-I-23.2.42 your name and colour while joined', () => {
  const joinedView = { workspaceId: 'ws-joined', serverId: 'srv_home', serverName: 'home-mac', values: {}, overrides: {}, reachable: true }
  beforeEach(() => {
    useAppStore.setState({ selectedWorkspaceId: 'ws-joined' })
    setServedSettings(joinedView)
    Object.assign(window.electronAPI, {
      servedIdentityGet: vi.fn(async () => ({ reachable: true, displayName: 'Matt at home', color: '#0f766e' })),
      servedIdentitySet: vi.fn(async () => {}),
      onServedSettingsChanged: vi.fn(() => () => {}),
    })
  })
  afterEach(() => { setServedSettings(null) })

  it('shows the server\'s name with its mark, and saves a name and colour there only', async () => {
    await act(async () => root.render(<GeneralSettings />))
    const row = host.querySelector('[data-anchor="your-name-and-color"]')!
    expect(row.querySelector('[data-side-mark="server"]')?.textContent).toBe('On home-mac')
    const input = row.querySelector('input')!
    expect(input.value).toBe('Matt at home')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Matthew')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.focus(); input.blur() })
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Change your color"]')!.click())
    expect(window.electronAPI.servedIdentitySet).toHaveBeenCalledWith('ws-joined', { displayName: 'Matthew' })
    expect(window.electronAPI.servedIdentitySet).toHaveBeenCalledWith('ws-joined', { color: '#654321' })
    expect(window.electronAPI.actorRenameSelf).not.toHaveBeenCalled()
    expect(window.electronAPI.actorSetColor).not.toHaveBeenCalled()
  })

  it('a change of the server\'s other settings doesn\'t overwrite a name being typed', async () => {
    let told: () => void = () => {}
    Object.assign(window.electronAPI, { onServedSettingsChanged: vi.fn((callback: () => void) => { told = callback; return () => {} }) })
    await act(async () => root.render(<GeneralSettings />))
    const input = host.querySelector<HTMLInputElement>('[data-anchor="your-name-and-color"] input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Matth')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => told())
    expect(window.electronAPI.servedIdentityGet).toHaveBeenCalledTimes(2)
    expect(input.value).toBe('Matth')
  })

  it('while the server can\'t be reached, the row is read-only and says why', async () => {
    Object.assign(window.electronAPI, { servedIdentityGet: vi.fn(async () => ({ reachable: false })) })
    await act(async () => root.render(<GeneralSettings />))
    const row = host.querySelector('[data-anchor="your-name-and-color"]')!
    expect(row.querySelector('input')!.disabled).toBe(true)
    expect(row.querySelector<HTMLButtonElement>('[aria-label="Change your color"]')!.disabled).toBe(true)
    expect(row.textContent).toContain("Can't reach home-mac now.")
    expect(window.electronAPI.actorList).not.toHaveBeenCalled()
  })

  it('working locally (no joined workspace in front): this computer\'s own, with no mark', async () => {
    setServedSettings(null)
    await act(async () => root.render(<GeneralSettings />))
    expect(host.querySelector('[data-side-mark]')).toBeNull()
    expect(window.electronAPI.servedIdentityGet).not.toHaveBeenCalled()
    expect(host.querySelector('input')?.value).toBe('Matt')
  })
})
