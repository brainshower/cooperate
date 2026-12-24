import { readdirSync, readFileSync, writeFileSync, rmSync, existsSync, mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fingerprintOf, readOnce, SourceError, sourceText, type SourceMessage } from '../sources/fileSafety'
import { syncPath as syncDir } from '../sources/fileMetadata'
import { swapper, placeNew, tempBeside, discardSourceCopy, SourceRestoreError, type BeforeSourceSwap, type BeforeChildChange } from '../sources/safeWrite'
import { cantHold, frontmatterLayout } from './frontmatterText'
import { isDeviceName, MAX_RECORD_ID, newRecordId } from './records'
import { allowedChoice } from '../../shared/choices'
import { bodyRefusal, checkFieldValue } from './fieldChecks'
import { RESERVED_FIELD_NAMES,type FieldDeclaration, type RecordKindDeclaration } from '../../shared/extensionDeclaration'
import type { By } from '../../shared/extensionData'
import YAML from 'yaml'
import { isDeepStrictEqual } from 'node:util'

type Fields = Record<string,unknown>
type Front = Fields & {id:string;kind:string;created?:string;updated?:string;updatedBy?:By|{kind:'agent'}}
type Kinds = Record<string,{fields:Record<string,FieldDeclaration & {whole?:boolean}>;body?:RecordKindDeclaration['body']}>
interface Row {id:string;kind:string;fields:Fields;body?:string}
interface Step {op:'add'|'set'|'remove';id?:string;kind?:string;body?:string;fields?:Fields}
interface Options {verify?(after:Record<string,string>,ids:string[],extra:{rows:Row[]}):void|Promise<void>}

const CATE:readonly string[] = RESERVED_FIELD_NAMES
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const TYPES = ['text', 'markdown', 'number', 'date', 'choice', 'yesno', 'list', 'link', 'file']
// A record file that couldn't be opened: it's compared as this, so it's never written over.
const UNREADABLE = '\u0000unreadable'
const fail = (code:string, message:string|SourceMessage, details?:readonly unknown[]) => new SourceError(code,message,details)
const isPlain = (v:unknown): v is Record<string,unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

// The manifest's record kinds, checked before anything is read or written.
function checkKinds(kinds:Kinds) {
  const no = (m:string) => { throw fail('contract', { key: 'sources:records.kindsWrong', params: { reason: m } }) }
  if (!isPlain(kinds)) no(sourceText({ key: 'sources:records.kinds.notASet' }))
  for (const [name, d] of Object.entries(kinds)) {
    if (!SAFE_ID.test(name)) no(sourceText({ key: 'sources:records.kinds.badName', params: { name } }))
    if (!isPlain(d) || !isPlain(d.fields)) no(sourceText({ key: 'sources:records.kinds.noFields', params: { name } }))
    for (const [f, fd] of Object.entries(d.fields)) {
      if (CATE.includes(f)) no(sourceText({ key: 'sources:records.kinds.keptByApp', params: { name, field: f } }))
      if (!isPlain(fd) || !TYPES.includes(fd.type)) no(sourceText({ key: 'sources:records.kinds.needsType', params: { name, field: f, types: TYPES.join(', ') } }))
      if (fd.type === 'choice' && (!Array.isArray(fd.allowed) || !fd.allowed.length || fd.allowed.some(a => typeof a !== 'string'))) no(sourceText({ key: 'sources:records.kinds.choiceWithoutList', params: { name, field: f } }))
      for (const b of ['min', 'max'] as const) if (fd[b] !== undefined && !Number.isFinite(fd[b])) no(sourceText({ key: 'sources:records.kinds.boundNotNumber', params: { name, field: f, bound: b } }))
    }
  }
}

