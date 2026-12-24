// Sidebar actions that other parts of the app trigger (shortcuts, menus).
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { sectionsForRoot, type NavSection } from '../../shared/navSidebar'
import { useNavStore } from './navStore'
import { openChooserStep } from '../chooser/chooserStore'

function selectedRoot(): string {
  const app = useAppStore.getState()
  return app.workspaces.find(workspace => workspace.id === app.selectedWorkspaceId)?.rootPath ?? ''
}

/** Show the left sidebar with a section open (Files, Changes, Windows). */
export function showNavSection(section: NavSection): void {
  const root = selectedRoot()
  if (useUIStore.getState().leftSidebarHidden) useUIStore.getState().setLeftSidebarHidden(false)
  const nav = useNavStore.getState()
  if (nav.nav.hidden.includes(section)) nav.setHidden(section, false)
  nav.setSectionOpen(root, section, true)
}

/** Open the workspace chooser for the Switch Workspace command. */
export function showWorkspaceList(): void {
  openChooserStep('list')
}

/** ⇧⌘X: open Files (showing the sidebar and the section if needed), or
 *  collapse it when it is already open and in view. */
export function toggleFilesSection(): void {
  const root = selectedRoot()
  const ui = useUIStore.getState()
  const nav = useNavStore.getState()
  const open = sectionsForRoot(nav.nav, root, useSettingsStore.getState().showFileExplorerOnLaunch).files.open
  const inView = !ui.leftSidebarHidden && !nav.nav.hidden.includes('files') && open
  if (ui.leftSidebarHidden) ui.setLeftSidebarHidden(false)
  if (nav.nav.hidden.includes('files')) nav.setHidden('files', false)
  nav.setSectionOpen(root, 'files', !inView)
}

/** The command palette's sidebar entries: show or hide a section, reset the layout. */
export function setNavSectionShown(section: NavSection, shown: boolean): void {
  if (shown) showNavSection(section)
  else useNavStore.getState().setHidden(section, true)
}

export function resetNavLayout(): void {
  useNavStore.getState().resetLayout(selectedRoot())
}
