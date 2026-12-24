// Output is streamed (Research §6.8 item 8): a slow reader never makes the tool hold the
// output whole. Writes are at most about 64 KB and wait for 'drain'.
// Test Plan: optimization-capture §4.7.1
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Writable } from 'node:stream'
import { main } from './harness-journal.mjs'
import { HERE, ROOTS, run, TZ } from './harnessJournalTestCommands.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

process.env.TZ = TZ // the in-process run must use the same zone as run()

test('T-I-24.2.04 HTML and Markdown to a slow pipe: bounded buffering, same bytes', async () => {
  const cwd = process.cwd()
  process.chdir(HERE)
  try {
    for (const format of ['html', 'md']) {
      const args = ['show', 'fixtures/server', 'fixtures/laptop', ...ROOTS, '--format', format]
      const chunks = []
      let maxPending = 0, waits = 0
      const slow = new Writable({ highWaterMark: 1024, write(c, _e, cb) { chunks.push(c); setTimeout(cb, 2) } })
      const write = slow.write.bind(slow)
      slow.write = (c) => { const ok = write(c); maxPending = Math.max(maxPending, slow.writableLength); if (!ok) waits++; return ok }
      const stderr = new Writable({ write(_c, _e, cb) { cb() } })
      const code = await main(args, { stdout: slow, stderr, env: { JOURNAL_NOW: '2026-12-12 12:00' }, argv1: 'journal.mjs' })
      await new Promise((r) => slow.end(r))
      assert.equal(code, 0)
      const out = Buffer.concat(chunks).toString('utf8')
      assert.ok(out.length > 100000, `${format}: ${out.length} bytes`)
      assert.ok(waits >= 2, `${format}: waited for drain ${waits} times`)
      assert.ok(maxPending < 80 * 1024, `${format}: at most ${maxPending} bytes waiting`)
      assert.equal(out, run(args).stdout, `${format}: the same bytes as an ordinary run`)
    }
  } finally { process.chdir(cwd) }
})

const quiet = () => ({ write: () => true, once() {} })
const inRuns = (file) => String(file).split(path.sep).includes('runs')

test('T-I-24.2.04 with --by session --out, each session\'s file is complete on disk before the next one is started', async () => {
  const cwd = process.cwd()
  process.chdir(HERE)
  const out = makeTestTemp('journal-chunks-')
  try {
    for (const format of ['md', 'html']) {
      const dir = path.join(out, format)
      const started = [] // file names in the order they were started
      const seenThen = new Map() // file → { earlier file → its bytes on disk when this one started }
      const writer = {
        ...fs,
        writeFileSync(file, ...rest) {
          file = String(file)
          if (file.startsWith(dir) && !started.includes(file)) {
            seenThen.set(file, new Map(started.map((f) => [f, fs.readFileSync(f, 'utf8')])))
            started.push(file)
          }
          return fs.writeFileSync(file, ...rest)
        },
      }
      const code = await main(['show', 'fixtures/server', 'fixtures/laptop', ...ROOTS, '--by', 'session', '--out', dir, '--format', format], { stdout: quiet(), stderr: quiet(), fs: writer, env: { JOURNAL_NOW: '2026-12-12 12:00' }, prog: ['journal'] })
      assert.equal(code, 0)
      assert.ok(started.length >= 5, `${format}: ${started.length} files`)
      for (const [file, earlier] of seenThen) {
        for (const [f, bytes] of earlier) assert.equal(bytes, fs.readFileSync(f, 'utf8'), `${format}: ${path.basename(f)} was complete when ${path.basename(file)} was started`)
      }
      if (format === 'html') for (const f of started) assert.match(fs.readFileSync(f, 'utf8'), /<\/html>\n$/)
    }
  } finally { process.chdir(cwd); fs.rmSync(out, { recursive: true, force: true }) }
})

test('T-I-24.2.04 run files are read line by line: a guard records no whole-file read of runs/', async () => {
  const cwd = process.cwd()
  process.chdir(HERE)
  try {
    const whole = [], opened = new Set()
    const guarded = {
      ...fs,
      readFileSync(file, ...rest) { if (inRuns(file)) whole.push(String(file)); return fs.readFileSync(file, ...rest) },
      openSync(file, ...rest) { if (inRuns(file)) opened.add(String(file)); return fs.openSync(file, ...rest) },
      createReadStream(file, ...rest) { if (inRuns(file)) whole.push(String(file)); return fs.createReadStream(file, ...rest) },
    }
    for (const args of [['show'], ['summary'], ['findings'], ['show', '--format', 'jsonl'], ['show', '--format', 'html']]) {
      const code = await main([...args, 'fixtures/server', 'fixtures/laptop', ...ROOTS], { stdout: quiet(), stderr: quiet(), fs: guarded, env: { JOURNAL_NOW: '2026-12-12 12:00' }, prog: ['journal'] })
      assert.equal(code, 0, args.join(' '))
    }
    assert.deepEqual(whole, [])
    assert.ok(opened.size >= 5, `${opened.size} run files opened`)
    // Prove-fail: the guard does see a whole-file read.
    guarded.readFileSync(path.join(HERE, 'fixtures/laptop/runs', fs.readdirSync(path.join(HERE, 'fixtures/laptop/runs'))[0], fs.readdirSync(path.join(HERE, 'fixtures/laptop/runs', fs.readdirSync(path.join(HERE, 'fixtures/laptop/runs'))[0]))[0]))
    assert.equal(whole.length, 1)
  } finally { process.chdir(cwd) }
})
