// Mistakes that could creep back into the CSV engine: its encodings, quotes, line endings, cells,
// numbers, formula marks, plan checks and rows with problems. Each must make the suite fail.
const C = 'kit/csv/csv-connector.mjs'
export default [
  // Reading the file
  { format: 'csv', name: 'a quote opens a quoted field anywhere, not only at a field\'s start', file: C, find: "if (atStart && ch === '\"') { quoted = true;", replace: "if (ch === '\"') { quoted = true;" },
  { format: 'csv', name: 'a quote that is never closed swallows the rest of the file', file: C, find: "if (quoted) throw new SourceError('contract', `${file} has a quote that is never closed", replace: "if (false) throw new SourceError('contract', `${file} has a quote that is never closed" },
  { format: 'csv', name: 'bytes that aren\'t UTF-8 read as UTF-8, not Windows-1252', file: C, find: "else { name = 'windows-1252'; sure = !bytes.some(b => W1252_UNUSED.has(b)) }", replace: "else name = 'utf-8'" },
  { format: 'csv', name: 'a UTF-16 BOM not recognised', file: C, find: "else if (startsWith(ENCODINGS['utf-16le'].bom)) name = 'utf-16le'", replace: '' },
  { format: 'csv', name: 'the formula mark not taken off on read', file: C, find: 'const text = textual(f) ? unescapeFormula(cellText) : cellText', replace: 'const text = cellText' },
  { format: 'csv', name: 'numbers with an exponent not read', file: C, find: "(${d}\\\\d*)?|${d}\\\\d+)([eE][+-]?\\\\d+)?$`)", replace: "(${d}\\\\d*)?|${d}\\\\d+)$`)" },
  { format: 'csv', name: 'the "sep=" line not recognised', file: C, find: 'const sep = sepMatch ? { raw: sepMatch[0], delimiter: sepMatch[1] } : null', replace: 'const sep = null' },
  // Writing it
  { format: 'csv', name: 'a file whose encoding is a guess is written anyway', file: C, find: 'if (!f.enc.sure) throw', replace: 'if (false) throw' },
  { format: 'csv', name: 'text the encoding can\'t hold not refused', file: C, find: 'if (f.enc.codec.encode(s) === null) throw', replace: 'if (false) throw' },
  { format: 'csv', name: 'new lines always end in LF, not the file\'s most common ending', file: C, find: "const ending = (e, j) => (j === out.length - 1 ? (f.finalEol ? e.eol || f.common : '') : e.eol || f.common)", replace: "const ending = (e, j) => (j === out.length - 1 ? (f.finalEol ? e.eol || '\\n' : '') : e.eol || '\\n')" },
  { format: 'csv', name: 'the "sep=" line dropped on write', file: C, find: "const newText = (f.sep?.raw ?? '') +", replace: "const newText = '' +" },
  { format: 'csv', name: 'cells past the last header dropped when their row is set', file: C, find: "while (e.cells.length < width) e.cells.push({ value: '', raw: '' })", replace: "e.cells = e.cells.slice(0, width); while (e.cells.length < width) e.cells.push({ value: '', raw: '' })" },
  { format: 'csv', name: 'numbers written in exponent form', file: C, find: 'else s = plainNumber(v)', replace: 'else s = String(v)' },
  { format: 'csv', name: 'text that looks like a formula written without its mark', file: C, find: 'return textual(f) ? escapeFormula(s) : s', replace: 'return s' },
  // The check on the copy
  { format: 'csv', name: 'an untouched line\'s own ending not checked', file: C, find: 'const sameEol = was[oi].eol.equals(is[ci].eol) ||', replace: 'const sameEol = true ||' },
  // Plans and values
  { format: 'csv', name: 'an unknown op silently does nothing', file: C, find: "if (!['add', 'set', 'remove'].includes(s.op)) throw planError(n,", replace: 'if (false) throw planError(n,' },
  { format: 'csv', name: 'a field not in the contract is ignored', file: C, find: "if (!f) throw planError(n, `${k} isn't a field of ${file}.`)", replace: 'if (!f) continue' },
  { format: 'csv', name: 'an add without its identifier not refused as a plan mistake', file: C, find: "if (s.op === 'add' && !idForm(s.fields[identifier])) throw planError", replace: 'if (false) throw planError' },
  { format: 'csv', name: 'NaN and Infinity not refused', file: C, find: "if (typeof v === 'number' && !Number.isFinite(v)) no(", replace: 'if (false) no(' },
  { format: 'csv', name: 'a day that doesn\'t exist not refused', file: C, find: 'if (m && !validDay(Number(m[1]), Number(m[2]), Number(m[3]))) no(', replace: 'if (false) no(' },
  // Rows with problems
  { format: 'csv', name: 'a step by id on a duplicated id changes the first one', file: C, find: 'if (m.length > 1) throw planError(n,', replace: 'if (false) throw planError(n,' },
  { format: 'csv', name: 'a row allowed for any record, not only one with a duplicate or missing identifier', file: C, find: 'if (!fixable.has(s.row)) throw', replace: 'if (false) throw' },
  { format: 'csv', name: 'records sharing an identifier snapshotted as one of them', file: C, find: 'JSON.stringify(g.list.length === 1 ? g.list[0] : g.list)', replace: 'JSON.stringify(g.list[0])' },
  // The file itself
  { format: 'csv', name: 'a read fingerprints the file again instead of the bytes it parsed', file: C, find: 'const { rows } = load(bytes); lastRead = fp;', replace: 'const { rows } = load(bytes); lastRead = readOnce(path).fp;' },
  // Headers named twice, empty rows Excel writes, what verify sees
  { format: 'csv', name: 'a header the contract uses that is there twice reads the first one', file: C, find: "if (twice.length) throw new SourceError('contract', `More than one column is headed", replace: "if (false) throw new SourceError('contract', `More than one column is headed" },
  { format: 'csv', name: 'a line of only delimiters (an empty row Excel saved) reads as a record', file: C, find: "const blank = (rec, d) => rec.text.split(d).join('').trim() === ''", replace: "const blank = (rec, d) => rec.text.trim() === ''" },
  { format: 'csv', name: 'verify isn\'t given the copy\'s rows, so rules judge grouped snapshot entries', file: C, find: 'if (verify) await verify(afterSnap, changed, { rows: now.rows.map(({ id, row, fields }) => ({ id, row, fields })) })', replace: 'if (verify) await verify(afterSnap, changed)' },
  { format: 'csv', name: 'untouched records are compared by their line ending only, not their text', file: C, find: 'if (!was[oi].text.equals(is[ci].text) || !sameEol) wrong.push(', replace: 'if (!sameEol) wrong.push(' },
]
