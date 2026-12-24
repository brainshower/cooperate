// Test Plan: provenance-foundations §4.2.2, provenance-foundations §4.3.1, provenance-foundations §4.3.4
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { rgPath } from '@vscode/ripgrep'
import { workspaceOutline, workspaceRead, workspaceSearch, type WorkspaceSearchConfig } from './index'
import type { WorkspaceSearchChatSource, WorkspaceSearchOptions } from '../../shared/workspaceSearch'
import { withReleaseBriefMarker } from '../../shared/releaseBriefMarker'
import { appendTranscript, braveSearch, cliSearch, compaction, lines, reply, system, thinking, toolCall, toolResult, user, writeTranscript } from './chatTranscripts.test-support'

let root: string
let config: WorkspaceSearchConfig
beforeEach(async () => {
  root = await fs.realpath(makeTestTemp('chat-search-'))
  config = { rgPath, exclusions: ['node_modules'], validate: async file => { const safe = await fs.realpath(file); if (safe !== root && !safe.startsWith(root + path.sep)) throw new Error('outside scope'); return safe } }
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }) })

const key = (id: string) => path.join(root, '.cooperate', 'chats', id)
function search(query: string, chats: WorkspaceSearchChatSource[], options: Partial<WorkspaceSearchOptions> = {}) {
  return workspaceSearch(root, { query, chats, ...options }, config)
}
async function put(file: string, text: string): Promise<void> { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), text) }
function chatRow(id: string): { size: number; offset: number; parts: number } {
  const db = new DatabaseSync(path.join(root, '.cooperate', 'workspace-search.sqlite'))
  try { return db.prepare('SELECT size, offset, parts FROM chats WHERE id=?').get(id) as unknown as { size: number; offset: number; parts: number } } finally { db.close() }
}

/** A chat about vendors: a user question, a reply, a web search. */
async function vendorChat(id = 'chat-vendor'): Promise<WorkspaceSearchChatSource> {
  const transcript = await writeTranscript(root, id, [
    system('You are Pi'),
    user('Which zebra quote holds its price longest?', '2026-10-31T10:00:00.000Z', 'u1000001'),
    thinking('hidden thoughts about giraffes'),
    reply('Acme keeps the walrus price until March.', '2026-10-31T10:01:00.000Z', 'a1000001'),
    ...braveSearch('call_fly', 'hosting', [{ title: 'Fly.io pricing', url: 'https://fly.io/docs/about/pricing', description: 'snippetonly words' }]),
  ])
  return { id, title: 'Vendor renewal options', transcript }
}

test('T-I-001 a chat is found by title, user message, reply and web result, each with its chat object', async () => {
  const chat = await vendorChat()
  const title = (await search('renewal', [chat])).hits
  expect(title).toStrictEqual([expect.objectContaining({ path: key('chat-vendor'), section: 'title', chat: expect.objectContaining({ id: 'chat-vendor', title: 'Vendor renewal options', part: 'title', firstMessage: 'Which zebra quote holds its price longest?' }) })])
  const asked = (await search('zebra', [chat])).hits
  expect(asked[0]).toMatchObject({ sectionLabel: 'You · 2026-10-31', chat: { part: 'user', entryId: 'u1000001', at: '2026-10-31T10:00:00.000Z', author: 'You' } })
  expect(asked[0].line).toBeUndefined()
  expect((await search('walrus', [chat])).hits[0]).toMatchObject({ sectionLabel: 'Pi · 2026-10-31', chat: { part: 'reply', entryId: 'a1000001', author: 'Pi' } })
  for (const query of ['fly.io', 'docs']) {
    expect((await search(query, [chat])).hits[0], query).toMatchObject({ chat: { part: 'webResult', toolCallId: 'call_fly', author: 'Web result' } })
  }
  expect((await search('renewal', [chat])).kindCounts).toStrictEqual({ file: 0, board: 0, map: 0, chat: 1, artifact: 0 })
})

test('T-I-002 thinking, tool arguments and results, snippets, system prompts and compaction never match, in ranked or literal mode', async () => {
  const transcript = await writeTranscript(root, 'chat-noise', [
    system('systemword prompt'), user('hello there'), thinking('thinkword'),
    toolCall('b1', 'bash', { command: 'echo argword' }), toolResult('b1', 'bash', 'bashword output'),
    ...braveSearch('w1', 'q', [{ title: 'Kept', url: 'https://kept.example/', description: 'snippetword' }]),
    compaction('compactword summary'),
  ])
  const chats = [{ id: 'chat-noise', title: 'Noise', transcript }]
  for (const word of ['systemword', 'thinkword', 'argword', 'bashword', 'snippetword', 'compactword', 'giraffes']) {
    expect((await search(word, chats)).hits, word).toStrictEqual([])
    expect((await search(word, chats, { mode: 'literal' })).hits, word).toStrictEqual([])
  }
})

