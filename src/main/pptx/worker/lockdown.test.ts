// PPTX Presentations REQ-002, INV-03, INV-06: the deck worker's file, process and network lockdown.
// Test Plan §4.1.2 (T-U-076). Fake module objects: locking the real node:fs here would
// lock the test runner. The real worker is covered end to end by T-E-014.
import { describe, expect, it } from 'vitest'
import { insideRoot, lockDown, LOCKED_MESSAGE } from './lockdown'

function fakes() {
  class Stats {}
  const realpathSync = Object.assign((path: string) => `real:${path}`, { native: (path: string) => `native:${path}` })
  const fs: Record<string, unknown> = { readFileSync: (path: string) => `bytes of ${path}`, writeFileSync: () => undefined, realpathSync, createReadStream: () => 'stream', Stats, constants: { F_OK: 0 }, promises: {} }
  const fsPromises: Record<string, unknown> = { readFile: async (path: string) => `bytes of ${path}`, writeFile: async () => undefined, open: async () => 'handle' }
  const childProcess: Record<string, unknown> = { spawn: () => 'child', execSync: () => 'out', ChildProcess: class {} }
  const https: Record<string, unknown> = { request: () => 'req', get: () => 'req' }
  const global: { fetch?: unknown } = { fetch: async () => 'network' }
  lockDown({ fs, fsPromises, others: { child_process: childProcess, https }, global, readableRoot: '/app/dist' })
  return { fs, fsPromises, childProcess, https, global, Stats }
}

