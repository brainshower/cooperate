// =============================================================================
// AgentCursorOverlay — shows who is acting inside a browser panel.
//
// Agent input is byte-identical to real user input, so this renderer-only layer
// supplies the missing attribution without entering or mutating the guest DOM.
// Events carry only the actor's redacted identity triple. They are keyed per
// actor, and each pointer, effect, and verb chip consumes that actor's persisted
// colour. An unresolved actor stays visible through the shared neutral fallback.
//
// The chip says `<displayName> <kind> · <verb>`. The verb comes only from the
// exhaustive AgentCursorKind map below; diagnostic labels, selectors, and typed
// text never enter the DOM. Coordinates are guest viewport pixels and `scale`
// maps them onto the rendered page. `pointer-events: none` is invariant.
//
// The identity chip holds a constant ON-SCREEN size at every zoom (D-11): it does
// not shrink as the canvas zooms out, nor grow as it zooms in, because a chip is a
// tracking aid rather than page content and matters most when zoomed out. Two
// separate zooms have to be undone to achieve that. `scale` carries guest page
// zoom times fit-to-panel; canvas zoom never reaches it, arriving instead as a CSS
// transform on the canvas world element, so it is read from the canvas store.
// Chip furniture — gaps, pointer clearance, collision lanes — scales with the chip;
// page geometry (the target rect, pointer position) does not.
//
// The overlay also receives the panel's current owner. An ownership change clears
// every cursor and ripple immediately (REQ-033), because a claim handoff emits no
// `done` event and the human-input release path does not run during that handoff.
// =============================================================================

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import {
  cursorActorColor,
  cursorLabelText,
  subscribeAgentCursor,
  type AgentCursorEvent,
  type AgentCursorKind,
} from '../lib/browser/agentCursor'
import { actorColorPresentation, withAlpha } from '../../shared/colors'
import { mergeThemeApp } from '../../shared/themeResolution'
import { getActiveTheme, subscribeTheme } from '../lib/themeManager'
import { useOptionalCanvasStoreContext } from '../stores/CanvasStoreContext'
import { useT } from '../i18n'
import type { AppKey } from '../../shared/i18n'

const RIPPLE_MS = 600
const CHIP_WIDTH = 184
const CHIP_GAP = 8
const CHIP_LANE_HEIGHT = 26
const CHIP_TOP_GAP = 4
const POINTER_CLEARANCE = 24
/** The one factor that sets chip size, per D-11. A future Settings control binds
 *  to this (OQ-5); until then it is the identity, and the chip renders at the size
 *  it has always had at 100% zoom. Never inline this value at a render site. */
export const CHIP_LABEL_SCALE = 1
export const CURSOR_NAME_MAX = 24
export const UNATTRIBUTED_CURSOR_KEY = '__cate_unattributed_cursor__'

export const AGENT_CURSOR_VERBS: Record<AgentCursorKind, AppKey> = {
  move: 'panels:browser.agentCursor.verbs.move',
  click: 'panels:browser.agentCursor.verbs.click',
  dblclick: 'panels:browser.agentCursor.verbs.dblclick',
  hover: 'panels:browser.agentCursor.verbs.hover',
  drag: 'panels:browser.agentCursor.verbs.drag',
  scroll: 'panels:browser.agentCursor.verbs.scroll',
  type: 'panels:browser.agentCursor.verbs.type',
  press: 'panels:browser.agentCursor.verbs.press',
  done: 'panels:browser.agentCursor.verbs.done',
}

interface CursorEntry {
  event: AgentCursorEvent
  serial: number
}

interface Ripple {
  id: number
  actorKey: string
  actorId?: string
  color: string
  x: number
  y: number
  delay: number
}

function cursorKey(event: AgentCursorEvent): string {
  return event.actor ? `actor:${event.actor.id}` : UNATTRIBUTED_CURSOR_KEY
}

function pointerAnimation(kind: AgentCursorKind): string | undefined {
  if (kind === 'click' || kind === 'dblclick') return 'cate-agent-pointer-click 220ms ease-out'
  if (kind === 'type' || kind === 'press') return 'cate-agent-pointer-type 520ms ease-out'
  if (kind === 'scroll') return 'cate-agent-pointer-scroll 520ms ease-in-out'
  if (kind === 'hover') return 'cate-agent-pointer-hover 700ms ease-in-out'
  return undefined
}

