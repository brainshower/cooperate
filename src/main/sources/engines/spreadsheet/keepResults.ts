// xlsx-populate clears every formula's saved result when it writes. This puts back the last
// result for each formula the write didn't change, and sets the workbook's flag that tells Excel
// to recalculate everything when it opens the file. So other readers see the last results,
// Excel never shows a stale one, and CoOperate never calculates anything (OQ-15).
// It returns the cells whose results may now be out of date: every kept result, since any of
// them may depend on what was written. A caller that knows the dependencies can narrow it.
import JSZip from 'jszip'
import { readFileSync, writeFileSync } from 'node:fs'
import { bookOf } from './workbookParts'
import { moveFormula } from './moveFormula'
import { attr, decodeXml } from './xmlText'

interface CellXml { attrs: string; inner: string }
const cellsOf = (xml: string) => {
  const map = new Map<string, CellXml>()
  for (const m of xml.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const r = attr(m[1], 'r')
    if (r) map.set(r, { attrs: m[1], inner: m[2] ?? '' })
  }
  return map
}
// Each cell's formula as text. A shared formula is written once, on its first cell; every other
// cell that shares it gets the first cell's formula moved to it. So a shared formula made into
// ordinary ones, the same formula in each cell, still counts as unchanged.
function formulasOf(cells: Map<string, CellXml>) {
  const masters = new Map<string, { at: string; text: string }>()
  const children = new Map<string, string>()
  const formulas = new Map<string, string>()
  for (const [ref, cell] of cells) {
    const formula = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(cell.inner)
    if (!formula) continue
    const group = attr(formula[1], 't') === 'shared' ? attr(formula[1], 'si') : undefined
    // A cell of a shared formula has no text of its own, self-closed or written empty.
    if (formula[2] !== undefined && (group === undefined || /\S/.test(formula[2]))) {
      const text = decodeXml(formula[2])
      formulas.set(ref, text)
      if (group !== undefined) masters.set(group, { at: ref, text })
    } else if (group !== undefined) {
      children.set(ref, group)
    }
  }
  for (const [ref, group] of children) {
    const master = masters.get(group)
    if (master) formulas.set(ref, moveFormula(master.text, master.at, ref))
  }
  return formulas
}

// A write that moves rows says where each moved cell of its sheet came from: the original cell
// whose content it now holds, or null for a cell whose content is new (a formula carried onto a
// new row has no result yet, whatever was there before). A moved formula keeps the result it
// had, as it is or moved with its row; a cell not named keeps its own.
export interface MovedCells { sheet: string; from: Map<string, string | null> }

// The original is a path or the file's bytes, so a caller that read the file once passes the
// bytes it read.
export async function keepResults(original: string | Buffer, writtenPath: string, moved?: MovedCells) {
  const before = await JSZip.loadAsync(typeof original === 'string' ? readFileSync(original) : original)
  const after = await JSZip.loadAsync(readFileSync(writtenPath))
  const kept: string[] = []
  const originalSheets = (await bookOf(before)).sheets
  const writtenSheets = (await bookOf(after)).sheets
  for (const [title, { path: name }] of Object.entries(writtenSheets)) {
    const previous = originalSheets[title]
    const oldPart = previous && before.file(previous.path)
    const newPart = after.file(name)
    if (!oldPart || !newPart) continue
    const old = cellsOf(await oldPart.async('string'))
    let xml = await newPart.async('string')
    const oldText = formulasOf(old), newText = formulasOf(cellsOf(xml))
    // An empty cell is written as <c .../>. The pattern must take it as a whole cell: matching
    // only `<c ...>` up to the next `</c>` would swallow the cell after it, whose result would
    // then never be put back.
    xml = xml.replace(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (whole, attrs, inner) => {
      if (inner === undefined) return whole
      if (/<v>[\s\S]+?<\/v>/.test(inner)) return whole
      const r = attr(attrs, 'r')
      if (!r) return whole
      const from = moved && moved.sheet === title && moved.from.has(r) ? moved.from.get(r) : r
      if (!from) return whole
      const was = old.get(from), text = oldText.get(from), now = newText.get(r)
      if (!was || text === undefined || (now !== text && now !== moveFormula(text, from, r))) return whole
      const v = /<v>[\s\S]*?<\/v>/.exec(was.inner)?.[0]
      if (!v) return whole
      const t = attr(was.attrs, 't')
      const a = t && !/\bt="/.test(attrs) ? `${attrs} t="${t}"` : attrs
      kept.push(`${name}!${r}`)
      return `<c ${a}>${inner.replace(/<v\s*\/>|<v><\/v>/g, '')}${v}</c>`
    })
    after.file(name, xml)
  }
  let wb = await after.file('xl/workbook.xml')!.async('string')
  wb = /<calcPr\b/.test(wb)
    ? wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (tag, attrs, close) => {
      const flag = /(\sfullCalcOnLoad\s*=\s*)(["'])[^"']*\2/
      if (flag.test(attrs)) return tag.replace(flag, (_match, assignment, quote) => assignment + quote + '1' + quote)
      // The flag goes after the last attribute; the space the producer left before the end stays.
      const own = attrs.trimEnd(), space = attrs.slice(own.length)
      return `<calcPr${own} fullCalcOnLoad="1"${space}${close}>`
    })
    : wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>')
  after.file('xl/workbook.xml', wb)
  writeFileSync(writtenPath, await after.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
  return kept
}
