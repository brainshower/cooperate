// Video Support — the transcript parser (Requirements REQ-012, Spec §7.2).
//
// One pure module turns every recognized transcript format into one cue list.
// It imports nothing from the renderer, Electron or Node, so main (search),
// the renderer (captions, context) and tests share it. DOCX text extraction
// happens in the caller; this module sees only the extracted text.
//
// Parsing never throws (INV-06): anything it can't read comes back as
// `{ ok: false, reason }`.
import { formatMediaTime } from './time'

export type TranscriptFormat = 'vtt' | 'srt' | 'json' | 'txt' | 'md' | 'docx-text'

export interface Cue {
  index: number
  start: number
  end?: number
  speaker?: string
  text: string
  /** 1-based line in the source text where the cue begins (VTT/SRT: the timing line). */
  line?: number
}

export type TranscriptReason =
  | 'empty' | 'not-transcript' | 'too-few-timestamps' | 'clock-times'
  | 'failed-coverage' | 'ambiguous' | 'unreadable' | 'outside-workspace'

export type ParseResult = { ok: true; cues: Cue[]; sparse: boolean } | { ok: false; reason: TranscriptReason }

export interface ResolvedTranscript {
  path: string
  format: TranscriptFormat
  cues: Cue[]
  sparse: boolean
  chosen: boolean
}

/** A cue as the app methods return it (REQ-016 AC1). */
export interface CueOut {
  index: number
  start: number
  startLabel: string
  end?: number
  speaker?: string
  text: string
  line?: number
}

/** `cue` with its start label; labels use h:mm:ss when `duration` is 1 h or more. */
export function cueOut(cue: Cue, duration: number): CueOut {
  return {
    index: cue.index,
    start: cue.start,
    startLabel: formatMediaTime(cue.start, duration),
    ...(cue.end !== undefined ? { end: cue.end } : {}),
    ...(cue.speaker ? { speaker: cue.speaker } : {}),
    text: cue.text,
    ...(cue.line !== undefined ? { line: cue.line } : {}),
  }
}

/** One search hit: a ~30 s window of cues (REQ-016 AC3). */
export interface TranscriptHit {
  start: number
  startLabel: string
  end: number
  speakers: string[]
  snippet: string
  score: number
  firstCueIndex: number
  firstLine?: number
  before?: CueOut
  after?: CueOut
}

/** File extensions that may hold a transcript, in rule-1 preference order (REQ-013). */
export const TRANSCRIPT_EXTENSIONS = ['.vtt', '.srt', '.json', '.txt', '.md', '.docx'] as const

/** The parser format for a transcript file, from its extension. */
export function transcriptFormatFor(filePath: string): TranscriptFormat | null {
  const dot = filePath.lastIndexOf('.')
  const ext = dot < 0 ? '' : filePath.slice(dot).toLowerCase()
  switch (ext) {
    case '.vtt': return 'vtt'
    case '.srt': return 'srt'
    case '.json': return 'json'
    case '.txt': return 'txt'
    case '.md': case '.markdown': return 'md'
    case '.docx': return 'docx-text'
    default: return null
  }
}

/** A gap longer than this between cue starts counts toward "sparse" (REQ-009 AC4). */
const SPARSE_GAP_S = 60
/** A first timestamp past this reads as a clock time when values climb (REQ-012 AC6). */
const CLOCK_START_S = 6 * 3600
const MIN_TIMESTAMPS = 3
const SPEAKER_MAX = 60

export function parseTranscript(text: string, format: TranscriptFormat): ParseResult {
  try {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'empty' }
    if (looksBinary(text)) return { ok: false, reason: 'not-transcript' }
    const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
    let cues: Cue[] | TranscriptReason
    switch (format) {
      case 'vtt': case 'srt': cues = parseCueBlocks(body); break
      case 'json': cues = parseWhisperJson(body); break
      default: cues = parseTimedLines(body, format !== 'docx-text')
    }
    if (typeof cues === 'string') return { ok: false, reason: cues }
    return finish(cues)
  } catch {
    return { ok: false, reason: 'not-transcript' }
  }
}

/** True when more than half of the gaps between consecutive cue starts exceed 60 s. */
export function isSparse(cues: readonly Cue[]): boolean {
  if (cues.length < 2) return false
  let long = 0
  for (let i = 1; i < cues.length; i++) if (cues[i].start - cues[i - 1].start > SPARSE_GAP_S) long++
  return long > (cues.length - 1) / 2
}

/** The cue spoken at `time`: the last cue with start ≤ time (REQ-029 AC3). */
export function cueAt(cues: readonly Cue[], time: number): Cue | null {
  let lo = 0
  let hi = cues.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].start <= time) { found = mid; lo = mid + 1 } else hi = mid - 1
  }
  return found < 0 ? null : cues[found]
}

