import { access, copyFile, mkdir, readFile, rm, stat, writeFile, readdir, symlink } from 'node:fs/promises'
import path from 'node:path'
import type { CredentialBrokerRequest } from '../../shared/credentialBroker'
import type { AgentStartOptions, Runtime } from '../../main/runtime/types'
import { createAgentCapability } from '../../runtime/capabilities/agent'
import { RpcServer } from '../../runtime/rpcServer'
import { RuntimeRpcClient } from '../../main/runtime/rpcClient'
import { RemoteRuntime } from '../../main/runtime/RemoteRuntime'
import { PiRpcClient } from '../../agent/main/piRpcClient'
import { writeFauxExtension, type FauxStep } from './fauxExtension'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'
import { applyBrandTokens } from '../../shared/brand'
import { makeTestTemp } from '../testTempFolder'

const REQUIRED_NODE = '22.19.0'
const activePids = new Set<number>()

export function requireHarnessNode(version = process.versions.node, ci = Boolean(process.env.CI)): string | undefined {
  const parts = version.split('.').map(Number)
  const supported = parts[0] > 22 || (parts[0] === 22 && (parts[1] > 19 || (parts[1] === 19 && parts[2] >= 0)))
  if (supported) return undefined
  const reason = `Pi RPC harness requires Node >= ${REQUIRED_NODE} (running ${version})`
  if (ci) throw new Error(reason)
  return reason
}

export function getActivePiPids(): number[] {
  return [...activePids]
}

