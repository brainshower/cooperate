import { beforeAll, expect, it } from 'vitest'
import { runCorpus } from './shared.corpus'

let report: Awaited<ReturnType<typeof runCorpus>>
beforeAll(async () => { report = await runCorpus('spreadsheet') }, 1_200_000)
it('T-S-001 validates spreadsheet edits independently and undoes them byte-for-byte', () => {
  expect(report.files.filter(r => r.status === 'damaged' || r.status === 'failed')).toEqual([])
  expect(report.timedOut).toBe(0)
  expect(report.percentWorking).toBeGreaterThanOrEqual(95)
})
it('T-S-002 safely refuses encrypted, binary, macro-enabled and damaged workbooks', () => {
  for (const row of report.files.filter(file => !file.accepted)) {
    expect(row.status, row.name).toBe('refused')
    expect(row.reason).toMatch(/^(contract|unreadable|read-only):/)
  }
})
it('T-S-003 checks the 100,000-row workbook and measures read and write times', () => {
  const large = report.files.find(file => file.name === '100000-rows.xlsx')
  expect(large).toMatchObject({ status: 'working', steps: 3 })
  expect(large?.reason).toMatch(/100000 rows, read \d+ms, writes \d+ms/)
  expect(report.timings['100000-rows.xlsx']).toEqual({ readMs: expect.any(Number), writeMs: expect.any(Number), undoMs: expect.any(Number) })
})
it('T-S-007 checks each operation of 200 seeded spreadsheet sequences', () => {
  expect(report.files.find(file => file.name === 'random-sequences')).toMatchObject({ status: 'working', steps: 2400 })
})
