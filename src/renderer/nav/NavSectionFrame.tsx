// One collapsible section of the left sidebar (Files, Changes, Windows): a
// header that opens and collapses it, with the section's icon in its colour,
// its name, an optional count, and actions shown on hover or focus (the view's
// own buttons, then Hide). Stacked sections share a scroll container.
// In the Navigator's wider layouts a section can instead fill a share of its
// row or column (`grow`), take its grip on the left edge, or stay open.
import React, { useState } from 'react'
import { CaretRight, type Icon } from '@phosphor-icons/react'
import { EmbeddedSectionHeader } from '../sidebar/SidebarSectionHeader'
import { NAV_SECTION_HEIGHT, type NavSection } from '../../shared/navSidebar'
import { useT } from '../i18n'

export interface NavSectionFrameProps {
  section: NavSection
  title: string
  icon: Icon
  color: string
  count?: number
  open: boolean
  stacked: boolean
  onToggle: () => void
  onHide: () => void
  canHide?: boolean
  /** Resize a side-by-side column from its left edge. */
  onResizeStart?: (section: NavSection, event: React.PointerEvent) => void
  onResizeBy?: (section: NavSection, delta: number) => void
  /** Fill this share of the space (a flex weight) instead of a fixed height. */
  grow?: number
  grip?: 'left' | 'none'
  /** False: always open, no collapse control (side-by-side columns). */
  collapsible?: boolean
  actions?: React.ReactNode
  children: React.ReactNode
}

const KEY_STEP = 16

export function NavSectionFrame({ section, title, icon: SectionIcon, color, count, open, stacked, onToggle, onHide, canHide = true, onResizeStart, onResizeBy, grow = 1, grip = 'none', collapsible = true, actions, children }: NavSectionFrameProps) {
  const t = useT()
  const [actionsTarget, setActionsTarget] = useState<HTMLElement | null>(null)
  const isColumn = grip === 'left'
  const sectionStyle: React.CSSProperties | undefined = open && !stacked
    ? { flexGrow: grow, flexShrink: 1, flexBasis: 0, minWidth: isColumn ? NAV_SECTION_HEIGHT.min * 2 : undefined }
    : undefined
  return (
    <section
      data-nav-section={section}
      data-nav-region={section}
      data-open={open}
      className={`group/section relative flex min-h-0 min-w-0 flex-col border-strong ${isColumn ? 'border-l' : 'border-t'} ${open ? 'flex-shrink' : 'flex-none'}`}
      style={sectionStyle}
    >
      {open && isColumn && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('workspace:sidebar.nav.resizeSection', { section: title })}
          tabIndex={0}
          data-nav-section-grip={section}
          className="absolute z-10 touch-none focus:outline-none [&:hover>span]:opacity-100 [&:focus-visible>span]:opacity-100 -left-[5px] bottom-0 top-0 w-[10px] cursor-col-resize"
          onPointerDown={(event) => onResizeStart?.(section, event)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') { event.preventDefault(); onResizeBy?.(section, -KEY_STEP) }
            if (event.key === 'ArrowRight') { event.preventDefault(); onResizeBy?.(section, KEY_STEP) }
          }}
        >
          <span className="pointer-events-none absolute rounded-[3px] bg-surface-5 opacity-0 transition-opacity left-[3px] top-1/2 h-[30px] w-[4px] -translate-y-1/2" />
        </div>
      )}
      <div data-nav-section-header data-testid={`nav-header-${section}`} className="flex h-[42px] flex-none items-center gap-[9px] bg-surface-2 pl-[14px] pr-[10px] text-[12px] font-semibold tracking-[.02em] text-primary">
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            data-nav-section-toggle={section}
            onClick={onToggle}
            className="flex min-w-0 flex-1 items-center gap-[9px] self-stretch text-left focus:outline-none focus-visible:underline"
          >
            <CaretRight size={10} className={`flex-none text-muted transition-transform ${open ? 'rotate-90' : ''}`} />
            <SectionIcon size={15} className="flex-none" style={{ color }} />
            <span className="truncate">{title}</span>
            {count !== undefined && count > 0 && <span data-nav-section-count className="ml-auto flex-none text-[11px] font-normal text-muted">{count}</span>}
          </button>
        ) : (
          <h2 className="flex min-w-0 flex-1 items-center gap-[9px] self-stretch text-[12px] font-semibold">
            <SectionIcon size={15} className="flex-none" style={{ color }} />
            <span className="truncate">{title}</span>
            {count !== undefined && count > 0 && <span data-nav-section-count className="ml-auto flex-none text-[11px] font-normal text-muted">{count}</span>}
          </h2>
        )}
        <div ref={setActionsTarget} data-nav-section-actions className="hidden items-center gap-1 group-hover/section:flex group-focus-within/section:flex">{actions}</div>
        {canHide && <button
          type="button"
          data-nav-section-hide={section}
          onClick={onHide}
          className="hidden flex-none rounded-[5px] px-[8px] py-[3px] text-[11px] font-medium text-muted hover:bg-hover hover:text-primary group-hover/section:inline-flex group-focus-within/section:inline-flex"
        >
          {t('workspace:sidebar.nav.hideSection')}
        </button>}
      </div>
      {open && (
        <div
          data-nav-section-body={section}
          data-testid={`nav-section-body-${section}`}
          className={stacked ? 'flex flex-none flex-col' : 'flex min-h-0 flex-1 flex-col overflow-auto'}
        >
          <EmbeddedSectionHeader.Provider value={{ actionsTarget }}>{children}</EmbeddedSectionHeader.Provider>
        </div>
      )}
    </section>
  )
}
