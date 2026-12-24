import type { SpeechFailure, SpeechResult, VoiceMode } from '../../shared/voice'
import { t } from '../../shared/i18n'

export const SILENCE_THRESHOLD = 0.02
export const SILENCE_STOP_MS = 120_000
export interface RecordingPort {
  sessionId: string
  /** Resolves a setup failure before any tone or recording state (REQ-016 c1). */
  preflight?(): Promise<SpeechFailure | null>
  start(level: (value: number) => void, failed: (failure: SpeechFailure) => void): Promise<void>
  finish(released: () => void): Promise<SpeechResult | SpeechFailure>
  cancel(): Promise<void>
  release(): Promise<void>
}
export interface RecordingTurn<T> {
  mode: VoiceMode; sessionId: string; startedAt: number; stoppedAt?: number; target?: T; recording: RecordingPort
}
export type RecordingState<T> = { kind: 'idle' }
  | { kind: 'recording'; mode: VoiceMode; sessionId: string; startedAt: number; target?: T; level: number; seconds: number }
  | { kind: 'finalizing'; mode: VoiceMode; sessionId: string }
interface Dependencies<T> {
  create(mode: VoiceMode): RecordingPort
  stopping?(turn: RecordingTurn<T>): void
  complete(turn: RecordingTurn<T>, result: SpeechResult, autoStopped: boolean): void | Promise<void>
  failed(turn: RecordingTurn<T>, failure: SpeechFailure): void | Promise<void>
  cancelled(turn: RecordingTurn<T>): void | Promise<void>
  discardTarget?(target: T): void
}
const failureOf = (error: unknown): SpeechFailure => error && typeof error === 'object' && 'kind' in error && 'reason' in error
  ? error as SpeechFailure : { kind:'network', reason:t('context:dictation.failure.recordingFailed') }

/** Window-local state machine; the main session registry arbitrates app-wide capture. */
export class RecordingController<T = unknown> {
  private state: RecordingState<T> = {kind:'idle'}
  private listeners = new Set<() => void>()
  private current?: RecordingTurn<T>
  private timer?: ReturnType<typeof setInterval>
  private lastSpeech = 0
  private released = Promise.resolve()
  private disposed = false
  private starting = false
  constructor(private deps: Dependencies<T>) {}
  getSnapshot = (): RecordingState<T> => this.state
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  private update(state: RecordingState<T>) { this.state = state; for (const listener of this.listeners) listener() }
  private discardTarget(target: T | undefined) {
    if (target !== undefined) this.deps.discardTarget?.(target)
  }
  async press(mode: VoiceMode, target?: T): Promise<void> {
    if (this.disposed) return this.discardTarget(target)
    if (this.state.kind === 'recording') {
      this.discardTarget(target)
      if ((mode === 'dictate') !== (this.state.mode === 'dictate')) return
      return this.stop(false)
    }
    if (this.state.kind === 'finalizing') {
      await this.released
      if (this.disposed) return this.discardTarget(target)
      if (this.state.kind !== 'finalizing') return this.press(mode,target)
    }
    if (this.starting) return this.discardTarget(target)
    this.starting = true
    let turn: RecordingTurn<T>
    try {
      // A turn that was just cancelled still holds the app-wide slot until its
      // cancel reaches main; starting before that reads as a service failure.
      await this.released
      if (this.disposed) return this.discardTarget(target)
      const recording = this.deps.create(mode)
      turn = {mode,sessionId:recording.sessionId,startedAt:Date.now(),target,recording}
      // A preflight that cannot answer is not a verdict; start() still checks.
      const failure = await recording.preflight?.().catch(() => null)
      if (this.disposed) return this.discardTarget(target)
      if (failure) { await this.deps.failed(turn,failure); return }
      turn.startedAt = Date.now()
    } finally { this.starting = false }
    const recording = turn.recording
    this.current = turn
    this.lastSpeech = turn.startedAt
    // start() triggers the tone synchronously, before recording state is visible.
    const starting = recording.start(value => {
      if (this.current !== turn || this.state.kind !== 'recording') return
      if (value >= SILENCE_THRESHOLD) this.lastSpeech = Date.now()
      this.update({...this.state,level:value})
    }, failure => { if (this.current === turn && this.state.kind === 'recording') void this.stop(false, failure) })
    this.update({kind:'recording',mode,sessionId:turn.sessionId,startedAt:turn.startedAt,target,level:0,seconds:0})
    this.timer = setInterval(() => {
      if (this.current !== turn || this.state.kind !== 'recording') return
      const seconds = Math.floor((Date.now()-turn.startedAt)/1000)
      if (seconds !== this.state.seconds) this.update({...this.state,seconds})
      if (Date.now()-this.lastSpeech >= SILENCE_STOP_MS) void this.stop(true)
    },50)
    try { await starting } catch (error) {
      // Once Send owns the turn, finish() reports this same startup rejection.
      if (this.current !== turn || this.getSnapshot().kind !== 'recording') return
      clearInterval(this.timer); this.current=undefined; this.update({kind:'idle'})
      await this.deps.failed(turn,failureOf(error))
    }
  }
  async stop(autoStopped = false, captureFailure?: SpeechFailure): Promise<void> {
    const turn = this.current
    if (!turn || this.state.kind !== 'recording') return
    clearInterval(this.timer)
    turn.stoppedAt=Date.now()
    let release!: () => void
    this.released = new Promise(resolve => { release=resolve })
    this.deps.stopping?.(turn)
    this.update({kind:'finalizing',mode:turn.mode,sessionId:turn.sessionId})
    try {
      const result = await turn.recording.finish(release)
      if (this.disposed) return
      if (captureFailure || 'kind' in result) await this.deps.failed(turn,captureFailure ?? result as SpeechFailure)
      else await this.deps.complete(turn,result,autoStopped)
    } catch (error) {
      if (!this.disposed) await this.deps.failed(turn,failureOf(error))
    } finally {
      release()
      if (this.current === turn) { this.current=undefined; this.update({kind:'idle'}) }
    }
  }
  send(): boolean {
    if (this.state.kind !== 'recording') return false
    void this.stop(false); return true
  }
  escape(): boolean {
    if (this.state.kind !== 'recording') return false
    void this.cancel(); return true
  }
  async cancel(): Promise<void> {
    const turn=this.current
    if (!turn || this.state.kind !== 'recording') return
    clearInterval(this.timer); turn.stoppedAt=Date.now(); this.current=undefined; this.update({kind:'idle'})
    const cancelling = turn.recording.cancel()
    this.released = cancelling.catch(() => {})
    await cancelling
    await this.deps.cancelled(turn)
  }
  dispose(): void {
    this.disposed=true; clearInterval(this.timer)
    if (this.current) {
      this.discardTarget(this.current.target)
      void this.current.recording.release()
    }
    this.current=undefined; this.update({kind:'idle'}); this.listeners.clear()
  }
}
export function recordingTimer(seconds: number): string { return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}` }
