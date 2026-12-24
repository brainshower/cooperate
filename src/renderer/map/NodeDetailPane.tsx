import { EditButton } from '../shared/InlineTitle'
import { useRef } from 'react'
import type { Actor } from '../../shared/types'
import type { MapNodeView } from '../../shared/maps'
import DockResizeHandle from '../docking/DockResizeHandle'
import EditableBody from '../shared/EditableBody'
import CreatedLine from '../shared/CreatedLine'
import { ActorDot } from '../shared/ActorDot'
import CardComments, { type CommentFocus } from '../shared/CardComments'
import { DETAIL_MIN_WIDTH } from '../shared/pane'
import { usePaneWidth } from '../shared/usePaneWidth'
import type { FollowLink } from '../shared/MarkdownContent'
import CloseMark from '../shared/CloseMark'
import PanelButton from '../shared/PanelButton'
import CommentComposer from '../shared/CommentComposer'
import RelatedList from './RelatedList'
import { ancestors, childrenOf } from './presentation'
import { useMapMemoryState, type MapPaneMemory } from './panelMemory'
import type { MapAction } from './MapView'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
export default function NodeDetailPane({
  node,
  changed,
  changedSections = [],
  nodes,
  actors,
  writable,
  archived,
  onShowArchived,
  firstUnreadIndex,
  focusComment,
  onLink,
  onAction,
  onClose,
  onReveal,
  onRemove,
  fill = false,
  memory
}: {
  /** Cover the map instead of standing beside it (a narrow panel). */
  fill?: boolean
  changed?: boolean
  changedSections?: string[]
  memory?: MapPaneMemory
  node: MapNodeView
  nodes: MapNodeView[]
  actors: Actor[]
  writable: boolean
  archived: boolean
  onShowArchived: () => void
  firstUnreadIndex: number | null
  /** A comment to bring into view, e.g. from a search result. */
  focusComment?: CommentFocus
  onLink?: FollowLink
  onAction: MapAction
  onClose: () => void
  onReveal: (id: string) => void
  onRemove: (id: string) => void
}) {
  const sectionMark = (section: string) => ({ 'data-changed-section': changedSections.includes(section) ? section : undefined, style: { borderWidth: 1, borderStyle: 'solid', borderColor: changedSections.includes(section) ? 'var(--border-subtle)' : 'transparent', borderLeftWidth: 2, borderLeftColor: changedSections.includes(section) ? 'var(--panel-map)' : 'transparent', borderRadius: 6, padding: '7px 9px', background: changedSections.includes(section) ? 'var(--surface-2)' : undefined } })
  const t = useT()
  const titleInput = useRef<HTMLInputElement>(null)
  const pane = useRef<HTMLElement | null>(null)
  const author = actors.find(actor => actor.id === node.author)
  const [width, setWidth] = useMapMemoryState(memory?.width, DETAIL_MIN_WIDTH),
    [comment, setComment] = useMapMemoryState(memory?.comment, '')
  const { paneRef, drawn, dragged } = usePaneWidth(pane, width)
  const [title, setTitle] = useMapMemoryState(memory?.title, null)
  const [body, setBody] = useMapMemoryState(memory?.body, { editing: false, draft: node.description, expanded: false })
  function submitComment() {
    if (!comment.trim()) return
    onAction({ operation: 'comment', args: { id: node.id, text: comment } })
    setComment('')
    pane.current?.focus()
  }
  function commitTitle(event: React.FocusEvent<HTMLInputElement>) {
    if (writable && event.target.value !== node.title)
      onAction({
        operation: 'edit',
        args: { id: node.id, title: event.target.value }
      })
  }

  function handleTitleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.value = node.title
      setTitle(null)
      pane.current?.focus()
    } else if (!event.nativeEvent.isComposing && event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      pane.current?.focus()
    }
  }


  return (
    <aside
      ref={paneRef}
      tabIndex={-1}
      aria-label={t('boards:map.detail.label')}
      data-handoff-accent={changed || undefined}
      style={fill ? undefined : { width: drawn, minWidth: DETAIL_MIN_WIDTH }}
      className={`flex overflow-hidden bg-surface-1 text-xs ${fill ? 'absolute inset-0 z-30' : 'shrink-0 border-l border-subtle'}`} data-testid="map-node-details"
    >
      {!fill && <DockResizeHandle
        variant="pane" direction="horizontal"
        onResize={delta => setWidth(value => dragged(value, delta))}
      />}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden"
      ><div data-pane-head className="shrink-0 border-b border-subtle px-[12px] py-[11px]">
        <div data-pane-row="identity" className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="mb-[6px] flex gap-[6px] text-[9px] tracking-[0.05em]"><span className="text-muted">{nodes.find(parent => parent.id === node.parent)?.title ?? t('boards:map.detail.rootParent')}</span><span className="text-muted opacity-60">/</span><span style={{ color: 'var(--panel-map)' }}>{t('boards:map.detail.level', { level: ancestors(nodes, node.id).length })}</span></div>
            <div className="flex items-center gap-1">
            <input ref={titleInput}
              key={node.title}
              aria-label={t('boards:map.detail.title')}
              defaultValue={title?.base === node.title ? title.value : node.title}
              onChange={event => setTitle({ base: node.title, value: event.target.value })}
              readOnly={!writable}
              className="min-w-0 flex-1 rounded bg-surface-1 text-[13px] focus:ring-1 focus:ring-[var(--focus-blue)] leading-[1.35] text-primary"
              onBlur={commitTitle}
              onKeyDown={handleTitleKeyDown}
            />
            {writable && <EditButton label={t('boards:shared.editTitle')} onEdit={() => { titleInput.current?.focus(); titleInput.current?.select() }} />}
          </div>
            <CreatedLine created={node.created_at} updated={node.updated_at} />
            <div data-attribution className="mt-[4px] flex items-baseline gap-[4px] text-[10px] leading-[1.6] text-muted">
              <Trans ns="boards" i18nKey="map.detail.createdBy" components={{
                label: <span className="shrink-0" />,
                dot: <ActorDot actor={author} />,
                name: <span className="min-w-0 [overflow-wrap:anywhere]">{author?.displayName ?? node.author ?? t('boards:map.detail.unknownAuthor')}</span>
              }} />
            </div>
          </div>
          <button aria-label={t('boards:map.detail.close')} onClick={onClose}>
            <CloseMark size={12} />
          </button>
        </div>
        <div data-pane-row="state" className="mt-[8px] flex items-center gap-2 py-2">
          {writable && (
            <PanelButton variant="outline" accent="var(--panel-map)"
              style={{ height: 22, borderRadius: 6, padding: '0 9px', borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }} className="h-[22px] rounded-[6px] px-[9px] text-[10.5px] text-secondary"
              onClick={() =>
                node.archived_at
                  ? onAction({ operation: 'restore', args: { id: node.id } })
                  : onRemove(node.id)
              } data-testid="map-node-archive-action"
            >
              {node.archived_at ? t('boards:map.detail.restore') : t('boards:map.detail.archive')}
            </PanelButton>
          )}
        </div>
        {/* eslint-disable-next-line i18next/no-literal-string -- section ID */}
        </div><div data-pane-sections className="min-h-0 flex-1 overflow-y-auto p-3"><section {...sectionMark('body')} aria-label={t('boards:map.detail.body')} className="mb-5">
          <EditableBody
            accent="var(--panel-map)"
            text={node.description}
            editorState={body}
            onEditorStateChange={setBody}
            writable={writable}
            onCommit={body =>
              onAction({ operation: 'edit', args: { id: node.id, body } })
            }
            onLink={onLink}
          />
        </section>
        <section aria-label={t('boards:map.detail.children.label')} className="mb-5">
          {/* eslint-disable-next-line i18next/no-literal-string -- section ID */}
          <h3 className="mb-2 text-[9px] tracking-[0.07em] text-muted">{t('boards:map.detail.children.heading', { count: childrenOf(nodes, node.id, archived).length })}</h3><div {...sectionMark('children')}>
          {childrenOf(nodes, node.id, archived).length === 0 && <p className="py-1 text-muted">{t('boards:map.detail.children.empty')}</p>}
          {childrenOf(nodes, node.id, archived).map(child => (
            <button
              className={`block py-1 text-left ${child.hidden ? 'opacity-40' : ''}`}
              key={child.id}
              onClick={() => onReveal(child.id)} data-testid="map-node-child"
            >
              {/* eslint-disable-next-line i18next/no-literal-string -- arrow glyph */}
              <span className="flex gap-[7px]"><span className="text-[10px] text-muted">↳</span><span className="text-[11px] text-secondary">{child.title || t('boards:map.untitledNode')}</span></span>
            </button>
          ))}
        </div></section>
        <RelatedList
          // eslint-disable-next-line i18next/no-literal-string -- section ID
          contentMark={sectionMark('related')}
          memory={memory}
          node={node}
          nodes={nodes}
          writable={writable}
          archived={archived}
          onShowArchived={onShowArchived}
          onAction={onAction}
          onReveal={onReveal}
        />
        {/* eslint-disable-next-line i18next/no-literal-string -- section ID */}
        <section aria-label={t('boards:map.detail.comments.label')} className="mt-5"><h3 className="mb-2 text-[9px] tracking-[0.07em] text-muted">{t('boards:map.detail.comments.heading', { count: node.comments.length })}</h3>{node.comments.length > 0 && <div {...sectionMark('comments')}>
          <CardComments
            accent="var(--panel-map)" writable={writable}
            onDelete={(index, timestamp, author, text) => onAction({ operation: 'uncomment', args: { id: node.id, index, timestamp, author, text } })}
            comments={node.comments}
            actors={actors}
            firstUnreadIndex={firstUnreadIndex}
            onLink={onLink}
            focus={focusComment}
          />
        </div>}</section>
      </div>
      {writable && <CommentComposer value={comment} onChange={setComment} onSubmit={submitComment} onCancel={() => { setComment(''); pane.current?.focus() }} accent="var(--panel-map)" />}
      </div>
    </aside>
  )
}
