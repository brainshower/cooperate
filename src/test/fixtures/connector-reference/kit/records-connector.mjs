// A stand-in for CoOperate's built-in records connector (§3.5.1), over the real item-folder format:
// <item>/records/<kind>_<hex>.md, YAML frontmatter (kind, id, fields, created, updated, updatedBy)
// and a markdown body. The connector interface is the same for every kind of data source:
//   spec, check, discover, read, snapshot, and prepare / commit / write (kit/file-safety.mjs).
// Each record file is written through a temporary file and a rename, so it's never half-written.
// CoOperate's real data layer replaces this file; what carries over is what it guarantees:
//   - every record a plan adds or changes is checked before anything is written;
//   - a plan's step names a record of the plan's kind, by an id that's safe as a file name;
//   - an add never replaces a record that's already there;
//   - one unreadable record file shows as a problem, and doesn't stop the others being read;
//   - two record files with the same id are both problems, and neither is changed by that id;
//   - a record kind declared wrongly is a contract error before anything is read or written;
//   - an id can be a file name on every computer: Windows' reserved names and long ids are refused;
//   - a write that fails part way puts back what it had already done.
// kit/records.test.mjs tests these through one factory, so the real data layer can be held to them.
import { readdirSync, readFileSync, writeFileSync, renameSync, rmSync, existsSync, mkdirSync, linkSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { replaceWith, placeNew, syncDir } from './file-safety.mjs'
import { randomBytes } from 'node:crypto'
import YAML from 'yaml'

const CATE = ['kind', 'id', 'created', 'updated', 'updatedBy']
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
// Names Windows keeps for devices: a file can't have them, whatever its extension.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const MAX_ID = 100
const TYPES = ['text', 'markdown', 'number', 'date', 'choice', 'yesno', 'list']
// A record file that couldn't be opened: it's compared as this, so it's never written over.
const UNREADABLE = '\u0000unreadable'
const fail = (code, message, details) => Object.assign(new Error(message), { code, details })
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

// The manifest's record kinds, checked before anything is read or written.
function checkKinds(kinds) {
  const no = (m) => { throw fail('contract', `The record kinds aren't declared right: ${m}.`) }
  if (!isPlain(kinds)) no('they must be a set of kinds')
  for (const [name, d] of Object.entries(kinds)) {
    if (!SAFE_ID.test(name)) no(`"${name}" can't be a kind's name: use letters, digits, - and _`)
    if (!isPlain(d) || !isPlain(d.fields)) no(`${name} has no fields`)
    for (const [f, fd] of Object.entries(d.fields)) {
      if (CATE.includes(f)) no(`${name}.${f} is kept by CoOperate`)
      if (!isPlain(fd) || !TYPES.includes(fd.type)) no(`${name}.${f} needs a type: one of ${TYPES.join(', ')}`)
      if (fd.type === 'choice' && (!Array.isArray(fd.allowed) || !fd.allowed.length || fd.allowed.some(a => typeof a !== 'string'))) no(`${name}.${f} is a choice with no list of allowed values`)
      for (const b of ['min', 'max']) if (fd[b] !== undefined && !Number.isFinite(fd[b])) no(`${name}.${f}'s ${b} must be a number`)
    }
  }
}

// A record file, written on any computer: CRLF line endings read the same as LF.
export function parse(text) {
  // A byte-order mark, as Notepad writes, isn't part of the record.
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n)?([\s\S]*)$/.exec(text)
  if (!m) throw new Error('not a record file')
  const front = YAML.parse(m[1]) ?? {}
  if (typeof front !== 'object' || Array.isArray(front)) throw new Error('not a record file')
  return { front, body: m[2] }
}
function format(front, body) {
  return `---\n${YAML.stringify(front).trimEnd()}\n---\n${body ?? ''}`
}

