// Makes an edited copy of a workbook for an extension's test-files/, changing only what you
// name. It edits the file's XML directly: a spreadsheet library or Excel would rewrite the whole
// file, and the copy would then differ from the user's in ways no test meant.
//
//   import { variant } from '../../kit/xlsx/variant.mjs'
//   await variant('samples/x/stock.xlsx', 'extensions/x/test-files/stock-highlighted.xlsx', async (v) => {
//     await v.highlightRow('Stock', 5)                  // a row formatted differently (yellow)
//     await v.moveCell('Stock', 'A11', 'H2')             // move a cell, such as a total, with its formula
//     await v.setFormula('Stock', 'H3', 'SUM(D:D)')      // change a formula
//     await v.clearRow('Stock', 11)                       // empty a row, such as a total under the data
//     await v.clearRow('Board', 9, 'H:K')                 // empty one list's part of a row
//   })
import JSZip from 'jszip'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const attr = (xml, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(xml); return m ? m[1] : undefined }

const colN = (ref) => [.../^[A-Z]+/.exec(ref)[0]].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
const colsTest = (columns) => {
  if (!columns) return () => true
  const [a, b] = columns.split(':'); const lo = colN(a), hi = colN(b ?? a)
  return (ref) => { const n = colN(ref); return n >= lo && n <= hi }
}

