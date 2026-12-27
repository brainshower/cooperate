// Project chats — persistence, archive transitions and server routing
// NO-TRACE: Includes regression checks without dedicated plan cases.
// Test Plans: provenance-foundations §4, agent-ui-redesign §4, always-on-server §4
import { BRAND } from '../shared/brand'
import { describe, it, expect, beforeEach, afterEach, vi, test } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { tmpdir } from 'os'

const capture = vi.hoisted(() => vi.fn())
vi.mock('./journal/captureRuntime', () => ({ optimizationCaptureActive: () => true, recordJournalEvent: capture }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('./logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('./projectStateGitignore', () => ({
  ensureCateGitignore: vi.fn(async () => {}),
  CATE_GITIGNORE_CONTENT: '*\n!workspace.json\n',
}))

// In-memory host fs behind runtime.file for the remote branch.
const hostFiles = vi.hoisted(() => new Map<string, string>())
let readFailure: Error | null = null
// Remote stores scope file access to the open workspace at the root.
const registration = vi.hoisted(() => ({
  waiting: '', onOpen: vi.fn(), onFolder: vi.fn(), unsubscribe: vi.fn(),
}))
vi.mock('./workspaceManager', () => ({
  getWorkspaceInfo: (id: string) => ({ id, rootPath: root }),
  workspaceUsingRoot: (rootPath: string) => rootPath === registration.waiting ? undefined : { id: 'ws-remote', rootPath },
  onWorkspaceFolderGiven: (listener: unknown) => { registration.onFolder(listener); return vi.fn() },
  onLocalWorkspaceOpened: (listener: unknown) => { registration.onOpen(listener); return registration.unsubscribe },
}))
import { chatFiles } from '../test/chatFiles'
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    resolve: (id:string) => ({
      file: id === 'local' ? { ...chatFiles, remove: (file:string)=>fs.unlink(file) } : {
        async readFile(p: string): Promise<string> {
          const v = hostFiles.get(p)
          if (readFailure) throw readFailure
          if (v === undefined) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
          return v
        },
        async writeFile(p: string, content: string): Promise<void> {
          hostFiles.set(p, content)
        },
        async stat(p: string): Promise<{ isDirectory: boolean; isFile: boolean }> {
          if (!hostFiles.has(p)) throw new Error(`ENOENT: ${p}`)
          return { isDirectory: false, isFile: true }
        },
      },
    }),
  },
}))

