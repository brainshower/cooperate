import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { collectPanelIds } from '../../shared/collectPanelIds'
import { hasSharedAnswer } from '../../shared/interruptPresentation'
import { answerSurface, chatFor, presentationPanels, visibleAnswerRect } from '../interrupts/interruptSurface'
import { applySharedDraft, cancelAnswerFocus, presentAnswer, reconcileAnswers, useAnswerSessions, type AnswerSession } from '../interrupts/answerSessions'
import { useInterruptStore } from '../interrupts/interruptStore'
import { revealInterruptResource, showChat } from '../interrupts/NeedsInputSection'
import { revealPanel } from '../lib/workspace/panelReveal'
import { useAppStore } from '../stores/appStore'
import { canvasCameraMoveEpoch, getAllCanvasStores, peekCanvasStoreForPanel, isCanvasCameraAnimating } from '../stores/canvasStore'
import DockResizeHandle from '../docking/DockResizeHandle'
import { openingWidth, SLIDEOUT_GAP, slideoutPlacement, slideoutWidth } from './placement'
import { setSlideoutExtent } from './slideoutExtents'
import { createCanvasSettled } from './canvasSettled'
import { SlideoutContents } from './SlideoutContents'
import { useT } from '../i18n'
import { ReviewBody } from './ReviewBody'
import { quickChatCanAnswer } from '../../agent/renderer/quickChat/quickChatInterrupt'
import { statusGlow } from '../canvas/statusGlow'
import type { AgentStatus } from '../../shared/agentOverview'
import './slideout.css'

const edgeBorder = '1px solid var(--border-subtle)'
/** Entry keyframes: the slideout comes out of the window's edge, so the part
 *  still behind that edge stays clipped (the shadow keeps its room elsewhere). */
function edgeSlide(form: 'outside' | 'overlay'): Keyframe[] {
  return form === 'outside'
    ? [{ transform: 'translateX(-100%)', clipPath: 'inset(-60px -60px -60px 100%)', opacity: 0 }, { transform: 'translateX(0)', clipPath: 'inset(-60px -60px -60px 0%)', opacity: 1 }]
    : [{ transform: 'translateX(100%)', clipPath: 'inset(-60px 100% -60px -60px)', opacity: 0 }, { transform: 'translateX(0)', clipPath: 'inset(-60px 0% -60px -60px)', opacity: 1 }]
}

