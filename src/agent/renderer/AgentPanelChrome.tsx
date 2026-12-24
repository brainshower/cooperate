import { ContextChip } from './ContextChip'
import type { ComposerContextChip } from './contextAttachments'
import type { AgentOverview } from '../../shared/agentOverview'
import { ViewMenu, type ViewProps } from './header/ViewMenu'
import { AgentHeader } from './header/AgentHeader'
import { SlideOutButton } from './header/SlideOutButton'
import { CODING_THINKING_LEVELS } from '../../shared/codingThinkingLevels'
// =============================================================================
// AgentPanelChrome — extra UI surfaces for the agent panel:
//   • QueueBadges      — small chips for pending steering / follow-up messages
//   • ExtensionWidget   — extension setWidget() lines (above/below editor)

//   • ImageChips / ImageAttachButton — image attachment helpers
//   • ThinkingLevelPicker — reasoning level dropdown
// =============================================================================

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  MagnifyingGlass,
  Image as ImageIcon,
  X,
} from '@phosphor-icons/react'
import { Tooltip } from '../../renderer/ui/Tooltip'
import { useT } from '../../renderer/i18n'
import type {
  CodingExtensionUIRequest,
  CodingImageAttachment,
  CodingThinkingLevel,
} from '../../shared/types'
import type { ExtensionWidgetEntry } from './codingStore'
import { TeamPauseControl } from '../../renderer/sidebar/TeamPauseControl'
import { PanelZoomContext } from '../../renderer/panelHeader/PanelZoomContext'
import { PanelTitleControls } from '../../renderer/panels/panelChrome'

/** An agent window's status and controls. */
export function CateAgentPanelChrome({
  timeline, reading, finding, onFind,
  workspaceId,
  actorId,
  overview,
  chatRunning = false,
  slideOutOpen = false,
  onToggleSlideOut = () => {},
  narrow = false,
  readOnly = false,
}: {
  finding?: boolean
  onFind?: () => void
  timeline?: { open: boolean; toggle: () => void }
  reading?: ViewProps
  workspaceId: string
  actorId?: string
  overview?: AgentOverview
  chatRunning?: boolean
  slideOutOpen?: boolean
  onToggleSlideOut?: () => void
  narrow?: boolean
  readOnly?: boolean
}) {
  const t = useT()
  const { zoom, contentZoom = zoom } = useContext(PanelZoomContext)
  return (
    <div data-cate-agent-header-block className="flex flex-shrink-0 flex-col" style={{ zoom: 1 / contentZoom }}>
      {zoom !== 1 && <PanelTitleControls />}
      <AgentHeader timeline={timeline} hideDetails={reading?.view.details === 'hidden'} workspaceId={workspaceId} actorId={actorId} overview={overview} chatRunning={chatRunning} narrow={narrow} readOnly={readOnly}
        windowControls={<>
          {actorId && !readOnly && <TeamPauseControl workspaceId={workspaceId} actorId={actorId} ownerHeader />}
          {reading && <button type="button" data-testid="agent-find-button" aria-label={t('agent:find.label')} aria-expanded={finding} onClick={onFind}
            className="grid size-[22px] place-items-center rounded-[7px] text-secondary hover:bg-hover-strong aria-expanded:bg-hover-strong aria-expanded:text-primary"><MagnifyingGlass size={13} /></button>}
          {reading && <ViewMenu {...reading} />}
          <SlideOutButton standard badgeMode="attention" open={slideOutOpen} onToggle={onToggleSlideOut} subAgents={overview?.subAgents ?? []} />
        </>}
      />
    </div>
  )
}

// -----------------------------------------------------------------------------
// Steering / follow-up queue chips
// -----------------------------------------------------------------------------

