// Test Plan: optimization-capture §4.5.2, optimization-capture §4.6.2
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE, type CaptureOverview, type OptimizationCaptureSettings } from '../../shared/optimizationCapture'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { JournalWriter } from '../journal/journalWriter'
import { servedCapture } from './captureServed'
import { BRAND } from '../../shared/brand'

vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))

const fixture = vi.hoisted(() => ({
  profile: '', home: '', changed: undefined as (() => void) | undefined,
  settings: undefined as OptimizationCaptureSettings | undefined,
  writer: undefined as JournalWriter | undefined,
  status: undefined as (() => void) | undefined,
}))
vi.mock('electron', () => ({ app: { getPath: () => fixture.profile } }))
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), homedir: () => fixture.home }))
vi.mock('../workspaceManager', () => ({ listWorkspaces: () => [{ rootPath: fixture.home, name: 'Synthetic workspace' }] }))
vi.mock('../store', () => ({
  getSettingSync: () => fixture.settings,
  setSettingsFromMain: async ({ optimizationCapture }: { optimizationCapture: OptimizationCaptureSettings }) => {
    fixture.settings = optimizationCapture
    await fixture.writer!.configure(optimizationCapture)
    fixture.changed?.()
  },
  subscribeSettingsChanged: (changed: () => void) => { fixture.changed = changed; return () => { fixture.changed = undefined } },
}))
vi.mock('../journal/captureRuntime', () => ({
  optimizationCaptureStatus: () => fixture.writer!.status,
  captureCollected: () => fixture.writer!.collected,
  captureLastCleanup: () => fixture.writer!.lastCleanup,
  captureStatistics: () => fixture.writer!.statistics(),
  clearCaptureJournal: () => fixture.writer!.clear(),
  saveJournalFlag: (...args: Parameters<JournalWriter['saveFlag']>) => fixture.writer!.saveFlag(...args),
  onOptimizationCaptureStatus: (status: () => void) => { fixture.status = status; return () => { fixture.status = undefined } },
}))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {
  flagReference: async (workspaceId: string, location: { panel?: string; chat?: string }) =>
    workspaceId === 'workspace-fixture' && location.chat === 'chat-fixture' ? {
      actor: 'agent-fixture', ref: { session: 'ses_fixture', entries: ['entry-one', 'entry-two'] },
    } : undefined,
} }))

