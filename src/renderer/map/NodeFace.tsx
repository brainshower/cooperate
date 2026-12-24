import InlineTitle, { useFaceClick } from '../shared/InlineTitle'
import { Chat } from '@phosphor-icons/react'
import Caret from '../shared/Caret'
import type { HandoffDirection } from '../shared/PendingStrip'
import type { PresentedNode } from './presentation'
import { useT } from '../i18n'
export default function NodeFace({ item, dragState, selected, handoffDirection, unread, onOpen, onToggle, onDrill, onAdd, onMenu, editing, setEditing, onRename, writable }: {
  editing: boolean; setEditing: (editing: boolean) => void; onRename: (title: string) => void
  dragState?: 'ghost' | 'into' | 'refused'; handoffDirection?: HandoffDirection; unread?: boolean; item: PresentedNode; selected: boolean; writable: boolean
  onOpen: () => void; onToggle: () => void; onDrill: () => void; onAdd: () => void; onMenu: (event: React.MouseEvent) => void
}) {
  const t = useT()
  const openAfterClick = useFaceClick(onOpen)
  const changed = !!handoffDirection
  const changeColor = handoffDirection === 'outgoing' ? 'var(--text-muted)' : 'var(--panel-map)'
  const { node, chrome, expanded } = item
  const section = chrome === 'section'
  const surface = `var(--surface-${item.depth === 1 ? 4 : item.depth === 2 ? 2 : 0})`
  const hasUnread = unread ?? (node.firstUnreadIndex !== null && node.firstUnreadIndex !== undefined)
  return <div data-handoff-accent={changed || undefined} data-handoff-direction={handoffDirection ?? undefined} style={{ opacity: dragState === 'ghost' ? 0.45 : undefined,
    borderWidth: dragState ? 1 : undefined, borderStyle: dragState === 'ghost' ? 'dashed' : dragState ? 'solid' : undefined,
    borderLeftWidth: dragState ? 1 : changed ? 2 : undefined,
    borderLeftColor: dragState === 'ghost' ? 'var(--border-strong)' : dragState === 'into' ? 'var(--panel-map)' : dragState === 'refused' ? 'var(--activity-orange)' : changed ? changeColor : selected ? 'var(--focus-blue)' : undefined,
    borderTopColor: dragState === 'ghost' ? 'var(--border-strong)' : dragState === 'into' ? 'var(--panel-map)' : dragState === 'refused' ? 'var(--activity-orange)' : selected ? 'var(--focus-blue)' : undefined,
    borderRightColor: dragState === 'ghost' ? 'var(--border-strong)' : dragState === 'into' ? 'var(--panel-map)' : dragState === 'refused' ? 'var(--activity-orange)' : selected ? 'var(--focus-blue)' : undefined,
    borderBottomColor: dragState === 'ghost' ? 'var(--border-strong)' : dragState === 'into' ? 'var(--panel-map)' : dragState === 'refused' ? 'var(--activity-orange)' : selected ? 'var(--focus-blue)' : undefined,
    backgroundColor: dragState === 'into' || dragState === 'refused' ? `color-mix(in srgb, var(--${dragState === 'into' ? 'panel-map' : 'activity-orange'}) 13%, var(--surface-2))` : selected ? `color-mix(in srgb, var(--focus-blue) 15%, ${surface})` : surface }} data-node-face data-node-id={node.id} data-chrome={chrome} data-archived={node.hidden || undefined} aria-selected={selected} className={`group relative flex items-start gap-[8px] text-[11.5px] leading-[1.35] rounded-[6px] border border-subtle px-[9px] py-[7px] hover:border-strong ${section ? 'mt-[6px] mb-[8px]' : ''} ${node.hidden ? 'opacity-40' : ''}`} onClick={openAfterClick} onDoubleClick={onDrill} onContextMenu={onMenu} data-testid="node-face">
    <span data-caret-gutter className="inline-flex w-[9px] shrink-0 justify-center pt-[2px]">{node.child_count > 0 && <button aria-label={expanded ? t('boards:map.node.collapse', { title: node.title }) : t('boards:map.node.expand', { title: node.title })} aria-expanded={expanded} onClick={event => { event.stopPropagation(); onToggle() }}><Caret size={9} direction={expanded ? 'down' : 'right'} /></button>}</span>
    <InlineTitle node title={node.title} editing={editing} setEditing={setEditing} onCommit={writable ? onRename : undefined}
      className={`min-w-0 break-words text-primary leading-[1.35] ${section ? 'text-[11px] tracking-[0.01em]' : 'text-[11.5px]'}`} />
    <span data-face-hints className="mt-[2px] flex shrink-0 flex-col items-end gap-[4px] text-muted">{node.child_count > 0 && !expanded && <span data-child-count className="min-w-[9px] text-right text-[9px] tabular-nums">{node.child_count}</span>}{node.comments.length > 0 && <Chat data-thread-marker aria-label={hasUnread ? t('boards:map.node.unreadComments') : t('boards:map.node.comments')} size={10} weight={hasUnread ? 'fill' : 'regular'} className={hasUnread ? 'text-[var(--panel-map)]' : 'text-muted opacity-75'} />}</span>
    <span className={`mt-[2px] flex flex-col ${section ? '' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'}`}>{writable && <button aria-label={t('boards:map.node.addSibling', { title: node.title })} onClick={event => { event.stopPropagation(); onAdd() }}><svg width={section ? 9 : 10} height={section ? 9 : 10} viewBox="0 0 16 16" fill="none" stroke={section ? 'var(--text-muted)' : 'var(--panel-map)'} strokeWidth="2"><path d="M8 3v10M3 8h10" /></svg></button>}</span>
  </div>
}
