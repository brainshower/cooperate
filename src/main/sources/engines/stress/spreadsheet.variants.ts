// Generated variants of a workbook that works (REQ-058 criterion 1.3). Each variant changes one named
// part of the file's XML and nothing else, the way variant.mjs does for extension test files. They are
// made at test time in a scratch folder and never committed. A variant that does not apply to a file
// (the file has no room, already has such a part) returns nothing and is not counted.
import { dirname, join } from 'node:path'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'

export type ListInfo = {
  sheet: string; part: string
  /** 1-based rows: the header, the first and the last row holding an identifier. */
  header: number; first: number; last: number
  /** 0-based columns: the identifier, the label, and the span of the header row. */
  idCol: number; labelCol: number; firstCol: number; lastCol: number
  names: string[]
  /** The number of the highest row the sheet holds. */
  lastUsed: number
  /** The last row holding an identifier or a label: where a removal's moving rows end. */
  bottom: number
  /** The identifiers an independent reader finds, by row number. */
  ids: Map<number, string>
}
export type Variant = { name: string; make: (zip: JSZip, xml: string, info: ListInfo) => Promise<string | undefined> | string | undefined }

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'
const col = (c: number) => XLSX.utils.encode_col(c)
const at = (c: number, r: number) => col(c) + r
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** Where a sheet's XML part is, by the workbook's own relationships. */
export async function sheetPart(zip: JSZip, sheet: string) {
  const book = await zip.file('xl/workbook.xml')!.async('string')
  const rels = await zip.file('xl/_rels/workbook.xml.rels')!.async('string')
  for (const m of book.matchAll(/<sheet\b[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(m[0])?.[1]
    const id = /\br:id="([^"]*)"/.exec(m[0])?.[1]
    if (name === undefined || unesc(name) !== sheet || !id) continue
    for (const r of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      if (new RegExp(`\\bId="${id}"`).test(r[0])) {
        const target = /\bTarget="([^"]*)"/.exec(r[0])?.[1]
        if (target) return target.startsWith('/') ? target.slice(1) : 'xl/' + target
      }
    }
  }
}

/** The list as an independent reader sees it: SheetJS, the file's own cells, nothing from the engine. */
export function listInfo(bytes: Buffer, sheet: string, header: number, idName: string, labelName: string, skip = new Set<number>()): Omit<ListInfo, 'part'> | undefined {
  const book = XLSX.read(bytes, { type: 'buffer' })
  const ws = book.Sheets[sheet]
  if (!ws) return
  const cells = Object.keys(ws).filter(k => !k.startsWith('!')).map(k => ({ ...XLSX.utils.decode_cell(k), cell: ws[k] as XLSX.CellObject }))
  const text = (c: XLSX.CellObject | undefined) => (c?.v === undefined || c.v === null ? '' : String(c.v).trim())
  const head = cells.filter(c => c.r === header - 1 && text(c.cell))
  if (head.length < 2) return
  head.sort((a, b) => a.c - b.c)
  const idCol = head.find(c => text(c.cell) === idName)?.c
  const labelCol = head.find(c => text(c.cell) === labelName)?.c
  if (idCol === undefined || labelCol === undefined) return
  // The list's span (the connector's own rule): the run of headed columns around the contract's.
  const headed = new Set(head.map(c => c.c))
  let firstCol = Math.min(idCol, labelCol), lastCol = Math.max(idCol, labelCol)
  while (headed.has(firstCol - 1)) firstCol--
  while (headed.has(lastCol + 1)) lastCol++
  const names = head.filter(c => c.c >= firstCol && c.c <= lastCol).map(c => text(c.cell))
  const idRows = cells.filter(c => c.c === idCol && c.r >= header && !skip.has(c.r + 1) && text(c.cell)).map(c => c.r + 1)
  if (!idRows.length) return
  return {
    sheet, header, first: header + 1, last: Math.max(...idRows), idCol, labelCol,
    firstCol, lastCol, names, lastUsed: Math.max(...cells.map(c => c.r + 1)),
    bottom: Math.max(...cells.filter(c => c.r >= header && (c.c === idCol || c.c === labelCol) && !skip.has(c.r + 1) && text(c.cell)).map(c => c.r + 1)),
    ids: listIds(bytes, { sheet, header, idCol }, skip),
  }
}
/** The identifiers an independent reader finds below the header, by row number. */
export function listIds(bytes: Buffer, info: Pick<ListInfo, 'sheet' | 'header' | 'idCol'>, skip = new Set<number>()) {
  const ws = XLSX.read(bytes, { type: 'buffer' }).Sheets[info.sheet]
  const ids = new Map<number, string>()
  for (const key of Object.keys(ws ?? {})) {
    if (key.startsWith('!')) continue
    const { r, c } = XLSX.utils.decode_cell(key)
    if (c !== info.idCol || r < info.header || skip.has(r + 1)) continue
    const v = (ws[key] as XLSX.CellObject).v
    if (v !== undefined && v !== null && String(v).trim() !== '') ids.set(r + 1, String(v).replace(/\r\n/g, '\n').trim())
  }
  return new Map([...ids].sort((a, b) => a[0] - b[0]))
}

