import { expect, it } from 'vitest'
import { runCorpus } from './shared.corpus'

it('T-S-004 Calc ODS files read like their XLSX twins, with every write refused', async () => {
  const report = await runCorpus('ods')
  expect(report.files.map(file => [file.name, file.status])).toEqual([['libreoffice.ods', 'working'], ['damaged.ods', 'refused']])
  expect(report.timedOut).toBe(0)
})
