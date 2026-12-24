import { englishT } from '../../shared/i18n'
// =============================================================================
// Sending an artifact's changes back (Requirements REQ-029, §7.3). Send writes
// what changed to `changes.json` in the artifact's folder and wakes the creator
// chat with a release brief, the way board and map releases do
// (nodes/release.ts). It never touches the artifact file (INV-02).
// =============================================================================

import fs from 'fs/promises'
import path from 'path'
import { jsonPatch, type ArtifactChanges, type JsonPatchOperation } from '../../shared/artifactDelta'
import { withReleaseBriefMarker } from '../../shared/releaseBriefMarker'
import type { ArtifactSendFailureCode, ArtifactSendResult } from '../../shared/artifacts'

export const ARTIFACT_CHANGES_FILE = 'changes.json'

/** `changes.json` as written: the §7.3 shape, plus `delivery: "pending"` from
 *  the moment it is written until the brief has reached the chat. A pending
 *  file also keeps `delivered`: what the last Send that did reach the chat
 *  sent (null when none did), which is what the agent is given if this one
 *  never arrives. */
type ChangesFile = ArtifactChanges & { delivery?: 'pending'; delivered?: ArtifactChanges | null }

export interface ArtifactBriefInput { id: string; label: string; actor: string; at: string; note?: string | null }

/** The §7.3 release brief. */
export function composeArtifactBrief(input: ArtifactBriefInput): string {
  const line = (label: string, value: string) => `${`${label}:`.padEnd(10)}${value}`
  const note = input.note?.trim().replace(/[\r\n]+/g, ' ')
  return [
    'review-released', line('artifact', `${input.id}  (${input.label})`), line('by', input.actor), line('at', input.at),
    ...(note ? [line('note', note)] : []),
    line('next', `artifact_changes({ artifact: ${JSON.stringify(input.id)} })`),
  ].join('\n')
}

function changesOf(value: unknown): ArtifactChanges | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const file = value as Record<string, unknown>
  if (typeof file.sentAt !== 'string' || !Array.isArray(file.delta) || !('baseline' in file)) return null
  return { sentAt: file.sentAt, note: typeof file.note === 'string' ? file.note : null, baseline: file.baseline, delta: file.delta as JsonPatchOperation[] }
}

async function readChangesFile(folder: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(folder, ARTIFACT_CHANGES_FILE), 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch { return null }
}

/** What the user last sent to the agent, or null when nothing was (or the file
 *  is unreadable). Changes whose Send did not reach the chat (no chat running,
 *  the delivery failed, or the user discarded them afterwards) are not what
 *  the user sent: the last delivered changes are returned instead. While a
 *  Send is on its way, its own changes are returned, as the agent it woke
 *  will ask for them. */
export async function readArtifactChanges(folder: string): Promise<ArtifactChanges | null> {
  const file = await readChangesFile(folder)
  if (!file) return null
  if (file.delivery === 'pending' && !inFlight.has(folder)) return changesOf(file.delivered)
  return changesOf(file)
}

export interface ArtifactReleaseDependencies {
  /** Whether the chat's session is running: a brief to a chat without one would be dropped unread. */
  hasSession(actorId: string): boolean | Promise<boolean>
  /** Steers a working session, otherwise prompts it (`codingManager.wakeActor`). */
  wakeActor(actorId: string, text: string): Promise<void>
}

export interface ArtifactReleaseInput {
  /** The artifact's folder, absolute (scratch or kept). */
  folder: string
  id: string
  label: string
  /** Actor id of the creator chat. */
  creatorChat: string | null
  /** Who sent: the human's actor id. */
  actor: string
  baseline: unknown
  /** The data as it is now; the delta is worked out here. */
  data: unknown
  note?: string | null
  clock?: () => number
}

export type ArtifactReleaseFailureCode = ArtifactSendFailureCode
export type ArtifactReleaseResult = ArtifactSendResult

const inFlight = new Map<string, Promise<ArtifactReleaseResult>>()

/** Send, once: a second press while one send is on its way joins it, so the
 *  chat gets one brief. */
export function sendArtifactChanges(input: ArtifactReleaseInput, deps: ArtifactReleaseDependencies): Promise<ArtifactReleaseResult> {
  const running = inFlight.get(input.folder)
  if (running) return running
  const send = release(input, deps).finally(() => { if (inFlight.get(input.folder) === send) inFlight.delete(input.folder) })
  inFlight.set(input.folder, send)
  return send
}

async function release(input: ArtifactReleaseInput, deps: ArtifactReleaseDependencies): Promise<ArtifactReleaseResult> {
  const fail = (code: ArtifactReleaseFailureCode, error: unknown): ArtifactReleaseResult => ({ ok: false, code, message: error instanceof Error ? error.message : String(error) })
  const delta = jsonPatch(input.baseline, input.data)
  if (!delta.length) return fail('no-changes', englishT('panels:artifactRelease.noChanges'))
  const sentAt = new Date((input.clock ?? Date.now)()).toISOString()
  const note = input.note?.trim() || null
  const changes: ArtifactChanges = { sentAt, note, baseline: input.baseline, delta }
  const file = path.join(input.folder, ARTIFACT_CHANGES_FILE)
  const write = async (content: ChangesFile) => {
    // Written beside and renamed, so the agent never reads half a file.
    const partial = `${file}.${process.pid}.tmp`
    try { await fs.writeFile(partial, `${JSON.stringify(content, null, 2)}\n`, 'utf8'); await fs.rename(partial, file) }
    catch (error) { await fs.rm(partial, { force: true }).catch(() => undefined); throw error }
  }
  // Marked pending first, like a board release: a brief that does not arrive
  // leaves the mark, and the user's next Send carries the same changes again.
  // What was delivered before is kept beside them until this one arrives.
  const before = await readChangesFile(input.folder)
  const delivered = before?.delivery === 'pending' ? changesOf(before.delivered) : changesOf(before)
  try { await write({ ...changes, delivery: 'pending', delivered }) } catch (error) { return fail('write-failed', error) }
  if (!input.creatorChat || !await deps.hasSession(input.creatorChat)) return fail('no-chat', englishT('panels:artifactRelease.chatUnavailable'))
  try {
    await deps.wakeActor(input.creatorChat, withReleaseBriefMarker('artifact', input.id, composeArtifactBrief({ id: input.id, label: input.label, actor: input.actor, at: sentAt, note })))
  } catch (error) { return fail('delivery-failed', error) }
  // The brief is with the agent; a failed tidy-up of the mark must not undo that.
  await write(changes).catch(() => undefined)
  return { ok: true, sentAt }
}
