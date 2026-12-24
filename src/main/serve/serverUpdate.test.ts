// The update choice's two requests over the join channel (Always-On Server
// REQ-005 AC2, AC3; Build Spec C-1, C-2; T-I-23.2.07, the channel half): a REAL
// join server on a REAL Unix socket, reached by the joining app's own client
// code (joinClient.ts). The server speaks an older join contract than the
// joining app, so the join is refused; the joining app then asks what runs
// there, and asks it to update, stopping that work or only when it's idle.
// Whatever the server can't say (an older server without the requests) or
// can't do (no update waiting for it) is answered, never guessed: whether an
// update is ready comes with the list (AC6), and so does the quit gate that
// stopped the last update's restart (T-I-23.2.31, AC7). Nothing here
// installs anything: the server's updater is a recorded stub.
// Test Plan: always-on-server §4.1.5
import { realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { afterAll, describe, expect, vi, it } from 'vitest'

vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import type { ServerWorkItem } from '../../shared/types'
import type { RuntimeChannel } from '../runtime/transports/transport'
import type { Runtime } from '../runtime/types'
import { JOIN_FEATURES, JOIN_REQUIRED_FEATURES } from './joinContract'
import { askServerToUpdate, JoinFailure, joinOverChannel } from './joinClient'
import { parseWork, WORK_ITEMS_MAX } from './joinHello'
import { createJoinServer, type JoinServer } from './joinServer'
import { serveSocketPath } from './serveRoot'
import { createInterruptStore } from '../interrupts/interruptStore'
import { ensureServerId } from './serverIdentity'
import { makeTestTemp } from '../../test/testTempFolder'

// Unix-domain sockets: the join channel is macOS and Linux only (INV-06).
const posixOnly = process.platform === 'win32'

/** This joining app is a contract ahead of the server: the server is too old to join. */
const AHEAD = { range: { oldest: 2, newest: 2 }, required: JOIN_REQUIRED_FEATURES }

const RUNNING: ServerWorkItem[] = [
  { kind: 'terminal', name: '', state: 'running', process: 'npm' },
  { kind: 'chat', name: 'Fix the login page', state: 'answering' },
  { kind: 'chat', name: 'Plan the release', state: 'waitingForYou' },
]

const made: string[] = []
const servers: JoinServer[] = []

afterAll(async () => {
  for (const server of servers) await server.stop().catch(() => {})
  for (const dir of made) await fs.rm(dir, { recursive: true, force: true })
})

interface Served {
  serverId: string
  socketPath: string
  folder: string
  opened: string[]
  /** How many times the server's updater was started. */
  updates: () => number
  work: ServerWorkItem[]
}

async function serve(opts: { work?: ServerWorkItem[]; updater?: boolean; features?: readonly string[]; blocked?: 'chat' | 'extension' } = {}): Promise<Served> {
  const base = realpathSync(makeTestTemp('upd-'))
  made.push(base)
  const root = path.join(base, 'serve')
  const folder = path.join(base, 'project')
  await fs.mkdir(folder, { recursive: true })
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  const serverId = ensureServerId(root)
  const socketPath = serveSocketPath(serverId, { root })
  const opened: string[] = []
  const work = [...(opts.work ?? [])]
  let updates = 0
  const server = createJoinServer({
    root,
    serverId,
    release: '0.1.0-dev.1',
    socketPath,
    backEnd: () => ({}) as Runtime,
    backEndScope: 'local',
    bridgeProgram: { node: process.execPath, program: path.join(base, 'none.cjs') },
    ensureWorkspace: async folderOpened => { opened.push(folderOpened) },
    contract: { oldest: 1, newest: 1 },
    ...(opts.features ? { features: opts.features } : {}),
    runningWork: () => work,
    selfUpdate: () => (opts.updater === false ? null : { start: () => { updates += 1 } }),
    updateBlocked: () => opts.blocked ?? null,
  })
  await server.start()
  servers.push(server)
  return { serverId, socketPath, folder, opened, updates: () => updates, work }
}

/** The raw channel to the server, as the bridge gives it over SSH. */
function connect(socketPath: string): Promise<RuntimeChannel> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath)
    let closed: { code: number | null } | null = null
    const closeListeners: Array<(info: { code: number | null }) => void> = []
    socket.on('close', () => { closed = { code: 0 }; for (const cb of closeListeners) cb(closed) })
    socket.once('error', reject)
    socket.once('connect', () => resolve({
      write: line => { if (!socket.destroyed) socket.write(line) },
      onData: cb => { socket.on('data', cb) },
      onClose: cb => { if (closed) cb(closed); else closeListeners.push(cb) },
      kill: () => socket.destroy(),
    }))
  })
}

