import { statusGlow } from './statusGlow'
import type { AgentStatus } from '../../shared/agentOverview'
// =============================================================================
// useCanvasNodeStyle — derived inline-style memos for CanvasNode's wrapper
// and its sibling focus-glow layer. Kept as a hook (not a pure helper) so the
// memo identities are stable across renders, matching the original inline
// useMemo calls.
// =============================================================================

import React, { useMemo } from 'react'
import type { CanvasNodeState } from '../../shared/types'

// Panel corner radius. Set to the tab pill radius (10px) plus the tab bar's 2px
// inset so the active pill's rounded corner nests concentrically inside the
// panel corner instead of poking past it or leaving an uneven gap.
const CORNER_RADIUS = 12

// Glow/ring layer z-index. Node containers live in the `1000 + node.zOrder`
// band; this sits well above any realistic zOrder so a selected node's ring is
// never painted under an overlapping neighbor.
export const GLOW_Z = 100000

const SHADOW_UNFOCUSED = `0 12px 36px -14px rgba(0,0,0,0.28), 0 4px 10px -5px rgba(0,0,0,0.16)`
// Active/focused pane: a very faint bright (white) halo — no blue tint.
const FOCUS_GLOW = `0 0 20px 1px rgba(255,255,255,0.025), 0 0 8px rgba(255,255,255,0.02)`
// Selected-but-not-activated pane (e.g. marquee selection, or jumped to via
// Cmd+Arrow): a crisp accent outline ring so it's clearly "this is selected"
// without the active-pane halo. Distinct from the focus glow above.
// Exported (Phase 13 REQ-024.2, INV-03): the switcher's map marks the window
// holding the highlighted item with this same ring, never a copy.
export const SELECTION_RING = `0 0 0 2px var(--focus-blue), 0 0 14px -2px var(--focus-blue)`

interface StyleArgs {
  status?: AgentStatus
  node: CanvasNodeState | undefined
  isFocused: boolean
  isSelected: boolean
  isAnimatingLayout: boolean
  chromeTint: { background: string; accent: string } | null
  isWholeNodeDragSource: boolean
  /** Active tab's worktree color, or null when the node isn't worktree-tagged
   *  (or the workspace has <2 worktrees). Tints the node border. */
  worktreeColor?: string | null
  /** This node's worktree is hovered or is the focus-lens target → colored ring. */
  worktreeHighlight?: boolean
  /** The focus lens is locked on a DIFFERENT worktree → push this node back. */
  worktreeDim?: boolean
  /** The zoom at render time, for the glow layer's initial `--zoom` (the world
   *  transform driver keeps it current per frame; REQ-024 part 2). */
  zoomAtRender?: number
}

