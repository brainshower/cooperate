// A file the user clicked a link to, outside the workspace's folders, is opened
// like one picked in a file dialog: that exact file is allowed for the window
// that opens it (never its folder), and kept allowed across launches. A folder
// outside the workspace opens in the system file manager, since Files lists
// only the workspace's folders. Only a real click allows anything: a link the
// user clicked in the Markdown preview (the preload sends it only during the
// click), or one an extension panel opened during the user's click
// (`cate.links.open`, which notes the click here before the window opens it).

import fs from 'node:fs'
import path from 'node:path'
import { shell } from 'electron'
import type { ClickedFileAnswer } from '../../shared/electron-api'
import { parseLocator, LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { getWorkspaceInfo } from '../workspaceManager'
import { recordPersistentGrant } from '../grantedPathStore'
import { forwardFileGrantSettled } from '../runtime/runtimeManager'
import { grantFileAccess, realpathWithFallback, validatePath } from './pathValidation'

/** How long the window has, after an extension panel's click, to open its link. */
const PANEL_CLICK_MS = 10_000
const panelClicks = new Map<string, number>()

/** An extension panel's link was clicked in this workspace; the window opening it may allow one file. */
export function notePanelLinkClick(workspaceId: string, now = Date.now()): void {
  panelClicks.set(workspaceId, now)
}

function takePanelLinkClick(workspaceId: string, now: number): boolean {
  const at = panelClicks.get(workspaceId)
  return at !== undefined && now - at <= PANEL_CLICK_MS
}

function within(locator: string, root: string): boolean {
  const base = root.replace(/\/+$/, '')
  return locator === base || locator.startsWith(`${base}/`)
}

/**
 * Allow the file at `locator` (an absolute path on the workspace's computer) for
 * window `windowId`, when the user clicked a link to it and it is outside the
 * workspace's folders. Paths inside the workspace need nothing and answer
 * `none`, as do relative paths and anything that is not there.
 */
export async function allowClickedFile(input: {
  windowId: number; workspaceId: string; locator: unknown; clicked: boolean; now?: number
}): Promise<ClickedFileAnswer> {
  const { windowId, workspaceId, locator, clicked } = input
  const now = input.now ?? Date.now()
  if (typeof locator !== 'string' || !locator || typeof workspaceId !== 'string') return 'none'
  const root = getWorkspaceInfo(workspaceId)?.rootPath
  if (!root || within(locator, root)) return 'none'
  const { runtimeId, path: filePath } = parseLocator(locator)
  if (!filePath || (!filePath.startsWith('/') && !path.isAbsolute(filePath))) return 'none'
  if (runtimeId !== parseLocator(root).runtimeId) return 'none'
  if (!clicked && !takePanelLinkClick(workspaceId, now)) return 'none'

  if (runtimeId !== LOCAL_RUNTIME_ID) {
    // The workspace's own computer checks the path when it is read: only this
    // exact file is allowed there. Its file manager is not this computer's.
    await forwardFileGrantSettled(locator, windowId)
    panelClicks.delete(workspaceId)
    return { locator }
  }
  try {
    validatePath(filePath, windowId, workspaceId)
    return 'none' // inside a folder the workspace may already read
  } catch { /* outside: allowed below when it is there */ }
  const resolved = await realpathWithFallback(filePath).catch(() => null)
  if (!resolved) return 'none'
  const entry = await fs.promises.stat(resolved).catch(() => null)
  if (!entry) return 'none'
  panelClicks.delete(workspaceId)
  if (entry.isDirectory()) {
    const failed = await shell.openPath(filePath)
    return failed ? 'none' : 'folder'
  }
  if (!entry.isFile()) return 'none'
  const allowed = await grantFileAccess(windowId, resolved)
  await recordPersistentGrant(allowed)
  await forwardFileGrantSettled(allowed, windowId)
  return { locator: allowed }
}
