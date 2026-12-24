// =============================================================================
// symbolChain — the enclosing-symbol chain for a position over Monaco document
// symbols (REQ-012 AC6). Pure: no Monaco import, so it is unit-testable
// (editorSymbols.ts, which talks to Monaco's service registry, re-exports it).
// =============================================================================

import type * as monaco from 'monaco-editor'

export type SymbolLike = Pick<monaco.languages.DocumentSymbol, 'name' | 'range'> & { children?: SymbolLike[] }

function contains(range: monaco.IRange, line: number, column: number): boolean {
  if (line < range.startLineNumber || line > range.endLineNumber) return false
  if (line === range.startLineNumber && column < range.startColumn) return false
  if (line === range.endLineNumber && column > range.endColumn) return false
  return true
}

/** Outermost first: an earlier start, or the same start and a later end. */
function outermostFirst(a: SymbolLike, b: SymbolLike): number {
  return (a.range.startLineNumber - b.range.startLineNumber)
    || (a.range.startColumn - b.range.startColumn)
    || (b.range.endLineNumber - a.range.endLineNumber)
    || (b.range.endColumn - a.range.endColumn)
}

/** The names of the symbols enclosing (line, column), outermost first. Pure.
 *
 *  The TS and JSON workers nest children under their parent; the HTML (and
 *  CSS) workers hand Monaco a FLAT list — every element at the top level, its
 *  nesting told only by its range (GAP-024, seen in T-E-010). So at each level
 *  every symbol containing the position joins the chain, outermost first, and
 *  the walk continues into the innermost one's children. */
export function symbolChainAt(symbols: SymbolLike[], line: number, column: number): string[] {
  const chain: string[] = []
  let level: SymbolLike[] | undefined = symbols
  while (level && level.length > 0) {
    const enclosing = level.filter((symbol) => contains(symbol.range, line, column)).sort(outermostFirst)
    if (enclosing.length === 0) break
    chain.push(...enclosing.map((symbol) => symbol.name))
    level = enclosing[enclosing.length - 1].children
  }
  return chain
}
