// @vitest-environment jsdom
// Chat ownership across workspace transitions
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Chat } from '../../shared/types'
import { useChatsStore } from './chatsStore'
import { useAppStore } from './appStore'
import { createDefaultWorkspace } from './appStore/helpers'

const chats = useChatsStore.getState
const app = useAppStore.getState
let root: string
let disk: Chat[]
const save = vi.fn(async (_root: string, rows: Chat[]) => {
  disk = rows
})
const load = vi.fn(async () => disk)
const remove = vi.fn(async () => undefined)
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
beforeEach(async ({ task }) => {
  root = (task.name.startsWith('T-I-97') ? 'cooperate-runtime://server/' : '/') + task.id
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
  load.mockImplementationOnce(
    () =>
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
  expect(chats().getChats(root)[0].title).toBe('Current')
}

// Requirement: REQ-014 AC1: The workspace shall meet this outcome when tested — No release save.
test('T-U-904 Close workspace with one hosted conversation', async () => {
  mount(1)
  close()
  expect(save).not.toHaveBeenCalled()
})

// Requirement: REQ-014 AC3: The workspace shall meet this outcome when tested — Timeline remains assigned on disk.
test('T-U-905 Dispose a timeline panel', async () => {
  close()
  expect(disk[0]).toMatchObject({ timeline: true, hostPanelId: 'panel0' })
})

// Requirement: REQ-014 AC4: The workspace shall meet this outcome when tested — No write after revocation.
test('T-U-906 Remove workspace after main already removed it', async () => {
  close(false, true)
  expect(save).not.toHaveBeenCalled()
})

// Requirement: REQ-014 AC5: The workspace shall meet this outcome when tested — Release hosted chats.
test('T-U-907 Close all windows explicitly', async () => {
  app().closeAllPanels('example')
  expect(hosts()).toEqual([undefined, undefined, undefined])
})

// Requirement: REQ-014 AC6: The workspace shall meet this outcome when tested — Only the original IDs return.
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
  expect(hosts()).toEqual(expected)
})

// Requirement: REQ-014 AC7: The workspace shall meet this outcome when tested — No server release write.
test('T-U-909 Leave a joined session', async () => {
  close(true)
  expect(save).not.toHaveBeenCalled()
})

// Requirement: REQ-014 AC7: The workspace shall meet this outcome when tested — Preserve each host.
test('T-U-910 Close a workspace with multiple agent panels', async () => {
  close()
  expect(disk.slice(0, 3).map((c) => c.hostPanelId)).toEqual(expected)
})

// Requirement: REQ-015 AC1: The workspace shall meet this outcome when tested — Read the new title.
test('T-U-911 Owner changes title during closure', async () => {
  close()
  disk[0] = { ...disk[0], title: 'Owner' }
  await reopen()
  expect(chats().getChat(root, 'id0')?.title).toBe('Owner')
})

// Requirement: REQ-015 AC2: The workspace shall meet this outcome when tested — Retire its loaded flag.
test('T-U-912 Remove a workspace', async () => {
  close()
  expect(chats().loadedRoots[root]).toBeFalsy()
})

// Requirement: REQ-015 AC3: The workspace shall meet this outcome when tested — Reload authoritative host.
test('T-U-913 Reject a panel assignment save', async () => {
  save.mockRejectedValueOnce(new Error('write'))
  chats().moveChat(root, 'id0', null)
  await vi.waitFor(() => expect(hosts()).toEqual(expected), { timeout: 200 })
})

// Requirement: REQ-015 AC4: The workspace shall meet this outcome when tested — Keep the legitimate save.
test('T-U-914 Save a draft before close', async () => {
  chats().patchChat(root, 'id0', { title: 'Edited' })
  close()
  expect(disk[0].title).toBe('Edited')
  expect(save).toHaveBeenCalledTimes(1)
})

// Requirement: REQ-015 AC5: The workspace shall meet this outcome when tested — New host wins.
test('T-U-915 Finish an old read after a new one', async () => {
  await race()
})

