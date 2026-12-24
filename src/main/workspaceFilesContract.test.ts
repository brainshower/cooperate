// Phase 23 Remote Connection, REQ-020 AC5 / INV-12 (Test Plan T-U-23.1.37, T-U-23.1.45).
// Workspace files as written by another release in the contract range load
// without loss, and saving them again keeps what this release doesn't know.
// Temp directories only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { tmpdir } from 'os'
import { BRAND } from '../shared/brand'
import { PROJECT_STATE_SAVE, PROJECT_STATE_LOAD } from '../shared/ipc-channels'
import type { ProjectWorkspaceFile, ProjectSessionFile, Chat } from '../shared/types'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
}))
vi.mock('./logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('./projectStateGitignore', () => ({ ensureCateGitignore: vi.fn(async () => {}), CATE_GITIGNORE_CONTENT: '*\n' }))
vi.mock('./projectLock', () => ({ holdsProjectLock: () => true, acquireProjectLock: () => true }))

// The remote branch's runtime file API, backed by a temp dir.
let hostRoot: string
vi.mock('./workspaceManager', () => ({ workspaceUsingRoot: (rootPath: string) => ({ id: 'ws-remote', rootPath }) }))
import { chatFiles } from '../test/chatFiles'
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    resolve: (id:string) => ({
      file: id === 'local' ? chatFiles : {
        readFile: (p: string) => fs.readFile(path.join(hostRoot, p), 'utf-8'),
        async writeFile(p: string, content: string) {
          await fs.mkdir(path.dirname(path.join(hostRoot, p)), { recursive: true })
          await fs.writeFile(path.join(hostRoot, p), content, 'utf-8')
        },
        async stat(p: string) {
          const st = await fs.stat(path.join(hostRoot, p))
          return { isDirectory: st.isDirectory(), isFile: st.isFile() }
        },
      },
    }),
  },
}))

import { registerProjectStateHandlers } from './projectWorkspaceStore'
import { loadChats, saveChats } from './projectChatsStore'
import { chatsFile } from './newerReleaseFiles.test-support'
import { makeTestTemp, testTempFolder } from '../test/testTempFolder'

const DIR = BRAND.pinned.projectDirName
const REMOTE = 'cooperate-runtime://srv1/remote/proj'

type Json = Record<string, any>  

const node = (id: string, extra: Json = {}): Json => ({
  id, origin: { x: 0, y: 0 }, size: { width: 10, height: 10 }, zOrder: 0, creationIndex: 0,
  dockLayout: { type: 'tabs', id: `s-${id}`, panelIds: [id], activeIndex: 0 }, ...extra,
})

// As another release in the range wrote it: fields this release has no name for,
// at the top and nested inside panels, canvases and nodes.
const otherReleaseWorkspace = (): Json => ({
  version: 1, name: 'Shared', color: '#fff', futureTopLevel: { a: 1 },
  dockState: { zones: {
    left: { position: 'left', visible: true, size: 200, layout: null, futureZoneField: 'keep-left' },
    right: { position: 'right', visible: false, size: 200, layout: null },
    bottom: { position: 'bottom', visible: false, size: 200, layout: null },
    center: { position: 'center', visible: true, size: 0, layout: { type: 'tabs', id: 'st', panelIds: ['cv'], activeIndex: 0, futureStackField: 'keep-st' } },
  } },
  panels: {
    p1: { type: 'editor', title: 'a.ts', filePath: 'a.ts', futurePanelField: 'keep-p1' },
    b1: { type: 'browser', title: 'Web', activeTabId: 't1', tabs: [{ id: 't1', url: 'https://example.test', title: 'Ex', futureTabField: 'keep-t1' }] },
    p2: { type: 'editor', title: 'b.ts', filePath: 'b.ts', futurePanelField: 'gone-with-p2' },
  },
  canvases: {
    cv: {
      id: 'cv', zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, futureCanvasField: [1, 2],
      canvasNodes: { n1: node('n1', { futureNodeField: 'keep-n1' }), n2: node('n2', { futureNodeField: 'gone-with-n2' }) },
    },
  },
})
const otherReleaseSession = (): Json => ({
  version: 1, workspaceId: 'w1', futureSessionTop: true,
  panels: {
    p1: { panelId: 'p1', workingDirectory: '/old', unsavedContent: 'x', futureSessionPanel: 'keep',
      agentSession: { agentId: 'claude-code', sessionId: 's1', cwd: '/old', futureAgentSessionField: 'keep-s1' } },
    p2: { panelId: 'p2', futureSessionPanel: 'gone' },
  },
})

