// Typical mistakes in the Excel engine, its independent reader and keep-results, one at a time.
// Each must be caught by the suite. `find` must appear exactly once in its file.
const X = 'kit/xlsx/spreadsheet-connector.mjs', I = 'kit/xlsx/inspect.mjs', K = 'kit/xlsx/keep-results.mjs'
export default [
  // Reading and writing the file
  { format: 'xlsx', name: 'formula results not put back (from the bytes read)', file: X, find: '      await keepResults(bytes, tmp)\n', replace: '' },
  { format: 'xlsx', name: 'a write ignores a file changed since it was read (prepare)', file: X, find: 'const startedFrom = lastRead ?? read.fp', replace: 'const startedFrom = read.fp' },
  { format: 'xlsx', name: 'a read fingerprints the file again after parsing it', file: X, find: 'async read() { const { bytes, fp } = readOnce(path); const m = await open(bytes); lastRead = fp;', replace: 'async read() { const m = await open(readOnce(path).bytes); lastRead = readOnce(path).fp;' },
  { format: 'xlsx', name: 'an empty cell swallows the formula after it, whose result is lost', file: K, find: String.raw`xml = xml.replace(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (whole, attrs, inner) => {`, replace: String.raw`xml = xml.replace(/<c ([^>]*?)>([\s\S]*?)<\/c>/g, (whole, attrs, inner) => {` },
  { format: 'xlsx', name: 'a copy refused after it was written left beside the user\'s file', file: X, find: "    } catch (e) { rmSync(tmp, { force: true }); throw e }\n  }\n\n  return {", replace: "    } catch (e) { throw e }\n  }\n\n  return {" },
  { format: 'xlsx', name: 'verify given rows keyed by identifier, so repeated ones collapse', file: X, find: 'rows: now.records.map(({ id, row, fields: f }) => ({ id, row, fields: f }))', replace: 'rows: [...new Map(now.records.map(({ id, row, fields: f }) => [id, { id, row, fields: f }])).values()]' },
  { format: 'xlsx', name: 'verify given the rows as they were read, not the copy\'s', file: X, find: 'rows: now.records.map(({ id, row, fields: f }) => ({ id, row, fields: f }))', replace: 'rows: m.records.map(({ id, row, fields: f }) => ({ id, row, fields: f }))' },
  // The plan and its values
  { format: 'xlsx', name: 'the plan not checked before it runs', file: X, find: '      checkPlan(plan, sys)\n', replace: '' },
  { format: 'xlsx', name: 'a field not in the contract accepted', file: X, find: 'const unknown = Object.keys(s.fields).filter(k => !fields[k])', replace: 'const unknown = []' },
  { format: 'xlsx', name: 'control characters written into the XML', file: X, find: 'if (NOT_XML.test(s)) throw', replace: 'if (false) throw' },
  { format: 'xlsx', name: 'a day that doesn\'t exist rolled over (2026-02-30 to 2 March)', file: X, find: 'if (!isRealDate(v)) throw badValue(', replace: 'if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(v)) throw badValue(' },
  { format: 'xlsx', name: 'dates before 1 March 1900 written a day off', file: X, find: 'if (v < sys.earliest) throw', replace: 'if (false) throw' },
  { format: 'xlsx', name: 'NaN and Infinity written into a cell', file: X, find: "if (typeof v === 'number' && !Number.isFinite(v)) throw", replace: 'if (false) throw' },
  { format: 'xlsx', name: 'text that looks like a formula written as a formula', file: X, find: '    cell.value(v)\n    if (f.link)', replace: "    if (typeof v === 'string' && v.startsWith('=')) cell.formula(v.slice(1)); else cell.value(v)\n    if (f.link)" },
  // Rows with problems, fixed by position
  { format: 'xlsx', name: 'a repeated identifier not reported', file: X, find: 'if (count.get(lc(r.id)) > 1) ps.push', replace: 'if (false) ps.push' },
  { format: 'xlsx', name: 'an identifier two rows share guessed', file: X, find: 'if (hits.length > 1) throw badPlan(', replace: 'if (false) throw badPlan(' },
  { format: 'xlsx', name: 'any row named by its number', file: X, find: 'if (!fixable.has(step.row)) throw', replace: 'if (false) throw' },
  { format: 'xlsx', name: 'snapshots keyed by identifier only, so repeated ones collapse', file: X, find: 'return isBlank(r.id) ? `#${n}` : count.get(g) > 1 ? `${String(r.id).trim()} #${n}` : String(r.id)', replace: 'return String(r.id)' },
  // A removal moves everything that belongs to the row, or refuses
  { format: 'xlsx', name: 'notes not moved with their row', file: X, find: 'if (cPath && n.comments !== c) zip.file(cPath, n.comments)', replace: '' },
  { format: 'xlsx', name: 'links not moved with their row', file: X, find: '              moveLink(sheet, addr(c, y + 1), addr(c, y))\n', replace: '' },
  { format: 'xlsx', name: 'hidden rows and row heights not moved with their row', file: X, find: 'sheet.row(y).hidden(sheet.row(y + 1).hidden()); sheet.row(y).height(sheet.row(y + 1).height())', replace: '' },
  { format: 'xlsx', name: 'a colour rule\'s formula not moved with its cells', file: X, find: '  if (!a || !b || a === b) return body', replace: '  return body' },
  { format: 'xlsx', name: 'what can\'t move not checked at all', file: X, find: '      await guardMoves(ops, m, before)\n', replace: '' },
  { format: 'xlsx', name: 'formulas and names pointing into the moving rows ignored', file: X, find: 'for (const s of spans) if (touches(ref, s) && !covers(ref, s)) refuse(', replace: 'for (const s of spans) if (false) refuse(' },
  { format: 'xlsx', name: 'merged cells across the moving rows ignored', file: X, find: 'if (p && inCols(p)) for (const s of spans) if (touches(p, s)) refuse(s.op, `cells', replace: 'if (p && inCols(p)) for (const s of spans) if (false) refuse(s.op, `cells' },
  { format: 'xlsx', name: 'values beside the list on the moving rows ignored', file: X, find: 'if (beside) for (const s of spans)', replace: 'if (false) for (const s of spans)' },
  // Where the list ends
  { format: 'xlsx', name: 'a table\'s Total Row read as data', file: X, find: 'const limit = table ? table.ref.r2 - t : used', replace: 'const limit = table ? table.ref.r2 : used' },
  { format: 'xlsx', name: 'a table\'s Total Row not moved down by an add', file: X, find: 'moveRow(op.D + 1, to, true); emptyRow(op.D + 1)', replace: '' },
  { format: 'xlsx', name: 'a Total Row formula pointing at cells moved as it is', file: X, find: 'if (f && refsIn(f).length) refuse(', replace: 'if (false) refuse(' },
  { format: 'xlsx', name: 'a total right under the data read as a record', file: X, find: 'if (isTotal(y) && endsHere(y)) { totalAt = y; break }', replace: 'if (false) { totalAt = y; break }' },
  { format: 'xlsx', name: 'a row like a total in the middle ends the list, and the rows after it vanish', file: X, find: 'if (isTotal(y) && endsHere(y)) { totalAt = y; break }', replace: 'if (isTotal(y)) { totalAt = y; break }' },
  { format: 'xlsx', name: 'a summary under the total (a label beside a formula) taken for data', file: X, find: 'const notData = (y) => !typed(y) || isTotal(y) || sums(y)', replace: 'const notData = (y) => !typed(y) || isTotal(y)' },
  { format: 'xlsx', name: 'rows under a blank row neither reported nor counted as taken', file: X, find: 'if (endAt) for (let y = endAt + 1; y <= limit; y++) {', replace: 'if (false) for (let y = endAt + 1; y <= limit; y++) {' },
  { format: 'xlsx', name: 'a row after the end with a formula carried down beside it dropped silently', file: X, find: 'return f && !carried(y, c, f) && refsIn(f)', replace: 'return f && refsIn(f)' },
  // Reading cells
  { format: 'xlsx', name: 'the 1904 date system ignored', file: X, find: 'const sys = dateSystem(book.date1904)', replace: 'const sys = dateSystem(false)' },
  { format: 'xlsx', name: 'rich text read as an object', file: X, find: '  if (v instanceof XlsxPopulate.RichText) return v.text()\n', replace: '' },
  { format: 'xlsx', name: 'a header that is a number or a date matched by its stored value', file: X, find: "if (typeof v === 'number') return formatNumber(v, cell.style('numberFormat'), sys)", replace: "if (typeof v === 'number') return String(v)" },
  { format: 'xlsx', name: 'a contract field over a column of formulas accepted', file: X, find: "if (f && f === n) throw new SourceError('contract'", replace: "if (false) throw new SourceError('contract'" },
  // The check
  { format: 'xlsx', name: 'the part-by-part check skipped', file: X, find: "if (parts.length) throw new SourceError('check-failed'", replace: "if (false) throw new SourceError('check-failed'" },
  { format: 'xlsx', name: 'rich-text formatting not compared in the list', file: X, find: 'a.style === b.style && a.rich === b.rich &&', replace: 'a.style === b.style &&' },
  { format: 'xlsx', name: 'notes compared by count, not by cell', file: X, find: ".filter(k => !/:hyperlinks$/.test(k) && k !== 'notes')", replace: ".filter(k => !/:hyperlinks$/.test(k) && !/notes$/i.test(k))" },
  { format: 'xlsx', name: 'the list sheet\'s own settings not compared', file: I, find: "f('rest', sheetRest(xml))", replace: "f('rest', '')" },
  { format: 'xlsx', name: 'row looks (hidden, height) not compared', file: I, find: "    f('rows', rows)\n", replace: '' },
  { format: 'xlsx', name: 'where a dropdown applies read from the first 400 characters of its element only', file: I, find: "f('dataValidations', [...sqrefs('dataValidation'),", replace: "f('dataValidations', [...all(xml, /<dataValidation /g).map(m => attr(xml.slice(m.index, m.index + 400), 'sqref')))," },
  { format: 'xlsx', name: 'a set writes over a cell that holds a formula', file: X, find: "if (!(k in m.col) || !m.sheet.row(s.orig).cell(m.col[k]).formula()) continue", replace: 'continue' },
  { format: 'xlsx', name: 'a set naming a formula cell with its current value is refused', file: X, find: "if (JSON.stringify(shown[k] ?? null) === JSON.stringify(step.fields[k] ?? null)) { const { [k]: _, ...rest } = keep; keep = rest; continue }", replace: '' },
  { format: 'xlsx', name: 'the checker reads a self-closed style and the next one as one style', file: I, find: "/<(\\w+)(\\s[^>]*?)?(?:\\/>|>[\\s\\S]*?<\\/\\1>)/g", replace: "/<(\\w+)(\\s[^>]*)?(?:\\/>|>[\\s\\S]*?<\\/\\1>)/g" },
  { format: 'xlsx', name: 'an alignment written open and one written self-closed count as different', file: I, find: "`<alignment${norm(align[1]).replace(/^(?=\\S)/, ' ')}/>`", replace: 'align[0]' },
]