export function QueueBadges({
  steering,
  followUp,
}: {
  steering: string[]
  followUp: string[]
}) {
  const t = useT()
  if (steering.length === 0 && followUp.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5 px-3 py-1 text-[11px]">
      {steering.map((s, i) => (
        <span
          key={`s${i}`}
          title={s}
          className="px-1.5 py-0.5 rounded bg-agent/15 text-agent-light max-w-[200px] truncate"
        >
          {t('agent:queue.steer', { text: s })}
        </span>
      ))}
      {followUp.map((s, i) => (
        <span
          key={`f${i}`}
          title={s}
          className="px-1.5 py-0.5 rounded bg-hover-strong text-primary/80 max-w-[200px] truncate"
        >
          {t('agent:queue.followUp', { text: s })}
        </span>
      ))}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Extension chrome
// -----------------------------------------------------------------------------

export function ExtensionWidget({
  widgets,
  placement,
}: {
  widgets: ExtensionWidgetEntry[]
  placement: 'aboveEditor' | 'belowEditor'
}) {
  const filtered = widgets.filter((w) => w.placement === placement)
  if (filtered.length === 0) return null
  return (
    <div className="px-3 py-1.5 space-y-2 text-[11.5px] text-primary/90 border-t border-subtle bg-surface-0">
      {filtered.map((w) => (
        <div key={w.key} className="font-mono whitespace-pre">
          {w.lines.join('\n')}
        </div>
      ))}
    </div>
  )
}


// -----------------------------------------------------------------------------
// ask_user card (cate-ask-user extension)
// -----------------------------------------------------------------------------

// Kept in sync with ASK_USER_MARKER in
// src/agent/extensions/cooperate-ask-user/index.ts. The extension prefixes its input
// `title` with this marker immediately followed by a JSON envelope (no
// surrounding whitespace — pi trims the title).
const ASK_USER_MARKER = 'cate-ask-user:'

interface AskUserOption { label: string; description?: string; icon?: string }
interface AskUserQuestion {
  question: string
  header?: string
  options?: AskUserOption[]
  multiSelect?: boolean
  allowOther?: boolean
}

/** Decode an ask_user envelope from a request title, or null when the request
 *  isn't an ask_user one (so it falls back to the generic dialog). Normalizes the
 *  older single-question shape to a one-element questions[] for safety. */
export function decodeAskUser(request: CodingExtensionUIRequest): AskUserQuestion[] | null {
  if (request.method !== 'select' && request.method !== 'input') return null
  const title = typeof request.title === 'string' ? request.title.trim() : ''
  if (!title.startsWith(ASK_USER_MARKER)) return null
  try {
    const payload = JSON.parse(title.slice(ASK_USER_MARKER.length)) as
      | { questions?: AskUserQuestion[]; question?: string; options?: AskUserOption[] }
      | null
    if (payload && Array.isArray(payload.questions) && payload.questions.length > 0) {
      return payload.questions.filter((q) => q && typeof q.question === 'string')
    }
    if (payload && typeof payload.question === 'string') {
      return [{ question: payload.question, options: payload.options }]
    }
  } catch { /* malformed — fall back to generic */ }
  return null
}

// -----------------------------------------------------------------------------
// Image attachment helpers
// -----------------------------------------------------------------------------

export function ImageChips({
  images,
  onRemove,
  contextChips = [],
  onRemoveContext,
}: {
  images: CodingImageAttachment[]
  onRemove: (idx: number) => void
  /** Context Service (REQ-035, Build Spec C-10): context chips share the strip
   *  and follow the image chips, in paste order. */
  contextChips?: ComposerContextChip[]
  onRemoveContext?: (key: string) => void
}) {
  const t = useT()
  if (images.length === 0 && contextChips.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5 px-2 pt-2" data-testid="composer-chips">
      {images.map((img, i) => (
        <div
          key={i}
          className="flex items-center gap-1 pl-1 pr-1.5 py-0.5 rounded-md bg-agent/15 text-primary text-[10px]"
        >
          <img
            src={`data:${img.mimeType};base64,${img.data}`}
            alt=""
            className="w-5 h-5 rounded object-cover"
          />
          <span className="truncate max-w-[140px]">{img.fileName ?? t('agent:attachments.imageFallbackName')}</span>
          <button
            onClick={() => onRemove(i)}
            className="ml-0.5 opacity-70 hover:opacity-100"
            aria-label={t('agent:attachments.removeImage')}
          >
            <X size={9} />
          </button>
        </div>
      ))}
      {contextChips.map((chip) => <ContextChip key={chip.key} chip={chip} onRemove={onRemoveContext} />)}
    </div>
  )
}

export function ImageAttachButton({ onPick }: { onPick: (img: CodingImageAttachment) => void }) {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={async (e) => {
          const files = e.target.files
          if (!files) return
          for (const f of Array.from(files)) {
            const img = await readFileAsImage(f)
            if (img) onPick(img)
          }
          if (inputRef.current) inputRef.current.value = ''
        }}
      />
      <Tooltip label={t('agent:attachments.attachImage')} placement="top">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="p-1.5 rounded-md text-muted hover:text-primary hover:bg-hover"
          aria-label={t('agent:attachments.attachImage')}
        >
          <ImageIcon size={13} />
        </button>
      </Tooltip>
    </>
  )
}

/** Base64-encode raw bytes without the `data:` prefix. */
function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return typeof btoa === 'function' ? btoa(binary) : ''
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif',
  ico: 'image/x-icon', tif: 'image/tiff', tiff: 'image/tiff',
}

