// @vitest-environment jsdom
// REQ-001 (Remote Connection, phase 23): the chat list loads when a workspace's
// runtime reaches connected, and a failed load is retried. T-U-23.1.02.
// Test Plan: remote-connection §4.1.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import type { Chat, WorkspaceState } from '../../shared/types'
import { useChatsStore } from '../stores/chatsStore'
import { CHATS_RETRY_MS, useChatsLoad } from './useChatsLoad'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = 'cooperate-runtime://srv_a/home/dev/p'
const load = vi.fn(async () => [] as Chat[])
const remote = (phase: string) => ({
  connection: { kind: 'ssh', runtimeId: 'srv_a' },
  runtime: { phase },
}) as unknown as WorkspaceState

let root: Root
function Probe({ rootPath, ws }: { rootPath: string; ws: WorkspaceState | undefined }) {
  useChatsLoad(rootPath, ws)
  return null
}
const show = async (rootPath: string, ws: WorkspaceState | undefined) => act(async () => { root.render(<Probe rootPath={rootPath} ws={ws} />) })

beforeEach(() => {
  vi.useFakeTimers()
  load.mockReset()
  load.mockImplementation(async () => [] as Chat[])
  Object.assign(window, { electronAPI: { projectChatsLoad: load, projectChatsSave: vi.fn() } })
  useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {}, loadFailures: {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  root = createRoot(document.createElement('div'))
})
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks() })

describe('REQ-001 useChatsLoad', () => {
  it('T-U-23.1.02 a failed root loads again when its runtime reaches connected, and after a later reconnect', async () => {
    load.mockRejectedValueOnce(new Error('runtimeNotRegistered'))
    await show(ROOT, remote('connecting'))
    expect(load).not.toHaveBeenCalled() // not asked before connected

    await show(ROOT, remote('connected'))
    expect(load).toHaveBeenCalledTimes(1)
    expect(useChatsStore.getState().loadedRoots[ROOT]).toBeUndefined()

    // The retry asks again without a click, and now it works.
    load.mockResolvedValueOnce([{ id: 'a', title: 'a', createdAt: 1, updatedAt: 1 }])
    await act(async () => { await vi.advanceTimersByTimeAsync(CHATS_RETRY_MS) })
    expect(load).toHaveBeenCalledTimes(2)
    expect(useChatsStore.getState().loadedRoots[ROOT]).toBe(true)

    // A failure while the server is away waits for the next connected.
    useChatsStore.setState({ loadedRoots: {}, loadFailures: { [ROOT]: 1 } })
    await show(ROOT, remote('disconnected'))
    await act(async () => { await vi.advanceTimersByTimeAsync(CHATS_RETRY_MS * 3) })
    expect(load).toHaveBeenCalledTimes(2)
    await show(ROOT, remote('connected'))
    expect(load).toHaveBeenCalledTimes(3)
    expect(useChatsStore.getState().loadedRoots[ROOT]).toBe(true)
  })

  it('T-U-23.1.02 a list already loaded is read again when the runtime reconnects after a drop, so chats added elsewhere show', async () => {
    load.mockResolvedValueOnce([{ id: 'a', title: 'a', createdAt: 1, updatedAt: 1 }])
    await show(ROOT, remote('connected'))
    expect(useChatsStore.getState().getChats(ROOT).map(c => c.id)).toStrictEqual(['a'])
    // A re-render while still connected does not read again.
    await show(ROOT, remote('connected'))
    expect(load).toHaveBeenCalledTimes(1)

    await show(ROOT, remote('reconnecting'))
    load.mockResolvedValueOnce([{ id: 'a', title: 'a', createdAt: 1, updatedAt: 1 }, { id: 'b', title: 'from another computer', createdAt: 2, updatedAt: 2 }])
    await show(ROOT, remote('connected'))
    expect(load).toHaveBeenCalledTimes(2)
    expect(useChatsStore.getState().getChats(ROOT).map(c => c.id)).toStrictEqual(['a', 'b'])
  })

  it('loads a local workspace at once', async () => {
    await show('/repo', undefined)
    expect(load).toHaveBeenCalledWith('/repo')
  })
})
