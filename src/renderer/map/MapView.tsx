import { Tooltip } from '../ui/Tooltip'
import { takeResourceRevealRequest, subscribeResourceReveal, type ResourceRevealOptions } from '../shared/resourceReveal'
import { frameShownItem, pulseShownItem } from '../lib/workspace/showItem'
import type { CommentFocus } from '../shared/CardComments'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Warning, CaretLeft } from '@phosphor-icons/react'
import { SettingsButton } from '../panelHeader/SettingsButton'
import { PanelTitleControls, PanelTitleExtras } from '../panels/panelChrome'
import { HeaderIconButton } from '../panelHeader/HeaderIconButton'
import { HeaderTextButton } from '../panelHeader/HeaderTextButton'
import { SettingsSheet, SheetSection, SheetField } from '../panelHeader/SettingsSheet'
import type { Actor } from '../../shared/types'
import type { MapOperationRequest, MapSnapshot } from '../../shared/maps'
import type { FollowLink } from '../shared/MarkdownContent'
import PendingStrip, { handoffTouches, handoffDirection, handoffSections } from '../shared/PendingStrip'
import SearchField from '../shared/SearchField'
import PanelButton from '../shared/PanelButton'
import ContextMenu from '../shared/ContextMenu'
import Caret from '../shared/Caret'
import { isTextSurfaceFocused, panelKeyHandler } from '../shared/PanelKeys'
import { inertWhen, useFillingPane } from '../shared/useFillingPane'
import { useBoardAutoScroll } from '../shared/useBoardAutoScroll'
import {
  ancestors,
  INDENT_STEP,
  foldedAncestorPath,
  childrenOf,
  presentMap,
  type MapViewState,
  type PresentedNode,
  type Levels
} from './presentation'
import { classifyDragRegion } from './dragRegions'
import NodeFace from './NodeFace'
import NodeDetailPane from './NodeDetailPane'
import Breadcrumb from './Breadcrumb'
import LevelsControl from './LevelsControl'
import { DescriptionControl } from '../shared/DescriptionControl'
import { createPaneMemory, useMapMemoryState, type MapPanelMemory } from './panelMemory'
import { useT } from '../i18n'
export type MapAction = (request: MapOperationRequest) => unknown
const consumedHints = new Set<string>()
export function resetMapSessionHints() {
  consumedHints.clear()
}
export default function MapView({
  snapshot,
  actors,
  writable,
  sessionKey,
  onAction,
  onMarkRead,
  onDismissHandoff,
  onLink,
  memory, workspaceId = '', panelId = '', canManage = writable, beforeContent, loaded = true
}: {
  workspaceId?: string; panelId?: string; canManage?: boolean; beforeContent?: React.ReactNode
  /** False until the panel's own load arrives: the snapshot may be an old copy, so reveals wait. */
  loaded?: boolean
  memory?: MapPanelMemory
  snapshot: MapSnapshot
  actors: Actor[]
  writable: boolean
  sessionKey: string
  onAction: MapAction
  onMarkRead: (id: string, index: number) => void
  onDismissHandoff?: (cursor: string) => Promise<boolean>
  onLink?: FollowLink
}) {
  const t = useT()
  const [view, setView] = useMapMemoryState<MapViewState>(memory?.view, () => ({
    root: null,
    levels: 2,
    opened: new Set(
      consumedHints.has(sessionKey)
        ? []
        : snapshot.nodes.filter(node => node.open).map(node => node.id)
    ),
    closed: new Set(),
    selected: null
  }))
  useLayoutEffect(() => {
    consumedHints.add(sessionKey)
  }, [sessionKey])
  const [stack, setStack] = useMapMemoryState<MapViewState[]>(memory?.stack, []),
    [archived, setArchived] = useMapMemoryState(memory?.archived, false),
    [searchOpen, setSearchOpen] = useMapMemoryState(memory?.searchOpen, false)
  const [query, setQuery] = useMapMemoryState(memory?.query, '')
  const [detail, updateDetail] = useMapMemoryState<{
    id: string
    unread: number | null
  } | null>(memory?.detail, null)
  const [composer, setComposer] = useMapMemoryState<{ parent: string | null; after?: string | null } | null>(
      memory?.composer, null
    ),
    [draft, setDraft] = useMapMemoryState(memory?.draft, '')
  const [editingTitle, setEditingTitle] = useState<string | null>(null)
  const [settings, setSettings] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [menu, setMenu] = useState<string | null>(null)
  const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0 })
  const [moving, setMoving] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [drag, setDrag] = useState<string | null>(null),
    [landing, setLanding] = useState<{
      key: string
      parent: string | null
      after: string | null
      depth: number
      x?: number
    } | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const panel = useRef<HTMLElement>(null),
    search = useRef<HTMLInputElement>(null)
  const revealConfirmation = useRef<{ id: string; complete: (visible: boolean) => void } | null>(null)
  const [revealRevision, setRevealRevision] = useState(0)
  const autoScroll = useBoardAutoScroll(!!drag)
  const columns = presentMap(snapshot, view, archived),
    visible = columns.flat(),
    openedNode = snapshot.nodes.find(node => node.id === detail?.id)
  const { rowRef, narrow, covered, isNarrow, focusPane } = useFillingPane(panel, settings ? 'settings' : openedNode ? openedNode.id : null)
  function setDetail(next: typeof detail) {
    if (next) setSettings(false)
    if (memory && (!next || next.id !== detail?.id)) memory.pane = createPaneMemory()
    updateDetail(next)
  }
  function navigate(next: MapViewState) {
    setStack(values => [...values, view])
    setView(next)
    setDetail(null)
    if (isNarrow()) setSettings(false)
    panel.current?.focus()
  }
  function drill(id: string | null) {
    navigate({ ...view, root: id, selected: null })
  }
  function back() {
    const previous = stack.at(-1)
    if (previous) {
      setView(previous)
      setStack(stack.slice(0, -1))
      setDetail(null)
      if (isNarrow()) setSettings(false)
    }
  }
  function selectLevels(levels: Levels) {
    setView(value => ({ ...value, levels, opened: new Set(), closed: new Set() }))
  }
  function toggle(
    id: string,
    expand = !visible.find(item => item.node.id === id)?.expanded
  ) {
    const opened = new Set(view.opened),
      closed = new Set(view.closed)
    if (expand) {
      opened.add(id)
      closed.delete(id)
    } else {
      opened.delete(id)
      closed.add(id)
    }
    setView({ ...view, opened, closed })
  }
  function open(id: string, force = false) {
    const node = snapshot.nodes.find(item => item.id === id)
    if (!node) return
    setView(value => ({ ...value, selected: id }))
    if (detail?.id === id && !force) return
    setDetail({ id, unread: node.firstUnreadIndex })
    if (node.comments.length) onMarkRead(id, node.comments.length - 1)
  }
  function reveal(id: string) {
    const node = snapshot.nodes.find(item => item.id === id),
      parent = snapshot.nodes.find(item => item.id === node?.parent)
    const opened = new Set(view.opened),
      closed = new Set(view.closed)
    ancestors(snapshot.nodes, node?.parent ?? null).forEach(item => {
      opened.add(item.id)
      closed.delete(item.id)
    })
    navigate({
      ...view,
      root: parent?.parent ?? null,
      selected: id,
      opened,
      closed
    })
    setSearchOpen(false)
  }
  useLayoutEffect(() => {
    if (view.selected) {
      const face = [...(panel.current?.querySelectorAll<HTMLElement>('[data-node-id]') ?? [])].find(node => node.dataset.nodeId === view.selected)
      face?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      if (face && revealConfirmation.current?.id === view.selected) {
        frameShownItem(workspaceId, panelId, face)
        pulseShownItem(face)
        revealConfirmation.current.complete(true)
        revealConfirmation.current = null
      }
    }
  }, [view.selected, view.root, revealRevision, workspaceId, panelId])
  // A comment a search result asked for, kept with the item it belongs to.
  const [focusComment, setFocusComment] = useState<CommentFocus & { nodeId: string }>()
  const resourceReveal = useRef<(id: string, options?: ResourceRevealOptions, complete?: (visible: boolean) => void) => void>(() => {})
  resourceReveal.current = (id, options, complete) => {
    revealConfirmation.current?.complete(false)
    revealConfirmation.current = null
    if (!snapshot.nodes.some(node => node.id === id)) { complete?.(false); return }
    if (complete && options?.comment !== undefined) complete(false)
    else if (complete) revealConfirmation.current = { id, complete }
    setRevealRevision(value => value + 1)
    if (snapshot.nodes.find(node => node.id === id)?.hidden) setArchived(true)
    reveal(id)
    // Narrow: details would cover the node they are about, so they open only for a comment.
    if (options?.comment !== undefined || !isNarrow()) open(id, true)
    setFocusComment(options?.comment !== undefined ? { nodeId: id, index: options.comment, token: Date.now() } : undefined)
  }
  useEffect(() => {
    if (!loaded) return
    const show = (id: string, options?: ResourceRevealOptions, complete?: (visible: boolean) => void) => resourceReveal.current(id, options, complete)
    const pending = takeResourceRevealRequest(panelId)
    if (pending) show(pending.itemId, pending.options, pending.complete)
    return subscribeResourceReveal(panelId, show)
  }, [panelId, snapshot, loaded])
  function remove(id: string) {
    if (
      snapshot.nodes.some(
        node =>
          node.id !== id &&
          ancestors(snapshot.nodes, node.id).some(parent => parent.id === id)
      )
    )
      setRemoving(id)
    else onAction({ operation: 'archive', args: { id } })
    setMenu(null)
  }
  function add(parent: string | null, after?: string | null) {
    if (parent) toggle(parent, true)
    setComposer({ parent, ...(after !== undefined ? { after } : {}) })
    setDraft('')
  }
  function move(key: string) {
    if (view.selected && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      toggle(view.selected, key === 'ArrowRight')
      return
    }
    const index = visible.findIndex(item => item.node.id === view.selected)
    const next =
      visible[
        Math.max(
          0,
          Math.min(visible.length - 1, index + (key === 'ArrowUp' ? -1 : 1))
        )
      ]
    if (next) setView({ ...view, selected: next.node.id })
  }
  function dropOver(
    event: React.DragEvent,
    key: string,
    parent: string | null,
    after: string | null,
    depth: number
  ) {
    event.preventDefault()
    event.stopPropagation()
    if (
      !drag ||
      (parent &&
        ancestors(snapshot.nodes, parent).some(node => node.id === drag)) ||
      parent === drag
    ) {
      setLanding(null)
      setRefused(parent)
      event.dataTransfer.dropEffect = 'none'
      return
    }
    setRefused(null)
    event.dataTransfer.dropEffect = 'move'
    setLanding({ key, parent, after, depth })
  }
  function drop(event: React.DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (drag && landing)
      onAction({
        operation: 'move',
        args: { id: drag, parent: landing.parent, after: landing.after }
      })
    setDrag(null)
    setLanding(null)
    setRefused(null)
  }
  function commitComposer(close = false) {
    if (!composer) return
    const current = composer
    const result = onAction({ operation: 'add', args: { parent: current.parent, title: draft, ...(current.after !== undefined ? { after: current.after } : {}) } })
    setDraft('')
    if (close) { setComposer(null); panel.current?.focus() }
    else void Promise.resolve(result).then(response => {
      const id = response && typeof response === 'object' && 'node' in response && response.node && typeof response.node === 'object' && 'id' in response.node ? response.node.id : undefined
      if (typeof id === 'string') setComposer(active => active?.parent === current.parent && active.after === current.after ? { ...active, after: id } : active)
    }).catch(() => {})
  }
  function submitComposer(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    commitComposer()
  }

  function handleComposerKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!composer) return
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      commitComposer(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setDraft('')
      setComposer(null)
      panel.current?.focus()
    }
  }

  // Empty map space is the pointer way out of a selection: a press that lands
  // on the map background — not a face, a control, or a text surface — drops
  // the ring and closes the detail pane. Escape keeps its own rungs.
  function isEmptyMapSpace(target: EventTarget | null) {
    if (!(target instanceof HTMLElement)) return false
    return (
      !!target.closest('[data-map-scroll]') &&
      !target.closest(
        '[data-node-face],button,a,input,textarea,select,[contenteditable="true"]'
      )
    )
  }
  function clearSelection() {
    if (view.selected) setView(value => ({ ...value, selected: null }))
    if (detail) setDetail(null)
  }

  function handlePanelKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (
      !covered &&
      !isTextSurfaceFocused(event.target) &&
      (event.metaKey || event.ctrlKey) &&
      event.key === '['
    ) {
      event.preventDefault()
      event.stopPropagation()
      back()
      return
    }
    if (
      !covered &&
      !isTextSurfaceFocused(event.target) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      ['1', '2', '3'].includes(event.key)
    ) {
      event.preventDefault()
      event.stopPropagation()
      selectLevels(Number(event.key) as Levels)
      return
    }
    panelKeyHandler(event, {
      covered: covered && 'all',
      search: () => {
        setSearchOpen(true)
        search.current?.focus()
      },
      escape: () => {
        if (composer && !covered) { setDraft(''); setComposer(null) }
        else if (searchOpen) setSearchOpen(false)
        else if (detail) setDetail(null)
        else setView({ ...view, selected: null })
        panel.current?.focus()
      },
      home: () =>
        navigate({
          root: null,
          levels: 3,
          opened: new Set(),
          closed: new Set(),
          selected: null
        }),
      open: () => {
        if (view.selected) open(view.selected)
      },
      move
    })
  }

  function handleGapDragOver(
    event: React.DragEvent<HTMLDivElement>,
    item: PresentedNode,
    columnElement?: HTMLElement
  ) {
    const column =
        columnElement ?? event.currentTarget.closest<HTMLElement>('[data-map-column]')!,
      rect = column.getBoundingClientRect(),
      scale = rect.width / (column.offsetWidth || rect.width || 1)
    const desired = Math.max(
      2,
      Math.min(
        item.depth,
        Math.floor((event.clientX - rect.left) / (INDENT_STEP * scale)) + 1
      )
    )
    const chain = ancestors(snapshot.nodes, item.node.id),
      target = chain[chain.length - 1 - (item.depth - desired)] ?? item.node
    const siblings = childrenOf(snapshot.nodes, target.parent, archived).filter(
        node => node.id !== drag
      ),
      position = siblings.findIndex(node => node.id === target.id)
    dropOver(
      event,
      `before-${item.node.id}`,
      target.parent,
      target.id !== item.node.id
        ? target.id
        : position > 0
          ? siblings[position - 1].id
          : null,
      desired
    )
  }

  function handleNodeDragStart(
    event: React.DragEvent<HTMLDivElement>,
    item: PresentedNode
  ) {
    event.stopPropagation()
    setDrag(item.node.id)
    event.dataTransfer.setData('text/plain', item.node.id)
    event.dataTransfer.effectAllowed = 'move'
  }

  function handleNodeDragOver(
    event: React.DragEvent<HTMLDivElement>,
    item: PresentedNode
  ) {
    const children = childrenOf(snapshot.nodes, item.node.id, archived).filter(
      node => node.id !== drag
    )
    dropOver(
      event,
      item.node.id,
      item.node.id,
      children.at(-1)?.id ?? null,
      item.depth + 1
    )
  }

  function handleMapDragOver(event: React.DragEvent<HTMLDivElement>) {
    autoScroll.onDragOverCapture(event)
    if (!drag) return
    const elements = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-map-column]:not([data-map-composer-column])')]
    const geometry = elements.map(element => ({
      header: element.querySelector<HTMLElement>('[data-map-drag-face]')!.getBoundingClientRect(),
      rows: [...element.querySelectorAll<HTMLElement>('[data-map-drag-face]')].slice(1).map(row => row.getBoundingClientRect())
    }))
    // DOM-less component tests use their explicit row targets; the live canvas uses geometry.
    if (!geometry.some(column => column.header.bottom > column.header.top)) return
    const region = classifyDragRegion(event.clientX, event.clientY, geometry)
    if (!region) {
      event.preventDefault(); event.stopPropagation()
      setLanding(null); setRefused(null); event.dataTransfer.dropEffect = 'none'
      return
    }
    if (region.kind === 'band-gap') {
      let slot = region.slot
      const oldColumn = columns.findIndex(column => column.some(item => item.node.id === drag))
      if (region.ambiguous && oldColumn >= 0 && columns[oldColumn][0].node.id !== drag) slot = oldColumn + 1
      const after = columns.slice(0, slot).map(column => column[0].node.id).filter(id => id !== drag).at(-1) ?? null
      dropOver(event, 'band', view.root, after, 1)
      const row = event.currentTarget.querySelector<HTMLElement>('[data-map-columns]')!
      const bounds = row.getBoundingClientRect()
      const scale = bounds.width / (row.offsetWidth || bounds.width || 1)
      const x = slot === 0 ? geometry[0].header.left - 8 * scale
        : slot === geometry.length ? geometry.at(-1)!.header.right + 8 * scale
        : (geometry[slot - 1].header.right + geometry[slot].header.left) / 2
      setLanding({ key: 'band', parent: view.root, after, depth: 1, x: (x - bounds.left) / scale })
    } else if (region.kind === 'band-body') {
      handleNodeDragOver(event, columns[region.column][0])
    } else if (region.kind === 'column-body') {
      handleNodeDragOver(event, columns[region.column][region.row + 1])
    } else {
      const column = columns[region.column]
      const item = column[region.row + 1]
      if (item) handleGapDragOver(event, item, elements[region.column])
      else {
        const last = column.at(-1)!
        dropOver(event, `end-${last.node.id}`, column.length === 1 ? last.node.id : last.node.parent,
          column.length === 1 ? null : last.node.id === drag ? column.at(-2)?.node.id ?? null : last.node.id,
          Math.max(2, last.depth))
      }
    }
  }

  function composerLanding(column: PresentedNode[], index: number) {
    if (!composer || composer.parent === view.root) return null
    const anchor = composer.after ?? composer.parent
    const anchorIndex = column.findIndex(item => item.node.id === anchor)
    if (anchorIndex < 0) return null
    const anchorItem = column[anchorIndex]
    if (composer.after === null) return index === anchorIndex ? anchorItem.depth + 1 : null
    const next = column[index + 1]
    if (index < anchorIndex || (next && next.depth > anchorItem.depth)) return null
    // Only the last visible row in this anchor's subtree owns its composer.
    if (column.slice(anchorIndex + 1, index + 1).some(item => item.depth <= anchorItem.depth)) return null
    return composer.after ? anchorItem.depth : anchorItem.depth + 1
  }

  function insertionBar(column: PresentedNode[], index: number) {
    const depth = view.levels
    if (!writable || depth === 1 || composerLanding(column, index) !== null) return null
    const item = column[index]
    let parent: PresentedNode | undefined
    let after: string | null = null
    if (item.depth === depth - 1 && item.expanded) {
      parent = item
    } else {
      if (item.depth < depth || (column[index + 1]?.depth ?? 0) > depth) return null
      const sibling = column.slice(0, index + 1).reverse().find(candidate => candidate.depth <= depth)
      if (!sibling || sibling.depth !== depth) return null
      parent = column.find(candidate => candidate.node.id === sibling.node.parent)
      if (!parent?.expanded) return null
      after = sibling.node.id
    }
    const siblings = childrenOf(snapshot.nodes, parent.node.id, archived)
    const parentTitle = parent.node.title || t('boards:map.untitledNode')
    const empty = siblings.length === 0
    const label = empty ? t('boards:map.insertion.addChildTo', { parent: parentTitle }) : after === null
      ? t('boards:map.insertion.addBefore', { level: depth, sibling: siblings[0].title || t('boards:map.untitledNode'), parent: parentTitle })
      : t('boards:map.insertion.addAfter', { level: depth, sibling: snapshot.nodes.find(node => node.id === after)?.title || t('boards:map.untitledNode'), parent: parentTitle })
    const offset = (Math.max(0, depth - 2) - Math.max(0, item.depth - 2)) * INDENT_STEP
    // The next row reserves 5px for dragging; center this 7px control in the combined 12px gap.
    return <Tooltip label={empty ? t('boards:map.insertion.addChild') : label}><button
      type="button"
      data-map-insertion
      data-empty-children={empty || undefined}
      data-insertion-parent={parent.node.id}
      data-insertion-after={after ?? ''}
      className="flex h-[7px] translate-y-[2.5px] items-center justify-center gap-[6px] text-[var(--panel-map)] opacity-0 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--panel-map)]"
      style={{ marginLeft: offset, width: `calc(100% - ${offset}px)` }}

      aria-label={label}
      onClick={() => add(parent.node.id, after)}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() }}
    >
      <span aria-hidden="true" className="h-[2px] flex-1 rounded-full bg-current" />
      <svg className="shrink-0" aria-hidden="true" width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 3v10M3 8h10" /></svg>
      <span aria-hidden="true" className="h-[2px] flex-1 rounded-full bg-current" />
    </button></Tooltip>
  }

  const composerColumnIndex = composer?.parent === view.root
    ? (composer.after === null ? 0 : columns.findIndex(column => column[0].node.id === composer.after) + 1 || columns.length)
    : -1

  function composerForm(depth: number) {
    if (!composer) return null
    return (
      <form
        aria-label={t('boards:map.composer.label')}
        className={`${depth === 1 ? 'mt-[5px] ' : ''}flex w-full gap-[6px] rounded-[6px] border border-[var(--focus-blue)] px-[9px] py-[7px]`}
        style={{ backgroundColor: `var(--surface-${depth === 1 ? 4 : depth === 2 ? 2 : 0})` }}
        onSubmit={submitComposer}
      >
        <input
          autoFocus
          aria-label={t('boards:map.composer.title')}
          value={draft}
          className="w-full bg-transparent p-0 text-[11.5px] leading-[1.35] text-primary outline-none"
          style={{ caretColor: 'var(--panel-map)' }}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={handleComposerKeyDown}
        />
      </form>
    )
  }
  async function relocate() {
    setSettingsError('')
    try {
      const path = await window.electronAPI.openFolderDialog()
      if (path && window.confirm(t('boards:map.relocateConfirm', { path }))) await settingsAction({ operation: 'relocate', args: { map: snapshot.map.id, path } })
    } catch (reason) { setSettingsError(String(reason)) }
  }
  async function settingsAction(request: MapOperationRequest) {
    setSettingsError('')
    try { await onAction(request) } catch (reason) { setSettingsError(String(reason)) }
  }
  const path = [
    { id: null, title: snapshot.map.name },
    ...ancestors(snapshot.nodes, view.root).map(node => ({
      id: node.id,
      title: node.title || t('boards:map.untitledNode')
    }))
  ]
  const archiveBox = removing && (
            <div
              role="dialog"
              aria-label={t('boards:map.archiveSubtree.label')}
              className={`absolute z-40 flex ${narrow ? 'inset-x-3 bottom-3' : 'w-[394px]'} flex-col gap-[9px] rounded-[9px] border border-strong bg-surface-1 px-4 py-[15px]`}
              style={{ boxShadow: '0 6px 26px var(--shadow-node)' }} data-testid="map-archive-dialog"
            >
              <div className="text-[12.5px] leading-[1.4] text-primary">{t('boards:map.archiveSubtree.title')}</div>
              <p className="text-[11px] leading-[1.6] text-secondary [overflow-wrap:anywhere]">{t('boards:map.archiveSubtree.body', { title: snapshot.nodes.find(node => node.id === removing)?.title ?? '', count: snapshot.nodes.filter(node => node.id !== removing && ancestors(snapshot.nodes, node.id).some(parent => parent.id === removing)).length })}</p>
              <PanelButton variant="primary" accent="var(--panel-map)" style={{ padding: '4px 11px', fontSize: 11 }}
                onClick={() => {
                  onAction({ operation: 'archive', args: { id: removing } })
                  setRemoving(null)
                  if (covered) focusPane()
                }} data-testid="map-archive-confirm"
              >
                {t('boards:map.archiveSubtree.confirm')}
              </PanelButton>
              <button className="text-[11px] text-muted" onClick={() => { setRemoving(null); if (covered) focusPane() }} data-testid="map-archive-cancel">{t('boards:map.archiveSubtree.cancel')}</button>
            </div>
          )
  return (
    <section data-panel-key-scope
      ref={panel}
      tabIndex={-1}
      aria-label={t('boards:map.label')}
      className="relative flex h-full min-h-0 flex-col overflow-hidden bg-surface-0 text-primary"
      onMouseDown={event => {
        event.stopPropagation()
        if (
          !isTextSurfaceFocused(event.target) &&
          !(event.target as HTMLElement).closest('button,a')
        )
          panel.current?.focus()
        if (isEmptyMapSpace(event.target)) clearSelection()
      }}
      onKeyDown={event => { if (event.key === 'Escape' && settings) { event.preventDefault(); event.stopPropagation(); setSettings(false); if (covered) panel.current?.focus({ preventScroll: true }) } else handlePanelKeyDown(event) }} data-testid="map-panel"
    >
      <PanelTitleControls>
        <LevelsControl value={view.levels} onChange={selectLevels} />
        <SettingsButton sections={['General', 'Storage', ...(canManage ? ['Archive'] : [])]} label={t('boards:map.settings.button')} aria-expanded={settings} aria-pressed={settings} onClick={() => { setSettings(!settings); setDetail(null) }} />
        <PanelTitleExtras data-map-navigation>
          {stack.length > 0 && <HeaderIconButton label={t('boards:map.back')} onClick={back}><CaretLeft size={12} /></HeaderIconButton>}
          <div data-title-submenu aria-label={t('boards:map.breadcrumb.label')}>
            <Breadcrumb segments={path} count={childrenOf(snapshot.nodes, view.root).length} onNavigate={drill} />
          </div>
          {path.length === 1 && <DescriptionControl description={snapshot.map.description} editable={writable} accent="var(--panel-map)"
            onSave={description => { void settingsAction({ operation: 'settings', args: { description } }) }} />}
          <HeaderTextButton aria-pressed={archived} onClick={() => setArchived(!archived)}>{t('boards:map.archivedToggle')}</HeaderTextButton>
          <SearchField header titleStrip
            accent="var(--panel-map)"
            onShowArchived={() => setArchived(true)}
            inputRef={search}
            queryValue={query}
            onQueryChange={setQuery}
            records={snapshot.nodes.map(node => ({ id: node.id, title: node.title, context: foldedAncestorPath(node.path), archived: node.hidden }))}
            open={searchOpen}
            onOpen={() => setSearchOpen(true)}
            onClose={() => setSearchOpen(false)}
            onReveal={reveal}
          />
        </PanelTitleExtras>
      </PanelTitleControls>
      {!settings && settingsError && <p role="alert" className="text-[var(--status-failed)]">{settingsError}</p>}
      {beforeContent}
      <div ref={rowRef} className="relative flex min-h-0 flex-1">
        <div
          data-map-scroll
          data-fit-content
          {...inertWhen(covered)}
          className={`min-w-0 flex-1 overflow-auto bg-[var(--canvas-bg)] ${openedNode && detail && !narrow ? 'p-[11px]' : 'p-[14px]'}`}
          {...autoScroll}
          onDragOverCapture={handleMapDragOver}
          onDrop={drop} data-testid="map-scroll"
        >
          {columns.length === 0 && !composer && <div data-empty-map className="flex min-h-full items-center justify-center"><div className="flex w-[250px] flex-col items-center gap-[6px] rounded-[6px] border border-dashed border-subtle px-[9px] py-[11px] text-[10.5px] text-muted">{t('boards:map.empty.message')}{writable && <button className="flex items-center gap-[6px]" style={{ color: 'var(--panel-map)' }} onClick={() => add(view.root)}><svg aria-hidden="true" width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 3v10M3 8h10" /></svg>{t('boards:map.empty.addFirst')}</button>}</div></div>}
          <div data-map-columns className="relative flex min-w-max items-start gap-4">
            {landing?.key === 'band' && <div data-drop-indicator data-drop-orientation="vertical" data-landing-parent={landing.parent ?? ''} className="pointer-events-none absolute inset-y-0 w-[2px] bg-[var(--panel-map)]" style={{ left: landing.x }}><span data-drop-cap className="absolute top-0 h-[9px] w-[2px] rounded-[1px] bg-[var(--panel-map)]" /></div>}
            {columns.map((column, columnIndex) => (
              <Fragment key={column[0].node.id}><div
                data-map-column
                key={column[0].node.id}
                className="w-[250px] shrink-0"
              >
                {column.map((item, index) => (
                  <Fragment key={item.node.id}><div
                    data-map-row
                    style={{ marginLeft: Math.max(0, item.depth - 2) * INDENT_STEP }}
                  >
                    <div
                      data-drop-gap
                      className="h-[5px]"
                      style={{ marginLeft: -Math.max(0, item.depth - 2) * INDENT_STEP }}
                      onDragOver={event => handleGapDragOver(event, item)}
                      onDrop={drop}
                    >
                      {landing?.key === `before-${item.node.id}` && (
                        <div
                          data-drop-indicator
                          data-landing-parent={landing.parent ?? ''}
                          style={{
                            marginLeft: Math.max(0, landing.depth - 2) * INDENT_STEP
                          }}
                          className="relative h-[9px] -my-[3px] flex items-center"
                        ><span data-drop-cap className="h-[9px] w-[2px] shrink-0 rounded-[1px] bg-[var(--panel-map)]" /><span className="h-[2px] flex-1 bg-[var(--panel-map)]" /></div>
                      )}
                    </div>
                    <div
                      data-map-drag-face
                      draggable={writable && !item.node.hidden && editingTitle !== item.node.id}
                      onDragStart={event => handleNodeDragStart(event, item)}
                      onDragEnd={() => {
                        setDrag(null)
                        setLanding(null)
                        setRefused(null)
                      }}
                      onDragOver={event => handleNodeDragOver(event, item)}
                      onDrop={drop}
                    >
                      <NodeFace
                        item={item}
                        dragState={refused === item.node.id ? 'refused' : landing?.key === item.node.id ? 'into' : drag === item.node.id ? 'ghost' : undefined}
                        handoffDirection={handoffDirection(snapshot.handoff, item.node.id)}
                        selected={view.selected === item.node.id}
                        writable={writable}
                        editing={editingTitle === item.node.id}
                        setEditing={editing => setEditingTitle(editing ? item.node.id : null)}
                        onRename={title => onAction({ operation: 'edit', args: { id: item.node.id, title } })}
                        onOpen={() => open(item.node.id)}
                        onToggle={() => toggle(item.node.id)}
                        onDrill={() => drill(item.node.id)}
                        onAdd={() => add(item.node.parent, item.node.id)}
                        onMenu={event => {
                          event.preventDefault()
                          event.stopPropagation()
                          setMenuPosition({ x: event.clientX, y: event.clientY })
                          setMoving(false)
                          setMenu(item.node.id)
                        }}
                      />

                    </div>
                    {insertionBar(column, index)}
                    {index === column.length - 1 && (
                      <div
                        className={composerLanding(column, index) !== null ? 'h-0' : 'h-6'}
                        onDragOver={event =>
                          dropOver(
                            event,
                            `end-${item.node.id}`,
                            item.node.parent,
                            item.node.id,
                            item.depth
                          )
                        }
                        onDrop={drop}
                      >
                        {landing?.key === `end-${item.node.id}` && (
                          <div
                            data-drop-indicator
                            className="relative h-[9px] -my-[3px] flex items-center"
                          ><span data-drop-cap className="h-[9px] w-[2px] shrink-0 rounded-[1px] bg-[var(--panel-map)]" /><span className="h-[2px] flex-1 bg-[var(--panel-map)]" /></div>
                        )}
                      </div>
                    )}
                  </div>{composerLanding(column, index) !== null && <div data-map-composer-row style={{ marginLeft: Math.max(0, composerLanding(column, index)! - 2) * INDENT_STEP, paddingTop: 12, paddingBottom: index < column.length - 1 ? 7 : 12 }}>{composerForm(composerLanding(column, index)!)}</div>}</Fragment>
                ))}
              </div>
              {composerColumnIndex === columnIndex + 1 && <div data-map-column data-map-composer-column className="w-[250px] shrink-0">{composerForm(1)}</div>}
              </Fragment>
            ))}
            {composerColumnIndex === 0 && <div data-map-column data-map-composer-column className="w-[250px] shrink-0">{composerForm(1)}</div>}
          </div>
          {menu && <ContextMenu x={menuPosition.x} y={menuPosition.y} minWidth={210} label={t('boards:map.nodeMenu.label')} onClose={() => setMenu(null)}>
            {moving ? <>
              <div className="mb-[4px] flex h-[26px] items-center gap-[7px] border-b border-subtle px-[8px] text-[11px] tracking-[0.03em] text-muted"><button aria-label={t('boards:map.nodeMenu.back')} style={{ height: 26, padding: 0 }} onClick={() => setMoving(false)}><Caret direction="left" strokeWidth={1.8} /></button>{t('boards:map.nodeMenu.moveHeader')}</div>
              {[{ id: null, title: snapshot.map.name }, ...snapshot.nodes.filter(node => node.id !== menu && !node.hidden && !ancestors(snapshot.nodes, node.id).some(ancestor => ancestor.id === menu))].map(target => <button role="menuitem" key={target.id ?? 'root'} onClick={() => { onAction({ operation: 'move', args: { id: menu, parent: target.id } }); setMenu(null) }}>{target.title}</button>)}
            </> : <>
              <button role="menuitem" onClick={() => { open(menu); setMenu(null) }}>{t('boards:map.nodeMenu.open')}<kbd>↵</kbd></button>
              <button role="menuitem" onClick={() => { drill(menu); setMenu(null) }}>{t('boards:map.nodeMenu.drill')}</button>
              {writable && <>
                <button role="menuitem" onClick={() => { const node = snapshot.nodes.find(node => node.id === menu)!; add(node.parent, node.id); setMenu(null) }}>{t('boards:map.nodeMenu.addSibling')}</button>
                <button role="menuitem" onClick={() => { add(menu); setMenu(null) }}>{t('boards:map.nodeMenu.addChild')}</button>
                <button role="menuitem" onClick={() => setMoving(true)}>{t('boards:map.nodeMenu.move')}<Caret aria-label={t('boards:map.nodeMenu.submenu')} aria-hidden={false} strokeWidth={1.7} /></button>
                <button role="menuitem" onClick={() => remove(menu)}>{t('boards:map.nodeMenu.archive')}</button>
              </>}
            </>}
          </ContextMenu>}
          {!narrow && archiveBox}
        </div>
        {settings && <SettingsSheet fill={covered} title={t('boards:map.settings.title')} closeLabel={t('boards:map.settings.close')} accent="var(--panel-map)" onClose={() => setSettings(false)}>
          <SheetSection title={t('boards:map.settings.general')}><SheetField label={t('boards:map.settings.name')} value={snapshot.map.name} onSave={canManage ? name => { if (name.trim()) void settingsAction({ operation: 'rename', args: { name: name.trim() } }) } : undefined} /><SheetField label={t('boards:map.settings.description')} value={snapshot.map.description ?? ''} multiline onSave={canManage ? description => { void settingsAction({ operation: 'settings', args: { description } }) } : undefined} /></SheetSection>
          <SheetSection title={t('boards:map.settings.storage')}><p className="break-all font-mono text-[10.5px] text-secondary">{snapshot.map.path}</p>{snapshot.map.class === 'scratch' && <p className="mt-2 flex items-center gap-[7px] text-[11px] text-[var(--activity-orange)]"><Warning size={12} aria-hidden className="shrink-0" />{t('boards:map.settings.scratch')}{canManage && <button className="rounded-[6px] border border-strong px-[9px] py-[2px] text-[10.5px] text-primary" onClick={() => { void relocate() }}>{t('boards:map.settings.relocate')}</button>}</p>}</SheetSection>
          {canManage && <SheetSection title={t('boards:map.settings.archive')} hideHeading>{snapshot.map.archived_at ? <span className="text-[11.5px] text-muted">{t('boards:map.settings.archived')}</span> : <button className="text-[11.5px] text-[var(--status-failed)]" onClick={() => { void settingsAction({ operation: 'archiveMap', args: {} }) }}>{t('boards:map.settings.archiveMap')}</button>}</SheetSection>}
          {settingsError && <p role="alert" className="px-[14px] text-[10.5px] text-[var(--status-failed)]">{settingsError}</p>}
        </SettingsSheet>}
        {openedNode && detail && (
          <NodeDetailPane
            key={openedNode.id}
            fill={covered}
            memory={memory?.pane}
            node={openedNode}
            changed={handoffTouches(snapshot.handoff, openedNode.id)} changedSections={handoffSections(snapshot.handoff, openedNode.id)}
            nodes={snapshot.nodes}
            actors={actors}
            writable={writable}
            archived={archived}
            onShowArchived={() => setArchived(true)}
            firstUnreadIndex={detail.unread}
            focusComment={focusComment?.nodeId === openedNode.id ? focusComment : undefined}
            onAction={onAction}
            onLink={onLink}
            onClose={() => {
              setDetail(null)
              panel.current?.focus()
            }}
            onReveal={reveal}
            onRemove={remove}
          />
        )}
        {narrow && archiveBox}
      </div>
      <PendingStrip accent="var(--panel-map)" {...snapshot.handoff} actorName={id => actors.find(actor => actor.id === id)?.displayName ?? id} onReview={id => { if (snapshot.nodes.find(node => node.id === id)?.hidden) setArchived(true); reveal(id); open(id, true) }} onRelease={note => onAction({ operation: 'release', args: { map: snapshot.map.id, note } })} onSeen={id => onAction({ operation: 'seen', args: { map: snapshot.map.id, id } })} onDismiss={onDismissHandoff} />
    </section>
  )
}
