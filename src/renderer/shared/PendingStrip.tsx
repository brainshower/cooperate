import { useCallback, useEffect, useRef, useState } from 'react'
import Caret from './Caret'
import DockResizeHandle from '../docking/DockResizeHandle'
import PanelButton from './PanelButton'
import type { ChangeVerb, HandoffBatch } from '../../shared/handoff'
import type { AppKey } from '../../shared/i18n'
import { useT } from '../i18n'

const verbs = ['commented', 'moved', 'added', 'edited', 'archived', 'linked'] as const
// Resource keys per verb: the counted summary hint and the breakdown row label.
const hintKeys: Record<ChangeVerb, AppKey> = {
  commented: 'boards:shared.pendingStrip.hint.commented',
  moved: 'boards:shared.pendingStrip.hint.moved',
  added: 'boards:shared.pendingStrip.hint.added',
  edited: 'boards:shared.pendingStrip.hint.edited',
  archived: 'boards:shared.pendingStrip.hint.archived',
  linked: 'boards:shared.pendingStrip.hint.linked',
}
const verbKeys: Record<ChangeVerb, AppKey> = {
  commented: 'boards:shared.pendingStrip.verb.commented',
  moved: 'boards:shared.pendingStrip.verb.moved',
  added: 'boards:shared.pendingStrip.verb.added',
  edited: 'boards:shared.pendingStrip.verb.edited',
  archived: 'boards:shared.pendingStrip.verb.archived',
  linked: 'boards:shared.pendingStrip.verb.linked',
}
export type HandoffDirection = 'incoming' | 'outgoing' | 'both' | null
export function handoffDirection(handoff: { outgoing?: HandoffBatch; incoming?: HandoffBatch } | undefined, id: string): HandoffDirection {
  const touches = (batch?: HandoffBatch) => !!(batch?.items.some(item => item.id === id) || batch?.sectionMarks?.[id]?.length)
  const outgoing = touches(handoff?.outgoing), incoming = touches(handoff?.incoming)
  return incoming ? outgoing ? 'both' : 'incoming' : outgoing ? 'outgoing' : null
}
export function handoffTouches(handoff: { outgoing?: HandoffBatch; incoming?: HandoffBatch } | undefined, id: string): boolean {
  return handoffDirection(handoff, id) !== null
}

export function handoffSections(handoff: { outgoing?: HandoffBatch; incoming?: HandoffBatch } | undefined, id: string): string[] {
  return [...new Set([handoff?.outgoing, handoff?.incoming].flatMap(batch => [...(batch?.sectionMarks?.[id] ?? []), ...(batch?.items.filter(item => item.id === id).flatMap(item => item.sections ?? (item.verb === 'commented' ? ['comments'] : item.verb === 'linked' ? ['related'] : item.verb === 'edited' ? ['body'] : ['state'])) ?? [])]))]
}

type HandoffStripProps = {
  accent?: string; outgoing?: HandoffBatch; incoming?: HandoffBatch
  actorName: (id: string) => string
  onReview: (id: string) => void
  onRelease: (note?: string) => void
  onSeen: (cursor: string) => void
  onDismiss?: (cursor: string) => Promise<boolean>
}
/** The reduced strip an artifact viewer shows (Artifacts Build Spec C-19): the
 *  summary and Release → note → Send, with no count, hint, Review, caret or
 *  breakdown. The owner decides when it shows, and holds Send (`sending`)
 *  until its send returns; the note stays put so a failed send can be retried,
 *  and `error` (why the last send failed) stays until the owner clears it. */
type SummaryStripProps = { accent?: string; summary: string; sending?: boolean; error?: string; onRelease: (note?: string) => void; onDismiss?: () => Promise<boolean> }
const NO_BATCH: HandoffBatch = { id: '', actor: '', cursor: '', count: 0, items: [] }
const nothing = () => {}

