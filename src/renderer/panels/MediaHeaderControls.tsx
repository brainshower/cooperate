// Video Support — the media control group in a video panel's header `view`
// zone (Requirements REQ-007, Build Spec C-2): Capture frame, a separator,
// the Captions toggle and the captions-menu caret, styled like the PDF
// controls. Only a playable video shows it; audio and can't-play don't.
//
// A handler left undefined disables its button: at checkpoint A capture and
// the menu are not built yet, so they render disabled and captions stay off.
import React from 'react'
import { Camera, CaretDown, ClosedCaptioning } from '@phosphor-icons/react'
import { Tooltip } from '../ui/Tooltip'
import { useT } from '../i18n'

/** The document header buttons' keyboard focus ring: 2px in the agent colour
 *  (Build Spec C-2; shared with the PDF controls, DGAP-004). */
export const HEADER_FOCUS_RING = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-agent'

function HeaderButton({ label, tooltip, children, className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tooltip?: string }) {
  return (
    <Tooltip label={tooltip ?? label}>
      <button
        type="button"
        aria-label={label}
        {...props}
        className={`inline-flex h-[16px] items-center justify-center rounded-[4px] enabled:hover:bg-hover enabled:hover:text-primary disabled:opacity-40 ${HEADER_FOCUS_RING} ${className}`}
      >
        {children}
      </button>
    </Tooltip>
  )
}

export interface MediaHeaderControlsProps {
  /** Captions are showing. */
  captionsOn: boolean
  /** A usable (non-sparse) transcript exists, so captions can show. */
  captionsAvailable: boolean
  onCapture?: () => void
  /** The Captions button; it gets itself so it can anchor the menu when there is nothing to show. */
  onToggleCaptions?: (anchor: HTMLElement) => void
  onOpenCaptionsMenu?: (anchor: HTMLElement) => void
  menuOpen?: boolean
}

export function MediaHeaderControls({ captionsOn, captionsAvailable, onCapture, onToggleCaptions, onOpenCaptionsMenu, menuOpen }: MediaHeaderControlsProps) {
  const t = useT()
  const showing = captionsOn && captionsAvailable
  const captionsLabel = showing ? t('panels:document.media.hideCaptions') : t('panels:document.media.showCaptions')
  return (
    <div
      role="group"
      aria-label={t('panels:document.media.controls')}
      data-media-controls
      className="inline-flex h-[22px] shrink-0 items-center gap-0 rounded-[6px] border border-subtle bg-surface-2 p-[2px] text-[11px] text-secondary"
    >
      <HeaderButton label={t('panels:document.media.captureFrame')} disabled={!onCapture} onClick={onCapture} className="w-[16px]" data-media-capture>
        <Camera size={13} />
      </HeaderButton>
      <span aria-hidden className="mx-[1px] h-[12px] w-px bg-[var(--border-strong)]" />
      <HeaderButton
        label={captionsLabel}
        aria-pressed={showing}
        onClick={(event) => onToggleCaptions?.(event.currentTarget)}
        className="w-[16px]"
        style={{ color: showing ? 'rgb(var(--agent-rgb))' : undefined, opacity: captionsAvailable ? 1 : 0.55 }}
        data-media-captions
      >
        <ClosedCaptioning size={13} />
      </HeaderButton>
      <HeaderButton
        label={t('panels:document.media.captionsMenu')}
        aria-haspopup="menu"
        aria-expanded={menuOpen ?? false}
        disabled={!onOpenCaptionsMenu}
        onClick={(event) => onOpenCaptionsMenu?.(event.currentTarget)}
        className={`w-[13px] ${menuOpen ? 'bg-hover text-primary' : ''}`}
        data-media-captions-menu
      >
        <CaretDown size={9} />
      </HeaderButton>
    </div>
  )
}
