import { useEffect, useRef, useState } from 'react'
import type { EventMessage } from '../../../shared/chatEvents'
import type { CodingMessage } from '../codingStore'
import { useT } from '../../../renderer/i18n'
import { formatTokenCount } from '../../../shared/agentFormat'
import { SnapshotCard } from './SnapshotCard'

type SnapshotMessage = EventMessage & { event: Extract<EventMessage['event'], { kind: 'snapshot' }> }
const legacy = (row: CodingMessage): row is SnapshotMessage => row.type === 'event' && row.event.kind === 'snapshot' && row.event.trigger === 'final' && !row.event.ending
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return JSON.stringify(value.map(item => canonical(item)))
  if (value && typeof value === 'object') return JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]))
  return JSON.stringify(value) ?? ''
}
const signature = (row: SnapshotMessage) => canonical({ stats: row.event.stats, tree: row.event.tree, outcome: row.event.outcome })

/** Compare adjacent raw rows, before any rendering filters or activity grouping. */
export function groupLegacySnapshots(messages: CodingMessage[]) {
  const groups = new Map<string, SnapshotMessage[]>(), folded = new Set<string>()
  let run: SnapshotMessage[] = []
  const flush = () => {
    if (run.length > 1) {
      groups.set(run[0].id, run)
      run.slice(1).forEach(row => folded.add(row.id))
    }
    run = []
  }
  for (const row of messages) {
    if (!legacy(row)) { flush(); continue }
    if (run.length && signature(run[0]) !== signature(row)) flush()
    run.push(row)
  }
  flush()
  return { groups, folded }
}

export function LegacySnapshotGroup({ messages }: { messages: SnapshotMessage[] }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    const reveal = () => setExpanded(true)
    element?.addEventListener('cate-activity-reveal', reveal)
    return () => element?.removeEventListener('cate-activity-reveal', reveal)
  }, [])
  const first = messages[0].event, last = messages[messages.length - 1].event
  return <div ref={ref} data-legacy-snapshot-group className="rounded-xl border border-dashed border-subtle p-3" data-testid="legacy-snapshot-group">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="text-left text-xs text-muted focus-visible:outline">
      <span>{t('overview:snapshot.legacyGroup.title', { count: messages.length })}</span>
      <span className="block font-mono">{t('overview:snapshot.summary.tokensTotal', { tokens: formatTokenCount(last.stats.tokens?.total ?? 0) })}</span>
      <span className="block">{t('overview:snapshot.legacyGroup.range', { from: new Date(first.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }), to: new Date(last.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) })}</span>
    </button>
    <div hidden={!expanded} className="mt-3 space-y-3">
      {messages.map(row => <div key={row.id} data-message-id={row.id} data-message-role="event"><SnapshotCard event={row.event} /></div>)}
    </div>
  </div>
}
