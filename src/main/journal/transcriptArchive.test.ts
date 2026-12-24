// Test Plans: optimization-capture §4.2.10, provenance-foundations §4.1.1, provenance-foundations §4.2.4, provenance-foundations §4.4.6
import fs from 'node:fs/promises'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os, { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { Runtime } from '../runtime/types'
import type { TranscriptArchiveRequest } from './transcriptArchive'

// Exercise pane, window, quit, recovery and Delete paths with the local file
// runtime and real daemon capabilities over the wire for a loopback remote. Capture
// goes to a real JournalWriter.
const fixture = vi.hoisted(() => ({
  userData: '', project: '', runtime: undefined as Runtime | undefined, capture: false,
  writer: undefined as undefined | { archiveTranscript(request: TranscriptArchiveRequest): Promise<void> },
  handle: vi.fn(),
}))
vi.mock('electron', () => ({
  app: { getPath: () => fixture.userData }, ipcMain: { handle: fixture.handle }, dialog: { showMessageBox: vi.fn() },
}))
vi.mock('./captureRuntime', () => ({
  optimizationCaptureActive: () => fixture.capture,
  archiveJournalTranscript: (request: TranscriptArchiveRequest) => fixture.writer?.archiveTranscript(request),
  recordJournalEvent: vi.fn(),
}))
vi.mock('../serve/joinedServer', () => ({ joinedServeFor: () => null }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [] }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: fixture.project }), setWorkspaceAttachedChatLifecycle: () => {} }))
vi.mock('../workspaceFileRuntime', () => ({ workspaceFileRuntime: () => ({ path: fixture.project, runtime: fixture.runtime, workspaceId: 'workspace-fixture' }) }))
vi.mock('../windowRegistry', () => ({ onWindowClosed: vi.fn(), windowFromEvent: (event: { sender: { id: number } }) => ({ id: event.sender.id }) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => fixture.runtime } }))
vi.mock('../../agent/main/sessionTail', () => ({ checkSessionReadable: async () => {} }))

import { prepareJournalFolder } from './journalAssets'
import { archiveFailReason, copyTranscriptToArchive } from './transcriptArchive'
import { JournalWriter } from './journalWriter'
import { journalRunFiles, journalRunLines } from './runRecovery'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { attachedChatDirectory, cleanStaleAttachedChats, closeAttachedChatsAtQuit, markQuickPrompt, registerAttachedChatHandler } from '../../agent/main/attachedChats'
import { deleteSession } from '../../agent/main/sessionFiles'
import { chatEventsSuffix } from '../../agent/main/chatEvents'
import type { CodingManager } from '../../agent/main/codingManager'
import { ATTACHED_CHAT } from '../../shared/ipc-channels'
import { fileRuntime } from '../../skills/test/runtime'
import { withFileAccess } from '../runtime/withFileAccess'
import { RpcServer } from '../../runtime/rpcServer'
import { RuntimeRpcClient } from '../runtime/rpcClient'
import { RemoteRuntime } from '../runtime/RemoteRuntime'
import { buildDaemonRuntime } from '../../runtime/capabilities'
import { addAllowedRoot, removeAllowedRoot } from '../ipc/pathValidation'
import { formatLocator } from '../../shared/runtimeLocator'
import { loadChats } from '../projectChatsStore'
import { KINDS } from './kinds'
import { hostCodingDir } from '../../agent/main/codingDir'

