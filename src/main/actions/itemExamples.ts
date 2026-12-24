import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { contractOnSheet } from '../sources/lookAlikeSheets'
import { newExampleScratch } from './exampleScratch'
import { basename, dirname, join } from 'node:path'
import { exampleFixtureName, type ThenStep } from '../../shared/actionSchema'
import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import type { ItemSourceBinding } from '../../shared/extensionData'
import { fingerprintOf, SourceError, type SourceMessage } from '../sources/fileSafety'
import { openSpreadsheet } from '../sources/formats'
import { initializeSideFile, openSideFiles } from '../sources/sideFiles'
import { installedRules } from '../sources/engines/rules'
import type {ActionSource} from './runner'
import { ownRecordSources, openInstalledFile, workspaceAction } from './workspaceAction'
import { installedFilePath } from '../extensions/installedFile'

type Rows = Record<string, { id: unknown; fields: Record<string, unknown>;body?:string }[]>
type Problems = Record<string, { id?: unknown; field?: string; problem: string }[]>
const key = (id: unknown) => String(id).toLowerCase()

/** A test of CoOperate's own that didn't pass, keeping its key so a window words it. */
const failure = (message: SourceMessage) => new SourceError('connector-untested', message)
/** Why a test failed, inside "<action> — <meaning>: <reason>": CoOperate's own reason as its key and
 *  values (REQ-031.9); text an extension's code threw stays that text. */
const reasonOf = (error: unknown): SourceMessage | string =>
  error instanceof SourceError && error.ref ? error.ref : error instanceof Error ? error.message : String(error)

function matches(got: unknown, wanted: unknown): boolean {
  if (Array.isArray(wanted)) return Array.isArray(got) && wanted.length === got.length && wanted.every((v, i) => matches(got[i], v))
  if (wanted && typeof wanted === 'object') return !!got && typeof got === 'object' && Object.entries(wanted).every(([k, v]) => matches(Reflect.get(got, k), v))
  return Object.is(got, wanted)
}

function assertOutcome(step: ThenStep, before: Rows, after: Rows, problems: Problems, result: unknown, fileValues:Record<string,Record<string,unknown>>) {
  const select = (rows: Rows) => step.in ? rows[step.in] ?? [] : Object.values(rows).flat()
  const rows = select(after)
  const old = new Set(select(before).map(r => key(r.id)))
  let ok = false
  if ('added' in step) ok = rows.some(r => !old.has(key(r.id)) && matches(r.fields, step.added))
  if ('removed' in step) ok = old.has(key(step.removed)) && !rows.some(r => key(r.id) === key(step.removed))
  if ('record' in step) ok = rows.some(r => key(r.id) === key(step.record) && matches(r.fields, step.fields ?? {}) && (!('body' in step) || r.body?.trim() === String(step.body).trim()))
  if ('fileFields' in step && step.in) ok=matches(fileValues[step.in],step.fileFields)
  if ('value' in step) ok = matches(result, step.value)
  if ('result' in step) ok = Array.isArray(result) && result.length === step.result.length && step.result.every((wanted, i) =>
    typeof wanted === 'string' ? key(result[i]?.id) === key(wanted) : matches(result[i], wanted))
  if ('problems' in step && step.in) {
    const remaining = [...problems[step.in] ?? []]
    ok = step.problems.every(wanted => {
      const i = remaining.findIndex(p => matches(p, wanted))
      if (i < 0) return false
      remaining.splice(i, 1)
      return true
    }) && remaining.length === 0
  }
  if (!ok) throw failure({ key: 'sources:examples.expectedStep', params: { step: JSON.stringify(step) } })
}

function installedFile(root: string, name: string) {
  const path = installedFilePath(root, name)
  if (!path) throw failure({ key: 'sources:examples.fileOutside' })
  return path
}

type SourceCopy=Buffer|Map<string,Buffer>
function sourceCopy(path:string):SourceCopy {
  if(!statSync(path).isDirectory()) return readFileSync(path)
  return new Map(readdirSync(path,{withFileTypes:true}).filter(e=>e.isFile()).sort((a,b)=>a.name.localeCompare(b.name)).map(e=>[e.name,readFileSync(join(path,e.name))]))
}
function writeCopy(path:string,source:SourceCopy) {
  if(Buffer.isBuffer(source)) writeFileSync(path,source)
  else {mkdirSync(path,{recursive:true});for(const [name,bytes] of source) writeFileSync(join(path,name),bytes)}
}
function copyHash(path:string):string|null {
  if(!existsSync(path))return null
  const source=sourceCopy(path)
  return Buffer.isBuffer(source)?fingerprintOf(source):fingerprintOf(Buffer.from(JSON.stringify([...source].map(([name,bytes])=>[name,fingerprintOf(bytes)]))))
}

