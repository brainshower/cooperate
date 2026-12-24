// @vitest-environment jsdom

import React, { act } from 'react'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCENT_COLORS } from '../../shared/colors'
import type { PanelAttributionResult, PanelState } from '../../shared/types'
import { CateAgentPanelChrome } from '../../agent/renderer/AgentPanelChrome'
import { useTeamStore } from '../stores/teamStore'
import { useAppStore } from '../stores/appStore'
import { PanelOwnerZone } from '../panelHeader/PanelOwnerZone'
import { overview } from '../../agent/renderer/test-support/overviewFixtures'
import TerminalPanel from './TerminalPanel'
import { PanelChromeProvider } from './panelChrome'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.hoisted(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  })
})

window.matchMedia = vi.fn((query: string) => ({
  media: query,
  matches: true,
  onchange: null,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  addListener: vi.fn(),
  removeListener: vi.fn(),
  dispatchEvent: vi.fn(() => false),
}))

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    getOrCreate: vi.fn(() => new Promise(() => {})),
    getEntry: vi.fn(() => null),
    getFailure: vi.fn(() => null),
    subscribeFailure: vi.fn(() => () => {}),
    isEnded: vi.fn(() => false),
    subscribeEnded: vi.fn(() => () => {}),
    detach: vi.fn(),
    findNext: vi.fn(),
    findPrevious: vi.fn(),
    clearSearch: vi.fn(),
    syncScrollBarWidth: vi.fn(),
  },
}))
vi.mock('../hooks/useMissingAgentHookNotice', () => ({ useMissingAgentHookNotice: () => null }))

const actors = [
  { id: 'agent:browser', displayName: 'Browser Agent', kind: 'agent' as const, color: ACCENT_COLORS[1], createdAt: '2026-09-09T00:00:00.000Z' },
  { id: 'agent:terminal', displayName: 'Terminal Agent', kind: 'agent' as const, color: ACCENT_COLORS[2], createdAt: '2026-09-09T00:00:00.000Z' },
  { id: 'cate-agent:pi', displayName: 'Pi', kind: 'agent' as const, color: ACCENT_COLORS[3], createdAt: '2026-09-09T00:00:00.000Z' },
]

const panelAttribution = vi.fn(async (_workspaceId: string, panelId: string): Promise<PanelAttributionResult> => ({
  ok: true,
  actors,
  history: [{
    actorId: panelId === 'browser-1' ? actors[0].id : panelId === 'terminal-1' ? actors[1].id : actors[2].id,
    delegatedFrom: null,
    action: 'write',
    targetId: panelId,
    targetKind: 'panel',
    timestamp: '2026-09-09T12:00:00.000Z',
  }],
}))

const initialState = useAppStore.getState()
let host: HTMLDivElement
let root: Root

function panel(id: string, type: PanelState['type'], owner: string | null, creatorActorId: string): PanelState {
  return { id, type, title: id, isDirty: false, owner, creatorActorId }
}

function Mounts(): React.ReactElement {
  return (
    <>
      <div data-mount="browser"><div data-window-title><PanelOwnerZone workspaceId="ws-1" panelId="browser-1" titleStrip="standard" />Browser</div></div>
      <div data-mount="terminal"><div data-window-title><PanelOwnerZone workspaceId="ws-1" panelId="terminal-1" titleStrip="standard" />Terminal</div><TerminalPanel workspaceId="ws-1" panelId="terminal-1" nodeId="terminal-node" /></div>
      <div data-mount="cateAgent">
        <div data-window-title><PanelOwnerZone workspaceId="ws-1" panelId="agent-1" titleStrip="standard" agentId={actors[2].id} />Agent</div>
        <CateAgentPanelChrome workspaceId="ws-1" actorId={actors[2].id} overview={overview({ id: actors[2].id })} />
      </div>
    </>
  )
}

async function renderMounts(): Promise<void> {
  await act(async () => {
    root.render(<Mounts />)
    await Promise.resolve()
    await Promise.resolve()
  })
}

function mount(kind: string): HTMLElement {
  return host.querySelector<HTMLElement>(`[data-mount="${kind}"]`)!
}

function labels(): string[] {
  return ['browser', 'terminal', 'cateAgent'].map((kind) => (
    mount(kind).querySelector('[data-owner-dot]')?.getAttribute('aria-label') ?? ''
  ))
}

