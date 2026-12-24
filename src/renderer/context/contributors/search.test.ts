// Test Plan: context-service §4.1.20
import { describe, expect, it } from 'vitest'
import type { PanelSearchState } from '../../../shared/types'
import { contributeSearch, nonDefaultFilters } from './search'

const hit = { path: '/ws/notes.txt', section: 'l3', sectionLabel: 'L3', snippet: 'negotiation exactneedle', line: 3 }

describe('search contributor (REQ-020)', () => {
  it('T-U-034 no chosen row → search(panelId, query) with mode, non-default filters and resultCount; chosen row → search › file', () => {
    const search: PanelSearchState = { workspaceId: 'ws', query: 'negotiation', mode: 'text', matchCase: true, includes: ['*.txt'], respectIgnore: false, results: { hits: [hit], stats: { indexed: 1, total: 1, failed: 0, failures: [] } } }
    const unchosen = contributeSearch('p-9', search, { hit, userChosen: false })
    expect(unchosen.levels).toStrictEqual([{
      kind: 'search', id: 'p-9', label: 'negotiation',
      detail: { truncated: false, mode: 'text', filters: { includes: ['*.txt'], matchCase: true, respectIgnore: false }, resultCount: 1 },
    }])
    const empty = contributeSearch('p-9', { workspaceId: 'ws', query: 'absent', results: { hits: [], stats: { indexed: 1, total: 1, failed: 0, failures: [] } } }, { hit: null, userChosen: false })
    expect(empty.levels[0].detail).toStrictEqual({ truncated: false, mode: 'ranked', filters: {}, resultCount: 0 })

    // The column is the first match's start, 1-based (offset 12 → 13);
    // a reader without a column falls back to 1.
    const chosen = contributeSearch('p-9', search, { hit, userChosen: true, column: 13 })
    expect(chosen.levels).toStrictEqual([
      { kind: 'search', id: 'p-9', label: 'negotiation' },
      { kind: 'file', id: '/ws/notes.txt', label: 'notes.txt', position: { line: 3, column: 13 }, detail: { truncated: false, text: 'negotiation exactneedle' } },
    ])
    expect(contributeSearch('p-9', search, { hit, userChosen: true }).levels[1].position).toStrictEqual({ line: 3, column: 1 })
    // A match past offset 60. The runtime windows the snippet
    // 60 characters before the match, so a column measured on the snippet reads
    // 61; the hit's own `column` (measured on the source line) is 102 and wins.
    const sourceLine = `${'x'.repeat(100)} needle tail`
    const windowStart = 101 - 60
    const late = { path: '/ws/long.txt', section: 'l9', sectionLabel: 'L9', snippet: sourceLine.slice(windowStart, windowStart + 240), line: 9, column: 102 }
    expect(late.snippet.indexOf('needle')).toBe(60)
    const lateChosen = contributeSearch('p-9', search, { hit: late, userChosen: true, column: late.snippet.indexOf('needle') + 1 })
    expect(lateChosen.levels[1].position).toStrictEqual({ line: 9, column: 102 })
    expect(lateChosen.levels[1].detail?.text).toBe(late.snippet)
    const ranked = contributeSearch('p-9', { ...search, mode: 'ranked' }, { hit: { ...hit, line: undefined }, userChosen: true })
    expect(ranked.levels[1]).toStrictEqual({ kind: 'file', id: '/ws/notes.txt', label: 'notes.txt', detail: { truncated: false } })
    // The surface's live mode wins over a panel record that still says ranked.
    const liveText = contributeSearch('p-9', { ...search, mode: 'ranked' }, { hit, userChosen: true, mode: 'text', column: 13 })
    expect(liveText.levels[1]).toMatchObject({ kind: 'file', position: { line: 3, column: 13 }, detail: { text: 'negotiation exactneedle' } })
    expect(contributeSearch('p-9', { ...search, mode: 'ranked' }, { hit, userChosen: false, mode: 'text' }).levels[0].detail?.mode).toBe('text')
    // The results list never travels.
    expect(JSON.stringify(chosen)).not.toContain('"hits"')
  })

  it('carries only the non-default filter fields', () => {
    expect(nonDefaultFilters({ workspaceId: 'ws', query: 'q', includes: [], excludes: [], isRegex: false, matchCase: false, wholeWord: false, respectIgnore: true })).toStrictEqual({})
    expect(nonDefaultFilters({ workspaceId: 'ws', query: 'q', excludes: ['node_modules'], isRegex: true, wholeWord: true })).toStrictEqual({ excludes: ['node_modules'], isRegex: true, wholeWord: true })
  })
})
