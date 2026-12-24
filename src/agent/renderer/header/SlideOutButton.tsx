// In this chat button. Agent windows signal attention (Phase 26 REQ-015).
// The sidebar voice view shows the sub-agent count (Phase 9 REQ-027).

import { TreeView } from '@phosphor-icons/react'
import type { SubAgentSummary } from '../../../shared/agentOverview'
import { FOCUS_RING } from './focusRing'
import { useT } from '../../../renderer/i18n'
import { Tooltip } from '../../../renderer/ui/Tooltip'

export type SlideOutBadgeTone = 'needs-input' | 'failed' | 'neutral'

/** REQ-027 AC5: the count of rows the Sub-agents section shows; orange when any
 *  needs input, red when any failed with its window open; orange wins. */
export function slideOutBadge(subAgents: readonly SubAgentSummary[]): { count: number; tone: SlideOutBadgeTone } | null {
  if (!subAgents.length) return null
  const tone = subAgents.some(agent => agent.status === 'needs-input') ? 'needs-input'
    : subAgents.some(agent => agent.status === 'failed' && agent.windowOpen) ? 'failed'
      : 'neutral'
  return { count: subAgents.length, tone }
}

const BADGE_STYLE: Record<SlideOutBadgeTone, { background: string; color: string }> = {
  'needs-input': { background: 'var(--status-needs-input)', color: 'var(--text-on-accent)' },
  failed: { background: 'var(--status-failed)', color: '#fff' },
  neutral: { background: 'var(--surface-5)', color: 'var(--text-primary)' },
}

const ATTENTION_LABEL = {
  'needs-input': 'overview:slideout.attention.needsInput',
  failed: 'overview:slideout.attention.failed',
} as const

export function SlideOutButton({ open, onToggle, subAgents, standard = false, badgeMode = 'count' }: {
  standard?: boolean
  badgeMode?: 'count' | 'attention'
  open: boolean
  onToggle: () => void
  subAgents: readonly SubAgentSummary[]
}) {
  const t = useT()
  const badge = slideOutBadge(subAgents)
  const attentionOnly = badgeMode === 'attention'
  const attentionTone = attentionOnly && badge?.tone !== 'neutral' ? badge?.tone : undefined
  const description = attentionTone ? t(ATTENTION_LABEL[attentionTone]) : undefined
  const label = t('overview:slideout.title')
  const button = (
    <button
      type="button"
      data-slideout-button
      aria-label={label}
      aria-description={description}
      aria-expanded={open}
      onClick={event => { event.stopPropagation(); onToggle() }}
      onKeyDown={event => {
        // REQ-027 AC9: Enter or Space toggles (handled here so the canvas never sees them).
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault(); event.stopPropagation(); onToggle()
      }}
      className={`relative flex flex-shrink-0 items-center justify-center ${FOCUS_RING}`}
      style={{ width: standard ? 22 : 24, height: standard ? 22 : 24, borderRadius: 7, color: open ? 'var(--text-primary)' : 'var(--text-secondary)', background: open ? 'var(--surface-hover-strong)' : undefined }} data-testid="slideout-button"
    >
      {/* Its own glyph: the flipped SidebarSimple means hide/show the right
          sidebar only (Toolbar and Sidebar Design Gaps DGAP-001). */}
      <TreeView size={standard ? 13 : 15} />
      {attentionTone && (
        <span
          aria-hidden="true"
          data-testid="slideout-badge"
          data-slideout-badge={attentionTone}
          className="pointer-events-none absolute right-0 top-0 size-[7px] rounded-full"
          style={{ background: BADGE_STYLE[attentionTone].background }}
        />
      )}
      {!attentionOnly && badge && (
        <span data-testid="slideout-badge" data-slideout-badge={badge.tone} style={{ position: 'absolute', top: -3, right: -4, minWidth: 14, height: 14, borderRadius: 7, padding: '0 3px', fontSize: 9, fontWeight: 700, lineHeight: '14px', textAlign: 'center', ...BADGE_STYLE[badge.tone] }}>
          {badge.count}
        </span>
      )}
    </button>
  )
  return attentionOnly ? <Tooltip align="end" label={description ?? label}>{button}</Tooltip> : button
}
