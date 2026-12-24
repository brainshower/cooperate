import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

export function captureBuildType(packaged: boolean, env: NodeJS.ProcessEnv) {
  if (env.CATE_E2E === '1' || env.VITEST) return 'test'
  return packaged ? 'release' : 'dev'
}

// Resolve the nearest existing ancestor, so a symlink cannot redirect even a
// new journal outside a test's isolated roots.
async function canonicalPath(folder: string): Promise<string> {
  try {
    return await realpath(folder)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    // A dangling symlink also reports ENOENT through realpath. Treat it as
    // unsafe even if its eventual target has not been created yet.
    const entry = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (entry?.isSymbolicLink()) throw err
    const parent = path.dirname(folder)
    if (parent === folder) throw err
    return path.join(await canonicalPath(parent), path.basename(folder))
  }
}

export async function testCanWriteJournal(folder: string, userData: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (captureBuildType(false, env) !== 'test') return true
  if (!path.isAbsolute(folder)) return false
  try {
    const resolved = await canonicalPath(path.resolve(folder))
    // HOME alone is deliberately insufficient. App-driver copies inherit the
    // user's real HOME while Playwright marks the isolated home it allocated.
    const roots = [userData, env.CATE_E2E_JOURNAL_HOME, env.CATE_E2E_JOURNAL_ROOT]
    for (const root of roots) {
      if (!root || !path.isAbsolute(root)) continue
      const relative = path.relative(await canonicalPath(path.resolve(root)), resolved)
      if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) return true
    }
  } catch {
    return false
  }
  return false
}
