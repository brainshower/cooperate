// @vitest-environment jsdom
// The server's settings.json edited from a joined screen (Always-On Server Phase B,
// REQ-026 AC1–AC3; Build Spec C-18 GAP-B5, GAP-B6; §H.5 Option A Q-25). Test Plan
// §4.7.1, T-I-23.2.25 (the window's half):
// always-on-server
//
// "Open {{server}}'s settings.json" opens the file in Advanced › Settings file on
// this screen, read and saved through the server's settings service: no panel is
// added to the joined workspace's shared layout (GAP-B6), and this computer's own
// settings.json, opened while joined, doesn't become one either. After a save, one
// line says which keys weren't applied and why (GAP-B5); invalid JSON sends nothing.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdvancedSettings } from './AdvancedSettings'
import { SettingsSearchContext } from './SettingsSearchContext'
import { globalAdvanced } from './registry/global-advanced'
import type { ServedSettingsView } from '../../shared/types'
import { setServedSettings } from '../stores/settingsStore'
import * as fileRouting from '../lib/fs/fileRouting'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let host: HTMLDivElement
let root: Root
let api: Record<string, ReturnType<typeof vi.fn>>

const SERVER_FILE = '{\n  "browserHomepage": "https://home.test/",\n  "acceptConnections": true\n}\n'

function view(over: Partial<ServedSettingsView> = {}): ServedSettingsView {
  return { workspaceId: 'ws-joined', serverId: 'srv_home', serverName: 'home-mac', values: {}, overrides: {}, reachable: true, ...over }
}

beforeEach(() => {
  api = {
    settingsLaunchGpu: vi.fn(async () => false),
    captureGet: vi.fn(async () => null),
    captureServer: vi.fn(async () => null),
    settingsOpenInEditor: vi.fn(async () => '/laptop/userData/settings.json'),
    shellOpenPath: vi.fn(async () => {}),
    servedSettingsFileRead: vi.fn(async () => SERVER_FILE),
    servedSettingsFileWrite: vi.fn(async () => ({ applied: ['browserHomepage'], notApplied: [{ key: 'acceptConnections', reason: 'server-only' }] })),
  }
  Object.assign(window, { electronAPI: new Proxy(api, { get: (target, key) => key in target ? target[key as string] : String(key).startsWith('on') ? () => () => {} : vi.fn(async () => []) }) })
  setServedSettings(null)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setServedSettings(null)
  vi.restoreAllMocks()
})

const render = () => act(async () => root.render(<SettingsSearchContext.Provider value={{ query: '', entries: globalAdvanced }}><AdvancedSettings /></SettingsSearchContext.Provider>))
const click = (selector: string) => act(async () => { host.querySelector<HTMLElement>(selector)!.closest('button')!.click() })
const text = () => host.querySelector<HTMLTextAreaElement>('[data-server-settings-text]')
const type = (value: string) => act(async () => {
  const area = text()!
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value)
  area.dispatchEvent(new Event('input', { bubbles: true }))
})

describe('T-I-23.2.25 the server\'s settings.json on a joined screen', () => {
  it('opens on this screen, read through the server, and never as a panel of the shared layout (GAP-B6)', async () => {
    const asPanel = vi.spyOn(fileRouting, 'openFileAsPanel')
    act(() => setServedSettings(view()))
    await render()
    await click('[data-open-server-json]')
    expect(api.servedSettingsFileRead).toHaveBeenCalledWith('ws-joined')
    expect(text()?.value).toBe(SERVER_FILE)
    expect(asPanel).not.toHaveBeenCalled()
  })

  it('this computer\'s settings.json, opened while joined, opens in this computer\'s app, not in the joined workspace', async () => {
    const asPanel = vi.spyOn(fileRouting, 'openFileAsPanel')
    act(() => setServedSettings(view()))
    await render()
    await click('[data-anchor="open-settings-json"] button')
    expect(api.shellOpenPath).toHaveBeenCalledWith('/laptop/userData/settings.json')
    expect(asPanel).not.toHaveBeenCalled()
  })

  it('a save sends the text to the server and one line names the keys not applied and why (GAP-B5)', async () => {
    act(() => setServedSettings(view()))
    await render()
    await click('[data-open-server-json]')
    const edited = SERVER_FILE.replace('home.test', 'edited.test').replace('true', 'false')
    await type(edited)
    await click('[data-server-settings-save]')
    expect(api.servedSettingsFileWrite).toHaveBeenCalledWith('ws-joined', edited)
    expect(host.querySelector('[data-server-settings-line]')?.textContent)
      .toBe("Not changed: acceptConnections. They're set only at home-mac itself.")
  })

  it('invalid JSON sends nothing and says so; a server that can\'t be reached says it couldn\'t save', async () => {
    act(() => setServedSettings(view()))
    await render()
    await click('[data-open-server-json]')
    await type('{ "browserHomepage": ')
    await click('[data-server-settings-save]')
    expect(api.servedSettingsFileWrite).not.toHaveBeenCalled()
    expect(host.querySelector('[data-server-settings-line]')?.textContent).toBe("That isn't valid JSON, so nothing was saved.")
    api.servedSettingsFileWrite.mockRejectedValueOnce(new Error('not-reachable'))
    await type(SERVER_FILE)
    await click('[data-server-settings-save]')
    expect(host.querySelector('[data-server-settings-line]')?.textContent).toBe("Couldn't save on home-mac now. Nothing was changed.")
  })

  it('the editor closes when the server can\'t be reached, and an older server without the file methods says it can\'t open', async () => {
    act(() => setServedSettings(view()))
    await render()
    await click('[data-open-server-json]')
    expect(text()).not.toBeNull()
    await act(async () => setServedSettings(view({ reachable: false })))
    expect(host.querySelector('[data-server-settings-file]')).toBeNull()
    await act(async () => setServedSettings(view()))
    api.servedSettingsFileRead.mockRejectedValueOnce(new Error('unknown method'))
    await click('[data-open-server-json]')
    expect(text()).toBeNull()
    expect(host.querySelector('[data-server-settings-line]')?.textContent).toBe("Can't open home-mac's settings.json now.")
  })
})