export interface PiHarness {
  client: PiRpcClient
  events: Array<Record<string, unknown>>
  dir: string
  agentDir: string
  spawnOptions: AgentStartOptions
  wire: Array<Record<string, unknown>>
  consumerErrors: unknown[]
  consume(consumer: (event: Record<string, unknown>) => void): void
  waitFor(type: string, predicate?: (event: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>
  stop(): Promise<void>
}

function installedPiCli(): string {
  return path.resolve('node_modules/@earendil-works/pi-coding-agent/dist/cli.js')
}

/** Lay out Pi the way a host has it: Pi's own dist/ with CoOperate's launcher
 *  beside it as cooperate-launcher.mjs. Returns the launcher path, the entry the app runs. */
export async function stageLauncher(dir: string): Promise<string> {
  const sdkDir = path.dirname(installedPiCli())
  await access(sdkDir)
  const launchDir = path.join(dir, 'launcher')
  await mkdir(launchDir, { recursive: true })
  for (const name of await readdir(sdkDir)) {
    try { await symlink(path.join(sdkDir, name), path.join(launchDir, name)) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
  const cli = path.join(launchDir, 'cooperate-launcher.mjs')
  await writeFile(cli, applyBrandTokens(await readFile(path.resolve('src/runtime/piLauncher.mjs'), 'utf8')))
  await copyFile(path.resolve('src/runtime/piCredentialBridge.mjs'), path.join(launchDir, 'cooperate-credentials.mjs'))
  return cli
}

export async function startPi(steps: FauxStep[], options: { noContextFiles?: boolean; tokensPerSecond?: number; tokenSize?: number; args?: string[]; rootDir?: string; keepDir?: boolean; configFiles?: Record<string, string>; sessionFixture?: string; env?: Record<string, string>; remoteTransport?: boolean; broker?: (request: CredentialBrokerRequest) => Promise<unknown> } = {}): Promise<PiHarness> {
  const unsupported = requireHarnessNode()
  if (unsupported) throw new Error(unsupported)
  const dir = options.rootDir ?? makeTestTemp('pi-harness-')
  try {
  const agentDir = path.join(dir, PROJECT_DIR, AGENT_DIR)
  await mkdir(agentDir, { recursive: true })
  for (const [name, source] of Object.entries(options.configFiles ?? {})) {
    await copyFile(source, path.join(agentDir, name))
  }
  let sessionArgs: string[] = []
  if (options.sessionFixture) {
    const lines = (await readFile(options.sessionFixture, 'utf8')).trimEnd().split('\n')
    const header = JSON.parse(lines[0]) as Record<string, unknown>
    lines[0] = JSON.stringify({ ...header, cwd: dir })
    const adapted = path.join(dir, path.basename(options.sessionFixture))
    await writeFile(adapted, `${lines.join('\n')}\n`)
    sessionArgs = ['--session', adapted]
  }
  const extension = await writeFauxExtension(dir, steps, options.tokensPerSecond, options.tokenSize)
  const cli = await stageLauncher(dir)
  const nodeBin = process.execPath
  const isolatedEnv = {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    PI_CODING_AGENT_DIR: agentDir,
    ...options.env,
  } as Record<string, string>
  const agent = createAgentCapability({
    ensurePi: async () => {},
    piCliPath: () => cli,
    nodeBin: () => nodeBin,
    baseEnv: () => isolatedEnv,
  })
  const wire: Array<Record<string, unknown>> = []
  let pid = -1
  let exited = Promise.resolve()
  const trackedAgent = {
    ...agent,
    start: async (opts: Parameters<typeof agent.start>[0], onLine: Parameters<typeof agent.start>[1], onExit: Parameters<typeof agent.start>[2]) => {
      let processPid = -1
      let resolveExit!: () => void
      exited = new Promise<void>(resolve => { resolveExit = resolve })
      const handle = await agent.start(opts, (id, line) => {
        try { wire.push(JSON.parse(line) as Record<string, unknown>) } catch { /* stderr/non-JSON is handled by the client */ }
        onLine(id, line)
      }, (...exitArgs) => {
        activePids.delete(processPid)
        resolveExit()
        onExit(...exitArgs)
      })
      pid = handle.pid
      processPid = handle.pid
      activePids.add(pid)
      return handle
    },
    stop: (id: string) => {
      agent.stop(id)
    },
  }
  let spawnOptions: AgentStartOptions | undefined
  const originalStart = trackedAgent.start
  trackedAgent.start = async (opts, onLine, onExit) => {
    spawnOptions = opts
    return originalStart(opts, onLine, onExit)
  }
  const direct = { id: 'pi-harness', agent: trackedAgent, file: { stat: async (file: string) => {
    const entry = await stat(file); return { isFile: entry.isFile(), isDirectory: entry.isDirectory() }
  } } } as unknown as Runtime
  let runtime = direct
  if (options.remoteTransport) {
    // The server callback runs only after the client is constructed.
    const server = new RpcServer(direct, line => rpc.handleChunk(line))
    const rpc = new RuntimeRpcClient(line => server.handleChunk(line))
    server.start()
    runtime = new RemoteRuntime('srv_broker_test', rpc)
  }
  const client = new PiRpcClient(runtime, {
    cwd: dir,
    env: isolatedEnv,
    provider: 'faux',
    model: 'faux-1',
    args: ['-e', extension, ...(options.noContextFiles === false ? [] : ['--no-context-files']), ...sessionArgs, ...(options.args ?? [])],
  }, options.broker ?? (async request => {
    let data: Record<string, { type: string }> = {}
    try { data = JSON.parse(await readFile(path.join(agentDir, 'auth.json'), 'utf8')) } catch { /* isolated test credentials */ }
    if (request.operation === 'list') return Object.entries(data).map(([providerId, credential]) => ({ providerId, type: credential.type }))
    return data[request.providerId]
  }))
  const events: Array<Record<string, unknown>> = []
  const consumers = new Set<(event: Record<string, unknown>) => void>()
  const consumerErrors: unknown[] = []
  const waiters = new Set<{ type: string; predicate?: (event: Record<string, unknown>) => boolean; resolve: (event: Record<string, unknown>) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  client.onEvent((value) => {
    const event = value as Record<string, unknown>
    events.push(event)
    for (const consumer of consumers) {
      try { consumer(event) } catch (error) { consumerErrors.push(error) }
    }
    for (const waiter of waiters) {
      if (event.type === waiter.type && (!waiter.predicate || waiter.predicate(event))) {
        waiters.delete(waiter)
        clearTimeout(waiter.timer)
        waiter.resolve(event)
      }
    }
  })
  try {
    await client.start()
  } catch (error) {
    activePids.delete(pid)
    if (!options.rootDir) await rm(dir, { recursive: true, force: true })
    throw error
  }
  return {
    client,
    events,
    dir,
    agentDir,
    spawnOptions: spawnOptions!,
    consumerErrors,
    wire,
    consume(consumer) { consumers.add(consumer) },
    waitFor(type, predicate) {
      const existing = events.find((event) => event.type === type && (!predicate || predicate(event)))
      if (existing) return Promise.resolve(existing)
      return new Promise((resolve, reject) => {
        const waiter = { type, predicate, resolve, reject, timer: undefined as unknown as ReturnType<typeof setTimeout> }
        waiters.add(waiter)
        waiter.timer = setTimeout(() => {
          if (waiters.delete(waiter)) reject(new Error(`Timed out waiting for Pi event ${type}; received: ${events.map((event) => event.type).join(', ')}`))
        }, 15_000)
      })
    },
    async stop() {
      try {
        await client.stop()
        let exitTimer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([exited, new Promise((_resolve, reject) => { exitTimer = setTimeout(() => reject(new Error(`Pi child ${pid} did not exit`)), 3000) })])
        } finally {
          if (exitTimer) clearTimeout(exitTimer)
        }
        try {
          process.kill(pid, 0)
          throw new Error(`Pi child ${pid} is still alive after stop`)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      } finally {
        for (const waiter of waiters) {
          clearTimeout(waiter.timer)
          waiter.reject(new Error('Pi harness stopped'))
        }
        waiters.clear()
        if (!options.keepDir) {
          await rm(dir, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 5 : 0, retryDelay: 100 })
        }
      }
    },
  }
  } catch (error) {
    if (!options.rootDir) {
      await rm(dir, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 5 : 0, retryDelay: 100 })
    }
    throw error
  }
}
