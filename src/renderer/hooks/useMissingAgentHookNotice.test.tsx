import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { useMissingAgentHookNotice } from './useMissingAgentHookNotice'
import { TerminalSetupNotice } from '../panels/TerminalSetupNotice'
import { useUIStore } from '../stores/uiStore'
import { useWorkspaceConfigStore } from '../stores/workspaceConfigStore'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'
import type { AgentHookMode } from '../../shared/agentHookModes'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const state = vi.hoisted(() => ({
  status: {
    workspaces: {
      'workspace-1': {
        terminals: {
          'pty-1': {
            activity: { type: 'running', processName: 'codex' },
            agentPresent: false,
          },
        },
      },
    },
  },
}))

vi.mock('../stores/statusStore', () => ({
  useStatusStore: (selector: (value: typeof state.status) => unknown) => selector(state.status),
}))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { ptyIdForPanel: () => 'pty-1' },
}))

let root: Root
let host: HTMLDivElement
let observed: string | null = null

function Harness({ checkout }: { checkout: string }) {
  observed = useMissingAgentHookNotice('workspace-1', 'panel-1', checkout)?.displayName ?? null
  return null
}

beforeEach(() => {
  observed = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    agentHooksInspect: vi.fn().mockResolvedValue([
      { agentId: 'codex', displayName: 'Codex', folderPresent: true, injected: false },
    ]),
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.clearAllMocks()
})

describe('useMissingAgentHookNotice worktree inspection', () => {
  it('checks hook installation in the terminal worktree rather than the base workspace', async () => {
    const worktree = '/repo/.cooperate/worktrees/feature'
    await act(async () => {
      root.render(<Harness checkout={worktree} />)
      await Promise.resolve()
    })

    expect(window.electronAPI.agentHooksInspect).toHaveBeenCalledWith(worktree)
    expect(observed).toBe('Codex')
  })
})

describe('the terminal setup notice', () => {
  const worktree = '/repo/.cooperate/worktrees/feature'
  const setStatus = (workspaceId: string, codex: AgentHookMode) =>
    useWorkspaceConfigStore.setState(state => ({ workspaces: { ...state.workspaces, [workspaceId]: {
      config: resolveWorkspaceConfig({ version: 1, terminalAgents: { status: { codex } } }),
      editable: true,
    } } }) as never)
  const renderNotice = (rootPath: string) => act(async () => {
    root.render(
      <TerminalSetupNotice workspaceId="workspace-1" panelId="panel-1" rootPath={rootPath} />,
    )
    await Promise.resolve()
  })
  const notice = () => host.querySelector<HTMLElement>('[data-terminal-setup-notice]')

  afterEach(() => {
    useWorkspaceConfigStore.setState({ workspaces: {} })
    useUIStore.setState({ showSettings: false, settingsTarget: null })
  })

  it('phase17 T-I-103 names the agent, [Set up] opens its Terminal agents row, Off hides it, ' +
    'and a worktree terminal follows its parent workspace', async () => {
    // A worktree terminal: hooks are looked for in the checkout, settings in the parent.
    setStatus('workspace-1', 'auto')
    setStatus('worktree-workspace', 'off')
    await renderNotice(worktree)
    expect(window.electronAPI.agentHooksInspect).toHaveBeenCalledWith(worktree)
    expect(notice()?.querySelector('span')?.textContent)
      .toBe("Codex isn't reporting its status in this workspace.")
    const setUp = notice()!.querySelector('button')!
    expect(setUp.textContent).toBe('Set up')
    act(() => setUp.click())
    expect(useUIStore.getState().settingsTarget).toEqual({
      screen: 'workspace', workspaceId: 'workspace-1', section: 'terminal-agents', anchor: 'codex',
    })

    // Off in the parent workspace: no notice for that agent.
    await act(async () => { setStatus('workspace-1', 'off'); await Promise.resolve() })
    expect(notice()).toBeNull()
  })
})
