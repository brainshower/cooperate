// How long the everyday path takes on large made-up sources: opening an item (its view and the
// panel's first read) in a fresh process, reading it again, one write and its undo, through the
// same code the app runs (workspace items, the action runner, the watcher). Run one case at a time
// by scripts/source-timings.mjs, never by `npm test`. Prints one table row; nothing is kept.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { declarationOf, NOTES_MANIFEST } from '../../../../shared/__fixtures__/declarations'
import { workspaceAction } from '../../../actions/workspaceAction'
import { stopSandboxes } from '../../../actions/extensionSandbox'
import { localItemFs } from '../../../extensionData/itemFs'
import { createWorkspaceItems } from '../../../extensionData/workspaceItems'
import type { KnownExtension } from '../../../extensionData/types'
import type { FileSourceDeclaration } from '../../../../shared/actionSchema'

type Kind = 'xlsx' | 'csv' | 'markdown'
interface Case { kind: Kind; rows: number }


const USER = { kind: 'user' } as const

async function makeSource(dir: string, { kind, rows }: Case) {
  if (kind === 'csv') {
    const path = join(dir, 'people.csv')
    const lines = ['ID,Name,Team']
    for (let i = 1; i <= rows; i++) lines.push(`r${i},Person ${i},Team ${i % 7}`)
    writeFileSync(path, lines.join('\r\n') + '\r\n')
    return path
  }
  if (kind === 'markdown') {
    const path = join(dir, 'notes')
    mkdirSync(path)
    for (let i = 1; i <= rows; i++) writeFileSync(join(path, `note-${i}.md`), `---\nid: r${i}\ntitle: Note ${i}\n---\nMade-up text for note ${i}.\n`)
    return path
  }
  const path = join(dir, 'people.xlsx')
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('List')
  sheet.addRow(['ID', 'Name', 'Team'])
  for (let i = 1; i <= rows; i++) sheet.addRow(['r' + i, 'Person ' + i, 'Team ' + (i % 7)])
  await book.xlsx.writeFile(path)
  return path
}

function declarationFor(kind: Kind): { source: FileSourceDeclaration; contract: Record<string, unknown> } {
  const base = { title: 'People', meaning: 'People', access: 'read-write' as const, contract: 'people.contract.json' }
  if (kind === 'markdown') return {
    source: { ...base, kind: 'markdown-folder' } as FileSourceDeclaration,
    contract: { identifier: 'id', fields: { id: { key: 'id', type: 'text' }, name: { key: 'title', type: 'text' } } },
  }
  const fields = { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' }, team: { column: 'Team', type: 'text' } }
  return kind === 'csv'
    ? { source: { ...base, kind: 'spreadsheet', formats: ['csv'] } as FileSourceDeclaration, contract: { format: 'csv', delimiter: ',', identifier: 'id', fields } }
    : { source: { ...base, kind: 'spreadsheet', formats: ['xlsx'] } as FileSourceDeclaration, contract: { sheet: 'List', headerRow: 1, identifier: 'id', fields } }
}

/** How long `work` took, and the longest stretch it held the event loop (a 1 ms timer's longest gap). */
async function timed<T>(work: () => Promise<T>): Promise<{ ms: number; blockedMs: number; value: T }> {
  let last = performance.now(), longest = 0
  const ticker = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }, 1)
  await new Promise(resolve => setTimeout(resolve, 5))
  last = performance.now()
  const start = last
  const value = await work()
  const ms = performance.now() - start
  // One more tick, so a stretch at the very end is counted.
  await new Promise(resolve => setTimeout(resolve, 5))
  clearInterval(ticker)
  return { ms, blockedMs: longest, value }
}

function extensionFor(dir: string, kind: Kind, path: string) {
  const code = join(dir, 'code')
  const { source, contract } = declarationFor(kind)
  const declaration = declarationOf(NOTES_MANIFEST)
  declaration.sources = { people: source }
  declaration.actions = { rename: { title: 'Rename', description: 'Rename a person', access: 'write', uses: ['people'],
    inputs: { id: { type: 'text', required: true, meaning: 'Who' }, name: { type: 'text', required: true, meaning: 'New name' } },
    returns: { type: 'record', of: 'people', meaning: 'The person' }, examples: [] } } as typeof declaration.actions
  const extension: KnownExtension = { id: declaration.id, name: declaration.name, version: 1, installed: true, serverBacked: false, declaration,
    readUpgradeSource: async () => null,
    readSourceContract: async () => JSON.stringify(contract), installedCodeFolder: async () => code }
  const catalogue = { get: (id: string) => id === extension.id ? extension : undefined, find: () => extension, list: () => [extension] }
  const items = createWorkspaceItems({ workspacePath: join(dir, 'workspace'), fs: localItemFs(), extensions: catalogue, logger: { warn: () => undefined, error: () => undefined },
    approvedSourcePaths: async () => [path], isOpen: () => true })
  return { code, contract, declaration, extension, items }
}

