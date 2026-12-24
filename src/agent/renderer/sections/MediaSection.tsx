import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowSquareOut } from '@phosphor-icons/react'
import { t } from '../../../shared/i18n'
import type { ChatMessageTarget } from '../../../shared/panelRevealTarget'
import { formatPaneTime } from '../../../renderer/shared/paneTimestamp'
import { getActiveTheme, subscribeTheme } from '../../../renderer/lib/themeManager'
import { renderMermaid } from '../../../renderer/shared/mermaidRenderer'
import type { CodingMessage } from '../codingStore'
import { parseSlideImages } from '../SlideImagesRow'
import { parseFrameResult } from '../MediaFramesRow'
import { usePictureUrl } from '../FrameThumbnail'
import { openInlineImage } from '../../../renderer/panels/inlineImage'
import { activityPath } from '../../../shared/activityPath'
import { openActivityFile } from '../activityNavigation'
import { requestChatJump } from '../chatJumpRequests'
import { highlightChatRow } from '../chatJump'
import { Section } from './Section'

interface Item {
  kind: 'slide' | 'frame' | 'diagram' | 'image'
  id: string
  position:number
  at?: number
  target: Omit<ChatMessageTarget, 'chatId'>
  label: string
  path?: string
  dataUrl?: string
  source?: string
}

export function mediaItems(messages: CodingMessage[]) {
  const result: Item[] = []
  for (const m of messages) {
    if (m.type !== 'tool' && m.type !== 'user' && m.type !== 'assistant') continue
    const target = { role: m.type, entryId: m.entryId, text: m.type === 'tool' ? '' : m.text,
      toolCallId: m.type === 'tool' ? m.toolCallId : undefined }
    const base = { position:0, id: m.id, target, at: m.createdAt }
    if (m.type === 'tool') {
      if (m.name === 'pptx_render') for (const slide of parseSlideImages(m.result)) {
        result.push({ ...base, kind: 'slide', label: t('chat:activity.slideLabel', { n: slide.slide }), path: slide.path })
      }
      if (m.name === 'media_frame') for (const frame of parseFrameResult(m.result).frames) {
        result.push({ ...base, kind: 'frame', label: frame.timeLabel, path: frame.path })
      }
    } else if (m.type === 'user') {
      for (const image of m.images ?? []) result.push({ ...base, kind: 'image', path: image.path,
        label: image.fileName || t('overview:chatMedia.image'), dataUrl: 'data:' + image.mimeType + ';base64,' + image.data })
    } else {
      for (const match of m.text.matchAll(/```mermaid\s+([\s\S]*?)```|!\[([^\]]*)\]\(([^)]+)\)/g)) {
        if (match[1] !== undefined) result.push({ ...base, kind: 'diagram', source: match[1], label: t('overview:chatMedia.diagram') })
        else result.push({ ...base, kind: 'image', label: match[2] || t('overview:chatMedia.image'),
          ...(match[3].startsWith('data:image/') ? { dataUrl: match[3] } : { path: match[3] }) })
      }
    }
  }
  const counts=new Map<string,number>()
  for (const item of result) {
    const key=item.id+':'+item.kind
    item.position=counts.get(key) ?? 0
    counts.set(key,item.position+1)
  }
  return result
}

function stamp(at: number) {
  const date = new Date(at)
  const today = new Date()
  const label = date.toDateString() === today.toDateString() ? t('overview:chatMedia.today')
    : date.toLocaleDateString('en-US', today.getTime() - at < 7 * 86400000 ? { weekday: 'short' } : { month: 'short', day: 'numeric' })
  return label + ' ' + formatPaneTime(date)
}

type Context = { workspaceId: string; rootPath?: string; chatId: string }

function Thumbnail({ item, workspaceId, rootPath = '', chatId }: Context & { item: Item }) {
  const button = useRef<HTMLButtonElement>(null)
  const [current, setCurrent] = useState(false)
  const [diagram, setDiagram] = useState<string>()
  const theme = useSyncExternalStore(subscribeTheme, () => getActiveTheme().type)
  const path=item.path && activityPath(item.path,rootPath).fullPath
  const url = usePictureUrl(path ? { path, workspaceId } : { dataUrl: item.dataUrl ?? '' })
  const src = item.source ? diagram : url
  const row = useCallback(() => {
    const message=button.current?.closest('[data-cate-agent-host]')?.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(item.id) + '"]')
    const selector=item.kind==='diagram'?'[data-mermaid-diagram]':item.target.role==='assistant'?'img':'[data-frame-thumbnail]'
    return message?.querySelectorAll<HTMLElement>(selector)[item.position] ?? message
  }, [item.id, item.kind, item.target.role, item.position])
  useEffect(() => {
    if (!item.source) return
    let live = true
    void renderMermaid(item.source, theme, () => live).then(svg => {
      if (live && svg) setDiagram('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg))
    }).catch(() => { if (live) setDiagram(undefined) })
    return () => { live = false }
  }, [item.source, theme])
  useEffect(() => {
    const message = row()
    if (!message || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setCurrent(entry.isIntersecting), { root: message.closest('[data-pi-transcript]') })
    observer.observe(message)
    return () => observer.disconnect()
  }, [row])
  function jump() {
    const message = row()
    if (message) highlightChatRow(message)
    else requestChatJump({ ...item.target, chatId })
  }
  return <div>
    <button ref={button} type="button" onClick={jump} className={'block w-full overflow-hidden rounded-[10px] border bg-surface-2 text-left ' + (current ? 'border-[var(--focus-blue)]' : 'border-subtle')}>
      {src && <img alt="" className="h-[120px] w-full bg-surface-1 object-contain" src={src}/>}
      <span className="block truncate px-2.5 py-2 text-[12.5px] text-secondary">{item.label}</span>
    </button>
    <div className="mx-0.5 mt-1.5 flex items-center gap-1.5 text-xs tabular-nums text-muted">
      {item.at !== undefined && <time dateTime={new Date(item.at).toISOString()}>{stamp(item.at)}</time>}
      <button type="button" aria-label={t('overview:chatMedia.open')} className="ml-auto grid size-6 place-items-center rounded hover:bg-hover"
        onClick={() => {
          if (path) void openActivityFile({ workspaceId, rootPath }, path).catch(jump)
          else if (src) openInlineImage(workspaceId,item.label,src)
          else jump()
        }}><ArrowSquareOut size={13}/></button>
    </div>
  </div>
}

export function MediaSection({ items, ...context }: Context & { items: Item[] }) {
  return <Section kind="media" title={t('overview:chatMedia.title')} count={items.length}>
    <div className="flex flex-col gap-3 p-2.5">
      {items.map((item, index) => <Thumbnail key={item.id + index} item={item} {...context}/>)}
    </div>
  </Section>
}
