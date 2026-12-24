// REQ-012 AC6 guard (not a Test Plan ID — T-U-026 is editor.test.ts) — the enclosing-symbol chain over Monaco document
// symbols: nested (TS, JSON) and flat (HTML, CSS) provider shapes.
import { describe, expect, it } from 'vitest'
import { symbolChainAt } from './symbolChain'

const range = (startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number) => ({ startLineNumber, startColumn, endLineNumber, endColumn })

describe(symbolChainAt, () => {
  it('walks a nested provider (TS/JSON): outer › inner, and nothing outside every symbol', () => {
    const nested = [
      { name: 'outer', range: range(1, 1, 6, 2), children: [
        { name: 'inner', range: range(2, 3, 4, 4), children: [] },
        { name: 'sibling', range: range(5, 3, 5, 20) },
      ] },
      { name: 'later', range: range(8, 1, 9, 2) },
    ]
    expect(symbolChainAt(nested, 3, 5)).toStrictEqual(['outer', 'inner'])
    expect(symbolChainAt(nested, 5, 10)).toStrictEqual(['outer', 'sibling'])
    expect(symbolChainAt(nested, 6, 1)).toStrictEqual(['outer'])
    expect(symbolChainAt(nested, 7, 1)).toStrictEqual([])
    expect(symbolChainAt([], 1, 1)).toStrictEqual([])
  })

  it('orders a FLAT provider (HTML) by range: html › body › div#hero, and a flat CSS rule alone', () => {
    // Monaco's HTML worker lists every element at the top level (no children).
    const flat = [
      { name: 'html', range: range(1, 1, 5, 8) },
      { name: 'body', range: range(2, 1, 4, 8) },
      { name: 'div#hero', range: range(3, 1, 3, 26) },
      { name: 'p.after', range: range(4, 1, 4, 1) },
    ]
    expect(symbolChainAt(flat, 3, 17)).toStrictEqual(['html', 'body', 'div#hero'])
    expect(symbolChainAt(flat, 2, 2)).toStrictEqual(['html', 'body'])
    expect(symbolChainAt(flat, 1, 3)).toStrictEqual(['html'])
    expect(symbolChainAt([{ name: '.outer', range: range(1, 1, 3, 2) }, { name: '.other', range: range(5, 1, 7, 2) }], 2, 3)).toStrictEqual(['.outer'])
    // Same start, different ends: the longer span is the outer one.
    expect(symbolChainAt([{ name: 'inner', range: range(1, 1, 2, 5) }, { name: 'outer', range: range(1, 1, 9, 5) }], 2, 1)).toStrictEqual(['outer', 'inner'])
  })
})
