// =============================================================================
// WindowChrome — the shared overlay chrome every Cate window renders: the Cmd+K
// command palette, the settings window, the skills + saved-layouts dialogs, and
// the cross-window drag overlay.
//
// Mounted by each shell INSIDE its store providers (so the palette's
// useCanvasStoreApi resolves the right canvas). Pairs with useWindowRuntime,
// which installs the matching behavior (shortcuts open the palette, Cmd+, /
// provider sign-in open settings). Replaces the per-shell copies that previously
// drifted between the main window and the detached shells.
//
// The skills + saved-layouts dialogs live here (not just in MainApp) because the
// command palette — which every window has — can open them; without them mounted
// here, that action in a detached window would flip the flag and show nothing.
// Both self-gate on their uiStore `show` flag, so they're inert until opened.
// =============================================================================

import React, { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useUIStore } from '../stores/uiStore'
import { CommandPalette } from '../ui/CommandPalette'
import { SettingsDialog } from '../settings/SettingsDialog'
import { SavedLayoutsDialog } from '../dialogs/SavedLayoutsDialog'
import { DragOverlay } from '../drag'
import { QuestionSlideoutHost } from '../questionSlideout/QuestionSlideout'
import { ToolCreationDialog } from '../dialogs/ToolCreationDialog'
import { ManageBoardsDialog } from '../dialogs/ManageBoardsDialog'
import { ExtensionItemDialogs } from '../extensions/ExtensionItemDialogs'

function KeepRunningSetup() {
  const t = useT()
  const [open, setOpen] = useState(false)
  useEffect(() => window.electronAPI.onKeepRunningSetup?.(() => setOpen(true)), [])
  if (!open) return null

  return (
    <ConfirmDialog
      variant="primary"
      title={t('main:menu.app.allowConnections')}
      confirmLabel={t('main:menu.app.openSettings')}
      onCancel={() => setOpen(false)}
      onConfirm={() => {
        setOpen(false)
        useUIStore.getState().openSettings({ screen: 'global', section: 'general', anchor: 'let-other-computers-connect' })
      }}
    >
      <p>{t('main:menu.app.allowConnectionsDetail')}</p>
      <p className="mt-3 text-primary">{t('main:menu.app.allowConnectionsStep', { setting: t('settings:general.serve.label') })}</p>
    </ConfirmDialog>
  )
}

export default function WindowChrome(): React.JSX.Element {
  const showCommandPalette = useUIStore((s) => s.showCommandPalette)
  const showSettings = useUIStore((s) => s.showSettings)
  const settingsTarget = useUIStore((s) => s.settingsTarget)
  const closeSettings = useUIStore((s) => s.closeSettings)

  return (
    <>
      {showCommandPalette && <CommandPalette />}
      {showSettings && (
        <SettingsDialog
          isOpen={showSettings}
          onClose={closeSettings}
          target={settingsTarget ?? undefined}
        />
      )}
      <KeepRunningSetup />
      <SavedLayoutsDialog />
      <ToolCreationDialog />
      <ManageBoardsDialog />
      <ExtensionItemDialogs />
      <DragOverlay />
      <QuestionSlideoutHost />
    </>
  )
}
