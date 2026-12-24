import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { activeBrowserTab, isStartPageUrl, type PanelState } from '../../shared/types'
import { panelLabel } from '../../shared/i18n/labels'
import { useAgentWindowGoal } from '../lib/agent/agentWindowTitle'
import { panelRowLabel } from '../lib/panelTitle'

interface Props extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  clippedOnly?: boolean
  frame: () => void
}

/** Keep the hint inside the host window, even when the map is docked against an edge. */
function MapHint({ target, label }: { target: HTMLElement; label: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const doc = target.ownerDocument
  useLayoutEffect(() => {
    const el = ref.current!
    const box = target.getBoundingClientRect()
    const left = box.left + (box.width - el.offsetWidth) / 2
    el.style.left = Math.max(4, Math.min(left, doc.documentElement.clientWidth - el.offsetWidth - 4)) + 'px'
    el.style.top = (box.top > el.offsetHeight + 8 ? box.top - el.offsetHeight - 5 : box.bottom + 5) + 'px'
  }, [doc, target, label])
  return createPortal(
    <div ref={ref} role="tooltip" data-tooltip data-browser-occluder=""
      className="fixed z-[100020] pointer-events-none rounded border border-subtle bg-surface-2 px-1.5 py-0.5 text-[11px] text-primary shadow-lg"
      style={{ maxWidth: 'min(360px, 90vw)', overflowWrap: 'anywhere' }}>
      {label}
    </div>, doc.body,
  )
}

export function MinimapTarget({ label, clippedOnly, frame, children, ...props }: Props) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  function show({ currentTarget: el }: React.SyntheticEvent<HTMLButtonElement>) {
    setAnchor(clippedOnly && el.scrollWidth <= el.clientWidth ? null : el)
  }
  const hide = () => setAnchor(null)
  return (
    <button {...props} type="button" aria-label={label}
      onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}
      onMouseDown={e => { e.stopPropagation(); e.preventDefault(); hide() }}
      onDoubleClick={e => { e.stopPropagation(); frame() }}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); frame() }
        if (e.key === 'Escape') hide()
      }}>
      {children}
      {anchor && <MapHint label={label} target={anchor} />}
    </button>
  )
}

// Agent goals and browser tabs can change without replacing the containing window.
export function MinimapWindow({ panel, workspaceId, ...props }: Omit<Props, 'label'> & {
  panel: PanelState
  workspaceId?: string
}) {
  const goal = useAgentWindowGoal(workspaceId, panel.id, panel.type === 'cateAgent')
  const tab = panel.type === 'browser' && activeBrowserTab(panel)
  const title = tab && !isStartPageUrl(tab.url) ? tab.title || tab.url : goal ?? panelRowLabel(panel)
  const kind = panelLabel(panel.type)
  const label = title && title !== kind && title !== panel.type ? `${kind} · ${title}` : kind
  return <MinimapTarget {...props} label={label} />
}
