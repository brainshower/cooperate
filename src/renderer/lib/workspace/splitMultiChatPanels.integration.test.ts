// @vitest-environment jsdom
// Test Plan: window-top-declutter §4.4.2
import { afterEach, expect, vi, test } from 'vitest'
import type { Chat, PanelState, SessionSnapshot } from '../../../shared/types'
import { useAppStore } from '../../stores/appStore'
import * as chatsStore from '../../stores/chatsStore'
import { createDockStore } from '../../stores/dockStore'
import { getWorkspaceDockStore, releaseWorkspaceDockStore } from './dockRegistry'
import { restoreWorkspaceLayout } from './sessionRestore'
import { splitWorkspaceTabs } from './splitSavedPanelTabs'
import log from '../logger'

const ws = 'restoring-chat-tabs'
const rootPath = '/restoring-chat-tabs'
const initialApp = useAppStore.getState()
const initialChats = chatsStore.useChatsStore.getState()
const agent = { id: 'agent', type: 'cateAgent', title: 'Agent', isDirty: false, owner: null, creatorActorId: 'human:test' } satisfies PanelState
const chats = ['first', 'latest'].map((id, index): Chat => ({
  id, hostPanelId: agent.id, title: id, goal: `Goal ${id}`, sessionFile: `/repo/${id}.jsonl`,
  worktreeId: `checkout-${id}`, createdAt: index, updatedAt: index,
}))

function legacySnapshot(): SessionSnapshot {
  const dock = createDockStore().getState()
  dock.dockPanel(agent.id, 'center')
  return {
    workspaceId: ws, workspaceName: 'Chat tabs', rootPath,
    panels: { [agent.id]: agent }, dockState: dock.getSnapshot(),
  } as SessionSnapshot
}

afterEach(() => {
  vi.restoreAllMocks()
  releaseWorkspaceDockStore(ws)
  useAppStore.setState(initialApp, true)
  chatsStore.useChatsStore.setState(initialChats, true)
})

test('T-I-037 reloading a saved chat stack preserves sessions, worktrees and goals', async () => {
  const snapshot = legacySnapshot()
  const previousApi = window.electronAPI
  const dispose = vi.fn(async () => {})
  const save = vi.fn(async () => {})
  const release = vi.spyOn(chatsStore, 'releasePanelChatsToSidebar')
  window.electronAPI = { ...previousApi, projectChatsLoad: vi.fn(async () => chats), projectChatsSave: save, agentDispose: dispose } as never
  useAppStore.setState({ workspaces: [{ id: ws, name: 'Chat tabs', rootPath, color: '', panels: { [agent.id]: agent } }] })
  try {
    await restoreWorkspaceLayout(snapshot, ws, { teardown: true, remount: false })
    const records = chatsStore.useChatsStore.getState().getChats(rootPath)
    expect(records).toHaveLength(2)
    for (const [index, restored] of records.entries()) {
      const { goal, sessionFile, worktreeId, updatedAt } = chats[index]
      expect(restored).toMatchObject({ goal, sessionFile, worktreeId, updatedAt })
    }
    expect(records[1].hostPanelId).not.toBe(records[0].hostPanelId)
    expect(getWorkspaceDockStore(ws)?.getState().zones.center.layout).toMatchObject({
      panelIds: records.map(record => record.hostPanelId), activeIndex: 1,
    })
    expect(save).toHaveBeenCalledWith(rootPath, records, true)
    expect(release).not.toHaveBeenCalled()
    expect(dispose).not.toHaveBeenCalled()
  } finally {
    window.electronAPI = previousApi
  }
})

test('retains the legacy layout and chat hosts when the migration cannot save', async () => {
  const snapshot = legacySnapshot()
  const previousApi = window.electronAPI
  const error = new Error('write failed')
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
  chatsStore.useChatsStore.setState({ chatsByRoot: { [rootPath]: chats }, loadedRoots: { [rootPath]: true } })
  window.electronAPI = { ...previousApi, projectChatsSave: vi.fn(async () => { throw error }) } as never
  try {
    await expect(splitWorkspaceTabs(snapshot)).resolves.toBe(snapshot)
    expect(chatsStore.useChatsStore.getState().getChats(rootPath)).toBe(chats)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not split saved window tabs'), error)
  } finally {
    window.electronAPI = previousApi
  }
})