test('T-I-24.1.11 copies a synthetic remote transcript and its sidecar through the runtime unchanged', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-archive-'))
  const hostPath = '/synthetic/session.jsonl'
  const transcript = '{"type":"session","id":"fixture"}\n{"type":"message","text":"test@example.test"}\n'
  const sidecar = '{"kind":"test","text":"synthetic-secret"}\n'
  const read = vi.fn(async (file: string) => file === hostPath ? transcript : sidecar)
  const runtime = { file: { readFile: read } } as unknown as Runtime
  try {
    await prepareJournalFolder(root)
    const result = await copyTranscriptToArchive(root, '2026-12-11', {
      original: 'cooperate-runtime://synthetic' + hostPath, reason: 'session-deleted',
      runtime, hostPath, sidecarSuffix: '.events.jsonl'
    }, new AbortController().signal)
    expect(read.mock.calls.map(([file]) => file)).toStrictEqual([hostPath, hostPath + '.events.jsonl'])
    expect(result).toStrictEqual({ archive: 'archive/2026-12-11/session.jsonl', bytes: Buffer.byteLength(transcript + sidecar), session: 'ses_fixture' })
    await expect(readFile(path.join(root, result.archive), 'utf8')).resolves.toBe(transcript)
    await expect(readFile(path.join(root, result.archive + '.events.jsonl'), 'utf8')).resolves.toBe(sidecar)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-I-24.1.11 keeps an earlier copy when the same session or chat is archived twice in a day, the sidecar beside its own copy', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-archive-twice-'))
  try {
    await prepareJournalFolder(root)
    const texts = ['{"type":"session","id":"first"}\n', '{"type":"session","id":"second"}\n']
    for (const [index, text] of texts.entries()) {
      const runtime = { file: { readFile: async (file: string) => file.endsWith(chatEventsSuffix) ? `sidecar ${index}\n` : text } } as unknown as Runtime
      const result = await copyTranscriptToArchive(root, '2026-12-11', {
        original: '/synthetic/session.jsonl', reason: 'session-deleted', runtime, hostPath: '/synthetic/session.jsonl', sidecarSuffix: chatEventsSuffix,
      }, new AbortController().signal)
      expect(result.archive).toBe(index ? 'archive/2026-12-11/session-2.jsonl' : 'archive/2026-12-11/session.jsonl')
      await expect(readFile(path.join(root, result.archive), 'utf8')).resolves.toBe(text)
      await expect(readFile(path.join(root, result.archive + chatEventsSuffix), 'utf8')).resolves.toBe(`sidecar ${index}\n`)
    }
    for (const index of [0, 1]) {
      const runtime = { file: {
        readDir: async () => [{ name: 'session.jsonl', isDirectory: false }],
        readFile: async () => `chat ${index}\n`,
      } } as unknown as Runtime
      const result = await copyTranscriptToArchive(root, '2026-12-11', {
        original: '/synthetic/chat-id', reason: 'attached-chat-closed', runtime, hostPath: '/synthetic/chat-id',
      }, new AbortController().signal)
      expect(result.archive).toBe(index ? 'archive/2026-12-11/chat-id-2' : 'archive/2026-12-11/chat-id')
      await expect(readFile(path.join(root, result.archive, 'session.jsonl'), 'utf8')).resolves.toBe(`chat ${index}\n`)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-I-24.1.11 tells a transcript it couldn\'t read and a full disk apart from other copy failures', () => {
  expect(archiveFailReason(Object.assign(new Error('No space left on device'), { code: 'ENOSPC' }))).toBe('no-space')
  expect(archiveFailReason(Object.assign(new Error('Disk quota exceeded'), { code: 'EDQUOT' }))).toBe('no-space')
  expect(archiveFailReason(Object.assign(new Error('Permission denied'), { code: 'EACCES' }))).toBe('copy-failed')
})

describe.each(['local', 'loopback-remote'] as const)('T-I-24.1.11 deletions copy the transcript first (%s)', place => {
  let base: string
  let journal: string
  let writer: JournalWriter
  let server: RpcServer | undefined
  const manager = { dispose: vi.fn(async () => {}), adoptAttachedChat: vi.fn(async () => undefined), isAttachedChatBusy: () => false } as unknown as CodingManager

  beforeEach(async () => {
    base = await fs.realpath(await mkdtemp(path.join(os.tmpdir(), 'journal-archive-deletions-')))
    fixture.userData = path.join(base, 'user-data')
    fixture.project = path.join(base, 'project')
    journal = path.join(fixture.userData, 'journal')
    await fs.mkdir(fixture.project, { recursive: true })
    await fs.mkdir(journal, { recursive: true })
    if (place === 'local') {
      fixture.runtime = withFileAccess(fileRuntime(base), { scopeId: 'workspace-fixture' })
    } else {
      addAllowedRoot(fixture.project, 'workspace-fixture')
      // eslint-disable-next-line prefer-const
      let client!: RuntimeRpcClient
      server = new RpcServer(buildDaemonRuntime({ id: 'srv_archive' }).runtime, line => client.handleChunk(line))
      client = new RuntimeRpcClient(line => server!.handleChunk(line))
      server.start()
      fixture.runtime = withFileAccess(new RemoteRuntime('srv_archive', client), { scopeId: 'workspace-fixture' })
    }
    writer = new JournalWriter({ userData: fixture.userData, build: {
      build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic',
      pi: 'synthetic', computer: 'fixture', role: 'computer',
    }, onFailure: () => {} })
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    expect(writer.status).toBe('recording')
    fixture.writer = writer
    fixture.capture = true
    fixture.handle.mockClear()
    registerAttachedChatHandler(manager)
  })
  afterEach(async () => {
    fixture.capture = false
    await closeAttachedChatsAtQuit(manager)
    await writer.stop('quit')
    server?.dispose()
    server = undefined
    if (place !== 'local') removeAllowedRoot(fixture.project, 'workspace-fixture')
    await rm(base, { recursive: true, force: true })
  })

  async function archived() {
    await writer.flush()
    const events: Array<{ ref?: { session?: string }; data: Record<string, unknown> }> = []
    for await (const { file } of journalRunFiles(journal)) {
      for await (const event of journalRunLines(file)) if (event?.kind === 'agent.transcript.archived') events.push(event as never)
    }
    return events
  }

  /** A chat directory as Pi leaves it: the session, a branch and the chat's own events. */
  async function chatFolder(chatId: string) {
    const folder = attachedChatDirectory('local', fixture.project, { id: chatId } as never)
    const files = {
      'session.jsonl': `{"type":"session","id":"${chatId}-session","timestamp":"2026-01-01T00:00:00Z"}\n{"type":"message","timestamp":"2026-01-02T00:00:00Z","text":"person@example.test synthetic-secret"}\n`,
      ['session.jsonl' + chatEventsSuffix]: '{"kind":"goal","to":"Synthetic"}\n',
      'branches/branch-1.jsonl': '{"type":"session","id":"branch"}\n',
    }
    for (const [name, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true })
      await fs.writeFile(path.join(folder, name), text)
    }
    return { folder, files }
  }

  async function expectCopied(event: { data: Record<string, unknown> }, files: Record<string, string>) {
    for (const [name, text] of Object.entries(files)) {
      await expect(readFile(path.join(journal, String(event.data.archive), name), 'utf8')).resolves.toBe(text)
    }
  }

  const removeQuick = (folder: string) => deleteSession(formatLocator({ runtimeId: fixture.runtime!.id, path: path.join(folder, 'session.jsonl') }), { scopeId: 'workspace-fixture' })

  it.each(['pane', 'panel', 'quit', 'window'])('T-I-25.1.02 T-I-25.1.06 keeps and archives on %s close', async how => {
    const { recordJournalEvent } = await import('./captureRuntime')
    vi.mocked(recordJournalEvent).mockClear()
    const open = fixture.handle.mock.calls.find(([channel]) => channel === ATTACHED_CHAT)![1]
    const chat = await open({ sender: { id: 1 } }, 'workspace-fixture', 'subject-panel', 'open')
    // Mirror CodingManager's admission of the synthetic message below.
    await markQuickPrompt('workspace-fixture', 'cate-direct:' + chat.id)
    const { folder, files } = await chatFolder(chat.id)
    if (how === 'quit') await closeAttachedChatsAtQuit(manager)
    else if (how === 'window') {
      const { onWindowClosed } = await import('../windowRegistry')
      vi.mocked(onWindowClosed).mock.calls.at(-1)![0](1)
    } else if (how === 'panel') {
      const { ATTACHED_CHAT_CLOSE } = await import('../../shared/ipc-channels')
      await fixture.handle.mock.calls.find(([channel]) => channel === ATTACHED_CHAT_CLOSE)![1]({}, [{ workspaceId: 'workspace-fixture' }])
    } else await open({ sender: { id: 1 } }, 'workspace-fixture', 'subject-panel', 'close')
    await vi.waitFor(async () => expect((await loadChats(fixture.project))[0]?.archivedAt).toBeGreaterThan(0))
    await vi.waitFor(() => expect(recordJournalEvent).toHaveBeenCalledWith({
      kind: 'chat.archive', ws: 'workspace-fixture', data: { reason: 'quick-chat-closed', workers: 0 },
    }))
    await expect(readFile(path.join(folder, 'session.jsonl'), 'utf8')).resolves.toBe(files['session.jsonl'])
    await expect(archived()).resolves.toStrictEqual([])
  })

  it('T-I-25.1.19 T-I-25.1.43 only Delete copies then removes the entire quick chat folder', async () => {
    const open = fixture.handle.mock.calls.find(([channel]) => channel === ATTACHED_CHAT)![1]
    const chat = await open({ sender: { id: 1 } }, 'workspace-fixture', 'subject-panel', 'open')
    // Mirror CodingManager's admission of the synthetic message below.
    await markQuickPrompt('workspace-fixture', 'cate-direct:' + chat.id)
    const { folder, files } = await chatFolder(chat.id)
    await open({ sender: { id: 1 } }, 'workspace-fixture', 'subject-panel', 'close')
    await expect(archived()).resolves.toStrictEqual([])
    await removeQuick(folder)
    await expect(fs.stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    const [event] = await archived()
    expect(event).toMatchObject({ ref: { session: `ses_${chat.id}-session` }, data: { reason: 'session-deleted', copied: true } })
    await expectCopied(event, files)
  })

  it('T-I-25.1.03 T-I-25.1.09 T-I-25.1.10 recovers only this profile once from transcript times', async () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const { folder } = await chatFolder(id)
    const other = path.join(folder, '..', '..', 'f'.repeat(64), '00000000-0000-4000-8000-000000000002')
    await fs.cp(folder, other, { recursive: true })
    await cleanStaleAttachedChats(fixture.project)
    const first = await loadChats(fixture.project)
    expect(first).toMatchObject([{ id, quick: true, title: 'Quick chat', archivedAt: expect.any(Number), createdAt: Date.parse('2026-01-01'), updatedAt: Date.parse('2026-01-02') }])
    const working = fixture.runtime!
    const reads = vi.fn((file: string) => working.file.readFile(file))
    fixture.runtime = { ...working, file: { ...working.file, readFile: reads } }
    await cleanStaleAttachedChats(fixture.project)
    expect(reads).not.toHaveBeenCalledWith(path.join(folder, 'session.jsonl'))
    await expect(loadChats(fixture.project)).resolves.toStrictEqual(first)
    for (const dir of [folder, other]) await expect(fs.readdir(dir)).resolves.toContain('session.jsonl')
    await expect(archived()).resolves.toStrictEqual([])
  })

  it('deleting a saved chat copies the session and its events file, then removes both', async () => {
    const sessions = path.join(hostCodingDir('local', fixture.project), 'sessions')
    const file = path.join(sessions, 'saved-session.jsonl')
    await fs.mkdir(sessions, { recursive: true })
    const transcript = '{"type":"session","id":"saved"}\n{"type":"message","text":"synthetic-secret"}\n'
    await fs.writeFile(file, transcript)
    await fs.writeFile(file + chatEventsSuffix, '{"kind":"goal"}\n')
    const locator = formatLocator({ runtimeId: place === 'local' ? 'local' : 'srv_archive', path: file })
    await deleteSession(locator, { scopeId: 'workspace-fixture' })
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(file + chatEventsSuffix)).rejects.toMatchObject({ code: 'ENOENT' })
    const [event] = await archived()
    expect(event).toMatchObject({ ref: { session: 'ses_saved' }, data: { original: locator, reason: 'session-deleted', copied: true, archive: expect.stringMatching(/saved-session\.jsonl$/) } })
    await expect(readFile(path.join(journal, String(event.data.archive)), 'utf8')).resolves.toBe(transcript)
    await expect(readFile(path.join(journal, String(event.data.archive) + chatEventsSuffix), 'utf8')).resolves.toBe('{"kind":"goal"}\n')
  })

  it('with capture off nothing is copied and the deletion still happens', async () => {
    fixture.capture = false
    const stale = '00000000-0000-4000-8000-000000000003'
    const { folder } = await chatFolder(stale)
    await removeQuick(folder)
    await expect(fs.stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(archived()).resolves.toStrictEqual([])
    await expect(fs.readdir(path.join(journal, 'archive'))).resolves.toStrictEqual([])
  })

  it('a copy that fails still lets the deletion happen and is recorded as not copied, with its reason', async () => {
    const stale = '00000000-0000-4000-8000-000000000004'
    const { folder } = await chatFolder(stale)
    const working = fixture.runtime!
    fixture.runtime = { ...working, file: { ...working.file, readFile: async () => { throw Object.assign(new Error('Synthetic read failure'), { code: 'EIO' }) } } }
    await removeQuick(folder)
    await expect(fs.stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    const [event] = await archived()
    expect(event.data).toMatchObject({ reason: 'session-deleted', copied: false, archive: null, bytes: 0 })
    expect(event.data.failReason).toBe('read-failed')
  })

  it('a copy still running after 30 seconds is given up, recorded as timed out, and the deletion goes ahead', async () => {
    const stale = '00000000-0000-4000-8000-000000000005'
    const { folder } = await chatFolder(stale)
    const working = fixture.runtime!
    const stalled = Promise.withResolvers<string>()
    const reading = Promise.withResolvers<void>()
    fixture.runtime = { ...working, file: { ...working.file, readFile: () => { reading.resolve(); return stalled.promise } } }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const clearing = removeQuick(folder)
      await reading.promise
      await vi.advanceTimersByTimeAsync(30_000)
      await clearing
    } finally {
      vi.useRealTimers()
      stalled.resolve('late')
    }
    await expect(fs.stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    const [event] = await archived()
    expect(event.data).toMatchObject({ reason: 'session-deleted', copied: false, failReason: 'timeout', archive: null })
  })
})

test('T-U-25.1.19 accepts legacy copy reasons', () => {
  expect(KINDS['agent.transcript.archived'].data.reason.split('|')).toStrictEqual(expect.arrayContaining(['attached-chat-closed','stale-attached-chat']))
})
