import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { sourceFileExtensions } from '../../shared/sourceFileExtensions'
import { basename, extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import type { ActionDeclaration, FileSourceDeclaration } from '../../shared/actionSchema'
import { englishT } from '../../shared/i18n'
import { runAction, type ActionStep, type RunnableExtension } from '../actions/runner'
import { installedFilePath } from '../extensions/installedFile'
import { customConnector, customRoundTrip, encoded, fileHookKind, installedContract } from './engines/customConnector'
import { SourceError } from './fileSafety'

type Fields = Record<string, unknown>
type Row = { id: string | number | null; fields: Fields }
type Mistake = 'extraByte' | 'truncated' | 'changedValue' | 'droppedRecord' | 'reorderedField'
const TEST_DAY = '2026-11-25'
const mistake = (name: Mistake) => englishT(`sources:customProof.mistakes.${name}`)
const untested = (key: 'byteCheckMissed' | 'checkMissed' | 'probeFailed' | 'notPlanted' | 'needsRecords', params: Record<string, string>) =>
  new SourceError('connector-untested', { key: `sources:customProof.${key}`, params })
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)

/** The made-up rows the extension ships for this source, added to a copy with too few records to test. */
function testRows(folder: string, sourceId: string | undefined): Fields[] {
  const relative = sourceId && join('sources', sourceId + '.test-rows.json')
  const path = relative && existsSync(join(folder, relative)) ? installedFilePath(folder, relative) : null
  return path ? JSON.parse(readFileSync(path, 'utf8')) as Fields[] : []
}

/** Two records that differ in a field: one the probe change names, one it must leave alone. */
function pickPair(rows: Row[]) {
  const named = rows.filter((row): row is Row & { id: string | number } => typeof row.id === 'string' || typeof row.id === 'number')
  for (const a of named) for (const b of named) {
    if (a === b) continue
    const field = Object.keys(b.fields).find(name => Object.hasOwn(a.fields, name) && JSON.stringify(a.fields[name]) !== JSON.stringify(b.fields[name]))
    if (field) return { a, b, field }
  }
}

/**
 * A custom connector's one-time proof, on a temporary copy of `file`: the user's connected file,
 * or the extension's own test file at install. It must pass before the connector may write
 * (REQ-023 criterion 2), beside the action examples, which run in the same pass (checkItemExamples):
 *  1. a round trip: read and written back with no change, compared byte for byte by CoOperate;
 *  2. a sabotage run: mistakes planted in the connector's output, each of which CoOperate's own
 *     checks must catch. An extra byte and truncated output in the round trip; in a real change,
 *     a changed value in a record it wasn't asked to change, a dropped record, a reordered field
 *     and truncated output, each through the same check as a real write (the runner's).
 */
