// Video Support — searching a transcript (Requirements REQ-016 AC3–6).
//
// The renderer resolves the transcript (it owns matching and the chosen file)
// and sends its cues with the file's signature; this module indexes them as
// ~30 s windows that overlap by half, searches with the shared BM25 section
// index, and caches the index per transcript path until the file changes.
import { cueOut, type Cue, type TranscriptHit } from '../../shared/media/transcript'

export type { TranscriptHit }
import { formatMediaTime } from '../../shared/media/time'
import { SectionIndex, type IndexSection } from '../search/sectionIndex'

export const WINDOW_S = 30
export const MAX_CACHED_TRANSCRIPTS = 16
export const DEFAULT_LIMIT = 5
export const MAX_LIMIT = 20

export interface TranscriptWindow {
  start: number
  end: number
  speakers: string[]
  firstCueIndex: number
  lastCueIndex: number
  firstLine?: number
}

/** Windows of consecutive cues starting within ~30 s, one every ~15 s. */
export function buildWindows(cues: readonly Cue[], windowS = WINDOW_S): TranscriptWindow[] {
  if (!cues.length) return []
  const step = windowS / 2
  const windows: TranscriptWindow[] = []
  let lastKey = ''
  let first = 0
  for (let from = cues[0].start; first < cues.length; from += step) {
    while (first < cues.length && cues[first].start < from) first++
    if (first >= cues.length) break
    // Skip silent stretches: start the next window at the next cue.
    if (cues[first].start >= from + step) from = cues[first].start
    let last = first
    while (last + 1 < cues.length && cues[last + 1].start < from + windowS) last++
    const key = `${first}:${last}`
    if (key === lastKey) continue
    lastKey = key
    const speakers: string[] = []
    for (let i = first; i <= last; i++) {
      const speaker = cues[i].speaker
      if (speaker && !speakers.includes(speaker)) speakers.push(speaker)
    }
    const lastCue = cues[last]
    windows.push({
      start: cues[first].start,
      end: lastCue.end ?? cues[last + 1]?.start ?? lastCue.start,
      speakers,
      firstCueIndex: first,
      lastCueIndex: last,
      ...(cues[first].line !== undefined ? { firstLine: cues[first].line } : {}),
    })
    if (last === cues.length - 1) break
  }
  return windows
}

const speakerGroup = (speaker: string) => `speaker:${speaker.toLowerCase()}`

interface Indexed {
  signature: string
  cues: Cue[]
  windows: TranscriptWindow[]
  index: SectionIndex
}

function buildIndex(cues: Cue[], signature: string): Indexed {
  const windows = buildWindows(cues)
  const sections: IndexSection[] = []
  windows.forEach((window, w) => {
    const all: string[] = []
    const bySpeaker = new Map<string, string[]>()
    for (let i = window.firstCueIndex; i <= window.lastCueIndex; i++) {
      const cue = cues[i]
      all.push(cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text)
      if (cue.speaker) bySpeaker.set(cue.speaker, [...(bySpeaker.get(cue.speaker) ?? []), cue.text])
    }
    sections.push({ key: String(w), label: '', text: all.join('\n'), order: window.start })
    for (const [speaker, texts] of bySpeaker) {
      sections.push({ key: `${w}|${speaker}`, label: '', text: texts.join('\n'), order: window.start, group: speakerGroup(speaker) })
    }
  })
  return { signature, cues, windows, index: new SectionIndex(sections) }
}

export interface TranscriptSearchRequest {
  /** The transcript file; the cache key. */
  path: string
  /** The file's modified time and size: a change rebuilds the index. */
  mtimeMs: number
  size: number
  cues: Cue[]
  query: string
  speaker?: string
  limit?: number
  /** The recording's duration, for label style (h:mm:ss at 1 h or more). */
  duration?: number
}

export class TranscriptSearchCache {
  private readonly entries = new Map<string, Indexed>()
  constructor(private readonly max = MAX_CACHED_TRANSCRIPTS) {}

  /** How many transcripts are indexed (for tests). */
  get size(): number { return this.entries.size }

  private indexFor(request: TranscriptSearchRequest): Indexed {
    const signature = `${request.mtimeMs}:${request.size}`
    const cached = this.entries.get(request.path)
    if (cached && cached.signature === signature) {
      // Most recently used goes to the back.
      this.entries.delete(request.path)
      this.entries.set(request.path, cached)
      return cached
    }
    cached?.index.close()
    this.entries.delete(request.path)
    const built = buildIndex(request.cues, signature)
    this.entries.set(request.path, built)
    while (this.entries.size > this.max) {
      const [oldest, entry] = this.entries.entries().next().value as [string, Indexed]
      entry.index.close()
      this.entries.delete(oldest)
    }
    return built
  }

  search(request: TranscriptSearchRequest): TranscriptHit[] {
    const { cues, windows, index } = this.indexFor(request)
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(request.limit ?? DEFAULT_LIMIT)))
    const duration = request.duration && Number.isFinite(request.duration) ? request.duration : (cues[cues.length - 1]?.end ?? cues[cues.length - 1]?.start ?? 0)
    const speaker = request.speaker?.trim()
    const hits = index.search(request.query, { limit, ...(speaker ? { group: speakerGroup(speaker) } : {}) })
    return hits.map((hit) => {
      const window = windows[Number(hit.key.split('|')[0])]
      const before = cues[window.firstCueIndex - 1]
      const after = cues[window.lastCueIndex + 1]
      return {
        start: window.start,
        startLabel: formatMediaTime(window.start, duration),
        end: window.end,
        speakers: window.speakers,
        snippet: hit.snippet,
        score: hit.score,
        firstCueIndex: window.firstCueIndex,
        ...(window.firstLine !== undefined ? { firstLine: window.firstLine } : {}),
        ...(before ? { before: cueOut(before, duration) } : {}),
        ...(after ? { after: cueOut(after, duration) } : {}),
      }
    })
  }

  close(): void {
    for (const entry of this.entries.values()) entry.index.close()
    this.entries.clear()
  }
}
