// Test Plan: provenance-foundations §4.3.3
import { afterEach, describe, expect, it, test } from 'vitest'
import { BrowserPageSearchCache, splitPageSections } from './pageSearch'

const context = { ownerId: 1, panelId: 'p', guestId: 10, generation: 0, url: 'https://example.test/docs' }
const content = (markdown: string) => ({ empty: false as const, markdown, chars: markdown.length, estimatedTokens: Math.ceil(markdown.length / 4) })
const caches: BrowserPageSearchCache[] = []
function cache(options: ConstructorParameters<typeof BrowserPageSearchCache>[0] = {}) {
  const result = new BrowserPageSearchCache(options); caches.push(result); return result
}
afterEach(() => caches.splice(0).forEach(c => c.close()))

test('splits headings outside code, retains preambles and makes duplicate labels unique', () => {
  const markdown = 'Intro\n\n# Pricing\nSeats\n\n## Detail\nMore\n\n```md\n# Fake\n```\n\nPricing\n=======\nFinal\n'
  const sections = splitPageSections(markdown)
  expect(sections.map(s => s.text).join('')).toBe(markdown)
  expect(sections.map(s => s.label)).toStrictEqual(['§ Page', '§ Pricing', '§ Detail', '§ Pricing'])
  expect(new Set(sections.map(s => s.section)).size).toBe(4)
})
test.each(['😀'.repeat(9001), '# Huge\n' + 'word '.repeat(9000), '| A | B |\n|---|---|\n' + '| x | y |\n'.repeat(1000)])('bounds oversized content without losing characters', markdown => {
  const sections = splitPageSections(markdown)
  expect(sections.map(s => s.text).join('')).toBe(markdown)
  expect(sections.every(s => [...s.text].length <= 4000)).toBe(true)
  expect(sections.length).toBeGreaterThan(1)
})

test('bounds labels and handles from unusually long headings', () => {
  const sections = splitPageSections('# ' + 'Heading'.repeat(1000) + '\nContent')
  expect(sections.every(s => [...s.label].length < 150 && s.section.length < 200)).toBe(true)
})

