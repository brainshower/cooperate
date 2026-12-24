// Typical mistakes in the records engine, one at a time. Each must be caught by the suite.
// `find` must appear exactly once in its file.
const D = 'kit/records-connector.mjs'
export default [
  { format: 'records', name: 'a byte-order mark stops a record being read', file: D, find: 'const m = /^\\uFEFF?---', replace: 'const m = /^---' },
  { format: 'records', name: 'a folder named like a record is read as one', file: D, find: " && !f.startsWith('.') && isFile(f))", replace: " && !f.startsWith('.'))" },
  { format: 'records', name: 'a record file that can\'t be opened stops every write', file: D, find: 'const textOr = (file) => { try { return text(file) } catch { return UNREADABLE } }', replace: 'const textOr = (file) => text(file)' },
  { format: 'records', name: 'a record with no id is read', file: D, find: "if (typeof front.id !== 'string' && typeof front.id !== 'number') throw new Error('it has no id')", replace: '' },
  { format: 'records', name: 'a record with no kind is read', file: D, find: "if (typeof front.kind !== 'string') throw new Error('it has no kind')", replace: '' },
  { format: 'records', name: 'two files with the same id aren\'t reported', file: D, find: 'if (rs.length > 1) { twice.add(k);', replace: 'if (false) { twice.add(k);' },
  { format: 'records', name: 'an id used by two files can still be changed', file: D, find: 'if (twice.has(String(step.id).toLowerCase())) throw', replace: 'if (false) throw' },
  { format: 'records', name: 'a name Windows keeps for a device can be an id', file: D, find: 'if (RESERVED.test(id)) throw', replace: 'if (false) throw' },
  { format: 'records', name: 'an id too long for a file name is allowed', file: D, find: 'if (id.length > MAX_ID) throw', replace: 'if (false) throw' },
  { format: 'records', name: 'record kinds aren\'t checked', file: D, find: '  checkKinds(recordKinds)\n', replace: '' },
  { format: 'records', name: 'a choice with no allowed values is accepted', file: D, find: "if (fd.type === 'choice' && (!Array.isArray(fd.allowed) || !fd.allowed.length || fd.allowed.some(a => typeof a !== 'string'))) no(", replace: 'if (false) no(' },
  { format: 'records', name: 'a write that fails part way isn\'t put back', file: D, find: 'try { putBack(before) } catch { back = false }', replace: 'back = false' },
  { format: 'records', name: 'putting back leaves records added since', file: D, find: 'for (const f of Object.keys(nowFiles)) if (!(f in want)) rmSync(join(dir, f))', replace: '' },
  { format: 'records', name: 'a record is checked as the first step left it, not as the plan leaves it', file: D, find: 'const t = next[fileOf[id]]; if (t === undefined) continue', replace: 'const t = next[fileOf[id]]; if (t === undefined) { would.push({ id, kind: \'note\', fields: { title: 1 } }); continue }' },
]