test('T-I-003 a symlinked transcript and a symlinked sessions folder are not read; the title still is', async () => {
  const real = await writeTranscript(root, 'real', [user('linkedneedle')])
  await fs.symlink(path.join(root, real), path.join(root, '.cooperate/agent/sessions/--work--/link.jsonl'))
  await fs.symlink(path.join(root, '.cooperate/agent/sessions/--work--'), path.join(root, '.cooperate/agent/sessions/linkdir'))
  const chats = [
    { id: 'one', title: 'Linked file chat', transcript: '.cooperate/agent/sessions/--work--/link.jsonl' },
    { id: 'two', title: 'Linked folder chat', transcript: '.cooperate/agent/sessions/linkdir/real.jsonl' },
  ]
  expect((await search('linkedneedle', chats)).hits).toStrictEqual([])
  expect((await search('linked', chats)).hits.map(hit => hit.chat?.id).sort()).toStrictEqual(['one', 'two'])
})

test('T-I-004 a chat pointed at mcp.json never makes its words findable, in any mode', async () => {
  await put('.cooperate/agent/mcp.json', JSON.stringify({ type: 'message', message: { role: 'user', content: 'secretkeyword' } }) + '\n')
  await put('.cooperate/agent/sessions/--work--/a.jsonl.events.jsonl', JSON.stringify(user('sidecarword')) + '\n')
  const chats = [
    { id: 'evil', title: 'Evil', transcript: '.cooperate/agent/mcp.json' },
    { id: 'side', title: 'Side', transcript: '.cooperate/agent/sessions/--work--/a.jsonl.events.jsonl' },
  ]
  for (const mode of ['rank', 'literal', 'regex', 'filename'] as const) {
    expect((await search('secretkeyword', chats, { mode })).hits, mode).toStrictEqual([])
    expect((await search('sidecarword', chats, { mode })).hits, mode).toStrictEqual([])
  }
  expect((await search('mcp.json', chats, { mode: 'filename' })).hits).toStrictEqual([])
})

test('T-I-005 an appended message is read from the stored offset and found', async () => {
  const chat = await vendorChat()
  await search('zebra', [chat])
  const before = chatRow('chat-vendor')
  expect(before.offset).toBe(before.size)
  const read = vi.spyOn(fs, 'open')
  await appendTranscript(root, chat.transcript!, lines([user('Now ask about the okapi contract', '2026-11-02T09:00:00.000Z', 'u1000002')]))
  const hit = (await search('okapi', [chat])).hits[0]
  expect(hit).toMatchObject({ chat: { part: 'user', entryId: 'u1000002', lastAt: '2026-11-02T09:00:00.000Z' } })
  const after = chatRow('chat-vendor')
  expect(after.parts).toBe(before.parts + 1)
  expect(after.offset).toBe(after.size)
  expect(read).toHaveBeenCalled()
  // The old parts were not read again: still exactly one hit for an early word.
  expect((await search('zebra', [chat])).hits).toHaveLength(1)
})

test('T-I-006 a partly written last line waits until it is complete', async () => {
  const chat = await vendorChat()
  await search('zebra', [chat])
  const partial = JSON.stringify(user('the quokka line'))
  await appendTranscript(root, chat.transcript!, partial.slice(0, 20))
  expect((await search('quokka', [chat])).hits).toStrictEqual([])
  await appendTranscript(root, chat.transcript!, partial.slice(20) + '\n')
  expect((await search('quokka', [chat])).hits).toHaveLength(1)
})

test('T-I-007 a rewritten or shorter transcript is read again with nothing old left', async () => {
  const chat = await vendorChat()
  await search('zebra', [chat])
  await fs.writeFile(path.join(root, chat.transcript!), lines([user('only the narwhal now')]))
  expect((await search('zebra', [chat])).hits).toStrictEqual([])
  expect((await search('walrus', [chat])).hits).toStrictEqual([])
  expect((await search('narwhal', [chat])).hits).toHaveLength(1)
  // Same length start, different bytes: still re-read.
  const long = lines([user('A'.repeat(5000) + ' first tapir')])
  await fs.writeFile(path.join(root, chat.transcript!), long)
  await search('tapir', [chat])
  await fs.writeFile(path.join(root, chat.transcript!), lines([user('B'.repeat(5000) + ' second tapir')]) + lines([user('extra line')]))
  const hits = (await search('tapir', [chat], { mode: 'literal' })).hits
  expect(hits.map(hit => hit.snippet).join()).toContain('second tapir')
  expect(hits.map(hit => hit.snippet).join()).not.toContain('first tapir')
})

