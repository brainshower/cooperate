import { beforeAll, expect, it } from 'vitest'
import { runCorpus } from './shared.corpus'
import { knownBugs } from './knownBugs'

// The pinned public collections (REQ-058 criterion 1.2), run with a contract guessed from each
// file's first list. Needs the local cache: `node scripts/spreadsheet-collections.mjs`.
let report: Awaited<ReturnType<typeof runCorpus>>
let ods: Awaited<ReturnType<typeof runCorpus>>
beforeAll(async () => {
  report = await runCorpus('spreadsheet', process.cwd(), { collections: true, report: 'spreadsheet-collections' })
  ods = await runCorpus('ods', process.cwd(), { collections: true, report: 'ods-collections' })
}, 3_600_000)

const unexpected = (r: typeof report) => r.files.filter(f => (['damaged', 'failed'].includes(f.status) || f.timedOut) && !knownBugs[f.name])
it('T-S-017 no public-collection workbook is damaged, fails or hangs, apart from the known bugs', () => {
  expect(unexpected(report).map(f => [f.name, f.status, f.stage, f.reason])).toEqual([])
})
it('T-S-018 the known bugs still show, so a fix is noticed and the entry retired', () => {
  for (const name of Object.keys(knownBugs).filter(key => !key.includes(' :: ') && !key.startsWith('made-up: '))) {
    const row = [...report.files, ...ods.files].find(f => f.name === name)
    expect(row, name).toBeDefined()
    expect(row!.status === 'failed' || row!.status === 'damaged' || row!.timedOut === true, name + ' now works: remove it from knownBugs').toBe(true)
  }
})
it('T-S-019 public-collection ODS files read like an independent reader and refuse every write', () => {
  expect(unexpected(ods).map(f => [f.name, f.status, f.stage, f.reason])).toEqual([])
})
it('T-S-020 every refusal in the collections carries an engine reason, and every file is accounted for', () => {
  for (const r of [report, ods]) {
    for (const f of r.files.filter(x => x.status === 'refused' && !x.timedOut)) expect(f.reason, f.name).toMatch(/^[a-z-]+: /)
    expect(r.working + r.refused + r.damaged + r.failed + r.skipped, r.engine).toBe(r.total)
  }
})
