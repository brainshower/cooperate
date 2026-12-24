// =============================================================================
// The real OpenSSH client reads a command line the app built, offline: `ssh -G`
// parses every option as a connection would and prints the result, without
// connecting. `-F /dev/null` keeps the person's and the system's SSH config out.
// OpenSSH reads `-o` values as config text, so a path with a space must be
// quoted there; only a real parse shows whether it was (Remote Works Like Local
// Test Plan T-I-23.4.33).
//
// Test only: never imported by the app.
// =============================================================================

import { spawnSync } from 'node:child_process'

/** Whether this computer has an OpenSSH client to parse with. */
export function openSshAvailable(): boolean {
  const probe = spawnSync('ssh', ['-V'], { encoding: 'utf8' })
  return !probe.error
}

export interface OpenSshParse {
  code: number
  stderr: string
  /** Each option OpenSSH settled on, by its lower-case name: every value it printed. */
  options: Map<string, string[]>
}

/**
 * `ssh -G -F /dev/null <args>` for the arguments of an `ssh` run, or of an `scp`
 * run turned into the same connection: its options before `--`, `-P` as `-p`,
 * and the destination of its remote path.
 */
export function parseWithOpenSsh(binary: 'ssh' | 'scp', args: readonly string[]): OpenSshParse {
  const sshArgs = binary === 'ssh' ? [...args] : scpAsSsh(args)
  const result = spawnSync('ssh', ['-G', '-F', '/dev/null', ...sshArgs], {
    encoding: 'utf8',
    // Nothing of the person's: no agent, no home config.
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/' },
    timeout: 10_000,
  })
  const options = new Map<string, string[]>()
  for (const line of (result.stdout ?? '').split('\n')) {
    const space = line.indexOf(' ')
    if (space <= 0) continue
    const name = line.slice(0, space)
    options.set(name, [...(options.get(name) ?? []), line.slice(space + 1)])
  }
  return { code: result.status ?? 255, stderr: result.stderr ?? '', options }
}

function scpAsSsh(args: readonly string[]): string[] {
  const end = args.indexOf('--')
  const options = (end === -1 ? args : args.slice(0, end)).map(arg => arg === '-P' ? '-p' : arg)
  const remote = args.at(-1) ?? ''
  return [...options, remote.slice(0, remote.indexOf(':'))]
}