/** What this release's renderer sends: its own rebuild, with no unknown fields; a changed name and cwd; n2/p2 deleted; the known `unsavedContent` removed. */
const rebuiltWorkspace = (): ProjectWorkspaceFile => ({
  version: 1, name: 'Renamed', color: '#fff',
  dockState: { zones: {
    left: { position: 'left', visible: true, size: 200, layout: null },
    right: { position: 'right', visible: false, size: 200, layout: null },
    bottom: { position: 'bottom', visible: false, size: 200, layout: null },
    center: { position: 'center', visible: true, size: 0, layout: { type: 'tabs', id: 'st', panelIds: ['cv'], activeIndex: 0 } },
  } },
  panels: { p1: { type: 'editor', title: 'a.ts', filePath: 'a.ts' }, b1: { type: 'browser', title: 'Web', activeTabId: 't1', tabs: [{ id: 't1', url: 'https://example.test', title: 'Ex' }] } },
  canvases: { cv: { id: 'cv', zoomLevel: 2, viewportOffset: { x: 0, y: 0 }, canvasNodes: { n1: node('n1') as never } } },
})
const rebuiltSession = (): ProjectSessionFile => ({
  version: 1, workspaceId: 'w1', panels: { p1: { panelId: 'p1', workingDirectory: '/new', agentSession: { agentId: 'claude-code', sessionId: 's1', cwd: '/old' } } },
})

const save = (root: string, ws: ProjectWorkspaceFile, s: ProjectSessionFile) =>
  handlers.get(PROJECT_STATE_SAVE)!(null, root, ws, s) as Promise<void>
const load = (root: string) => handlers.get(PROJECT_STATE_LOAD)!(null, root) as Promise<{ workspace: Json; session: Json | null } | null>

let localRoot: string
beforeEach(async () => {
  handlers.clear()
  localRoot = makeTestTemp('wfc-')
  hostRoot = await fs.mkdtemp(path.join(testTempFolder(), 'wfc-host-'))
  registerProjectStateHandlers()
})
afterEach(async () => {
  await fs.rm(localRoot, { recursive: true, force: true })
  await fs.rm(hostRoot, { recursive: true, force: true })
})

const readJson = async (file: string): Promise<Json> => JSON.parse(await fs.readFile(file, 'utf-8'))

