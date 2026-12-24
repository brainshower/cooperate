// @vitest-environment jsdom
import { expect, vi, test } from 'vitest'
import type { WindowPanelInfo } from '../../shared/types'
const close = vi.hoisted(() => vi.fn(async () => {}))
const move = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../lib/closePanelWithConfirm', () => ({ closePanelWithConfirm: close }))
vi.mock('../lib/workspace/movePanelToNewWindow', () => ({ movePanelToNewWindow: move }))
const reveal = vi.hoisted(() => vi.fn(async () => true))
vi.mock(import('../lib/workspace/panelReveal'), () => ({ revealPanel: reveal }))
import { openSidebarPanelMenu, resolveAgentPanelMenu, sidebarPanelMenuItems } from './sidebarPanelMenu'
import { projectTerminalActors } from '../lib/agent/terminalActor'
import { useAppStore } from '../stores/appStore'
import type { AgentOverview } from '../../shared/agentOverview'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { ACCENT_COLORS } from '../../shared/colors'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { usePanelReloads } from '../panels/panelReload'
import { useWindowPanelStore } from '../stores/windowPanelStore'
const panel = (panelId: string, actorId: string) => ({ workspaceId: 'ws', panelId, hostedActorIds: [actorId] }) as WindowPanelInfo
test('uses stable ownership before stale hints and ignores other workspaces', () => {
  expect(resolveAgentPanelMenu('clicked', 'wrong', 'ws', ['real'], [panel('wrong', 'selected'), panel('real', 'clicked')])).toEqual({ location: 'local', workspaceId: 'ws', panelId: 'real' })
  expect(resolveAgentPanelMenu('clicked', 'cate-direct:chat', 'ws', [], [{ ...panel('other', 'clicked'), workspaceId: 'other-workspace' }])).toEqual({ location: 'none' })
})
test('does not target a reused physical panel now owned by another actor', () => {
  expect(resolveAgentPanelMenu('old-actor', 'reused', 'ws', ['reused'], [panel('reused', 'new-actor')])).toEqual({ location: 'none' })
})
test.each(['move-window', 'close'])('shares the existing local %s route and physical panel ID', async action => {
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
  const rename = vi.fn()
  Object.assign(globalThis, { window: { electronAPI: { showContextMenu: vi.fn(async () => action) } } })
  await openSidebarPanelMenu(event as never, { location: 'local', workspaceId: 'ws', panelId: 'physical' }, rename)
  expect(action === 'close' ? close : move).toHaveBeenCalledWith('ws', 'physical')
  expect(event.preventDefault).toHaveBeenCalledExactlyOnceWith(); expect(event.stopPropagation).toHaveBeenCalledExactlyOnceWith()
  expect(rename).not.toHaveBeenCalled()
})

test('Show brings a local window into view; the menu lists Show, Rename, Move into new window, Close', async () => {
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
  const showContextMenu = vi.fn(async () => 'show')
  Object.assign(globalThis, { window: { electronAPI: { showContextMenu } } })
  await openSidebarPanelMenu(event as never, { location: 'local', workspaceId: 'ws', panelId: 'physical' }, vi.fn())
  expect(reveal).toHaveBeenCalledWith('ws', 'physical', { retry: true })
  expect((showContextMenu.mock.calls[0] as unknown as [Array<{ id?: string }>])[0].map(item => item.id).filter(Boolean)).toEqual(['show', 'rename', 'move-window', 'close'])
})

test('phase17 T-U-030 an agent terminal\'s Rename renames its agent too and its Change color ' +
  'outlasts the agent; a plain terminal has none, and no menu offers Terminate', async () => {
  const actorRename = vi.fn(async () => undefined)
  Object.assign(globalThis, { window: { electronAPI: { actorRename } } })
  const terminal = (id: string) => ({ id, type: 'terminal', title: 'Shell', isDirty: false })
  useAppStore.setState({ workspaces: [{ id: 'agents', name: 'agents', color: '', rootPath: '/r',
    panels: { bound: terminal('bound'), plain: terminal('plain') } }] } as never)
  const agent = { actor: { id: 'agent-1', host: 'terminal', panelId: 'bound' }, subAgents: [] }
  projectTerminalActors('agents', [agent as unknown as AgentOverview])
  const local = (panelId: string) => ({ location: 'local' as const, workspaceId: 'agents', panelId })
  const labels = (items: NativeContextMenuItem[]) => items.map(item => item.label).filter(Boolean)

  // Bound: Change color, with the palette, right after Rename.
  const bound = sidebarPanelMenuItems(local('bound'))
  expect(labels(bound)).toEqual(['Show', 'Rename', 'Change color', 'Move into New Window', 'Close'])
  expect(bound.find(item => item.label === 'Change color')?.submenu?.length).toBeGreaterThan(1)
  // The agent exits (no longer in the overview): the color entry stays.
  projectTerminalActors('agents', [])
  expect(labels(sidebarPanelMenuItems(local('bound')))).toContain('Change color')
  // A terminal that never ran an agent has none; no menu has Terminate.
  const plain = sidebarPanelMenuItems(local('plain'))
  expect(labels(plain)).toEqual(['Show', 'Rename', 'Move into New Window', 'Close'])
  for (const items of [bound, plain]) expect(labels(items).join(' ')).not.toMatch(/terminate/i)

  // Rename from that row: the agent first, trimmed and cut to 80, then the panel.
  const rename = vi.fn()
  Object.assign(window.electronAPI, { showContextMenu: vi.fn(async () => 'rename') })
  await openSidebarPanelMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as never,
    local('bound'), rename)
  expect(rename).toHaveBeenCalledExactlyOnceWith()
  const long = `  ${'n'.repeat(90)}  `
  await useAppStore.getState().renamePanelByUser('agents', 'bound', long)
  expect(actorRename).toHaveBeenCalledWith('agent-1', 'n'.repeat(80))
  const panels = () => useAppStore.getState().workspaces[0].panels
  expect(panels().bound.title).toBe('n'.repeat(80))
  // A blank name keeps the old one and renames nothing.
  actorRename.mockClear()
  await useAppStore.getState().renamePanelByUser('agents', 'bound', '   ')
  expect(actorRename).not.toHaveBeenCalled()
  expect(panels().bound.title).toBe('n'.repeat(80))
})