describe('deck worker lockdown (REQ-002)', () => {
  it('T-U-076 file reads and writes, processes, the network and fetch refuse with the readImage hint; classes are left alone', async () => {
    const { fs, fsPromises, childProcess, https, global, Stats } = fakes()
    expect(() => (fs.readFileSync as (p: string) => unknown)('/Users/me/secret.txt')).toThrow(LOCKED_MESSAGE)
    expect(() => (fs.writeFileSync as (p: string) => unknown)('/app/dist/x.js')).toThrow('fs.writeFileSync is not available')
    expect(() => (fs.createReadStream as () => unknown)()).toThrow(LOCKED_MESSAGE)
    await expect((fsPromises.readFile as (p: string) => Promise<unknown>)('/etc/hosts')).rejects.toThrow('fs.readFile is not available')
    await expect((fsPromises.writeFile as () => Promise<unknown>)()).rejects.toMatchObject({ code: 'pptx/script-error' })
    await expect((fsPromises.open as () => Promise<unknown>)()).rejects.toThrow(LOCKED_MESSAGE)
    expect(() => (childProcess.spawn as () => unknown)()).toThrow('child_process.spawn is not available')
    expect(() => (childProcess.execSync as () => unknown)()).toThrow(LOCKED_MESSAGE)
    expect(() => (https.request as () => unknown)()).toThrow('https.request is not available')
    await expect((global.fetch as () => Promise<unknown>)()).rejects.toThrow('fetch is not available')
    expect(fs.Stats).toBe(Stats)
    expect(fs.constants).toStrictEqual({ F_OK: 0 })
  })

  it('T-U-076 reads inside the app\'s own code folder stay open, so the library can load its parts; writes there do not', async () => {
    const { fs, fsPromises } = fakes()
    expect((fs.readFileSync as (p: string) => unknown)('/app/dist/main/chunks/opentype.js')).toBe('bytes of /app/dist/main/chunks/opentype.js')
    expect((fs.realpathSync as (p: string) => unknown)('/app/dist/main/chunks/opentype.js')).toBe('real:/app/dist/main/chunks/opentype.js')
    expect(((fs.realpathSync as unknown as { native: (p: string) => unknown }).native)('/app/dist/main/x.js')).toBe('native:/app/dist/main/x.js')
    await expect((fsPromises.readFile as (p: string) => Promise<unknown>)('/app/dist/main/x.js')).resolves.toBe('bytes of /app/dist/main/x.js')
    expect(() => ((fs.realpathSync as unknown as { native: (p: string) => unknown }).native)('/Users/me/x')).toThrow(LOCKED_MESSAGE)
    expect(() => (fs.writeFileSync as (p: string) => unknown)('/app/dist/main/x.js')).toThrow(LOCKED_MESSAGE)
  })

  it('T-U-076 opening a file in the code folder works only to read: write, create, truncate and append flags are refused', async () => {
    const opened: unknown[] = []
    const fs: Record<string, unknown> = { openSync: (...args: unknown[]) => { opened.push(args); return 7 }, promises: {} }
    const fsPromises: Record<string, unknown> = { open: async (...args: unknown[]) => { opened.push(args); return 'handle' } }
    lockDown({ fs, fsPromises, others: {}, global: {}, readableRoot: '/app/dist' })
    const openSync = fs.openSync as (...args: unknown[]) => unknown
    const open = fsPromises.open as (...args: unknown[]) => Promise<unknown>
    expect(openSync('/app/dist/main/a.js')).toBe(7)
    expect(openSync('/app/dist/main/a.js', 'r')).toBe(7)
    expect(openSync('/app/dist/main/a.js', 0)).toBe(7)
    await expect(open('/app/dist/main/a.js', 'r')).resolves.toBe('handle')
    for (const flags of ['w', 'w+', 'a', 'r+', 'wx', 'as', 1, 2, 0o1000, 0x200, 0x400]) {
      expect(() => openSync('/app/dist/main/a.js', flags), String(flags)).toThrow(LOCKED_MESSAGE)
      await expect(open('/app/dist/main/a.js', flags), String(flags)).rejects.toThrow(LOCKED_MESSAGE)
    }
    expect(() => openSync('/Users/me/secret.txt', 'r')).toThrow(LOCKED_MESSAGE)
    expect(opened).toHaveLength(4)
  })

  it('T-U-076 reading a file in the code folder with a write flag in its options is refused', async () => {
    const calls: unknown[] = []
    const fs: Record<string, unknown> = { readFileSync: (...args: unknown[]) => { calls.push(args); return 'x' }, readFile: (...args: unknown[]) => { calls.push(args) }, promises: {} }
    const fsPromises: Record<string, unknown> = { readFile: async (...args: unknown[]) => { calls.push(args); return 'x' } }
    lockDown({ fs, fsPromises, others: {}, global: {}, readableRoot: '/app/dist' })
    const file = '/app/dist/main/a.js'
    const readFileSync = fs.readFileSync as (...args: unknown[]) => unknown
    const readFile = fs.readFile as (...args: unknown[]) => unknown
    const readFileP = fsPromises.readFile as (...args: unknown[]) => Promise<unknown>
    for (const flag of ['w', 'a', 'r+']) {
      expect(() => readFileSync(file, { flag }), flag).toThrow(LOCKED_MESSAGE)
      expect(() => readFile(file, { flag }, () => {}), flag).toThrow(LOCKED_MESSAGE)
      await expect(readFileP(file, { flag }), flag).rejects.toThrow(LOCKED_MESSAGE)
    }
    expect(calls).toHaveLength(0)
    readFileSync(file)
    readFileSync(file, 'utf8')
    readFileSync(file, { encoding: 'utf8' })
    readFileSync(file, { flag: 'r' })
    readFile(file, () => {})
    await readFileP(file, { encoding: 'utf8', flag: 'r' })
    expect(calls).toHaveLength(6)
  })

  it('T-U-076 a path that only looks inside the code folder is not', () => {
    expect(insideRoot('/app/dist', ['/app/dist/main/a.js'])).toBe(true)
    expect(insideRoot('/app/dist', ['/app/dist-evil/a.js'])).toBe(false)
    expect(insideRoot('/app/dist', ['/app/dist/../secret'])).toBe(false)
    expect(insideRoot('/app/dist', [new URL('file:///app/dist/main/a.js')])).toBe(true)
    expect(insideRoot('/app/dist', [3])).toBe(false)
    expect(insideRoot(undefined, ['/app/dist/a.js'])).toBe(false)
  })
})
