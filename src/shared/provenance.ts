export type ReadSource =
  | { kind: 'web'; url: string; title: string }
  | { kind: 'file'; path: string }
  | { kind: 'search'; query: string; results: { url: string; title: string }[] }
  | { kind: 'tool'; server: string; action: string; resultId?: string | number }
  | { kind: 'workspace'; panel: string }
  | { kind: 'workspace'; items: { kind: string; id: string }[] }

export interface ReadRecord {
  v: 1
  type: 'used'
  id: string
  at: string
  source: ReadSource
  agent: string
  activity: { tool: string; toolCallId: string; entryId: string; turn: string; model: string }
  chat: { id: string; transcript: string; link: string; private: boolean }
}

export interface ReadFilter {
  chat?: string
  from?: string
  to?: string
  source?: Partial<ReadSource>
}
export type ProvenanceRequest = { list: ReadFilter } | { append: ReadRecord }
