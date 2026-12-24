// T-I-23.4.34: a join that connected names the server's identity, and the workspace's server
// record keeps it (Remote Works Like Local REQ-011 AC3). Test Plan:
// remote-works-like-local §4.2.4. The runtime IPC's status listener (registerRuntimeHandlers) is given the
// statuses the runtime manager sends; the records are the real store's, in a temporary data folder
// of the test's own. Made-up servers and accounts (home-mac.example.net, sam).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeServerInfo, RuntimeStatusEvent } from '../../shared/types'

const state = vi.hoisted(() => ({ dir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => state.dir, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
    decryptString: (value: Buffer) => value.toString().replace(/^encrypted:/, ''),
  },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  powerMonitor: { on: vi.fn() },
  net: { isOnline: () => true },
  dialog: {},
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn() }))

import { registerRuntimeHandlers } from './runtime'
import { runtimes } from '../runtime/runtimeManager'
import { normalizeServerRecords, type ServerRecordsFile } from '../runtime/serverRecords'

type StatusListener = (runtimeId: string, phase: RuntimeStatusEvent['phase'], message: string | undefined, messageRef: undefined, event: RuntimeStatusEvent) => void

/** The status listener the runtime IPC gives the runtime manager. */
function statusListener(): StatusListener {
  const set = vi.spyOn(runtimes, 'setStatusListener')
  registerRuntimeHandlers()
  return set.mock.calls.at(-1)![0] as unknown as StatusListener
}

/** What the runtime manager says when a server workspace's join connected (JoinTransport.serverInfo). */
const joinedServer = (serverId: string): RuntimeServerInfo => ({
  setUpCopy: false, serverRelease: '0.1.0-dev.45', localRelease: '0.1.0-dev.45', processorsMatch: false, canSupply: false,
  joined: true, serverId, serverFolder: '/Users/sam/site',
})

/** The server as first added (its identity known), and the same server added again by another
 *  address, whose folder was then joined: two records of one account until a hello reaches it. */
const DUPLICATE: ServerRecordsFile = {
  converted: true,
  records: [
    { id: 'sam@srv-home-1', serverId: 'srv-home-1', user: 'sam', addresses: [{ host: '192.0.2.10' }, { host: '198.51.100.7' }], signIn: { keyPath: '/keys/id_ed25519' }, runtimeIds: ['srv_by_ip'] },
    { id: 'sam@home-mac.example.net:22', user: 'sam', addresses: [{ host: 'home-mac.example.net' }], signIn: {}, runtimeIds: ['srv_by_name'] },
  ],
}

const recordsPath = () => join(state.dir, 'server-records.json')
const records = async () => normalizeServerRecords(JSON.parse(await readFile(recordsPath(), 'utf8'))).records

/** A status as the runtime manager sends it, given time for the records' write it may start. */
async function hear(listener: StatusListener, event: RuntimeStatusEvent): Promise<void> {
  listener(event.runtimeId, event.phase, undefined, undefined, event)
  await new Promise(resolve => setTimeout(resolve, 50))
}

beforeEach(async () => {
  state.dir = await mkdtemp(join(tmpdir(), 'joined-server-identity-'))
  await writeFile(recordsPath(), JSON.stringify(DUPLICATE))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(state.dir, { recursive: true, force: true })
})

describe('T-I-23.4.34 a join that connected keeps the server\'s identity in the workspace\'s server record (REQ-011 AC3)', () => {
  it('joined through the record without it: the record learns it and becomes one with the record that knew the server', async () => {
    const listener = statusListener()
    await hear(listener, { runtimeId: 'srv_by_name', phase: 'connected', seq: 1, server: joinedServer('srv-home-1') })
    await vi.waitFor(async () => await expect(records()).resolves.toHaveLength(1))
    expect((await records())[0]).toStrictEqual({
      id: 'sam@srv-home-1', serverId: 'srv-home-1', user: 'sam',
      addresses: [{ host: '192.0.2.10' }, { host: '198.51.100.7' }, { host: 'home-mac.example.net' }],
      signIn: { keyPath: '/keys/id_ed25519' }, runtimeIds: ['srv_by_ip', 'srv_by_name'],
    })
  })

  it('no identity to keep: not connected yet, a back end of its own (not a join), a join naming none, or a record that knows another server', async () => {
    const listener = statusListener()
    const before = await readFile(recordsPath(), 'utf8')
    await hear(listener, { runtimeId: 'srv_by_name', phase: 'connecting', seq: 1, server: joinedServer('srv-home-1') })
    await hear(listener, { runtimeId: 'srv_by_name', phase: 'connected', seq: 2, server: { ...joinedServer('srv-home-1'), joined: false } })
    await hear(listener, { runtimeId: 'srv_by_name', phase: 'connected', seq: 3, server: { ...joinedServer(''), serverId: undefined } })
    await hear(listener, { runtimeId: 'srv_by_name', phase: 'connected', seq: 4 })
    await hear(listener, { runtimeId: 'srv_by_ip', phase: 'connected', seq: 5, server: joinedServer('srv-other-2') })
    await expect(readFile(recordsPath(), 'utf8')).resolves.toBe(before)
  })
})
