// @vitest-environment jsdom
import { createElement, act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../../renderer/lib/workspace/panelReveal', () => ({ revealPanel: vi.fn(async () => true), resolvePanelLocation: vi.fn((_workspaceId: string, id: string) => id === 'lead-panel' ? { kind: 'dock' } : undefined) }))
vi.mock('../../../renderer/lib/fs/fileRouting', async importOriginal => ({ ...await importOriginal<typeof import('../../../renderer/lib/fs/fileRouting')>(), openFileAsPanel: vi.fn(() => 'new-panel') }))
vi.mock('../../../renderer/drag/openChatDrop', () => ({ createSeededChatPanel: vi.fn(() => 'reopened-panel') }))
vi.mock('../../../renderer/artifacts/openArtifact', () => ({ openArtifact: vi.fn(async () => 'viewer-panel') }))
vi.mock('../chatShared', async importOriginal => ({ ...await importOriginal<typeof import('../chatShared')>(), formatTime: vi.fn((ms: number) => `@${new Date(ms).toISOString().slice(11, 16)}`) }))
import { revealPanel } from '../../../renderer/lib/workspace/panelReveal'
import { openFileAsPanel } from '../../../renderer/lib/fs/fileRouting'
import { createSeededChatPanel } from '../../../renderer/drag/openChatDrop'
import { openArtifact } from '../../../renderer/artifacts/openArtifact'
import { useAppStore } from '../../../renderer/stores/appStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useWindowPanelStore } from '../../../renderer/stores/windowPanelStore'
import { getOrCreateWorkspaceDockStore } from '../../../renderer/lib/workspace/dockRegistry'
import type { FileEntry, ResourceEntry } from '../../../shared/agentOverview'
import { PANEL_DEFINITIONS } from '../../../shared/panels'
import { fileClickAction, openFile, performAction, resourceClickAction, subAgentWindowAction } from './navigation'
import { whyBrowserGone, whyFileGone, whyTerminalGone, fileRecord, resourceRecord } from './ExpandedRecord'
import { FilesSection } from './FilesSection'
import { ResourcesSection } from './ResourcesSection'
import { WS, click, overview, render, seed, seedWorkspace, stubElectron, subAgent, type Rendered } from '../test-support/overviewFixtures'

let view: Rendered | undefined
beforeEach(() => {
  stubElectron(); seedWorkspace({ 'lead-panel': { id: 'lead-panel', type: 'cateAgent' }, 'ed-1': { id: 'ed-1', type: 'editor', filePath: '/repo/open.md' } })
  useWindowPanelStore.setState({ panels: [] } as never)
  vi.mocked(revealPanel).mockClear(); vi.mocked(openFileAsPanel).mockClear(); vi.mocked(createSeededChatPanel).mockClear()
  vi.spyOn(useAppStore.getState(), 'createCanvas').mockReturnValue('local-canvas')
})
afterEach(() => { view?.unmount(); view = undefined })

const t = (hhmm: string) => `2026-09-26T${hhmm}:00.000Z`
const file = (path: string, marker: FileEntry['marker'], extra: Partial<FileEntry> = {}): FileEntry => ({ path, marker, writeDeleted: false, lastAt: t('14:12'), history: [], ...extra })
const resource = (extra: Partial<ResourceEntry>): ResourceEntry => ({ key: 'panel:t1', panelId: 't1', type: 'terminal', name: 'build', access: 'write', lastAt: t('13:40'), open: false, closedAt: t('13:50'), history: [], ...extra })
const context = { workspaceId: WS, rootPath: '/repo', agentPanelId: 'lead-panel' }

describe('Click to go there (REQ-035)', () => {
  it('reports an unsuccessful reveal instead of claiming navigation succeeded', async () => {
    vi.mocked(revealPanel).mockResolvedValueOnce(false)
    await expect(performAction({ kind: 'reveal', panelId: 'gone' }, context)).resolves.toBe(false)
  })

  it('reopens an ordinary saved chat by its stable actor ID without worker metadata', async () => {
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'ordinary-chat', title: 'Unrelated chat title', sessionFile: '/session.jsonl', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } } as never)
    await expect(performAction({ kind: 'reopen-sub-agent', actorId: `cate-agent:${WS}:cate-direct:ordinary-chat` }, context)).resolves.toBe(true)
    expect(createSeededChatPanel).toHaveBeenCalledWith(WS, { chatId: 'ordinary-chat', rootPath: '/repo' }, undefined, expect.anything())
    expect(revealPanel).toHaveBeenCalledWith(WS, 'reopened-panel', { retry: true })
    // No canvas, and the parent is a tab that can't be split here: a background tab.
    expect(createSeededChatPanel).toHaveBeenCalledWith(WS, expect.anything(), undefined, { target: 'dock', zone: 'center', focus: false })
    expect(useAppStore.getState().createCanvas).not.toHaveBeenCalled()
  })

  it('reopens beside its parent chat when the parent is a tab: a split, in the background, and no canvas', async () => {
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'kid', title: 'Kid', sessionFile: '/kid.jsonl', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } } as never)
    const dock = getOrCreateWorkspaceDockStore(WS)
    dock.getState().dockPanel('lead-panel', 'center')
    const parentStack = (dock.getState().getPanelLocation('lead-panel') as { stackId: string }).stackId
    await expect(performAction({ kind: 'reopen-sub-agent', actorId: `cate-agent:${WS}:cate-direct:kid` }, context)).resolves.toBe(true)
    expect(createSeededChatPanel).toHaveBeenLastCalledWith(WS, { chatId: 'kid', rootPath: '/repo' }, undefined,
      expect.objectContaining({ target: 'dock', zone: 'center', stackId: parentStack, split: 'right', focus: false }))
    expect(useAppStore.getState().createCanvas).not.toHaveBeenCalled()
    dock.getState().undockPanel('lead-panel')
  })

  it('refreshes a stale chat list once and coalesces repeated reopen requests', async () => {
    useChatsStore.setState({ chatsByRoot: { '/repo': [] }, loadedRoots: { '/repo': true } })
    const load = vi.fn(async () => [{ id: 'fresh-chat', title: 'Saved', sessionFile: '/fresh.jsonl', createdAt: 1, updatedAt: 1 }])
    stubElectron({ projectChatsLoad: load })
    const action = { kind: 'reopen-sub-agent' as const, actorId: `cate-agent:${WS}:cate-direct:fresh-chat` }
    const before = vi.mocked(createSeededChatPanel).mock.calls.length
    await expect(Promise.all([performAction(action, context), performAction(action, context)])).resolves.toStrictEqual([true, true])
    expect(load).toHaveBeenCalledOnce()
    expect(vi.mocked(createSeededChatPanel).mock.calls.length - before).toBe(1)
  })

  it('reveals the actual detached owner instead of creating a duplicate from a stale panel hint', async () => {
    useWindowPanelStore.setState({ panels: [{ workspaceId: WS, panelId: 'detached-physical', type: 'cateAgent', hostedActorIds: ['clicked-actor'] }] } as never)
    await expect(performAction({ kind: 'reveal', panelId: 'cate-direct:stale', actorId: 'clicked-actor' }, context)).resolves.toBe(true)
    expect(revealPanel).toHaveBeenCalledWith(WS, 'detached-physical', { retry: true })
    expect(createSeededChatPanel).not.toHaveBeenCalled()
  })

  it('reports an unsuccessful reveal of a restored panel', async () => {
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'saved', title: 'Saved', sessionFile: '/saved.jsonl', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
    vi.mocked(revealPanel).mockResolvedValueOnce(false)
    await expect(performAction({ kind: 'reopen-sub-agent', actorId: `cate-agent:${WS}:cate-direct:saved` }, context)).rejects.toThrow('could not be shown')
  })

  it('with no canvas in this window (the only one belongs to another window), reopens as a tab and creates no canvas', async () => {
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'saved', title: 'Saved', sessionFile: '/saved.jsonl', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
    useWindowPanelStore.setState({ panels: [{ workspaceId: WS, panelId: 'remote-canvas', type: 'canvas' }] } as never)
    await expect(performAction({ kind: 'reopen-sub-agent', actorId: `cate-agent:${WS}:cate-direct:saved` }, { ...context, agentPanelId: 'remote-parent' })).resolves.toBe(true)
    expect(useAppStore.getState().createCanvas).not.toHaveBeenCalled()
    expect(createSeededChatPanel).toHaveBeenCalledWith(WS, { chatId: 'saved', rootPath: '/repo' }, undefined, { target: 'dock', zone: 'center', focus: false })
  })

  it('T-U-078 open panel → revealPanel; file → openFileAsPanel beside the agent; Open as tab → center dock; an open file is revealed', async () => {
    expect(resourceClickAction(resource({ open: true }))).toStrictEqual({ kind: 'reveal', panelId: 't1' })
    expect(subAgentWindowAction(subAgent({ id: 'w', windowOpen: true }))).toStrictEqual({ kind: 'reveal', panelId: 'w-panel', actorId: 'w' })
    await performAction({ kind: 'reveal', panelId: 't1' }, context)
    expect(revealPanel).toHaveBeenCalledWith(WS, 't1')

    expect(fileClickAction(file('/repo/new.md', 'edit'))).toStrictEqual({ kind: 'open-file', path: '/repo/new.md' })
    await performAction({ kind: 'open-file', path: '/repo/new.md' }, context)
    expect(openFileAsPanel).toHaveBeenCalledWith(WS, '/repo/new.md', undefined, expect.objectContaining({
      target: 'canvas', placementGroupId: 'lead-panel', size: PANEL_DEFINITIONS.editor.defaultSize, placementBatch: expect.objectContaining({ index: 0 }),
    }))
    await openFile(WS, '/repo/new.md', 'lead-panel', true)
    expect(openFileAsPanel).toHaveBeenLastCalledWith(WS, '/repo/new.md', undefined, { target: 'dock', zone: 'center' })

    vi.mocked(openFileAsPanel).mockClear()
    await openFile(WS, '/repo/open.md', 'lead-panel')
    await openFile(WS, '/repo/open.md', 'lead-panel', true)
    expect(openFileAsPanel).not.toHaveBeenCalled()
    expect(revealPanel).toHaveBeenLastCalledWith(WS, 'ed-1')
    // Another window's panel counts too.
    useWindowPanelStore.setState({ panels: [{ panelId: 'remote', workspaceId: WS, type: 'editor', title: 'x', filePath: '/repo/far.md' }] } as never)
    await openFile(WS, '/repo/far.md', 'lead-panel')
    expect(revealPanel).toHaveBeenLastCalledWith(WS, 'remote')

    // Stored identity wins over titles and the independently recorded Files list.
    const editorResource = resource({ key: 'panel:ed-gone', panelId: 'ed-gone', type: 'editor', name: 'fees.md', filePath: '/repo/docs/fees.md' })
    expect(resourceClickAction(editorResource)).toStrictEqual({ kind: 'open-file', path: '/repo/docs/fees.md' })
    expect(resourceClickAction(editorResource, [file('/repo/other/fees.md', 'edit')])).toStrictEqual({ kind: 'open-file', path: '/repo/docs/fees.md' })
    expect(resourceClickAction(editorResource, [file('/repo/docs/fees.md', 'deleted')])).toStrictEqual({ kind: 'record' })
    expect(resourceClickAction(resource({ type: 'editor', name: 'fees.md' }), [file('/repo/docs/fees.md', 'read')])).toStrictEqual({ kind: 'record' })

    // A closed board or map reopens on the canvas beside the agent.
    const createKanban = vi.spyOn(useAppStore.getState(), 'createKanban').mockReturnValue('board-panel')
    expect(resourceClickAction(resource({ key: 'board:b1', type: 'kanban', panelId: undefined }))).toStrictEqual({ kind: 'reopen-board', boardId: 'b1' })
    await performAction({ kind: 'reopen-board', boardId: 'b1' }, context)
    expect(createKanban).toHaveBeenCalledWith(WS, 'b1', undefined, expect.objectContaining({ target: 'canvas', placementGroupId: 'lead-panel' }))

    // A closed sub-agent with a saved session reopens read-only beside its parent.
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'chat-w', title: 'W', sessionFile: '/worker.jsonl', createdAt: 1, updatedAt: 1, workerManaged: true, workerIdentity: { actorId: 'w', panelId: 'gone', sessionId: 's', displayName: 'W' } }] }, loadedRoots: { '/repo': true } } as never)
    const setReadOnly = vi.spyOn(useAppStore.getState(), 'setPanelReopenedReadOnly')
    expect(subAgentWindowAction(subAgent({ id: 'w', status: 'closed', windowOpen: false, canReopen: true }))).toStrictEqual({ kind: 'reopen-sub-agent', actorId: 'w' })
    await performAction({ kind: 'reopen-sub-agent', actorId: 'w' }, context)
    // Its parent is a tab (and there's no canvas): a background tab, not a new canvas.
    expect(createSeededChatPanel).toHaveBeenCalledWith(WS, { chatId: 'chat-w', rootPath: '/repo' }, undefined, expect.objectContaining({ target: 'dock', focus: false }))
    expect(setReadOnly).toHaveBeenCalledWith(WS, 'reopened-panel', true)
  })

  it('T-U-079 a deleted file, gone terminal, gone browser and missing session expand a record with the exact lines and why-line; a second click collapses', () => {
    const deleted = file('/repo/docs/old-plan.md', 'deleted', { history: [
      { kind: 'delete', at: t('14:12'), via: { tool: 'bash', detail: 'rm docs/old-plan.md' } },
      { kind: 'read', at: t('13:58'), via: { tool: 'read' } },
    ] })
    expect(fileClickAction(deleted)).toStrictEqual({ kind: 'record' })
    expect(fileRecord(deleted)).toStrictEqual({ lines: [
      { key: 'Deleted', value: '@14:12 · existed before this session' },
      { key: 'Before that', value: 'read at @13:58' },
      { key: 'By', value: 'bash · rm docs/old-plan.md' },
    ], why: whyFileGone() })
    expect(whyFileGone()).toBe('The file is gone, so it can\'t be opened.')
    const terminal = resource({ history: [{ kind: 'write', at: t('13:40'), via: { tool: 'cate.terminal.type', detail: 'npm run build' } }] })
    expect(resourceClickAction(terminal)).toStrictEqual({ kind: 'record' })
    expect(resourceRecord(terminal)).toStrictEqual({ lines: [
      { key: 'Closed', value: '@13:50' }, { key: 'Last activity', value: 'typed npm run build' }, { key: 'Access', value: 'written' },
    ], why: whyTerminalGone() })
    expect(resourceRecord(resource({ history: [{ kind: 'write', at: t('13:40'), via: { tool: 'cate.terminal.press', detail: 'Enter' } }] })).lines[1]).toStrictEqual({ key: 'Last activity', value: 'pressed Enter' })
    expect(whyTerminalGone()).toBe('Its shell session ended, so the panel can\'t be reopened.')
    const browser = resource({ key: 'panel:b1', panelId: 'b1', type: 'browser', name: 'stripe.com', access: 'read', history: [{ kind: 'read', at: t('13:30'), via: { tool: 'cate.browser.open', detail: 'stripe.com' } }] })
    expect(resourceClickAction(browser)).toStrictEqual({ kind: 'record' })
    expect(resourceRecord(browser).lines[1]).toStrictEqual({ key: 'Last activity', value: 'opened stripe.com' })
    expect(resourceRecord(browser).why).toBe(whyBrowserGone())
    expect(whyBrowserGone()).toBe('Its page session ended, so the panel can\'t be reopened.')
    expect(subAgentWindowAction(subAgent({ id: 'x', status: 'closed', windowOpen: false, canReopen: false }))).toStrictEqual({ kind: 'record' })

    seed(overview({ files: [deleted], resources: [terminal] }))
    view = render(createElement('div', null, createElement(FilesSection, { actorId: 'lead', workspaceId: WS }), createElement(ResourcesSection, { actorId: 'lead', workspaceId: WS })))
    const fileRow = view.host.querySelector('[data-file-row] [role="button"]')!
    click(fileRow)
    const record = view.host.querySelector('[data-file-row] [data-expanded-record]')!
    expect(record.textContent).toBe('Deleted@14:12 · existed before this sessionBefore thatread at @13:58Bybash · rm docs/old-plan.md' + whyFileGone())
    expect(openFileAsPanel).not.toHaveBeenCalled()
    click(fileRow)
    expect(view.host.querySelector('[data-file-row] [data-expanded-record]')).toBeNull()
    click(view.host.querySelector('[data-resource-row] [role="button"]'))
    expect(view.host.querySelector('[data-resource-row] [data-record-why]')!.textContent).toBe(whyTerminalGone())
    expect(revealPanel).not.toHaveBeenCalled()
  })
})

