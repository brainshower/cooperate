import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Papa from 'papaparse'
import fc from 'fast-check'
import { csvConnector, type CsvContract } from '../csv/csvConnector'
import type { CorpusEntry, CaseResult } from './shared.corpus'

interface CsvCase extends CorpusEntry {
  encoding?: 'utf-16le' | 'utf-16be' | 'windows-1252'
  delimiter?: string
  decimal?: string
  dateFormat?: string
}
type RawStep = { kind: 'add' | 'set' | 'remove'; label: string; index: number }
type Fixture = { entry: CsvCase; fixture?: string; scratch: string }

const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
const oddText = ['Café au lait', 'O\'Brien & "Sons"', 'a, b; c | d', 'two\nlines', 'emoji 🎉 ok', '00123', '=SUM(A1:A9)', '+44 20 7946 0000', '-minus first', '@mention', '日本語', 'x'.repeat(300)]

async function randomRuns(file: string): Promise<CaseResult> {
  const contract = { identifier: 'id', fields: { id: { type: 'text', column: 'ID' }, label: { type: 'text', column: 'Name' } } }
  const sequence = fc.array(fc.record({
    kind: fc.constantFrom('add' as const, 'set' as const, 'remove' as const),
    label: fc.constantFrom(...oddText), index: fc.nat(),
  }), { minLength: 12, maxLength: 12 })
  let steps = 0
  await fc.assert(fc.asyncProperty(sequence, async (ops: RawStep[]) => {
    writeFileSync(file, 'ID,Name\n1,One\n')
    const source = csvConnector(file, contract)
    const model = new Map([['1', 'One']])
    for (const [i, op] of ops.entries()) {
      const ids = [...model.keys()]
      const existing = ids[op.index % ids.length]
      if (op.kind === 'add' || !existing) {
        const id = 'auto-' + i
        await source.write([{ op: 'add', fields: { id, label: op.label } }])
        model.set(id, op.label)
      } else if (op.kind === 'set') {
        await source.write([{ op: 'set', id: existing, fields: { label: op.label } }])
        model.set(existing, op.label)
      } else {
        await source.write([{ op: 'remove', id: existing }])
        model.delete(existing)
      }
      assert.deepEqual(source.read().map(row => [row.id, row.fields.label]), [...model])
      assert.deepEqual(source.check(), [])
      steps++
    }
    const output = Papa.parse<string[]>(readFileSync(file, 'utf8'), { delimiter: ',', skipEmptyLines: true })
    assert.deepEqual(output.errors, [])
    assert.deepEqual(output.data.slice(1).map(([id, value]) => [id, /^'+[=+@\t\r-]/.test(value) ? value.slice(1) : value]), [...model])
  }), { seed: 20261125, numRuns: 200 })
  return { status: 'working', steps }
}

// Hash every complete record from an independent parser, including fields outside
// the contract. Streaming the digest avoids keeping a million JS arrays alive.
function inspect(file: string, entry: CsvCase, appended?: string[]) {
  const text = new TextDecoder(entry.encoding ?? 'utf-8').decode(readFileSync(file))
  const delimiter = entry.delimiter ?? ','
  const head = Papa.parse<string[]>(text, { preview: 1, delimiter })
  const hash = createHash('sha256')
  const row = (fields: string[]) => hash.update(JSON.stringify(fields)).update('\n')
  Papa.parse<string[]>(text, {
    delimiter, skipEmptyLines: 'greedy',
    step(result) { assert.deepEqual(result.errors, []); row(result.data) },
  })
  if (appended) row(appended)
  return { header: head.data[0] ?? [], digest: hash.digest('hex') }
}

function sourceErrorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined
}

async function exercise({ entry, fixture, scratch }: Fixture): Promise<CaseResult> {
  const file = join(scratch, 'data.csv')
  if (entry.generated === 'random') return randomRuns(file)
  if (entry.generated === 'million') {
    const records = Array.from({ length: 1_000_000 }, (_, i) => `${i + 1},row${i}\n`)
    writeFileSync(file, 'ID,Name\n' + records.join(''))
  } else {
    assert.ok(fixture)
    copyFileSync(fixture, file)
  }
  const original = digest(file)
  const history: Array<{ digest: string; restore: () => void }> = []
  try {
    const { header, digest: base } = entry.refusal ? { header: ['ID', 'Name'], digest: '' } : inspect(file, entry)
    const [idColumn = 'ID', valueColumn = 'Name'] = header
    const contract: CsvContract = { identifier: 'id', fields: {
      id: { column: idColumn, type: 'text', required: true },
      label: { column: valueColumn, type: 'text' },
    }, decimal: entry.decimal, dateFormat: entry.dateFormat, encoding: entry.encoding }
    if (entry.dateFormat) {
      contract.fields.amount = { column: 'Amount', type: 'number' }
      contract.fields.day = { column: 'Day', type: 'date' }
    }
    const source = csvConnector(file, contract)
    const readStart = performance.now()
    const count = source.read().length
    const readMs = Math.round(performance.now() - readStart)
    if (entry.generated === 'million') assert.equal(count, 1_000_000)
    await source.write([])
    assert.equal(digest(file), original, 'No-change write changed bytes')
    if (entry.refusal) throw new Error('Expected this file to be refused')
    const added = ['stress-new', 'Added label', ...header.slice(2).map(() => '')]
    const modified = added.map((s, i) => i === 1 ? 'Changed label' : s)
    const expectedAdd = inspect(file, entry, added).digest
    const expectedSet = inspect(file, entry, modified).digest
    const steps = [
      [{ op: 'add', fields: { id: added[0], label: added[1] } }, expectedAdd],
      [{ op: 'set', id: added[0], fields: { label: modified[1] } }, expectedSet],
      [{ op: 'remove', id: added[0] }, base],
    ] as const
    let writeMs = 0
    for (const [step, expected] of steps) {
      const previous = digest(file)
      const writeStart = performance.now()
      const result = (await source.prepare([step])).commit()
      writeMs += performance.now() - writeStart
      history.push({ digest: previous, restore: result.restore })
      if (inspect(file, entry).digest !== expected) return { status: 'damaged', reason: 'Independent CSV reader found an unintended change after ' + step.op }
    }
    let undoMs = 0
    for (const item of history.reverse()) {
      const undoStart = performance.now()
      item.restore()
      undoMs += performance.now() - undoStart
      if (digest(file) !== item.digest) return { status: 'damaged', reason: 'Undo failed byte comparison' }
    }
    assert.equal(digest(file), original)
    return { status: 'working', steps: 3, timings: { readMs, writeMs: Math.round(writeMs), undoMs: Math.round(undoMs) } }
  } catch (error) {
    const code = sourceErrorCode(error)
    if (digest(file) !== original) return { status: 'damaged', reason: String(error) }
    if (code && (entry.refusal?.includes(code) || (!entry.refusal && ['contract', 'unreadable', 'read-only', 'unknown-encoding'].includes(code)))) {
      return { status: 'refused', reason: code + ': ' + String(error) }
    }
    return { status: 'failed', reason: String(error) }
  }
}

exercise(JSON.parse(readFileSync(0, 'utf8'))).then(result => process.stdout.write(JSON.stringify(result))).catch(error => {
  process.stderr.write(String(error))
  process.exitCode = 1
})
