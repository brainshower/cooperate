// Who an extension panel belongs to, as the tab, the header and the window
// lists show it (Build Spec C-1, B.3): the extension's own icon and name from
// the installed list. A removed extension (or one the app no longer knows)
// keeps its icon, drawn muted. In a workspace joined to a server that serves
// its extensions, it is the server's list (REQ-030 AC12, Build Spec C-19): an
// extension the server hasn't is `notOnServer`, whatever this computer has.
import { PuzzlePiece, type Icon } from '@phosphor-icons/react'
import { useEffect, type CSSProperties } from 'react'
import type { ExtensionView } from '../../shared/extensionData'
import { ensureExtensionsStarted, extensionsFor, readServedOnce, useExtensionsStore, useWorkspaceExtensions, type WorkspaceExtensions } from '../stores/extensionsStore'
import { ExtensionIcon, phosphorIconByName } from './extensionIcon'

export interface ExtensionIdentity {
  /** The installed (or removed) extension; undefined for one from before the installed list. */
  view: ExtensionView | undefined
  name: string | undefined
  icon: string | null
  /** Removed, or unknown to the app. False until the list has loaded. */
  removed: boolean
  loaded: boolean
  /** A joined workspace whose server's list hasn't it (C-19 row 3). */
  notOnServer: boolean
  /** This computer's own list has neither it nor its tombstone: it was never installed here
   *  (C-19 "Not changed", DGAP-030). `removed` is true as well, for the muted glyph. */
  notInstalled: boolean
  /** Read from a joined server's list. */
  served: boolean
}

type ListState = Pick<ReturnType<typeof useExtensionsStore.getState>, 'installed' | 'entries' | 'installedLoaded'>

/** Who `extensionId` is in a workspace whose extensions are `where` (extensionsFor). */
export function servedIdentity(where: Exclude<WorkspaceExtensions, { kind: 'local' }>, extensionId: string | null | undefined): ExtensionIdentity {
  if (where.kind === 'waiting') {
    // The server's last list names a panel already open while the join is down (DGAP-027); the
    // frame still waits (`loaded` false) and opens its page again once the list is back.
    const kept = where.kept?.find(extension => extension.id === extensionId)
    return { view: undefined, name: kept?.name, icon: kept?.icon ?? null, removed: false, loaded: false, notOnServer: false, notInstalled: false, served: true }
  }
  const view = where.list.find(extension => extension.id === extensionId)
  return { view, name: view?.name, icon: view?.icon ?? null, removed: !!view?.removed, loaded: true, notOnServer: !view, notInstalled: false, served: true }
}

export function extensionIdentity(state: ListState, extensionId: string | null | undefined, where?: WorkspaceExtensions): ExtensionIdentity {
  if (where && where.kind !== 'local') return servedIdentity(where, extensionId)
  const view = state.installed.find(extension => extension.id === extensionId)
  // An extension from before the installed list is still known by its manifest.
  const manifest = view ? undefined : state.entries.find(entry => entry.manifest.id === extensionId && entry.enabled && entry.installed)?.manifest
  return {
    view,
    name: view?.name ?? manifest?.name,
    icon: view?.icon ?? null,
    removed: state.installedLoaded && (view ? view.removed : !manifest),
    loaded: state.installedLoaded,
    notOnServer: false,
    notInstalled: state.installedLoaded && !view && !manifest,
    served: false,
  }
}

/** `workspaceId`: the panel's workspace; the one in front without it. */
export function useExtensionIdentity(extensionId: string | null | undefined, workspaceId?: string | null): ExtensionIdentity {
  // A tab or a row must draw even where the list cannot be read; it then shows the puzzle piece.
  useEffect(() => { try { ensureExtensionsStarted() } catch { /* no list in this window */ } }, [])
  const installed = useExtensionsStore(state => state.installed)
  const entries = useExtensionsStore(state => state.entries)
  const installedLoaded = useExtensionsStore(state => state.installedLoaded)
  const where = useWorkspaceExtensions(workspaceId)
  return extensionIdentity({ installed, entries, installedLoaded }, extensionId, where)
}

/** The glyph a list draws for an extension panel, outside React. */
export function extensionGlyph(extensionId: string | null | undefined, workspaceId?: string | null): { Icon: Icon; removed: boolean } {
  readServedOnce(workspaceId)
  const state = useExtensionsStore.getState()
  const identity = extensionIdentity(state, extensionId, extensionsFor(state, workspaceId))
  return { Icon: phosphorIconByName(identity.icon) ?? PuzzlePiece, removed: identity.removed || identity.notOnServer }
}

/** The extension's own glyph in the colour of the text around it, for lists
 *  that draw every window's icon alike. */
export function ExtensionGlyph({ extensionId, size, className, style }: { extensionId?: string; size: number; className?: string; style?: CSSProperties }) {
  const Glyph = phosphorIconByName(useExtensionIdentity(extensionId).icon) ?? PuzzlePiece
  return <Glyph size={size} aria-hidden className={className} style={style} />
}

/** An extension panel's tab glyph: the extension colour on the active tab,
 *  muted on an inactive one and for a removed extension. */
export function ExtensionTabIcon({ extensionId, workspaceId, size, active = true, className }: { extensionId?: string; workspaceId?: string; size: number; active?: boolean; className?: string }) {
  const { icon, removed, notOnServer } = useExtensionIdentity(extensionId, workspaceId)
  return <ExtensionIcon name={icon} size={size} muted={!active || removed || notOnServer} className={className} />
}
