// @vitest-environment jsdom
// Always-On Server T-I-23.2.25 (REQ-026 AC1, AC6; run log Parked 30, option B): with a
// joined workspace in front, Settings › Extensions and External tools show the server's
// lists, read only: one line "Change this at {{server}}.", every control disabled, and
// none of this computer's own entries. Working locally they are this computer's.
// Section marks (Parked 28 A): Extensions and External tools get one "On {{server}}"
// by their title; Connections mixes sides, so only its server rows are marked.
// Test Plan: always-on-server §4.7.1
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServedListsAnswer, ServedSettingsView } from '../../shared/types'
import { setServedSettings } from '../stores/settingsStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { ExtensionsSettings } from './ExtensionsSettings'
import { ExternalToolsSettings } from './ExternalToolsSettings'
import { ServedListsMark } from './ServedLists'
import { ConnectionRow, ServerRows } from './connections/ConnectionRow'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let host: HTMLDivElement
let root: Root
let answer: ServedListsAnswer | null

const joined: ServedSettingsView = { workspaceId: 'ws-joined', serverId: 'srv_home', serverName: 'home-mac', values: {}, overrides: {}, reachable: true }
const here = { id: 'local-only', name: 'Local Only', icon: null, version: 1, state: 'ready', origin: 'agent', removed: false, whenToUse: 'This computer\'s.', howTo: null, serverBacked: false, access: [], buildChat: null, buildWorkspace: null, declared: { name: 'Local Only', icon: null, whenToUse: '' }, itemKinds: [], recordKinds: [] }

beforeEach(() => {
  answer = {
    reachable: true,
    extensions: [{ id: 'sticky-board', name: 'Sticky Board', icon: 'note', whenToUse: 'Loose notes.' }],
    externalTools: [{ id: 'notion', name: 'Notion', enabled: true }, { id: 'linear', name: 'Linear', enabled: false }],
  }
  const tools = [{ id: 'mine', name: 'My Tool', kind: 'web', signIn: 'none', enabled: true, actions: {} }]
  vi.stubGlobal('electronAPI', {
    servedListsGet: vi.fn(async () => answer),
    extensionList: vi.fn(async () => []), extensionInstalled: vi.fn(async () => [here]), extensionApprovals: vi.fn(async () => []),
    onExtensionsChanged: vi.fn(() => () => {}),
    externalTools: { list: async () => tools, health: async () => undefined, onChanged: () => () => {}, scanImports: vi.fn(async () => ({ id: 's', groups: [] })), importTools: vi.fn(async () => []) },
    // Main marks a joined workspace's status as the server's (an older server's isn't).
    searchKeyStatus: vi.fn(async (_id: string, workspaceId?: string) => ({ stored: false, ...(workspaceId ? { served: true } : {}) })),
    keyHealthStatus: vi.fn(async () => ({})), onAuthChanged: () => () => {}, searchKeyClear: vi.fn(async () => {}),
  })
  useExtensionsStore.setState({ entries: [], installed: [here] as never, approvals: [], installedLoaded: true, refresh: async () => {} })
  setServedSettings(null)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); setServedSettings(null); vi.unstubAllGlobals() })

const render = (node: React.ReactNode) => act(async () => { root.render(node) })

