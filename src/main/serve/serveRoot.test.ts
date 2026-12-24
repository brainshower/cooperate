// The serve folder and the join socket's path (Always-On Server Requirements §7.2
// "Where it lives", INV-13; REQ-028). Pure paths: nothing is created.
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { HOME_DIR } from '../../shared/brandFolders'
import { BRAND } from '../../shared/brand'
import { SOCKET_PATH_MAX_BYTES, serveRoot, serveSocketPath, shortSocketDir } from './serveRoot'

const HOME = '/Users/tester'
// The serve folder and its Unix-domain socket are for macOS and Linux (REQ-027, INV-12);
// Windows isn't a server platform in this sub-phase, and these cases spell POSIX paths.
const posixOnly = process.platform === 'win32'

describe.skipIf(posixOnly)('serve root', () => {
  it('is ~/<home folder>/serve in the app outside tests', () => {
    expect(serveRoot({}, HOME)).toBe(path.join(HOME, HOME_DIR, 'serve'))
  })

  it('is CATE_SERVE_ROOT when set, made absolute', () => {
    expect(serveRoot({ CATE_SERVE_ROOT: '/tmp/pair/serve' }, HOME)).toBe('/tmp/pair/serve')
    expect(serveRoot({ CATE_SERVE_ROOT: 'rel/serve' }, HOME)).toBe(path.resolve('rel/serve'))
  })

  it('wins over the test guard when set', () => {
    expect(serveRoot({ CATE_E2E: '1', VITEST: 'true', CATE_SERVE_ROOT: '/tmp/x' }, HOME)).toBe('/tmp/x')
  })

  it('refuses to fall back to the real folder under the e2e switch', () => {
    expect(() => serveRoot({ CATE_E2E: '1' }, HOME)).toThrow(/CATE_SERVE_ROOT/)
  })

  it('refuses to fall back to the real folder under Vitest', () => {
    expect(() => serveRoot({ VITEST: 'true' }, HOME)).toThrow(/CATE_SERVE_ROOT/)
    // This very process is a Vitest worker: the default environment refuses too,
    // unless the run set a root.
    if (!process.env.CATE_SERVE_ROOT) expect(() => serveRoot()).toThrow(/CATE_SERVE_ROOT/)
  })

  it('treats an empty CATE_SERVE_ROOT as unset', () => {
    expect(() => serveRoot({ CATE_E2E: '1', CATE_SERVE_ROOT: '' }, HOME)).toThrow(/CATE_SERVE_ROOT/)
    expect(serveRoot({ CATE_SERVE_ROOT: '' }, HOME)).toBe(path.join(HOME, HOME_DIR, 'serve'))
  })

  it('treats CATE_E2E other than 1 as not a test', () => {
    expect(serveRoot({ CATE_E2E: '0' }, HOME)).toBe(path.join(HOME, HOME_DIR, 'serve'))
  })
})

describe.skipIf(posixOnly)('serve socket path', () => {
  it('sits in the serve root when it fits', () => {
    expect(serveSocketPath('srv_abc', { root: '/Users/t/.cooperate/serve' })).toBe('/Users/t/.cooperate/serve/srv_abc.sock')
  })

  it('moves to a short temp folder named from the root when the root is too long', () => {
    const root = '/private/var/folders/xy/' + 'a'.repeat(60) + '/T/cate-pair-server-abcdef/serve'
    const socket = serveSocketPath('srv_abc', { root, tmpdir: '/var/folders/xy/T', platform: 'darwin' })
    expect(socket).toBe(path.join(shortSocketDir(root, '/var/folders/xy/T'), 'srv_abc.sock'))
    expect(path.basename(path.dirname(socket))).toMatch(new RegExp(`^${BRAND.pinned.cliCommand}-serve-[0-9a-f]{12}$`))
    expect(Buffer.byteLength(socket)).toBeLessThanOrEqual(SOCKET_PATH_MAX_BYTES)
  })

  it('maps the same root to the same folder, and different roots apart', () => {
    const root = '/r/' + 'b'.repeat(120)
    const a = serveSocketPath('srv_1', { root, tmpdir: '/t' })
    expect(serveSocketPath('srv_1', { root, tmpdir: '/t' })).toBe(a)
    expect(serveSocketPath('srv_1', { root: root + 'c', tmpdir: '/t' })).not.toBe(a)
  })

  it('falls back to /tmp when the temp folder is too long as well', () => {
    const root = '/r/' + 'b'.repeat(120)
    const socket = serveSocketPath('srv_abc', { root, tmpdir: '/' + 'c'.repeat(90), platform: 'linux' })
    expect(socket.startsWith('/tmp/')).toBe(true)
    expect(Buffer.byteLength(socket)).toBeLessThanOrEqual(SOCKET_PATH_MAX_BYTES)
  })

  it('accepts a path of exactly the limit and moves one byte over it', () => {
    const file = 'srv_x.sock'
    const fitRoot = '/' + 'd'.repeat(SOCKET_PATH_MAX_BYTES - file.length - 2)
    expect(Buffer.byteLength(path.join(fitRoot, file))).toBe(SOCKET_PATH_MAX_BYTES)
    expect(serveSocketPath('srv_x', { root: fitRoot, tmpdir: '/t' })).toBe(path.join(fitRoot, file))
    expect(serveSocketPath('srv_x', { root: fitRoot + 'd', tmpdir: '/t' })).not.toBe(path.join(fitRoot + 'd', file))
  })

  it('counts bytes, not characters', () => {
    const file = 'srv_x.sock'
    const root = '/' + 'é'.repeat(Math.ceil((SOCKET_PATH_MAX_BYTES - file.length) / 2))
    expect(path.join(root, file).length).toBeLessThanOrEqual(SOCKET_PATH_MAX_BYTES)
    expect(serveSocketPath('srv_x', { root, tmpdir: '/t' }).startsWith('/t/')).toBe(true)
  })

  it('throws when no folder gives a short enough path', () => {
    const id = 'srv_' + 'e'.repeat(100)
    expect(() => serveSocketPath(id, { root: '/r', tmpdir: '/t', platform: 'linux' }))
      .toThrow(/socket path short enough/)
  })

  it('does not try /tmp on Windows', () => {
    const root = '/r/' + 'b'.repeat(120)
    expect(() => serveSocketPath('srv_abc', { root, tmpdir: '/' + 'c'.repeat(90), platform: 'win32' })).toThrow(/socket path/)
  })

  it.each(['', '.', '..', 'a/b', 'a\\b', 'srv 1', '../escape'])('refuses the server id %j', (id) => {
    expect(() => serveSocketPath(id, { root: '/r' })).toThrow(/server id/)
  })

  it('uses the serve root from the environment when none is given', () => {
    const before = process.env.CATE_SERVE_ROOT
    process.env.CATE_SERVE_ROOT = '/tmp/serve-env-root'
    try { expect(serveSocketPath('srv_e')).toBe('/tmp/serve-env-root/srv_e.sock') }
    finally { if (before === undefined) delete process.env.CATE_SERVE_ROOT; else process.env.CATE_SERVE_ROOT = before }
  })
})
