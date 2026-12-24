// Build Spec C-10 — row one of the Voice view (REQ-019 c1): "Voice", then +,
// pause (only when the watched conversation has sub-agents) and the overview
// button. No chat tabs and no attribution badge. Earlier conversations are
// found in the nav's Conversations list (Voice Chats in Nav REQ-011), so there
// is no History here.
import { Plus } from '@phosphor-icons/react'
import type { AgentOverview } from '../../../shared/agentOverview'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { useT } from '../../../renderer/i18n'
import { TeamPauseControl } from '../../../renderer/sidebar/TeamPauseControl'
import { FOCUS_RING } from '../header/focusRing'
import { SlideOutButton } from '../header/SlideOutButton'
import './voice.css'

/** The overview has something to show: sub-agents, resources, files or skills. */
export function overviewHasContent(overview: Pick<AgentOverview, 'subAgents' | 'resources' | 'files' | 'skills'> | undefined): boolean {
  return !!overview && ((overview.subAgents?.length ?? 0) > 0 || (overview.resources?.length ?? 0) > 0 || (overview.files?.length ?? 0) > 0 || (overview.skills?.length ?? 0) > 0)
}

export function VoiceRowOne({ workspaceId, actorId, overview, onNew, overviewOpen, onToggleOverview }: {
  workspaceId: string
  /** The watched conversation's agent, when there is one. */
  actorId?: string
  overview?: AgentOverview
  onNew: () => void
  overviewOpen: boolean
  onToggleOverview: () => void
}) {
  const t = useT()
  const content = overviewHasContent(overview)
  return (
    <div className="voice-row-one" data-voice-row-one>
      <span className="voice-row-title">{t('voice:view.title')}</span>
      <span className="voice-row-spacer" />
      <Tooltip label={t('voice:rowOne.newConversation')}>
        <button type="button" className={`voice-row-button ${FOCUS_RING}`} data-voice-plus aria-label={t('voice:rowOne.newConversation')}
          onMouseDown={event => event.preventDefault()} onClick={onNew} data-testid="voice-plus">
          <Plus size={15} />
        </button>
      </Tooltip>
      {actorId && <TeamPauseControl workspaceId={workspaceId} actorId={actorId} header compact />}
      {/* B.9's row-one tooltip, on the span so Phase 9's button is not forked (DGAP-014). */}
      <Tooltip label={t('voice:rowOne.overview')} align="end">
        <span className="voice-overview" data-voice-overview data-dim={content ? 'false' : 'true'}>
          <SlideOutButton open={overviewOpen} onToggle={() => { if (content || overviewOpen) onToggleOverview() }} subAgents={overview?.subAgents ?? []} />
        </span>
      </Tooltip>
    </div>
  )
}
