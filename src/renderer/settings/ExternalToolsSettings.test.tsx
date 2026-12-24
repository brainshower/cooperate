// @vitest-environment jsdom
// Test Plan: external-tools §4.3.1, external-tools §4.3.2
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ToolHealth, ToolRecord } from '../../shared/externalTools/types'
import { ExternalToolsSettings } from './ExternalToolsSettings'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const sample: ToolRecord = {
  id: 'sample', name: 'Sample', kind: 'web', signIn: 'browser', url: 'http://127.0.0.1:5000/mcp',
  enabled: true, actions: {}, knownActions: [{ name: 'read_data', inputSchema: { type: 'object' } }],
}
let host: HTMLDivElement, root: Root, tools: ToolRecord[], statuses: Record<string, ToolHealth>, keys: Record<string, boolean>
const callbacks = new Set<() => void>()
const subscribe = (fn: () => void) => { callbacks.add(fn); return () => { callbacks.delete(fn) } }
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  tools = []
  statuses = {}
  keys = {}
  vi.stubGlobal('electronAPI', {
    externalTools: {
      list: async () => tools,
      health: async (id: string) => statuses[id],
      onChanged: subscribe,
      cancelSignIn: vi.fn(async (id: string) => { statuses[id] = { status: 'needs-sign-in' }; callbacks.forEach(fn => fn()) }),
    },
    searchKeyStatus: async (id: string) => ({ stored: !!keys[id] }),
    keyHealthStatus: async () => ({}),
    onAuthChanged: subscribe,
  })
})
afterEach(() => { act(() => root.unmount()); host.remove(); callbacks.clear(); vi.unstubAllGlobals() })

const render = () => act(async () => { root.render(<ExternalToolsSettings />) })
const textButton = (label: string) => [...host.querySelectorAll('button')].find(button => button.textContent === label)!

test('T-I-21a.3.01 lists a tool with action summary, status, fix and its app-wide switch', async () => {
  tools = [sample, { ...sample, id: 'off-sample', name: 'Off sample', enabled: false }]
  statuses = { sample: { status: 'needs-sign-in' }, 'off-sample': { status: 'off' } }
  await render()

  expect(host.textContent).toContain('1 on · 0 ask first · 0 off')
  expect(host.textContent).toContain('Needs sign-in')
  expect(textButton('Sign in')).toBeTruthy()
  expect(host.querySelector('[role="switch"][aria-label="Use Sample"]')?.getAttribute('aria-checked')).toBe('true')
  expect(host.textContent).toContain("Off — the agent can't use it anywhere.")
})

test('T-I-21a.3.02 shows the gallery names and built-in tools on first run', async () => {
  await render()
  expect(host.textContent).toContain('No tools yet')
  for (const service of ['Google Workspace', 'Figma', 'Linear', 'GitHub', 'Notion', 'Jira & Confluence', 'Brave', 'Firecrawl']) {
    expect(host.textContent).toContain(service)
  }
  expect(textButton('Add tool')).toBeTruthy()
})

test('T-I-21a.3.03 shows existing and missing built-in keys and where the provider is chosen', async () => {
  keys = { brave: true }
  await render()
  const brave = host.querySelector('[data-anchor="brave"]')!
  const firecrawl = host.querySelector('[data-anchor="firecrawl"]')!
  expect(brave.textContent).toContain('Key saved')
  expect(brave.textContent).toContain('Replace key')
  expect(brave.textContent).toContain('Remove key')
  expect(firecrawl.textContent).toContain('Add key')
  expect(firecrawl.textContent).toContain('Get a key')
  expect(host.textContent).toContain('Which one the agent uses is set in AI.')
})

test('T-I-21a.3.12 Cancel restores the previous status in a connecting row', async () => {
  tools = [sample]
  statuses = { sample: { status: 'connecting' } }
  await render()
  expect(host.textContent).toContain('Connecting…')

  await act(async () => { textButton('Cancel').click() })

  expect(window.electronAPI.externalTools.cancelSignIn).toHaveBeenCalledWith('sample')
  expect(host.textContent).toContain('Needs sign-in')
})
