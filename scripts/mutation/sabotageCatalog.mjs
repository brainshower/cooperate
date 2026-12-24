// The original catalog owns the mistakes and their names. These substitutions name
// the corresponding operations where the TypeScript port uses different expressions.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import recovery from './recoverySabotages.mjs'

const documentEdits = new Map()
function enginePort(file,name,find,replace){documentEdits.set(file+'#'+name,{find,replace})}
const doc='kit/document-connector.mjs', records='kit/records-connector.mjs'
enginePort(doc,'the parser gets a second read of the file, not the bytes fingerprinted','parse(Uint8Array.from(bytes).buffer)','parse(Uint8Array.from(readOnce(path).bytes).buffer)')
enginePort(doc,'an async rule counts as passing',"if (ok && typeof ok === 'object' && 'then' in ok && typeof ok.then === 'function')","if (false)")
enginePort(doc,"a folder where the file should be isn't no-file","if (error.code === 'EISDIR') throw new SourceError('no-file',","if (error.code === 'EISDIR') throw new SourceError('contract',")
enginePort(doc,"a file that can't be opened isn't unreadable","throw new SourceError('unreadable', { key: 'sources:files.unreadable'","throw new SourceError('contract', { key: 'sources:files.unreadable'")
// The messages now come from the i18n resources, so these name the same operations by their keys.
enginePort(doc,'a parser that returns nothing is accepted',"if (doc === undefined || doc === null) throw unreadable(englishT('officeFiles:document.parserFoundNothing'))",'')
enginePort(doc,'a summary that throws crashes the read',"catch (e) { throw unreadable(englishT('officeFiles:document.summaryFailed', { reason: why(e) })) }",'catch (e) { throw e }')
enginePort(doc,"a summary that isn't a set of fields is accepted","if (!isPlain(summary)) throw unreadable(englishT('officeFiles:document.summaryNotFields'))",'')
enginePort(doc,'a rule that throws counts as passing',"catch (e) { problems.push({ id: name, problem: englishT('officeFiles:document.ruleCheckFailed'","catch (e) { continue; problems.push({ id: name, problem: englishT('officeFiles:document.ruleCheckFailed'")
enginePort(doc,"a contract without a summary isn't refused when made","if (typeof contract.summarize !== 'function') bad('officeFiles:document.setup.noSummarize')",'')
enginePort(records,"records not checked before they're written","if (broken.length) throw fail('contract', { key: 'sources:records.breakRules' }","if (false) throw fail('contract', { key: 'sources:records.breakRules' }")
enginePort(records,'a record with no id is read',"if (typeof front.id !== 'string' && typeof front.id !== 'number') throw new Error(sourceText({ key: 'sources:records.noId' }))",'')
enginePort(records,'a record with no kind is read',"if (typeof front.kind !== 'string') throw new Error(sourceText({ key: 'sources:records.noKind' }))",'')
enginePort(records,"a record file that can't be opened stops every write","const textOr = (file:string) => { try { return text(file) } catch { return UNREADABLE } }","const textOr = (file:string) => text(file)")
// The id rule is shared with the data layer (records.ts), so these name its parts.
enginePort(records,'a name Windows keeps for a device can be an id','if (isDeviceName(id)) throw','if (false) throw')
enginePort(records,'an id too long for a file name is allowed','if (id.length > MAX_RECORD_ID) throw','if (false) throw')
enginePort(records,"a write that fails part way isn't put back","try { putBack(before, next, written) } catch {","try { /* nothing put back */ } catch {")
enginePort(records,"one unreadable record file stops every read","catch (error) { const e = error as NodeJS.ErrnoException; bad.push","catch (error) {throw error; const e = error as NodeJS.ErrnoException; bad.push")
enginePort(records,'the connector touches another record on every write','            if (existsSync(dir)) syncDir(dir)\n          } catch',"            const other=Object.keys(before).find(f=>f in next && next[f]===before[f]); if(other)put(other,before[other]+' ',before[other]); if (existsSync(dir)) syncDir(dir)\n          } catch")
enginePort(records,'putting back leaves records added since','        else rmSync(join(dir,file))','        // Added records incorrectly remain after rollback.')
enginePort(records,"CRLF record files don't read",String.raw`const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n)?([\s\S]*)/.exec(text)`,String.raw`const m = /^\uFEFF?---\n([\s\S]*?)\n---\n?([\s\S]*)/.exec(text)`)
enginePort(records,'a folder named like a record is read as one',"file.isFile()&&!file.name.startsWith('.')","!file.name.startsWith('.')")
const edits = new Map()
function port(name, find, replace) { edits.set(name, { find, replace }) }
// The runner also tells the watcher once a source is put back.
port("a source whose check fails after its swap isn't put back", 'st.restore = r?.restore; landedSoFar.push(st)', 'st.restore = r?.restore')
port("a failure after a swap doesn't put back what was already swapped",
  'try { if (st.restore) { await st.restore(); written(st.source) } else notBack.push(st.source) }', 'try { notBack.push(st.source) }')
