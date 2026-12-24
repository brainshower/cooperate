// A CSV contract's yes and no words, for the whole file or one field (REQ-010 c1, REQ-016 c3), and
// dates as YYYY-MM-DD to actions (REQ-010 c6; Test Plan T-U-044). All data is made up.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { englishT } from '../../../../shared/i18n'
import { csvConnector } from './csvConnector'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'csv-dates-words-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const id = { column: 'ID', type: 'text', required: true }
function open(text, contract) {
  const path = join(dir, 'list.csv'); writeFileSync(path, text)
  return { c: csvConnector(path, { format: 'csv', identifier: 'id', ...contract, fields: { id, ...contract.fields } }), disk: () => readFileSync(path, 'utf8') }
}

describe("a contract's yes and no words", () => {
  const fields = { paid: { column: 'Paid', type: 'yesno' }, sent: { column: 'Sent', type: 'yesno', values: ['y', 'n'] } }
  const text = 'ID,Paid,Sent\na,ja,y\nb, NEIN ,N\n'

  it("T-U-044 the contract's words are read and written by every yes/no field; a field's own words win", async () => {
    const { c, disk } = open(text, { yesno: ['ja', 'nein'], fields })
    expect(c.read().map(row => row.fields)).toEqual([{ id: 'a', paid: true, sent: true }, { id: 'b', paid: false, sent: false }])
    expect(c.check()).toEqual([])
    const done = await (await c.prepare([{ op: 'set', id: 'a', fields: { paid: false, sent: false } }, { op: 'add', fields: { id: 'c', paid: true, sent: true } }])).commit()
    expect(disk()).toBe('ID,Paid,Sent\na,nein,n\nb, NEIN ,N\nc,ja,y\n')
    await done.restore()
    expect(disk()).toBe(text)
  })
  it("T-U-044 with the contract's words, yes and no are problems, and a word of another language is refused", async () => {
    const { c, disk } = open('ID,Paid\na,yes\nb,ja\n', { yesno: ['ja', 'nein'], fields: { paid: fields.paid } })
    const problem = englishT('engines:csv.notWords', { words: ['ja', 'nein'] })
    expect(c.check()).toEqual([{ id: 'a', row: 2, field: 'paid', problem }])
    await expect(c.write([{ op: 'set', id: 'b', fields: { paid: 'no' } }])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'b', field: 'paid', problem }] })
    expect(disk()).toBe('ID,Paid\na,yes\nb,ja\n')
  })
  it.each([['a word', 'ja'], ['one word', ['ja']], ['three words', ['ja', 'nein', 'nie']]])('T-U-044 %s for the contract is a contract error', (_name, yesno) => {
    const { c } = open(text, { yesno, fields })
    expect(() => c.read()).toThrow(expect.objectContaining({ code: 'contract', message: englishT('engines:csv.yesnoWords') }))
  })
})

describe('dates with no date format of their own', () => {
  const fields = { day: { column: 'Day', type: 'date' }, note: { column: 'Note', type: 'text' } }
  const text = 'ID,Day,Note\na,2026-01-02T10:30:00Z,x\nb,2026-01-03,y\n'
  const problem = englishT('engines:csv.notADate')

  it('T-U-044 a cell with a date and time is a row with a problem, read as it is', () => {
    const { c, disk } = open(text, { fields })
    expect(c.read().map(row => row.fields.day)).toEqual(['2026-01-02T10:30:00Z', '2026-01-03'])
    expect(c.check()).toEqual([{ id: 'a', row: 2, field: 'day', problem }])
    expect(disk()).toBe(text)
  })
  it.each(['2026-01-02T10:30:00Z', '2026-01-02T10:30:00', '2026-01-02T10:30:00+03:30', '2026-01-02T00:00:00.000Z'])('T-U-044 a new date and time (%s) is refused, changed to and added, and the file keeps its bytes', async day => {
    const { c, disk } = open(text, { fields })
    for (const step of [{ op: 'set', id: 'b', fields: { day } }, { op: 'add', fields: { id: 'c', day } }]) {
      await expect(c.write([step])).rejects.toMatchObject({ code: 'contract', details: [expect.objectContaining({ field: 'day', problem })] })
    }
    expect(disk()).toBe(text)
    expect(readdirSync(dir)).toEqual(['list.csv'])
  })
  it('T-U-044 the row with the date and time keeps its cell when another field changes, and takes a day', async () => {
    const { c, disk } = open(text, { fields })
    await c.write([{ op: 'set', id: 'a', fields: { note: 'z' } }])
    expect(disk()).toBe(text.replace('Z,x', 'Z,z'))
    await c.write([{ op: 'set', id: 'a', fields: { day: '2026-01-02' } }])
    expect(disk()).toBe('ID,Day,Note\na,2026-01-02,z\nb,2026-01-03,y\n')
    expect(c.check()).toEqual([])
  })
  it('T-U-044 in the row with the date and time, another one is refused, and the same one changes nothing', async () => {
    const { c, disk } = open(text, { fields })
    await expect(c.write([{ op: 'set', id: 'a', fields: { day: '2026-02-03T10:30:00Z' } }])).rejects.toMatchObject({ code: 'contract', details: [{ id: 'a', row: 2, field: 'day', problem }] })
    await c.write([{ op: 'set', id: 'a', fields: { day: '2026-01-02T10:30:00Z' } }])
    expect(disk()).toBe(text)
  })
  it('T-U-044 an empty date format is as none', () => {
    const { c } = open(text, { dateFormat: '', fields })
    expect(c.check()).toEqual([{ id: 'a', row: 2, field: 'day', problem }])
  })
})