it('T-U-078 a closed editor whose recorded file is missing expands its record instead of opening a different file', async () => {
  const fsProbe = vi.fn(async () => ({ status: 'missing' as const }))
  stubElectron({ fsProbe })
  seed(overview({ resources: [resource({ type: 'editor', name: 'fees.md', filePath: '/repo/gone/fees.md' })], files: [file('/repo/other/fees.md', 'read')] }))
  view = render(createElement(ResourcesSection, { actorId: 'lead', workspaceId: WS }))
  await act(async () => click(view!.host.querySelector('[data-resource-row] [role="button"]')))
  expect(fsProbe).toHaveBeenCalledWith('/repo/gone/fees.md', WS)
  expect(openFileAsPanel).not.toHaveBeenCalled()
  expect(view.host.querySelector('[data-record-why]')!.textContent).toBe("The file is gone, so it can't be opened.")
})

it.each(['board', 'map'] as const)('T-U-078 clicking a %s whose last panel closed reveals another open panel', async kind => {
  const type = kind === 'board' ? 'kanban' : 'map'
  const identity = kind === 'board' ? 'boardId' : 'mapId'
  const createPanel = vi.spyOn(useAppStore.getState(), kind === 'board' ? 'createKanban' : 'createMap').mockReturnValue('unwanted-third')
  createPanel.mockClear()
  seed(overview({ resources: [resource({ key: `${kind}:B1`, type, panelId: 'b2', open: false })] }))
  seedWorkspace({ 'b1': { id: 'b1', type, [identity]: 'B1' } })
  view = render(createElement(ResourcesSection, { actorId: 'lead', workspaceId: WS }))
  await act(async () => click(view!.host.querySelector('[data-resource-row] [role="button"]')))
  expect(revealPanel).toHaveBeenLastCalledWith(WS, 'b1')
  expect(createPanel).not.toHaveBeenCalled()
  // The cross-window inventory is workspace-scoped and works without a local panel.
  seedWorkspace({})
  useWindowPanelStore.setState({ panels: [
    { panelId: 'foreign', workspaceId: 'other', type, [identity]: 'B1' },
    { panelId: 'detached', workspaceId: WS, type, [identity]: 'B1' },
  ] } as never)
  await act(async () => click(view!.host.querySelector('[data-resource-row] [role="button"]')))
  expect(revealPanel).toHaveBeenLastCalledWith(WS, 'detached')
  expect(createPanel).not.toHaveBeenCalled()
  useWindowPanelStore.setState({ panels: [] })
  await act(async () => click(view!.host.querySelector('[data-resource-row] [role="button"]')))
  expect(createPanel).toHaveBeenCalledTimes(1)
  createPanel.mockRestore()
})

