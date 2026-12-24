// T-I-23.2.20 — an old SSH-started back end for the same folder is ended when
// the server app opens it (Always-On Server REQ-016 AC4). Real processes, real
// `ps`: each "old back end" is this test's own `node …/runtime.cjs --root <folder>
// --id srv_…`, its program under a temporary program root of the test's own.
// Only the one for the folder AND under the root is ended; one for another
// folder, one with the same folder but a program outside the root, and one for
// the folder with an id that isn't a connecting computer's are left running.
// Nothing outside the test's temporary folders is ever matched (the root is
// required, and `staleBackEndRoot` is null under test unless a test sets it).
// Test Plan: always-on-server §4.4.2
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  STALE_BACK_END_ROOT_VARIABLE, endStaleBackEnds, findStaleBackEnds, listProcesses, parseBackEndArgs, staleBackEndRoot,
} from './staleBackEnd'

const PROGRAM = 'setInterval(() => {}, 1000)\n'

let base = ''
let programRoot = ''
let outsideRoot = ''
let folder = ''
let otherFolder = ''
const children: ChildProcess[] = []

async function program(root: string): Promise<string> {
  const dir = path.join(root, '0.9.0', 'darwin-arm64')
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, 'runtime.cjs')
  await fs.writeFile(file, PROGRAM)
  return file
}

function backEnd(programFile: string, root: string, id: string): ChildProcess {
  const child = spawn(process.execPath, [programFile, '--root', root, '--id', id], { stdio: 'ignore' })
  children.push(child)
  return child
}

function running(child: ChildProcess): boolean {
  if (child.exitCode !== null || child.signalCode !== null) return false
  try { process.kill(child.pid!, 0); return true } catch { return false }
}

async function waitListed(pids: number[]): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const listed = new Set((await listProcesses()).map(p => p.pid))
    if (pids.every(pid => listed.has(pid))) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'stale-back-end-')))
  programRoot = path.join(base, 'home', 'runtime')
  outsideRoot = path.join(base, 'elsewhere', 'runtime')
  folder = path.join(base, 'work folder')
  otherFolder = path.join(base, 'other')
  await fs.mkdir(folder, { recursive: true })
  await fs.mkdir(otherFolder, { recursive: true })
})

afterAll(async () => {
  for (const child of children) if (running(child)) child.kill('SIGKILL')
  await fs.rm(base, { recursive: true, force: true })
})

describe('T-I-23.2.20 an old back end for the same folder is ended', () => {
  it('ends the old back end for the folder; leaves another folder\'s, one outside the root and the app\'s own', async () => {
    const inside = await program(programRoot)
    const outside = await program(outsideRoot)
    const stale = backEnd(inside, folder, 'srv_0123456789')
    const otherFolderBackEnd = backEnd(inside, otherFolder, 'srv_abcdef0123')
    const outsideBackEnd = backEnd(outside, folder, 'srv_0123456789')
    const ownBackEnd = backEnd(inside, folder, 'local')
    await waitListed([stale, otherFolderBackEnd, outsideBackEnd, ownBackEnd].map(c => c.pid!))

    const ended = await endStaleBackEnds({ folder, programRoot, graceMs: 3_000 })

    expect(ended).toStrictEqual([stale.pid])
    await expect.poll(() => running(stale)).toBe(false)
    expect(running(otherFolderBackEnd)).toBe(true)
    expect(running(outsideBackEnd)).toBe(true)
    expect(running(ownBackEnd)).toBe(true)
  })

  it('nothing to end: no process is signalled', async () => {
    const signalled: number[] = []
    const ended = await endStaleBackEnds({
      folder: path.join(base, 'never-opened'),
      programRoot,
      kill: pid => { signalled.push(pid) },
    })
    expect(ended).toStrictEqual([])
    expect(signalled).toStrictEqual([])
  })

  it('one that ignores SIGTERM is killed after the grace', async () => {
    const signals: Array<[number, string]> = []
    let alive = true
    const ended = await endStaleBackEnds({
      folder,
      programRoot,
      list: async () => [{ pid: 4242, args: `/x/node ${programRoot}/0.9.0/darwin-arm64/runtime.cjs --root ${folder} --id srv_abc` }],
      kill: (pid, signal) => { signals.push([pid, signal]); if (signal === 'SIGKILL') alive = false },
      isAlive: () => alive,
      graceMs: 100,
    })
    expect(ended).toStrictEqual([4242])
    expect(signals).toStrictEqual([[4242, 'SIGTERM'], [4242, 'SIGKILL']])
  })

  it('the matching is by program root, folder and id together, never by name', () => {
    const line = (root: string, f: string, id: string) => ({ pid: 500, args: `${root}/1/p/runtime/bin/node ${root}/1/p/runtime.cjs --root ${f} --id ${id} --idle-suspend` })
    const scope = { folder, programRoot }
    expect(findStaleBackEnds([line(programRoot, folder, 'srv_a1')], scope)).toStrictEqual([500])
    expect(findStaleBackEnds([line(outsideRoot, folder, 'srv_a1')], scope)).toStrictEqual([])
    expect(findStaleBackEnds([line(programRoot, otherFolder, 'srv_a1')], scope)).toStrictEqual([])
    expect(findStaleBackEnds([line(programRoot, folder, 'local')], scope)).toStrictEqual([])
    expect(findStaleBackEnds([line(programRoot, folder, 'srv_a1')], { ...scope, ownPids: [500] })).toStrictEqual([])
    // A process named like a back end but not running one under the root.
    expect(findStaleBackEnds([{ pid: 501, args: `cooperate-runtime --root ${folder} --id srv_a1` }], scope)).toStrictEqual([])
    // A program root that is only a prefix of another folder's name.
    expect(findStaleBackEnds([line(`${programRoot}-old`, folder, 'srv_a1')], scope)).toStrictEqual([])
  })

  it('parses a command line whose paths contain spaces', () => {
    expect(parseBackEndArgs('/a b/node /a b/runtime.cjs --root /my folder/x --id srv_9 --idle-suspend'))
      .toStrictEqual({ program: '/a b/runtime.cjs', root: '/my folder/x', id: 'srv_9' })
    expect(parseBackEndArgs('/usr/bin/node /x/other.cjs --root /f --id srv_9')).toBeNull()
    expect(parseBackEndArgs('/usr/bin/vim --root /f')).toBeNull()
  })

  it('under test only a root the test sets is looked at; the real one never', () => {
    expect(staleBackEndRoot({ VITEST: 'true' }, '/Users/someone')).toBeNull()
    expect(staleBackEndRoot({ CATE_E2E: '1' }, '/Users/someone')).toBeNull()
    expect(staleBackEndRoot({ VITEST: 'true', [STALE_BACK_END_ROOT_VARIABLE]: '/tmp/x/runtime' }, '/Users/someone')).toBe('/tmp/x/runtime')
    expect(staleBackEndRoot({}, '/Users/someone')).toBe(path.join('/Users/someone', '.cooperate', 'runtime'))
  })
})
