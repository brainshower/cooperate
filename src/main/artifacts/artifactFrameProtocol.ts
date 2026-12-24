// Serves the artifact frame (Requirements REQ-002, §7.4). The frame lives at
// cate-artifact://frame/… and is served ONLY on the artifact partition's
// session, so browser and extension panels cannot reach it. Every response
// carries a strict CSP with connect-src 'none'; the session cancels any other
// request (and records it as a load failure for screenshots), refuses
// downloads and denies every permission.
import { session, type Session } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import log from '../logger'
import { ARTIFACT_FRAME_HOST, ARTIFACT_FRAME_PARTITION, ARTIFACT_FRAME_SCHEME } from '../../shared/artifacts'

export const ARTIFACT_FRAME_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-eval' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "media-src 'self' data: blob:",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.map': 'application/json',
}

function mainDir(): string {
  return typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url))
}

/** dist/artifact-frame, beside dist/main. */
export function artifactFrameDir(): string {
  return path.join(mainDir(), '../artifact-frame')
}

export function getArtifactFramePreloadPath(): string {
  return path.join(mainDir(), '../preload/artifactFrame.js')
}

/** Resolve a frame URL to a file inside `root`, or null (wrong host, traversal). */
export function resolveFrameFile(url: string, root: string): string | null {
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.protocol !== `${ARTIFACT_FRAME_SCHEME}:` || parsed.host !== ARTIFACT_FRAME_HOST) return null
  let pathname: string
  try { pathname = decodeURIComponent(parsed.pathname) } catch { return null }
  if (pathname.includes('\0')) return null
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const file = path.resolve(root, relative)
  const inside = path.relative(path.resolve(root), file)
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null
  return file
}

/** Requests the frame may make: its own files, data: and blob: URLs. */
export function isAllowedFrameRequest(url: string): boolean {
  return url.startsWith(`${ARTIFACT_FRAME_SCHEME}://${ARTIFACT_FRAME_HOST}/`) || url.startsWith('data:')
    || url.startsWith('blob:') || url.startsWith('devtools:') || url.startsWith('chrome-extension:')
}

/** A proxy that refuses every connection, with no direct route around it. */
export const ARTIFACT_FRAME_PROXY = { mode: 'fixed_servers', proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' } as const

/** No UDP for WebRTC in an artifact frame (INV-01): ICE runs outside the CSP
 *  and the request filter. The frame's runtime removes the WebRTC constructors;
 *  this holds if a page gets one back another way (a blank child frame). Called
 *  for every frame: a viewer's guest and the screenshot window. */
export function restrictArtifactFrameWebRTC(contents: { setWebRTCIPHandlingPolicy?(policy: 'disable_non_proxied_udp'): void }): void {
  contents.setWebRTCIPHandlingPolicy?.('disable_non_proxied_udp')
}

// --- Load failures, per frame ------------------------------------------------------

const loadFailures = new Map<number, string[]>()
const failureListeners = new Set<(webContentsId: number, url: string) => void>()

export function recordArtifactLoadFailure(webContentsId: number | undefined, url: string): void {
  if (webContentsId === undefined) return
  const list = loadFailures.get(webContentsId) ?? []
  if (list.length < 200) list.push(url)
  loadFailures.set(webContentsId, list)
  for (const listener of failureListeners) listener(webContentsId, url)
}

/** The blocked requests a frame made since the last call, then forgets them. */
export function takeArtifactLoadFailures(webContentsId: number): string[] {
  const list = loadFailures.get(webContentsId) ?? []
  loadFailures.delete(webContentsId)
  return list
}

export function onArtifactLoadFailure(listener: (webContentsId: number, url: string) => void): () => void {
  failureListeners.add(listener)
  return () => { failureListeners.delete(listener) }
}

// --- Registration ------------------------------------------------------------------

/** This scheme's entry in the app's single registerSchemesAsPrivileged call
 *  (Electron allows one), made in src/main/privilegedSchemes.ts. */
export const ARTIFACT_FRAME_SCHEME_ENTRY: Electron.CustomScheme = {
  scheme: ARTIFACT_FRAME_SCHEME,
  privileges: { standard: true, secure: true, codeCache: true },
}

export function artifactFrameSession(): Session {
  return session.fromPartition(ARTIFACT_FRAME_PARTITION)
}

let installed = false
/** Call once, after app ready. */
export function installArtifactFrameProtocol(root = artifactFrameDir()): void {
  if (installed) return
  installed = true
  const frameSession = artifactFrameSession()
  frameSession.protocol.handle(ARTIFACT_FRAME_SCHEME, async request => {
    const file = resolveFrameFile(request.url, root)
    if (!file) return new Response('Not found', { status: 404 })
    try {
      const body = await fs.readFile(file)
      return new Response(body, { status: 200, headers: {
        'Content-Type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': ARTIFACT_FRAME_CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-cache',
      } })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
  // Sockets the request filter below never sees (WebRTC's TCP) take the
  // session's proxy. Nothing listens at this one, loopback included, so they go
  // nowhere. The frame's own files come from the handler above, not the network.
  void frameSession.setProxy(ARTIFACT_FRAME_PROXY).catch(error => log.error('[artifact] could not close the frame session\'s network: %O', error))
  frameSession.webRequest.onBeforeRequest((details, callback) => {
    if (isAllowedFrameRequest(details.url)) { callback({}); return }
    recordArtifactLoadFailure(details.webContentsId, details.url)
    callback({ cancel: true })
  })
  frameSession.on('will-download', event => {
    log.warn('[artifact] blocked a download from an artifact frame')
    event.preventDefault()
  })
  // Only copying the user's own selection is allowed (REQ-002.7); reading the
  // clipboard, media, location and the rest stay refused.
  frameSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'))
  frameSession.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write')
}
