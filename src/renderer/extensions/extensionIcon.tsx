// The icon an extension (or an icon choice in an agent's question) names.
// Names are Phosphor's, written the way agents write them: kebab-case
// ("note-pencil" → NotePencil). An unknown or missing name is never an error:
// the lookup returns null and ExtensionIcon draws the puzzle piece.
import * as PhosphorIcons from '@phosphor-icons/react'
import { PuzzlePiece, type Icon } from '@phosphor-icons/react'

/** The package's exports that are not glyphs. */
const NOT_ICONS = new Set(['IconBase', 'IconContext', 'SSR'])

function pascalCase(name: string): string {
  return name.trim().split(/[-_\s]+/).filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join('')
}

/** The Phosphor icon for a name, or null when the library has none by that name. */
export function phosphorIconByName(name: string | null | undefined): Icon | null {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9\-_\s]*$/.test(name.trim())) return null
  const key = pascalCase(name)
  if (!key || NOT_ICONS.has(key) || !Object.prototype.hasOwnProperty.call(PhosphorIcons, key)) return null
  const icon = (PhosphorIcons as unknown as Record<string, unknown>)[key]
  // Every glyph is a forwardRef component; anything else exported is not one.
  return icon && typeof icon === 'object' && 'render' in icon ? icon as unknown as Icon : null
}

let libraryNames: string[] | null = null

/** Every icon in the library by the name an extension declares it under ("note-pencil"),
 *  in the library's own order: what the icon picker in Settings offers. */
export function extensionIconNames(): string[] {
  if (libraryNames) return libraryNames
  libraryNames = []
  for (const key of Object.keys(PhosphorIcons)) {
    // The library exports each glyph a second time as "<Name>Icon": one name each.
    if (key.endsWith('Icon')) continue
    const name = key.replace(/(?<!^)([A-Z])/g, '-$1').toLowerCase()
    if (phosphorIconByName(name)) libraryNames.push(name)
  }
  return libraryNames
}

/** The named icon in the extension colour; the puzzle piece when the name is
 *  missing or unknown. `muted` is for a removed or unavailable extension. */
export function ExtensionIcon({ name, size = 16, muted = false, className }: { name?: string | null; size?: number; muted?: boolean; className?: string }) {
  const Glyph = phosphorIconByName(name) ?? PuzzlePiece
  return <Glyph size={size} aria-hidden className={className} style={{ color: muted ? 'var(--text-muted)' : 'var(--panel-extension)' }} />
}
