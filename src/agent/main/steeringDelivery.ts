import { agentMessageText } from '../../shared/agentMessages'
import type { SteeringDeliveryStatus } from '../../shared/types'
import { AgentFailure } from '../../shared/agentErrorMessage'

interface Entry { text: string; messageId?: string; consumed?: boolean }

/** Cate-local correlation. Pi's protocol has no client message IDs. */
export class SteeringDelivery {
  private queue: Entry[] = []
  private removed: Entry[] = []
  private pending = new Set<string>()
  private active?: { messageId?: string; bound: boolean }
  private tail?: Promise<void>
  private ended = false

  constructor(private publish: (event: { type: 'cate_steering_delivery'; messageId: string; status: SteeringDeliveryStatus }) => void) {}

  private update(messageId: string | undefined, status: SteeringDeliveryStatus): void {
    if (!messageId || !this.pending.has(messageId)) return
    if (status !== 'sending' && status !== 'queued') this.pending.delete(messageId)
    this.publish({ type: 'cate_steering_delivery', messageId, status })
  }

  enqueue(send: () => Promise<void>, messageId?: string): Promise<void> {
    if (messageId) this.pending.add(messageId)
    const run = async (): Promise<void> => {
      if (this.ended) {
        this.update(messageId, 'failed')
        throw new AgentFailure('sessionEndedBeforeQueue')
      }
      this.active = { messageId, bound: false }
      try { await send() }
      catch (error) { this.update(messageId, 'failed'); throw error }
      finally { this.active = undefined }
    }
    // The first send starts synchronously: agent_wait must only yield after
    // the steering command has been written to Pi.
    const previous = this.tail
    let release!: () => void
    const settled = new Promise<void>(resolve => { release = resolve })
    this.tail = settled
    const result = previous ? previous.then(run) : run()
    void result.then(release, release)
    void settled.then(() => { if (this.tail === settled) this.tail = undefined })
    return result
  }

  onEvent(event: { type: string; [key: string]: unknown }): void {
    if (event.type === 'queue_update' && Array.isArray(event.steering)) {
      const texts = event.steering.filter((text): text is string => typeof text === 'string')
      const counts = new Map<string, number>()
      for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1)
      const oldCounts = new Map<string, number>()
      for (const entry of this.queue) oldCounts.set(entry.text, (oldCounts.get(entry.text) ?? 0) + 1)
      const removeCounts = new Map([...oldCounts].map(([text, count]) => [text, Math.max(0, count - (counts.get(text) ?? 0))]))
      const retained: Entry[] = []
      for (const entry of this.queue) {
        const remove = removeCounts.get(entry.text) ?? 0
        if (remove) { this.removed.push(entry); removeCounts.set(entry.text, remove - 1) }
        else retained.push(entry)
      }
      this.queue = texts.map(text => {
        const index = retained.findIndex(entry => entry.text === text)
        if (index >= 0) return retained.splice(index, 1)[0]
        const messageId = this.active && !this.active.bound ? this.active.messageId : undefined
        if (this.active) this.active.bound = true
        this.update(messageId, 'queued')
        return { text, messageId }
      })
    } else if (event.type === 'message_start' && (event.message as { role?: string })?.role === 'user') {
      const text = agentMessageText(event.message)
      const index = this.removed.findIndex(entry => entry.text.trim() === text)
      if (index >= 0) this.update(this.removed.splice(index, 1)[0].messageId, 'delivered')
      else if (!text) {
        // Pi 0.85.1 does not remove empty text from its display queue when
        // delivering an image-only steer. The user event is still evidence.
        const entry = this.queue.find(candidate => !candidate.text.trim() && !candidate.consumed)
        if (entry) { entry.consumed = true; this.update(entry.messageId, 'delivered') }
      }
    }
  }

  cancel(texts: string[]): void {
    for (const text of texts) {
      const index = this.removed.findIndex(entry => entry.text === text)
      if (index >= 0) this.update(this.removed.splice(index, 1)[0].messageId, 'cancelled')
    }
  }

  /** Order clear_queue after any enqueue already submitted by Cate. */
  async stop<T extends { steering: string[] }>(clear: () => Promise<T>): Promise<T> {
    let result!: T
    await this.enqueue(async () => {
      result = await clear()
      this.cancel(result.steering)
    })
    return result
  }

  fail(): void {
    this.ended = true
    for (const id of this.pending) this.update(id, 'failed')
    this.queue = []
    this.removed = []
  }
}
