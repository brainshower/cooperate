// xlsx-populate clears every formula's saved result when it writes. This puts back the last
// result for each formula the write didn't change, and sets the workbook's flag that tells Excel
// to recalculate everything when it opens the file. So other readers see the last results,
// Excel never shows a stale one, and CoOperate never calculates anything (OQ-15).
// It returns the cells whose results may now be out of date: every kept result, since any of
// them may depend on what was written. A caller that knows the dependencies can narrow it.
import JSZip from 'jszip'
import { readFileSync, writeFileSync } from 'node:fs'
import { moveFormula } from './inspect.mjs'

const cellsOf = (xml) => {
  const map = new Map()
  for (const m of xml.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const r = /\br="([^"]+)"/.exec(m[1])?.[1]
    if (r) map.set(r, { attrs: m[1], inner: m[2] ?? '' })
  }
  return map
}
const formulaOf = (inner) => /<f[^>]*>([\s\S]*?)<\/f>|<f[^>]*\/>/.exec(inner)?.[0] ?? null
// Each cell's formula as text. A shared formula is written once, on its first cell; every other
// cell that shares it gets the first cell's formula moved to it. So a shared formula made into
// ordinary ones, the same formula in each cell, still counts as unchanged.
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
function formulasOf(cells) {
  const master = {}
  for (const [r, c] of cells) { const m = /<f ([^>]*\bt="shared"[^>]*)>([^<]+)<\/f>/.exec(c.inner); if (m) master[/\bsi="(\d+)"/.exec(m[1])?.[1]] = { at: r, text: decode(m[2]) } }
  const out = new Map()
  for (const [r, c] of cells) {
    const full = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(c.inner); const child = /<f ([^>]*\bt="shared"[^>]*)\/>/.exec(c.inner)
    const m = child && master[/\bsi="(\d+)"/.exec(child[1])?.[1]]
    const text = full ? decode(full[1]) : m ? moveFormula(m.text, m.at, r) : null
    if (text !== null) out.set(r, text)
  }
  return out
}

// The original is a path or the file's bytes, so a caller that read the file once passes the
// bytes it read.
export async function keepResults(original, writtenPath) {
  const before = await JSZip.loadAsync(typeof original === 'string' ? readFileSync(original) : original)
  const after = await JSZip.loadAsync(readFileSync(writtenPath))
  const kept = []
  for (const name of Object.keys(after.files).filter(f => /^xl\/worksheets\/sheet\d+\.xml$/.test(f))) {
    if (!before.file(name)) continue
    const old = cellsOf(await before.file(name).async('string'))
    let xml = await after.file(name).async('string')
    const oldText = formulasOf(old), newText = formulasOf(cellsOf(xml))
    // An empty cell is written as <c .../>. The pattern must take it as a whole cell: matching
    // only `<c ...>` up to the next `</c>` would swallow the cell after it, whose result would
    // then never be put back.
    xml = xml.replace(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (whole, attrs, inner) => {
      if (inner === undefined) return whole
      const f = formulaOf(inner)
      if (!f || /<v>/.test(inner)) return whole
      const r = /\br="([^"]+)"/.exec(attrs)?.[1]
      const was = old.get(r)
      if (!was || (formulaOf(was.inner) !== f && (oldText.get(r) ?? null) !== (newText.get(r) ?? undefined))) return whole
      const v = /<v>[\s\S]*?<\/v>/.exec(was.inner)?.[0]
      if (!v) return whole
      const t = /\bt="([^"]+)"/.exec(was.attrs)?.[1]
      const a = t && !/\bt="/.test(attrs) ? `${attrs} t="${t}"` : attrs
      kept.push(`${name}!${r}`)
      return `<c ${a}>${inner}${v}</c>`
    })
    after.file(name, xml)
  }
  let wb = await after.file('xl/workbook.xml').async('string')
  wb = /<calcPr\b/.test(wb)
    ? wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (m, a, close) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${close}>`)
    : wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>')
  after.file('xl/workbook.xml', wb)
  writeFileSync(writtenPath, await after.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
  return kept
}
