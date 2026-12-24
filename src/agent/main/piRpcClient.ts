import { englishT } from '../../shared/i18n'
// =============================================================================
// PiRpcClient — drives a pi `--mode rpc` process over a Runtime's agent
// channel (local in-process or remote over the daemon). It speaks pi's stdio
// JSONL protocol — requests carry an id, `{type:"response",id,success,data|error}`
// frames are correlated responses, everything else is an event — but the
// transport is `runtime.agent` instead of a child process pi-coding-agent
// owns. This is a standalone reimplementation so the desktop app no longer
// imports (or bundles) pi: pi ships only as the on-demand tarball the runtime
// installs on the host.
// =============================================================================

import { randomBytes } from 'node:crypto'
import { CREDENTIAL_BROKER_VERSION, isCredentialBrokerRequest, type CredentialBrokerRequest } from '../../shared/credentialBroker'
import type { Runtime, StreamEndReason } from '../../main/runtime/types'
import type { CodingRpcState } from '../../shared/types'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { IdleAgentProcess } from './agentSleep'
import { AgentFailure } from '../../shared/agentErrorMessage'

export interface PiImageContent {
  type: 'image'
  data: string
  mimeType: string
}

/** Model fields Cate consumes; additional Pi/provider metadata crosses unchanged. */
export interface PiModel {
  id: string
  provider: string
  name?: string
  contextWindow?: number
  reasoning?: boolean
  [key: string]: unknown
}

interface PiResponse {
  type: 'response'
  id: string
  success: boolean
  data?: unknown
  error?: string
}

type PiEventListener = (event: unknown) => void

export interface PiRpcClientOptions {
  cwd: string
  workspaceId?: string
  env?: Record<string, string>
  provider?: string
  model?: string
  args?: string[]
}

let seq = 0

/** Random per process: two apps joined to one server app's back end (Always-On
 *  Server §7.2) give their agent processes ids apart, so neither takes the
 *  other's stream. */
const AGENT_ID_TOKEN = randomBytes(4).toString('hex')

export class PiRpcClient {
  private brokerToken = randomBytes(32).toString('hex')
  private aid: string
  private sleep?: IdleAgentProcess
  private savedState?: CodingRpcState
  private savedStats?: unknown
  private savedMessages?: unknown[]
  private authSnapshotStale = false
  private savedModels: PiModel[] = []
  private savedCommands: Awaited<ReturnType<PiRpcClient['getCommands']>> = []
  private savedForks: Array<{ entryId: string; text: string }> = []
  private launchArgs?: string[]
  private promptSnapshotSafe = true
  private resumeState?: CodingRpcState
  private autoRetry?: boolean
  private readonly pending = new Map<string, { resolve: (r: PiResponse) => void; reject: (e: Error) => void }>()
  private readonly listeners: PiEventListener[] = []
  private readonly exitListeners: Array<(code: number, stderr?: string, reason?: StreamEndReason) => void> = []
  private reqId = 0
  private started = false
  /** Set by stop()/dispose so an expected exit isn't reported as a crash. */
  private disposing = false
  private stderr = ''

  constructor(
    private readonly runtime: Runtime,
    private readonly options: PiRpcClientOptions,
    private readonly credentialBroker: (request: CredentialBrokerRequest) => Promise<unknown> = async request => (await import('./authManager')).authManager.broker(request),
  ) {
    this.aid = `pi-${AGENT_ID_TOKEN}-${++seq}-${runtime.id}`
  }

  async start(): Promise<void> {
    if (this.disposing) throw new AgentFailure('piStartupCancelled')
    if (this.started) throw new Error(englishT('agent:piRpc.alreadyStarted'))
    this.started = true
    const aid = this.aid
    const resume = this.resumeState
    if (!this.launchArgs) {
      this.launchArgs = [...(this.options.args ?? [])]
      const index = this.launchArgs.indexOf('--system-prompt')
      const prompt = this.launchArgs[index + 1]
      if (index >= 0 && prompt?.startsWith('/')) {
        try { this.launchArgs[index + 1] = await this.runtime.file.readFile(prompt) }
        catch { this.promptSnapshotSafe = false }
      }
    }
    const args = [...this.launchArgs]
    if (resume?.sessionFile) {
      for (let i = args.length - 1; i >= 0; i--) {
        if (args[i] === '--session') args.splice(i, 2)
        else if (args[i] === '--no-session') args.splice(i, 1)
      }
      args.push('--session', resume.sessionFile)
    }
    try {
      await this.runtime.agent.start(
        {
          id: aid,
          cwd: this.options.cwd,
          env: { ...this.options.env, [ENV_NAMES.AUTH_PARENT]: '', [ENV_NAMES.AUTH_PARENT_TOKEN]: '', [ENV_NAMES.AUTH_TOKEN]: this.brokerToken, [ENV_NAMES.AUTH_VERSION]: String(CREDENTIAL_BROKER_VERSION) },
          provider: resume?.model?.provider ?? this.options.provider,
          model: resume?.model?.id ?? this.options.model,
          args: args.length ? args : undefined,
        },
        (_id, line) => { if (this.aid === aid && this.started) this.handleLine(line) },
        (_id, code, stderr, reason) => {
          if (this.aid !== aid || (!this.started && this.savedState)) return
          if (stderr) this.stderr = stderr
          this.rejectAllPending(new AgentFailure('piExited', { code, ...(stderr ? { detail: stderr } : {}) }))
          this.started = false
          if (!this.disposing && !this.resumeState) {
            for (const l of this.exitListeners) { try { l(code, stderr, reason) } catch { /* noop */ } }
          }
        },
      )
    } catch (err) {
      this.started = false
      throw err
    }
    if (this.disposing) {
      // stop() may have run before the transport actually created its process.
      this.runtime.agent.stop(aid)
      this.started = false
      throw new AgentFailure('piStartupCancelled')
    }
    if (!this.started) throw new AgentFailure('piExitedDuringStartup')
  }

