// =============================================================================
// Local runtime cleanup (Requirements REQ-024).
//
// Local daemon installs are content-keyed (`<root>/<version>/<target>-<hash>/`,
// see LocalSubprocessTransport.installDir), so every build and every version
// left a folder behind, and an interrupted bootstrap left `*.staging-<pid>` /
// `*.retired-<pid>` trees. After the local daemon starts, this removes:
//   - every install folder and version folder that no running process is
//     executing from (ASSUMPTION-04), except the current install;
//   - staging/retired folders whose pid is not running.
// It never touches anything outside the runtime root (INV-05), never follows a
// symlink, and keeps everything when the process list can't be read. A folder
// that can't be removed is skipped and reported once; the daemon is unaffected.
// =============================================================================

import { execFile } from 'child_process'
import { lstat, readdir, rm, rmdir } from 'fs/promises'
import path from 'path'
import { promisify } from 'util'

const execFileP = promisify(execFile)

export interface RuntimeCleanupDeps {
  /** Command lines (or executable paths) of every running process; null when unreadable. */
  listProcesses?: () => Promise<string[] | null>
  isPidAlive?: (pid: number) => boolean
  warn?: (message: string, ...args: unknown[]) => void
}

export interface RuntimeCleanupResult {
  removed: string[]
  kept: string[]
  failed: string[]
}

const LEFTOVER = /\.(staging|retired)-(\d+)$/

/** Every running process's command line (argv[0] is the executable path). */
export async function listProcessCommands(): Promise<string[] | null> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileP('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ExecutablePath) $($_.CommandLine)" }'], { maxBuffer: 64 * 1024 * 1024 })
      return stdout.split(/\r?\n/).filter(Boolean)
    }
    const { stdout } = await execFileP('ps', ['-axww', '-o', 'command='], { maxBuffer: 64 * 1024 * 1024 })
    return stdout.split('\n').filter(Boolean)
  } catch {
    return null
  }
}

export function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function inUse(dir: string, commands: string[]): boolean {
  const prefixes = [dir + path.sep, dir + '/']
  const normalize = (text: string) => (process.platform === 'win32' ? text.toLowerCase() : text)
  return commands.some((command) => prefixes.some((prefix) => normalize(command).includes(normalize(prefix))))
}

async function isRealDirectory(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Clean `runtimeRoot` (the folder holding `<version>/` folders), keeping
 * `currentInstall` (a folder inside it).
 */
export async function cleanupLocalRuntimes(
  runtimeRoot: string,
  currentInstall: string,
  deps: RuntimeCleanupDeps = {},
): Promise<RuntimeCleanupResult> {
  const result: RuntimeCleanupResult = { removed: [], kept: [], failed: [] }
  const root = path.resolve(runtimeRoot)
  const current = path.resolve(currentInstall)
  const warn = deps.warn ?? (() => {})
  if (path.dirname(path.dirname(current)) !== root) {
    warn('[runtime] cleanup skipped: %s is not an install inside %s', current, root)
    return result
  }
  const commands = await (deps.listProcesses ?? listProcessCommands)()
  if (!commands) {
    warn('[runtime] cleanup skipped: the process list could not be read')
    return result
  }
  const alive = deps.isPidAlive ?? pidIsAlive

  const remove = async (dir: string): Promise<boolean> => {
    try {
      await rm(dir, { recursive: true, force: true })
      result.removed.push(dir)
      return true
    } catch {
      result.failed.push(dir)
      return false
    }
  }

  let versions: string[]
  try {
    versions = await readdir(root)
  } catch {
    return result
  }
  for (const version of versions) {
    const versionDir = path.join(root, version)
    if (!(await isRealDirectory(versionDir))) continue
    let keptHere = false
    for (const entry of await readdir(versionDir).catch(() => [] as string[])) {
      const dir = path.join(versionDir, entry)
      if (!(await isRealDirectory(dir))) { keptHere = true; continue }
      if (dir === current) { result.kept.push(dir); keptHere = true; continue }
      const leftover = LEFTOVER.exec(entry)
      const keep = leftover ? alive(Number(leftover[2])) : inUse(dir, commands)
      if (keep) { result.kept.push(dir); keptHere = true; continue }
      if (!(await remove(dir))) keptHere = true
    }
    if (!keptHere && versionDir !== path.dirname(current)) {
      try {
        await rmdir(versionDir)
        result.removed.push(versionDir)
      } catch {
        // Not empty (e.g. a file the scan does not own) or unremovable: leave it.
      }
    }
  }
  if (result.failed.length) {
    warn('[runtime] could not remove %d old runtime folder(s): %s', result.failed.length, result.failed.join(', '))
  }
  return result
}
