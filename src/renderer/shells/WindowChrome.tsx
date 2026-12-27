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

import React from 'react'
import { useUIStore } from '../stores/uiStore'
import { CommandPalette } from '../ui/CommandPalette'
import { SettingsDialog } from '../settings/SettingsDialog'
import { SavedLayoutsDialog } from '../dialogs/SavedLayoutsDialog'
import { DragOverlay } from '../drag'
import { QuestionSlideoutHost } from '../questionSlideout/QuestionSlideout'
import { ToolCreationDialog } from '../dialogs/ToolCreationDialog'
import { ManageBoardsDialog } from '../dialogs/ManageBoardsDialog'
import { ExtensionItemDialogs } from '../extensions/ExtensionItemDialogs'

/** Global Settings, also mounted alone while no workspace is open (at the chooser). */
export function SettingsHost(): React.JSX.Element | null {
  const showSettings = useUIStore((s) => s.showSettings)
  const settingsTarget = useUIStore((s) => s.settingsTarget)
  if (!showSettings) return null
  return <SettingsDialog isOpen={showSettings} onClose={() => useUIStore.getState().closeSettings()} target={settingsTarget ?? undefined} />
}

export default function WindowChrome(): React.JSX.Element {
  const showCommandPalette = useUIStore((s) => s.showCommandPalette)

  return (
    <>
      {showCommandPalette && <CommandPalette />}
      <SettingsHost />
      <SavedLayoutsDialog />
      <ToolCreationDialog />
      <ManageBoardsDialog />
      <ExtensionItemDialogs />
      <DragOverlay />
      <QuestionSlideoutHost />
    </>
  )
}
