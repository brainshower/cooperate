// Board and map activity in the Pi chat. A row says what happened to which
// card; opening it shows the card and the change, never the board or map. Rows
// that change a card sit under a header naming their board or map, and a burst
// of changes folds into one "Updated board" row.

import { createContext, useContext, useState, type ReactNode } from 'react'
import { ArrowLineUp, ArrowSquareOut, Info } from '@phosphor-icons/react'
import { ActivityRow, activityIcons } from './ActivityRow'
import type { ToolMessage } from './codingStore'
import { describeToolActivity } from '../../shared/agentActivity'
import { canvasView, changeSummary, emptyCanvasIndex, canvasVerb, type CanvasBody, type CanvasIndex, type CanvasMeta, type CanvasResource, type CanvasRow, type CanvasTarget, type CardView, type ParentRef, type Place } from './canvasActivity'
import { goToCanvasTarget, useActivityContext } from './activityNavigation'
import { QueryBar, SearchFooter, useSearchOpen } from './SearchParts'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import { dispatchBoardOperation } from '../../renderer/kanban/boardStore'
import { dispatchMapOperation } from '../../renderer/map/mapStore'
import { useT } from '../../renderer/i18n'

/** What the chat knows about boards and maps so far (built in ChatThread). */
export const CanvasIndexContext = createContext<CanvasIndex | null>(null)
const fallbackIndex = emptyCanvasIndex()
export const useCanvasIndex = () => useContext(CanvasIndexContext) ?? fallbackIndex

function useGoTo(target: CanvasTarget | undefined): (() => void) | undefined {
  const context = useActivityContext()
  if (!context || !target) return undefined
  return () => { void goToCanvasTarget(context, target).catch(() => {}) }
}

// --- Chips ------------------------------------------------------------------

/** A parent card's name: first level, "…", then the parent, when the path is needed. */
function parentLabel(parent: ParentRef, withPath: boolean): ReactNode {
  if (!withPath || !parent.path.length) return parent.title
  const head = parent.path[0]
  return <>{head} <span className="canvas-sep">›</span> {parent.path.length > 1 && <>… <span className="canvas-sep">›</span> </>}<b>{parent.title}</b></>
}

export function PlaceChip({ place, to, withPath }: { place: Place; to?: boolean; withPath?: boolean }) {
  const t = useT()
  if (place.kind === 'column') return <span className={`canvas-place${to ? ' canvas-place-to' : ''}`} data-canvas-place="column" data-tone={place.column.tone}>{place.column.name}</span>
  if (!place.parent) return <span className={`canvas-place canvas-place-top${to ? ' canvas-place-to' : ''}`} data-canvas-place="top">
    <ArrowLineUp size={12} aria-hidden="true" />{t('chat:activity.canvas.topOfMap')}
  </span>
  const full = [...place.parent.path, place.parent.title].join(' › ')
  return <span className={`canvas-place canvas-place-parent${to ? ' canvas-place-to' : ''}`} data-canvas-place="parent" title={full}>{parentLabel(place.parent, !!withPath)}</span>
}

function MetaView({ meta, onRestore }: { meta?: CanvasMeta; onRestore?: () => Promise<unknown> }) {
  const t = useT()
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle')
  if (!meta) return null
  if (meta.kind === 'text') return <>{meta.text}</>
  if (meta.kind === 'pill') return <span className="canvas-pill" data-tone={meta.tone} data-canvas-pill>{meta.text}</span>
  if (meta.kind === 'restore') {
    if (!onRestore) return null
    if (state === 'done') return <span data-canvas-restored>{t('chat:activity.canvas.restored')}</span>
    return <button type="button" className="search-act canvas-inline-act" data-canvas-restore disabled={state === 'busy'}
      onClick={() => { setState('busy'); void onRestore().then(() => setState('done'), () => setState('idle')) }}>{t('chat:activity.canvas.restore')}</button>
  }
  return <span className="canvas-meta-place">{meta.place.kind === 'parent' && meta.place.parent && <span>{t('chat:activity.canvas.under')}</span>}<PlaceChip place={meta.place} /></span>
}

