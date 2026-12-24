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

const attr = (xml, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(xml); return m ? m[1] : undefined }
const all = (xml, re) => [...xml.matchAll(re)]
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
// An element written empty as <a></a> is the same as <a/>.
const norm = (xml) => (xml ?? '').replace(/\s+/g, ' ').replace(/ ?\/>/g, '/>').replace(/<(\w+)([^>]*?)><\/\1>/g, '<$1$2/>').trim()
// The same style written with its child elements in another order is the same style.
const canon = (xml) => {
  const n = norm(xml); const m = /^<(\w+)([^>]*)>([\s\S]*)<\/\1>$/.exec(n)
  if (!m) return n
  const kids = [...m[3].matchAll(/<(\w+)(?:[^>]*\/>|[^>]*>[\s\S]*?<\/\1>)/g)].map(k => k[0]).sort()
  return `<${m[1]}${m[2]}>${kids.join('')}</${m[1]}>`
}

// A shared formula is written once, on its first cell, and Excel works out each other cell's from
// it by moving its relative references. So every cell gets its own formula text to compare.
const colNum = (l) => [...l].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
const colLetters = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }
export function moveFormula(text, from, to) {
  const [, fc, fr] = /^([A-Z]+)(\d+)$/.exec(from); const [, tc, tr] = /^([A-Z]+)(\d+)$/.exec(to)
  const dc = colNum(tc) - colNum(fc); const dr = +tr - +fr
  return text.split(/("[^"]*")/).map((part, i) => i % 2 ? part : part.replace(/(^|[^A-Za-z0-9_.!\]$])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g,
    (m, pre, cAbs, c, rAbs, r) => `${pre}${cAbs}${cAbs ? c : colLetters(colNum(c) + dc)}${rAbs}${rAbs ? r : +r + dr}`)).join('')
}

// The text of a shared or inline string, joining its runs, and the look of each run of a rich-text
// one: null for plain text. Rich text written another way (an empty run look, attributes in
// another order) is the same rich text.
const plainText = (xml) => all(xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''), /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\/>/g).map(t => decode(t[1] ?? '')).join('')
function richOf(xml) {
  const runs = all(xml, /<r>([\s\S]*?)<\/r>/g).map(m => {
    const look = /<rPr>([\s\S]*?)<\/rPr>/.exec(m[1])?.[1] ?? ''
    const props = all(look, /<(\w+)((?:\s[^>]*?)?)\s*\/>/g).map(p => `${p[1]}${canonAttrs(p[2])}`).sort().join(' ')
    return [props, plainText(m[1])]
  })
  if (!runs.length) return null
  // Runs with the same look side by side are one run.
  const merged = []
  for (const r of runs) { const last = merged.at(-1); if (last && last[0] === r[0]) last[1] += r[1]; else merged.push([...r]) }
  return JSON.stringify(merged)
}
const canonAttrs = (a = '') => all(a, /([\w:]+)="([^"]*)"/g).filter(m => m[1] !== 'xml:space').map(m => `${m[1]}=${m[2] !== '' && !Number.isNaN(Number(m[2])) ? Number(m[2]) : m[2]}`).sort().map(x => ` ${x}`).join('')

