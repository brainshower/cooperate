// Typical mistakes in the engines and CoOperate's own checks, one at a time. Each must be caught
// by the suite: the engines' own tests, or any extension's examples. `find` must appear exactly
// once in its file, so a sabotage can't quietly land somewhere else after a change.
const X = 'kit/xlsx/spreadsheet-connector.mjs', C = 'kit/csv/csv-connector.mjs', J = 'kit/json/json-connector.mjs'
const A = 'kit/actions.mjs', R = 'kit/rules.mjs', D = 'kit/records-connector.mjs'
export default [
  // Excel
  { format: 'xlsx', name: 'dates written as JavaScript dates (a time-zone shift)', file: X, find: "if (f.type === 'date') v = toSerial(v)", replace: "if (f.type === 'date') v = new Date(v)" },
  { format: 'xlsx', name: 'ranges of a list beside it grown too', file: X, find: 'if (!r || r.c1 < span.from || r.c2 > span.to) return part', replace: 'if (!r) return part' },
  { format: 'xlsx', name: 'formula columns not carried down to a new row', file: X, find: "else if (r - 1 > headerRow && fm[`${c}|${r - 1}`])", replace: 'else if (false)' },
  { format: 'xlsx', name: 'formulas not moved up on a removal', file: X, find: 'const f = fm[`${c}|${y + 1}`]', replace: 'const f = null' },
  { format: 'xlsx', name: 'shared formulas not made ordinary before rows move', file: X, find: "if (cell._formulaType === 'shared') {", replace: 'if (false) {' },
  { format: 'xlsx', name: 'a new row doesn\'t copy the look of the row above', file: X, find: 'if (r - 1 > headerRow) cell._styleId = sheet.row(r - 1).cell(c)._styleId', replace: '' },
  { format: 'xlsx', name: 'a removal moves values up but not styles', file: X, find: '              to._styleId = from._styleId\n', replace: '' },
  { format: 'xlsx', name: 'a repeated header guessed instead of refused', file: X, find: 'if (twice.length) throw', replace: 'if (false) throw' },
  { format: 'xlsx', name: 'no-room not checked: an add writes over what\'s under the data', file: X, find: 'y++) if (usedIn(y)) throw', replace: 'y++) if (false) throw' },
  { format: 'xlsx', name: 'a choice in another case not read as the allowed value', file: X, find: '.find(a => a.toLowerCase() === String(v).trim().toLowerCase()); if (m !== undefined) v = m }', replace: '.find(() => false) }' },
  { format: 'xlsx', name: 'the cell check skipped', file: X, find: 'if (wrongCells.length || d.unintended.length || wrongFeatures.length) throw', replace: 'if (false) throw' },
  // CSV
  { format: 'csv', name: 'decimal commas written as points', file: C, find: "return decimal === ',' ? s.replace('.', ',') : s", replace: 'return s' },
  { format: 'csv', name: 'decimal commas read as nothing', file: C, find: "return Number(decimal === ',' ? s.replace(',', '.') : s)", replace: 'return Number(s)' },
  { format: 'csv', name: 'the untouched-records check skipped', file: C, find: "if (wrong.length) throw new SourceError('check-failed', 'The write changed records it didn\\'t mean to.', wrong)", replace: '' },
  // JSON and YAML
  { format: 'json', name: 'the file\'s updated date not set', file: J, find: "if (f.onWrite === 'today') { setAt(newRoot, paths.file[k].head, day,", replace: "if (false) { setAt(newRoot, paths.file[k].head, day," },
  { format: 'json', name: 'the copy check skipped', file: J, find: "if (wrong.length) throw new SourceError('check-failed', 'The write changed what it didn\\'t mean to.', wrong)", replace: '' },
  // CoOperate's own checks, for every engine
  { format: 'all', name: 'the exact-change check ignores unplanned changes', file: A, find: 'const unplanned = differ.filter(id => !ids.includes(id))', replace: 'const unplanned = []' },
  { format: 'all', name: 'what landed not compared with what was checked', file: A, find: 'if (!st.verified || differ.length) throw', replace: 'if (false) throw' },
  { format: 'all', name: 'inputs not checked', file: A, find: "  if (problems.length) throw new ActionError('invalid-input', problems.join('; '))\n", replace: '' },
  { format: 'records', name: 'an add\'s kind not taken from the plan', file: A, find: "if (c.spec().kind === 'records') for (const s of steps) if (!s.kind) s.kind = source", replace: '' },
  { format: 'records', name: 'records not checked before they\'re written', file: D, find: "if (broken.length) throw fail('contract', 'The change would break the records", replace: "if (false) throw fail('contract', 'The change would break the records" },
  { format: 'records', name: 'an add replaces a record that\'s already there', file: D, find: 'if (taken.has(id.toLowerCase()) || Object.keys(next).some(f => f.toLowerCase() === `${id}.md`.toLowerCase())) throw', replace: 'if (false) throw' },
  { format: 'records', name: 'an id can name a file outside the records folder', file: D, find: "if (typeof id !== 'string' || !SAFE_ID.test(id)) throw", replace: 'if (false) throw' },
  { format: 'records', name: 'a step can change a record of another kind', file: D, find: 'if (step.kind && r.kind !== step.kind) throw', replace: 'if (false) throw' },
  { format: 'all', name: 'an action that changes a source itself isn\'t caught', file: A, find: 'if (behind.length) throw', replace: 'if (false) throw' },
  { format: 'all', name: 'a failure after a swap doesn\'t put back what was already swapped', file: A, find: 'try { if (st.restore) await st.restore(); else notBack.push(st.source) }', replace: 'try { notBack.push(st.source) }' },
  { format: 'all', name: 'a plan that isn\'t a list of steps is skipped', file: A, find: "if (!Array.isArray(steps)) throw new ActionError('invalid-plan'", replace: "if (false) throw new ActionError('invalid-plan'" },
  { format: 'rules', name: 'rules not run before a write', file: R, find: "if (broken.length) throw Object.assign(new Error('The change would break the extension\\'s rules.')", replace: "if (false) throw Object.assign(new Error('The change would break the extension\\'s rules.')" },
  { format: 'rules', name: 'broken rules not shown as problems', file: R, find: 'async check(...a) { return [...await c.check(...a), ...run(await allRows(), name).map(({ source, ...p }) => p)] },', replace: 'async check(...a) { return c.check(...a) },' },
]
