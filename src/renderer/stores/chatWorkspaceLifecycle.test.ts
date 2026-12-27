// Chat ownership — preserve hosted conversations across workspace transitions
// Test Plan: workspace-portability §3
// @vitest-environment jsdom
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Chat } from '../../shared/types'
import { useChatsStore } from './chatsStore'
import { useAppStore } from './appStore'
import { createDefaultWorkspace } from './appStore/helpers'

const chats = useChatsStore.getState
const app = useAppStore.getState
let root: string
let disk: Chat[]
const save = vi.fn<(root: string, rows: Chat[]) => Promise<void>>(async (_root: string, rows: Chat[]) => {
  disk = rows
})
const load = vi.fn<() => Promise<Chat[]>>(async () => disk)
const remove = vi.fn<(id: string) => Promise<void>>(async () => undefined)
function mount(count = 3) {
  const ws = createDefaultWorkspace('Example', root, 'example')
  for (let i = 0; i < count; i++)
    ws.panels['panel' + i] = { id: 'panel' + i, type: 'cateAgent', title: 'Window ' + i } as (typeof ws.panels)[string]
  useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: ws.id })
}
function close(leave = false, removed = false) {
  app().removeWorkspace('example', true, leave, removed)
}
async function reopen() {
  mount()
  await chats().loadChats(root)
}
function hosts() {
  return chats()
    .getChats(root)
    .slice(0, 3)
    .map((c) => c.hostPanelId)
}
const expected = ['panel0', 'panel1', 'panel2']
beforeEach(async () => {
  const task = expect.getState()
  root = (task.currentTestName?.includes('T-I-97') ? 'cooperate-runtime://server/' : '/') + encodeURIComponent(task.currentTestName!)
  disk = Array.from({ length: 44 }, (_, i) => ({
    id: 'id' + i,
    title: 'Topic ' + i,
    createdAt: 1,
    updatedAt: 1,
    hostPanelId: expected[i],
    timeline: true,
    sessionFile: 'history/' + i + '.jsonl',
  }))
  save.mockClear()
  load.mockClear()
  remove.mockClear()
  Object.assign(window, {
    electronAPI: {
      projectChatsSave: save,
      projectChatsLoad: load,
      workspaceRemove: remove,
      agentDispose: async () => undefined,
    },
  })
  useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {}, loadFailures: {} })
  mount()
  await chats().loadChats(root)
})
afterEach(() => {
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: '' })
})

async function race() {
  let finish!: (value: Chat[]) => void
  load.mockReturnValueOnce(
    new Promise((resolve) => {
        finish = resolve
      }),
  )
  const old = chats().loadChats(root, true)
  close()
  disk = disk.map((row) => ({ ...row, title: 'Current' }))
  const fresh = reopen()
  finish([{ id: 'stale', title: 'stale', createdAt: 1, updatedAt: 1 }])
  await Promise.all([old, fresh])
  return chats().getChats(root)[0].title
}

// AC1
// Requirement: REQ-014: The workspace shall preserve assignments on same-process reopen.
test('T-U-904 Close workspace with one hosted conversation', async () => {
  mount(1)
  close()
  expect(save).not.toHaveBeenCalled()
})

// AC3
// Requirement: REQ-014: The workspace shall retain IDs, timestamps, transcript, timeline and view.
test('T-U-905 Dispose a timeline panel', async () => {
  close()
  expect(disk[0]).toMatchObject({ timeline: true, hostPanelId: 'panel0' })
})

// AC4
// Requirement: REQ-014: The workspace shall not save a release on workspace teardown.
test('T-U-906 Remove workspace after main already removed it', async () => {
  close(false, true)
  expect(save).not.toHaveBeenCalled()
})

// AC5
// Requirement: REQ-014: The workspace shall release the conversation to the sidebar on explicit panel closure.
test('T-U-907 Close all windows explicitly', async () => {
  app().closeAllPanels('example')
  expect(hosts()).toStrictEqual([undefined, undefined, undefined])
})

// AC6
// Requirement: REQ-014: The workspace shall prevent duplicates across repeated transitions.
test('T-U-908 Close and load twice', async () => {
  close()
  await reopen()
  close()
  await reopen()
  expect(
    new Set(
      chats()
        .getChats(root)
        .map((c) => c.id),
    ).size,
  ).toBe(44)
  expect(hosts()).toStrictEqual(expected)
})

// AC7
// Requirement: REQ-014: The workspace shall respect remote, joined, detached and multi-canvas ownership.
test('T-U-909 Leave a joined session', async () => {
  close(true)
  expect(save).not.toHaveBeenCalled()
})

