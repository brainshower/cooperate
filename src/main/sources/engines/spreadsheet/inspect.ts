// Reads an XLSX straight from its XML, independent of every library under test, into:
// - cells: "Sheet!A1" -> { value, formula, style, link, rich }, where style is the cell's resolved
//   look (number format code, font, fill, border, alignment), so a renumbered style table compares
//   equal, and rich is the formatting of each run of a rich-text cell (null for plain text);
// - features: what a round trip can lose (tables, charts, notes by cell, validation, conditional
//   formats, hyperlinks, merges, hidden rows and row heights, frozen panes, column widths, defined
//   names, hidden sheets, and the rest of each sheet's settings).
// diff() is the safe-write check (§3.6): exactly the intended cells changed, nothing else.
// parts() and changedParts() compare the file itself, part by part, byte for byte.
import JSZip from 'jszip'
import { readFileSync } from 'node:fs'
import { SourceError } from '../../fileSafety'

type WorkbookBytes = Buffer | string
interface InspectedCell {
  value: string | null; formula: string | null; style: string | null; link: string | null; rich?: string | null
  /** The kind of value, as the file says (text, number, bool, error, date); null with no value. */
  kind?: string | null
  /** Every other setting of the cell, canonical: its attributes beyond where, look and kind, its
   *  formula's kind and settings (an array formula's range from the cell itself), and any other
   *  child element. Null with none. */
  extra?: string | null
}
interface WorkbookFeatures extends Record<string, unknown> {
  sheets: string[]
  hiddenSheets: string[]
  definedNames: string[]
  notes: number
  [key: `table:${string}`]: string | undefined
  [key: `${string}:merges` | `${string}:threads` | `${string}:noteShapes` | `${string}:dataValidations` | `${string}:conditionalFormats`]: string
  [key: `${string}:notes` | `${string}:rows`]: Record<string, string>
}
interface Inspection {
  cells: Record<string, InspectedCell>
  features: Record<string, unknown>
  styleOf?(key: string): string | null
}

const attr = (xml: string, name: string) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(xml); return m ? m[1] : undefined }
const all = (xml: string, re: RegExp) => [...xml.matchAll(re)]
const decode = (s: string | undefined) => {
  if (s === undefined) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.xmlValueMissing' })
  // The five named characters and numeric references (&#39;, &#x65E5;), in one pass, so an
  // escaped ampersand before one (&amp;#39;) stays text.
  return s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-fA-F]+);/g, (whole, name: string) => {
    if (name[0] !== '#') return NAMED[name]
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code <= 0x10FFFF ? String.fromCodePoint(code) : whole
  })
}
const NAMED: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
// An element written empty as <a></a> is the same as <a/>, and line breaks or indents between
// elements are no text at all.
const norm = (xml: string) => xml.replace(/>\s+</g, '><').replace(/\s+/g, ' ').replace(/<(\w+)([^>]*?)><\/\1>/g, '<$1$2/>').replace(/ ?\/>/g, '/>').trim()
// The same style written with its child elements in another order is the same style.
const canon = (xml: string) => {
  const n = norm(xml); const m = /^<(\w+)([^>]*)>([\s\S]*)<\/\1>$/.exec(n)
  if (!m) return n
  const kids = [...m[3].matchAll(/<(\w+)(?:[^>]*\/>|[^>]*>[\s\S]*?<\/\1>)/g)].map(k => k[0]).sort()
  return `<${m[1]}${m[2]}>${kids.join('')}</${m[1]}>`
}

import { moveFormula } from './moveFormula'
export { moveFormula }

