// A newer look-alike sheet in a connected workbook (REQ-031.9): the change notice first, then,
// after the user's Refresh, the offer; asked once per sheet; never switched by itself; Switch runs
// the extension's tests on the new sheet first. Made-up workbooks only.
// Test Plan: extension-sources §4.6.1
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { afterEach, expect, vi, test } from 'vitest'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { englishT } from '../../shared/i18n'
import { messageWords, type SourceMessage } from '../../shared/extensionData'
import { SourceRegistry } from './registry'
import { fingerprintOf } from './fileSafety'
import { addNote, closeWorkspaces, knownExtension, newBoard, openWorkspace } from '../extensionData/testWorkspace'

// The full library, untyped: the app's own declaration covers only what the engine uses.
const XlsxPopulate = createRequire(import.meta.url)('xlsx-populate')

afterEach(closeWorkspaces)
// Each waits for the watcher to see an outside save.
vi.setConfig({ testTimeout: 20_000 })

const HEAD = ['Email', 'Name']
const NOV = 'Contacts Nov 2026', DEC = 'Contacts Dec 2026'
const CONTRACT = { format: 'xlsx', sheet: NOV, headerRow: 1, identifier: 'email',
  fields: { email: { column: 'Email', type: 'text' }, name: { column: 'Name', type: 'text', required: true } } }
// Its examples are its tests: there is one contact, and a contact can be added.
const ACTIONS = `export default {
  async count(_, { people }) { return { result: { count: (await people.read()).length } } },
  async add({ email, name }) { return { plan: { people: [{ op: 'add', fields: { email, name } }] } } },
}`

async function fixture() {
  const extension = knownExtension(NOTES_MANIFEST)
  extension.declaration.sources = { people: { title: 'Contacts', meaning: 'the people we work with', kind: 'spreadsheet', formats: ['xlsx'], access: 'read-write', contract: 'people.contract.json' } }
  extension.declaration.actions = {
    count: { title: 'Count', description: 'Counts the contacts', access: 'read', uses: ['people'], returns: { type: 'nothing', meaning: 'How many' },
      examples: [{ meaning: 'Counts the one contact', input: {}, data: 'as-is', then: [{ value: { count: 1 } }] }] },
    add: { title: 'Add', description: 'Adds a contact', access: 'write', uses: ['people'], returns: { type: 'nothing', meaning: 'Added' },
      inputs: { email: { type: 'text', meaning: 'Their email' }, name: { type: 'text', meaning: 'Their name' } },
      examples: [{ meaning: 'Adds a contact', input: { email: 'zed@example.test', name: 'Zed Invented' }, then: [{ added: { name: 'Zed Invented' } }] }] },
  } as never
  const approved: string[] = []
  const w = await openWorkspace([extension], { approvedSourcePaths: async () => [...approved], isOpen: () => true })
  extension.installedCodeFolder = async () => w.dir
  extension.readSourceContract = async () => fs.readFile(w.path('people.contract.json'), 'utf8')
  await fs.writeFile(w.path('people.contract.json'), JSON.stringify(CONTRACT))
  await fs.writeFile(w.path('actions.mjs'), ACTIONS)
  const file = w.path('contacts.xlsx')
  const wb = await XlsxPopulate.fromBlankAsync()
  wb.sheet(0).name(NOV).cell('A1').value([HEAD, ['ana@example.test', 'Ana Sample']])
  // A copy the user had before connecting: chosen against at setup, never offered (REQ-007.8).
  wb.addSheet('Contacts (old)').cell('A1').value([HEAD])
  wb.addSheet('Companies').cell('A1').value([['Name', 'Country']])
  await wb.toFileAsync(file)
  approved.push(file)
  const id = await newBoard(w)
  await w.items.connectSource(id, 'people', file, 'read-write')
  const row = async () => (await w.items.sourceRows(id))[0]!
  /** Sheets added from outside, as Excel saves them; waits for the change notice. */
  const addSheets = async (sheets: Record<string, unknown[][]>, notice = true) => {
    for (const [name, rows] of Object.entries(sheets)) wb.addSheet(name).cell('A1').value(rows)
    await wb.toFileAsync(file)
    const saved = fingerprintOf(await fs.readFile(file))
    await vi.waitFor(() => expect(new SourceRegistry(w.dir).list()[0]!.fingerprint).toBe(saved), { timeout: 5000 })
    if (notice) await vi.waitFor(async () => expect((await row()).outsideChange).toBe(true), { timeout: 5000 })
  }
  /** The user's Refresh: the notice goes, then look-alike sheets are looked for. */
  const refresh = async () => { w.items.clearSourceNotice(id); await w.items.offerLookAlikeSheets(id) }
  const people = async () => (await w.items.sourceContext(id)).bindings.people!
  return { w, id, file, row, addSheets, refresh, people }
}

