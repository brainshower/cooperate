// Video Support — the cate-media: streaming protocol (Requirements REQ-002).
//
// The main window's <video>/<audio> elements load
//   cate-media://media/<workspaceId>?p=<encodeURIComponent(filePath)>
// and this handler answers with HTTP Range support, reading the bytes through
// the owning runtime's `file.readRange` (REQ-001) in chunks of 4 MiB or less.
// It never touches the disk itself, so local and remote workspaces behave the
// same, and every read goes through the daemon's validatePathStrict (INV-01).
// A whole file is never held in memory (INV-02).
import { session } from 'electron'
import { MEDIA_HOST, MEDIA_SCHEME, mediaContentType } from '../../shared/media/mediaTypes'
import { isAccessDenied } from '../runtime/runtimeErrors'
import type { FileHost } from '../runtime/types'

export const MEDIA_CHUNK_BYTES = 4 * 1024 * 1024

export const MEDIA_SCHEME_PRIVILEGES = {
  standard: true,
  secure: true,
  stream: true,
  supportFetchAPI: true,
  corsEnabled: true,
} as const

// --- Range parsing (pure) ------------------------------------------------------

export type ParsedRange =
  | { kind: 'full' }
  | { kind: 'partial'; start: number; end: number } // inclusive end
  | { kind: 'unsatisfiable' }

/** Parse one `bytes=` range against a file of `size` bytes. A missing header is
 *  the whole file; a malformed or multi-range header, or a start at or past the
 *  end, is unsatisfiable. An end past the file is clamped. */
export function parseRange(header: string | null | undefined, size: number): ParsedRange {
  if (header == null || header.trim() === '') return { kind: 'full' }
  const match = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header)
  if (!match) return { kind: 'unsatisfiable' }
  const [, a, b] = match
  if (a === '' && b === '') return { kind: 'unsatisfiable' }
  if (a === '') {
    // Suffix: the last n bytes.
    const n = Number(b)
    if (n === 0 || size === 0) return { kind: 'unsatisfiable' }
    return { kind: 'partial', start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(a)
  if (start >= size) return { kind: 'unsatisfiable' }
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1)
  if (end < start) return { kind: 'unsatisfiable' }
  return { kind: 'partial', start, end }
}

// --- URL parsing (pure) --------------------------------------------------------

export function parseMediaUrl(url: string): { workspaceId: string; filePath: string } | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== `${MEDIA_SCHEME}:` || parsed.hostname !== MEDIA_HOST) return null
  const workspaceId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
  const filePath = parsed.searchParams.get('p')
  if (!workspaceId || workspaceId.includes('/') || !filePath || filePath.includes('\0')) return null
  return { workspaceId, filePath }
}

// --- Handler -------------------------------------------------------------------

export interface MediaProtocolDeps {
  /** Resolve a panel filePath (local path or locator) to its runtime's file host
   *  and the host-side path. Throws when the runtime is unknown. */
  resolve(filePath: string): { file: Pick<FileHost, 'readRange'>; path: string }
}

function baseHeaders(contentType: string): Record<string, string> {
  return {
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  }
}

const NOT_FOUND_BODY = 'Not found'

function notFound(contentType = 'text/plain'): Response {
  return new Response(NOT_FOUND_BODY, { status: 404, headers: baseHeaders(contentType) })
}

/** A failure that says nothing about whether the file exists (INV-01): a
 *  refused path, a missing file, a directory or a bad argument. */
function isNotFoundError(error: unknown): boolean {
  if (isAccessDenied(error)) return true
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR' || code === 'CATE_BAD_RANGE' || code === 'EACCES') return true
  const message = error instanceof Error ? error.message : String(error)
  return /Access denied|outside allowed directories|ENOENT|EISDIR/.test(message)
}

/** Stream `[start, end]` (inclusive) in chunks, beginning with a chunk already
 *  read. Stops early when the file shrinks under us. */
function streamSpan(
  read: (offset: number, length: number) => Promise<{ data: Buffer }>,
  first: Buffer,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  let offset = start + first.length
  let pending: Buffer | null = first
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (pending) {
        const chunk = pending
        pending = null
        if (chunk.length) controller.enqueue(new Uint8Array(chunk))
        if (offset > end || !chunk.length) controller.close()
        return
      }
      if (offset > end) {
        controller.close()
        return
      }
      try {
        const { data } = await read(offset, Math.min(MEDIA_CHUNK_BYTES, end - offset + 1))
        if (!data.length) {
          controller.close()
          return
        }
        offset += data.length
        controller.enqueue(new Uint8Array(data))
        if (offset > end) controller.close()
      } catch (error) {
        controller.error(error)
      }
    },
  })
}

export function createMediaHandler(deps: MediaProtocolDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const target = parseMediaUrl(request.url)
    if (!target) return notFound()
    const contentType = mediaContentType(target.filePath)
    if (!contentType) return notFound()

    let host: { file: Pick<FileHost, 'readRange'>; path: string }
    try {
      host = deps.resolve(target.filePath)
    } catch {
      return new Response('Unavailable', { status: 503, headers: baseHeaders('text/plain') })
    }
    const access = { scopeId: target.workspaceId }
    const read = (offset: number, length: number) => host.file.readRange(host.path, offset, length, access)

    try {
      const rangeHeader = request.headers.get('range')
      // The first read both learns the size and supplies the first chunk.
      const probeStart = (() => {
        const m = rangeHeader ? /^\s*bytes\s*=\s*(\d+)\s*-/i.exec(rangeHeader) : null
        return m ? Number(m[1]) : 0
      })()
      const head = await read(probeStart, MEDIA_CHUNK_BYTES)
      const size = head.size
      const range = parseRange(rangeHeader, size)

      if (range.kind === 'unsatisfiable') {
        return new Response(null, { status: 416, headers: { ...baseHeaders(contentType), 'Content-Range': `bytes */${size}` } })
      }
      const start = range.kind === 'full' ? 0 : range.start
      const end = range.kind === 'full' ? size - 1 : range.end
      const length = Math.max(0, end - start + 1)
      // Reuse the probe chunk when it begins where the response does; a suffix
      // range (`bytes=-n`) starts elsewhere, so read its first chunk afresh.
      let first = head.data
      if (probeStart !== start) first = (await read(start, Math.min(MEDIA_CHUNK_BYTES, length))).data
      if (first.length > length) first = first.subarray(0, length)

      const headers = { ...baseHeaders(contentType), 'Content-Length': String(length) }
      const body = length === 0 ? null : streamSpan(read, first, start, end)
      if (range.kind === 'full') return new Response(body, { status: 200, headers })
      return new Response(body, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}` } })
    } catch (error) {
      if (isNotFoundError(error)) return notFound(contentType)
      return new Response('Unavailable', { status: 503, headers: baseHeaders('text/plain') })
    }
  }
}

let installed = false
/** Call once, after app ready: serve cate-media: on the default session. */
export function installMediaProtocol(deps: MediaProtocolDeps): void {
  if (installed) return
  installed = true
  session.defaultSession.protocol.handle(MEDIA_SCHEME, createMediaHandler(deps))
}

/** The scheme entry for the app's single registerSchemesAsPrivileged call. */
export const MEDIA_SCHEME_ENTRY: Electron.CustomScheme = { scheme: MEDIA_SCHEME, privileges: { ...MEDIA_SCHEME_PRIVILEGES } }