  isStarted(): boolean {
    return this.started
  }

  async stop(): Promise<void> {
    this.disposing = true
    this.sleep?.dispose()
    if (!this.started) return
    this.runtime.agent.stop(this.aid)
    this.rejectAllPending(new AgentFailure('piStopped'))
    this.started = false
  }

  isSleeping(): boolean { return !!this.sleep?.sleeping }
  refreshSleep(): void { this.sleep?.refresh() }

  configureSleep(options: { delayMs(): number; eligible(): boolean; checkpointEligible?(): Promise<boolean>; wakeFailed(error: unknown): void }): void {
    this.sleep?.dispose()
    this.sleep = new IdleAgentProcess({ ...options,
      eligible: () => !this.disposing && (this.started || this.isSleeping()) && options.eligible(),
      sleep: async stillIdle => {
        if (!this.started || this.pending.size || !this.promptSnapshotSafe || options.checkpointEligible && !await options.checkpointEligible()) return false
        const state = this.data<CodingRpcState>(await this.sendDirect({ type: 'get_state' }))
        if (!state.sessionFile || state.isStreaming || state.isCompacting || state.pendingMessageCount) return false
        const file = await this.runtime.file.stat(state.sessionFile)
        if (!file.isFile) return false
        const stats = this.data(await this.sendDirect({ type: 'get_session_stats' }))
        const messages = this.data<{ messages: unknown[] }>(await this.sendDirect({ type: 'get_messages' })).messages
        const commands = this.data<{ commands: Awaited<ReturnType<PiRpcClient['getCommands']>> }>(await this.sendDirect({ type: 'get_commands' })).commands
        const forks = this.data<{ messages: Array<{ entryId: string; text: string }> }>(await this.sendDirect({ type: 'get_fork_messages' })).messages
        const models = this.data<{ models: PiModel[] }>(await this.sendDirect({ type: 'get_available_models' })).models
        if (!stillIdle() || this.pending.size) return false
        this.savedModels = models ?? []
        this.savedCommands = commands ?? []; this.savedForks = forks ?? []
        this.savedState = state; this.savedStats = stats; this.savedMessages = messages
        this.started = false
        this.runtime.agent.stop(this.aid)
        return true
      },
      wake: async () => {
        this.aid = `pi-${++seq}-${this.runtime.id}`
        this.brokerToken = randomBytes(32).toString('hex')
        this.resumeState = this.savedState
        try {
          await this.start()
          const state = this.data<CodingRpcState>(await this.sendDirect({ type: 'get_state' }))
          if (state.sessionFile !== this.savedState?.sessionFile) throw new AgentFailure('piResumedDifferent')
          const saved = this.savedState!
          this.data(await this.sendDirect({ type: 'set_thinking_level', level: saved.thinkingLevel }))
          this.data(await this.sendDirect({ type: 'set_auto_compaction', enabled: saved.autoCompactionEnabled }))
          this.data(await this.sendDirect({ type: 'set_steering_mode', mode: saved.steeringMode }))
          this.data(await this.sendDirect({ type: 'set_follow_up_mode', mode: saved.followUpMode }))
          if (saved.sessionName) this.data(await this.sendDirect({ type: 'set_session_name', name: saved.sessionName }))
          if (this.autoRetry !== undefined) this.data(await this.sendDirect({ type: 'set_auto_retry', enabled: this.autoRetry }))
          if (this.disposing) throw new AgentFailure('piStartupCancelled')
        } catch (error) {
          this.started = false
          this.runtime.agent.stop(this.aid)
          throw error
        } finally { this.resumeState = undefined }
      },
    })
    this.sleep.refresh()
  }

