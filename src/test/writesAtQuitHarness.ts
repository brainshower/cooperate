// The set-up the quit tests share (src/main/sources/writesAtQuit*.test.ts): the write worker with
// its test faults and a stand-in main process to kill, both built as the app builds them, and a
// made-up notebook over a Markdown folder, fresh for each test.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { stopSandboxes } from '../main/actions/extensionSandbox'
import { workspaceAction } from '../main/actions/workspaceAction'
import { forgetParsedSources } from '../main/sources/parsedSources'
import { useWriteWorker } from '../main/sources/writeWorker'
import { resetSourceWritesForTests } from '../main/sources/writesAtQuit'
import { BRAND } from '../shared/brand'

// What a write asked for during the quit says, in its own words (Matt, 2026-11-27).
export const refusedAtQuit = { code: 'quitting', message: `${BRAND.name} is quitting, so this change wasn't made.` }
const ctx = { today: '2026-11-27', now: '2026-11-27T12:00:00Z' }
const contract = { identifier: 'id', fields: { id: { key: 'id', type: 'text' }, title: { key: 'title', type: 'text' } } }
const page = (n: number, title = `Note ${n}`) => `---\nid: n${n}\ntitle: ${title}\n---\nMade-up text ${n}.\n`
const text = { type: 'text' }
const schema = {
  id: 'notebook',
  sources: { notes: { title: 'Notes', meaning: 'Notes', kind: 'markdown-folder', access: 'read-write', contract: 'notes.json' } },
  actions: { retitle: { uses: ['notes'], access: 'write', inputs: { a: text, b: text } } },
}
export const copiesBeside = (folder: string) => readdirSync(folder).filter(name => name.startsWith('.') && /[0-9a-f]{8}-/.test(name))
export async function until(done: () => boolean, ms = 20_000) {
  const end = Date.now() + ms
  while (!done()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 10)) }
}

/** Registers the hooks; `paths()` gives this test's folders once its `beforeEach` has run. */
export function writesAtQuitHarness() {
  let bundle = '', root = '', notes = ''
  const worker = () => join(bundle, 'worker.cjs')
  const marker = () => join(root, 'fault-fired')
  const workspace = () => ({ workspaceRoot: root, itemId: 'item', itemFolder: join(root, 'item'), by: { kind: 'user' as const, through: 'notebook' },
    bindings: { notes: { entryId: 'notes1', path: notes, folder: true, access: 'read-write' as const, tested: true } } })
  const options = (name: string, input: Record<string, unknown>) => ({ schema: schema as never, codeFolder: root, workspace: workspace(), name, input, readOnly: false, ctx })
  beforeAll(() => {
    // Built as the app builds them, under node_modules so their imports resolve: the worker with
    // its test faults, and a stand-in main process to kill.
    const cache = resolve('node_modules/.cache')
    mkdirSync(cache, { recursive: true })
    bundle = mkdtempSync(join(cache, 'writes-at-quit-'))
    for (const [entry, file] of [['src/test/sourceWriteWorkerFaults.ts', worker()], ['src/test/sourceWriteKilled.ts', join(bundle, 'killed.cjs')]]) buildSync({
      entryPoints: [resolve(entry)], outfile: file, bundle: true, packages: 'external', platform: 'node', format: 'cjs', logLevel: 'error',
      define: { __dirname: JSON.stringify(resolve('src/main/sources')) },
      alias: { 'electron-log/main': resolve('src/test/electronLogStub.ts'), 'electron-log': resolve('src/test/electronLogStub.ts') } })
  })
  afterAll(() => { useWriteWorker(undefined); stopSandboxes(); rmSync(bundle, { recursive: true, force: true }) })
  beforeEach(() => {
    forgetParsedSources()
    useWriteWorker(worker())
    root = realpathSync(mkdtempSync(join(tmpdir(), 'writes-at-quit-')))
    notes = join(root, 'notes')
    mkdirSync(notes)
    for (const n of [1, 2, 3]) writeFileSync(join(notes, `note-${n}.md`), page(n))
    writeFileSync(join(root, 'notes.json'), JSON.stringify(contract))
    writeFileSync(join(root, 'actions.mjs'), `export default {
    async retitle({ a, b }) { return { plan: { notes: [{ op: 'set', id: 'n1', fields: { title: a } }, { op: 'set', id: 'n2', fields: { title: b } }] } } },
  }`)
  })
  afterEach(() => {
    resetSourceWritesForTests()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    paths: () => ({ root, notes, bundle }),
    worker, marker, workspace, options,
    act: (name: string, input: Record<string, unknown>) => workspaceAction(options(name, input)),
    /** The worker stalls for `ms` just after it swaps in the first page. */
    stallAfterFirstSwap: (ms: number) => ({ fault: { at: 'stall-after-swap', file: join(notes, 'note-1.md'), ms, marker: marker() } }),
    titles: () => [1, 2, 3].map(n => /title: (.*)/.exec(readFileSync(join(notes, `note-${n}.md`), 'utf8'))![1]),
  }
}
