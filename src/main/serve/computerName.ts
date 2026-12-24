// =============================================================================
// This computer's name as other screens show it (Always-On Server, Build Spec
// C-16 "Naming", Matt 2026-12-08): the operating system's computer name when it
// can be had (macOS `scutil --get ComputerName`, Linux the static hostname),
// else the host name. A joined computer sends it in its join hello; the server
// sends its own in `join-ok`. Never an internal id.
//
// Tests never run the real commands: `CATE_E2E_COMPUTER_NAME` names a test copy,
// and a test process without it gets the host name.
// =============================================================================

import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import { cleanScreenName } from './joinHello'

export type NameCommand = (command: string, args: string[]) => Promise<string>

export interface ComputerNameDeps {
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  run?: NameCommand
  readText?: (file: string) => Promise<string>
  hostname?: () => string
}

const runName: NameCommand = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout: 5_000 }, (error, stdout) => {
    if (error) reject(error)
    else resolve(String(stdout))
  })
})

/** The host name without the `.local` macOS adds. */
export function hostLabel(hostname: () => string = os.hostname): string {
  const host = hostname()
  return host.replace(/\.local$/i, '') || host
}

async function firstLine(work: () => Promise<string>): Promise<string> {
  try { return cleanScreenName((await work()).split('\n')[0] ?? '') } catch { return '' }
}

/** Reads the name (no cache). */
export async function readComputerName(deps: ComputerNameDeps = {}): Promise<string> {
  const env = deps.env ?? process.env
  const hostname = deps.hostname ?? os.hostname
  const fallback = () => cleanScreenName(hostLabel(hostname))
  const stub = env.CATE_E2E_COMPUTER_NAME
  if (stub !== undefined) return cleanScreenName(stub) || fallback()
  // Under test with no stub: never the real commands.
  if (env.CATE_E2E === '1' || env.VITEST) return fallback()
  const run = deps.run ?? runName
  const platform = deps.platform ?? process.platform
  let name = ''
  if (platform === 'darwin') name = await firstLine(() => run('scutil', ['--get', 'ComputerName']))
  else if (platform === 'linux') {
    name = await firstLine(() => run('hostnamectl', ['--static']))
    if (!name) name = await firstLine(() => (deps.readText ?? (file => readFile(file, 'utf8')))('/etc/hostname'))
  }
  return name || fallback()
}

let cached: Promise<string> | null = null
let known = ''

/** This computer's name, read once per run. */
export function computerName(): Promise<string> {
  return (cached ??= readComputerName().then(name => { known = name; return name }))
}

/** The name once read (the host name before): for code that can't wait. */
export function computerNameNow(): string {
  if (!known) void computerName()
  return known || hostLabel()
}
