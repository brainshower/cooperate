// A throwaway copy of the POC for sabotage runs, so a planted bug never touches the real files.
// Before this, sabotages were written into the real engine and put back afterwards, so anyone
// editing that file during a run could lose their edit, and a stopped run left the bug behind.
// node_modules is linked, not copied. Everything in the copy resolves paths from itself.
import { cpSync, mkdtempSync, rmSync, symlinkSync, existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = resolve(new URL('..', import.meta.url).pathname)

export function sandbox() {
  // The real path: on macOS the temp folder is behind a symlink, and a script's own path must
  // match how it's run for it to know it's the main script.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'connectors-sandbox-')))
  for (const part of ['kit', 'extensions', 'samples', 'skill', 'package.json']) if (existsSync(join(ROOT, part))) cpSync(join(ROOT, part), join(dir, part), { recursive: true })
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'))
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) }
}
