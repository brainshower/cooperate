import { agentMessageText } from '../../shared/agentMessages'
import { AgentFailure, agentFailure, failureOf, type AgentFailureCode, type AgentFailureInfo } from '../../shared/agentErrorMessage'
import { englishText, type MessageRef } from '../../shared/i18n'
import type { FailurePlace } from '../../shared/modelServerPlace'
import type { StreamEndReason } from '../../main/runtime/types'

export type CateAgentLifecycleState = 'idle' | 'working' | 'waiting' | 'settled' | 'aborted' | 'failed'
export interface CateAgentLifecycle {
  state: CateAgentLifecycleState
  /** Retain the last assistant's exact, unabridged diagnostic, including after Stop. */
  errorMessage?: string
  /** Set when the failure is one the agent host reports itself: the code for
   *  logic, the resource for display. `errorMessage` is then its English. */
  errorCode?: AgentFailureCode
  errorRef?: MessageRef
  /** A remote workspace's failure: the server, and the model server it couldn't reach. */
  errorPlace?: FailurePlace
  openDialogs: number
}
export interface CodingStopResult { steering: string[]; followUp: string[] }
type Effect = { type: 'cancel-dialog'; id: string } | { type: 'cate_ui_request_expired'; id: string }
export interface AgentLifecycleModel extends CateAgentLifecycle {
  dialogs: Record<string, { expiresAt?: number }>
  lastAssistant: Record<string, unknown> | null
  /** Where the last assistant's failure happened, given with its `message_end`. */
  lastAssistantPlace?: FailurePlace
  stopRequested: boolean
  runId: number
  disposed: boolean
  effects: Effect[]
}
export type LifecycleInput = { type: string; [key: string]: unknown }
export type LifecycleEvent = ({ type: 'cate_agent_state'; [key: string]: unknown } & CateAgentLifecycle) | { type: 'cate_ui_request_expired'; id: string }
export const isRunning = (state: CateAgentLifecycleState): boolean => state === 'working' || state === 'waiting'
export const projectActorActivity = (state: CateAgentLifecycleState): 'active' | 'idle' => state === 'working' ? 'active' : 'idle'
export function createAgentLifecycle(): AgentLifecycleModel {
  return { state: 'idle', openDialogs: 0, dialogs: {}, lastAssistant: null, stopRequested: false, runId: 0, disposed: false, effects: [] }
}

