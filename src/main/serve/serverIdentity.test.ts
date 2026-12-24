// T-U-23.2.04 — the server identity (Always-On Server REQ-004 AC1, Spec §7.6):
// created once in the serve folder, the same after a restart and after a
// release change. Test Plan §4.1.4.
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SERVER_ID_FILE, SERVER_ID_PATTERN, ensureServerId, newServerId } from './serverIdentity'
import { makeTestTemp } from '../../test/testTempFolder'

// The serve folder is for macOS and Linux (REQ-027, INV-12); file modes are POSIX.
const posixOnly = process.platform === 'win32'

let root: string

beforeEach(() => {
  root = path.join(makeTestTemp('identity-'), 'serve')
})

afterEach(() => {
  rmSync(path.dirname(root), { recursive: true, force: true })
})

describe.skipIf(posixOnly)('server identity', () => {
  it('T-U-23.2.04 is created once, in <serve root>/server-id, private to the user', () => {
    const id = ensureServerId(root)
    expect(id).toMatch(SERVER_ID_PATTERN)
    expect(readFileSync(path.join(root, SERVER_ID_FILE), 'utf8').trim()).toBe(id)
    expect(statSync(path.join(root, SERVER_ID_FILE)).mode & 0o777).toBe(0o600)
    expect(statSync(root).mode & 0o777).toBe(0o700)
  })

  it('T-U-23.2.04 is the same after a restart (a fresh module reads the stored id)', async () => {
    const first = ensureServerId(root)
    vi.resetModules()
    const again = await import('./serverIdentity')
    expect(again.ensureServerId(root)).toBe(first)
    // And a later start never draws a new one.
    const random = vi.fn(() => Buffer.alloc(10, 7))
    expect(again.ensureServerId(root, random)).toBe(first)
    expect(random).not.toHaveBeenCalled()
  })

  it('T-U-23.2.04 is the same after a release change: the id is all the file holds, nothing release-specific', async () => {
    // Written by an earlier release, as it left it.
    ensureServerId(root)
    const stored = readFileSync(path.join(root, SERVER_ID_FILE), 'utf8')
    vi.resetModules()
    vi.doMock('../../runtime/version', () => ({ RUNTIME_VERSION: '99.0.0' }))
    const later = await import('./serverIdentity')
    expect(later.ensureServerId(root)).toBe(stored.trim())
    expect(readFileSync(path.join(root, SERVER_ID_FILE), 'utf8')).toBe(stored)
    vi.doUnmock('../../runtime/version')
  })

  it('two servers draw different ids', () => {
    const other = path.join(path.dirname(root), 'other-serve')
    expect(ensureServerId(root)).not.toBe(ensureServerId(other))
  })

  it('an unreadable or damaged file is replaced by a fresh id (a half-written id is never used)', () => {
    const file = path.join(root, SERVER_ID_FILE)
    ensureServerId(root)
    writeFileSync(file, 'not an id\n')
    const replaced = ensureServerId(root, () => Buffer.from('00112233445566778899', 'hex'))
    expect(replaced).toBe('00112233445566778899')
    expect(readFileSync(file, 'utf8')).toBe('00112233445566778899\n')
  })

  it('ids are 20 hex digits, short enough for the socket name', () => {
    expect(newServerId()).toMatch(/^[0-9a-f]{20}$/)
    expect(newServerId(() => Buffer.alloc(10, 255))).toBe('ffffffffffffffffffff')
  })
})
