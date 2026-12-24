// T-U-23.4.14, T-U-23.4.15, T-U-23.4.41: one record per server on this computer (Remote Works Like Local
// REQ-011 AC2, AC3, AC5, AC6). Test Plan:
// remote-works-like-local §4.2.4. Made-up servers and accounts (home-mac.local, sam); the stores write in a
// temporary data folder of the test's own; safeStorage is stood in for.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteProjectEntry } from '../../shared/types'

const state = vi.hoisted(() => ({ dir: '', remote: [] as unknown[] }))

vi.mock('electron', () => ({
  app: { getPath: () => state.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
    decryptString: (value: Buffer) => value.toString().replace(/^encrypted:/, ''),
  },
}))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn() } }))
vi.mock('../workspaceStateStore', () => ({
  getRemoteProjects: () => state.remote,
}))

import {
  attachRuntime, convertFirstDay, EMPTY_SERVER_RECORDS, forgetRecord, forgetServer, keepSignedInServer, learnIdentity, removeComputerKeyThere, type KeyRemoval, normalizeServerRecords, recordForRuntime,
  savedServerWorkspaces, type ServerRecord, type ServerRecordsFile,
} from './serverRecords'
import { attachServerRuntime, convertServerRecordsOnce, forgetServerRecord, getSshSecret, recordServerIdentity, saveSignedInServer, serverRecordById } from './sshSecretStore'
import { ensureComputerKey } from './computerKey'
import { parseLocator, formatLocator } from '../../shared/runtimeLocator'

const empty = (): ServerRecordsFile => ({ ...EMPTY_SERVER_RECORDS, records: [] })
const SAM = { user: 'sam', host: 'home-mac.local' }

beforeEach(async () => {
  state.dir = await mkdtemp(join(tmpdir(), 'server-records-'))
  state.remote = []
})
afterEach(async () => {
  await rm(state.dir, { recursive: true, force: true })
})

