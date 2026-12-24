import * as prompt from '../i18n/locales/en/timeline'
import { CAP, COMBINE_EVERY, COMBINE_MAX, CONTEXT_MESSAGES, EVERY, MIN } from './limits'
import type { ChatTimelineFile, TimelineEntry, TimelineTurn } from './timeline'

type Ask = (prompt: string, step: 'update' | 'combine') => Promise<string>
export class InvalidTimelineAnswer extends Error {}

const isEvent = (text: string) => /^\s*<cate-[a-z-]+/.test(text)
const plain = (text: string) => text.replace(/```[\s\S]*?```/g, ' ')
  .replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[*_#>|]+/g, ' ').replace(/\s+/g, ' ').trim()

export function render(turns: TimelineTurn[]) {
  return turns.map(({ n, timestamp, user, reply }) => {
    const time = new Date(timestamp).toISOString().slice(0, 16).replace('T', ' ')
    const role = isEvent(user) ? prompt.event : prompt.person
    return `U${n} [${time}] ${role}: ${plain(user).slice(0, 700)}\nA${n} ${prompt.agent}: ${plain(reply || prompt.noReply).slice(0, 450)}`
  }).join('\n\n')
}

// Track top-level objects only, ignoring braces inside quoted strings.
function lastObject(text: string): Record<string, unknown> {
  let depth = 0, start = 0, quoted = false
  let answer: Record<string, unknown> | undefined
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted && ch === '\\') { i++; continue }
    if (depth && ch === '"') quoted = !quoted
    if (quoted) continue
    if (ch === '{' && depth++ === 0) start = i
    if (ch === '}' && depth && --depth === 0) {
      try { answer = JSON.parse(text.slice(start, i + 1)) } catch { /* prose */ }
    }
  }
  if (!answer) throw new InvalidTimelineAnswer()
  return answer
}

const numberOf = (id: unknown) => typeof id === 'string' && /^U[1-9]\d*$/.test(id) ? Number(id.slice(1)) : NaN
const line = (text: unknown) => typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : ''

function parts(value: unknown) {
  if (!Array.isArray(value)) throw new InvalidTimelineAnswer()
  return value.map(part => ({ start: numberOf(part?.start), label: line(part?.label) }))
}

function summariesFor(file: ChatTimelineFile, start: number, until: number) {
  const summaries = []
  for (let n = start; n < until; n++) summaries.push({ id: 'U' + n, summary: file.summaries[n].summary })
  return summaries
}

export function absorb(anchor: TimelineEntry, proposed: TimelineEntry[], end: number) {
  const kept = [anchor]
  const sorted = proposed.sort((a, b) => a.start - b.start)
  for (const [i, entry] of sorted.entries()) {
    if (entry.start - kept[kept.length - 1].start < MIN) continue
    const next = sorted[i + 1]?.start ?? end + 1
    if (next - entry.start >= MIN) kept.push(entry)
    else if (i === sorted.length - 1) return { kept, judgedThrough: entry.start - 1 }
  }
  return { kept, judgedThrough: end }
}

/** One batch. The delivery path owns serialization, persistence and retry timing. */
export async function advanceTimeline(file: ChatTimelineFile, turns: TimelineTurn[], ask: Ask): Promise<ChatTimelineFile> {
  const end = file.sentThrough + EVERY
  if (file.v !== 1 || turns.length < end) return file
  const last = file.entries.at(-1)
  const start = last?.start ?? 1
  const contextStart = Math.max(start - 1, file.judgedThrough - CONTEXT_MESSAGES)
  const request = prompt.dtsPrompt({
    last: last && { start: 'U' + start, label: last.label },
    lastSize: end - start + 1,
    lastSummaries: summariesFor(file, start, contextStart + 1),
    context: render(turns.slice(contextStart, file.judgedThrough)),
    messages: render(turns.slice(file.judgedThrough, end)),
  })
  const answer = lastObject(await ask(request, 'update'))
  if (!Array.isArray(answer.messages)) throw new InvalidTimelineAnswer()
  const summaries = { ...file.summaries }
  for (const message of answer.messages) {
    const n = numberOf(message?.id)
    if (!(n > contextStart && n <= end)) continue
    const intent = isEvent(turns[n - 1].user) ? 'event' : message.intent
    const summary = line(message.summary)
    if (!summary || !['answer','develop','introduce','change','event'].includes(intent)) throw new InvalidTimelineAnswer()
    summaries[n] = { ...summaries[n], summary, intent }
  }
  for (let n = file.sentThrough + 1; n <= end; n++) {
    if (!summaries[n]) throw new InvalidTimelineAnswer()
  }

  const proposed: TimelineEntry[] = []
  let anchor = last && { ...last, label: line(answer.last_label) || last.label }
  for (const { start: n, label } of parts(answer.parts)) {
    if (!(n > contextStart && n <= end) || !label) continue
    const { entryId, timestamp } = turns[n - 1]
    const entry = { start: n, label, id: entryId, startEntryId: entryId, startedAt: timestamp }
    if (!last && n === 1) anchor = entry
    else if (n > start && ['introduce','change'].includes(summaries[n].intent)) proposed.push(entry)
  }
  if (last && proposed.some(part => part.label.toLowerCase() === anchor?.label.toLowerCase())) anchor = last
  if (!anchor) throw new InvalidTimelineAnswer()
  const { kept, judgedThrough } = absorb(anchor, proposed, end)
  const entries = [...file.entries.slice(0, -1), ...kept]
  const next = { ...file, entries, summaries, judgedThrough, sentThrough: end, failures: { count: 0 } }
  return end - file.combinedThrough >= COMBINE_EVERY || entries.length > CAP ? combine(next, ask) : next
}

function joined(file: ChatTimelineFile, answer: string) {
  const proposals = parts(lastObject(answer).parts)
  const { entries, sentThrough } = file
  if (proposals[0]?.start !== 1) return entries
  const result: TimelineEntry[] = []
  for (const [i, { start, label }] of proposals.entries()) {
    const old = entries.findIndex(e => e.start === start)
    const next = proposals[i + 1]?.start ?? sentThrough + 1
    if (old < 0 || next <= start) return entries
    const unchanged = next === (entries[old + 1]?.start ?? sentThrough + 1)
    if (!unchanged && (next - start > COMBINE_MAX || !label)) return entries
    result.push(unchanged ? entries[old] : { ...entries[old], label })
  }
  return result
}

export async function combine(file: ChatTimelineFile, ask: Ask): Promise<ChatTimelineFile> {
  const { entries, sentThrough } = file
  const request = prompt.combinePrompt(entries.map(({ start, label }, i) => {
    const next = entries[i + 1]?.start ?? sentThrough + 1
    return { start: 'U' + start, label, size: next - start, summaries: summariesFor(file, start, next) }
  }))
  let result = entries
  try { result = joined(file, await ask(request, 'combine')) } catch { /* Still enforce the cap. */ }
  const capped = result.slice()
  // Prefer the shortest adjacent pair, oldest on ties, retaining the first id.
  while (capped.length > CAP) {
    let best = 0, smallest = Infinity
    for (let i = 0; i < capped.length - 1; i++) {
      const size = (capped[i + 2]?.start ?? sentThrough + 1) - capped[i].start
      if (size < smallest) { best = i; smallest = size }
    }
    const first = capped[best]
    const label = first.label + ' / ' + capped[best + 1].label
    capped.splice(best, 2, { ...first, label })
  }
  return { ...file, entries: capped, combinedThrough: sentThrough }
}