  onEvent(listener: PiEventListener): () => void {
    this.listeners.push(listener)
    return () => {
      const i = this.listeners.indexOf(listener)
      if (i !== -1) this.listeners.splice(i, 1)
    }
  }

  /** Notified when pi exits UNEXPECTEDLY (not via stop()), with its exit code and
   *  recent stderr — so the agent layer can show the user why the agent died.
   *  `reason` is 'connectionClosed' when a remote server's connection closed. */
  onExit(listener: (code: number, stderr?: string, reason?: StreamEndReason) => void): () => void {
    this.exitListeners.push(listener)
    return () => {
      const i = this.exitListeners.indexOf(listener)
      if (i !== -1) this.exitListeners.splice(i, 1)
    }
  }

  getStderr(): string {
    return this.stderr
  }

  /** Reject every in-flight request (session disposed / pi exited). */
  rejectAllPending(reason: string | Error = 'pi session disposed'): void {
    const err = typeof reason === 'string' ? new Error(reason) : reason
    for (const { reject } of this.pending.values()) {
      try { reject(err) } catch { /* noop */ }
    }
    this.pending.clear()
  }

  /** Write a raw object to pi's stdin (extension UI sub-protocol). */
  writeRaw(obj: unknown): void {
    this.runtime.agent.writeLine(this.aid, JSON.stringify(obj), this.options.workspaceId)
  }

  // ---- Command methods (1:1 with pi's RpcClient) --------------------------

  async prompt(message: string, images?: PiImageContent[]): Promise<void> {
    const response = await this.send({ type: 'prompt', message, images })
    // The renderer can send before its running-state event arrives. Pi rejects
    // this particular prompt without consuming it, so deliver it as steering.
    if (!response.success && response.error === "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.") {
      this.data<void>(await this.send({ type: 'prompt', message, images, streamingBehavior: 'steer' }))
      return
    }
    this.data<void>(response)
  }
  async steer(message: string, images?: PiImageContent[]): Promise<void> {
    this.data<void>(await this.send({ type: 'steer', message, images }))
  }
  async followUp(message: string, images?: PiImageContent[]): Promise<void> {
    this.data<void>(await this.send({ type: 'follow_up', message, images }))
  }
  async abort(): Promise<void> {
    this.data<void>(await this.send({ type: 'abort' }, { timeoutMs: null }))
  }

  async clearQueue(): Promise<{ steering: string[]; followUp: string[] }> {
    return this.data(await this.send({ type: 'clear_queue' }))
  }
  async getAvailableThinkingLevels(): Promise<string[]> {
    return this.data<{ levels: string[] }>(await this.send({ type: 'get_available_thinking_levels' })).levels
  }

  async newSession(parentSession?: string): Promise<{ cancelled: boolean }> {
    return this.data(await this.send({ type: 'new_session', parentSession }))
  }
  async getState(): Promise<unknown> {
    if (this.isSleeping() && this.savedState) return this.savedState
    return this.data(await this.send({ type: 'get_state' }))
  }
  async setModel(provider: string, modelId: string): Promise<{ provider: string; id: string }> {
    return this.data(await this.send({ type: 'set_model', provider, modelId }))
  }
  async setThinkingLevel(level: string): Promise<void> { await this.send({ type: 'set_thinking_level', level }) }
  async setSteeringMode(mode: 'all' | 'one-at-a-time'): Promise<void> { await this.send({ type: 'set_steering_mode', mode }) }
  async setFollowUpMode(mode: 'all' | 'one-at-a-time'): Promise<void> { await this.send({ type: 'set_follow_up_mode', mode }) }
  async compact(customInstructions?: string): Promise<unknown> { return this.data(await this.send({ type: 'compact', customInstructions })) }
  async setAutoCompaction(enabled: boolean): Promise<void> { await this.send({ type: 'set_auto_compaction', enabled }) }
  async setAutoRetry(enabled: boolean): Promise<void> { this.data(await this.send({ type: 'set_auto_retry', enabled })); this.autoRetry = enabled }
  async abortRetry(): Promise<void> { await this.send({ type: 'abort_retry' }) }
  async bash(command: string): Promise<unknown> { return this.data(await this.send({ type: 'bash', command })) }
  async abortBash(): Promise<void> { await this.send({ type: 'abort_bash' }) }
  async getSessionStats(): Promise<unknown> {
    if (this.isSleeping()) return this.savedStats
    return this.data(await this.send({ type: 'get_session_stats' }))
  }
  async exportHtml(outputPath?: string): Promise<{ path: string }> { return this.data(await this.send({ type: 'export_html', outputPath })) }
  async switchSession(sessionPath: string): Promise<{ cancelled: boolean }> { return this.data(await this.send({ type: 'switch_session', sessionPath })) }
  async fork(entryId: string): Promise<{ text: string; cancelled: boolean }> { return this.data(await this.send({ type: 'fork', entryId })) }
  async clone(): Promise<{ cancelled: boolean }> { return this.data(await this.send({ type: 'clone' })) }
  async getForkMessages(passive = false): Promise<Array<{ entryId: string; text: string }>> {
    if (passive && this.isSleeping()) return this.savedForks
    return this.data<{ messages: Array<{ entryId: string; text: string }> }>(await this.send({ type: 'get_fork_messages' })).messages
  }
  async setSessionName(name: string): Promise<void> { await this.send({ type: 'set_session_name', name }) }
  async getMessages(): Promise<unknown[]> {
    if (this.isSleeping()) return this.savedMessages ?? []
    return this.data<{ messages: unknown[] }>(await this.send({ type: 'get_messages' })).messages
  }
  /** Refresh Pi's auth/model snapshot without waking a sleeping session. */
  async refreshCredentials(): Promise<void> {
    this.authSnapshotStale = true
    if (!this.started) return
    this.data(await this.sendDirect({ type: 'cate_credentials_changed' }))
    this.authSnapshotStale = false
  }