/** Pure transition + effects. The controller owns execution and timer handles. */
export function reduceAgentLifecycle(previous: AgentLifecycleModel, input: LifecycleInput, now: number): AgentLifecycleModel {
  if (previous.disposed) return previous
  let next = { ...previous, effects: [] as Effect[] }
  const clearDialogs = (cancel = false): void => {
    for (const id of Object.keys(next.dialogs)) {
      if (cancel) next.effects.push({ type: 'cancel-dialog', id })
      next.effects.push({ type: 'cate_ui_request_expired', id })
    }
    next.dialogs = {}
  }
  // A coded failure's message is its English; any other message is shown as it came.
  const setError = (message: string | undefined, failure?: AgentFailureInfo, place?: FailurePlace): void => {
    next.errorMessage = failure ? englishText(failure.messageRef) : message
    next.errorCode = failure?.code
    next.errorRef = failure?.messageRef
    next.errorPlace = place
  }
  switch (input.type) {
    case 'prompt-sent':
    case 'agent_start':
      if (!isRunning(next.state)) next = { ...createAgentLifecycle(), state: 'working', runId: previous.runId + 1 }
      break
    case 'message_end': {
      const message = input.message as Record<string, unknown> | undefined
      if (isRunning(next.state) && message?.role === 'assistant') {
        next.lastAssistant = message
        next.lastAssistantPlace = input.failurePlace as FailurePlace | undefined
      }
      break
    }
    case 'extension_ui_request':
      if (isRunning(next.state) && typeof input.id === 'string' && ['select', 'confirm', 'input', 'editor'].includes(String(input.method))) {
        let timeout = typeof input.timeout === 'number' ? input.timeout : undefined
        if (typeof input.title === 'string' && input.title.startsWith('cate-ask-user:')) {
          try {
            const envelope = JSON.parse(input.title.slice('cate-ask-user:'.length))
            if (typeof envelope.timeoutSeconds === 'number' && envelope.timeoutSeconds > 0) timeout = envelope.timeoutSeconds * 1000
          } catch { /* Ordinary malformed titles have no implicit deadline. */ }
        }
        if (!next.dialogs[input.id]) next.dialogs = { ...next.dialogs, [input.id]: { expiresAt: input.storeOwnsTimeout ? undefined : timeout === undefined ? undefined : now + timeout } }
      }
      break
    case 'dialog-answered':
    case 'dialog-expired': {
      const id = String(input.id)
      if (next.dialogs[id]) {
        next.dialogs = { ...next.dialogs }
        delete next.dialogs[id]
        if (input.type === 'dialog-expired') next.effects.push({ type: 'cate_ui_request_expired', id })
      }
      break
    }
    case 'stop-requested':
      if (isRunning(next.state)) {
        next.stopRequested = true
        if (input.deferDialogCancellation !== true) clearDialogs(true)
      }
      break
    case 'agent_settled':
      if (isRunning(next.state)) {
        const reason = next.lastAssistant?.stopReason
        next.state = next.stopRequested ? 'aborted' : reason === 'error' ? 'failed' : reason === 'aborted' ? 'aborted' : 'settled'
        if (typeof next.lastAssistant?.errorMessage === 'string') setError(next.lastAssistant.errorMessage, undefined, next.state === 'failed' ? next.lastAssistantPlace : undefined)
        else setError(undefined, next.state === 'failed' ? agentFailure('agentError') : undefined)
        clearDialogs()
      }
      break
    case 'process-exited':
      // A closed connection ends an idle agent's process too; only a run in
      // progress has stopped (REQ-013 AC4).
      if ((input.reason as StreamEndReason | undefined) === 'connectionClosed' && !isRunning(next.state)) break
      next.state = 'failed'
      if (typeof input.message === 'string') setError(input.message, input.failure as AgentFailureInfo | undefined, input.place as FailurePlace | undefined)
      else setError(undefined, agentFailure('agentError'))
      clearDialogs()
      break
    case 'disposed':
      clearDialogs()
      next.disposed = true
      break
  }
  next.openDialogs = Object.keys(next.dialogs).length
  if (isRunning(next.state)) next.state = next.openDialogs ? 'waiting' : 'working'
  return next
}

interface LifecycleClient {
  clearQueue(): Promise<CodingStopResult>
  writeRaw(response: unknown): void
  abort(): Promise<void>
}
interface Clock {
  now(): number
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(timer: ReturnType<typeof setTimeout>): void
}
const systemClock: Clock = { now: () => Date.now(), setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: timer => clearTimeout(timer) }

