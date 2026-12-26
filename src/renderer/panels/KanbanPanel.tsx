import { useResourceLoading } from '../shared/useResourceLoading'
import { ResourceLoading } from '../shared/ResourceLoading'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Warning } from '@phosphor-icons/react'
import { firstUnreadIndex } from '../../shared/readMarks'
import type { BoardDetailResult } from '../../shared/boardBridge'
import type { BoardOperationRequest } from '../../shared/boards'
import type { PanelProps } from './types'
import { useAppStore } from '../stores/appStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { dispatchBoardOperation, subscribeToBoardState, useBoardStore } from '../kanban/boardStore'
import { PanelTitleControls, PanelTitleExtras } from './panelChrome'
import { SettingsButton } from '../panelHeader/SettingsButton'
import { HeaderTextButton } from '../panelHeader/HeaderTextButton'
import { HeaderSegmented } from '../panelHeader/HeaderSegmented'
import { SettingsSheet, SheetSection, SheetField } from '../panelHeader/SettingsSheet'
import { BoardColumnsSettings } from '../kanban/BoardColumnsSettings'
import BoardView, { type BoardAction } from '../kanban/BoardView'
import SwimlaneView from '../kanban/SwimlaneView'
import ReleaseOwnerRow from '../shared/ReleaseOwnerRow'
import PendingStrip, { handoffTouches, handoffSections } from '../shared/PendingStrip'
import SearchField from '../shared/SearchField'
import { panelKeyHandler, isTextSurfaceFocused } from '../shared/PanelKeys'
import { useFillingPane } from '../shared/useFillingPane'
import { useCitationLink } from '../shared/useCitationLink'
import ParticipationRequests from '../interrupts/ParticipationRequests'
import CardDetailPane from '../kanban/CardDetailPane'
import { DescriptionControl } from '../shared/DescriptionControl'
import { kanbanSelectionReaders } from '../context/readers'
import { useT } from '../i18n'
import { shownText } from '../../shared/i18n/messageError'

// Empty board space is the pointer way out of a selection: a press that lands
// on the board background — not a card, a control, or a text surface — drops
// the ring and closes the card pane. Escape keeps its own rungs.
function isEmptyBoardSpace(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest('[data-board-scroll]') && !target.closest('[data-card-id],button,a,input,textarea,select,[contenteditable="true"]')
}

function findBoardCard(panel: HTMLElement | null, cardId: string) {
  return [...(panel?.querySelectorAll<HTMLElement>('[data-board-scroll] [data-card-id]') ?? [])]
    .find(item => item.dataset.cardId === cardId)
}

import { subscribeBoardReveal, takeBoardRevealRequest } from '../kanban/boardReveal'
import type { ResourceRevealOptions } from '../shared/resourceReveal'
import { frameShownItem, pulseShownItem } from '../lib/workspace/showItem'
import type { CommentFocus } from '../shared/CardComments'

