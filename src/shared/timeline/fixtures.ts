import { emptyTimeline, timelineTurns } from './index'

export const turns = timelineTurns(Array.from({ length: 400 }, (_, i) => ({
  entryId: 'id' + (i + 1), timestamp: i * 60000, role: 'user', text: 'question ' + (i + 1),
})))

export function answer(end: number, starts: number[], first = 1) {
  return JSON.stringify({
    last_label: 'renamed',
    messages: turns.slice(first - 1, end).map(({ n }) => ({
      id: 'U' + n, summary: 'summary ' + n, intent: starts.includes(n) ? 'introduce' : 'develop',
    })),
    parts: starts.map(n => ({ start: 'U' + n, label: 'topic ' + n })),
  })
}

export function fileWith(count: number, width = 6) {
  const file = emptyTimeline('chat')
  file.entries = Array.from({ length: count }, (_, i) => {
    const start = i * width + 1
    return { start, startedAt: turns[start - 1].timestamp, startEntryId: 'id' + start, id: String(start), label: 'old ' + start }
  })
  file.sentThrough = file.judgedThrough = count * width
  for (let n = 1; n <= file.sentThrough; n++) file.summaries[n] = { summary: 'summary ' + n, intent: 'develop' }
  return file
}