describe('in-memory page search', () => {
  function index(c: BrowserPageSearchCache, markdown = '# Pricing\nPricing seats cost $10.\n\n# History\nOrigins of the company.') {
    const ticket = c.begin(context)
    c.commit(context, ticket.snapshot, content(markdown))
    return ticket.snapshot
  }
  it('ranks bounded section hits and reads only the matching snapshot section', () => {
    const c = cache(), snapshot = index(c)
    const result = c.search(context, snapshot, 'pricing', 5)
    expect(result).toMatchObject({ panelId: 'p', url: context.url })
    expect(result.hits).toHaveLength(1)
    expect(result.hits[0]).toMatchObject({ sectionLabel: '§ Pricing', score: 1 })
    expect(result.hits[0].snippet.length).toBeLessThanOrEqual(240)
    expect(c.read(context, result.hits[0].section)).toMatchObject({ markdown: '# Pricing\nPricing seats cost $10.\n\n' })
    expect(c.begin(context)).toMatchObject({ snapshot, cached: true })
    expect(c.search(context, snapshot, '" + OR * !!!', 5).hits).toStrictEqual([])
    expect(c.search(context, snapshot, 'missing', 5).hits).toStrictEqual([])
    expect(c.search(context, snapshot, 'pricing history', 1).hits).toHaveLength(1)
  })
  it('keeps ranks independent of other pages and rejects handles from another panel', () => {
    const c = cache(), snapshot = index(c), first = c.search(context, snapshot, 'pricing history', 5)
    const other = { ...context, panelId: 'other', guestId: 11 }
    const ticket = c.begin(other); c.commit(other, ticket.snapshot, content('Pricing '.repeat(500)))
    expect(c.search(context, snapshot, 'pricing history', 5)).toStrictEqual(first)
    expect(() => c.read(other, first.hits[0].section)).toThrow('stale-section')
  })
  it('refresh supersedes even identical snapshots and in-flight extractions', () => {
    const c = cache(), snapshot = index(c), handle = c.search(context, snapshot, 'pricing', 5).hits[0].section
    const next = c.begin(context, true)
    expect(next.snapshot).not.toBe(snapshot)
    expect(() => c.read(context, handle)).toThrow('stale-section')
    expect(() => c.commit(context, snapshot, content('Old'))).toThrow('stale-section')
    c.commit(context, next.snapshot, content('# Pricing\nUpdated prices.'))
    expect(() => c.search(context, snapshot, 'pricing', 5)).toThrow('stale-section')
  })
  it('purges expired, navigated and invalidated snapshots including pending tickets', () => {
    let now = 0
    const c = cache({ now: () => now }), snapshot = index(c)
    const handle = c.search(context, snapshot, 'pricing', 5).hits[0].section
    now = 15 * 60_000
    expect(() => c.read(context, handle)).toThrow('stale-section')
    const pending = c.begin(context)
    c.invalidate(context.ownerId, context.panelId)
    expect(() => c.commit(context, pending.snapshot, content('late'))).toThrow('stale-section')
    const current = index(c)
    expect(() => c.search({ ...context, generation: 1 }, current, 'pricing', 5)).toThrow('stale-section')
  })
  it('evicts least recently used pages and bounds SQLite allocation', () => {
    let now = 0
    const c = cache({ maxPages: 2, now: () => ++now }), first = index(c)
    const other = { ...context, panelId: 'q', guestId: 11 }
    const second = c.begin(other); c.commit(other, second.snapshot, content('# Other\nOther content'))
    c.search(context, first, 'pricing', 5)
    const third = { ...other, panelId: 'r' }, ticket = c.begin(third)
    c.commit(third, ticket.snapshot, content('# Third\nThird content'))
    expect(() => c.search(other, second.snapshot, 'other', 5)).toThrow('stale-section')
    expect(c.search(context, first, 'pricing', 5).hits).toHaveLength(1)
    const tiny = cache({ maxBytes: 1 }), t = tiny.begin(context)
    expect(() => tiny.commit(context, t.snapshot, content('text'))).toThrow('page-too-large')
  })
  it('rejects oversized pages and invalid queries and limits without truncation', () => {
    const c = cache(), snapshot = c.begin(context).snapshot
    expect(() => c.commit(context, snapshot, content('x'.repeat(2 * 1024 * 1024 + 1)))).toThrow('page-too-large')
    const good = index(c)
    expect(() => c.search(context, good, '', 5)).toThrow('query-required')
    expect(() => c.search(context, good, 'pricing', 21)).toThrow('invalid-search-limit')
  })
  it('returns empty extraction reasons with no hits', () => {
    const c = cache(), t = c.begin(context)
    c.commit(context, t.snapshot, { empty: true, reason: 'no-content' })
    expect(c.search(context, t.snapshot, 'pricing', 5)).toMatchObject({ hits: [], empty: true, reason: 'no-content' })
  })

  it('preserves bot-challenge through the search cache', () => {
    const c = new BrowserPageSearchCache()
    const t = c.begin(context)
    c.commit(context, t.snapshot, { empty: true, reason: 'bot-challenge' })
    expect(c.search(context, t.snapshot, 'pricing', 5)).toMatchObject({
      hits: [],
      empty: true,
      reason: 'bot-challenge',
    })
    c.close()
  })
})

test('T-I-25.1.25 cached searches and section reads identify the captured page', () => {
  const c = cache(), ticket = c.begin(context)
  const page = { url: context.url, title: 'Berylmoon' }
  c.commit(context, ticket.snapshot, { ...content('Planets'), ...page })
  const result = c.search(context, ticket.snapshot,'Planets')
  expect(result).toMatchObject(page)
  expect(c.read(context,result.hits[0].section)).toMatchObject(page)
})
test('T-I-25.1.27 blocked results have no address', () => {
  const c = cache(), ticket = c.begin(context)
  c.commit(context,ticket.snapshot,{empty:true,reason:'bot-challenge'})
  expect(c.search(context,ticket.snapshot,'Planets')).not.toHaveProperty('url')
})
