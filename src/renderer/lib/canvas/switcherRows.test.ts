// Phase 13 REQ-017 — row content per item kind: icon, colour, title, locator.
// Test Plans: canvas-keyboard-navigation §4.5.3, remote-connection §4.6.3
import { describe, expect, it, vi, test } from 'vitest'
vi.mock('../terminal/terminalRegistry', () => ({ terminalRegistry: { entries: () => [], release: vi.fn(), dispose: vi.fn() } }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
import { rowContextFor } from './switcherRowContext'
import { registry, setPtyForPanel, type RegistryEntry } from '../terminal/registryState'
import { useStatusStore } from '../../stores/statusStore'
import type { PanelState } from '../../../shared/types'
import { PANEL_ICONS } from '../../panels/panelIcons'
import { ChatCircle } from '@phosphor-icons/react'
import type { SwitcherItem } from './switcherItems'
import { switcherRowData, type RowContext } from './switcherRows'

const panel = (id: string, type: PanelState['type'], extra: Partial<PanelState> = {}): PanelState =>
  ({ id, type, title: '', isDirty: false, ...extra }) as PanelState
const item = (panelId: string): SwitcherItem => ({ key: `p:${panelId}`, kind: 'panel', panelId, nodeId: 'n', stackId: 's', indexInStack: 0 })

const HOME = '/Users/fixture-user'
const ctx = (overrides: Partial<RowContext> = {}): RowContext => ({
  rootPath: `${HOME}/proj`,
  terminalCwd: () => null,
  agentTitle: () => null,
  toolPath: () => null,
  ...overrides,
})

describe(switcherRowData, () => {
  it('T-U-057 locator table: relative dir inside the workspace; ~ dir outside; browser host without www.; terminal cwd via pty id; board folder; agent conversation title', () => {
    expect(switcherRowData(item('e'), panel('e', 'editor', { filePath: `${HOME}/proj/src/lib/a.ts` }), ctx()).locator).toBe('src/lib')
    expect(switcherRowData(item('e'), panel('e', 'editor', { filePath: `${HOME}/proj/a.ts` }), ctx()).locator).toBe('')
    expect(switcherRowData(item('d'), panel('d', 'document', { filePath: `${HOME}/other/docs/x.pdf` }), ctx()).locator).toBe('~/other/docs')
    expect(switcherRowData(item('d'), panel('d', 'document', { filePath: '/opt/share/x.pdf' }), ctx()).locator).toBe('/opt/share')

    const web = panel('w', 'browser', { tabs: [{ id: 't', url: 'https://www.example.com/path?q=1', title: 'Example' }], activeTabId: 't' })
    expect(switcherRowData(item('w'), web, ctx()).locator).toBe('example.com')

    // Terminal: the cwd is read through the pty id, never under the panel id.
    const cwds: Record<string, string> = { 'pty-9': `${HOME}/proj/sub` }
    const ptyFor: Record<string, string> = { term: 'pty-9' }
    const terminalCtx = ctx({ terminalCwd: (panelId) => (ptyFor[panelId] ? cwds[ptyFor[panelId]] ?? null : null) })
    expect(switcherRowData(item('term'), panel('term', 'terminal'), terminalCtx).locator).toBe('~/proj/sub')
    cwds.term = '/stored/under/panel/id'
    delete ptyFor.term
    expect(switcherRowData(item('term'), panel('term', 'terminal'), terminalCtx).locator).toBe('')

    const board = panel('k', 'kanban', { boardId: 'board:1' })
    expect(switcherRowData(item('k'), board, ctx({ toolPath: (p) => (p.boardId === 'board:1' ? `${HOME}/proj/.cooperate/boards/plan` : null) })).locator).toBe('.cooperate/boards/plan')

    expect(switcherRowData(item('agent'), panel('agent', 'cateAgent'), ctx({ agentTitle: () => 'Refactor the parser' })).locator).toBe('Refactor the parser')
  })

  it('T-U-058 icons: favicon (globe when missing); Pi is ChatCircle in rgb(var(--agent-rgb)); PANEL_ICONS[type] in --panel-* colours, never a Tailwind tint; a terminal running an agent keeps the Terminal glyph; untitled tab falls back to the URL', () => {
    const web = panel('w', 'browser', { tabs: [
      { id: 'a', url: 'https://a.test/', title: 'A', favicon: 'https://a.test/favicon.ico' },
    ], activeTabId: 'a' })
    const a = switcherRowData(item('w'), web, ctx())
    expect(a.icon).toEqual({ kind: 'favicon', src: 'https://a.test/favicon.ico' })
    expect(a.title).toBe('A')
    const b = switcherRowData(item('wb'), panel('wb', 'browser', { tabs: [{ id: 'b', url: 'https://b.test/page', title: '' }], activeTabId: 'b' }), ctx())
    expect(b.icon).toEqual({ kind: 'favicon', src: undefined })
    expect(b.title).toBe('https://b.test/page')

    const agent = switcherRowData(item('agent'), panel('agent', 'cateAgent', { title: 'Cate' }), ctx())
    expect(agent.icon).toEqual({ kind: 'panel', Icon: ChatCircle, color: 'rgb(var(--agent-rgb))' })
    expect(PANEL_ICONS.cateAgent).toBe(ChatCircle)

    const cases: Array<[PanelState['type'], string]> = [
      ['terminal', 'var(--panel-terminal)'],
      ['editor', 'var(--panel-editor)'],
      ['document', 'var(--panel-editor)'],
      ['kanban', 'var(--panel-kanban)'],
      ['map', 'var(--panel-map)'],
      ['canvas', 'var(--panel-canvas)'],
      ['extension', 'var(--panel-extension)'],
    ]
    for (const [type, color] of cases) {
      const icon = switcherRowData(item('p'), panel('p', type, { title: 'T' }), ctx()).icon
      expect(icon).toEqual({ kind: 'panel', Icon: PANEL_ICONS[type], color })
      expect(JSON.stringify(icon)).not.toMatch(/text-(emerald|sky|orange|violet)-/)
    }
    // A terminal with an agent CLI running still shows the Terminal glyph.
    const agentTerminal = switcherRowData(item('t'), panel('t', 'terminal', { title: 'Claude · proj' }), ctx()).icon
    expect(agentTerminal).toEqual({ kind: 'panel', Icon: PANEL_ICONS.terminal, color: 'var(--panel-terminal)' })
    // Titles come from panelRowLabel.
    expect(switcherRowData(item('e'), panel('e', 'editor', { filePath: '/x/y/file.ts' }), ctx()).title).toBe('file.ts')
    expect(switcherRowData(item('e'), panel('e', 'editor', { title: 'Named' }), ctx()).title).toBe('Named')
  })

  // Covers: T-U-23.1.49
  it('a remote workspace\'s browser row shows only an icon fetched through the server, never one this window would fetch directly (INV-03)', () => {
    const tabs = (favicon: string) => ({ tabs: [{ id: 'a', url: 'https://intranet.test/', title: 'A', favicon }], activeTabId: 'a' })
    const direct = panel('w', 'browser', tabs('https://intranet.test/favicon.ico'))
    expect(switcherRowData(item('w'), direct, ctx({ remote: true })).icon).toEqual({ kind: 'favicon', src: undefined })
    const routed = panel('w', 'browser', tabs('data:image/png;base64,AQ=='))
    expect(switcherRowData(item('w'), routed, ctx({ remote: true })).icon).toEqual({ kind: 'favicon', src: 'data:image/png;base64,AQ==' })
    // A local workspace's row is unchanged.
    expect(switcherRowData(item('w'), direct, ctx({ remote: false })).icon).toEqual({ kind: 'favicon', src: 'https://intranet.test/favicon.ico' })
  })

  it('T-U-059 a panel with no locator source gives an empty locator, not "undefined"', () => {
    for (const type of ['canvas', 'extension', 'search', 'editor', 'terminal', 'cateAgent', 'kanban'] as PanelState['type'][]) {
      const row = switcherRowData(item('p'), panel('p', type, { title: 'T' }), ctx())
      expect(row.locator).toBe('')
      expect(row.locator).toBeTypeOf('string')
    }
    const web = panel('w', 'browser', { tabs: [{ id: 'bad', url: 'not a url', title: '' }], activeTabId: 'bad' })
    expect(switcherRowData(item('w'), web, ctx()).locator).toBe('')
    expect(switcherRowData(item('w'), { ...web, activeTabId: 'missing' }, ctx()).locator).toBe('')
  })
})

test('T-U-057 real row context reads cwd by registered pty id, never panel id; no pty gives an empty locator', () => {
  registry.set('cwd-panel', { ptyId: '', workspaceId: 'cwd-ws' } as RegistryEntry)
  setPtyForPanel('cwd-panel', 'cwd-pty')
  const previous = useStatusStore.getState().workspaces
  useStatusStore.setState({ workspaces: { 'cwd-ws': { terminals: {
    'cwd-pty': { cwd: `${HOME}/project` }, 'cwd-panel': { cwd: '/wrong/panel-id' },
  } } } as never })
  try {
    const context = rowContextFor('cwd-ws')
    expect(context.terminalCwd('cwd-panel')).toBe(`${HOME}/project`)
    expect(switcherRowData(item('cwd-panel'), panel('cwd-panel', 'terminal'), context).locator).toBe('~/project')
    setPtyForPanel('cwd-panel', '')
    expect(context.terminalCwd('cwd-panel')).toBeNull()
    expect(switcherRowData(item('cwd-panel'), panel('cwd-panel', 'terminal'), context).locator).toBe('')
  } finally {
    setPtyForPanel('cwd-panel', ''); registry.delete('cwd-panel')
    useStatusStore.setState({ workspaces: previous })
  }
})