/** Last path segment of a locator/path, for a display file name. */
function baseName(path: string): string {
  const m = /[^/\\]+$/.exec(path)
  return m ? m[0] : path
}

/** Image mime for a path by extension, or null when it isn't a known image. */
export function imageMimeForPath(path: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
  return ext ? IMAGE_MIME_BY_EXT[ext] ?? null : null
}

export async function readFileAsImage(file: File): Promise<CodingImageAttachment | null> {
  if (!file.type.startsWith('image/')) return null
  const data = bytesToBase64(await file.arrayBuffer())
  if (!data) return null
  return { data, mimeType: file.type, fileName: file.name }
}

/** Read an image FILE PATH (Cate Explorer drag, or an external OS path) as an
 *  attachment. Reads through the runtime-aware filesystem IPC so it works for
 *  remote workspaces; returns null for non-image paths or unreadable files. */
export async function readPathAsImage(
  path: string,
  workspaceId?: string,
): Promise<CodingImageAttachment | null> {
  const mimeType = imageMimeForPath(path)
  if (!mimeType) return null
  try {
    const buf = await window.electronAPI.fsReadBinary(path, workspaceId)
    const data = bytesToBase64(buf)
    if (!data) return null
    return { data, mimeType, fileName: baseName(path) }
  } catch {
    return null
  }
}

// -----------------------------------------------------------------------------
// Thinking level picker
// -----------------------------------------------------------------------------


const THINKING_BARS: Record<CodingThinkingLevel, number> = { off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 }
const TOTAL_BARS = 6

function ThinkingBars({ count, size = 10 }: { count: number; size?: number }) {
  const barW = 2
  const gap = 1
  const totalW = TOTAL_BARS * barW + (TOTAL_BARS - 1) * gap
  return (
    <svg width={totalW} height={size} className="shrink-0">
      {Array.from({ length: TOTAL_BARS }, (_, i) => {
        const h = ((i + 1) / TOTAL_BARS) * size
        const x = i * (barW + gap)
        return (
          <rect
            key={i}
            x={x}
            y={size - h}
            width={barW}
            height={h}
            rx={0.5}
            fill="currentColor"
            opacity={i < count ? 1 : 0.2}
          />
        )
      })}
    </svg>
  )
}

export const COMPOSER_POPOVER_SURFACE =
  'rounded-lg border border-strong bg-surface-4/98 backdrop-blur-xl shadow-[0_12px_32px_var(--shadow-node)]'

export type ViewportPopoverPosition = {
  top: number
  left: number
  placement: 'above' | 'below'
}

export function verticalPopoverPosition(
  rect: DOMRect,
  gap: number,
  popoverHeight?: number,
): Pick<ViewportPopoverPosition, 'top' | 'placement'> {
  const viewportMargin = 8
  const above = rect.top - gap - viewportMargin
  const below = window.innerHeight - rect.bottom - gap - viewportMargin
  const placement =
    popoverHeight != null && below >= popoverHeight
      ? 'below'
      : popoverHeight != null && above >= popoverHeight
        ? 'above'
        : below >= above
          ? 'below'
          : 'above'

  return {
    placement,
    top: placement === 'below' ? rect.bottom + gap : rect.top - gap,
  }
}

// Keep anchored popovers in viewport space. Portalling into a transformed
// canvas node makes CSS widths and offsets inherit the canvas zoom; it also
// leaves sidebar/dock composers without a portal target at all.
export function useViewportPopoverPosition(
  btnRef: React.RefObject<Element | null>,
  open: boolean,
  layout: (rect: DOMRect) => { left: number; gap: number; height?: number },
  popoverRef?: React.RefObject<HTMLElement | null>,
) {
  const [pos, setPos] = useState<ViewportPopoverPosition | null>(null)
  const layoutRef = useRef(layout)
  useLayoutEffect(() => {
    layoutRef.current = layout
  }, [layout])
  const updatePosition = useCallback(() => {
    if (!open || !btnRef.current) return
    const rect = btnRef.current.getBoundingClientRect()
    const layoutResult = layoutRef.current(rect)
    const measuredHeight = popoverRef?.current?.getBoundingClientRect().height
    const next = {
      left: layoutResult.left,
      ...verticalPopoverPosition(
        rect,
        layoutResult.gap,
        measuredHeight && measuredHeight > 0 ? measuredHeight : layoutResult.height,
      ),
    }
    setPos((current) => (
      current?.top === next.top &&
      current.left === next.left &&
      current.placement === next.placement
        ? current
        : next
    ))
  }, [btnRef, open, popoverRef])

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    // Capture scrolls from any composer ancestor as well as document scrolling.
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, updatePosition])

  // The first pass positions an unmounted popover from the available space.
  // Once it has rendered, refine the choice with its real height before paint.
  useLayoutEffect(() => {
    if (open && pos) updatePosition()
  })

  return {
    pos,
    portalTarget: typeof document === 'undefined' ? null : document.body,
  }
}

