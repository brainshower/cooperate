// Test Plan: provenance-foundations §4.2.3, provenance-foundations §4.3.2
import { expect, vi, test } from 'vitest'

vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: vi.fn() }))
vi.mock('../projectChatsStore', () => ({ loadChats: vi.fn() }))
vi.mock('../workspaceConfigStore', () => ({ getWorkspaceConfig: vi.fn() }))

import { chatIdOfPath, chatSearchScope, type ChatSources } from './chatSearchScope'
import { chatPartAuthor } from '../../runtime/workspaceSearch/index'
import type { Chat } from '../../shared/types'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

const ROOT = '/ws'
const SESSIONS = `${ROOT}/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--ws--`
const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 0, updatedAt: 0, sessionFile: `${SESSIONS}/${id}.jsonl`, ...extra })
const worker = (id: string, parentId: string, extra: Partial<Chat> = {}): Chat => chat(id, {
  workerManaged: true,
  workerIdentity: { actorId: `cate-agent:w:worker:${id}`, displayName: `Agent ${id}`, parentActorId: parentId.startsWith('cate-agent:') ? parentId : `cate-agent:w:cate-direct:${parentId}` },
  ...extra,
})
function sources(chats: Chat[], overrides: Partial<ChatSources> = {}): ChatSources {
  return { workspaceRoot: () => ROOT, chats: async () => chats, agentSearch: () => true, warn: vi.fn(), ...overrides }
}
const agent = (id: string) => ({ kind: 'api' as const, actor: { id, kind: 'agent' as const, displayName: id } })
const hiddenIds = (list: { id: string; hidden?: boolean }[]) => list.filter(source => source.hidden).map(source => source.id)

test('T-U-001 every chat becomes a source with its title, parent, worker name and relative transcript', async () => {
  const list = await chatSearchScope('w', { kind: 'human' }, sources([chat('a'), worker('b', 'a'), chat('c', { private: true })]))
  expect(list).toStrictEqual([
    { id: 'a', title: 'Chat a', transcript: `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--ws--/a.jsonl` },
    { id: 'b', title: 'Chat b', transcript: `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--ws--/b.jsonl`, parentId: 'a', workerName: 'Agent b' },
    { id: 'c', title: 'Chat c', transcript: `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--ws--/c.jsonl`, private: true },
  ])
})

test('T-U-002 a remote workspace gives transcripts relative to the remote root', async () => {
  const root = 'cooperate-runtime://srv_1/home/me/work'
  const list = await chatSearchScope('w', { kind: 'human' }, sources([chat('r', { sessionFile: `cooperate-runtime://srv_1/home/me/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/x/r.jsonl` })], { workspaceRoot: () => root }))
  expect(list[0].transcript).toBe(`${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/x/r.jsonl`)
})

test('T-U-003 a missing transcript, one outside the workspace or on another host gives no transcript', async () => {
  const list = await chatSearchScope('w', { kind: 'human' }, sources([
    chat('none', { sessionFile: null }),
    chat('outside', { sessionFile: `/elsewhere/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/x/o.jsonl` }),
    chat('remote', { sessionFile: `cooperate-runtime://srv_2/ws/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/x/r.jsonl` }),
  ]))
  expect(list.map(source => source.transcript)).toStrictEqual([undefined, undefined, undefined])
})

test('T-U-004 chats that fail to load leave an empty list and a warning', async () => {
  const warn = vi.fn()
  await expect(chatSearchScope('w', { kind: 'human' }, sources([], { chats: async () => { throw new Error('boom') }, warn }))).resolves.toStrictEqual([])
  expect(warn).toHaveBeenCalled()
  await expect(chatSearchScope('w', { kind: 'human' }, sources([], { workspaceRoot: () => undefined }))).resolves.toStrictEqual([])
})

test('T-U-012 authors and labels: You, Pi, a worker\'s name, Web result', () => {
  expect(chatPartAuthor('user')).toBe('You')
  expect(chatPartAuthor('reply')).toBe('Pi')
  expect(chatPartAuthor('reply', 'Research agent')).toBe('Research agent')
  expect(chatPartAuthor('webResult', 'Research agent')).toBe('Web result')
  expect(chatIdOfPath(`/ws/${TEST_PROJECT_DIR}/chats/abc-123`)).toBe('abc-123')
  expect(chatIdOfPath(`/ws/${TEST_PROJECT_DIR}/chats/abc/def`)).toBeUndefined()
  expect(chatIdOfPath('/ws/notes.md')).toBeUndefined()
})

