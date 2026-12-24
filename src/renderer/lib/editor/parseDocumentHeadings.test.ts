import { describe, expect, it } from 'vitest'
import { createHeadingIdTracker, parseDocumentHeadings, slugifyHeading, stripMarkdownInlineFormatting } from './parseDocumentHeadings'

function modelFromText(text: string) {
  const lines = text.split('\n')
  return { getLineCount: () => lines.length, getLineContent: (line: number) => lines[line - 1] ?? '' }
}
const parse = (text: string, depth = 6) => parseDocumentHeadings(modelFromText(text), depth)

describe('parseDocumentHeadings (Outline REQ-009/010)', () => {
  it('T-U-001 lists H1-H6 with one-based lines', () => expect(parse('# One\nx\n## Two\n### Three\n#### Four\n##### Five\n###### Six')).toStrictEqual([
    { line: 1, level: 1, text: 'One' }, { line: 3, level: 2, text: 'Two' }, { line: 4, level: 3, text: 'Three' },
    { line: 5, level: 4, text: 'Four' }, { line: 6, level: 5, text: 'Five' }, { line: 7, level: 6, text: 'Six' },
  ]))
  it('T-U-002 filters beyond maxDepth', () => expect(parse('# A\n## B\n### C', 2).map((h) => h.text)).toStrictEqual(['A', 'B']))
  it('T-U-003 clamps depth and defaults non-finite to three', () => {
    const text = '# A\n## B\n### C\n#### D\n##### E\n###### F'
    expect(parse(text, 1).map((h) => h.text)).toStrictEqual(['A', 'B'])
    expect(parse(text, 99)).toHaveLength(6)
    expect(parse(text, Number.NaN).map((h) => h.text)).toStrictEqual(['A', 'B', 'C'])
  })
  it('T-U-004 parses setext headings', () => expect(parse('One\n===\nTwo\n---')).toStrictEqual([
    { line: 1, level: 1, text: 'One' }, { line: 3, level: 2, text: 'Two' },
  ]))
  it('T-U-005 skips leading YAML frontmatter', () => expect(parse('---\ntitle: X\n---\n# Real')).toStrictEqual([{ line: 4, level: 1, text: 'Real' }]))
  it('T-U-006 abandons frontmatter on an intervening ATX heading', () => expect(parse('---\n# Real\n---')).toStrictEqual([{ line: 2, level: 1, text: 'Real' }]))
  it('T-U-007 treats ATX plus dashes as ATX and thematic break', () => expect(parse('# Real\n---')).toStrictEqual([{ line: 1, level: 1, text: 'Real' }]))
  it('T-U-008 strips inline formatting in the documented order', () => expect(stripMarkdownInlineFormatting('![Alt](x) [Link](x) ***bold*** __strong__ ~~strike~~ `code`')).toBe('Alt Link bold strong strike code'))
  it('T-U-009 ignores a mid-line hash', () => expect(parse('value # no\n# Yes')).toStrictEqual([{ line: 2, level: 1, text: 'Yes' }]))
  it('T-U-010 parses HTML h1-h6 with attributes', () => expect(parse('<h1>One</h1>\n<h6 data-x="1">Six</h6>')).toStrictEqual([
    { line: 1, level: 1, text: 'One' }, { line: 2, level: 6, text: 'Six' },
  ]))
  it('T-U-011 strips nested HTML and decodes entities', () => expect(parse('<h2><em>A</em> &amp; <strong>B</strong></h2>')[0].text).toBe('A & B'))
  it('T-U-012 parses slash, hash, and block markers', () => expect(parse('// ---- One ----\n# ==== Two ====\n/* Three */').map((h) => h.text)).toStrictEqual(['One', 'Two', 'Three']))
  it('T-U-013 infers marker levels from indentation', () => expect(parse('// -- One --\n  // -- Two --\n    // -- Three --')).toStrictEqual([
    { line: 1, level: 1, text: 'One' }, { line: 2, level: 2, text: 'Two' }, { line: 3, level: 3, text: 'Three' },
  ]))
  it('T-U-014 slugifies headings', () => expect(slugifyHeading(' **Hello, World!** ')).toBe('hello-world'))
  it('T-U-015 suffixes duplicate ids in render order', () => {
    const next = createHeadingIdTracker()
    expect([next('Intro'), next('Intro'), next('**Intro**')]).toStrictEqual(['intro', 'intro-1', 'intro-2'])
  })
  it('T-U-016 suppresses ATX inside backtick fences', () => expect(parse('# A\n```\n## Hidden\n```').map((h) => h.text)).toStrictEqual(['A']))
  it('T-U-017 suppresses setext inside fences', () => expect(parse('```\nHidden\n---\n```')).toStrictEqual([]))
  it('T-U-018 treats tilde fences like backticks', () => expect(parse('~~~\n# Hidden\n~~~\n# Visible').map((h) => h.text)).toStrictEqual(['Visible']))
  it('T-U-019 requires a same-character close at least opener length', () => expect(parse('````\n```\n# Hidden\n````\n# Visible').map((h) => h.text)).toStrictEqual(['Visible']))
  it('T-U-020 rejects closing runs with non-whitespace suffixes', () => expect(parse('```\n```no\n# Hidden')).toStrictEqual([]))
  it('T-U-021 rejects backtick info strings containing a backtick', () => expect(parse('```bad`info\n# Visible').map((h) => h.text)).toStrictEqual(['Visible']))
  it('T-U-022 lists headings after a proper close', () => expect(parse('```\n# Hidden\n```\n## Visible').map((h) => h.text)).toStrictEqual(['Visible']))
  it('T-U-023 suppresses headings to EOF for an unclosed fence', () => expect(parse('```\n# Hidden')).toStrictEqual([]))
  it('T-U-024 pins the accepted template-literal limitation', () => {
    const source = [
      '// ---- Visible ----',
      'const template = `',
      '```',
      '`',
      '// ---- Suppressed ----',
    ].join('\n')
    expect(parse(source).map((heading) => heading.text)).toStrictEqual(['Visible'])
  })
})