async function refusal(s: Served): Promise<JoinFailure> {
  const error = await joinOverChannel(await connect(s.socketPath), {
    folder: s.folder, screen: { name: 'the laptop', kind: 'computer' },
  }, { own: AHEAD, timeoutMs: 5_000 }).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(JoinFailure)
  return error as JoinFailure
}

describe.skipIf(posixOnly)('T-I-23.2.07 a server too old to join says what runs there (REQ-005 AC2)', () => {
  it('work running: the refused join brings its chats and terminals, and the server opened nothing', async () => {
    const s = await serve({ work: RUNNING })
    const failure = await refusal(s)
    expect(failure.reason).toBe('contract')
    expect(failure.fit).toMatchObject({ kind: 'refuse', reason: 'server-older' })
    expect(failure.work).toStrictEqual(RUNNING)
    expect(failure.hello?.features).toContain('update')
    expect(s.opened).toStrictEqual([])
  })

  it('whether the server has an update ready comes with the list: none ready (every build today) says so (AC6)', async () => {
    const none = await refusal(await serve({ work: RUNNING, updater: false }))
    expect(none.work).toStrictEqual(RUNNING)
    expect(none.update).toStrictEqual({ ready: false })
    const ready = await refusal(await serve({ work: RUNNING }))
    expect(ready.update).toStrictEqual({ ready: true })
  })

  it('after its restart was stopped by its own quit gate, the refused join says which (AC7)', async () => {
    for (const gate of ['chat', 'extension'] as const) {
      const failure = await refusal(await serve({ work: [], blocked: gate }))
      expect(failure.update).toStrictEqual({ ready: true, blocked: gate })
    }
  })

  it('nothing running: the refused join brings an empty list (the offer, not the choice)', async () => {
    const s = await serve({ work: [] })
    expect((await refusal(s)).work).toStrictEqual([])
  })

  it('a server without the request (an older release): refused with no list, never a guessed one', async () => {
    const s = await serve({ work: RUNNING, features: JOIN_FEATURES.filter(f => f !== 'work-list' && f !== 'update') })
    const failure = await refusal(s)
    expect(failure.reason).toBe('contract')
    expect(failure.work).toBeUndefined()
  })

  it('a list that isn\'t one is dropped; names are cleaned and the count capped', () => {
    expect(parseWork({ t: 'join-work', work: [{ kind: 'pid', name: 'x', state: 'running' }] })).toBeNull()
    expect(parseWork({ t: 'join-work', work: 'npm' })).toBeNull()
    expect(parseWork({ t: 'join-work', work: [{ kind: 'chat', name: 'a\u0000b\nc', state: 'answering' }] })?.[0]?.name).not.toMatch(/[\u0000\n]/)
    const many = Array.from({ length: WORK_ITEMS_MAX + 10 }, () => ({ kind: 'terminal', name: '', state: 'running' }))
    expect(parseWork({ t: 'join-work', work: many })).toHaveLength(WORK_ITEMS_MAX)
  })
})