export type TotalsRow = { r: number; c1: number; c2: number; header: number }
/** Where each sheet's Excel tables keep a Total Row, read from the file's own XML (not the engine). */
export async function totalsRows(bytes: Buffer, header?: number) {
  const zip = await JSZip.loadAsync(bytes)
  const book = zip.file('xl/workbook.xml') ? await zip.file('xl/workbook.xml')!.async('string') : ''
  const out = new Map<string, TotalsRow[]>()
  for (const m of book.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)) {
    const name = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    const part = await sheetPart(zip, name)
    const rels = part && zip.file(part.replace(/([^/]+)$/, '_rels/$1.rels'))
    if (!part || !rels) continue
    for (const rel of (await rels.async('string')).matchAll(/<Relationship\b[^>]*>/g)) {
      if (!/\/table"/.test(rel[0])) continue
      const target = /Target="([^"]*)"/.exec(rel[0])?.[1]
      if (!target) continue
      const path = target.startsWith('/') ? target.slice(1) : join(dirname(part), target)
      const xml = zip.file(path) ? await zip.file(path)!.async('string') : ''
      const head = /<table\b[^>]*>/.exec(xml)?.[0] ?? ''
      const ref = /\bref="([^"]+)"/.exec(head)?.[1]
      const count = Number(/\btotalsRowCount="(\d+)"/.exec(head)?.[1] ?? 0)
      if (!ref || !count) continue
      const range = XLSX.utils.decode_range(ref)
      // A table whose header sits on another row than the list's is not the list's own: the engine reads its Total Row as one more row.
      if (header !== undefined && range.s.r + 1 !== header) continue
      for (let r = range.e.r - count + 1; r <= range.e.r; r++) out.set(name, [...(out.get(name) ?? []), { r, c1: range.s.c, c2: range.e.c, header: range.s.r + 1 }])
    }
  }
  return out
}