function QuestionSlideout({ sessions }: { sessions: AnswerSession[] }) {
  const t = useT()
  const record = sessions[0].record
  const approval = 'toolApproval' in record.payload ? record.payload.toolApproval : undefined
  const content = approval ? 'review' : 'question'
  const widthField = approval ? 'reviewSlideoutWidth' : 'questionSlideoutWidth'
  const ref = useRef<HTMLDivElement>(null)
  const focusSpent = useRef(0)
  const settled = useRef(createCanvasSettled())
  const [width, setWidth] = useState(() => {
    const surface = answerSurface(record)
    const nodeId = surface.element?.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
    const node = getAllCanvasStores().flatMap(store => Object.values(store.getState().nodes)).find(node => nodeId ? node.id === nodeId : !!surface.panelId && collectPanelIds(node.dockLayout).includes(surface.panelId))
    return slideoutWidth(node?.[widthField] ?? (surface.panelId ? useAppStore.getState().workspaces.find(w => w.id === record.workspaceId)?.panels[surface.panelId]?.[widthField] : undefined), content)
  })
  const widthRef = useRef(width)
  widthRef.current = width
  const [geometry, setGeometry] = useState<{ target: HTMLElement; style: CSSProperties; form: 'outside' | 'overlay'; scale: number; nodeId?: string; anchor: { x: number; y: number } }>()
  const formRef = useRef<'outside' | 'overlay'>()
  const resizing = useRef(false)
  const surface = answerSurface(record)
  useLayoutEffect(() => {
    let frame = 0
    const measure = () => {
      const surface = answerSurface(record), element = surface.element
      const hidden = (el: HTMLElement | undefined): boolean => {
        for (let parent = el; parent; parent = parent.parentElement ?? undefined) {
          const style = getComputedStyle(parent)
          if (parent.hidden || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return true
        }
        return false
      }
      if (element?.isConnected && !hidden(element)) {
        const node = element.closest<HTMLElement>('[data-node-id]')
        const frameElement = node ?? element
        const rect = frameElement.getBoundingClientRect()
        const scale = node && node.offsetWidth ? rect.width / node.offsetWidth : 1
        const canvas = node?.closest<HTMLElement>('[data-canvas-container]')?.getBoundingClientRect() ?? { left: 0, top: 0, width: innerWidth, height: innerHeight }
        const stores = getAllCanvasStores()
        const stopped = settled.current(stores.map(store => { const s = store.getState(); return `${canvasCameraMoveEpoch(store)}:${s.zoomLevel}:${s.viewportOffset.x}:${s.viewportOffset.y}` }).join('|'), stores.some(isCanvasCameraAnimating))
        const header = element.querySelector<HTMLElement>('[data-agent-header]') ?? element.querySelector<HTMLElement>('[data-panel-header], [data-voice-row-one]')
        const chrome = node?.querySelector<HTMLElement>('[data-window-title]') ?? header
        const headerHeight = chrome ? (chrome.getBoundingClientRect().bottom - rect.top) / scale : 35
        const kind = !node ? 'docked' : node.dataset.nodeMaximized === 'true' ? 'maximized' : 'canvas'
        const placement = slideoutPlacement({ left: rect.left / scale, top: rect.top / scale, width: rect.width / scale, height: rect.height / scale },
          { left: canvas.left / scale, top: canvas.top / scale, width: canvas.width / scale, height: canvas.height / scale }, width, kind, headerHeight, content)
        if (!formRef.current || stopped) formRef.current = placement.form
        const form = formRef.current
        const outside = form === 'outside'
        const displayWidth = form === placement.form ? placement.width : outside ? width : Math.min(width, rect.width / scale)
        const target = node?.parentElement ?? document.body
        const shadow = node ? getComputedStyle(node).boxShadow : ''
        const status = header?.getAttribute('data-agent-header')
        const nodeGlow = node ? Array.from(node.parentElement?.querySelectorAll<HTMLElement>('[data-glow-for]') ?? [])
          .find(element => element.dataset.glowFor === node.dataset.nodeId)?.style.boxShadow : undefined
        const glow = nodeGlow || (status === 'working' || status === 'failed' || status === 'needs-input' ? statusGlow(status as AgentStatus) : '')
        const boxShadow = [shadow && shadow !== 'none' ? shadow : '0 10px 32px var(--shadow-node)', glow].filter(Boolean).join(', ')
        // The sidebar has its own reply path beneath the question.
        const sidebarComposer = !approval && element.matches('[data-cate-agent-host="sidebar"]')
          ? element.querySelector<HTMLElement>('[data-voice-composer]') : undefined
        const bottom = sidebarComposer?.getBoundingClientRect().top ?? rect.bottom
        const height = outside ? rect.height / scale : Math.max(0, (bottom - rect.top) / scale - headerHeight)
        const style: CSSProperties = node ? {
          position: 'absolute', left: node.offsetLeft + node.offsetWidth + (outside ? SLIDEOUT_GAP : -displayWidth),
          top: node.offsetTop + (outside ? 0 : headerHeight), width: displayWidth, height, ...(outside ? { boxShadow } : {}),
        } : { position: 'fixed', left: rect.right - displayWidth, top: rect.top + headerHeight, height, width: displayWidth }
        setGeometry(previous => previous?.target === target && previous.form === form && previous.scale === scale && JSON.stringify(previous.style) === JSON.stringify(style) ? previous : { target, style, form, scale, nodeId: node?.dataset.nodeId, anchor: node ? { x: node.offsetLeft, y: node.offsetTop } : { x: rect.left, y: rect.top } })

      } else if (!element && surface.panelId) {
        // Culled app content must not make a question disappear from its world.
        let found = false
        for (const canvas of document.querySelectorAll<HTMLElement>('[data-canvas-panel-id]')) {
          const store = peekCanvasStoreForPanel(canvas.dataset.canvasPanelId!)
          const state = store?.getState(), target = canvas.querySelector<HTMLElement>('[data-canvas-world]')
          const node = state && Object.values(state.nodes).find(n => collectPanelIds(n.dockLayout).includes(surface.panelId!))
          if (!state || !store || !node || !target || hidden(canvas)) continue
          const scale = state.zoomLevel, bounds = canvas.getBoundingClientRect()
          const placement = slideoutPlacement({ left: node.origin.x + state.viewportOffset.x / scale, top: node.origin.y + state.viewportOffset.y / scale, ...node.size },
            { left: 0, top: 0, width: bounds.width / scale, height: bounds.height / scale }, width, node.preMaximizeOrigin ? 'maximized' : 'canvas', 35, content)
          if (!formRef.current || settled.current(`${canvasCameraMoveEpoch(store)}:${scale}:${state.viewportOffset.x}:${state.viewportOffset.y}`, isCanvasCameraAnimating(store))) formRef.current = placement.form
          const form = formRef.current
          const displayWidth = form === placement.form ? placement.width : form === 'outside' ? width : Math.min(width, node.size.width, bounds.width / scale)
          const style: CSSProperties = { position: 'absolute', left: node.origin.x + node.size.width + (form === 'outside' ? SLIDEOUT_GAP : -displayWidth), top: node.origin.y + (form === 'outside' ? 0 : 35), width: displayWidth,
            height: form === 'outside' ? node.size.height : Math.max(0, node.size.height - 35) }
          setGeometry(previous => previous?.target === target && previous.form === form && previous.scale === scale && JSON.stringify(previous.style) === JSON.stringify(style) ? previous : { target, style, form, scale, nodeId: node.id, anchor: node.origin })
          found = true; break
        }
        if (!found) setGeometry(undefined)
      } else setGeometry(undefined)
      frame = requestAnimationFrame(measure)
    }
    measure(); return () => cancelAnimationFrame(frame)
  }, [approval, content, record, sessions, width])
  // Beside a canvas window, the panel counts as part of it: request arrows aim at its outer edge.
  const outsideNode = geometry?.form === 'outside' ? geometry.nodeId : undefined
  const outsideReach = outsideNode ? SLIDEOUT_GAP + (Number(geometry?.style.width) || 0) : 0
  useLayoutEffect(() => outsideNode ? setSlideoutExtent(outsideNode, outsideReach) : undefined, [outsideNode, outsideReach])
  useLayoutEffect(() => {
    const session = sessions[0]
    if (!session.focusPending || !session.cameraUnchanged() || !document.hasFocus()) { focusSpent.current = session.focusRequest; return }
    if (!geometry || focusSpent.current === session.focusRequest || !visibleAnswerRect(answerSurface(record).element)) return
    focusSpent.current = session.focusRequest
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || active === document.body || !active.matches('input,textarea,[contenteditable=true]')) (ref.current?.querySelector<HTMLElement>('textarea,input') ?? ref.current?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true })
  }, [geometry, sessions, record])
  const animationTarget = geometry?.target
  useLayoutEffect(() => {
    const element = ref.current
    if (!element?.animate) return
    const form = () => element.dataset.placement === 'outside' ? 'outside' as const : 'overlay' as const
    element.animate(edgeSlide(form()), { duration: 200, easing: 'ease-in-out' })
    return () => {
      // The settled request is gone immediately; only a noninteractive visual
      // copy stays for its departure, including native Browser occlusion.
      const copy = element.cloneNode(true) as HTMLElement
      copy.removeAttribute('data-question-slideout')
      copy.removeAttribute('data-interrupt-floating')
      copy.removeAttribute('data-slideout-host')
      copy.removeAttribute('role')
      copy.setAttribute('aria-hidden', 'true')
      copy.dataset.slideoutLeaving = 'true'
      copy.style.pointerEvents = 'none'
      copy.querySelectorAll<HTMLElement>('button,input,textarea,a,[tabindex]').forEach(control => { control.tabIndex = -1 })
      animationTarget?.append(copy)
      copy.animate(edgeSlide(form()).reverse(), { duration: 200, easing: 'ease-in-out', fill: 'forwards' })
      window.setTimeout(() => copy.remove(), 200)
    }
  }, [animationTarget])
  // The form only changes once the canvas has settled, so this never runs mid-pan.
  // Offsets are relative to the window, so the slide ignores the window's own movement.
  const placed = useRef<{ target: HTMLElement; form: 'outside' | 'overlay'; left: number; top: number }>()
  useLayoutEffect(() => {
    const previous = placed.current, element = ref.current
    const left = Number(geometry?.style.left) - (geometry?.anchor.x ?? 0), top = Number(geometry?.style.top) - (geometry?.anchor.y ?? 0)
    placed.current = geometry && Number.isFinite(left) && Number.isFinite(top) ? { target: geometry.target, form: geometry.form, left, top } : undefined
    const next = placed.current
    if (!previous || !next || !element?.animate || previous.target !== next.target || previous.form === next.form || resizing.current) return
    element.animate([{ transform: `translate(${previous.left - next.left}px, ${previous.top - next.top}px)` }, { transform: 'translate(0, 0)' }], { id: 'slideout-form-switch', duration: 200, easing: 'ease-in-out' })
  }, [geometry])
  const resize = (next: number) => {
    widthRef.current = next
    setWidth(next)
    if (geometry?.nodeId) {
      const nodeId = geometry.nodeId
      const store = getAllCanvasStores().find(store => store.getState().nodes[nodeId])
      store?.setState(state => ({ nodes: { ...state.nodes, [nodeId]: { ...state.nodes[nodeId], [widthField]: next } } }))
    } else if (surface.panelId) {
      const id = surface.panelId
      useAppStore.setState(state => ({ workspaces: state.workspaces.map(w => w.id === record.workspaceId && w.panels[id] ? { ...w, panels: { ...w.panels, [id]: { ...w.panels[id], [widthField]: next } } } : w) }))
    }
  }
  if (!geometry) return null
  const outside = geometry.form === 'outside'
  const aboutName = surface.about && (record.concernedWindow?.title ?? useAppStore.getState().workspaces.find(w => w.id === record.workspaceId)?.panels[surface.about]?.title ?? surface.about)
  const closeReview = () => useAnswerSessions.setState(({ sessions }) => ({ sessions: sessions.filter(session => session.record.id !== record.id) }))
  const label = approval ? 'externalTools:review.label' : 'toolQuestion' in record.payload ? 'externalTools:question.label' : 'context:questions.dialogLabel'
  return createPortal(<div ref={ref} data-testid="question-slideout" data-question-slideout={`${record.workspaceId}:${surface.panelId ?? 'sidebar-chat'}`} data-slideout-host={surface.host} data-placement={geometry.form} data-browser-occluder data-interrupt-floating={record.id}
    role="dialog" aria-label={t(label)} style={{ ...geometry.style, zIndex: 100000, background: 'var(--surface-1)',
      // Longhands only: React clears a removed shorthand after writing the unchanged longhands.
      borderTop: outside ? edgeBorder : 'none', borderRight: outside ? edgeBorder : 'none', borderLeft: edgeBorder, borderBottom: outside ? edgeBorder : 'none',
      borderRadius: outside ? 12 : '0 0 11px 0', boxShadow: outside ? geometry.style.boxShadow ?? '0 10px 32px var(--shadow-node)' : '-14px 0 30px var(--shadow-node)' }}
    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
    <div className="h-full overflow-hidden" style={{ borderRadius: 'inherit', overscrollBehavior: 'contain' }}>{approval ? <ReviewBody record={record} approval={approval} onClose={closeReview} /> : <SlideoutContents sessions={sessions} form={geometry.form} about={aboutName || undefined}
      onAbout={() => { void revealInterruptResource(record) }} canOpenAsker={r => !!chatFor(r) || presentationPanels(r.workspaceId).some(p => p.panelId === r.askerPanelId)} onAsker={r => { showChat(r); if (r.askerPanelId) void revealPanel(r.workspaceId, r.askerPanelId) }} />}</div>
    <div data-slideout-resize onPointerDownCapture={() => { resizing.current = true; window.addEventListener('pointerup', () => { resizing.current = false }, { once: true, capture: true }) }}
      style={{ position: 'absolute', top: 0, bottom: 0, width: 6, [outside ? 'right' : 'left']: -3 }} className="[&>div]:h-full [&>div]:w-[6px] [&>div>div]:bg-transparent [&:hover>div>div]:bg-agent">
      <DockResizeHandle direction="horizontal" onResize={delta => resize(slideoutWidth(widthRef.current + delta / geometry.scale * (outside ? 1 : -1), content))} onDoubleClick={() => resize(openingWidth(content))} />
    </div>
  </div>, geometry.target)
}