describe('T-U-23.1.37 workspace.json and session.json (INV-12)', () => {
  const cases: Array<{ kind: string; root: () => string; dir: () => string }> = [
    { kind: 'local', root: () => localRoot, dir: () => path.join(localRoot, DIR) },
    { kind: 'remote', root: () => REMOTE, dir: () => path.join(hostRoot, 'remote/proj', DIR) },
  ]
  for (const { kind, root, dir } of cases) {
    describe(kind, () => {
      beforeEach(async () => {
        await fs.mkdir(dir(), { recursive: true })
        await fs.writeFile(path.join(dir(), 'workspace.json'), JSON.stringify(otherReleaseWorkspace()))
        await fs.writeFile(path.join(dir(), 'session.json'), JSON.stringify(otherReleaseSession()))
      })

      it('T-U-23.1.37 loads a file from another release without loss', async () => {
        const loaded = await load(root())
        expect(loaded!.workspace).toStrictEqual(otherReleaseWorkspace())
        expect(loaded!.session).toStrictEqual(otherReleaseSession())
      })

      it('T-U-23.1.37 keeps unknown top-level and nested fields on save, and still updates known ones', async () => {
        await save(root(), rebuiltWorkspace(), rebuiltSession())
        const ws = await readJson(path.join(dir(), 'workspace.json'))
        expect(ws.futureTopLevel).toStrictEqual({ a: 1 })
        expect(ws.panels.p1.futurePanelField).toBe('keep-p1')
        expect(ws.canvases.cv.futureCanvasField).toStrictEqual([1, 2])
        expect(ws.canvases.cv.canvasNodes.n1.futureNodeField).toBe('keep-n1')
        expect(ws.panels.b1.tabs[0].futureTabField).toBe('keep-t1')
        expect(ws.dockState.zones.left.futureZoneField).toBe('keep-left')
        expect(ws.dockState.zones.center.layout.futureStackField).toBe('keep-st')
        expect(ws.name).toBe('Renamed')
        expect(ws.canvases.cv.zoomLevel).toBe(2)
        const sess = await readJson(path.join(dir(), 'session.json'))
        expect(sess.futureSessionTop).toBe(true)
        expect(sess.panels.p1.futureSessionPanel).toBe('keep')
        expect(sess.panels.p1.agentSession.futureAgentSessionField).toBe('keep-s1')
        expect(sess.panels.p1.workingDirectory).toBe('/new')
      })

      it('T-U-23.1.37 removes what the save removed: deleted items, and a known field taken away', async () => {
        await save(root(), rebuiltWorkspace(), rebuiltSession())
        const ws = await readJson(path.join(dir(), 'workspace.json'))
        expect(Object.keys(ws.canvases.cv.canvasNodes)).toStrictEqual(['n1'])
        expect(Object.keys(ws.panels)).toStrictEqual(['p1', 'b1'])
        const sess = await readJson(path.join(dir(), 'session.json'))
        expect(Object.keys(sess.panels)).toStrictEqual(['p1'])
        expect(sess.panels.p1).not.toHaveProperty('unsavedContent')
        expect(JSON.stringify(ws)).not.toContain('gone-with')
      })

      it('T-U-23.1.37 keeps them through repeated saves', async () => {
        await save(root(), rebuiltWorkspace(), rebuiltSession())
        await save(root(), rebuiltWorkspace(), rebuiltSession())
        expect((await readJson(path.join(dir(), 'workspace.json'))).canvases.cv.canvasNodes.n1.futureNodeField).toBe('keep-n1')
      })

      it('T-U-23.1.37 writes a first save with nothing on disk as the renderer sent it', async () => {
        await fs.rm(dir(), { recursive: true, force: true })
        await save(root(), rebuiltWorkspace(), rebuiltSession())
        await expect(readJson(path.join(dir(), 'workspace.json'))).resolves.toStrictEqual(rebuiltWorkspace())
      })

      it('T-U-23.1.37 ignores an unreadable file on disk instead of failing the save', async () => {
        await fs.writeFile(path.join(dir(), 'session.json'), '{ not json')
        await save(root(), rebuiltWorkspace(), rebuiltSession())
        await expect(readJson(path.join(dir(), 'session.json'))).resolves.toStrictEqual(rebuiltSession())
      })
    })
  }
})

