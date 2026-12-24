import { describe, it, expect } from 'vitest'
import { summarizeListenerChanges, diffDomCounts } from './listeners.mjs'

const row = (overrides = {}) => ({ target: 'window', type: 'resize', source: { url: '/app.ts', lineNumber: 8, columnNumber: 2 }, useCapture: false, ...overrides })
describe('listener listing differences', () => {
  it('counts repeated registrations without confusing handler identity with source location', () => {
    const result = summarizeListenerChanges([row()], [row(), row(), row()])
    expect(result.total).toStrictEqual({ before: 1, after: 3, delta: 2 })
    expect(result.rows).toStrictEqual([expect.objectContaining({ target: 'window', type: 'resize', before: 1, after: 3, delta: 2 })])
    expect(result.countsByEvent).toStrictEqual([{ type: 'resize', before: 1, after: 3, delta: 2 }])
  })
  it('keeps different targets, locations and capture registrations distinct, including removals', () => {
    const result = summarizeListenerChanges([row(), row({ target: 'document' })], [row({ source: { url: '/other.ts', lineNumber: 8, columnNumber: 2 } }), row({ useCapture: true })])
    expect(result.rows).toHaveLength(4)
    expect(result.rows.map(r => r.delta).sort()).toStrictEqual([-1, -1, 1, 1])
    expect(result.total.delta).toBe(0)
    expect(result.countsByEvent).toStrictEqual([{ type: 'resize', before: 2, after: 2, delta: 0 }])
  })
  it('distinguishes empty capture from unavailable capture', () => {
    expect(summarizeListenerChanges([], []).total).toStrictEqual({ before: 0, after: 0, delta: 0 })
    expect(summarizeListenerChanges(null, [])).toBeNull()
    expect(summarizeListenerChanges([], null)).toBeNull()
  })
  it('compares DOM census multiplicities including removed shapes', () => {
    expect(diffDomCounts([{ target: 'div.history', count: 2 }, { target: '#text', count: 1 }], [{ target: 'div.history', count: 5 }])).toStrictEqual([
      { target: '#text', before: 1, after: 0, delta: -1 },
      { target: 'div.history', before: 2, after: 5, delta: 3 },
    ])
    expect(diffDomCounts(null, [])).toBeNull()
  })
})
