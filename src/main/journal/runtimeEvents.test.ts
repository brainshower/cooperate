// Test Plan: optimization-capture §4.2.4, optimization-capture §4.2.12, optimization-capture §4.6.1
import { expect, vi, test } from 'vitest'
import type { HelloFrame } from '../../runtime/protocol'
import { runtimeConnectEvent } from './runtimeEvents'

test('T-U-24.1.25 derives CLI marker support from the hello feature claim', () => {
  const hello = { runtimeVersion: '999.0', features: [] } as unknown as HelloFrame
  expect(runtimeConnectEvent('workspace', 'synthetic', 'ssh', hello, null).data?.cliMarked).toBe(false)
  expect(runtimeConnectEvent('workspace', 'synthetic', 'ssh', { ...hello, runtimeVersion: '0.0', features: ['cli.marker'] }, 0).data?.cliMarked).toBe(true)
})

test('T-U-24.1.55 records joined workspace identity and a nullable clock offset, and marks only server runs', async () => {
  const { journalMachineRole, workspaceOpenEvent } = await import('./runtimeEvents')
  const makeId = () => 'server-fixture'
  expect(journalMachineRole(false, false, makeId)).toStrictEqual({ role: 'computer' })
  expect(journalMachineRole(true, false, makeId)).toStrictEqual({ role: 'server', serverId: 'server-fixture' })
  expect(journalMachineRole(false, true, makeId)).toStrictEqual({ role: 'server', serverId: 'server-fixture' })
  expect(workspaceOpenEvent('workspace', 'Synthetic workspace', { kind: 'joined', server: 'server-fixture', clockOffset: 75 })).toStrictEqual({
    kind: 'ws.open', ws: 'workspace', data: { name: 'Synthetic workspace', remote: 'joined', server: 'server-fixture', clockOffset: 75 }
  })
  expect(workspaceOpenEvent('old', 'Older server', { kind: 'joined', server: 'old-server', clockOffset: null }).data).toStrictEqual({
    name: 'Older server', remote: 'joined', server: 'old-server', clockOffset: null
  })
  expect(workspaceOpenEvent('local', 'On this computer', { kind: 'local' }).data).toStrictEqual({
    name: 'On this computer', remote: 'local'
  })
})

test('T-U-24.1.56 keeps a daemon stack and the timeout side when the error supplies them', async () => {
  const { runtimeFailureEvent } = await import('./runtimeEvents')
  const error = Object.assign(new Error('Synthetic runtime timeout'), {
    code: 'runtime-request-timeout', runtimeDiagnostic: { reference: 'runtime-fixture', stack: 'Synthetic daemon stack' },
  })
  expect(runtimeFailureEvent('workspace', 'agent.writeLine', error)).toMatchObject({
    kind: 'ws.runtime.fail', ws: 'workspace', data: { message: 'Synthetic runtime timeout', error: {
      code: 'runtime-request-timeout', reference: 'runtime-fixture', layer: 'runtime-rpc',
      exception: { stack: 'Synthetic daemon stack' }, timing: { phase: 'rpc', timedOutSide: 'runtime' },
    } },
  })
  const older = runtimeFailureEvent('workspace', 'agent.writeLine', new Error('Synthetic older daemon fault'))
  expect(older.data?.error).toMatchObject({ layer: 'runtime-rpc', exception: { message: 'Synthetic older daemon fault' } })
  expect(JSON.stringify(older)).not.toContain('stack')
})

