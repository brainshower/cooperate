import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { checkedSuggestions, confirmedSuggestions, stillThere } from './suggestedFiles'

let dir: string
beforeEach(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'suggested-'))) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
const at = (name: string) => path.join(dir, name)
const make = (...names: string[]) => names.forEach(name => fs.writeFileSync(at(name), ''))
const base = { title: 'Orders sheet', extensionTitle: 'Orders', formats: ['xlsx', 'csv'], readDescription: 'Shows.', changeDescription: 'Edits.' }
const kept = (suggestions: unknown, local = true, more = {}) => checkedSuggestions([{ text: 'Which?', file: { ...base, ...more, suggestions: suggestions as string[] } }], local)[0].file!.suggestions

test('T-U-169 keeps up to three real files of the right kind, in order, each once by its real path', () => {
  make('a.xlsx', 'b.csv', 'c.XLSX', 'd.csv')
  fs.symlinkSync(at('a.xlsx'), at('link.xlsx'))
  expect(kept([at('link.xlsx'), at('a.xlsx'), at('b.csv'), at('c.XLSX'), at('d.csv')])).toStrictEqual([at('a.xlsx'), at('b.csv'), at('c.XLSX')])
})

test('T-U-169 a missing, wrong-type, relative or unreadable-by-eye name leaves the plain file question', () => {
  make('notes.txt', 'old.numbers', 'x‮fdp.xlsx', 'a.xlsx')
  fs.mkdirSync(at('folder.xlsx'))
  for (const given of [['missing.xlsx', 'notes.txt', 'old.numbers', 'folder.xlsx', 'x‮fdp.xlsx'].map(at), ['a.xlsx'], 'a.xlsx', [7, null], []]) expect(kept(given), String(given)).toBeUndefined()
  expect(kept([at('old.numbers')], true, { formats: ['numbers'] })).toBeUndefined()
  // A remote agent's path names a file on its own computer.
  expect(kept([at('a.xlsx')], false)).toBeUndefined()
})

test('T-U-169 follows the format family and, for notes, wants a folder', () => {
  make('a.yml', 'a.md')
  expect(kept([at('a.yml')], true, { kind: 'records-file', formats: ['yaml'] })).toStrictEqual([at('a.yml')])
  expect(kept([at('a.md'), dir], true, { kind: 'markdown-folder', formats: [] })).toStrictEqual([dir])
})

test('T-U-169 only a suggestion answered with its access is confirmed, and only while it is the same real file', () => {
  make('a.xlsx', 'other.xlsx')
  const questions = checkedSuggestions([{ text: 'Which?', file: { ...base, suggestions: [at('a.xlsx')] } }], true)
  expect(confirmedSuggestions(questions, [[at('a.xlsx'), 'read', 'open']])).toHaveLength(1)
  for (const answer of [[at('other.xlsx'), 'read', 'open'], [at('a.xlsx'), '', 'open'], [at('a.xlsx'), 'read', 'create'], []]) expect(confirmedSuggestions(questions, [answer])).toStrictEqual([])
  expect(confirmedSuggestions(questions, undefined)).toStrictEqual([])
  const file = questions[0].file!
  expect(stillThere(file, at('a.xlsx'))).toBe(true)
  fs.rmSync(at('a.xlsx'))
  expect(stillThere(file, at('a.xlsx'))).toBe(false)
  fs.symlinkSync(at('other.xlsx'), at('a.xlsx'))
  expect(stillThere(file, at('a.xlsx'))).toBe(false)
})