// Shared scaffold for the anchored popovers on the chat-input control row.
// Owns open state, outside-click dismissal, and viewport-relative positioning.
export function useNodePopover(
  btnRef: React.RefObject<HTMLButtonElement>,
  layout: (rect: DOMRect) => { left: number; gap: number; height?: number },
) {
  const [open, setOpen] = useState(false)
  const popoverRef = useRef<HTMLDivElement>(null)
  const { pos, portalTarget } = useViewportPopoverPosition(btnRef, open, layout, popoverRef)
  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (btnRef.current?.contains(e.target as Node)) return
      if (popoverRef.current?.contains(e.target as Node)) return
      setOpen(false)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [btnRef, open])
  return { open, setOpen, popoverRef, pos, portalTarget }
}

// Shared shell for composer popovers: a blurred, bordered card portalled to the
// document body and placed on whichever side of its trigger has room.
export function NodePopover({
  popoverRef,
  pos,
  portalTarget,
  width,
  bodyClassName,
  children,
}: {
  popoverRef: React.RefObject<HTMLDivElement>
  pos: ViewportPopoverPosition | null
  portalTarget: HTMLElement | null
  width: number
  bodyClassName?: string
  children: React.ReactNode
}) {
  if (!pos || !portalTarget) return null
  return createPortal(
    <div
      ref={popoverRef}
      data-browser-occluder
      className={`fixed ${COMPOSER_POPOVER_SURFACE} z-[9999]${bodyClassName ? ` ${bodyClassName}` : ''}`}
      data-placement={pos.placement}
      style={{
        top: pos.top,
        left: pos.left,
        width,
        transform: pos.placement === 'above' ? 'translateY(-100%)' : undefined,
      }}
    >
      {children}
    </div>,
    portalTarget,
  )
}

export function ThinkingLevelPicker({
  levels = CODING_THINKING_LEVELS,
  level,
  onChange,
  disabled,
}: {
  levels?: CodingThinkingLevel[]
  level: CodingThinkingLevel | null
  onChange: (level: CodingThinkingLevel) => void
  disabled?: boolean
}) {
  const t = useT()
  const btnRef = useRef<HTMLButtonElement>(null)
  const { open, setOpen, popoverRef, pos, portalTarget } = useNodePopover(
    btnRef,
    (r) => {
      const popW = 160
      let left = r.right - popW
      if (left < 4) left = 4
      return { left, gap: 4 }
    },
  )
  const current = level ?? 'medium'
  const bars = THINKING_BARS[current]
  const tooltip = t('agent:thinking.tooltip', { level: t(`agent:thinking.levels.${current}`) })
  return (
    <>
      <Tooltip label={tooltip} placement="top">
        <button
          ref={btnRef}
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 px-1.5 py-1 rounded-md text-[10.5px] text-muted/70 hover:text-primary hover:bg-hover disabled:opacity-50"
          aria-label={tooltip}
        >
          <ThinkingBars count={bars} />
        </button>
      </Tooltip>
      {open && (
        <NodePopover
          popoverRef={popoverRef}
          pos={pos}
          portalTarget={portalTarget}
          width={160}
          bodyClassName="overflow-hidden"
        >
          <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider font-semibold text-muted/70 border-b border-subtle">{t('agent:thinking.menuHeading')}</div>
          {levels.map((lv) => (
            <button
              key={lv}
              onClick={() => { setOpen(false); onChange(lv) }}
              className={`w-full flex items-center justify-between px-3 py-1.5 text-[12px] capitalize ${
                lv === current ? 'bg-hover-strong text-primary' : 'text-primary hover:bg-hover'
              }`}
            >
              <span>{t(`agent:thinking.levels.${lv}`)}</span>
              <ThinkingBars count={THINKING_BARS[lv]} />
            </button>
          ))}
        </NodePopover>
      )}
    </>
  )
}
