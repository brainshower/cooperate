import { createHash } from 'node:crypto'
import fs from 'node:fs'

const spike = new URL('../src/test/fixtures/journal-reference/journal.mjs', import.meta.url)
const shipped = new URL('./harness-journal.mjs', import.meta.url)
const hash = contents => createHash('sha256').update(contents).digest('hex')

// Requirements §5.4 (REQ-056 AC7). POC-4's journal.mjs, and the one state of the reader that
// holds exactly the recorded differences from it:
// - 2026-12-11: malformed ledger lines are skipped and counted (GAP-019);
// - 2026-12-12: agent.model.error prints data.message and its record's code and layer;
//   colliding finding ids get -2, -3 …; --max-size splits HTML parts; help adds -h/--help,
//   exit 1, the pattern thresholds and the two --since-mark limits;
// - 2026-12-12 (spec owner): the mark is written to a temporary name and renamed; usage
//   messages (a bad around count; the help hint under the name the tool was run as, through
//   usageText); help gives each filter its meaning, the checkout form and, under exit 2, a mark
//   file inside a journal; bashFailed counts failure, timeout and execution-error, not aborted;
//   a newer schema is noticed from schema/'s version as well as the README's (REQ-048 AC7), and
//   usageText is exported;
// - 2026-12-12 (spec owner): a transcript that doesn't parse is reported as "the file at …
//   doesn't parse" (REQ-059 AC3), at its recorded path or, in a folder or an archived copy,
//   at the file named after the session; no golden changes.
// - 2026-12-15: incident correlation, user stops, IPC channels and live marker status.
// - 2026-12-16: the `tool-answer` layer (its evidence, problem type and --layer help) and
//   `panel.close` printed with who closed it; help.txt changes.
// - 2026-12-16 (REQ-067): repeat-call doesn't count a terminal_read or terminal_press with a
//   terminal_type in between; help.txt says so. No other golden changes (the fixture has no
//   terminal calls).
// - 2026-12-16 (REQ-068): the ledger's noted:<attribution> statuses (noted findings counted
//   apart, marked again when their count grew a lot), and an unknown status reported as a
//   note instead of stopping the run; help.txt says how much is a lot. No other golden changes
//   (the fixture's ledger has no noted line).
// - 2026-12-16 (REQ-069): the app.stall kind, read as its length, GC share, memory and longest
//   calls, and found as a performance warning. No golden changes (the fixture has no stall).
// - 2026-12-16 (REQ-070): the browser.unresponsive kind, found as a performance warning, and
//   browser.evidence, read as its counts and its stuck and failed requests, console errors,
//   hangs, media pipeline errors and last pipeline state; not a finding of its own but one of
//   its flag's events, and shown with --flags. No golden changes (the fixture has neither).
// - 2026-12-17: the reader recognizes browser.restore and prints its host, outcome and
//   retry number. The POC-4 fixture has no browser.restore events.
// - 2026-12-17 (REQ-072, REQ-075): the app.slowframe, app.profile and perf.evidence kinds.
//   No golden changes (the fixture has none of them).
// - 2026-12-17 (REQ-072, REQ-075): the reader reads app.slowframe as its frames or stalls,
//   longest scripts and panels on screen, found as a performance warning; app.profile as its
//   trigger, top functions and evidence file, one of the events of the finding that started
//   it; and perf.evidence as a flag's last minute, one of its flag's events and shown with
//   --flags (as are profiles a flag started). No golden changes (the fixture has none).
// - 2026-12-17 (REQ-073, REQ-074): the app.storm, app.perf, app.memory.growth and app.cpu.busy
//   kinds. No golden changes (the fixture has none of them).
// - 2026-12-17 (REQ-073, REQ-074, REQ-075): the reader reads app.storm as what was repeated and
//   what came with it, app.perf as its busiest processes and what is open, app.memory.growth as
//   its rise and what was allocating, and app.cpu.busy as its CPU; storms, growth and a busy
//   process are performance findings; the summary gives one Performance line (only when such
//   events exist), and perf.evidence names its largest counter and busiest process. No golden
//   changes: the fixtures hold none of these kinds.
// - 2026-12-17 (REQ-072 AC5a): the reader resolves CPU profiles' bundle positions through the
//   source maps each build keeps outside the app (--maps, COOPERATE_SOURCE_MAPS, or
//   release/source-maps in the repo); help.txt gains its "Source maps" section. No other golden
//   changes (the fixture has no profiles).
// - 2026-12-17 (Provenance Foundations §6.4.5 REQ-015): the seven new
//   provenance and chat kinds join KNOWN_KINDS. Generic timeline rendering
//   and the existing fixture outputs are unchanged.
// - 2026-12-21 (Public Repository Plan, renames decision 2): a chat's events file is
//   `<session>.jsonl.events.jsonl` (was `.cate-events.jsonl`); the reader skips the new
//   ending when it lists transcripts. No golden changes (the fixture is generated with it).
// Any other byte change needs its own §5.4 row and a new pin here.
// The public reference copy omits one personal attribution in a comment.
const ORIGINAL = 'e80a69a425cafa3bf43842293ffec59ef0100659ed7658bfd75b8bc09de121c3'
const WITH_RECORDED_CHANGES = '8fc1f04c8003d07a7bbe3bbaa6a954358bbb83f13979ff58fd665b7f988f1740'

