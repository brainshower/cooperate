// Test Plans: optimization-capture §4.1.11, journal-improvements §3.1
import { expect, test } from 'vitest'
import { makeJournalEvent, type JournalInput } from './envelope'
import { JournalFloodCounter, journalFingerprint } from './fingerprint'
import { JournalTimeline } from './timeline'

const timeline = new JournalTimeline()
const event = (input: JournalInput, mono?: number) => {
  const made = makeJournalEvent(timeline.stamp(), input, value => value)
  if (mono !== undefined) made.mono = mono
  made.fp = journalFingerprint(made)
  return made
}
const logError = (message: string, mono?: number) => event({ kind: 'log.error', data: { message } }, mono)

test('T-U-24.1.15 builds log fingerprints from the message template, never from ids, numbers, paths or quoted values', () => {
  const first = logError('[fs] readDir failed: no runtime for ws_01A260F8120074458F6D035124 at /home/synthetic/a.txt (attempt 3)')
  const second = logError('[fs] readDir failed: no runtime for ws_01A260F8120074458F6D035999 at /home/synthetic/b.txt (attempt 7)')
  const other = logError('[export] Export failed: "synthetic.pdf" could not be written')
  expect(first.fp).toBe('log.error:fs-readDir-failed-no-runtime-for')
  expect(second.fp).toBe(first.fp)
  expect(other.fp).toBe('log.error:export-Export-failed-could-not-be')
  expect(other.fp).not.toBe(first.fp)
  expect(event({ kind: 'log.warn', data: { message: '[browser] Blocked guest navigation to https://example.test/one?x=1' } }).fp)
    .toBe(event({ kind: 'log.warn', data: { message: '[browser] Blocked guest navigation to https://other.test/two' } }).fp)
  // Only the head of the first line counts, so a cut tail or stack cannot split one problem.
  expect(logError('[fs] readDir failed: no runtime for x\nstack frame one').fp).toBe(logError('[fs] readDir failed: no runtime for y').fp)
  expect(logError('12345 ~/x/y "quoted"').fp).toBe('log.error:unspecified')
})

test('T-U-24.1.15 fingerprints unhandled errors by where, error name and message template', () => {
  const unhandled = (where: 'main' | 'renderer', message: string, name = 'TypeError') =>
    event({ kind: 'app.unhandled', data: { where, message, stack: `${name}: ${message}\n    at synthetic (/x.js:1:1)` } }).fp
  expect(unhandled('main', 'Cannot read properties of undefined (reading 1)'))
    .toBe('app.unhandled:main:TypeError:Cannot-read-properties-of-undefined-reading')
  expect(unhandled('main', 'Cannot read properties of undefined (reading 2)')).toBe(unhandled('main', 'Cannot read properties of undefined (reading 1)'))
  expect(unhandled('renderer', 'Cannot read properties of undefined (reading 1)')).not.toBe(unhandled('main', 'Cannot read properties of undefined (reading 1)'))
  expect(unhandled('main', 'Synthetic other failure', 'RangeError')).toBe('app.unhandled:main:RangeError:Synthetic-other-failure')
})

test('T-U-24.1.15 a shell failure carries its exit code and an aborted call carries none', () => {
  const shell = (code: string) => event({
    kind: 'agent.tool.error', data: { tool: 'bash', code, error: { code }, errorLevel: 'process_exit', message: 'Synthetic failure', ms: 5 }
  }).fp
  expect(shell('exit-1')).toBe('agent.tool.error:bash:exit-1')
  expect(shell('exit-127')).toBe('agent.tool.error:bash:exit-127')
  expect(shell('exit-2')).not.toBe(shell('exit-1'))
  expect(event({ kind: 'agent.tool.call', data: { tool: 'bash', ms: 5, shell: { outcome: 'aborted' } } }).fp).toBeUndefined()
})

test('T-U-24.1.15 2,719 copies of one log line in 10 s give 20 lines then one summary with repeats', () => {
  const counter = new JournalFloodCounter()
  let written = 0
  for (let i = 0; i < 2719; i++) if (counter.take(logError(`[fs] readDir failed for request ${i}`, i * 3))) written++
  expect(written).toBe(20)
  expect(counter.drain(9999)).toStrictEqual([])
  expect(counter.drain(10_000)).toStrictEqual([expect.objectContaining({ data: expect.objectContaining({ repeats: 2699 }) })])
})

test('T-U-24.1.15 a sustained flood writes the first 20 lines and then one summary per 10 s until it stops', () => {
  const counter = new JournalFloodCounter()
  const lines: number[] = []
  // 600 identical events over 60 s, draining once a second as the writer does.
  for (let ms = 0, i = 0; ms <= 70_000; ms += 100) {
    if (ms < 60_000) { if (counter.take(logError('[fs] synthetic flood', ms))) lines.push(i); i++ }
    if (ms % 1000 === 0) for (const summary of counter.drain(ms)) lines.push(-(summary.data?.repeats as number))
  }
  const summaries = lines.filter(n => n < 0)
  expect(lines.filter(n => n >= 0)).toHaveLength(20)
  expect(summaries).toHaveLength(6)
  expect(summaries.reduce((sum, n) => sum - n, 0)).toBe(580)
  // After 10 quiet seconds the flood is over and the next copy is written again.
  expect(counter.take(logError('[fs] synthetic flood', 90_000))).toBe(true)
})

test('T-U-24.1.15 a flood of one problem does not suppress another, and a slow repeat never floods', () => {
  const counter = new JournalFloodCounter()
  for (let i = 0; i < 50; i++) counter.take(logError(`[fs] readDir failed ${i}`, i))
  expect(counter.take(logError('[export] Export failed', 60))).toBe(true)
  const slow = new JournalFloodCounter()
  for (let i = 0; i < 40; i++) {
    expect(slow.take(logError('[fs] slow repeat', i * 1000))).toBe(true)
    slow.drain(i * 1000)
  }
})

