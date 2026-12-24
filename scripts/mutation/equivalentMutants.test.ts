import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { checkSurvivors, misplacedEntries, validateRegister } from './checkSurvivors.mjs'

const directory = join(import.meta.dirname, 'equivalent-mutants')
for (const name of readdirSync(directory).filter(name => name.endsWith('.json'))) {
  it(name + ' lists each equivalent mutation with its location and reason', () => {
    validateRegister(JSON.parse(readFileSync(join(directory, name), 'utf8')))
  })
}
it('T-U-059 rejects an equivalent mutant without its reason', () => {
  const entry = { file: 'engine.ts', line: 1, column: 3, source: 'a ?? b', replacement: 'a', reason: 'The caller already rejects null and undefined.' }
  expect(() => validateRegister([entry])).not.toThrow()
  for (const reason of ['', ' ', undefined]) expect(() => validateRegister([{ ...entry, reason }])).toThrow('Missing reason')
  expect(() => validateRegister([entry, entry])).toThrow('Duplicate equivalent mutant')
})

it('rejects a missing, changed or stale survivor entry even if Stryker passed its numeric gate', () => {
  const entry = { file: 'a.ts', line: 1, column: 8, source: 'foo', replacement: 'bar', reason: 'The two names refer to the same binding.' }
  const mutant = { status: 'Survived', replacement: 'bar', location: { start: { line: 1, column: 8 }, end: { line: 1, column: 11 } } }
  const report = { files: { 'a.ts': { source: 'return foo(x)', mutants: [mutant] } } }
  expect(() => checkSurvivors([entry], report)).not.toThrow()
  expect(() => checkSurvivors([], report)).toThrow('a.ts:1:8 missing bar')
  expect(() => checkSurvivors([{ ...entry, source: 'other' }], report)).toThrow('Stale entry')
  expect(() => checkSurvivors([entry], { files: {} })).toThrow('Stale entry')
})

it('names an entry that no longer points at its original text', () => {
  const entry = { file: 'a.ts', line: 2, column: 8, source: 'foo', replacement: 'bar', reason: 'The two names refer to the same binding.' }
  expect(misplacedEntries([entry], () => 'x\nreturn foo(x)')).toEqual([])
  expect(misplacedEntries([entry], () => 'x\n\nreturn foo(x)')).toEqual(['a.ts:2:8 foo'])
})
