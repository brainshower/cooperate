// Test Plan: extension-sources §4.7.4
import fs from 'node:fs/promises'
import { afterEach, expect, vi, test } from 'vitest'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { workspaceAction } from '../actions/workspaceAction'
import { closeWorkspaces, knownExtension, newBoard, openWorkspace } from './testWorkspace'

// Each run of the one-time proof, by the file it was given.
const proofs = vi.hoisted(() => ({ files: [] as string[] }))
vi.mock(import('../sources/customProof'), async importOriginal => {
  const actual = await importOriginal<typeof import('../sources/customProof')>()
  return { ...actual, proveConnector: vi.fn(async (...args: Parameters<typeof actual.proveConnector>) => {
    proofs.files.push(args[2])
    return actual.proveConnector(...args)
  }) }
})
afterEach(async () => { proofs.files.length = 0; await closeWorkspaces() })

const CONNECTOR = `const text = bytes => new TextDecoder().decode(bytes)
export function read(bytes) { return JSON.parse(text(bytes)) }
export function write(bytes, steps) {
  if (!steps.length) return bytes
  const rows = JSON.parse(text(bytes))
  for (const step of steps) {
    if (step.op === 'remove') rows.splice(rows.findIndex(r => r.id === step.id), 1)
    else if (step.op === 'add') rows.push({ id: step.fields.id, fields: step.fields })
    else rows.find(r => r.id === step.id).fields = step.fields
  }
  return new TextEncoder().encode(JSON.stringify(rows, null, 1) + '\\n')
}`
const books = (title: string) => JSON.stringify([{ id: 'one', fields: { title, year: 2001 } }, { id: 'two', fields: { title: 'Second', year: 2002 } }], null, 1) + '\n'

async function fixture() {
  const extension = knownExtension(NOTES_MANIFEST)
  extension.declaration.sources = { books: { kind: 'records-file', title: 'Books', meaning: 'Books read', formats: ['json'], access: 'read-write', contract: 'contract.json', connector: 'books.mjs' } }
  extension.declaration.customSources = { books: 'books.json' }
  extension.declaration.actions = { retitle: { title: 'Retitle', description: 'Retitle the first book', access: 'write', uses: ['books'], returns: { type: 'none' } } } as never
  extension.readSourceContract = async () => '{}'
  const approved: string[] = []
  const w = await openWorkspace([extension], { approvedSourcePaths: async () => [...approved] })
  extension.installedCodeFolder = async () => w.dir
  await fs.writeFile(w.path('contract.json'), '{}')
  await fs.writeFile(w.path('books.mjs'), CONNECTOR)
  await fs.writeFile(w.path('actions.mjs'), `export default { retitle(input) { return { plan: { books: [{ op: 'set', id: 'one', fields: { title: input.title ?? 'After', year: 2001 } }] } } } }`)
  const id = await newBoard(w)
  const file = w.path('books.json')
  await fs.writeFile(file, books('Before'))
  approved.push(file)
  const write = async () => {
    const { folder, bindings } = await w.items.sourceContext(id)
    return workspaceAction({ schema: extension.declaration, codeFolder: w.dir, name: 'retitle', input: {}, readOnly: false,
      workspace: { workspaceRoot: w.dir, itemId: id, itemFolder: folder, by: { kind: 'user' }, bindings } })
  }
  return { w, extension, id, file, approved, write }
}

test('T-U-151 the proof runs once: a second write doesn\'t rerun it; a new version, or connecting a different file, does', async () => {
  const { w, extension, id, file, approved, write } = await fixture()
  await w.items.connectSource(id, 'books', file, 'read-write')
  expect(proofs.files).toStrictEqual([file])
  expect((await w.items.sourceContext(id)).bindings.books?.tested).toBe(true)

  await write()
  await write()
  expect(JSON.parse(await fs.readFile(file, 'utf8'))[0].fields.title).toBe('After')
  expect(proofs.files).toStrictEqual([file])
  await w.reopen()
  expect(proofs.files).toStrictEqual([file])

  extension.version++
  await w.items.upgradeExtension(extension.id)
  expect(proofs.files).toStrictEqual([file, file])
  expect((await w.items.sourceContext(id)).bindings.books?.tested).toBe(true)

  const other = w.path('other-books.json')
  await fs.writeFile(other, books('Elsewhere'))
  approved.push(other)
  await w.items.connectSource(id, 'books', other, 'read-write')
  expect(proofs.files).toStrictEqual([file, file, other])
})

test('T-U-151 until the proof passes, writes are refused connector-untested and reads go on', async () => {
  const { w, id, file, write } = await fixture()
  // A writer that changes a byte in its no-change round trip.
  await fs.writeFile(w.path('books.mjs'), CONNECTOR.replace('if (!steps.length) return bytes', 'if (!steps.length) return new Uint8Array(bytes.byteLength + 1)'))
  await expect(w.items.connectSource(id, 'books', file, 'read-write')).rejects.toMatchObject({ code: 'connector-untested' })
  expect((await w.items.sourceContext(id)).bindings.books).toMatchObject({ path: file, tested: false })
  await expect(write()).rejects.toMatchObject({ code: 'connector-untested' })
  await expect(fs.readFile(file, 'utf8')).resolves.toBe(books('Before'))
  expect((await w.items.sourceRows(id))[0]).toMatchObject({ state: 'connected' })
})
