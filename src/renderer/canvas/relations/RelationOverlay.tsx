import React, { useLayoutEffect, useRef } from 'react'
import { useCanvasStoreApi } from '../../stores/CanvasStoreContext'
import { useShowRelatedStore } from '../../stores/showRelatedStore'
import { relationUnit, viewportRect } from '../../lib/canvas/relations/relationGeometry'
import { isVoiceEnd } from '../../lib/canvas/relations/relationModel'
import { livePageRect, useBrowserLivePageStore } from '../../stores/browserLivePageStore'
import { GLOW_Z } from '../useCanvasNodeStyle'
import { liveNodeRects, subscribeLiveNodeRects } from './liveNodeRect'
import { clearLayer, createLayerMemory, drawPulseFrame, dropStalePulses, layerAnimating } from './pulseLayer'
import { ToolBadgeLayer } from './ToolBadge'
import type { Rect } from '../../../shared/types'

const layerStyle: React.CSSProperties = { position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }

/** The canvas's pulse layer, in world units. Pulses to or from the voice point are
 *  drawn by `VoicePulseLayer` instead (item 3, V-6). */
export function RelationOverlay({ canvasPanelId }: { canvasPanelId: string }): JSX.Element | null {
  const canvas = useCanvasStoreApi()
  const view = useShowRelatedStore(s => s.view?.canvasPanelId === canvasPanelId ? s.view : null)
  const svgRef = useRef<SVGSVGElement>(null), labels = useRef<HTMLDivElement>(null)
  // A closed window's pulses fade out at its last place (REQ-015 c6), so the
  // overlay remembers each end's last rect.
  const memory = useRef({ rects: new Map<string, Rect>(), layer: createLayerMemory() })
  const maskId = `relation-mask-${canvasPanelId.replace(/[^\w-]/g, '_')}`
  // Only this small display layer updates on camera frames and, while pulses are on
  // screen, on animation frames. Nothing here re-renders a canvas node (INV-10).
  useLayoutEffect(() => {
    const mem = memory.current
    if (!view) { clearLayer(mem.layer); mem.rects.clear(); return }
    const pulses = view.pulses.filter(p => !isVoiceEnd(p.from) && !isVoiceEnd(p.to))
    dropStalePulses(mem.layer, pulses)
    const update = () => {
      if (!svgRef.current || !labels.current) return
      const { zoomLevel: zoom, viewportOffset: offset, containerSize, nodes } = canvas.getState()
      const liveRect = liveNodeRects(canvas)
      const rectOf = (id: string) => {
        const rect = liveRect(id)
        if (rect) mem.rects.set(id, rect)
        return rect ?? mem.rects.get(id)
      }
      const livePages = Object.values(useBrowserLivePageStore.getState().pages).flatMap(page => {
        const rect = page.live && page.canvas === canvas ? liveRect(page.nodeId) : undefined
        return rect ? [{ nodeId: page.nodeId, rect: livePageRect(page, rect) }] : []
      })
      for (const layer of [svgRef.current, labels.current]) layer.style.setProperty('--zoom', String(zoom))
      const group = (name: string) => svgRef.current!.querySelector<SVGGElement>(`[data-relation-${name}]`)!
      drawPulseFrame({ svg: svgRef.current, labels: labels.current, maskId, scrims: group('scrims'), pulses: group('pulses'), flashes: group('flashes') }, mem.layer, pulses, {
        kind: 'world', unit: relationUnit(containerSize, zoom), viewport: viewportRect({ zoom, offset }, containerSize),
        end: rectOf, livePages, scrimRect: rectOf,
        *windows() { for (const id of Object.keys(nodes)) { const rect = liveRect(id); if (rect) yield [id, rect] } },
      })
    }
    // Animation frames run only while a pulse or a fading scrim is on screen (A1 INV-10).
    let frame = 0
    const tick = () => { frame = 0; update(); if (layerAnimating(mem.layer, pulses)) frame = requestAnimationFrame(tick) }
    update()
    if (layerAnimating(mem.layer, pulses)) frame = requestAnimationFrame(tick)
    const offRects = subscribeLiveNodeRects(canvas, update)
    const offPages = useBrowserLivePageStore.subscribe(update)
    return () => { if (frame) cancelAnimationFrame(frame); offRects(); offPages() }
  }, [canvas, view, canvasPanelId, maskId])
  if (!view) return null
  return <>
    <svg ref={svgRef} data-relation-layer="arrows" className="relation-presence" data-closing={view.closing} style={{ ...layerStyle, zIndex: GLOW_Z + 300 }}>
      <defs><mask id={maskId} maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse"><rect data-relation-mask-all fill="white" /></mask></defs>
      {/* A1 B.7 order: scrims over the windows, then pulses (masked), then flashes. */}
      <g data-relation-scrims />
      <g data-relation-pulses />
      <g data-relation-flashes />
    </svg>
    {!!view.toolRelations?.length && <ToolBadgeLayer relations={view.toolRelations} closing={view.closing} />}
    <div ref={labels} data-relation-layer="labels" className="relation-presence" data-closing={view.closing} style={{ ...layerStyle, zIndex: GLOW_Z + 310 }} />
  </>
}