/** The cue a caption strip shows at `time`: one whose [start, end) holds it,
 *  where a cue with no end runs to the next cue's start (REQ-008 AC2). */
export function captionCueAt(cues: readonly Cue[], time: number): Cue | null {
  const cue = cueAt(cues, time)
  if (!cue) return null
  const end = cue.end ?? cues[cue.index + 1]?.start ?? Number.POSITIVE_INFINITY
  return time < end ? cue : null
}

// --- Shared -----------------------------------------------------------------

function finish(raw: Cue[]): ParseResult {
  if (raw.length === 0) return { ok: false, reason: 'not-transcript' }
  if (raw.length < MIN_TIMESTAMPS) return { ok: false, reason: 'too-few-timestamps' }
  if (raw[0].start > CLOCK_START_S && climbs(raw)) return { ok: false, reason: 'clock-times' }
  const cues = raw.map((cue, index) => ({ ...cue, index }))
  return { ok: true, cues, sparse: isSparse(cues) }
}

function climbs(cues: readonly Cue[]): boolean {
  for (let i = 1; i < cues.length; i++) if (cues[i].start < cues[i - 1].start) return false
  return true
}

function looksBinary(text: string): boolean {
  const sample = text.slice(0, 4096)
  let control = 0
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i)
    if (code === 0) return true
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) control++
    if (code === 0xfffd) control++
  }
  return control > sample.length * 0.05
}

/** `hh:mm:ss.mmm`, `mm:ss.mmm`, `hh:mm:ss`, `mm:ss`, with `.` or `,` before the fraction. */
function parseClock(value: string): number | null {
  const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(value.trim())
  if (!match) return null
  const [, h, m, s, frac] = match
  const minutes = Number(m)
  const seconds = Number(s)
  if (seconds >= 60 || (h !== undefined && minutes >= 60)) return null
  const fraction = frac ? Number(frac) / 10 ** frac.length : 0
  return (h ? Number(h) * 3600 : 0) + minutes * 60 + seconds + fraction
}