  async getAvailableModels(): Promise<PiModel[]> {
    if (this.isSleeping() && !this.authSnapshotStale) return this.savedModels
    return this.data<{ models: PiModel[] }>(await this.send({ type: 'get_available_models' })).models
  }
  async getCommands(passive = false): Promise<Array<{ name: string; description: string; source: 'extension' | 'prompt' | 'skill'; sourceInfo?: { path?: string; scope?: 'user' | 'project' | 'temporary' } }>> {
    if (passive && this.isSleeping()) return this.savedCommands
    return this.data<{ commands: Array<{ name: string; description: string; source: 'extension' | 'prompt' | 'skill'; sourceInfo?: { path?: string; scope?: 'user' | 'project' | 'temporary' } }> }>(
      await this.send({ type: 'get_commands' }),
    ).commands
  }

  // ---- Internal -----------------------------------------------------------

  private handleLine(line: string): void {
    let data: unknown
    try { data = JSON.parse(line) } catch { return }
    if (data && typeof data === 'object' && (data as { type?: string }).type === 'cate_credentials') {
      void this.handleCredentialRequest(data as Record<string, unknown>)
      return
    }
    const frame = data as PiResponse
    if (frame && frame.type === 'response' && frame.id && this.pending.has(frame.id)) {
      const p = this.pending.get(frame.id)!
      this.pending.delete(frame.id)
      p.resolve(frame)
      return
    }
    for (const listener of this.listeners) {
      try { listener(data) } catch { /* a bad listener must not break the pipe */ }
    }
  }

  private async handleCredentialRequest(frame: Record<string, unknown>): Promise<void> {
    const aid = this.aid
    if (frame.token !== this.brokerToken || frame.version !== CREDENTIAL_BROKER_VERSION || typeof frame.id !== 'string' || frame.id.length > 100 || !isCredentialBrokerRequest(frame.request)) return
    let response: Record<string, unknown>
    try {
      const data = await this.credentialBroker(frame.request)
      response = { success: true, data }
    } catch (error) {
      // Never forward provider response bodies (which can contain credentials).
      const rejected = /invalid_grant/i.test(error instanceof Error ? error.message : '')
      response = { success: false, error: rejected ? englishT('agent:piRpc.signInRejected') : englishT('agent:piRpc.providerUnavailable') }
    }
    if (!this.started || this.disposing || this.aid !== aid) return
    this.runtime.agent.writeLine(aid, JSON.stringify({ type: 'cate_credentials_response', id: frame.id, ...response }), this.options.workspaceId)
  }

  private send(command: Record<string, unknown>, options?: { timeoutMs?: number | null }): Promise<PiResponse> {
    return this.sleep ? this.sleep.run(() => this.sendDirect(command, options)) : this.sendDirect(command, options)
  }

  private sendDirect(command: Record<string, unknown>, options?: { timeoutMs?: number | null }): Promise<PiResponse> {
    if (!this.started) return Promise.reject(new Error(englishT('agent:piRpc.notStarted')))
    const id = `req_${++this.reqId}`
    return new Promise<PiResponse>((resolve, reject) => {
      const timeoutMs = options?.timeoutMs === undefined ? 30000 : options.timeoutMs
      const timer = timeoutMs === null ? undefined : setTimeout(() => {
        this.pending.delete(id)
        reject(new AgentFailure('piTimeout', { command: String(command.type) }))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      this.runtime.agent.writeLine(this.aid, JSON.stringify({ ...command, id }), this.options.workspaceId)
    })
  }

  private data<T = unknown>(response: PiResponse): T {
    if (!response.success) throw response.error ? new Error(response.error) : new AgentFailure('piRpcError')
    return response.data as T
  }
}
