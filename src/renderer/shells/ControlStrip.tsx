// =============================================================================
// The control strip (Always-On Server REQ-020, REQ-021; Build Spec C-16): the
// first row of the centre dock zone, and of each dock window, while another
// screen is in control of the workspace. Watching: "Controlled from {{screen}}"
// with Take control; Lost: "{{screen}} took control" with Take control back;
// Nudge: a refused input lights it up for 2.5 s. Hidden on the screen in
// control and when there's only one screen.
//
// The flash (Always-On Server Fixes REQ-016, Build Spec C-16): each refusal
// pulses the strip twice in 0.6 s, then it holds lit until 2.5 s from the latest
// refusal; under Reduce Motion it shows a steady highlight for the same time.
// `data-flash` says which; the colours and keyframes are in globals.css
// (`[data-control-strip]`), and a new refusal restarts the pulse by switching
// between two identical keyframes (`data-flash-parity`).
// =============================================================================

import { HandGrabbing, Monitor } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { useAppStore } from '../stores/appStore'
import { takeControl, useControlStore } from '../lib/workspace/workspaceControl'

interface ControlStripProps {
  workspaceId: string | undefined
  /** Left padding: what floats over the window's top-left (traffic lights, the sidebar toggle). */
  leftReserve?: number
  /** Right padding: what floats over its top-right (the sidebar toggle, window controls). */
  rightReserve?: number
}

/** The two identical keyframes a refusal alternates between, so each one starts the pulse again. */
const FLASH_PARITY = ['b', 'a'] as const

/** Whether the strip shows for `workspaceId` on this screen. */
export function useControlStripShown(workspaceId: string | undefined): boolean {
  const rootPath = useAppStore(s => (workspaceId ? s.workspaces?.find(w => w.id === workspaceId)?.rootPath : undefined))
  return useControlStore(s => {
    const view = rootPath ? s.views[rootPath] : undefined
    return !!view && !view.inControl && !!view.holderName
  })
}

export default function ControlStrip({ workspaceId, leftReserve = 0, rightReserve = 0 }: ControlStripProps) {
  const t = useT()
  const rootPath = useAppStore(s => (workspaceId ? s.workspaces?.find(w => w.id === workspaceId)?.rootPath : undefined))
  const view = useControlStore(s => (rootPath ? s.views[rootPath] : undefined))
  const flash = useControlStore(s => (rootPath && s.nudge?.rootPath === rootPath ? s.nudge : null))
  if (!workspaceId || !view || view.inControl || !view.holderName) return null
  const screen = view.holderName
  const nudged = !!flash
  return (
    <div
      data-control-strip=""
      {...(flash ? { 'data-nudge': '', 'data-flash': flash.motion, 'data-flash-parity': FLASH_PARITY[flash.count % 2] } : {})}
      {...(view.lost ? { 'data-lost': '' } : {})}
      role="status"
      className="flex-none flex items-center gap-2.5 h-11 border-b whitespace-nowrap select-none"
      style={{
        paddingLeft: 14 + leftReserve,
        paddingRight: 10 + rightReserve,
        fontSize: 12.5,
        lineHeight: '18px',
        WebkitAppRegion: 'no-drag',
      } as React.CSSProperties}
    >
      <Monitor size={14} className="flex-none" style={{ color: 'var(--text-muted)' }} aria-hidden />
      <span data-control-title="" className="flex-none" style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
        {view.lost ? t('server:control.lost', { screen }) : t('server:control.controlledFrom', { screen })}
      </span>
      <span
        data-control-body=""
        className="flex-1 min-w-0 truncate"
        style={{ color: nudged ? 'var(--text-primary)' : 'var(--text-muted)' }}
      >
        {nudged ? t('server:control.nudge') : view.lost ? t('server:control.lostBody') : t('server:control.watching')}
      </span>
      <button
        type="button"
        data-btn="control-take"
        onClick={() => { void takeControl(workspaceId) }}
        className="flex-none inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
        style={{
          height: 30,
          padding: '0 14px',
          borderRadius: 7,
          fontSize: 13,
          fontWeight: 600,
          lineHeight: 1,
          border: 0,
          background: 'var(--attention-fill)',
          color: 'var(--text-inverse)',
          boxShadow: '0 0 0 3px color-mix(in srgb, var(--activity-orange) 28%, transparent), 0 2px 6px var(--shadow-node)',
        }}
      >
        <HandGrabbing size={15} weight="bold" aria-hidden />
        {view.lost ? t('server:control.takeBack') : t('server:control.take')}
      </button>
    </div>
  )
}
