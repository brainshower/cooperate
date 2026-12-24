// =============================================================================
// canvasBackgroundStore — owns the canvas wallpaper image as managed app data.
//
// When the user picks a background image we COPY it into
// `<userData>/canvas-backgrounds/` and store that managed path in settings,
// rather than referencing the original file. This makes the wallpaper durable:
// it survives the source file being moved/renamed/deleted and is self-contained
// under userData (alongside the rest of Cate's persisted state). The copy is
// named by a hash of its contents so re-picking the same image is idempotent.
//
// Images remain available to every workspace. The renderer reads bytes via
// CANVAS_READ_BACKGROUND_IMAGE (which points at the managed path).
// =============================================================================

import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import log from './logger'
import { writeTextAtomic } from './writeJsonAtomic'
import {
  CANVAS_WALLPAPER_MAX_BYTES,
  canvasWallpaperExtension,
  isCanvasWallpaperPath,
} from '../shared/canvasWallpaper'

const DIR_NAME = 'canvas-backgrounds'

function backgroundsDir(): string {
  return path.join(app.getPath('userData'), DIR_NAME)
}

/**
 * Copy `sourcePath` into the managed backgrounds directory and return the
 * managed absolute path. Validates extension + size (so a bad pick can't bloat
 * userData). On any failure, falls back to returning the original path so the
 * feature degrades to a plain reference rather than breaking.
 */
export async function importCanvasBackgroundImage(sourcePath: string): Promise<string> {
  try {
    const ext = canvasWallpaperExtension(sourcePath)
    if (!isCanvasWallpaperPath(sourcePath)) return sourcePath
    const stat = await fs.promises.stat(sourcePath)
    if (!stat.isFile() || stat.size > CANVAS_WALLPAPER_MAX_BYTES) return sourcePath

    const buf = await fs.promises.readFile(sourcePath)
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)
    const dir = backgroundsDir()
    const dest = path.join(dir, `${hash}${ext}`)

    // Idempotent: identical contents reuse the same managed file.
    try {
      await fs.promises.access(dest)
      return dest
    } catch { /* not present — write it below */ }

    await writeTextAtomic(dest, buf)
    return dest
  } catch (err) {
    log.warn('[canvasBackgroundStore] import of %s failed, keeping original path: %O', sourcePath, err)
    return sourcePath
  }
}

// --- For joined screens (Remote Works Like Local REQ-037) ---------------------
// A joined workspace's wallpaper is this app's when it serves the workspace: the
// screen reads an image of this folder only, never another path it names, and a
// new image a screen in control picks arrives in parts and is kept here under
// the same content-hash name an import on this computer gives it.

/** The largest part of an image read or received at once. */
export const BACKGROUND_PART_BYTES = 4 * 1024 * 1024

/** `filePath` resolved, when it is a wallpaper image in this app's wallpaper folder; else null. */
export function managedBackgroundPath(filePath: string): string | null {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !isCanvasWallpaperPath(filePath)) return null
  const dir = backgroundsDir()
  const resolved = path.resolve(filePath)
  const relative = path.relative(dir, resolved)
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) && !relative.includes(path.sep) ? resolved : null
}

/** Part of a wallpaper image of this app's folder, with its size; null for any other path or a file too large. */
export async function readManagedBackground(filePath: string, offset: number, length: number): Promise<{ data: Buffer; size: number } | null> {
  const managed = managedBackgroundPath(filePath)
  if (!managed || !Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 0) return null
  try {
    const stat = await fs.promises.stat(managed)
    if (!stat.isFile() || stat.size > CANVAS_WALLPAPER_MAX_BYTES) return null
    const want = Math.max(0, Math.min(length, BACKGROUND_PART_BYTES, stat.size - offset))
    const handle = await fs.promises.open(managed, 'r')
    try {
      const data = Buffer.alloc(want)
      const { bytesRead } = await handle.read(data, 0, want, offset)
      return { data: data.subarray(0, bytesRead), size: stat.size }
    } finally { await handle.close() }
  } catch { return null }
}

const HASH = /^[0-9a-f]{16}$/

/**
 * One part of an image a screen sends (`hash`: the first 16 hex of its sha256, `ext` its
 * extension, `total` its size). Parts come in order; the first starts again. When the image is
 * whole and its contents match `hash`, it is kept as `<hash><ext>` and its path is returned;
 * until then, and for an image already kept, `kept` says so. Throws on a part that doesn't fit.
 */
export async function receiveBackgroundPart(part: { hash: string; ext: string; offset: number; total: number; data: Buffer }): Promise<{ path: string | null }> {
  const { hash, ext, offset, total, data } = part
  if (!HASH.test(hash) || !isCanvasWallpaperPath(`x${ext}`) || canvasWallpaperExtension(`x${ext}`) !== ext
    || !Number.isInteger(total) || total <= 0 || total > CANVAS_WALLPAPER_MAX_BYTES
    || !Number.isInteger(offset) || offset < 0 || data.length > BACKGROUND_PART_BYTES || offset + data.length > total) {
    throw new Error('bad-part')
  }
  const dir = backgroundsDir()
  const dest = path.join(dir, `${hash}${ext}`)
  try { await fs.promises.access(dest); return { path: dest } } catch { /* not kept yet */ }
  const partial = `${dest}.part`
  await fs.promises.mkdir(dir, { recursive: true })
  if (offset === 0) await fs.promises.writeFile(partial, data)
  else {
    const have = await fs.promises.stat(partial).then(stat => stat.size, () => -1)
    if (have !== offset) throw new Error('bad-part')
    await fs.promises.appendFile(partial, data)
  }
  if (offset + data.length < total) return { path: null }
  const whole = await fs.promises.readFile(partial)
  const sum = crypto.createHash('sha256').update(whole).digest('hex').slice(0, 16)
  if (whole.length !== total || sum !== hash) {
    await fs.promises.rm(partial, { force: true })
    throw new Error('bad-part')
  }
  await fs.promises.rename(partial, dest)
  return { path: dest }
}

/** The content-hash name an image is kept under: the first 16 hex of its sha256. */
export function backgroundHash(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16)
}
