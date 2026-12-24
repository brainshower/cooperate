// =============================================================================
// Unsent changes (Requirements REQ-030): nothing in an artifact is saved until
// it is sent. Each viewer with changes is listed here; closing one (a tab, a
// panel, its workspace), reloading it or quitting asks first. The question is
// shown by UnsentChangesHost, once per viewer, or once for all of them at quit.
// =============================================================================

import { create } from 'zustand'
import type { PanelState } from '../../shared/types'

export interface UnsentViewer {
  panelId: string
  label: string
  /** Sends the changes; resolves the reason it failed, or null once sent. */
  send(): Promise<string | null>
  /** Gives the changes up. */
  discard(): void
}

/** At quit, the other windows' artifacts with unsent changes: named in this
 *  window's one dialog, and sent or discarded with its answer (REQ-030.4). */
export interface UnsentElsewhere {
  labels: string[]
  /** Resolves why a send failed, or null. */
  send(): Promise<string | null>
  discard(): Promise<void>
}

interface UnsentPrompt { viewers: UnsentViewer[]; elsewhere?: UnsentElsewhere; resolve(proceed: boolean): void }

export const useUnsentChanges = create<{ viewers: Record<string, UnsentViewer>; prompt: UnsentPrompt | null }>(() => ({ viewers: {}, prompt: null }))

/** A viewer says it has unsent changes (or, with null, that it no longer has).
 *  Main hears the labels, so a quit knows which windows to ask (REQ-030.4). */
export function setUnsentViewer(panelId: string, viewer: UnsentViewer | null): void {
  const { viewers } = useUnsentChanges.getState()
  if (!viewer && !viewers[panelId]) return
  const next = { ...viewers }
  if (viewer) next[panelId] = viewer
  else delete next[panelId]
  useUnsentChanges.setState({ viewers: next })
  reportUnsentChanges()
}

export function reportUnsentChanges(): void {
  window.electronAPI?.artifactUnsentState?.(Object.values(useUnsentChanges.getState().viewers).map(viewer => viewer.label))
}

// One question at a time: a second waits for the first to be answered.
let queue: Promise<unknown> = Promise.resolve()

function ask(pick: () => UnsentViewer[], elsewhere?: UnsentElsewhere): Promise<boolean> {
  const answer = queue.then(() => new Promise<boolean>(resolve => {
    const viewers = pick()
    if (!viewers.length && !elsewhere?.labels.length) { resolve(true); return }
    useUnsentChanges.setState({ prompt: { viewers, ...(elsewhere?.labels.length ? { elsewhere } : {}), resolve: proceed => { useUnsentChanges.setState({ prompt: null }); resolve(proceed) } } })
  }))
  queue = answer.catch(() => undefined)
  return answer
}

const unsent = (panelId: string) => useUnsentChanges.getState().viewers[panelId]

/** Before these panels close or reload: one dialog per viewer with unsent
 *  changes. True when the caller may go on (sent, discarded, or nothing to ask). */
export async function confirmUnsentChanges(panelIds: string[]): Promise<boolean> {
  for (const panelId of panelIds) {
    if (!unsent(panelId)) continue
    if (!await ask(() => { const viewer = unsent(panelId); return viewer ? [viewer] : [] })) return false
  }
  return true
}

/** The close gate, beside the unsaved-editor and running-terminal ones. */
export function confirmCloseUnsentArtifacts(panels: Array<PanelState | undefined>): Promise<boolean> {
  return confirmUnsentChanges(panels.filter((panel): panel is PanelState => !!panel && panel.type === 'artifact').map(panel => panel.id))
}

/** At quit: one dialog for every viewer with unsent changes, in this window
 *  and (`others`, their labels) in every other window. */
export function confirmUnsentChangesAtQuit(others: string[] = []): Promise<boolean> {
  const elsewhere: UnsentElsewhere = {
    labels: others,
    send: () => window.electronAPI.artifactUnsentSettleOthers('send'),
    discard: async () => { await window.electronAPI.artifactUnsentSettleOthers('discard') },
  }
  return ask(() => Object.values(useUnsentChanges.getState().viewers), elsewhere)
}

/** Another window's quit dialog was answered: send or discard every unsent
 *  change in this window without asking. Resolves why a send failed, or null. */
export async function settleAllUnsentChanges(action: 'send' | 'discard'): Promise<string | null> {
  for (const viewer of Object.values(useUnsentChanges.getState().viewers)) {
    if (action === 'discard') viewer.discard()
    else { const failed = await viewer.send(); if (failed) return failed }
    setUnsentViewer(viewer.panelId, null)
  }
  return null
}