describe('T-I-23.2.25 Extensions and External tools while joined', () => {
  it('Extensions: the server\'s list, "Change this at home-mac.", Remove disabled, not this computer\'s', async () => {
    setServedSettings(joined)
    await render(<ExtensionsSettings />)
    expect(window.electronAPI.servedListsGet).toHaveBeenCalledWith('ws-joined')
    expect(host.querySelector('[data-served-change-at]')?.textContent).toBe('Change this at home-mac.')
    expect(host.querySelector('[data-served-extension="sticky-board"]')?.textContent).toContain('Sticky Board')
    expect(host.textContent).not.toContain('Local Only')
    const buttons = [...host.querySelectorAll('button')]
    expect(buttons.length).toBeGreaterThan(0)
    expect(buttons.every(button => button.disabled)).toBe(true)
  })

  it('External tools: the server\'s tools with their switches disabled, not this computer\'s', async () => {
    setServedSettings(joined)
    await render(<ExternalToolsSettings />)
    expect(host.querySelector('[data-served-change-at]')?.textContent).toBe('Change this at home-mac.')
    expect(host.querySelector('[role="switch"][aria-label="Use Notion"]')?.getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[role="switch"][aria-label="Use Linear"]')?.getAttribute('aria-checked')).toBe('false')
    expect([...host.querySelectorAll<HTMLButtonElement>('[data-served-list="external-tools"] button')].every(button => button.disabled)).toBe(true)
    expect(host.textContent).not.toContain('My Tool')
    // The built-in tools' keys are the server's, set or cleared from here (Q-3).
    expect(host.querySelector('[data-anchor="built-in-tools"] [data-side-mark]')?.textContent).toBe('On home-mac')
    expect(window.electronAPI.searchKeyStatus).toHaveBeenCalledWith('brave', 'ws-joined')
  })

  it('External tools with an older server (no `keys` service, GAP-032): the built-in tools are this computer\'s, shown as they are locally, with no "On home-mac"', async () => {
    setServedSettings(joined)
    vi.mocked(window.electronAPI.searchKeyStatus).mockImplementation(async (providerId: string) => ({ providerId, stored: true }))
    await render(<ExternalToolsSettings />)
    // The server's read-only list still is the server's.
    expect(host.querySelector('[data-served-change-at]')?.textContent).toBe('Change this at home-mac.')
    const builtIn = host.querySelector('[data-anchor="built-in-tools"]')!
    expect(builtIn.querySelector('[data-side-mark]')).toBeNull()
    expect(builtIn.querySelector('[data-served-unreachable]')).toBeNull()
    // This computer's key health is asked for its own keys.
    expect(window.electronAPI.keyHealthStatus).toHaveBeenCalledWith()
  })

  it('MCP imports (GAP-032): while joined this computer\'s other apps are never scanned or imported from, and no Add or Import control is shown', async () => {
    setServedSettings(joined)
    await render(<ExternalToolsSettings />)
    await act(async () => { await Promise.resolve() })
    expect(window.electronAPI.externalTools.scanImports).not.toHaveBeenCalled()
    expect(window.electronAPI.externalTools.importTools).not.toHaveBeenCalled()
    // (The built-in tools' Add key is the server's web search key, step 20-fix D.)
    const controls = [...host.querySelectorAll('button')].filter(button => !button.closest('[data-anchor="built-in-tools"]'))
    expect(controls.some(button => /^(Add|Import)/.test(button.textContent ?? ''))).toBe(false)
    // Working locally the scan runs, as before (the pin above is not vacuous).
    setServedSettings(null)
    await render(<ExternalToolsSettings />)
    await act(async () => { await Promise.resolve() })
    expect(window.electronAPI.externalTools.scanImports).toHaveBeenCalledWith()
  })

  it('the server can\'t be reached: the line and why, and no list of this computer\'s in its place', async () => {
    answer = { reachable: false }
    setServedSettings(joined)
    await render(<ExtensionsSettings />)
    expect(host.querySelector('[data-served-unreachable]')?.textContent).toContain('home-mac')
    expect(host.textContent).not.toContain('Local Only')
  })

  it('working locally, or an older server with no lists: this computer\'s own, as before', async () => {
    await render(<ExtensionsSettings />)
    expect(host.querySelector('[data-served-change-at]')).toBeNull()
    expect(host.textContent).toContain('Local Only')
    answer = null
    setServedSettings(joined)
    await render(<ExtensionsSettings />)
    await act(async () => { await Promise.resolve() })
    expect(host.querySelector('[data-served-change-at]')).toBeNull()
    expect(host.textContent).toContain('Local Only')
  })
})

describe('T-I-23.2.25 section marks (Parked 28 A)', () => {
  it('Extensions and External tools: one "On home-mac" by the title while joined; none working locally or with an older server', async () => {
    await render(<ServedListsMark />)
    expect(host.querySelector('[data-side-mark="server"]')).toBeNull()
    setServedSettings(joined)
    await render(<ServedListsMark />)
    expect(host.querySelector('[data-side-mark="server"]')?.textContent).toBe('On home-mac')
    act(() => root.unmount())
    root = createRoot(host)
    answer = null
    await render(<ServedListsMark />)
    expect(host.querySelector('[data-side-mark="server"]')).toBeNull()
  })

  it('Connections: a row among the server\'s (AI models) is marked; a row of this computer\'s (speech keys) is not; nothing working locally', async () => {
    setServedSettings(joined)
    await render(<>
      <ServerRows.Provider value={true}><ConnectionRow anchor="openai" name="OpenAI"><span /></ConnectionRow></ServerRows.Provider>
      <ConnectionRow anchor="deepgram" name="Deepgram"><span /></ConnectionRow>
    </>)
    expect(host.querySelector('[data-anchor="openai"] [data-side-mark="server"]')?.textContent).toBe('On home-mac')
    expect(host.querySelector('[data-anchor="deepgram"] [data-side-mark]')).toBeNull()
    setServedSettings(null)
    await render(<ServerRows.Provider value={true}><ConnectionRow anchor="openai" name="OpenAI"><span /></ConnectionRow></ServerRows.Provider>)
    expect(host.querySelector('[data-side-mark]')).toBeNull()
  })
})