// Requirement: REQ-015 AC6: The workspace shall meet this outcome when tested — No empty write.
test('T-U-916 Reject the first registry read', async () => {
  load.mockRejectedValueOnce(new Error('read'))
  await chats().loadChats('/other')
  expect(chats().loadedRoots['/other']).toBeFalsy()
  expect(save).not.toHaveBeenCalled()
})

// Requirement: REQ-015 AC7: The workspace shall meet this outcome when tested — Second cache survives.
test('T-U-917 Close one of two roots', async () => {
  await chats().loadChats('/other')
  close()
  expect(chats().getChats('/other')).toHaveLength(44)
})

// Requirement: REQ-014 AC1: The workspace shall meet this outcome when tested — Preserve every assignment.
test('T-I-966 Close three hosted chats among 44 and reload', async () => {
  close()
  await reopen()
  expect(hosts()).toEqual(expected)
  expect(chats().getChats(root)).toHaveLength(44)
})

// Requirement: REQ-014 AC2: The workspace shall meet this outcome when tested — All saved hosts restored.
test('T-I-967 Recreate renderer after workspace removal', async () => {
  close()
  useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
  await reopen()
  expect(hosts()).toEqual(expected)
})

// Requirement: REQ-014 AC3: The workspace shall meet this outcome when tested — Registry unchanged.
test('T-I-968 Close with rejected saves', async () => {
  save.mockRejectedValueOnce(new Error('revoked'))
  close()
  await reopen()
  save.mockReset()
  save.mockImplementation(async (_, rows) => {
    disk = rows
  })
  expect(hosts()).toEqual(expected)
})

// Requirement: REQ-014 AC4: The workspace shall meet this outcome when tested — No released assignments persisted.
test('T-I-969 Close with writable registry', async () => {
  const before = JSON.stringify(disk)
  close()
  expect(JSON.stringify(disk)).toBe(before)
})

// Requirement: REQ-014 AC5: The workspace shall meet this outcome when tested — Only its host is released.
test('T-I-970 Explicitly close one panel', async () => {
  app().closePanel('example', 'panel1')
  expect(hosts()).toEqual(['panel0', undefined, 'panel2'])
})

// Requirement: REQ-014 AC6: The workspace shall meet this outcome when tested — Stable assignments and count.
test('T-I-971 Repeat three times', async () => {
  for (let i = 0; i < 3; i++) {
    close()
    await reopen()
    expect(hosts()).toEqual(expected)
  }
  expect(disk).toHaveLength(44)
})

// Requirement: REQ-014 AC7: The workspace shall meet this outcome when tested — Preserve all child hosts.
test('T-I-972 Teardown multiple canvases', async () => {
  const ws = app().getWorkspace('example')!
  for (const id of ['one', 'two']) ws.panels[id] = { id, type: 'canvas', title: id } as (typeof ws.panels)[string]
  close()
  await reopen()
  expect(hosts()).toEqual(expected)
})

// Requirement: REQ-015 AC1: The workspace shall meet this outcome when tested — Rehydrate remote registry.
test('T-I-973 Reopen a remote locator', async () => {
  close()
  await reopen()
  expect(load).toHaveBeenCalledTimes(2)
  expect(hosts()).toEqual(expected)
})

// Requirement: REQ-015 AC2: The workspace shall meet this outcome when tested — Discard cached list.
test('T-I-974 Load after remote disconnect', async () => {
  close(true)
  expect(chats().loadedRoots[root]).toBeFalsy()
})

// Requirement: REQ-015 AC3: The workspace shall meet this outcome when tested — Do not propagate rejected assignment.
test('T-I-975 Reject a write then update another record', async () => {
  save.mockRejectedValueOnce(new Error('busy'))
  chats().moveChat(root, 'id0', null)
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2), { timeout: 200 })
  chats().patchChat(root, 'id1', { title: 'Edited' })
  expect(disk[0].hostPanelId).toBe('panel0')
})

