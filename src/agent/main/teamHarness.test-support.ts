import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { ActorStore } from '../../main/actorStore'
import type { AgentStartOptions, Runtime } from '../../main/runtime/types'
import { createWorkspaceBoardStore } from '../../main/boards/boardRegistry'
import { connectBoardInterrupts, inferSourceCard } from '../../main/boards/boardInterrupts'
import { createInterruptStore, type InterruptStore } from '../../main/interrupts/interruptStore'
import { getWorkspaceLockStore } from '../../main/locks/lockStore'
import { createAgentCapability } from '../../runtime/capabilities/agent'
import { requireHarnessNode } from '../../test/piHarness/harness'
import { writeFauxExtension, type FauxStep } from '../../test/piHarness/fauxExtension'
import type { CodingManager } from './codingManager'
import type { BoardCaller } from '../../shared/boards'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { makeTestTemp } from '../../test/testTempFolder'

export interface TeamHarnessOptions {
  closeBoards?(): Promise<void>
  settingsByPanel?: Record<string, unknown>
  preserveFauxModel?: boolean
  scripts: Record<string, FauxStep[]>
  /** A panel-specific script wins over its role's script. */
  roles?: Record<string, string>
  extensions?: string[]
  createActors(userData: string): ActorStore
  createManager(interrupts: InterruptStore): CodingManager
  human(actors: ActorStore): BoardCaller
  /** Supply the production Cate dispatcher with this authenticated panel scope. */
  dispatch(panelId: string, method: string, args: unknown): Promise<unknown>
}

/**
 * Test-file vi.mock factories must remain in the consuming test: hoisting a
 * CodingManager mock graph into this helper makes its import order significant.
 * Point runtimes.resolve at `runtime`, workspaceCateApi.ensureCateAgentEndpoint
 * at `endpoint`, and the actor singleton at `actors`. Use the actual PiRpcClient;
 * this fixture decorates the transport, so CodingManager really starts each Pi.
 */
