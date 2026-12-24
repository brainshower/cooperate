// Test Plan: optimization-capture §4.1.8
import { fork, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { expect, test } from 'vitest'
import { journalRunFiles, findCrashedRuns, liveMarker } from './runRecovery'

function ask(child: ChildProcess, command: 'record' | 'clear' | 'stop' | 'status'): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const receive = (response: unknown) => { off(); resolve(response) }
    const close = () => { off(); reject(new Error('Synthetic writer exited before replying')) }
    const off = () => { child.off('message', receive); child.off('exit', close) }
    child.once('message', receive)
    child.once('exit', close)
    child.send(command, error => { if (error) { off(); reject(error) } })
  })
}

test('T-I-24.1.04 keeps sibling runs and markers live across indexing, retention, Clear and recovery in separate processes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-sharing-'))
  const journal = path.join(root, 'journal')
  const entry = path.join(root, 'writer.cjs')
  const now = Date.parse('2026-12-12T02:30:00.000Z')
  const children: ChildProcess[] = []
  async function listRuns() {
    const runs = []
    for await (const entry of journalRunFiles(journal)) runs.push(entry)
    return runs
  }

  async function writer(name: string, utcOffset: number, cap: number) {
    const profile = path.join(root, name)
    await mkdir(profile)
    const child = fork(entry, [profile, journal, String(now), String(utcOffset), String(cap)], {
      env: { ...process.env, CATE_E2E_JOURNAL_ROOT: root },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    children.push(child)
    await expect(ask(child, 'status')).resolves.toBe('recording')
    return child
  }
  try {
    await mkdir(journal)
    await build({
      entryPoints: [fileURLToPath(new URL('./journalSharing.fixture.ts', import.meta.url))],
      bundle: true, platform: 'node', format: 'cjs', outfile: entry,
      plugins: [{
        name: 'journal-text-assets',
        setup(plugin) {
          plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'journal-text' }))
          plugin.onLoad({ filter: /.*/, namespace: 'journal-text' }, async args => ({ loader: 'text', contents: await readFile(args.path, 'utf8') }))
        },
      }],
    })
    const first = await writer('first', -180, 5_000_000_000)
    await expect(ask(first, 'record')).resolves.toBe(true)
    const [original] = await listRuns()
    const prior = await readFile(original.file, 'utf8')
    const marker = liveMarker(journal, original.run)
    expect((await stat(marker)).mtimeMs).toBe(now)

    const second = await writer('second', 0, 1)
    await expect(ask(second, 'record')).resolves.toBe(true)
    const files = await listRuns()
    expect(files.map(file => file.day)).toStrictEqual(['2026-12-11', '2026-12-12'])
    expect(new Set(files.map(file => file.run)).size).toBe(2)
    await expect(findCrashedRuns(journal, now)).resolves.toStrictEqual([])
    await expect(ask(second, 'clear')).resolves.toStrictEqual([])
    await expect(readFile(original.file, 'utf8')).resolves.toBe(prior)
    expect((await stat(marker)).mtimeMs).toBe(now)
    await expect((readFile(path.join(journal, 'index', 'runs.jsonl'), 'utf8'))).resolves.toContain(original.run)
    await expect(ask(first, 'stop')).resolves.toBe('off')
    await expect(ask(second, 'stop')).resolves.toBe('off')
    await expect(readdir(path.join(journal, 'index', 'live'))).resolves.toStrictEqual([])
  } finally {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const stopped = new Promise(resolve => child.once('exit', resolve))
      child.kill()
      await stopped
    }))
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)