// A part's path from a relationship's target, relative to the part that names it.
const resolvePart = (from, target) => {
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
export function sheetRest(xml) {
  let x = xml.replace(/<sheetData\b[\s\S]*?<\/sheetData>|<sheetData\s*\/>/, '')
    .replace(/<dimension\b[^>]*\/>/, '')
    .replace(/<hyperlinks\b[\s\S]*?<\/hyperlinks>/, '')
    .replace(/<mergeCells\b[\s\S]*?<\/mergeCells>/, '')
  const anchor = (sqref) => { const m = /^\$?([A-Z]+)\$?(\d+)/.exec(sqref.trim()); return m ? `${m[1]}${m[2]}` : null }
  const relative = (body, sqref) => { const a = anchor(sqref); return a ? body.replace(/(<(?:formula|formula1|formula2|xm:f)>)([\s\S]*?)(<\/(?:formula|formula1|formula2|xm:f)>)/g, (m, o, f, c) => o + moveFormula(decode(f), a, 'AAA100000') + c) : body }
  x = x.replace(/<(conditionalFormatting|dataValidation)\b([^>]*?)\bsqref="([^"]*)"([^>]*)>([\s\S]*?)<\/\1>/g, (m, tag, a, sq, b, body) => `<${tag}${a}${b}>${relative(body, sq)}</${tag}>`)
  x = x.replace(/<(x14:conditionalFormatting|x14:dataValidation)\b([^>]*)>([\s\S]*?)<\/\1>/g, (m, tag, a, body) => { const sq = /<xm:sqref>([^<]*)<\/xm:sqref>/.exec(body)?.[1] ?? ''; return `<${tag}${a}>${relative(body, sq).replace(/<xm:sqref>[^<]*<\/xm:sqref>/, '')}</${tag}>` })
  x = x.replace(/(<(?:x14:)?dataValidations\b[^>]*?)\s*\bcount="\d+"/g, '$1')
  x = x.replace(/(<autoFilter\b[^>]*?)\s*\bref="[^"]*"/g, '$1')
  // An empty <sheetPr/> says nothing, and the library adds one.
  x = x.replace(/<sheetPr\s*\/>|<sheetPr>\s*<\/sheetPr>/, '')
  return x.replace(/<\?xml[^>]*\?>/, '').replace(/>\s+</g, '><').replace(/<([\w:]+)((?:\s+[\w:]+="[^"]*")*)\s*(\/?)>/g, (m, tag, a, close) => `<${tag}${canonAttrs(a)}${close}>`).trim()
}

const BUILTIN_FMT = { 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 22: 'm/d/yyyy h:mm', 49: '@' }

function blocks(xml, tag) {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml)
  if (!m) return []
  // The attributes are matched lazily: a greedy match runs past a self-closed <xf .../> into the
  // next <xf ...>...</xf>, and Excel writes both forms side by side.
  return all(m[1], /<(\w+)(\s[^>]*?)?(?:\/>|>[\s\S]*?<\/\1>)/g).map(x => x[0])
}

function resolveStyles(stylesXml) {
  const numFmts = Object.fromEntries(all(stylesXml, /<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g).map(m => [m[1], decode(m[2])]))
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
export async function inspect(source) {
  const zip = await JSZip.loadAsync(typeof source === 'string' ? readFileSync(source) : source)
  const text = async (p) => (zip.file(p) ? await zip.file(p).async('string') : '')
  const files = Object.keys(zip.files)
  const workbook = await text('xl/workbook.xml')
  const rels = await text('xl/_rels/workbook.xml.rels')
  const relTarget = Object.fromEntries(all(rels, /<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g).map(m => [m[1], m[2].replace(/^\/?xl\//, '')]))
  const sis = all(await text('xl/sharedStrings.xml'), /<si>([\s\S]*?)<\/si>|<si\/>/g).map(m => m[1] ?? '')
  const shared = sis.map(plainText)
  const sharedRich = sis.map(richOf)
  const styles = resolveStyles(await text('xl/styles.xml'))

  const cells = {}
  // How Excel styles a cell with no style of its own: its row's style, else its column's, else the default.
  const emptyStyle = {}
  const features = { sheets: [], hiddenSheets: [], definedNames: [], tables: 0, charts: 0, notes: 0, drawings: 0 }
  features.charts = files.filter(f => /^xl\/charts\/chart\d+\.xml$/.test(f)).length
  features.tables = files.filter(f => /^xl\/tables\/table\d+\.xml$/.test(f)).length
  features.drawings = files.filter(f => /^xl\/drawings\/drawing\d+\.xml$/.test(f)).length
  for (const f of files.filter(f => /^xl\/comments\d*\.xml$/.test(f))) features.notes += all(await text(f), /<comment /g).length
  features.definedNames = all(workbook, /<definedName [^>]*name="([^"]+)"[^>]*>([^<]*)</g).map(m => `${m[1]}=${decode(m[2])}`)
  for (const t of files.filter(f => /^xl\/tables\/table\d+\.xml$/.test(f))) {
    const x = await text(t); features[`table:${attr(x, 'name')}`] = attr(x, 'ref')
  }

  for (const s of all(workbook, /<sheet [^>]*\/>/g)) {
    const name = decode(attr(s[0], 'name')); const rid = attr(s[0], 'r:id')
    features.sheets.push(name)
    if (attr(s[0], 'state') === 'hidden') features.hiddenSheets.push(name)
    const sheetPath = 'xl/' + relTarget[rid]
    const xml = await text(sheetPath)
    const f = (k, v) => { features[`${name}:${k}`] = v }
    // Each cell's hyperlink, from the sheet's <hyperlink> elements and its relationships.
    const srels = await text(sheetPath.replace(/([^/]+)$/, '_rels/$1.rels'))
    const linkTarget = Object.fromEntries(all(srels, /<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g).map(m => [m[1], decode(m[2])]))
    const links = Object.fromEntries(all(xml, /<hyperlink [^>]*\/?>/g).map(m => [attr(m[0], 'ref'), linkTarget[attr(m[0], 'r:id')] ?? attr(m[0], 'location') ?? null]))
    // Dropdowns and conditional formats, including the ones Excel keeps in the sheet's extension
    // list (x14), such as a dropdown whose list is on another sheet.
    const x14 = (tag) => all(xml, new RegExp(`<x14:${tag}[ >][\\s\\S]*?<xm:sqref>([^<]+)</xm:sqref>`, 'g')).map(m => m[1])
    // Where each applies, from its whole start tag: Excel writes sqref last, after a dropdown's
    // prompt and error messages, which can run to hundreds of characters.
    const sqrefs = (tag) => all(xml, new RegExp(`<${tag}(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'g')).map(m => attr(m[1], 'sqref'))
    f('dataValidations', [...sqrefs('dataValidation'), ...x14('dataValidation')].join(' '))
    f('conditionalFormats', [...sqrefs('conditionalFormatting'), ...x14('conditionalFormatting')].join(' '))
    f('hyperlinks', all(xml, /<hyperlink /g).length)
    // Notes (Excel's cell comments) by cell, with where each note's box is drawn, and the cells
    // of any comment threads.
    const relOf = (type) => all(srels, /<Relationship [^>]*\/?>/g).map(m => m[0]).filter(r => attr(r, 'Type')?.endsWith(`/${type}`)).map(r => resolvePart(sheetPath, decode(attr(r, 'Target'))))
    const notes = {}
    for (const p of relOf('comments')) for (const m of all(await text(p), /<comment ([^>]*)>([\s\S]*?)<\/comment>/g)) notes[attr(m[1], 'ref')] = plainText(m[2])
    const shapes = []
    for (const p of relOf('vmlDrawing')) for (const m of all(await text(p), /<x:ClientData ObjectType="Note"[^>]*>([\s\S]*?)<\/x:ClientData>/g)) {
      const at = (tag) => (new RegExp(`<x:${tag}>([^<]*)</x:${tag}>`).exec(m[1])?.[1] ?? '').replace(/\s+/g, '')
      shapes.push(`${at('Column')},${at('Row')}@${at('Anchor')}`)
    }
    f('notes', notes)
    f('noteShapes', shapes.sort().join(' '))
    const threads = []
    for (const p of relOf('threadedComment')) for (const m of all(await text(p), /<threadedComment [^>]*>/g)) threads.push(attr(m[0], 'ref'))
    f('threads', [...new Set(threads)].sort().join(' '))
    // Rows that are hidden or have a height of their own.
    const rows = {}
    for (const m of all(xml, /<row [^>]*>/g)) {
      const hidden = attr(m[0], 'hidden'); const custom = attr(m[0], 'customHeight')
      const look = [hidden === '1' || hidden === 'true' ? 'hidden' : '', custom === '1' || custom === 'true' ? `height ${Number(attr(m[0], 'ht'))}` : ''].filter(Boolean).join(', ')
      if (look) rows[attr(m[0], 'r')] = look
    }
    f('rows', rows)
    f('rest', sheetRest(xml))
    f('merges', all(xml, /<mergeCell ref="([^"]+)"/g).map(m => m[1]).join(' '))
    f('frozen', /<pane [^>]*state="frozen"/.test(xml))
    f('colWidths', all(xml, /<col [^>]*\/>/g).map(m => `${attr(m[0], 'min')}-${attr(m[0], 'max')}:${Number(attr(m[0], 'width')).toFixed(1)}`).join(' '))
    const colStyle = all(xml, /<col [^>]*\/>/g).filter(m => attr(m[0], 'style')).map(m => ({ min: +attr(m[0], 'min'), max: +attr(m[0], 'max'), s: styles[+attr(m[0], 'style')] }))
    const rowStyle = Object.fromEntries(all(xml, /<row [^>]*>/g).filter(m => attr(m[0], 's') && attr(m[0], 'customFormat') === '1').map(m => [attr(m[0], 'r'), styles[+attr(m[0], 's')]]))
    emptyStyle[name] = (ref) => {
      const [, letters, row] = /^([A-Z]+)(\d+)$/.exec(ref)
      const n = [...letters].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
      return rowStyle[row] ?? colStyle.find(c => n >= c.min && n <= c.max)?.s ?? styles[0] ?? null
    }
    const sharedFormula = {}
    for (const m of all(xml, /<c [^>]*\br="([A-Z]+\d+)"[^>]*>\s*<f ([^>]*\bt="shared"[^>]*)>([^<]+)<\/f>/g)) sharedFormula[attr(m[2], 'si')] = { at: m[1], text: decode(m[3]) }
    for (const c of all(xml, /<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = c[1]; const inner = c[2] ?? ''
      const ref = attr(a, 'r'); const t = attr(a, 't'); const sIdx = +(attr(a, 's') ?? 0)
      const fm = /<f[^>]*>([\s\S]*?)<\/f>/.exec(inner); const vm = /<v>([\s\S]*?)<\/v>/.exec(inner)
      const isM = /<is>([\s\S]*?)<\/is>/.exec(inner)
      let value = vm ? decode(vm[1]) : isM ? plainText(isM[1]) : null
      let rich = isM ? richOf(isM[1]) : null
      if (t === 's' && value !== null) { rich = sharedRich[+value] ?? null; value = shared[+value] }
      else if (value !== null && (t === undefined || t === 'n') && value !== '') value = String(Number(value))
      const sharedF = /<f ([^>]*\bt="shared"[^>]*)\/>/.exec(inner)
      const master = sharedF ? sharedFormula[attr(sharedF[1], 'si')] : null
      const formula = fm ? decode(fm[1]) : master ? moveFormula(master.text, master.at, ref) : null
      const style = styles[sIdx] ?? null
      // An empty cell, or one holding an empty string, in the default style looks like no cell at all.
      const link = links[ref] ?? null
      if ((value === null || value === '') && formula === null && link === null && (style === null || style === styles[0])) continue
      cells[`${name}!${ref}`] = { value, formula, style, link, rich }
    }
    // A hyperlink can sit on a cell that has no element of its own.
    for (const [ref, link] of Object.entries(links)) if (!cells[`${name}!${ref}`]) cells[`${name}!${ref}`] = { value: null, formula: null, style: emptyStyle[name](ref), link, rich: null }
  }
  const styleOf = (key) => { if (cells[key]) return cells[key].style; const [sheet, ref] = key.split('!'); return emptyStyle[sheet]?.(ref) ?? styles[0] ?? null }
  return { cells, features, styleOf }
}

// What differs between two inspections: features lost or changed, and cells changed.
// `intended` lists the cells a write meant to change; any other change is a failure.
export function diff(before, after, intended = []) {
  const features = []
  for (const k of new Set([...Object.keys(before.features), ...Object.keys(after.features)])) {
    const a = JSON.stringify(before.features[k]); const b = JSON.stringify(after.features[k])
    if (a !== b) features.push(`${k}: ${a} → ${b}`)
  }
  const unintended = []; const changedIntended = []
  // A cell with no element of its own looks as Excel styles it: its row's style, else its
  // column's. So a library writing out an empty cell in its row's style changes nothing.
  const cell = (insp, k) => insp.cells[k] ?? { value: null, formula: null, link: null, style: insp.styleOf ? insp.styleOf(k) : null }
  for (const k of new Set([...Object.keys(before.cells), ...Object.keys(after.cells)])) {
    const a = cell(before, k); const b = cell(after, k)
    const what = []
    // An empty string and no value read the same to a person, so they count as equal.
    if (((a?.value ?? null) || null) !== ((b?.value ?? null) || null)) what.push('value')
    if ((a?.formula ?? null) !== (b?.formula ?? null)) what.push('formula')
    if ((a?.link ?? null) !== (b?.link ?? null)) what.push('link')
    if ((a?.rich ?? null) !== (b?.rich ?? null)) what.push('rich text')
    if ((a?.style ?? null) !== (b?.style ?? null)) what.push('style')
    if (!what.length) continue
    if (intended.includes(k)) changedIntended.push(k)
    else unintended.push(`${k} (${what.join(', ')})`)
  }
  return { features, unintended, missingIntended: intended.filter(k => !changedIntended.includes(k)) }
}

// Every part of the file (directories aside), by name, as its unpacked bytes.
export async function parts(source) {
  const zip = await JSZip.loadAsync(typeof source === 'string' ? readFileSync(source) : source)
  const out = {}
  for (const [name, f] of Object.entries(zip.files)) if (!f.dir) out[name] = await f.async('nodebuffer')
  return out
}
// The parts that differ byte for byte between two files, that one has and the other lacks.
export async function changedParts(before, after) {
  const a = await parts(before), b = await parts(after)
  return {
    changed: Object.keys(a).filter(k => b[k] && !a[k].equals(b[k])),
    added: Object.keys(b).filter(k => !a[k]),
    removed: Object.keys(a).filter(k => !b[k]),
    before: a, after: b,
  }
}

// From the command line: node kit/xlsx/inspect.mjs <file.xlsx> [sheet]
// prints the workbook's features, then each cell with its value, formula, link and look.
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await inspect(process.argv[2])
  console.log(JSON.stringify(r.features, null, 1))
  for (const [k, c] of Object.entries(r.cells)) if (!process.argv[3] || k.startsWith(`${process.argv[3]}!`)) console.log(k, JSON.stringify({ value: c.value, formula: c.formula ?? undefined, link: c.link ?? undefined, style: c.style ? JSON.parse(c.style) : undefined }))
}