test('T-U-24.1.45 checks and writes capture on the server, returning only references for a local flag', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'served-capture-'))
  fixture.home = path.join(root, 'server-home')
  fixture.profile = path.join(root, 'server-profile')
  const folder = path.join(fixture.home, 'Synthetic journal')
  const detached = path.join(root, 'detached')
  fixture.settings = DEFAULT_OPTIMIZATION_CAPTURE
  fixture.writer = new JournalWriter({
    userData: fixture.profile, env: { VITEST: 'true', CATE_E2E_JOURNAL_HOME: fixture.home },
    build: { build: 'test', version: '1', commit: 'fixture', electron: '1', node: '22', os: 'fixture', pi: '1', computer: 'fixture', role: 'server', serverId: 'server-fixture' },
    onFailure: () => {}, onStatus: () => fixture.status?.(),
  })
  vi.stubEnv('CATE_E2E_JOURNAL_HOME', fixture.home)
  const changed = vi.fn()
  const off = servedCapture.subscribe(changed)
  const call = (method: string, ...args: unknown[]) => servedCapture.call(method, args, 'workspace-fixture')
  const envelope: ContextEnvelope = {
    capturedAt: '2026-12-11T12:00:00.000Z',
    path: [{ kind: 'workspace', id: 'workspace-fixture', label: 'Synthetic workspace' }, { kind: 'session', id: 'chat-fixture', label: 'Fixture chat' }],
    rendering: { windowId: 1, panel: { type: 'cateAgent', id: 'panel-fixture' }, location: null },
  }
  try {
    await Promise.all([mkdir(fixture.home), mkdir(fixture.profile)])
    await expect(call('get')).resolves.toMatchObject({ settings: DEFAULT_OPTIMIZATION_CAPTURE, status: 'off', notes: [], collected: null, lastCleanup: null })
    await expect(call('set', { enabled: true, folder: path.join(root, 'wrong-computer') })).resolves.toStrictEqual({ ok: false, code: 'unwritable' })
    await expect(call('checkFolder', '~/Synthetic journal')).resolves.toStrictEqual({ writable: false, notes: [] })
    await expect(call('set', { enabled: true, folder: '~/Synthetic journal' })).resolves.toStrictEqual({ ok: true })
    const settings = await call('get') as CaptureOverview
    expect(settings).toMatchObject({
      status: 'recording', settings: { enabled: true, folder: '~/Synthetic journal' },
      notes: [{ kind: 'in-workspace', workspace: 'Synthetic workspace' }],
    })
    await expect(call('checkFolder', '~/Synthetic journal')).resolves.toMatchObject({ writable: true, notes: settings.notes })
    expect(changed).toHaveBeenCalled()
    const ref = { actor: 'agent-fixture', ref: { session: 'ses_fixture', entries: ['entry-one', 'entry-two'] } }
    await expect(call('get', { flagLocation: { panel: 'panel-fixture', chat: 'chat-fixture' } })).resolves.toStrictEqual(ref)
    await expect(call('get', { flagLocation: { chat: 'other-chat' } })).resolves.toStrictEqual({})
    await expect(call('flag', 'Joined synthetic flag', envelope)).resolves.toStrictEqual({ outcome: 'written' })
    const [day] = await readdir(path.join(folder, 'runs'))
    const [name] = await readdir(path.join(folder, 'runs', day))
    const run = path.join(folder, 'runs', day, name)
    const flags = (await readFile(run, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line)).filter(event => event.kind === 'user.flag')
    expect(flags).toStrictEqual([expect.objectContaining({ ...ref, ws: 'workspace-fixture',
      data: expect.objectContaining({ note: 'Joined synthetic flag', agent: 'agent-fixture' }),
    })])
    await expect(call('statistics')).resolves.toMatchObject({ at: expect.any(String) })
    await rename(folder, detached)
    await fixture.writer.checkFolder()
    await expect(call('flag', 'Discarded synthetic flag', envelope)).resolves.toStrictEqual({ outcome: 'unavailable' })
    await rename(detached, folder)
    await fixture.writer.checkFolder()
    await expect(readFile(run, 'utf8')).resolves.not.toContain('Discarded synthetic flag')
    await expect(call('clear')).resolves.toStrictEqual({ notDeleted: { names: [], count: 0 } })
    await expect(readdir(path.join(folder, 'flags'))).resolves.toStrictEqual([])
  } finally {
    off()
    await fixture.writer.stop('quit')
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.45 keeps the journal under the server\'s own home for the default path, and shows it with ~ kept', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'served-capture-home-'))
  fixture.home = path.join(root, 'server-home')
  fixture.profile = path.join(root, 'server-profile')
  fixture.settings = DEFAULT_OPTIMIZATION_CAPTURE
  fixture.writer = new JournalWriter({
    userData: fixture.profile, env: { VITEST: 'true', CATE_E2E_JOURNAL_HOME: fixture.home },
    build: { build: 'test', version: '1', commit: 'fixture', electron: '1', node: '22', os: 'linux', pi: '1', computer: 'fixture', role: 'server', serverId: 'server-fixture' },
    onFailure: () => {},
  })
  vi.stubEnv('CATE_E2E_JOURNAL_HOME', fixture.home)
  const call = (method: string, ...args: unknown[]) => servedCapture.call(method, args, 'workspace-fixture')
  const defaultPath = '~/' + BRAND.name + ' Harness Journal'
  try {
    await Promise.all([mkdir(fixture.home), mkdir(fixture.profile)])
    // The joined computer's field starts with this path; the server resolves it against its own home.
    await expect(call('set', { enabled: true, folder: defaultPath })).resolves.toStrictEqual({ ok: true })
    expect(fixture.settings?.folder).toBe(path.join(fixture.home, BRAND.name + ' Harness Journal'))
    expect((await stat(path.join(fixture.home, BRAND.name + ' Harness Journal', 'runs'))).isDirectory()).toBe(true)
    await expect(call('get')).resolves.toMatchObject({ settings: { enabled: true, folder: defaultPath }, status: 'recording' })
    // A relative path is not a server path.
    await expect(call('set', { folder: 'relative/journal' })).resolves.toStrictEqual({ ok: false, code: 'unwritable' })
    await expect(call('checkFolder', 'relative/journal')).resolves.toStrictEqual({ writable: false, notes: [] })
  } finally {
    await fixture.writer.stop('quit')
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.45 serve.capture is a served feature of its own, not a join contract entry, offered only with the service', async () => {
  const { JOIN_FEATURES } = await import('./joinContract')
  const { SERVE_CAPTURE_FEATURE } = await import('../runtime/runtimeContract')
  expect(SERVE_CAPTURE_FEATURE).toBe('serve.capture')
  expect(JOIN_FEATURES).not.toContain(SERVE_CAPTURE_FEATURE)
  const { createScreenServices } = await import('./chatsServed')
  const deps = (capture?: unknown) => ({
    chats: { callerForPanel: () => undefined }, workspaceFor: async () => ({ id: 'workspace-fixture', rootPath: '/synthetic/folder' }),
    ...(capture ? { capture } : {}),
  }) as never
  const screen = { screenId: 'laptop', slot: 1, name: 'laptop', kind: 'computer', folder: '/synthetic/folder' } as const
  expect(createScreenServices(screen, deps()).capture).toBeUndefined()
  expect(createScreenServices(screen, deps({ call: vi.fn(), subscribe: () => () => {} })).capture).toBe(true)
})

