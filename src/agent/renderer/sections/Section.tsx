// Build Spec C-12 — the section shell (REQ-031 AC4, REQ-032), restyled by the
// Voice phase (Voice Build Spec C-25, REQ-043): each section is its own rounded
// box with a header band tinted in its kind's hue, in the canvas Pi panel's
// slide-out and the Voice flyout alike. A collapsible title with its count and
// summary. Standalone (no header above it) the title names its agent. A
// section with nothing to show renders nothing. The box, band and row rules
// live in globals.css under `.pi-section*`.

import { CaretDown } from '@phosphor-icons/react'
import { useSlideOutPrefs, type SectionKind } from '../slideout/slideOutPrefs'
import { FOCUS_RING } from '../header/focusRing'
import { useT } from '../../../renderer/i18n'

/** The one hue per kind of section (Voice INV-07): named here and nowhere
 *  else; rows and bands read it as `--section-hue`. */
export const SECTION_HUE: Record<SectionKind, 'section-agents' | 'section-resources' | 'section-media' | 'section-files' | 'section-skills' | 'section-tools'> = {
  'sub-agents': 'section-agents', resources: 'section-resources', files: 'section-files', media: 'section-media', skills: 'section-skills', tools: 'section-tools',
}

export function Section({ kind, title, count, agentName, summary, children }: {
  kind: SectionKind
  title: string
  count: number
  /** Set only when shown without the header above it (REQ-032 AC2). */
  agentName?: string
  summary?: React.ReactNode
  children: React.ReactNode
}) {
  const t = useT()
  const collapsed = useSlideOutPrefs(state => state.collapsed.includes(kind))
  const toggle = useSlideOutPrefs(state => state.toggleSection)
  if (count === 0) return null
  return (
    <section data-section={kind} data-collapsed={collapsed ? 'true' : undefined} className="pi-section" style={{ '--section-hue': `var(--${SECTION_HUE[kind]})` } as React.CSSProperties} data-testid={kind == null ? undefined : 'section'}>
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => toggle(kind)}
        onKeyDown={event => {
          // REQ-031 AC7: Enter or Space toggles (handled so the canvas never sees them).
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault(); event.stopPropagation(); toggle(kind)
        }}
        className={`pi-section-head min-w-0 ${FOCUS_RING}`}
      >
        {/* The summary wraps onto a hidden second line when it does not fit, so it
            drops whole while the title and count stay (REQ-032 AC4). */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center overflow-hidden" style={{ height: 17, columnGap: 7 }}>
          <span className="flex min-w-0 items-center" style={{ gap: 7, flex: '0 1 auto', height: 17 }}>
            <CaretDown size={12} style={{ flexShrink: 0, transform: collapsed ? 'rotate(-90deg)' : undefined }} />
            <span data-section-title className="min-w-0 truncate">
              {agentName ? t('overview:sections.titleWithAgent', { title, name: agentName }) : title}
            </span>
            <span data-section-count className="flex-shrink-0" data-testid="section-count">{count}</span>
          </span>
          {summary && <span data-section-summary data-testid={`section-summary-${kind}`} className="flex flex-shrink-0 items-center" style={{ gap: 6, height: 17 }}>{summary}</span>}
        </span>
      </button>
      {!collapsed && <div data-section-body className="pi-section-body">{children}</div>}
    </section>
  )
}
