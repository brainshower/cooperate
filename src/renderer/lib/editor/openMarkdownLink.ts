// Opens the file a Markdown preview link points at. The first candidate path
// that exists wins. Markdown opens in preview (where the link was clicked),
// other files open the way they do from search; office formats Cate can't show
// open in their own app; a folder is revealed in Files. A file that is already
// open is brought into view instead of opened twice. A file outside the
// workspace opens too, once the click has allowed it (main's clickedFiles.ts);
// a folder there opens in the system file manager.

import { getDocumentType, openFileAsPanel } from '../fs/fileRouting'
import { findFilePanel } from '../fs/filePanelLookup'
import { revealPanel } from '../workspace/panelReveal'
import { linkTargetPlacement } from '../../workspaceSearch/pinnedPlacement'
import { useUIStore } from '../../stores/uiStore'
import type { PanelPlacement } from '../../stores/appStore'
import { requestPanelJump } from './panelJump'
import { setPendingReveal } from './editorReveal'
import type { PanelJump } from './markdownLinks'
import type { ClickedFileAnswer } from '../../../shared/electron-api'

export type OpenLinkResult = 'opened' | 'missing'

const OPENS_IN_OWN_APP = new Set(['ppt', 'pptx', 'potx', 'odp', 'xls', 'xlsx', 'ods', 'odt', 'epub', 'doc', 'rtf'])
const NEW_TAB: PanelPlacement = { target: 'dock', zone: 'center' }

export interface OpenLinkDependencies {
  stat: (path: string, workspaceId: string) => Promise<{ isFile: boolean; isDirectory: boolean } | null>
  findOpenPanel: (workspaceId: string, path: string) => string | undefined
  revealPanel: (workspaceId: string, panelId: string) => Promise<unknown>
  openPanel: typeof openFileAsPanel
  /** Where a new panel goes; `from` is the panel the link was clicked in. */
  placement: (workspaceId: string, type: 'document' | 'editor', from?: string) => PanelPlacement | undefined
  openInOwnApp: (path: string, workspaceId: string) => Promise<unknown>
  revealFolder: (path: string) => void
  requestJump: (panelId: string, jump: PanelJump) => void
  /** A new editor's line jump waits for its file to load (an empty placeholder
   *  model comes first, so a line could land on it). */
  revealLineOnLoad: (panelId: string, line: number) => void
  /** A path the window can't read may be outside the workspace: the user's
   *  click allows that one file there, and a folder there opens in the
   *  system file manager (`folder`). */
  allowClicked?: (path: string, workspaceId: string) => Promise<ClickedFileAnswer>
}

function defaultDependencies(): OpenLinkDependencies {
  return {
    stat: async (path, workspaceId) => {
      try {
        return await window.electronAPI.fsStat(path, workspaceId)
      } catch {
        return null
      }
    },
    findOpenPanel: findFilePanel,
    revealPanel: (workspaceId, panelId) => revealPanel(workspaceId, panelId, { retry: true }),
    openPanel: openFileAsPanel,
    placement: (workspaceId, type, from) => linkTargetPlacement(workspaceId, from, type),
    openInOwnApp: (path, workspaceId) => window.electronAPI.shellOpenPath(path, workspaceId),
    revealFolder: (path) => useUIStore.getState().revealInFileTree(path),
    requestJump: requestPanelJump,
    revealLineOnLoad: (panelId, line) => setPendingReveal(panelId, { line }),
    allowClicked: async (path, workspaceId) => {
      try {
        return await window.electronAPI.fsAllowClickedFile(path, workspaceId)
      } catch {
        return 'none'
      }
    },
  }
}

function extension(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot < 0 || dot < path.lastIndexOf('/') ? '' : path.slice(dot + 1).toLowerCase()
}

export async function openMarkdownLinkTarget(
  workspaceId: string,
  candidates: string[],
  jump?: PanelJump,
  dependencies?: OpenLinkDependencies,
  /** The panel the link was clicked in: a new panel opens beside it. */
  from?: string,
): Promise<OpenLinkResult> {
  const deps = dependencies ?? defaultDependencies()
  for (const candidate of candidates) {
    let path = candidate
    let stat = await deps.stat(path, workspaceId)
    if (!stat && deps.allowClicked) {
      const allowed = await deps.allowClicked(path, workspaceId)
      if (allowed === 'folder') return 'opened'
      if (allowed !== 'none') {
        path = allowed.locator
        stat = await deps.stat(path, workspaceId)
      }
    }
    if (!stat) continue
    if (stat.isDirectory) {
      deps.revealFolder(path)
      return 'opened'
    }
    if (!stat.isFile) continue

    const ext = extension(path)
    if (OPENS_IN_OWN_APP.has(ext)) {
      await Promise.resolve(deps.openInOwnApp(path, workspaceId)).catch(() => undefined)
      return 'opened'
    }

    const documentType = getDocumentType(path)
    const openPanelId = deps.findOpenPanel(workspaceId, path)
    if (openPanelId) {
      await deps.revealPanel(workspaceId, openPanelId)
      if (jump && !documentType) deps.requestJump(openPanelId, jump)
      return 'opened'
    }
    const placement = deps.placement(workspaceId, documentType ? 'document' : 'editor', from) ?? NEW_TAB
    const markdownPreview = ext === 'md' || ext === 'mdx'
    const panelId = deps.openPanel(workspaceId, path, undefined, placement, undefined, markdownPreview ? { markdownPreview } : undefined)
    if (jump && !documentType) {
      if ('line' in jump) deps.revealLineOnLoad(panelId, jump.line)
      else deps.requestJump(panelId, jump)
    }
    return 'opened'
  }
  return 'missing'
}
