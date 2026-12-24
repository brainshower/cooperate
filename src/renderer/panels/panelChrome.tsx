// =============================================================================
// Panel chrome — the contract between a panel and whatever host renders chrome
// on top of it.
//
// The host (DockTabStack) overlays the worktree chip on the panel's top-right.
// A panel that puts its own UI in that corner — the terminal's search row, say —
// reports the clash by claiming the corner, and the host's chrome stands down
// for as long as the claim is held.
//
// Panels report; the host decides. That keeps the host from having to know what
// any given panel keeps in its corner, and keeps panel-local widget state out of
// the global stores.
// =============================================================================

import React, { createContext, useContext, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { PanelZoomContext } from '../panelHeader/PanelZoomContext'
import { scalePercent } from '../lib/scale'
import { useT } from '../i18n'
import { Tooltip } from '../ui/Tooltip'

export interface PanelChromeApi {
  /** Report whether the panel's own UI currently occupies its top-right corner. */
  setCornerClaimed: (claimed: boolean) => void
  active?: boolean
  titleControls?: HTMLElement | null
  setTitlePath?: (path: string | undefined) => void
}

/** Panels rendered without a chrome host (detached dock windows, tests) claim
 *  into the void rather than needing to know whether a host is there. */
const NOOP: PanelChromeApi = { setCornerClaimed: () => {}, active: false }

export const PanelChromeContext = createContext<PanelChromeApi | null>(null)

export const PanelChromeProvider: React.FC<{
  api: PanelChromeApi
  /** Only the visible panel can clash with the host's chrome; hidden keep-alive
   *  slots are wired to the no-op so they can't hold a claim off-screen. */
  enabled: boolean
  children: React.ReactNode
}> = ({ api, enabled, children }) => (
  <PanelChromeContext.Provider value={enabled ? api : NOOP}>{children}</PanelChromeContext.Provider>
)

/** Claim the panel's top-right corner while `claimed` is true. Released on
 *  unmount, so every path that hides the claiming UI is covered. */
export function useClaimPanelCorner(claimed: boolean): void {
  const { setCornerClaimed } = useContext(PanelChromeContext) ?? NOOP
  useEffect(() => {
    setCornerClaimed(claimed)
    return () => setCornerClaimed(false)
  }, [claimed, setCornerClaimed])
}

export function PanelZoomBadge() {
  const { zoom, reset } = useContext(PanelZoomContext)
  const t = useT()
  if (zoom === 1) return null
  return <Tooltip label={t('settings:appearance.panelZoomReset')}><button
    type="button"
    data-panel-zoom
    aria-label={t('settings:appearance.panelZoomLabel', { percent: scalePercent(zoom) })}
    className="shrink-0 rounded-[6px] border border-subtle bg-surface-3 px-[7px] py-px font-mono text-[11.5px] font-semibold leading-none tabular-nums text-primary hover:bg-surface-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
    onClick={reset}
  >{scalePercent(zoom)}</button></Tooltip>
}

/** Keep controls in the panel's React tree and the active stack's DOM. */
export function PanelTitleControls({ children }: { children?: React.ReactNode }) {
  const chrome = useContext(PanelChromeContext)
  const content = <><PanelZoomBadge />{children}</>
  if (!chrome) return <div data-title-controls className="inline-flex items-center gap-1">{content}</div>
  return chrome.titleControls ? createPortal(content, chrome.titleControls) : null
}

export function PanelTitleExtras({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const chrome = useContext(PanelChromeContext)
  return <div {...props} hidden={!!chrome} data-title-overflow-only>{children}</div>
}

export function usePanelTitlePath(path: string | undefined) {
  const setTitlePath = useContext(PanelChromeContext)?.setTitlePath
  useEffect(() => { setTitlePath?.(path) }, [setTitlePath, path])
}
