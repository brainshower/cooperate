import { journalBrowserHost } from '../../main/journal/browserHost'
import { createHash, randomUUID } from 'node:crypto'
import { skillFrontmatterName } from '../../main/agents/agentSkillRecording'
import { skillPath } from '../../shared/skillsResolve'
import { journalErrorCode } from '../../main/journal/errorRecord'
import { mcpErrorRecord, parseMcpDiagnostic, takeMcpCallFailure } from '../../main/journal/mcpJournal'
import { badArgsRecord, validationOf } from '../../main/journal/badArgsRefusal'
import { takeReverseRuntimeFailure } from '../../main/journal/runtimeEvents'
import type { ChatEvent } from '../../shared/chatEvents'
import type { JournalInput } from '../../main/journal/envelope'

export const SHELL_CAPTURE_STATUS_KEY = 'journal:shell-capture:v1'
export const GUIDANCE_STATUS_KEY = 'journal:guidance:v1'
const MAX_OPEN_CALLS = 256
const CODE = /^[a-z0-9][a-z0-9-]*$/
// REQ-011 AC3: `retried` is the same call within 30 s after it failed; `repeated-call` the
// same tool and arguments for the third time in one turn.
const RETRY_WINDOW_MS = 30_000
const REPEATED_CALLS = 3
// REQ-067: driving a terminal is type, Enter, read, over and over. Typing starts the count of
// these two again, so only the same read or Enter with nothing typed in between repeats.
const TERMINAL_LOOP_TOOLS = new Set(['terminal_read', 'terminal_press'])
// REQ-055 AC4, AC5: the layer each argument or policy refusal belongs to. Only refusals whose
// layer is certain are listed; anything else leaves the layer out (REQ-052 AC3).
const REFUSAL_LAYERS: Record<string, { layer: 'model-args' | 'policy' | 'host'; rule?: string }> = {
  INVALID_ARGS: { layer: 'model-args' },
  CREDENTIAL_IN_ARGS: { layer: 'policy', rule: 'no credentials in tool arguments' },
  SCHEMA_CHANGED: { layer: 'policy', rule: 'tool schema unchanged while approval was pending' },
  SCHEMA_INVALID: { layer: 'host' },
}

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {}
const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined
const span = () => 'spn_' + randomUUID()
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]))
  }
  return value
}

/** One key per tool and argument set, whatever the order of the arguments' keys. */
function callKey(tool: string, args: Record<string, unknown>): string {
  return createHash('sha256').update(tool + '\0' + JSON.stringify(canonical(args))).digest('hex')
}

type PiEvent = { type: string; [key: string]: unknown }

export interface JournalSkillRoots {
  cwd: string
  home: string
  builtIn: readonly string[]
  extension: readonly string[]
  user: readonly string[]
}

interface JournalAgentContext {
  ws: string
  actor: string
  panel: () => string | undefined
  runtime?: string
  write: (input: JournalInput, details?: unknown) => boolean
  recording: () => boolean
  now?: () => number
  skills?: JournalSkillRoots & { read: (file: string) => Promise<Buffer> }
}

interface AgentStart {
  sessionId: string
  transcript: string
  model: string
  role: 'main' | 'worker' | 'attached' | 'composer'
  name?: string
  title: string
  goal: string
  guidanceHash: string
  parentSpan?: string
}

interface ActiveCall {
  tool: string
  args: Record<string, unknown>
  started: number
  span: string
  key: string
}

function shellResult(tool: string, value: unknown) {
  const { exitCode, outcome, ms } = fields(value)
  if (tool !== 'bash' || !(exitCode === null || Number.isInteger(exitCode)) ||
      typeof ms !== 'number' || !Number.isFinite(ms) ||
      !['success', 'failure', 'timeout', 'aborted', 'execution-error'].includes(String(outcome))) return undefined
  return { exitCode, outcome, ms }
}

function toolText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(item => fields(item)).filter(item => item.type === 'text')
    .map(item => text(item.text) ?? '').join('\n')
}