// --- Bodies -----------------------------------------------------------------

function CardPreview({ card, target }: { card: CardView; target?: CanvasTarget }) {
  const t = useT()
  const go = useGoTo(target)
  const kids = [
    card.place && <PlaceChip key="place" place={card.place} />,
    card.kind === 'board' && <span key="who">{card.assignee ? card.assignee.replace(/^(?:agent|actor)[:_]/, '') : t('chat:activity.canvas.unassignedCard')}</span>,
    card.comments ? <span key="comments">{t('chat:activity.canvas.commentCount', { count: card.comments })}</span> : null,
  ].filter(Boolean)
  return <div className="canvas-card" data-canvas-card role={go ? 'button' : undefined} tabIndex={go ? 0 : undefined}
    onClick={go} onKeyDown={go ? event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); go() } } : undefined}>
    <span className="canvas-card-title" data-canvas-card-title>{card.title}</span>
    {card.description && <span className="canvas-card-desc">{card.description}</span>}
    <span className="canvas-card-meta">{kids}{go && <span className="canvas-card-jump" data-canvas-jump>{t(card.kind === 'map' ? 'chat:activity.canvas.showOnMap' : 'chat:activity.canvas.showOnBoard')}<ArrowSquareOut size={10} aria-hidden="true" /></span>}</span>
  </div>
}

function MoveBox({ body }: { body: Extract<CanvasBody, { kind: 'move' }> }) {
  const t = useT()
  const index = useCanvasIndex()
  // A parent's path shows only when its title alone could be mistaken for another card's.
  const duplicate = (place?: Place) => place?.kind === 'parent' && !!place.parent && [...index.nodes.values()].filter(node => node.title === place.parent!.title).length > 1
  if (body.to.kind === 'column') return <div className="canvas-moved" data-canvas-moved>
    <span>{t('chat:activity.canvas.movedFrom')}</span>
    {body.from && <><PlaceChip place={body.from} /><span className="canvas-arrow" aria-hidden="true">→</span></>}
    <PlaceChip place={body.to} to />
  </div>
  const fromTop = body.from?.kind === 'parent' && !body.from.parent
  const toTop = !body.to.parent
  return <div className="canvas-moved canvas-moved-stack" data-canvas-moved>
    {body.from && <><span>{fromTop ? t('chat:activity.canvas.from') : t('chat:activity.canvas.fromUnder')}</span><PlaceChip place={body.from} withPath={duplicate(body.from)} /></>}
    <span className="canvas-now">{toTop ? t('chat:activity.canvas.nowAt') : t('chat:activity.canvas.nowUnder')}</span>
    <PlaceChip place={body.to} to withPath={duplicate(body.to)} />
  </div>
}

function Quote({ text, author, at, extra }: { text: string; author?: string; at?: string; extra?: string }) {
  const by = [author, at, extra].filter(Boolean).join(' · ')
  return <div className="canvas-quote" data-canvas-quote>{text}{by && <small>{by}</small>}</div>
}

function JoinPill({ interruptId }: { interruptId?: string }) {
  const t = useT()
  const state = useInterruptStore(store => {
    if (!interruptId) return undefined
    if (store.pending.some(item => item.id === interruptId && item.state === 'pending')) return 'waiting'
    const done = store.resolved?.find(item => item.id === interruptId)
    if (!done) return store.resolvedIds.includes(interruptId) ? 'requested' : 'waiting'
    return done.state === 'declined' || done.resolution === 'decline' ? 'declined' : done.state === 'answered' && done.resolution !== 'cancel' ? 'approved' : 'requested'
  }) ?? 'requested'
  const tone = state === 'waiting' ? 'warn' : state === 'approved' ? 'ok' : state === 'declined' ? 'bad' : 'muted'
  return <span className="canvas-pill" data-tone={tone} data-canvas-pill>{t(`chat:activity.canvas.join.${state}`)}</span>
}

