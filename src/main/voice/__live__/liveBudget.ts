import type { HostedSpeechServiceId } from '../../../shared/voice'
import { LIVE_CAPS, readLiveLedger, withinLiveCaps, type LiveRequest } from '../liveLedger'

/** What a live suite means to spend, and what was spent. `speech` and `brain`
 *  check the plan before a request; the ledger holds the requests the adapters
 *  made, a fallback included (REQ-009 c3). The cap is per gate command. */
export class LiveBudget {
  private speechCalls = { deepgram: 0, groq: 0 }
  private brainCalls = 0
  constructor(private keys: string[], private ledger?: string) {}
  speech(service: HostedSpeechServiceId, audioMs: number): void {
    if (!Number.isFinite(audioMs) || audioMs > 4000 || audioMs < 0 || this.speechCalls[service] >= LIVE_CAPS[service]
      // eslint-disable-next-line messages/no-hardcoded-message -- this live test harness reports an exhausted budget to the test runner
      || this.speechCalls.deepgram + this.speechCalls.groq >= LIVE_CAPS.speech) throw new Error('Voice live speech budget exceeded')
    this.speechCalls[service]++
  }
  // eslint-disable-next-line messages/no-hardcoded-message -- this live test harness reports an exhausted budget to the test runner
  brain(): void { if (this.brainCalls >= LIVE_CAPS.brain) throw new Error('Voice live brain budget exceeded'); this.brainCalls++ }
  /** Every request made, as the adapters counted them. */
  made(): LiveRequest[] { return this.ledger ? readLiveLedger(this.ledger) : [] }
  /** Fails when more was requested than the budget allows. */
  assertWithin(): void {
    const made = this.made()
    // eslint-disable-next-line messages/no-hardcoded-message -- this live test harness reports an exhausted budget to the test runner
    if (!withinLiveCaps(made)) throw new Error(`Voice live budget exceeded: ${made.map(request => request.kind).join(', ')}`)
  }
  redact(text: string): string {
    for (const key of this.keys) if (key) text = text.split(key).join('[REDACTED]')
    return text
  }
}