it('A remote editor keeps its locator for stat/open and matches a deleted bare-path file', async () => {
  window.electronAPI.fsProbe = vi.fn(async () => ({ status: 'ok' as const, isFile: true, isDirectory: false }))
  const locator = 'cooperate-runtime://ssh-box/work/alpha.md'
  const resource: ResourceEntry = { key: 'panel:ed', panelId: 'ed', type: 'editor', name: 'alpha', filePath: locator, open: false, access: 'read', lastAt: '2026-09-27T12:00:00Z', history: [] }
  seed(overview({ resources: [resource] }))
  view = render(createElement(ResourcesSection, { actorId: 'lead', workspaceId: WS }))
  await act(async () => { click(view!.host.querySelector('[data-resource-row] [role="button"]')) })
  expect(window.electronAPI.fsProbe).toHaveBeenCalledWith(locator, WS)
  expect(openFileAsPanel).toHaveBeenCalledWith(WS, locator, undefined, expect.any(Object))
  expect(resourceClickAction(resource, [{ path: '/work/alpha.md', marker: 'deleted', writeDeleted: false, lastAt: resource.lastAt, history: [] }])).toStrictEqual({ kind: 'record' })
})

it('opens skill instructions in preview and forwards preview to an existing remote editor', async () => {
  await openFile(WS, '/repo/skills/research/SKILL.md', 'lead-panel', true, { markdownPreview: true })
  expect(openFileAsPanel).toHaveBeenCalledWith(WS, '/repo/skills/research/SKILL.md', undefined, { target: 'dock', zone: 'center' }, undefined, { markdownPreview: true })
  useWindowPanelStore.setState({ panels: [{ workspaceId: WS, panelId: 'remote-editor', type: 'editor', filePath: '/repo/skills/research/SKILL.md' }] as never })
  await openFile(WS, '/repo/skills/research/SKILL.md', 'lead-panel', false, { markdownPreview: true })
  expect(revealPanel).toHaveBeenCalledWith(WS, 'remote-editor', { target: { markdownPreview: true } })
  expect(openFileAsPanel).toHaveBeenCalledTimes(1)
})

