import { englishT } from '../shared/i18n'
// =============================================================================
// ensurePi (daemon side) — pi now ships INSIDE the runtime tarball (pi/ next
// to runtime/ and runtime.cjs), so it is present on the host the moment the
// daemon is provisioned. There is nothing to download or extract on demand: we
// resolve pi relative to the bundle and verify it exists. The air-gapped case is
// covered by the runtime tarball's own scp/copy fallback, which now carries
// pi along with node + node-pty + ripgrep.
// =============================================================================

import { existsSync } from 'fs'
import path from 'path'
import { installRoot } from './installRoot'

/** pi is cross-platform JS — the bundled node runs dist/cooperate-launcher.mjs identically on
 *  every OS, so this path needs no win32 branch. */
export function piCliPath(): string {
  return path.join(installRoot(), 'pi', 'dist', 'cooperate-launcher.mjs')
}

/** Resolves once pi is present. pi ships in the runtime tarball, so this is a
 *  verify, not an install — a missing launcher means a broken/partial provision. */
export function ensurePiOnHost(): Promise<void> {
  if (existsSync(piCliPath())) return Promise.resolve()
  return Promise.reject(new Error(englishT('agent:runtimePi.missing', { path: String(piCliPath()) })))
}
