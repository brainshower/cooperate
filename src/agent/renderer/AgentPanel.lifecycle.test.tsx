import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
vi.mock('./AgentChatView', () => ({ CateAgentChatView: ({ chatId }: { chatId: string | null }) => <div data-chat-id={chatId ?? ''} /> }))
vi.mock('./AgentPanelChrome', () => ({ CateAgentPanelChrome: () => null }))
const gate = vi.hoisted(() => ({ value: 'ok' }))
vi.mock('../../renderer/stores/providerReadinessStore', () => ({ useCateAgentReady: () => gate.value }))
import { useAgentOverviewStore } from '../../renderer/stores/agentOverviewStore'
import type { AgentOverview } from '../../shared/agentOverview'
import CateAgentPanel from './AgentPanel'
import { useAppStore } from '../../renderer/stores/appStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useStatusStore } from '../../renderer/stores/statusStore'
import { handleCodingEvent, useCodingStore } from './codingStore'
import { directAgentKey } from './directChatSession'
import { useCateAgentStore } from './agentChatStore'
import { useTeamStore } from '../../renderer/stores/teamStore'
import DockTabStack from '../../renderer/docking/DockTabStack'
import { DockStoreProvider } from '../../renderer/stores/DockStoreContext'
import { createDockStore } from '../../renderer/stores/dockStore'
import { CHAT_DRAG_MIME } from '../../renderer/drag/fileDragPayload'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

test('T-I-046 keeps the numbered title before a goal and renders the empty chat without a name field', async () => {
  const ws = 'new-agent-workspace'
  const rootPath = '/blank-chat'
  const previous = useAppStore.getState()
  const dock = createDockStore()
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    useAppStore.setState({ workspaces: [{ id: ws, name: 'Repo', color: '', rootPath, panels: {} }] })
    useChatsStore.setState({ chatsByRoot: { [rootPath]: [] }, loadedRoots: { [rootPath]: true } })
    useAgentOverviewStore.setState({ workspaces: {} })
    const first = useAppStore.getState().createCateAgent(ws)
    const second = useAppStore.getState().createCateAgent(ws)
    const panels = useAppStore.getState().workspaces[0].panels
    expect(panels[first].title).toBe('Agent 1')
    dock.getState().dockPanel(second, 'center')
    const stack = dock.getState().zones.center.layout!
    if (stack.type !== 'tabs') throw new Error('Expected a tab stack')
    await act(async () => root.render(<DockStoreProvider store={dock}>
      <DockTabStack stack={stack} zone="center" workspaceId={ws} getPanel={id => panels[id]} getPanelTitle={id => panels[id].title}
        renderPanel={id => <CateAgentPanel panelId={id} workspaceId={ws} />} />
    </DockStoreProvider>))
    expect(host.querySelector('[data-window-title]')?.textContent).toBe('Agent 2')
    expect(host.querySelector('[data-chat-id=""]')).not.toBeNull()
    expect(host.querySelector('input[aria-label="Chat name"], [data-panel-header]')).toBeNull()

    const started = { id: 'started', hostPanelId: second, title: 'First message', createdAt: 1, updatedAt: 1 }
    const actorId = `cate-agent:${ws}:cate-direct:${started.id}`
    await act(async () => {
      useChatsStore.setState({ chatsByRoot: { [rootPath]: [started] } })
      useAgentOverviewStore.getState().put(ws, [{ actor: { id: actorId, name: 'Agent', automaticName: true }, status: 'idle' } as AgentOverview])
    })
    expect(useAppStore.getState().workspaces[0].panels[second].title).toBe('Agent 2')
    await act(async () => useAgentOverviewStore.getState().put(ws, [{ actor: { id: actorId, name: 'Selected name' }, status: 'idle' } as AgentOverview]))
    expect(useAppStore.getState().workspaces[0].panels[second]).toMatchObject({ title: 'Selected name', titleIsDefault: false })
  } finally {
    act(() => root.unmount())
    useAppStore.setState(previous, true)
  }
})