// The text of a shared or inline string, joining its runs, and the look of each run of a rich-text
// one, with any phonetic guides: null for plain text. Rich text written another way (an empty run
// look, attributes in another order) is the same rich text.
const plainText = (xml: string) => all(xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''), /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\/>/g).map(t => decode(t[1] ?? '')).join('')
function richOf(xml: string) {
  const guides = all(xml, /<rPh\b[\s\S]*?<\/rPh>|<phoneticPr\b[^>]*\/>/g).map(m => norm(m[0]))
  const runs = all(xml, /<r>([\s\S]*?)<\/r>/g).map(m => {
    const look = /<rPr>([\s\S]*?)<\/rPr>/.exec(m[1])?.[1] ?? ''
    const props = all(look, /<(\w+)((?:\s[^>]*?)?)\s*\/>/g).map(p => `${p[1]}${canonAttrs(p[2])}`).sort().join(' ')
    return [props, plainText(m[1])]
  })
  if (!runs.length) return guides.length ? JSON.stringify({ guides }) : null
  // Runs with the same look side by side are one run.
  const merged: string[][] = []
  for (const r of runs) { const last = merged.at(-1); if (last && last[0] === r[0]) last[1] += r[1]; else merged.push([...r]) }
  return JSON.stringify(guides.length ? { runs: merged, guides } : merged)
}
const canonAttrs = (a: string, omit?: string) => all(a, /([\w:]+)="([^"]*)"/g).filter(m => m[1] !== 'xml:space' && m[1] !== omit).map(m => `${m[1]}=${m[2] !== '' && !Number.isNaN(Number(m[2])) ? Number(m[2]) : m[2]}`).sort().map(x => ` ${x}`).join('')

// The kind of a cell's value from its t attribute: text whether shared, inline or a formula's
// string result, so a library that writes the same text another way changes nothing.
const KINDS: Record<string, string> = { s: 'text', inlineStr: 'text', str: 'text', b: 'bool', e: 'error', d: 'date', n: 'number' }
const kindOf = (t: string | undefined, value: string | null) => value === null || value === '' ? null : KINDS[t ?? 'n'] ?? `t=${t}`
// A range written from a cell, as row and column steps from it, so it compares equal when the cell
// and its range move together.
const fromCell = (ref: string, range: string) => {
  const at = (x: string) => { const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(x); return m ? [[...m[1]].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0), Number(m[2])] : null }
  const o = at(ref)
  return range.split(':').map(x => { const p = at(x); return p && o ? `${p[0] - o[0]},${p[1] - o[1]}` : x }).join(':')
}
function extraOf(ref: string, attrs: string, inner: string) {
  const own = all(attrs, /([\w:]+)="([^"]*)"/g).filter(m => !['r', 's', 't'].includes(m[1])).map(m => `${m[1]}=${m[2]}`).sort()
  const f = /<f\b([^>]*?)\s*(?:\/>|>)/.exec(inner)
  if (f) {
    const fa = Object.fromEntries(all(f[1], /([\w:]+)="([^"]*)"/g).map(m => [m[1], m[2]]))
    // A shared formula made into ordinary ones is the same formula (keepResults.ts).
    const shared = fa.t === 'shared'
    for (const [k, v] of Object.entries(fa).sort()) {
      if (k === 'si' || (shared && (k === 't' || k === 'ref'))) continue
      own.push(`f.${k}=${k === 'ref' ? fromCell(ref, v) : v}`)
    }
  }
  const rest = inner.replace(/<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>)/, '').replace(/<v\b[^>]*?(?:\/>|>[\s\S]*?<\/v>)/, '').replace(/<is\b[^>]*?(?:\/>|>[\s\S]*?<\/is>)/, '').trim()
  if (rest) own.push(norm(rest))
  return own.length ? own.join(' ') : null
}

// A part's path from a relationship's target, relative to the part that names it.
const resolvePart = (from: string, target: string) => {
  if (target.startsWith('/')) return target.slice(1)
  const parts = from.split('/').slice(0, -1)
  for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg) }
  return parts.join('/')
}

