import { englishT } from '../../shared/i18n'
// PPTX Presentations REQ-016: the renderer side of cate.document.reload, and the
// chat lookup the deck tools use for .cooperate/slides/<chat>/ (REQ-008 AC4).

import { parseLocator } from '../../shared/runtimeLocator'

/** Reload one document panel from disk; resolves true when it reloaded. */
export type DocumentReloader = (page?: number) => Promise<boolean>

const reloaders = new Map<string, DocumentReloader>()
/** The workspace and file (as a bare path) each registered panel shows, for a reload by path (REQ-016 AC2). */
const reloaderPaths = new Map<string, { workspaceId: string; path: string }>()

/** DocumentPanel registers while mounted; returns the unregister function. */
export function registerDocumentReloader(panelId: string, reload: DocumentReloader, file?: { workspaceId: string; filePath?: string }): () => void {
  reloaders.set(panelId, reload)
  if (file?.filePath) reloaderPaths.set(panelId, { workspaceId: file.workspaceId, path: parseLocator(file.filePath).path })
  else reloaderPaths.delete(panelId)
  return () => {
    if (reloaders.get(panelId) !== reload) return
    reloaders.delete(panelId)
    reloaderPaths.delete(panelId)
  }
}

export function documentReloaderFor(panelId: string): DocumentReloader | undefined {
  return reloaders.get(panelId)
}

export type DocumentMethodOutcome = { ok: true; result: Record<string, unknown> } | { ok: false; error: string }

export interface DocumentMethodDeps {
  chatIdForActor(workspaceId: string, actorId: unknown): string | undefined
}

export async function handleDocumentMethod(workspaceId: string, method: string, args: Record<string, unknown>, deps: DocumentMethodDeps): Promise<DocumentMethodOutcome> {
  if (method === 'cate.pptx.chatOf') return { ok: true, result: { chatId: deps.chatIdForActor(workspaceId, args.actorId) ?? null } }
  if (method !== 'cate.document.reload') return { ok: false, error: englishT('panels:documentHost.unknownMethod', { method: String(method) }) }
  const panelIds = Array.isArray(args.panelIds) ? args.panelIds.filter((id): id is string => typeof id === 'string') : []
  // By path: main's panel list can lag a panel that just opened (its report is debounced), so main
  // asks the window to match the path against the panels it shows now, in the calling workspace only
  // (the workspace fixes the runtime, as main's own match assumes).
  if (typeof args.path === 'string') {
    const wanted = parseLocator(args.path).path
    for (const [panelId, file] of reloaderPaths) {
      if (file.workspaceId === workspaceId && file.path === wanted && !panelIds.includes(panelId)) panelIds.push(panelId)
    }
  }
  const page = Number.isInteger(args.page) && (args.page as number) > 0 ? args.page as number : undefined
  let reloaded = 0
  for (const panelId of panelIds) {
    const reload = reloaders.get(panelId)
    if (reload && await reload(page).catch(() => false)) reloaded++
  }
  return { ok: true, result: { reloaded } }
}
