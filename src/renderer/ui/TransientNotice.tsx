// =============================================================================
// TransientNotice — Cate's transient-notice host (REQ-034, Build Spec C-9).
//
// Mounted once per window (App.tsx and DockWindowShell.tsx) and rendered in a
// portal at the document root, above the floating readout. It shows the one
// notice in `transientNoticeStore` and owns the timeline: fade in 120 ms,
// hold 1.6 s (or the notice's own `holdMs`), fade out 200 ms, then gone. A new notice replaces the current
// one and restarts the timeline (AC3). Only linked notices take pointer events
// or keyboard focus, either of which holds them open.
//
// It never runs past its window (Always-On Server Fixes DGAP-019): the pill is
// at most the window less 24 px a side, and the lead and the rest end in "…"
// rather than overflow (a notice with `keepWhat` cuts only its lead; one with a
// `leadName`, a file name, cuts that name first, never below 2 em). When a
// `keepWhat` notice's lead has less than 2 em, it shows a lone "…" and the "·"
// goes, so no clipped letter reads as a name; with no room even for that, the
// lead goes (DGAP-021, `leadFit`).
// While the control strip shows, the pill sits 12 px below the strip instead
// of the title strip (Always-On Server Fixes C-22, DGAP-018).
// =============================================================================

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, CircleNotch, ClipboardText, Warning } from '@phosphor-icons/react'
import { IS_MAC } from '../lib/platform'
import { MAC_CHROME_HEIGHT } from '../shells/MacWindowChrome'
import { useControlStore } from '../lib/workspace/workspaceControl'
import { useT } from '../i18n'
import { useTransientNoticeStore, type TransientNotice as NoticeModel } from './transientNoticeStore'
import { useUIStore } from '../stores/uiStore'
import './transientNotice.css'

export const NOTICE_FADE_IN_MS = 120
export const NOTICE_HOLD_MS = 1600
export const LINKED_NOTICE_HOLD_MS = 6000
export const NOTICE_FADE_OUT_MS = 200

/** Windows/Linux draw a 28px custom title strip; macOS a 36px chrome row. */
const TITLE_STRIP_HEIGHT = IS_MAC ? MAC_CHROME_HEIGHT : 28
const TOP_OFFSET = 12

/** The pill's top: 12 px below the title strip, or below the control strip while it shows. */
export function noticeTop(): number {
  const strip = document.querySelector('[data-control-strip]')
  const below = TITLE_STRIP_HEIGHT + TOP_OFFSET
  return strip ? Math.max(below, strip.getBoundingClientRect().bottom + TOP_OFFSET) : below
}

type Phase = 'in' | 'hold' | 'out'

/** How a `keepWhat` notice's lead fits (DGAP-021): `whole`, it fits; `narrow`, it gives way
 *  (a file name first, never below 2 em, then the words after it); `tight`, a split lead with
 *  room for its name's 2 em but not for the words after it too, shows the name alone; `cut`,
 *  less than 2 em, shows a lone "…" in place of the lead and the "·"; `gone`, no room even
 *  for that "…": the icon and what was lost alone. */
export type LeadFit = 'whole' | 'narrow' | 'tight' | 'cut' | 'gone'

/** The fit for the room the lead has (the window less everything else in the pill, the "·"
 *  included), its natural width, the pill's em, whether its file name gives way first, and
 *  the width the "·" and its gap give back when they go. */
export function leadFit(room: number, natural: number, em: number, split: boolean, sep: number): LeadFit {
  if (!(natural > room)) return 'whole'
  if (room >= 4 * em) return 'narrow'
  if (room >= 2 * em) return split ? 'tight' : 'narrow'
  return room + sep >= em ? 'cut' : 'gone'
}

