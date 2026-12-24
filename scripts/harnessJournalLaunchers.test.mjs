// The launchers (Research §6.8 item 1): tools/journal (macOS, Linux) uses Node 18+ when it is
// on PATH, otherwise CoOperate's executable with ELECTRON_RUN_AS_NODE=1. Tested with Node, with
// Node hidden and a stand-in for CoOperate, with Node too old, and with neither. The Windows
// launcher is checked as text only (not run on Windows in this spike).
// Test Plan: optimization-capture §4.7.8
import { afterAll, test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { FIX, tmpDir } from './harnessJournalTestHelpers.mjs'

const J = path.join(FIX, 'laptop')
const launcher = path.join(J, 'tools', 'journal')
const NO_NODE = tmpDir('node-free-path')
const installedHome = tmpDir('launcher-home')
const dirname = ['/usr/bin/dirname', '/bin/dirname'].find(p => fs.existsSync(p))
assert.ok(dirname, 'the POSIX platform provides dirname')
fs.symlinkSync(dirname, path.join(NO_NODE, 'dirname'))
afterAll(() => {
  fs.rmSync(NO_NODE, { recursive: true, force: true })
  fs.rmSync(installedHome, { recursive: true, force: true })
})
const sh = (args, env) => spawnSync(launcher, args, { cwd: J, encoding: 'utf8', env: { HOME: installedHome, TZ: 'America/Chicago', JOURNAL_NOW: '2026-12-12 12:00', ...env } })

function standIn(dir, name, body) {
  const f = path.join(dir, name)
  fs.writeFileSync(f, `#!/bin/sh\n${body}\n`)
  fs.chmodSync(f, 0o755)
  return f
}

test('T-U-24.2.31 the launcher is executable and sits beside the tool', () => {
  assert.ok(fs.statSync(launcher).mode & 0o111)
  assert.ok(fs.existsSync(path.join(J, 'tools', 'journal.mjs')))
  for (const p of NO_NODE.split(':')) assert.ok(!fs.existsSync(path.join(p, 'node')), `${p}/node would spoil the "no Node" cases`)
})

test('T-U-24.2.31 with Node on PATH: runs the tool, and the commands it prints start with the launcher', () => {
  const r = sh(['findings', '--format', 'jsonl'], { PATH: [path.dirname(process.execPath), NO_NODE].join(path.delimiter) })
  assert.equal(r.status, 0, r.stderr)
  const f = JSON.parse(r.stdout.split('\n')[0]).finding
  assert.match(f.open, new RegExp(`^${launcher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} around evt_`))
  const h = sh(['help'], { PATH: [path.dirname(process.execPath), NO_NODE].join(path.delimiter) })
  assert.match(h.stdout, /^journal: read Harness Journal folders/)
})

test('T-U-24.2.31 without Node: CoOperate\'s executable runs it as Node (ELECTRON_RUN_AS_NODE=1)', () => {
  const d = tmpDir('launcher')
  try {
    const app = standIn(d, 'CoOperate', `echo "$ELECTRON_RUN_AS_NODE|$*" > "${d}/marker"\nexec "${process.execPath}" "$@"`)
    const r = sh(['summary'], { PATH: NO_NODE, COOPERATE_APP: app })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^Journals {4}1/)
    assert.equal(fs.readFileSync(path.join(d, 'marker'), 'utf8').trim(), `1|${path.join(J, 'tools', 'journal.mjs')} summary`)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.31 without Node: the executable path CoOperate wrote into the launcher comes first', () => {
  const d = tmpDir('launcher-embedded')
  try {
    const j = path.join(d, 'journal')
    fs.cpSync(J, j, { recursive: true })
    const app = standIn(d, 'CoOperate', `echo embedded > "${d}/marker"\nexec "${process.execPath}" "$@"`)
    const file = path.join(j, 'tools', 'journal')
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(text.includes("embedded=''"))
    fs.writeFileSync(file, text.replace("embedded=''", `embedded='${app}'`)) // as CoOperate writes it
    const r = spawnSync(file, ['help'], { cwd: j, encoding: 'utf8', env: { HOME: installedHome, PATH: NO_NODE } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(path.join(d, 'marker'), 'utf8').trim(), 'embedded')
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.31 Node older than 18 counts as no Node', () => {
  const d = tmpDir('launcher-old')
  try {
    standIn(d, 'node', `echo used > "${d}/old-node-used"; exit 1`) // fails the version check
    const app = standIn(d, 'CoOperate', `exec "${process.execPath}" "$@"`)
    const r = sh(['help'], { PATH: [d, NO_NODE].join(path.delimiter), COOPERATE_APP: app })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^journal: /)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.31 neither Node nor CoOperate: a clear message and exit 1', () => {
  const r = sh(['help'], { PATH: NO_NODE, COOPERATE_APP: '/nonexistent/CoOperate' })
  assert.equal(r.status, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /journal: needs Node 18 or later, or CoOperate installed; found neither/)
})

test('T-U-24.2.31 the Windows launcher (reviewed, not run here): CRLF, Node first, then CoOperate.exe as Node', () => {
  const cmd = fs.readFileSync(path.join(J, 'tools', 'journal.cmd'), 'utf8')
  assert.ok(cmd.split('\n').slice(0, -1).every((l) => l.endsWith('\r')), 'CRLF line ends')
  for (const s of ['where node', 'process.versions.node', '%~dp0journal.mjs', '%LOCALAPPDATA%\\Programs\\cate\\CoOperate.exe', '%ProgramFiles%\\CoOperate\\CoOperate.exe', 'set "ELECTRON_RUN_AS_NODE=1"', 'COOPERATE_APP', 'EMBEDDED_APP', '%*', 'exit /b %errorlevel%']) assert.ok(cmd.includes(s), s)
})

// Use the repository's Electron as Node, without starting a CoOperate window.
const electron = createRequire(import.meta.url)('electron')
test('T-U-24.2.31 CoOperate’s Electron can run the launcher as Node when PATH has no Node', () => {
  const result = sh(['help'], { PATH: NO_NODE, COOPERATE_APP: electron })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^journal: read Harness Journal folders/)
})

test('T-U-24.2.31 run from another working folder, the launcher passes the tool\'s exit codes 0, 1 and 2 through', () => {
  const d = tmpDir('launcher-elsewhere')
  try {
    const j = path.join(d, 'journal')
    fs.cpSync(J, j, { recursive: true })
    const elsewhere = path.join(d, 'elsewhere')
    fs.mkdirSync(elsewhere)
    const file = path.join(j, 'tools', 'journal')
    const go = (args) => spawnSync(file, args, { cwd: elsewhere, encoding: 'utf8', env: { HOME: installedHome, TZ: 'America/Chicago', JOURNAL_NOW: '2026-12-12 12:00', PATH: [path.dirname(process.execPath), NO_NODE].join(path.delimiter) } })
    const ok = go(['summary'])
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /^Journals {4}1/)
    const usage = go(['summary', '--colour'])
    assert.equal(usage.status, 2)
    assert.match(usage.stderr, /Unknown option --colour/)
    // An unreadable run file is an unexpected failure (exit 1), not a usage error.
    const runFile = fs.readdirSync(path.join(j, 'runs', '2026-12-09')).map((f) => path.join(j, 'runs', '2026-12-09', f))[0]
    fs.chmodSync(runFile, 0o000)
    try {
      const failed = go(['summary'])
      assert.equal(failed.status, 1, failed.stderr)
      assert.match(failed.stderr, /journal: unexpected failure: .*EACCES/)
    } finally { fs.chmodSync(runFile, 0o644) }
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.31 without Node, the lookup order is COOPERATE_APP, the embedded path, then the install paths', () => {
  const text = fs.readFileSync(launcher, 'utf8')
  const order = ['candidates=$COOPERATE_APP', '"$embedded', '/Applications/CoOperate.app/Contents/MacOS/CoOperate', '$HOME/Applications/CoOperate.app/Contents/MacOS/CoOperate', '/opt/CoOperate/cate']
  const at = order.map((s) => text.indexOf(s))
  assert.ok(at.every((i) => i >= 0), order.filter((_, i) => at[i] < 0).join())
  assert.deepEqual([...at].sort((a, b) => a - b), at)
})

// Run only where no CoOperate is installed system-wide, so the stub in the made-up home is the
// one found (an installed copy at /Applications would come first, as it should).
test.skipIf(fs.existsSync('/Applications/CoOperate.app') || fs.existsSync('/opt/CoOperate/cate'))('T-U-24.2.31 without Node, a CoOperate in ~/Applications under the home is found', () => {
  const d = tmpDir('launcher-user-install')
  try {
    const app = path.join(d, 'Applications', 'CoOperate.app', 'Contents', 'MacOS')
    fs.mkdirSync(app, { recursive: true })
    standIn(app, 'CoOperate', `echo user-install > "${d}/marker"\nexec "${process.execPath}" "$@"`)
    const r = spawnSync(launcher, ['help'], { cwd: d, encoding: 'utf8', env: { HOME: d, PATH: NO_NODE } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(path.join(d, 'marker'), 'utf8').trim(), 'user-install')
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

// The launcher with its install paths moved under a made-up root, so the order can be run on any
// computer, an installed CoOperate or not: each stand-in records that it was the one run.
test('T-U-24.2.31 without Node, the install paths under a stubbed home and root are tried in order: /Applications, ~/Applications, /opt/CoOperate/cate', () => {
  const d = tmpDir('launcher-install-order')
  try {
    const root = path.join(d, 'root'), home = path.join(d, 'home'), journal = path.join(d, 'journal')
    fs.cpSync(J, journal, { recursive: true })
    const moved = path.join(journal, 'tools', 'journal')
    const text = fs.readFileSync(launcher, 'utf8')
    fs.writeFileSync(moved, text.replace('\n/Applications/', `\n${root}/Applications/`).replace('\n/opt/CoOperate/cate', `\n${root}/opt/CoOperate/cate`))
    fs.chmodSync(moved, 0o755)
    const installs = {
      system: path.join(root, 'Applications', 'CoOperate.app', 'Contents', 'MacOS'),
      user: path.join(home, 'Applications', 'CoOperate.app', 'Contents', 'MacOS'),
      opt: path.join(root, 'opt', 'CoOperate'),
    }
    for (const [name, dir] of Object.entries(installs)) {
      fs.mkdirSync(dir, { recursive: true })
      standIn(dir, name === 'opt' ? 'cate' : 'CoOperate', `echo ${name} > "${d}/marker"\nexec "${process.execPath}" "$@"`)
    }
    const found = () => {
      fs.rmSync(path.join(d, 'marker'), { force: true })
      const r = spawnSync(moved, ['help'], { cwd: d, encoding: 'utf8', env: { HOME: home, PATH: NO_NODE } })
      assert.equal(r.status, 0, r.stderr)
      return fs.readFileSync(path.join(d, 'marker'), 'utf8').trim()
    }
    assert.equal(found(), 'system')
    fs.rmSync(path.join(installs.system, 'CoOperate'))
    assert.equal(found(), 'user')
    fs.rmSync(path.join(installs.user, 'CoOperate'))
    assert.equal(found(), 'opt')
    fs.rmSync(path.join(installs.opt, 'cate'))
    const none = spawnSync(moved, ['help'], { cwd: d, encoding: 'utf8', env: { HOME: home, PATH: NO_NODE } })
    assert.equal(none.status, 1)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.31 the launcher never looks in the journal folder for Node', () => {
  const d = tmpDir('launcher-no-journal-node')
  try {
    const journal = path.join(d, 'journal')
    fs.cpSync(J, journal, { recursive: true })
    // A `node` (and a CoOperate) planted in the journal folder and its tools/ folder; run from inside it.
    for (const dir of [journal, path.join(journal, 'tools')]) {
      standIn(dir, 'node', `echo planted > "${d}/marker"\nexit 0`)
      standIn(dir, 'CoOperate', `echo planted > "${d}/marker"\nexit 0`)
    }
    for (const cwd of [journal, path.join(journal, 'tools')]) {
      const r = spawnSync(path.join(journal, 'tools', 'journal'), ['help'], { cwd, encoding: 'utf8', env: { HOME: d, PATH: NO_NODE, COOPERATE_APP: path.join(d, 'no-such-app') } })
      assert.equal(fs.existsSync(path.join(d, 'marker')), false, `nothing from the journal folder ran (cwd ${cwd})`)
      assert.equal(r.status, 1, 'no Node, and COOPERATE_APP names nothing')
    }
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})
