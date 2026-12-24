// =============================================================================
// Saved website sign-ins of a joined workspace, the joining app's side (Remote
// Works Like Local REQ-038; configuration-ownership Q-2): the browser runs on the
// server, so its sign-ins are the server's. With a joined workspace in front, the
// list, import, remove and clear go to the server's `browserSignIns` service, and
// a page of the workspace is filled there. This computer's store is neither shown
// nor used for it (AC3): a server that can't be reached, or whose CoOperate is
// older, is said plainly instead.
//
// Import reads what this computer holds (its Chrome profile, or a Chrome CSV export
// here) and keeps it on the server (product choice, see the 4B.4 build report).
// =============================================================================

import type { BrowserCredentialProfilesResult, BrowserCredentialSuggestion } from '../../shared/types'
import { SERVE_BROWSER_SIGN_INS_FEATURE } from '../runtime/runtimeContract'
import { servedAsk, type ServedAsk } from './workspaceDataRoute'

/** The server's sign-ins service for `workspaceId`, or null when this computer's store applies. */
export function joinedSignIns(workspaceId: string | undefined): ServedAsk | null {
  if (typeof workspaceId !== 'string' || !workspaceId) return null
  return servedAsk(workspaceId, SERVE_BROWSER_SIGN_INS_FEATURE, 'browserSignIns', 'main:serve.workspaceData.signInsNeedUpdate')
}

type ImportResult = { imported: number; skipped: number; total: number }

/** What a joined workspace's password page shows: this computer's Chrome profiles to import from,
 *  with the server's safe keeping and count. */
export async function joinedSignInProfiles(ask: ServedAsk, local: () => Promise<BrowserCredentialProfilesResult>): Promise<BrowserCredentialProfilesResult> {
  const [here, status] = await Promise.all([local(), ask('status', []) as Promise<{ secureStorageAvailable?: unknown; importedCount?: unknown }>])
  return {
    ...here,
    secureStorageAvailable: status?.secureStorageAvailable === true,
    importedCount: typeof status?.importedCount === 'number' ? status.importedCount : 0,
  }
}

export async function joinedSignInList(ask: ServedAsk): Promise<BrowserCredentialSuggestion[]> {
  const list = await ask('list', [])
  return Array.isArray(list) ? list as BrowserCredentialSuggestion[] : []
}

/** Sign-ins read on this computer, kept on the server. */
export async function joinedSignInImport(ask: ServedAsk, read: { rows: unknown[]; skipped: number }): Promise<ImportResult> {
  return await ask('importRows', [read.rows, read.skipped]) as ImportResult
}