export function useCanvasNodeStyle(args: StyleArgs) {
  const {
    node,
    isFocused,
    isSelected,
    status = 'idle',
    isAnimatingLayout,
    chromeTint,
    isWholeNodeDragSource,
    worktreeColor,
    worktreeHighlight,
    worktreeDim,
    zoomAtRender = 1,
  } = args

  const containerStyle = useMemo<React.CSSProperties>(() => {
    if (!node) return { display: 'none' }

    const isEntering = node.animationState === 'entering'
    const isExiting = node.animationState === 'exiting'

    const baseTransition =
      'border-color 150ms ease, box-shadow 200ms ease, transform 200ms cubic-bezier(0.34, 1.56, 0.64, 1), opacity 150ms ease-out, filter 200ms ease'
    const layoutTransition = isAnimatingLayout
      ? ', left 250ms cubic-bezier(0.16, 1, 0.3, 1), top 250ms cubic-bezier(0.16, 1, 0.3, 1), width 250ms cubic-bezier(0.16, 1, 0.3, 1), height 250ms cubic-bezier(0.16, 1, 0.3, 1)'
      : ''

    const baseOpacity = isEntering ? 0 : isExiting ? 0 : isWholeNodeDragSource ? 0 : 1
    // Focus lens: nodes outside the focused worktree recede.
    const opacity = worktreeDim ? baseOpacity * 0.5 : baseOpacity

    return {
      position: 'absolute',
      left: node.origin.x,
      top: node.origin.y,
      width: node.size.width,
      height: node.size.height,
      zIndex: 1000 + node.zOrder,
      borderRadius: CORNER_RADIUS,
      overflow: 'hidden',
      border: `var(--hairline) solid var(--border-subtle)`,
      boxShadow: SHADOW_UNFOCUSED,
      backgroundColor: chromeTint?.background ?? 'var(--node-bg-active)',
      ['--node-chrome-bg' as any]: chromeTint?.background ?? 'var(--surface-1)',
      ['--node-chrome-active-bg' as any]: chromeTint
        ? `color-mix(in srgb, ${chromeTint.background} 86%, white 14%)`
        : 'var(--surface-3)',
      ['--node-chrome-accent' as any]: chromeTint?.accent ?? 'var(--focus-blue)',
      transition: baseTransition + layoutTransition,
      filter: worktreeDim ? 'saturate(0.4)' : undefined,
      transform: isEntering ? 'scale(0.85)' : isExiting ? 'scale(0.9)' : 'scale(1)',
      opacity,
      pointerEvents: isExiting || isWholeNodeDragSource ? 'none' : undefined,
      userSelect: 'none',
    }
  }, [node, isAnimatingLayout, chromeTint, isWholeNodeDragSource, worktreeDim])

  const glowStyle = useMemo<React.CSSProperties | null>(() => {
    if (!node) return null
    const statusShadow = statusGlow(status)
    if (!(isFocused || isSelected || worktreeHighlight || statusShadow)) return null
    // Hide the focus glow while the node is the drag source — the source node
    // itself is hidden (containerStyle.opacity = 0 above) and the glow would
    // otherwise float at the node's original origin while the ghost moves.
    if (isWholeNodeDragSource) return null
    const isEntering = node.animationState === 'entering'
    const isExiting = node.animationState === 'exiting'
    const layoutTransition = isAnimatingLayout
      ? 'left 250ms cubic-bezier(0.16, 1, 0.3, 1), top 250ms cubic-bezier(0.16, 1, 0.3, 1), width 250ms cubic-bezier(0.16, 1, 0.3, 1), height 250ms cubic-bezier(0.16, 1, 0.3, 1), '
      : ''
    return {
      position: 'absolute',
      left: node.origin.x,
      top: node.origin.y,
      width: node.size.width,
      height: node.size.height,
      // Sit ABOVE the node band (`1000 + node.zOrder`) so the ring/halo renders
      // over overlapping neighbors instead of being occluded by them. The layer
      // is pointer-events:none and paints only an outset box-shadow (transparent
      // fill), so drawing it above other nodes never blocks interaction or hides
      // their content — it just lets a selected-but-backgrounded node's ring show.
      zIndex: GLOW_Z,
      borderRadius: CORNER_RADIUS,
      // statusGlow's calc(px / var(--zoom)) resolves against this element's own
      // --zoom; the driver rewrites it every zoom frame (worldTransform.ts).
      ['--zoom' as string]: String(zoomAtRender),
      // Worktree highlight (hover/lens) → colored ring in the branch color;
      // else focused/active → soft halo; else selected-only → outline ring.
      boxShadow: [
        worktreeHighlight && worktreeColor ? `0 0 0 2px ${worktreeColor}, 0 0 18px -2px ${worktreeColor}` : isSelected ? SELECTION_RING : '',
        isFocused ? FOCUS_GLOW : '', statusShadow,
      ].filter(Boolean).join(', '),
      pointerEvents: 'none',
      transform: isEntering ? 'scale(0.85)' : isExiting ? 'scale(0.9)' : 'scale(1)',
      opacity: isEntering || isExiting ? 0 : 1,
      transition: `${layoutTransition}transform 200ms cubic-bezier(0.34, 1.56, 0.64, 1), opacity 150ms ease-out, box-shadow 200ms ease`,
    }
  // zoomAtRender is deliberately not a dependency: it seeds a mount, the driver owns it afterwards.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node, status, isFocused, isSelected, isAnimatingLayout, isWholeNodeDragSource, worktreeHighlight, worktreeColor])

  return { containerStyle, glowStyle }
}
