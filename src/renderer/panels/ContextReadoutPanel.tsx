// =============================================================================
// ContextReadoutPanel — the pinned readout (REQ-028, Build Spec C-8).
//
// Cate's native panel title bar names and closes it (DGAP-022 precedent: no
// pin, stripe, dot or grip of its own). The body is the shared readout view
// with a slim meta row, fed by every capture broadcast to this window. A
// restored panel — relaunch or an in-session layout load — shows the
// no-capture-yet state until the next capture (AC8, GAP-018); a panel created
// by Pin shows the record it was pinned from. What a panel shows, and since
// when, lives in the capture store keyed by panel id, not in component state,
// so a remount (workspace switch, dock move) shows a capture taken while the
// panel was unmounted (AC6, GAP-033). Captures are never persisted.
// =============================================================================

import React, { useEffect } from 'react'
import type { PanelProps } from './types'
import { ContextReadout, ContextReadoutEmpty } from '../context/ContextReadout'
import { ensureCaptureBroadcastSubscribed, forgetPinnedPanel, pinnedRecordFor, registerPinnedReadout, useCaptureStore } from '../context/captureStore'
import { useAppStore } from '../stores/appStore'

export default function ContextReadoutPanel({ panelId, workspaceId }: PanelProps): React.JSX.Element {
  // Re-render on every capture this window sees; the store then decides whether
  // it is newer than the panel's appearance.
  useCaptureStore((state) => state.generation)
  const record = pinnedRecordFor(panelId)
  useEffect(() => { ensureCaptureBroadcastSubscribed() }, [])
  // While this panel is on screen it shows every capture, so the readout key
  // must not raise a floating readout over it (Matt, 2026-09-22).
  useEffect(() => registerPinnedReadout(panelId), [panelId])
  // Forget the shown record once the panel itself is gone (closed), but not on
  // a remount that keeps the panel (dock move, detach).
  useEffect(() => () => {
    const workspace = useAppStore.getState().workspaces.find((candidate) => candidate.id === workspaceId)
    if (!workspace?.panels[panelId]) forgetPinnedPanel(panelId)
  }, [panelId, workspaceId])
  if (!record) return <ContextReadoutEmpty />
  return <ContextReadout record={record} lifetime="pinned" />
}
