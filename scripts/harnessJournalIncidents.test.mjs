import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { HERE, run } from './harnessJournalTestCommands.mjs'
import { readJournals } from './harness-journal.mjs'

function fixture(name, events) {
  const root = path.join(HERE, name)
  const dir = path.join(root, 'runs', '2026-01-01')
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.join(root, 'index/live'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'run_demo.jsonl'), events.map(([kind, data, extra], i) =>
    JSON.stringify({ v: 1, run: 'run_demo', id: 'evt_' + i, seq: i, ts: new Date(1767225600000 + i).toISOString(),
      level: kind === 'user.abort' ? 'warn' : 'error', kind, data, msg: kind, fp: kind + ':unspecified', ...extra })).join('\n') + '\n')
  return root
}
function summary(root) {
  const result = run(['summary', root, '--format', 'jsonl'])
  expect(result.code, result.stderr).toBe(0)
  return JSON.parse(result.stdout)
}
test('app.unhandled and app.ipc.fail pair once, respecting channel and time', () => {
  const log = ['log.error', { message: 'Uncaught error: synthetic layout' }]
  const app = ['app.unhandled', { message: 'synthetic layout' }]
  const dir = fixture('pair', [log, app, app, log, log,
    ['log.error', { message: '[a:b] Error: missing\n    at line' }],
    ['app.ipc.fail', { channel: 'a:b', error: 'missing' }],
    ['app.ipc.fail', { channel: 'a:c', error: 'missing' }],
    [...app, { ts: '2026-01-01T00:00:01Z' }]])
  const s = summary(dir)
  expect(s.byLevel.error).toBe(9)
  expect(s.incidents).toBe(6)
  expect(s.findings.find(f => f.kind === 'app.unhandled')).toMatchObject({ occurrences: 3, events: expect.arrayContaining(['evt_0','evt_1','evt_2','evt_3','evt_8']) })
  expect(s.findings.filter(f => f.kind === 'app.ipc.fail')).toHaveLength(2)
})
test('agent.model.error:aborted requires same session and turn as user.abort', () => {
  const turn = { ref: { session: 's' }, parent: 't' }
  const abort = ['agent.model.error', { code: 'aborted' }]
  const s = summary(fixture('stop', [['user.abort', {}, turn], [...abort, turn],
    [...abort, { ...turn, parent: 'other' }], [...abort, { ...turn, ref: { session: 'other' } }],
    ['agent.model.error', { code: 'provider-error' }, turn]]))
  expect(s).toMatchObject({ incidents: 3, cancellations: 1 })
})
test('marker freshness, unreadable marker, confirmed crash and clean end', () => {
  const root = fixture('marker', [['run.start', {}]])
  const file = path.join(root, 'index/live/run_demo')
  const status = () => summary(root).runs[0].status
  expect(status()).toBe('abnormal')
  fs.writeFileSync(file, '')
  // run() fixes the reader clock at noon Chicago time on December 12.
  const now = Date.parse('2026-12-12T18:00:00Z') / 1000
  fs.utimesSync(file, now - 119, now - 119)
  expect(status()).toBe('running')
  fs.utimesSync(file, now - 120, now - 120)
  expect(status()).toBe('abnormal')
  const blocked = { ...fs, statSync(p) { if (p === file) throw Object.assign(new Error(), { code: 'EACCES' }); return fs.statSync(p) } }
  expect(readJournals([root], { fs: blocked }).journals[0].runs[0].status).toBe('unknown')
  fs.writeFileSync(path.join(root, 'runs/2026-01-01/run_next.jsonl'), JSON.stringify({v:1,id:'evt_next',run:'run_next',ts:'2026-01-02T00:00:00Z',seq:1,kind:'run.crashed',level:'error',data:{prevRun:'run_demo'}})+'\n')
  expect(status()).toBe('crashed')
  expect(summary(fixture('clean', [['run.end', {}]])).runs[0].status).toBe('completed')
})

test('legacy IPC lookup includes both evidence records and honors an existing ledger', () => {
  const dir = fixture('legacy', [
    ['app.ipc.fail', { channel: 'demo:read', error: 'missing' }],
    ['log.error', { message: '[demo:read] Error: missing' }],
  ])
  const ledger = path.join(HERE, 'legacy.jsonl')
  fs.writeFileSync(ledger, JSON.stringify({ fingerprint: 'app.ipc.fail:unspecified', status: 'open', date: '2026-01-01' }) + '\n')
  const result = run(['show', dir, '--format', 'jsonl', '--finding', 'app.ipc.fail:demo:read', '--ledger', ledger])
  expect(result.code, result.stderr).toBe(0)
  const [header, ...events] = result.stdout.trim().split('\n').map(line => JSON.parse(line))
  expect(header.finding.review.state).toBe('open')
  expect(events.map(e => e.id)).toStrictEqual(['evt_0', 'evt_1'])
})

test('a filtered day sees a later clean end and never pairs across run files', () => {
  const root = fixture('filtered', [
    ['app.unhandled', { message: 'synthetic' }],
    ['run.end', {}, { ts: '2026-01-02T00:00:00Z', level: 'info' }],
  ])
  fs.writeFileSync(path.join(root, 'runs/2026-01-01/run_other.jsonl'), JSON.stringify({
    v: 1, id: 'evt_other', run: 'run_other', ts: '2026-01-01T00:00:00Z', seq: 1, kind: 'log.error',
    level: 'error', data: { message: 'Uncaught error: synthetic' }, fp: 'log.error:synthetic',
  }) + '\n')
  const result = run(['summary', root, '--format', 'jsonl', '--to', '2026-01-01T23:00:00Z', '--from', '2026-01-01T00:00:00Z'])
  expect(result.code, result.stderr).toBe(0)
  const s = JSON.parse(result.stdout)
  expect(s.runs.find(r => r.id === 'run_demo').status).toBe('completed')
  expect(s.incidents).toBe(2)
})
