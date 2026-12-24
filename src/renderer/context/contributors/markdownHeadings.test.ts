// Test Plan: context-service §4.1.12
import { describe, expect, it } from 'vitest'
import { headingChainAt, headingLevels } from './markdownHeadings'

const doc = [
  'intro line',          // 1
  '# Title',             // 2
  'text',                // 3
  '## A',                // 4
  'under a',             // 5
  '### B',               // 6
  'under b',             // 7
  '```',                 // 8
  '# not a heading',     // 9
  '```',                 // 10
  'still under b',       // 11
  '## C',                // 12
  'under c',             // 13
  '### D',               // 14
  'under d',             // 15
]

describe('headingChainAt (REQ-012 AC5)', () => {
  it('T-U-025 nests levels, replaces siblings, ignores fenced headings, and is empty above the first heading', () => {
    expect(headingChainAt(doc, 7).map((h) => h.text)).toStrictEqual(['Title', 'A', 'B'])
    expect(headingChainAt(doc, 11).map((h) => h.text)).toStrictEqual(['Title', 'A', 'B'])
    expect(headingChainAt(doc, 13).map((h) => h.text)).toStrictEqual(['Title', 'C'])
    expect(headingChainAt(doc, 15).map((h) => h.text)).toStrictEqual(['Title', 'C', 'D'])
    expect(headingChainAt(doc, 1)).toStrictEqual([])
    expect(headingChainAt(doc, 9).map((h) => h.text)).toStrictEqual(['Title', 'A', 'B'])
    expect(headingChainAt(doc, 2).map((h) => h.text)).toStrictEqual(['Title'])
    const levels = headingLevels(headingChainAt(doc, 7))
    expect(levels).toStrictEqual([
      { kind: 'heading', id: null, label: 'Title', level: 1 },
      { kind: 'heading', id: null, label: 'A', level: 2 },
      { kind: 'heading', id: null, label: 'B', level: 3 },
    ])
  })

  it('T-U-025 a longer opener is not closed by a shorter run, and a fence line with an info string closes nothing', () => {
    const nested = [
      '# Title',            // 1
      '````md',             // 2  four-backtick opener
      '```',                // 3  three backticks: still inside
      '# not a heading',    // 4
      '```',                // 5
      '````',               // 6  closes
      'after',              // 7
      '```js',              // 8  opener with info string
      '```js',              // 9  info string → cannot close
      '# still fenced',     // 10
      '```   ',             // 11 trailing whitespace is fine → closes
      '## Real',            // 12
      'x',                  // 13
    ]
    expect(headingChainAt(nested, 4).map((h) => h.text)).toStrictEqual(['Title'])
    expect(headingChainAt(nested, 7).map((h) => h.text)).toStrictEqual(['Title'])
    expect(headingChainAt(nested, 10).map((h) => h.text)).toStrictEqual(['Title'])
    expect(headingChainAt(nested, 13).map((h) => h.text)).toStrictEqual(['Title', 'Real'])
    // A tilde run does not close a backtick fence.
    expect(headingChainAt(['# T', '```', '~~~', '# nope', '```', 'y'], 6).map((h) => h.text)).toStrictEqual(['T'])
  })

  it('handles closing hashes, tilde fences and a cursor past the last line', () => {
    const lines = ['## Closed ##', '~~~', '# fenced', '~~~', 'x']
    expect(headingChainAt(lines, 5).map((h) => h.text)).toStrictEqual(['Closed'])
    expect(headingChainAt(lines, 99).map((h) => h.text)).toStrictEqual(['Closed'])
    expect(headingChainAt([], 1)).toStrictEqual([])
  })
})
