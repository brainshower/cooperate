import fs from 'fs/promises'
import path from 'path'
import { writeTextAtomic } from '../writeJsonAtomic'
import { requireBoardPath } from './paths'

/** Roll back a failed multi-file operation; callers hold their store mutex. */
export async function commitFiles(folder: string, changes: Map<string, string | null>, append: () => Promise<void>, historyFile?: string): Promise<void> {
  const original = new Map<string, string | null>()
  for (const name of changes.keys()) {
    const file = path.join(folder, name)
    await requireBoardPath(folder, file)
    try { original.set(name, await fs.readFile(file, 'utf8')) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; original.set(name, null) }
  }
  let historySize: number | undefined
  if (historyFile) {
    await requireBoardPath(folder, historyFile)
    try { historySize = (await fs.stat(historyFile)).size } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
  const applied: string[] = []
  try {
    for (const [name, text] of changes) {
      if (text === null) await fs.unlink(path.join(folder, name))
      else await writeTextAtomic(path.join(folder, name), text)
      applied.push(name)
    }
    await append()
  } catch (error) {
    for (const name of applied.reverse()) {
      const text = original.get(name)!
      if (text === null) await fs.rm(path.join(folder, name), { force: true })
      else await writeTextAtomic(path.join(folder, name), text)
    }
    if (historyFile) {
      if (historySize === undefined) await fs.rm(historyFile, { force: true })
      else await fs.truncate(historyFile, historySize)
    }
    throw error
  }
}