// Everything in a sheet's XML that a write to its list never needs to change, canonical: element
// attributes in one order, numbers written one way. Left out: the cells, the used-range note, the
// hyperlinks and merges (compared by cell), and where each dropdown or colour rule applies and the
// autofilter's range (compared on their own). A rule's formulas are kept, written relative to the
// first cell it applies to, so a rule that moves with its cells still compares equal.
export function sheetRest(xml: string) {
  let x = xml.replace(/<sheetData\b[\s\S]*?<\/sheetData>|<sheetData\s*\/>/, '')
    .replace(/<dimension\b[^>]*\/>/, '')
    .replace(/<hyperlinks\b[\s\S]*?<\/hyperlinks>/, '')
    .replace(/<mergeCells\b[\s\S]*?<\/mergeCells>/, '')
  const anchor = (sqref: string) => { const m = /^\$?([A-Z]+)\$?(\d+)/.exec(sqref.trim()); return m ? `${m[1]}${m[2]}` : null }
  const relative = (body: string, sqref: string) => { const a = anchor(sqref); return a ? body.replace(/(<(?:formula|formula1|formula2|xm:f)>)([\s\S]*?)(<\/(?:formula|formula1|formula2|xm:f)>)/g, (m, o, f, c) => o + moveFormula(decode(f), a, 'AAA100000') + c) : body }
  x = x.replace(/<(conditionalFormatting|dataValidation)\b([^>]*?)\bsqref="([^"]*)"([^>]*)>([\s\S]*?)<\/\1>/g, (m, tag, a, sq, b, body) => `<${tag}${a}${b}>${relative(body, sq)}</${tag}>`)
  x = x.replace(/<(x14:conditionalFormatting|x14:dataValidation)\b([^>]*)>([\s\S]*?)<\/\1>/g, (m, tag, a, body) => { const sq = /<xm:sqref>([^<]*)<\/xm:sqref>/.exec(body)?.[1] ?? ''; return `<${tag}${a}>${relative(body, sq).replace(/<xm:sqref>[^<]*<\/xm:sqref>/, '')}</${tag}>` })
  // An empty <sheetPr/> says nothing, and the library adds one.
  x = x.replace(/<sheetPr\s*\/>|<sheetPr>\s*<\/sheetPr>/, '')
  return x.replace(/<\?xml[^>]*\?>/, '').replace(/>\s+</g, '><').replace(/<([\w:]+)((?:\s+[\w:]+="[^"]*")*)\s*(\/?)>/g, (m, tag, a, close) => {
    const omit = tag === 'autoFilter' ? 'ref' : tag === 'dataValidations' || tag === 'x14:dataValidations' ? 'count' : undefined
    return `<${tag}${canonAttrs(a, omit)}${close}>`
  }).trim()
}

const BUILTIN_FMT: Record<string, string> = { 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 22: 'm/d/yyyy h:mm', 49: '@' }

function blocks(xml: string, tag: string) {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml)
  if (!m) return []
  // The attributes are matched lazily: a greedy match runs past a self-closed <xf .../> into the
  // next <xf ...>...</xf>, and Excel writes both forms side by side.
  return all(m[1], /<(\w+)(\s[^>]*?)?(?:\/>|>[\s\S]*?<\/\1>)/g).map(x => x[0])
}

function resolveStyles(stylesXml: string) {
  const numFmts = Object.fromEntries(all(stylesXml, /<numFmt\b[^>]*>/g)
    .map(([tag]) => [decode(attr(tag, 'numFmtId')), decode(attr(tag, 'formatCode'))] as const))
  const fonts = blocks(stylesXml, 'fonts').map(canon)
  const fills = blocks(stylesXml, 'fills').map(canon)
  const borders = blocks(stylesXml, 'borders').map(canon)
  const xfs = blocks(stylesXml, 'cellXfs')
  return xfs.map(xf => {
    const id = attr(xf, 'numFmtId') ?? '0'
    // Only the alignment's settings count, however the element is written.
    const align = /<alignment\b([^>]*?)\s*\/?>/.exec(xf)
    return JSON.stringify({
      numFmt: numFmts[id] ?? BUILTIN_FMT[id] ?? `builtin:${id}`,
      font: fonts[+(attr(xf, 'fontId') ?? 0)],
      fill: fills[+(attr(xf, 'fillId') ?? 0)],
      border: borders[+(attr(xf, 'borderId') ?? 0)],
      align: align ? `<alignment${norm(align[1]).replace(/^(?=\S)/, ' ')}/>` : '',
    })
  })
}

