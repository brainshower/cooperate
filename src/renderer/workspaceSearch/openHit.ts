import { extensionItem, type WorkspaceSearchHit } from '../../shared/workspaceSearch'
import { getDocumentType, openFileAsPanel } from '../lib/fs/fileRouting'
import { setPendingReveal } from '../lib/editor/editorReveal'
import type { PanelPlacement } from '../stores/appStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { searchHitPlacement } from './pinnedPlacement'
import { openSearchItem } from './openItem'
import { openSearchChat } from './openChatHit'
import { openSearchRecord } from './openExtensionHit'
import { openArtifact } from '../artifacts/openArtifact'

export interface OpenHitContext {
  workspaceId: string
  host: 'overlay' | 'panel'
  preserveOverlay?: boolean
  /** REQ-024: the current canvas is the default; `tab` is the menu's "Open in new tab". */
  target?: 'canvas' | 'tab'
  /** The words searched for: a chat result flashes them in its message. */
  query?: string
  /** A chat opened but its message was not found (shown if the search is still open). */
  onLateNotice?: (notice: string) => void
}

export interface OpenHitDependencies {
  openFileAsPanel: typeof openFileAsPanel
  setPendingReveal: typeof setPendingReveal
  canvasPlacement: (workspaceId: string, type: 'document' | 'editor') => PanelPlacement | undefined
  revealFile: (path: string, workspaceId: string) => Promise<unknown>
  openExternalFile: (path: string, workspaceId: string) => Promise<unknown>
  dismiss: () => void
  /** Left out, the viewer opens the usual way. */
  openArtifact?: (workspaceId: string, artifactId: string) => Promise<unknown>
  /** Left out, an extension's item opens the usual way. */
  openRecord?: typeof openSearchRecord
}

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'svg', 'webp', 'bmp', 'ico', 'tiff', 'tif'])
const EXTERNAL_EXTENSIONS = new Set(['ppt', 'pptx', 'potx', 'odp', 'xls', 'xlsx', 'ods', 'odt', 'epub'])

function extension(path: string): string {
  const clean = path.split(/[?#]/, 1)[0]
  const dot = clean.lastIndexOf('.')
  return dot < 0 ? '' : clean.slice(dot + 1).toLocaleLowerCase()
}

function pageFromSection(section: string): number | undefined {
  const match = /^p(\d+)$/.exec(section)
  return match ? Number(match[1]) : undefined
}

function defaultDependencies(): OpenHitDependencies {
  return {
    openFileAsPanel,
    setPendingReveal,
    canvasPlacement: searchHitPlacement,
    revealFile: (path, workspaceId) => window.electronAPI.shellShowInFolder(path, workspaceId),
    openExternalFile: (path, workspaceId) => window.electronAPI.shellOpenPath(path, workspaceId),
    dismiss: () => undefined,
  }
}

// A new tab beside the canvas: Cate's centre dock.
const NEW_TAB: PanelPlacement = { target: 'dock', zone: 'center' }

/** Central REQ-024 router. The hit locator is deliberately forwarded unchanged. */
export async function openWorkspaceSearchHit(
  hit: WorkspaceSearchHit,
  context: OpenHitContext,
  dependencies?: OpenHitDependencies,
): Promise<{ notice: string } | void> {
  const deps = dependencies ?? defaultDependencies()
  if (hit.chat) {
    // A chat result opens the chat at its message; a gone chat opens nothing
    // and leaves the search open with a notice.
    const result = await openSearchChat(hit, {
      workspaceId: context.workspaceId,
      query: context.query ?? '',
      ...(context.target ? { target: context.target } : {}),
      ...(context.onLateNotice ? { onMessageMissing: context.onLateNotice } : {}),
    })
    if (result.notice) return { notice: result.notice }
    if (context.host === 'overlay' && !context.preserveOverlay) deps.dismiss()
    return
  }
  if (hit.artifact) {
    // An artifact result opens its viewer beside the chat in use, or as a tab,
    // or focuses the one already open. One deleted since the search opens too:
    // its viewer says it was deleted (Artifacts REQ-027.2 and its failure mode).
    await (deps.openArtifact ?? openArtifact)(context.workspaceId, hit.artifact.id)
    if (context.host === 'overlay' && !context.preserveOverlay) deps.dismiss()
    return
  }
  if (extensionItem(hit)) {
    // A record of an extension's item opens the item at that record; a gone
    // item or record opens nothing and leaves the search open with a notice.
    const result = await (deps.openRecord ?? openSearchRecord)(hit, { workspaceId: context.workspaceId, ...(context.target ? { target: context.target } : {}) })
    if (result.notice) return { notice: result.notice }
    if (context.host === 'overlay' && !context.preserveOverlay) deps.dismiss()
    return
  }
  if (hit.item) {
    // A board or map result opens at its item; a gone item opens nothing and
    // leaves the search open with a notice.
    const result = await openSearchItem(hit, { workspaceId: context.workspaceId, ...(context.target ? { target: context.target } : {}) })
    if (result.notice) return { notice: result.notice }
    if (context.host === 'overlay' && !context.preserveOverlay) deps.dismiss()
    return
  }
  const ext = extension(hit.path)

  if (EXTERNAL_EXTENSIONS.has(ext)) {
    // Electron/OS owns missing-handler behavior. Invoke both best-effort and
    // contain any transport/no-handler rejection so callers never surface a
    // second Cate error or create an unhandled promise rejection.
    await Promise.allSettled([
      deps.revealFile(hit.path, context.workspaceId),
      deps.openExternalFile(hit.path, context.workspaceId),
    ])
  } else {
    const page = ext === 'pdf' ? pageFromSection(hit.section) : undefined
    const panelId = deps.openFileAsPanel(
      context.workspaceId,
      hit.path,
      undefined,
      // Result activation is already an explicit placement decision, so it
      // opens immediately instead of spawning the canvas ghost picker. GAP-039:
      // the current canvas by default. Without a canvas the tab is what is left.
      (context.target === 'tab' ? undefined : deps.canvasPlacement(context.workspaceId, getDocumentType(hit.path) ? 'document' : 'editor'))
        ?? NEW_TAB,
      ...(page === undefined ? [] : [page]),
    )
    if (hit.line !== undefined && ext !== 'pdf' && ext !== 'docx' && !IMAGE_EXTENSIONS.has(ext)) {
      deps.setPendingReveal(panelId, { line: hit.line })
    }
  }

  if (context.host === 'overlay' && !context.preserveOverlay) deps.dismiss()
}

/** C-11 secondary group: the row actions that do not open the hit in Cate. */
export function revealHitInFileTree(hit: WorkspaceSearchHit): void {
  useUIStore.getState().revealInFileTree(hit.path)
}

export function openHitExternally(hit: WorkspaceSearchHit, workspaceId: string): void {
  // As the unsupported-format path: the OS owns a missing handler (REQ-024 AC6).
  void Promise.resolve(window.electronAPI.shellOpenPath(hit.path, workspaceId)).catch(() => undefined)
}

export function copyHitPath(hit: WorkspaceSearchHit, workspaceId: string): void {
  const root = useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.rootPath?.replace(/\/+$/, '')
  const relative = root && hit.path.startsWith(`${root}/`) ? hit.path.slice(root.length + 1) : hit.path
  void navigator.clipboard.writeText(relative)
}
