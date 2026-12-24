import { chmod, stat } from 'node:fs/promises'
import path from 'node:path'
import { readOptional, writeAtomically } from './journalFiles'
import { SCHEMA_VERSION } from './kinds'

export interface JournalToolAssets {
  schemaVersion: number
  script: string
  sh: string
  cmd: string
  executable: string
}

export async function installJournalTools(root: string, assets: JournalToolAssets | undefined): Promise<void> {
  if (!assets || assets.schemaVersion !== SCHEMA_VERSION) return

  const folder = path.join(root, 'tools')
  const script = path.join(folder, 'journal.mjs')
  const previous = await readOptional(script)
  const previousVersion = Number(previous?.match(/\bSCHEMA_VERSION\s*=\s*(\d+)/)?.[1])
  if (previousVersion > assets.schemaVersion) return

  const quoteSh = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'"
  const launcher = assets.sh.replace(/^embedded=.*$/m, () => 'embedded=' + quoteSh(assets.executable))
  const windowsLauncher = assets.cmd.replace(/^set "EMBEDDED_APP=.*"\r?$/m,
    () => `set "EMBEDDED_APP=${assets.executable.replaceAll('%', '%%')}"`).replace(/\r?\n/g, '\r\n')
  for (const [name, text, mode] of [
    ['journal', launcher, 0o755],
    ['journal.cmd', windowsLauncher, 0o600],
    ['journal.mjs', assets.script, 0o600]
  ] as const) {
    const target = path.join(folder, name)
    if ((name === 'journal.mjs' ? previous : await readOptional(target)) !== text) {
      await writeAtomically(target, text, mode)
    }
    // REQ-051 AC1: the launcher is executable whatever the umask, and an
    // equal launcher that lost its execute bit is repaired (chmod keeps mtime).
    if (name === 'journal' && ((await stat(target)).mode & 0o777) !== mode) await chmod(target, mode)
  }
}