beforeEach(() => {
  vi.clearAllMocks()
  useTeamStore.setState({workspaces:{"ws-1":{roots:[],ownerActors:[...actors,{id:"human",displayName:"Matt",kind:"human",color:ACCENT_COLORS[0],createdAt:""}]}}})
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { panelAttribution }
  useAppStore.setState({
    workspaces: [{
      id: 'ws-1', name: 'Workspace', color: '#6d5dfc', rootPath: '/workspace',
      panels: {
        'browser-1': panel('browser-1', 'browser', actors[0].id, actors[0].id),
        'terminal-1': panel('terminal-1', 'terminal', actors[1].id, actors[1].id),
        'agent-1': panel('agent-1', 'cateAgent', actors[2].id, actors[2].id),
      },
    }],
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAppStore.setState(initialState, true)
})

describe('panel attribution mount parity', () => {
  it('T-U-3.5.04 resolves a dock-hydrated panel owner from the shared app store', async () => {
    await renderMounts()

    const terminalBadge = mount('terminal').querySelector<HTMLElement>('[data-owner-dot]')
    expect(terminalBadge?.getAttribute('aria-label')).toBe('Owner: Terminal Agent')
    expect(terminalBadge?.querySelector('[data-owner-mark]')).not.toBeNull()

    act(() => useAppStore.getState().updatePanelOwner('ws-1', 'terminal-1', actors[0].id))
    expect(terminalBadge?.getAttribute('aria-label')).toBe('Owner: Browser Agent')
  })

  it('T-U-3.4.08 T-I-015 mounts the shared title owner mark for a terminal with its selected creatorActorId', async () => {
    await renderMounts()
    const titleRow = mount('terminal').querySelector('[data-window-title]')
    const badge = titleRow?.querySelector('[data-owner-dot]')
    expect(badge?.getAttribute('aria-label')).toBe('Owner: Terminal Agent')
  })

  it('T-U-3.4.09 keeps the terminal badge independent of either corner-claim state', async () => {
    const claims = vi.fn()
    await act(async () => {
      root.render(
        <PanelChromeProvider api={{ setCornerClaimed: claims }} enabled>
          <div data-window-title><PanelOwnerZone workspaceId="ws-1" panelId="terminal-1" titleStrip="standard" />Terminal</div>
          <TerminalPanel workspaceId="ws-1" panelId="terminal-1" nodeId="terminal-node" />
        </PanelChromeProvider>,
      )
      await Promise.resolve()
    })
    const terminal = host.querySelector<HTMLElement>('[data-filedrop="terminal"]')!
    const before = host.querySelector('[data-window-title]')?.innerHTML
    expect(before).toContain('data-owner-dot')
    expect(claims.mock.calls).toStrictEqual([])
    claims.mockClear()
    await act(async () => {
      terminal.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true }))
      await Promise.resolve()
    })
    expect(host.querySelector('input[placeholder="Search terminal..."]')).not.toBeNull()
    expect(host.querySelector('[data-window-title]')?.innerHTML).toBe(before)
    expect(claims.mock.calls).toStrictEqual([])
  })

  it('T-U-3.4.10 T-I-015 renders the human dot for a previously agent-owned released terminal', async () => {
    act(() => useAppStore.getState().updatePanelOwner('ws-1', 'terminal-1', null))
    await renderMounts()
    expect(mount('terminal').textContent).not.toContain('Unclaimed')
    expect(mount('terminal').querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Matt')
  })


  it('T-I-064 T-I-018: the agent has one title owner mark and no old owner zone', async () => {
    await renderMounts()
    const chrome = mount('cateAgent').querySelector('[data-header-line]')!
    expect(mount('cateAgent').querySelector('[data-panel-header]')).toBeNull()
    expect(chrome.querySelector('[data-slideout-button]')).not.toBeNull()
    expect(chrome.querySelectorAll('[data-owner-dot]')).toHaveLength(0)
    expect(mount('cateAgent').querySelectorAll('[data-window-title] [data-owner-dot]')).toHaveLength(1)
    expect(chrome.querySelector('[data-panel-owner-badge], [aria-label="Agent name (optional)"], [data-panel-needs-input], [data-header-zone="settings"]')).toBeNull()
    expect(mount('cateAgent').textContent).not.toContain('Unclaimed')
  })

  it('T-U-3.4.14: Browser and Terminal track claims and releases; Pi keeps its own identity', async () => {
    await renderMounts()
    expect(labels()).toStrictEqual(['Owner: Browser Agent', 'Owner: Terminal Agent', 'Owner: Pi'])
    act(() => { for (const id of ['browser-1', 'terminal-1', 'agent-1']) useAppStore.getState().updatePanelOwner('ws-1', id, null) })
    expect(labels()).toStrictEqual(['Owner: Matt', 'Owner: Matt', 'Owner: Pi'])
    act(() => { for (const id of ['browser-1', 'terminal-1']) useAppStore.getState().updatePanelOwner('ws-1', id, actors[2].id) })
    expect(labels()).toStrictEqual(['Owner: Pi', 'Owner: Pi', 'Owner: Pi'])
  })

  it('T-U-3.4.16 T-U-3.4.17: every shared mount opens creator and write history in the card', async () => {
    await renderMounts()
    const attrs = Object.fromEntries(await Promise.all(['browser-1', 'terminal-1', 'agent-1'].map(async (id, i) => [id, { ...await panelAttribution('ws-1', id), owner: actors[i].id, creatorActorId: actors[i].id }])))
    act(() => useTeamStore.setState(state => ({ workspaces: { ...state.workspaces, 'ws-1': { ...state.workspaces['ws-1'], panelAttributions: attrs } } })))
    for (const [i, kind] of ['browser', 'terminal', 'cateAgent'].entries()) {
      act(() => mount(kind).querySelector<HTMLButtonElement>('[data-owner-dot]')!.click())
      expect(mount(kind).textContent).toContain(`Created by ${actors[i].displayName}`)
      expect(mount(kind).querySelector('[data-owner-history-row]')?.textContent).toContain('write')
    }
  })
})

it('T-I-015 T-I-018: converted panels remove legacy chrome source and duplicate naming controls', () => {
  for (const filename of ['PanelAttributionBadge.tsx', 'PanelNeedsInputBadge.tsx', 'BrowserMenu.tsx']) {
    expect(existsSync(path.resolve('src/renderer/panels', filename))).toBe(false)
  }
  for (const filename of ['src/agent/renderer/AgentPanel.tsx', 'src/agent/renderer/AgentPanelChrome.tsx', 'src/agent/renderer/header/AgentHeader.tsx', 'src/renderer/panels/BrowserPanel.tsx']) {
    expect(readFileSync(path.resolve(filename), 'utf8')).not.toMatch(/PanelAttributionBadge|PanelNeedsInputBadge|BrowserMenu|setGoalPencil|Agent name \(optional\)/)
  }
})
