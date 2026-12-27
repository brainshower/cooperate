// @vitest-environment jsdom
// Test Plans: provenance-foundations §4.2.4, video-support §4.6.5, pptx-presentations §4.2.5
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { deleteSession } from '../main/sessionFiles'
import { chatEventsSuffix } from '../main/chatEvents'
import { provenance } from '../../runtime/provenance'
import { beforeEach, expect, vi, test } from 'vitest'

const remove = vi.hoisted(() => vi.fn((file: string) => fs.rm(file)))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: () => ({ file: { remove } }) } }))
vi.mock(import('../../main/journal/captureRuntime'), () => ({ optimizationCaptureActive: () => false }))
const dispose = vi.hoisted(() => vi.fn())
vi.mock(import('./directChatSession'), () => ({ disposeDirectChatSession: dispose }))

import { useChatsStore } from '../../renderer/stores/chatsStore'
import type { Chat } from '../../shared/types'
import { deleteChat } from './deleteChat'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

const agentDeleteSession = vi.fn()
const projectChatsSave = vi.fn()
const captureChat = vi.fn()
const fsDelete = vi.fn()
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, sessionFile: `/repo/${TEST_PROJECT_DIR}/${id}.jsonl`, ...patch })
const worker = (id: string, parentActorId: string): Chat => chat(id, { workerManaged: true, workerIdentity: { actorId: `actor-${id}`, displayName: id, parentActorId } })

beforeEach(() => {
  vi.clearAllMocks()
  agentDeleteSession.mockResolvedValue(undefined)
  fsDelete.mockResolvedValue(undefined)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { agentDeleteSession, projectChatsSave, fsDelete, captureChat }
  useChatsStore.setState({ chatsByRoot: { '/repo': [
    chat('lead', { worktreeId: 'wt-1' }),
    worker('w1', 'cate-agent:ws:cate-direct:lead'),
    worker('w2', 'actor-w1'),
    chat('other'),
    worker('w3', 'cate-agent:ws:cate-direct:other'),
  ] }, loadedRoots: { '/repo': true } })
})

test('T-I-25.1.18 T-I-25.1.20 removes the chat, its workers at any depth and their transcripts, and stops it', async () => {
  await deleteChat('ws', '/repo', 'lead')
  expect(captureChat).toHaveBeenCalledWith('ws',{kind:'delete',ids:['lead','w1','w2']})
  expect(useChatsStore.getState().getChats('/repo').map(c => c.id)).toEqual(['other', 'w3'])
  expect(dispose).toHaveBeenCalledWith('lead', 'ws')
  expect(agentDeleteSession.mock.calls.map(call => call[0]).sort()).toEqual([`/repo/${TEST_PROJECT_DIR}/lead.jsonl`, `/repo/${TEST_PROJECT_DIR}/w1.jsonl`, `/repo/${TEST_PROJECT_DIR}/w2.jsonl`])
  expect(projectChatsSave).toHaveBeenLastCalledWith('/repo', expect.not.arrayContaining([expect.objectContaining({ id: 'lead' })]), true)
})

test('still removes the records when a transcript cannot be deleted', async () => {
  agentDeleteSession.mockRejectedValue(new Error('gone'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await deleteChat('ws', '/repo', 'lead')
  expect(useChatsStore.getState().getChats('/repo').map(c => c.id)).toEqual(['other', 'w3'])
})

test('does nothing for an unknown chat', async () => {
  await deleteChat('ws', '/repo', 'missing')
  expect(dispose).not.toHaveBeenCalled()
  expect(useChatsStore.getState().getChats('/repo')).toHaveLength(5)
})

// Video Support Test Plan §4.6.5 (REQ-026).
test('T-U-051 deleting a chat removes its frames folder and its workers\' folders, and nothing else', async () => {
  await deleteChat('ws', '/repo', 'lead')
  const frames = fsDelete.mock.calls.map(call => call[0] as string).filter(path => path.includes(`/${TEST_PROJECT_DIR}/frames/`)).sort()
  expect(frames).toEqual([`/repo/${TEST_PROJECT_DIR}/frames/lead`, `/repo/${TEST_PROJECT_DIR}/frames/w1`, `/repo/${TEST_PROJECT_DIR}/frames/w2`])
  expect(fsDelete.mock.calls.every(call => call[1] === 'ws')).toBe(true)
})

// PPTX Presentations Test Plan §4.2.5 (REQ-008 AC4).
test('T-U-046 deleting a chat removes its slide images folder (and its workers\'), and nothing else', async () => {
  await deleteChat('ws', '/repo', 'lead')
  const deleted = fsDelete.mock.calls.map(call => call[0] as string).sort()
  expect(deleted).toEqual([
    `/repo/${TEST_PROJECT_DIR}/frames/lead`, `/repo/${TEST_PROJECT_DIR}/frames/w1`, `/repo/${TEST_PROJECT_DIR}/frames/w2`,
    `/repo/${TEST_PROJECT_DIR}/slides/lead`, `/repo/${TEST_PROJECT_DIR}/slides/w1`, `/repo/${TEST_PROJECT_DIR}/slides/w2`,
  ])
})

test('T-U-051 a chat that never captured (no folder) still deletes cleanly', async () => {
  fsDelete.mockRejectedValue(new Error('ENOENT: no such file or directory'))
  await expect(deleteChat('ws', '/repo', 'other')).resolves.toBeUndefined()
  expect(useChatsStore.getState().getChats('/repo').map(c => c.id)).toEqual(['lead', 'w1', 'w2'])
})

test('T-I-25.1.18 T-I-25.1.39 Delete removes both sessions and sidecars and preserves every read', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'delete-chat-'))
  try {
    const dir = path.join(root, TEST_PROJECT_DIR)
    const sessions = path.join(dir, BRAND.pinned.agentDirName, 'sessions', '--work--')
    await fs.mkdir(sessions, { recursive: true })
    const chats = [chat('lead'), worker('w1', 'cate-agent:ws:cate-direct:lead')]
      .map(row => ({ ...row, sessionFile: path.join(sessions, row.id + '.jsonl') }))
    const validate = async (file: string) => file
    const at = new Date().toISOString()
    const source = { kind: 'file' as const, path: 'orbit.md' }
    for (const { id, sessionFile } of chats) {
      await fs.writeFile(sessionFile, 'transcript')
      await fs.writeFile(sessionFile + chatEventsSuffix, 'event')
      await provenance(root, { append: {
        v: 1, type: 'used', id: 'prv_' + id, at, agent: id, source,
        chat: { id, private: false, transcript: sessionFile, link: 'cooperate:chat/' + id + '/a' },
        activity: { tool: 'read', turn: 'u', entryId: 'a', toolCallId: 'c', model: 'faux' },
      } }, validate)
    }
    const list = () => provenance(root, { list: { source, from: at, to: at } }, validate)
    const file = path.join(dir, 'provenance.jsonl')
    const before = await fs.readFile(file)
    const records = await list()
    expect(records.map(row => row.chat.id).sort()).toEqual(['lead', 'w1'])
    useChatsStore.setState({ loadedRoots: { [root]: true }, chatsByRoot: { [root]: chats } })
    agentDeleteSession.mockImplementation((file, scopeId) => deleteSession(file, { scopeId }))
    await deleteChat('ws', root, 'lead')
    expect(useChatsStore.getState().getChats(root)).toEqual([])
    await expect(fs.readdir(sessions)).resolves.toEqual([])
    await expect(list()).resolves.toEqual(records)
    await expect(fs.readFile(file)).resolves.toEqual(before)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
