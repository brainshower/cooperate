import { englishT } from '../../shared/i18n'
// PPTX Presentations: binds the cate.pptx.* methods to a workspace's runtime
// (REQ-004) and routes cate.document.reload to the windows showing a file (REQ-016).
import nodePath from 'node:path'
import type { WebContents } from 'electron'
import { resolveLocator } from '../runtime/runtimeManager'
import { getWorkspaceInfo } from '../workspaceManager'
import { getWindowPanels } from '../windowPanels'
import { getWindow, getWindowType, listWindows } from '../windowRegistry'
import { formatLocator, parseLocator } from '../../shared/runtimeLocator'
import { runDeckMethod, type DeckEnv, type MethodResult } from './deckMethods'

export interface PptxCallContext {
  workspaceId: string
  actorId: string | null
  caller: string
  invoke(method: string, args: Record<string, unknown>): Promise<Record<string, unknown>>
  forwardToMain(method: string, args: Record<string, unknown>): Promise<unknown>
}

/** The workspace's files on its runtime, as plain host paths. */
export function workspaceEnv(workspaceId: string): DeckEnv | null {
  const info = getWorkspaceInfo(workspaceId)
  if (!info) return null
  const { runtime, path: root, runtimeId } = resolveLocator(info.rootPath)
  const access = { scopeId: workspaceId }
  return {
    root: nodePath.resolve(root),
    toLocator: path => formatLocator({ runtimeId, path }),
    fromLocator: value => {
      const parsed = parseLocator(value)
      return parsed.runtimeId === runtimeId ? parsed.path : null
    },
    files: {
      readBinary: async path => new Uint8Array(await runtime.file.readBinary(path, access)),
      writeBinary: async (path, data) => { await runtime.file.writeBinary(path, Buffer.from(data), access) },
      exists: path => runtime.file.stat(path, access).then(() => true, () => false),
      mkdir: path => runtime.file.mkdir(path, access),
    },
  }
}

export async function runPptxMethod(method: string, args: unknown, context: PptxCallContext): Promise<MethodResult> {
  const env = workspaceEnv(context.workspaceId)
  if (!env) return { ok: false, code: 'pptx/outside-workspace', message: englishT('officeFiles:deckHost.workspaceRequired') }
  return runDeckMethod(method, args, {
    env,
    invoke: context.invoke,
    withRuntimePaths: context.caller === 'cate-agent',
    // The chat a call came from (REQ-008 AC4): the renderer maps the actor to its chat, as for video frames.
    chatId: async () => {
      if (context.caller !== 'cate-agent' || !context.actorId) return null
      const result = await context.forwardToMain('cate.pptx.chatOf', { actorId: context.actorId }).catch(() => null) as { chatId?: unknown } | null
      return typeof result?.chatId === 'string' && /^[\w-]+$/.test(result.chatId) ? result.chatId : null
    },
  })
}

/** REQ-016 AC2–AC3: every document panel showing `path`, in every window, reloads. */
export async function reloadDocumentPanels(
  workspaceId: string,
  args: unknown,
  forward: (owner: WebContents, args: Record<string, unknown>) => Promise<unknown>,
): Promise<{ reloaded: number }> {
  const input = (args ?? {}) as { path?: unknown; panelId?: unknown; page?: unknown }
  const page = Number.isInteger(input.page) && (input.page as number) > 0 ? input.page as number : undefined
  const wanted = typeof input.path === 'string' ? parseLocator(input.path) : null
  const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId && panel.type === 'document' && (
    typeof input.panelId === 'string' ? panel.panelId === input.panelId
      // By path alone: the workspace fixes the runtime, and the window reports its
      // own panels with bare paths (agent-opened ones carry the locator).
      : !!wanted && !!panel.filePath && nodePath.resolve(parseLocator(panel.filePath).path) === nodePath.resolve(wanted.path)))
  let reloaded = 0
  const byWindow = new Map<number, string[]>()
  for (const panel of panels) byWindow.set(panel.ownerWindowId, [...(byWindow.get(panel.ownerWindowId) ?? []), panel.panelId])
  for (const [windowId, panelIds] of byWindow) {
    const win = getWindow(windowId)
    if (!win) continue
    const result = await forward(win.webContents, { panelIds, ...(page ? { page } : {}) }).catch(() => null) as { reloaded?: unknown } | null
    if (typeof result?.reloaded === 'number') reloaded += result.reloaded
  }
  // A panel opened moments ago may not be in the panel list yet (each window reports its panels
  // debounced). By path, ask the windows that show panels to match it against what they show now.
  if (!panels.length && wanted && typeof input.panelId !== 'string') {
    for (const win of listWindows()) {
      const type = getWindowType(win.id)
      if ((type !== 'main' && type !== 'dock') || win.isDestroyed()) continue
      const result = await forward(win.webContents, { panelIds: [], path: nodePath.resolve(wanted.path), ...(page ? { page } : {}) }).catch(() => null) as { reloaded?: unknown } | null
      if (typeof result?.reloaded === 'number') reloaded += result.reloaded
    }
  }
  return { reloaded }
}
