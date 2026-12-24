// The accessible name of a transient notice (REQ-034): the lead, then the
// reason sentence, joined by the translation files' notice format.
import { describe, expect, it } from 'vitest'
import { noticeText } from './noticeText'

describe(noticeText, () => {
  it('joins a lead and its reason sentence with a full stop and a space', () => {
    expect(noticeText("Couldn't move the artifact", 'Choose a folder inside this workspace.'))
      .toBe("Couldn't move the artifact. Choose a folder inside this workspace.")
  })

  it('is the lead alone when there is no reason', () => {
    expect(noticeText('Context copied')).toBe('Context copied')
  })

  it('keeps an empty reason as the second part rather than dropping it', () => {
    expect(noticeText('Nothing copied', '')).toBe('Nothing copied. ')
  })

  it('passes interpolation-like text in either part through unchanged', () => {
    expect(noticeText('Deleted “{{label}}”', 'Its folder <b>stays</b>.')).toBe('Deleted “{{label}}”. Its folder <b>stays</b>.')
  })
})