export async function createTeamHarness(options: TeamHarnessOptions) {
  const unsupported = requireHarnessNode()
  if (unsupported) throw new Error(unsupported)
  const cli = path.resolve('node_modules/@earendil-works/pi-coding-agent/dist/cli.js')
  await fs.access(cli)
  const root = makeTestTemp('team-')
  const userData = path.join(root, 'user-data')
  const workspacePath = path.join(root, 'workspace')
  await fs.mkdir(userData)
  await fs.mkdir(workspacePath)
  const workspaceId = `team-${randomUUID()}`
  const actors = options.createActors(userData)
  const human = options.human(actors)
  const locks = getWorkspaceLockStore(workspaceId)
  const boards = createWorkspaceBoardStore({ workspaceId, workspacePath, locks, resolveActor: id => actors.getActor(id) })
  await boards.load()
  const interrupts = createInterruptStore({ userData, resolveSourceCard: input => inferSourceCard(input, boards) })
  const links = connectBoardInterrupts(interrupts, { workspace: async () => boards, human: () => human, logger: console })
  const manager = options.createManager(interrupts)
  const credentials = new Map<string, string>()
  const startup = new Map<string, { requested: AgentStartOptions; effective: AgentStartOptions; scriptDir: string }>()
  const wire = new Map<string, Record<string, unknown>[]>()
  const live = new Map<string, { pid: number; exited: Promise<void> }>()
  const panels = new Set<string>()
  const agent = createAgentCapability({
    ensurePi: async () => {}, piCliPath: () => cli, nodeBin: () => process.execPath,
    baseEnv: () => ({ ...process.env, HOME: root, USERPROFILE: root }) as Record<string, string>,
  })
  const runtime = {
    id: 'local',
    validatePathStrict: async (file: string) => fs.realpath(file),
    agent: {
      ...agent,
      async start(requested, onLine, onExit) {
        const panelId = credentials.get(requested.env?.[ENV_NAMES.TOKEN] ?? '') ?? requested.env?.[ENV_NAMES.PANEL_ID]
        if (!panelId) throw new Error(`Team fixture requires ${ENV_NAMES.PANEL_ID} from CodingManager`)
        const script = options.scripts[panelId] ?? options.scripts[options.roles?.[panelId] ?? '']
        if (!script) throw new Error(`No faux script for panel ${panelId}`)
        panels.add(panelId)
        const scriptDir = await fs.mkdtemp(path.join(root, 'worker-'))
        const agentDir = path.join(scriptDir, PROJECT_DIR, AGENT_DIR)
        await fs.mkdir(agentDir, { recursive: true })
        if (options.settingsByPanel?.[panelId]) await fs.writeFile(path.join(agentDir, 'settings.json'), JSON.stringify(options.settingsByPanel[panelId]))
        const extension = await writeFauxExtension(scriptDir, script)
        const effective = { ...requested, provider: 'faux', model: options.preserveFauxModel ? requested.model ?? 'faux-1' : 'faux-1',
          env: { ...requested.env, PI_CODING_AGENT_DIR: agentDir },
          args: [...(requested.args ?? []), '--no-context-files', '-e', extension,
            ...(options.extensions ?? []).flatMap(file => ['-e', path.resolve(file)])] }
        startup.set(panelId, { requested: structuredClone(requested), effective, scriptDir })
        const events: Record<string, unknown>[] = []
        wire.set(panelId, events)
        let resolveExit!: () => void
        const exited = new Promise<void>(resolve => { resolveExit = resolve })
        const handle = await agent.start(effective, (id, line) => {
          try { events.push(JSON.parse(line)) } catch { /* PiRpcClient handles non-JSON lines. */ }
          onLine(id, line)
        }, (...args) => {
          live.delete(requested.id)
          resolveExit()
          onExit(...args)
        })
        live.set(handle.id, { pid: handle.pid, exited })
        return handle
      },
    },
  } satisfies Pick<Runtime, 'id' | 'agent' | 'validatePathStrict'>
  const server = http.createServer(async (req, res) => {
    const token = req.headers.authorization?.replace(/^Bearer /, '')
    const panelId = token && credentials.get(token)
    if (!panelId) { res.writeHead(401); res.end(); return }
    try {
      let body = ''
      for await (const chunk of req) body += chunk
      const { method, args } = JSON.parse(body)
      const result = await options.dispatch(panelId, method, args)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ result }))
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
    }
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  let closed = false
  return {
    root, userData, workspacePath, workspaceId, actors, human, boards, locks, interrupts, links, manager,
    runtime: runtime as Runtime, startup, wire,
    endpoint(_workspaceId: string, panelId: string) {
      const token = randomUUID()
      credentials.set(token, panelId)
      return { port: (server.address() as AddressInfo).port, token }
    },
    async systemPrompt(panelId: string) {
      const record = startup.get(panelId)
      if (!record) throw new Error(`Panel ${panelId} has not started`)
      return fs.readFile(path.join(record.scriptDir, 'faux-system-prompt.txt'), 'utf8')
    },
    async cleanup() {
      if (closed) return
      closed = true
      const errors: unknown[] = []
      for (const panelId of panels) try { await manager.dispose(panelId) } catch (error) { errors.push(error) }
      for (const [id, child] of [...live]) {
        agent.stop(id)
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([child.exited, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Pi child ${child.pid} did not exit`)), 5000)
          })])
        } catch (error) { errors.push(error) } finally { if (timer) clearTimeout(timer) }
      }
      locks.releaseWhere(() => true)
      try { await links.flush() } catch (error) { errors.push(error) }
      links.dispose()
      interrupts.dispose()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      if (options.closeBoards) await options.closeBoards()
      else await boards.close()
      actors.flushSync()
      // An actor-state rename already in flight can land during recursive removal.
      await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
      if (errors.length) throw new AggregateError(errors, 'Team fixture cleanup failed')
    },
  }
}
