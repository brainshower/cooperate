// @vitest-environment jsdom
import { afterEach, expect, it, test } from 'vitest'
import { selectAgentChat } from './selectAgentChat'
import { useAppStore } from '../../stores/appStore'
import { useChatsStore } from '../../stores/chatsStore'
import { useAgentOverviewStore } from '../../stores/agentOverviewStore'
import { useCateAgentStore } from '../../../agent/renderer/agentChatStore'
import { overview } from '../../../agent/renderer/test-support/overviewFixtures'
const app = useAppStore.getState()
afterEach(() => { useAppStore.setState(app, true); useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} }); useAgentOverviewStore.setState({ workspaces: {} }); useCateAgentStore.setState({ activeChatByPanel: {} }) })
test('reveals a closed worker in its own tab and refuses to select it from a sibling', () => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { physical: { id: 'physical', type: 'cateAgent', title: 'Closed agent' }, sibling: { id: 'sibling', type: 'cateAgent', title: 'Live agent' } } }] } as never)
  useChatsStore.setState({ chatsByRoot: { '/repo': [
    { id: 'closed', title: 'Different title', hostPanelId: 'physical', workerManaged: true, createdAt: 1, updatedAt: 1 },
    { id: 'live', title: 'Live chat', hostPanelId: 'sibling', createdAt: 1, updatedAt: 1 },
  ] } })
  useCateAgentStore.setState({ activeChatByPanel: { sibling: 'live' } })
  useAgentOverviewStore.setState({ workspaces: { ws: [overview({ id: 'cate-agent:ws:cate-direct:closed', status: 'closed' }), overview({ id: 'cate-agent:ws:cate-direct:live', status: 'idle' })] } })
  expect(selectAgentChat('ws', 'physical', 'closed')).toBe(true)
  expect(useCateAgentStore.getState().activeChatByPanel.physical).toBe('closed')
  expect(useAppStore.getState().workspaces[0].panels.physical).toMatchObject({ initialChatId: 'closed', reopenedReadOnly: true })
  expect(selectAgentChat('ws', 'physical', 'live')).toBe(false)
  expect(selectAgentChat('ws', 'sibling', 'closed')).toBe(false)
  expect(selectAgentChat('ws', 'sibling', 'live')).toBe(true)
  expect(useAppStore.getState().workspaces[0].panels.sibling.reopenedReadOnly).toBeUndefined()
  expect(useCateAgentStore.getState().activeChatByPanel).toMatchObject({ physical: 'closed', sibling: 'live' })
})
test('leaves a window that already shows your own chat ready to type, while the overview still says closed', () => {
  const closedNow = () => useAgentOverviewStore.setState({ workspaces: { ws: [overview({ id: 'cate-agent:ws:cate-direct:mine', status: 'closed' }), overview({ id: 'cate-agent:ws:cate-direct:worker', status: 'closed' })] } })
  const panel = () => useAppStore.getState().workspaces[0].panels.reopened
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { reopened: { id: 'reopened', type: 'cateAgent', title: 'Mine', initialChatId: 'mine' }, worker: { id: 'worker', type: 'cateAgent', title: 'Worker', initialChatId: 'worker' } } }] } as never)
  useChatsStore.setState({ chatsByRoot: { '/repo': [
    { id: 'mine', title: 'Mine', hostPanelId: 'reopened', createdAt: 1, updatedAt: 1 },
    { id: 'worker', title: 'Worker', hostPanelId: 'worker', workerManaged: true, createdAt: 1, updatedAt: 1 },
  ] } })
  closedNow()
  // Just reopened: the row is clicked again before the overview catches up.
  expect(selectAgentChat('ws', 'reopened', 'mine')).toBe(true)
  expect(panel().reopenedReadOnly).toBeUndefined()
  // A window reopened read-only stays read-only while its agent is closed.
  useAppStore.getState().setPanelReopenedReadOnly('ws', 'reopened', true)
  expect(selectAgentChat('ws', 'reopened', 'mine')).toBe(true)
  expect(panel().reopenedReadOnly).toBe(true)
  // A worker's lifetime is main's: a closed worker is read-only even in a window already showing it.
  expect(selectAgentChat('ws', 'worker', 'worker')).toBe(true)
  expect(useAppStore.getState().workspaces[0].panels.worker.reopenedReadOnly).toBe(true)
})

test('keeps a restored personal chat ready to type before its panel reports the active chat', () => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: { restored: { id: 'restored', type: 'cateAgent' } } }] } as never)
  useChatsStore.setState({
    chatsByRoot: { '/repo': [{ id: 'mine', title: 'Mine', hostPanelId: 'restored', createdAt: 1, updatedAt: 1 }] },
    loadedRoots: { '/repo': true },
  })
  useAgentOverviewStore.setState({ workspaces: { ws: [overview({ id: 'cate-agent:ws:cate-direct:mine', status: 'closed' })] } })

  expect(selectAgentChat('ws', 'restored', 'mine')).toBe(true)

  expect(useAppStore.getState().workspaces[0].panels.restored.reopenedReadOnly).toBeUndefined()
})
