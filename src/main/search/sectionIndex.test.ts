// Video Support — the generic BM25 section index (REQ-016 AC2), which browser
// page search and transcript search share.
// Test Plan: video-support §4.3.5
import { afterEach, describe, expect, it } from 'vitest'
import { orQuery, SectionIndex } from './sectionIndex'

const open: SectionIndex[] = []
const make = (...args: ConstructorParameters<typeof SectionIndex>) => { const index = new SectionIndex(...args); open.push(index); return index }
afterEach(() => { while (open.length) open.pop()!.close() })

describe('SectionIndex (REQ-016 AC2)', () => {
  const sections = [
    { key: 'a', label: 'Intro', text: 'We met to plan the launch and talk about budgets.' },
    { key: 'b', label: 'Dates', text: 'The deadline moved. The deadline is now Friday, and the deadline is firm.' },
    { key: 'c', label: 'Risks', text: 'One deadline risk: the export button breaks on large files.' },
    { key: 'd', label: 'Other', text: 'Nothing about schedules here at all.' },
  ]

  it('T-U-034 ranks by BM25, best first, with scores relative to the best', () => {
    const hits = make(sections).search('deadline')
    expect(hits.map(h => h.key)).toStrictEqual(['b', 'c'])
    expect(hits[0].score).toBe(1)
    expect(hits[1].score).toBeGreaterThan(0)
    expect(hits[1].score).toBeLessThan(1)
    expect(hits[0].label).toBe('Dates')
  })

  it('T-U-034 query terms are OR-ed', () => {
    expect(make(sections).search('budgets export').map(h => h.key).sort()).toStrictEqual(['a', 'c'])
  })

  it('T-U-034 porter stemming matches related forms', () => {
    const index = make(sections)
    expect(index.search('deadlines').map(h => h.key)).toStrictEqual(['b', 'c'])
    expect(index.search('breaking').map(h => h.key)).toStrictEqual(['c'])
  })

  it('T-U-034 snippets come from the matching text; limit caps the hits', () => {
    const index = make(sections)
    const [hit] = index.search('export', { limit: 1 })
    expect(hit.snippet).toContain('export button')
    expect(index.search('the', { limit: 2 })).toHaveLength(2)
  })

  it('T-U-034 groups are searched only when asked for; equal ranks keep order; read returns text', () => {
    const index = make([
      { key: 'w1', label: '', text: 'alpha beta', order: 20 },
      { key: 'w0', label: '', text: 'alpha beta', order: 10 },
      { key: 'w0|Sam', label: '', text: 'gamma', order: 10, group: 'speaker:sam' },
    ])
    expect(index.search('alpha').map(h => h.key)).toStrictEqual(['w0', 'w1'])
    expect(index.search('gamma')).toStrictEqual([])
    expect(index.search('gamma', { group: 'speaker:sam' }).map(h => h.key)).toStrictEqual(['w0|Sam'])
    expect(index.read('w1')).toBe('alpha beta')
    expect(index.read('nope')).toBeNull()
    expect(index.bytes).toBeGreaterThan(0)
  })

  it('T-U-034 a query with no words gives no hits; quotes are escaped', () => {
    const index = make(sections)
    expect(index.search('  ... !!! ')).toStrictEqual([])
    expect(orQuery('a "b" c')).toBe('"a" OR "b" OR "c"')
    expect(orQuery('---')).toBeNull()
  })
})