test('T-U-24.1.45 (REQ-041 AC5) a screen in control and a screen watching may both change the server\'s capture', async () => {
  const { createScreenServices } = await import('./chatsServed')
  const { createWorkspaceControl } = await import('../workspaceModel/control')
  const capture = { call: vi.fn(async (method: string) => method === 'set' ? { ok: true } : null), subscribe: () => () => {} }
  const control = createWorkspaceControl({ serverShows: () => false, serverName: () => 'home-mac' })
  const deps = {
    chats: { callerForPanel: () => undefined }, control, capture,
    workspaceFor: async () => ({ id: 'workspace-fixture', rootPath: '/synthetic/folder' }),
  } as never
  const join = (screenId: string, slot: number) => createScreenServices({ screenId, slot, name: screenId, kind: 'computer', folder: '/synthetic/folder' }, deps)
  const laptop = join('laptop', 1)
  // The desk joins last and takes control; the laptop is watching.
  const desk = join('desk', 2)
  expect(laptop.mayChange?.()).toBe(false)
  expect(desk.mayChange?.()).toBe(true)
  for (const [screen, retentionDays] of [[laptop, 7], [desk, 14]] as const) {
    await expect(screen.call('capture', 'set', [{ retentionDays }])).resolves.toStrictEqual({ ok: true, value: { ok: true } })
  }
  expect(capture.call.mock.calls).toStrictEqual([
    ['set', [{ retentionDays: 7 }], 'workspace-fixture'],
    ['set', [{ retentionDays: 14 }], 'workspace-fixture'],
  ])
})

