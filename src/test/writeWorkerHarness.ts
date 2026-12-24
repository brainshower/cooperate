// The set-up the write worker's tests share (src/main/sources/writeWorker*.test.ts): the worker
// built as the app builds it, with its test faults, and a made-up CRM with two CSV sources and a
// Markdown folder, fresh for each test.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { stopSandboxes } from '../main/actions/extensionSandbox'
import { workspaceAction } from '../main/actions/workspaceAction'
import { forgetParsedSources } from '../main/sources/parsedSources'
import { useWriteWorker } from '../main/sources/writeWorker'

export const ctx = { today: '2026-11-27', now: '2026-11-27T12:00:00Z' }
export const csvContract = { format: 'csv', identifier: 'id', fields: { id: { column: 'Id', type: 'text' }, name: { column: 'Name', type: 'text', required: true } } }
export const notesContract = { identifier: 'id', fields: { id: { key: 'id', type: 'text' }, title: { key: 'title', type: 'text' } } }
export const PEOPLE = 'Id,Name\r\none,First\r\ntwo,Second\r\n'
const page = (n: number, title = `Note ${n}`) => `---\nid: n${n}\ntitle: ${title}\n---\nMade-up text ${n}.\n`
export const csvSource = (title: string, contract: string) => ({ title, meaning: title, kind: 'spreadsheet', formats: ['csv'], access: 'read-write', contract })
const text = { type: 'text' }
export const schema = {
  id: 'crm',
  sources: { people: csvSource('People', 'people.json'), places: csvSource('Places', 'people.json'),
    notes: { title: 'Notes', meaning: 'Notes', kind: 'markdown-folder', access: 'read-write', contract: 'notes.json' } },
  actions: {
    rename: { uses: ['people'], access: 'write', inputs: { id: text, name: text } },
    append: { uses: ['people'], access: 'write', inputs: { letter: text } },
    renamePlace: { uses: ['places'], access: 'write', inputs: { id: text, name: text } },
    retitle: { uses: ['notes'], access: 'write', inputs: { a: text, b: text } },
  },
}
type Fault = { at: 'before-swap' | 'after-swap' | 'stall-after-swap'; file: string; ms?: number }
/** Copies the worker left beside a source: none, once a write is over. */
export const copiesBeside = (folder: string) => readdirSync(folder).filter(name => name.startsWith('.') && /[0-9a-f]{8}-/.test(name))
export async function until(done: () => boolean, ms = 20_000) {
  const end = Date.now() + ms
  while (!done()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 10)) }
}

/** Registers the hooks; `paths()` gives this test's files once its `beforeEach` has run. */
export function writeWorkerHarness() {
  let bundle = '', root = '', people = '', places = '', notes = ''
  const worker = () => join(bundle, 'worker.cjs')
  const workspace = () => ({ workspaceRoot: root, itemId: 'item', itemFolder: join(root, 'item'), by: { kind: 'user' as const, through: 'crm' },
    bindings: { people: { entryId: 'people1', path: people, access: 'read-write' as const, tested: true },
      places: { entryId: 'places1', path: places, access: 'read-write' as const, tested: true },
      notes: { entryId: 'notes1', path: notes, folder: true, access: 'read-write' as const, tested: true } } })
  beforeAll(() => {
    // Built as the app builds it, under node_modules so its imports resolve; with its test faults.
    const cache = resolve('node_modules/.cache')
    mkdirSync(cache, { recursive: true })
    bundle = mkdtempSync(join(cache, 'write-worker-'))
    buildSync({ entryPoints: [resolve('src/test/sourceWriteWorkerFaults.ts')], outfile: worker(), bundle: true, packages: 'external',
      platform: 'node', format: 'cjs', logLevel: 'error', define: { __dirname: JSON.stringify(resolve('src/main/sources')) },
      alias: { 'electron-log/main': resolve('src/test/electronLogStub.ts'), 'electron-log': resolve('src/test/electronLogStub.ts') } })
  })
  afterAll(() => { useWriteWorker(undefined); stopSandboxes(); rmSync(bundle, { recursive: true, force: true }) })
  beforeEach(() => {
    forgetParsedSources()
    useWriteWorker(worker())
    root = realpathSync(mkdtempSync(join(tmpdir(), 'write-worker-')))
    people = join(root, 'people.csv'); places = join(root, 'places.csv'); notes = join(root, 'notes')
    writeFileSync(people, PEOPLE)
    writeFileSync(places, 'Id,Name\r\nhere,Home\r\n')
    mkdirSync(notes)
    for (const n of [1, 2, 3]) writeFileSync(join(notes, `note-${n}.md`), page(n))
    writeFileSync(join(root, 'people.json'), JSON.stringify(csvContract))
    writeFileSync(join(root, 'notes.json'), JSON.stringify(notesContract))
    writeFileSync(join(root, 'actions.mjs'), `export default {
    async rename({ id, name }) { return { plan: { people: [{ op: 'set', id, fields: { name } }] } } },
    async append({ letter }, { people }) {
      const one = (await people.read()).find(row => row.id === 'one')
      return { plan: { people: [{ op: 'set', id: 'one', fields: { name: one.fields.name + letter } }] } }
    },
    async renamePlace({ id, name }) { return { plan: { places: [{ op: 'set', id, fields: { name } }] } } },
    async retitle({ a, b }) { return { plan: { notes: [{ op: 'set', id: 'n1', fields: { title: a } }, { op: 'set', id: 'n2', fields: { title: b } }] } } },
  }`)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  return {
    paths: () => ({ root, people, places, notes }),
    workspace,
    act: (name: string, input: Record<string, unknown>, more: Record<string, unknown> = {}) =>
      workspaceAction({ schema: schema as never, codeFolder: root, workspace: workspace(), name, input, readOnly: false, ctx, ...more }),
    useFaultyWorker: (fault: Fault, callMs?: number) => useWriteWorker(worker(), { callMs, workerData: { fault: { ...fault, marker: join(root, 'fault-fired') } } }),
    fired: () => existsSync(join(root, 'fault-fired')),
  }
}
