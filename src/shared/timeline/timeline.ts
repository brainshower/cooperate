export interface TimelineEntry {
  id: string
  start: number
  startEntryId: string
  startedAt: number
  label: string
}

export type Intent = 'answer' | 'develop' | 'introduce' | 'change' | 'event'

export interface ChatTimelineFile {
  v: 1
  chatId: string
  entries: TimelineEntry[]
  summaries: Record<number, { summary: string; intent: Intent }>
  sentThrough: number
  judgedThrough: number
  combinedThrough: number
  failures: { count: number; reason?: 'no-key' | 'model-gone' | 'unreachable' | 'no-answer'; at?: number }
}

export function emptyTimeline(chatId: string): ChatTimelineFile {
  return {
    v: 1, chatId, entries: [], summaries: {},
    sentThrough: 0, judgedThrough: 0, combinedThrough: 0, failures: { count: 0 },
  }
}

export interface TimelineTurn {
  n: number
  entryId: string
  timestamp: number
  user: string
  reply: string
}

export function timelineTurns(rows: readonly { entryId: string; timestamp: number; role: string; text: string }[]) {
  const turns: TimelineTurn[] = []
  let current: TimelineTurn | undefined
  for (const { entryId, timestamp, role, text } of rows) {
    if (role === 'user') {
      current = undefined
      if (!text.trim()) continue
      current = { entryId, timestamp, n: turns.length + 1, user: text, reply: '' }
      turns.push(current)
    } else if (role === 'assistant' && current && text.trim()) current.reply = text
  }
  return turns
}

export function truncateTimeline(file: ChatTimelineFile, keptCount: number): ChatTimelineFile {
  if (file.v !== 1 || file.sentThrough <= keptCount) return file
  return {
    ...file,
    entries: file.entries.filter(e => e.start <= keptCount),
    summaries: Object.fromEntries(Object.entries(file.summaries).filter(([n]) => Number(n) <= keptCount)),
    sentThrough: keptCount,
    judgedThrough: Math.min(keptCount, file.judgedThrough),
    combinedThrough: Math.min(keptCount, file.combinedThrough),
  }
}
