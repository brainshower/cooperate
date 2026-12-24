// What a link an extension panel asks to open (`cate.links.open`) points at.
// Web links open in a browser panel, `cooperate:` links show something inside
// the app (a board card, a map node, an extension record, an artifact), and
// anything else without a scheme is a file path, resolved the way the Markdown
// preview resolves one (from the workspace root, then as written).

import { BRAND } from './brand'

export type ShowKind = 'chat' | 'board' | 'map' | 'extension' | 'artifact'

export type CooperateLinkTarget =
  | { kind: 'web'; url: string }
  | { kind: 'show'; show: { kind: ShowKind; id: string; itemId?: string } }
  | { kind: 'path'; href: string }
  | { kind: 'none' }

/** The scheme of an in-app link, the app's pinned name: `cooperate:board/<board>/<card>`. */
export const COOPERATE_LINK_SCHEME = `${BRAND.pinned.cliCommand}:`

export function chatLink(id: string, entryId?: string): string {
  return COOPERATE_LINK_SCHEME + 'chat/' + id + (entryId ? '/' + entryId : '')
}

/** `cooperate:<word>/…` → the show kind it names. `item` is an extension item. */
const SHOW_KINDS: Record<string, ShowKind> = { chat: 'chat', board: 'board', map: 'map', item: 'extension', artifact: 'artifact' }
const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i
const ID = /^[A-Za-z0-9_.-]+$/

function decode(text: string): string {
  try { return decodeURIComponent(text) } catch { return text }
}

function inAppTarget(rest: string): CooperateLinkTarget {
  const parts = rest.replace(/^\/+/, '').split('/').map(decode)
  const kind = SHOW_KINDS[parts[0]?.toLowerCase() ?? '']
  const [, id, itemId, ...extra] = parts
  if (typeof kind !== 'string' || (kind === 'chat' && itemId === '') || !id || !ID.test(id) || extra.length) return { kind: 'none' }
  if (itemId === undefined || itemId === '') return { kind: 'show', show: { kind, id } }
  if (kind === 'artifact' || !ID.test(itemId)) return { kind: 'none' }
  return { kind: 'show', show: { kind, id, itemId } }
}

/** Classify a link's href. Never throws; an unusable href is `none`. */
export function cooperateLinkTarget(href: unknown): CooperateLinkTarget {
  const link = typeof href === 'string' ? href.trim() : ''
  if (!link) return { kind: 'none' }
  if (/^https?:\/\/[^\s/]/i.test(link)) return { kind: 'web', url: link }
  if (link.toLowerCase().startsWith(COOPERATE_LINK_SCHEME)) return inAppTarget(link.slice(COOPERATE_LINK_SCHEME.length))
  if (link.startsWith('//') || link.startsWith('#') || (SCHEME.test(link) && !WINDOWS_DRIVE.test(link))) return { kind: 'none' }
  return { kind: 'path', href: link }
}

/** `~` or `~/…` with the home folder put in; other paths unchanged. */
export function expandHome(href: string, home: string): string {
  if (href === '~') return home
  if (href.startsWith('~/')) return `${home.replace(/\/+$/, '')}/${href.slice(2)}`
  return href
}
