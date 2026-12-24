import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'
import { workspaceConfigFor, useWorkspaceConfigStore } from '../../renderer/stores/workspaceConfigStore'
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { DEFAULT_SETTINGS } from '../../shared/types'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { OrchestrationPreflight, useOrchestrationPreflight } from './OrchestrationPreflight'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function TestPreflight({ active }: { active: boolean }) {
  const state = useOrchestrationPreflight({ active, workspaceId: 'ws', rootPath: '/repo' })
  return active ? <OrchestrationPreflight state={state} /> : null
}

describe(OrchestrationPreflight, () => {
  let host: HTMLDivElement
  let root: Root
  const settingsSet = vi.fn(async () => {})

  beforeEach(() => {
    vi.stubGlobal('window', Object.assign(window, {
      electronAPI: {
        agentHooksInspect: vi.fn(async () => [
          { agentId: 'codex', folderPresent: false, injected: false },
        ]),
        settingsSet,
      },
    }))
    let config = resolveWorkspaceConfig({ version: 1 })
    let changed: Parameters<typeof window.electronAPI.onWorkspaceConfigChanged>[0] | undefined
    Object.assign(window.electronAPI, {
      workspaceConfigGet: vi.fn(async () => ({ editable: true, config })),
      onWorkspaceConfigChanged: vi.fn(listener => { changed=listener;return () => {} }),
      workspaceConfigChange: vi.fn(async (_id: string, change: import('../../shared/workspaceConfig').WorkspaceConfigChange) => { config = resolveWorkspaceConfig({ ...config, [change.section]: { ...config[change.section], ...change.value } }); changed?.({workspaceId:_id,config}); return { ok: true } }),
    })
    useWorkspaceConfigStore.setState({ workspaces: {} })
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, _loaded: true } as never)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('checks readiness immediately and can enable a missing hook policy', async () => {
    await act(async () => {
      root.render(<TestPreflight active />)
    })

    expect(document.body.textContent).toContain('0/6 ready')
    const list = document.body.querySelector<HTMLElement>('[data-agent-preflight-list]')!
    expect(list.children).toHaveLength(6)
    expect(list.querySelectorAll('img')).toHaveLength(6)
    expect(list.className).not.toContain('grid-cols-2')
    const codex = document.body.querySelector<HTMLElement>('[data-agent-preflight-id="codex"]')!
    expect(codex.className).toContain('h-6')
    const enable = Array.from(codex.querySelectorAll('button'))
      .find((button) => button.textContent === 'Enable')!

    await act(async () => enable.click())

    expect({ ws: workspaceConfigFor('ws').terminalAgents.status }.ws?.codex).toBe('on')
    expect(document.body.textContent).toContain('1/6 ready')
    expect(window.electronAPI.workspaceConfigChange).toHaveBeenCalledWith('ws', { section: 'terminalAgents', value: { status: { codex: 'on' } } })
  })

  it('phase17 T-I-092 reads agent modes from terminalAgents.status in the workspace store', async () => {
    // Only the workspace's own file is read: it says On.
    const stored = resolveWorkspaceConfig({ version: 1, terminalAgents: { status: { codex: 'on' } } })
    vi.mocked(window.electronAPI.workspaceConfigGet).mockResolvedValue({ editable: true, config: stored })
    await act(async () => {
      root.render(<TestPreflight active />)
    })
    expect(window.electronAPI.workspaceConfigGet).toHaveBeenCalledWith('ws')
    expect(document.body.textContent).toContain('1/6 ready')
    const codex = document.body.querySelector<HTMLElement>('[data-agent-preflight-id="codex"]')!
    expect([...codex.querySelectorAll('button')].some(b => b.textContent === 'Enable')).toBe(false)

    // A later change to this workspace's file reaches the open preflight.
    const off = resolveWorkspaceConfig({ version: 1, terminalAgents: { status: { codex: 'off' } } })
    await act(async () => {
      useWorkspaceConfigStore.setState(state => ({
        workspaces: { ...state.workspaces, ws: { editable: true, config: off } },
      }))
    })
    expect(document.body.textContent).toContain('0/6 ready')
  })

  it('does not inspect hooks outside parallel-agent mode', async () => {
    await act(async () => {
      root.render(<TestPreflight active={false} />)
    })

    expect(window.electronAPI.agentHooksInspect).not.toHaveBeenCalled()
    expect(host.innerHTML).toBe('')
  })
})
