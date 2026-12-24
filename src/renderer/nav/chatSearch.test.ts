import { describe, expect, it } from 'vitest'
import { matchesSearch } from './chatSearch'

describe('what Search matches a chat by', () => {
  it('a case-insensitive substring of the title or the summary', () => {
    const chat = { title: 'Find competitor pricing pages', summary: 'Compared three vendors and their tiers.' }
    expect(matchesSearch(chat, 'PRICING')).toBe(true)
    expect(matchesSearch(chat, 'vendors')).toBe(true)
    expect(matchesSearch(chat, 'headline')).toBe(false)
  })

  it('a blank query matches everything; a chat with no title and no summary matches nothing else', () => {
    expect(matchesSearch({ title: 'Anything' }, '   ')).toBe(true)
    expect(matchesSearch({}, '')).toBe(true)
    expect(matchesSearch({ title: null, summary: null }, 'x')).toBe(false)
    expect(matchesSearch({}, 'x')).toBe(false)
  })
})