export default function PendingStrip(props: HandoffStripProps | SummaryStripProps) {
  if ('summary' in props) return <BatchStrip accent={props.accent} batch={NO_BATCH} direction="outgoing" summary={props.summary} sending={props.sending} error={props.error} actorName={String} onReview={nothing} onRelease={props.onRelease} onSeen={nothing} onDismiss={props.onDismiss} />
  // eslint-disable-next-line i18next/no-literal-string -- direction IDs
  return <>{(['outgoing', 'incoming'] as const).map(direction => {
    const batch = props[direction]
    return batch && batch.count > 0 ? <BatchStrip key={`${direction}:${batch.id}:${batch.cursor}`} {...props} batch={batch} direction={direction} /> : null
  })}</>
}
function BatchStrip({ accent = 'var(--panel-kanban)', batch, direction, summary, sending, error, actorName, onReview, onRelease, onSeen, onDismiss }: {
  accent?: string; batch: HandoffBatch; direction: 'outgoing' | 'incoming'; actorName: (id: string) => string
  onReview: (id: string) => void; onRelease: (note?: string) => void; onSeen: (cursor: string) => void
  onDismiss?: HandoffStripProps['onDismiss']
  summary?: string; sending?: boolean; error?: string
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const [height, setHeight] = useState<number | null>(null)
  const [panelHeight, setPanelHeight] = useState(600)
  const [releasing, setReleasing] = useState(false)
  const [dismissing, setDismissing] = useState(false)
  const [note, setNote] = useState('')
  const [reviewIndex, setReviewIndex] = useState(0)
  const strip = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const ids = [...new Set(batch.items.map(item => item.id))]
  const send = useCallback(() => {
    if (sending || dismissing) return
    onRelease(note.trim() || undefined)
    if (summary === undefined) { setNote(''); setReleasing(false) }
  }, [note, onRelease, sending, dismissing, summary])
  async function dismiss() {
    if (!onDismiss || sending || dismissing) return
    setDismissing(true)
    try {
      if (await onDismiss(batch.cursor)) {
        setReleasing(false)
        setNote('')
      }
    } finally {
      setDismissing(false)
    }
  }
  useEffect(() => { if (releasing) input.current?.focus() }, [releasing])
  useEffect(() => {
    if (direction !== 'outgoing') return
    const panel = strip.current?.closest('section')
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation()
        if (dismissing) return
        if (releasing) send(); else setReleasing(true)
      }
    }
    panel?.addEventListener('keydown', shortcut, true)
    return () => panel?.removeEventListener('keydown', shortcut, true)
  }, [direction, releasing, send, dismissing])
  useEffect(() => {
    const panel = strip.current?.closest('section')
    if (!panel) return
    const measure = () => setPanelHeight(panel.clientHeight || 600)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [])
  const collapsedHeight = 44
  const maxHeight = Math.max(collapsedHeight, panelHeight * 0.6)
  const openHeight = Math.max(collapsedHeight, Math.min(height ?? panelHeight / 3, maxHeight))
  function review() {
    const id = ids[reviewIndex]
    if (id) onReview(id)
    if (reviewIndex + 1 >= ids.length) {
      if (direction === 'incoming') onSeen(batch.cursor)
      setReviewIndex(0)
    } else setReviewIndex(reviewIndex + 1)
  }
  const hint = verbs.map(verb => { const count = batch.items.filter(item => item.verb === verb).length; return count ? t(hintKeys[verb], { count }) : '' }).filter(Boolean).join(', ')
  return <div ref={strip} data-pending-strip={direction} style={expanded ? { height: openHeight, maxHeight } : undefined} className="relative min-h-0 shrink-0 flex flex-col gap-[9px] border-t border-subtle bg-surface-1 px-[13px] py-[10px] text-[11px] text-secondary">
    {expanded && <div data-pending-resize aria-label={t('boards:shared.pendingStrip.resize')} className="absolute inset-x-0 top-0" onMouseDown={event => event.stopPropagation()}><DockResizeHandle direction="vertical" onResize={delta => {
      const element = strip.current!
      const scale = element.getBoundingClientRect().height / (element.offsetHeight || element.getBoundingClientRect().height || 1)
      setHeight(value => Math.max(collapsedHeight, Math.min((value ?? openHeight) - delta / scale, maxHeight)))
    }} /></div>}
    <div data-pending-summary className="flex min-w-0 shrink-0 items-center gap-2">
      {summary === undefined && <span className="flex w-[9px] shrink-0 justify-center"><button aria-label={direction === 'outgoing' ? (expanded ? t('boards:shared.pendingStrip.collapseOutgoing') : t('boards:shared.pendingStrip.expandOutgoing')) : (expanded ? t('boards:shared.pendingStrip.collapseIncoming') : t('boards:shared.pendingStrip.expandIncoming'))} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Caret size={9} direction={expanded ? 'down' : 'right'} /></button></span>}
      <span className="min-w-0 flex-1 truncate text-[11px] text-primary">{summary !== undefined ? summary : <>{direction === 'outgoing' ? t('boards:shared.pendingStrip.summary.outgoing', { count: batch.count, actor: actorName(batch.actor) }) : t('boards:shared.pendingStrip.summary.incoming', { count: batch.count, actor: actorName(batch.actor) })}<span className="text-[10px] text-muted"> · {hint}</span></>}</span>
      {summary === undefined && <PanelButton accent={accent} variant="secondary" onClick={review}>{t('boards:shared.pendingStrip.review')}</PanelButton>}
      {direction === 'outgoing' && onDismiss && <PanelButton accent={accent} variant="secondary" title={t('boards:shared.pendingStrip.dismissTooltip')} disabled={sending || dismissing || undefined} onClick={dismiss}>{t('boards:shared.pendingStrip.dismiss')}</PanelButton>}
      {direction === 'outgoing' ? <PanelButton accent={accent} variant="primary" disabled={sending || dismissing || undefined} onClick={() => releasing ? send() : setReleasing(true)}>{releasing ? t('boards:shared.pendingStrip.send') : t('boards:shared.pendingStrip.release')}</PanelButton> : <PanelButton accent={accent} variant="primary" style={{ background: 'var(--surface-4)', color: 'var(--text-primary)' }} onClick={() => onSeen(batch.cursor)}>{t('boards:shared.pendingStrip.markSeen')}</PanelButton>}
    </div>
    {error && <div role="alert" data-pending-error className="select-text text-[10.5px] leading-[1.5] text-status-failed">{error}</div>}
    {/* A key scope of its own: Escape here closes the draft and nothing else, also in a panel that is not one itself (an artifact viewer). */}
    {releasing && <div data-panel-key-scope className="flex items-center gap-[8px]"><input ref={input} aria-label={t('boards:shared.pendingStrip.note.label')} placeholder={t('boards:shared.pendingStrip.note.placeholder')} className="h-[28px] min-w-0 flex-1 rounded-[6px] border border-subtle bg-surface-0 px-[10px] py-0 text-[10.5px] outline-none" style={{ caretColor: accent }} onFocus={event => { event.currentTarget.style.borderColor = accent }} onBlur={event => { event.currentTarget.style.borderColor = 'var(--border-subtle)' }} value={note} onChange={event => setNote(event.target.value)} onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation()
        if (event.key === 'Enter') send()
        else { setReleasing(false); setNote(''); strip.current?.closest<HTMLElement>('section')?.focus() }
      }
      // eslint-disable-next-line i18next/no-literal-string -- keycap glyphs
    }} /><kbd className="whitespace-nowrap font-mono text-[10px] text-muted">⌘⇧⏎</kbd></div>}
    {expanded && <div data-pending-breakdown className="min-h-0 flex-1 overflow-y-auto" style={{ maxHeight: Math.max(0, openHeight - collapsedHeight) }}>{[...batch.items].reverse().map((item, index) =>
      <button type="button" key={`${item.id}:${index}`} data-pending-verb={item.verb} data-pending-change={item.id} onClick={() => onReview(item.id)} className="flex w-full min-w-0 items-baseline gap-[8px] whitespace-nowrap py-[2px] text-left hover:bg-surface-2"><span className="w-[9px] shrink-0" /><span className="shrink-0 text-[9px] tracking-[0.03em]" style={{ width: accent.includes('map') ? 62 : 66, color: direction === 'outgoing' ? 'var(--text-muted)' : accent }}>{verbKeys[item.verb] ? t(verbKeys[item.verb]) : item.verb}</span><span className="min-w-0 truncate text-[10.5px] leading-[1.5] text-secondary" title={item.title}>{item.title}</span></button>
    )}</div>}
  </div>
}
