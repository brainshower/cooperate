// @vitest-environment jsdom
// Navigation Consolidation, "Workers and sub-agents": opening a worker gives a
// clear way back to its parent. In the sidebar that is the parent's row with
// the worker listed beneath it (the parent's group expanded).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'

const mocks = vi.hoisted(() => ({ openChat: vi.fn(async () => 'p'), canvas: vi.fn<() => string | null>(() => 'canvas-1') }))
vi.mock('../lib/agent/openChat', () => ({ openChat: mocks.openChat }))
vi.mock('../lib/workspace/canvasAccess', () => ({ getPreferredWorkspaceCanvasPanelId: mocks.canvas }))
vi.mock('../dialogs/SpawnWorkersDialog', () => ({ SpawnWorkersDialog: () => null }))

import type { Chat } from '../../shared/types'
import { useChatsStore } from '../stores/chatsStore'
import { ChatList } from './ChatList'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const ROOT = '/repo'
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...patch })
const worker = (id: string, parent: string, patch: Partial<Chat> = {}): Chat => chat(id, {
  workerManaged: true, workerIdentity: { actorId: `${id}-actor`, displayName: id, parentActorId: `cate-agent:ws:cate-direct:${parent}` }, ...patch,
})
const row = (id: string) => host.querySelector<HTMLElement>(`[data-chat-row="${id}"]`)
const rowIds = () => [...host.querySelectorAll<HTMLElement>('[data-chat-row]')].map(el => el.dataset.chatRow)

function seed(chats: Chat[]) {
  useChatsStore.setState({ chatsByRoot: { [ROOT]: chats }, loadedRoots: { [ROOT]: true } })
  act(() => root.render(<ChatList workspaceId="ws" rootPath={ROOT} query="" />))
}
/** What opening a chat's window does to the record: it is now shown in that window. */
const openWindow = (id: string, panelId: string) => act(() => { useChatsStore.getState().moveChat(ROOT, id, panelId) })

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    showContextMenu: vi.fn(async () => null), projectChatsSave: vi.fn(), pauseSet: vi.fn(async () => ({ workspace: false, teams: [], actors: [] })),
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

test('opening a worker’s window shows its parent row with the worker listed beneath it', () => {
  seed([chat('lead', { lastMessageAt: 2 }), worker('w1', 'lead'), chat('other', { lastMessageAt: 1 })])
  expect(row('w1')).toBeNull()
  openWindow('w1', 'pi-worker')
  expect(row('lead')?.getAttribute('aria-expanded')).toBe('true')
  expect(rowIds()).toStrictEqual(['lead', 'w1', 'other'])
})

test('a worker whose window is already open shows beneath its expanded parent', () => {
  seed([chat('lead'), worker('w1', 'lead', { hostPanelId: 'pi-worker' }), worker('w2', 'lead')])
  expect(row('lead')?.getAttribute('aria-expanded')).toBe('true')
  expect(row('w1')).toBeTruthy()
})

test('opening a nested worker’s window shows it beneath the top chat', () => {
  seed([chat('lead'), worker('w1', 'lead'), chat('w2', { workerManaged: true, workerIdentity: { actorId: 'w2-actor', displayName: 'w2', parentActorId: 'w1-actor' } })])
  openWindow('w2', 'pi-w2')
  expect(row('lead')?.getAttribute('aria-expanded')).toBe('true')
  expect(row('w2')).toBeTruthy()
})

test('the worker row sits beneath its parent, collapsing the group by hand keeps it collapsed, and the parent row opens the parent', () => {
  seed([chat('lead', { lastMessageAt: 2 }), worker('w1', 'lead', { hostPanelId: 'pi-worker' }), chat('other', { lastMessageAt: 1 })])
  expect(rowIds()).toStrictEqual(['lead', 'w1', 'other'])
  expect(row('w1')?.className).toContain('pl-[30px]')
  act(() => { host.querySelector<HTMLElement>('[data-chat-row="lead"] [data-chat-workers]')!.click() })
  expect(rowIds()).toStrictEqual(['lead', 'other'])
  openWindow('w1', 'pi-worker-2')
  expect(rowIds()).toStrictEqual(['lead', 'other'])
  act(() => { row('lead')!.click() })
  expect(mocks.openChat).toHaveBeenCalledWith('ws', ROOT, 'lead', { asTab: false })
})

test('opening a chat that has no parent expands no worker group', () => {
  seed([chat('lead', { lastMessageAt: 2 }), worker('w1', 'lead'), chat('other', { lastMessageAt: 1 })])
  openWindow('other', 'pi-other')
  expect(row('lead')?.getAttribute('aria-expanded')).toBe('false')
  expect(row('w1')).toBeNull()
})

test('a worker whose parent was deleted is listed on its own, so opening it still shows a row', () => {
  seed([worker('w1', 'gone-lead', { hostPanelId: 'pi-worker' }), chat('other')])
  expect(row('w1')).toBeTruthy()
  expect(row('w1')?.className).not.toContain('pl-[30px]')
})
