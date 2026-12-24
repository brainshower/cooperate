// =============================================================================
// An SSH address typed as one string (`[user@]host[:port]`, or a pasted `ssh …`
// command), split into its parts, and the connection spec built from them. Used
// by the server's address dialog and by the E2E harness and app-driver's
// `connect`, which connect a folder on a server by address.
// =============================================================================

import type { RemoteConnectSpec } from '../../shared/types'
import { assertAbsoluteRuntimePath } from '../../shared/runtimeLocator'

type Kind = 'server' | 'wsl'

export interface RemoteConnectFields {
  host: string
  user: string
  port: string
  remotePath: string
  keyPath: string
  passphrase: string
  useAgent: boolean
  distro: string
  distroPath: string
}

/** Pure: assemble a validated RemoteConnectSpec from raw form fields. */
export function buildConnectSpec(kind: Kind, f: RemoteConnectFields): RemoteConnectSpec {
  if (kind === 'wsl') {
    const distroPath = f.distroPath.trim()
    assertAbsoluteRuntimePath(distroPath)
    return { kind: 'wsl', distro: f.distro.trim(), distroPath }
  }
  const remotePath = f.remotePath.trim()
  assertAbsoluteRuntimePath(remotePath)
  const portNum = f.port.trim() ? Number(f.port.trim()) : undefined
  return {
    kind: 'server',
    host: f.host.trim(),
    user: f.user.trim(),
    port: portNum !== undefined && Number.isFinite(portNum) ? portNum : undefined,
    remotePath,
    auth: {
      keyPath: f.keyPath.trim() || undefined,
      passphrase: f.passphrase || undefined,
      useAgent: f.useAgent,
    },
  }
}

/** The spec the Connect form builds for an address typed as one string and a
 *  folder, with the sign-in left to the SSH agent (app-driver `connect`, REQ-019). */
export function connectSpecForTarget(args: { target: string; remotePath: string; keyPath?: string }): RemoteConnectSpec {
  const parsed = parseSshTarget(args.target)
  return buildConnectSpec('server', {
    host: parsed.host ?? '', user: parsed.user ?? '', port: parsed.port ?? '',
    remotePath: args.remotePath, keyPath: args.keyPath ?? '', passphrase: '', useAgent: true,
    distro: '', distroPath: '',
  })
}

/** Pure: split a connection string into its parts. Accepts `[user@]host[:port]`
 *  and a pasted `ssh …` command (strips the `ssh`, honours `-p PORT`, takes the
 *  first non-flag token as the target). Missing parts come back undefined. */
export function parseSshTarget(raw: string): { user?: string; host?: string; port?: string } {
  let s = raw.trim()
  if (!s) return {}
  let port: string | undefined
  if (/^ssh\b/i.test(s)) {
    s = s.replace(/^ssh\b/i, ' ')
    const pm = s.match(/(?:^|\s)-p\s*(\d+)\b/)
    if (pm) {
      port = pm[1]
      s = s.replace(pm[0], ' ')
    }
    s = s.split(/\s+/).filter(Boolean).find((t) => !t.startsWith('-')) ?? ''
  }
  let user: string | undefined
  const at = s.indexOf('@')
  if (at >= 0) {
    user = s.slice(0, at) || undefined
    s = s.slice(at + 1)
  }
  const colon = s.lastIndexOf(':')
  if (colon >= 0 && /^\d+$/.test(s.slice(colon + 1))) {
    port = port ?? s.slice(colon + 1)
    s = s.slice(0, colon)
  }
  return { user, host: s || undefined, port }
}
