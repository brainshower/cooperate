// Remote Works Like Local REQ-037 (T-U-23.4.31): the server's `wallpapers` service for a joined screen.
import { describe, expect, it } from 'vitest'
import { createWallpapersService, type ServedWallpapers } from './wallpapersServed'

function store(): ServedWallpapers & { received: unknown[] } {
  const received: unknown[] = []
  return {
    received,
    async read(path, offset, length) { return path === '/srv/bg/a.png' ? { data: Buffer.from('PNGDATA').subarray(offset, offset + length), size: 7 } : null },
    async receive(part) { received.push({ ...part, data: part.data.toString() }); return { path: '/srv/bg/b.png' } },
  }
}

describe('the wallpapers service', () => {
  it('reads an image of the server\'s folder as base64 with its size; anything else is null', async () => {
    const service = createWallpapersService({ wallpapers: store(), mayChange: () => false })
    await expect(service.call('read', ['/srv/bg/a.png', 0, 3])).resolves.toStrictEqual({ data: Buffer.from('PNG').toString('base64'), size: 7 })
    await expect(service.call('read', ['/etc/hosts', 0, 3])).resolves.toBeNull()
    await expect(service.call('read', [42, 0, 3])).resolves.toBeNull()
  })

  it('keeps a new image from the screen in control, and refuses a watching screen (INV-06)', async () => {
    const wallpapers = store()
    let inControl = false
    const service = createWallpapersService({ wallpapers, mayChange: () => inControl })
    const part = ['0123456789abcdef', '.png', 0, 4, Buffer.from('IMG!').toString('base64')]
    await expect(service.call('receive', part)).rejects.toMatchObject({ code: 'not-in-control' })
    expect(wallpapers.received).toStrictEqual([])
    inControl = true
    await expect(service.call('receive', part)).resolves.toStrictEqual({ path: '/srv/bg/b.png' })
    expect(wallpapers.received).toStrictEqual([{ hash: '0123456789abcdef', ext: '.png', offset: 0, total: 4, data: 'IMG!' }])
  })

  it('refuses a malformed part and a method it doesn\'t have', async () => {
    const service = createWallpapersService({ wallpapers: { ...store(), async receive() { throw new Error('bad-part') } }, mayChange: () => true })
    await expect(service.call('receive', ['x', '.png', 0, 4, 'AAAA'])).rejects.toMatchObject({ code: 'bad-args' })
    await expect(service.call('receive', ['x'])).rejects.toMatchObject({ code: 'bad-args' })
    await expect(service.call('list', [])).rejects.toMatchObject({ code: 'unknown' })
  })
})