export default function KanbanPanel({ workspaceId, panelId, boardId, viewerActorId }: PanelProps & { boardId?: string; viewerActorId?: string }) {
  const t = useT()
  const projection = useBoardStore(state => state.workspaces[workspaceId])
  const snapshot = projection?.boards.find(entry => entry.board.id === boardId)
  const boardName = snapshot?.board.name
  const [layout, setLayout] = useState<'columns' | 'swimlanes'>('columns')
  const [archived, setArchived] = useState(false)
  const [settings, setSettings] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const [threadReveal, setThreadReveal] = useState(0)
  // A comment a search result asked for, kept with the card it belongs to.
  const [focusComment, setFocusComment] = useState<CommentFocus & { cardId: string }>()
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchReveal, setSearchReveal] = useState(0)
  const focusAfterSearch = useRef(false)
  const [readMarks, setReadMarks] = useState<Record<string, number>>({})
  const [firstUnread, setFirstUnread] = useState<number | null>(null)
  const panel = useRef<HTMLElement>(null)
  const revealConfirmation = useRef<{ id: string; complete: (visible: boolean) => void } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const marks = useRef<Record<string, number>>({})
  const currentBoard = useRef({ workspaceId, boardId })
  currentBoard.current = { workspaceId, boardId }
  const onLink = useCitationLink(workspaceId, panelId)
  const [detail, setDetail] = useState<BoardDetailResult | null>(null)
  const selectedDetailsCard = opened === selected && detail?.card.id === opened ? opened : null
  const { rowRef, narrow, covered, isNarrow } = useFillingPane(panel, settings ? 'settings' : opened && detail?.card.id === opened ? opened : null)
  const [ownerRequest, setOwnerRequest] = useState<Parameters<BoardAction>[0] | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now)
  const pending = useInterruptStore(state => state.pending)
  const resolvedIds = useInterruptStore(state => state.resolvedIds)
  const load = useResourceLoading(subscribeToBoardState, workspaceId, boardId)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer) }, [])
  useEffect(() => {
    if (!opened || !boardId) { setDetail(null); return }
    let active = true
    void Promise.all([window.electronAPI.boardDetail({ workspaceId, card: opened, forDisplay: true }), window.electronAPI.boardReadMarks?.({ workspaceId, boardId }) ?? Promise.resolve(marks.current)]).then(([result, seen]) => {
      if (!active) return
      marks.current = seen
      setFirstUnread(firstUnreadIndex(seen, opened, result.card.comments.length))
      setDetail(result)
      const index = result.card.comments.length - 1
      if (index >= 0) {
        marks.current = { ...seen, [opened]: index }; setReadMarks(marks.current)
        void window.electronAPI.boardMarkRead?.({ workspaceId, boardId, card: opened, index }).catch(reason => setError(shownText(String(reason))))
      }
    }).catch(reason => { if (active) setError(shownText(String(reason))) })
    return () => { active = false }
  }, [workspaceId, boardId, opened, threadReveal])
  useEffect(() => {
    if (!opened) return
    let active = true
    void window.electronAPI.boardDetail({ workspaceId, card: opened, forDisplay: true }).then(result => { if (active) setDetail(result) }).catch(reason => { if (active) setError(shownText(String(reason))) })
    return () => { active = false }
  }, [workspaceId, opened, snapshot, pending, resolvedIds])
  useEffect(() => {
    marks.current = {}; setReadMarks({})
    if (!boardId) return
    let active = true
    void window.electronAPI.boardReadMarks?.({ workspaceId, boardId }).then(seen => { if (active) { marks.current = seen; setReadMarks(seen) } }).catch(reason => setError(shownText(String(reason))))
    return () => { active = false }
  }, [workspaceId, boardId])
  useEffect(() => { if (boardName) useAppStore.getState().updatePanelTitle(workspaceId, panelId, boardName) }, [boardName, workspaceId, panelId])
  useEffect(() => { setSelected(null); setOpened(null); setDetail(null); setOwnerRequest(null) }, [workspaceId, boardId])
  // A reveal waits for this panel's own load: until then the store may hold the
  // board as it was when a panel last showed it, without a card added since.
  const loaded = load.status === 'ready'
  useEffect(() => {
    if (!snapshot || !loaded) return
    const revealCard = (id: string, options?: ResourceRevealOptions, complete?: (visible: boolean) => void) => {
      revealConfirmation.current?.complete(false)
      revealConfirmation.current = null
      if (![...snapshot.columns.flatMap(column => column.cards), ...snapshot.archived].some(card => card.id === id)) { complete?.(false); return }
      if (complete && options?.comment !== undefined) complete(false)
      else if (complete) revealConfirmation.current = { id, complete }
      setFocusComment(options?.comment !== undefined ? { cardId: id, index: options.comment, token: Date.now() } : undefined)
      setSettings(false)
      if (snapshot.archived.some(card => card.id === id)) setArchived(true)
      setSelected(id); setOpened(id); setThreadReveal(value => value + 1); setDetail(null); setSearchOpen(false)
      focusAfterSearch.current = true
      setSearchReveal(value => value + 1)
    }
    const pending = takeBoardRevealRequest(panelId)
    if (pending) revealCard(pending.itemId, pending.options, pending.complete)
    return subscribeBoardReveal(panelId, revealCard)
  }, [panelId, snapshot, loaded])
  // Context Service REQ-010 AC1: the selected card (and the opened card's
  // comments) are readable from outside the component through a registered
  // reader, never by scraping [data-selected] from the DOM.
  const contextRead = useRef({ selected, opened, detail })
  contextRead.current = { selected, opened, detail }
  useEffect(() => {
    kanbanSelectionReaders.register(panelId, () => {
      const { selected: current, opened: open, detail: full } = contextRead.current
      const showing = !!open && !!full && full.card.id === open
      return { selected: current, opened: showing ? open : null, comments: showing ? full.card.comments : null }
    })
    return () => kanbanSelectionReaders.unregister(panelId)
  }, [panelId])
  const action: BoardAction = request => {
    setError('')
    void dispatchBoardOperation({ ...request, workspaceId } as BoardOperationRequest).then(async () => { if (request.operation === 'release') setOwnerRequest(null); if (request.operation === 'uncomment' && boardId) { const seen = await window.electronAPI.boardReadMarks({ workspaceId, boardId }); if (currentBoard.current.workspaceId === workspaceId && currentBoard.current.boardId === boardId) { marks.current = seen; setReadMarks(seen) } } }).catch(reason => { if (request.operation === 'release' && reason.code === 'owner-required') setOwnerRequest(request); else setError(shownText(String(reason))) })
  }
  useLayoutEffect(() => {
    if (!selected) return
    const face = findBoardCard(panel.current, selected)
    face?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    if (revealConfirmation.current?.id === selected && face) {
      frameShownItem(workspaceId, panelId, face)
      pulseShownItem(face)
      revealConfirmation.current.complete(true)
      revealConfirmation.current = null
    }
    if (focusAfterSearch.current) {
      focusAfterSearch.current = false
      panel.current?.focus({ preventScroll: true })
    }
  }, [selected, archived, snapshot, layout, searchReveal, workspaceId, panelId])
  useLayoutEffect(() => {
    // Details load after the initial reveal and can narrow the scrolling area.
    if (selectedDetailsCard) {
      findBoardCard(panel.current, selectedDetailsCard)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
  }, [selectedDetailsCard])
  if (!snapshot || !projection) return <section aria-label={t('panels:board.label')} className="flex h-full items-center justify-center text-xs text-secondary" data-testid="board-panel">{boardId ? <ResourceLoading kind="board" load={load} /> : t('panels:board.choose')}{error && <p role="alert">{error}</p>}</section>
  const { board } = snapshot
  const viewer = viewerActorId ?? projection.humanActorId
  const human = viewer === projection.humanActorId
  const canAssign = human || viewer === board.owner
  const writable = canAssign || board.participants.includes(viewer)
  const viewProps = { snapshot, actors: projection.actors, now, writable, canAssign, human, archived, pending, selected, readMarks, narrow, covered, onOpen: (id: string) => { setSettings(false); if (id !== opened) setDetail(null); setSelected(id); setOpened(id) }, onAction: action }
  async function relocate() {
    try {
      const path = await window.electronAPI.openFolderDialog()
      if (path && window.confirm(t('panels:board.settings.moveConfirm', { path }))) action({ operation: 'relocate', args: { board: board.id, path } })
    } catch (reason) { setError(String(reason)) }
  }
  function reveal(id: string) {
    setSelected(id)
    const face = [...(panel.current?.querySelectorAll<HTMLElement>('[data-card-id]') ?? [])].find(item => item.dataset.cardId === id)
    face?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    panel.current?.focus()
  }
  function revealSearchResult(id: string) {
    if (snapshot!.archived.some(card => card.id === id)) setArchived(true)
    setSelected(id)
    setOpened(null)
    setDetail(null)
    if (isNarrow()) setSettings(false)
    setSearchOpen(false)
    focusAfterSearch.current = true
    // A new request also reveals a previously selected card after scrolling away.
    setSearchReveal(value => value + 1)
  }
  function move(key: string) {
    const columns = [...snapshot!.columns].sort((a, b) => a.column.order - b.column.order)
    let col = columns.findIndex(entry => entry.cards.some(card => card.id === selected))
    let row = Math.max(0, columns[col]?.cards.findIndex(card => card.id === selected) ?? 0)
    if (col < 0) col = 0
    if (key === 'ArrowLeft' || key === 'ArrowRight') col = Math.max(0, Math.min(columns.length - 1, col + (key === 'ArrowLeft' ? -1 : 1)))
    else if (selected) row += key === 'ArrowUp' ? -1 : 1
    const cards = columns[col]?.cards ?? []
    const next = cards[Math.max(0, Math.min(cards.length - 1, row))]
    if (next) reveal(next.id)
  }
  const activityFlags = [{ label: t('panels:board.settings.stalledAfter'), value: board.stalled_after_minutes, field: 'stalledAfter' }, { label: t('panels:board.settings.longRunningAfter'), value: board.long_running_after_minutes, field: 'longRunningAfter' }] as const
  const records = [...snapshot.columns.flatMap(entry => entry.cards), ...snapshot.archived].map(card => {
    const column = board.columns.find(column => column.id === card.status)?.name ?? card.status
    const context = card.assignee ? t('panels:board.search.context', { column, assignee: projection.actors.find(actor => actor.id === card.assignee)?.displayName ?? card.assignee }) : column
    return { id: card.id, title: card.title, context, archived: !!card.archived_at }
  })
  return <section data-panel-key-scope ref={panel} tabIndex={-1} aria-label={t('panels:board.label')} className="relative flex h-full min-h-0 flex-col overflow-hidden bg-surface-0 text-primary" onMouseDown={event => { event.stopPropagation(); if (!isTextSurfaceFocused(event.target) && !(event.target as HTMLElement).closest('button,a')) panel.current?.focus(); if (isEmptyBoardSpace(event.target)) { setSelected(null); setOpened(null); setDetail(null) } }} onKeyDown={event => panelKeyHandler(event, {
    covered: covered && 'home',
    search: () => { setSearchOpen(true); search.current?.focus() },
    escape: () => { if (searchOpen) { setSearchOpen(false); panel.current?.focus() } else if (settings) setSettings(false); else if (opened) setOpened(null); else setSelected(null); if (covered) panel.current?.focus({ preventScroll: true }) },
    home: () => { if (covered) setSettings(false); setOpened(null); setSelected(null); panel.current?.querySelectorAll<HTMLElement>('[data-board-scroll]').forEach(element => { element.scrollLeft = 0; element.scrollTop = 0 }) },
    open: () => { if (selected) { setSettings(false); setOpened(selected) } }, move,
  })} data-testid="board-panel">
    <ResourceLoading kind="board" load={load} hasContent />
    <PanelTitleControls>
      {board.temporary && !board.archived_at && <HeaderTextButton data-testid="keep-temporary-board"
        title={t('panels:board.temporaryHint')} onClick={() => action({ operation: 'settings', args: { board: board.id, keep: true } })}>
        {t('panels:board.temporary')} · <span className="text-primary">{t('panels:board.keep')}</span>
      </HeaderTextButton>}
      <HeaderSegmented label={t('panels:board.layout.label')} value={layout} options={[{ value: 'columns', label: t('panels:board.layout.columns'), short: t('panels:board.layout.columnsShort') }, { value: 'swimlanes', label: t('panels:board.layout.swimlanes'), short: t('panels:board.layout.swimlanesShort') }]} onChange={setLayout} />
      <HeaderTextButton aria-pressed={archived} onClick={() => setArchived(!archived)}>{t('panels:board.archivedToggle')}</HeaderTextButton><SearchField header titleStrip accent="var(--panel-kanban)" onShowArchived={() => setArchived(true)} records={records} onReveal={revealSearchResult} open={searchOpen} onOpen={() => setSearchOpen(true)} onClose={() => setSearchOpen(false)} inputRef={search} />
      <SettingsButton sections={['General', 'Columns', 'Activity flags', 'Storage', ...(canAssign ? ['Archive'] : [])]} label={t('panels:board.settings.title')} aria-expanded={settings} aria-pressed={settings} onClick={() => { setSettings(!settings); setOpened(null); setDetail(null) }} />
      <PanelTitleExtras>
        <DescriptionControl key={board.id} description={board.description} editable={human} accent="var(--panel-kanban)"
          onSave={description => action({ operation: 'settings', args: { board: board.id, description } })} />
      </PanelTitleExtras>
    </PanelTitleControls>
    {human && <ParticipationRequests workspaceId={workspaceId} boardId={boardId} />}
    {!settings && error && <p role="alert" className="bg-surface-3 px-3 py-2 text-xs text-[var(--activity-orange)]">{error}</p>}
    <div ref={rowRef} className="relative flex min-h-0 min-w-0 flex-1">{layout === 'columns' ? <BoardView {...viewProps} /> : <SwimlaneView {...viewProps} />}{settings && <SettingsSheet fill={covered} title={t('panels:board.settings.title')} closeLabel={t('panels:board.settings.close')} accent="var(--panel-kanban)" onClose={() => setSettings(false)}>
      <SheetSection title={t('panels:board.settings.general')}><SheetField label={t('panels:board.settings.name')} value={board.name} onSave={canAssign ? name => { if (name.trim()) action({ operation: 'rename', args: { board: board.id, name: name.trim() } }) } : undefined} /><SheetField label={t('panels:board.settings.description')} value={board.description ?? ''} multiline onSave={canAssign ? description => action({ operation: 'settings', args: { board: board.id, description } }) : undefined} /></SheetSection>
      <SheetSection title={t('panels:board.settings.columns')}><BoardColumnsSettings snapshot={snapshot} writable={canAssign} onAction={request => dispatchBoardOperation({ ...request, workspaceId } as BoardOperationRequest)} /></SheetSection>
      <SheetSection title={t('panels:board.settings.activityFlags')}>{activityFlags.map(({ label, value, field }) => <label key={field} className="flex h-[30px] items-center justify-between text-[11.5px]">{label}<span className="flex items-center gap-[6px]">{canAssign ? <input key={value} aria-label={label} type="number" min={1} defaultValue={value} className="w-[64px] rounded-[6px] border border-subtle bg-surface-0 px-[7px] py-[3px] text-right" onBlur={event => { const next = Number(event.target.value); if (next !== value) action({ operation: 'settings', args: { board: board.id, [field]: next } }) }} /> : value}<span className="text-[10.5px] text-muted">{t('panels:board.settings.minutes')}</span></span></label>)}</SheetSection>
      <SheetSection title={t('panels:board.settings.storage')}><p className="break-all font-mono text-[10.5px] text-secondary">{board.path}</p>{board.class === 'scratch' && <div className="mt-2 flex items-center gap-[7px] text-[11px] text-[var(--activity-orange)]"><Warning size={12} aria-hidden className="shrink-0" />{t('panels:board.settings.scratch')}{canAssign && <button className="rounded-[6px] border border-strong px-[9px] py-[2px] text-[10.5px] text-primary" onClick={() => { void relocate() }}>{t('panels:board.settings.moveToProject')}</button>}</div>}</SheetSection>
      {canAssign && <SheetSection title={t('panels:board.settings.archive')} hideHeading>{board.archived_at ? <span className="text-[11.5px] text-muted">{t('panels:board.settings.archived')}</span> : <button className="text-[11.5px] text-[var(--status-failed)]" onClick={() => action({ operation: 'archiveBoard', args: { board: board.id } })}>{t('panels:board.settings.archiveBoard')}</button>}</SheetSection>}
      {error && <p role="alert" className="px-[14px] text-[10.5px] text-[var(--status-failed)]">{error}</p>}
    </SettingsSheet>}{opened && detail && detail.card.id === opened && <CardDetailPane fill={covered} focusComment={focusComment?.cardId === opened ? focusComment : undefined} changed={handoffTouches(snapshot.handoff, opened)} changedSections={handoffSections(snapshot.handoff, opened)} key={opened} firstUnreadIndex={firstUnread} onLink={onLink} detail={detail} board={board} actors={projection.actors} pending={pending} resolvedIds={resolvedIds} now={now} writable={writable} canAssign={canAssign} human={human} onAction={action} onClose={() => setOpened(null)} />}</div>
    {ownerRequest?.operation === 'release' && <ReleaseOwnerRow surface="board" workspaceId={workspaceId} onCancel={() => setOwnerRequest(null)} onSend={(role, model) => action({ ...ownerRequest, args: { ...ownerRequest.args, role, model } })} />}
    <PendingStrip key={board.id} {...snapshot.handoff} actorName={id => projection.actors.find(actor => actor.id === id)?.displayName ?? id} onReview={id => { if (snapshot.archived.some(card => card.id === id)) setArchived(true); viewProps.onOpen(id); reveal(id) }} onRelease={note => action({ operation: 'release', args: { board: board.id, note } })} onSeen={id => action({ operation: 'seen', args: { board: board.id, id } })} />
  </section>
}
