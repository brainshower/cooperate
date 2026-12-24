// A date in a records file is a calendar day: one with a time of day is a problem in the file and
// refused in a write (REQ-010 c6, T-U-048). All data is made up.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { englishT } from '../../../../shared/i18n'
import { jsonConnector } from './recordsFile'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'records-dates-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const problem = englishT('engines:shared.notADate')
const TIMES = ['2026-01-02T10:30:00Z', '2026-01-02T10:30:00', '2026-01-02T10:30:00+03:30', '2026-01-02T00:00:00.000Z']
function open(format, text, type = 'date') {
  const path = join(dir, 'things.' + format); writeFileSync(path, text)
  const c = jsonConnector(path, { format, identifier: 'id', fields: { id: { type: 'text' }, day: { type } } })
  return { c, disk: () => readFileSync(path, 'utf8') }
}
const files = {
  json: day => `[{"id":"a","day":${JSON.stringify(day)}},{"id":"b","day":"2026-01-03"}]`,
  yaml: day => `- id: a\n  day: ${JSON.stringify(day)}\n- id: b\n  day: 2026-01-03\n`,
}
for (const format of ['json', 'yaml']) {
  it.each(TIMES)(`T-U-048 ${format}: %s is a row with a problem, read as it is, and a day fixes it`, async day => {
    const { c, disk } = open(format, files[format](day))
    expect(c.read().map(row => row.fields.day)).toEqual([day, '2026-01-03'])
    expect(c.check()).toEqual([{ id: 'a', row: 0, field: 'day', problem }])
    await c.write([{ op: 'set', id: 'b', fields: { day: null } }])
    await c.write([{ op: 'set', id: 'a', fields: { day: '2026-01-02' } }])
    expect(c.check()).toEqual([])
    expect(disk()).toContain('"2026-01-02"')
  })
  it.each(TIMES)(`T-U-048 ${format}: a new %s is refused, changed to and added, and the file keeps its bytes`, async day => {
    const text = files[format]('2026-01-01'), { c, disk } = open(format, text)
    for (const step of [{ op: 'set', id: 'b', fields: { day } }, { op: 'add', fields: { id: 'c', day } }]) {
      await expect(c.write([step])).rejects.toMatchObject({ code: 'contract', details: [expect.objectContaining({ field: 'day', problem })] })
    }
    expect(disk()).toBe(text)
    expect(readdirSync(dir)).toEqual(['things.' + format])
  })
}
const twoFields = (format, text) => {
  const path = join(dir, 'things.' + format); writeFileSync(path, text)
  return { c: jsonConnector(path, { format, identifier: 'id', fields: { id: { type: 'text' }, note: { type: 'text' }, day: { type: 'date' }, n: { type: 'number' } } }), disk: () => readFileSync(path, 'utf8') }
}
for (const format of ['json', 'yaml']) {
  const at = (day, note = 'x') => format === 'json' ? `[{"id":"a","note":"${note}","day":${JSON.stringify(day)}}]` : `- id: a\n  note: ${note}\n  day: ${JSON.stringify(day)}\n`
  it.each(TIMES)(`T-U-048 ${format}: the other fields of a record with a %s already there can be changed, and it stays as it is; another time is refused`, async day => {
    const { c, disk } = twoFields(format, at(day))
    await c.write([{ op: 'set', id: 'a', fields: { note: 'new' } }])
    expect(disk()).toBe(at(day, 'new'))
    await c.write([{ op: 'set', id: 'a', fields: { day, note: 'newer' } }])
    expect(disk()).toBe(at(day, 'newer'))
    for (const other of ['2026-03-04T10:30:00Z', day.replace('02T', '03T'), '2026-01-02 10:30', 'soon'])
      await expect(c.write([{ op: 'set', id: 'a', fields: { day: other } }])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'a', field: 'day', problem }] })
    expect(disk()).toBe(at(day, 'newer'))
  })
  it.each(['2026-01-02T', '2026-01-02T10', 'x2026-01-02T10:30', '2026-01-02x10:30', '2026-02-30T10:30', '2026-13-01T10:30:00Z', 'soon'])(`T-U-048 ${format}: any other bad day already there (%s) stops no other change, and no other bad day goes in`, async day => {
    const { c, disk } = twoFields(format, at(day))
    await c.write([{ op: 'set', id: 'a', fields: { note: 'new' } }])
    expect(disk()).toBe(at(day, 'new'))
    await expect(c.write([{ op: 'set', id: 'a', fields: { day: 'later' } }])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'a', field: 'day', problem }] })
    expect(disk()).toBe(at(day, 'new'))
    await c.write([{ op: 'set', id: 'a', fields: { day: '2026-01-04' } }])
    expect(c.check()).toEqual([])
  })
  it(`T-U-048 ${format}: beside a time already there, any other problem is refused, and so is a new record with a time`, async () => {
    const { c, disk } = twoFields(format, at(TIMES[0]))
    await expect(c.write([{ op: 'set', id: 'a', fields: { n: 'x' } }])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'a', field: 'n' }] })
    await expect(c.write([{ op: 'set', id: 'a', fields: { note: 'y' } }, { op: 'add', fields: { id: 'b', day: TIMES[0] } }])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'b', field: 'day', problem }] })
    await c.write([{ op: 'set', id: 'a', fields: { id: 'z' } }])
    expect(disk()).toContain(TIMES[0])
  })
}
it("T-U-048 a time of YAML 1.1's own is a problem in a date field, and text in a text field", () => {
  const text = '%YAML 1.1\n---\n- id: a\n  day: 2026-01-02 10:30:00\n- id: b\n  day: 2026-01-03\n'
  expect(open('yaml', text).c.check()).toEqual([{ id: 'a', row: 0, field: 'day', problem }])
  const { c } = open('yaml', text, 'text')
  expect(c.check()).toEqual([])
  expect(c.read().map(row => row.fields.day)).toEqual(['2026-01-02T10:30:00.000Z', '2026-01-03'])
})
it('T-U-048 a date field outside the records is a day too', async () => {
  const path = join(dir, 'things.json'); writeFileSync(path, '{"updated":"2026-01-02T10:30:00Z","items":[{"id":"a"}]}')
  const c = jsonConnector(path, { format: 'json', records: 'items', identifier: 'id', fields: { id: { type: 'text' }, note: { type: 'text' } }, fileFields: { updated: { path: 'updated', type: 'date', onWrite: 'today' } } })
  expect(c.check()).toEqual([{ id: null, field: 'updated', problem }])
  await expect(c.write([{ op: 'set', id: 'a', fields: { note: 'x' } }], { today: '2026-11-28T10:00:00Z' })).rejects.toMatchObject({ code: 'contract', message: englishT('engines:records.todayDate', { today: '2026-11-28T10:00:00Z' }) })
  await c.write([{ op: 'set', id: 'a', fields: { note: 'x' } }], { today: '2026-11-28' })
  expect(readFileSync(path, 'utf8')).toBe('{"updated":"2026-11-28","items":[{"id":"a","note":"x"}]}')
})
