import { useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react'
import type { Rect } from '../../../shared/types'
import { useT } from '../../i18n'
import { revealInterrupt } from '../../interrupts/NeedsInputSection'
import { viewportRect } from '../../lib/canvas/relations/relationGeometry'
import type { ToolRelation } from '../../lib/canvas/relations/relationModel'
import { toolBadgePlacement } from '../../lib/canvas/relations/toolBadgePlacement'
import { useCanvasStoreApi } from '../../stores/CanvasStoreContext'
import { GLOW_Z } from '../useCanvasNodeStyle'
import { liveNodeRects, subscribeLiveNodeRects } from './liveNodeRect'
import { drawToolPulse } from './pulseLayer'
import { ExternalToolMark } from '../../ui/ExternalToolMark'
import { toolMotion, toolTrace } from './toolMotion'
import './toolBadge.css'

const directions = ['out', 'reply'] as const
function PulseElements({ id }: { id: string }) {
  return <g data-tool-route={id} fill="none" strokeLinecap="round">
    <path data-tool-part="halo" stroke="var(--canvas-bg)" />
    <path data-tool-part="line" data-tool-line={id} />
    {directions.map(direction => <g key={direction}>
      <path data-tool-part={`${direction}-trail`} />
      <circle data-tool-part={`${direction}-head`} data-tool-comet={direction} />
      <circle data-tool-part={`${direction}-ring`} />
      <rect data-tool-part={`${direction}-flash`} />
    </g>)}
    <circle data-tool-part="failure" stroke="var(--status-failed)" />
  </g>
}

export function ToolBadgeLayer({ relations, closing }: { relations: ToolRelation[]; closing: boolean }) {
  const t = useT()
  const canvas = useCanvasStoreApi()
  const root = useRef<HTMLDivElement>(null)
  const traces = useMemo(() => relations.map(relation => ({ ...relation, trace: toolTrace(relation.events) })), [relations])
  const labels = useRef({ count: (count: number) => String(count), send: '', delete: '', failure: '' })
  labels.current = { count: count => t('externalTools:badge.count', { count }), send: t('externalTools:badge.send'),
    delete: t('externalTools:badge.delete'), failure: t('externalTools:badge.failure') }
  useLayoutEffect(() => {
    const layer = root.current
    if (!layer) return
    const chips = new Map([...layer.querySelectorAll<HTMLButtonElement>('[data-tool-badge]')].map(chip => [chip.dataset.toolBadge, chip]))
    const groups = new Map([...layer.querySelectorAll<SVGGElement>('[data-tool-route]')].map(group => [group.dataset.toolRoute, group]))
    const hints = new Map([...layer.querySelectorAll<HTMLDivElement>('[data-tool-label]')].map(hint => [hint.dataset.toolLabel, hint]))
    let frame = 0
    const update = () => {
      const now = Date.now()
      const { zoomLevel: zoom, viewportOffset: offset, containerSize, nodes } = canvas.getState()
      const viewport = viewportRect({ zoom, offset }, containerSize)
      const liveRect = liveNodeRects(canvas)
      const nodeRects = Object.keys(nodes).flatMap(id => {
        const rect = liveRect(id)
        return rect ? [{ id, rect }] : []
      })
      const byWindow = new Map<string, { end: string; motion: NonNullable<ReturnType<typeof toolMotion>>; chip: HTMLButtonElement }[]>()
      const occupied: Rect[] = [...layer.parentElement!.querySelectorAll<HTMLElement>(':scope > [data-question-slideout]')]
        .map(sheet => ({ origin: { x: sheet.offsetLeft, y: sheet.offsetTop }, size: { width: sheet.offsetWidth, height: sheet.offsetHeight } }))
      let animating = false
      for (const relation of traces) {
        const chip = chips.get(relation.end)!
        const motion = toolMotion(relation.trace, now)
        const visible = !!motion && !!liveRect(relation.source)
        chip.hidden = !visible
        groups.get(relation.end)!.style.display = visible ? '' : 'none'
        hints.get(relation.end)!.hidden = !visible
        if (!visible) continue
        const siblings = byWindow.get(relation.source) ?? []
        siblings.push({ end: relation.end, motion, chip })
        byWindow.set(relation.source, siblings)
        animating ||= motion.animate
      }
      for (const [source, badges] of byWindow) {
        const owner = liveRect(source)!
        const sizes = badges.map(({ chip }) => ({ width: chip.offsetWidth / zoom, height: 48 / zoom }))
        const placement = toolBadgePlacement(owner, sizes, viewport, [...nodeRects.filter(node => node.id !== source).map(node => node.rect), ...occupied], zoom)
        placement.badges.forEach((badge, index) => {
          const { end, motion, chip } = badges[index]
          chip.style.left = `${badge.origin.x}px`
          chip.style.top = `${badge.origin.y}px`
          chip.style.transform = `scale(${(0.9 + motion.appearance * .1) / zoom})`
          chip.style.opacity = String(motion.appearance * motion.opacity)
          chip.dataset.toolState = motion.wait?.phase ?? (motion.failureAt !== undefined ? 'failed' : motion.working ? 'working' : 'complete')
          chip.dataset.toolSide = placement.side
          chip.dataset.interruptId = motion.wait?.interruptId ?? ''
          chip.disabled = !motion.wait?.interruptId
          const progress = chip.querySelector<HTMLElement>('[data-tool-badge-count]')!
          const renderCount = labels.current.count
          const count = motion.failureAt !== undefined ? labels.current.failure : motion.count > 1 ? renderCount(motion.count) : ''
          if (progress.textContent !== count) progress.textContent = count
          progress.hidden = !count
          const hint = hints.get(end)!
          const route = drawToolPulse(groups.get(end)!, owner, badge, motion, 1 / zoom, now)
          hint.hidden = !route.showLabel
          hint.style.left = `${route.label.x}px`
          hint.style.top = `${route.label.y}px`
          hint.style.transform = `scale(${1 / zoom}) translate(-50%, -50%)`
          hint.style.opacity = String(motion.opacity)
          const mark = motion.event.verbKind === 'send' || motion.event.verbKind === 'delete' ? labels.current[motion.event.verbKind] : ''
          hint.dataset.strong = mark ? 'true' : ''
          const hintMark = hint.querySelector<HTMLElement>('[data-tool-verb-mark]')!
          hintMark.hidden = !mark
          if (hintMark.textContent !== mark) hintMark.textContent = mark
          const title = motion.event.action.replace(/[_-]/g, ' ')
          const hintTitle = hint.querySelector('strong')!
          const hintCount = hint.querySelector('small')!
          if (hintTitle.textContent !== title) hintTitle.textContent = title
          const suffix = motion.count > 1 ? renderCount(motion.count) : ''
          if (hintCount.textContent !== suffix) hintCount.textContent = suffix
          hintCount.hidden = !suffix
          occupied.push(badge)
        })
      }
      return animating
    }
    const tick = () => { frame = 0; if (update()) frame = requestAnimationFrame(tick) }
    const onChange = () => { if (!frame) frame = requestAnimationFrame(tick) }
    tick()
    const unsubscribe = subscribeLiveNodeRects(canvas, onChange)
    return () => { if (frame) cancelAnimationFrame(frame); unsubscribe() }
  }, [canvas, traces])
  if (!relations.length) return null
  return <div ref={root} data-tool-badge-layer className="tool-canvas-layer relation-presence" data-closing={closing} style={{ zIndex: GLOW_Z - 1 }}>
    <svg aria-hidden="true" className="tool-canvas-routes">{relations.map(relation => <PulseElements key={relation.end} id={relation.end} />)}</svg>
    {relations.map(relation => {
      const latest = relation.events.at(-1)!
      return <div key={relation.end}>
        <div data-tool-label={relation.end} className="tool-canvas-label" hidden><span data-tool-verb-mark hidden /><strong /><small /></div>
        <button type="button" className="tool-canvas-badge" data-tool-badge={relation.end} data-tool-id={latest.toolId}
          aria-label={t('externalTools:badge.open', { service: latest.service })} hidden style={{ '--tool-actor-color': latest.color } as CSSProperties}
          onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation()
            const id = event.currentTarget.dataset.interruptId
            if (id) void revealInterrupt(id)
          }}>
          <ExternalToolMark {...latest} className="tool-canvas-icon" />
          <span className="tool-canvas-name">{latest.service}</span>
          <span className="tool-canvas-count" data-tool-badge-count hidden />
          <span className="tool-canvas-spinner" aria-hidden="true" />
        </button>
      </div>
    })}
  </div>
}
