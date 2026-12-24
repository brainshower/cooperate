// The HTML page is generated, so it is validated (Research §6.8 item 6): it parses, every
// merged event appears exactly once and in order with its data attributes, nothing external.
// Test Plan: optimization-capture §4.7.6
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { parse5 } from './harnessJournalTestHelpers.mjs'
import { run } from './harnessJournalTestCommands.mjs'

const BOTH = ['fixtures/server', 'fixtures/laptop']

function walk(node, fn) { fn(node); for (const c of node.childNodes ?? []) walk(c, fn); if (node.content) walk(node.content, fn) }
const attr = (n, name) => n.attrs?.find((a) => a.name === name)?.value

function check(args) {
  const html = run([...args, '--format', 'html'])
  const jsonl = run([...args, '--format', 'jsonl'])
  assert.equal(html.code, 0, html.stderr)
  const errors = []
  const doc = parse5.parse(html.stdout, { onParseError: (e) => errors.push(e.code) })
  assert.deepEqual(errors, [], 'parses without errors')
  const events = []
  const tags = new Map()
  walk(doc, (n) => {
    if (!n.tagName) return
    tags.set(n.tagName, (tags.get(n.tagName) ?? 0) + 1)
    if (attr(n, 'data-id')) events.push(n)
    for (const a of n.attrs) {
      if (a.name === 'src') assert.fail(`external source ${a.value}`)
      if (a.name === 'href') assert.ok(!/^(https?:)?\/\//.test(a.value), `no external link: ${a.value}`)
      assert.ok(!a.name.startsWith('on'), `no inline handler ${a.name}`)
    }
  })
  assert.equal(tags.get('script') ?? 0, 0, 'no script')
  assert.equal(tags.get('link') ?? 0, 0, 'no linked file')
  const want = jsonl.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.kind)
  assert.equal(events.length, want.length, 'every event once')
  events.forEach((n, i) => {
    assert.equal(attr(n, 'data-id'), want[i].id, `event ${i + 1} in order`)
    assert.equal(attr(n, 'data-kind'), want[i].kind)
    assert.equal(attr(n, 'data-ts'), want[i].ts)
    assert.equal(attr(n, 'data-level'), want[i].level)
    assert.equal(attr(n, 'data-lane'), want[i].merge.lane ?? 'unknown')
    assert.equal(Number(attr(n, 'data-n')), want[i].merge.n)
  })
  return { doc, tags, events, html: html.stdout }
}

test('T-U-24.2.28 the full page', () => {
  const { tags, events, html } = check(BOTH)
  assert.ok(tags.get('details') > 10, 'sessions and turns collapse')
  assert.equal(tags.get('details'), tags.get('summary'), 'every details has a summary')
  // The flag note's markup is text, not elements.
  assert.ok(html.includes('&lt;script&gt;alert(&quot;done&quot;)&lt;/script&gt;'))
  const flags = events.filter((n) => attr(n, 'data-kind') === 'user.flag')
  assert.equal(flags.length, 4)
  assert.ok(flags.every((n) => attr(n, 'class').includes('flag')))
  const errs = events.filter((n) => attr(n, 'data-level') === 'error')
  assert.ok(errs.length > 10 && errs.every((n) => attr(n, 'class').includes('lvl-error')))
})

test('T-U-24.2.28 a filtered page and a window', () => {
  check([...BOTH, '--level', 'error'])
  check(['around', '5', ...BOTH, '--flags'])
  check([...BOTH, '--worker', 'card-sorter'])
})

test('T-U-24.2.28 nested: turns sit inside sessions, sessions inside runs', () => {
  const { doc } = check(BOTH)
  let ok = 0
  walk(doc, (n) => {
    if (n.tagName === 'details' && attr(n, 'class') === 'turn') {
      const up = (x) => x.parentNode.parentNode.parentNode // details < li < ol < details
      assert.equal(n.parentNode.tagName, 'li')
      const p = up(n)
      assert.equal(p.tagName, 'details')
      assert.equal(attr(p, 'class'), 'session')
      assert.equal(attr(up(p), 'class'), 'run')
      ok++
    }
  })
  assert.ok(ok > 5)
})

test('T-U-24.2.28 marks: data attributes on marked events, linked to and from the "Needs review" list', () => {
  const { doc, events } = check(BOTH)
  const findings = new Map()
  walk(doc, (n) => { if (attr(n, 'data-finding')) findings.set(attr(n, 'data-finding'), n) })
  assert.ok(findings.size > 40)
  const want = new Map(run([...BOTH, '--format', 'jsonl']).stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.kind && x.marks).map((x) => [x.id, x.marks.map((m) => m.finding).join(' ')]))
  const marked = events.filter((n) => attr(n, 'data-marks'))
  assert.equal(marked.length, want.size)
  for (const n of marked) {
    assert.equal(attr(n, 'data-marks'), want.get(attr(n, 'data-id')))
    for (const id of attr(n, 'data-marks').split(' ')) {
      assert.ok(findings.has(id), id)
      assert.ok(attr(findings.get(id), 'data-events').split(' ').includes(attr(n, 'data-id')), `${id} lists ${attr(n, 'data-id')}`)
    }
  }
  assert.ok([...findings.values()].some((n) => attr(n, 'data-layer') === 'auth'))
})