test('T-U-24.1.55 measures a joined workspace\'s clock offset over a stand-in join connection to the server program\'s clock method, 4 s ahead, within the round trip', async () => {
  const { RpcServer } = await import('../../runtime/rpcServer')
  const { RuntimeRpcClient } = await import('../runtime/rpcClient')
  const { runtimeClockOffset, workspaceOpenEvent } = await import('./runtimeEvents')
  const delay = 100
  const client = new RuntimeRpcClient(line => { setTimeout(() => server.handleChunk(line), delay) })
  const server = new RpcServer({} as never, line => { setTimeout(() => client.handleChunk(line), delay) }, { hello: { features: ['clock'] } })
  try {
    server.start()
    const hello = await client.ready
    // This computer's clock is 4 s behind the server's.
    const started = performance.now()
    const offset = await runtimeClockOffset(client, hello.features, () => Date.now() - 4_000)
    const roundTrip = performance.now() - started
    expect(offset).not.toBeNull()
    expect(Math.abs(offset! - 4_000)).toBeLessThanOrEqual(roundTrip / 2 + 5)
    // Both legs take the same delay, so the midpoint of the round trip is close to exact; an
    // estimate taken at the send or at the reply would be a whole leg (100 ms) off.
    expect(Math.abs(offset! - 4_000)).toBeLessThan(50)
    expect(workspaceOpenEvent('joined-ws', 'Synthetic joined', { kind: 'joined', server: 'server-fixture', clockOffset: offset })).toStrictEqual({
      kind: 'ws.open', ws: 'joined-ws', data: { name: 'Synthetic joined', remote: 'joined', server: 'server-fixture', clockOffset: offset },
    })
  } finally {
    client.dispose()
    server.dispose()
  }
})

test('T-U-24.1.55 a server whose hello lacks clock, or whose clock call fails, gives a null offset with no error', async () => {
  const { runtimeClockOffset } = await import('./runtimeEvents')
  const call = vi.fn(async () => Date.now())
  await expect(runtimeClockOffset({ call }, ['cli.marker'])).resolves.toBeNull()
  await expect(runtimeClockOffset({ call }, undefined)).resolves.toBeNull()
  expect(call).not.toHaveBeenCalled()
  await expect(runtimeClockOffset({ call: async () => { throw new Error('synthetic unknown method') } }, ['clock'])).resolves.toBeNull()
  await expect(runtimeClockOffset({ call: async () => 'not a time' }, ['clock'])).resolves.toBeNull()
})

test('T-U-24.1.55 run.start carries the role and computer, with the server id only on a server; with capture off no ws.open is written', async () => {
  const { mkdtemp, mkdir, readdir, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { JournalWriter } = await import('./journalWriter')
  const { DEFAULT_OPTIMIZATION_CAPTURE } = await import('../../shared/optimizationCapture')
  const { workspaceOpenEvent } = await import('./runtimeEvents')
  const root = await mkdtemp(path.join(tmpdir(), 'journal-run-role-'))
  const base = { build: 'test' as const, version: 'synthetic', commit: 'synthetic', electron: '1', node: '22', os: 'fixture', pi: '1', computer: 'Synthetic Mac' }
  const writers: InstanceType<typeof JournalWriter>[] = []
  try {
    for (const [name, build] of [
      ['server', { ...base, role: 'server', serverId: 'server-fixture' }],
      ['computer', { ...base, role: 'computer' }],
    ] as const) {
      const journal = path.join(root, name, 'journal')
      await mkdir(journal, { recursive: true })
      const writer = new JournalWriter({ userData: path.join(root, name), build, onFailure: () => {} })
      writers.push(writer)
      await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
      await writer.flush()
      const [day] = await readdir(path.join(journal, 'runs'))
      const [file] = await readdir(path.join(journal, 'runs', day))
      const start = JSON.parse((await readFile(path.join(journal, 'runs', day, file), 'utf8')).split('\n')[0])
      expect(start.kind).toBe('run.start')
      expect(start.data).toMatchObject({ role: name, computer: 'Synthetic Mac' })
      if (name === 'server') expect(start.data.serverId).toBe('server-fixture')
      else expect(start.data).not.toHaveProperty('serverId')
    }
    const off = new JournalWriter({ userData: root, build: { ...base, role: 'computer' }, onFailure: () => {} })
    writers.push(off)
    await off.configure(DEFAULT_OPTIMIZATION_CAPTURE)
    expect(off.status).toBe('off')
    expect(off.record(workspaceOpenEvent('joined-ws', 'Synthetic joined', { kind: 'joined', server: 'server-fixture', clockOffset: 0 }))).toBe(false)
  } finally {
    for (const writer of writers) await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.56 labels a handshake timeout as the runtime\'s side and counts only uncoded or timed-out daemon answers as failures', async () => {
  const { isRuntimeDaemonFailure, runtimeConnectFailureEvent } = await import('./runtimeEvents')
  const timeout = Object.assign(new Error('The runtime did not answer in time.'), { code: 'runtime-handshake-timeout' })
  expect(runtimeConnectFailureEvent('workspace-fixture', timeout)).toMatchObject({ kind: 'ws.runtime.fail', ws: 'workspace-fixture', data: {
    code: 'runtime-handshake-timeout', error: { layer: 'runtime-rpc', timing: { phase: 'connect', timedOutSide: 'runtime' } },
  } })
  const wrapped = new Error('Could not reach the server', { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }) })
  expect(runtimeConnectFailureEvent(undefined, wrapped).data?.error).toMatchObject({ layer: 'connection', connection: { networkCode: 'ENOTFOUND' } })
  expect(isRuntimeDaemonFailure(new Error('Synthetic'))).toBe(true)
  expect(isRuntimeDaemonFailure(Object.assign(new Error('timed out'), { code: 'runtime-request-timeout' }))).toBe(true)
  expect(isRuntimeDaemonFailure(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))).toBe(false)
  expect(isRuntimeDaemonFailure(Object.assign(new Error('Refused'), { ref: { key: 'fixture:key' } }))).toBe(false)
  expect(isRuntimeDaemonFailure(undefined)).toBe(false)
})

