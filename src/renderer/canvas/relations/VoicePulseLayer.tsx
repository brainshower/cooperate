import React, { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useCanvasStoreApi } from '../../stores/CanvasStoreContext'
import { useShowRelatedStore } from '../../stores/showRelatedStore'
import { isVoiceEnd } from '../../lib/canvas/relations/relationModel'
import { livePageRect, useBrowserLivePageStore } from '../../stores/browserLivePageStore'
import { useSwitcherStore } from '../switcher/switcherStore'
import { liveNodeRects, subscribeLiveNodeRects } from './liveNodeRect'
import { clearLayer, createLayerMemory, drawPulseFrame, dropStalePulses, layerAnimating } from './pulseLayer'
import { readVoicePoint } from './voicePoint'
import { FLYOUT_Z_INDEX } from '../../../agent/renderer/slideout/SlideOut'
import type { Point, Rect } from '../../../shared/types'

/** Above the canvas, docks, sidebars, the window chrome (z-40) and the Voice
 *  overview flyout (45); below menus, dialogs and the palette (z-50 and up). The
 *  switcher sits inside the canvas's own stacking context, so the layer hides
 *  while it shows (keeps T-E-025). */
export const VOICE_LAYER_Z = FLYOUT_Z_INDEX + 1
/** The box the arrival flash outlines on the voice point: the microphone icon's size. */
const VOICE_MARK = 28
const fill: React.CSSProperties = { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }

/**
 * Pulses to and from a voice conversation (item 3, V-6): drawn in screen pixels
 * in one fixed layer over the whole window, so they cross docked panels and the
 * sidebar edge to reach the voice point. Canvas pulses stay in `RelationOverlay`.
 */
export function VoicePulseLayer({ canvasPanelId, container }: { canvasPanelId: string; container: React.RefObject<HTMLElement | null> }): JSX.Element | null {
  const canvas = useCanvasStoreApi()
  const view = useShowRelatedStore(s => s.view?.canvasPanelId === canvasPanelId ? s.view : null)
  const switcher = useSwitcherStore(s => s.open && s.overlayShown && s.canvasPanelId === canvasPanelId)
  const svgRef = useRef<SVGSVGElement>(null), labels = useRef<HTMLDivElement>(null)
  const memory = useRef({ rects: new Map<string, Rect>(), layer: createLayerMemory() })
  const id = canvasPanelId.replace(/[^\w-]/g, '_')
  const maskId = `relation-voice-mask-${id}`, clipId = `relation-voice-clip-${id}`
  useLayoutEffect(() => {
    const mem = memory.current
    const pulses = view ? view.pulses.filter(p => isVoiceEnd(p.from) || isVoiceEnd(p.to)) : []
    if (!view) { clearLayer(mem.layer); mem.rects.clear(); return }
    dropStalePulses(mem.layer, pulses)
    const update = () => {
      const element = container.current
      if (!svgRef.current || !labels.current || !element) return
      const { zoomLevel: zoom, viewportOffset: offset, nodes } = canvas.getState()
      const box = element.getBoundingClientRect()
      // World → screen: the canvas container's place on screen, then the camera.
      const toScreen = (rect: Rect): Rect => ({ origin: { x: box.left + offset.x + rect.origin.x * zoom, y: box.top + offset.y + rect.origin.y * zoom }, size: { width: rect.size.width * zoom, height: rect.size.height * zoom } })
      const liveRect = liveNodeRects(canvas)
      const worldRect = (nodeId: string) => {
        const rect = liveRect(nodeId)
        if (rect) mem.rects.set(nodeId, rect)
        return rect ?? mem.rects.get(nodeId)
      }
      const screenRect = (nodeId: string) => { const rect = worldRect(nodeId); return rect && toScreen(rect) }
      const voice: Point = readVoicePoint(element)
      const point = (size: number): Rect => ({ origin: { x: voice.x - size / 2, y: voice.y - size / 2 }, size: { width: size, height: size } })
      const livePages = Object.values(useBrowserLivePageStore.getState().pages).flatMap(page => {
        const rect = page.live && page.canvas === canvas ? liveRect(page.nodeId) : undefined
        return rect ? [{ nodeId: page.nodeId, rect: toScreen(livePageRect(page, rect)) }] : []
      })
      const win = element.ownerDocument.defaultView
      const group = (name: string) => svgRef.current!.querySelector<SVGGElement>(`[data-relation-voice-group="${name}"]`)!
      drawPulseFrame({ svg: svgRef.current, labels: labels.current, maskId, clipId, scrims: group('scrims'), pulses: group('pulses'), flashes: group('flashes') }, mem.layer, pulses, {
        // Drawn at s = 1: no zoom scaling at the voice end (B.1).
        kind: 'screen', unit: 1,
        viewport: { origin: { x: 0, y: 0 }, size: { width: win?.innerWidth ?? box.right, height: win?.innerHeight ?? box.bottom } },
        end: nodeId => isVoiceEnd(nodeId) ? point(0) : screenRect(nodeId),
        flash: nodeId => isVoiceEnd(nodeId) ? point(VOICE_MARK) : screenRect(nodeId),
        livePages, scrimRect: screenRect,
        *windows() { for (const nodeId of Object.keys(nodes)) { const rect = liveRect(nodeId); if (rect) yield [nodeId, toScreen(rect)] } },
        clip: { origin: { x: box.left, y: box.top }, size: { width: box.width, height: box.height } },
        unclipped: isVoiceEnd,
      })
    }
    // The voice point and the camera are read every frame while a pulse is on screen.
    let frame = 0
    const tick = () => { frame = 0; update(); if (layerAnimating(mem.layer, pulses)) frame = requestAnimationFrame(tick) }
    update()
    if (layerAnimating(mem.layer, pulses)) frame = requestAnimationFrame(tick)
    const offRects = subscribeLiveNodeRects(canvas, update)
    const offPages = useBrowserLivePageStore.subscribe(update)
    return () => { if (frame) cancelAnimationFrame(frame); offRects(); offPages() }
  }, [canvas, view, container, maskId, clipId])
  if (!view) return null
  const doc = container.current?.ownerDocument ?? document
  return createPortal(
    <div data-relation-voice-layer className="relation-presence" data-closing={view.closing}
      style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: VOICE_LAYER_Z, display: switcher ? 'none' : undefined }}>
      <svg ref={svgRef} style={fill}>
        <defs>
          <mask id={maskId} maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse"><rect data-relation-mask-all fill="white" /></mask>
          <clipPath id={clipId} clipPathUnits="userSpaceOnUse"><rect data-relation-clip /></clipPath>
        </defs>
        {/* Own group names, so page-wide selectors for the canvas layer's groups find only those. */}
        <g data-relation-voice-group="scrims" />
        <g data-relation-voice-group="pulses" />
        <g data-relation-voice-group="flashes" />
      </svg>
      <div ref={labels} style={fill} />
    </div>,
    doc.body,
  )
}