test('T-I-008 a renamed chat matches its new title only, without reading its transcript again', async () => {
  const chat = await vendorChat()
  await search('zebra', [chat])
  const renamed = { ...chat, title: 'Hosting choices' }
  expect((await search('hosting', [renamed], { kinds: ['chat'] })).hits.some(hit => hit.chat?.part === 'title')).toBe(true)
  expect((await search('renewal', [renamed])).hits).toStrictEqual([])
  expect((await search('zebra', [renamed])).hits).toHaveLength(1)
  expect((await search('zebra', [renamed])).hits[0].chat?.title).toBe('Hosting choices')
})

test('T-I-009 a deleted chat returns nothing and leaves the counts', async () => {
  const chat = await vendorChat()
  const other = await vendorChat('chat-other')
  expect((await search('zebra', [chat, other])).kindCounts?.chat).toBe(2)
  await fs.rm(path.join(root, other.transcript!))
  const after = await search('zebra', [chat])
  expect(after.kindCounts?.chat).toBe(1)
  expect(after.hits.every(hit => hit.chat?.id === 'chat-vendor')).toBe(true)
})

test('T-I-010 an unchanged transcript is not opened again, and search never writes to it', async () => {
  const chat = await vendorChat()
  const file = path.join(root, chat.transcript!)
  const bytes = await fs.readFile(file)
  await search('zebra', [chat])
  await fs.chmod(file, 0o000)
  try {
    expect((await search('walrus', [chat])).hits).toHaveLength(1)
  } finally { await fs.chmod(file, 0o644) }
  expect((await fs.readFile(file)).equals(bytes)).toBe(true)
})

test('T-I-011 a root with spaces and sources relative to it (as a remote runtime receives them) work the same', async () => {
  const spaced = path.join(root, 'my workspace')
  await fs.mkdir(spaced)
  const transcript = await writeTranscript(spaced, 'remote', [user('the remote ibex')])
  const result = await workspaceSearch(spaced, { query: 'ibex', chats: [{ id: 'r1', title: 'Remote chat', transcript }] }, config)
  expect(result.hits[0]).toMatchObject({ path: path.join(spaced, '.cooperate', 'chats', 'r1'), chat: { part: 'user' } })
})

test('T-I-012 four matching parts in one chat are one group, best weighted part first', async () => {
  const transcript = await writeTranscript(root, 'many', [
    user('renewal question one'), reply('renewal answer'), user('renewal question two'),
    ...cliSearch('c1', 'renewal', [{ title: 'Renewal guide', url: 'https://guide.example/renewal' }]),
  ])
  const result = await search('renewal', [{ id: 'many', title: 'Contracts', transcript }])
  expect(result.hits).toHaveLength(4)
  expect(new Set(result.hits.map(hit => hit.path)).size).toBe(1)
  expect(result.hits[0].score).toBe(1)
  expect(result.hits.at(-1)?.chat?.part).toBe('webResult')
})

test('T-I-013 a title match ranks above a web result; a user message and a reply rank the same', async () => {
  const a = await writeTranscript(root, 'a', [user('nothing here')])
  const b = await writeTranscript(root, 'b', cliSearch('c1', 'x', [{ title: 'Gazelle notes', url: 'https://b.example/' }]))
  const ranked = (await search('gazelle', [{ id: 'a', title: 'Gazelle notes', transcript: a }, { id: 'b', title: 'Other', transcript: b }])).hits
  expect(ranked.map(hit => hit.chat?.id)).toStrictEqual(['a', 'b'])
  const c = await writeTranscript(root, 'c', [user('the pelican flies')])
  const d = await writeTranscript(root, 'd', [reply('the pelican flies')])
  const equal = (await search('pelican', [{ id: 'c', title: 'C', transcript: c }, { id: 'd', title: 'D', transcript: d }])).hits
  expect(equal.map(hit => hit.score)).toStrictEqual([1, 1])
})

