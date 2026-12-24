// REQ-032 AC3 / Build Spec B.4 rule 5 — truncation for slide-out rows. A file
// row shows its name, then its folder. The folder shortens first, then
// disappears; only then does the name shorten, in the middle, keeping its
// start and its extension. Fixed parts (dots, markers, labels) never shrink.

/** Characters kept at the end of a middle-truncated name, before its extension. */
export const NAME_TAIL_CHARS = 4

/** Split a file name so CSS can ellipsize the start and keep the tail + extension. */
export function splitForMiddleTruncation(name: string): { start: string; end: string } {
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot) : ''
  const stem = dot > 0 ? name.slice(0, dot) : name
  const tail = stem.length > NAME_TAIL_CHARS * 2 ? stem.slice(-NAME_TAIL_CHARS) : ''
  return { start: stem.slice(0, stem.length - tail.length), end: tail + extension }
}

/** A file's display name and folder, relative to the workspace root when inside it. */
export function fileDisplayParts(path: string, rootPath: string): { name: string; folder: string; display: string } {
  const root = rootPath.replace(/\/+$/, '')
  const display = root && (path === root || path.startsWith(`${root}/`)) ? path.slice(root.length + 1) || path : path
  const slash = display.lastIndexOf('/')
  return { name: slash >= 0 ? display.slice(slash + 1) : display, folder: slash > 0 ? display.slice(0, slash) : '', display }
}

/** Flex styles that make the folder give way before the name (Build Spec C-16). */
export const FOLDER_STYLE = { flex: '0 1000 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const
export const NAME_START_STYLE = { flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const
export const FIXED_STYLE = { flexShrink: 0, whiteSpace: 'nowrap' } as const