describe('T-U-23.1.37 chats.json (INV-12)', () => {
  const otherReleaseChats = (): Json => ({
    version: 1, futureFileField: { x: 1 }, watchedChatId: 'c1',
    chats: [
      { id: 'c1', title: 'One', createdAt: 1, updatedAt: 2, lastMessageAt: 3, futureChatField: 'keep',
        model: { provider: 'p', model: 'm', futureModelField: 'keep-model' },
        voice: { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 1, overviewAutoOpened: false, futureVoiceField: 7 } },
      { id: 'c2', title: 'Two', createdAt: 1, updatedAt: 2, lastMessageAt: 3, futureChatField: 'gone' },
    ],
  })

  for (const [kind, root, file] of [
    ['local', () => localRoot, () => path.join(localRoot, DIR, 'chats.json')],
    ['remote', () => REMOTE, () => path.join(hostRoot, 'remote/proj', DIR, 'chats.json')],
  ] as const) {
    describe(kind, () => {
      beforeEach(async () => {
        await fs.mkdir(path.dirname(file()), { recursive: true })
        await fs.writeFile(file(), JSON.stringify(otherReleaseChats()))
      })

      it('T-U-23.1.37 loads a chat from another release without loss', async () => {
        const chats = await loadChats(root())
        expect(chats.map((c) => c.id)).toStrictEqual(['c1', 'c2'])
        expect(chats[0]).toMatchObject({ title: 'One', futureChatField: 'keep', model: { futureModelField: 'keep-model' }, voice: { futureVoiceField: 7 } })
      })

      it('T-U-23.1.37 keeps unknown file, chat, model and voice fields on save; known edits apply; a deleted chat stays deleted', async () => {
        const chats = await loadChats(root())
        const kept: Chat = { ...chats[0], title: 'Renamed' } // the renderer spreads the chat it was given
        await saveChats(root(), [kept])
        const saved = await readJson(file())
        expect(saved.futureFileField).toStrictEqual({ x: 1 })
        expect(saved.watchedChatId).toBe('c1')
        expect(saved.chats).toHaveLength(1)
        expect(saved.chats[0]).toMatchObject({ title: 'Renamed', futureChatField: 'keep', model: { futureModelField: 'keep-model' }, voice: { futureVoiceField: 7 } })
        expect(JSON.stringify(saved)).not.toContain('gone')
      })

      it('T-U-23.1.37 drops a known field that is invalid instead of carrying it', async () => {
        const raw = otherReleaseChats()
        raw.chats[0].goal = 42
        await fs.writeFile(file(), JSON.stringify(raw))
        const chats = await loadChats(root())
        expect(chats[0]).not.toHaveProperty('goal')
      })
    })
  }
})

