import { beforeAll, expect, it } from 'vitest'
import { runCorpus } from './shared.corpus'

let report: Awaited<ReturnType<typeof runCorpus>>
beforeAll(async () => { report = await runCorpus('csv') })

it('T-S-005 CSV and TSV round trips preserve the source, including a million rows', () => {
  expect(report.files.filter(r => r.status === 'damaged' || r.status === 'failed')).toEqual([])
  expect(report.timedOut).toBe(0)
  expect(report.percentWorking).toBeGreaterThanOrEqual(95)
  expect(report.files.find(r => r.name === 'million.csv')).toMatchObject({ status: 'working', steps: 3 })
  expect(report.timings['million.csv']).toEqual({ readMs: expect.any(Number), writeMs: expect.any(Number), undoMs: expect.any(Number) })
})

it('T-S-006 malformed and ambiguous sources remain byte-identical on refusal', () => {
  const refused = report.files.filter(r => !r.accepted)
  expect(refused.map(r => r.name).sort()).toEqual([
    'ambiguous-delimiter.csv', 'ambiguous.csv', 'binary.csv', 'empty.csv', 'latin-2.csv', 'mac-roman.csv', 'mixed.csv',
  ])
  for (const row of refused) {
    expect(row.status).toBe('refused')
    expect(row.reason).toMatch(/^(contract|unknown-encoding):/)
  }
})

it('T-S-007 200 seeded CSV sequences match the independent model at each of 12 steps', () => {
  expect(report.files.find(r => r.name === 'random-sequences')).toMatchObject({ status: 'working', steps: 2400 })
})
