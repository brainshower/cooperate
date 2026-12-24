import type { Point } from '../../../shared/types'
import type { PanelPlacement } from '../../stores/appStore'
import { useAppStore } from '../../stores/appStore'
import { panelFilePath } from '../../../shared/runtimeLocator'
import { setPendingReveal } from '../editor/editorReveal'
import { MEDIA_CONTENT_TYPES, mediaKindForPath } from '../../../shared/media/mediaTypes'

export type DocumentType = 'pdf' | 'docx' | 'image' | 'video' | 'audio'

export function isMediaDocumentType(type: DocumentType | null | undefined): type is 'video' | 'audio' {
  return type === 'video' || type === 'audio'
}

const DOCUMENT_EXTENSIONS: Record<string, DocumentType> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.png': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.ico': 'image',
  '.tiff': 'image',
  '.tif': 'image',
  // Video Support REQ-003 AC2: media opens in the document panel too.
  ...Object.fromEntries(Object.keys(MEDIA_CONTENT_TYPES).map(ext => [ext, mediaKindForPath(`file${ext}`)!])),
}

export function getDocumentType(filePath: string): DocumentType | null {
  const dotIndex = filePath.lastIndexOf('.')
  if (dotIndex === -1) return null
  const ext = filePath.slice(dotIndex).toLowerCase()
  return DOCUMENT_EXTENSIONS[ext] ?? null
}

export function openFileAsPanel(
  workspaceId: string,
  filePath: string,
  position?: Point,
  placement?: PanelPlacement,
  page?: number,
  initial?: { markdownPreview?: boolean; line?: number; thisComputer?: boolean },
): string {
  const store = useAppStore.getState()
  // A joined or remote workspace's file is its server's, however the path came (Always-On
  // Server Fixes REQ-009 AC3): the agent's links and other server records give its bare
  // path there. `thisComputer` is a file of this computer's own, given on purpose (a drop
  // from the system's file manager, this computer's settings file), and kept as it is.
  if (!initial?.thisComputer) filePath = panelFilePath(store.workspaces.find(w => w.id === workspaceId)?.rootPath, filePath)
  const docType = getDocumentType(filePath)
  if (docType) {
    return store.createDocument(workspaceId, filePath, docType, position, placement, page)
  }
  const panelId = store.createEditor(workspaceId, filePath, position, placement, initial)
  if (initial?.line && !initial.markdownPreview) setPendingReveal(panelId, { line: initial.line })
  return panelId
}
