// =============================================================================
// SwitcherRow — one tab in the switcher's name list (Phase 13 REQ-017,
// REQ-022, Build Spec C-4 / C-5). Sizes are scale-1 values × `scale`; the
// highlighted row wears the palette's selected-row classes, no other row has
// a background or ring, and there is no separate hover style: the pointer
// MOVING onto a row makes it the highlight (REQ-021.1).
// =============================================================================

import React, { useEffect, useRef } from 'react'
import { PALETTE_SELECTED_ROW_CLASS } from '../../ui/CommandPalette'
import { BrowserFavicon } from '../../panels/BrowserFavicon'
import type { SwitcherRowData } from '../../lib/canvas/switcherRows'

export const SWITCHER_ICON_SIZE = 15

interface SwitcherRowProps {
  row: SwitcherRowData
  highlighted: boolean
  scale: number
  onPointerMove: () => void
  onClick: () => void
}

function RowIcon({ icon, size }: { icon: SwitcherRowData['icon']; size: number }): JSX.Element {
  if (icon.kind === 'favicon') return <BrowserFavicon src={icon.src} size={size} />
  const Icon = icon.Icon
  return <span style={{ color: icon.color, display: 'flex' }}><Icon size={size} /></span>
}

export const SwitcherRow: React.FC<SwitcherRowProps> = ({ row, highlighted, scale, onPointerMove, onClick }) => {
  const ref = useRef<HTMLDivElement>(null)
  const px = (n: number) => n * scale
  // Keep the highlight in view, without smooth scrolling (Build Spec B.7).
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [highlighted])
  return (
    <div
      ref={ref}
      role="option"
      aria-selected={highlighted}
      data-switcher-row
      className={`flex items-center cursor-pointer ${highlighted ? PALETTE_SELECTED_ROW_CLASS : ''}`}
      style={{ height: px(32), paddingLeft: px(10), paddingRight: px(10), gap: px(10), borderRadius: px(6), flexShrink: 0 }}
      onPointerMove={onPointerMove}
      // mouseup as well as click: with the hold modifier down there is no click
      // event (see SwitcherOverlay). The store ignores the second call.
      onMouseUp={onClick}
      onClick={onClick}
    >
      <span className="shrink-0 flex" style={{ width: px(SWITCHER_ICON_SIZE), height: px(SWITCHER_ICON_SIZE) }}>
        <RowIcon icon={row.icon} size={px(SWITCHER_ICON_SIZE)} />
      </span>
      <span
        data-switcher-title
        className="whitespace-nowrap overflow-hidden text-ellipsis"
        style={{ maxWidth: '62%', flexShrink: 1, fontSize: px(13), lineHeight: 1.5, fontWeight: 400, color: 'var(--text-primary)' }}
      >
        {row.title}
      </span>
      <span
        data-switcher-locator
        className="whitespace-nowrap overflow-hidden text-ellipsis"
        style={{ flex: 1, minWidth: 0, fontSize: px(11.5), lineHeight: 1.5, fontWeight: 400, color: 'var(--text-muted)' }}
      >
        {row.locator}
      </span>
    </div>
  )
}