describe.skipIf(posixOnly)('T-I-23.2.07 asking the server to update (REQ-005 AC2, AC3)', () => {
  it('"Wait until it\'s idle" while work runs: busy, and nothing is stopped', async () => {
    const s = await serve({ work: RUNNING })
    await expect(askServerToUpdate(await connect(s.socketPath), { stopWork: false, serverId: s.serverId }, 5_000)).resolves.toBe('busy')
    expect(s.updates()).toBe(0)
  })

  it('once the work has ended the same request updates it', async () => {
    const s = await serve({ work: RUNNING })
    s.work.splice(0)
    await expect(askServerToUpdate(await connect(s.socketPath), { stopWork: false }, 5_000)).resolves.toBe('updating')
    await vi.waitFor(() => expect(s.updates()).toBe(1))
  })

  it('"Update now and stop this work": updating at once, the updater started once', async () => {
    const s = await serve({ work: RUNNING })
    await expect(askServerToUpdate(await connect(s.socketPath), { stopWork: true, serverId: s.serverId }, 5_000)).resolves.toBe('updating')
    await vi.waitFor(() => expect(s.updates()).toBe(1))
    expect(s.opened).toStrictEqual([])
  })

  it('no update waiting for the server: unavailable, and nothing starts', async () => {
    const s = await serve({ work: [], updater: false })
    await expect(askServerToUpdate(await connect(s.socketPath), { stopWork: true }, 5_000)).resolves.toBe('unavailable')
    expect(s.updates()).toBe(0)
  })

  it('another server at the address is never asked', async () => {
    const s = await serve({ work: [] })
    const other = await serve({ work: [] })
    const error = await askServerToUpdate(await connect(s.socketPath), { stopWork: true, serverId: other.serverId }, 5_000).catch((e: unknown) => e)
    expect(error).toMatchObject({ reason: 'different-server' })
    expect(s.updates()).toBe(0)
  })

  it('a server without the request is not sent it: unavailable', async () => {
    const s = await serve({ work: [], features: JOIN_FEATURES.filter(f => f !== 'update') })
    await expect(askServerToUpdate(await connect(s.socketPath), { stopWork: true }, 5_000)).resolves.toBe('unavailable')
    expect(s.updates()).toBe(0)
  })

  it('nothing serves at the address: rejected, not answered', async () => {
    const s = await serve({ work: [] })
    const raw = await connect(s.socketPath)
    // A channel that closes before any hello.
    raw.kill()
    await expect(askServerToUpdate(raw, { stopWork: true }, 2_000)).rejects.toBeInstanceOf(JoinFailure)
  })
})

// Build Spec C-1, "a chat waiting for my answer" (Matt, 2026-12-08, OQ-3): the
// rule depends on whether the chat's question survives the server's restart.
// Checked here with the real question store on a temp folder: an agent's
// question (source `cate-ask`) still pending when the app stops is cancelled
// by the restart, not asked again. So the waiting chat is listed ("waiting for
// you") and holds the wait like a running chat; only Update now ends it.
describe.skipIf(posixOnly)('T-I-23.2.07 a chat waiting for the person, across the server\'s restart', () => {
  it('its question does not survive the restart, so it is listed and holds the wait', async () => {
    const userData = realpathSync(makeTestTemp('ask-'))
    made.push(userData)
    const logger = { warn: () => {}, error: () => {} }
    const actor = { id: 'chat-1', displayName: 'Plan the release', kind: 'agent' as const, color: '#123', sessionKey: 'k', createdAt: 1 }
    const before = createInterruptStore({ userData, logger })
    const question = before.create({ actor, workspaceId: 'w', source: 'cate-ask', payload: { questions: [{ text: 'Which branch?' }] } })
    expect(before.listPending().map(r => r.id)).toStrictEqual([question.id])
    before.dispose()
    // The server app restarts (its update installs): the question is gone.
    const after = createInterruptStore({ userData, logger })
    expect(after.listPending()).toStrictEqual([])
    expect(after.get(question.id)).toMatchObject({ state: 'cancelled', cancelledBy: 'restart' })
    after.dispose()

    // So a waiting chat is part of the work that holds "Wait until it's idle".
    const waiting: ServerWorkItem[] = [{ kind: 'chat', name: 'Plan the release', state: 'waitingForYou' }]
    const s = await serve({ work: waiting })
    expect((await refusal(s)).work).toStrictEqual(waiting)
    await expect(askServerToUpdate(await connect(s.socketPath), { stopWork: false }, 5_000)).resolves.toBe('busy')
    expect(s.updates()).toBe(0)
    await expect(askServerToUpdate(await connect(s.socketPath), { stopWork: true }, 5_000)).resolves.toBe('updating')
    await vi.waitFor(() => expect(s.updates()).toBe(1))
  })
})
