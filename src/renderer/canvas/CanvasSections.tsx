import { Tooltip } from '../ui/Tooltip'
import { useDragStore } from '../drag/store'
import React, { useEffect, useRef, useState } from 'react'
import { useCanvasStoreApi, useCanvasStoreContext } from '../stores/CanvasStoreContext'
import { moveSection, resizeSection, replaceSection, owner, type Scene } from '../../shared/canvasSections'
import type { CanvasSection } from '../../shared/types'
import { commitSectionDrag, observing, sectionMenu } from './sectionCommands'
import { TITLE_INSET, TITLE_MIN_WIDTH, insideTitleTop, titleCovered } from './sectionTitle'
import './sections.css'

const paper = {
  yellow: '.94 .15 100',
  gold: '.87 .15 82',
  orange: '.84 .13 60',
  red: '.79 .13 22',
  pink: '.85 .11 350',
  purple: '.81 .1 300',
  blue: '.85 .09 235',
  teal: '.87 .09 190',
  green: '.89 .14 140',
  gray: '.89 .01 260',
}
// On macOS capture can end with buttons already up just before Chromium
// dispatches pointerup to the element now under the cursor.
const RELEASE_GRACE_MS = 100
const corners = ['nw', 'ne', 'sw', 'se']
export function CanvasSections({ workspaceId, canvasId }: { workspaceId?: string; canvasId?: string }) {
  const sections = useCanvasStoreContext((s) => s.sections)
  return sections.length ? <Boundaries sections={sections} workspaceId={workspaceId} canvasId={canvasId} /> : null
}
function Boundaries({ sections, workspaceId, canvasId }: { sections: CanvasSection[]; workspaceId?: string; canvasId?: string }) {
  const api = useCanvasStoreApi()
  const z = useCanvasStoreContext((s) => s.zoomLevel)
  const active = useCanvasStoreContext((s) => s.activeSectionId)
  const [hover, setHover] = useState<string>()
  const [preview, setPreview] = useState<Scene>()
  const cancel = useRef<(() => void) | null>(null)
  useEffect(() => {
    function hoverAt(e: PointerEvent) {
      const target = e.target as Element
      const id = target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
      setHover(id ? owner(sections, id)?.id : target.closest<HTMLElement>('[data-section-id]')?.dataset.sectionId)
    }
    document.addEventListener('pointermove', hoverAt, true)
    return () => {
      document.removeEventListener('pointermove', hoverAt, true)
      cancel.current?.()
    }
  }, [sections])
  function begin(e: React.PointerEvent, s: CanvasSection, corner?: string) {
    if (e.button !== 0 || e.ctrlKey || observing() || cancel.current) return
    e.stopPropagation()
    api.setState({ activeSectionId: s.id })
    const start = api.getState()
    const el = e.currentTarget as HTMLElement
    const world = el.closest('[data-canvas-world]')!
    // Each member's window, focus glow and resize frame move together, so one copy follows.
    const members = Array.from(
      world.querySelectorAll<HTMLElement>('[data-node-id],[data-glow-for],[data-resize-frame-for]'),
    ).filter((n) =>
      s.memberNodeIds.includes(n.dataset.nodeId ?? n.dataset.glowFor ?? n.dataset.resizeFrameFor ?? ''),
    )
    let next: Scene | undefined
    let releaseTimer: number | undefined
    function move(event: PointerEvent) {
      if (event.pointerId !== e.pointerId || releaseTimer !== undefined) return
      const d = { x: (event.clientX - e.clientX) / z, y: (event.clientY - e.clientY) / z }
      if (!next && Math.hypot(d.x, d.y) * z < 3) return
      next = corner
        ? {
            nodes: start.nodes,
            sections: replaceSection(start, { ...s, bounds: resizeSection(start, s, corner, d) }),
          }
        : (moveSection(start, s, d) ?? undefined)
      if (!next) return
      setPreview(next)
      const b = next.sections.find((o) => o.id === s.id)!.bounds
      if (!corner)
        for (const n of members) n.style.translate = b.x - s.bounds.x + 'px ' + (b.y - s.bounds.y) + 'px'
    }
    function stop() {
      cancel.current = null
      el.removeEventListener('pointermove', move)
      window.clearTimeout(releaseTimer)
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', cancelPointer, true)
      el.removeEventListener('lostpointercapture', lostCapture)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', stop)
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
      for (const n of members) n.style.removeProperty('translate')
      setPreview(undefined)
    }
    function escape(key: KeyboardEvent) {
      if (key.key === 'Escape') {
        key.stopPropagation()
        stop()
      }
    }
    function cancelPointer(event: PointerEvent) {
      if (event.pointerId === e.pointerId) stop()
    }
    function lostCapture(event: PointerEvent) {
      if (event.pointerId !== e.pointerId) return
      if (event.buttons !== 0 || !next) return stop()
      // Freeze the last preview. Only a matching release can commit it.
      window.addEventListener('pointerdown', stop, true)
      releaseTimer = window.setTimeout(stop, RELEASE_GRACE_MS)
    }
    function finish(event: PointerEvent) {
      if (event.pointerId !== e.pointerId) return
      stop()
      if (next) commitSectionDrag(api, start, next, s)
    }
    cancel.current = stop
    el.setPointerCapture(e.pointerId)
    el.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', cancelPointer, true)
    el.addEventListener('lostpointercapture', lostCapture)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', stop)
  }
  const drop = useDragStore((s) => s.target)
  const receiver = drop?.kind === 'canvas-reposition' && drop.canvasStoreApi === api ? drop : undefined
  const scene = preview?.sections ?? receiver?.previewSections ?? sections
  return (
    <>
      {scene.map((s) => {
        const { x, y, w, h } = s.bounds,
          k = Math.min(1 / z, Math.min(w, h) / 55)
        const show = (hover === s.id || (!!preview && active === s.id)) && !observing()
        const neighbor = Math.min(
          ...scene
            .filter((o) => o.bounds.x > x && Math.abs(o.bounds.y - y) * z < 35)
            .map((o) => (o.bounds.x - x) * z - 6),
        )
        const outside = z < 0.5 && !titleCovered(s, scene, z, neighbor)
        const shift = outside ? Math.min(32, Math.max(0, TITLE_MIN_WIDTH - neighbor)) : 0
        const width = outside
          ? Math.max(TITLE_MIN_WIDTH, Math.min(560, neighbor + shift))
          : Math.min(560, w * z - TITLE_INSET - 22)
        // eslint-disable-next-line i18next/no-literal-string -- CSS colors
        const ink = active === s.id ? 'var(--ink)' : 'color-mix(in srgb,var(--ink) 60%,transparent)'
        return (
          <div
            key={s.id}
            className="canvas-section"
            data-section-id={s.id}
            data-testid="section-frame"
            data-appearance={s.appearance}
            data-receiving={receiver?.destination === s.id || undefined}
            style={
              {
                '--paper': 'oklch(' + paper[s.colorKey] + ')',
                left: x,
                top: y,
                width: w,
                height: h,
                borderRadius: Math.min(10, 10 * k),
                background:
                  receiver?.destination === s.id
                    ? '#47e4c61a'
                    : s.appearance === 'tinted'
                      ? 'var(--fill)'
                      : undefined,
                boxShadow: s.appearance === 'outline' ? 'inset 0 0 0 ' + 1.4 / z + 'px ' + ink : 'none',
              } as React.CSSProperties
            }
          >
            <Tooltip label={s.name}>
              <button
                data-section-heading={outside ? 'outside' : 'inside'}
                data-testid="section-heading"
                aria-label={s.name}
                style={{
                  left: outside ? -shift / z : TITLE_INSET / z,
                  top: outside ? -38 / z : insideTitleTop(z) / z,
                  transform: 'scale(' + 1 / z + ')',
                  maxWidth: width,
                }}
                onPointerDown={(e) => begin(e, s)}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  // A second click on an already active window skips focusNode.
                  // Deactivate it so even that window can reclaim the zoom target.
                  api.setState({ activeSectionId: s.id, zoomSectionId: s.id, selectionActive: false, suppressAutoFocus: true })
                }}
                onDoubleClick={() => {
                  if (!observing()) api.setState({ sectionPrompt: { section: s, ids: [] } })
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  api.setState({ activeSectionId: s.id })
                  void sectionMenu(api, s, workspaceId, canvasId)
                }}
              >
                <span>{s.name}</span>
              </button>
            </Tooltip>
            {show && (
              <>
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    pointerEvents: 'none',
                    borderRadius: 'inherit',
                    boxShadow: 'inset 0 0 0 ' + 3 * k + 'px var(--ink)',
                    mask: 'linear-gradient(black,black) 0 0,linear-gradient(black,black) 100% 0,linear-gradient(black,black) 0 100%,linear-gradient(black,black) 100% 100%',
                    maskSize: 19 * k + 'px ' + 19 * k + 'px',
                    maskRepeat: 'no-repeat',
                  }}
                />
                {corners.map((c) => (
                  <div
                    key={c}
                    data-section-corner={c}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => begin(e, s, c)}
                    style={{
                      position: 'absolute',
                      [c[0] === 'n' ? 'top' : 'bottom']: 0,
                      [c[1] === 'w' ? 'left' : 'right']: 0,
                      width: 19 * k,
                      height: 19 * k,
                      cursor: c === 'nw' || c === 'se' ? 'nwse-resize' : 'nesw-resize',
                      touchAction: 'none',
                    }}
                  />
                ))}
              </>
            )}
          </div>
        )
      })}
    </>
  )
}