test('T-U-158 a sheet added with the same headings in the same order is offered after the change notice and the Refresh, once, and never switched to by itself', async () => {
  const { w, id, file, row, addSheets, refresh, people } = await fixture()
  await addSheets({ [DEC]: [HEAD, ['bo@example.test', 'Bo Invented']], Reordered: [['Name', 'Email']], Wider: [['Email', 'Name', 'Phone']] })
  // The change notice comes first, on its own.
  expect((await row()).lookAlike).toBeUndefined()
  await refresh()
  await expect(row()).resolves.toMatchObject({ outsideChange: undefined, lookAlike: { sheet: DEC, current: NOV, sheets: [NOV, 'Contacts (old)', DEC] } })
  await expect(people()).resolves.not.toHaveProperty('sheet')
  // Asked once: a later Refresh, and a restart, still show the one offer, and Keep ends it for good.
  await refresh()
  await w.reopen({ approvedSourcePaths: async () => [file] })
  expect((await row()).lookAlike).toMatchObject({ sheet: DEC })
  await w.items.keepSheet(id, 'people', DEC)
  await refresh()
  expect((await row()).lookAlike).toBeUndefined()
  await expect(people()).resolves.not.toHaveProperty('sheet')
  await expect(w.items.keepSheet(id, 'people', DEC)).rejects.toMatchObject({ code: 'bad-args' })
})

test('T-U-158 a sheet with other headings, the same in another order, or one there when the workbook was connected is not offered', async () => {
  const { row, addSheets, refresh } = await fixture()
  // Not the kind of change the item shows: no change notice either.
  await addSheets({ Reordered: [['Name', 'Email']], Wider: [['Email', 'Name', 'Phone']] }, false)
  expect((await row()).outsideChange).toBeUndefined()
  await refresh()
  expect((await row()).lookAlike).toBeUndefined()
})

test('T-U-159 Switch to it runs the tests on the new sheet before anything is written, then reads and writes that sheet only and keeps the item\'s own data', async () => {
  const { w, id, file, row, addSheets, refresh, people } = await fixture()
  const note = await addNote(w, id, 'Call Ana back')
  await addSheets({ [DEC]: [HEAD, ['bo@example.test', 'Bo Invented']] })
  await refresh()
  const bytes = await fs.readFile(file)
  await w.items.switchToLookAlikeSheet(id, 'people', DEC)
  await expect(fs.readFile(file)).resolves.toStrictEqual(bytes)
  await expect(people()).resolves.toMatchObject({ sheet: DEC, tested: true })
  expect((await row()).lookAlike).toBeUndefined()
  // The item reads and writes the new sheet; the sheet it used before is left as it was.
  const { workspaceAction } = await import('../actions/workspaceAction')
  const context = await w.items.sourceContext(id)
  const run = (name: string, input: Record<string, unknown>) => workspaceAction({ schema: w.extensions.get('notes-fixture')!.declaration, codeFolder: w.dir, name, input, readOnly: false,
    workspace: { workspaceRoot: w.dir, itemId: id, itemFolder: context.folder, by: { kind: 'user' }, bindings: context.bindings } })
  await run('add', { email: 'cy@example.test', name: 'Cy Invented' })
  const book = await XlsxPopulate.fromFileAsync(file)
  expect(book.sheet(DEC).range('A1:B3').value()).toStrictEqual([HEAD, ['bo@example.test', 'Bo Invented'], ['cy@example.test', 'Cy Invented']])
  expect(book.sheet(NOV).usedRange()!.value()).toStrictEqual([HEAD, ['ana@example.test', 'Ana Sample']])
  await expect(w.items.run({ kind: 'user' }, 'read', { item: id, record: note })).resolves.toMatchObject({ id: note, body: expect.stringContaining('Call Ana back') })
  // Answered: not asked again, and the source stays on the new sheet after a restart.
  await refresh()
  await w.reopen({ approvedSourcePaths: async () => [file] })
  expect((await row()).lookAlike).toBeUndefined()
  await expect(people()).resolves.toMatchObject({ sheet: DEC })
})

