export const JOURNAL_RUN_METHOD = 'journal.run'
export const JOURNAL_LOCATION_METHOD = 'journal.location'

export interface JournalRunRequest {
  command: string
  folders: string[]
  filters: Record<string, string | boolean | string[]>
}

export type JournalRunDecision = 'not-asked' | 'allow-once' | 'allow-turn' | 'turn-allowed' | 'declined' | 'skipped' | 'withdrawn'

export function journalRunAllowed(approval: JournalRunDecision): boolean {
  return approval === 'not-asked' || approval === 'allow-once' || approval === 'allow-turn' || approval === 'turn-allowed'
}

export function isJournalRunRequest(input: unknown): input is JournalRunRequest {
  if (!input || typeof input !== 'object') return false
  const { command, folders, filters } = input as Partial<JournalRunRequest>
  return typeof command === 'string' && ['summary', 'findings', 'show', 'around'].includes(command)
    && Array.isArray(folders) && folders.every(folder => typeof folder === 'string')
    && !!filters && typeof filters === 'object' && !Array.isArray(filters)
    && Object.values(filters).every(value => typeof value === 'string' || typeof value === 'boolean'
      || (Array.isArray(value) && value.every(item => typeof item === 'string')))
}
