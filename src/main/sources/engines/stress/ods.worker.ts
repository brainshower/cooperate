import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { odsConnector } from '../ods/ods'
import { spreadsheetConnector } from '../spreadsheet/spreadsheetConnector'
import type { CaseResult, CorpusEntry } from './shared.corpus'
import { propose } from './propose'

async function exercise({ entry, fixture, scratch }: { entry: CorpusEntry; fixture?: string; scratch: string }): Promise<CaseResult> {
  const file = join(scratch, 'list.ods')
  if (fixture) copyFileSync(fixture, file)
  else writeFileSync(file, 'not an ODS archive')
  const before = readFileSync(file)
  if (entry.auto) {
    // A public-collection file: read it with the engine and with SheetJS and compare, then check every write is refused.
    const found = propose(file)
    if (typeof found === 'string') {
      if (!found.startsWith('SheetJS cannot read')) return { status: 'skipped', reason: found, stage: 'proposal' }
      // Nothing to compare with, but the engine must still not crash: it reads, or refuses with a reason.
      try {
        await odsConnector(file, { sheet: 'x', headerRow: 1, identifier: 'id', fields: { id: { column: 'ID', type: 'text' } } }).read()
        return { status: 'skipped', reason: 'engine read it, nothing to compare with (' + found + ')', stage: 'proposal' }
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
        return code === 'contract' ? { status: 'refused', reason: 'contract: ' + String(error) + ' (' + found + ')', stage: 'read' } : { status: 'failed', reason: String(error), stage: 'read' }
      }
    }
    const own = { sheet: found.sheet, headerRow: found.header, identifier: 'id', fields: { id: { column: found.id, type: 'text' }, label: { column: found.label, type: 'text' } } }
    const reader = odsConnector(file, own)
    let stage = 'read'
    try {
      const rows = await reader.read() as Array<{ id: unknown }>
      stage = 'compare'
      assert.deepEqual(rows.map(r => String(r.id ?? '').replace(/\r\n/g, '\n').trim()).filter(Boolean), found.ids, 'the engine read different identifiers from an independent reader')
      stage = 'write'
      for (const write of [reader.prepare, reader.write]) await assert.rejects(write(), { code: 'read-only' })
      assert.deepEqual(readFileSync(file), before, 'the file changed')
      return { status: 'working' }
    } catch (error) {
      if (!readFileSync(file).equals(before)) return { status: 'damaged', reason: String(error), stage }
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      const reason = String(error) + (error && typeof error === 'object' && 'details' in error ? ' ' + (JSON.stringify(error.details) ?? '').slice(0, 300) : '')
      if (stage === 'read' && ['contract', 'unreadable', 'read-only'].includes(code)) return { status: 'refused', reason: code + ': ' + reason, stage }
      return { status: 'failed', reason, stage }
    }
  }
  const spec = { sheet: 'List', headerRow: 1, identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, label: { column: 'Name', type: 'text' } } }
  const ods = odsConnector(file, spec)
  for (const write of [ods.prepare, ods.write]) await assert.rejects(write(), { code: 'read-only' })
  if (entry.refusal) {
    await assert.rejects(ods.read(), { code: 'contract' })
    assert.deepEqual(readFileSync(file), before)
    return { status: 'refused', reason: 'contract: invalid OpenDocument spreadsheet' }
  }
  const twin = spreadsheetConnector(resolve('src/main/sources/engines/stress/corpus/spreadsheet/libreoffice.xlsx'), spec)
  assert.deepEqual(await ods.read(), await twin.read())
  assert.deepEqual(await ods.snapshot(), await twin.snapshot())
  assert.deepEqual(await ods.check(), [])
  assert.deepEqual(readFileSync(file), before)
  return { status: 'working' }
}
exercise(JSON.parse(readFileSync(0, 'utf8'))).then(result => process.stdout.write(JSON.stringify(result))).catch(error => {
  process.stderr.write(String(error))
  process.exitCode = 1
})