test('phase17 T-U-030 an agent terminal\'s Change color marks the agent\'s color and shows a ' +
  'refused change as a notice', async () => {
  const terminal = { id: 'bound', type: 'terminal', title: 'Shell', isDirty: false }
  useAppStore.setState({ workspaces: [{ id: 'agents', name: 'agents', color: '', rootPath: '/r',
    panels: { bound: terminal } }] } as never)
  const agent = { actor: { id: 'agent-1', host: 'terminal', panelId: 'bound' }, subAgents: [] }
  projectTerminalActors('agents', [agent as unknown as AgentOverview])
  const color = ACCENT_COLORS[2]
  const showContextMenu = vi.fn(async () => `color:${ACCENT_COLORS[4]}`)
  const actorSetColor = vi.fn(async () => ({ ok: false, message: 'This agent has ended.' }))
  const actorList = vi.fn(async () => [{ id: 'agent-1', color }])
  Object.assign(globalThis, { window: { electronAPI: { showContextMenu, actorSetColor, actorList } } })
  useTransientNoticeStore.setState({ notice: null })
  await openSidebarPanelMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as never,
    { location: 'local', workspaceId: 'agents', panelId: 'bound' }, vi.fn())
  const items = (showContextMenu.mock.calls[0] as unknown as [NativeContextMenuItem[]])[0]
  const marked = items.find(item => item.label === 'Change color')!.submenu!
    .find(item => item.id === `color:${color}`)!
  expect(marked.enabled).toBe(false)
  expect(marked.label).toContain('✓')
  expect(actorSetColor).toHaveBeenCalledWith('agent-1', ACCENT_COLORS[4])
  expect(useTransientNoticeStore.getState().notice).toMatchObject({
    state: 'warning', text: 'This agent has ended.',
  })
})

test('Reload shows for a window that supports it, after Show, and reloads the window clicked', async () => {
  const extension = (id: string) => ({ id, type: 'extension', title: id, isDirty: false, extensionId: 'x' })
  useAppStore.setState({ workspaces: [{ id: 'reloads', name: 'reloads', color: '', rootPath: '/r',
    panels: { one: extension('one'), two: extension('two'), shell: { id: 'shell', type: 'terminal', title: 'Shell', isDirty: false } } }] } as never)
  const one = vi.fn(), two = vi.fn()
  usePanelReloads.setState({ reloads: { one, two } })
  const local = (panelId: string) => ({ location: 'local' as const, workspaceId: 'reloads', panelId })
  const ids = (items: NativeContextMenuItem[]) => items.map(item => item.id ?? item.type)
  expect(ids(sidebarPanelMenuItems(local('two')))).toEqual(['show', 'separator', 'reload', 'separator', 'rename', 'move-window', 'separator', 'close'])
  expect(ids(sidebarPanelMenuItems(local('shell')))).not.toContain('reload')
  Object.assign(globalThis, { window: { electronAPI: { showContextMenu: vi.fn(async () => 'reload') } } })
  await openSidebarPanelMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as never, local('two'), vi.fn())
  expect(two).toHaveBeenCalledExactlyOnceWith()
  expect(one).not.toHaveBeenCalled()
  // Closed while its menu was open: nothing to reload.
  useAppStore.setState({ workspaces: [] } as never)
  await openSidebarPanelMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as never, local('one'), vi.fn())
  expect(one).not.toHaveBeenCalled()
})

test('a window in another window is reloaded there, when it says it can be', async () => {
  const reloadWindowPanel = vi.fn(async () => {})
  Object.assign(globalThis, { window: { electronAPI: { showContextMenu: vi.fn(async () => 'reload'), reloadWindowPanel } } })
  const target = { location: 'detached' as const, workspaceId: 'ws', panelId: 'away' }
  useWindowPanelStore.setState({ panels: [{ ...panel('away', 'a'), canReload: false }] })
  expect(sidebarPanelMenuItems(target).map(item => item.id)).not.toContain('reload')
  useWindowPanelStore.setState({ panels: [{ ...panel('away', 'a'), canReload: true }] })
  expect(sidebarPanelMenuItems(target).map(item => item.id).filter(Boolean)).toEqual(['show', 'reload', 'close'])
  await openSidebarPanelMenu({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as never, target, vi.fn())
  expect(reloadWindowPanel).toHaveBeenCalledWith('away')
})
