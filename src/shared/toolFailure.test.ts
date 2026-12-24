// Test Plan: journal-improvements §3.1
import { describe, expect, it } from 'vitest'
import {
  CAUSE_LIMIT, clipCause, completeToolFailure, hostOf, isToolFailure, refuseOnFailure, scrubText,
  toolFailure, toolFailureCode, toolFailureFromError, toolFailureProblems,
} from './toolFailure'

describe('T-U-24.3.12 the one failure shape', () => {
  it('builds a failure with its context, dropping what is empty, and refuses a code that is not a token', () => {
    expect(toolFailure('no-claim', 'Claim the panel first.', { action: 'browser_click', panelId: 'p', host: undefined, next: '' }))
      .toStrictEqual({ ok: false, code: 'no-claim', message: 'Claim the panel first.', action: 'browser_click', panelId: 'p' })
    expect(toolFailure('Not A Token!', 'x y').code).toBe('tool-error')
    expect(toolFailure('timeout', 'Waited too long.', { waitedMs: 10_000.6 }).waitedMs).toBe(10_001)
  })

  it('keeps a reply\u2019s own code and message: codes are fingerprints', () => {
    expect(completeToolFailure({ ok: false, code: 'no-such-map', message: 'No map is named Plans.' }, { action: 'map_get', fallbackMessage: 'fallback' }))
      .toStrictEqual({ ok: false, code: 'no-such-map', message: 'No map is named Plans.', action: 'map_get' })
  })

  it('reads a code and its sentence from an error string, and makes prose with no code the sentence', () => {
    expect(completeToolFailure({ error: 'stale-section: Search again.' }, { action: 'browser_read', fallbackMessage: 'f' }))
      .toMatchObject({ code: 'stale-section', message: 'Search again.' })
    expect(completeToolFailure({ error: 'Board not found' }, { action: 'kanban_get', fallbackCode: 'kanban-get-failed', fallbackMessage: 'f' }))
      .toMatchObject({ code: 'kanban-get-failed', message: 'Board not found' })
    expect(completeToolFailure({ error: 'timeout' }, { action: 'browser_read', fallbackMessage: 'The call timed out.' }))
      .toMatchObject({ code: 'timeout', message: 'The call timed out.' })
  })

  it('turns a page address into its host and drops the address', () => {
    const failure = completeToolFailure({ error: 'navigation-timeout', url: 'https://shop.example.test/cart?session=secret' }, { action: 'browser_navigate', fallbackMessage: 'The page did not load.' })
    expect(failure.host).toBe('shop.example.test')
    expect(JSON.stringify(failure)).not.toContain('session=secret')
    expect(failure).not.toHaveProperty('url')
  })

  it('scrubs addresses and absolute paths from text, and cuts a cause to the limit', () => {
    expect(scrubText('at https://shop.example.test/a?b=1 in /Users/someone/Private/notes.txt')).toBe('at shop.example.test in notes.txt')
    expect(scrubText('C:\\Users\\someone\\secret.docx failed')).toBe('secret.docx failed')
    expect(Array.from(clipCause('y'.repeat(CAUSE_LIMIT * 2))!)).toHaveLength(CAUSE_LIMIT)
    expect(clipCause(new TypeError('x is null'))).toBe('TypeError: x is null')
    expect(hostOf('about:blank')).toBeUndefined()
    expect(hostOf('file:///Users/someone/a.html')).toBeUndefined()
  })

  it('reads a thrown failure back, keeps a network error as the cause and an abort as aborted', () => {
    const thrown = new Error(JSON.stringify({ ok: false, code: 'no-claim', message: 'Claim it first.' }))
    expect(toolFailureFromError(thrown, { action: 'a', fallbackMessage: 'f' })).toMatchObject({ code: 'no-claim', message: 'Claim it first.' })
    expect(toolFailureFromError(new TypeError('fetch failed'), { action: 'a', fallbackCode: 'host-unavailable', fallbackMessage: 'The host could not be reached.' }))
      .toStrictEqual({ ok: false, code: 'host-unavailable', message: 'The host could not be reached.', action: 'a', cause: 'fetch failed' })
    const abort = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    expect(toolFailureFromError(abort, { action: 'a', fallbackMessage: 'Stopped.' }).code).toBe('aborted')
  })

  it('knows a failure, and its code, as the journal reads them', () => {
    expect(isToolFailure({ ok: false })).toBe(true)
    expect(isToolFailure({ error: 'x' })).toBe(true)
    expect(isToolFailure({ ok: true, error: 'kept as data' })).toBe(false)
    expect(toolFailureCode({ error: 'page-loading: wait' })).toBe('page-loading')
    expect(toolFailureCode({ error: 'Board not found' })).toBeUndefined()
  })

  it('throws only a failure; with okFalseOnly an error field stays data', () => {
    expect(() => refuseOnFailure({ error: 'timeout' }, { action: 'a', fallbackMessage: 'Timed out here.' })).toThrow(/"code":"timeout"/)
    expect(refuseOnFailure({ error: 'a value' }, { action: 'a', fallbackMessage: 'f' }, true)).toStrictEqual({ error: 'a value' })
    expect(refuseOnFailure({ ok: true }, { action: 'a', fallbackMessage: 'f' })).toStrictEqual({ ok: true })
  })

  it('names what a reply lacks, and finds nothing wrong with a complete one', () => {
    expect(toolFailureProblems({ ok: false, code: 'page-loading', message: 'The page was still loading after 10 seconds.', action: 'browser_search', panelId: 'p', host: 'shop.example.test', waitedMs: 10_000 })).toStrictEqual([])
    expect(toolFailureProblems({ ok: false, code: 'no-claim', message: 'Claim it.', action: 'browser_click' })).toStrictEqual(['panelId'])
    expect(toolFailureProblems({ ok: false, code: 'x', message: 'It is gone.', action: 'a', note: 'see /Users/someone/a.txt' })).toStrictEqual(['path'])
  })
})