test('T-U-24.1.15 a tag outside the schema list is refused', () => {
  const tagged = makeJournalEvent(timeline.stamp(), {
    kind: 'log.error', data: { message: 'x' }, tags: ['slow', 'not-a-tag' as 'slow']
  }, value => value)
  expect(tagged.tags).toStrictEqual(['slow'])
})

test('T-U-24.1.15 keeps IPC channel namespaces distinct without including file paths', () => {
  const failure = (channel: string) => event({ kind: 'app.ipc.fail', data: { channel, error: 'missing' } }).fp
  expect(failure('example:read')).toBe('app.ipc.fail:example:read')
  expect(failure('example:open')).toBe('app.ipc.fail:example:open')
  expect(failure('/tmp/private')).toBe('app.ipc.fail:unspecified')
})

test('T-U-24.3.07 every stall of the main process has one fingerprint, whatever its length or channels', () => {
  const stall = (ms: number, channel: string) => event({ kind: 'app.stall', data: { ms, ipc: [{ channel, ms, running: true }], gcMs: 0, heapMb: 300, rssMb: 900 } })
  expect(stall(1200, 'synthetic:one')).toMatchObject({ level: 'warn', src: 'app', fp: 'app.stall:main-process' })
  expect(stall(2300, 'synthetic:two').fp).toBe('app.stall:main-process')
})

test('T-U-24.3.11 every page that stops answering has one fingerprint, whatever its site; page evidence has none', () => {
  expect(event({ kind: 'browser.unresponsive', data: { host: 'one.example' } })).toMatchObject({ level: 'warn', src: 'panel', fp: 'browser.unresponsive:page' })
  expect(event({ kind: 'browser.unresponsive', data: { host: 'two.example' } }).fp).toBe('browser.unresponsive:page')
  expect(event({ kind: 'browser.evidence', data: { flag: 'evt_01M9EA0HV2J7V3W5X8Y9Z0A1B2', host: 'one.example', console: [], requests: [], page: [] } }).fp).toBeUndefined()
})

test('T-U-24.3.14 a slow frame is fingerprinted by its process and longest script, without the bundle hash; none attributed reads unattributed', () => {
  const frame = (process: string, scripts: object[]) => event({ kind: 'app.slowframe', data: { process, frames: 2, totalMs: 600, longestMs: 400, scripts } })
  expect(frame('window', [{ file: 'src/renderer/synthetic/Board.tsx', fn: 'layoutCards', ms: 300 }, { file: 'src/renderer/other.ts', fn: 'other', ms: 20 }]))
    .toMatchObject({ level: 'warn', src: 'app', fp: 'app.slowframe:window:src.renderer.synthetic.Board.tsx:layoutCards' })
  // A build's bundle hash changes every build; the same function keeps one fingerprint.
  expect(frame('window', [{ file: 'dist/renderer/assets/index-CYDDHqBo.js', fn: 'paint', ms: 300 }]).fp).toBe('app.slowframe:window:dist.renderer.assets.index.js:paint')
  expect(frame('window', [{ file: 'dist/renderer/assets/index-Dr-GZXjs.js', fn: 'paint', ms: 300 }]).fp).toBe('app.slowframe:window:dist.renderer.assets.index.js:paint')
  expect(frame('main', []).fp).toBe('app.slowframe:main:unattributed')
  expect(frame('window', [{ file: 'src/renderer/a.ts', fn: '', ms: 300 }]).fp).toBe('app.slowframe:window:src.renderer.a.ts:anonymous')
  const odd = frame('window', [{ file: 'src/renderer/a b/c.ts', fn: 'get x [as y]', ms: 300 }]).fp!
  expect(odd).toMatch(/^[a-z0-9_.]+:[A-Za-z0-9_.:-]+$/)
})

test('T-U-24.3.15 a profile and a flag\'s lag evidence are evidence, not findings', () => {
  expect(event({ kind: 'app.profile', data: { process: 'main', trigger: 'repeat', ms: 10000, samples: 990, top: [] } }).fp).toBeUndefined()
  expect(event({ kind: 'perf.evidence', data: { flag: 'evt_01A260F8120074458F6D035852', frames: [], counters: [], perf: [] } }).fp).toBeUndefined()
})

test('T-U-24.3.16 a storm is one problem per kind of work and source; growth and a busy process per process type', () => {
  expect(event({ kind: 'app.storm', data: { what: 'ipc', name: 'synthetic:sync', count: 640, windowMs: 10000, process: 'main' } }))
    .toMatchObject({ level: 'warn', src: 'app', fp: 'app.storm:ipc:synthetic:sync' })
  expect(event({ kind: 'app.storm', data: { what: 'file', name: 'board card', count: 70, windowMs: 10000, process: 'main', repeats: 3 } }).fp).toBe('app.storm:file:board-card')
  expect(event({ kind: 'app.storm', data: { what: 'render', name: 'CanvasNode', count: 900, windowMs: 10000, process: 'window' } }).fp).toBe('app.storm:render:CanvasNode')
  expect(event({ kind: 'app.memory.growth', data: { process: 'window', fromMb: 300, toMb: 600, overMin: 120, samples: [] } }).fp).toBe('app.memory.growth:window')
  expect(event({ kind: 'app.cpu.busy', data: { process: 'extension', name: 'synthetic-extension', cpu: 99, ms: 30000 } }).fp).toBe('app.cpu.busy:extension')
  expect(event({ kind: 'app.perf', data: { procs: [], counts: { windows: 1, panels: {}, terminals: 0, chats: 0, agents: 0, workspaces: 1 } } }).fp).toBeUndefined()
})