describe('T-U-23.4.14 one record per server (REQ-011 AC2, AC3, AC6)', () => {
  it('two folders on one server share one record and its sign-in', () => {
    let file = attachRuntime(empty(), 'srv_website', SAM, { keyPath: '/keys/id_ed25519' })
    file = attachRuntime(file, 'srv_reports', SAM)
    expect(file.records).toHaveLength(1)
    expect(file.records[0]).toMatchObject({ user: 'sam', runtimeIds: ['srv_website', 'srv_reports'], signIn: { keyPath: '/keys/id_ed25519' } })
    expect(recordForRuntime(file, 'srv_reports')?.signIn.keyPath).toBe('/keys/id_ed25519')
  })

  it('a second address reuses the record, its key and identity; a folder reached only by it joins the same record', () => {
    let file = attachRuntime(empty(), 'srv_website', { ...SAM, serverId: 'srv-home-1' }, { keyPath: '/keys/id_ed25519' })
    file = attachRuntime(file, 'srv_website', { ...SAM, serverId: 'srv-home-1', addresses: [{ host: 'home-mac.local' }, { host: '192.0.2.10', port: 2222 }] })
    expect(file.records).toHaveLength(1)
    expect(file.records[0]!.addresses).toStrictEqual([{ host: 'home-mac.local' }, { host: '192.0.2.10', port: 2222 }])
    file = attachRuntime(file, 'srv_by_ip', { user: 'sam', host: '192.0.2.10', port: 2222 })
    expect(file.records).toHaveLength(1)
    expect(recordForRuntime(file, 'srv_by_ip')?.signIn.keyPath).toBe('/keys/id_ed25519')
  })

  it('two records found by different addresses become one when a hello names the same server', () => {
    let file = attachRuntime(empty(), 'srv_a', SAM, { keyPath: '/keys/first' })
    file = attachRuntime(file, 'srv_b', { user: 'sam', host: 'mini.example' }, { keyPath: '/keys/second' })
    expect(file.records).toHaveLength(2)
    file = attachRuntime(file, 'srv_a', { ...SAM, serverId: 'srv-home-1' })
    file = attachRuntime(file, 'srv_b', { user: 'sam', host: 'mini.example', serverId: 'srv-home-1' })
    expect(file.records).toHaveLength(1)
    expect(file.records[0]).toMatchObject({ id: 'sam@srv-home-1', serverId: 'srv-home-1', runtimeIds: ['srv_a', 'srv_b'], signIn: { keyPath: '/keys/first' } })
  })

  it('different account names on one server are two records (two sign-ins)', () => {
    let file = attachRuntime(empty(), 'srv_sam', SAM, { keyPath: '/keys/sam' })
    file = attachRuntime(file, 'srv_alex', { user: 'alex', host: 'home-mac.local' }, { keyPath: '/keys/alex' })
    expect(file.records.map(record => [record.user, record.signIn.keyPath])).toStrictEqual([['sam', '/keys/sam'], ['alex', '/keys/alex']])
  })

  it('another identity at a known address is another server', () => {
    let file = attachRuntime(empty(), 'srv_old', { ...SAM, serverId: 'srv-old-mac' })
    file = attachRuntime(file, 'srv_new', { ...SAM, serverId: 'srv-new-mac' })
    expect(file.records).toHaveLength(2)
  })

  it('blank sign-in fields keep the record\'s; the agent choice is explicit either way', () => {
    let file = attachRuntime(empty(), 'srv_a', SAM, { keyPath: '/keys/k', passphrase: 'cipher', useAgent: true })
    file = attachRuntime(file, 'srv_b', SAM, { useAgent: false })
    expect(file.records[0]!.signIn).toStrictEqual({ keyPath: '/keys/k', passphrase: 'cipher', useAgent: false })
  })

  it('Forget removes the record and gives back its workspaces\' runtime ids; another server stays', () => {
    let file = attachRuntime(empty(), 'srv_a', SAM)
    file = attachRuntime(file, 'srv_b', SAM)
    file = attachRuntime(file, 'srv_other', { user: 'sam', host: 'studio.local' })
    const forgotten = forgetRecord(file, file.records[0]!.id)
    expect(forgotten.runtimeIds).toStrictEqual(['srv_a', 'srv_b'])
    expect(forgotten.file.records.map(record => record.runtimeIds)).toStrictEqual([['srv_other']])
    expect(forgetRecord(forgotten.file, 'nobody@nowhere:22').runtimeIds).toStrictEqual([])
  })

  it('the file is checked: a record without an address is dropped, a runtime id belongs to one record only', () => {
    const file = normalizeServerRecords({ converted: true, records: [
      { id: 'a', user: 'sam', addresses: [{ host: 'home-mac.local' }], signIn: { keyPath: '/k', passphrase: 7 }, runtimeIds: ['srv_1'] },
      { id: 'b', user: 'sam', addresses: [], signIn: {}, runtimeIds: ['srv_2'] },
      { id: 'c', user: 'alex', addresses: [{ host: 'x' }], signIn: {}, runtimeIds: ['srv_1', 'srv_3'] },
      'nonsense',
    ] })
    expect(file).toStrictEqual({ converted: true, records: [
      { id: 'a', user: 'sam', addresses: [{ host: 'home-mac.local' }], signIn: { keyPath: '/k' }, runtimeIds: ['srv_1'] },
      { id: 'c', user: 'alex', addresses: [{ host: 'x' }], signIn: {}, runtimeIds: ['srv_3'] },
    ] })
    expect(normalizeServerRecords(null)).toStrictEqual({ converted: false, records: [] })
  })

  it('kept on disk: a second folder of a server signed in to reads the server\'s sign-in; Forget removes the record and its sign-ins, and leaves the first day\'s old list alone', async () => {
    await attachServerRuntime('srv_website', SAM, { keyPath: '/keys/id_ed25519', passphrase: 'made-up-passphrase' })
    await attachServerRuntime('srv_reports', SAM)
    await expect(getSshSecret('srv_reports')).resolves.toStrictEqual({ keyPath: '/keys/id_ed25519', passphrase: 'made-up-passphrase', useAgent: undefined })
    const disk = await readFile(join(state.dir, 'server-records.json'), 'utf8')
    expect(disk).not.toContain('made-up-passphrase')

    state.remote = [remoteEntry('srv_website', SAM), remoteEntry('srv_reports', SAM), remoteEntry('srv_studio', { user: 'sam', host: 'studio.local' })]
    await writeFile(join(state.dir, 'runtime-ssh-secrets.json'), JSON.stringify({ srv_website: { keyPath: '/old' }, srv_studio: { keyPath: '/studio' } }))
    const id = JSON.parse(disk).records[0].id as string
    await expect(forgetServerRecord(id)).resolves.toStrictEqual(['srv_website', 'srv_reports'])
    // `remote-workspaces.json` is read only on the first day (Spec §7.5): Forget no longer edits it.
    expect((state.remote as RemoteProjectEntry[]).map(entry => ('runtimeId' in entry.connection ? entry.connection.runtimeId : ''))).toStrictEqual(['srv_website', 'srv_reports', 'srv_studio'])
    expect(JSON.parse(await readFile(join(state.dir, 'runtime-ssh-secrets.json'), 'utf8'))).toStrictEqual({ srv_studio: { keyPath: '/studio' } })
    await expect(getSshSecret('srv_reports')).resolves.toBeNull()
  })
})

