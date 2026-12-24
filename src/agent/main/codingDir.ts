// =============================================================================
// agentDir — per-workspace home for the pi coding agent, seeded THROUGH the
// runtime so it works whether the workspace is local or on a remote host.
//
// Pi's settings, extensions, and sessions remain per workspace. Credentials
// belong only to the desktop authority and are requested over the agent pipe.
// Legacy workspace auth copies are removed during preparation.
// =============================================================================

import path from 'path'
import { app } from 'electron'
import { LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import type { Runtime } from '../../main/runtime/types'
import { KeyedLock } from '../../main/keyedLock'
import { CATE_GITIGNORE_CONTENT } from '../../main/projectStateGitignore'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'

const CATE_DIR = PROJECT_DIR
export const CODING_AGENT_DIR = AGENT_DIR

/** Per-workspace pi config dir on the LOCAL machine (native path). Used by the
 *  local skill-file IPC; runtime-aware code uses hostCodingDir(). */
export function codingDirFor(cwd: string): string {
  return path.join(cwd, CATE_DIR, CODING_AGENT_DIR)
}

/** Per-workspace pi config dir on the host that runs pi. Remote hosts are POSIX,
 *  the local machine uses native separators. */
export function hostCodingDir(runtimeId: string, hostCwd: string): string {
  const join = runtimeId === LOCAL_RUNTIME_ID ? path.join : path.posix.join
  return join(hostCwd, CATE_DIR, CODING_AGENT_DIR)
}

export function hostJoin(runtimeId: string, ...segs: string[]): string {
  return (runtimeId === LOCAL_RUNTIME_ID ? path.join : path.posix.join)(...segs)
}

/** Pi maps a host cwd (e.g. `/Users/anton/Dev/cate`) to a sessions subdir named
 *  `--Users-anton-Dev-cate--`. The encoding is POSIX-shaped (slashes → dashes),
 *  so it operates on the HOST path, never the locator. */
export function encodeHostCwdForSessions(hostCwd: string): string {
  const trimmed = hostCwd.replace(/\/+$/, '')
  const dashed = trimmed.replace(/\//g, '-')
  return `-${dashed}--`
}

/** Per-workspace pi sessions dir on the host that runs pi. */
export function hostSessionsDir(runtimeId: string, hostCwd: string): string {
  return hostJoin(runtimeId, hostCodingDir(runtimeId, hostCwd), 'sessions', encodeHostCwdForSessions(hostCwd))
}

/** The single shared auth.json — source of truth for provider credentials.
 *  A test copy of the app (scripts/app-driver.mjs) points this at the user's
 *  own file instead of copying it: each renewal replaces the refresh token, so
 *  a copy that renews would sign the user's app out. */
export function sharedAuthPath(): string {
  const shared = process.env.CATE_E2E === '1' ? process.env.CATE_E2E_AUTH_FILE : undefined
  if (shared) return shared
  return path.join(app.getPath('userData'), CODING_AGENT_DIR, 'auth.json')
}

const packageCleanup = new KeyedLock()

/** A previous version registered this package in the app-owned runtime settings.
 * Remove that registration before the runtime reads settings for a new chat. */
async function removeAdapterRegistration(runtime: Runtime, home: string): Promise<void> {
  const file = hostJoin(runtime.id, home, 'settings.json')
  await packageCleanup.run(runtime.id + '\0' + file, async () => {
    let raw: string
    try { raw = await runtime.file.readFile(file) }
    catch (error) {
      if (/ENOENT|not found|no such file/i.test(String(error))) return
      throw error
    }
    let settings: { packages?: unknown[] }
    try { settings = JSON.parse(raw) }
    catch { return }
    if (!Array.isArray(settings?.packages)) return
    const packages = settings.packages.filter(entry => {
      const source = typeof entry === 'string' ? entry : (entry as { source?: unknown } | null)?.source
      return typeof source !== 'string' || !/^npm:pi-mcp-adapter(?:@|$)/.test(source)
    })
    if (packages.length !== settings.packages.length) {
      await runtime.file.writeFile(file, JSON.stringify({ ...settings, packages }, null, 2) + '\n')
    }
  })
}

/** Prepare per-workspace resources, discard legacy credentials, and ignore .cate. */
export async function prepareCodingDir(runtime: Runtime, hostCwd: string): Promise<void> {
  const home = hostCodingDir(runtime.id, hostCwd)
  await runtime.file.mkdir(home)
  await removeAdapterRegistration(runtime, home)
  // Legacy workspace copies are not authoritative and may contain rotated tokens.
  try { await runtime.file.remove(hostJoin(runtime.id, hostCodingDir(runtime.id, hostCwd), 'auth.json')) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !/ENOENT|not found/i.test(String(error))) throw error
  }
  // .cooperate/.gitignore ignores everything but workspace.json (best-effort).
  const gi = hostJoin(runtime.id, hostCwd, CATE_DIR, '.gitignore')
  try {
    await runtime.file.stat(gi)
  } catch {
    try { await runtime.file.writeFile(gi, CATE_GITIGNORE_CONTENT) } catch { /* best effort */ }
  }
}