function Body({ body, row, raw, failure }: { body?: CanvasBody; row: CanvasRow; raw?: string; failure?: ReactNode }) {
  const t = useT()
  const go = useGoTo(row.target)
  const footerAction = body?.kind === 'join' ? <button type="button" className="search-act" onClick={go}>{t('chat:activity.canvas.join.review')}</button> : undefined
  return <div className="search-detail canvas-detail select-text cursor-text" data-canvas-detail={body?.kind ?? 'failure'}>
    {failure}
    {body?.kind === 'card' && <CardPreview card={body.card} target={row.target} />}
    {body?.kind === 'move' && <>{body.card && <CardPreview card={body.card} target={row.target} />}<MoveBox body={body} /></>}
    {body?.kind === 'edit' && <>
      {body.card && <CardPreview card={{ ...body.card, title: body.fields.find(field => field.field === 'title')?.now ?? body.card.title }} target={row.target} />}
      <div className="canvas-diff" data-canvas-diff>{body.fields.map(field => <div key={field.field} className="canvas-diff-row" data-canvas-diff-field={field.field}>
        <span className="search-label">{t(`chat:activity.canvas.fieldLabel.${field.field}`)}</span>
        <span>{field.was && <span className="canvas-was" data-canvas-was>{field.was}</span>}<span className="canvas-now-value" data-canvas-now>{field.now}</span></span>
      </div>)}</div>
    </>}
    {body?.kind === 'comment' && <Quote text={body.text} author={body.author} at={body.at} />}
    {body?.kind === 'cardRead' && <>
      <CardPreview card={body.card} target={row.target} />
      {body.comment && <Quote text={body.comment.text} author={body.comment.author} at={body.comment.at} extra={body.comment.total > 1 ? t('chat:activity.canvas.latestOf', { count: body.comment.total }) : undefined} />}
    </>}
    {body?.kind === 'changes' && <div className="canvas-changes" data-canvas-changes>{body.groups.map((group, g) => <div key={g} className="canvas-change-group">
      {group.actor && <span className="search-label">{group.actor}</span>}
      {group.items.map((item, i) => <div key={i} className="canvas-change" data-op={item.op}><span className="canvas-op" aria-hidden="true">{OP_MARK[item.op]}</span><span className="canvas-change-text">{item.text}</span>{item.at && <span className="canvas-change-at">{item.at}</span>}</div>)}
    </div>)}</div>}
    {body?.kind === 'list' && <div className="canvas-changes" data-canvas-list>{body.items.map((item, i) => <div key={i} className="canvas-change"><span className="canvas-change-text">{item.name}</span><span className="search-chip">{t(`chat:activity.canvas.access.${item.access}`)}</span></div>)}</div>}
    {body?.kind === 'join' && <><span className="search-label">{t('chat:activity.canvas.join.reason')}</span><Quote text={body.narrative} /></>}
    {body?.kind === 'mapSearch' && <MapSearchHits body={body} target={row.target} />}
    {body?.kind === 'relocate' && <>
      <div className="canvas-moved" data-canvas-moved>{body.from && <><span>{t('chat:activity.canvas.movedFrom')}</span><span className="search-query">{body.from}</span><span className="canvas-arrow" aria-hidden="true">→</span></>}<span className="search-query canvas-strong">{body.to}</span></div>
      <span className="search-note">{t('chat:activity.canvas.relocateNote')}</span>
    </>}
    {(raw || footerAction) && <SearchFooter hidden={0} showingAll onToggleAll={() => {}} links={[]} raw={raw}
      note={body?.kind === 'join' ? t('chat:activity.canvas.join.note') : undefined} extra={footerAction} />}
  </div>
}
const OP_MARK: Record<string, string> = { add: '+', edit: '~', move: '→', comment: '“', link: '↔', archive: '−', restore: '↺', other: '·' }

