// The commands the golden files pin (POC-4). Shared by goldens.test.mjs and update-goldens.mjs.
// Every command runs with cwd = this folder and TZ=America/Chicago (UTC−6 in December), so the
// default `--tz local` is the same on every machine.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterAll } from 'vitest'
import { writeFixtures } from './harness-journal-fixture.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

const source = path.dirname(fileURLToPath(import.meta.url))

const scratch = fs.realpathSync(makeTestTemp('harness-journal-'))
const initialDepth = scratch.slice(path.parse(scratch).root.length).split(path.sep).length
// POC-4 pinned a depth of 9 in no-roots-day2.md's relative links to the made-up homes.
export const HERE = path.join(scratch, ...Array.from({ length: Math.max(0, 9 - initialDepth) }, () => 'workspace'))
fs.mkdirSync(HERE, { recursive: true })
fs.copyFileSync(path.join(source, 'harness-journal.mjs'), path.join(HERE, 'journal.mjs'))
writeFixtures(path.join(HERE, 'fixtures'))
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))
export const TZ = 'America/Chicago'
const BOTH = ['fixtures/server', 'fixtures/laptop']
// Where the made-up homes the journals recorded are found here (transcripts).
export const ROOTS = ['--root', '/Users/robin-poc4=fixtures/hosts/travel-laptop', '--root', '/Users/garden-poc4=fixtures/hosts/studio-mac']
// "Now" for every command, unless a command pins its own (the range forms).
export const NOW = '2026-12-12 12:00'

function lines(file) { return fs.readFileSync(path.join(HERE, file), 'utf8').split('\n').filter(Boolean) }
function sessionByGoal(goal) { return JSON.parse(lines('fixtures/laptop/index/sessions.jsonl').find((l) => JSON.parse(l).goal.startsWith(goal))).session }
function mcpSessionStart() { return eventWhere((e) => e.kind === 'agent.session.start' && e.data?.title === 'New chat' && e.ts.startsWith('2026-12-10T17:20')) }
function firstFindingEvent(fp) { return eventWhere((e) => e.fp === fp) }
function eventWhere(test) {
  const runs = path.join(HERE, 'fixtures/laptop/runs')
  for (const day of fs.readdirSync(runs).sort()) for (const f of fs.readdirSync(path.join(runs, day)).sort()) for (const l of lines(`fixtures/laptop/runs/${day}/${f}`)) { try { const e = JSON.parse(l); if (test(e)) return e.id } catch {} }
  throw new Error('no such event in the fixtures')
}
function crashedRun() { return JSON.parse(lines('fixtures/laptop/index/runs.jsonl').find((l) => JSON.parse(l).end === 'crashed')).id }
function panelOfType(type) {
  for (const f of fs.readdirSync(path.join(HERE, 'fixtures/laptop/runs/2026-12-09')).sort()) {
    for (const l of lines(`fixtures/laptop/runs/2026-12-09/${f}`)) { try { const e = JSON.parse(l); if (e.kind === 'panel.open' && e.data.type === type) return e.panel } catch {} }
  }
}

