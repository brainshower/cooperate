import { englishT } from '../../shared/i18n'
/** Split a bundle-relative file path, rejecting paths that can escape its root. */
export function skillPathSegments(relPath: string): string[] {
  const segments = relPath.split(/[\\/]/)
  const isAbsolute = /^[\\/]/.test(relPath) || /^[a-zA-Z]:[\\/]/.test(relPath)
  if (isAbsolute || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error(englishT('settings:skillPath.unsafePath', { path: String(relPath) }))
  }
  return segments
}
