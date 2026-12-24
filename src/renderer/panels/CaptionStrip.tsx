// Video Support — the caption strip under the picture (Requirements REQ-008,
// REQ-010, Build Spec C-4).
//
// The strip is drawn by us from the parsed cues (never <track>), sits below the
// video's box and never over it (INV-04), and keeps a fixed height of two lines
// so the picture never moves as cues change.
import { useEffect, useRef, useState } from 'react'
import { captionCueAt, type Cue } from '../../shared/media/transcript'
import type { CaptionTextSize } from '../../shared/types'
import { useT } from '../i18n'

/** Caption font sizes in px (REQ-010 AC3). */
export const CAPTION_SIZES: Readonly<Record<CaptionTextSize, number>> = { small: 13, medium: 15, large: 19, extraLarge: 24 }
const LINE_HEIGHT = 1.45
const PADDING_Y = 10

/** Two lines of text plus padding: 63.5px at Medium. */
export function captionStripHeight(size: CaptionTextSize): number {
  return 2 * CAPTION_SIZES[size] * LINE_HEIGHT + 2 * PADDING_Y
}

/** How often the strip re-reads the clock while playing; well inside REQ-008 AC4's 250 ms. */
const PLAYING_POLL_MS = 100

/** The current cue, following seeks, speed changes and playback. */
export function useCaptionCue(element: HTMLMediaElement | null, cues: readonly Cue[]): Cue | null {
  const [cue, setCue] = useState<Cue | null>(() => (element ? captionCueAt(cues, element.currentTime) : null))
  useEffect(() => {
    if (!element) return
    const update = () => setCue(current => {
      const next = captionCueAt(cues, element.currentTime)
      return next?.index === current?.index && next?.text === current?.text ? current : next
    })
    update()
    let poll: ReturnType<typeof setInterval> | null = null
    const startPoll = () => { if (!poll) poll = setInterval(update, PLAYING_POLL_MS) }
    const stopPoll = () => { if (poll) clearInterval(poll); poll = null; update() }
    if (!element.paused) startPoll()
    const events = ['timeupdate', 'seeked', 'seeking', 'ratechange', 'loadedmetadata'] as const
    for (const type of events) element.addEventListener(type, update)
    element.addEventListener('play', startPoll)
    element.addEventListener('pause', stopPoll)
    element.addEventListener('ended', stopPoll)
    return () => {
      for (const type of events) element.removeEventListener(type, update)
      element.removeEventListener('play', startPoll)
      element.removeEventListener('pause', stopPoll)
      element.removeEventListener('ended', stopPoll)
      if (poll) clearInterval(poll)
    }
  }, [element, cues])
  return cue
}

export interface CaptionStripProps {
  element: HTMLMediaElement | null
  cues: readonly Cue[]
  size: CaptionTextSize
  highContrast: boolean
  /** Right-click, the ContextMenu key or Shift+F10: open the strip menu here. */
  onOpenMenu: (x: number, y: number) => void
}

export function CaptionStrip({ element, cues, size, highContrast, onOpenMenu }: CaptionStripProps) {
  const t = useT()
  const cue = useCaptionCue(element, cues)
  const textRef = useRef<HTMLDivElement>(null)
  const px = CAPTION_SIZES[size]
  const colors = highContrast
    ? { background: '#000', color: '#fff', speaker: '#ffd84d', border: '#000', weight: 500, speakerWeight: 600 }
    : { background: 'var(--surface-0)', color: 'var(--text-primary)', speaker: 'var(--text-secondary)', border: 'var(--border-subtle)', weight: 400, speakerWeight: 500 }
  return (
    <div
      role="region"
      tabIndex={0}
      aria-label={t('panels:document.media.captionStrip')}
      aria-live="off"
      data-caption-strip
      data-caption-size={size}
      data-caption-contrast={highContrast ? 'high' : 'normal'}
      className="flex shrink-0 cursor-context-menu items-center justify-center outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-agent"
      style={{
        height: captionStripHeight(size),
        padding: `${PADDING_Y}px 18px`,
        fontSize: px,
        lineHeight: LINE_HEIGHT,
        fontWeight: colors.weight,
        background: colors.background,
        color: colors.color,
        borderTop: `1px solid ${colors.border}`,
        boxSizing: 'border-box',
      }}
      onCopy={(event) => {
        const caption = textRef.current
        const selection = event.currentTarget.ownerDocument.getSelection()
        if (!caption || !selection || selection.isCollapsed) return
        if (!caption.contains(selection.anchorNode) || !caption.contains(selection.focusNode)) return
        const text = selection.toString()
        if (!text) return
        event.clipboardData.setData('text/plain', text)
        event.preventDefault()
      }}
      onContextMenu={(event) => { event.preventDefault(); onOpenMenu(event.clientX, event.clientY) }}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault()
          const box = event.currentTarget.getBoundingClientRect()
          onOpenMenu(box.left + 40, box.top + 10)
        }
      }}
    >
      <div
        key={cue?.index}
        ref={textRef}
        data-caption-text
        className="cursor-text select-text text-center"
        style={{ maxWidth: '64ch', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
      >
        {cue && (
          <>
            {cue.speaker && <span data-caption-speaker style={{ color: colors.speaker, fontWeight: colors.speakerWeight }}>{cue.speaker}:{' '}</span>}
            {cue.text}
          </>
        )}
      </div>
    </div>
  )
}