// name → { args, out?: folder name for chunk commands }. The file under golden/ is the
// command's standard output (name), or, for chunk commands, a folder with every file written
// plus stdout.txt.
export function commands() {
  return {
    'help.txt': { args: ['help'] },
    'full.md': { args: ['show', ...BOTH, ...ROOTS] },
    'full.jsonl': { args: ['show', ...BOTH, ...ROOTS, '--format', 'jsonl'] },
    'full.html': { args: ['show', ...BOTH, ...ROOTS, '--format', 'html'] },
    'brief.md': { args: ['show', ...BOTH, ...ROOTS, '--brief'] },
    'no-roots-day2.md': { args: ['show', ...BOTH, '--from', '2026-12-10'] },
    'summary.txt': { args: ['summary', ...BOTH, ...ROOTS] },
    'summary.json': { args: ['summary', ...BOTH, ...ROOTS, '--format', 'jsonl'] },
    'summary-ledger.txt': { args: ['summary', ...BOTH, ...ROOTS, '--ledger', 'fixtures/review/ledger.jsonl'] },
    'summary-laptop-day2.txt': { args: ['summary', 'fixtures/laptop', '--from', '2026-12-10'] },
    'findings.md': { args: ['findings', ...BOTH, ...ROOTS] },
    'findings.jsonl': { args: ['findings', ...BOTH, ...ROOTS, '--format', 'jsonl'] },
    'findings.html': { args: ['findings', ...BOTH, ...ROOTS, '--format', 'html'] },
    'findings-ledger.md': { args: ['findings', ...BOTH, ...ROOTS, '--ledger', 'fixtures/review/ledger.jsonl'] },
    'findings-layer-server.md': { args: ['findings', ...BOTH, '--layer', 'server'] },
    'findings-yesterday.md': { args: ['findings', ...BOTH, '--yesterday'], env: { JOURNAL_NOW: '2026-12-10 15:00' } },
    'today.md': { args: ['show', ...BOTH, ...ROOTS, '--today', '--brief'], env: { JOURNAL_NOW: '2026-12-10 09:00' } },
    'last-90m.md': { args: ['show', ...BOTH, ...ROOTS, '--last', '90m'], env: { JOURNAL_NOW: '2026-12-09 10:00' } },
    'since-event.md': { args: ['show', ...BOTH, ...ROOTS, '--since', mcpSessionStart(), '--brief'], env: { JOURNAL_NOW: '2026-12-10 11:21' } },
    'errors.md': { args: ['show', ...BOTH, ...ROOTS, '--level', 'error'] },
    'layer-auth.md': { args: ['show', ...BOTH, ...ROOTS, '--layer', 'auth'] },
    'around-event.md': { args: ['around', firstFindingEvent('agent.tool.error:calendar_create_event:sign-in-expired'), '6', ...BOTH, ...ROOTS] },
    'around-event-2m.md': { args: ['around', firstFindingEvent('agent.tool.error:calendar_create_event:sign-in-expired'), '2m', ...BOTH, ...ROOTS, '--brief'] },
    'flags-around-5.md': { args: ['around', '5', ...BOTH, ...ROOTS, '--flags'] },
    'flags-around-2m.md': { args: ['around', '2m', ...BOTH, ...ROOTS, '--flags'] },
    'garden-13h39-13h55.md': { args: ['show', ...BOTH, ...ROOTS, '--from', '2026-12-09 13:39', '--to', '13:55', '--workspace', 'garden board'] },
    'session-turn3.md': { args: ['show', ...BOTH, ...ROOTS, '--session', sessionByGoal('Summarise the orchard').slice(4, 12), '--turn', '3'] },
    'session-by-title.md': { args: ['show', ...BOTH, ...ROOTS, '--session', 'pickers mail', '--brief'] },
    'worker.md': { args: ['show', ...BOTH, ...ROOTS, '--worker', 'card-sorter'] },
    'kinds-cli-spawn.md': { args: ['show', ...BOTH, ...ROOTS, '--kind', 'cli.*', '--kind', 'agent.spawn'] },
    'lane-guardianship.md': { args: ['show', ...BOTH, ...ROOTS, '--lane', 'guardianship'] },
    'run-crashed.md': { args: ['show', ...BOTH, ...ROOTS, '--run', crashedRun().slice(-8)] },
    'computer-panel.md': { args: ['show', ...BOTH, ...ROOTS, '--computer', 'Travel Laptop', '--panel', panelOfType('artifact').slice(0, 8)] },
    'finding-bash-exit-1.md': { args: ['around', '3', ...BOTH, ...ROOTS, '--finding', 'f-agent-tool-error-bash-exit-1'] },
    'runs-utc.md': { args: ['show', ...BOTH, '--kind', 'run.*', '--tz', 'utc'] },
    'nothing-matches.md': { args: ['show', ...BOTH, '--kind', 'browser.*', '--computer', 'Studio Mac'] },
    'server-clock.jsonl': { args: ['show', ...BOTH, '--from', '2026-12-09 13:40', '--to', '13:41', '--format', 'jsonl'] },
    'empty.md': { args: ['show', 'fixtures/empty'] },
    'newer.md': { args: ['show', 'fixtures/newer'] },
    'by-day': { args: ['show', ...BOTH, ...ROOTS, '--by', 'day', '--out', '.out/by-day'], out: 'by-day' },
    'by-run': { args: ['show', ...BOTH, ...ROOTS, '--by', 'run', '--out', '.out/by-run'], out: 'by-run' },
    'by-session-12k': { args: ['show', ...BOTH, ...ROOTS, '--by', 'session', '--max-size', '12', '--out', '.out/by-session-12k'], out: 'by-session-12k' },
    'by-session-jsonl': { args: ['show', ...BOTH, ...ROOTS, '--by', 'session', '--format', 'jsonl', '--out', '.out/by-session-jsonl'], out: 'by-session-jsonl' },
    'by-day-html': { args: ['show', ...BOTH, ...ROOTS, '--by', 'day', '--format', 'html', '--out', '.out/by-day-html'], out: 'by-day-html' },
  }
}

export function run(args, { cwd = HERE, tool = path.join(HERE, 'journal.mjs'), env = {} } = {}) {
  const r = spawnSync(process.execPath, [tool, ...args], { cwd, encoding: 'utf8', env: { ...process.env, TZ, JOURNAL_NOW: NOW, JOURNAL_LAUNCHER: '', ...env } })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

// Run a command; return { files: { name: text } } for chunk commands or { stdout } otherwise.
export function produce(name, cmd) {
  if (cmd.out) {
    const dir = path.join(HERE, '.out', cmd.out)
    fs.rmSync(dir, { recursive: true, force: true })
    const r = run(cmd.args, { env: cmd.env })
    if (r.code !== 0) throw new Error(`${name} exited ${r.code}: ${r.stderr}`)
    const files = { 'stdout.txt': r.stdout }
    for (const f of fs.readdirSync(dir).sort()) files[f] = fs.readFileSync(path.join(dir, f), 'utf8')
    return { files, code: r.code, stderr: r.stderr }
  }
  const r = run(cmd.args, { env: cmd.env })
  return { stdout: r.stdout, code: r.code, stderr: r.stderr }
}