// §5.4 records changes to help, aborted shell counts, run status and incident totals.
// 2026-12-16: the fixture's app.unhandled sample is a made-up TypeError instead of the
// ResizeObserver notice, which the renderer no longer records (harness review 2026-12-16,
// cluster 1); the outputs that show that event are re-pinned, and full.jsonl and
// by-session-jsonl/outside-sessions.jsonl pinned for the first time.
export const RECORDED_GOLDENS = {
  'brief.md': '5cc1da091c733d6707052768e04650385c2d8241722ee23060b31500fa0155ed',
  'by-day/2026-12-09.md': '88e07b2d50dfe98368f67c9383e4a5980ba68eaa620f5d4e0e1ea739b43f6293',
  'by-day/2026-12-10.md': '33bee5047ccc6eeb56da8d74015151ab68d3eb85544ca01cab562fbf5c111c7a',
  'by-day-html/2026-12-09.html': '13237ee39ee3b1e9849cd76fe4b020029dcb9aaeefe08190f69eb8e97050da08',
  'by-day-html/2026-12-10.html': '6c196fbc2301aeb9cc55858b7a06329af76a61bd1961603cedbaa78eb3e88ebb',
  'by-run/run_01M9DMSXD0BYG0H6R9B8VCHN8Y.md': '49071ce01bbde4956c7be68caf168bf66153042e074b27c7179cb4c2392a31e9',
  'by-run/run_01M9F00BP07ZQD351W9WRF2H10.md': 'd1e73d9cc2864df26e5c5cd78322c3d0c3819a6d79371e27852ddaa2be88c27c',
  'by-session-12k/outside-sessions.1.md': '38a7fdf890ae59050b0a5983139acef4dc0403ab8ca731122d7330df8d964005',
  'by-session-12k/ses_01a25b52-73e0-7d77-a32b-354ab4263d4a.1.md': '8e88b513dc83f8822ea164e06697dfc3ac957fd2570ae6d08dbac85ccde2adc0',
  'by-session-12k/ses_01a25b52-73e0-7d77-a32b-354ab4263d4a.2.md': '1405b54da57cd4b431d6d0590db9321d799e4ee317978bf14e51f6ea379d137b',
  'by-session-12k/ses_01a25e57-2860-7d85-a1b2-256b49f8e07d.md': '26676c19ec5578a697ad0c2f35dcda620696a058e608b46138b7fca8631d4e96',
  'by-session-jsonl/outside-sessions.jsonl': 'b677b5920a097d111d084f8262fc6bbfa7fccee244684c608203428ab663f599',
  'errors.md': '6f46e02e30ed986993f957a296a932200c2226c1f072bdc5fbaf4e2be683a9ed',
  'finding-bash-exit-1.md': '00507eef8ac00c1da271dfafc50dfa949ecfdf45f0a6ada625d2451e9ce8e752',
  'findings-layer-server.md': '95336b1931fd24777e02ebf4a1a1b08a7886b21de3a2b3cc40929bf9c8813be1',
  'findings-ledger.md': '11ece45b4c1878af69934b6cc1ec458e6401bf09e33d042c6b7e4ae8bff94c6b',
  'findings-yesterday.md': '30c74e9d98ac4a47ae5ee5625535d27bde06d75f49ecae15083bb191c8a23501',
  'findings.html': 'e598376b979b676babd384b9503ccc0c56cb277c899487e91d2c577cbaa6558b',
  'findings.md': 'b3c10f4a8ce0683f706e3b1284fb2c424262c6ac0b8de6504a26b8954cfc917e',
  'flags-around-2m.md': 'd67b54407e89d04fead049a5bfc1bbe73cc833303038c45544daf3d2e052e462',
  'flags-around-5.md': '9af1e2990665175097216fe979c0e6c158ca3ca3d3282a987d8eb050d4543834',
  'full.html': '678c621db56848cf9defebbf058b5941e367686ed48ea9c143be48adabb7dc12',
  'full.jsonl': '1d83cfaae7117c3fec5cce36d674d5c6934426c660bf8376e5701478edb2f59a',
  'full.md': '3891a64c7089f3555eb8b869e99d9b6a5049dc32fcacff74de4dcc316f082977',
  'help.txt': '7d62904e3c1a3217a644701e3f60a7b9a266e08b58cdb186e6d4487a5b44361b',
  'kinds-cli-spawn.md': 'd8b75fe94d14c42c1e6e711cff4b16ae6ef48f20a76bd13913e52e39f51ba9dc',
  'last-90m.md': '097d7a32ecd369c0f2011581b1d4c6d2d7e96e6fe749179e537da4df07324331',
  'no-roots-day2.md': '96fcffe2debdfa9f4056ddf334103536f2345475f071b949f19f9ed4a6cc6cab',
  'run-crashed.md': 'f716663968cc54cb414d5c9c2da0e0cf6dab3ff6dd8c4a2195bb68e7ea1c5926',
  'runs-utc.md': '5886bd61cd3a0c5c1e2842823e790fdafb4fade4b19ee8fb193a7004d44a6a7d',
  'summary-laptop-day2.txt': 'af8cd62d13268467ec71c742534f1fbfce923f2ebfc28a607c02b86367955755',
  'summary-ledger.txt': '79a512eaec3a41f90bc67ec826481b42ae5fab0ec4d3d3adfe7c8b57d92f7157',
  'summary.json': 'd5e43d36dde8317220925cc98ed5994907db7e6324f6c87f64559cd756421d6f',
  'summary.txt': '7fcf78f49793fbb63dfb1ef9e1d7b1a8a1b221c135aed6d7d8c06bef184feaaf',
  'today.md': 'f37a2646bc72b79e38be4a8b7bc87a45e134924649ed4c90bcd668e10b11018a',
}

export function referenceDifferences() {
  const baseline = fs.readFileSync(spike)
  const current = fs.readFileSync(shipped)
  if (hash(baseline) !== ORIGINAL) return ['POC-4/journal.mjs']
  return hash(current) === WITH_RECORDED_CHANGES ? [] : ['harness-journal.mjs']
}

/** Whether a golden that differs from its POC-4 original is one a §5.4 row recorded, as pinned. */
export function recordedGolden(name, contents) {
  return Object.hasOwn(RECORDED_GOLDENS, name) && hash(contents) === RECORDED_GOLDENS[name]
}
