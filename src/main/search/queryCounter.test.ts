// Search query counter — Test Plan §3.5 (T-U-053, REQ-015).

import { beforeEach, describe, expect, it } from 'vitest'
import { countSearchQuery, resetSearchQueryCounts, searchQueryCount } from './queryCounter'

beforeEach(() => resetSearchQueryCounts())

describe('REQ-015 query counter', () => {
  it('T-U-053 increments once per query and reports the running total', () => {
    expect(searchQueryCount('cli-a')).toBe(0)
    expect(countSearchQuery('cli-a')).toBe(1)
    expect(countSearchQuery('cli-a')).toBe(2)
    expect(countSearchQuery('cli-a')).toBe(3)
    expect(searchQueryCount('cli-a')).toBe(3)
  })

  it('T-U-053 is scoped to the CLI session, not global', () => {
    countSearchQuery('cli-a')
    countSearchQuery('cli-a')
    // A second COOPERATE_CLI_SESSION_ID starts its own count...
    expect(countSearchQuery('cli-b')).toBe(1)
    // ...and does not disturb the first.
    expect(searchQueryCount('cli-a')).toBe(2)
    expect(countSearchQuery('cli-a')).toBe(3)
    expect(searchQueryCount('cli-b')).toBe(1)
  })

  it('T-U-053 an absent session id still counts rather than going untracked', () => {
    expect(countSearchQuery(undefined)).toBe(1)
    expect(countSearchQuery('')).toBe(2)
    // ...and shares no bucket with a real session.
    expect(countSearchQuery('cli-a')).toBe(1)
  })
})