function targetAnimation(kind: AgentCursorKind): string | undefined {
  if (kind === 'type' || kind === 'press') return 'cate-agent-target-type 650ms ease-out'
  if (kind === 'hover') return 'cate-agent-target-hover 900ms ease-in-out'
  if (kind === 'click' || kind === 'dblclick') return 'cate-agent-target-click 450ms ease-out'
  return undefined
}

function CursorMarker({
  entry,
  lane,
  scale,
  canvasZoom,
  panelWidth,
  panelSurface,
}: {
  entry: CursorEntry
  lane: number
  scale: number
  canvasZoom: number
  panelWidth: number
  panelSurface: string
}): React.ReactElement {
  const t = useT()
  const { event, serial } = entry
  const color = cursorActorColor(event)
  const presentation = actorColorPresentation(color, panelSurface)
  const hasPoint = typeof event.x === 'number' && typeof event.y === 'number'
  const [rawLeft, rawTop, rawWidth, rawHeight] = event.rect ?? []
  const boxLeft = rawLeft === undefined ? undefined : rawLeft * scale
  const boxTop = rawTop === undefined ? undefined : rawTop * scale
  const boxWidth = rawWidth === undefined ? undefined : rawWidth * scale
  const boxHeight = rawHeight === undefined ? undefined : rawHeight * scale
  const pointX = typeof event.x === 'number' ? event.x * scale : undefined
  const pointY = typeof event.y === 'number' ? event.y * scale : undefined
  const actorId = event.actor?.id
  const actorName = event.actor?.displayName || t('panels:browser.agentCursor.unattributed')
  const actorKind = event.actor?.kind || 'unknown'
  // Undo both zooms, so the product of chipScale and everything scaling the chip
  // from outside is CHIP_LABEL_SCALE at any zoom. No cap: a cap would restore
  // zoom-dependent sizing at exactly the zooms where tracking matters most (D-11).
  const chipScale = CHIP_LABEL_SCALE / Math.max(scale * canvasZoom, 0.01)
  // Chip furniture is measured on screen, not on the page, so it scales with the
  // chip. Without this the lanes keep shrinking while the chips no longer do, and
  // three actors' chips collide again at low zoom.
  const chipGap = CHIP_GAP * chipScale
  const boxRight = boxLeft === undefined || boxWidth === undefined ? undefined : boxLeft + boxWidth
  const right = Math.max((pointX ?? 0) + POINTER_CLEARANCE * chipScale, boxRight === undefined ? 0 : boxRight + chipGap)
  const flipLeft = right + CHIP_WIDTH * chipScale > panelWidth
  const placed = flipLeft
    ? Math.min((pointX ?? 0) - chipGap, boxLeft === undefined ? Number.POSITIVE_INFINITY : boxLeft - chipGap)
    : right
  // A chip that leaves the panel is not "hanging off the edge" — the overlay root
  // is overflow-hidden, so it is simply gone, and a reader loses the one thing the
  // chip is for: knowing this panel is busy. Once the chip stopped shrinking with
  // zoom (D-11), the flip alone stopped being enough to keep it on the panel, so
  // clamp the placement too. Chips may overlap each other; they may not vanish.
  // CHIP_WIDTH is the max width, so this errs inward for a short name.
  const chipWidth = CHIP_WIDTH * chipScale
  const visualLeft = flipLeft ? placed - chipWidth : placed
  const clampedLeft = Math.min(Math.max(visualLeft, 0), Math.max(0, panelWidth - chipWidth))
  const left = flipLeft ? clampedLeft + chipWidth : clampedLeft
  const chipTransform = `${flipLeft ? 'translateX(-100%) ' : ''}scale(${chipScale})`
  const markerStyle = {
    '--cate-agent-target-pulse': withAlpha(color, 0.24),
  } as CSSProperties

  return (
    <div data-agent-marker data-actor-id={actorId} data-attribution={actorId ? 'actor' : 'unattributed'} style={markerStyle}>
      {event.rect && (
        <div
          key={`target-${serial}`}
          data-agent-target
          data-agent-effect={event.kind}
          data-actor-id={actorId}
          className="absolute rounded-[4px]"
          style={{
            left: boxLeft, top: boxTop, width: boxWidth, height: boxHeight,
            borderWidth: 2, borderStyle: 'solid', borderColor: withAlpha(color, 0.9),
            boxShadow: `0 0 0 3px ${withAlpha(color, 0.18)}, 0 2px 12px ${withAlpha(color, 0.35)}`,
            backgroundColor: withAlpha(color, 0.08),
            transition: 'left 180ms ease-out, top 180ms ease-out, width 180ms, height 180ms',
            animation: targetAnimation(event.kind),
          }}
        />
      )}

      {event.kind === 'drag' && hasPoint && typeof event.toX === 'number' && typeof event.toY === 'number' && (
        <svg data-agent-drag data-actor-id={actorId} className="absolute inset-0 w-full h-full">
          <line
            x1={pointX} y1={pointY} x2={event.toX * scale} y2={event.toY * scale}
            stroke={withAlpha(color, 0.75)} strokeWidth={2} strokeDasharray="6 4"
          />
          <circle cx={event.toX * scale} cy={event.toY * scale} r={5} fill={withAlpha(color, 0.9)} />
        </svg>
      )}

      {hasPoint && (
        <div
          data-agent-cursor
          data-actor-id={actorId}
          data-attribution={actorId ? 'actor' : 'unattributed'}
          className="absolute"
          style={{
            left: pointX,
            top: pointY,
            transition: 'left 220ms cubic-bezier(0.22, 1, 0.36, 1), top 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <svg
            key={`pointer-${serial}`}
            width="18" height="22" viewBox="0 0 18 22"
            style={{
              filter: `drop-shadow(0 0 1px ${presentation.outline}) drop-shadow(0 1px 3px rgba(0,0,0,0.5))`,
              animation: pointerAnimation(event.kind),
              transformOrigin: '2px 1px',
            }}
          >
            <path d="M2 1 L2 17 L6.2 13.2 L9 20 L12 18.6 L9.2 12 L14.5 12 Z" fill={presentation.fill} stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
          </svg>
        </div>
      )}

      {event.kind !== 'done' && hasPoint && (
        <div
          data-agent-cursor-chip
          data-actor-id={actorId}
          data-chip-side={flipLeft ? 'left' : 'right'}
          className="absolute z-10 flex max-w-[184px] items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium shadow-md"
          style={{
            left,
            top: (pointY ?? 0) + (CHIP_TOP_GAP + lane * CHIP_LANE_HEIGHT) * chipScale,
            transform: chipTransform,
            transformOrigin: flipLeft ? 'right top' : 'left top',
            backgroundColor: presentation.fill,
            borderColor: presentation.outline,
            color: presentation.outline,
          }}
        >
          <span data-actor-name className="max-w-[112px] truncate">{cursorLabelText(actorName, CURSOR_NAME_MAX)}</span>
          <span data-actor-kind className="uppercase opacity-80">{actorKind}</span>
          <span aria-hidden>·</span>
          <span data-agent-verb>{t(AGENT_CURSOR_VERBS[event.kind])}</span>
        </div>
      )}
    </div>
  )
}

export function AgentCursorOverlay({
  panelId,
  ownerId,
  scale = 1,
  onVisibilityChange,
}: {
  panelId: string
  ownerId?: string | null
  scale?: number
  onVisibilityChange?: (visible: boolean) => void
}): React.ReactElement | null {
  // Canvas zoom is the second zoom the chip has to undo, and it never reaches the
  // `scale` prop — the canvas applies it as a CSS transform on its world element.
  // Optional on purpose: a panel in a detached dock window, a docked tab, or a test
  // has no canvas above it, and 1 is the correct answer there (D-11).
  const canvasZoom = useOptionalCanvasStoreContext((state) => state.zoomLevel, 1)
  const [entries, setEntries] = useState<Map<string, CursorEntry>>(() => new Map())
  const [ripples, setRipples] = useState<Ripple[]>([])
  const entriesRef = useRef(entries)
  const rippleSerial = useRef(0)
  const activitySerial = useRef(0)
  const visibleRef = useRef(false)
  const ownerIdRef = useRef(ownerId)
  const layerRef = useRef<HTMLDivElement>(null)
  const activeTheme = useSyncExternalStore(subscribeTheme, getActiveTheme, getActiveTheme)
  const panelSurface = mergeThemeApp(activeTheme)['surface-1']

  const reportVisibility = useCallback((visible: boolean) => {
    if (visibleRef.current === visible) return
    visibleRef.current = visible
    onVisibilityChange?.(visible)
  }, [onVisibilityChange])

  useEffect(() => {
    const unsubscribe = subscribeAgentCursor(panelId, (next) => {
      const key = cursorKey(next)
      const updated = new Map(entriesRef.current)
      if (next.kind === 'done') {
        if (next.actor) {
          updated.delete(key)
          setRipples((current) => current.filter((ripple) => ripple.actorKey !== key))
        } else {
          updated.clear()
          setRipples([])
        }
      } else {
        const previous = updated.get(key)?.event
        updated.set(key, {
          serial: ++activitySerial.current,
          event: { ...next, x: next.x ?? previous?.x, y: next.y ?? previous?.y },
        })
        if ((next.kind === 'click' || next.kind === 'dblclick') && typeof next.x === 'number' && typeof next.y === 'number') {
          const count = next.kind === 'dblclick' ? 2 : 1
          for (let index = 0; index < count; index += 1) {
            const id = ++rippleSerial.current
            const delay = index * 120
            setRipples((current) => [...current, {
              id, actorKey: key, actorId: next.actor?.id, color: cursorActorColor(next),
              x: next.x!, y: next.y!, delay,
            }])
            setTimeout(() => setRipples((current) => current.filter((ripple) => ripple.id !== id)), RIPPLE_MS + delay)
          }
        }
      }
      entriesRef.current = updated
      setEntries(updated)
      reportVisibility(updated.size > 0)
    })
    return () => {
      unsubscribe()
      visibleRef.current = false
      onVisibilityChange?.(false)
    }
  }, [panelId, onVisibilityChange, reportVisibility])

  // A claim handoff must not leave the previous owner's pointer on the panel (REQ-033).
  useEffect(() => {
    if (ownerIdRef.current === ownerId) return
    ownerIdRef.current = ownerId
    const cleared = new Map<string, CursorEntry>()
    entriesRef.current = cleared
    setEntries(cleared)
    setRipples([])
    reportVisibility(false)
  }, [ownerId, reportVisibility])

  const panelWidth = layerRef.current?.clientWidth || layerRef.current?.parentElement?.clientWidth || 800

  return (
    <div
      ref={layerRef}
      data-agent-cursor-layer
      data-visible={entries.size > 0}
      className="absolute inset-0 z-30 overflow-hidden pointer-events-none"
      style={{ pointerEvents: 'none', opacity: entries.size > 0 ? 1 : 0, transition: 'opacity 400ms ease-out' }}
      aria-hidden
    >
      {[...entries.values()].map((entry, lane) => (
        <CursorMarker
          key={cursorKey(entry.event)} entry={entry} lane={lane} scale={scale} canvasZoom={canvasZoom}
          panelWidth={panelWidth} panelSurface={panelSurface}
        />
      ))}

      {ripples.map((ripple) => (
        <div
          key={ripple.id}
          data-agent-ripple
          data-agent-effect="click"
          data-actor-id={ripple.actorId}
          className="absolute rounded-full"
          style={{
            left: ripple.x * scale, top: ripple.y * scale,
            width: 12, height: 12, marginLeft: -6, marginTop: -6,
            borderWidth: 2, borderStyle: 'solid', borderColor: withAlpha(ripple.color, 0.9),
            animation: `cate-agent-ripple ${RIPPLE_MS}ms ease-out forwards`,
            animationDelay: `${ripple.delay}ms`, animationFillMode: 'both',
          }}
        />
      ))}

      <style>{`
        @keyframes cate-agent-ripple { from { transform: scale(1); opacity: 0.9; } to { transform: scale(3.4); opacity: 0; } }
        @keyframes cate-agent-pointer-click { 0%, 100% { transform: scale(1); } 45% { transform: translate(1px, 1px) scale(0.78); } }
        @keyframes cate-agent-pointer-type { 0%, 100% { transform: rotate(0deg); } 35% { transform: rotate(-7deg); } 70% { transform: rotate(4deg); } }
        @keyframes cate-agent-pointer-scroll { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(8px); } }
        @keyframes cate-agent-pointer-hover { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
        @keyframes cate-agent-target-click { 0% { opacity: 1; transform: scale(1); } 100% { opacity: 0.35; transform: scale(1.025); } }
        @keyframes cate-agent-target-type { 0%, 100% { opacity: 0.7; } 50% { opacity: 1; box-shadow: 0 0 0 5px var(--cate-agent-target-pulse); } }
        @keyframes cate-agent-target-hover { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
      `}</style>
    </div>
  )
}