/** Exercise an item's installed actions on independent copies. Only the caller can store a pass. */
export async function checkItemExamples(schema: ExtensionDeclaration, codeFolder: string, connected: Record<string, ItemSourceBinding>, liveItem?: { root: string; itemId: string; folder?:string }) {
  const sources = Object.entries(schema.sources ?? {}).flatMap(([id,source])=>source.kind==='mcp'?[]:[{id,source}])
  const originals = sources.map(({id, source}) => {
    const binding = connected[id]
    if (!binding) throw new SourceError('source-missing', { key: 'sources:examples.chooseFile', params: { title: source.title } })
    return { id, source, binding, bytes:sourceCopy(binding.path),
      contract: source.kind==='document'||source.connector ? {} : JSON.parse(contractOnSheet(readFileSync(installedFile(codeFolder, source.contract), 'utf8'), binding)) }
  })
  for (const { source, contract, binding, bytes } of originals) {
    const work = newExampleScratch()
    try {
      const path = join(work, basename(binding.path))
      writeCopy(path, bytes)
      if(source.kind!=='spreadsheet'||source.connector){
        const engine=await openInstalledFile(codeFolder,source,{...binding,path})
        const original=copyHash(path)
        await engine.read(); await engine.check(); await engine.snapshot()
        if(copyHash(path)!==original) throw failure({ key: 'sources:examples.readChangedSample' })
        continue
      }
      const engine = openSpreadsheet(path, source, contract)
      const snapshot = await engine.snapshot()
      const rows = await engine.read()
      const problems = await engine.check()
      const read = new Map<string, number>()
      for (const row of rows) {
        const fields = JSON.stringify(row.fields)
        read.set(fields, (read.get(fields) ?? 0) + 1)
      }
      const flagged = new Map<string, Set<number>>()
      for (const problem of problems) {
        const id = key(problem.id)
        const positions = flagged.get(id) ?? new Set<number>()
        positions.add(problem.row)
        flagged.set(id, positions)
      }
      for (const encoded of Object.values(snapshot)) {
        const fields = JSON.parse(encoded)
        for (const record of Array.isArray(fields) ? fields : [fields]) {
          const serialized = JSON.stringify(record)
          const count = read.get(serialized) ?? 0
          if (count) read.set(serialized, count - 1)
          else {
            const positions = flagged.get(key(record[contract.identifier]))
            if (!positions?.size) throw failure({ key: 'sources:examples.rowMissing' })
            positions.delete(positions.values().next().value!)
          }
        }
      }
    } catch (error) {
      throw new SourceError('connector-untested', { key: 'sources:examples.readTestFailed', params: { title: source.title, reason: reasonOf(error) } })
    } finally { rmSync(work, { recursive: true, force: true }) }
  }
  // The files with their test rows in, by what makes them: examples that start alike share them.
  const seeded = new Map<string, Map<string, SourceCopy>>()
  for (const [name, action] of Object.entries(schema.actions ?? {})) for (const example of action.examples ?? []) {
    const work = newExampleScratch()
    try {
      const workspace = { workspaceRoot: work, scratchTrash:join(work,'trash'), itemFolder: join(work, 'item'), itemId: 'example', by: { kind: 'user' as const }, bindings: {} as Record<string, ItemSourceBinding & {tested: boolean}> }
      const engines: Record<string, ActionSource> = {}
      const before: Rows = {}
      const initial = new Map<string, string | null>()
      mkdirSync(workspace.itemFolder)
      mkdirSync(workspace.scratchTrash,{mode:0o700})
      const copies = new Map<string, string>()
      for (const { id, source, binding, bytes } of originals) {
        const canonical = realpathSync(binding.path)
        let path = copies.get(canonical)
        if (!path) {
          path = join(work,id,basename(binding.path))
          copies.set(canonical, path)
          mkdirSync(dirname(path))
          if (!(example.data === 'no-file' && source.starts === 'new-file')) writeCopy(path, bytes)
        }
        const replacement = example.replace?.[id] ?? example.replace?.[basename(binding.path)]
        if (replacement) {
          const fixtures = installedFile(codeFolder, 'test-files')
          const name = exampleFixtureName(replacement, candidate => existsSync(join(fixtures, candidate)))
          if (!name) throw failure({ key: 'sources:examples.replacementName' })
          const replacementCopy = sourceCopy(installedFile(fixtures, name))
          if ((source.kind === 'markdown-folder') !== (replacementCopy instanceof Map)) {
            throw failure({ key: 'sources:examples.fixtureKind' })
          }
          rmSync(path, { recursive: true, force: true })
          writeCopy(path, replacementCopy)
        }
        // A test file stands for the contract's own sheet, never the one the item switched to (REQ-031.9).
        workspace.bindings[id] = { ...binding, path, tested: true, access: source.access, ...(replacement && { sheet: undefined }) }
        initializeSideFile(work, workspace.itemId, schema, codeFolder, id, liveItem)
      }
      const seeds = example.data !== 'as-is' && example.data !== 'no-file'
      const start = JSON.stringify([example.replace ?? {}, example.today])
      const ready = seeds ? seeded.get(start) : undefined
      for (const [canonical, bytes] of ready ?? []) {
        rmSync(copies.get(canonical)!, { recursive: true, force: true })
        writeCopy(copies.get(canonical)!, bytes)
      }
      for (const { id, source } of originals) {
        const engine = await openInstalledFile(codeFolder,source,workspace.bindings[id],workspace.scratchTrash)
        engines[id] = engine
        const rowsFile = join('sources', id + '.test-rows.json')
        if (seeds && !ready && existsSync(join(codeFolder, rowsFile))) {
          const rows: Record<string, unknown>[] = JSON.parse(readFileSync(installedFile(codeFolder, rowsFile), 'utf8'))
          if (rows.length) {
            const prepared = await engine.prepare!(rows.map(fields => ({ op: 'add', fields })),{verify(){},plan:{},today:example.today??'2026-11-25'})
            try { await prepared.commit() } finally { prepared.discard() }
          }
        }
      }
      if (seeds && !ready) seeded.set(start, new Map([...copies].map(([canonical, path]) => [canonical, sourceCopy(path)])))
      const fixture=['test-records',join('sample','records')].find(name=>existsSync(join(codeFolder,name)))
      const ownSeed=fixture?installedFile(codeFolder,fixture):liveItem?.folder&&join(liveItem.folder,'records')
      if(ownSeed && existsSync(ownSeed))writeCopy(join(workspace.itemFolder,'records'),sourceCopy(ownSeed))
      const recordEngines=ownRecordSources(schema,workspace)
      Object.assign(engines,recordEngines)
      for(const [kind,engine] of Object.entries(recordEngines)){
        const file=join('sources',kind+'.test-rows.json')
        if(example.data!=='as-is' && example.data!=='no-file' && existsSync(join(codeFolder,file))){
          const rows=JSON.parse(readFileSync(installedFile(codeFolder,file),'utf8')) as Array<Record<string,unknown>>
          const steps=rows.map(row=>{const {id,body,...fields}=row;return {op:'add' as const,kind,id:typeof id==='string'?id:undefined,body:typeof body==='string'?body:undefined,fields}})
          if(steps.length) await engine.write!(steps,{verify(){},plan:{},today:example.today??'2026-11-25'})
        }
      }
      const expected = example.expect ?? 'ok'
      const side = openSideFiles(codeFolder, schema, workspace)
      for (const [id, binding] of Object.entries(side.workspace.bindings)) if (id.startsWith('$side:')) initial.set(binding.path, fingerprintOf(readFileSync(binding.path)))
      for (const [id, engine] of Object.entries(engines)) {
        const path = workspace.bindings[id]?.path ?? engine.spec().target!
        initial.set(path, copyHash(path))
        if (expected === 'ok' && existsSync(path)) before[id] = side.join(id, await engine.read())
      }
      const day = example.today ?? '2026-11-25'
      let got = 'ok'
      let result: unknown
      try {
        const reply = await workspaceAction({ schema, codeFolder, workspace, name, input: example.input,
          dryRun: false, describe: false, readOnly: false, ctx: { today: day, now: day + 'T12:00:00.000Z' } })
        result = reply.result
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error)) throw error
        got = String(error.code)
        if (got !== expected) throw error
      }
      if (got !== expected) throw failure({ key: 'sources:examples.expectedGot', params: { expected: String(expected), got: String(got) } })
      if (expected !== 'ok') {
        for (const [path, original] of initial) if (copyHash(path) !== original)
          throw failure({ key: 'sources:examples.failedActionChanged' })
      } else {
        const after: Rows = {}
        const problems: Problems = {}
        const fileValues:Record<string,Record<string,unknown>>={}
        for (const [id, engine] of Object.entries(engines)) {
          const rows = side.join(id, await engine.read())
          after[id] = rows
          if(engine.fileFields)fileValues[id]=await engine.fileFields()
          problems[id] = [...await engine.check(), ...side.problems(id, rows)]
        }
        const rules = installedRules(codeFolder, Object.keys(engines))
        if (rules) for (const problem of await rules(after as Parameters<typeof rules>[0])) problems[problem.source]!.push(problem)
        for (const step of example.then ?? []) assertOutcome(step, before, after, problems, result,fileValues)
      }
    } catch (error) {
      throw new SourceError('connector-untested', { key: 'sources:examples.exampleFailed', params: { action: name, meaning: example.meaning, reason: reasonOf(error) } })
    } finally { rmSync(work, { recursive: true, force: true }) }
  }
}