/** Shared by CodingManager and the real-Pi harness; callers feed the Pi events. */
export class AgentLifecycleController {
  model = createAgentLifecycle()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  constructor(
    private readonly client: LifecycleClient,
    private readonly callbacks: { publish(event: LifecycleEvent): void; cancelDialog?(id: string): void; onChange?(lifecycle: CateAgentLifecycle): void },
    private readonly clock: Clock = systemClock,
  ) {}
  get lifecycle(): CateAgentLifecycle {
    const { state, errorMessage, errorCode, errorRef, errorPlace, openDialogs } = this.model
    return { state, ...(errorMessage === undefined ? {} : { errorMessage }), ...(errorCode && errorRef ? { errorCode, errorRef } : {}), ...(errorPlace ? { errorPlace } : {}), openDialogs }
  }
  dispatch(input: LifecycleInput): void {
    if (this.model.disposed) return
    const before = this.lifecycle
    this.model = reduceAgentLifecycle(this.model, input, this.clock.now())
    for (const [id, timer] of this.timers) {
      if (!this.model.dialogs[id]) { this.clock.clearTimeout(timer); this.timers.delete(id) }
    }
    for (const [id, dialog] of Object.entries(this.model.dialogs)) {
      if (dialog.expiresAt !== undefined && !this.timers.has(id)) {
        this.timers.set(id, this.clock.setTimeout(() => this.dispatch({ type: 'dialog-expired', id }), Math.max(0, dialog.expiresAt - this.clock.now())))
      }
    }
    for (const effect of this.model.effects) {
      if (effect.type === 'cancel-dialog') {
        if (this.callbacks.cancelDialog) this.callbacks.cancelDialog(effect.id)
        else this.client.writeRaw({ type: 'extension_ui_response', id: effect.id, cancelled: true })
      }
      else this.callbacks.publish(effect)
    }
    const after = this.lifecycle
    if (before.state !== after.state || before.openDialogs !== after.openDialogs || before.errorMessage !== after.errorMessage) {
      this.callbacks.publish({ type: 'cate_agent_state', ...after })
      this.callbacks.onChange?.(after)
    }
  }
  async stop(): Promise<CodingStopResult> {
    const runId = isRunning(this.model.state) ? this.model.runId : undefined
    // Record intent immediately: Pi can settle before clear_queue replies. Dialog
    // cancellation must still wait for that reply, and must never target a new run.
    if (runId !== undefined) this.dispatch({ type: 'stop-requested', deferDialogCancellation: true })
    const queued = await this.client.clearQueue()
    if (runId === this.model.runId && isRunning(this.model.state) && !this.model.disposed) {
      this.dispatch({ type: 'stop-requested' })
      // Abort may not reply until after settle. Exit owns failure reporting.
      void this.client.abort().catch(() => {})
    }
    return queued
  }
  dispose(): void { this.dispatch({ type: 'disposed' }) }
}

interface TurnClient {
  onEvent(listener: (event: unknown) => void): () => void
  onExit(listener: (code: number, stderr?: string) => void): () => void
  prompt(text: string): Promise<void>
}
export interface AgentTurnResult { text: string; message: Record<string, unknown> | null }
/** Subscribe before prompting and resolve only when Pi has nothing left to run. */
export function runAgentTurn(client: TurnClient, lifecycle: AgentLifecycleController, text: string): Promise<AgentTurnResult> {
  return new Promise((resolve, reject) => {
    let done = false
    let offEvent = () => {}
    let offExit = () => {}
    const finish = (fn: () => void): void => {
      if (done) return
      done = true; offEvent(); offExit(); fn()
    }
    offEvent = client.onEvent(event => {
      const e = event as LifecycleInput
      if (e.type === 'agent_settled') {
        const state = lifecycle.lifecycle
        if (state.state === 'failed') finish(() => reject(state.errorCode ? new AgentFailure(state.errorCode, state.errorRef?.params) : state.errorMessage === undefined ? new AgentFailure('agentError') : new Error(state.errorMessage)))
        else if (state.state === 'aborted') finish(() => reject(new Error('aborted')))
        else {
          const message = lifecycle.model.lastAssistant
          finish(() => resolve({ text: agentMessageText(message), message }))
        }
      } else if (e.type === 'error') finish(() => reject(e.message ? new Error(String(e.message)) : new AgentFailure('agentError')))
    })
    offExit = client.onExit((code, stderr) => finish(() => reject(new AgentFailure('processExited', { code, ...(stderr ? { detail: stderr } : {}) }))))
    lifecycle.dispatch({ type: 'prompt-sent' })
    client.prompt(text).catch(error => {
      const err = error instanceof Error ? error : new Error(String(error))
      lifecycle.dispatch({ type: 'process-exited', message: err.message, failure: failureOf(err) })
      finish(() => reject(err))
    })
  })
}