for (const name of ['dates written as JavaScript dates (a time-zone shift)', 'connector writes dates as JavaScript dates (time zone shift)']) {
  port(name, "if (f.type === 'date') v = toSerial(String(v))", "if (f.type === 'date') v = new Date(String(v))")
}
port("text the encoding can't hold not refused", 'if (unreadable || f.enc.codec.encode(s) === null) throw', 'if (unreadable) throw')
port('text that looks like a formula written as a formula', '    cell.value(typeof v === \'string\' ? cellText(v) : v)\n', "    if (typeof v === 'string' && v.startsWith('=')) cell.formula(v.slice(1)); else cell.value(typeof v === 'string' ? cellText(v) : v)\n")
port('rich text read as an object', '  if (v instanceof XlsxPopulate.RichText) return textOfCell(v.text())\n', '')
port('rules not run before a write', 'if (newProblems.length) throw', 'if (false) throw')
// The write also tells keepResults where each moved cell came from.
// The list ends at the last row with content, inside a table as anywhere else.
port("a table's Total Row read as data", 'const limit = table ? Math.min(table.ref.r2 - t, used) : used', 'const limit = table ? Math.min(table.ref.r2, used) : used')
for (const name of ['formula results not put back (from the bytes read)', 'connector forgets to put formula results back']) {
  port(name, '      await keepResults(bytes, tmp, { sheet: sheetName, from: cameFrom })\n', '')
}
port('broken rules not shown as problems', '...(await run(await rowsOf(), id)).map', '...([]).map')
port("new lines always end in LF, not the file's most common ending", "(f.finalEol ? e.eol || f.common : '') : e.eol || f.common", "(f.finalEol ? e.eol || '\\n' : '') : e.eol || '\\n'")
port("bytes that aren't UTF-8 read as UTF-8, not Windows-1252", "else { name = 'windows-1252'; sure = !bytes.some(b => W1252_UNUSED.has(b)) && readsAsWindowsText(ENCODINGS[name].decode(bytes)) }", "else name = 'utf-8'")
port('a line of only delimiters (an empty row Excel saved) reads as a record', "rec.text.split(d).join('').trim() === ''", "rec.text.trim() === ''")
port("a copy replaces the file before it's on the disk", '      preserveMetadataAndFlush(file, copy)', '')
port("the swap isn't on the disk when the write says it's done", 'try { flushFolder(dirname(file)) } catch {', 'try {} catch {')
port("a new file is put in place before it's on the disk", '  flushFile(tmp)', '')
port('an async rule counts as passing', "if (result && typeof result === 'object' && 'then' in result) reason =", "if (result && typeof result === 'object' && 'then' in result) result = true; else reason =")
port('a rule that throws counts as passing', '    } catch (error) {\n      reason =', '    } catch (error) {\n      result = true; reason =')
port("a list of record inputs isn't checked", "d.type === 'list' ? input[k] as unknown[] : [input[k]]", "d.type === 'list' ? [] : [input[k]]")
port('copies prepared for later sources are left beside their files', 'for (const staged of pending) await staged.prepared.discard()', '')
port('a refused swap leaves its copy beside the file', '      discardSourceCopy(copy)', '')
port("a list input's items lose their rules", 'const element = { ...spec, type: spec.of }', 'const element = { fields: spec.fields, type: spec.of }')
port('a choice with no allowed list crashes', "(!spec.from && !Array.isArray(spec.allowed))", "(!spec.from && spec.allowed.length === 0)")
port("rules judge the snapshot, not the copy's rows", 'const proposed = { ...original, [id]: rows }', 'const proposed = { ...original }')
port("a copy refused after it was written left beside the user's file", '\n    } catch (e) { discardSourceCopy(tmp); throw e }', '\n    } catch (e) { throw e }')
port('a repeated identifier not reported', 'if ((count.get(lc(r.id)) ?? 0) > 1) ps.push', 'if (false) ps.push')
port('snapshots keyed by identifier only, so repeated ones collapse', 'if (!id || counts.get(id)! > 1) {', 'if (false) {')
// The messages now come from the i18n resources, so these name the same operations by their keys.
port('the untouched-records check skipped', "if (wrong.length) throw new SourceError('check-failed', { key: 'engines:csv.wroteUnmeant' }, wrong)", '')
port('the copy check skipped', "if (wrong.length) throw new SourceError('check-failed', { key: 'engines:records.wroteUnmeant' }, wrong)", '')
port('a quote that is never closed swallows the rest of the file', "if (quoted) throw new SourceError('contract', { key: 'engines:csv.unclosedQuote'", "if (false) throw new SourceError('contract', { key: 'engines:csv.unclosedQuote'")
port('a field not in the contract is ignored', "if (!f) throw planError(n, englishT('engines:csv.plan.notField', { field: k, file }))", 'if (!f) continue')
port('a header the contract uses that is there twice reads the first one', "if (twice.length) throw new SourceError('contract', { key: 'engines:csv.headedTwice'", "if (false) throw new SourceError('contract', { key: 'engines:csv.headedTwice'")
port('merged cells across the moving rows ignored', "if (touches(p, s)) refuse(s.op, englishT('officeFiles:spreadsheet.moves.merged'", "if (false) refuse(s.op, englishT('officeFiles:spreadsheet.moves.merged'")
port('a field not in the contract accepted', 'const unknown = Object.keys(s.fields).filter(k => !Object.hasOwn(fields, k))', 'const unknown: string[] = []')
port('a set writes over a cell that holds a formula', 'const formula = m.sheet.row(s.orig).cell(m.col[k]).formula()', 'const formula = null')
port('a set naming a formula cell with its current value is refused', 'if (JSON.stringify(shown[k] ?? null) === JSON.stringify(given[k] ?? null)) { const { [k]: _, ...rest } = keep; keep = rest; continue }', '')
port('a choice in another case not read as the allowed value', 'v = allowedChoice(allowed[k], String(v)) ?? v', 'v = v')
port('notes not moved with their row', 'if (cPath && n.comments !== undefined && n.comments !== c) zip.file(cPath, n.comments)', '')
port('a summary under the total (a label beside a formula) taken for data', 'const notData = (y: number) => !typed(y) || isTotal(y) || sums(y)', 'const notData = (y: number) => !typed(y) || isTotal(y)')

