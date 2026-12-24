// Sabotages for the JSON and YAML engine: mistakes that could creep back into it, one at a time.
// Each must be caught by the suite. `find` must appear exactly once in the engine.
const J = 'kit/json/json-connector.mjs'
export default [
  // The file itself
  { format: 'json', name: 'a write ignores a file changed since it was read', file: J, find: 'const s = load(); lastRead = s.fp; return', replace: 'const s = load(); lastRead = null; return' },
  // Plans
  { format: 'json', name: 'a plan that isn\'t a list isn\'t refused', file: J, find: 'if (!Array.isArray(plan)) throw wrong(', replace: 'if (false) throw wrong(' },
  { format: 'json', name: 'a row is accepted for a record that has its own id', file: J, find: 'if (r.id !== null && !dupBefore.has(sameId(r.id))) throw', replace: 'if (false) throw' },
  { format: 'json', name: 'records sharing an id are one value in the snapshot, so removing one shows no change', file: J, find: 'JSON.stringify(fs.length === 1 ? fs[0] : fs)', replace: 'JSON.stringify(fs[0])' },
  { format: 'json', name: 'NaN and Infinity reach the file', file: J, find: 'if (nonFinite(v) || (Array.isArray(v) && v.some(nonFinite))) throw', replace: 'if (false) throw' },
  { format: 'json', name: 'an object for a text, number or date field is written', file: J, find: "} else if (typeof v === 'object') throw new SourceError('invalid-value',", replace: "} else if (false) throw new SourceError('invalid-value'," },
  { format: 'json', name: 'empty text is written as absent', file: J, find: '      if (v === null || v === undefined) {\n        if (absentOf(f)', replace: "      if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) {\n        if (absentOf(f)" },
  // Keys
  { format: 'json', name: 'a set to a record with a key written twice loses a copy', file: J, find: "if (twice.length) throw new SourceError('contract'", replace: "if (false) throw new SourceError('contract'" },
  { format: 'json', name: 'a key written twice outside the records doesn\'t stop a write', file: J, find: 'if (s.outsideDups.length) throw', replace: 'if (false) throw' },
  { format: 'json', name: 'keyed records: a new identifier doesn\'t rename the key', file: J, find: 'const keyText = it.key === kid.key ? t.slice(kid.start, kid.value.start) : JSON.stringify(it.key) + t.slice(kid.keyEnd, kid.value.start)', replace: 'const keyText = t.slice(kid.start, kid.value.start)' },
  // Numbers
  { format: 'json', name: 'JSON numbers beyond 2^53 read as rounded JavaScript numbers', file: J, find: 'const revive = mayBeInexact(text) ? reviveExact : undefined', replace: 'const revive = undefined' },
  { format: 'json', name: 'YAML integers beyond 2^53 read as rounded JavaScript numbers', file: J, find: "if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : new Exact(String(v))", replace: "if (typeof v === 'bigint') return Number(v)" },
  // JSON variants
  { format: 'json', name: 'JSON with comments reported as just invalid JSON', file: J, find: 'if (plain !== null && plain !== text && parses(plain)) return', replace: 'if (false) return' },
  // YAML
  { format: 'json', name: 'YAML: new text a YAML 1.1 reader would misread is written plain', file: J, find: 'visit(n, { Scalar(_, x) { made.add(x); if (misreadAs(x.value)) x.type = Scalar.QUOTE_DOUBLE } })', replace: 'visit(n, { Scalar(_, x) { made.add(x) } })' },
  { format: 'json', name: 'YAML: a changed plain value a YAML 1.1 reader would misread isn\'t quoted', file: J, find: "if (isPlain(n) && now && !(now === was && (now === 'bool' || now === 'date'))) n.type = Scalar.QUOTE_DOUBLE", replace: '' },
  { format: 'json', name: 'YAML: a field the file writes as plain yes/no words or dates is quoted anyway', file: J, find: 'if (isScalar(n) && made.has(n) && misreadAs(n.value) === kind) n.type = Scalar.PLAIN', replace: '' },
  { format: 'json', name: 'YAML: a write drops the merge key (<<)', file: J, find: 'if (isMergeKey(p.key)) { keep.push(p); continue }', replace: 'if (isMergeKey(p.key)) continue' },
  { format: 'json', name: 'YAML: a value a record takes from a merge is left out without refusing', file: J, find: '        for (const k of Object.keys(merged)) if (!own.has(k) && !hasOwn(v, k)) throw cantLeaveOut(what, k)\n', replace: '' },
  { format: 'json', name: 'YAML: a value an alias elsewhere shares is changed', file: J, find: 'const guardSelf = (n, what) => { if (n && !isPair(n) && n.anchor && R.aliased.has(n.anchor)) throw cantMove(what, n.anchor) }', replace: 'const guardSelf = () => {}' },
  { format: 'json', name: 'YAML: a timestamp in a date field reads as a full ISO time', file: J, find: "return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso", replace: 'return iso' },
  // YAML: comments between records
  { format: 'json', name: 'YAML: a comment directly above a record belongs to the record before it, so removing that one deletes it', file: J, find: 'return at === 0 ? d.ls : at', replace: 'return d.ls' },
  { format: 'json', name: 'YAML: a changed record takes the comments the Document moved into it, not the file\'s', file: J, find: "const body = itemBody(spans1, whole, j); const t = shiftLines(body.slice(0, body.length - bodyTail(body).length), spans0.col - spans1.col)\n      return t === null ? null : lead + toEol(t) + (it.orig >= 0 ? bodyTail(itemBody(spans0, s.text, it.orig)) : '')", replace: "const body = itemBody(spans1, whole, j); const t = shiftLines(body, spans0.col - spans1.col)\n      return t === null ? null : lead + toEol(t)" },
  { format: 'json', name: 'YAML check: the comments above a record aren\'t compared', file: J, find: 'if (!region.endsWith(next)) wrong.push', replace: 'if (false) wrong.push' },
  { format: 'json', name: 'YAML check: an untouched record\'s text, and the comments after it, aren\'t compared', file: J, find: 'if (is !== was && ', replace: 'if (false && ' },
  { format: 'json', name: 'YAML check: the blank and comment lines after a changed record aren\'t compared', file: J, find: 'if (bodyTail(is) !== bodyTail(was)) wrong.push', replace: 'if (false) wrong.push' },
  { format: 'json', name: 'YAML check: the text outside the records is compared around the list, not around the records\' own lines', file: J, find: 'spanOf = [[sp0.leads[0], sp0.end], [sp1.starts[0] - first.length, sp1.end]]', replace: 'spanOf = [null, null]' },
  // Numbers with decimals
  { format: 'json', name: 'rounding to decimals breaks on a value with an exponent (5.55e-17, 1e21, 1e-7)', file: J, find: 'const round = (v, n) => Number(`${plainNumber(Math.round(Number(`${plainNumber(v)}e${n}`)))}e-${n}`)', replace: 'const round = (v, n) => Number(`${Math.round(Number(`${v}e${n}`))}e-${n}`)' },
  // What verify sees
  { format: 'json', name: 'verify isn\'t given the copy\'s rows, so rules judge grouped snapshot entries', file: J, find: 'if (verify) await verify(snapshotOf(now.rows), changed, { rows: rowsOf(now) })', replace: 'if (verify) await verify(snapshotOf(now.rows), changed)' },
  { format: 'json', name: 'an empty plan\'s verify isn\'t given the rows', file: J, find: 'if (verify) await verify(snapshotOf(s.rows), [], { rows: rowsOf(s) })', replace: 'if (verify) await verify(snapshotOf(s.rows), [])' },
]