test('T-U-24.1.56 joins a daemon failure to a tool only by the reply\'s own reference, once, and not after a minute', async () => {
  const { rememberReverseRuntimeFailure, takeReverseRuntimeFailure } = await import('./runtimeEvents')
  const daemon = () => {
    const error = new Error('Synthetic daemon failure')
    Object.defineProperty(error, 'runtimeDiagnostic', { value: { reference: 'daemon-ref-01', stack: 'Error: Synthetic daemon failure\n    at dispatch (rpcServer.ts:1:1)' } })
    return new Error('Handler failed', { cause: error })
  }
  rememberReverseRuntimeFailure('endpoint-ref-01', daemon(), 1_000)
  // Text that merely mentions the reference (a log the tool printed) is not the reply.
  expect(takeReverseRuntimeFailure(undefined, 'main.log: invoke failed reference=endpoint-ref-01', 1_500)).toBeUndefined()
  expect(takeReverseRuntimeFailure(undefined, '{"error":"internal","reference":"endpoint-ref-01"}', 1_500))
    .toMatchObject({ layer: 'runtime-rpc', reference: 'daemon-ref-01', exception: { stack: expect.stringContaining('rpcServer') } })
  expect(takeReverseRuntimeFailure('endpoint-ref-01', undefined, 1_600)).toBeUndefined()
  rememberReverseRuntimeFailure('endpoint-ref-02', daemon(), 1_000)
  expect(takeReverseRuntimeFailure('endpoint-ref-02', undefined, 61_001)).toBeUndefined()
  // A timeout is the runtime's even with no diagnostic; a plain handler error is not.
  rememberReverseRuntimeFailure('endpoint-ref-03', Object.assign(new Error('Request timed out'), { code: 'runtime-request-timeout' }), 1_000)
  expect(takeReverseRuntimeFailure('endpoint-ref-03', undefined, 1_100)).toMatchObject({ timing: { phase: 'rpc', timedOutSide: 'runtime' } })
  rememberReverseRuntimeFailure('endpoint-ref-04', new Error('Synthetic handler failure'), 1_000)
  expect(takeReverseRuntimeFailure('endpoint-ref-04', undefined, 1_100)).toBeUndefined()
})