// The source is a path or the file's bytes.
export async function inspect(source: WorkbookBytes) {
  const zip = await JSZip.loadAsync(typeof source === 'string' ? readFileSync(source) : source)
  // As every XML reader reads it: a carriage return not written as a reference is a line feed.
  const readText = async (part: JSZip.JSZipObject) => (await part.async('string')).replace(/\r\n?/g, '\n')
  async function requiredText(path: string) {
    const part = zip.file(path)
    if (!part) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.partMissing', params: { part: path } })
    return readText(part)
  }
  const optionalText = async (p: string) => { const part = zip.file(p); return part ? readText(part) : '' }
  const files = Object.keys(zip.files)
  const workbook = await requiredText('xl/workbook.xml')
  const rels = await requiredText('xl/_rels/workbook.xml.rels')
  const targets = (xml: string): Record<string, string> => Object.fromEntries(all(xml, /<Relationship\b[^>]*>/g)
    .map(([tag]) => [decode(attr(tag, 'Id')), decode(attr(tag, 'Target'))] as const))
  const relTarget = targets(rels)
  const sis = all(await optionalText('xl/sharedStrings.xml'), /<si>([\s\S]*?)<\/si>|<si\/>/g).map(m => m[1] ?? '')
  const shared = sis.map(plainText)
  const sharedRich = sis.map(richOf)
  const styles = resolveStyles(await optionalText('xl/styles.xml'))

  const cells: Record<string, InspectedCell> = {}
  // How Excel styles a cell with no style of its own: its row's style, else its column's, else the default.
  const emptyStyle: Record<string, (ref: string) => string | null> = {}
  const definedNames = all(workbook, /<definedName [^>]*name="([^"]+)"[^>]*>([^<]*)</g).map(m => `${m[1]}=${decode(m[2])}`)
  const features: WorkbookFeatures = { sheets: [], hiddenSheets: [], definedNames, tables: 0, charts: 0, notes: 0, drawings: 0 }
  features.charts = files.filter(f => /^xl\/charts\/chart\d+\.xml$/.test(f)).length
  const tableParts = new Set(files.filter(f => /^xl\/tables\/table\d+\.xml$/.test(f)))
  features.drawings = files.filter(f => /^xl\/drawings\/drawing\d+\.xml$/.test(f)).length
  for (const f of files.filter(f => /^xl\/comments\d*\.xml$/.test(f))) features.notes += all(await requiredText(f), /<comment /g).length


  for (const s of all(workbook, /<sheet [^>]*\/>/g)) {
    const name = decode(attr(s[0], 'name')); const rid = attr(s[0], 'r:id')
    features.sheets.push(name)
    if (attr(s[0], 'state') === 'hidden') features.hiddenSheets.push(name)
    if (!rid || !relTarget[rid]) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.sheetRelationshipMissing' })
    const sheetPath = 'xl/' + relTarget[rid].replace(/^\/?xl\//, '')
    const xml = await requiredText(sheetPath)
    const f = (k: string, v: unknown) => { features[`${name}:${k}`] = v }
    // Each cell's hyperlink, from the sheet's <hyperlink> elements and its relationships.
    const srels = await optionalText(sheetPath.replace(/([^/]+)$/, '_rels/$1.rels'))
    const linkTarget = targets(srels)
    const links: Record<string, string | null> = Object.fromEntries(all(xml, /<hyperlink [^>]*\/?>/g).map(m => [attr(m[0], 'ref'), linkTarget[attr(m[0], 'r:id') ?? ''] ?? attr(m[0], 'location') ?? null]))
    // Dropdowns and conditional formats, including the ones Excel keeps in the sheet's extension
    // list (x14), such as a dropdown whose list is on another sheet.
    const x14 = (tag: string) => all(xml, new RegExp(`<x14:${tag}[ >][\\s\\S]*?<xm:sqref>([^<]+)</xm:sqref>`, 'g')).map(m => m[1])
    // Where each applies, from its whole start tag: Excel writes sqref last, after a dropdown's
    // prompt and error messages, which can run to hundreds of characters.
    const sqrefs = (tag: string) => all(xml, new RegExp(`<${tag}(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'g')).map(m => attr(m[1], 'sqref'))
    f('dataValidations', [...sqrefs('dataValidation'), ...x14('dataValidation')].join(' '))
    f('conditionalFormats', [...sqrefs('conditionalFormatting'), ...x14('conditionalFormatting')].join(' '))
    f('hyperlinks', all(xml, /<hyperlink /g).length)
    // Notes (Excel's cell comments) by cell, with where each note's box is drawn, and the cells
    // of any comment threads.
    const relOf = (type: string) => all(srels, /<Relationship\b[^>]*>/g).map(m => m[0]).filter(r => decode(attr(r, 'Type')).endsWith(`/${type}`)).map(r => resolvePart(sheetPath, decode(attr(r, 'Target'))))
    for (const table of relOf('table')) tableParts.add(table)
    const notes: Record<string, string> = {}
    for (const p of relOf('comments')) for (const m of all(await requiredText(p), /<comment ([^>]*)>([\s\S]*?)<\/comment>/g)) notes[decode(attr(m[1], 'ref'))] = plainText(m[2])
    const shapes = []
    for (const p of relOf('vmlDrawing')) for (const m of all(await requiredText(p), /<x:ClientData ObjectType="Note"[^>]*>([\s\S]*?)<\/x:ClientData>/g)) {
      const at = (tag: string) => (new RegExp(`<x:${tag}>([^<]*)</x:${tag}>`).exec(m[1])?.[1] ?? '').replace(/\s+/g, '')
      shapes.push(`${at('Column')},${at('Row')}@${at('Anchor')}`)
    }
    f('notes', notes)
    f('noteShapes', shapes.sort().join(' '))
    const threads = []
    for (const p of relOf('threadedComment')) for (const m of all(await requiredText(p), /<threadedComment [^>]*>/g)) threads.push(decode(attr(m[0], 'ref')))
    f('threads', [...new Set(threads)].sort().join(' '))
    // Rows that are hidden or have a height of their own.
    const rows: Record<string, string> = {}
    const rowStyle: Record<number, string> = {}
    let row = 0
    for (const [tag] of all(xml, /<row\b[^>]*>/g)) {
      const r = attr(tag, 'r')
      row = r === undefined ? row + 1 : Number(r)
      const style = attr(tag, 's')
      const own = attr(tag, 'customFormat')
      if (style && (own === '1' || own === 'true')) rowStyle[row] = styles[Number(style)]
      const hidden = attr(tag, 'hidden'); const custom = attr(tag, 'customHeight')
      const look = [hidden === '1' || hidden === 'true' ? 'hidden' : '', custom === '1' || custom === 'true' ? `height ${Number(attr(tag, 'ht'))}` : ''].filter(Boolean).join(', ')
      if (look) rows[row] = look
    }
    f('rows', rows)
    f('rest', sheetRest(xml))
    f('merges', all(xml, /<mergeCell ref="([^"]+)"/g).map(m => m[1]).join(' '))
    f('frozen', /<pane [^>]*state="frozen"/.test(xml))
    f('colWidths', all(xml, /<col [^>]*\/>/g).map(m => `${attr(m[0], 'min')}-${attr(m[0], 'max')}:${Number(attr(m[0], 'width')).toFixed(1)}`).join(' '))
    const colStyle = all(xml, /<col [^>]*\/>/g).filter(m => attr(m[0], 'style')).map(m => ({ min: Number(attr(m[0], 'min')), max: Number(attr(m[0], 'max')), s: styles[Number(attr(m[0], 'style'))] }))
    emptyStyle[name] = (ref) => {
      const [, letters, row] = /^([A-Z]+)(\d+)$/.exec(ref) ?? []
      if (!letters) return null
      const n = [...letters].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
      return rowStyle[Number(row)] ?? colStyle.find(c => n >= c.min && n <= c.max)?.s ?? styles[0] ?? null
    }
    const sharedFormula: Record<string, { at: string; text: string }> = {}
    for (const m of all(xml, /<c [^>]*\br="([A-Z]+\d+)"[^>]*>\s*<f ([^>]*\bt="shared"[^>]*)>(?=[^<]*[^<\s])([^<]+)<\/f>/g)) sharedFormula[decode(attr(m[2], 'si'))] = { at: m[1], text: decode(m[3]) }
    for (const c of all(xml, /<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = c[1]; const inner = c[2] ?? ''
      const ref = attr(a, 'r'); const t = attr(a, 't'); const sIdx = attr(a, 's')
      if (!ref) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.cellReferenceMissing' })
      const fm = /<f[^>]*>([\s\S]*?)<\/f>/.exec(inner); const vm = /<v>([\s\S]*?)<\/v>/.exec(inner)
      const isM = /<is>([\s\S]*?)<\/is>/.exec(inner)
      let value = vm ? decode(vm[1]) : isM ? plainText(isM[1]) : null
      let rich = isM ? richOf(isM[1]) : null
      if (t === 's' && value !== null) { rich = sharedRich[+value] ?? null; value = shared[+value] }
      else if (value !== null && (t === undefined || t === 'n') && value !== '') value = String(Number(value))
      // A cell of a shared formula has no text of its own, written <f t="shared" si="0"/> or
      // as an empty element: its formula is the shared one moved to it.
      const sharedF = /<f ([^>]*\bt="shared"[^>]*?)(?:\/>|>\s*<\/f>)/.exec(inner)
      const master = sharedF ? sharedFormula[decode(attr(sharedF[1], 'si'))] : null
      const formula = sharedF ? (master ? moveFormula(master.text, master.at, ref) : null) : fm ? decode(fm[1]) : null
      const style = sIdx === undefined ? emptyStyle[name](ref) : styles[Number(sIdx)] ?? null
      // An empty cell, or one holding an empty string, that looks as its row and column do is as no cell at all.
      const link = links[ref] ?? null
      const extra = extraOf(ref, a, inner)
      if ((value === null || value === '') && formula === null && link === null && extra === null && style === emptyStyle[name](ref)) continue
      cells[`${name}!${ref}`] = { value, formula, style, link, rich, kind: kindOf(t, value), extra }
    }
    // A hyperlink can sit on a cell that has no element of its own.
    for (const [ref, link] of Object.entries(links)) if (!cells[`${name}!${ref}`]) cells[`${name}!${ref}`] = { value: null, formula: null, style: emptyStyle[name](ref), link, rich: null, kind: null, extra: null }
  }
  features.tables = tableParts.size
  for (const path of tableParts) {
    const xml = await requiredText(path)
    const match = /<table\b[^>]*>/.exec(xml)
    if (!match) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.tableDefinitionMissing', params: { path } })
    const table = match[0]
    features[`table:${attr(table, 'name') ?? attr(table, 'displayName')}`] = attr(table, 'ref')
  }
  const styleOf = (key: string) => { if (cells[key]) return cells[key].style; const split = key.lastIndexOf('!'); return emptyStyle[key.slice(0,split)]?.(key.slice(split+1)) ?? styles[0] ?? null }
  return { cells, features, styleOf }
}

// What differs between two inspections: features lost or changed, and cells changed.
// `intended` lists the cells a write meant to change; any other change is a failure.
export function diff(before: Inspection, after: Inspection, intended: string[] = []) {
  const features = []
  for (const k of new Set([...Object.keys(before.features), ...Object.keys(after.features)])) {
    const a = JSON.stringify(before.features[k]); const b = JSON.stringify(after.features[k])
    if (a !== b) features.push(`${k}: ${a} → ${b}`)
  }
  const unintended: string[] = []
  const unchangedIntended = new Set(intended)
  // A cell with no element of its own looks as Excel styles it: its row's style, else its
  // column's. So a library writing out an empty cell in its row's style changes nothing.
  const cell = (insp: Inspection, k: string): InspectedCell => insp.cells[k] ?? { value: null, formula: null, link: null, style: insp.styleOf ? insp.styleOf(k) : null }
  for (const k of new Set([...Object.keys(before.cells), ...Object.keys(after.cells)])) {
    const a = cell(before, k); const b = cell(after, k)
    const what = []
    // An empty string and no value read the same to a person, so they count as equal.
    if ((a.value || null) !== (b.value || null)) what.push('value')
    if (a.formula !== b.formula) what.push('formula')
    if (a.link !== b.link) what.push('link')
    if ((a.rich ?? null) !== (b.rich ?? null)) what.push('rich text')
    if ((a.value || null) !== null && (a.kind ?? null) !== (b.kind ?? null)) what.push('kind of value')
    if ((a.extra ?? null) !== (b.extra ?? null)) what.push('settings')
    if (a.style !== b.style) what.push('style')
    if (!what.length) continue
    if (!unchangedIntended.delete(k)) unintended.push(`${k} (${what.join(', ')})`)
  }
  return { features, unintended, missingIntended: intended.filter(k => unchangedIntended.has(k)) }
}

// Every part of the file (directories aside), by name, as its unpacked bytes.
export async function parts(source: WorkbookBytes) {
  const zip = await JSZip.loadAsync(typeof source === 'string' ? readFileSync(source) : source)
  const out: Record<string, Buffer> = {}
  for (const [name, f] of Object.entries(zip.files)) if (!f.dir) out[name] = await f.async('nodebuffer')
  return out
}
// The parts that differ byte for byte between two files, that one has and the other lacks.
export async function changedParts(before: WorkbookBytes, after: WorkbookBytes) {
  const a = await parts(before), b = await parts(after)
  return {
    changed: Object.keys(a).filter(k => b[k] && !a[k].equals(b[k])),
    added: Object.keys(b).filter(k => !a[k]),
    removed: Object.keys(a).filter(k => !b[k]),
    before: a, after: b,
  }
}