describe('T-U-23.1.45 chats.json: unknown fields kept inside a chat\'s model, worker identity and voice record (INV-12)', () => {
  for (const [kind, root, file] of [
    ['local', () => localRoot, () => path.join(localRoot, DIR, 'chats.json')],
    ['remote', () => REMOTE, () => path.join(hostRoot, 'remote/proj', DIR, 'chats.json')],
  ] as const) {
    describe(kind, () => {
      const write = async (value: Json) => {
        await fs.mkdir(path.dirname(file()), { recursive: true })
        await fs.writeFile(file(), JSON.stringify(value))
      }
      const byId = (chats: Json[], id: string): Json => chats.find(chat => chat.id === id)!

      it('T-U-23.1.45 load keeps every nested field: the model\'s known endpoint and method and its unknown fields, the worker identity\'s, the voice model\'s, interruption\'s and guarded call\'s', async () => {
        await write(chatsFile(true))
        const chats = await loadChats(root()) as unknown as Json[]
        expect(byId(chats, 'typed').model).toStrictEqual({ provider: 'custom-1', model: 'm-1', method: 'custom', endpointName: 'Lab', 'future_typed-model': 'at-typed-model' })
        expect(byId(chats, 'worker').workerIdentity['future_worker-identity']).toBe('at-worker-identity')
        const voice = byId(chats, 'voice').voice
        expect(voice.model['future_voice-model']).toBe('at-voice-model')
        expect(voice.interrupted['future_voice-interrupted']).toBe('at-voice-interrupted')
        expect(voice.lastGuardedCall['future_voice-guarded']).toBe('at-voice-guarded')
      })

      it('T-U-23.1.45 a list rebuilt with no unknown fields saved over a newer release\'s file keeps all of them', async () => {
        await write(chatsFile(true))
        await loadChats(root())
        await saveChats(root(), chatsFile(false).chats as Chat[])
        await expect(readJson(file())).resolves.toStrictEqual(chatsFile(true))
      })

      it('T-U-23.1.45 another model carries nothing from the one it replaced; the same model with a new method keeps its fields', async () => {
        await write(chatsFile(true))
        await loadChats(root())
        const chats = chatsFile(false).chats as Json[]
        byId(chats, 'typed').model = { provider: 'other', model: 'm-2' }
        byId(chats, 'worker').model = { provider: 'custom-1', model: 'm-1', method: 'api_key' }
        byId(chats, 'voice').voice.model = { provider: 'p', id: 'v-2' }
        await saveChats(root(), chats as Chat[])
        const saved = (await readJson(file())).chats as Json[]
        expect(byId(saved, 'typed').model).toStrictEqual({ provider: 'other', model: 'm-2' })
        expect(byId(saved, 'worker').model).toStrictEqual({ provider: 'custom-1', model: 'm-1', method: 'api_key', 'future_worker-model': 'at-worker-model' })
        expect(byId(saved, 'voice').voice.model).toStrictEqual({ provider: 'p', id: 'v-2' })
      })

      it('T-U-23.1.45 a removed chat is not brought back; a known nested field the save left out stays out', async () => {
        await write(chatsFile(true))
        await loadChats(root())
        const chats = (chatsFile(false).chats as Json[]).filter(chat => chat.id !== 'worker')
        delete byId(chats, 'voice').voice.interrupted
        delete byId(chats, 'typed').model.endpointName
        await saveChats(root(), chats as Chat[])
        const saved = await readJson(file())
        expect(saved.chats.map((chat: Json) => chat.id)).toStrictEqual(['typed', 'voice'])
        expect(JSON.stringify(saved)).not.toContain('at-worker')
        expect(byId(saved.chats, 'voice').voice).not.toHaveProperty('interrupted')
        expect(byId(saved.chats, 'typed').model).not.toHaveProperty('endpointName')
        expect(byId(saved.chats, 'voice').voice['future_voice']).toBe('at-voice')
      })

      it('T-U-23.1.45 invalid nested values are dropped on load, not carried; retired chat fields are not carried on save', async () => {
        const raw = chatsFile(true)
        raw.chats[0].model.method = 'telepathy'
        raw.chats[0].model.endpointName = 7
        raw.chats[1].model = { provider: 'no-model-name' }
        raw.chats[2].messages = [{ role: 'user' }]
        raw.chats[2].run = { status: 'old' }
        await write(raw)
        const chats = await loadChats(root()) as unknown as Json[]
        expect(byId(chats, 'typed').model).not.toHaveProperty('method')
        expect(byId(chats, 'typed').model).not.toHaveProperty('endpointName')
        expect(byId(chats, 'worker')).not.toHaveProperty('model')
        await saveChats(root(), chatsFile(false).chats as Chat[])
        const saved = await readJson(file())
        expect(byId(saved.chats, 'voice')).not.toHaveProperty('messages')
        expect(byId(saved.chats, 'voice')).not.toHaveProperty('run')
      })

      it('T-U-23.1.45 a chat\'s unknown field takes the file\'s value over the copy the renderer kept from an earlier load', async () => {
        await write(chatsFile(true))
        const loaded = await loadChats(root()) as unknown as Json[]
        // Another release changes its own field after this release loaded the list.
        const newer = chatsFile(true)
        newer.chats[0]['future_chat-typed'] = 'changed-by-the-newer-release'
        newer.chats[0].model['future_typed-model'] = 'changed-too'
        await write(newer)
        await saveChats(root(), loaded as unknown as Chat[])
        const saved = byId((await readJson(file())).chats, 'typed')
        expect(saved['future_chat-typed']).toBe('changed-by-the-newer-release')
        expect(saved.model['future_typed-model']).toBe('changed-too')
      })

      it('T-U-23.1.45 nothing is carried when the file is unreadable at save time', async () => {
        await write(chatsFile(true))
        await loadChats(root())
        await fs.writeFile(file(), '{ not json')
        await saveChats(root(), chatsFile(false).chats as Chat[])
        const saved = await readJson(file())
        expect(JSON.stringify(saved)).not.toContain('future_')
        expect(saved.chats).toHaveLength(3)
      })
    })
  }
})