test('T-I-24.1.21 two journals in one process, joined through the served capture service: the flag lands on the chosen side only', async () => {
  const { createScreenServices } = await import('./chatsServed')
  const { routeFlag } = await import('../journal/routeFlag')
  const root = await mkdtemp(path.join(tmpdir(), 'joined-capture-pair-'))
  fixture.home = path.join(root, 'server-home')
  fixture.profile = path.join(root, 'server-profile')
  const serverFolder = path.join(fixture.home, 'Server journal')
  const clientProfile = path.join(root, 'client-profile')
  const clientFolder = path.join(clientProfile, 'Client journal')
  fixture.settings = DEFAULT_OPTIMIZATION_CAPTURE
  fixture.writer = new JournalWriter({
    userData: fixture.profile, env: { VITEST: 'true', CATE_E2E_JOURNAL_HOME: fixture.home },
    build: { build: 'test', version: '1', commit: 'fixture', electron: '1', node: '22', os: 'fixture', pi: '1', computer: 'server', role: 'server', serverId: 'server-fixture' },
    onFailure: () => {},
  })
  const client = new JournalWriter({
    userData: clientProfile,
    build: { build: 'test', version: '1', commit: 'fixture', electron: '1', node: '22', os: 'fixture', pi: '1', computer: 'laptop', role: 'computer' },
    onFailure: () => {},
  })
  vi.stubEnv('CATE_E2E_JOURNAL_HOME', fixture.home)
  // The joining side's call, as callServer unwraps a served answer.
  const screen = createScreenServices({ screenId: 'laptop', slot: 1, name: 'laptop', kind: 'computer', folder: '/synthetic/folder' }, {
    chats: { callerForPanel: () => undefined }, capture: servedCapture,
    workspaceFor: async () => ({ id: 'workspace-fixture', rootPath: '/synthetic/folder' }),
  } as never)
  const joined = {
    call: async (method: string, args: unknown[]) => {
      const answer = await screen.call('capture', method, args) as { ok: boolean; value?: unknown; error?: { message?: string } }
      if (!answer.ok) throw new Error(answer.error?.message)
      return answer.value
    },
  }
  const envelope: ContextEnvelope = {
    capturedAt: '2026-12-11T12:00:00.000Z',
    path: [{ kind: 'workspace', id: 'workspace-fixture', label: 'Synthetic workspace' }, { kind: 'session', id: 'chat-fixture', label: 'Fixture chat' }],
    rendering: { windowId: 1, panel: { type: 'cateAgent', id: 'panel-fixture' }, location: null },
  }
  const flag = (note: string) => routeFlag(note, envelope, {
    localEnabled: client.status !== 'off', localStatus: client.status, serverId: 'server-fixture', joined,
    localReference: async () => ({}),
    write: context => client.saveFlag(note, 'key', envelope, { ws: 'workspace-fixture', ...context }),
  })
  const flagsIn = async (folder: string) => {
    const out: Array<Record<string, any>> = []
    for (const day of await readdir(path.join(folder, 'runs')).catch(() => [] as string[])) {
      for (const name of await readdir(path.join(folder, 'runs', day))) {
        out.push(...(await readFile(path.join(folder, 'runs', day, name), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line)).filter(event => event.kind === 'user.flag'))
      }
    }
    return out
  }
  try {
    await Promise.all([mkdir(fixture.home), mkdir(fixture.profile), mkdir(clientProfile)])
    await mkdir(clientFolder)
    await expect(joined.call('set', [{ enabled: true, folder: '~/Server journal' }])).resolves.toStrictEqual({ ok: true })
    await client.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: clientFolder })

    // This computer's capture on: written here, with the server's id and its agent's references.
    await expect(flag('Synthetic local flag')).resolves.toBe('written')
    await expect(flagsIn(clientFolder)).resolves.toStrictEqual([expect.objectContaining({
      actor: 'agent-fixture', ref: { session: 'ses_fixture', entries: ['entry-one', 'entry-two'] }, ws: 'workspace-fixture',
      data: expect.objectContaining({ note: 'Synthetic local flag', server: 'server-fixture' }),
    })])
    await expect(flagsIn(serverFolder)).resolves.toStrictEqual([])

    // This computer's capture paused while the server records: nothing on either side.
    await rename(clientFolder, clientFolder + '-away')
    await client.checkFolder()
    expect(client.status).toBe('paused')
    await expect(flag('Synthetic paused flag')).resolves.toBe('unavailable')
    await rename(clientFolder + '-away', clientFolder)
    await client.checkFolder()
    expect(JSON.stringify(await flagsIn(clientFolder))).not.toContain('Synthetic paused flag')
    await expect(flagsIn(serverFolder)).resolves.toStrictEqual([])

    // Only the server's on: sent through serve.capture and written there.
    await client.configure(DEFAULT_OPTIMIZATION_CAPTURE)
    await expect(flag('Synthetic server flag')).resolves.toBe('written')
    await expect(flagsIn(serverFolder)).resolves.toStrictEqual([expect.objectContaining({
      actor: 'agent-fixture', ws: 'workspace-fixture', data: expect.objectContaining({ note: 'Synthetic server flag' }),
    })])

    // Only the server's on, and it is paused: unavailable, nothing written.
    await rename(serverFolder, serverFolder + '-away')
    await fixture.writer.checkFolder()
    await expect(flag('Synthetic server paused flag')).resolves.toBe('unavailable')
    await rename(serverFolder + '-away', serverFolder)
    await fixture.writer.checkFolder()
    expect(JSON.stringify(await flagsIn(serverFolder))).not.toContain('Synthetic server paused flag')
    expect(JSON.stringify(await flagsIn(clientFolder))).not.toContain('Synthetic server')
  } finally {
    await client.stop('quit')
    await fixture.writer.stop('quit')
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