import { loadChats, loadWatchedChatId, markChatsAtQuit, registerProjectChatsHandlers, replaceProjectChatHistory, saveChats, saveWatchedChatId, setInterruptedDeriver } from './projectChatsStore'
import { ipcMain } from 'electron'
import log from './logger'
import { PROJECT_CHATS_LOAD, PROJECT_CHATS_SAVE } from '../shared/ipc-channels'
import type { Chat } from '../shared/types'
import { swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'
import { markInterruptedAtQuit } from '../agent/main/voiceInterrupted'

let root: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'cate-chats-'))
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('projectChatsStore', () => {
  it('round-trips main-agent session metadata', async () => {
    const chat: Chat = {
      id: 'c1',
      title: 'update readme',
      createdAt: 1,
      updatedAt: 2,
      hostPanelId: 'agent-panel-1',
      worktreeId: 'wt-feature',
      sessionFile: '/tmp/direct-chat.jsonl',
      model: { provider: 'anthropic', model: 'claude-sonnet' },
      lastMessageAt: 3,
      pinned: true,
      pinOrder: 0,
    }

    const unstarted: Chat = { id: 'c2', title: 'Research', hostPanelId: 'agent-panel-2', pendingActorName: 'Research', createdAt: 1, updatedAt: 1 }
    await saveChats(root, [chat, unstarted])
    expect(await loadChats(root)).toStrictEqual([chat, { ...unstarted, lastMessageAt: 1 }])
  })

  it('keeps the shortened path when a window saves an older chat record', async () => {
    const chat: Chat = { id: 'history', title: 'A chat', createdAt: 1, updatedAt: 2, sessionFile: '/tmp/old.jsonl' }
    await saveChats(root, [chat])
    await expect(replaceProjectChatHistory(root, chat.id, '/tmp/stale.jsonl', '/tmp/cut.jsonl')).resolves.toBe(false)
    await expect(replaceProjectChatHistory(root, chat.id, '/tmp/old.jsonl', '/tmp/cut.jsonl', 3)).resolves.toBe(true)
    await saveChats(root, [{ ...chat, title: 'Renamed in another window' }])
    expect(await loadChats(root)).toStrictEqual([{ ...chat, title: 'Renamed in another window', sessionFile: '/tmp/cut.jsonl', lastMessageAt: 3 }])
  })

  it('drops legacy loop data while keeping the chat metadata', async () => {
    await fs.mkdir(path.join(root, BRAND.pinned.projectDirName), { recursive: true })
    await fs.writeFile(
      path.join(root, BRAND.pinned.projectDirName, 'chats.json'),
      JSON.stringify({
        version: 1,
        chats: [
          {
            id: 'c1', title: 'x', createdAt: 1, updatedAt: 1,
            messages: [{ id: 'legacy', role: 'agent', ts: 1, kind: 'text', text: 'hi' }],
            run: { status: 'running', iterations: [{ nope: true }, null] },
            legacyState: { goal: 'legacy', startedAt: 1 },
          },
        ],
      }),
      'utf-8',
    )
    const [loaded] = await loadChats(root)
    expect(loaded).toStrictEqual({
      id: 'c1',
      title: 'x',
      createdAt: 1,
      updatedAt: 1,
      lastMessageAt: 1,
    })
  })

  it('fills lastMessageAt for older chats from the transcript, else updatedAt, and never changes a saved one', async () => {
    const transcript = path.join(root, 'session.jsonl')
    await fs.writeFile(transcript, '{}\n')
    const written = Math.round((await fs.stat(transcript)).mtimeMs)
    await fs.mkdir(path.join(root, BRAND.pinned.projectDirName), { recursive: true })
    await fs.writeFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), JSON.stringify({ version: 1, chats: [
      { id: 'with-transcript', title: 'a', createdAt: 1, updatedAt: 5, sessionFile: transcript },
      { id: 'missing-transcript', title: 'b', createdAt: 1, updatedAt: 6, sessionFile: path.join(root, 'gone.jsonl') },
      { id: 'never-started', title: 'c', createdAt: 1, updatedAt: 7 },
      { id: 'saved', title: 'd', createdAt: 1, updatedAt: 8, lastMessageAt: 4, sessionFile: transcript },
      { id: 'bad-pin', title: 'e', createdAt: 1, updatedAt: 9, pinned: 'yes', pinOrder: 2 },
    ] }))
    const loaded = await loadChats(root)
    expect(loaded.map(chat => [chat.id, chat.lastMessageAt])).toStrictEqual([
      ['with-transcript', written], ['missing-transcript', 6], ['never-started', 7], ['saved', 4], ['bad-pin', 9],
    ])
    expect(loaded.length).toBe(5)
    expect(loaded[4]).not.toHaveProperty('pinned')
    expect(loaded[4]).not.toHaveProperty('pinOrder')
    // Loading again changes nothing.
    await saveChats(root, loaded)
    expect(await loadChats(root)).toStrictEqual(loaded)
  })

  it('T-U-018: a private chat stays private; a value other than true is not private', async () => {
    await fs.mkdir(path.join(root, BRAND.pinned.projectDirName), { recursive: true })
    await fs.writeFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), JSON.stringify({ version: 1, chats: [
      { id: 'secret', title: 'a', createdAt: 1, updatedAt: 2, private: true },
      { id: 'yes', title: 'b', createdAt: 1, updatedAt: 2, private: 'yes' },
    ] }))
    const loaded = await loadChats(root)
    expect(loaded[0].private).toBe(true)
    expect(loaded[1]).not.toHaveProperty('private')
    await saveChats(root, loaded)
    expect((await loadChats(root))[0].private).toBe(true)
  })

  it('quarantines an unparseable chats.json and starts empty', async () => {
    await fs.mkdir(path.join(root, BRAND.pinned.projectDirName), { recursive: true })
    await fs.writeFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), '{ definitely not json', 'utf-8')
    expect(await loadChats(root)).toStrictEqual([])
    // The broken content is preserved aside for recovery, not silently swallowed.
    const files = await fs.readdir(path.join(root, BRAND.pinned.projectDirName))
    expect(files.some((f) => f.startsWith('chats.json.corrupt-'))).toBe(true)
  })
})