// ---- Editing a sheet's XML -----------------------------------------------------------------------
const rowPattern = /<row\b[^>]*?\br="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g
function rowsOf(xml: string) {
  return [...xml.matchAll(rowPattern)].map(m => ({ r: Number(m[1]), text: m[0], index: m.index! }))
}
const cellsOf = (row: string) => [...row.matchAll(/<c\b[^>]*?\br="([A-Z]+)\d+"/g)].map(m => XLSX.utils.decode_col(m[1]))
/** Appends a cell to the end of a row, making the row if it is missing. Fails if a cell already sits at or past that column. */
function addCell(xml: string, r: number, c: number, cell: string, rowAttrs = ''): string | undefined {
  const rows = rowsOf(xml)
  const row = rows.find(x => x.r === r)
  if (row) {
    if (cellsOf(row.text).some(x => x >= c)) return
    const open = /^<row\b[^>]*?(\/?)>/.exec(row.text)!
    const next = open[1]
      ? row.text.replace(/\/>$/, '>' + cell + '</row>')
      : row.text.replace(/<\/row>$/, cell + '</row>')
    return xml.slice(0, row.index) + next + xml.slice(row.index + row.text.length)
  }
  return insertRow(xml, r, `<row r="${r}"${rowAttrs}>${cell}</row>`)
}
function insertRow(xml: string, r: number, row: string): string | undefined {
  const rows = rowsOf(xml)
  const after = rows.find(x => x.r > r)
  if (after) return xml.slice(0, after.index) + row + xml.slice(after.index)
  if (/<sheetData\s*\/>/.test(xml)) return xml.replace(/<sheetData\s*\/>/, `<sheetData>${row}</sheetData>`)
  const end = xml.indexOf('</sheetData>')
  return end < 0 ? undefined : xml.slice(0, end) + row + xml.slice(end)
}
const rowEmpty = (xml: string, r: number) => {
  const row = rowsOf(xml).find(x => x.r === r)
  return !row || !/<c\b[^>]*>\s*(?:<f|<v|<is)/.test(row.text)
}
/** The order a worksheet's children must come in (ECMA-376). */
const order = ['sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'sheetCalcPr', 'sheetProtection', 'protectedRanges', 'scenarios', 'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst']
/** Where each of the worksheet's own children starts: an element of the same name nested inside one
 * of them (a colour rule's extLst) is not one of them. An attribute may hold ">". */
function sheetChildren(xml: string) {
  const out: Array<{ name: string; index: number }> = []
  let depth = 0
  for (const m of xml.matchAll(/<(\/?)([\w:]+)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g)) {
    if (m[1]) { depth--; continue }
    if (depth === 1) out.push({ name: m[2], index: m.index! })
    if (!m[3]) depth++
  }
  return out
}
/** Puts a child element where the schema wants it: before the first of the sheet's own children that must follow it. */
export function insertChild(xml: string, name: string, element: string) {
  const later = new Set(order.slice(order.indexOf(name) + 1))
  const best = sheetChildren(xml).find(child => later.has(child.name))?.index ?? xml.lastIndexOf('</worksheet>')
  return best < 0 ? undefined : xml.slice(0, best) + element + xml.slice(best)
}
const withRelations = (xml: string) => /<worksheet\b[^>]*xmlns:r=/.test(xml) ? xml : xml.replace(/<worksheet\b/, `<worksheet xmlns:r="${REL}"`)
const hasEmptyColumn = (xml: string, c: number, from: number, to: number) => {
  for (const row of rowsOf(xml)) if (row.r >= from && row.r <= to && cellsOf(row.text).some(x => x >= c)) return false
  return true
}
const sheetRels = (part: string) => part.replace(/([^/]+)$/, '_rels/$1.rels')
async function addRelationship(zip: JSZip, part: string, id: string, type: string, target: string, external = false) {
  const path = sheetRels(part)
  const entry = `<Relationship Id="${id}" Type="${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ''}/>`
  const old = zip.file(path) ? await zip.file(path)!.async('string') : undefined
  zip.file(path, old ? (/<\/Relationships>/.test(old) ? old.replace('</Relationships>', entry + '</Relationships>') : old.replace(/<Relationships\b([^>]*)\/>/, `<Relationships$1>${entry}</Relationships>`)) : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${PKG}">${entry}</Relationships>`)
}
async function addContentType(zip: JSZip, part: string, type: string) {
  const types = await zip.file('[Content_Types].xml')!.async('string')
  zip.file('[Content_Types].xml', types.replace('</Types>', `<Override PartName="/${part}" ContentType="${type}"/></Types>`))
}
const stylesFor = async (zip: JSZip) => zip.file('xl/styles.xml') ? await zip.file('xl/styles.xml')!.async('string') : ''
/** The last style a workbook defines for cells: a real, visible one. */
async function lastStyle(zip: JSZip) {
  const styles = await stylesFor(zip)
  const count = /<cellXfs\b[^>]*count="(\d+)"/.exec(styles)
  return count ? Math.max(0, Number(count[1]) - 1) : 0
}
async function addDxf(zip: JSZip) {
  let styles = await stylesFor(zip)
  if (!styles) return
  const dxf = '<dxf><font><b/></font></dxf>'
  const filled = /<dxfs\b[^>]*count="(\d+)"[^>]*>/.exec(styles)
  if (filled && !/<dxfs\b[^>]*\/>/.test(filled[0])) {
    const n = Number(filled[1])
    styles = styles.replace(filled[0], filled[0].replace(`count="${n}"`, `count="${n + 1}"`)).replace('</dxfs>', dxf + '</dxfs>')
    zip.file('xl/styles.xml', styles)
    return n
  }
  if (/<dxfs\b[^>]*\/>/.test(styles)) styles = styles.replace(/<dxfs\b[^>]*\/>/, `<dxfs count="1">${dxf}</dxfs>`)
  else {
    const holder = ['<tableStyles', '<colors', '<extLst'].map(t => styles.indexOf(t)).filter(i => i >= 0).sort((a, b) => a - b)[0] ?? styles.lastIndexOf('</styleSheet>')
    styles = styles.slice(0, holder) + `<dxfs count="1">${dxf}</dxfs>` + styles.slice(holder)
  }
  zip.file('xl/styles.xml', styles)
  return 0
}

// ---- The variants ---------------------------------------------------------------------------------
let tables = 0
async function totalsTable(zip: JSZip, xml: string, info: ListInfo, withFormulaColumn: boolean) {
  if (/<tableParts\b/.test(xml)) return
  const span = info.lastCol - info.firstCol + 1
  const total = info.last + 1
  const unique = new Set(info.names)
  const headerCells = rowsOf(xml).find(r => r.r === info.header)
  if (!headerCells || unique.size !== info.names.length || info.names.length !== span) return
  if (!rowEmpty(xml, total) || rowsOf(xml).some(r => r.r === total && cellsOf(r.text).length)) return
  const newCol = info.lastCol + 1
  let out: string | undefined = xml
  const names = [...info.names]
  const n = info.last - info.header
  if (withFormulaColumn) {
    if (!hasEmptyColumn(xml, newCol, info.header, total)) return
    names.push('Calc')
    out = addCell(out, info.header, newCol, `<c r="${at(newCol, info.header)}" t="inlineStr"><is><t>Calc</t></is></c>`)!
    for (let r = info.first; r <= info.last && out; r++) out = addCell(out, r, newCol, `<c r="${at(newCol, r)}"><f>ROW()*2</f><v>${r * 2}</v></c>`)!
  } else if (span < 2) return
  if (!out) return
  // The totals row: a label in the table's first column and a function in its last.
  const tableLast = withFormulaColumn ? newCol : info.lastCol
  const lastName = names[names.length - 1]
  const sum = [...Array(n)].reduce((s, _, i) => s + (info.first + i) * 2, 0)
  const totalCell = withFormulaColumn
    ? `<c r="${at(newCol, total)}"><f>SUBTOTAL(109,VariantTable[Calc])</f><v>${sum}</v></c>`
    : `<c r="${at(tableLast, total)}"><f>SUBTOTAL(103,VariantTable[${esc(lastName)}])</f><v>${n}</v></c>`
  const labelAt = info.firstCol
  out = addCell(out, total, labelAt, `<c r="${at(labelAt, total)}" t="inlineStr"><is><t>Total</t></is></c>`)
  if (!out) return
  const withTotal = addCell(out, total, tableLast, totalCell)
  if (!withTotal) return
  out = withTotal
  if (labelAt === tableLast) return
  const id = 9000 + ++tables
  const part = `xl/tables/table${id}.xml`
  const columns = names.map((name, i) => {
    const attrs = i === 0 ? ' totalsRowLabel="Total"' : i === names.length - 1 ? ` totalsRowFunction="${withFormulaColumn ? 'sum' : 'count'}"` : ''
    return withFormulaColumn && i === names.length - 1
      ? `<tableColumn id="${i + 1}" name="${esc(name)}"${attrs}><calculatedColumnFormula>ROW()*2</calculatedColumnFormula></tableColumn>`
      : `<tableColumn id="${i + 1}" name="${esc(name)}"${attrs}/>`
  }).join('')
  zip.file(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><table xmlns="${MAIN}" id="${id}" name="VariantTable" displayName="VariantTable" ref="${at(info.firstCol, info.header)}:${at(tableLast, total)}" totalsRowCount="1"><autoFilter ref="${at(info.firstCol, info.header)}:${at(tableLast, info.last)}"/><tableColumns count="${names.length}">${columns}</tableColumns><tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`)
  await addContentType(zip, part, 'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml')
  await addRelationship(zip, info.part, 'rIdVariantTable', REL + '/table', '../tables/' + part.split('/').pop())
  out = withRelations(out)
  return insertChild(out, 'tableParts', '<tableParts count="1"><tablePart r:id="rIdVariantTable"/></tableParts>')
}
function addMerge(xml: string, range: string) {
  const existing = /<mergeCells\b[^>]*count="(\d+)"[^>]*>/.exec(xml)
  if (existing) return xml.replace(existing[0], existing[0].replace(`count="${existing[1]}"`, `count="${Number(existing[1]) + 1}"`)).replace('</mergeCells>', `<mergeCell ref="${range}"/></mergeCells>`)
  return insertChild(xml, 'mergeCells', `<mergeCells count="1"><mergeCell ref="${range}"/></mergeCells>`)
}
const rangeFree = (xml: string, r: number, c1: number, c2: number) => rowsOf(xml).filter(x => x.r === r).every(x => !cellsOf(x.text).some(c => c >= c1 && c <= c2))
const merges = (xml: string) => [...xml.matchAll(/<mergeCell\b[^>]*ref="([^"]+)"/g)].map(m => XLSX.utils.decode_range(m[1]))
const overlaps = (xml: string, range: XLSX.Range) => merges(xml).some(m => m.s.r <= range.e.r && m.e.r >= range.s.r && m.s.c <= range.e.c && m.e.c >= range.s.c)
const mergeVariant = (cells: (i: ListInfo) => XLSX.Range | undefined) => (_z: JSZip, xml: string, info: ListInfo) => {
  const range = cells(info)
  if (!range || overlaps(xml, range) || !rangeFree(xml, range.s.r + 1, range.s.c, range.e.c) || range.s.r === range.e.r && range.s.c === range.e.c) return
  return addMerge(xml, XLSX.utils.encode_range(range))
}
function addValidation(xml: string, sqref: string) {
  const item = `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${sqref}"><formula1>"Moss,Fern,Ash"</formula1></dataValidation>`
  const existing = /<dataValidations\b[^>]*count="(\d+)"[^>]*>/.exec(xml)
  if (existing) return xml.replace(existing[0], existing[0].replace(`count="${existing[1]}"`, `count="${Number(existing[1]) + 1}"`)).replace('</dataValidations>', item + '</dataValidations>')
  if (/<dataValidations\b/.test(xml)) return
  return insertChild(xml, 'dataValidations', `<dataValidations count="1">${item}</dataValidations>`)
}
async function addFormatting(zip: JSZip, xml: string, ref: string, formula: string) {
  const dxf = await addDxf(zip)
  if (dxf === undefined) return
  const priority = Math.max(0, ...[...xml.matchAll(/\bpriority="(\d+)"/g)].map(m => Number(m[1]))) + 1
  return insertChild(xml, 'conditionalFormatting', `<conditionalFormatting sqref="${ref}"><cfRule type="expression" dxfId="${dxf}" priority="${priority}"><formula>${esc(formula)}</formula></cfRule></conditionalFormatting>`)
}
const columnRef = (c: number, from: number, to: number) => `${at(c, from)}:${at(c, to)}`
function sharedColumn(xml: string, info: ListInfo) {
  const c = info.lastCol + 1
  if (!hasEmptyColumn(xml, c, info.first, info.last)) return
  const si = Math.max(-1, ...[...xml.matchAll(/\bsi="(\d+)"/g)].map(m => Number(m[1]))) + 1
  let out: string | undefined = xml
  for (let r = info.first; r <= info.last && out; r++) {
    const f = r === info.first ? `<f t="shared" ref="${columnRef(c, info.first, info.last)}" si="${si}">LEN(${at(info.idCol, info.first)})</f>` : `<f t="shared" si="${si}"/>`
    out = addCell(out, r, c, `<c r="${at(c, r)}">${f}<v>${(info.ids.get(r) ?? '').length}</v></c>`)
  }
  return out
}
async function hyperlinks(zip: JSZip, xml: string, info: ListInfo, rows: number[]) {
  if (/<hyperlinks\b/.test(xml)) return
  const items: string[] = []
  for (const [i, r] of rows.entries()) {
    const id = `rIdVariantLink${i}`
    await addRelationship(zip, info.part, id, REL + '/hyperlink', `https://example.invalid/row-${r}`, true)
    items.push(`<hyperlink ref="${at(info.labelCol, r)}" r:id="${id}"/>`)
  }
  return insertChild(withRelations(xml), 'hyperlinks', `<hyperlinks>${items.join('')}</hyperlinks>`)
}
const allRows = (i: ListInfo) => [...Array(i.last - i.first + 1)].map((_, k) => i.first + k)

export const variants: Variant[] = [
  { name: 'totals-row-table', make: (z, x, i) => totalsTable(z, x, i, false) },
  { name: 'totals-row-table-filled-formula-column', make: (z, x, i) => totalsTable(z, x, i, true) },
  { name: 'merge-below-list', make: mergeVariant(i => i.idCol === i.labelCol ? undefined : { s: { r: i.last, c: Math.min(i.idCol, i.labelCol) }, e: { r: i.last, c: Math.max(i.idCol, i.labelCol) } }) },
  { name: 'merge-above-header', make: mergeVariant(i => i.header < 2 ? undefined : { s: { r: i.header - 2, c: i.firstCol }, e: { r: i.header - 2, c: i.firstCol + 1 } }) },
  { name: 'merge-beside-list', make: mergeVariant(i => ({ s: { r: i.first - 1, c: i.lastCol + 1 }, e: { r: i.first, c: i.lastCol + 1 } })) },
  { name: 'merge-last-row-cells', make: mergeVariant(i => ({ s: { r: i.last - 1, c: i.lastCol + 1 }, e: { r: i.last - 1, c: i.lastCol + 2 } })) },
  {
    name: 'styled-empty-rows-far-below', make: async (z, x, i) => {
      const style = await lastStyle(z)
      let out: string | undefined = x
      const top = Math.max(i.last, i.lastUsed)
      for (let r = top + 30; r <= top + 130 && out; r++) {
        if (rowsOf(out).some(row => row.r === r)) continue
        out = insertRow(out, r, `<row r="${r}" ht="21" customHeight="1">${[i.idCol, i.labelCol].sort((a, b) => a - b).map(c => `<c r="${at(c, r)}" s="${style}"/>`).join('')}</row>`)
      }
      return out
    },
  },
  {
    name: 'rows-below-removed', make: (_z, x, i) => {
      if (/<tableParts\b/.test(x) || !rowsOf(x).some(r => r.r > i.last)) return
      return x.replace(rowPattern, (row, n) => Number(n) > i.last ? '' : row).replace(/<dimension\b[^>]*\/>/, `<dimension ref="A1:${at(i.lastCol, i.last)}"/>`)
    },
  },
  { name: 'validation-over-list', make: (_z, x, i) => addValidation(x, columnRef(i.labelCol, i.first, i.last)) },
  { name: 'validation-past-list', make: (_z, x, i) => addValidation(x, columnRef(i.labelCol, i.first, i.last + 100)) },
  { name: 'validation-whole-column', make: (_z, x, i) => addValidation(x, columnRef(i.labelCol, i.first, 1048576)) },
  { name: 'formatting-over-list', make: (z, x, i) => addFormatting(z, x, columnRef(i.labelCol, i.first, i.last), `LEN(${at(i.labelCol, i.first)})>3`) },
  { name: 'formatting-whole-rows', make: (z, x, i) => addFormatting(z, x, `${at(i.firstCol, i.first)}:${at(i.lastCol, i.last + 50)}`, `ISBLANK(${at(i.idCol, i.first)})`) },
  { name: 'shared-formula-over-list', make: (_z, x, i) => sharedColumn(x, i) },
  { name: 'hyperlinks-on-every-row', make: (z, x, i) => hyperlinks(z, x, i, allRows(i)) },
  { name: 'hyperlinks-on-first-and-last-row', make: (z, x, i) => hyperlinks(z, x, i, [...new Set([i.first, i.last])]) },
  { name: 'dimension-missing', make: (_z, x) => /<dimension\b/.test(x) ? x.replace(/<dimension\b[^>]*\/>/, '') : undefined },
  { name: 'dimension-too-small', make: (_z, x) => /<dimension\b/.test(x) ? x.replace(/<dimension\b[^>]*\/>/, '<dimension ref="A1"/>') : undefined },
  { name: 'dimension-too-big', make: (_z, x) => /<dimension\b/.test(x) ? x.replace(/<dimension\b[^>]*\/>/, '<dimension ref="A1:Z5000"/>') : undefined },
]

export async function totalRows(bytes: Buffer, sheet: string, header: number) {
  return new Set(((await totalsRows(bytes, header)).get(sheet) ?? []).map(t => t.r + 1))
}

/** Makes every variant that applies to this file: [name, bytes]. */
export async function makeVariants(bytes: Buffer, info: Omit<ListInfo, 'part'>) {
  const made: Array<[string, Buffer]> = []
  for (const variant of variants) {
    const zip = await JSZip.loadAsync(bytes)
    const part = await sheetPart(zip, info.sheet)
    if (!part || !zip.file(part)) continue
    const xml = await zip.file(part)!.async('string')
    let out: string | undefined
    try { out = await variant.make(zip, xml, { ...info, part }) } catch { continue }
    if (!out || out === xml && variant.name !== 'dimension-missing') continue
    zip.file(part, out)
    const file = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    // A variant only counts if an independent reader still sees the same list in it.
    try {
      const after = listIds(file, info, await totalRows(file, info.sheet, info.header))
      const before = info.ids
      if (before.size !== after.size || [...before].some(([r, v]) => after.get(r) !== v)) continue
    } catch { continue }
    made.push([variant.name, file])
  }
  return made
}
