import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { csvConnector } from './csvConnector'
import { dateCodec } from './values'

it('preserves literal characters immediately before a date token and multiline separators', () => {
  for (const [format, text] of [['YDD.MM.YYYY', 'Y03.02.2024'], ['DD\nMM\nYYYY', '03\n02\n2024']]) {
    const dates = dateCodec(format)
    expect(dates.read(text)).toBe('2024-02-03')
    expect(dates.write('2024-02-03')).toBe(text)
  }
})

it('an empty plan over a whitespace-only header preserves its bytes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'csv-blank-header-'))
  try {
    const path = join(root, 'blank.csv')
    const original = Buffer.from('   \n')
    writeFileSync(path, original)
    const source = csvConnector(path, { identifier: 'id', fields: { id: { type: 'text', column: '' } } })
    expect(source.read()).toEqual([])
    expect(await source.write([])).toEqual({ changed: [] })
    expect(readFileSync(path)).toEqual(original)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