test('T-I-014 text mode matches chat parts with case, whole word and regex, after files', async () => {
  await put('notes.md', 'Renewal in a file\n')
  const transcript = await writeTranscript(root, 't', [user('Renewal starts'), reply('renewals later')])
  const chats = [{ id: 't', title: 'Text chat', transcript }]
  const literal = (await search('renewal', chats, { mode: 'literal' })).hits
  expect(literal[0].path).toBe(path.join(root, 'notes.md'))
  expect(literal.filter(hit => hit.chat).map(hit => hit.chat?.part)).toStrictEqual(['user', 'reply'])
  expect((await search('Renewal', chats, { mode: 'literal', matchCase: true })).hits.filter(hit => hit.chat).map(hit => hit.chat?.part)).toStrictEqual(['user'])
  expect((await search('renewal', chats, { mode: 'literal', wholeWord: true })).hits.filter(hit => hit.chat).map(hit => hit.chat?.part)).toStrictEqual(['user'])
  expect((await search('renewals?\\b', chats, { mode: 'regex' })).hits.filter(hit => hit.chat)).toHaveLength(2)
  await expect(search('(', chats, { mode: 'regex' })).rejects.toThrow()
})

test('T-I-015 with no chat sources, file results and status are unchanged', async () => {
  await put('notes.md', 'The vendor renewal\n')
  const plain = await workspaceSearch(root, { query: 'renewal' }, config)
  await vendorChat()
  const without = await workspaceSearch(root, { query: 'renewal' }, config)
  expect(without.hits).toStrictEqual(plain.hits)
  expect(without.stats).toStrictEqual(plain.stats)
  expect(without.kindCounts).toStrictEqual({ file: 1, board: 0, map: 0, chat: 0, artifact: 0 })
})

test('T-I-016 a worker hit names its parent; chat hits never carry the transcript path', async () => {
  const parent = await vendorChat()
  const transcript = await writeTranscript(root, 'worker', [reply('found the clause in section eight')])
  const worker = { id: 'worker', title: 'Research contracts', transcript, parentId: 'chat-vendor', workerName: 'Research agent' }
  const result = await search('clause', [parent, worker])
  expect(result.hits[0]).toMatchObject({ path: key('worker'), sectionLabel: expect.stringMatching(/^Research agent · /), chat: { parent: { id: 'chat-vendor', title: 'Vendor renewal options' }, author: 'Research agent' } })
  for (const hit of (await search('zebra walrus clause', [parent, worker])).hits) expect(hit.path).not.toContain('cate-agent')
})

test('T-U-062 a release brief gives no hit for its note or its marker, in the chat or a worker\'s, and is not the first message', async () => {
  const brief = withReleaseBriefMarker('artifact', 'art_1a2b3c', 'review-released\nartifact: art_1a2b3c  (Launch checklist)\nnote:     Ravi confirmed pelicanreview')
  const transcript = await writeTranscript(root, 'chat-sent', [user(brief), user('Then add a column for owners'), reply('Added the owners column.')])
  const workerTranscript = await writeTranscript(root, 'worker-sent', [user(brief), reply('worker read it')])
  const chats = [{ id: 'chat-sent', title: 'Launch checklist', transcript }, { id: 'worker-sent', title: 'Checklist worker', transcript: workerTranscript, parentId: 'chat-sent', workerName: 'Research agent' }]
  for (const query of ['pelicanreview', 'review-released', 'cate-release-brief', 'art_1a2b3c']) {
    expect((await search(query, chats)).hits, query).toStrictEqual([])
    expect((await search(query, chats, { mode: 'literal' })).hits, query).toStrictEqual([])
  }
  const title = (await search('launch', chats)).hits
  expect(title[0]).toMatchObject({ chat: { id: 'chat-sent', part: 'title', firstMessage: 'Then add a column for owners' } })
  expect((await search('owners', chats)).hits.map(hit => hit.chat?.part)).toStrictEqual(expect.arrayContaining(['user', 'reply']))
})

test('T-I-017 kinds narrow to chats without changing counts; include patterns leave chats out', async () => {
  await put('notes.md', 'zebra in a file\n')
  const chat = await vendorChat()
  const all = await search('zebra', [chat])
  expect(all.kindCounts).toStrictEqual({ file: 1, board: 0, map: 0, chat: 1, artifact: 0 })
  const only = await search('zebra', [chat], { kinds: ['chat'] })
  expect(only.hits.every(hit => hit.chat)).toBe(true)
  expect(only.kindCounts).toStrictEqual(all.kindCounts)
  const included = await search('zebra', [chat], { includes: ['*.md'] })
  expect(included.hits.some(hit => hit.chat)).toBe(false)
  expect(included.kindCounts?.chat).toBe(0)
})