function remoteEntry(runtimeId: string, target: { user: string; host: string; port?: number; serverId?: string }): RemoteProjectEntry {
  const remotePath = `/Users/${target.user}/${runtimeId.replace('srv_', '')}`
  return {
    locator: formatLocator({ runtimeId, path: remotePath }),
    connection: { kind: 'server', runtimeId, user: target.user, host: target.host, ...(target.port ? { port: target.port } : {}), ...(target.serverId ? { serverId: target.serverId } : {}), remotePath },
    snapshot: {} as RemoteProjectEntry['snapshot'],
  }
}

describe('T-U-23.4.15 the first day: per-folder entries become one record per server (REQ-011 AC5)', () => {
  it('converts saved workspaces and their saved sign-ins, once; their locators still resolve to the sign-in', async () => {
    const saved = [
      remoteEntry('srv_website', { ...SAM, serverId: 'srv-home-1' }),
      remoteEntry('srv_reports', SAM),
      remoteEntry('srv_studio', { user: 'sam', host: 'studio.local', port: 2200 }),
    ]
    await writeFile(join(state.dir, 'runtime-ssh-secrets.json'), JSON.stringify({
      srv_website: { keyPath: '/keys/home', passphrase: Buffer.from('encrypted:made-up').toString('base64') },
      srv_studio: { useAgent: true },
    }))
    await convertServerRecordsOnce(savedServerWorkspaces(saved))
    const file = normalizeServerRecords(JSON.parse(await readFile(join(state.dir, 'server-records.json'), 'utf8')))
    expect(file.converted).toBe(true)
    expect(file.records.map(record => [record.user, record.addresses[0]!.host, record.runtimeIds])).toStrictEqual([
      ['sam', 'home-mac.local', ['srv_website', 'srv_reports']],
      ['sam', 'studio.local', ['srv_studio']],
    ])
    // Each saved locator's runtime id finds its server's sign-in, the passphrase moved as stored.
    for (const entry of saved) {
      const { runtimeId } = parseLocator(entry.locator)
      expect(recordForRuntime(file, runtimeId)).toBeDefined()
    }
    await expect(getSshSecret('srv_reports')).resolves.toStrictEqual({ keyPath: '/keys/home', passphrase: 'made-up', useAgent: undefined })
    await expect(getSshSecret('srv_studio')).resolves.toStrictEqual({ keyPath: undefined, useAgent: true })

    // Runs once: a second start changes nothing, and doesn't read the saved workspaces again
    // (remote-workspaces.json isn't read after the first day, Spec §7.5).
    const before = await readFile(join(state.dir, 'server-records.json'), 'utf8')
    const readAgain = vi.fn(() => savedServerWorkspaces([remoteEntry('srv_new', { user: 'sam', host: 'elsewhere.local' })]))
    await convertServerRecordsOnce(readAgain)
    await expect(readFile(join(state.dir, 'server-records.json'), 'utf8')).resolves.toBe(before)
    expect(readAgain).not.toHaveBeenCalled()
  })

  it('two folders of one server saved with different sign-ins: the first is kept, the other named', () => {
    const { file, differing } = convertFirstDay(empty(), [
      { runtimeId: 'srv_a', target: SAM },
      { runtimeId: 'srv_b', target: SAM },
    ], { srv_a: { keyPath: '/keys/first' }, srv_b: { keyPath: '/keys/second' } })
    expect(file.records).toHaveLength(1)
    expect(file.records[0]!.signIn).toStrictEqual({ keyPath: '/keys/first' })
    expect(differing).toStrictEqual(['srv_b'])
  })

  it('a record a connect made before the conversion ran gets the saved sign-in, and the saved one is used meanwhile', async () => {
    await writeFile(join(state.dir, 'runtime-ssh-secrets.json'), JSON.stringify({ srv_website: { keyPath: '/keys/home' } }))
    await attachServerRuntime('srv_website', SAM)
    await expect(getSshSecret('srv_website')).resolves.toStrictEqual({ keyPath: '/keys/home', useAgent: undefined })
    await convertServerRecordsOnce([{ runtimeId: 'srv_website', target: SAM }])
    const file = normalizeServerRecords(JSON.parse(await readFile(join(state.dir, 'server-records.json'), 'utf8')))
    expect(file.records[0]!.signIn).toStrictEqual({ keyPath: '/keys/home' })
  })

  it('after the first day, a records file set aside starts empty: the saved workspaces, now stale, aren\'t read again', async () => {
    // The first day was over before this start: its mark is in the data folder; the
    // records file is gone (set aside as unreadable), the old list and sign-ins still there.
    await writeFile(join(state.dir, 'first-day-done'), '')
    await writeFile(join(state.dir, 'runtime-ssh-secrets.json'), JSON.stringify({ srv_website: { keyPath: '/keys/home' } }))
    const readStale = vi.fn(() => savedServerWorkspaces([remoteEntry('srv_website', SAM)]))
    await convertServerRecordsOnce(readStale)
    expect(readStale).not.toHaveBeenCalled()
    const file = normalizeServerRecords(JSON.parse(await readFile(join(state.dir, 'server-records.json'), 'utf8')))
    expect(file).toStrictEqual({ converted: true, records: [] })
  })

  it('the first day itself: its mark written while the conversion runs doesn\'t stop it', async () => {
    const converting = convertServerRecordsOnce(savedServerWorkspaces([remoteEntry('srv_website', SAM)]))
    // The history's first-day seed starts first and marks the day over when it is done.
    await writeFile(join(state.dir, 'first-day-done'), '')
    await converting
    const file = normalizeServerRecords(JSON.parse(await readFile(join(state.dir, 'server-records.json'), 'utf8')))
    expect(file.records.map(record => record.runtimeIds)).toStrictEqual([['srv_website']])
  })

  it('no saved server workspaces: an empty, converted file', () => {
    expect(convertFirstDay(empty(), [], {})).toStrictEqual({ file: { converted: true, records: [] }, differing: [] })
  })
})