// A record file, written on any computer: CRLF line endings read the same as LF.
export function parse(text:string):{front:Front;body:string} {
  // A byte-order mark, as Notepad writes, isn't part of the record.
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n)?([\s\S]*)/.exec(text)
  if (!m) throw new Error(sourceText({ key: 'sources:records.notRecordFile' }))
  // The line break before the closing line belongs to the frontmatter: text kept as a block may end in it.
  const front = YAML.parse(m[1]+'\n') ?? {}
  if (typeof front !== 'object' || Array.isArray(front)) throw new Error(sourceText({ key: 'sources:records.notRecordFile' }))
  return { front:front as Front, body: m[2] }
}
function format(front:Front, body:string) {
  const {text,unheld}=frontmatterLayout(front)
  return {text:`---\n${text}---\n${body}`,unheld}
}

// Record files parsed, by path, whatever connector read them; at most this many are kept.
const PARSED_FILES = 20_000
const parsedFiles=new Map<string,{text:string;record:ReturnType<typeof parse>}>()

export function recordsConnector(itemDir:string, recordKinds:Kinds, { now = () => new Date().toISOString(), actor = {kind:'agent'} }: {now?:()=>string;actor?:By|{kind:'agent'}} = {}) {
  checkKinds(recordKinds)
  const dir = join(itemDir, 'records')
  // Record files: visible .md files, never folders.
  const files=()=>existsSync(dir)?readdirSync(dir,{withFileTypes:true}).filter(file=>file.isFile()&&!file.name.startsWith('.')&&file.name.endsWith('.md')).map(file=>file.name).sort():[]
  const text = (file:string) => readFileSync(join(dir, file), 'utf8')
  const textOr = (file:string) => { try { return text(file) } catch { return UNREADABLE } }
  // A choice in another case, such as "shelf a", is the allowed value "Shelf A".
  const choice = (kind:string, name:string, v:unknown) => {
    const f = recordKinds[kind]?.fields[name]
    return f?.type === 'choice' && typeof v === 'string' ? allowedChoice(f.allowed!, v) ?? v : v
  }
  const fieldsOf = (front:Front) => Object.fromEntries(Object.entries(front).filter(([k]) => !CATE.includes(k)).map(([k, v]) => [k, choice(front.kind, k, v)]))
  // Every record file, read; one that can't be read is kept aside as a problem.
  // Kept across connectors (each action makes its own) by the file's path and exact text; each
  // caller gets its own copy, so a change to one never reaches what is kept.
  function parsed(file:string,contents:string){
    const at=join(dir,file), cached=parsedFiles.get(at)
    if(cached?.text===contents){parsedFiles.delete(at);parsedFiles.set(at,cached);return structuredClone(cached.record)}
    const record=parse(contents)
    parsedFiles.set(at,{text:contents,record})
    if(parsedFiles.size>PARSED_FILES)parsedFiles.delete(parsedFiles.keys().next().value!)
    return structuredClone(record)
  }
  const loadAll = (preloaded?:Record<string,string>) => {
    const good:Array<Row & {body:string;file:string;front:Front}> = []; const bad:Array<{file:string;problem:string}> = []
    const names=preloaded?Object.keys(preloaded):files()
    const seen=new Set(names)
    for(const at of parsedFiles.keys()) if(dirname(at)===dir&&!seen.has(basename(at)))parsedFiles.delete(at)
    for (const file of names) {
      try {
        const contents=preloaded?.[file]??text(file)
        const { front, body } = parsed(file,contents)
        if (typeof front.id !== 'string' && typeof front.id !== 'number') throw new Error(sourceText({ key: 'sources:records.noId' }))
        if (typeof front.kind !== 'string') throw new Error(sourceText({ key: 'sources:records.noKind' }))
        good.push({ id: String(front.id), kind: front.kind, fields: fieldsOf(front), body, file, front })
      } catch (error) { const e = error as NodeJS.ErrnoException; bad.push({ file, problem: e.code === 'EACCES' || e.code === 'EPERM' ? sourceText({ key: 'sources:records.cantOpen' }) : sourceText({ key: 'sources:records.notRecordFileBecause', params: { reason: e.message } }) }) }
    }
    // Ids that differ only in case are one id, since the disk ignores case.
    const byLower = new Map<string,typeof good>()
    for (const r of good) byLower.set(r.id.toLowerCase(), [...(byLower.get(r.id.toLowerCase()) ?? []), r])
    const twice = new Set()
    for (const [k, rs] of byLower) if (rs.length > 1) { twice.add(k); for (const r of rs) bad.push({ file: r.file, problem: sourceText({ key: 'sources:records.sameId', params: { id: r.id, files: rs.filter(x => x !== r).map(x => x.file).join(', ') } }) }) }
    return { good, bad, twice }
  }
  const put = (file:string,t:string, previous:string|undefined) => {
    mkdirSync(dir,{recursive:true})
    const path=join(dir,file), bytes=Buffer.from(t), tmp=tempBeside(path)
    try {
      writeFileSync(tmp,bytes,{flag:'wx',mode:0o600})
      if (previous === undefined) placeNew(tmp,path)
      else swapper(path,tmp,fingerprintOf(Buffer.from(previous)),bytes).commit()
    } finally {discardSourceCopy(tmp)}
  }
  const allText = () => Object.fromEntries(files().map(f => [f, textOr(f)]))
  const onDisk = (file:string) => existsSync(join(dir,file)) ? textOr(file) : undefined
  // Puts back each of these files that holds what was written. One that can't be
  // put back, or that someone has changed since, doesn't keep the others from going back; the
  // first such failure is thrown once they have all been tried.
  const putBack = (want:Record<string,string>, wrote:Record<string,string>, files:string[]) => {
    const failures:unknown[] = []
    for (const file of files) {
      try {
        const now = onDisk(file)
        if (now === want[file]) continue
        if (now !== wrote[file]) throw fail('changed-since', { key: file in want ? 'sources:records.changedAfterWrite' : 'sources:records.createdChangedBeforeUndo' })
        if (file in want) put(file, want[file], now)
        else rmSync(join(dir,file))
      } catch (error) { failures.push(error) }
    }
    if (failures.length) throw failures[0]
    if (existsSync(dir)) syncDir(dir)
  }

  function problemsOf(records:Row[]) {
    const problems = []
    for (const r of records) {
      const decl = recordKinds[r.kind]
      if (!decl) { problems.push({ id: r.id, problem: sourceText({ key: 'sources:records.unknownKind', params: { kind: r.kind } }) }); continue }
      for (const [name, f] of Object.entries(decl.fields)) {
        const v = r.fields[name]
        if (v === undefined || v === null) { if (f.required) problems.push({ id: r.id, field: name, problem: sourceText({ key: 'sources:records.field.required' }) }); continue }
        const valid = checkFieldValue(name, f, v).ok
        const whole = f.type === 'number' && f.whole && !Number.isInteger(v)
        // Action dates are calendar days. The generic data layer also accepts ISO timestamps.
        const invalidDay = f.type === 'date' && valid && new Date(v as string).toISOString().slice(0, 10) !== v
        if (valid && !whole && !invalidDay) continue
        const reasons = {
          choice: () => sourceText({ key: 'sources:records.field.notOneOf', params: { allowed: f.allowed!.join(', ') } }),
          number: () => sourceText({ key: 'sources:records.field.outOfRange' }), date: () => sourceText({ key: 'sources:records.field.notDate' }),
          text: () => sourceText({ key: 'sources:records.field.notText' }), markdown: () => sourceText({ key: 'sources:records.field.notText' }),
          yesno: () => sourceText({ key: 'sources:records.field.notYesNo' }), list: () => sourceText({ key: 'sources:records.field.notList' }),
          link: () => sourceText({ key: 'sources:records.field.notReference' }), file: () => sourceText({ key: 'sources:records.field.notReference' }),
        }
        problems.push({id: r.id, field: name, problem: reasons[f.type]()})
      }
      if (r.body !== undefined) {
        const issue = bodyRefusal(decl as RecordKindDeclaration, r.body)
        if (issue) problems.push({id:r.id,field:'body',problem:issue.message})
      }
      for (const name of Object.keys(r.fields)) if (!decl.fields[name]) problems.push({ id: r.id, field: name, problem: sourceText({ key: 'sources:records.notAField' }) })
    }
    return problems
  }

  // The record files a plan would leave, worked out without writing anything.
  function plan_(plan:Step[]) {
    if (!Array.isArray(plan)) throw fail('invalid-plan', { key: 'sources:records.planNotList' })
    const start = allText()
    // The field each record's file wouldn't hold as it is, refused once the records' rules are checked.
    const unheld = new Map<string,string|undefined>()
    const lay = (id:string, front:Front, body:string) => {
      const laid = format(front, body)
      unheld.set(id, laid.unheld)
      return laid.text
    }
    const { good, twice } = loadAll(start)
    const byId:Record<string,Pick<Row,'kind'>> = Object.fromEntries(good.map(r => [r.id, r]))
    // macOS and Windows disks ignore case, so NOTE_X and note_x are one file: ids that differ only
    // in case are the same id.
    const taken = new Set(good.map(r => String(r.id).toLowerCase()))
    const next = {...start}
    const fileOf = Object.fromEntries(good.map(r => [r.id, r.file]))
    const changed:string[] = []; const would:Row[] = []; const added = new Set<string>(); const named = new Set<string>()
    // A file holds whole characters: half of one (a lone surrogate) would land as another.
    const holdable = (id:string, name:string, v:unknown) => {
      if (Array.isArray(v)) v.forEach(x => holdable(id, name, x))
      else if (typeof v === 'string' && Buffer.from(v).toString() !== v) throw fail('invalid-value', { key: 'sources:records.halfCharacter', params: { id, field: name } }, [{ id, field: name }])
    }
    for (const step of plan) {
      if (!['add', 'set', 'remove'].includes(step?.op)) throw fail('invalid-plan', { key: 'sources:records.unknownStep', params: { op: String(JSON.stringify(step?.op)) } })
      for (const [name, v] of [...Object.entries(step.fields ?? {}), ['body', step.body] as const]) holdable(String(step.id ?? step.kind), name, v)
      if (step.op === 'add') {
        if (!step.kind || !Object.hasOwn(recordKinds,step.kind)) throw fail('invalid-plan', { key: 'sources:records.noSuchKind', params: { kind: String(step.kind) } })
        const id = step.id ?? newRecordId(step.kind,id=>taken.has(id))
        // An id becomes a file name, so it can't name a file anywhere else.
        if (typeof id !== 'string' || !SAFE_ID.test(id)) throw fail('invalid-plan', { key: 'sources:records.badId', params: { id: String(id) } })
        if (isDeviceName(id)) throw fail('invalid-plan', { key: 'sources:records.deviceName', params: { id } })
        if (id.length > MAX_RECORD_ID) throw fail('invalid-plan', { key: 'sources:records.idTooLong', params: { max: MAX_RECORD_ID, length: id.length } })
        if (taken.has(id.toLowerCase()) || Object.keys(next).some(f => f.toLowerCase() === `${id}.md`.toLowerCase())) throw fail('duplicate', { key: 'sources:records.alreadyThere', params: { id } })
        for (const k of Object.keys(step.fields ?? {})) if (CATE.includes(k)) throw fail('invalid-plan', { key: 'sources:records.keptByApp', params: { field: k } })
        const t = now()
        next[`${id}.md`] = lay(id, { kind: step.kind, id, ...Object.fromEntries(Object.entries(step.fields ?? {}).map(([k, v]) => [k, choice(step.kind!, k, v)])), created: t, updated: t, updatedBy: actor }, step.body ?? '')
        fileOf[id] = `${id}.md`; byId[id] = { kind: step.kind }; taken.add(id.toLowerCase()); added.add(id)
        changed.push(id)
        continue
      }
      if (!step.id) throw fail('not-found', { key: 'sources:records.nameRecord' })
      if (twice.has(String(step.id).toLowerCase())) throw fail('invalid-plan', { key: 'sources:records.sameIdTwice', params: { id: String(step.id) } })
      const r = byId[step.id]
      if (!r || !next[fileOf[step.id]]) throw fail('not-found', { key: 'sources:records.noRecord', params: { id: String(step.id) } })
      // A step names a record of the plan's kind: a plan for ticks can't change a habit.
      if (step.kind && r.kind !== step.kind) throw fail('invalid-plan', { key: 'sources:records.wrongKind', params: { id: String(step.id), kind: r.kind, expected: step.kind } })
      if (step.op === 'set') {
        for (const k of Object.keys(step.fields ?? {})) if (CATE.includes(k)) throw fail('invalid-plan', { key: 'sources:records.keptByApp', params: { field: k } })
        const { front: f0, body } = parse(next[fileOf[step.id]])
        const front = { ...f0 }
        // A choice is written in its allowed spelling. What the record already says stays as it says it.
        const given = Object.entries(step.fields ?? {}).map(([k, v]) => [k, choice(r.kind, k, v)] as const)
        const fresh = given.filter(([k, v]) => !isDeepStrictEqual(choice(r.kind, k, front[k]) ?? null, v ?? null))
        const newBody = step.body ?? body
        if ((given.length || step.body !== undefined) && !fresh.length && newBody === body) { changed.push(step.id); named.add(fileOf[step.id]); continue }
        for (const [k, v] of fresh) { if (v === null) delete front[k]; else front[k] = v }
        front.updated = now(); front.updatedBy = actor
        next[fileOf[step.id]] = lay(step.id, front, newBody)
      } else {
        delete next[fileOf[step.id]]
      }
      changed.push(step.id)
    }
    // Every record the plan adds or changes is checked as the plan leaves it: a step later in the
    // plan can fix an earlier one, and a record the plan removes again is never written.
    for (const id of new Set(changed)) {
      const t = next[fileOf[id]]; if (t === undefined) continue
      const { front, body } = parse(t)
      would.push({ id, kind: front.kind, body, fields: fieldsOf(front) })
    }
    // A problem the record already had, with the value it already had, is no new problem (REQ-012).
    const was = new Map(good.filter(r => !added.has(r.id)).map(r => [r.id, r]))
    const valueOf = (r:Row, field:string|undefined) => field === 'body' ? r.body : field === undefined ? undefined : r.fields[field]
    const issue = (r:Row) => (p:{field?:string,problem:string}) => JSON.stringify([p.field, p.problem, valueOf(r, p.field)])
    const broken = would.flatMap(r => {
      const before = was.get(r.id)
      const had = new Set(before ? problemsOf([before]).map(issue(before)) : [])
      return problemsOf([r]).filter(p => !had.has(issue(r)(p)))
    })
    if (broken.length) throw fail('contract', { key: 'sources:records.breakRules' }, broken)
    for (const [id, field] of unheld) if (field !== undefined && next[fileOf[id]] !== undefined) throw cantHold(id, field)
    return { next, changed, start, named }
  }

  return {
    // Every kind lives in the one records folder, so CoOperate writes them one after another.
    spec: () => ({ kind: 'records', recordKinds: Object.keys(recordKinds), target: dir }),
    discover: () => recordKinds,

    // The contract for own records is the manifest's field declarations. A record file that
    // can't be read is a problem too.
    check(records?:Row[]|{remember:boolean}) {
      if (Array.isArray(records)) return problemsOf(records)
      const { good, bad } = loadAll()
      return [...problemsOf(good), ...bad.map(b => ({ id: b.file, problem: b.problem }))]
    },

    // Oldest first, as they were added; each with when it was added and last changed.
    read: ({ kind }: {kind?:string} = {}) => loadAll().good.filter(r => !kind || r.kind === kind)
      .sort((a, b) => String(a.front.created).localeCompare(String(b.front.created)) || String(a.id).localeCompare(String(b.id)))
      .map(({ file: _file, front, ...r }) => ({ ...r, fields:structuredClone(r.fields), created: front.created, updated: front.updated })),

    // plan: [{ op: 'add', kind, fields, body } | { op: 'set', id, fields, body? } | { op: 'remove', id }]
    // verify, from CoOperate, sees what the records would be before anything is written.
    async prepare(plan:Step[], { verify }:Options = {}) {
      const { next, changed, start, named } = plan_(plan)
      // verify gets the records' texts by id, and the records as read() would return them.
      if(verify){
        const rows:Row[]=[], after:Record<string,string>=Object.create(null)
        for(const [file,contents] of Object.entries(next)){
          try{
            const {front}=parsed(file,contents)
            const id=String(front.id)
            rows.push({id,kind:front.kind,fields:fieldsOf(front)})
            after[id]=contents
          }catch{after[file]=contents}
        }
        await verify(after,changed,{rows})
      }
      return {
        changed,
        discard() {},
        // Each record goes into the action's change journal (beforeChild, snapshots.ts) just before
        // it is written, as a connected file's does: a crash part way is put back from there at the
        // next start. A failure here puts back at once what was written.
        commit(_beforeSwap?:BeforeSourceSwap, beforeChild?:BeforeChildChange) {
          const before = allText()
          // The plan was worked out from the records as they were at prepare. If anything has
          // changed since, writing it would lose that change, so nothing is written.
          if (JSON.stringify(before) !== JSON.stringify(start)) throw fail('changed-since', { key: 'sources:records.changedWhileWriting' })
          // The record files written so far, and the one being written.
          const written:string[] = []
          let writing:string|undefined
          try {
            for (const f of Object.keys(before)) if (!(f in next)) {
              const path=join(dir,f)
              beforeChild?.(path,readOnce(path),null)
              if (readOnce(path).fp !== fingerprintOf(Buffer.from(before[f]))) throw new Error(sourceText({ key: 'sources:records.changedBeforeRemoval' }))
              writing=f
              rmSync(path)
              written.push(f)
            }
            // A record a step names is written, and kept for Undo, even where its text stays the same.
            for (const [f, t] of Object.entries(next)) if (before[f] !== t || named.has(f)) {
              const path=join(dir,f)
              beforeChild?.(path,f in before ? readOnce(path) : null,fingerprintOf(Buffer.from(t)))
              writing=f
              put(f,t,before[f])
              written.push(f)
            }
            // A removed record's file is gone on the disk too, not only in memory.
            if (existsSync(dir)) syncDir(dir)
          } catch (e) {
            const reason = (e as Error).message
            // Part of the write may have landed, the failed step too, whatever it said: put every
            // record file back as it was.
            if (writing !== undefined && !written.includes(writing) && onDisk(writing) === next[writing]) written.push(writing)
            try { putBack(before, next, written) } catch {
              // A record couldn't be put back: the change's journal keeps what it needs.
              throw new SourceRestoreError('write-failed', { key: 'sources:records.writeFailedSomeChanged', params: { reason } })
            }
            throw fail('write-failed', { key: 'sources:records.writeFailedNothingChanged', params: { reason } })
          }
          return {
            changed,
            // Puts every record file back as it was, if nobody has changed them since.
            restore() {
              const nowFiles = allText()
              if (Object.keys(nowFiles).length !== Object.keys(next).length || Object.entries(next).some(([f, t]) => nowFiles[f] !== t)) throw fail('changed-since', { key: 'sources:records.changedAfterWrite' })
              putBack(before, next, written)
            },
          }
        },
      }
    },
    async write(plan:Step[], opts:Options = {}) { return (await this.prepare(plan, opts)).commit() },

    // What the "exactly the intended change" check compares: each record's id and full text.
    snapshot: () => Object.fromEntries(files().map(f => { const t = textOr(f); try { return [String(parse(t).front.id), t] } catch { return [f, t] } })),
  }
}
