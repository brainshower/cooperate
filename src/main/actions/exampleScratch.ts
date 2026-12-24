import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { sourceText } from '../sources/fileSafety'
import { join } from 'node:path'
import { appTempFolder } from '../../shared/appTempFolder'

const defaultRoot = join(appTempFolder(), 'extension-examples')

function privateDirectory(root: string) {
  const stat = lstatSync(root)
  if (!stat.isDirectory()) return false
  // Windows' per-user Temp directory inherits its ACL. POSIX ownership and mode
  // bits are meaningful on macOS and Linux.
  return process.platform === 'win32' || (stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0)
}

export function newExampleScratch(root = defaultRoot) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (!privateDirectory(root)) throw new Error(sourceText({ key: 'sources:examples.privateFolder' }))
  return mkdtempSync(join(root, process.pid + '-'))
}

/** Only reap this user's example directories after their creating process has exited. */
export function cleanExampleScratch(root = defaultRoot) {
  if (!existsSync(root) || !privateDirectory(root)) return
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const match = /^(\d+)-[a-zA-Z0-9]{6}$/.exec(entry.name)
    if (!entry.isDirectory() || !match) continue
    try { process.kill(Number(match[1]), 0) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') rmSync(join(root, entry.name), { recursive: true, force: true })
    }
  }
}
