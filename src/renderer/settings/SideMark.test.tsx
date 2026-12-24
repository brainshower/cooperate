// @vitest-environment jsdom
// Settings' two sides in a window (Always-On Server Phase B, REQ-026 AC1–AC3, AC6;
// Build Spec C-18, §H.5 Option A). Test Plan §4.7.1, T-I-23.2.25 (the window's half):
// always-on-server
//
// With a joined workspace in front the store shows the server's S values and its
// D-override values; an S change goes to the server (and is taken back when the
// server refuses it); a D-override change is an override kept here and never sent;
// "Use {{server}}'s" drops it; a D change stays this computer's. The marks show
// only while a joined workspace is in front and name its server (two servers);
// while the server can't be reached its S rows are read-only with the reason.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiSettings } from './AiSettings'
import { AdvancedSettings } from './AdvancedSettings'
import { SettingsSearchContext } from './SettingsSearchContext'
import { globalAi } from './registry/global-ai'
import { globalAdvanced } from './registry/global-advanced'
import { emptySkillsConfig } from '../../shared/skillsResolve'
import { DEFAULT_SETTINGS, type ServedSettingsView } from '../../shared/types'
import { setServedSettings, useSettingsStore } from '../stores/settingsStore'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let host: HTMLDivElement
let root: Root
let api: Record<string, ReturnType<typeof vi.fn>>

function view(over: Partial<ServedSettingsView> = {}): ServedSettingsView {
  return {
    workspaceId: 'ws-joined',
    serverId: 'srv_home',
    serverName: 'home-mac',
    values: { agentDefaultModel: null, agentCollapseFinishedWork: false, searchProvider: DEFAULT_SETTINGS.searchProvider, worktreeTerritoryChoice: 'on', activeThemeId: 'cooperate-dark' },
    overrides: {},
    reachable: true,
    ...over,
  }
}