const sourcePath = (dir: string, kind: Kind) => join(dir, kind === 'csv' ? 'people.csv' : kind === 'markdown' ? 'notes' : 'people.xlsx')

/** The made-up source, an item connected to it: what the user has before opening CoOperate. */
async function setUp(dir: string, test: Case) {
  mkdirSync(join(dir, 'code')); mkdirSync(join(dir, 'workspace'))
  const path = await makeSource(dir, test)
  const { code, contract, extension, items } = extensionFor(dir, test.kind, path)
  writeFileSync(join(code, 'people.contract.json'), JSON.stringify(contract))
  writeFileSync(join(code, 'actions.mjs'), `export default {
    async rename({ id, name }, { people }) { await people.read(); return { plan: { people: [{ op: 'set', id, fields: { name } }] }, result: { id } } },
  }`)
  await items.load()
  const made = await items.run(USER, 'new', { extension: extension.id, name: 'People' }) as { item: { id: string } }
  await items.connectSource(made.item.id, 'people', path, 'read-write')
  writeFileSync(join(dir, 'item.txt'), made.item.id)
  await items.close()
}

/** In a fresh process, as after starting CoOperate: open the item, read it again, write, undo. */
async function measure(dir: string, test: Case) {
  const path = sourcePath(dir, test.kind)
  const { code, declaration, extension, items } = extensionFor(dir, test.kind, path)
  const workspaceRoot = join(dir, 'workspace')
  const itemId = readFileSync(join(dir, 'item.txt'), 'utf8')
  // Loading the workspace starts watching the item's source, which reads it.
  const load = await timed(async () => { await items.load(); await items.sourceRows(itemId) })
  try {
    const act = async (name: string, input: Record<string, unknown>) => {
      const context = await items.sourceContext(itemId)
      const workspace = { workspaceRoot, itemId, itemKind: context.file.kind, itemFolder: context.folder, by: { kind: 'user' as const, through: extension.id },
        bindings: context.bindings, sourceWritten: (entryId: string) => items.observeSourceWrite(entryId),
        trackRecordWrite: (file: string, fingerprint: string | null) => items.trackRecordWrite(file, fingerprint), withItemLock: <T>(work: () => Promise<T>) => items.withItemLock(itemId, work) }
      return workspaceAction({ schema: declaration, codeFolder: code, workspace, name, input, describe: false, readOnly: false, dryRun: false })
    }
    // What a panel does: the item's view (with its source rows), then the sources' rows.
    const open = () => timed(async () => { await items.view(itemId); return act('refresh', {}) })
    const first = await open()
    const again = await open()
    // A write as the panel sees it: the action, then the read the panel is sent afterwards.
    const write = await timed(async () => { const reply = await act('rename', { id: 'r' + Math.ceil(test.rows / 2), name: 'Renamed' }); await act('refresh', {}); return reply })
    const undo = await timed(async () => { await act('undo', { change: write.value.change }); return act('refresh', {}) })
    const cell = (t: { ms: number; blockedMs: number }) => `${Math.round(t.ms)} (${Math.round(t.blockedMs)})`.padEnd(20)
    // What this process still holds once it is done, after a collection when one can be asked for.
    ;(globalThis as { gc?: () => void }).gc?.()
    const heap = Math.round(process.memoryUsage().heapUsed / 1e6)
    console.log(`${test.kind} ${test.rows.toLocaleString('en')}`.padEnd(16) + cell(load) + cell(first) + cell(again) + cell(write) + cell(undo) + heap)
  } finally {
    await items.close()
    stopSandboxes()
  }
}

// The parse and write workers as the app runs them, when this build of the timings has them
// (parseWorker.ts, writeWorker.ts).
const parseJobs = await import('../../parseWorker').catch(() => undefined)
parseJobs?.useParseWorker(process.env.SOURCE_TIMINGS_WORKER ?? null)
const writeJobs = await import('../../writeWorker').catch(() => undefined)
writeJobs?.useWriteWorker(process.env.SOURCE_TIMINGS_WRITE_WORKER ?? null)
const [step, name, dir] = process.argv.slice(2)
const [kind, rows] = name.split('-')
const test = { kind: kind as Kind, rows: Number(rows) }
if (step === 'set-up') await setUp(dir, test)
else await measure(dir, test)
