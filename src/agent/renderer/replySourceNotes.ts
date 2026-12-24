import { englishT } from '../../shared/i18n'
// =============================================================================
// Notes for a pasted source (Smart Agent Replies): the lines added to its
// context block so Pi can act on it straight away — how to open it, what it
// must ask for before changing it, and whether it is gone.
// =============================================================================

import type { ContextEnvelope } from '../../shared/contextCapture'
import { livesInPanel, openWith } from '../../shared/contextOpenHints'
import { useBoardStore } from '../../renderer/kanban/boardStore'
import { useMapStore } from '../../renderer/map/mapStore'
import { resolvePanelById } from '../../renderer/lib/workspace/panelReveal'

type Membership = { id: string; owner: string; created_by: string; visibility: 'private' | 'workspace'; participants: string[] }

function accessNote(kind: 'board' | 'map', record: Membership | undefined, actorId: string): string | null {
  if (!record || record.owner === actorId || record.created_by === actorId || record.participants.includes(actorId)) return null
  const ask = `${kind}_join {"${kind}":"${record.id}","narrative":"<why you need it>"}`
  return record.visibility === 'workspace'
    ? `To change it: you are not a member of this ${kind} yet. Ask with ${ask} and wait for approval first. Reading is allowed.`
    : `Access: this ${kind} is private and you are not a member. Ask with ${ask} and wait for approval before reading or changing it.`
}

export function sourceNotes(envelope: ContextEnvelope, actorId: string): string[] {
  const notes: string[] = []
  const panel = envelope.rendering.panel
  const workspaceId = envelope.path[0]?.id ?? ''
  if (livesInPanel(envelope) && panel && !resolvePanelById(panel.id)) {
    notes.push(englishT('agent:replySourceNotes.closedSource'))
    return notes
  }
  const open = openWith(envelope)
  notes.push(open ? englishT('agent:replySourceNotes.openWith', { tool: String(open) }) : englishT('agent:replySourceNotes.noTool'))
  const levelId = (kind: string) => envelope.path.find((level) => level.kind === kind)?.id ?? null
  if (panel?.type === 'kanban') {
    const boardId = levelId('board')
    const board = useBoardStore.getState().workspaces[workspaceId]?.boards.find((snapshot) => snapshot.board.id === boardId)?.board
    const note = accessNote('board', board, actorId)
    if (note) notes.push(note)
  } else if (panel?.type === 'map') {
    const mapId = levelId('map')
    const map = mapId ? useMapStore.getState().workspaces[workspaceId]?.maps[mapId]?.map : undefined
    const note = accessNote('map', map, actorId)
    if (note) notes.push(note)
  } else if (panel?.type === 'terminal') {
    notes.push(englishT('agent:replySourceNotes.terminalOwnership'))
  } else if (panel?.type === 'browser') {
    notes.push(englishT('agent:replySourceNotes.browserOwnership', { id: String(panel.id) }))
  }
  if (open) notes.push(englishT('agent:replySourceNotes.noToolGuidance'))
  return notes
}
