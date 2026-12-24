// Video Support — which transcript a media file uses (Requirements REQ-013,
// REQ-014, REQ-015).
//
// A chosen transcript (by the user or the agent, saved in workspace.json)
// always wins and skips the coverage check. Otherwise automatic matching runs
// over the media file's folder. Panels (captions), the app methods and the
// moment context all resolve through here, so they agree on the file.
import { useAppStore } from '../stores/appStore'
import { resolveWorkspacePath } from '../lib/workspace/workspacePath'
import { parseTranscript, transcriptFormatFor, type ResolvedTranscript, type TranscriptReason } from '../../shared/media/transcript'
import { findTranscript, type TranscriptCandidate } from '../../shared/media/transcriptMatch'

export type TranscriptResolution =
  | { ok: true; transcript: ResolvedTranscript; signature: TranscriptSignature }
  | { ok: false; candidates: TranscriptCandidate[]; chosen?: { path: string; reason: TranscriptReason } }

/** Stands in for the file's modified time and size in main's search cache:
 *  the text's length and a hash of it. */
export interface TranscriptSignature { mtimeMs: number; size: number }

export interface TranscriptResolveDeps {
  readText(workspaceId: string, path: string): Promise<string>
  readBinary(workspaceId: string, path: string): Promise<ArrayBuffer>
  listFolder(workspaceId: string, dir: string): Promise<string[]>
  exists(workspaceId: string, path: string): Promise<boolean>
  extractDocx(bytes: ArrayBuffer): Promise<string>
}

export const defaultTranscriptDeps: TranscriptResolveDeps = {
  readText: (workspaceId, path) => window.electronAPI.fsReadFile(path, workspaceId),
  readBinary: (workspaceId, path) => window.electronAPI.fsReadBinary(path, workspaceId),
  listFolder: async (workspaceId, dir) => (await window.electronAPI.fsReadDir(dir, workspaceId)).filter(n => !n.isDirectory).map(n => n.name),
  exists: async (workspaceId, path) => {
    try { return (await window.electronAPI.fsStat(path, workspaceId)).isFile } catch { return false }
  },
  extractDocx: async (bytes) => {
    const mammoth = await import('mammoth')
    return (await mammoth.extractRawText({ arrayBuffer: bytes })).value
  },
}

function hashText(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return hash >>> 0
}

const dirOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')))

/** A transcript file's text: DOCX goes through mammoth's raw text. Null when unreadable. */
export async function readTranscriptText(workspaceId: string, path: string, deps: TranscriptResolveDeps = defaultTranscriptDeps): Promise<string | null> {
  try {
    if (transcriptFormatFor(path) === 'docx-text') return await deps.extractDocx(await deps.readBinary(workspaceId, path))
    return await deps.readText(workspaceId, path)
  } catch {
    return null
  }
}

/** Parse one transcript file (no coverage check). */
export async function loadTranscriptFile(
  workspaceId: string, path: string, chosen: boolean, deps: TranscriptResolveDeps = defaultTranscriptDeps,
): Promise<{ ok: true; transcript: ResolvedTranscript; signature: TranscriptSignature } | { ok: false; reason: TranscriptReason }> {
  const format = transcriptFormatFor(path)
  if (!format) return { ok: false, reason: 'not-transcript' }
  const text = await readTranscriptText(workspaceId, path, deps)
  if (text === null) return { ok: false, reason: 'unreadable' }
  const parsed = parseTranscript(text, format)
  if (!parsed.ok) return parsed
  return {
    ok: true,
    transcript: { path, format, cues: parsed.cues, sparse: parsed.sparse, chosen },
    signature: { mtimeMs: hashText(text), size: text.length },
  }
}

/** The chosen transcript for `mediaPath`, if any (absolute path). */
export function chosenTranscriptPath(workspaceId: string, mediaPath: string): string | null {
  return useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.mediaTranscripts?.[mediaPath] ?? null
}

/**
 * The transcript `mediaPath` uses. `duration` (seconds, or null when unknown)
 * feeds the coverage check of automatic matches (REQ-014).
 */
export async function resolveTranscript(
  workspaceId: string, mediaPath: string, duration: number | null, deps: TranscriptResolveDeps = defaultTranscriptDeps,
): Promise<TranscriptResolution> {
  const chosen = chosenTranscriptPath(workspaceId, mediaPath)
  if (chosen) {
    if (await deps.exists(workspaceId, chosen)) {
      const loaded = await loadTranscriptFile(workspaceId, chosen, true, deps)
      if (loaded.ok) return loaded
      return { ok: false, candidates: [], chosen: { path: chosen, reason: loaded.reason } }
    }
    // The chosen file is gone: forget it and match automatically (REQ-015 AC7).
    useAppStore.getState().setMediaTranscript(workspaceId, mediaPath, null)
  }
  const dir = dirOf(mediaPath)
  let listing: string[]
  try { listing = await deps.listFolder(workspaceId, dir) } catch { listing = [] }
  const texts = new Map<string, string>()
  const match = await findTranscript(mediaPath, listing, async (path) => {
    const text = await readTranscriptText(workspaceId, path, deps)
    if (text !== null) texts.set(path, text)
    return text
  }, duration)
  if (match.path === null) return { ok: false, candidates: match.candidates }
  const text = texts.get(match.path) ?? ''
  return {
    ok: true,
    transcript: { ...match, chosen: false },
    signature: { mtimeMs: hashText(text), size: text.length },
  }
}

/**
 * Make `transcriptPath` the transcript for `mediaPath` (REQ-015 AC4–5, AC8).
 * It must be inside the workspace and parse; coverage is not checked.
 */
export async function chooseTranscript(
  workspaceId: string, mediaPath: string, transcriptPath: string, deps: TranscriptResolveDeps = defaultTranscriptDeps,
): Promise<{ ok: true; transcript: ResolvedTranscript } | { ok: false; reason: TranscriptReason }> {
  const resolved = resolveWorkspacePath(workspaceId, transcriptPath.trim())
  if (!resolved) return { ok: false, reason: 'outside-workspace' }
  if (!(await deps.exists(workspaceId, resolved))) return { ok: false, reason: 'unreadable' }
  const loaded = await loadTranscriptFile(workspaceId, resolved, true, deps)
  if (!loaded.ok) return loaded
  useAppStore.getState().setMediaTranscript(workspaceId, mediaPath, resolved)
  notifyTranscriptChange(mediaPath)
  return { ok: true, transcript: loaded.transcript }
}

/** Forget the choice and match automatically again (REQ-015 AC6). */
export function clearChosenTranscript(workspaceId: string, mediaPath: string): void {
  useAppStore.getState().setMediaTranscript(workspaceId, mediaPath, null)
  notifyTranscriptChange(mediaPath)
}

// Panels showing a media file re-resolve when its transcript choice changes.
const listeners = new Set<(mediaPath: string) => void>()

export function onTranscriptChange(listener: (mediaPath: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function notifyTranscriptChange(mediaPath: string): void {
  for (const listener of listeners) listener(mediaPath)
}
