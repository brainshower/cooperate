// Voice Build Spec C-24 — the overview flyout (REQ-041, REQ-042): Phase 9's
// slide-out shell holding the Sub-agents, Resources and Files sections for the
// watched conversation, slid out on the canvas side of the sidebar — left of a
// right sidebar, right of a left sidebar — over the canvas, never over the
// sidebar. A portal at the document root, anchored to the sidebar's top edge;
// it follows the sidebar as it resizes and disappears with
// it. One component for the sections: the canvas Pi panel's slide-out draws
// the same ones.
import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentOverview } from '../../../shared/agentOverview'
import type { Chat } from '../../../shared/types'
import { useSidebarLayout } from '../../../renderer/stores/uiStore'
import { SlideOut } from '../slideout/SlideOut'
import { anchorShown, flyoutSide, type AnchorRect } from '../slideout/flyoutPlacement'
import { SubAgentsSection } from '../sections/SubAgentsSection'
import { ResourcesSection } from '../sections/ResourcesSection'
import { ToolsSection, useToolOverviewRows } from '../sections/ToolsSection'
import { FilesSection } from '../sections/FilesSection'
import { SkillsSection, useRequestSkills } from '../sections/SkillsSection'
import { overviewHasContent } from './VoiceRowOne'
import { useOverviewAutoOpen } from './overviewAutoOpen'

/** The sidebar element the Voice view sits in; the view itself outside one. */
export function sidebarOf(host: HTMLElement | null): HTMLElement | null {
  return host?.closest<HTMLElement>('[data-sidebar-scrollarea]') ?? host
}

const sameRect = (a: AnchorRect | null, b: AnchorRect | null) => !!a && !!b && a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right
const rectOf = (element: HTMLElement): AnchorRect => { const r = element.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right } }

/** The sidebar's box, kept current as it resizes or the window does. */
export function useSidebarAnchor(host: HTMLElement | null): AnchorRect | null {
  const [anchor, setAnchor] = useState<AnchorRect | null>(null)
  useLayoutEffect(() => {
    const sidebar = sidebarOf(host)
    if (!sidebar) { setAnchor(null); return }
    const measure = () => setAnchor(current => { const next = rectOf(sidebar); return sameRect(current, next) ? current : next })
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(sidebar)
    observer?.observe(document.documentElement)
    window.addEventListener('resize', measure)
    // The sidebar's width animates over 200ms; keep up while it does.
    sidebar.addEventListener('transitionrun', measure)
    sidebar.addEventListener('transitionend', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); sidebar.removeEventListener('transitionrun', measure); sidebar.removeEventListener('transitionend', measure) }
  }, [host])
  return anchor
}

export function OverviewFlyout({ wsId, rootPath, host, chat, actorId, overview, open, onClose, setOpen }: {
  wsId: string
  rootPath: string
  /** The Voice view's root element. */
  host: HTMLElement | null
  /** The watched conversation; none while a new one is being recorded. */
  chat: Chat | null
  actorId: string | undefined
  overview: AgentOverview | undefined
  open: boolean
  onClose: () => void
  setOpen: (open: boolean) => void
}) {
  const tools = useToolOverviewRows(actorId, wsId)
  const layout = useSidebarLayout()
  const side = flyoutSide(layout.left.includes('cateAgent') ? 'left' : 'right')
  const anchor = useSidebarAnchor(host)
  const visible = anchorShown(anchor)
  useRequestSkills(wsId, actorId, overview?.actor.host, open && visible)
  useOverviewAutoOpen({ rootPath, chat, overview, shown: visible, setOpen })
  if (!visible || !chat) return null
  return createPortal(
    <SlideOut open={open} onClose={onClose} hostWidth={0} overlay={false} flyout={{ side, anchor, host }} empty={!tools.length && !overviewHasContent(overview)}>
      {actorId && <>
        <SubAgentsSection actorId={actorId} workspaceId={wsId} />
        <ResourcesSection actorId={actorId} workspaceId={wsId} />
        <FilesSection actorId={actorId} workspaceId={wsId} />
        <ToolsSection rows={tools} host={host} />
        <SkillsSection actorId={actorId} workspaceId={wsId} />
      </>}
    </SlideOut>,
    document.body,
  )
}
