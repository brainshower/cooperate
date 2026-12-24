// Video Support — which file extensions are media, and how each is served
// (Requirements REQ-002 §7.1, REQ-003 AC2). Shared by the renderer's file
// routing and the main process's media protocol, so the two can never
// disagree about what is a video.

import { BRAND } from '../brand'

export type MediaKind = 'video' | 'audio'

export const MEDIA_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
}

/** Lower-cased extension including the dot (`'.mp4'`), or '' when none. */
export function extensionOf(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

export function mediaContentType(filePath: string): string | null {
  return MEDIA_CONTENT_TYPES[extensionOf(filePath)] ?? null
}

export function mediaKindForPath(filePath: string): MediaKind | null {
  const type = mediaContentType(filePath)
  return type ? (type.startsWith('video/') ? 'video' : 'audio') : null
}

/** The scheme and host of the media protocol (REQ-002 AC2). */
export const MEDIA_SCHEME = BRAND.pinned.mediaScheme
export const MEDIA_HOST = 'media'

/** `<mediaScheme>://media/<workspaceId>?p=<encoded path>` for a panel's filePath
 *  (a local path or a runtime locator). */
export function mediaUrl(workspaceId: string, filePath: string): string {
  return `${MEDIA_SCHEME}://${MEDIA_HOST}/${encodeURIComponent(workspaceId)}?p=${encodeURIComponent(filePath)}`
}

/** The cate.media.* methods that may open a panel for a path with none open
 *  (REQ-017 AC4); the panel they open is claimed for the calling agent. */
export const MEDIA_OPENING_METHODS: ReadonlySet<string> = new Set(['cate.media.open', 'cate.media.control', 'cate.media.playRange'])
