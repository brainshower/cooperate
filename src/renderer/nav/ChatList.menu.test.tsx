// @vitest-environment jsdom
// Chat row menus — worker deletion and keyboard access
// NO-TRACE: Additional coverage of worker-only actions under REQ-017.
// The "needs you" ×
// shows on keyboard focus too; chat menu failures (Spawn workers, worker
// Pause) leave the list as it was; deleting a worker removes only that worker.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ openChat: vi.fn(async () => 'p'), dispose: vi.fn() }))
vi.mock('../lib/agent/openChat', () => ({ openChat: mocks.openChat }))
vi.mock('../lib/workspace/canvasAccess', () => ({ getPreferredWorkspaceCanvasPanelId: () => 'canvas-1' }))
vi.mock('../../agent/renderer/directChatSession', () => ({ disposeDirectChatSession: mocks.dispose }))

import type { Chat } from '../../shared/types'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { useChatsStore } from '../stores/chatsStore'
import { usePauseStore } from '../stores/pauseStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import { ChatList } from './ChatList'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const ROOT = '/repo'
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...patch })
const worker = (id: string, parent: string, patch: Partial<Chat> = {}): Chat => chat(id, { workerIdentity: { actorId: `${id}-actor`, parentActorId: `cate-agent:ws:cate-direct:${parent}` } as Chat['workerIdentity'], ...patch })
const status = (id: string, value: string) => ({ actor: { id, name: id, host: 'pi', workspaceId: 'ws', panelId: '' }, status: value, subAgents: [] }) as never
const showContextMenu = vi.fn<(items: NativeContextMenuItem[]) => Promise<string | null>>()
const pauseSet = vi.fn()
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const row = (id: string) => host.querySelector<HTMLElement>(`[data-chat-row="${id}"]`)!
const rowIds = () => [...host.querySelectorAll<HTMLElement>('[data-chat-row]')].map(r => r.dataset.chatRow)
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const rightClick = async (el: Element) => { act(() => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) }); await flush() }
const chatIds = () => (useChatsStore.getState().chatsByRoot[ROOT] ?? []).map(c => c.id)

function seed(chats: Chat[]) {
  useChatsStore.setState({ chatsByRoot: { [ROOT]: chats }, loadedRoots: { [ROOT]: true } })
  act(() => root.render(<ChatList workspaceId="ws" rootPath={ROOT} query="" />))
}
const expand = (id: string) => act(() => { row(id).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })

beforeEach(() => {
  vi.clearAllMocks()
  showContextMenu.mockResolvedValue(null)
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    showContextMenu, projectChatsSave: vi.fn(), pauseSet, agentDeleteSession: vi.fn(async () => undefined),
  }
  usePauseStore.setState({ workspaces: { ws: { workspace: false, teams: [], actors: [] } } })
  useAgentOverviewStore.setState({ workspaces: {} })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  usePauseStore.setState({ workspaces: {} })
  useAgentOverviewStore.setState({ workspaces: {} })
})

describe('hover-only row actions also show on keyboard focus', () => {
  it('the "needs you" × is hidden until the row is hovered or has focus within', () => {
    useAgentOverviewStore.setState({ workspaces: { ws: [status('cate-agent:ws:cate-direct:a', 'needs-input')] } })
    seed([chat('a')])
    expect(row('a').className).toContain('group/chat')
    const dismiss = row('a').querySelector<HTMLButtonElement>('[data-needs-you-dismiss]')!
    expect(dismiss.className.split(' ')).toStrictEqual(expect.arrayContaining(['hidden', 'group-hover/chat:grid', 'group-focus-within/chat:grid']))
    // A visible focus ring when it has focus itself.
    expect(dismiss.className).toContain('focus-visible:ring-1')
    // The chip makes room for it the same way.
    const chip = row('a').querySelector<HTMLElement>('[data-needs-you]')!
    expect(chip.className.split(' ')).toStrictEqual(expect.arrayContaining(['group-hover/chat:pr-[3px]', 'group-focus-within/chat:pr-[3px]']))
  })

  it('the hover time also shows when the row has keyboard focus', () => {
    seed([chat('a')])
    const time = row('a').querySelector<HTMLElement>('[data-chat-time]')!
    expect(time.className.split(' ')).toStrictEqual(expect.arrayContaining(['hidden', 'group-hover/chat:inline', 'group-focus-visible/chat:inline']))
    expect(row('a').getAttribute('role')).toBe('button')
  })
})

