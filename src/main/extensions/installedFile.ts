import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { extensionRelativePath } from '../../shared/actionSchema'

/** The real path of a file an extension names in its folder, or null when the name, or a symlink
 *  on the way, leads outside the folder. A file that doesn't exist throws, as reading it would. */
export function installedFilePath(folder: string, name: unknown): string | null {
  if (!extensionRelativePath(name)) return null
  const root = realpathSync(folder)
  const file = realpathSync(resolve(root, name))
  const inside = relative(root, file)
  return inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside) ? null : file
}
