// Video Support — finding and validating a media file's transcript
// (Requirements REQ-013 matching, REQ-014 coverage). Pure apart from the
// injected reader, so the renderer (panels, captions, app methods) and tests
// share it.
import { mediaKindForPath } from './mediaTypes'
import { parseTranscript, transcriptFormatFor, TRANSCRIPT_EXTENSIONS, type Cue, type ParseResult, type TranscriptFormat, type TranscriptReason } from './transcript'

export interface TranscriptMatch {
  path: string
  format: TranscriptFormat
  cues: Cue[]
  sparse: boolean
}

export interface TranscriptCandidate {
  path: string
  reason: TranscriptReason
}

export type MatchResult = TranscriptMatch | { path: null; candidates: TranscriptCandidate[] }

/** Reads one candidate's text (DOCX already extracted); null when unreadable. */
export type ReadCandidate = (path: string) => Promise<string | null>

/** The coverage margin: 10% of the duration, at least 5 minutes (REQ-014 AC1). */
export function coverageMargin(duration: number): number {
  return Math.max(0.1 * duration, 300)
}

/** True when the cues cover a recording of `duration` seconds (REQ-014 AC1). */
export function coversDuration(cues: readonly Cue[], duration: number): boolean {
  if (cues.length === 0) return false
  const margin = coverageMargin(duration)
  if (cues[cues.length - 1].start < duration - margin) return false
  for (let i = 1; i < cues.length; i++) if (cues[i].start - cues[i - 1].start > margin) return false
  return true
}

/** Parse, then (unless chosen or the duration is unknown) check coverage. */
export function validateTranscript(parsed: ParseResult, duration: number | null, options: { chosen?: boolean } = {}): TranscriptReason | null {
  if (!parsed.ok) return parsed.reason
  if (options.chosen || duration === null || !Number.isFinite(duration) || duration <= 0) return null
  return coversDuration(parsed.cues, duration) ? null : 'failed-coverage'
}

function splitPath(filePath: string): { dir: string; name: string } {
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return slash < 0 ? { dir: '', name: filePath } : { dir: filePath.slice(0, slash + 1), name: filePath.slice(slash + 1) }
}

function stem(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? name : name.slice(0, dot)
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot).toLowerCase()
}

const extRank = (name: string) => (TRANSCRIPT_EXTENSIONS as readonly string[]).indexOf(extOf(name))
const isTranscriptName = (name: string) => extRank(name) >= 0

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Find `mediaPath`'s transcript among the names in its folder (REQ-013):
 * same base name, then base name plus a suffix, then the only transcript
 * beside the only media file. Every candidate must pass validation (REQ-014)
 * against `duration` (null: parse-only); a failed one falls through.
 */
export async function findTranscript(
  mediaPath: string,
  folderListing: readonly string[],
  readCandidate: ReadCandidate,
  duration: number | null,
): Promise<MatchResult> {
  const { dir, name: mediaName } = splitPath(mediaPath)
  const base = stem(mediaName).toLowerCase()
  const names = folderListing.map(entry => splitPath(entry).name).filter(Boolean)
  const transcripts = names.filter(isTranscriptName)
  const reasons = new Map<string, TranscriptReason>()
  const parsed = new Map<string, ParseResult>()

  const parse = async (name: string): Promise<ParseResult> => {
    const known = parsed.get(name)
    if (known) return known
    const format = transcriptFormatFor(name)!
    const text = await readCandidate(dir + name).catch(() => null)
    const result: ParseResult = text === null ? { ok: false, reason: 'unreadable' } : parseTranscript(text, format)
    parsed.set(name, result)
    return result
  }
  const attempt = async (name: string): Promise<TranscriptMatch | null> => {
    if (reasons.has(name)) return null
    const result = await parse(name)
    const reason = validateTranscript(result, duration)
    if (reason || !result.ok) {
      reasons.set(name, reason ?? 'not-transcript')
      return null
    }
    return { path: dir + name, format: transcriptFormatFor(name)!, cues: result.cues, sparse: result.sparse }
  }

  // (1) Same base name, in extension preference order.
  const rule1 = transcripts.filter(n => stem(n).toLowerCase() === base).sort((a, b) => extRank(a) - extRank(b))
  for (const name of rule1) {
    const found = await attempt(name)
    if (found) return found
  }

  // (2) Base name plus a transcript suffix or a language code.
  const suffix = new RegExp(`^${escape(base)}(?:[.\\- _]transcript|\\.[a-z]{2}(?:-[a-z]{2})?)$`, 'i')
  const rule2 = transcripts.filter(n => suffix.test(stem(n))).sort((a, b) => extRank(a) - extRank(b) || a.localeCompare(b))
  for (const name of rule2) {
    const found = await attempt(name)
    if (found) return found
  }

  // (3) One media file and one transcript-shaped file (one that parses).
  const mediaCount = names.filter(n => mediaKindForPath(n) !== null).length
  const shaped: string[] = []
  for (const name of transcripts) {
    if (reasons.has(name)) continue
    const result = await parse(name)
    if (result.ok) shaped.push(name)
    else reasons.set(name, result.reason)
  }
  if (mediaCount === 1 && shaped.length === 1) {
    const found = await attempt(shaped[0])
    if (found) return found
  } else {
    for (const name of shaped) reasons.set(name, 'ambiguous')
  }

  // (4) None.
  return {
    path: null,
    candidates: transcripts.map(name => ({ path: dir + name, reason: reasons.get(name) ?? 'not-transcript' })),
  }
}
