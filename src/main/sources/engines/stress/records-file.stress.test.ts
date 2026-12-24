import { expect, it } from 'vitest'
import { runCorpus } from './shared.corpus'
it('T-S-010 / T-S-011 / T-S-016 safely round-trips the records-file corpus, refuses its expected refusals, and verifies 200 seeded plan sequences', async () => {
  const report = await runCorpus('records-file')
  expect(report.files.find((row) => row.name === 'random-sequences')?.steps).toBe(2400)
  expect(report.failed + report.damaged + report.timedOut).toBe(0)
  expect(report.percentWorking).toBeGreaterThanOrEqual(95)
}, 600_000)
