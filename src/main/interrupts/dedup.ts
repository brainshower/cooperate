import type { Interrupt } from '../../shared/types'

export function normalise(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ').replace(/[.,;:!?'"()[\]{}]/g, '')
}

export function dedupKey(record: Pick<Interrupt, 'workspaceId' | 'surfaceId' | 'reason' | 'payload'>): string {
  const payload = record.payload
  const text = 'questions' in payload ? payload.questions.map(question => question.text).join(' ')
    : 'site' in payload ? payload.site : 'message' in payload ? payload.message
      : 'escalation' in payload ? payload.escalation.summary : 'boardName' in payload ? payload.boardName : 'mapName' in payload ? payload.mapName : 'itemName' in payload ? payload.itemName : 'extensionApproval' in payload ? payload.extensionApproval.name : 'toolApproval' in payload ? payload.toolApproval.action : 'toolQuestion' in payload ? payload.toolQuestion.service : payload.panelId
  const surface = record.reason === 'acquire' && 'site' in payload ? `site:${payload.site}`
    : record.surfaceId ?? `workspace:${record.workspaceId}`
  return JSON.stringify([record.workspaceId, surface, record.reason, normalise(text)])
}

export function canMerge(record: Interrupt): boolean {
  return record.state === 'pending' && !['notify', 'terminal-hook', 'external-tool'].includes(record.source)
    && !['human-took-over', 'stalled', 'join-request', 'comment-reply'].includes(record.reason)
}

export function mergedPeers(record: Interrupt, records: Interrupt[]): Interrupt[] {
  const root = record.mergedInto ? records.find(candidate => candidate.id === record.mergedInto) : record
  const ids = new Set(root ? [root.id, ...(root.mergedFrom ?? [])] : [])
  return records.filter(candidate => candidate.id !== record.id && ids.has(candidate.id))
}
