// A shared formula is written once, on its first cell. Relative references in
// the data sheet follow its row and column; qualified references keep their target.
const colNum = (l: string) => [...l].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
const colLetters = (n: number) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }

// Consume literals, quoted sheet names, bracketed table labels or workbook
// names, and qualified ranges before looking for an unqualified A1 reference.
// Excel escapes a special character in a table label with an apostrophe.
const formulaTokens = /"(?:[^"]|"")*"|'(?:[^']|'')*'(?=!)|\[(?:'[^]|[^[\]'])*\]|!\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|(^|[^A-Za-z0-9_.!\]$])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_!])/g

export function moveFormula(text: string, from: string, to: string) {
  const [, fc, fr] = /^([A-Z]+)(\d+)$/.exec(from)!
  const [, tc, tr] = /^([A-Z]+)(\d+)$/.exec(to)!
  const dc = colNum(tc) - colNum(fc), dr = +tr - +fr
  return text.replace(formulaTokens, (token, prefix, fixedColumn, column, fixedRow, row) => {
    if (prefix === undefined) return token
    // Excel can use A1-like names outside the worksheet's address space.
    const c = colNum(column), r = Number(row)
    if (c > 16384 || r < 1 || r > 1048576) return token
    const movedColumn = fixedColumn ? c : c + dc, movedRow = fixedRow ? r : r + dr
    if (movedColumn < 1 || movedColumn > 16384 || movedRow < 1 || movedRow > 1048576) return prefix + '#REF!'
    return prefix + fixedColumn + colLetters(movedColumn) + fixedRow + (fixedRow ? row : movedRow)
  })
}