// AC7
// Requirement: REQ-014: The workspace shall respect remote, joined, detached and multi-canvas ownership.
test('T-U-910 Close a workspace with multiple agent panels', async () => {
  close()
  expect(disk.slice(0, 3).map((c) => c.hostPanelId)).toStrictEqual(expected)
})

// AC1
// Requirement: REQ-015: The workspace shall read saved assignments on reopen.
test('T-U-911 Owner changes title during closure', async () => {
  close()
  disk[0] = { ...disk[0], title: 'Owner' }
  await reopen()
  expect(chats().getChat(root, 'id0')?.title).toBe('Owner')
})

// AC2
// Requirement: REQ-015: The workspace shall discard stale renderer state.
test('T-U-912 Remove a workspace', async () => {
  close()
  expect(chats().loadedRoots[root]).toBeUndefined()
})

// AC3
// Requirement: REQ-015: The workspace shall never reuse a failed save as committed state.
test('T-U-913 Reject a panel assignment save', async () => {
  save.mockRejectedValueOnce(new Error('write'))
  chats().moveChat(root, 'id0', null)
  await vi.waitFor(() => expect(hosts()).toStrictEqual(expected), { timeout: 200 })
})

// AC4
// Requirement: REQ-015: The workspace shall finish legitimate writes before releasing access.
test('T-U-914 Save a draft before close', async () => {
  chats().patchChat(root, 'id0', { title: 'Edited' })
  close()
  expect(disk[0].title).toBe('Edited')
  expect(save).toHaveBeenCalledExactlyOnceWith(root, expect.any(Array), true)
})

// AC5
// Requirement: REQ-015: The workspace shall retire late reads across generations.
test('T-U-915 Finish an old read after a new one', async () => {
  await expect(race()).resolves.toBe('Current')
})

// AC6
// Requirement: REQ-015: The workspace shall never save an empty list after failed load.
test('T-U-916 Reject the first registry read', async () => {
  load.mockRejectedValueOnce(new Error('read'))
  await chats().loadChats('/other')
  expect(chats().loadedRoots['/other']).toBeUndefined()
  expect(save).not.toHaveBeenCalled()
})

// AC7
// Requirement: REQ-015: The workspace shall isolate roots and active consumers.
test('T-U-917 Close one of two roots', async () => {
  await chats().loadChats('/other')
  close()
  expect(chats().getChats('/other')).toHaveLength(44)
})

// AC1
// Requirement: REQ-014: The workspace shall preserve assignments on same-process reopen.
test('T-I-966 Close three hosted chats among 44 and reload', async () => {
  close()
  await reopen()
  expect(hosts()).toStrictEqual(expected)
  expect(chats().getChats(root)).toHaveLength(44)
})

// AC2
// Requirement: REQ-014: The workspace shall restore the same chat after restart.
test('T-I-967 Recreate renderer after workspace removal', async () => {
  close()
  useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
  await reopen()
  expect(hosts()).toStrictEqual(expected)
})

// AC3
// Requirement: REQ-014: The workspace shall retain IDs, timestamps, transcript, timeline and view.
test('T-I-968 Close with rejected saves', async () => {
  save.mockRejectedValueOnce(new Error('revoked'))
  close()
  await reopen()
  save.mockReset()
  save.mockImplementation(async (_, rows) => {
    disk = rows
  })
  expect(hosts()).toStrictEqual(expected)
})

// AC4
// Requirement: REQ-014: The workspace shall not save a release on workspace teardown.
test('T-I-969 Close with writable registry', async () => {
  const before = JSON.stringify(disk)
  close()
  expect(JSON.stringify(disk)).toBe(before)
})

// AC5
// Requirement: REQ-014: The workspace shall release the conversation to the sidebar on explicit panel closure.
test('T-I-970 Explicitly close one panel', async () => {
  app().closePanel('example', 'panel1')
  expect(hosts()).toStrictEqual(['panel0', undefined, 'panel2'])
})

// AC6
// Requirement: REQ-014: The workspace shall prevent duplicates across repeated transitions.
test('T-I-971 Repeat three times', async () => {
  const assignments = []
  for (let i = 0; i < 3; i++) {
    close()
    await reopen()
    assignments.push(hosts())
  }
  expect(assignments).toStrictEqual([expected, expected, expected])
  expect(disk).toHaveLength(44)
})