function MapSearchHits({ body, target }: { body: Extract<CanvasBody, { kind: 'mapSearch' }>; target?: CanvasTarget }) {
  const t = useT()
  const context = useActivityContext()
  return <>
    <QueryBar query={body.query} chips={body.archived ? [t('chat:activity.canvas.includesArchived')] : []} />
    {body.hits.length ? <div className="search-hits" data-canvas-map-hits>{body.hits.map((hit, i) => <div key={hit.id ?? i} className="search-hit canvas-map-hit">
      <span />
      <div className="search-hit-top">
        <button type="button" className="search-hit-title" data-canvas-hit-title onClick={context && target?.kind === 'map' && hit.id ? () => { void goToCanvasTarget(context, { kind: 'map', id: target.id, nodeId: hit.id }).catch(() => {}) } : undefined}>{hit.title}</button>
        {hit.archived && <span className="search-hit-end"><span className="search-chip">{t('chat:activity.canvas.archived')}</span></span>}
      </div>
      <span className="search-crumb" data-canvas-hit-path>{hit.path.join(' › ')}</span>
    </div>)}</div> : <div className="search-empty">{t('chat:activity.canvas.noHits')}</div>}
  </>
}

// --- Rows -------------------------------------------------------------------

function RowSubject({ row }: { row: CanvasRow }) {
  return <>{row.subject}{row.subjectRest && <span className="canvas-subject-rest"> {row.subjectRest}</span>}</>
}

function CanvasRowView({ row, family, running, failed, shimmer, raw, failure, join, verb }: {
  row: CanvasRow; family: 'board' | 'map'; running: boolean; failed: boolean; shimmer?: boolean; raw?: string; failure?: ReactNode; join?: { interruptId?: string }; verb: string
}) {
  const go = useGoTo(row.target)
  const context = useActivityContext()
  const hasBody = !running && (!!row.body || !!failure)
  const [open, toggle] = useSearchOpen(running, hasBody && row.write)
  const target = row.target
  const restore = row.meta?.kind === 'restore' && context && target ? () => target.kind === 'board' && target.cardId
    ? dispatchBoardOperation({ workspaceId: context.workspaceId, operation: 'restore', args: { card: target.cardId } })
    : target.kind === 'map' && target.nodeId ? dispatchMapOperation({ workspaceId: context.workspaceId, operation: 'restore', args: { map: target.id, id: target.nodeId } } as Parameters<typeof dispatchMapOperation>[0])
    : Promise.reject(new Error('no card')) : undefined
  const meta = join ? <JoinPill interruptId={join.interruptId} /> : <MetaView meta={row.meta} onRestore={restore} />
  return <>
    <ActivityRow family={family} verb={verb} subject={<RowSubject row={row} />} meta={failure ? row.meta && row.meta.kind === 'text' ? row.meta.text : undefined : meta}
      onNavigate={go} subjectInteractive={!!go} running={running} failed={failed} sweep={running || shimmer}
      expanded={hasBody ? open : undefined} onToggle={hasBody ? toggle : undefined} raw={hasBody ? undefined : raw} />
    {hasBody && open && <Body body={row.body} row={row} raw={raw} failure={failure} />}
  </>
}

