// =============================================================================
// CoOperate's own known hosts (Remote Works Like Local REQ-013; Spec §7.5):
// `<data folder>/ssh/known_hosts`, checked by OpenSSH together with the
// person's own files (as their SSH config names them), strictly. CoOperate only
// ever adds to and removes from its own file the lines it confirmed; matching a
// server against the files (hashed names, `[host]:port`, certificates) is left
// to OpenSSH itself.
// =============================================================================

import { mkdir, readFile, writeFile, appendFile, chmod } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { HostKey } from './serverSignIn'

export function cooperateKnownHostsPath(dataDir: string): string {
  return join(dataDir, 'ssh', 'known_hosts')
}

/** How OpenSSH names a host in known hosts: `host`, or `[host]:port` off port 22. */
export function hostPattern(host: string, port?: number): string {
  return port && port !== 22 ? `[${host}]:${port}` : host
}

/** What `ssh -G` says about a destination (the person's SSH config applied). */
export interface SshConfigDump {
  user: string
  hostname: string
  port: number
  hostKeyAlias?: string
  userKnownHostsFiles: string[]
}

/** The files of a `userknownhostsfile` line: paths (OpenSSH expands them) split where the next one starts. */
export function splitKnownHostsFiles(value: string): string[] {
  return value.trim().split(/\s+(?=[/~]|[A-Za-z]:[\\/])/).map(file => file.trim()).filter(file => file && file !== 'none')
}

export function parseSshConfigDump(text: string): SshConfigDump {
  const values = new Map<string, string>()
  for (const line of text.split('\n')) {
    const match = /^(\S+)\s+(.*)$/.exec(line.trim())
    if (match && !values.has(match[1]!.toLowerCase())) values.set(match[1]!.toLowerCase(), match[2]!)
  }
  const port = Number.parseInt(values.get('port') ?? '22', 10)
  const alias = values.get('hostkeyalias')
  return {
    user: values.get('user') ?? '',
    hostname: values.get('hostname') ?? '',
    port: Number.isFinite(port) ? port : 22,
    ...(alias && alias !== 'none' ? { hostKeyAlias: alias } : {}),
    userKnownHostsFiles: splitKnownHostsFiles(values.get('userknownhostsfile') ?? ''),
  }
}

/** The keys in known-hosts text (plain or hashed names; markers and comments skipped). */
export function knownHostsKeys(text: string): Array<HostKey & { pattern: string }> {
  const keys: Array<HostKey & { pattern: string }> = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('@')) continue
    const [pattern, type, blob] = line.split(/\s+/)
    if (pattern && type && blob) keys.push({ pattern, type, blob })
  }
  return keys
}

const lineOf = (pattern: string, key: HostKey) => `${pattern} ${key.type} ${key.blob}`

/** Add lines to CoOperate's file (made 0600 in a 0700 folder); a line already there isn't added twice. */
export async function addKnownHostLines(file: string, lines: Array<{ pattern: string; key: HostKey }>): Promise<void> {
  if (!lines.length) return
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const text = await readFile(file, 'utf8').catch(() => '')
  const present = new Set(knownHostsKeys(text).map(entry => lineOf(entry.pattern, entry)))
  const added = lines.map(({ pattern, key }) => lineOf(pattern, key)).filter(line => !present.has(line))
  const unique = [...new Set(added)]
  if (!unique.length) return
  const prefix = text && !text.endsWith('\n') ? '\n' : ''
  await appendFile(file, `${prefix}${unique.join('\n')}\n`, { mode: 0o600 })
  await chmod(file, 0o600).catch(() => {})
}

/** Take lines CoOperate added out of its own file again; every other line stays. */
export async function removeKnownHostLines(file: string, lines: Array<{ pattern: string; key: HostKey }>): Promise<void> {
  const text = await readFile(file, 'utf8').catch(() => null)
  if (text === null) return
  const drop = new Set(lines.map(({ pattern, key }) => lineOf(pattern, key)))
  const kept = text.split('\n').filter(line => !drop.has(line.trim()))
  const next = kept.join('\n')
  if (next !== text) await writeFile(file, next, { mode: 0o600 })
}
