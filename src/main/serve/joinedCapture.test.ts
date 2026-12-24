// Test Plan: optimization-capture §4.5.2
import { expect, vi, test } from 'vitest'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { routeFlag } from '../journal/routeFlag'
import { joinedCaptureFor } from './joinedCapture'

const join = vi.hoisted(() => ({
  features: [] as string[],
  call: vi.fn(async (_service: string, _method: string, _args: unknown[]): Promise<unknown> => ({ ok: true })),
}))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { backEndHello: () => ({ features: join.features }) } }))
vi.mock('./joinedServer', () => ({
  joinedServeFor: (workspaceId: string | undefined) => workspaceId === 'joined-workspace' ? { runtimeId: 'runtime-fixture' } : null,
  callServer: (_joined: unknown, service: string, method: string, args: unknown[]) => join.call(service, method, args),
}))

const envelope: ContextEnvelope = {
  capturedAt: '2026-12-11T12:00:00.000Z',
  path: [{ kind: 'workspace', id: 'fixture', label: 'Fixture workspace' }, { kind: 'session', id: 'chat-fixture', label: 'Synthetic chat' }],
  rendering: { windowId: 1, panel: { id: 'agent-panel', type: 'cateAgent' }, location: null },
}

test('T-I-24.1.21 sends a joined flag to the chosen computer and never falls back from a paused local journal', async () => {
  const reference = { actor: 'agent-fixture', ref: { session: 'ses_fixture', entries: ['entry-one'] } }
  const call = vi.fn().mockResolvedValue(reference)
  const write = vi.fn().mockResolvedValue('written')
  const localReference = vi.fn()
  const route = { localEnabled: true, localStatus: 'recording' as const, serverId: 'fixture-server',
    joined: { call }, localReference, write }
  await expect(routeFlag('Synthetic flag', envelope, route)).resolves.toBe('written')
  expect(call).toHaveBeenCalledExactlyOnceWith('get', [{ flagLocation: { panel: 'agent-panel', chat: 'chat-fixture' } }])
  expect(write).toHaveBeenCalledExactlyOnceWith({ ...reference, server: 'fixture-server' })
  expect(localReference).not.toHaveBeenCalled()

  call.mockClear()
  write.mockClear()
  await expect(routeFlag('Paused local flag', envelope, { ...route, localStatus: 'paused' })).resolves.toBe('unavailable')
  expect(call).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()

  call.mockResolvedValue({ outcome: 'written' })
  await expect(routeFlag('Synthetic server flag', envelope, { ...route, localEnabled: false })).resolves.toBe('written')
  expect(call).toHaveBeenCalledExactlyOnceWith('flag', ['Synthetic server flag', envelope])
  expect(write).not.toHaveBeenCalled()

  call.mockResolvedValue({ outcome: 'unavailable' })
  await expect(routeFlag('Paused server flag', envelope, { ...route, localEnabled: false })).resolves.toBe('unavailable')
  expect(write).not.toHaveBeenCalled()
  call.mockClear()
  await expect(routeFlag('Both are off', envelope, { ...route, localEnabled: false, joined: null })).resolves.toBe('unavailable')
  expect(call).not.toHaveBeenCalled()
})

test('T-I-24.1.21 reports a server flag call that fails in transport as failed, not as an unavailable folder', async () => {
  const write = vi.fn()
  const call = vi.fn().mockRejectedValue(new Error('synthetic connection lost'))
  const route = { localEnabled: false, localStatus: 'off' as const, serverId: 'fixture-server', joined: { call }, localReference: vi.fn(), write }
  await expect(routeFlag('Synthetic server flag', envelope, route)).resolves.toBe('failed')
  call.mockResolvedValue({ outcome: 'surprise' })
  await expect(routeFlag('Synthetic server flag', envelope, route)).resolves.toBe('failed')
  call.mockResolvedValue(null)
  await expect(routeFlag('Synthetic server flag', envelope, route)).resolves.toBe('failed')
  expect(write).not.toHaveBeenCalled()
})

test('T-I-24.1.21 still writes a local flag without server references when the server does not answer the flagLocation lookup', async () => {
  const write = vi.fn().mockResolvedValue('written')
  const overview = { settings: { enabled: true, folder: '~/journal', retentionDays: 30, sizeCapBytes: 5e9 }, status: 'recording', notes: [], collected: null, lastCleanup: null }
  // A server whose `get` ignores the argument answers with its overview; one that refuses it rejects.
  for (const answer of [Promise.resolve(overview), Promise.reject(new Error('synthetic unknown argument')), Promise.resolve(undefined)]) {
    answer.catch(() => {})
    write.mockClear()
    const call = vi.fn().mockReturnValue(answer)
    const route = { localEnabled: true, localStatus: 'recording' as const, serverId: 'fixture-server', joined: { call }, localReference: vi.fn(), write }
    await expect(routeFlag('Synthetic local flag', envelope, route)).resolves.toBe('written')
    expect(write).toHaveBeenCalledExactlyOnceWith({ server: 'fixture-server' })
  }
})

test('T-I-24.1.21 a server without serve.capture is not asked for references: the local flag is written with only its server id', async () => {
  const write = vi.fn().mockResolvedValue('written')
  const localReference = vi.fn()
  const route = { localEnabled: true, localStatus: 'recording' as const, serverId: 'fixture-server', joined: null, localReference, write }
  await expect(routeFlag('Synthetic local flag', envelope, route)).resolves.toBe('written')
  expect(write).toHaveBeenCalledExactlyOnceWith({ server: 'fixture-server' })
  expect(localReference).not.toHaveBeenCalled()
})

test('T-I-24.1.21 the joining side uses serve.capture only while the server offers the feature', async () => {
  join.features = ['pty.attach']
  expect(joinedCaptureFor('joined-workspace')).toBeNull()
  join.features = ['pty.attach', 'serve.capture']
  expect(joinedCaptureFor('local-workspace')).toBeNull()
  expect(joinedCaptureFor(undefined)).toBeNull()
  const joined = joinedCaptureFor('joined-workspace')!
  await joined.call('flag', ['Synthetic', null])
  expect(join.call).toHaveBeenCalledExactlyOnceWith('capture', 'flag', ['Synthetic', null])
})
