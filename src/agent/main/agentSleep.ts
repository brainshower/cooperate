import { englishT } from '../../shared/i18n'
/** One deadline per retained chat. No polling, and no lifecycle/UI sleep state. */
export class IdleAgentProcess {
  sleeping = false
  private timer?: ReturnType<typeof setTimeout>
  private checkpoint?: Promise<void>
  private waking?: Promise<void>
  private tail?: Promise<void>
  private busy = 0
  private generation = 0
  private disposed = false

  constructor(private options: {
    delayMs(): number
    eligible(): boolean
    sleep(stillIdle: () => boolean): Promise<boolean>
    wake(): Promise<void>
    wakeFailed(error: unknown): void
  }) {}

  refresh(): void {
    if (this.disposed || this.sleeping || this.checkpoint || this.waking || this.busy || !this.options.eligible()) {
      this.cancelTimer(); return
    }
    const ms = this.options.delayMs()
    if (ms <= 0) { this.cancelTimer(); return }
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const generation = this.generation
      const valid = () => this.options.delayMs() > 0 && !this.disposed && !this.busy && this.generation === generation && this.options.eligible()
      if (!valid()) return
      this.checkpoint = (async () => { this.sleeping = await this.options.sleep(valid) })()
        .catch(() => { /* An unavailable checkpoint leaves the live process alone. */ })
        .finally(() => { this.checkpoint = undefined })
    }, ms)
    this.timer.unref?.()
  }

  run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new Error(englishT('agent:agentSleep.disposed')))
    this.busy++; this.generation++; this.cancelTimer()
    let result: Promise<T>
    if (this.checkpoint || this.sleeping || this.waking || this.tail) {
      // Capture readiness at arrival: every request in this wake shares success
      // or failure, rather than retrying failed startup for each queued message.
      const ready = this.ready()
      const previous = this.tail
      // Serialize dispatch only. An RPC such as compact can remain pending
      // while a later abort must reach Pi immediately after its command write.
      let dispatched!: () => void
      const dispatch = new Promise<void>(resolve => { dispatched = resolve })
      this.tail = dispatch
      result = (async () => {
        if (previous) await previous
        try {
          await ready
          if (this.disposed) throw new Error(englishT('agent:agentSleep.disposed'))
          return operation()
        } finally { dispatched() }
      })()
      void dispatch.then(() => { if (this.tail === dispatch) this.tail = undefined })
    } else {
      try { result = operation() } catch (error) { result = Promise.reject(error) }
    }
    return result.finally(() => { this.busy--; this.refresh() })
  }

  private ready(): Promise<void> {
    if (this.waking) return this.waking
    this.waking = (async () => {
      await this.checkpoint
      if (this.disposed) throw new Error(englishT('agent:agentSleep.disposed'))
      if (!this.sleeping) return
      try { await this.options.wake(); this.sleeping = false }
      catch (error) { if (!this.disposed) this.options.wakeFailed(error); throw error }
    })().finally(() => { this.waking = undefined })
    return this.waking
  }

  dispose(): void { this.disposed = true; this.generation++; this.cancelTimer() }
  private cancelTimer(): void { if (this.timer) clearTimeout(this.timer); this.timer = undefined }
}

export function sleepDelayMs(minutes: number | undefined, override: string | undefined): number {
  const test = override === undefined || override.trim() === '' ? NaN : Number(override)
  if (Number.isFinite(test) && test >= 0) return test
  return (typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0 ? minutes : 5) * 60000
}

export function canSleepChat(input: {
  worker: boolean; voice: boolean; background: boolean; state: string; dialogs: number
  pendingQuestion: boolean; queued: boolean; disposing: boolean
}): boolean {
  return !input.worker && !input.voice && !input.background && !input.disposing
    && ['idle', 'settled', 'aborted'].includes(input.state) && !input.dialogs && !input.pendingQuestion && !input.queued
}