export async function proveConnector(folder: string, source: FileSourceDeclaration, file: string, sourceId?: string) {
  const contract = installedContract(folder, source)
  const scratch = await mkdtemp(join(tmpdir(), 'source-proof-'))
  try {
    const copy = join(scratch, basename(file))
    await copyFile(file, copy)
    await customRoundTrip(folder, source, copy, contract)
    const original = await readFile(copy)
    const plantedInRoundTrip: Array<[Mistake, (out: Buffer) => Buffer]> = [
      ['extraByte', out => Buffer.concat([out, Buffer.of(0)])],
      ['truncated', out => out.subarray(0, Math.floor(out.length / 2))],
    ]
    for (const [name, plant] of plantedInRoundTrip) {
      let caught = false
      try { await customRoundTrip(folder, source, copy, contract, plant) }
      catch (error) { caught = error instanceof SourceError && error.code === 'connector-untested' }
      if (!caught || !original.equals(await readFile(copy))) throw untested('byteCheckMissed', { mistake: mistake(name) })
    }

    const open = (tamper?: (out: Buffer, input: Buffer) => Promise<Buffer>) => customConnector(folder, source, copy, contract, tamper)
    let rows = await open().read() as Row[]
    const seed = testRows(folder, sourceId)
    if (!pickPair(rows) && seed.length) {
      const prepared = await open().prepare!(seed.map((fields): ActionStep => ({ op: 'add', ...(typeof fields.id === 'string' || typeof fields.id === 'number') && contract.identifier === undefined && { id: fields.id }, fields })), { verify() {}, plan: {}, today: TEST_DAY })
      try { await prepared.commit() } finally { await prepared.discard() }
      rows = await open().read() as Row[]
    }
    const pair = pickPair(rows)
    if (!pair) throw untested('needsRecords', { id: sourceId ?? source.title })
    const { a, b, field } = pair
    // The probe: a change to one record that leaves its values as they are. Each planted mistake
    // goes into the output of this same change, and the real write check must refuse it.
    const probe: ActionStep[] = [{ op: 'set', id: a.id, fields: { ...a.fields } }]
    const id = sourceId ?? 'source'
    const ext: RunnableExtension = {
      isolated: true,
      schema: { id: 'connector-proof', actions: { probe: { title: source.title, description: source.meaning, access: 'write', uses: [id] } as unknown as ActionDeclaration } },
      code: { probe: () => ({ plan: { [id]: probe.map(step => ({ ...step, fields: { ...step.fields } })) } }) },
    }
    const check = (tamper?: (out: Buffer, input: Buffer) => Promise<Buffer>) =>
      runAction(ext, 'probe', {}, { [id]: open(tamper) }, { dryRun: true, ctx: { today: TEST_DAY, now: TEST_DAY + 'T12:00:00.000Z' } })
    const before = await readFile(copy)
    try { await check() } catch (error) { throw untested('probeFailed', { record: String(a.id), reason: reason(error) }) }

    const planted: Array<[Mistake, ActionStep | 'truncate', boolean]> = [
      ['changedValue', { op: 'set', id: b.id, fields: { ...b.fields, [field]: a.fields[field] } }, true],
      ['droppedRecord', { op: 'remove', id: b.id }, true],
      // A connector that keeps its own field order can't make this mistake, so it's skipped then.
      ['reorderedField', { op: 'set', id: b.id, fields: Object.fromEntries(Object.entries(b.fields).reverse()) }, false],
      ['truncated', 'truncate', true],
    ]
    for (const [name, extra, required] of planted) {
      let applied = true, notPlanted: SourceError | undefined
      const tamper = async (out: Buffer, input: Buffer) => {
        if (extra === 'truncate') return out.subarray(0, Math.floor(out.length / 2))
        let wrong: Buffer | undefined
        try { wrong = await encoded(folder, source.connector!, contract, [...probe, extra], TEST_DAY, input) }
        catch (error) { if (required) notPlanted = untested('notPlanted', { mistake: mistake(name), reason: reason(error) }) }
        if (!notPlanted && wrong?.equals(out) && required) notPlanted = untested('notPlanted', { mistake: mistake(name), reason: englishT('sources:customProof.sameOutput') })
        if (notPlanted) throw notPlanted
        if (!wrong || wrong.equals(out)) { applied = false; return out }
        return wrong
      }
      let caught = false
      try { await check(tamper) } catch { caught = true }
      if (notPlanted) throw notPlanted
      if (!before.equals(await readFile(copy)) || applied && !caught) throw untested('checkMissed', { mistake: mistake(name) })
    }
  } finally { await rm(scratch, { recursive: true, force: true }) }
}

/** At install there's no user file yet: the same proof runs on the extension's own test file. */
export async function proveCustomSources(folder: string, declaration: ExtensionDeclaration, entryPath: (relative: string) => string) {
  const custom: Record<string, string> = Object.create(null)
  for (const [id, source] of Object.entries(declaration.sources ?? {})) {
    if (source.kind === 'mcp' || !source.connector || await fileHookKind(folder, source.connector) === 'rules') continue
    if (source.kind !== 'records-file' && source.kind !== 'spreadsheet') throw new SourceError('connector-untested', { key: 'sources:customProof.needsFileSource' })
    const fixtures = await readdir(entryPath('test-files'), { withFileTypes: true })
    const formats = sourceFileExtensions(source.kind, source.formats)
    const candidates = fixtures.filter(f => f.isFile() && formats.includes(extname(f.name).slice(1).toLowerCase()))
    const fixture = candidates.find(f => f.name.slice(0, -extname(f.name).length) === id) ?? (candidates.length === 1 ? candidates[0] : undefined)
    if (!fixture) throw new SourceError('connector-untested', { key: 'sources:customProof.includeFile', params: { id } })
    await proveConnector(folder, source, entryPath('test-files/' + fixture.name), id)
    custom[id] = fixture.name
  }
  return custom
}