// Requirement: REQ-015 AC4: The workspace shall meet this outcome when tested — Remove after acknowledgement.
test('T-I-976 Delay write acknowledgement', async () => {
  let finish!: () => void
  save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  chats().patchChat(root, 'id0', { title: 'Saved' })
  close()
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  const early = remove.mock.calls.length
  finish()
  await vi.waitFor(() => expect(remove).toHaveBeenCalled())
  expect(early).toBe(0)
})

// Requirement: REQ-015 AC5: The workspace shall meet this outcome when tested — Ignore old result.
test('T-I-977 Remote read races reopen', async () => {
  await race()
})

// Requirement: REQ-015 AC7: The workspace shall meet this outcome when tested — Keep owned chat records.
test('T-I-978 Leave joined client', async () => {
  close(true)
  await reopen()
  expect(hosts()).toEqual(expected)
  expect(save).not.toHaveBeenCalled()
})

// Requirement: REQ-015 AC7: The workspace shall meet this outcome when tested — Preserve other root.
test('T-I-979 Remove second window consumer', async () => {
  await chats().loadChats('/kept')
  close(true)
  expect(chats().getChat('/kept', 'id0')?.hostPanelId).toBe('panel0')
})

// Requirement: REQ-017 AC5: The workspace shall meet this outcome when tested — Keep original and linked new chat.
test('T-U-931 Continue a missing chat', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next?.continuedFromChatId).toBe('id0')
  expect(rows).toHaveLength(45)
})

// Requirement: REQ-017 AC5: The workspace shall meet this outcome when tested — Retain model selection.
test('T-U-934 Start a continuation with a model', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next?.model).toEqual({ provider: 'test', model: 'model' })
})

// Requirement: REQ-017 AC5: The workspace shall meet this outcome when tested — Keep private flag.
test('T-U-935 Continue private chat', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next?.private).toBe(true)
})

// Requirement: REQ-017 AC5: The workspace shall meet this outcome when tested — Original stays pinned.
test('T-U-936 Continue pinned chat', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(rows[0].pinned).toBe(true)
  expect(rows).toHaveLength(45)
})

// Requirement: REQ-017 AC5: The workspace shall meet this outcome when tested — Keep timeline on original.
test('T-U-937 Continue a chat with timeline', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(rows[0].timeline).toBe(true)
  expect(rows).toHaveLength(45)
})

// Requirement: REQ-017 AC5: The workspace shall meet this outcome when tested — New session occupies that host.
test('T-U-938 Continue in a hosted window', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next?.hostPanelId).toBe('panel0')
  expect(rows[0].hostPanelId).toBeUndefined()
})

// Requirement: REQ-017 AC5: The workspace shall meet this outcome when tested — Do not inherit missing file.
test('T-U-939 Continue without original file', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'id0')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(next).toBeDefined()
  expect(next?.sessionFile).toBeUndefined()
})

// Requirement: REQ-017 AC5: The workspace shall meet this outcome when tested — No new record.
test('T-U-940 Continue unknown ID', async () => {
  chats().patchChat(root, 'id0', { private: true, pinned: true, model: { provider: 'test', model: 'model' } })
  chats().continueMissingChat?.(root, 'unknown')
  const rows = chats().getChats(root)
  const next = rows[44]
  expect(rows[0].sessionFile).toBe('history/0.jsonl')
  expect(rows).toHaveLength(44)
  expect(next).toBeUndefined()
})

// Requirement: REQ-015 AC4: A new conversation shall be merged with the first read before closure.
test('T-U-971 creating before first read and closing keeps the new and the old chats', async () => {
  useChatsStore.setState({ loadedRoots: {}, chatsByRoot: {} })
  const added = chats().createChat(root, 'Keep')
  close()
  await vi.waitFor(() => expect(remove).toHaveBeenCalled())
  expect(disk).toHaveLength(45)
  expect(disk.at(-1)?.id).toBe(added.id)
})
