import { formatLocator, isRuntimeLocator, LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'

/**
 * A saved chat's session file, addressed on its workspace's runtime. A server's
 * chat list keeps Pi's own path, a bare absolute path, which means a file on that
 * server, not on this computer. Local paths and locators are returned unchanged,
 * so a locator naming another runtime is still refused by the caller.
 */
export function sessionFileOnRuntime(sessionFile: string, runtimeId: string): string {
  if (runtimeId === LOCAL_RUNTIME_ID || isRuntimeLocator(sessionFile) || !sessionFile.startsWith('/')) return sessionFile
  return formatLocator({ runtimeId, path: sessionFile })
}
