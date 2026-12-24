import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { headingChainAt } from '../../context/contributors/markdownHeadings'
import { fencedLines } from './fencedLines'
import { parseDocumentHeadings } from './parseDocumentHeadings'

describe('fencedLines (Outline REQ-010, REQ-011)', () => {
  it('T-U-025 preserves the Context Service fence classifications', () => {
    expect(fencedLines([
      '# Title',
      '````md',
      '```',
      '# fenced',
      '````',
      '## Real',
      '~~~',
      '# tilde fenced',
      '~~~',
    ])).toStrictEqual([false, true, true, true, true, false, true, true, true])
  })

  it('T-U-025 keeps CommonMark close matching and the backtick info-string guard', () => {
    expect(fencedLines(['```js`bad', '# visible'])).toStrictEqual([false, false])
    expect(fencedLines(['```', '~~~', '# fenced', '``` trailing', '```', '# visible'])).toStrictEqual([
      true,
      true,
      true,
      true,
      true,
      false,
    ])
  })

  it('T-U-026 leaves markdownHeadings with one shared import and no private fence pass', () => {
    const source = readFileSync(fileURLToPath(new URL('../../context/contributors/markdownHeadings.ts', import.meta.url)), 'utf8')
    expect(source).toContain("import { fencedLines } from '../../lib/editor/fencedLines'")
    expect(source).not.toMatch(/(?:function|const)\s+(?:fencedLines|FENCE_OPEN|FENCE_CLOSE)\b/)
  })

  it('T-U-027 keeps headingChainAt output stable across the regression corpus', () => {
    const corpus: Array<{ lines: string[]; cursor: number; expected: string[] }> = [
      { lines: ['# A', '```', '## fenced', '```', '## B'], cursor: 3, expected: ['A'] },
      { lines: ['# A', '```', '## fenced', '```', '## B'], cursor: 5, expected: ['A', 'B'] },
      { lines: ['# A', '## B', 'text', '## C', 'text'], cursor: 5, expected: ['A', 'C'] },
      { lines: ['# A', '## B', '### C'], cursor: 3, expected: ['A', 'B', 'C'] },
      { lines: [], cursor: 1, expected: [] },
    ]

    for (const fixture of corpus) {
      expect(headingChainAt(fixture.lines, fixture.cursor).map((heading) => heading.text)).toStrictEqual(fixture.expected)
    }
  })

  it('T-U-028 parseDocumentHeadings and headingChainAt agree on the shared fence pass', () => {
    const lines = ['# Before', '```', '## Hidden', '```', '## After', 'text', '### Child', 'body']
    const fenced = fencedLines(lines)
    const parsed = parseDocumentHeadings({
      getLineCount: () => lines.length,
      getLineContent: (lineNumber) => lines[lineNumber - 1] ?? '',
    }, 6)

    expect(parsed.filter((heading) => fenced[heading.line - 1])).toStrictEqual([])
    expect(parsed.map((heading) => heading.text)).toStrictEqual(['Before', 'After', 'Child'])
    expect(headingChainAt(lines, 8).map((heading) => heading.text)).toStrictEqual(parsed.map((heading) => heading.text))
  })
})