/** The lead, with its `leadName` in a span of its own that gives way before the rest. */
function Lead({ lead, name, fit }: { lead: string; name?: string; fit: LeadFit }): React.JSX.Element {
  if (fit === 'cut' || fit === 'gone') return <span className="tn-lead" data-cut="" />
  const at = name ? lead.indexOf(name) : -1
  if (!name || at < 0) return <span className="tn-lead">{lead}</span>
  const before = lead.slice(0, at), after = lead.slice(at + name.length)
  return (
    <span className="tn-lead" data-split="">
      {before && <span className="tn-lead-rest">{before}</span>}
      <span className="tn-lead-name" data-testid="transient-notice-name">{name}</span>
      {after && <span className="tn-lead-rest">{after}</span>}
    </span>
  )
}

/** Measures a `keepWhat` notice's room for its lead now and whenever its window resizes.
 *  The room doesn't depend on the fit (the "·" is counted while it's hidden), so the fit
 *  never flips back and forth. */
function useLeadFit(pill: React.RefObject<HTMLDivElement | null>, notice: NoticeModel): LeadFit {
  const [fit, setFit] = useState<LeadFit>('whole')
  const natural = useRef(0)
  const sepOuter = useRef(0)
  useLayoutEffect(() => {
    const element = pill.current
    const host = element?.parentElement
    if (!element || !host || !notice.keepWhat) return
    const measure = (): void => {
      const lead = element.querySelector<HTMLElement>('.tn-lead')
      if (!lead) return
      const pillCss = getComputedStyle(element)
      const gap = parseFloat(pillCss.columnGap) || 0
      const sep = element.querySelector<HTMLElement>('.tn-sep')
      if (sep && sep.getClientRects().length > 0) sepOuter.current = sep.getBoundingClientRect().width + gap
      if (!lead.hasAttribute('data-cut')) {
        const parts = lead.hasAttribute('data-split') ? Array.from(lead.children) : [lead]
        natural.current = Math.max(natural.current, parts.reduce((sum, part) => sum + part.scrollWidth, 0))
      }
      // No layout (the window not laid out yet): nothing to measure, so nothing is cut.
      if (host.clientWidth === 0) return
      const hostCss = getComputedStyle(host)
      const avail = host.clientWidth - (parseFloat(hostCss.paddingLeft) || 0) - (parseFloat(hostCss.paddingRight) || 0)
      // What else the pill holds, as when the lead and the "·" both show.
      const sepShown = sep !== null && sep.getClientRects().length > 0
      const leadShown = lead.getClientRects().length > 0
      const others = element.getBoundingClientRect().width - lead.getBoundingClientRect().width + (sepShown ? 0 : sepOuter.current) + (leadShown ? 0 : gap)
      const split = notice.leadName !== undefined && notice.lead.includes(notice.leadName)
      const next = leadFit(avail - others, natural.current, parseFloat(pillCss.fontSize), split, sepOuter.current)
      setFit((current) => (current === next ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [pill, notice])
  return fit
}

function NoticePill({ notice, phase, setHovered, setFocused }: {
  notice: NoticeModel
  phase: Phase
  setHovered(value: boolean): void
  setFocused(value: boolean): void
}): React.JSX.Element {
  const t = useT()
  const { link, action } = notice
  const takesPointer = !!link || !!action
  const Icon = notice.state === 'progress' ? CircleNotch : notice.state === 'success' ? notice.icon === 'check' ? Check : ClipboardText : Warning
  const ref = useRef<HTMLDivElement>(null)
  const fit = useLeadFit(ref, notice)
  return (
    <div
      ref={ref}
      className="tn-pill"
      role="status"
      aria-label={link ? t('common:format.noticeLink', { text: notice.text, link: link.label })
        : action ? t('common:format.noticeLink', { text: notice.text, link: action.label }) : notice.text}
      data-testid="transient-notice"
      data-state={notice.state}
      data-phase={phase}
      data-notice-id={notice.id}
      {...(notice.keepWhat ? { 'data-keep-what': '' } : {})}
      {...(fit !== 'whole' ? { 'data-lead-fit': fit } : {})}
      style={{ pointerEvents: takesPointer ? 'auto' : 'none' }}
      onMouseEnter={takesPointer ? () => setHovered(true) : undefined}
      onMouseLeave={takesPointer ? () => setHovered(false) : undefined}
      onFocus={takesPointer ? () => setFocused(true) : undefined}
      onBlur={takesPointer ? () => setFocused(false) : undefined}
    >
      <span className="tn-icon" data-state={notice.state} aria-hidden="true"><Icon size={13} /></span>
      <Lead lead={notice.lead} name={notice.leadName} fit={fit} />
      {notice.what !== undefined && fit !== 'cut' && fit !== 'gone' && <span className="tn-sep" aria-hidden="true">·</span>}
      {notice.kind !== undefined && <span className="tn-kind" data-testid="transient-notice-kind">{notice.kind}</span>}
      {notice.what !== undefined && <span className="tn-what" data-testid="transient-notice-what">{notice.what}</span>}
      {link && <>
        <span className="tn-divider" aria-hidden="true" />
        <button type="button" className="tn-link" onClick={() => {
          useTransientNoticeStore.getState().clear(notice.id)
          useUIStore.getState().openSettings(link.target)
        }}>{link.label}</button>
      </>}
      {action && !link && <>
        <span className="tn-divider" aria-hidden="true" />
        <button type="button" className="tn-link" data-notice-action data-testid="transient-notice-action" onClick={() => {
          useTransientNoticeStore.getState().clear(notice.id)
          action.run()
        }}>{action.label}</button>
      </>}
    </div>
  )
}

export function TransientNoticeHost(): React.JSX.Element | null {
  const notice = useTransientNoticeStore((state) => state.notice)
  return notice && <VisibleNotice key={notice.id} notice={notice} />
}

function VisibleNotice({ notice }: { notice: NoticeModel }): React.JSX.Element {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [phase, setPhase] = useState<Phase>('in')
  const [top, setTop] = useState(TITLE_STRIP_HEIGHT + TOP_OFFSET)
  // The strip shows and goes with control; measure again after each change.
  const controlViews = useControlStore((state) => state.views)
  useLayoutEffect(() => { setTop(noticeTop()) }, [notice, controlViews])

  const held = hovered || focused
  const appearedAt = useRef(performance.now())
  // In the top layer, so a notice shown while a modal dialog is open (a refused
  // section name) is drawn above the dialog and its backdrop, not under them.
  const hostRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host || typeof host.showPopover !== 'function') return
    host.setAttribute('popover', 'manual')
    host.showPopover()
    return () => { if (host.isConnected && host.matches(':popover-open')) host.hidePopover() }
  }, [])

  useEffect(() => {
    if (held) {
      setPhase('hold')
      return
    }
    const fade = Math.max(0, NOTICE_FADE_IN_MS - (performance.now() - appearedAt.current))
    // Under way: held until it is cleared or replaced (C-52).
    if (notice.holdUntilCleared) {
      const toHold = setTimeout(() => setPhase('hold'), fade)
      return () => clearTimeout(toHold)
    }
    const holdTime = notice.link ? LINKED_NOTICE_HOLD_MS : notice.holdMs ?? NOTICE_HOLD_MS
    const toHold = setTimeout(() => setPhase('hold'), fade)
    const toOut = setTimeout(() => setPhase('out'), fade + holdTime)
    const done = setTimeout(() => useTransientNoticeStore.getState().clear(notice.id), fade + holdTime + NOTICE_FADE_OUT_MS)
    return () => { clearTimeout(toHold); clearTimeout(toOut); clearTimeout(done) }
  }, [notice, held])

  return createPortal(
    <div ref={hostRef} className="tn-host" data-link={notice.link || notice.action ? '' : undefined}
      data-testid="transient-notice-host" style={{ top, pointerEvents: 'none' }} aria-hidden={phase === 'out' ? true : undefined}>
      <NoticePill notice={notice} phase={phase} setHovered={setHovered} setFocused={setFocused} />
    </div>,
    document.body,
  )
}
