// The regression suite for the engines and everything built on them: `npm test`.
//   1. Each engine's own tests: Excel, CSV, JSON and YAML, records, documents, and the rule hook.
//   2. Every extension's examples, end to end, over every kind of data.
//   3. Engine sabotages (kit/engine-sabotages.mjs): a bug planted in an engine or in CoOperate's
//      own checks, one at a time. The suite must fail for each.
//   4. Every extension's own sabotages, which its examples must catch.
// A sabotage that isn't caught fails the suite, unless it's in kit/known-misses.json with the
// reason. So does a sabotage that no longer applies, because the code it breaks has changed.
// `npm run test:quick` runs 1 and 2 only. `npm run test:excel` opens real results in Excel.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync, rmSync, statSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'
import { sandbox } from './sandbox.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const quick = process.argv.includes('--quick')
const known = JSON.parse(readFileSync(join(ROOT, 'kit/known-misses.json'), 'utf8'))
const node = (file, args = [], root = ROOT) => { try { return { ok: true, out: execFileSync('node', [join(root, file), ...args], { cwd: root, stdio: 'pipe' }).toString() } } catch (e) { return { ok: false, out: (e.stdout ?? '').toString() + (e.stderr ?? '').toString() } } }
let problems = 0
const say = (s = '') => console.log(s)
const bad = (s) => { problems++; say(`  ✗ ${s}`) }

// A run that was stopped part way through can leave a sabotaged file behind: put it back first.
function restoreLeftovers() {
  const walk = (d) => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'node_modules' || f === 'out' ? [] : walk(p)) : [p] })
  for (const orig of [...walk(join(ROOT, 'kit')), ...walk(join(ROOT, 'extensions'))].filter(p => p.endsWith('.orig'))) {
    copyFileSync(orig, orig.slice(0, -5)); rmSync(orig); say(`  restored ${relative(ROOT, orig.slice(0, -5))} from an interrupted run`)
  }
}
restoreLeftovers()

const ENGINE_TESTS = [
  { format: 'Excel (xlsx)', file: 'kit/xlsx/spreadsheet-connector.test.mjs' },
  { format: 'CSV', file: 'kit/csv/csv-connector.test.mjs' },
  { format: 'JSON and YAML', file: 'kit/json/json-connector.test.mjs' },
  { format: 'Records', file: 'kit/records.test.mjs' },
  { format: 'Document', file: 'kit/document.test.mjs' },
  { format: 'Rule hook', file: 'kit/rules.test.mjs' },
  { format: 'Safety checks', file: 'kit/checks.test.mjs' },
  { format: 'File safety', file: 'kit/file-safety.test.mjs' },
  { format: 'Action runner', file: 'kit/runner.test.mjs' },
  { format: 'Layout changes', file: 'kit/layout.test.mjs' },
  { format: 'Random changes', file: 'kit/random.test.mjs' },
]
const count = (out) => { const m = /(\d+) passed, (\d+) failed|all (\d+) passing|(\d+) failing, (\d+) passing/.exec(out); if (!m) return '?'; return m[1] ? `${m[1]}/${+m[1] + +m[2]}` : m[3] ? `${m[3]}/${m[3]}` : `${m[5]}/${+m[4] + +m[5]}` }

say('1. Engine tests')
for (const t of ENGINE_TESTS) { const r = node(t.file); r.ok ? say(`  ✓ ${t.format.padEnd(14)} ${count(r.out)}`) : bad(`${t.format}: ${count(r.out)}\n${r.out.split('\n').filter(l => /FAIL|Error/.test(l)).slice(0, 5).map(l => '      ' + l.trim()).join('\n')}`) }

say('\n2. Extension examples')
const ex = node('kit/run-examples.mjs')
{
  let ext = null; const per = {}
  for (const line of ex.out.split('\n')) {
    if (/^\S/.test(line) && line.trim() && !/passing|failing/.test(line)) { ext = line.replace(/:.*/, '').trim(); per[ext] = { pass: 0, fail: 0 } }
    else if (ext && /^\s+pass\s/.test(line)) per[ext].pass++
    else if (ext && /^\s+(FAIL|install check)/.test(line)) { per[ext].fail++; problems++; say(`  ✗ ${ext}: ${line.trim().slice(0, 200)}`) }
  }
  for (const [e, n] of Object.entries(per)) if (n.pass + n.fail) say(`  ${n.fail ? '✗' : '✓'} ${e.padEnd(24)} ${n.pass}/${n.pass + n.fail}`)
  if (!ex.ok && !Object.values(per).some(n => n.fail)) bad(`the example runner failed:\n${ex.out.slice(-800)}`)
}

