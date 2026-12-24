// =============================================================================
// Settings → Extensions (Extensions REQ-048, Build Spec C-16): one list of what
// is installed, however it was made, each with Remove…. Extensions are made and
// changed by asking the agent, so there is nothing to browse, add or switch on
// here. The list follows the installed registry live.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import type { ExtensionView } from '../../shared/extensionData'
import { ensureExtensionsStarted, readyExtensions, useExtensionsStore } from '../stores/extensionsStore'
import { useT } from '../i18n'
import { ExtensionEntry } from './ExtensionEntry'
import { RemoveExtensionDialog } from './RemoveExtensionDialog'
import { clearExtensionEntryRequest, extensionEntryId, useExtensionEntryFocus } from './extensionEntryFocus'
import { ServedExtensionsList, useServedLists } from './ServedLists'

export function ExtensionsSettings() {
  // While a joined workspace is in front: the server's list, read only (Always-On Server, Parked 30 B).
  const served = useServedLists()
  return served ? <ServedExtensionsList {...served} /> : <ExtensionsHere />
}

function ExtensionsHere() {
  const t = useT()
  const installed = useExtensionsStore(state => state.installed)
  const loaded = useExtensionsStore(state => state.installedLoaded)
  const wanted = useExtensionEntryFocus(state => state.extensionId)
  const [removing, setRemoving] = useState<ExtensionView | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const extensions = readyExtensions(installed)
  useEffect(() => { ensureExtensionsStarted() }, [])

  // A card's Manage button asks for one entry: bring it into view once it is drawn.
  const wantedDrawn = !!wanted && extensions.some(extension => extension.id === wanted)
  useEffect(() => {
    if (!wanted) return
    if (!wantedDrawn) { if (loaded) clearExtensionEntryRequest(); return }
    const entry = list.current?.querySelector<HTMLElement>(`[id=${JSON.stringify(extensionEntryId(wanted))}]`)
    clearExtensionEntryRequest()
    if (!entry) return
    entry.scrollIntoView?.({ block: 'nearest' })
    entry.setAttribute('data-settings-highlight', '')
    const view = entry.ownerDocument.defaultView ?? window
    view.setTimeout(() => entry.removeAttribute('data-settings-highlight'), 2300)
  }, [wanted, wantedDrawn, loaded])

  const remove = (extension: ExtensionView) => {
    setRemoving(null)
    void window.electronAPI.extensionRemove(extension.id)
      .catch(() => undefined)
      .then(() => useExtensionsStore.getState().refresh())
  }

  return <div data-anchor="extensions" ref={list} className="flex flex-col gap-[18px]">
    {extensions.map(extension => <ExtensionEntry key={extension.id} extension={extension} onRemove={() => setRemoving(extension)} />)}
    {loaded && extensions.length === 0 && <p data-extensions-empty className="m-0 text-[12.5px] text-[var(--text-muted)]">{t('settings:extensions.empty')}</p>}
    {removing && <RemoveExtensionDialog extension={removing} onCancel={() => setRemoving(null)} onRemove={() => remove(removing)} />}
  </div>
}
