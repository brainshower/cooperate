import { useRef, useState } from 'react'
import { create } from 'zustand'
import { useT } from '../i18n'
import { getActivePanelId } from '../lib/activePanel'
import PanelButton from './PanelButton'

type Action = () => Promise<boolean>
type PanelActions = { update?: Action; data?: Action; reveal?: Action }

const usePanelActions = create<{ panels: Record<string, PanelActions> }>(() => ({ panels: {} }))
const preparePanelActions = new Map<string, () => Promise<void>>()

export function registerPanelActionPreparation(panelId: string, prepare: () => Promise<void>): () => void {
  preparePanelActions.set(panelId, prepare)
  return () => { if (preparePanelActions.get(panelId) === prepare) preparePanelActions.delete(panelId) }
}

/** Only the surface receiving interaction may offer an action in its footer. */
export function interactingResourcePanel(extensionId?: string, windowFocused = document.hasFocus(), itemId?: string): string | null {
  if (!windowFocused) return null
  const selector = '[data-extension-frame], [data-artifact-viewer]'
  const active = document.activeElement
  const panelId = getActivePanelId()
  const section = active?.closest<HTMLElement>(selector) ?? (active === document.body && panelId
    ? [...document.querySelectorAll<HTMLElement>(selector)].find(element => (element.dataset.extensionFrame ?? element.dataset.artifactViewer) === panelId)
    : undefined)
  if (!section?.getClientRects().length) return null
  if ((extensionId && section.dataset.extensionId !== extensionId) || (itemId && section.dataset.extensionItem !== itemId)) return null
  return section.dataset.extensionFrame ?? section.dataset.artifactViewer ?? null
}

export function offerPanelAction(panelId: string, kind: keyof PanelActions, run: Action): () => void {
  usePanelActions.setState(({ panels }) => ({ panels: { ...panels, [panelId]: { ...panels[panelId], [kind]: run } } }))
  return () => { clearPanelAction(panelId, kind, run) }
}

function clearPanelAction(panelId: string, kind: keyof PanelActions, run: Action): void {
  usePanelActions.setState(({ panels }) => {
    if (panels[panelId]?.[kind] !== run) return { panels }
    const remaining = { ...panels[panelId] }
    delete remaining[kind]
    const next = { ...panels }
    if (remaining.update || remaining.data || remaining.reveal) next[panelId] = remaining
    else delete next[panelId]
    return { panels: next }
  })
}

export function PanelUpdateNotice({ panelId, accent, applyUpdate }: { panelId: string; accent: string; applyUpdate?: Action }) {
  const t = useT()
  const offered = usePanelActions(state => state.panels[panelId])
  const inFlight = useRef<Action | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<Action | null>(null)
  const update = applyUpdate ?? offered?.update ?? offered?.data
  const reveal = offered?.reveal
  if (!update && !reveal) return null

  async function apply(kind: keyof PanelActions, run: Action) {
    if (inFlight.current) return
    inFlight.current = run
    setBusy(true)
    setFailed(null)
    try {
      if (kind !== 'data') await preparePanelActions.get(panelId)?.()
      if (await run()) clearPanelAction(panelId, kind, run)
    } catch {
      setFailed(() => run)
    } finally {
      inFlight.current = null
      setBusy(false)
    }
  }

  return <div data-panel-update className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-t border-subtle bg-surface-0 px-3 py-1">
    <span role="status" className="min-w-0 flex-1 text-xs text-muted">
      {failed && (failed === update || failed === reveal) ? t('panels:resourceUpdate.failed') : update ? t('panels:resourceUpdate.available') : t('panels:resourceUpdate.showAvailable')}
    </span>
    {update && <PanelButton accent={accent} disabled={busy} onClick={() => { void apply(update === offered?.data ? 'data' : 'update', update) }}>{t('panels:resourceUpdate.view')}</PanelButton>}
    {reveal && <PanelButton accent={accent} variant={update ? 'secondary' : 'primary'} disabled={busy} onClick={() => { void apply('reveal', reveal) }}>{t('panels:resourceUpdate.show')}</PanelButton>}
  </div>
}
