// @vitest-environment jsdom
// Test Plan: external-tools §4.3.7
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { WorkspaceExternalTools } from './WorkspaceExternalTools'
import { useWorkspaceConfigStore } from '../stores/workspaceConfigStore'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('T-I-21a.3.11 shows inherited tools including built-ins and disables app-wide-off switches', async () => {
  const workspaces = useWorkspaceConfigStore.getState().workspaces
  useWorkspaceConfigStore.setState({ workspaces: { sample: { editable: true, config: resolveWorkspaceConfig({ version: 1 }) } } })
  vi.stubGlobal('electronAPI', { externalTools: {
    list: async () => [{ id: 'acme', name: 'Acme', kind: 'web', signIn: 'none', enabled: false, actions: {} }],
    onChanged: () => () => {},
  } })
  const element = document.createElement('div')
  const root = createRoot(element)
  document.body.append(element)
  try {
    await act(async () => { root.render(<WorkspaceExternalTools workspaceId="sample" />) })

    expect(element.textContent).toContain('From global')
    expect(element.textContent).toContain('Off in Global Settings')
    expect(element.querySelector('[aria-label="Use Acme"]')).toHaveProperty('disabled', true)
    expect(element.querySelector('[aria-label="Use Brave"]')?.getAttribute('aria-checked')).toBe('true')
    expect(element.querySelector('[aria-label="Use Firecrawl"]')).toBeTruthy()
    expect(element.textContent).not.toContain('.mcp.json')
  } finally {
    act(() => root.unmount())
    element.remove()
    useWorkspaceConfigStore.setState({ workspaces })
    vi.unstubAllGlobals()
  }
})