describe('projectChatsStore — remote roots (through the runtime)', () => {
  const REMOTE_ROOT = 'cooperate-runtime://srv_abc/home/dev/project'
  const FILE = `/home/dev/project/${BRAND.pinned.projectDirName}/chats.json`
  const GITIGNORE = `/home/dev/project/${BRAND.pinned.projectDirName}/.gitignore`

  const chat: Chat = {
    id: 'c1',
    title: 'remote chat',
    createdAt: 1,
    updatedAt: 2,
  }

  beforeEach(() => { hostFiles.clear(); readFailure = null })
  afterEach(() => { readFailure = null })

  // A root's first read (even of an absent file) is what allows its first write.
  const read = (root = REMOTE_ROOT) => loadChats(root)

  it('T-U-23.1.03 a transport error on read rejects; absent gives []; corrupt gives []', async () => {
    readFailure = new Error('SSH connection lost')
    await expect(loadChats('cooperate-runtime://srv_t/home/dev/p')).rejects.toThrow('SSH connection lost')
    readFailure = null
    expect(await loadChats('cooperate-runtime://srv_t/home/dev/p')).toStrictEqual([]) // absent
    hostFiles.set('/home/dev/p/' + BRAND.pinned.projectDirName + '/chats.json', '{ not json')
    vi.mocked(log.warn).mockClear()
    expect(await loadChats('cooperate-runtime://srv_t/home/dev/p')).toStrictEqual([])
    // A corrupt file is logged, naming the file.
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('corrupt'), `/home/dev/p/${BRAND.pinned.projectDirName}/chats.json`)
  })

  it('T-U-23.1.04 never writes chats.json for a root whose list has not been read', async () => {
    const root = 'cooperate-runtime://srv_u/home/dev/q'
    await expect(saveChats(root, [chat])).rejects.toThrow()
    expect(hostFiles.size).toBe(0)
    readFailure = new Error('SSH connection lost')
    await expect(loadChats(root)).rejects.toThrow()
    await expect(saveChats(root, [chat])).rejects.toThrow()
    expect(hostFiles.size).toBe(0)
    readFailure = null
    await loadChats(root) // absent file: read succeeded, first chat may create the file
    await saveChats(root, [chat])
    expect(hostFiles.has(`/home/dev/q/${BRAND.pinned.projectDirName}/chats.json`)).toBe(true)
  })

  it('T-U-23.1.04 a window that has not read the list itself cannot replace the server\'s chats.json, even after main read it', async () => {
    const root = 'cooperate-runtime://srv_w/home/dev/w'
    const file = `/home/dev/w/${BRAND.pinned.projectDirName}/chats.json`
    const saved = Array.from({ length: 40 }, (_, i) => ({ id: `saved-${i}`, title: `Saved ${i}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1 }))
    hostFiles.set(file, JSON.stringify({ version: 1, chats: saved }))
    registerProjectChatsHandlers()
    const handler = (channel: string) => vi.mocked(ipcMain.handle).mock.calls.filter(([name]) => name === channel).at(-1)![1] as (...args: unknown[]) => Promise<unknown>
    const listeners: Record<string, (details?: unknown) => void> = {}
    const sender = { id: 7, once: (name: string, fn: () => void) => { listeners[name] = fn }, on: (name: string, fn: (details?: unknown) => void) => { listeners[name] = fn } }
    const event = { sender }

    // Main reads the root for its own purposes (agent overview, panel messages).
    expect(await loadChats(root)).toHaveLength(40)
    // The window's own load failed, so its list is just the new chat.
    readFailure = new Error('runtimeNotRegistered')
    await expect(handler(PROJECT_CHATS_LOAD)(event, root)).rejects.toThrow()
    readFailure = null
    await handler(PROJECT_CHATS_SAVE)(event, root, [chat])
    expect(JSON.parse(hostFiles.get(file)!).chats).toHaveLength(40)
    // With requireSuccess the refusal is reported.
    await expect(handler(PROJECT_CHATS_SAVE)(event, root, [chat], true)).rejects.toThrow()

    // Once the window read the list, its saves go through.
    expect(await handler(PROJECT_CHATS_LOAD)(event, root)).toHaveLength(40)
    await handler(PROJECT_CHATS_SAVE)(event, root, [...saved, chat])
    expect(JSON.parse(hostFiles.get(file)!).chats).toHaveLength(41)

    // A reload starts a page that read nothing: refused again until it reads.
    listeners['did-start-navigation']?.({ isMainFrame: true, isSameDocument: false })
    await handler(PROJECT_CHATS_SAVE)(event, root, [chat])
    expect(JSON.parse(hostFiles.get(file)!).chats).toHaveLength(41)
  })

  it('loads empty when the remote file is absent', async () => {
    expect(await loadChats(REMOTE_ROOT)).toStrictEqual([])
    expect(hostFiles.size).toBe(0) // load never writes
  })

  it('round-trips chats on the runtime host and seeds .gitignore once', async () => {
    await read()
    await saveChats(REMOTE_ROOT, [chat])
    expect(hostFiles.has(FILE)).toBe(true)
    expect(hostFiles.has(GITIGNORE)).toBe(true)
    expect(await loadChats(REMOTE_ROOT)).toStrictEqual([chat])

    // A hand-edited .gitignore is not clobbered by the next save.
    hostFiles.set(GITIGNORE, 'custom')
    await saveChats(REMOTE_ROOT, [chat])
    expect(hostFiles.get(GITIGNORE)).toBe('custom')
  })

  it('degrades a corrupt remote file to an empty list', async () => {
    hostFiles.set(FILE, '{ definitely not json')
    expect(await loadChats(REMOTE_ROOT)).toStrictEqual([])
  })
})

it('REQ-029 keeps worker-managed startup ownership when the chat is reloaded', async () => {
  const chat: Chat = { id: 'worker', title: 'Researcher', createdAt: 1, updatedAt: 1, lastMessageAt: 1, hostPanelId: 'physical', workerManaged: true, workerIdentity: { actorId: 'worker', displayName: 'Researcher', parentActorId: 'lead' } }
  await saveChats(root, [chat])
  expect(await loadChats(root)).toStrictEqual([chat])
})

describe('voice conversations (Voice Interface §7.5)', () => {
  const voiceChat = (id: string, patch: Partial<NonNullable<Chat['voice']>> = {}): Chat => ({
    id, title: id, createdAt: 1, updatedAt: 2, lastMessageAt: 40, sessionFile: `/tmp/${id}.jsonl`, model: { provider: 'google', model: 'gemini-3.6-flash' },
    voice: { model: { provider: 'google', id: 'gemini-3.6-flash' }, thinkingLevel: 'low', createdVia: 'key', lastActiveAt: 40, overviewAutoOpened: false, ...patch },
  })
  afterEach(() => setInterruptedDeriver(undefined))

  it('T-U-075 the voice record and the watched id round-trip through chats.json', async () => {
    const full = voiceChat('full', { thinkingLevel: null, createdVia: 'plus', seenFinishedAt: 50, overviewAutoOpened: true, summary: 'Added a Bugs child',
      interrupted: { at: 60, lastUserMessage: 'Add a bugs child' }, lastGuardedCall: { toolName: 'map_apply', argsHash: 'abc' }, lastOutcome: 'failed' })
    const chats: Chat[] = [voiceChat('plain'), full, { id: 'typed', title: 'typed', createdAt: 1, updatedAt: 1, lastMessageAt: 1 }]
    await saveChats(root, chats)
    await saveWatchedChatId(root, 'full')
    const stored = JSON.parse(await fs.readFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), 'utf-8'))
    expect(stored).toMatchObject({ version: 1, watchedChatId: 'full' })
    expect(stored.chats).toStrictEqual(chats)
    expect(await loadChats(root)).toStrictEqual(chats)
    expect(await loadWatchedChatId(root)).toBe('full')
    // The renderer saves the list whole and knows nothing of the watched id: it is carried across.
    await saveChats(root, [...chats, voiceChat('later')])
    expect(await loadWatchedChatId(root)).toBe('full')
    expect((await loadChats(root)).map(chat => chat.id)).toStrictEqual(['plain', 'full', 'typed', 'later'])
    // A typed chat stays a typed chat.
    expect((await loadChats(root))[2]).not.toHaveProperty('voice')
  })

  it('T-U-075 the watched id is forgotten when its chat is gone, and cleared on request', async () => {
    await saveChats(root, [voiceChat('a'), voiceChat('b')])
    await saveWatchedChatId(root, 'b')
    await saveChats(root, [voiceChat('a')])
    expect(JSON.parse(await fs.readFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), 'utf-8'))).not.toHaveProperty('watchedChatId')
    await saveWatchedChatId(root, 'a')
    await saveWatchedChatId(root, null)
    expect(await loadWatchedChatId(root)).toBeNull()
    const other = await fs.mkdtemp(path.join(tmpdir(), 'cate-chats-'))
    try { expect(await loadWatchedChatId(other)).toBeNull() } finally { await fs.rm(other, { recursive: true, force: true }) }
  })

  it('T-U-075 a hand-edited voice record degrades: bad fields fall back, an unusable record leaves a typed chat', async () => {
    await fs.mkdir(path.join(root, BRAND.pinned.projectDirName), { recursive: true })
    await fs.writeFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), JSON.stringify({ version: 1, watchedChatId: 'missing', chats: [
      { id: 'a', title: 'a', voice: { model: { provider: 'google', id: 'g' }, thinkingLevel: 'loud', createdVia: 'magic', lastActiveAt: 'soon', interrupted: { at: 'x' }, lastGuardedCall: { toolName: 1 }, lastOutcome: 'exploded' } },
      { id: 'b', title: 'b', voice: { model: { provider: 'google' } } },
      { id: 'c', title: 'c', voice: 'yes' },
    ] }))
    const chats = await loadChats(root)
    expect(chats[0].voice).toStrictEqual({ model: { provider: 'google', id: 'g' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false })
    expect(chats[1]).not.toHaveProperty('voice')
    expect(chats[2]).not.toHaveProperty('voice')
    expect(await loadWatchedChatId(root)).toBeNull()
  })

  it('T-U-23.1.45 a window save keeps a newer external voice selection', async () => {
    const chats = [voiceChat('a'), voiceChat('b')]
    await saveChats(root, chats)
    await saveWatchedChatId(root, 'a')
    const loaded = await loadChats(root)
    const file = path.join(root, BRAND.pinned.projectDirName, 'chats.json')
    await fs.writeFile(file, JSON.stringify({ version: 1, watchedChatId: 'b', chats }))
    await saveChats(root, loaded, {})
    expect(JSON.parse(await fs.readFile(file, 'utf-8')).watchedChatId).toBe('b')
    expect(await loadWatchedChatId(root)).toBe('b')
  })

  it('T-U-075 a retried selection stops overriding outside edits after it reaches disk', async () => {
    const chats = [voiceChat('a'), voiceChat('b')]
    await saveChats(root, chats)
    const file = path.join(root, BRAND.pinned.projectDirName, 'chats.json')
    const write = vi.spyOn(chatFiles, 'writeFile').mockRejectedValueOnce(new Error('offline'))
    try {
      await expect(saveWatchedChatId(root, 'a')).rejects.toThrow('offline')
    } finally {
      write.mockRestore()
    }
    await saveChats(root, chats, {})
    expect(JSON.parse(await fs.readFile(file, 'utf8')).watchedChatId).toBe('a')
    await fs.writeFile(file, JSON.stringify({ version: 1, watchedChatId: 'b', chats }))
    await saveChats(root, chats)
    expect(JSON.parse(await fs.readFile(file, 'utf8')).watchedChatId).toBe('b')
    expect(await loadWatchedChatId(root)).toBe('b')
  })

  it('T-U-075 a watched id selected during the archive merge survives the queued save', async () => {
    const chats = [voiceChat('a'), voiceChat('b')]
    await saveChats(root, chats)
    await saveWatchedChatId(root, 'a')
    let selected: Promise<void> | undefined
    const read = chatFiles.readFile
    const spy = vi.spyOn(chatFiles, 'readFile').mockImplementationOnce(file => {
      selected = saveWatchedChatId(root, 'b')
      return read(file)
    })
    try {
      await saveChats(root, chats, {})
      await selected
      const stored = JSON.parse(await fs.readFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), 'utf8'))
      expect(stored.watchedChatId).toBe('b')
    } finally {
      spy.mockRestore()
    }
  })

  it('T-U-075 a watched id saved straight after the list that creates its conversation is kept, and undoes no save', async () => {
    await saveChats(root, [voiceChat('a'), voiceChat('b')])
    await saveWatchedChatId(root, 'b')
    // ⌘⌃S, sent: the renderer saves the list with the new conversation, names
    // it watched, and saves the list again — without waiting in between.
    const created = [voiceChat('a'), voiceChat('b'), voiceChat('c')]
    const titled = created.map(chat => chat.id === 'c' ? { ...chat, title: 'Summarize the release notes' } : chat)
    await Promise.all([saveChats(root, created), saveWatchedChatId(root, 'c'), saveChats(root, titled)])
    const stored = JSON.parse(await fs.readFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), 'utf-8'))
    expect(stored.watchedChatId).toBe('c')
    expect(stored.chats).toStrictEqual(titled)
    expect(await loadWatchedChatId(root)).toBe('c')
  })

  it('T-U-097 a load applies the start-up derivation; saving the watched id does not persist a derived marker', async () => {
    await saveChats(root, [voiceChat('a')])
    setInterruptedDeriver(async (_root, chats) => chats.map(chat => ({ ...chat, voice: { ...chat.voice!, interrupted: { at: 9, lastUserMessage: 'cut off' } } })))
    expect((await loadChats(root))[0].voice?.interrupted).toStrictEqual({ at: 9, lastUserMessage: 'cut off' })
    await saveWatchedChatId(root, 'a')
    const stored = JSON.parse(await fs.readFile(path.join(root, BRAND.pinned.projectDirName, 'chats.json'), 'utf-8'))
    expect(stored.chats[0].voice).not.toHaveProperty('interrupted')
    expect(stored.watchedChatId).toBe('a')
  })

  // The marker used to be a synchronous read-modify-write beside the queue,
  // so a save already queued, built from the renderer's list, landed after it and dropped it.
  it('T-U-097 the quit marker survives a save queued before it and a save arriving during the quit', async () => {
    await saveChats(root, [voiceChat('working'), voiceChat('idle')])
    await saveWatchedChatId(root, 'working')
    const file = path.join(root, BRAND.pinned.projectDirName, 'chats.json')
    // The renderer's save is queued, not yet written, when the quit marks.
    const queued = saveChats(root, [{ ...voiceChat('working', { lastActiveAt: 50 }), title: 'renamed' }, voiceChat('idle'), voiceChat('new')])
    const marking = markInterruptedAtQuit([
      { rootPath: root, chatId: 'working', lastUserMessage: 'Add a bugs child' },
      { rootPath: 'cooperate-runtime://ssh-box/remote', chatId: 'remote', lastUserMessage: 'x' },
    ], markChatsAtQuit, 900)
    await Promise.all([queued, marking])
    let stored = JSON.parse(await fs.readFile(file, 'utf-8'))
    expect(stored.chats.map((chat: Chat) => chat.id)).toStrictEqual(['working', 'idle', 'new'])
    expect(stored.chats[0]).toMatchObject({ title: 'renamed', voice: { lastActiveAt: 50, interrupted: { at: 900, lastUserMessage: 'Add a bugs child' } } })
    expect(stored.chats[1].voice).not.toHaveProperty('interrupted')
    expect(stored.watchedChatId).toBe('working')
    // A save that lands later in the quit, from a list without the marker, keeps it.
    await saveChats(root, [voiceChat('working', { lastActiveAt: 60 }), voiceChat('idle')])
    stored = JSON.parse(await fs.readFile(file, 'utf-8'))
    expect(stored.chats[0].voice).toMatchObject({ lastActiveAt: 60, interrupted: { at: 900, lastUserMessage: 'Add a bugs child' } })
  })

  it('T-U-097 the quit marker on a root not yet read this run keeps the file\'s watched id', async () => {
    await fs.mkdir(path.join(root, BRAND.pinned.projectDirName), { recursive: true })
    const file = path.join(root, BRAND.pinned.projectDirName, 'chats.json')
    await fs.writeFile(file, JSON.stringify({ version: 1, watchedChatId: 'working', chats: [voiceChat('working')] }))
    await markInterruptedAtQuit([{ rootPath: root, chatId: 'working', lastUserMessage: 'q' }], markChatsAtQuit, 5)
    const stored = JSON.parse(await fs.readFile(file, 'utf-8'))
    expect(stored.watchedChatId).toBe('working')
    expect(stored.chats[0].voice.interrupted).toStrictEqual({ at: 5, lastUserMessage: 'q' })
  })
})

describe('T-U-20.1.03 project folder from the brand registry', () => {
  afterEach(() => { vi.doUnmock('../shared/brand'); vi.resetModules() })
  it('T-U-20.1.03 chats are written and read under the configured project folder, never .cooperate', async () => {
    vi.resetModules()
    vi.doMock('../shared/brand', () => swappedBrandModule())
    const store = await import('./projectChatsStore')
    const chat: Chat = { id: 'c1', title: 'swapped', createdAt: 1, updatedAt: 1, lastMessageAt: 1 }
    await store.saveChats(root, [chat])
    const stored = JSON.parse(await fs.readFile(path.join(root, SWAPPED_PINNED.projectDirName, 'chats.json'), 'utf-8'))
    expect(stored.chats).toStrictEqual([chat])
    await expect(fs.stat(path.join(root, '.cooperate'))).rejects.toThrow()
    expect(await store.loadChats(root)).toStrictEqual([chat])
  })
  it('T-U-20.1.03 a chats.json left in an old .cooperate folder is not read', async () => {
    vi.resetModules()
    vi.doMock('../shared/brand', () => swappedBrandModule())
    const store = await import('./projectChatsStore')
    await fs.mkdir(path.join(root, '.cooperate'), { recursive: true })
    await fs.writeFile(path.join(root, '.cooperate', 'chats.json'), JSON.stringify({ version: 1, chats: [{ id: 'old', title: 'old', createdAt: 1, updatedAt: 1 }] }), 'utf-8')
    expect(await store.loadChats(root)).toStrictEqual([])
  })
})


it('T-I-25.1.01 late renderer saves cannot erase a quick chat or undo its archive', async () => {
  const quick = baseChat('q', { quick: true, archivedAt: 4, sessionFile: '/synthetic/file.jsonl' })
  await saveChats(root,[quick])
  registerProjectChatsHandlers()
  const save = vi.mocked(ipcMain.handle).mock.calls.filter(([name]) => name === PROJECT_CHATS_SAVE).at(-1)![1] as (...args: unknown[]) => Promise<void>
  await save({sender:{id: 11}},root,[baseChat('ordinary')])
  expect((await loadChats(root)).find(c=>c.id === 'q')).toMatchObject(quick)
  await save({sender:{id: 11}},root,[baseChat('q',{ quick: true })])
  expect((await loadChats(root)).find(c=>c.id === 'q')).toMatchObject(quick)
})

it('waits for the remote folder to receive its scope before loading', async () => {
  const remote = 'cooperate-runtime://srv_w/home/dev/race'
  registration.waiting = remote
  registerProjectChatsHandlers()
  const handler = vi.mocked(ipcMain.handle).mock.calls.filter(([name]) => name === PROJECT_CHATS_LOAD).at(-1)![1]
  try {
    const request = handler({ sender: { id: 45, on: vi.fn(), once: vi.fn() } } as never, remote)
    const loaded = expect(request).resolves.toStrictEqual([])
    registration.waiting = ''
    registration.onFolder.mock.calls.at(-1)?.[0]({ rootPath: remote })
    await loaded
    expect(registration.onFolder).toHaveBeenCalled()
  } finally {
    registration.waiting = ''
  }
})

it('waits for local workspace registration when the first chat load races startup', async () => {
  registration.unsubscribe.mockClear()
  const chat = baseChat('v', { voice: { lastActiveAt: 5 } as Chat['voice'] })
  await saveChats(root, [chat])
  registerProjectChatsHandlers()
  const handler = vi.mocked(ipcMain.handle).mock.calls.filter(([name]) => name === PROJECT_CHATS_LOAD).at(-1)![1]
  registration.waiting = root
  try {
    const request = handler({} as never, root)
    const loaded = expect(request).resolves.toMatchObject([{ id: 'v' }])
    const opened = registration.onOpen.mock.calls.at(-1)?.[0]
    opened?.({ rootPath: root + '-other' })
    expect(registration.unsubscribe).not.toHaveBeenCalled()
    registration.waiting = ''
    opened?.({ rootPath: root })
    await loaded
    expect(registration.unsubscribe).toHaveBeenCalledOnce()
  } finally {
    registration.waiting = ''
  }
})

const baseChat = (id: string, extra: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, ...extra })
it.each([true, false])('T-U-25.1.04 a stale window cannot reverse archived=%s', async archived => {
  const old = baseChat('a', archived ? {} : { archivedAt: 8 })
  await saveChats(root, [baseChat('a', archived ? { archivedAt: 10 } : {})])
  await saveChats(root, [{ ...old, title: 'Renamed' }], {})
  const [saved] = await loadChats(root)
  expect(saved.title).toBe('Renamed')
  expect(saved.archivedAt).toBe(archived ? 10 : undefined)
})

const driver = () => ({ isAttachedChatBusy: (key: string) => key.endsWith(':leaf'), dispose: vi.fn(async () => {}) })
it('T-U-25.1.02 validates archive times, T-U-25.1.04 older writers preserve unknown fields', async () => {
  const chat = baseChat('a', { archivedAt: 123 })
  await saveChats(root, [chat, baseChat('b', { archivedAt: 'bad' as never })])
  const [a,b] = await loadChats(root)
  expect(a.archivedAt).toBe(123)
  expect(b.archivedAt).toBeUndefined()
  await saveChats(root, [{ ...a, futureMark: 22 } as Chat])
  await saveChats(root, [a])
  expect(await loadChats(root)).toMatchObject([{ archivedAt: 123, futureMark: 22 }])
})

it('T-I-25.1.11 T-I-25.1.12 T-I-25.1.13 refuses busy descendants, stops before archive, restores without removing files', async () => {
  const worker = (id: string, parentActorId: string) => baseChat(id, { workerManaged: true, workerIdentity: { actorId: id, displayName: id, parentActorId } })
  const files = ['agent/sessions/test.jsonl', 'slides/head/cover.png', 'frames/head/first.png'].map(f => path.join(root,'.cooperate',f))
  for (const f of files) { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f,'sample') }
  await saveChats(root, [baseChat('head', { sessionFile: files[0] }), worker('branch','cate-agent:w:cate-direct:head'), worker('leaf','branch'), baseChat('other')])
  const archive = await import('./chatArchive')
  const manager = driver()
  const change = (mode: 'archive' | 'restore', stop = false) => archive.changeChatArchive(manager, 'w', root, 'head', mode, stop)
  expect(await change('archive')).toStrictEqual({ ok: false, code: 'working', workers: 1 })
  expect(manager.dispose).not.toHaveBeenCalled()
  expect((await loadChats(root)).some(c => c.archivedAt)).toBe(false)
  manager.dispose.mockImplementation(async () => { expect((await loadChats(root)).some(c => c.archivedAt)).toBe(false) })
  expect(await change('archive', true)).toMatchObject({ ok: true, workers: 2 })
  expect(capture).toHaveBeenCalledWith(expect.objectContaining({kind:'chat.archive',data:{reason:'person',workers:2}}))
  expect(manager.dispose).toHaveBeenCalledTimes(3)
  expect((await loadChats(root)).map(c => !!c.archivedAt)).toStrictEqual([true,true,true,false])
  for (const f of files) expect(await fs.readFile(f, 'utf8')).toBe('sample')
  expect(await change('restore')).toMatchObject({ ok: true, workers: 2 })
  expect(capture).toHaveBeenCalledWith(expect.objectContaining({kind:'chat.restore',data:{workers:2}}))
  expect((await loadChats(root)).some(c => c.archivedAt)).toBe(false)
})
it('T-U-25.1.03 refuses quick chat restore', async () => {
  await saveChats(root,[baseChat('q',{ quick: true, archivedAt: 1 })])
  const archive = await import('./chatArchive')
  expect(await archive.changeChatArchive(driver(),'w',root,'q','restore')).toMatchObject({ code: 'quick-chat' })
})

it('T-I-25.1.39 archive, restore and deletion leave reads available by source and time', async () => {
  const { provenance } = await import('../runtime/provenance')
  const { changeChatArchive } = await import('./chatArchive')
  const validate = async (file:string) => file
  await saveChats(root,[baseChat('orbit')])
  const record = {
    v:1,id:'prv_a',at:new Date().toISOString(),type:'used',source:{kind:'file',path:'orbit.md'},agent:'agent',
    chat:{id:'orbit',link:'cooperate:chat/orbit/a',transcript:'orbit.jsonl',private:false},
    activity:{tool:'read',turn:'u',entryId:'a',toolCallId:'call',model:'faux'},
  } as const
  await provenance(root,{append:record},validate)
  for (const mode of ['archive','restore'] as const) {
    expect(await changeChatArchive(driver(),'w',root,'orbit',mode)).toMatchObject({ok:true})
    expect(await provenance(root,{list:{chat:'orbit'}},validate)).toStrictEqual([record])
  }
  await saveChats(root,[])
  expect(await loadChats(root)).toStrictEqual([])
  expect(await provenance(root,{list:{source:record.source,from:record.at}},validate)).toStrictEqual([record])
})

it('INV-01 local chat saves and loads use the scoped runtime', async () => {
  const write = vi.spyOn(chatFiles,'writeFile')
  const read = vi.spyOn(chatFiles,'readFile')
  try {
    await saveChats(root,[baseChat('local')])
    await loadChats(root)
    const file = path.join(root,'.cooperate','chats.json')
    expect(write).toHaveBeenCalledWith(file,expect.any(String),expect.objectContaining({scopeId:'ws-remote'}))
    expect(read).toHaveBeenCalledWith(file,expect.objectContaining({scopeId:'ws-remote'}))
  } finally { write.mockRestore(); read.mockRestore() }
})

it('keeps saved chat views and timeline eligibility, discarding malformed choices and quick chat flags', async () => {
  const base = { title: 'Chat', createdAt: 1, updatedAt: 1, lastMessageAt: 1 }
  const valid: Chat = { ...base, id: 'one', view: { details: 'shown', width: 'wide' }, timeline: true }
  const full: Chat = { ...base, id: 'four', view: { details: 'hidden', width: 'full' } }
  const invalid = { ...base, id: 'two', view: { details: 'bad', width: 'medium' }, timeline: false }
  await saveChats(root, [valid, full, invalid as unknown as Chat, { ...base, id: 'three', quick: true, timeline: true }])
  expect(await loadChats(root)).toStrictEqual([valid, full, { ...base, id: 'two' }, { ...base, id: 'three', quick: true }])
})

it('T-I-26.1.09,22 excludes quick, helper and voice, retains on archive and removes only deleted timelines',async()=>{
  const base: Chat={id:'typed',title:'chat',createdAt:1,updatedAt:2,timeline:true}
  const chats: Chat[]=[base,{...base,id:'quick',quick:true},{...base,id:'worker',workerManaged:true},
    {...base,id:'voice',voice:{model:{provider:'fake',id:'fake'},thinkingLevel:null,createdVia:'key',lastActiveAt:1,overviewAutoOpened:false}}]
  await saveChats(root,chats)
  expect((await loadChats(root)).filter(c=>c.timeline).map(c=>c.id)).toStrictEqual(['typed'])
  const file=path.join(root,BRAND.pinned.projectDirName,'timelines','typed.json')
  await chatFiles.writeFile(file,'{}')
  await saveChats(root,[{...base,archivedAt:10}])
  expect(await chatFiles.readFile(file)).toBe('{}')
  await saveChats(root,[])
  await expect(chatFiles.readFile(file)).rejects.toMatchObject({code:'ENOENT'})
})

// Requirement: REQ-003 AC8: Archive, Undo and Restore shall update the family and journal locally and through the server.
test('T-I-25.2.04 archives and restores a family from the workspace and a joined screen', async () => {
  const { createScreenServices } = await import('./serve/chatsServed')
  const manager = driver()
  registerProjectChatsHandlers(manager)
  const local = vi.mocked(ipcMain, true).handle.mock.calls.find(([name]) => name === 'project:chatArchive')?.[1]
  expect(local).toBeDefined()
  const screen = createScreenServices({ screenId: 'test', slot: 1, name: 'Test', kind: 'computer', folder: root }, {
    workspaceFor: async () => ({ id: 'ws-remote', rootPath: root }),
    chats: manager as unknown as Parameters<typeof createScreenServices>[1]['chats'],
  })
  try {
    await saveChats(root, [baseChat('head'), baseChat('helper', { workerManaged: true,
      workerIdentity: { actorId: 'helper', displayName: 'Helper', parentActorId: 'cate-agent:ws-remote:cate-direct:head' } })])
    async function transition(joined: boolean, mode: 'archive' | 'restore') {
      capture.mockClear()
      const result = joined ? await screen.call('chat', mode, ['head'])
        : await local!({} as Electron.IpcMainInvokeEvent, root, 'head', mode)
      expect(result).toMatchObject(joined ? { ok: true, value: { ok: true, workers: 1 } } : { ok: true, workers: 1 })
      const archived = mode === 'archive'
      const family = await loadChats(root)
      expect(family.map(c => !!c.archivedAt)).toStrictEqual([archived, archived])
      expect(capture).toHaveBeenCalledWith(expect.objectContaining({ kind: 'chat.' + mode, data: expect.objectContaining({ workers: 1 }) }))
    }
    async function undoThenRestore(joined: boolean) {
      await transition(joined, 'archive')
      await transition(joined, 'restore')
      await transition(joined, 'archive')
      await transition(joined, 'restore')
    }
    await undoThenRestore(false)
    await undoThenRestore(true)
  } finally { screen.release?.() }
})

// Requirement: REQ-015 AC3: A refused window save shall not become the source of the next watched-chat update.
test('T-U-963 changing the watched chat after a failed read keeps the saved host', async () => {
  const remote = 'cooperate-runtime://srv_watch/home/dev/kept'
  const original = { id: 'held', hostPanelId: 'agent', title: 'Saved', createdAt: 1, updatedAt: 2 }
  await loadChats(remote)
  await saveChats(remote, [original])
  readFailure = new Error('offline')
  await expect(saveChats(remote, [{ ...original, hostPanelId: undefined }], {})).rejects.toThrow('offline')
  readFailure = null
  await saveWatchedChatId(remote, null)
  expect((await loadChats(remote))[0].hostPanelId).toBe('agent')
})

// Requirement: REQ-015 AC6: A transient read refusal shall protect the stored list.
test('T-U-969 the final registry read fails before a write',async()=>{
  const remote='cooperate-runtime://srv_fault/home/dev/read'
  const file='/home/dev/read/'+BRAND.pinned.projectDirName+'/chats.json'
  const content=JSON.stringify({version:1,chats:[{id:'a',title:'Alpha',createdAt:1,updatedAt:1}]})
  hostFiles.set(file,content)
  await loadChats(remote)
  try{
    readFailure=new Error('offline')
    await expect(saveChats(remote,[])).rejects.toThrow()
  }finally{readFailure=null}
  expect(hostFiles.get(file)).toBe(content)
})
// Requirement: REQ-015 AC6: A parse failure shall not authorize an empty replacement.
test('T-U-970 retain a corrupt remote registry for recovery',async()=>{
  const remote='cooperate-runtime://srv_fault/home/dev/broken'
  const file='/home/dev/broken/'+BRAND.pinned.projectDirName+'/chats.json'
  hostFiles.set(file,'{')
  await loadChats(remote)
  await expect(saveChats(remote,[])).rejects.toThrow()
  expect(hostFiles.get(file)).toBe('{')
})

// Requirement: REQ-015 AC2: A Voice selection shall carry forward an owner-side repair made after a list save.
test('T-U-977 selecting a watched chat cannot undo recovery after reopening',async()=>{
  const saved={id:'owner',title:'Topic',createdAt:1,updatedAt:2,sessionFile:path.join(root,'before.jsonl')}
  await saveChats(root,[saved])
  const file=path.join(root,BRAND.pinned.projectDirName,'chats.json')
  const record=JSON.parse(await fs.readFile(file,'utf8'))
  record.chats[0].sessionFile='after.jsonl'
  await fs.writeFile(file,JSON.stringify(record))
  await loadChats(root)
  await saveWatchedChatId(root,null)
  expect((await loadChats(root))[0].sessionFile).toBe(path.join(root,'after.jsonl'))
})

async function reopenAfterRepair() {
  const previous = path.join(root, 'before.jsonl')
  await saveChats(root, [{ id: 'owner', title: 'Topic', createdAt: 1, updatedAt: 2, sessionFile: previous }])
  const file = path.join(root, BRAND.pinned.projectDirName, 'chats.json')
  const record = JSON.parse(await fs.readFile(file, 'utf8'))
  record.chats[0].sessionFile = 'after.jsonl'
  await fs.writeFile(file, JSON.stringify(record))
  await loadChats(root)
  return previous
}

// Requirement: REQ-015 AC2: Quit must retain session repairs made since the last save.
test('T-U-978 marking a chat at quit retains the recovered path', async () => {
  await reopenAfterRepair()
  await markChatsAtQuit(root, chats => chats.map(chat => ({ ...chat, updatedAt: 3 })))
  expect((await loadChats(root))[0]).toMatchObject({ updatedAt: 3, sessionFile: path.join(root, 'after.jsonl') })
})

// Requirement: REQ-015 AC2: Reject edits to a session that has been replaced.
test('T-U-979 a cut based on the old path cannot replace recovered history', async () => {
  const previous = await reopenAfterRepair()
  await expect(replaceProjectChatHistory(root, 'owner', previous, path.join(root, 'cut.jsonl'))).resolves.toBe(false)
  expect((await loadChats(root))[0].sessionFile).toBe(path.join(root, 'after.jsonl'))
})