if (!quick) {
  // The whole suite, quietly, for a sabotage: the examples first (they're quickest), then the
  // engine tests. Caught means any of it fails.
  // Sabotages are planted in a throwaway copy of the POC, never in the real files.
  const box = sandbox()
  const suiteFails = () => !node('kit/run-examples.mjs', [], box.dir).ok || ENGINE_TESTS.some(t => !node(t.file, [], box.dir).ok)
  say('\n3. Engine sabotages')
  // The shared list, plus one file per engine in kit/sabotages/.
  const sabotages = [...(await import(join(ROOT, 'kit/engine-sabotages.mjs'))).default]
  for (const f of readdirSync(join(ROOT, 'kit/sabotages')).filter(f => f.endsWith('.mjs')).sort()) sabotages.push(...(await import(join(ROOT, 'kit/sabotages', f))).default)
  const results = []
  // Without any sabotage, the copy must pass, or every sabotage would count as caught.
  if (suiteFails()) { bad('the sandbox copy fails before any sabotage, so no sabotage result means anything'); sabotages.length = 0 }
  for (const s of sabotages) {
    const file = join(box.dir, s.file); const text = readFileSync(file, 'utf8')
    const n = text.split(s.find).length - 1
    if (n !== 1) { results.push({ ...s, caught: `NOT APPLIED (found ${n} times)` }); continue }
    let caught
    try { writeFileSync(file, text.replace(s.find, s.replace)); caught = suiteFails() }
    finally { writeFileSync(file, text) }
    results.push({ ...s, caught })
  }
  for (const f of [...new Set(results.map(r => r.format))]) {
    const rs = results.filter(r => r.format === f)
    say(`  ${f}: ${rs.filter(r => r.caught === true).length} of ${rs.length} caught`)
    for (const r of rs) {
      if (r.caught === true) continue
      const why = known.engine?.[r.name]
      if (why && r.caught === false) say(`    known miss: ${r.name} (${why})`)
      else bad(`${r.caught === false ? 'MISSED' : r.caught}: ${r.name}`)
    }
  }
  for (const name of Object.keys(known.engine ?? {})) { const r = results.find(x => x.name === name); if (r?.caught === true) say(`    now caught, remove from known-misses.json: ${name}`) }

  box.remove()
  say('\n4. Extension sabotages')
  for (const id of readdirSync(join(ROOT, 'extensions')).filter(d => existsSync(join(ROOT, 'extensions', d, 'sabotages.mjs')))) {
    const r = node('kit/sabotage.mjs', [id])
    const lines = r.out.split('\n').filter(l => /^(caught|MISSED|NOT APPLIED|BASELINE FAILS)/.test(l))
    // A run that crashed, or reported fewer sabotages than the extension has, isn't a pass.
    const expected = (await import(join(ROOT, 'extensions', id, 'sabotages.mjs'))).default.length
    if (!lines.some(l => l.startsWith('BASELINE')) && lines.length !== expected) { bad(`${id}: the sabotage run reported ${lines.length} of ${expected} sabotages${r.ok ? '' : `, and failed:\n${r.out.slice(-400)}`}`); continue }
    const caught = lines.filter(l => l.startsWith('caught')).length
    const unexpected = lines.filter(l => !l.startsWith('caught')).filter(l => !(l.startsWith('MISSED') && known.extensions?.[id]?.[l.replace(/^MISSED\s+/, '')]))
    say(`  ${unexpected.length ? '✗' : '✓'} ${id.padEnd(14)} ${caught} of ${lines.length} caught${lines.length - caught - unexpected.length ? ` (${lines.length - caught - unexpected.length} known miss)` : ''}`)
    for (const l of unexpected) bad(`${id}: ${l}`)
  }
}

say(problems ? `\n${problems} problem${problems > 1 ? 's' : ''}` : '\nAll clear')
process.exitCode = problems ? 1 : 0
