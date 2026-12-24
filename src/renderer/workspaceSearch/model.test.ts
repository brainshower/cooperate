import { describe, expect, it } from 'vitest'
import type { WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { createSearchSession, rememberOverlayMode, searchOptionsFor } from './model'

describe('workspace search session model', () => {
  it('defaults to Ranked and preserves normalized result scores unchanged', () => {
    const results: WorkspaceSearchResult = {
      hits: [{ path: '/project/plan.pdf', section: 'p2', sectionLabel: 'p. 2', score: 0.37, snippet: 'needle' }],
      stats: { indexed: 1, total: 1, failed: 0, failures: [] },
    }

    const session = createSearchSession({ results })

    expect(session.mode).toBe('ranked')
    expect(session.results).toBe(results)
    expect(session.results?.hits[0].score).toBe(0.37)
  })

  it('restores the last mode selected during the current process session', () => {
    expect(createSearchSession({ mode: 'text' }).mode).toBe('text')
    expect(createSearchSession().mode).toBe('ranked')
    rememberOverlayMode('text')
    expect(createSearchSession().mode).toBe('text')

    // Leave the module-level session preference at its product default for the
    // rest of this file and for tests that import this module later.
    rememberOverlayMode('ranked')
  })

  it.each([
    ['ranked', { query: 'budget', mode: 'rank', limit: 20, includes: ['docs/**'], excludes: ['archive/**'], respectIgnore: true }],
    ['text', { query: 'budget', mode: 'literal', limit: 20, includes: ['docs/**'], excludes: ['archive/**'], respectIgnore: true, matchCase: true, wholeWord: true }],
  ] as const)('maps include and exclude filters in %s mode', (mode, expected) => {
    const session = createSearchSession({
      mode,
      query: 'budget',
      includes: ['docs/**'],
      excludes: ['archive/**'],
      matchCase: true,
      wholeWord: true,
    })

    expect(searchOptionsFor(session)).toStrictEqual(expected)
  })

  it('maps the regex flag only for Text requests and omits Text-only match flags from Ranked', () => {
    const text = searchOptionsFor(createSearchSession({
      mode: 'text',
      query: '^Budget$',
      isRegex: true,
      matchCase: true,
      wholeWord: true,
    }))
    const ranked = searchOptionsFor(createSearchSession({
      mode: 'ranked',
      query: '^Budget$',
      isRegex: true,
      matchCase: true,
      wholeWord: true,
    }))

    expect(text).toMatchObject({ mode: 'regex', matchCase: true, wholeWord: true })
    expect(ranked).toStrictEqual({
      query: '^Budget$',
      mode: 'rank',
      limit: 20,
      includes: [],
      excludes: [],
      respectIgnore: true,
    })
  })

  it('keeps field edits as local draft data until a caller explicitly derives request options', () => {
    const original = createSearchSession({ query: 'first' })
    const edited = { ...original, query: 'second', includes: ['notes/**'] }

    expect(original.query).toBe('first')
    expect(edited).toMatchObject({ query: 'second', includes: ['notes/**'] })
    expect(Object.prototype.hasOwnProperty.call(edited, 'request')).toBe(false)
  })
})