export function QuestionSlideoutHost() {
  const sessions = useAnswerSessions(state => state.sessions)
  useEffect(() => {
    const cancel = (event: Event) => cancelAnswerFocus(event.target)
    document.addEventListener('pointerdown', cancel, true); document.addEventListener('keydown', cancel, true)
    const receive = () => {
      const snapshot = useInterruptStore.getState()
      reconcileAnswers([...snapshot.pending, ...(snapshot.resolved ?? [])], snapshot.resolvedIds)
      for (const record of snapshot.pending) {
        if (record.state !== 'pending' || record.mergedInto || !hasSharedAnswer(record) || 'toolApproval' in record.payload) continue
        const surface = answerSurface(record)
        if (surface.exists) {
          presentAnswer(record, surface.host)
          const draft = snapshot.drafts?.[record.id]
          if (draft) applySharedDraft(record.id, draft)
        }
      }
    }
    const stop = useInterruptStore.subscribe(receive), stopApp = useAppStore.subscribe(receive)
    receive()
    return () => { stop(); stopApp(); document.removeEventListener('pointerdown', cancel, true); document.removeEventListener('keydown', cancel, true); useAnswerSessions.setState({ sessions: [] }) }
  }, [])
  const single = (session: AnswerSession) => 'toolApproval' in session.record.payload || 'toolQuestion' in session.record.payload
  const groups = new Map<string, AnswerSession[]>()
  for (const session of sessions) {
    if (quickChatCanAnswer(session.record) && chatFor(session.record)?.chat.attachedToPanelId) continue
    const group = groups.get(session.host) ?? []
    if (single(session)) groups.set(session.host, [session])
    else if (!group.some(single)) groups.set(session.host, [...group, session])
  }
  return <>{[...groups].map(([host, sessions]) => <QuestionSlideout key={host + (single(sessions[0]) ? ':' + sessions[0].record.id : '')} sessions={sessions} />)}</>
}
