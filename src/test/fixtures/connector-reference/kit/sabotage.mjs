// Do an extension's own tests notice when its code is wrong? Each sabotage breaks one thing,
// the examples run again, and the sabotage counts as caught if any example fails. Sabotages are
// planted in a throwaway copy of the POC (kit/sandbox.mjs), never in the real files.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { sandbox } from './sandbox.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const id = process.argv[2]
const { default: sabotages } = await import(join(ROOT, 'extensions', id, 'sabotages.mjs'))
const box = sandbox()
const results = []
const examplesPass = () => { try { execFileSync('node', [join(box.dir, 'kit/run-examples.mjs'), id], { stdio: 'pipe', cwd: box.dir }); return true } catch { return false } }
const times = (text, find) => text.split(find).length - 1
try {
  // Without any sabotage, the copy must pass. Otherwise every sabotage would count as caught.
  if (!examplesPass()) { console.log('BASELINE FAILS  the examples fail in the copy before any sabotage'); process.exitCode = 1 }
  else for (const s of sabotages) {
    const file = join(box.dir, s.file)
    const text = readFileSync(file, 'utf8')
    // Each change must apply exactly once, so a sabotage can't quietly stop testing anything.
    const n = times(text, s.find)
    if (n !== 1) { results.push({ name: s.name, caught: `NOT APPLIED (found ${n} times)` }); continue }
    let changed = text.replace(s.find, s.replace)
    if (s.also) {
      const m = times(changed, s.also.find)
      if (m !== 1) { results.push({ name: s.name, caught: `NOT APPLIED (its second change found ${m} times)` }); continue }
      changed = changed.replace(s.also.find, s.also.replace)
    }
    writeFileSync(file, changed)
    const caught = !examplesPass()
    writeFileSync(file, text)
    results.push({ name: s.name, caught })
  }
} finally { box.remove() }
for (const r of results) console.log(`${r.caught === true ? 'caught' : r.caught === false ? 'MISSED' : r.caught}  ${r.name}`)
console.log(`${results.filter(r => r.caught === true).length} of ${results.length} caught`)
