import { BRAND } from '../../shared/brand'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Actor } from '../../shared/types'
import type { CardComment } from '../../shared/boards'
import { ActorDot } from './ActorDot'
import CloseMark from './CloseMark'
import { formatPaneTimestamp } from './paneTimestamp'
import Markdown, { type FollowLink } from './MarkdownContent'
import { useT } from '../i18n'
/** A comment to bring into view and highlight briefly, e.g. a search result.
 *  `token` changes on every request, so the same comment can be shown again. */
export interface CommentFocus { index: number; token: number }
const FOCUS_HIGHLIGHT_MS = 1600

export default function CardComments({ comments, actors, firstUnreadIndex = null, onLink, writable = false, onDelete, accent = 'var(--panel-kanban)', focus }: { scale?: 'map' | 'board'; writable?: boolean; onDelete?: (index: number, timestamp: string, author: string, text: string) => void; accent?: string; comments: CardComment[]; actors: Actor[]; firstUnreadIndex?: number | null; onLink?: FollowLink; focus?: CommentFocus }) {
  const t = useT()
  const target = useRef<HTMLDivElement>(null)
  const cursor = useRef({ comments, source: firstUnreadIndex, boundary: firstUnreadIndex })
  if (cursor.current.source !== firstUnreadIndex) cursor.current = { comments, source: firstUnreadIndex, boundary: firstUnreadIndex }
  else if (cursor.current.comments !== comments) {
    const identity = (comment: CardComment) => JSON.stringify([comment.timestamp, comment.author, comment.text])
    const remaining = new Map<string, number>()
    for (const comment of comments) remaining.set(identity(comment), (remaining.get(identity(comment)) ?? 0) + 1)
    let removedBefore = 0
    cursor.current.comments.forEach((comment, index) => {
      const key = identity(comment), count = remaining.get(key) ?? 0
      if (count > 0) remaining.set(key, count - 1)
      else if (cursor.current.boundary !== null && index < cursor.current.boundary) removedBefore++
    })
    const boundary = cursor.current.boundary === null ? null : cursor.current.boundary - removedBefore
    cursor.current = { comments, source: firstUnreadIndex, boundary: boundary !== null && boundary < comments.length ? boundary : null }
  }
  const unreadBoundary = cursor.current.boundary
  useLayoutEffect(() => { target.current?.scrollIntoView?.({ block: 'nearest' }) }, [unreadBoundary])
  const list = useRef<HTMLDivElement>(null)
  const [highlighted, setHighlighted] = useState<number | null>(null)
  // Declared after the unread scroll, so a requested comment wins over it.
  useLayoutEffect(() => {
    if (!focus || focus.index >= comments.length) return
    list.current?.querySelector<HTMLElement>(`[data-comment-index="${focus.index}"]`)?.scrollIntoView?.({ block: 'center' })
    setHighlighted(focus.index)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new request scrolls
  }, [focus?.token])
  useEffect(() => {
    if (highlighted === null) return
    const timer = setTimeout(() => setHighlighted(null), FOCUS_HIGHLIGHT_MS)
    return () => clearTimeout(timer)
  }, [highlighted, focus?.token])
  return <div ref={list} aria-label={t('boards:shared.comments.label')} className="flex flex-col">{comments.map((comment, index) => {
    const actor = actors.find(actor => actor.id === comment.author)
    const name = comment.author === 'system:cate' ? BRAND.name : actor?.displayName ?? comment.author
    return <Fragment key={`${comment.timestamp}-${index}`}>{index === unreadBoundary && <div data-unread-divider style={{ color: accent }} className="flex items-center gap-[7px] text-[9px]"><hr className="flex-1 border-subtle" />{t('boards:shared.comments.new')}<hr className="flex-1 border-subtle" /></div>}<div ref={index === (unreadBoundary ?? comments.length - 1) ? target : undefined} data-comment-index={index} {...(highlighted === index ? { 'data-comment-focused': '' } : {})} className={`flex flex-col gap-[7px] py-[11px] transition-colors duration-500 ${index > 0 ? 'border-t border-subtle' : ''}`} style={highlighted === index ? { background: `color-mix(in srgb, ${accent} 16%, transparent)`, boxShadow: `inset 2px 0 0 ${accent}` } : undefined}>
      <div className="flex items-center gap-1.5 text-[10.5px] text-primary"><ActorDot actor={actor} /><span>{name}</span><time className="ml-auto text-[9.5px] tabular-nums text-muted opacity-70">{formatPaneTimestamp(comment.timestamp)}</time>{writable && onDelete && <button type="button" aria-label={t('boards:shared.comments.delete', { name })} onMouseDown={event => event.preventDefault()} onClick={() => onDelete(index, comment.timestamp, comment.author, comment.text)}><CloseMark row size={12} /></button>}</div>
      <div className="text-[11.5px] leading-[1.5] text-secondary select-text cursor-text"><Markdown text={comment.text} onLink={onLink} /></div>
    </div></Fragment>
  })}</div>
}