test('T-U-058 projects the canonical overview into the panel sidebar status', async () => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: {} } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'chat', title: 'Chat', hostPanelId: 'panel', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCodingStore.setState({ panels: {} })
  const setAgentState = vi.spyOn(useStatusStore.getState(), 'setAgentState')
  const host = document.createElement('div'); const root = createRoot(host)
  await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
  for (const [state, expected] of [['idle', 'notRunning'], ['working', 'running'], ['needs-input', 'waitingForInput'], ['waiting-on-sub-agents', 'waitingOnSubAgents'], ['closed', 'notRunning'], ['failed', 'failed']]) {
    setAgentState.mockClear()
    act(() => useAgentOverviewStore.getState().put('ws', [{ actor: { id: 'cate-agent:ws:cate-direct:chat', panelId: 'panel', name: 'Agent 1' }, status: state } as AgentOverview]))
    // Idle can equal the initial value; all other transitions must call the real store setter.
    if (state !== 'idle') expect(setAgentState).toHaveBeenCalledWith('ws', 'panel', expected, 'Agent')
    else expect(useStatusStore.getState().workspaces.ws?.terminals.panel?.agentState).toBe(expected)
  }
  act(() => root.unmount()); setAgentState.mockRestore()
})

test.each(['needsReauth', 'noProvider', 'error'])('shows the chat whatever the provider sign-in state (%s)', async state => {
  gate.value = state
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: {} } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'chat', title: 'Chat', hostPanelId: 'panel', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: {} })
  useCodingStore.setState({ panels: {} })
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(host.querySelector('[data-chat-id]')?.getAttribute('data-chat-id')).toBe('chat')
    expect(host.textContent).not.toContain('Connect a provider')
  } finally { act(() => root.unmount()); gate.value = 'ok' }
})

test('T-I-034 AUX-4.1.46 each agent tab renders its own chat with no inner tab strip', async () => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: {}, next: {} } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [
    { id: 'chat-a', title: 'A', hostPanelId: 'panel', createdAt: 1, updatedAt: 1 },
    { id: 'chat-b', title: 'B', hostPanelId: 'next', createdAt: 2, updatedAt: 2 },
  ] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: {} })
  useCodingStore.setState({ panels: {} })
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
  expect(host.querySelector('[data-chat-id]')?.getAttribute('data-chat-id')).toBe('chat-a')
  expect(host.querySelector('[role="tablist"]')).toBeNull()

  await act(async () => root.render(<CateAgentPanel panelId="next" workspaceId="ws" />))

  expect(host.querySelector('[data-chat-id]')?.getAttribute('data-chat-id')).toBe('chat-b')
  act(() => root.unmount())
})

test('T-I-036 dropping on the transcript moves the chat to a sibling tab', async () => {
  const path = '/repo'
  const source = { id: 'panel', type: 'cateAgent', title: 'First', isDirty: false, owner: null, creatorActorId: 'human:test' } as const
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Work', color: '', rootPath: path, panels: { panel: source } }] })
  useChatsStore.setState({ chatsByRoot: { [path]: [
    { id: 'hosted', title: 'Hosted', hostPanelId: source.id, createdAt: 1, updatedAt: 1 },
    { id: 'dragged', title: 'Dragged', createdAt: 2, updatedAt: 2 },
  ] }, loadedRoots: { [path]: true } })
  Object.assign(window.electronAPI, { projectChatsSave: vi.fn(async () => {}) })
  const move = vi.spyOn(useChatsStore.getState(), 'moveChat')
  const dock = createDockStore()
  dock.getState().dockPanel(source.id, 'center')
  const stack = dock.getState().zones.center.layout!
  if (stack.type !== 'tabs') throw new Error('Expected a tab stack')
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DockStoreProvider store={dock}>
      <DockTabStack stack={stack} zone="center" workspaceId="ws" getPanel={() => source} getPanelTitle={() => source.title}
        renderPanel={id => <CateAgentPanel panelId={id} workspaceId="ws" />} />
    </DockStoreProvider>))
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: {
      getData: (type: string) => type === CHAT_DRAG_MIME ? JSON.stringify({ chatId: 'dragged', rootPath: path }) : '',
      types: [CHAT_DRAG_MIME],
    } })
    await act(async () => { host.querySelector('[data-chat-id="hosted"]')!.dispatchEvent(event) })
    const opened = useChatsStore.getState().getChat(path, 'dragged')?.hostPanelId
    expect(opened).toBeTruthy()
    expect(opened).not.toBe(source.id)
    expect(move).toHaveBeenCalledExactlyOnceWith(path, 'dragged', opened)
    expect(dock.getState().zones.center.layout).toMatchObject({ panelIds: [source.id, opened], activeIndex: 1 })
    expect(useChatsStore.getState().getChat(path, 'hosted')?.hostPanelId).toBe(source.id)
  } finally {
    act(() => root.unmount())
    move.mockRestore()
  }
})

