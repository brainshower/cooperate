// Who closed a panel, for `panel.close` (harness review 2026-12-16, cluster 5). Each path that
// knows the closer notes it just before the panel leaves; the panel journal takes the note when
// it sees the panel gone. The notes are the journal's own: the stores other features keep (the
// overview's close marks, the panel write history) are emptied by removal listeners that run
// before the journal looks. A close no path noted is recorded as `unknown`, never guessed.

export type PanelCloser = { by: 'person' | 'agent' | 'app' | 'unknown'; actor?: string }

const NOTE_MS = 30_000
const notes = new Map<string, { closer: PanelCloser; at: number }>()

export function notePanelCloser(panelId: string, closer: PanelCloser, now = Date.now()): void {
  for (const [id, note] of notes) if (now - note.at > NOTE_MS) notes.delete(id)
  notes.set(panelId, { closer, at: now })
}

/** The closer an API caller is: an agent (with its actor id) or the person; nothing for an
 *  extension or a caller with no actor, whose close stays unknown. */
export function noteCallerClose(panelId: string, caller: { kind: string; id: string } | undefined): void {
  if (caller?.kind === 'agent') notePanelCloser(panelId, { by: 'agent', actor: caller.id })
  else if (caller?.kind === 'human') notePanelCloser(panelId, { by: 'person' })
}

export function forgetPanelCloser(panelId: string): void {
  notes.delete(panelId)
}

/** The noted closer of a panel that just left; else CoOperate when its workspace is no longer
 *  open (it went with the workspace), else unknown. */
export function takePanelCloser(panelId: string, workspaceOpen: boolean, now = Date.now()): PanelCloser {
  const note = notes.get(panelId)
  notes.delete(panelId)
  if (note && now - note.at <= NOTE_MS) return note.closer
  return { by: workspaceOpen ? 'unknown' : 'app' }
}