export function recordsConnector(itemDir, recordKinds, { now = () => new Date().toISOString(), actor = { kind: 'agent' } } = {}) {
  checkKinds(recordKinds)
  const dir = join(itemDir, 'records')
  // Record files: visible .md files, never folders.
  const isFile = (f) => { try { return statSync(join(dir, f)).isFile() } catch { return false } }
  const files = () => (existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.md') && !f.startsWith('.') && isFile(f)).sort() : [])
  const text = (file) => readFileSync(join(dir, file), 'utf8')
  const textOr = (file) => { try { return text(file) } catch { return UNREADABLE } }
  // Every record file, read; one that can't be read is kept aside as a problem.
  const loadAll = () => {
    const good = []; const bad = []
    for (const file of files()) {
      try {
        const { front, body } = parse(text(file))
        if (typeof front.id !== 'string' && typeof front.id !== 'number') throw new Error('it has no id')
        if (typeof front.kind !== 'string') throw new Error('it has no kind')
        const fields = Object.fromEntries(Object.entries(front).filter(([k]) => !CATE.includes(k)))
        good.push({ id: String(front.id), kind: front.kind, fields, body, file, front })
      } catch (e) { bad.push({ file, problem: e.code === 'EACCES' || e.code === 'EPERM' ? 'it can\'t be opened' : `not a record file: ${e.message}` }) }
    }
    // Ids that differ only in case are one id, since the disk ignores case.
    const byLower = new Map()
    for (const r of good) byLower.set(r.id.toLowerCase(), [...(byLower.get(r.id.toLowerCase()) ?? []), r])
    const twice = new Set()
    for (const [k, rs] of byLower) if (rs.length > 1) { twice.add(k); for (const r of rs) bad.push({ file: r.file, problem: `it has the same id (${r.id}) as ${rs.filter(x => x !== r).map(x => x.file).join(', ')}` }) }
    return { good, bad, twice }
  }
  const put = (file, t, { fresh = false } = {}) => {
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, `.${file}.${randomBytes(4).toString('hex')}.tmp`)
    writeFileSync(tmp, t)
    // A new record's file is linked into place, which fails if a file of that name, in any case on
    // a disk that ignores case, is already there. An add can never replace a record.
    if (fresh) { try { placeNew(tmp, join(dir, file)) } finally { rmSync(tmp, { force: true }) } return }
    try { replaceWith(tmp, join(dir, file)) } catch (e) { rmSync(tmp, { force: true }); throw e }
  }
  const allText = () => Object.fromEntries(files().map(f => [f, textOr(f)]))
  // Makes the folder's record files exactly `want` again: files added since go, others are put back.
  const putBack = (want) => {
    const nowFiles = allText()
    for (const f of Object.keys(nowFiles)) if (!(f in want)) rmSync(join(dir, f))
    for (const [f, t] of Object.entries(want)) if (nowFiles[f] !== t && t !== UNREADABLE) put(f, t)
    // A folder left where a record file was can't be a record: anything else is reported.
  }

  function problemsOf(records) {
    const problems = []
    for (const r of records) {
      const decl = recordKinds[r.kind]
      if (!decl) { problems.push({ id: r.id, problem: `unknown kind ${r.kind}` }); continue }
      for (const [name, f] of Object.entries(decl.fields)) {
        const v = r.fields[name]
        if (v === undefined || v === null) { if (f.required) problems.push({ id: r.id, field: name, problem: 'required' }); continue }
        if (f.type === 'choice' && !f.allowed.includes(v)) problems.push({ id: r.id, field: name, problem: `not one of ${f.allowed.join(', ')}` })
        if (f.type === 'number' && (typeof v !== 'number' || !Number.isFinite(v) || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max) || (f.whole && !Number.isInteger(v)))) problems.push({ id: r.id, field: name, problem: 'out of range' })
        if (f.type === 'date' && !(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v)) problems.push({ id: r.id, field: name, problem: 'not a date' })
        if ((f.type === 'text' || f.type === 'markdown') && typeof v !== 'string') problems.push({ id: r.id, field: name, problem: 'not text' })
        if (f.type === 'yesno' && typeof v !== 'boolean') problems.push({ id: r.id, field: name, problem: 'not yes or no' })
        if (f.type === 'list' && !Array.isArray(v)) problems.push({ id: r.id, field: name, problem: 'not a list' })
      }
      for (const name of Object.keys(r.fields)) if (!decl.fields[name]) problems.push({ id: r.id, field: name, problem: 'not a field of this kind' })
    }
    return problems
  }

  // The record files a plan would leave, worked out without writing anything.
  function plan_(plan) {
    if (!Array.isArray(plan)) throw fail('invalid-plan', 'The plan for own records must be a list of steps.')
    const start = allText()
    const { good, twice } = loadAll()
    const byId = Object.fromEntries(good.map(r => [r.id, r]))
    // macOS and Windows disks ignore case, so NOTE_X and note_x are one file: ids that differ only
    // in case are the same id.
    const taken = new Set(good.map(r => String(r.id).toLowerCase()))
    const next = allText()
    const fileOf = Object.fromEntries(good.map(r => [r.id, r.file]))
    const changed = []; const would = []
    for (const step of plan) {
      if (!['add', 'set', 'remove'].includes(step?.op)) throw fail('invalid-plan', `Unknown step ${JSON.stringify(step?.op)}.`)
      if (step.op === 'add') {
        if (!recordKinds[step.kind]) throw fail('invalid-plan', `There's no record kind ${step.kind}.`)
        const id = step.id ?? `${step.kind}_${randomBytes(3).toString('hex')}`
        // An id becomes a file name, so it can't name a file anywhere else.
        if (typeof id !== 'string' || !SAFE_ID.test(id)) throw fail('invalid-plan', `"${id}" can't be a record id: use letters, digits, - and _.`)
        if (RESERVED.test(id)) throw fail('invalid-plan', `"${id}" can't be a record id: Windows keeps that name for a device.`)
        if (id.length > MAX_ID) throw fail('invalid-plan', `A record id can be at most ${MAX_ID} characters; this one has ${id.length}.`)
        if (taken.has(id.toLowerCase()) || Object.keys(next).some(f => f.toLowerCase() === `${id}.md`.toLowerCase())) throw fail('duplicate', `There's already a record ${id}.`)
        for (const k of Object.keys(step.fields ?? {})) if (CATE.includes(k)) throw fail('invalid-plan', `${k} is kept by CoOperate and can't be set.`)
        const t = now()
        next[`${id}.md`] = format({ kind: step.kind, id, ...step.fields, created: t, updated: t, updatedBy: actor }, step.body ?? '')
        fileOf[id] = `${id}.md`; byId[id] = { id, kind: step.kind, fields: { ...step.fields } }; taken.add(id.toLowerCase())
        changed.push(id)
        continue
      }
      if (twice.has(String(step.id).toLowerCase())) throw fail('invalid-plan', `Two record files have the id ${step.id}, so it doesn't say which record to change. Fix the files first.`)
      const r = byId[step.id]
      if (!r || !next[fileOf[step.id]]) throw fail('not-found', `There's no record ${step.id}.`)
      // A step names a record of the plan's kind: a plan for ticks can't change a habit.
      if (step.kind && r.kind !== step.kind) throw fail('invalid-plan', `${step.id} is a ${r.kind}, not a ${step.kind}.`)
      if (step.op === 'set') {
        for (const k of Object.keys(step.fields ?? {})) if (CATE.includes(k)) throw fail('invalid-plan', `${k} is kept by CoOperate and can't be set.`)
        const { front: f0, body } = parse(next[fileOf[step.id]])
        const front = { ...f0 }
        for (const [k, v] of Object.entries(step.fields ?? {})) { if (v === null) delete front[k]; else front[k] = v }
        front.updated = now(); front.updatedBy = actor
        next[fileOf[step.id]] = format(front, step.body ?? body)
      } else {
        delete next[fileOf[step.id]]
      }
      changed.push(step.id)
    }
    // Every record the plan adds or changes is checked as the plan leaves it: a step later in the
    // plan can fix an earlier one, and a record the plan removes again is never written.
    for (const id of new Set(changed)) {
      const t = next[fileOf[id]]; if (t === undefined) continue
      const { front } = parse(t)
      would.push({ id, kind: front.kind, fields: Object.fromEntries(Object.entries(front).filter(([k]) => !CATE.includes(k))) })
    }
    const broken = problemsOf(would)
    if (broken.length) throw fail('contract', 'The change would break the records\' rules.', broken)
    return { next, changed, start }
  }

  return {
    // Every kind lives in the one records folder, so CoOperate writes them one after another.
    spec: () => ({ kind: 'records', recordKinds: Object.keys(recordKinds), target: dir }),
    discover: () => recordKinds,

    // The contract for own records is the manifest's field declarations. A record file that
    // can't be read is a problem too.
    check(records) {
      if (records) return problemsOf(records)
      const { good, bad } = loadAll()
      return [...problemsOf(good), ...bad.map(b => ({ id: b.file, problem: b.problem }))]
    },

    // Oldest first, as they were added; each with when it was added and last changed.
    read: ({ kind } = {}) => loadAll().good.filter(r => !kind || r.kind === kind)
      .sort((a, b) => String(a.front.created).localeCompare(String(b.front.created)) || String(a.id).localeCompare(String(b.id)))
      .map(({ file, front, ...r }) => ({ ...r, created: front.created, updated: front.updated })),

    // plan: [{ op: 'add', kind, fields, body } | { op: 'set', id, fields, body? } | { op: 'remove', id }]
    // verify, from CoOperate, sees what the records would be before anything is written.
    async prepare(plan, { verify } = {}) {
      const { next, changed, start } = plan_(plan)
      // verify gets the records' texts by id, and the records as read() would return them.
      const rows = Object.values(next).flatMap(t => { try { const { front } = parse(t); return [{ id: String(front.id), kind: front.kind, fields: Object.fromEntries(Object.entries(front).filter(([k]) => !CATE.includes(k))) }] } catch { return [] } })
      if (verify) await verify(Object.fromEntries(Object.entries(next).map(([f, t]) => { try { return [String(parse(t).front.id), t] } catch { return [f, t] } })), changed, { rows })
      return {
        changed,
        discard() {},
        commit() {
          const before = allText()
          // The plan was worked out from the records as they were at prepare. If anything has
          // changed since, writing it would lose that change, so nothing is written.
          if (JSON.stringify(before) !== JSON.stringify(start)) throw fail('changed-since', 'The records changed while they were being written. Read them again and retry.')
          try {
            for (const f of Object.keys(before)) if (!(f in next)) rmSync(join(dir, f))
            for (const [f, t] of Object.entries(next)) if (before[f] !== t) put(f, t, { fresh: !(f in before) })
            // A removed record's file is gone on the disk too, not only in memory.
            syncDir(dir)
          } catch (e) {
            // Part of the write may have landed: put every record file back as it was.
            let back = true
            try { putBack(before) } catch { back = false }
            throw fail('write-failed', `The records couldn't be written (${e.message}). ${back ? 'Nothing was changed.' : 'Some records may have changed: check them.'}`)
          }
          return {
            changed,
            // Puts every record file back as it was, if nobody has changed them since.
            restore() {
              const nowFiles = allText()
              if (JSON.stringify(Object.keys(nowFiles).sort()) !== JSON.stringify(Object.keys(next).sort()) || Object.entries(next).some(([f, t]) => nowFiles[f] !== t)) throw fail('changed-since', 'The records changed after they were written, so they weren\'t put back.')
              putBack(before)
            },
          }
        },
      }
    },
    async write(plan, opts = {}) { return (await this.prepare(plan, opts)).commit() },

    // What the "exactly the intended change" check compares: each record's id and full text.
    snapshot: () => Object.fromEntries(files().map(f => { const t = textOr(f); try { return [String(parse(t).front.id), t] } catch { return [f, t] } })),
  }
}
