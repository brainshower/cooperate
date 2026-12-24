export type ChangeVerb = 'commented' | 'moved' | 'added' | 'edited' | 'archived' | 'linked'
export interface HandoffBatch {
  id: string
  cursor: string
  count: number
  actor: string
  sectionMarks?: Record<string, string[]>
  items: Array<{ id: string; title: string; verb: ChangeVerb; sections?: string[] }>
}
export interface HandoffState { outgoing?: HandoffBatch; incoming?: HandoffBatch }
