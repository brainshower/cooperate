// Phase 20 (CoOperate Rename), REQ-024 / INV-05. Test Plan: cooperate-rename
// Real folders under a temporary root; a real child process for "in use".
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanupLocalRuntimes, listProcessCommands } from './localRuntimeCleanup'

let base: string
let root: string
const children: ChildProcess[] = []

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'runtime-cleanup-'))
  root = path.join(base, 'runtime')
  mkdirSync(root)
})
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  try { chmodSync(path.join(root, '2.0.0'), 0o755) } catch { /* only some cases lock it */ }
  rmSync(base, { recursive: true, force: true })
})

/** A minimal install folder: runtime/bin/node and runtime.cjs. */
function install(relative: string): string {
  const dir = path.join(root, relative)
  mkdirSync(path.join(dir, 'runtime', 'bin'), { recursive: true })
  writeFileSync(path.join(dir, 'runtime', 'bin', 'node'), '')
  writeFileSync(path.join(dir, 'runtime.cjs'), '')
  return dir
}

const tree = () => readdirSync(root).flatMap((v) => readdirSync(path.join(root, v)).map((e) => `${v}/${e}`)).sort()
const nothingRunning = { listProcesses: async () => [] as string[], isPidAlive: () => false }

describe('local runtime cleanup', () => {
  it('T-U-20.1.46 only the current install remains: other builds and old versions are removed', async () => {
    const current = install('2.0.0/darwin-arm64-aaaa')
    install('2.0.0/darwin-arm64-bbbb')
    install('2.0.0/linux-x64-cccc')
    install('1.9.0/darwin-arm64-dddd')
    const result = await cleanupLocalRuntimes(root, current, nothingRunning)
    expect(tree()).toStrictEqual(['2.0.0/darwin-arm64-aaaa'])
    expect(readdirSync(root)).toStrictEqual(['2.0.0'])
    expect(result.removed).toContain(path.join(root, '1.9.0'))
    expect(existsSync(path.join(current, 'runtime', 'bin', 'node'))).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('T-U-20.1.47 an install a real process executes from is kept, and removed once the process exits', async () => {
    const current = install('2.0.0/darwin-arm64-aaaa')
    const other = install('1.9.0/darwin-arm64-dddd')
    // A script inside the install, run by node: its command line names the install. (A copy of a
    // system binary such as /bin/sleep is killed by macOS code signing within seconds.)
    const sleeper = path.join(other, 'runtime', 'bin', 'hold.mjs')
    writeFileSync(sleeper, 'setTimeout(() => {}, 30_000)\n')
    const child = spawn(process.execPath, [sleeper], { stdio: 'ignore' })
    children.push(child)
    await vi.waitFor(async () => expect((await listProcessCommands())!.some((c) => c.includes(sleeper))).toBe(true), { timeout: 5000 })

    await cleanupLocalRuntimes(root, current)
    expect(existsSync(other)).toBe(true)

    child.kill('SIGKILL')
    await new Promise((resolve) => child.once('exit', resolve))
    await vi.waitFor(async () => expect((await listProcessCommands())!.some((c) => c.includes(sleeper))).toBe(false), { timeout: 5000 })
    await cleanupLocalRuntimes(root, current)
    expect(existsSync(other)).toBe(false)
  })

  it('T-U-20.1.48 staging and retired folders of dead pids are removed; a live pid\'s are kept', async () => {
    const current = install('2.0.0/darwin-arm64-aaaa')
    mkdirSync(path.join(root, '2.0.0', 'darwin-arm64-aaaa.staging-111'))
    mkdirSync(path.join(root, '2.0.0', 'darwin-arm64-aaaa.retired-111'))
    mkdirSync(path.join(root, '2.0.0', `darwin-arm64-aaaa.staging-${process.pid}`))
    await cleanupLocalRuntimes(root, current, { listProcesses: async () => [], isPidAlive: (pid) => pid === process.pid })
    expect(tree()).toStrictEqual(['2.0.0/darwin-arm64-aaaa', `2.0.0/darwin-arm64-aaaa.staging-${process.pid}`])
  })

  it('T-U-20.1.48 the real pid check: this process is alive, an unused pid is not', async () => {
    const { pidIsAlive } = await import('./localRuntimeCleanup')
    expect(pidIsAlive(process.pid)).toBe(true)
    expect(pidIsAlive(2 ** 22 + 12345)).toBe(false)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-20.1.50 a folder that cannot be removed is skipped with one warning, and the rest still goes', async () => {
    const current = install('2.0.0/darwin-arm64-aaaa')
    const locked = install('2.0.0/darwin-arm64-bbbb')
    install('1.9.0/darwin-arm64-dddd')
    chmodSync(path.join(root, '2.0.0'), 0o555) // read-only parent: its entries can't be removed
    const warn = vi.fn()
    const result = await cleanupLocalRuntimes(root, current, { ...nothingRunning, warn })
    chmodSync(path.join(root, '2.0.0'), 0o755)
    expect(existsSync(locked)).toBe(true)
    expect(existsSync(path.join(root, '1.9.0'))).toBe(false)
    expect(result.failed).toStrictEqual([locked])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('T-U-20.1.46 nothing outside the root is touched, symlinks are not followed, files are left', async () => {
    const current = install('2.0.0/darwin-arm64-aaaa')
    const outside = path.join(base, 'outside')
    mkdirSync(path.join(outside, 'keep'), { recursive: true })
    symlinkSync(outside, path.join(root, '2.0.0', 'link-to-outside'))
    writeFileSync(path.join(root, '2.0.0', 'note.txt'), 'x')
    await cleanupLocalRuntimes(root, current, nothingRunning)
    expect(existsSync(path.join(outside, 'keep'))).toBe(true)
    expect(tree()).toStrictEqual(['2.0.0/darwin-arm64-aaaa', '2.0.0/link-to-outside', '2.0.0/note.txt'])
  })

  it('T-U-20.1.46 keeps everything when the process list cannot be read, or the current install is not in the root', async () => {
    const current = install('2.0.0/darwin-arm64-aaaa')
    const other = install('1.9.0/darwin-arm64-dddd')
    const warn = vi.fn()
    await cleanupLocalRuntimes(root, current, { listProcesses: async () => null, isPidAlive: () => false, warn })
    expect(existsSync(other)).toBe(true)
    await cleanupLocalRuntimes(root, path.join(base, 'elsewhere', 'v', 'x'), { ...nothingRunning, warn })
    expect(existsSync(other)).toBe(true)
    expect(warn).toHaveBeenCalledTimes(2)
  })
})