export async function variant(src, dest, edit) {
  const zip = await JSZip.loadAsync(readFileSync(src))
  const text = async (p) => zip.file(p).async('string')
  const workbook = await text('xl/workbook.xml')
  const rels = await text('xl/_rels/workbook.xml.rels')
  const sheetPath = (name) => {
    const s = [...workbook.matchAll(/<sheet [^>]*\/>/g)].map(m => m[0]).find(x => attr(x, 'name') === name)
    if (!s) throw new Error(`No sheet ${name}`)
    const rid = attr(s, 'r:id')
    const rel = [...rels.matchAll(/<Relationship [^>]*\/>/g)].map(m => m[0]).find(x => attr(x, 'Id') === rid)
    return 'xl/' + attr(rel, 'Target').replace(/^\/?xl\//, '')
  }
  const cellRe = (ref) => new RegExp(`<c r="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`)
  const v = {
    // The raw XML of any part, to read or replace, for edits the helpers don't cover.
    get: text,
    set: (p, xml) => zip.file(p, xml),
    sheetPath,
    // Gives every cell in the row a yellow fill, keeping the rest of each cell's look. With
    // columns, such as "A:E", only that list's part of the row.
    async highlightRow(sheet, row, columns) {
      const inCols = colsTest(columns)
      let styles = await text('xl/styles.xml')
      // Files written by a library may leave out the counts, so the lists are counted here.
      const fills = /<fills(?: count="\d+")?>([\s\S]*?)<\/fills>/.exec(styles)
      const fillId = [...fills[1].matchAll(/<fill>|<fill\s[^>]*>|<fill\/>/g)].length
      styles = styles.replace(fills[0], `<fills count="${fillId + 1}">${fills[1]}<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill></fills>`)
      const xfs = /<cellXfs(?: count="\d+")?>([\s\S]*?)<\/cellXfs>/.exec(styles)
      const list = [...xfs[1].matchAll(/<xf [^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map(m => m[0])
      const p = sheetPath(sheet); let xml = await text(p)
      const added = []; const map = {}
      xml = xml.replace(new RegExp(`<row r="${row}"[^>]*>[\\s\\S]*?</row>`), (rowXml) => rowXml.replace(/<c ([^>]*?)(\/?>)/g, (m, a, end) => {
        if (!inCols(attr(a, 'r'))) return m
        const s = +(attr(a, 's') ?? 0)
        if (map[s] === undefined) {
          const xf = list[s].replace(/\bfillId="\d+"/, `fillId="${fillId}"`).replace(/<xf /, (x) => /fillId=/.test(list[s]) ? x : `<xf fillId="${fillId}" `)
          map[s] = list.length + added.length; added.push(xf.replace(/\bapplyFill="\d"/, '').replace(/<xf /, '<xf applyFill="1" '))
        }
        return `<c ${a.replace(/\s*\bs="\d+"/, '')} s="${map[s]}"${end}`
      }))
      styles = styles.replace(xfs[0], `<cellXfs count="${list.length + added.length}">${xfs[1]}${added.join('')}</cellXfs>`)
      zip.file('xl/styles.xml', styles); zip.file(p, xml)
    },
    // Moves one cell, value, formula and style, to an empty place.
    async moveCell(sheet, from, to) {
      const p = sheetPath(sheet); let xml = await text(p)
      const m = cellRe(from).exec(xml); if (!m) throw new Error(`No cell ${from}`)
      // Formulas on any sheet that refer to the moved cell follow it, as when you drag a cell in Excel.
      const refRe = new RegExp(`(^|[^A-Za-z0-9_$])(\\$?)${from.replace(/\d+$/, '')}(\\$?)${/\d+$/.exec(from)[0]}(?![0-9])`, 'g')
      const [, tc, tr] = /^([A-Z]+)(\d+)$/.exec(to)
      for (const p2 of Object.keys(zip.files).filter(f => /^xl\/worksheets\/sheet\d+\.xml$/.test(f))) {
        const x = p2 === p ? xml : await text(p2)
        const y = x.replace(/<f([^>]*)>([^<]*)<\/f>/g, (all, a, f) => `<f${a}>${f.replace(refRe, (mm, pre, d1, d2) => `${pre}${d1}${tc}${d2}${tr}`)}</f>`)
        if (p2 === p) xml = y; else if (y !== x) zip.file(p2, y)
      }
      xml = xml.replace(m[0], '')
      const cell = m[0].replace(`r="${from}"`, `r="${to}"`)
      const row = /\d+$/.exec(to)[0]
      const rowRe = new RegExp(`<row r="${row}"([^>]*?)(/>|>([\\s\\S]*?)</row>)`)
      const colNum = (ref) => [.../^[A-Z]+/.exec(ref)[0]].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
      if (rowRe.test(xml)) {
        xml = xml.replace(rowRe, (all, a, _e, inner = '') => {
          const cells = [...inner.matchAll(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)].map(x => x[0]).concat(cell)
          cells.sort((x, y) => colNum(attr(x, 'r')) - colNum(attr(y, 'r')))
          return `<row r="${row}"${a.replace(/\s*\bspans="[^"]*"/, '')}>${cells.join('')}</row>`
        })
      } else {
        const rows = [...xml.matchAll(/<row r="(\d+)"/g)]
        const after = rows.find(x => +x[1] > +row)
        const rowXml = `<row r="${row}">${cell}</row>`
        xml = after ? xml.slice(0, after.index) + rowXml + xml.slice(after.index) : xml.replace('</sheetData>', rowXml + '</sheetData>')
      }
      zip.file(p, xml)
    },
    // Sets a cell's formula and drops its last result, so Excel works it out again.
    async setFormula(sheet, ref, formula) {
      const p = sheetPath(sheet); let xml = await text(p)
      const m = cellRe(ref).exec(xml); if (!m) throw new Error(`No cell ${ref}; move or add one first`)
      const s = attr(m[0], 's')
      xml = xml.replace(m[0], `<c r="${ref}"${s ? ` s="${s}"` : ''}><f>${formula.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</f></c>`)
      zip.file(p, xml)
    },
    // Empties a row's cells, keeping the row itself. With columns, such as "H:K", only that
    // list's part of the row.
    async clearRow(sheet, row, columns) {
      const p = sheetPath(sheet); let xml = await text(p)
      const inCols = colsTest(columns)
      if (!columns) xml = xml.replace(new RegExp(`(<row r="${row}"[^>]*?)>[\\s\\S]*?</row>`), '$1/>')
      else xml = xml.replace(new RegExp(`<row r="${row}"[^>]*>[\\s\\S]*?</row>`), (rowXml) => rowXml.replace(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (c) => inCols(attr(c, 'r')) ? '' : c))
      zip.file(p, xml)
    },
  }
  await edit(v)
  // Excel works out every formula again when it opens the copy.
  let wb = await text('xl/workbook.xml')
  if (!/<calcPr[^>]*fullCalcOnLoad/.test(wb)) wb = /<calcPr/.test(wb) ? wb.replace(/<calcPr/, '<calcPr fullCalcOnLoad="1"') : wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>')
  zip.file('xl/workbook.xml', wb)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
}