describe('Artifacts in Resources (Artifacts REQ-017)', () => {
  const artifact = (extra: Partial<ResourceEntry> = {}): ResourceEntry => ({ key: 'artifact:art_1a2b3c', type: 'artifact', name: 'Vendor comparison', access: 'write', lastAt: t('13:40'), open: false, history: [], ...extra })
  beforeEach(() => { vi.mocked(openArtifact).mockClear(); vi.mocked(openArtifact).mockResolvedValue('viewer-panel') })

  it('T-U-042: an artifact row reopens its artifact, whether or not a viewer was open when it was recorded', () => {
    expect(resourceClickAction(artifact())).toStrictEqual({ kind: 'reopen-artifact', artifactId: 'art_1a2b3c' })
    // The remembered panel may have closed, or the viewer may be elsewhere now: found by artifact, not by panel.
    expect(resourceClickAction(artifact({ open: true, panelId: 'old-viewer' }))).toStrictEqual({ kind: 'reopen-artifact', artifactId: 'art_1a2b3c' })
  })

  it('T-U-042: reopening opens or focuses the viewer beside the chat', async () => {
    await expect(performAction({ kind: 'reopen-artifact', artifactId: 'art_1a2b3c' }, context)).resolves.toBe(true)
    expect(openArtifact).toHaveBeenCalledWith(WS, 'art_1a2b3c', 'lead-panel')
    expect(revealPanel).not.toHaveBeenCalled()
  })

  it('T-U-042: a deleted artifact expands its record instead of opening', async () => {
    expect(resourceClickAction(artifact({ gone: true }))).toStrictEqual({ kind: 'record' })
    expect(resourceClickAction(artifact({ gone: true, open: true, panelId: 'viewer' }))).toStrictEqual({ kind: 'record' })
    await expect(performAction({ kind: 'record' }, context)).resolves.toBe(false)
    expect(openArtifact).not.toHaveBeenCalled()
  })

  it('T-U-042: a viewer that could not be opened is reported, not claimed', async () => {
    vi.mocked(openArtifact).mockResolvedValueOnce(null)
    await expect(performAction({ kind: 'reopen-artifact', artifactId: 'art_1a2b3c' }, context)).resolves.toBe(false)
  })

  it('T-U-042: other resource keys keep their own actions', () => {
    expect(resourceClickAction(resource({ key: 'board:b1', type: 'kanban' }))).toStrictEqual({ kind: 'reopen-board', boardId: 'b1' })
    expect(resourceClickAction(resource({ key: 'map:m1', type: 'map' }))).toStrictEqual({ kind: 'reopen-map', mapId: 'm1' })
    expect(resourceClickAction(resource({ open: true }))).toStrictEqual({ kind: 'reveal', panelId: 't1' })
  })
})

it('T-I-26.2.15 treats a saved extension item as an openable resource',()=>{
  const item:ResourceEntry={key:'extension:itm_123abc',name:'Observations',type:'extension',access:'write',open:false,lastAt:new Date().toISOString(),history:[]}
  expect(resourceClickAction(item)).toStrictEqual({kind:'reopen-extension',itemId:'itm_123abc'})
})