test('T-U-013 who sees which chats', async () => {
  const chats = [chat('mine'), worker('mine-w', 'mine'), chat('shared'), chat('secret', { private: true }), worker('secret-w', 'secret'), worker('secret-ww', 'cate-agent:w:worker:secret-w')]
  // The person sees everything.
  expect(hiddenIds(await chatSearchScope('w', { kind: 'human' }, sources(chats)))).toStrictEqual([])
  // An agent never sees private chats, their workers (at any depth), or its own chat and workers.
  expect(hiddenIds(await chatSearchScope('w', agent('cate-agent:w:cate-direct:mine'), sources(chats)))).toStrictEqual(['mine', 'mine-w', 'secret', 'secret-w', 'secret-ww'])
  // A worker does not see itself, but sees its parent.
  expect(hiddenIds(await chatSearchScope('w', agent('cate-agent:w:worker:mine-w'), sources(chats)))).toStrictEqual(['mine-w', 'secret', 'secret-w', 'secret-ww'])
  // The workspace setting off hides every chat from agents.
  expect(hiddenIds(await chatSearchScope('w', agent('cate-agent:other'), sources(chats, { agentSearch: () => false })))).toHaveLength(chats.length)
  // A caller with no actor obeys the setting and private chats.
  expect(hiddenIds(await chatSearchScope('w', { kind: 'api' }, sources(chats)))).toStrictEqual(['secret', 'secret-w', 'secret-ww'])
  // A voice agent acts for the person.
  expect(hiddenIds(await chatSearchScope('w', { ...agent('cate-agent:voice'), humanAccess: true }, sources(chats, { agentSearch: () => false })))).toStrictEqual([])
})

test('T-U-013 a parent loop does not hang', async () => {
  const a = worker('a', 'cate-agent:w:worker:b'), b = worker('b', 'cate-agent:w:worker:a', { private: true })
  expect(hiddenIds(await chatSearchScope('w', agent('cate-agent:x'), sources([a, b])))).toStrictEqual(['a', 'b'])
})

test('T-U-25.1.11 private messages and their links stay outside the agent scope', async () => {
  const list = await chatSearchScope('w', agent('cate-agent:w:cate-direct:self'), sources([chat('secret', { private: true }), worker('child','secret')]))
  expect(hiddenIds(list)).toStrictEqual(['secret','child'])
})

test('T-U-25.1.05 T-U-25.1.11 T-U-25.1.06 T-U-25.1.07 archived visibility respects lineage, caller and settings', async () => {
  const chats = [chat('a',{ archivedAt:12 }),chat('secret',{ archivedAt:12, private:true }),worker('child','secret',{ archivedAt:12 }),
    worker('grandchild','cate-agent:w:worker:child',{ archivedAt:12 }),chat('self',{ archivedAt:12 })]
  const actor = agent('cate-agent:w:cate-direct:self')
  expect(hiddenIds(await chatSearchScope('w',actor,sources(chats)))).toStrictEqual(['a','secret','child','grandchild','self'])
  expect(hiddenIds(await chatSearchScope('w',actor,sources(chats),true))).toStrictEqual(['secret','child','grandchild','self'])
  expect(hiddenIds(await chatSearchScope('w',actor,sources(chats,{agentSearch:()=>false}),true))).toHaveLength(5)
  expect(hiddenIds(await chatSearchScope('w',{...actor,humanAccess:true},sources(chats),true))).toStrictEqual([])
})
test('T-U-25.1.08 the tool and profile explain recall', async () => {
  const { readFile } = await import('node:fs/promises')
  await expect(readFile('src/agent/extensions/cooperate-workspace/index.ts','utf8')).resolves.toMatch(/archived chats.*closed quick chats/i)
  await expect(readFile('src/agent/profile/SYSTEM.md','utf8')).resolves.toMatch(/recall.*includeArchived.*chat.link/i)
})