// T-U-23.4.21: Forget on this computer, reachable or not (REQ-018 AC2, AC4, AC5). Test Plan §4.3.7.
describe('T-U-23.4.21 Forget on this computer', () => {
  const HOST_KEY = { type: 'ssh-ed25519', blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIGhvbWUtbWFjLWhvc3Qta2V5LWZvci1hLXRlc3QtMDE=' }

  it('a signed-in server is kept with this computer\'s key, its host keys and system; they survive the file\'s check', () => {
    const { file, id } = keepSignedInServer(empty(), { ...SAM, port: 2222 }, { hostKeys: [HOST_KEY], system: 'darwin' })
    expect(id).toBe('sam@home-mac.local:2222')
    const kept = normalizeServerRecords(JSON.parse(JSON.stringify(file)))
    expect(kept.records).toStrictEqual([{ id, user: 'sam', addresses: [{ host: 'home-mac.local', port: 2222 }], signIn: { computerKey: true, useAgent: false }, runtimeIds: [], hostKeys: [HOST_KEY], system: 'darwin' }])
    // Signing in again replaces the old sign-in with this computer's key, on the same record.
    const before = attachRuntime(empty(), 'srv_site', SAM, { keyPath: '/home/sam/.ssh/id_ed25519' })
    const again = keepSignedInServer(before, SAM, {})
    expect(again.file.records).toHaveLength(1)
    expect(again.file.records[0]!.signIn).toStrictEqual({ computerKey: true, useAgent: false })
    expect(again.file.records[0]!.runtimeIds).toStrictEqual(['srv_site'])
  })

  function deps(record: ServerRecord | undefined, reachable: boolean | KeyRemoval) {
    const order: string[] = []
    return {
      order,
      deps: {
        record: async () => record,
        closeOpen: async (ids: string[]) => { order.push(`close ${ids.join(',')}`) },
        removeKeyOnServer: async (): Promise<KeyRemoval> => {
          order.push('remove key there')
          if (reachable === false) throw new Error('unreachable')
          return reachable === true ? 'removed' : reachable
        },
        forgetHere: async () => { order.push('forget here'); return record?.runtimeIds ?? [] },
        forgetKept: async () => { order.push('forget list, history and sessions') },
      },
    }
  }
  const record: ServerRecord = { id: 'sam@home-mac.local:22', user: 'sam', addresses: [{ host: 'home-mac.local' }], signIn: { computerKey: true, useAgent: false }, runtimeIds: ['srv_site', 'srv_report'] }

  it('reachable: open workspaces are closed first, the key comes off there, then everything here goes (AC1, AC2, AC5)', async () => {
    const run = deps(record, true)
    await expect(forgetServer(record.id, run.deps)).resolves.toStrictEqual({ forgotten: true, keyStillOnServer: false })
    expect(run.order).toStrictEqual(['close srv_site,srv_report', 'remove key there', 'forget here', 'forget list, history and sessions'])
  })

  it('unreachable: nothing is forgotten yet and the answer says so, for the second confirm (REQ-031 AC3)', async () => {
    for (const how of [false, 'unreachable'] as const) {
      const run = deps(record, how)
      await expect(forgetServer(record.id, run.deps)).resolves.toStrictEqual({ forgotten: false, keyStillOnServer: true, unreachable: true })
      // Its open workspaces closed first (AC5); nothing here forgotten.
      expect(run.order).toStrictEqual(['close srv_site,srv_report', 'remove key there'])
    }
  })

  it('unreachable, and Forget chosen again on the second confirm: forgotten here, and this computer\'s key is still on the server (AC4; REQ-031 AC3)', async () => {
    const run = deps(record, false)
    await expect(forgetServer(record.id, run.deps, { evenIfUnreachable: true })).resolves.toStrictEqual({ forgotten: true, keyStillOnServer: true })
    expect(run.order).toStrictEqual(['close srv_site,srv_report', 'remove key there', 'forget here', 'forget list, history and sessions'])
  })

  it('a server that answers but can\'t take a key off (an older server) is forgotten here, its key still there; one with no line of ours is plain forgotten', async () => {
    const older = deps(record, 'not-offered')
    await expect(forgetServer(record.id, older.deps)).resolves.toStrictEqual({ forgotten: true, keyStillOnServer: true })
    const nothing = deps(record, 'nothing')
    await expect(forgetServer(record.id, nothing.deps)).resolves.toStrictEqual({ forgotten: true, keyStillOnServer: false })
  })

  it('removeComputerKeyThere: asks even with no key here; reached and removed, nothing there, not offered, or not reached', async () => {
    const session = (supports: boolean, removed: boolean) => ({ supports: () => supports, forgetKey: async () => removed })
    const answering = (s: ReturnType<typeof session>) => async (question: (x: ReturnType<typeof session>) => Promise<KeyRemoval>) => ({ ok: true as const, value: await question(s) })
    await expect(removeComputerKeyThere('ssh-ed25519 AAA', answering(session(true, true)), 'computer-keys')).resolves.toBe('removed')
    await expect(removeComputerKeyThere('ssh-ed25519 AAA', answering(session(true, false)), 'computer-keys')).resolves.toBe('nothing')
    await expect(removeComputerKeyThere('ssh-ed25519 AAA', answering(session(false, true)), 'computer-keys')).resolves.toBe('not-offered')
    let asked = false
    await expect(removeComputerKeyThere(null, async question => { asked = true; return { ok: true, value: await question(session(true, true)) } }, 'computer-keys')).resolves.toBe('nothing')
    expect(asked).toBe(true)
    await expect(removeComputerKeyThere('ssh-ed25519 AAA', async () => ({ ok: false }), 'computer-keys')).resolves.toBe('unreachable')
  })

  it('a server saved before this computer had its own key has no line there to take off; an unknown record is nothing', async () => {
    const older = deps({ ...record, signIn: { keyPath: '/home/sam/.ssh/id_ed25519' } }, true)
    await expect(forgetServer(record.id, older.deps)).resolves.toStrictEqual({ forgotten: true, keyStillOnServer: false })
    expect(older.order).not.toContain('remove key there')
    const none = deps(undefined, true)
    await expect(forgetServer('no-such-server', none.deps)).resolves.toStrictEqual({ forgotten: false, keyStillOnServer: false })
    expect(none.order).toStrictEqual([])
  })

  it('kept on disk: a saved server signs in with this computer\'s key; Forget removes its record and sign-ins here (the first day\'s old list is not edited)', async () => {
    const key = await ensureComputerKey({ dataDir: state.dir, safeStorage: { isEncryptionAvailable: () => true, encryptString: v => Buffer.from(`encrypted:${v}`), decryptString: v => v.toString().replace(/^encrypted:/, '') } })
    const id = await saveSignedInServer(SAM, { hostKeys: [HOST_KEY], system: 'linux' })
    await attachServerRuntime('srv_site', SAM)
    // computerKey: it signs in with this key alone (GAP-004).
    await expect(getSshSecret('srv_site')).resolves.toStrictEqual({ keyPath: key.keyPath, passphrase: key.passphrase, useAgent: false, computerKey: true })
    state.remote = [{ connection: { kind: 'server', runtimeId: 'srv_site', host: 'home-mac.local', user: 'sam', remotePath: '/Users/sam/website-redesign' } }]
    const result = await forgetServer(id, {
      record: serverRecordById,
      closeOpen: async () => {},
      removeKeyOnServer: async () => 'unreachable',
      forgetHere: forgetServerRecord,
    }, { evenIfUnreachable: true })
    expect(result).toStrictEqual({ forgotten: true, keyStillOnServer: true })
    await expect(serverRecordById(id)).resolves.toBeUndefined()
    expect(state.remote).toHaveLength(1)
    await expect(getSshSecret('srv_site')).resolves.toBeNull()
  }, 30_000)
})

describe('T-U-23.4.41 a record learns its server\'s identity from a hello, and a server added by a second address becomes one record (REQ-011 AC3)', () => {
  // The server as first added (its identity known), and the same server added again by another
  // address, before any hello reached that record: two records of one account.
  const known = (): ServerRecord => ({
    id: 'sam@srv-home-1', serverId: 'srv-home-1', user: 'sam', addresses: [{ host: '192.0.2.10' }, { host: '198.51.100.7' }],
    signIn: { keyPath: '/keys/id_ed25519' }, runtimeIds: ['srv_by_ip'],
  })
  const second = (user = 'sam'): ServerRecord => ({
    id: `${user}@home-mac.example.net:22`, user, addresses: [{ host: 'home-mac.example.net' }], signIn: { useAgent: true }, runtimeIds: ['srv_by_name'],
  })
  const both = (): ServerRecordsFile => ({ converted: true, records: [known(), second()] })

  it('the record without the identity learns it and becomes one with the record that knew it: every address and runtime id, the first sign-in', () => {
    for (const where of [{ runtimeId: 'srv_by_name' }, { id: 'sam@home-mac.example.net:22' }]) {
      const file = learnIdentity(both(), where, 'srv-home-1')
      expect(file.records).toHaveLength(1)
      expect(file.records[0]).toStrictEqual({
        id: 'sam@srv-home-1', serverId: 'srv-home-1', user: 'sam',
        addresses: [{ host: '192.0.2.10' }, { host: '198.51.100.7' }, { host: 'home-mac.example.net' }],
        signIn: { keyPath: '/keys/id_ed25519' }, runtimeIds: ['srv_by_ip', 'srv_by_name'],
      })
      expect(recordForRuntime(file, 'srv_by_name')?.signIn).toStrictEqual({ keyPath: '/keys/id_ed25519' })
    }
  })

  it('alone, the record keeps the identity under the id the chooser knows it by; learning it again changes nothing', () => {
    const file = learnIdentity({ converted: true, records: [second()] }, { runtimeId: 'srv_by_name' }, 'srv-home-1')
    expect(file.records).toStrictEqual([{ ...second(), serverId: 'srv-home-1' }])
    expect(learnIdentity(file, { runtimeId: 'srv_by_name' }, 'srv-home-1')).toBe(file)
  })

  it('the same server under another account is another sign-in: the record learns the identity, and the two stay apart', () => {
    const file = learnIdentity({ converted: true, records: [known(), second('alex')] }, { runtimeId: 'srv_by_name' }, 'srv-home-1')
    expect(file.records).toHaveLength(2)
    expect(file.records[0]).toStrictEqual(known())
    expect(file.records[1]).toMatchObject({ id: 'alex@home-mac.example.net:22', user: 'alex', serverId: 'srv-home-1', addresses: [{ host: 'home-mac.example.net' }], runtimeIds: ['srv_by_name'], signIn: { useAgent: true } })
  })

  it('a record that knows another identity keeps it and is not made one with anything; no record, an empty identity: nothing changes', () => {
    const other: ServerRecord = { ...second(), id: 'sam@srv-other-2', serverId: 'srv-other-2' }
    const file: ServerRecordsFile = { converted: true, records: [known(), other] }
    expect(learnIdentity(file, { runtimeId: 'srv_by_name' }, 'srv-home-1')).toBe(file)
    expect(learnIdentity(file, { id: 'sam@srv-other-2' }, 'srv-home-1')).toBe(file)
    const plain = both()
    expect(learnIdentity(plain, { runtimeId: 'srv_unknown' }, 'srv-home-1')).toBe(plain)
    expect(learnIdentity(plain, { id: 'sam@nowhere.example:22' }, 'srv-home-1')).toBe(plain)
    expect(learnIdentity(plain, { runtimeId: 'srv_by_name' }, '')).toBe(plain)
  })

  it('kept on disk: the duplicate heals by itself on the next hello through it, and says which record it is now; a second hello writes nothing', async () => {
    await writeFile(join(state.dir, 'server-records.json'), JSON.stringify(both()))
    await expect(recordServerIdentity({ runtimeId: 'srv_by_name' }, 'srv-home-1')).resolves.toBe('sam@srv-home-1')
    const disk = normalizeServerRecords(JSON.parse(await readFile(join(state.dir, 'server-records.json'), 'utf8')))
    expect(disk.records).toHaveLength(1)
    expect(disk.records[0]).toMatchObject({ id: 'sam@srv-home-1', runtimeIds: ['srv_by_ip', 'srv_by_name'], signIn: { keyPath: '/keys/id_ed25519' } })
    expect(disk.records[0]!.addresses.map(address => address.host)).toStrictEqual(['192.0.2.10', '198.51.100.7', 'home-mac.example.net'])
    const before = await readFile(join(state.dir, 'server-records.json'), 'utf8')
    await expect(recordServerIdentity({ runtimeId: 'srv_by_name' }, 'srv-home-1')).resolves.toBeNull()
    await expect(recordServerIdentity({ id: 'sam@srv-home-1' }, 'srv-other-2')).resolves.toBeNull()
    await expect(readFile(join(state.dir, 'server-records.json'), 'utf8')).resolves.toBe(before)
  })
})