port('formula columns not carried down to a new row', 'else if (r - 1 > headerRow && fm[addr(c, r - 1)])', 'else if (false)')
port('formulas not moved up on a removal', 'const f = fm[addr(c, from)]', 'const f = from > to ? null : fm[addr(c, from)]')
for (const name of ['a removal moves values up but not styles', 'removal moves values up but not styles']) {
  port(name, '          carryCell(a, b)\n', '          { const style = b._styleId; carryCell(a, b); if (from > to) b._styleId = style }\n')
}
port("no-room not checked: an add writes over what's under the data", 'for (const y of [r, r + 1]) if (usedIn(y))', 'for (const y of [r, r + 1]) if (false)')
for (const name of ['links not moved with their row', 'removal forgets to move the links up']) {
  port(name, 'moveLink(sheet, addr(c, from), addr(c, to))', 'if (from <= to) moveLink(sheet, addr(c, from), addr(c, to))')
}
// A stray cell the library writes in a row the write doesn't touch never reaches the file now
// (assembleSheet keeps that row's own text), so the stray cell goes in where the sheet is put
// together, as a cell of its own.
for (const name of ['connector also writes a stray cell elsewhere in the file', 'the same stray cell, with the check removed']) {
  port(name, '    zip.file(sheetPath, sheetXml)', "    zip.file(sheetPath, sheetXml.replace('</sheetData>', '<row r=\"999\"><c r=\"K999\" t=\"inlineStr\"><is><t>stray</t></is></c></row></sheetData>'))")
}
port('connector forgets to grow the table and its rules', "const { buffer, fitted } = await assemble(bytes, await wb.outputAsync({ type: 'nodebuffer' }), m, moves, touched)",
  "const { buffer, fitted } = await assemble(bytes, await wb.outputAsync({ type: 'nodebuffer' }), m, [], touched)")
