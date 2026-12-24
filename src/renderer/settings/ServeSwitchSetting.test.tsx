// @vitest-environment jsdom
// The server's own settings — Phase 23.4 (Remote Works Like Local REQ-035 AC1 to AC4;
// Build Spec C-51; board 14 ServerSettings). Test Plan §4.5.15:
// remote-works-like-local
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServeSwitchSetting } from './ServeSwitchSetting'
import { addedDate, ServerComputersSetting } from './ServerComputersSetting'
import { GeneralSettings } from './GeneralSettings'
import { setServedSettings, useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { DEFAULT_SETTINGS } from '../../shared/types'
import type { RemoteLoginView, ServerComputer } from '../../shared/serverComputers'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let host: HTMLDivElement
let root: Root
let remoteLogin: RemoteLoginView
let computers: ServerComputer[] | null
const api = {
  serverRemoteLogin: vi.fn(async () => remoteLogin),
  serverOpenRemoteLogin: vi.fn(async () => true),
  serverComputers: vi.fn(async () => computers ? { ok: true as const, computers: [...computers] } : { ok: false as const }),
  serverRemoveComputer: vi.fn(async (id: string) => { computers = computers!.filter(computer => computer.id !== id); return true }),
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  useSettingsStore.setState(DEFAULT_SETTINGS)
  remoteLogin = { platform: 'darwin', remoteLogin: 'off' }
  computers = [
    { id: 'SHA256:laptop', name: "Sam's MacBook Pro", added: '2026-12-14' },
    { id: 'SHA256:studio', name: 'Studio', added: '2026-11-02' },
  ]
  Object.values(api).forEach(fn => fn.mockClear())
  Object.assign(window, { electronAPI: { ...(window as unknown as { electronAPI?: object }).electronAPI, ...api } })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T & HTMLElement>(selector)
const buttonNamed = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === name)

async function drawSwitch(ownScreen = true) {
  act(() => root.render(<ServeSwitchSetting ownScreen={ownScreen} />))
  await flush()
}

describe('T-I-23.4.29 the Remote Login line', () => {
  it('T-I-23.4.29 a Mac with Remote Login off: the line in the waiting colour and one button that opens that setting (AC1)', async () => {
    await drawSwitch()
    const line = $('[data-remote-login]')!
    expect(line.getAttribute('data-remote-login')).toBe('remoteLoginOffDarwin')
    expect(line.textContent).toContain("Remote Login is off, so other computers can't connect.")
    expect(line.querySelector('.text-status-waiting')).not.toBeNull()
    const buttons = line.querySelectorAll('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].textContent).toBe('Open Remote Login settings')
    act(() => buttons[0].click())
    expect(api.serverOpenRemoteLogin).toHaveBeenCalledExactlyOnceWith()
  })

  it('T-I-23.4.29 Linux with no SSH server listening: the instruction naming openssh-server, and no button (AC2)', async () => {
    remoteLogin = { platform: 'linux', sshServer: 'not-listening' }
    await drawSwitch()
    const line = $('[data-remote-login]')!
    expect(line.textContent).toBe("The SSH server isn't running, so other computers can't connect. Install and run openssh-server.")
    expect(line.querySelector('button')).toBeNull()
  })

  it('T-I-23.4.29 can\'t check on a Mac: it says so and the button stays; can\'t check on Linux keeps the instruction', async () => {
    remoteLogin = { platform: 'darwin', remoteLogin: 'unknown' }
    await drawSwitch()
    expect($('[data-remote-login]')!.textContent).toContain("CoOperate couldn't check Remote Login.")
    expect(buttonNamed('Open Remote Login settings')).toBeDefined()
    remoteLogin = { platform: 'linux', sshServer: 'unknown' }
    act(() => root.unmount())
    root = createRoot(host)
    await drawSwitch()
    expect($('[data-remote-login]')!.getAttribute('data-remote-login')).toBe('sshServerOffLinux')
  })

  it('T-I-23.4.29 nothing when other computers can reach it, when the setting is off, or on a joined screen (AC4)', async () => {
    remoteLogin = { platform: 'darwin', remoteLogin: 'on' }
    await drawSwitch()
    expect($('[data-remote-login]')).toBeNull()
    remoteLogin = { platform: 'darwin', remoteLogin: 'off' }
    useSettingsStore.setState({ acceptConnections: false })
    act(() => root.unmount())
    root = createRoot(host)
    await drawSwitch()
    expect($('[data-remote-login]')).toBeNull()
    expect($('[data-serve-off-hint]')).not.toBeNull()
    useSettingsStore.setState({ acceptConnections: true })
    act(() => root.unmount())
    root = createRoot(host)
    api.serverRemoteLogin.mockClear()
    await drawSwitch(false)
    expect($('[data-remote-login]')).toBeNull()
    expect(api.serverRemoteLogin).not.toHaveBeenCalled()
  })
})

describe('T-I-23.4.29 the computers that can connect', () => {
  async function drawComputers() {
    act(() => root.render(<ServerComputersSetting />))
    await flush()
  }

  it('T-I-23.4.29 each computer by name and the day it was added, each with Remove; the row says what Remove means (AC3)', async () => {
    await drawComputers()
    const rows = [...document.querySelectorAll('[data-server-computer]')]
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toBe(`Sam's MacBook Pro · added ${addedDate('2026-12-14')}Remove`)
    expect(rows[0].querySelector('.text-muted')!.textContent).toContain('· added')
    expect(rows.map(row => row.querySelectorAll('button').length)).toStrictEqual([1, 1])
    expect(document.body.textContent).toContain('Computers that can connect')
    expect(document.body.textContent).toContain('Remove one, and it has to sign in again to connect.')
    expect(addedDate('2026-12-14')).toBe(new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(2026, 11, 14)))
  })

  it('T-I-23.4.29 Remove asks first, naming the computer; Cancel keeps it, Remove takes it off the list', async () => {
    await drawComputers()
    act(() => ([...document.querySelectorAll<HTMLButtonElement>('[data-server-computer] button')][1]).click())
    expect(document.body.textContent).toContain('Remove Studio?')
    expect(document.body.textContent).toContain('It has to sign in again to connect.')
    act(() => buttonNamed('Cancel')!.click())
    expect(api.serverRemoveComputer).not.toHaveBeenCalled()
    expect(document.querySelectorAll('[data-server-computer]')).toHaveLength(2)
    act(() => ([...document.querySelectorAll<HTMLButtonElement>('[data-server-computer] button')][1]).click())
    const confirm = [...document.querySelectorAll('button')].filter(b => b.textContent === 'Remove').pop()!
    await act(async () => { confirm.click() })
    await flush()
    expect(api.serverRemoveComputer).toHaveBeenCalledWith('SHA256:studio')
    expect([...document.querySelectorAll('[data-server-computer]')].map(row => row.textContent)).toStrictEqual([`Sam's MacBook Pro · added ${addedDate('2026-12-14')}Remove`])
  })

  it('T-I-23.4.29 none yet: one line says so; the list can\'t be read: it says that, not "none"', async () => {
    computers = []
    await drawComputers()
    expect($('[data-server-computers-empty]')!.textContent).toBe('No other computers can connect yet.')
    computers = null
    act(() => root.unmount())
    root = createRoot(host)
    await drawComputers()
    expect($('[data-server-computers-empty]')!.textContent).toBe("The computers that can connect can't be read here.")
  })

  it('T-I-23.4.29 not on a joined screen: Settings › General with a joined workspace in front reads neither (AC4)', async () => {
    Object.assign(window.electronAPI, {
      actorList: vi.fn(async () => [{ displayName: 'Sam', kind: 'human', color: '#123456', isSelf: true }]),
      getSleepSetting: vi.fn(async () => ({ reading: { state: 'sleeps', minutes: 1 }, madeByApp: false })),
      servedIdentityGet: vi.fn(async () => ({ reachable: true, displayName: 'Sam at home', color: '#0f766e' })),
      onServedSettingsChanged: vi.fn(() => () => {}),
    })
    useAppStore.setState({ selectedWorkspaceId: 'ws-joined' })
    setServedSettings({ workspaceId: 'ws-joined', serverId: 'srv_home', serverName: 'home-mac', values: {}, overrides: {}, reachable: true })
    try {
      act(() => root.render(<GeneralSettings />))
      await flush()
      expect($('[data-server-computers]')).toBeNull()
      expect($('[data-remote-login]')).toBeNull()
      expect(api.serverComputers).not.toHaveBeenCalled()
      expect(api.serverRemoteLogin).not.toHaveBeenCalled()
    } finally {
      setServedSettings(null)
    }
    act(() => root.unmount())
    root = createRoot(host)
    act(() => root.render(<GeneralSettings />))
    await flush()
    expect($('[data-server-computers]')).not.toBeNull()
    expect($('[data-remote-login]')).not.toBeNull()
  })
})
