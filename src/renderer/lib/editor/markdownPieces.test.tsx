// @vitest-environment jsdom
// The pieces of a document render to what the whole document does, compared as rendered.
import React from 'react'
import { describe, expect, it, test } from 'vitest'
import remarkGfm from 'remark-gfm'
import ReactMarkdown from 'react-markdown'
import { renderToStaticMarkup } from 'react-dom/server'
import { markdownNotes } from '../../panels/markdownNotes'
import { pieceKeys, PLAIN_MIN, splitMarkdown, WHOLE_MAX, type MarkdownPiece } from './markdownPieces'

const whole = (text: string) => renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>)
const pieceHtml = (piece: MarkdownPiece) => renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[markdownNotes, piece.notes]]}>{piece.source}</ReactMarkdown>)
/** What is on screen: the app's own components drop these attributes, and the list's back links repeat. */
const asShown = (html: string) => html.replace(/ (?:id|data-footnote-ref|data-footnote-backref|aria-[a-z]+|class|href="#user-content-fn[^"]*)(?:="[^"]*")?/g, '').replace(/\s*<a[^>]*>↩(?:<sup>\d+<\/sup>)?<\/a>/g, '').replace(/ href="#user-content-fn[^"]*"/g, '').replace(/\n+/g, '\n').trim()
const apart = (text: string) => splitMarkdown(text)!.map(pieceHtml).join('\n')

/** Made-up blocks of every kind that could be cut in the wrong place. */
const BLOCKS: Array<(i: number) => string> = [
  i => `## Section ${i}\n`,
  i => `Some **bold** text ${i} with a [link](a.md), a [reference], \`code\` and ~~strike~~.\nIt goes on\nfor three lines.\n`,
  i => `- item ${i}\n- item\n\n  a paragraph of the item\n\n  # a heading of the item\n- item\n`,
  () => `1. one\n2. two\n   - nested\n\n     Nested text\n`,
  () => '```js\n# not a heading\n\nNot a paragraph\n\n## nor this\n```\n',
  () => '~~~\n```\n\nStill code\n~~~\n',
  () => '````md\n```\n# code\n```\n\nMore code\n````\n',
  () => '- ```\n  # code in an item\n\n  More code\n  ```\n\nAfter the list\n',
  () => '- item\n\n  ```js\n  # code\n\n  more\n  ```\n',
  () => '- an item whose code is never closed\n\n  ```\n  code\n\nThe paragraph that ends it\n',
  () => '> a quotation\n>\n> ```\n> # code\n> ```\nstill the quotation\n',
  () => '> ```\n> code that is never closed\n\nAfter it\n',
  i => `| a | b |\n|---|---|\n| ${i} | \`x\` |\n`,
  () => '<!--\n# not a heading\n\nNot a paragraph\n-->\n',
  () => '<pre>\n\n# not a heading\n\n</pre>\n',
  () => '<div>\n\nA *paragraph*\n\n</div>\n',
  () => 'A setext heading\n================\n\nAnother\n---\n',
  () => '    indented code\n\n    # still code\n',
  () => '***\n',
  i => `A note[^n${i % 7}] and the same[^n${i % 7}] and [Another  Reference][] and [none].\n`,
]
const FILLER = 'made up words of no meaning, one after another, until the line is long enough to count for something '
function document(seed: number, length: number): string {
  let state = seed, text = ''
  const random = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32
  for (let i = 0; text.length < length; i++) text += BLOCKS[Math.floor(random() * BLOCKS.length)](i) + '\n' + (random() < 0.5 ? `Words ${FILLER.repeat(1 + Math.floor(random() * 12))}\n\n` : '')
  return text + '\n[reference]: https://example.com/ref "Title"\n[reference]: https://example.com/second\n[another reference]: <b.md>\n\n'
    + Array.from({ length: 7 }, (_, i) => `[^n${i}]: Note ${i}\n\n    with a second paragraph and a [reference]\n\n`).join('')
}

