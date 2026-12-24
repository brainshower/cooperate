// @vitest-environment jsdom
// Navigation Consolidation, "Chats: model and lifecycle": Delete chat never
// touches a worktree; worktrees have their own discard flow. Every call the
// delete makes to main is recorded, so a worktree call of any name shows up.
import { beforeEach, expect, vi, test } from 'vitest'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useAppStore } from '../../renderer/stores/appStore'
import type { Chat } from '../../shared/types'
import { deleteChat } from './deleteChat'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

const ROOT = '/repo'
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, sessionFile: `/repo/${TEST_PROJECT_DIR}/${id}.jsonl`, ...patch })
const worker = (id: string, parentActorId: string, patch: Partial<Chat> = {}): Chat =>
  chat(id, { workerManaged: true, workerIdentity: { actorId: `actor-${id}`, displayName: id, parentActorId }, ...patch })

let calls: Array<{ name: string; args: unknown[] }>
const removeWorktree = vi.fn()

beforeEach(() => {
  calls = []
  removeWorktree.mockClear()
  // Any method main is asked for resolves; each call is recorded by name.
  const api = new Proxy({}, {
    get: (_target, name) => typeof name !== 'string' || name === 'then' ? undefined
      : (...args: unknown[]) => { calls.push({ name, args }); return Promise.resolve(undefined) },
  })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  useAppStore.setState({ removeWorktree } as never)
  useChatsStore.setState({ chatsByRoot: { [ROOT]: [
    chat('lead', { worktreeId: 'wt-lead', hostPanelId: 'pi-1' }),
    worker('w1', 'cate-agent:ws:cate-direct:lead', { worktreeId: 'wt-worker' }),
    chat('other', { worktreeId: 'wt-lead' }),
  ] }, loadedRoots: { [ROOT]: true } })
})

const worktreeCalls = () => calls.filter(call => /worktree/i.test(call.name))

test('deleting a chat with a worktree makes no worktree call and leaves the worktree on disk', async () => {
  await deleteChat('ws', ROOT, 'lead')
  expect(useChatsStore.getState().getChats(ROOT).map(c => c.id)).toStrictEqual(['other'])
  expect(worktreeCalls()).toStrictEqual([])
  expect(removeWorktree).not.toHaveBeenCalled()
  // The journal receives only the deleted family IDs, never worktree paths.
  expect(calls.filter(call => call.name === 'captureChat').map(call => call.args))
    .toStrictEqual([['ws', { kind: 'delete', ids: ['lead', 'w1'] }]])
  expect(new Set(calls.map(call => call.name))).toStrictEqual(new Set(['agentDispose', 'agentDeleteSession', 'projectChatsSave', 'fsDelete', 'captureChat']))
  // The only deletes are the chats' own attachment folders.
  expect(calls.filter(call => call.name === 'fsDelete').map(call => call.args[0]).sort()).toStrictEqual([
    `/repo/${TEST_PROJECT_DIR}/frames/lead`, `/repo/${TEST_PROJECT_DIR}/frames/w1`,
    `/repo/${TEST_PROJECT_DIR}/slides/lead`, `/repo/${TEST_PROJECT_DIR}/slides/w1`,
  ])
})

test('its workers’ worktrees are left alone too', async () => {
  await deleteChat('ws', ROOT, 'lead')
  expect(calls.filter(call => call.name === 'agentDeleteSession').map(call => call.args[0]).sort())
    .toStrictEqual([`/repo/${TEST_PROJECT_DIR}/lead.jsonl`, `/repo/${TEST_PROJECT_DIR}/w1.jsonl`])
  expect(worktreeCalls()).toStrictEqual([])
})

test('a chat sharing the worktree keeps its link to it', async () => {
  await deleteChat('ws', ROOT, 'lead')
  expect(useChatsStore.getState().getChat(ROOT, 'other')?.worktreeId).toBe('wt-lead')
})

test('deleting a worker alone does not touch its worktree', async () => {
  await deleteChat('ws', ROOT, 'w1')
  expect(useChatsStore.getState().getChats(ROOT).map(c => c.id)).toStrictEqual(['lead', 'other'])
  expect(worktreeCalls()).toStrictEqual([])
})

test('a failed transcript delete still makes no worktree call', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  ;(window as unknown as { electronAPI: unknown }).electronAPI = new Proxy({}, {
    get: (_target, name) => typeof name !== 'string' || name === 'then' ? undefined
      : (...args: unknown[]) => { calls.push({ name, args }); return name === 'agentDeleteSession' ? Promise.reject(new Error('gone')) : Promise.resolve(undefined) },
  })
  await deleteChat('ws', ROOT, 'lead')
  expect(errors).toHaveBeenCalled()
  expect(worktreeCalls()).toStrictEqual([])
  expect(removeWorktree).not.toHaveBeenCalled()
})
