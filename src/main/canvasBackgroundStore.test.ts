// =============================================================================
// canvasBackgroundStore — copy-into-userData import + orphan pruning.
// =============================================================================

import { afterAll, beforeEach, describe, expect, vi, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import { makeTestTemp } from '../test/testTempFolder'

const userData = makeTestTemp('bg-test-')
const src = makeTestTemp('bg-src-')

vi.mock('electron', () => {
  const electron = { app: { getPath: () => userData } }
  return { ...electron, default: electron }
})
vi.mock('./logger', () => ({
  default: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
}))

const { importCanvasBackgroundImage, readManagedBackground, receiveBackgroundPart, backgroundHash, BACKGROUND_PART_BYTES } = await import('./canvasBackgroundStore')

const bgDir = path.join(userData, 'canvas-backgrounds')
const writeSrc = (name: string, bytes: string): string => {
  const p = path.join(src, name)
  fs.writeFileSync(p, bytes)
  return p
}

beforeEach(() => {
  try { fs.rmSync(bgDir, { recursive: true, force: true }) } catch { /* noop */ }
})
afterAll(() => {
  for (const d of [userData, src]) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* noop */ } }
})

describe('importCanvasBackgroundImage', () => {
  it('copies the image into managed app data and returns the managed path', async () => {
    const source = writeSrc('wall.png', 'PNGDATA')
    const managed = await importCanvasBackgroundImage(source)
    expect(path.dirname(managed)).toBe(bgDir)
    expect(path.extname(managed)).toBe('.png')
    expect(fs.readFileSync(managed, 'utf-8')).toBe('PNGDATA')
  })

  it('is idempotent for identical contents (no duplicate copies)', async () => {
    const source = writeSrc('wall.png', 'SAME')
    const a = await importCanvasBackgroundImage(source)
    const b = await importCanvasBackgroundImage(source)
    expect(a).toBe(b)
    expect(fs.readdirSync(bgDir)).toHaveLength(1)
  })

  it('falls back to the original path for an unsupported extension', async () => {
    const source = writeSrc('notes.txt', 'nope')
    const managed = await importCanvasBackgroundImage(source)
    expect(managed).toBe(source)
    expect(fs.existsSync(bgDir)).toBe(false)
  })
})

// Remote Works Like Local REQ-037: what a joined screen reads and sends of this app's wallpapers.
describe('wallpapers for a joined screen', () => {
  it('reads only an image of this app\'s wallpaper folder, in parts with its size', async () => {
    const managed = await importCanvasBackgroundImage(writeSrc('wall.png', 'PNGDATA-0123456789'))
    await expect(readManagedBackground(managed, 0, 7)).resolves.toStrictEqual({ data: Buffer.from('PNGDATA'), size: 18 })
    await expect(readManagedBackground(managed, 7, 100)).resolves.toStrictEqual({ data: Buffer.from('-0123456789'), size: 18 })
    // Any other file, even an image, is refused: the folder's own files only.
    await expect(readManagedBackground(writeSrc('other.png', 'x'), 0, 10)).resolves.toBeNull()
    await expect(readManagedBackground(path.join(bgDir, '..', 'settings.png'), 0, 10)).resolves.toBeNull()
    await expect(readManagedBackground(path.join(bgDir, 'notes.txt'), 0, 10)).resolves.toBeNull()
    await expect(readManagedBackground('relative.png', 0, 10)).resolves.toBeNull()
  })

  it('keeps an image sent in parts under its content name once whole and matching', async () => {
    const bytes = Buffer.alloc(BACKGROUND_PART_BYTES + 10, 7)
    const hash = backgroundHash(bytes)
    const first = await receiveBackgroundPart({ hash, ext: '.png', offset: 0, total: bytes.length, data: bytes.subarray(0, BACKGROUND_PART_BYTES) })
    expect(first).toStrictEqual({ path: null })
    const last = await receiveBackgroundPart({ hash, ext: '.png', offset: BACKGROUND_PART_BYTES, total: bytes.length, data: bytes.subarray(BACKGROUND_PART_BYTES) })
    expect(last.path).toBe(path.join(bgDir, `${hash}.png`))
    expect(fs.readFileSync(last.path!)).toStrictEqual(bytes)
    expect(fs.readdirSync(bgDir)).toStrictEqual([`${hash}.png`])
    // The same image again is kept already: the first part answers.
    await expect(receiveBackgroundPart({ hash, ext: '.png', offset: 0, total: bytes.length, data: bytes.subarray(0, 4) })).resolves.toStrictEqual({ path: last.path })
    // A 4 MiB part written and checked takes about 5 s on this Mac's external disk: past vitest's
    // default 5 s under the gate's four workers (npm run test:always-on).
  }, 30_000)

  it('refuses a part out of order, contents that don\'t match, or a name that isn\'t an image', async () => {
    const bytes = Buffer.from('IMAGE-BYTES')
    const hash = backgroundHash(bytes)
    await expect(receiveBackgroundPart({ hash, ext: '.png', offset: 3, total: bytes.length, data: bytes.subarray(3) })).rejects.toThrow('bad-part')
    await expect(receiveBackgroundPart({ hash: '0000000000000000', ext: '.png', offset: 0, total: bytes.length, data: bytes })).rejects.toThrow('bad-part')
    await expect(receiveBackgroundPart({ hash, ext: '.txt', offset: 0, total: bytes.length, data: bytes })).rejects.toThrow('bad-part')
    await expect(receiveBackgroundPart({ hash: '../../etc/passwd', ext: '.png', offset: 0, total: bytes.length, data: bytes })).rejects.toThrow('bad-part')
    expect(fs.existsSync(bgDir) ? fs.readdirSync(bgDir) : []).toStrictEqual([])
  })
})