beforeEach(() => {
  api = {
    settingsSet: vi.fn(async () => {}),
    settingsReset: vi.fn(async () => {}),
    servedSettingsSet: vi.fn(async () => {}),
    servedSettingsOverride: vi.fn(async () => {}),
    servedSettingsFileRead: vi.fn(async () => '{}'),
    agentListModels: vi.fn(async () => []),
    authStatus: vi.fn(async () => []),
    settingsLaunchGpu: vi.fn(async () => false),
    captureGet: vi.fn(async () => null),
    captureServer: vi.fn(async () => null),
    skillsScopeCheck: vi.fn(async () => ({ ok: true, value: { config: emptySkillsConfig(), home: '/home/test', agents: [], result: { ok: true, skills: [], missingFolders: [] } } })),
    skillsListSources: vi.fn(async () => []),
    searchKeyStatus: vi.fn(async (providerId: string) => ({ providerId, stored: false })),
  }
  Object.assign(window, { electronAPI: new Proxy(api, { get: (target, key) => key in target ? target[key as string] : String(key).startsWith('on') ? () => () => {} : vi.fn(async () => []) }) })
  setServedSettings(null)
  useSettingsStore.setState({ agentCollapseFinishedWork: true, activeThemeId: 'cooperate-light', disableGpuRasterization: false })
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

const renderAi = () => act(async () => root.render(<SettingsSearchContext.Provider value={{ query: '', entries: globalAi }}><AiSettings /></SettingsSearchContext.Provider>))
const renderAdvanced = () => act(async () => root.render(<SettingsSearchContext.Provider value={{ query: '', entries: globalAdvanced }}><AdvancedSettings /></SettingsSearchContext.Provider>))
const row = (anchor: string) => host.querySelector<HTMLElement>(`[data-anchor="${anchor}"]`)!
const mark = (anchor: string) => row(anchor).querySelector('[data-side-mark]')

describe('T-I-23.2.25 the two sides in a window', () => {
  it('working locally: no marks, and every change is this computer\'s (Q-26)', async () => {
    await renderAi()
    expect(host.querySelector('[data-side-mark]')).toBeNull()
    act(() => useSettingsStore.getState().setSetting('agentCollapseFinishedWork', false))
    expect(api.settingsSet).toHaveBeenCalledWith('agentCollapseFinishedWork', false)
    expect(api.servedSettingsSet).not.toHaveBeenCalled()
    expect(api.servedSettingsOverride).not.toHaveBeenCalled()
  })

  it('joined: S rows say "On home-mac", D-override rows "Same as home-mac", and the server\'s values show (AC6, AC3)', async () => {
    act(() => setServedSettings(view()))
    await renderAi()
    expect(mark('default-model')?.textContent).toBe('On home-mac')
    expect(mark('default-model')?.getAttribute('title')).toContain('Saved on home-mac')
    expect(mark('web-search-provider')?.textContent).toBe('On home-mac')
    expect(mark('collapse-finished-work')?.textContent).toBe('Same as home-mac')
    // The server's D-override value, not this computer's (true here).
    expect(useSettingsStore.getState().agentCollapseFinishedWork).toBe(false)
    expect(useSettingsStore.getState().activeThemeId).toBe('cooperate-dark')
  })

  it('an S change goes to the server only (AC1); refused there, the row shows the server\'s value again', async () => {
    act(() => setServedSettings(view()))
    const model = { provider: 'anthropic', model: 'm' }
    act(() => useSettingsStore.getState().setSetting('agentDefaultModel', model))
    expect(api.servedSettingsSet).toHaveBeenCalledWith('ws-joined', 'agentDefaultModel', model)
    expect(api.settingsSet).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().agentDefaultModel).toStrictEqual(model)
    api.servedSettingsSet.mockRejectedValueOnce(new Error('bad-args'))
    await act(async () => { useSettingsStore.getState().setSetting('agentDefaultModel', { provider: 'x', model: 'y' }) })
    expect(useSettingsStore.getState().agentDefaultModel).toStrictEqual(model)
  })

  it('a D-override change is an override kept here, never sent to the server; "Use home-mac\'s" drops it (AC3)', async () => {
    act(() => setServedSettings(view()))
    await renderAi()
    act(() => useSettingsStore.getState().setSetting('agentCollapseFinishedWork', true))
    expect(api.servedSettingsSet).not.toHaveBeenCalled()
    expect(api.settingsSet).not.toHaveBeenCalled()
    expect(api.servedSettingsOverride).toHaveBeenCalledWith('ws-joined', 'agentCollapseFinishedWork', { value: true })
    expect(useSettingsStore.getState().agentCollapseFinishedWork).toBe(true)
    expect(mark('collapse-finished-work')?.textContent).toBe('Only on this computer')
    const use = row('collapse-finished-work').querySelector<HTMLButtonElement>('[data-side-use]')!
    expect(use.textContent).toBe("Use home-mac's")
    act(() => use.click())
    expect(api.servedSettingsOverride).toHaveBeenLastCalledWith('ws-joined', 'agentCollapseFinishedWork', null)
    expect(useSettingsStore.getState().agentCollapseFinishedWork).toBe(false)
    expect(mark('collapse-finished-work')?.textContent).toBe('Same as home-mac')
  })

  it('a D setting stays this computer\'s while joined, with no mark (AC2)', async () => {
    act(() => setServedSettings(view({ values: { ...view().values, disableGpuRasterization: true } })))
    await renderAdvanced()
    expect(useSettingsStore.getState().disableGpuRasterization).toBe(false)
    expect(mark('disable-gpu-text-rendering')).toBeNull()
    expect(mark('worktree-territories')?.textContent).toBe('On home-mac')
    act(() => useSettingsStore.getState().setSetting('disableGpuRasterization', true))
    expect(api.settingsSet).toHaveBeenCalledWith('disableGpuRasterization', true)
    expect(api.servedSettingsSet).not.toHaveBeenCalled()
  })

  it('the marks follow the workspace in front and name its server (Q-27); back to a local one, none', async () => {
    act(() => setServedSettings(view()))
    await renderAi()
    expect(mark('default-model')?.textContent).toBe('On home-mac')
    await act(async () => setServedSettings(view({ workspaceId: 'ws-other', serverId: 'srv_studio', serverName: 'studio-linux', overrides: { agentCollapseFinishedWork: true } })))
    expect(mark('default-model')?.textContent).toBe('On studio-linux')
    expect(mark('collapse-finished-work')?.textContent).toBe('Only on this computer')
    act(() => useSettingsStore.getState().setSetting('agentDefaultModel', null))
    expect(api.servedSettingsSet).toHaveBeenLastCalledWith('ws-other', 'agentDefaultModel', null)
    await act(async () => setServedSettings(null))
    expect(host.querySelector('[data-side-mark]')).toBeNull()
    // This computer's own value again.
    expect(useSettingsStore.getState().agentCollapseFinishedWork).toBe(true)
  })

  it('the server can\'t be reached: S rows show the last values read-only with the reason; nothing is sent', async () => {
    act(() => setServedSettings(view({ reachable: false })))
    await renderAdvanced()
    const territories = row('worktree-territories')
    expect(territories.querySelector('[data-side-unreachable]')?.textContent).toBe("Can't reach home-mac now. Its settings show as last seen, and change again once it's back.")
    expect(territories.querySelector('fieldset')?.disabled).toBe(true)
    // A D row stays changeable.
    expect(row('disable-gpu-text-rendering').querySelector('fieldset')).toBeNull()
    act(() => useSettingsStore.getState().setSetting('worktreeTerritoryChoice', 'off'))
    expect(api.servedSettingsSet).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().worktreeTerritoryChoice).toBe('on')
    expect(host.querySelector<HTMLButtonElement>('[data-open-server-json]')?.closest('button')?.disabled).toBe(true)
  })

  it('Advanced › Settings file: this computer\'s button always, the server\'s only while joined (Q-25)', async () => {
    await renderAdvanced()
    expect(host.querySelector('[data-open-server-json]')).toBeNull()
    await act(async () => setServedSettings(view()))
    expect(host.querySelector('[data-open-server-json]')?.textContent).toBe("Open home-mac's settings.json")
  })
})