test.each([true, false])('recovers legacy worker identity when available and keeps completed name input hidden (actor=%s)', async available => {
  const save = vi.fn(async () => {})
  Object.assign(window.electronAPI, { projectChatsSave: save, workerPanelRestore: vi.fn(async () => ({ ok: true })) })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { title: 'Agent' } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'legacy', title: 'Requested name', hostPanelId: 'panel', workerManaged: true, createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: {} })
  useCodingStore.setState({ panels: {} })
  useTeamStore.setState({ workspaces: { ws: { roots: available ? [{ actor: {
    id: 'cate-agent:ws:cate-direct:legacy', displayName: 'Agent 2', parentActorId: 'lead',
    kind: 'agent', color: 'blue', createdAt: 'now', endedAt: 'later',
  }, children: [] }] : [] } } })
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(host.querySelector('input[aria-label="Chat name"]')).toBeNull()
    const chat = useChatsStore.getState().getChat('/repo', 'legacy')!
    if (available) {
      expect(chat.workerIdentity).toStrictEqual({ actorId: 'cate-agent:ws:cate-direct:legacy', displayName: 'Agent 2', parentActorId: 'lead' })
      expect(chat.title).toBe('Agent 2')
      expect(save).toHaveBeenCalled()
    } else expect(chat.workerIdentity).toBeUndefined()
    expect(useAppStore.getState().workspaces[0].panels.panel.title).toBe(available ? 'Agent 2' : 'Requested name')
  } finally { act(() => root.unmount()) }
})

test('restores a reopened worker after its physical panel is reported to main', async () => {
  const restore = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true })
  let report: ((panels: import('../../shared/types').WindowPanelInfo[]) => void) | undefined
  const unsubscribe = vi.fn()
  Object.assign(window.electronAPI, {
    workerPanelRestore: restore,
    onWindowPanelsChanged: vi.fn(callback => { report = callback; return unsubscribe }),
  })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { title: 'Worker' } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'reopened', title: 'Worker', hostPanelId: 'panel', workerManaged: true,
    workerIdentity: { actorId: 'worker', displayName: 'Worker', parentActorId: 'parent' }, createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: {} })
  useTeamStore.setState({ workspaces: {} })
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(restore).toHaveBeenCalledTimes(1)
    await act(async () => report?.([{ workspaceId: 'other', panelId: 'panel' } as any]))
    expect(restore).toHaveBeenCalledTimes(1)
    await act(async () => report?.([{ workspaceId: 'ws', panelId: 'panel' } as any]))
    expect(restore).toHaveBeenCalledTimes(2)
    expect(restore).toHaveBeenLastCalledWith({ workspaceId: 'ws', panelId: 'panel', parentActorId: 'parent' })
    // Later reports must not reassert a claim after success (or explicit release).
    await act(async () => report?.([{ workspaceId: 'ws', panelId: 'panel' } as any]))
    expect(restore).toHaveBeenCalledTimes(2)
  } finally { act(() => root.unmount()) }
  expect(unsubscribe).toHaveBeenCalled()
})

test('T-I-061 a started chat keeps its transcript through session readiness refresh', async () => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: {} } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'stable', title: 'Stable', hostPanelId: 'panel', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCodingStore.setState({ panels: {} })
  useAgentOverviewStore.getState().put('ws', [{ actor: { id: 'cate-agent:ws:cate-direct:stable', panelId: 'panel', name: 'Agent 1' }, status: 'idle' } as AgentOverview])
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(host.querySelector('[aria-label="Chat name"]')).toBeNull()
    expect(host.querySelector('[data-cate-agent-host="panel"]')).not.toBeNull()
  } finally { act(() => root.unmount()) }
})


test('T-E-007 restoring a culled worker never mounts an autofocus new-chat name field', async () => {
  Object.assign(window.electronAPI, { workerPanelRestore: vi.fn(async () => ({ ok: true })) })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { title: 'Worker' } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'culled-worker', title: 'Worker', hostPanelId: 'panel', workerManaged: true, createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: {} })
  useCodingStore.setState({ panels: {} })
  useTeamStore.setState({ workspaces: {} })
  useAgentOverviewStore.getState().put('ws', [])
  const composer = document.createElement('textarea')
  const host = document.createElement('div')
  document.body.append(composer, host)
  composer.focus()
  const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(host.querySelector('[data-chat-id]')?.getAttribute('data-chat-id')).toBe('culled-worker')
    expect(document.activeElement).toBe(composer)
  } finally { act(() => root.unmount()); host.remove(); composer.remove() }
})