describe('chat menu failures', () => {
  it('a worker Pause that fails over IPC does not crash and leaves the row and pause state unchanged', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    pauseSet.mockRejectedValueOnce(new Error('ipc down'))
    seed([chat('a'), worker('w', 'a')])
    expand('a')
    const before = usePauseStore.getState().workspaces.ws
    showContextMenu.mockResolvedValueOnce('pause-worker')
    await rightClick(row('w'))
    expect(pauseSet).toHaveBeenCalledWith({ workspaceId: 'ws', scope: { actor: 'w-actor' }, paused: true })
    expect(consoleError).toHaveBeenCalled()
    expect(usePauseStore.getState().workspaces.ws).toBe(before)
    expect(rowIds()).toStrictEqual(['a', 'w'])
    expect(row('w').querySelector('[data-chat-paused]')).toBeNull()
    // The list still works afterwards.
    showContextMenu.mockResolvedValueOnce(null)
    await rightClick(row('w'))
    expect(showContextMenu).toHaveBeenCalledTimes(2)
    consoleError.mockRestore()
  })

  it('Spawn workers whose options fail to load shows the error in the dialog, and the rows stay', async () => {
    Object.assign(window.electronAPI, {
      teamSpawnOptions: vi.fn(async () => { throw new Error('options unavailable') }),
      boardState: vi.fn(async () => ({ boards: [] })),
      teamSpawn: vi.fn(),
    })
    seed([chat('a'), chat('b')])
    showContextMenu.mockResolvedValueOnce('spawn')
    await rightClick(row('a'))
    await flush()
    expect($('[role="alert"]')?.textContent).toContain('options unavailable')
    expect(rowIds()).toStrictEqual(['a', 'b'])
    expect(chatIds()).toStrictEqual(['a', 'b'])
  })

  it('Spawn workers whose spawn call fails over IPC keeps the dialog open with the error, and adds no rows', async () => {
    const teamSpawn = vi.fn(async () => { throw new Error('spawn ipc failed') })
    Object.assign(window.electronAPI, {
      teamSpawnOptions: vi.fn(async () => ({ roles: [{ name: 'researcher', description: 'R', model: 'faux/faux-1' }], models: [{ provider: 'faux', id: 'faux-1', name: 'Faux' }] })),
      boardState: vi.fn(async () => ({ boards: [] })),
      teamSpawn,
    })
    seed([chat('a')])
    showContextMenu.mockResolvedValueOnce('spawn')
    await rightClick(row('a'))
    await flush()
    const setValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const role = $<HTMLSelectElement>('select[aria-label="Role"]')!
    await act(async () => { role.value = 'researcher'; role.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { setValue($<HTMLInputElement>('input[aria-label="Goal"]')!, 'Find evidence') })
    await act(async () => { setValue($<HTMLTextAreaElement>('textarea[aria-label="Task"]')!, 'Read the sources') })
    await act(async () => { $('form[aria-label="Spawn workers"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await flush()
    expect(teamSpawn).toHaveBeenCalledTimes(1)
    expect($('[role="alert"]')?.textContent).toContain('spawn ipc failed')
    expect($('form[aria-label="Spawn workers"]')).not.toBeNull()
    expect(rowIds()).toStrictEqual(['a'])
    expect(chatIds()).toStrictEqual(['a'])
  })
})

// Requirement: REQ-017: The dialog shall remove only the selected worker, and only after confirmation.
describe('deleting a worker', () => {
  it('removes only that worker; its parent and siblings stay', async () => {
    const user = userEvent.setup()
    seed([chat('a', { sessionFile: '/s/a.jsonl' }), worker('w1', 'a', { sessionFile: '/s/w1.jsonl' }), worker('w2', 'a', { sessionFile: '/s/w2.jsonl' }), chat('b')])
    expand('a')
    expect(rowIds()).toStrictEqual(['a', 'w1', 'w2', 'b'])
    showContextMenu.mockResolvedValueOnce('delete')
    await rightClick(row('w1'))
    // A worker has no workers of its own, so the plain message is asked.
    expect(screen.getByTestId('confirm-body')).toHaveTextContent('Chat w1')
    expect(screen.getByTestId('confirm-body')).not.toHaveTextContent(/worker/)
    await user.click(screen.getByTestId('confirm-action'))
    expect(chatIds()).toStrictEqual(['a', 'w2', 'b'])
    expect(rowIds()).toStrictEqual(['a', 'w2', 'b'])
    expect(host.querySelector('[data-chat-workers]')!.textContent).toBe('1')
    expect(window.electronAPI.agentDeleteSession).toHaveBeenCalledTimes(1)
    expect(window.electronAPI.agentDeleteSession).toHaveBeenCalledWith('/s/w1.jsonl', 'ws')
    expect(mocks.dispose).toHaveBeenCalledWith('w1', 'ws')
  })

  it('cancelling a worker delete keeps every row', async () => {
    const user = userEvent.setup()
    seed([chat('a'), worker('w1', 'a'), worker('w2', 'a')])
    expand('a')
    showContextMenu.mockResolvedValueOnce('delete')
    await rightClick(row('w1'))
    await user.click(screen.getByTestId('confirm-cancel'))
    expect(chatIds()).toStrictEqual(['a', 'w1', 'w2'])
    expect(mocks.dispose).not.toHaveBeenCalled()
  })

  it('deleting the last worker removes the worker count from the parent', async () => {
    const user = userEvent.setup()
    seed([chat('a'), worker('w1', 'a')])
    expand('a')
    showContextMenu.mockResolvedValueOnce('delete')
    await rightClick(row('w1'))
    await user.click(screen.getByTestId('confirm-action'))
    expect(rowIds()).toStrictEqual(['a'])
    expect(host.querySelector('[data-chat-workers]')).toBeNull()
  })
})
