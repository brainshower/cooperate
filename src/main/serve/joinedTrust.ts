// =============================================================================
// "Do you trust this folder" for a joined folder (Always-On Server REQ-026 AC5,
// Q-15): answered once, on the server. The joining app asks the server app's
// `trust` service, bound to the screen's own folder there, after the join is up;
// the answer given on this screen is saved there. This computer's own trusted
// list (`trusted-projects.json`) is never read or written for a joined folder.
// A server that can't be asked counts as not trusted: nothing is opened.
//
// A folder on a back end of its own (sub-phase 1), WSL, a local folder, or an
// older server app without the service: `local`, this computer's list decides.
// =============================================================================

import { ipcMain } from 'electron'
import { SERVED_TRUST_GET, SERVED_TRUST_SET } from '../../shared/ipc-channels'
import { LOCAL_RUNTIME_ID, isRuntimeLocator, parseLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../runtime/runtimeManager'
import { SERVE_SERVICES_FEATURE, SERVE_TRUST_FEATURE } from '../runtime/runtimeContract'
import type { ServeHost } from '../runtime/types'
import { withinTime } from './joinedSettings'
import log from '../logger'

export type ServedTrustAnswer = 'trusted' | 'not-trusted' | 'unreachable' | 'local'

/** The join channel of `locator`'s server app, when it answers trust; `local` when the
 *  folder isn't on one; `unreachable` when it's a server app that can't be asked now. */
function trustHost(locator: string): ServeHost | 'local' | 'unreachable' {
  if (!isRuntimeLocator(locator)) return 'local'
  const { runtimeId } = parseLocator(locator)
  if (!runtimeId || runtimeId === LOCAL_RUNTIME_ID) return 'local'
  let features: readonly string[] | undefined
  try { features = runtimes.backEndHello(runtimeId)?.features } catch { features = undefined }
  // Not connected now: the renderer asks only for a folder it knows was joined.
  if (!features) return 'unreachable'
  if (!features.includes(SERVE_SERVICES_FEATURE) || !features.includes(SERVE_TRUST_FEATURE)) return 'local'
  try {
    return runtimes.resolve(runtimeId).serve ?? 'unreachable'
  } catch { return 'unreachable' }
}

async function ask(serve: ServeHost, method: string): Promise<unknown> {
  const answer = await withinTime(serve.call('trust', method, [])) as { ok: boolean; value?: unknown; error?: { message?: string } }
  if (!answer?.ok) throw new Error(answer?.error?.message || 'trust-failed')
  return answer.value
}

/** Whether the server trusts the joined folder `locator`. */
export async function servedTrust(locator: string): Promise<ServedTrustAnswer> {
  const host = trustHost(locator)
  if (host === 'local' || host === 'unreachable') return host
  try {
    return await ask(host, 'get') === true ? 'trusted' : 'not-trusted'
  } catch (error) {
    log.warn('[joined trust] could not ask the server: %O', error)
    return 'unreachable'
  }
}

/** The person trusted the joined folder on this screen: saved on the server. False when it couldn't be. */
export async function trustOnServer(locator: string): Promise<boolean> {
  const host = trustHost(locator)
  if (host === 'local' || host === 'unreachable') return false
  try {
    return await ask(host, 'trust') === true
  } catch (error) {
    log.warn('[joined trust] the server did not save the answer: %O', error)
    return false
  }
}

export function installJoinedTrust(): void {
  ipcMain.handle(SERVED_TRUST_GET, (_event, locator: unknown) => typeof locator === 'string' ? servedTrust(locator) : 'local')
  ipcMain.handle(SERVED_TRUST_SET, (_event, locator: unknown) => typeof locator === 'string' ? trustOnServer(locator) : false)
}