/** One board or map call: its row, or an "Updated map" row with a child per change. */
export function CanvasToolCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const index = useCanvasIndex()
  const view = canvasView(msg, index)
  const family = msg.name.startsWith('map_') ? 'map' : 'board'
  const running = msg.status === 'pending' || msg.status === 'running'
  const failed = msg.status === 'error' || msg.status === 'denied'
  const raw = failed ? (msg.result?.includes('{') ? msg.result : msg.error ?? msg.result) : msg.result
  const [foldOpen, toggleFold] = useSearchOpen(running)
  const go = useGoTo(view.failure?.cardId && view.resource?.id ? { kind: 'board', id: view.resource.id, cardId: view.failure.cardId } : undefined)
  const runningVerb = describeToolActivity(msg.name, (msg.args ?? {}) as Record<string, unknown>).runningVerb
  const failure = view.failure ? <div className="search-error canvas-banner" role="alert" data-canvas-failure={view.failure.code ?? 'unknown'}>
    <Info size={14} aria-hidden="true" /><span>{view.failure.sentence}</span>
    {view.failure.code === 'not-card-holder' && go && <button type="button" className="search-act" onClick={go}>{t('chat:activity.canvas.showCard')}</button>}
  </div> : undefined
  const verbOf = (row: CanvasRow) => running ? runningVerb : row.verb
  const failedRow = view.failure ? { ...view.rows[0], meta: view.failure.reason ? { kind: 'text' as const, text: view.failure.reason } : undefined } : undefined
  if (view.fold && !running && !failed) return <div className="text-[12px] cate-fade-in" data-tool-name={msg.name} data-tool-status={msg.status} data-canvas-card-group>
    <ActivityRow family={family} verb={view.fold.verb} subject={view.fold.subject} meta={view.fold.meta} running={running} sweep={shimmer} expanded={foldOpen} onToggle={toggleFold} />
    {foldOpen && <div className="activity-children canvas-fold-children" data-canvas-fold>
      {view.rows.map((row, i) => <CanvasRowView key={i} row={row} family={family} running={false} failed={false} verb={row.verb} raw={undefined} />)}
      <div className="canvas-fold-foot"><SearchFooter hidden={0} showingAll onToggleAll={() => {}} links={[]} raw={raw} /></div>
    </div>}
  </div>
  return <div className="text-[12px] cate-fade-in" data-tool-name={msg.name} data-tool-status={msg.status} data-canvas-row>
    {(failedRow ? [failedRow] : view.rows.slice(0, 1)).map((row, i) => <CanvasRowView key={i} row={row} family={family} running={running} failed={failed}
      shimmer={shimmer} raw={raw} failure={failure} join={view.join} verb={failed ? row.verb : verbOf(row)} />)}
  </div>
}

// --- Groups -----------------------------------------------------------------

export function CanvasContextHeader({ resource }: { resource: CanvasResource }) {
  const t = useT()
  const go = useGoTo(resource.id ? { kind: resource.kind, id: resource.id } : undefined)
  const Icon = activityIcons[resource.kind]
  return <div className="canvas-ctx" data-canvas-context={resource.kind}>
    <Icon size={12} aria-hidden="true" />
    <span className="canvas-ctx-kind">{t(resource.kind === 'board' ? 'chat:activity.canvas.board' : 'chat:activity.canvas.map')}</span>
    {go ? <button type="button" className="canvas-ctx-name" data-canvas-context-name onClick={go}>{resource.name}</button>
      : <span className="canvas-ctx-name" data-canvas-context-name>{resource.name}</span>}
  </div>
}

/** Card changes from one board or map, run together. Three or more changes fold
 *  into one "Updated board" row; fewer sit under a header naming the board. */
export function CanvasGroup({ resource, messages, live, renderMessage }: {
  resource: CanvasResource; messages: ToolMessage[]; live: boolean; renderMessage: (msg: ToolMessage) => ReactNode
}) {
  const index = useCanvasIndex()
  const changes = messages.flatMap(msg => msg.status === 'success' ? canvasView(msg, index).rows.map(row => row.change) : []).filter(Boolean)
  const running = live || messages.some(msg => msg.status === 'pending' || msg.status === 'running')
  const [open, toggle] = useSearchOpen(running)
  const go = useGoTo(resource.id ? { kind: resource.kind, id: resource.id } : undefined)
  if (changes.length >= 3) return <div className="canvas-group" data-canvas-burst>
    <ActivityRow family={resource.kind} verb={canvasVerb(resource.kind === 'board' ? 'updatedBoard' : 'updatedMap')} subject={resource.name}
      meta={changeSummary(changes)} onNavigate={go} subjectInteractive={!!go} running={running} sweep={running} expanded={open} onToggle={toggle} />
    {open && <div className="activity-children space-y-1.5" data-canvas-burst-children>{messages.map(renderMessage)}</div>}
  </div>
  return <div className="canvas-group" data-canvas-group>
    <CanvasContextHeader resource={resource} />
    <div className="canvas-group-children space-y-1.5">{messages.map(renderMessage)}</div>
  </div>
}