test('reading a reopened worker transcript leaves ownership and read-only state intact', async () => {
  const takeOver = vi.fn(async () => ({ ok: true }))
  Object.assign(window.electronAPI, { panelTakeOver: takeOver, workerPanelRestore: vi.fn(async () => ({ ok: true })) })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { title: 'Worker', owner: 'agent:lead', reopenedReadOnly: true } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'read', title: 'Worker', hostPanelId: 'panel', workerManaged: true, createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ byWs: {}, activeChatByPanel: {} })
  useTeamStore.setState({ workspaces: {} })
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    const transcript = host.querySelector('[data-chat-id]')!
    await act(async () => {
      transcript.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      transcript.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }))
      transcript.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(takeOver).not.toHaveBeenCalled()
    expect(useAppStore.getState().workspaces[0].panels.panel.reopenedReadOnly).toBe(true)
  } finally { act(() => root.unmount()) }
})

test('projects canonical actor names on window tab changes and registry updates without copying conversation titles', async () => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { type: 'cateAgent', title: 'Stale' }, second: { type: 'cateAgent', title: 'Second' } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [
    { id: 'one', title: 'Discuss architecture', hostPanelId: 'panel', createdAt: 1, updatedAt: 1 },
    { id: 'two', title: 'Debug tests', hostPanelId: 'second', createdAt: 2, updatedAt: 2 },
  ] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ activeChatByPanel: { panel: 'one' } })
  useTeamStore.setState({ workspaces: {} })
  useAgentOverviewStore.getState().put('ws', ['one', 'two'].map((id, i) => ({ actor: { id: `cate-agent:ws:cate-direct:${id}`, name: ['Investigation', 'Testing'][i] }, status: 'idle' } as AgentOverview)))
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(useAppStore.getState().workspaces[0].panels.panel.title).toBe('Investigation')
    await act(async () => root.render(<CateAgentPanel panelId="second" workspaceId="ws" />))
    expect(useAppStore.getState().workspaces[0].panels.second.title).toBe('Testing')
    act(() => useAgentOverviewStore.getState().put('ws', [{ actor: { id: 'cate-agent:ws:cate-direct:two', name: 'External rename' }, status: 'idle' } as AgentOverview]))
    expect(useAppStore.getState().workspaces[0].panels.second.title).toBe('External rename')
    expect(useChatsStore.getState().getChat('/repo', 'two')?.title).toBe('Debug tests')
  } finally { act(() => root.unmount()) }
})

test.each(['requestedActorName', 'titleUserOverridden'] as const)('T-U-019 adopts the saved %s name once and then follows canonical renames', async legacyField => {
  const rename = vi.fn(async () => {})
  Object.assign(window.electronAPI, { actorRename: rename, actorList: vi.fn(async () => [{ id: 'cate-agent:ws:cate-direct:legacy-name', displayName: 'Agent 1' }]), projectChatsSave: vi.fn(async () => {}) })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { type: 'cateAgent', title: 'Cate Investigation', ...(legacyField === 'requestedActorName' ? { requestedActorName: 'Cate Investigation' } : { titleUserOverridden: true }) } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'legacy-name', title: 'Conversation', hostPanelId: 'panel', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ activeChatByPanel: { panel: 'legacy-name' } })
  useTeamStore.setState({ workspaces: {} })
  useAgentOverviewStore.getState().put('ws', [{ actor: { id: 'cate-agent:ws:cate-direct:legacy-name', name: 'Agent 1' }, status: 'idle' } as AgentOverview])
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(rename).toHaveBeenCalledTimes(1)
    expect(rename).toHaveBeenCalledWith('cate-agent:ws:cate-direct:legacy-name', 'Cate Investigation')
    const adopted = useAppStore.getState().workspaces[0].panels.panel
    expect(adopted.titleUserOverridden).toBe(false)
    expect(adopted.requestedActorName).toBeUndefined()
    act(() => useAgentOverviewStore.getState().put('ws', [{ actor: { id: 'cate-agent:ws:cate-direct:legacy-name', name: 'Other window' }, status: 'idle' } as AgentOverview]))
    expect(useAppStore.getState().workspaces[0].panels.panel.title).toBe('Other window')
    expect(rename).toHaveBeenCalledTimes(1)
  } finally { act(() => root.unmount()) }
})

