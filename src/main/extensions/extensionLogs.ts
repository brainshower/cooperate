import { englishT } from '../../shared/i18n'
// =============================================================================
// What an extension's panels and server reported (Extensions Requirements
// REQ-027): console warnings and errors, failed loads, crashes and server
// output. Kept in memory per extension, across panel reloads, until the app
// quits; the oldest entries go first. `extension logs` reads it.
// =============================================================================

import { EXTENSION_LOGS_LIMIT } from '../../shared/extensionCommands'
import { refusal, type DataRefusal, type ExtensionLogEntry } from '../../shared/extensionData'

export const EXTENSION_LOG_KEPT = 500

export interface ExtensionServerStatus { state: string; exitCode?: number }
export interface ExtensionLogsResult { entries: ExtensionLogEntry[]; server: ExtensionServerStatus | null }
type ExtensionLogObserver = (extensionId: string, entry: ExtensionLogEntry, exitCode?: number | null) => void

export function createExtensionLogs(now: () => Date = () => new Date()) {
  const byExtension = new Map<string, ExtensionLogEntry[]>()
  const lastExit = new Map<string, number>()
  const observers = new Set<ExtensionLogObserver>()

  function record(extensionId: string, entry: Omit<ExtensionLogEntry, 'at'> & { at?: string }, exitCode?: number | null): void {
    const entries = byExtension.get(extensionId) ?? []
    byExtension.set(extensionId, entries)
    // No two entries of an extension carry the same time, and none is earlier than the one before:
    // a reader that asks for what came after an entry's time misses nothing and repeats nothing.
    const given = entry.at === undefined ? Number.NaN : Date.parse(entry.at)
    const last = entries.length > 0 ? Date.parse(entries.at(-1)!.at) : Number.NEGATIVE_INFINITY
    const at = Math.max(Number.isNaN(given) ? now().getTime() : given, last + 1)
    const row = { ...entry, at: new Date(at).toISOString() }
    entries.push(row)
    if (entries.length > EXTENSION_LOG_KEPT) entries.splice(0, entries.length - EXTENSION_LOG_KEPT)
    for (const observer of observers) {
      try { observer(extensionId, row, exitCode) } catch { /* Observers cannot disrupt extension logs. */ }
    }
  }

  return {
    record,
    subscribe(observer: ExtensionLogObserver): () => void {
      observers.add(observer)
      return () => { observers.delete(observer) }
    },
    /** One chunk of a server's stdout or stderr: a line each. */
    recordServerOutput(extensionId: string, chunk: string): void {
      for (const line of chunk.split(/\r?\n/)) if (line.trim()) record(extensionId, { source: { kind: 'server' }, level: 'output', message: line.trimEnd() })
    },
    recordServerExit(extensionId: string, code: number | null, signal: string | null): void {
      if (code !== null) lastExit.set(extensionId, code)
      record(extensionId, { source: { kind: 'server' }, level: 'exit', message: englishT('extensions:serverLogs.exitCode', { code: String(code ?? 'null'), suffix: String(signal ? `, signal ${signal}` : '') }) }, code)
    },
    /** `cate.extension.logs`: newest last. Without `since`, the newest `limit` entries. With it, the
     *  first `limit` entries after that time: asking again with the last entry's time reads on, so
     *  everything kept (REQ-027.3) can be read, 200 at a time. `server` is the state of the
     *  extension's server, or null when it has none. */
    logs(extensionId: string, args: { since?: unknown; limit?: unknown }, serverState: string | null): ExtensionLogsResult | DataRefusal {
      const asked = args.limit === undefined ? EXTENSION_LOGS_LIMIT.default : args.limit
      if (typeof asked !== 'number' || !Number.isInteger(asked) || asked < 1) return refusal('bad-args', englishT('extensions:serverLogs.limitRange', { limit: String(EXTENSION_LOGS_LIMIT.max) }))
      // More than the most is the most, as the data commands read their limit (§7.6).
      const limit = Math.min(asked, EXTENSION_LOGS_LIMIT.max)
      let since = Number.NEGATIVE_INFINITY
      if (args.since !== undefined) {
        since = typeof args.since === 'string' ? Date.parse(args.since) : Number.NaN
        if (Number.isNaN(since)) return refusal('bad-args', englishT('extensions:serverLogs.sinceTime'))
      }
      const after = (byExtension.get(extensionId) ?? []).filter(entry => Date.parse(entry.at) > since)
      const entries = args.since === undefined ? after.slice(-limit) : after.slice(0, limit)
      const exitCode = lastExit.get(extensionId)
      return { entries, server: serverState === null ? null : { state: serverState, ...(exitCode !== undefined && serverState !== 'running' ? { exitCode } : {}) } }
    },
    /** Everything kept for an extension, oldest first. */
    kept(extensionId: string): readonly ExtensionLogEntry[] { return byExtension.get(extensionId) ?? [] },
    clear(extensionId?: string): void { if (extensionId) { byExtension.delete(extensionId); lastExit.delete(extensionId) } else { byExtension.clear(); lastExit.clear() } },
  }
}

/** The server manager's states, in the words `extension logs` uses. */
export function serverStateWord(state: string | null): string | null {
  if (state === null) return null
  if (state === 'READY' || state === 'GRACE') return 'running'
  if (state === 'SPAWNING') return 'starting'
  if (state === 'CRASHED' || state === 'ERROR') return 'crashed'
  return 'stopped'
}

export const extensionLogs = createExtensionLogs()
