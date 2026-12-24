// What a change to a note's frontmatter does to the comments and empty values around it: a comment is
// kept or the change is refused, never made without it. All data is made up.
import { expect, it } from 'vitest'
import { parseMarkdown, updateMarkdown } from './markdownText'

const yaml = (...lines: string[]) => ['---', ...lines, '---', 'Body'].join('\n')
const toml = (...lines: string[]) => ['+++', ...lines, '+++', 'Body'].join('\n')
const refuses = (text: string, change: Record<string, unknown>) => expect(() => updateMarkdown(text, change, undefined)).toThrow(expect.objectContaining({ code: 'contract', ref: { key: 'engines:markdown.frontmatter.cantChange', params: { field: Object.keys(change)[0] } } }))

it.each([
  ['a list on several lines, with a comment among its items', yaml('tags: [a, # one', ' b]', 'title: x'), { tags: ['z'] }],
  ['a block of text with a comment on its first line', yaml('note: | # keep', '  one'), { note: 'z' }],
  ['a block list whose items stand below their dashes, with a comment beside one', yaml('tags:', '  -', '    a # keep', '  - b'), { tags: ['a', 'c'] }],
  ['a map with a comment in it', yaml('tags:', '  a: 1', '  # why', '  b: 2'), { tags: 'z' }],
  ['a TOML list with a comment in it', toml('a = [1, # x', ' 2]'), { a: [3] }],
])('T-U-053 a change that would lose a comment is refused: %s', (_, text, change) => refuses(text, change))

it.each([
  ['beside a value', yaml('note: x # keep'), { note: 'z' }, yaml('note: z # keep')],
  ['beside a list, and a # that is text', yaml('tags: ["# a", b#c] # keep'), { tags: ['z'] }, yaml('tags: [z] # keep')],
  ['beside a TOML list, and a # that is text', toml('a = ["# a"] # keep'), { a: ['b'] }, toml('a = ["b"] # keep')],
  ['beside an empty value', yaml('note: # keep', 'title: x'), { note: 'z' }, yaml('note: z # keep', 'title: x')],
  ['above the next key', yaml('note:', '# about title', 'title: x'), { note: 'z' }, yaml('note: z', '# about title', 'title: x')],
])('T-U-053 a comment stays: %s', (_, text, change, after) => expect(updateMarkdown(text, change, undefined)).toBe(after))

it.each([
  ['with nothing after the colon, as Obsidian writes it', yaml('note:', 'title: x'), yaml('note: z', 'title: x')],
  ['with a space after it', yaml('note: ', 'title: x'), yaml('note: z', 'title: x')],
  ['the last key', yaml('title: x', 'note:'), yaml('title: x', 'note: z')],
  ['in an inline mapping', yaml('{note:, title: x}'), yaml('{note: z, title: x}')],
  ['in an inline mapping written as JSON, where a value stands against its colon', yaml('{"note":"x","title":1}'), yaml('{"note":z,"title":1}')],
  ['with CRLF endings', yaml('note:', 'title: x').replaceAll('\n', '\r\n'), yaml('note: z', 'title: x').replaceAll('\n', '\r\n')],
])('T-U-053 an empty property is given a value: %s', (_, text, after) => expect(updateMarkdown(text, { note: 'z' }, undefined)).toBe(after))

it('T-U-053 a block list with a dash alone on its line can\'t be counted by its lines, so it is never added to', () => {
  refuses(yaml('tags:', '  - a', '  -', '    b'), { tags: ['a', 'b', 'c'] })
  refuses(yaml('tags:', '  - a', '  -'), { tags: ['a', null, 'c'] })
})

it.each(['\u2028', '\u2029', '\u0085', '\r'])('T-U-053 a fence stands on a line of its own: after %j it is text', mark => {
  expect(() => parseMarkdown('---\nid: a\nt: x' + mark + '---\nB')).toThrow(expect.objectContaining({ ref: { key: 'engines:markdown.frontmatter.noClosingLine', params: { fence: '---' } } }))
  expect(() => parseMarkdown('+++\nid = "a" # x' + mark + '+++\nB')).toThrow(expect.objectContaining({ ref: { key: 'engines:markdown.frontmatter.noClosingLine', params: { fence: '+++' } } }))
  expect(parseMarkdown('---\nid: a\n---' + (mark === '\r' ? '\r\n' : '\n') + 'x' + mark + '---\nB').body).toBe('x' + mark + '---\nB')
})
