// Video Support — the two caption menus (Build Spec C-5, C-6), both on the
// shipped ContextMenu:
//  - the strip's right-click menu: text size, high contrast, hide (REQ-010)
//  - the video menu from the header or picture: captions, transcript and frame capture
import { Camera, Check } from '@phosphor-icons/react'
import ContextMenu from '../shared/ContextMenu'
import type { CaptionTextSize } from '../../shared/types'
import { useT } from '../i18n'

const SIZES: Array<[CaptionTextSize, 'small' | 'medium' | 'large' | 'extraLarge']> = [
  ['small', 'small'], ['medium', 'medium'], ['large', 'large'], ['extraLarge', 'extraLarge'],
]

/** The check: 12px in a 14px slot that stays when unchecked (the sort-menu precedent). */
function CheckSlot({ on }: { on: boolean }) {
  return <span className="grid h-[14px] w-[14px] flex-none place-items-center">{on && <Check size={12} weight="bold" />}</span>
}

const ITEM_STYLE = { justifyContent: 'flex-start', gap: 8 } as const

function Label({ children }: { children: React.ReactNode }) {
  return <div role="presentation" data-menu-label className="select-none text-[11px] text-muted" style={{ padding: '6px 10px 3px 30px' }}>{children}</div>
}

function Divider() {
  return <div role="separator" className="h-px bg-[var(--border-subtle)]" style={{ margin: '4px 2px' }} />
}

export interface CaptionStripMenuProps {
  x: number
  y: number
  size: CaptionTextSize
  highContrast: boolean
  onSize: (size: CaptionTextSize) => void
  onHighContrast: (on: boolean) => void
  onHide: () => void
  onClose: () => void
}

/** C-5: right-click on the strip. Choosing an item applies it and closes the menu. */
export function CaptionStripMenu({ x, y, size, highContrast, onSize, onHighContrast, onHide, onClose }: CaptionStripMenuProps) {
  const t = useT()
  const run = (action: () => void) => () => { action(); onClose() }
  return (
    <ContextMenu x={x} y={y} label={t('panels:document.media.captionStripMenu')} onClose={onClose}>
      <Label>{t('panels:document.media.textSize')}</Label>
      {SIZES.map(([value, key]) => (
        <button key={value} type="button" role="menuitemradio" aria-checked={size === value} data-caption-size-item={value} style={ITEM_STYLE} onClick={run(() => onSize(value))}>
          <CheckSlot on={size === value} /><span>{t(`panels:document.media.size.${key}`)}</span>
        </button>
      ))}
      <Divider />
      <button type="button" role="menuitemcheckbox" aria-checked={highContrast} data-caption-high-contrast style={ITEM_STYLE} onClick={run(() => onHighContrast(!highContrast))}>
        <CheckSlot on={highContrast} /><span>{t('panels:document.media.highContrast')}</span>
      </button>
      <Divider />
      <button type="button" role="menuitem" data-caption-hide style={ITEM_STYLE} onClick={run(onHide)}>
        <CheckSlot on={false} /><span>{t('panels:document.media.hideCaptions')}</span>
      </button>
    </ContextMenu>
  )
}

export interface CaptionsMenuProps {
  x: number
  y: number
  /** Right-align when opened from the header. */
  anchorRight?: number
  captionsOn: boolean
  /** A usable, non-sparse transcript exists, so captions can show. */
  usable: boolean
  /** The transcript's file name, or null when none was found. */
  transcriptName: string | null
  /** The transcript was chosen (by the user or the agent), not matched. */
  chosen: boolean
  onToggleCaptions: () => void
  onChooseTranscript: () => void
  onUseAutomatic: () => void
  onCapture: () => void
  onClose: () => void
}

export function CaptionsMenu({ x, y, anchorRight, captionsOn, usable, transcriptName, chosen, onToggleCaptions, onChooseTranscript, onUseAutomatic, onCapture, onClose }: CaptionsMenuProps) {
  const t = useT()
  const run = (action: () => void) => () => { action(); onClose() }
  return (
    <ContextMenu x={x} y={y} anchorRight={anchorRight} label={t('panels:document.media.captionsMenu')} onClose={onClose}>
      <button type="button" role="menuitemcheckbox" aria-checked={usable && captionsOn} disabled={!usable} data-captions-toggle style={ITEM_STYLE} onClick={run(onToggleCaptions)}>
        <CheckSlot on={usable && captionsOn} /><span>{t('panels:document.media.showCaptions')}</span>
      </button>
      <Divider />
      <Label>{transcriptName ? t('panels:document.media.transcript') : t('panels:document.media.noTranscript')}</Label>
      {transcriptName && (
        <div data-transcript-name className="truncate text-[12px] text-secondary" style={{ padding: '2px 10px 6px 30px', maxWidth: 260 }} title={transcriptName}>{transcriptName}</div>
      )}
      <button type="button" role="menuitem" data-choose-transcript style={ITEM_STYLE} onClick={run(onChooseTranscript)}>
        <CheckSlot on={false} /><span>{t('panels:document.media.chooseTranscript')}</span>
      </button>
      {chosen && (
        <button type="button" role="menuitem" data-automatic-transcript style={ITEM_STYLE} onClick={run(onUseAutomatic)}>
          <CheckSlot on={false} /><span>{t('panels:document.media.useAutomaticMatch')}</span>
        </button>
      )}
      <Divider />
      <button type="button" role="menuitem" data-capture-frame style={ITEM_STYLE} onClick={run(onCapture)}>
        <Camera size={14} /><span>{t('panels:document.media.captureFrame')}</span>
      </button>
    </ContextMenu>
  )
}