/** Split a leading `Name: ` off cue text: up to 60 characters, no colon before it. */
function splitSpeaker(text: string): { speaker?: string; text: string } {
  const colon = text.indexOf(':')
  if (colon <= 0 || colon > SPEAKER_MAX) return { text }
  if (text[colon + 1] !== ' ') return { text }
  const name = text.slice(0, colon).trim()
  // A name holds no digits-only clock and no sentence punctuation.
  if (!name || /[.!?"“”]/.test(name) || /^\d+$/.test(name)) return { text }
  const rest = text.slice(colon + 1).trim()
  return rest ? { speaker: name, text: rest } : { text }
}

// --- VTT / SRT --------------------------------------------------------------

const TIMING = /^\s*((?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)(?:\s.*)?$/

function cleanCueText(lines: string[]): { speaker?: string; text: string } {
  let speaker: string | undefined
  const parts = lines.map((line) => {
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(line)
    if (voice && !speaker) speaker = voice[1].trim()
    return line
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
      .trim()
  }).filter(Boolean)
  const text = parts.join(' ').replace(/\s+/g, ' ').trim()
  if (speaker) return { speaker, text }
  return splitSpeaker(text)
}

function parseCueBlocks(text: string): Cue[] {
  const lines = text.split(/\r\n|\r|\n/)
  const cues: Cue[] = []
  let current: { start: number; end?: number; line: number; lines: string[] } | null = null
  let inCue = false
  const flush = () => {
    if (!current) return
    const { speaker, text: body } = cleanCueText(current.lines)
    if (body) cues.push({ index: cues.length, start: current.start, ...(current.end !== undefined ? { end: current.end } : {}), ...(speaker ? { speaker } : {}), text: body, line: current.line })
    current = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) { inCue = false; continue }
    const timing = TIMING.exec(line)
    if (timing) {
      const start = parseClock(timing[1])
      const end = parseClock(timing[2])
      if (start !== null) {
        flush()
        current = { start, ...(end !== null && end > start ? { end } : {}), line: i + 1, lines: [] }
        inCue = true
        continue
      }
    }
    if (line.includes('-->')) {
      // A malformed timing line: its text folds into the previous cue.
      inCue = current !== null
      continue
    }
    if (inCue && current) current.lines.push(line)
  }
  flush()
  return cues
}

// --- Whisper JSON -----------------------------------------------------------

function parseWhisperJson(text: string): Cue[] | TranscriptReason {
  let data: unknown
  try { data = JSON.parse(text) } catch { return 'not-transcript' }
  const segments = data && typeof data === 'object' && !Array.isArray(data) ? (data as { segments?: unknown }).segments : undefined
  if (!Array.isArray(segments)) return 'not-transcript'
  const valid = segments.every(s => s && typeof s === 'object' && typeof (s as Record<string, unknown>).start === 'number'
    && typeof (s as Record<string, unknown>).end === 'number' && typeof (s as Record<string, unknown>).text === 'string')
  if (!valid) return 'not-transcript'
  const lines = text.includes('\n') ? segmentLines(text) : null
  const cues: Cue[] = []
  segments.forEach((raw, i) => {
    const s = raw as { start: number; end: number; text: string; speaker?: unknown }
    const body = s.text.replace(/\s+/g, ' ').trim()
    if (!body) return
    cues.push({
      index: cues.length, start: s.start, ...(s.end > s.start ? { end: s.end } : {}),
      ...(typeof s.speaker === 'string' && s.speaker.trim() ? { speaker: s.speaker.trim() } : {}),
      text: body, ...(lines && lines[i] ? { line: lines[i] } : {}),
    })
  })
  return cues
}

/** The 1-based line where each object of the top-level `segments` array opens. */
function segmentLines(text: string): number[] {
  const key = text.indexOf('"segments"')
  if (key < 0) return []
  const open = text.indexOf('[', key)
  if (open < 0) return []
  const out: number[] = []
  let line = 1
  for (let i = 0; i < open; i++) if (text.charCodeAt(i) === 10) line++
  let depth = 0
  let inString = false
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n') { line++; continue }
    if (inString) {
      if (ch === '\\') i++
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '[' || ch === '{') {
      if (ch === '{' && depth === 1) out.push(line)
      depth++
    } else if (ch === ']' || ch === '}') {
      depth--
      if (depth === 0) break
    }
  }
  return out
}

// --- TXT / MD / DOCX text ---------------------------------------------------

const TS = '(\\d{1,3}:\\d{2}:\\d{2}(?:[.,]\\d{1,3})?|\\d{1,2}:\\d{2}(?:[.,]\\d{1,3})?)'
const BRACKETED = new RegExp(`^[\\[(]${TS}[\\])]\\s*(.*)$`)
const LEADING = new RegExp(`^${TS}(?:\\s+(.*))?$`)
const TRAILING = new RegExp(`^(.{1,${SPEAKER_MAX}}?)[\\s:|\\-–—]+${TS}$`)
const CLOCK_SUFFIX = new RegExp(`${TS}\\s*[AaPp]\\.?[Mm]\\b`, 'g')

/** Markdown decoration around a line: list markers, quotes, headings, emphasis. */
function stripDecoration(line: string): string {
  return line
    .replace(/^\s*(?:[-*+>]|#{1,6})\s+/, '')
    .replace(/\*\*|__/g, '')
    .trim()
}

function parseTimedLines(text: string, withLines: boolean): Cue[] | TranscriptReason {
  const lines = text.split(/\r\n|\r|\n/)
  const amPm = text.match(CLOCK_SUFFIX)
  if (amPm && amPm.length >= MIN_TIMESTAMPS) return 'clock-times'
  const cues: Cue[] = []
  let current: Cue | null = null
  const push = () => {
    if (!current) return
    current.text = current.text.replace(/\s+/g, ' ').trim()
    if (current.text || current.speaker) cues.push(current)
    current = null
  }
  const start = (time: number, lineNo: number, speaker: string | undefined, body: string) => {
    push()
    const split = speaker === undefined ? splitSpeaker(body.trim()) : { speaker, text: body.trim() }
    current = { index: cues.length, start: time, ...(split.speaker ? { speaker: split.speaker } : {}), text: split.text, ...(withLines ? { line: lineNo } : {}) }
  }
  for (let i = 0; i < lines.length; i++) {
    const line = stripDecoration(lines[i])
    if (!line) continue
    let match = BRACKETED.exec(line)
    if (match) {
      const time = parseClock(match[1])
      if (time !== null) { start(time, i + 1, undefined, match[2] ?? ''); continue }
    }
    match = LEADING.exec(line)
    if (match) {
      const time = parseClock(match[1])
      if (time !== null) { start(time, i + 1, undefined, (match[2] ?? '').replace(/^[-–—|]\s*/, '')); continue }
    }
    match = TRAILING.exec(line)
    if (match && !/\d{1,2}:\d{2}/.test(match[1])) {
      const time = parseClock(match[2])
      const name = match[1].trim().replace(/[:\-–—|]+$/, '').trim()
      if (time !== null && name) { start(time, i + 1, name, ''); continue }
    }
    // Untimed text joins the cue before it; text before the first cue is a header.
    if (current) (current as Cue).text += ` ${line}`
  }
  push()
  return cues
}
