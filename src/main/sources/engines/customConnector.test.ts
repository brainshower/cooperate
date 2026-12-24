// Test Plan: extension-sources §4.3.10
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { proveConnector, proveCustomSources } from '../customProof'
import { customConnector } from './customConnector'
import { englishT } from '../../../shared/i18n'
import type { FileSourceDeclaration } from '../../../shared/actionSchema'
import type { ExtensionDeclaration } from '../../../shared/extensionDeclaration'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))
const books = [{ id: 'one', fields: { title: 'Before', year: 2001 } }, { id: 'two', fields: { title: 'Second', year: 2002 } }]
const fileText = (rows: unknown[]) => JSON.stringify(rows, null, 1) + '\n'
type Fault = 'none' | 'round-trip byte' | 'silent change' | 'drops a record' | 'lax reader'

/** A JSON reading list behind a custom connector, with one fault of its own, or none. */
function fixture(fault: Fault = 'none', rows: unknown[] = books) {
  const code = mkdtempSync(join(tmpdir(), 'unusual-format-'))
  roots.push(code)
  mkdirSync(join(code, 'test-files'))
  const src: FileSourceDeclaration = { kind: 'records-file', title: 'Books', meaning: 'Book titles', formats: ['json'], access: 'read-write', contract: 'contract.json', connector: 'books.mjs' }
  writeFileSync(join(code, 'contract.json'), '{}')
  writeFileSync(join(code, 'books.mjs'), `const text = bytes => new TextDecoder().decode(bytes)
export function read(bytes) {
  const rows = JSON.parse(text(bytes))
  return ${fault === 'lax reader' ? 'rows.map(r => ({ id: r.id, fields: Object.fromEntries(Object.entries(r.fields).sort()) }))' : 'rows'}
}
export function write(bytes, steps) {
  if (!steps.length) return ${fault === 'round-trip byte' ? 'new Uint8Array(bytes.byteLength + 1)' : 'bytes'}
  const rows = JSON.parse(text(bytes))
  for (const step of steps) {
    if (step.op === 'remove') rows.splice(rows.findIndex(r => r.id === step.id), 1)
    else if (step.op === 'add') rows.push({ id: step.fields.id, fields: step.fields })
    else rows.find(r => r.id === step.id).fields = step.fields
  }
  ${fault === 'silent change' ? 'rows.find(r => r.id !== steps[0].id).fields.year += 1' : ''}
  ${fault === 'drops a record' ? 'rows.splice(rows.findIndex(r => r.id !== steps[0].id), 1)' : ''}
  return new TextEncoder().encode(JSON.stringify(rows, null, 1) + '\\n')
}`)
  writeFileSync(join(code, 'test-files', 'books.json'), fileText(rows))
  // The user's own file, connected from somewhere else.
  const home = mkdtempSync(join(tmpdir(), 'user-books-'))
  roots.push(home)
  const file = join(home, 'books.json'), original = fileText(rows)
  writeFileSync(file, original)
  const schema = { sources: { books: src } } as unknown as ExtensionDeclaration
  return { code, src, schema, file, home, original }
}
const missed = (mistake: 'reorderedField') => englishT('sources:customProof.checkMissed', { mistake: englishT(`sources:customProof.mistakes.${mistake}`) })
const probeFailed = englishT('sources:customProof.probeFailed', { record: 'one', reason: '' }).trim()

test('T-U-061 a good connector passes the one-time proof on a copy of the connected file, and then lands a checked change', async () => {
  const { code, src, schema, file, home, original } = fixture()
  await expect(proveCustomSources(code, schema, relative => join(code, relative))).resolves.toEqual({ books: 'books.json' })
  await proveConnector(code, src, file, 'books')
  expect(readFileSync(file, 'utf8')).toBe(original)
  expect(readdirSync(home)).toEqual(['books.json'])
  const steps = [{ op: 'set' as const, id: 'one', fields: { title: 'After', year: 2001 } }]
  const prepared = await customConnector(code, src, file, {}).prepare!(steps, {
    today: '2026-11-26', plan: { books: steps }, verify: (_after, ids) => { expect(ids).toEqual(['one']) },
  })
  expect(readFileSync(file, 'utf8')).toBe(original)
  await prepared.commit()
  expect(JSON.parse(readFileSync(file, 'utf8'))[0].fields.title).toBe('After')
})

test('T-U-061 a file with one record is tested with the extension\'s made-up rows added to the copy, never to the file', async () => {
  const { code, src, file, original } = fixture('none', [books[0]])
  await expect(proveConnector(code, src, file, 'books')).rejects.toThrow(englishT('sources:customProof.needsRecords', { id: 'books' }))
  mkdirSync(join(code, 'sources'))
  writeFileSync(join(code, 'sources', 'books.test-rows.json'), JSON.stringify([{ id: 'test', title: 'Made up', year: 1999 }]))
  await proveConnector(code, src, file, 'books')
  expect(readFileSync(file, 'utf8')).toBe(original)
})

test('T-U-062 a one-byte round-trip difference refuses the installation and preserves the original', async () => {
  const { code, src, schema, file, original } = fixture('round-trip byte')
  await expect(proveCustomSources(code, schema, relative => join(code, relative))).rejects.toMatchObject({ code: 'connector-untested', message: englishT('engines:custom.roundTrip') })
  await expect(proveConnector(code, src, file, 'books')).rejects.toMatchObject({ code: 'connector-untested', message: englishT('engines:custom.roundTrip') })
  expect(readFileSync(file, 'utf8')).toBe(original)
})

test('T-U-149 a connector that silently changes a value it wasn\'t asked to change fails, and the file is untouched', async () => {
  const { code, src, schema, file, original } = fixture('silent change')
  // Its no-change round trip is exact: only the real change in the sabotage run shows the fault.
  const failure = proveConnector(code, src, file, 'books')
  await expect(failure).rejects.toMatchObject({ code: 'connector-untested' })
  await expect(failure).rejects.toThrow(probeFailed)
  await expect(proveCustomSources(code, schema, relative => join(code, relative))).rejects.toMatchObject({ code: 'connector-untested' })
  expect(readFileSync(file, 'utf8')).toBe(original)
})

test('T-U-149 a connector whose reader hides a planted mistake (its own field order) fails the sabotage run', async () => {
  const { code, src, file, original } = fixture('lax reader')
  await expect(proveConnector(code, src, file, 'books')).rejects.toMatchObject({ code: 'connector-untested', message: missed('reorderedField') })
  expect(readFileSync(file, 'utf8')).toBe(original)
})

test('T-U-150 a connector that drops a record fails the sabotage run, and the file is untouched', async () => {
  const { code, src, file, original } = fixture('drops a record')
  const failure = proveConnector(code, src, file, 'books')
  await expect(failure).rejects.toMatchObject({ code: 'connector-untested' })
  await expect(failure).rejects.toThrow(probeFailed)
  expect(readFileSync(file, 'utf8')).toBe(original)
})
