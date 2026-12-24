import fs from 'fs/promises'
import path from 'path'
import { badArgs } from './errors'

/** Reject external symlinks before reading or writing hand-editable board files. */
export async function requireBoardPath(folder: string, file: string): Promise<void> {
  const base = await fs.realpath(folder)
  let ancestor = file
  while (true) {
    try {
      const stat = await fs.lstat(ancestor)
      if (ancestor === file && stat.isSymbolicLink()) badArgs({ key: 'boards:errors.folder.symlink', params: { file } })
      break
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; ancestor = path.dirname(ancestor) }
  }
  const resolved = path.resolve(await fs.realpath(ancestor), path.relative(ancestor, file))
  const relative = path.relative(base, resolved)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) badArgs({ key: 'boards:errors.folder.escapes', params: { file } })
}

export function storageClassAt(root: string, folder: string): 'scratch' | 'project-tree' {
  const relative = path.relative(root, folder)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)) ? 'scratch' : 'project-tree'
}