test('T-U-24.2.28 --max-size splits HTML parts: each a complete page with its own "Needs review", every event once, in order', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const { ROOTS } = await import('./harnessJournalTestCommands.mjs')
  const dir = tmpDir('html-parts')
  try {
    const want = run([...BOTH, ...ROOTS, '--format', 'jsonl']).stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.kind).map((x) => x.id)
    const pages = (out) => fs.readdirSync(out).filter((f) => f.endsWith('.html')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    const read = (out, size) => {
      const r = run([...BOTH, ...ROOTS, '--by', 'day', '--format', 'html', '--out', out, '--max-size', String(size)])
      assert.equal(r.code, 0, r.stderr)
      const seen = []
      for (const name of pages(out)) {
        const html = fs.readFileSync(path.join(out, name), 'utf8')
        const errors = []
        const doc = parse5.parse(html, { onParseError: (e) => errors.push(e.code) })
        assert.deepEqual(errors, [], `${name} parses`)
        assert.ok(html.startsWith('<!DOCTYPE html>') && html.endsWith('</html>\n'), `${name} is a whole page`)
        assert.match(html, /<section id="needs-review">\n<h2>Needs review<\/h2>/, `${name} has its own list`)
        const here = []
        walk(doc, (n) => { if (attr(n, 'data-id')) here.push(attr(n, 'data-id')) })
        const body = html.slice(html.indexOf('<main>\n') + 7, html.indexOf('</main>'))
        // Within the limit, but for the closing tags, or one event larger than the limit alone.
        assert.ok(Buffer.byteLength(body) <= size * 1024 + 2048 || here.length === 1, `${name}: ${Buffer.byteLength(body)} bytes for ${here.length} events`)
        // The list names only findings with an event on this page, and every mark here points into it.
        const listed = new Set(), marked = new Set()
        walk(doc, (n) => { if (attr(n, 'data-finding')) listed.add(attr(n, 'data-finding')); if (attr(n, 'data-marks')) for (const m of attr(n, 'data-marks').split(' ')) marked.add(m) })
        assert.deepEqual([...listed].sort(), [...marked].sort(), `${name}: the list matches the marks on the page`)
        seen.push(...here)
      }
      assert.deepEqual(seen, want, 'every event once, in order, across the pages')
      return pages(out)
    }
    const small = read(path.join(dir, 'small'), 40)
    assert.ok(small.length > 6, small.join())
    assert.ok(small.includes('2026-12-09.1.html') && small.includes('2026-12-09.2.html'), small.join())
    assert.match(fs.readFileSync(path.join(dir, 'small', '2026-12-09.2.html'), 'utf8'), /<h1>Journal · part 2 · 2026-12-09 · /)
    // 200 KB holds each of the fixture's days, so each stays one page under its day's name.
    assert.deepEqual(read(path.join(dir, 'large'), 200), ['2026-12-09.html', '2026-12-10.html'])
    // Without --by, the parts are journal.1.html, journal.2.html, …
    const r = run([...BOTH, ...ROOTS, '--format', 'html', '--out', path.join(dir, 'plain'), '--max-size', '60'])
    assert.equal(r.code, 0, r.stderr)
    assert.ok(pages(path.join(dir, 'plain')).every((f) => /^journal\.\d+\.html$/.test(f)) && pages(path.join(dir, 'plain')).length > 3)
  } finally { (await import('node:fs')).rmSync(dir, { recursive: true, force: true }) }
})

test('T-U-24.2.28 with a ledger, each finding in "Needs review" carries its review state as data-review, the same as the JSONL', () => {
  const ledger = ['--ledger', 'fixtures/review/ledger.jsonl']
  const html = run([...BOTH, ...ledger, '--format', 'html'])
  assert.equal(html.code, 0, html.stderr)
  const doc = parse5.parse(html.stdout)
  const listed = new Map()
  walk(doc, (n) => { if (attr(n, 'data-finding')) listed.set(attr(n, 'data-finding'), attr(n, 'data-review')) })
  const want = new Map(run(['findings', ...BOTH, ...ledger, '--format', 'jsonl']).stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l).finding).filter(Boolean).map((f) => [f.id, f.review?.state]))
  assert.equal(listed.size, want.size)
  for (const [id, state] of want) assert.equal(listed.get(id), state, id)
  const states = new Set(listed.values())
  for (const state of ['open', 'back', 'new']) assert.ok(states.has(state), `a finding in state ${state}`)
  // Without a ledger no finding carries one.
  const plain = parse5.parse(run([...BOTH, '--format', 'html']).stdout)
  walk(plain, (n) => { if (attr(n, 'data-finding')) assert.equal(attr(n, 'data-review'), undefined) })
})
