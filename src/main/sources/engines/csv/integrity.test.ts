import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { csvConnector, type CsvContract } from './csvConnector'
import { dateCodec } from './values'
import { englishT } from '../../../../shared/i18n'

let root: string
const contract: CsvContract = { identifier: 'id', fields: {
  id: { type: 'text', column: 'ID' }, label: { type: 'text', column: 'Name', required: true }, qty: { type: 'number', column: 'Qty' },
} }
function fixture(body: string | Buffer, config: CsvContract = contract) {
  const path = join(root, 'data.csv')
  writeFileSync(path, body)
  return { path, source: csvConnector(path, config) }
}
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'csv-integrity-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('returns both the old missing-identifier snapshot key and the replacement key', async () => {
  const { source } = fixture('ID,Name,Qty\n,Fern,1\n')
  source.check()
  expect(await source.write([{ op: 'set', row: 2, fields: { id: 'a' } }])).toEqual({ changed: ['', 'a'] })
})

it('uses the dominant ending when a minority of rows use CRLF', async () => {
  const { path, source } = fixture('ID,Name,Qty\r\na,A,1\nb,B,2\nc,C,3\n')
  await source.write([{ op: 'add', fields: { id: 'd', label: 'D' } }])
  expect(readFileSync(path, 'utf8')).toBe('ID,Name,Qty\r\na,A,1\nb,B,2\nc,C,3\nd,D,\n')
})

it('a lone separator directive is not a header', () => {
  expect(() => fixture('sep=;').source.read()).toThrow(englishT('engines:csv.noHeader', { file: 'data.csv' }))
})

it('rounds legitimate exponent cells while correcting garbage containing an exponent as a normal number', async () => {
  const { path, source } = fixture('ID,Name,Qty\na,A,err12e4\n')
  await source.write([{ op: 'set', id: 'a', fields: { qty: 100 } }])
  expect(readFileSync(path, 'utf8')).toBe('ID,Name,Qty\na,A,100\n')
})

it('yes/no settings apply only to yes/no fields', () => {
  const spec = { ...contract, fields: { ...contract.fields, label: { ...contract.fields.label, values: ['unused'] } } }
  expect(fixture('ID,Name,Qty\na,Fern,1\n', spec).source.read()[0].fields.label).toBe('Fern')
})

it('an empty add reports the missing identifier', async () => {
  const { source } = fixture('ID,Name,Qty\na,Fern,1\n')
  await expect(source.prepare([{ op: 'add', fields: {} }])).rejects.toMatchObject({ code: 'invalid-plan', message: englishT('engines:csv.planStep', { step: '1', file: 'data.csv', why: 'a new record needs its id.' }) })
})

it('reports a copy that cannot be divided into the original record byte spans', async () => {
  const prefix = Buffer.from('\uFEFFID,Name,Qty\na,')
  const { source } = fixture(Buffer.concat([prefix, Buffer.from('Fern,1\n')]))
  await expect(source.prepare([], { tamper: tmp => writeFileSync(tmp, Buffer.concat([prefix, Buffer.from([255]), Buffer.from(',1\n')])) }))
    .rejects.toMatchObject({ code: 'check-failed', details: [englishT('engines:csv.differs.encoding'), englishT('engines:csv.differs.recordCount')] })
})

it('an added row cannot inherit an existing row’s old problems', async () => {
  const { source } = fixture('ID,Name,Qty\na,,1\n')
  await expect(source.prepare([
    { op: 'set', id: 'a', fields: { qty: 2 } },
    { op: 'add', fields: { id: 'b', label: 'Fern' } }, { op: 'add', fields: { id: 'c' } },
  ])).rejects.toMatchObject({ code: 'contract', details: [{ field: 'label', id: 'c', problem: 'required', row: 4 }] })
})

it.each(['utf-8', 'utf8'])('an explicit %s instruction disables Windows-1252 fallback', async encoding => {
  const bytes = Buffer.concat([Buffer.from('ID,Name,Qty\na,'), Buffer.from([0x80]), Buffer.from(',1\n')])
  const { source } = fixture(bytes, { ...contract, encoding })
  expect(source.read()[0].fields.label).toBe('\uFFFD')
  await expect(source.prepare([])).rejects.toMatchObject({ code: 'unknown-encoding' })
})

it('the ISO date contract rejects extended-year timestamps and lowercase timezone suffixes', () => {
  for (const timestamp of ['+010001-02-03T12:00:00Z', '2024-02-29T01:02:03z']) expect(dateCodec().read(timestamp)).toBeUndefined()
})

it('rejects non-file values explicitly before invoking the date parser or serializer', async () => {
  const { source } = fixture('ID,Name,Qty\na,Fern,1\n')
  for (const bad of [Symbol('sample'), () => 3, 10n, { arbitrary: 3 }]) {
    await expect(source.prepare([{ op: 'set', id: 'a', fields: { label: bad } }])).rejects.toMatchObject({
      code: 'invalid-value', message: englishT('engines:csv.cellProblem', { column: 'Name', why: englishT('engines:csv.value.kind') }),
    })
  }
})