test('leaves a legacy name with a mismatched seed unapplied', async () => {
  const rename = vi.fn(async () => {})
  Object.assign(window.electronAPI, { actorRename: rename })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { type: 'cateAgent', initialChatId: 'old-chat', title: 'Legacy name', titleUserOverridden: true } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': ['b'].map(id => ({ id, title: id, hostPanelId: 'panel', createdAt: 1, updatedAt: 1 })) }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ activeChatByPanel: { panel: 'b' } })
  useAgentOverviewStore.getState().put('ws', [])
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('ambiguous')
    expect(rename).not.toHaveBeenCalled()
  } finally { act(() => root.unmount()) }
})

test('keeps a conflicting explicit legacy title recoverable and reports the conflict inline', async () => {
  const rename = vi.fn(async () => { throw new Error('name-taken: Cate Investigation') })
  Object.assign(window.electronAPI, { actorRename: rename, actorList: vi.fn(async () => [{ id: 'cate-agent:ws:cate-direct:conflict', displayName: 'Agent 1' }]) })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { type: 'cateAgent', title: 'Cate Investigation', titleUserOverridden: true } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'conflict', title: 'Conversation', hostPanelId: 'panel', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ activeChatByPanel: { panel: 'conflict' } })
  useTeamStore.setState({ workspaces: {} })
  useAgentOverviewStore.getState().put('ws', [])
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('name-taken')
    expect(useAppStore.getState().workspaces[0].panels.panel.title).toBe('Cate Investigation')
    expect(useAppStore.getState().workspaces[0].panels.panel.titleUserOverridden).toBe(true)
    act(() => useAgentOverviewStore.getState().put('ws', [{ actor: { id: 'cate-agent:ws:cate-direct:conflict', name: 'Agent 1' }, status: 'idle' } as AgentOverview]))
    expect(rename).toHaveBeenCalledTimes(1)
  } finally { act(() => root.unmount()) }
})

test('a moved chat retains its stable actor and projects its canonical name in the destination panel', async () => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { destination: { type: 'cateAgent', title: 'Destination' } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'moved', title: 'Conversation', hostPanelId: 'destination', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ activeChatByPanel: {} })
  useTeamStore.setState({ workspaces: {} })
  useAgentOverviewStore.getState().put('ws', [{ actor: { id: 'cate-agent:ws:cate-direct:moved', panelId: 'old-host', name: 'Investigation' }, status: 'idle' } as AgentOverview])
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<CateAgentPanel panelId="destination" workspaceId="ws" />))
    expect(useAppStore.getState().workspaces[0].panels.destination.title).toBe('Investigation')
  } finally { act(() => root.unmount()) }
})

test('consumes successful legacy adoption even when its window tab unmounts during the rename', async () => {
  let finish!: () => void
  const rename = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  Object.assign(window.electronAPI, { actorRename: rename, actorList: vi.fn(async () => [{ id: 'cate-agent:ws:cate-direct:original', displayName: 'Default' }]), projectChatsSave: vi.fn(async () => {}) })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { panel: { id: 'panel', type: 'cateAgent', initialChatId: 'original', title: 'Legacy name', titleUserOverridden: true }, second: { type: 'cateAgent', title: 'Second' } } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/repo': ['original', 'other'].map(id => ({ id, title: id, hostPanelId: id === 'original' ? 'panel' : 'second', createdAt: 1, updatedAt: 1 })) }, loadedRoots: { '/repo': true } })
  useCateAgentStore.setState({ activeChatByPanel: { panel: 'original' } })
  useTeamStore.setState({ workspaces: {} })
  useAgentOverviewStore.getState().put('ws', [{ actor: { id: 'cate-agent:ws:cate-direct:other', name: 'Other actor' }, status: 'idle' } as AgentOverview])
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentPanel panelId="panel" workspaceId="ws" />))
    expect(rename).toHaveBeenCalledTimes(1)
    await act(async () => root.render(<CateAgentPanel panelId="second" workspaceId="ws" />))
    await act(async () => finish())
    expect(useAppStore.getState().workspaces[0].panels.panel.titleUserOverridden).toBe(false)
    expect(useAppStore.getState().workspaces[0].panels.second.title).toBe('Other actor')
    expect(host.querySelector('[role="alert"]')).toBeNull()
  } finally { act(() => root.unmount()) }
})
