import type { JournalEvent } from './envelope'
import { KINDS } from "./kinds"

const FLOOD_LIMIT = 20
const FLOOD_WINDOW_MS = 10_000
const TEMPLATE_WORDS = 6
const TEMPLATE_HEAD = 160

function key(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(value)) return undefined
  return value
}

// Free text never goes into a fingerprint as written: ids, numbers, paths,
// URLs and quoted values are dropped, so the same problem with different ids
// keeps one key. Only the head of the first line is read, so the 2 KB line cut
// cannot change the key.
export function messageTemplate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const head = value.split('\n', 1)[0].slice(0, TEMPLATE_HEAD)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, ' ')
    .replace(/\b(?:about|data|blob|javascript|mailto|file|view-source):\S*/gi, ' ')
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, ' ')
    .replace(/\[redacted\]|\[unreadable\]/g, ' ')
    .replace(/(?:^|\s)~?[^\s[\]]*[\\/][^\s]*/g, ' ')
  const words = head.split(/[^A-Za-z0-9]+/)
    .filter(word => /^[A-Za-z]{1,24}$/.test(word))
    .slice(0, TEMPLATE_WORDS)
  return words.length ? words.join('-') : undefined
}

function textSubject(event: JournalEvent): string | undefined {
  const data = event.data
  if (event.kind === 'log.warn' || event.kind === 'log.error') return messageTemplate(data?.message)
  // Every stall is one problem, whatever its length or calls (REQ-069).
  if (event.kind === 'app.stall') return 'main-process'
  // Every page that stops answering is one problem, whatever its site (REQ-070).
  if (event.kind === 'browser.unresponsive') return 'page'
  if (event.kind === 'app.unhandled') {
    const name = typeof data?.stack === 'string' ? key(data.stack.match(/^([A-Za-z][A-Za-z0-9_]*)(?::|$)/)?.[1]) : undefined
    return [key(data?.where), name, messageTemplate(data?.message)].filter(Boolean).join(':') || undefined
  }
  return undefined
}

/** A name made safe for a fingerprint: path separators read as dots, anything else odd as a dash. */
function fingerprintPart(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const safe = value.replace(/[\\/]+/g, '.').replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '')
  return safe ? safe.slice(-80) : undefined
}

/** A slow frame is one problem per process and script that ran longest (REQ-072): the script's
 *  file without its build's bundle hash (`index-CYDDHqBo.js` → `index.js`), and its function. */
function slowFrameFingerprint(data: Record<string, unknown> | undefined): string {
  const process = data?.process === 'main' ? 'main' : 'window'
  const scripts = Array.isArray(data?.scripts) ? data.scripts as Array<{ file?: unknown; fn?: unknown }> : []
  const longest = scripts[0]
  const named = typeof longest?.file === 'string' ? longest.file : undefined
  const file = fingerprintPart(named && /(^|\/)(dist|assets|chunks)\//.test(named) ? named.replace(/-[A-Za-z0-9_-]{8}(\.m?js)$/, '$1') : named)
  if (!file) return `app.slowframe:${process}:unattributed`
  return `app.slowframe:${process}:${file}:${fingerprintPart(longest.fn) ?? 'anonymous'}`
}

/** Repeated work is one problem per kind of work and source (REQ-073); memory growth and a busy
 *  process one per process type (REQ-074). */
function workFingerprint(event: JournalEvent): string | undefined {
  const data = event.data
  if (event.kind === 'app.storm') {
    // A channel's namespace stays (`fs:readDir`), as app.ipc.fail keeps it.
    const name = typeof data?.name === 'string' ? data.name.replace(/[^A-Za-z0-9_.:-]+/g, '-').replace(/^[.:-]+|[.:-]+$/g, '').slice(0, 80) : ''
    return `app.storm:${key(data?.what) ?? 'unknown'}:${name || 'unknown'}`
  }
  if (event.kind === 'app.memory.growth' || event.kind === 'app.cpu.busy') return `${event.kind}:${key(data?.process) ?? 'other'}`
  return undefined
}

export function journalFingerprint(event: JournalEvent): string | undefined {
  if (event.level !== 'warn' && event.level !== 'error') return undefined
  if (event.kind === 'app.slowframe') return slowFrameFingerprint(event.data)
  const work = workFingerprint(event)
  if (work) return work
  const data = event.data
  const error = data?.error as { code?: unknown } | undefined
  const channel = event.kind === 'app.ipc.fail' && typeof data?.channel === 'string' &&
    /^[A-Za-z0-9_.:-]{1,80}$/.test(data.channel) ? data.channel : undefined
  const subject = channel ?? key(data?.tool) ?? key(data?.method) ?? key(data?.channel) ?? key(data?.process) ?? textSubject(event)
  const code = key(error?.code) ?? key(data?.code) ?? key(data?.reason)
  const suffix = [subject, code].filter(Boolean).join(':') || 'unspecified'
  return `${event.kind}:${suffix}`
}

interface Flood {
  start: number
  last: number
  seen: number
  repeats: number
  latest?: JournalEvent
}

// REQ-011 AC2: the first 20 lines of a fingerprint within 10 seconds are
// written; after that, one summary per 10 seconds carries the count, and the
// flood ends only after 10 quiet seconds.
export class JournalFloodCounter {
  private readonly flood = new Map<string, Flood>()

  take(event: JournalEvent): boolean {
    const fields: Record<string, string> = KINDS[event.kind].data
    if (!event.fp || !fields.repeats) return true
    let window = this.flood.get(event.fp)
    if (window && window.seen <= FLOOD_LIMIT && event.mono - window.start >= FLOOD_WINDOW_MS) {
      this.flood.delete(event.fp)
      window = undefined
    }
    if (!window && this.flood.size >= 2048) return true
    window ??= { start: event.mono, last: event.mono, seen: 0, repeats: 0 }
    this.flood.set(event.fp, window)
    window.last = event.mono
    if (++window.seen <= FLOOD_LIMIT) return true
    window.repeats++
    window.latest = event
    return false
  }

  drain(now: number, all = false): JournalEvent[] {
    const events: JournalEvent[] = []
    for (const [fp, window] of this.flood) {
      if (!all && now - window.start < FLOOD_WINDOW_MS) continue
      if (window.latest) events.push({ ...window.latest, data: { ...window.latest.data, repeats: window.repeats } })
      if (!all && window.seen > FLOOD_LIMIT && now - window.last < FLOOD_WINDOW_MS) {
        // Still flooding: keep suppressing, and summarise the next 10 seconds.
        window.start = now
        window.repeats = 0
        window.latest = undefined
      } else {
        this.flood.delete(fp)
      }
    }
    return events
  }
}
