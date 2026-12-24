import React, { useLayoutEffect, useRef } from 'react'
import { useCanvasStoreApi } from '../../stores/CanvasStoreContext'
import { canvasRequestPointers, useRequestPointerStore } from '../../stores/requestPointerStore'
import { relationUnit, viewportRect } from '../../lib/canvas/relations/relationGeometry'
import { livePageRect, useBrowserLivePageStore } from '../../stores/browserLivePageStore'
import { GLOW_Z } from '../useCanvasNodeStyle'
import { useSlideoutExtents, withSlideout } from '../../questionSlideout/slideoutExtents'
import { liveNodeRects, subscribeLiveNodeRects } from './liveNodeRect'
import { clearLayer, createLayerMemory, drawPulseFrame, dropStalePulses, layerAnimating } from './pulseLayer'
import type { Rect } from '../../../shared/types'

const layerStyle: React.CSSProperties = { position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }

/** Pointers from an asking agent's window to the window it asked for. The same
 *  pulse as Show Agent Activity, drawn whether or not that mode is on; it stays
 *  lit until the request is answered. */
export function RequestPointerOverlay({ canvasPanelId }: { canvasPanelId: string }): JSX.Element | null {
  const canvas = useCanvasStoreApi()
  const pulses = useRequestPointerStore(state => canvasRequestPointers(state, canvasPanelId))
  const svgRef = useRef<SVGSVGElement>(null), labels = useRef<HTMLDivElement>(null)
  // A closed window's pointer closes at its last place, as activity pulses do.
  const memory = useRef({ rects: new Map<string, Rect>(), layer: createLayerMemory() })
  const maskId = `request-mask-${canvasPanelId.replace(/[^\w-]/g, '_')}`
  useLayoutEffect(() => {
    const mem = memory.current
    if (!pulses.length) { clearLayer(mem.layer); mem.rects.clear(); return }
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
        end: rectOf, arrivalEnd: id => withSlideout(id, rectOf(id)), livePages, scrimRect: rectOf,
        *windows() { for (const id of Object.keys(nodes)) { const rect = liveRect(id); if (rect) yield [id, rect] } },
      })
    }
    // Frames only while a pointer travels, fades or closes; a held one redraws on camera and window moves.
    let frame = 0
    const tick = () => { frame = 0; update(); if (layerAnimating(mem.layer, pulses)) frame = requestAnimationFrame(tick) }
    update()
    if (layerAnimating(mem.layer, pulses)) frame = requestAnimationFrame(tick)
    const offRects = subscribeLiveNodeRects(canvas, update)
    const offPages = useBrowserLivePageStore.subscribe(update)
    const offPanels = useSlideoutExtents.subscribe(update)
    return () => { if (frame) cancelAnimationFrame(frame); offRects(); offPages(); offPanels() }
  }, [canvas, pulses, canvasPanelId, maskId])
  if (!pulses.length) return null
  return <>
    <svg ref={svgRef} data-relation-layer="request" className="relation-presence" style={{ ...layerStyle, zIndex: GLOW_Z + 300 }}>
      <defs><mask id={maskId} maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse"><rect data-relation-mask-all fill="white" /></mask></defs>
      <g data-relation-scrims />
      <g data-relation-pulses />
      <g data-relation-flashes />
    </svg>
    <div ref={labels} data-relation-layer="request-labels" className="relation-presence" style={{ ...layerStyle, zIndex: GLOW_Z + 310 }} />
  </>
}
