import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const signature = item => JSON.stringify([item.file, item.line, item.column, item.source, item.replacement])

export function validateRegister(entries) {
  if (!Array.isArray(entries)) throw new Error('Expected a list of equivalent mutants')
  const seen = new Set()
  for (const entry of entries) {
    for (const key of ['file', 'source', 'replacement', 'reason']) {
      if (typeof entry?.[key] !== 'string' || (key !== 'replacement' && !entry[key].trim())) throw new Error('Missing ' + key)
    }
    if (!Number.isSafeInteger(entry.line) || entry.line < 1 || !Number.isSafeInteger(entry.column) || entry.column < 1) throw new Error('Missing source location')
    if (seen.has(signature(entry))) throw new Error('Duplicate equivalent mutant')
    seen.add(signature(entry))
  }
}

function original(lines, start, end) {
  if (start.line === end.line) return lines[start.line - 1].slice(start.column - 1, end.column - 1)
  const tail = lines[end.line - 1].slice(0, end.column - 1)
  return [lines[start.line - 1].slice(start.column - 1), ...lines.slice(start.line, end.line - 1), tail].join('\n')
}

// Stryker names a mutant by where its original text starts, so an entry an edit moved or changed
// matches no survivor. Checked here, with the mutation run, and not in the engine suites.
export function misplacedEntries(entries, read) {
  return entries.filter(entry => !read(entry.file).split('\n').slice(entry.line - 1).join('\n').startsWith(entry.source, entry.column - 1))
    .map(entry => entry.file + ':' + entry.line + ':' + entry.column + ' ' + entry.source)
}

export function checkSurvivors(entries, report) {
  validateRegister(entries)
  const declared = new Set(entries.map(signature))
  const missing = []
  for (const [file, { source, mutants }] of Object.entries(report.files)) {
    const lines = source.split('\n')
    for (const mutant of mutants) {
      if (!['Survived', 'NoCoverage'].includes(mutant.status)) continue
      const { start, end } = mutant.location
      const item = { file, line: start.line, column: start.column, replacement: mutant.replacement, source: original(lines, start, end) }
      if (!declared.delete(signature(item))) missing.push(item)
    }
  }
  if (missing.length || declared.size) throw new Error([
    ...missing.map(x => x.file + ':' + x.line + ':' + x.column + ' missing ' + x.replacement),
    ...[...declared].map(key => 'Stale entry ' + key),
  ].join('\n'))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const engine = process.argv[2]
  if (!engine || !/^[a-z-]+$/.test(engine)) throw new Error('Usage: node scripts/mutation/checkSurvivors.mjs <engine>')
  const json = file => JSON.parse(readFileSync(file, 'utf8'))
  const entries = json('scripts/mutation/equivalent-mutants/' + engine + '.json')
  validateRegister(entries)
  const misplaced = misplacedEntries(entries, file => readFileSync(file, 'utf8'))
  if (misplaced.length) throw new Error(['Entries no longer at their original text:', ...misplaced].join('\n'))
  checkSurvivors(entries, json('reports/mutation/' + engine + '.json'))
  process.stdout.write(engine + ' survivor register matches the mutation report.\n')
}