test('T-U-159 a new sheet that fails the tests leaves the item on its sheet with nothing written, and the reply and the row say why', async () => {
  const { w, id, file, row, addSheets, refresh, people } = await fixture()
  // Two contacts: the extension's test that counts one fails on this sheet.
  await addSheets({ [DEC]: [HEAD, ['bo@example.test', 'Bo Invented'], ['cy@example.test', 'Cy Invented']] })
  await refresh()
  const bytes = await fs.readFile(file)
  const registry = JSON.stringify(new SourceRegistry(w.dir).list())
  const failed = await w.items.switchToLookAlikeSheet(id, 'people', DEC).then(() => null, error => error)
  // The reason is CoOperate's own, so it stays a key with its values all the way down: the
  // window words it in the user's language (the test the example failed, and why).
  const why: SourceMessage = { key: 'sources:examples.exampleFailed', params: { action: 'count', meaning: 'Counts the one contact',
    reason: { key: 'sources:examples.expectedStep', params: { step: JSON.stringify({ value: { count: 1 } }) } } } }
  expect(failed).toMatchObject({ code: 'connector-untested', details: { reason: why } })
  expect(JSON.stringify(failed.details.reason)).not.toContain(englishT('sources:examples.expectedStep', { step: '' }).trim())
  expect(failed.message).toBe(englishT('extensions:itemSources.lookAlikeFailed', { sheet: DEC, current: NOV, name: 'Vendor renewal', reason: messageWords(why, englishT as never) }))
  expect(messageWords(why, englishT as never)).toBe('count — Counts the one contact: Expected {"value":{"count":1}}')
  await expect(fs.readFile(file)).resolves.toStrictEqual(bytes)
  expect(JSON.stringify(new SourceRegistry(w.dir).list())).toBe(registry)
  await expect(people()).resolves.not.toHaveProperty('sheet')
  await expect(row()).resolves.toMatchObject({ lookAlike: { sheet: DEC, current: NOV, failure: why } })
  // Kept as it is in item.yaml: after a restart the failure notice words the same reason.
  await w.reopen({ approvedSourcePaths: async () => [file] })
  expect((await row()).lookAlike?.failure).toStrictEqual(why)
  // Dismiss (Keep) ends it; the item still uses its own sheet.
  await w.items.keepSheet(id, 'people', DEC)
  expect((await row()).lookAlike).toBeUndefined()
  await expect(people()).resolves.toMatchObject({ tested: true })
})

test('T-U-159 Switch and Keep are refused for a sheet that was never offered, and for a read-only item', async () => {
  const { w, id } = await fixture()
  await expect(w.items.switchToLookAlikeSheet(id, 'people', 'Companies')).rejects.toMatchObject({ code: 'bad-args', message: englishT('extensions:itemSources.lookAlikeNotOffered', { sheet: 'Companies', title: 'Contacts' }) })
  await w.items.run({ kind: 'user' }, 'archive', { item: id })
  await expect(w.items.keepSheet(id, 'people', DEC)).rejects.toMatchObject({ code: 'read-only' })
})
