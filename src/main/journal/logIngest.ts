import { format } from 'node:util'
import log from '../logger'
import { optimizationCaptureActive, recordJournalEvent } from './captureRuntime'
import type { JournalInput } from './envelope'
import { exceptionRecord } from './errorRecord'
import { journalHostOnlyText } from './browserHost'
import { rememberReverseRuntimeFailure } from './runtimeEvents'
import { recentIpcCalls } from '../stallEvidence'
import { countedHandler } from './ipcCounting'
import { workCounts } from './workCounters'

// Stack frames name code locations, not pages; every other line is free text
// that may carry a page address (REQ-028).
function hostOnlyStack(stack: string | undefined): string | undefined {
  return stack?.split('\n').map(line => /^\s+at /.test(line) ? line : journalHostOnlyText(line)).join('\n')
}

export function recordUnhandledError(where: 'main' | 'renderer', error: unknown): void {
  if (!optimizationCaptureActive()) return
  try {
    const { message, stack } = exceptionRecord(error)
    recordJournalEvent({ kind: 'app.unhandled', data: { where, message: journalHostOnlyText(message), stack: hostOnlyStack(stack) } })
  } catch { /* Error capture must not interfere with process error handling. */ }
}

export function journalIpcHandler<Args extends unknown[], Result>(channel: string, handler: (...args: Args) => Result) {
  // Calls, bytes and time per channel, for storms of repeated work (REQ-073).
  const listener = countedHandler(workCounts, channel, handler)
  return async (...args: Args): Promise<Awaited<Result>> => {
    // The rolling list a stall is explained from (REQ-069): the channel and its times, while capture is on.
    const call = optimizationCaptureActive() ? recentIpcCalls.begin(channel) : -1
    try { return await listener(...args) }
    catch (failure) {
      if (optimizationCaptureActive()) {
        try {
          recordJournalEvent({ kind: 'app.ipc.fail', data: { channel, error: exceptionRecord(failure).message } })
        } catch { /* Preserve the original error for the sender. */ }
      }
      throw failure
    } finally {
      if (call >= 0) recentIpcCalls.end(call)
    }
  }
}

export function registerJournalLogIngest(): void {
  log.hooks.push((message, _transport, transportName) => {
    if (transportName !== 'file' || !optimizationCaptureActive() ||
        (message.level !== 'warn' && message.level !== 'error') ||
        // A stall stays in the app's log: a long one is recorded as app.stall instead (REQ-069 AC3).
        String(message.data[0]).startsWith('[journal]') || String(message.data[0]).startsWith('[stall]')) return message
    try {
      const exception = message.data.find(value => value instanceof Error)
      recordJournalEvent({
        kind: message.level === 'warn' ? 'log.warn' : 'log.error',
        srcTs: message.date.toISOString(),
        data: { message: journalHostOnlyText(format(...message.data)), stack: hostOnlyStack(exception?.stack) }
      })
    } catch { /* Logging must continue when a journal record is invalid. */ }
    return message
  })
}


/** An update failure (REQ-028): an address in the updater's message keeps only its host, as
 *  main.log lines do, so a release feed's path and query never reach the journal. */
export function updateFailureEvent(message: string): JournalInput {
  return { kind: 'app.update.error', data: { error: journalHostOnlyText(message) } }
}

/** The reverse endpoint's `app.internal` (REQ-055 AC3). When the handler failed because a daemon
 *  request failed, the daemon's record is also kept for the agent tool that made the call
 *  (REQ-053 AC7), which `AgentJournal` joins by this reference. */
export function reverseEndpointFailureEvent(scope: { ws: string; panel?: string }, reference: string, err: unknown): JournalInput {
  rememberReverseRuntimeFailure(reference, err)
  const exception = exceptionRecord(err)
  return { ...scope, kind: 'app.internal',
    data: { where: 'reverse-endpoint', message: exception.message, error: { code: 'internal', layer: 'host', reference, exception } } }
}