port('hidden rows and row heights not moved with their row', "for (const k of ['ht', 'customHeight', 'hidden']) { if (k in look) onto[k] = look[k]; else delete onto[k] }",
  "if (from <= to) for (const k of ['ht', 'customHeight', 'hidden']) { if (k in look) onto[k] = look[k]; else delete onto[k] }")
// A read takes its fingerprint with what it parsed (or found already parsed) for those bytes.
port('a read fingerprints the file again instead of the bytes it parsed', 'read() { const { value, fp } = summary(); lastRead = fp;', 'read() { const { value } = summary(); lastRead = readOnce(path).fp;')
port('a read fingerprints the file again after parsing it', 'async read() { const { value, fp } = await summary(); lastRead = fp;', 'async read() { const { value } = await summary(); lastRead = readOnce(path).fp;')
port('a total right under the data read as a record', 'if (isTotal(y) && endsHere(y)) break', 'if (false) break')
port('a row like a total in the middle ends the list, and the rows after it vanish', 'if (isTotal(y) && endsHere(y)) break', 'if (isTotal(y)) break')
port('rows under a blank row neither reported nor counted as taken', 'if (blankAt !== null) for', 'if (false) for')

export function changeOnce(text, { find, replace }) {
  const occurrences = text.split(find).length - 1
  if (occurrences !== 1) throw new Error('Sabotage must match once, found ' + occurrences + ': ' + find)
  return text.replace(find, () => replace)
}

export async function catalog(poc) {
  const load = async file => (await import(join(poc, file))).default
  const cases = [...await load('kit/engine-sabotages.mjs')]
  for (const file of readdirSync(join(poc, 'kit/sabotages')).sort()) cases.push(...await load('kit/sabotages/' + file))
  for (const extension of readdirSync(join(poc, 'extensions')).sort()) {
    const file = 'extensions/' + extension + '/sabotages.mjs'
    if (existsSync(join(poc, file))) cases.push(...(await load(file)).map(s => ({ ...s, extension })))
  }
  // The kit has no recovery of its own: these name mistakes in this app's (recoverySabotages.mjs).
  return [...cases, ...recovery]
}

