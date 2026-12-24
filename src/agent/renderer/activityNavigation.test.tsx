import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi, test } from 'vitest'

const nav = vi.hoisted(() => ({ openFileAsPanel: vi.fn(() => 'new-panel'), findFilePanel: vi.fn((): string | undefined => undefined) }))
vi.mock('../../renderer/lib/fs/fileRouting', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../renderer/lib/fs/fileRouting')>()), openFileAsPanel: nav.openFileAsPanel }))
vi.mock('../../renderer/lib/fs/filePanelLookup', () => ({ findFilePanel: nav.findFilePanel }))

import { useAppStore } from '../../renderer/stores/appStore'
import { useWindowPanelStore } from '../../renderer/stores/windowPanelStore'
import { useBoardStore } from '../../renderer/kanban/boardStore'
import { useMapStore } from '../../renderer/map/mapStore'
import { useUIStore } from '../../renderer/stores/uiStore'
import { ActivityNavigationProvider, openActivityFile, resolveActivityTargets } from './activityNavigation'
import { ToolActivityRow } from './ToolActivityRow'
import type { ToolMessage } from './codingStore'

const tool = (name: string, args: Record<string, unknown>, result?: unknown): ToolMessage => ({ type: 'tool', id: 't', toolCallId: 'call', name, args, status: 'success', result: JSON.stringify(result) })
beforeEach(() => {
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', rootPath: '/ws', panels: { term: { id: 'term', type: 'terminal', title: 'Build' } } }] } as never)
  useWindowPanelStore.setState({ panels: [] })
  useBoardStore.setState({ workspaces: { ws: { workspaceId: 'ws', boards: [{ board: { id: 'b1', name: 'Research', columns: [{ id: 'doing', name: 'Doing', order: 0 }] }, columns: [{ column: { id: 'doing', name: 'Doing' }, cards: [{ id: 'c1', title: 'Compare prices' }] }], archived: [] }], actors: [], humanActorId: 'human' } } } as never)
  useMapStore.setState({ workspaces: { ws: { maps: { m1: { map: { id: 'm1', name: 'Pricing' } } } } } } as never)
})
test('resolves card-only tools to their board and title using stable identity', () => {
  expect(resolveActivityTargets(tool('board_move', { card: 'c1', column: 'doing' }), 'ws')).toMatchObject({ subject: 'Research · Compare prices', targets: [{ kind: 'board', id: 'b1', cardId: 'c1' }], meta: 'Doing' })
})
test('finds an existing panel across windows and never invents closed terminal/browser links', () => {
  expect(resolveActivityTargets(tool('terminal_read', { panelId: 'term' }), 'ws').targets).toStrictEqual([{ kind: 'panel', id: 'term' }])
  expect(resolveActivityTargets(tool('terminal_read', { panelId: 'gone' }), 'ws')).toMatchObject({ targets: [], unavailable: 'Window closed' })
  useWindowPanelStore.setState({ panels: [{ panelId: 'browser', workspaceId: 'ws', type: 'browser', title: 'Pricing' }] } as never)
  expect(resolveActivityTargets(tool('browser_read', {}, { panelId: 'browser' }), 'ws').targets).toStrictEqual([{ kind: 'panel', id: 'browser' }])
})
test('does not choose arbitrarily between resources sharing the same name', () => {
  const state = useBoardStore.getState().workspaces.ws
  useBoardStore.setState({ workspaces: { ws: { ...state, boards: [...state.boards, { ...state.boards[0], board: { ...state.boards[0].board, id: 'b2' } }] } } })
  expect(resolveActivityTargets(tool('board_show', { board: 'Research' }), 'ws').targets).toStrictEqual([])
  expect(resolveActivityTargets(tool('board_show', { board: 'b1' }), 'ws').targets).toStrictEqual([{ kind: 'board', id: 'b1' }])
})
test('resolves map results by ID, surviving resource renames', () => {
  expect(resolveActivityTargets(tool('map_apply', { map: 'Old name' }, { map: { id: 'm1', name: 'Old name' } }), 'ws')).toMatchObject({ subject: 'Pricing', targets: [{ kind: 'map', id: 'm1' }] })
})

test('preserves closed agents in the labels without shifting a live target', () => {
  const result = resolveActivityTargets(tool('agent_wait', { workerIds: ['gone', 'term'] }), 'ws')
  expect(result.subject).toBe('gone, Build')
  expect(result.namedTargets).toStrictEqual([{ label: 'gone', target: undefined }, { label: 'Build', target: { kind: 'panel', id: 'term' } }])
})

test('links coding-agent wait runs and array-shaped worker results using retained panel IDs', () => {
  const coding = resolveActivityTargets(tool('wait_for_coding_agents', { runIds: ['term'] }, { runs: [{ id: 'term', agentName: 'Codex' }] }), 'ws')
  expect(coding).toMatchObject({ subject: 'Codex', targets: [{ kind: 'panel', id: 'term' }] })
  const worker = resolveActivityTargets(tool('spawn_agent', {}, [{ actorId: 'ended-worker', displayName: 'Scout', panelId: 'term' }]), 'ws')
  expect(worker).toMatchObject({ subject: 'Scout', targets: [{ kind: 'panel', id: 'term' }] })
})

// PPTX Presentations Test Plan §4.5 (REQ-017 AC2): the deck rows' jump links.
describe('activityNavigation — deck rows (PPTX Presentations REQ-017)', () => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const context = { workspaceId: 'ws', rootPath: '/ws' }
  let revealInFileTree: ReturnType<typeof vi.fn>
  beforeEach(() => {
    nav.openFileAsPanel.mockClear(); nav.findFilePanel.mockClear()
    revealInFileTree = vi.fn()
    useUIStore.setState({ revealInFileTree } as never)
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {
      fsStat: vi.fn(async () => ({ isFile: true, isDirectory: false })),
      fsProbe: vi.fn(async () => ({ status: 'ok', isFile: true })),
    }
  })

  async function clickSubject(msg: ToolMessage) {
    const host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host)
    await act(async () => { root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws"><ToolActivityRow msg={msg} /></ActivityNavigationProvider>) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    const subject = host.querySelector<HTMLElement>('button[data-activity-subject]')
    expect(subject, 'the subject is a link').not.toBeNull()
    await act(async () => { subject!.click(); await Promise.resolve(); await Promise.resolve() })
    act(() => root.unmount()); host.remove()
  }

  it('T-I-008 openActivityFile on a deck reveals it in the file tree and opens no panel', async () => {
    await openActivityFile(context, '/ws/decks/Deck.pptx')
    expect(revealInFileTree).toHaveBeenCalledExactlyOnceWith('/ws/decks/Deck.pptx')
    expect(nav.openFileAsPanel).not.toHaveBeenCalled()
    expect(nav.findFilePanel).not.toHaveBeenCalled()
    // A deck that is gone is reported, not revealed.
    vi.mocked(window.electronAPI.fsStat).mockResolvedValueOnce({ isFile: false, isDirectory: false } as never)
    await expect(openActivityFile(context, '/ws/decks/Gone.pptx')).rejects.toThrow()
    expect(revealInFileTree).toHaveBeenCalledTimes(1)
  })

  it('T-I-008 the pptx_run row\'s jump link reveals the deck', async () => {
    await clickSubject(tool('pptx_run', { path: 'decks/Deck.pptx' }, { deck: '/ws/decks/Deck.pptx', changedSlides: [2] }))
    expect(revealInFileTree).toHaveBeenCalledExactlyOnceWith('/ws/decks/Deck.pptx')
    expect(nav.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-I-009 the pptx_pdf row\'s jump link opens the PDF in a panel', async () => {
    await clickSubject(tool('pptx_pdf', { path: 'decks/Deck.pptx' }, { deck: '/ws/decks/Deck.pptx', pdf: '/ws/decks/Deck.pdf' }))
    expect(nav.openFileAsPanel).toHaveBeenCalledTimes(1)
    expect((nav.openFileAsPanel.mock.calls[0] as unknown[]).slice(0, 2)).toStrictEqual(['ws', '/ws/decks/Deck.pdf'])
    expect(revealInFileTree).not.toHaveBeenCalled()
  })
})

// Always-On Server Fixes REQ-009 AC1, AC3 (Test Plan §4.4.1, T-I-23.3.11): the agent runs
// on the server, so its tool names a joined workspace's file by the server's bare path.
describe('T-I-23.3.11 an activity link in a joined workspace opens the server\'s file', () => {
  const root = 'cooperate-runtime://srv_1/Users/someone/project'
  beforeEach(() => {
    nav.openFileAsPanel.mockClear(); nav.findFilePanel.mockClear()
    useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', rootPath: root, panels: {}, connection: { kind: 'server', serverId: 'srv_1' } }] } as never)
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { fsStat: vi.fn(async () => ({ isFile: true, isDirectory: false })) }
  })
  it('the stat, the open-panel lookup and the new panel all use the locator', async () => {
    await openActivityFile({ workspaceId: 'ws', rootPath: root }, '/Users/someone/project/sample.pdf')
    expect(window.electronAPI.fsStat).toHaveBeenCalledWith(`${root}/sample.pdf`, 'ws')
    expect(nav.findFilePanel).toHaveBeenCalledWith('ws', `${root}/sample.pdf`)
    expect(nav.openFileAsPanel).toHaveBeenCalledWith('ws', `${root}/sample.pdf`, undefined, undefined, undefined, expect.anything())
  })
})
