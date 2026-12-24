// =============================================================================
// The canvas wallpapers of a joined screen's workspace (Remote Works Like Local
// REQ-037): the `wallpapers` service. A workspace's wallpaper setting may name an
// image in this app's own wallpaper folder; the images there are this app's, with
// the setting that uses them.
//
//   - `read(path, offset, length)`: part of an image in this app's wallpaper folder,
//     `{ data (base64), size }`; null for any other path (a screen never reads another
//     file of this computer's through it).
//   - `receive(hash, ext, offset, total, data)`: part of a new image a screen in control
//     picked; `{ path }` (this app's path for it) once whole, `{ path: null }` until then.
//     A watching screen is refused (INV-06).
//
// Plain node: the store is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'

export interface ServedWallpapers {
  read(path: string, offset: number, length: number): Promise<{ data: Buffer; size: number } | null>
  receive(part: { hash: string; ext: string; offset: number; total: number; data: Buffer }): Promise<{ path: string | null }>
}

export class WallpapersRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** The wallpapers service of one screen. */
export function createWallpapersService({ wallpapers, mayChange }: { wallpapers: ServedWallpapers; mayChange(): boolean }) {
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'read') {
        const [path, offset, length] = args
        if (typeof path !== 'string' || typeof offset !== 'number' || typeof length !== 'number') return null
        const part = await wallpapers.read(path, offset, length)
        return part && { data: part.data.toString('base64'), size: part.size }
      }
      if (method === 'receive') {
        if (!mayChange()) throw new WallpapersRefusal('not-in-control', englishT('main:serve.notInControl'))
        const [hash, ext, offset, total, data] = args
        if (typeof hash !== 'string' || typeof ext !== 'string' || typeof offset !== 'number' || typeof total !== 'number' || typeof data !== 'string') {
          throw new WallpapersRefusal('bad-args', englishT('main:serve.wallpaperRefused'))
        }
        try {
          return await wallpapers.receive({ hash, ext, offset, total, data: Buffer.from(data, 'base64') })
        } catch {
          throw new WallpapersRefusal('bad-args', englishT('main:serve.wallpaperRefused'))
        }
      }
      throw new WallpapersRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `wallpapers.${method}` }))
    },
  }
}
