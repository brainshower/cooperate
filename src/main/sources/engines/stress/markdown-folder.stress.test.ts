import { expect, it } from 'vitest'
import { runCorpus } from './shared.corpus'
it('T-S-012 / T-S-013 / T-S-016 safely round-trips the markdown-folder corpus, refuses its expected refusals, and verifies 200 seeded plan sequences', async () => {
  const report = await runCorpus('markdown-folder')
  expect(report.files.find((row) => row.name === 'random-sequences')?.steps).toBe(2400)
  expect(report.failed + report.damaged + report.timedOut).toBe(0)
  expect(report.percentWorking).toBeGreaterThanOrEqual(95)
}, 600_000)