function sessionMetrics() {
  return { started: 0, toolCalls: 0, errors: { tool_error: 0, process_exit: 0, model_error: 0, run_error: 0 },
    tokens: { in: 0, out: 0 }, cost: 0, workers: 0, outcome: 'incomplete' }
}

function sourceTime(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? undefined : date.toISOString()
}

const ANSWER_CODE = /^[a-z0-9][a-z0-9-]{0,39}$/

/** The reason one of CoOperate's own tools gave for a failed call, from its JSON reply:
 *  `{"code":"no-claim",…}`, or `{"error":"page-loading: …"}` / `{"error":"timeout"}`. Only a
 *  short lower-case token counts as a code; prose, arrays and broken JSON give none. */
type ToolAnswer = { code: string; message: string; request?: { action?: string; method?: string; host?: string; panelId?: string }; waitedMs?: number }

/** What a failure reply says about where it happened (24c REQ-071 AC6): names, a host and a time,
 *  never its cause or the panels it lists. */
function answerContext(answer: Record<string, unknown>): Pick<ToolAnswer, 'request' | 'waitedMs'> {
  const host = text(answer.host)
  const request = {
    ...(text(answer.action) ? { action: text(answer.action) } : {}),
    ...(text(answer.method) ? { method: text(answer.method) } : {}),
    ...(host && /^[^/?#\s]+$/.test(host) ? { host } : {}),
    ...(text(answer.panelId) ? { panelId: text(answer.panelId) } : {}),
  }
  const waited = answer.waitedMs
  return {
    ...(Object.keys(request).length ? { request } : {}),
    ...(typeof waited === 'number' && Number.isFinite(waited) && waited >= 0 ? { waitedMs: waited } : {}),
  }
}

function toolAnswer(reply: string): ToolAnswer | undefined {
  if (!reply.startsWith('{')) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(reply) } catch { return undefined }
  const answer = fields(parsed)
  const error = text(answer.error)
  const code = [text(answer.code), error?.includes(':') ? error.slice(0, error.indexOf(':')) : error]
    .find((value): value is string => !!value && ANSWER_CODE.test(value))
  // `internal` is the reverse endpoint's own failure, recorded as `app.internal` (or the
  // runtime's record) with its reference (REQ-053 AC7): not a tool's answer.
  if (!code || code === 'internal') return undefined
  return { code, message: (text(answer.message) ?? error ?? code).slice(0, 400), ...answerContext(answer) }
}

/** A tool's own answer is the `tool-answer` layer, its message the evidence; a `bad-args`
 *  answer is the caller's argument check, as when the tool states it outside JSON. */
function answerRecord(answer: ToolAnswer) {
  const where = { ...(answer.request && { request: answer.request }), ...(answer.waitedMs !== undefined && { timing: { elapsedMs: answer.waitedMs } }) }
  return answer.code === 'bad-args' ? { ...badArgsRecord(answer.message), ...where } : { layer: 'tool-answer' as const, upstream: { message: answer.message }, ...where }
}

/** The layer and validation of a refused call (REQ-055 AC4, AC5): an argument check is the
 *  model's (`model-args`), a credential or a schema changed under approval is policy, a schema
 *  that won't compile is CoOperate's own (`host`). A refusal not listed keeps no layer, and a
 *  coded `bad-args` that is not an argument check gets its own layer or none (`badArgsRecord`). */
function refusalRecord(serverCode: string | undefined, code: string | undefined, validation: unknown, message: string) {
  const refusal = serverCode ? REFUSAL_LAYERS[serverCode] : undefined
  if (refusal?.layer === 'host') return { layer: refusal.layer }
  if (refusal) {
    const kept = refusal.rule ? { rule: refusal.rule } : validationOf(validation)
    return kept ? { layer: refusal.layer, validation: kept } : {}
  }
  if (code === 'bad-args') return badArgsRecord(message, validation)
  return {}
}

export class AgentJournal {
  private sessionSpan = span()
  private readonly calls = new Map<string, ActiveCall>()
  private readonly startedAt: () => number
  private session?: AgentStart
  private started = false
  private model = ''
  private personStoppedTurn?: string
  private turn?: string
  private numTurns = 0
  private callCount = 0
  private lastToolCall?: string
  private pi = 'unknown'
  private shellCapture: 'available' | 'unavailable' = 'unavailable'
  private afterCompaction = false
  private thinking?: string
  private metrics = sessionMetrics()
  private reportedGuidance?: string
  private guidance?: string
  private workerSpans = new Map<string, string>()
  private loadedSkills = new Set<string>()
  private skillReads = Promise.resolve()
  private turnCalls = new Map<string, number>()
  private terminalLoopKeys = new Set<string>()
  private failedCalls = new Map<string, number>()

  constructor(private readonly ctx: JournalAgentContext) {
    this.startedAt = ctx.now ?? (() => performance.now())
  }

  start(session: AgentStart) {
    if (this.session?.sessionId !== session.sessionId) {
      this.loadedSkills = new Set()
      this.sessionSpan = span()
      this.metrics = { ...sessionMetrics(), started: this.startedAt() }
      this.numTurns = 0
      this.lastToolCall = undefined
      this.turn = undefined
      this.calls.clear()
      this.workerSpans.clear()
      this.turnCalls.clear()
      this.terminalLoopKeys.clear()
      this.failedCalls.clear()
    }
    this.session = { ...session, guidanceHash: this.guidance ?? session.guidanceHash }
    this.model = session.model
    this.started = false
    this.ensureStarted()
  }

  private context(): Pick<JournalInput, 'ws' | 'actor' | 'panel' | 'model' | 'runtime' | 'ref'> {
    const { ws, actor, panel, runtime } = this.ctx
    return { ws, actor, panel: panel(), model: this.model, runtime, ref: { session: 'ses_' + this.session!.sessionId } }
  }

  private ensureStarted(): boolean {
    if (!this.session || !this.ctx.recording()) { this.started = false; return false }
    if (this.started) return true
    const { transcript, title, goal, role, name, guidanceHash, parentSpan } = this.session
    this.reportedGuidance = guidanceHash
    const context = this.context()
    this.started = this.ctx.write({
      ...context, kind: 'agent.session.start', span: this.sessionSpan, parent: parentSpan,
      data: { session: context.ref!.session, transcript, title, goal, role, ...(role === 'worker' && name && { name }), guidanceHash, remote: !!this.ctx.runtime, shellCapture: this.shellCapture, pi: this.pi }
    })
    return this.started
  }

  sessionReference(): string | undefined {
    return this.session && 'ses_' + this.session.sessionId
  }

  toolSpan(id: string | undefined, tool?: string): string | undefined {
    const call = id ? this.calls.get(id) : undefined
    if (call && (!tool || call.tool === tool)) return call.span
  }

  guidanceChanged(hash: string): void {
    if (!/^[a-f0-9]{64}$/.test(hash)) return
    this.guidance = hash
    if (this.session) this.session.guidanceHash = hash
  }

  describe(change: { by: 'person' | 'agent' | 'auto'; title?: string; goal?: string; at?: string }): void {
    const session = this.session
    if (!session) return
    const { title: from, goal: goalFrom } = session
    const title = change.title ?? from
    const goal = change.goal ?? goalFrom
    if (title === from && goal === goalFrom) return
    const recording = this.ensureStarted()
    session.title = title
    session.goal = goal
    if (!recording) return
    this.ctx.write({
      ...this.context(), kind: 'agent.session.rename', srcTs: sourceTime(change.at), parent: this.sessionSpan,
      data: { title, from, by: change.by, ...(goal !== goalFrom && { goal, goalFrom }) }
    })
  }

  chatEvent(event: ChatEvent, workerSession?: (actor: string) => string | undefined): void {
    if (event.kind === 'goal') {
      if (event.actorId === this.ctx.actor) this.describe({ by: event.by.kind === 'human' ? 'person' : 'agent', goal: event.to, at: event.at })
      return
    }
    if ((event.kind !== 'spawn' && event.kind !== 'return') || !this.ensureStarted()) return
    const context = { ...this.context(), srcTs: sourceTime(event.at) }
    if (event.kind === 'spawn') {
      const call = this.toolSpan(event.toolCallId)
      const parent = call ?? this.turn ?? this.sessionSpan
      for (const { actorId, name, role, goal, started, reason, code } of event.workers) {
        const session = started && actorId ? workerSession?.(actorId) : undefined
        if (started) this.metrics.workers++
        if (started && actorId && this.workerSpans.size < MAX_OPEN_CALLS) this.workerSpans.set(actorId, parent)
        this.ctx.write({ ...context, kind: 'agent.spawn', parent,
          ref: { ...context.ref, ...(call && { toolCall: event.toolCallId }) },
          data: { name, role, goal, started, ...(session && { session }), ...(reason && { reason }), ...(code && { code: journalErrorCode(code, 'spawn-failed') }) }
        })
      }
    } else {
      const parent = this.workerSpans.get(event.actorId) ?? this.turn ?? this.sessionSpan
      this.workerSpans.delete(event.actorId)
      const code = event.failure?.code
      this.ctx.write({
        ...context, kind: 'agent.return', parent,
        data: { name: event.name, outcome: event.outcome, summaryLength: event.summary.length, ...(code && { code: journalErrorCode(code, 'worker-failed') }) }
      })
    }
  }

  runningBash(id: string): Pick<JournalInput, 'model' | 'runtime' | 'ref' | 'parent'> | undefined {
    const call = this.calls.get(id)
    if (call?.tool !== 'bash' || !this.session) return undefined
    const { ref, model, runtime } = this.context()
    return { model, runtime, parent: call.span, ref: { ...ref, toolCall: id } }
  }

  personMessage(kind: 'prompt' | 'steer' | 'follow_up', message: string, images?: readonly unknown[]) {
    if (!this.ensureStarted()) return
    this.ctx.write({
      ...this.context(), kind: `user.${kind}`, parent: this.turn ?? this.sessionSpan,
      data: { length: typeof message === 'string' ? message.length : 0, images: Array.isArray(images) && images.length > 0 }
    })
  }

  personAbort() {
    if (!this.ensureStarted()) return
    this.personStoppedTurn = this.turn
    this.ctx.write({ ...this.context(), kind: 'user.abort', parent: this.turn ?? this.sessionSpan, data: {} })
  }

  observe(event: PiEvent) {
    try {
      if (event.type === 'extension_ui_request' && event.statusKey === GUIDANCE_STATUS_KEY) {
        if (typeof event.statusText === 'string') this.guidanceChanged(event.statusText)
        return
      }
      if (event.type === 'extension_ui_request' && event.statusKey === SHELL_CAPTURE_STATUS_KEY) {
        const status = fields(JSON.parse(String(event.statusText)))
        if (typeof status.pi === 'string') this.pi = status.pi
        this.shellCapture = status.shellCapture === 'available' ? 'available' : 'unavailable'
        return
      }
      if (!this.ensureStarted()) return
      const base = this.context()
      switch (event.type) {
        case 'agent_start':
          this.personStoppedTurn = undefined
          this.turn = span()
          this.numTurns++
          this.callCount = 0
          this.turnCalls.clear()
          this.terminalLoopKeys.clear()
          break
        case 'tool_execution_start': {
          const id = text(event.toolCallId)
          const tool = text(event.toolName)
          if (id) this.lastToolCall = id
          if (!id || !tool || this.calls.size >= MAX_OPEN_CALLS) break
          const args = fields(event.args)
          this.calls.set(id, { tool, args, started: this.startedAt(), span: span(), key: callKey(tool, args) })
          break
        }
        case 'tool_execution_end': this.completeTool(event, base); break
        case 'agent_end': {
          const messages = Array.isArray(event.messages) ? event.messages : []
          const replies = messages.map(fields).filter(message => message.role === 'assistant')
          const assistant = replies.at(-1)
          const stopReason = text(assistant?.stopReason) ?? 'unknown'
          const tokens = { in: 0, out: 0 }
          for (const reply of replies) {
            const usage = fields(reply.usage)
            tokens.in += count(usage.input)
            tokens.out += count(usage.output)
            this.metrics.cost += finite(fields(usage.cost).total)
          }
          this.metrics.tokens.in += tokens.in
          this.metrics.tokens.out += tokens.out
          this.metrics.outcome = stopReason === 'error' ? 'failed' : stopReason === 'aborted' ? 'stopped'
            : stopReason === 'unknown' || stopReason === 'length' ? 'incomplete' : 'done'
          const guidanceHash = this.session?.guidanceHash
          this.ctx.write({
            ...base, kind: 'agent.turn', span: this.turn ?? span(), parent: this.sessionSpan,
            srcTs: sourceTime(assistant?.timestamp),
            data: { turn: this.numTurns, stopReason, tokens, toolCalls: this.callCount,
              ...(guidanceHash !== this.reportedGuidance && { guidanceHash }) }
          })
          this.reportedGuidance = guidanceHash
          this.calls.clear()
          this.personStoppedTurn = undefined
          this.turn = undefined
          break
        }
        case 'message_end': {
          const message = fields(event.message)
          const errorText = text(message.errorMessage)
          if (message.role !== 'assistant' ||
              (message.stopReason !== 'error' && !(message.stopReason === 'aborted' && errorText))) break
          if (message.stopReason === 'aborted' && this.turn && this.personStoppedTurn === this.turn) break
          this.metrics.errors.model_error++
          const upstream = fields(message.error)
          const status = upstream.status ?? upstream.statusCode
          const requestId = text(upstream.requestId)
          const attempt = count(upstream.attempt)
          const code = journalErrorCode(upstream.code, message.stopReason === 'aborted' ? 'aborted' : 'provider-error')
          this.ctx.write({
            ...base, kind: 'agent.model.error', parent: this.turn ?? this.sessionSpan, srcTs: sourceTime(message.timestamp),
            ...(this.afterCompaction && { tags: ['after-compaction'] }),
            data: { provider: text(message.provider) ?? 'unknown', model: this.model,
              code, errorLevel: 'model_error', message: errorText ?? '', error: {
                code, layer: 'provider', upstream: {
                  ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 && { httpStatus: status }),
                  ...(requestId && { requestId }),
                },
                ...(attempt > 0 && { retries: { attempt } }),
              } }
          })
          this.afterCompaction = false
          break
        }
      }
    } catch {
      // A malformed tool result must never interrupt delivery of its Pi event.
    }
  }

  private completeTool(event: PiEvent, base: ReturnType<AgentJournal['context']>) {
    const id = text(event.toolCallId)
    const tool = text(event.toolName)
    if (!id || !tool) return
    const call = this.calls.get(id)
    this.calls.delete(id)
    const result = fields(event.result)
    const details = fields(result.details)
    const external = fields(details.externalTool)
    const shell = shellResult(tool, details.shell)
    const shellFailure = shell && shell.outcome !== 'success'
    const externalFailure = external.outcome === 'failed' || external.outcome === 'refused'
    const ok = !(event.isError === true || result.ok === false || details.ok === false || externalFailure || shellFailure)
    const statedCode = [result.code, details.code, external.code,
      shellFailure ? (shell.outcome === 'failure' ? 'exit-' + shell.exitCode : shell.outcome) : undefined,
      externalFailure ? external.outcome : undefined]
      .find((value): value is string => typeof value === 'string' && CODE.test(value))
    // A CoOperate tool's own JSON answer, only when nothing else named the cause.
    const answer = !ok && !statedCode && tool !== 'bash' && !shell && details.externalTool === undefined ? toolAnswer(toolText(result.content).trim()) : undefined
    const code = statedCode ?? answer?.code
    const ms = call ? Math.max(0, this.startedAt() - call.started) : 0
    // Pi 0.87.1's `tool_execution_end` carries no transcript entry id, so `ref.entry` is kept
    // only when a Pi build supplies one; the session and tool-call id still locate the entry.
    const toolBase = {
      ...base, span: call?.span ?? span(), parent: this.turn ?? this.sessionSpan,
      ref: { ...base.ref, toolCall: id, entry: text(event.entryId) }, srcTs: sourceTime(event.timestamp)
    }
    const args = { ...call?.args }
    if (tool.startsWith('browser_') && typeof args.url === 'string') args.url = journalBrowserHost(args.url)
    if (tool === 'browser_search' || tool === 'workspace_search' || tool === 'map_search') delete args.query
    const callTags = call ? this.repeatTags(call, ok) : []
    this.callCount++
    this.metrics.toolCalls++
    this.ctx.write({ ...toolBase, kind: 'agent.tool.call', ...(callTags.length && { tags: callTags }),
      data: { tool, ok, ...(code && { code }), ms, args, ...(shell && { shell }) } })
    if (ok) {
      const file = text(args.path)
      if (tool === 'read' && file) {
        const { span, ...context } = toolBase
        this.recordSkill(file, { ...context, parent: span })
      }
      return
    }
    const errorLevel = shell?.outcome === 'failure' ? 'process_exit' : 'tool_error'
    this.metrics.errors[errorLevel]++
    const serverCode = (toolText(result.content).match(/^([A-Z][A-Z0-9_]+):/) ?? [])[1]
    const recordedCode = externalFailure ? journalErrorCode(serverCode, code ?? 'tool-error') : code ?? 'tool-error'
    const diagnostic = parseMcpDiagnostic(external.diagnostic)
    const evidence = diagnostic && takeMcpCallFailure(diagnostic.reference)
    const message = toolText(result.content) || text(result.error) || text(details.error) || ''
    // A call the host failed because a runtime daemon request failed: the daemon's record,
    // whose reference is the one its `ws.runtime.fail` carries (REQ-053 AC7).
    const runtime = !evidence && !diagnostic ? takeReverseRuntimeFailure(text(details.reference), message) : undefined
    const error = evidence ? { ...evidence.error, code: recordedCode }
      : runtime ? { ...runtime, code: recordedCode, ...(shell?.outcome === 'failure' && { process: { exitCode: shell.exitCode } }) }
      : diagnostic ? mcpErrorRecord(diagnostic, recordedCode, {})
        : { code: recordedCode, ...(shell?.outcome === 'failure' && { process: { exitCode: shell.exitCode } }),
          ...(answer ? answerRecord(answer) : refusalRecord(externalFailure ? serverCode : undefined, code, external.validation, text(details.message) ?? message)) }
    const errorTags = [...(this.afterCompaction ? ['after-compaction' as const] : []), ...callTags]
    this.ctx.write({
      ...toolBase, kind: 'agent.tool.error', tags: errorTags.length ? errorTags : undefined,
      data: { tool, code: recordedCode, ms, args, ...(shell && { shell }),
        errorLevel, message, error }
    }, evidence?.details)
    this.afterCompaction = false
  }

  /** The write-time repeat tags of a finished call, and what the next call needs to know. */
  private repeatTags(call: ActiveCall, ok: boolean): Array<'retried' | 'repeated-call'> {
    const tags: Array<'retried' | 'repeated-call'> = []
    // Only a call that started after the failure, within 30 s of it, retries it (REQ-011 AC3):
    // an identical call already running when the first failed did not follow it.
    const failedAt = this.failedCalls.get(call.key)
    const startedBefore = failedAt !== undefined && call.started < failedAt
    if (failedAt !== undefined && !startedBefore && call.started - failedAt <= RETRY_WINDOW_MS) tags.push('retried')
    if (call.tool === 'terminal_type') {
      for (const key of this.terminalLoopKeys) this.turnCalls.delete(key)
      this.terminalLoopKeys.clear()
    }
    const seen = (this.turnCalls.get(call.key) ?? 0) + 1
    if (this.turnCalls.size < MAX_OPEN_CALLS || this.turnCalls.has(call.key)) this.turnCalls.set(call.key, seen)
    if (TERMINAL_LOOP_TOOLS.has(call.tool) && this.turnCalls.has(call.key)) this.terminalLoopKeys.add(call.key)
    if (seen >= REPEATED_CALLS) tags.push('repeated-call')
    if (!startedBefore) this.failedCalls.delete(call.key)
    if (!ok) {
      if (this.failedCalls.size >= MAX_OPEN_CALLS) this.failedCalls.delete(this.failedCalls.keys().next().value!)
      this.failedCalls.set(call.key, this.startedAt())
    }
    return tags
  }

  private recordSkill(raw: string, context: Omit<JournalInput, 'kind' | 'data'>) {
    const skills = this.ctx.skills
    if (!skills) return
    const normalize = (file: string) => skillPath(file, skills.cwd, skills.home)
    const file = normalize(raw)
    if (!file.endsWith('/SKILL.md')) return
    const source = skills.builtIn.some(root => normalize(root) === file) ? 'built-in'
      : skills.extension.some(root => normalize(root) === file) ? 'extension'
      : skills.user.some(root => {
        const candidate = normalize(root)
        return file === candidate || file.startsWith(candidate.replace(/\/$/, '') + '/')
      }) ? 'user' : undefined
    if (!source) return

    const loaded = this.loadedSkills
    const bytes = skills.read(file).catch(() => undefined)
    this.skillReads = this.skillReads.then(async () => {
      const body = await bytes
      if (!body || loaded !== this.loadedSkills || !this.ctx.recording()) return
      const name = skillFrontmatterName(body.toString('utf8')) ?? file.split('/').at(-2)
      const data = { name, source, sha256: createHash('sha256').update(body).digest('hex'), ...(loaded.has(file) && { again: true }) }
      if (this.ctx.write({ ...context, kind: 'agent.skill.load', data })) loaded.add(file)
    }).catch(() => {})
  }

  modelChanged(to: string) {
    if (to === this.model) return
    const from = this.model
    this.model = to
    if (this.ensureStarted()) this.ctx.write({
      ...this.context(), kind: 'agent.model.change', parent: this.turn ?? this.sessionSpan, data: { field: 'model', from, to }
    })
  }

  thinkingChanged(to: string) {
    const from = this.thinking
    this.thinking = to
    if (from === undefined || from === to || !this.ensureStarted()) return
    this.ctx.write({ ...this.context(), kind: 'agent.model.change', parent: this.turn ?? this.sessionSpan, data: { field: 'thinking', from, to } })
  }

  compacted(before: number | undefined, after: number | undefined, trigger: unknown) {
    if (!this.ensureStarted()) return
    this.afterCompaction = true
    this.ctx.write({ ...this.context(), kind: 'agent.compaction', parent: this.turn ?? this.sessionSpan,
      data: { before: count(before), after: after === undefined ? null : count(after), ...(typeof trigger === 'string' && { trigger }) } })
  }

  exited(exitCode: number | null, reason: string) {
    if (!this.ensureStarted()) return
    const openToolCalls = [...this.calls.keys()]
    this.ctx.write({
      ...this.context(), kind: 'agent.process.exit', parent: this.turn ?? this.sessionSpan,
      data: {
        exitCode, reason: reason === 'connectionClosed' ? 'connection-closed' : reason,
        errorLevel: 'process_exit', lastToolCall: this.lastToolCall ?? null, openToolCalls
      }
    })
    this.calls.clear()
    this.started = false
  }

  end(reason: string) {
    if (this.started && this.session && this.ctx.recording()) {
      const { started, ...metrics } = this.metrics
      this.ctx.write({ ...this.context(), kind: 'agent.outcome', parent: this.sessionSpan,
        data: { ...metrics, ms: Math.max(0, this.startedAt() - started) } })
      this.ctx.write({ ...this.context(), kind: 'agent.session.end', parent: this.sessionSpan, data: { reason } })
    }
    this.started = false
    this.session = undefined
    this.calls.clear()
  }
}