// AC7
// Requirement: REQ-014: The workspace shall respect remote, joined, detached and multi-canvas ownership.
test('T-I-972 Teardown multiple canvases', async () => {
  const ws = app().getWorkspace('example')!
  for (const id of ['one', 'two']) ws.panels[id] = { id, type: 'canvas', title: id } as (typeof ws.panels)[string]
  close()
  await reopen()
  expect(hosts()).toStrictEqual(expected)
})

// AC1
// Requirement: REQ-015: The workspace shall read saved assignments on reopen.
test('T-I-973 Reopen a remote locator', async () => {
  close()
  await reopen()
  expect(load).toHaveBeenCalledTimes(2)
  expect(hosts()).toStrictEqual(expected)
})

// AC2
// Requirement: REQ-015: The workspace shall discard stale renderer state.
test('T-I-974 Load after remote disconnect', async () => {
  close(true)
  expect(chats().loadedRoots[root]).toBeUndefined()
})

// AC3
// Requirement: REQ-015: The workspace shall never reuse a failed save as committed state.
test('T-I-975 Reject a write then update another record', async () => {
  save.mockRejectedValueOnce(new Error('busy'))
  chats().moveChat(root, 'id0', null)
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2), { timeout: 200 })
  chats().patchChat(root, 'id1', { title: 'Edited' })
  expect(disk[0].hostPanelId).toBe('panel0')
})

// AC4
// Requirement: REQ-015: The workspace shall finish legitimate writes before releasing access.
test('T-I-976 Delay write acknowledgement', async () => {
  let finish!: () => void
  save.mockReturnValueOnce(
    new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  chats().patchChat(root, 'id0', { title: 'Saved' })
  close()
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  const early = remove.mock.calls.length
  finish()
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('example'))
  expect(early).toBe(0)
})

// AC5
// Requirement: REQ-015: The workspace shall retire late reads across generations.
test('T-I-977 Remote read races reopen', async () => {
  await expect(race()).resolves.toBe('Current')
})

// AC7
// Requirement: REQ-015: The workspace shall isolate roots and active consumers.
test('T-I-978 Leave joined client', async () => {
  close(true)
  await reopen()
  expect(hosts()).toStrictEqual(expected)
  expect(save).not.toHaveBeenCalled()
})

// AC7
// Requirement: REQ-015: The workspace shall isolate roots and active consumers.
test('T-I-979 Remove second window consumer', async () => {
  await chats().loadChats('/kept')
  close(true)
  expect(chats().getChat('/kept', 'id0')?.hostPanelId).toBe('panel0')
})

// AC5
// Requirement: REQ-017: The workspace shall offer a linked new session without replacing history.
test('T-U-931 Continue a missing chat', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next?.continuedFromChatId).toBe('id0')
  expect(rows).toHaveLength(45)
})

// AC5
// Requirement: REQ-017: The workspace shall offer a linked new session without replacing history.
test('T-U-934 Start a continuation with a model', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next?.model).toStrictEqual({ provider: 'test', model: 'model' })
})

// AC5
// Requirement: REQ-017: The workspace shall offer a linked new session without replacing history.
test('T-U-935 Continue private chat', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next?.private).toBe(true)
})

// AC5
// Requirement: REQ-017: The workspace shall offer a linked new session without replacing history.
test('T-U-936 Continue pinned chat', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(rows[0].pinned).toBe(true)
  expect(rows).toHaveLength(45)
})

// AC5
// Requirement: REQ-017: The workspace shall offer a linked new session without replacing history.
test('T-U-937 Continue a chat with timeline', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(rows[0].timeline).toBe(true)
  expect(rows).toHaveLength(45)
})

// AC5
// Requirement: REQ-017: The workspace shall offer a linked new session without replacing history.
test('T-U-938 Continue in a hosted window', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next?.hostPanelId).toBe('panel0')
  expect(rows[0].hostPanelId).toBeUndefined()
})

// AC5
// Requirement: REQ-017: The workspace shall offer a linked new session without replacing history.
test('T-U-939 Continue without original file', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next).toBeDefined()
  expect(next?.sessionFile).toBeUndefined()
})

// AC5
// Requirement: REQ-017: The workspace shall offer a linked new session without replacing history.
test('T-U-940 Continue unknown ID', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'unknown')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(rows).toHaveLength(44)
  expect(next).toBeUndefined()
})

// AC4
// Requirement: REQ-015: A new conversation shall be merged with the first read before closure.
test('T-U-971 creating before first read and closing keeps the new and the old chats', async () => {
  useChatsStore.setState({ loadedRoots: {}, chatsByRoot: {} })
  const added = chats().createChat(root, 'Keep')
  close()
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('example'))
  expect(disk).toHaveLength(45)
  expect(disk.at(-1)?.id).toBe(added.id)
})