describe('a long document in pieces', () => {
  it.each(Array.from({ length: 12 }, (_, seed) => seed + 1))('shows what the whole does (made-up document %i)', seed => {
    const text = document(seed, 70_000)
    expect(splitMarkdown(text)!.length).toBeGreaterThan(4)
    expect(asShown(apart(text))).toBe(asShown(whole(text)))
  }, 30_000)

  it.each([
    ['a comment', '<!--\n', '-->\n'], ['an HTML block', '<pre>\n', '</pre>\n'], ['code', '```\n', '```\n'],
    ['code in a list', '- item\n\n  ```\n', '  ```\n'], ['a quotation', '> ', '\n'],
  ])('never cuts inside %s', (_name, open, close) => {
    const inside = (open.startsWith('- ') ? '  # no heading\n\n  Not a paragraph\n\n' : open.startsWith('>') ? '> # heading\n>\n> Words\n>\n' : '# no heading\n\nNot a paragraph\n\n').repeat(2_000)
    const text = `# Before\n\n${open}${inside}${close}\n# After\n\n${'Words\n\n'.repeat(3_000)}`
    expect(splitMarkdown(text)!.length).toBeGreaterThan(1)
    expect(asShown(apart(text))).toBe(asShown(whole(text)))
  })

  it('a shorter one is not split, and one split loses nothing', () => {
    expect(splitMarkdown('# A\n'.repeat(100))).toBeNull()
    const text = `# A\n\n${'Words\n\n'.repeat(WHOLE_MAX / 7 + 1)}`
    expect(splitMarkdown(text)!.map(piece => piece.source).join('\n')).toBe(text)
    expect(splitMarkdown(text.replaceAll('\n', '\r\n'))!.map(piece => piece.source).join('\n')).toBe(text)
  })

  it('a stretch too long to read is shown as it is, by itself; the text around it, and long code, are not', () => {
    const text = `# Title\n\nBefore\n\n${'made up words\n'.repeat(PLAIN_MIN / 14 + 1)}\nAfter *it*\n\n\`\`\`\n${'code\n'.repeat(PLAIN_MIN / 5 + 1)}\`\`\`\n\nEnd`
    const pieces = splitMarkdown(text)!
    expect(pieces.map(piece => piece.plain)).toContain(true)
    const plain = pieces.filter(piece => piece.plain)
    expect(plain).toHaveLength(1)
    expect(plain[0].source.startsWith('made up words')).toBe(true)
    expect(plain[0].source).not.toContain('After')
    expect(pieces.filter(piece => !piece.plain).map(piece => piece.source).join('')).toContain('code\ncode')
  })

  it.each([
    ['a word', 'made up words\n', true], ['bold text', '**made up** words\n', true], ['a number', '2026 made up words\n', true], ['a quote mark', '"made up" words\n', true], ['a link', '[made](up.md) words\n', true],
    ['a list', '- made up words\n', false], ['a numbered list', '1. made up words\n', false], ['a quotation', '> made up words\n', false], ['a table', '| made up | words |\n', false], ['one long line', 'made up words ', false], ['a picture in the text', '![made up](data:image/png;base64,' + 'A'.repeat(PLAIN_MIN + 10) + ')\n\n', false],
  ])('a long stretch that starts with %s: what is around it is still read', (_name, line, plain) => {
    for (const before of ['# Title\n\nBefore\n\n## Right above\n', '# Title\n\nBefore\n\n## Right above\n\n']) {
      const text = `${before}${line.repeat(Math.max(1, Math.ceil(WHOLE_MAX * 3.5 / line.length)))}\n\n## After\n\nWords\n`
      const pieces = splitMarkdown(text)!
      expect(pieces.some(piece => piece.plain)).toBe(plain)
      const read = pieces.filter(piece => !piece.plain).map(piece => piece.source).join('\n')
      for (const heading of ['# Title', '## Right above', '## After']) expect(read).toContain(heading)
      for (const piece of pieces) if (piece.plain) expect(piece.source.startsWith(line.trim())).toBe(true)
    }
  })

  it('one that is nowhere to cut, and one that is empty of text, stay whole pieces', () => {
    expect(splitMarkdown('- item\n\n'.repeat(10_000))).toHaveLength(1)
    expect(splitMarkdown('\n'.repeat(WHOLE_MAX))).toHaveLength(1)
  })

  it('an edit changes the pieces around it and keeps the others, and their keys', () => {
    const text = document(3, 400_000)
    const before = splitMarkdown(text)!
    const at = text.indexOf('## Section', 200_000)
    const after = splitMarkdown(`${text.slice(0, at)}Added words\n\n${text.slice(at)}`)!
    const kept = new Set(before.map(piece => piece.source))
    expect(after.filter(piece => !kept.has(piece.source)).length).toBeLessThanOrEqual(3)
    let last = before.length
    const keyed = before.map((piece, index) => ({ key: index, source: piece.source }))
    const keys = pieceKeys(keyed, after.map(piece => piece.source), () => last++)
    expect(new Set(keys).size).toBe(keys.length)
    after.forEach((piece, index) => { if (kept.has(piece.source)) expect(before[keys[index]]?.source).toBe(piece.source) })
  })
})

test('keys: the same, one changed, one added, one removed, all replaced', () => {
  const before = ['a', 'b', 'c'].map((source, key) => ({ key, source }))
  const keys = (...sources: string[]) => { let next = 10; return pieceKeys(before, sources, () => next++) }
  expect(keys('a', 'b', 'c')).toStrictEqual([0, 1, 2])
  expect(keys('a', 'B', 'c')).toStrictEqual([0, 1, 2])
  expect(keys('a', 'x', 'b', 'c')).toStrictEqual([0, 10, 1, 2])
  expect(keys('a', 'c')).toStrictEqual([0, 2])
  expect(keys('x', 'y', 'z', 'w')).toStrictEqual([0, 1, 2, 10])
  expect(keys()).toStrictEqual([])
})