test('T-I-018 a hidden chat gives no hits, counts, pages or status change', async () => {
  const chat = await vendorChat()
  const shown = await search('zebra', [chat])
  const hidden = await search('zebra', [{ ...chat, hidden: true }], { limit: 1 })
  expect(hidden.hits).toStrictEqual([])
  expect(hidden.kindCounts?.chat).toBe(0)
  expect(hidden.cursor).toBeUndefined()
  expect(hidden.stats).toStrictEqual(shown.stats)
  expect((await search('zebra', [{ ...chat, hidden: true }], { mode: 'literal' })).hits).toStrictEqual([])
})

test('T-I-019 reading a chat hit returns the message with three on each side; without a section, the latest seven', async () => {
  const entries = Array.from({ length: 12 }, (_, index) => user(`message number ${index + 1} ${index === 9 ? 'oryx' : ''}`.trim(), `2026-11-0${index < 9 ? 1 : 2}T10:${String(index).padStart(2, '0')}:00.000Z`))
  const transcript = await writeTranscript(root, 'long', entries)
  const chats = [{ id: 'long', title: 'Long chat', transcript }]
  const hit = (await search('oryx', chats)).hits[0]
  const read = await workspaceRead(root, hit.path, hit.section, config)
  expect(read.format).toBe('chat')
  expect(read.sections.map(section => section.text)).toStrictEqual([7, 8, 9, 10, 11, 12].map(n => `message number ${n}${n === 10 ? ' oryx' : ''}`))
  expect(read.text).toContain('You · 2026-11-02 10:09\nmessage number 10 oryx')
  const second = await workspaceRead(root, key('long'), 'p000002', config)
  expect(second.sections.map(section => section.startLine)).toStrictEqual([1, 2, 3, 4, 5])
  const latest = await workspaceRead(root, key('long'), undefined, config)
  expect(latest.sections.map(section => section.startLine)).toStrictEqual([6, 7, 8, 9, 10, 11, 12])
})

test('T-I-020 an unknown section or chat is refused, and a chat has no outline', async () => {
  const chat = await vendorChat()
  await search('zebra', [chat])
  await expect(workspaceRead(root, key('chat-vendor'), 'p999999', config)).rejects.toThrow('Unknown section')
  await expect(workspaceRead(root, key('no-such-chat'), undefined, config)).rejects.toThrow('Chat not available')
  await expect(workspaceOutline(root, key('chat-vendor'), config)).rejects.toThrow()
})

test('T-I-25.1.21 links use message ids independent of session location', async () => {
  expect((await search('zebra', [await vendorChat()])).hits[0].chat?.link).toBe('cooperate:chat/chat-vendor/u1000001')
})

test('T-I-25.1.15 T-I-25.1.16 T-I-25.1.17 include archived gates quick chats on the same index', async () => {
  const chat = await vendorChat()
  const transcript = '.cooperate/agent/sessions/attached-chats/' + 'a'.repeat(64) + '/789a4567-0987-4321-8888-102030405060/orbit.jsonl'
  await put(transcript, lines([user('zebra')]))
  chat.transcript = transcript
  const archived = { ...chat, archived: true }
  expect((await search('zebra',[chat])).hits).toHaveLength(1)
  const before = chatRow(chat.id)
  expect((await search('zebra',[archived])).hits).toHaveLength(0)
  expect((await search('zebra',[archived],{ includeArchived:true })).hits[0].chat).toMatchObject({ archived:true })
  expect((await search('zebra',[chat])).hits[0].chat?.archived).toBeUndefined()
  expect(chatRow(chat.id)).toStrictEqual(before)
})

import { pageRead } from './chatTranscripts.test-support'
import { makeTestTemp } from '../../test/testTempFolder'
test('T-I-25.1.28 finds a title and address but never the body of a read', async () => {
  const chat = {id:'orbit',title:'Moon',transcript:await writeTranscript(root,'orbit',pageRead('browser_read'))}
  for (const word of ['Berylmoon','heliotrope']) expect((await search(word,[chat])).hits[0]?.chat).toMatchObject({
    part:'pageRead',link:'cooperate:chat/orbit/result1',toolCallId:'mooncall',
  })
  expect((await search('bodysecret',[chat])).hits).toStrictEqual([])
})