const jsonEdits = new Map([
  // A changed record is the file's text with only its changed values written anew; the bug
  // takes the Document's rendering of the record, with the comments it moved into it.
  ["YAML: a changed record takes the comments the Document moved into it, not the file's", {
    find: "same ? body : edited(it.orig, j, spans0.starts[it.orig], body)",
    replace: "same ? body : toEol(shiftLines(itemBody(spans1, whole, j), spans0.col - spans1.col)!)",
  }],
  ["YAML check: the text outside the records is compared around the list, not around the records' own lines", {
    find: 'spanOf = [[sp0.leads[0], sp0.end], [sp1.starts[0] - first.length, end]]', replace: 'spanOf = [null, null]',
  }],
  ["the file's updated date not set", {
    find: "const datedFields = Object.entries(fileFields).filter(([,field]) => field.onWrite === 'today')",
    replace: "const datedFields = Object.entries(fileFields).filter(() => false)",
  }],
  // What follows a changed record's own text is compared from where that text ends.
  ["YAML check: the blank and comment lines after a changed record aren't compared", {
    find: 'if (!expected.endsWith(tail) || expected.length - tail.length > within(expected, sp0.col).length) wrong.push', replace: 'if (false) wrong.push',
  }],
  ["YAML: a comment directly above a record belongs to the record before it, so removing that one deletes it", {
    find: 'return at === 0 ? offset : at', replace: 'return offset',
  }],
  ["keyed records: a new identifier doesn't rename the key", {
    find: 'if (keyed && key !== row.key) changes.push', replace: 'if (false) changes.push',
  }],
  ["JSON numbers beyond 2^53 read as rounded JavaScript numbers", {
    find: 'holdsExactly(source, value) ? value : new Exact(source)', replace: 'value',
  }],
  ["JSON with comments reported as just invalid JSON", {
    find: 'disallowComments: false', replace: 'disallowComments: true',
  }],
  ["YAML: new text a YAML 1.1 reader would misread is written plain", {
    find: 'if (misreadAs(x.value) || endsInBlankLine(x.value)) x.type', replace: 'if (endsInBlankLine(x.value)) x.type',
  }],
  ["YAML: a changed plain value a YAML 1.1 reader would misread isn't quoted", {
    find: "if (endsInBlankLine(v) || (isPlain(n) && now && !(now === was && (now === 'bool' || now === 'date')))) n.type = Scalar.QUOTE_DOUBLE", replace: 'if (endsInBlankLine(v)) n.type = Scalar.QUOTE_DOUBLE',
  }],
  ["YAML: a value an alias elsewhere shares is changed", {
    find: 'if (isNode(n) && n.anchor && R.aliased.has(n.anchor)) throw cantMove', replace: 'if (false) throw cantMove',
  }],
  ["rounding to decimals breaks on a value with an exponent (5.55e-17, 1e21, 1e-7)", {
    find: 'const rounded = places >= decimal.decimalPlaces() ? decimal : decimal.toDecimalPlaces(places, Decimal.ROUND_HALF_CEIL)', replace: 'const rounded = new Decimal(Number(`${Math.round(Number(`${value}e${places}`))}e-${places}`))',
  }],
])

export function resolveSabotage(app, poc, s) {
  const engine = 'src/main/sources/engines/'
  const files = (dir) => readdirSync(join(app, dir)).filter(f => f.endsWith('.ts') && !f.includes('.test.')).map(f => join(app, dir, f))
  let candidates
  if (s.format === 'recovery') candidates = [join(app, s.file)]
  else if (s.file.startsWith('kit/xlsx/')) candidates = files(engine + 'spreadsheet')
  else if (s.file.startsWith('kit/json/')) candidates = files(engine+'recordsFile')
  else if (s.file.startsWith('kit/csv/')) candidates = files(engine + 'csv')
  else if (s.file === 'kit/document-connector.mjs') candidates=[join(app,engine,'document/documentConnector.ts'),join(app,'src/main/sources/fileSafety.ts')]
  else if (s.file === 'kit/records-connector.mjs') candidates=[join(app,'src/main/extensionData/recordsConnector.ts')]
  else if (s.file === 'kit/actions.mjs') candidates = ['src/main/actions/runner.ts', 'src/shared/actionSchema.ts'].map(f=>join(app,f))
  else if (s.file === 'kit/rules.mjs') candidates = [join(app,engine,'rules.ts')]
  else if (s.file === 'kit/file-safety.mjs') candidates = ['fileSafety.ts','safeWrite.ts','fileMetadata.ts'].map(f=>join(app,'src/main/sources',f))
  else candidates = [join(poc,s.file)]
  const change = (s.file.startsWith('kit/json/') ? jsonEdits.get(s.name) : undefined) ?? documentEdits.get(s.file+'#'+s.name) ?? (s.file === 'kit/document-connector.mjs' ? s : edits.get(s.name) ?? s)
  const targets = candidates.filter(f => readFileSync(f, 'utf8').includes(change.find))
  if (targets.length !== 1) throw new Error(s.name + ': found ' + targets.length + ' production targets')
  const path = targets[0]
  const original = readFileSync(path, 'utf8')
  const changed = changeOnce(original, change)
  return { path, original, changed: s.also ? changeOnce(changed, s.also) : changed }
}
