// Phase 22, REQ-031 criterion 9 and REQ-007 criterion 8: the agent's two sheet commands.
// `data sheets` looks at a workbook's sheets, read only: one the user chose, before there is a
// contract, or a connected source. `data switch` takes a look-alike sheet the user was offered and
// agreed to in the chat, through the panel's own Switch route: the extension's tests first, nothing
// written when they fail. Made-up workbooks only.
// Test Plan: extension-sources §4.1.7, extension-sources §4.6.1
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { afterEach, expect, vi, test } from 'vitest'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { formatDataHuman } from '../../shared/dataFormat'
import { englishT } from '../../shared/i18n'
import { SourceRegistry } from '../sources/registry'
import { fingerprintOf } from '../sources/fileSafety'
import { AGENT, OTHER_AGENT, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith } from './testWorkspace'

// The full library, untyped: the app's own declaration covers only what the engine uses.
const XlsxPopulate = createRequire(import.meta.url)('xlsx-populate')

afterEach(closeWorkspaces)
vi.setConfig({ testTimeout: 20_000 })

const HEAD = ['Email', 'Name']
const NOV = 'Contacts Nov 2026', DEC = 'Contacts Dec 2026'
const CONTRACT = { format: 'xlsx', sheet: NOV, headerRow: 1, identifier: 'email',
  fields: { email: { column: 'Email', type: 'text' }, name: { column: 'Name', type: 'text', required: true } } }
const ACTIONS = `export default {
  async count(_, { people }) { return { result: { count: (await people.read()).length } } },
}`
const PANEL = { kind: 'panel', extension: 'notes-fixture' } as const

async function fixture() {
  const extension = knownExtension(NOTES_MANIFEST)
  extension.declaration.sources = { people: { title: 'Contacts', meaning: 'the people we work with', kind: 'spreadsheet', formats: ['xlsx'], access: 'read-write', contract: 'people.contract.json' } }
  // Its one test: there is one contact.
  extension.declaration.actions = {
    count: { title: 'Count', description: 'Counts the contacts', access: 'read', uses: ['people'], returns: { type: 'nothing', meaning: 'How many' },
      examples: [{ meaning: 'Counts the one contact', input: {}, data: 'as-is', then: [{ value: { count: 1 } }] }] },
  } as never
  const approved: string[] = []
  const notifySourceData = vi.fn()
  const w = await openWorkspace([extension], { approvedSourcePaths: async () => [...approved], isOpen: () => true, notifySourceData })
  extension.installedCodeFolder = async () => w.dir
  extension.readSourceContract = async () => fs.readFile(w.path('people.contract.json'), 'utf8')
  await fs.writeFile(w.path('people.contract.json'), JSON.stringify(CONTRACT))
  await fs.writeFile(w.path('actions.mjs'), ACTIONS)
  const file = w.path('contacts.xlsx')
  const wb = await XlsxPopulate.fromBlankAsync()
  wb.sheet(0).name(NOV).cell('A1').value([HEAD, ['ana@example.test', 'Ana Sample']])
  wb.addSheet('Contacts Oct 2026').cell('A1').value([HEAD])
  wb.addSheet('Companies').cell('A1').value([['Name', 'Country']])
  await wb.toFileAsync(file)
  approved.push(file)
  const id = await newBoard(w)
  await w.items.connectSource(id, 'people', file, 'read-write')
  /** A sheet added from outside, then the user's Refresh: the sheet is offered. */
  const offer = async (rows: unknown[][]) => {
    wb.addSheet(DEC).cell('A1').value(rows)
    await wb.toFileAsync(file)
    const saved = fingerprintOf(await fs.readFile(file))
    await vi.waitFor(() => expect(new SourceRegistry(w.dir).list()[0]!.fingerprint).toBe(saved), { timeout: 5000 })
    await vi.waitFor(async () => expect((await w.items.sourceRows(id))[0]!.outsideChange).toBe(true), { timeout: 5000 })
    w.items.clearSourceNotice(id)
    await w.items.offerLookAlikeSheets(id)
  }
  const people = async () => (await w.items.sourceContext(id)).bindings.people!
  return { w, id, file, approved, offer, people, notifySourceData }
}

/** A workbook the user chose in a file question, with a title above its headings. */
async function chosenWorkbook(dir: string, name: string, sheets: Record<string, unknown[][]>) {
  const wb = await XlsxPopulate.fromBlankAsync()
  Object.entries(sheets).forEach(([sheet, rows], index) => (index ? wb.addSheet(sheet) : wb.sheet(0).name(sheet)).cell('A1').value(rows))
  const path = `${dir}/${name}`
  await wb.toFileAsync(path)
  return path
}

test('T-U-161 data sheets lists a chosen workbook\'s sheets and which look alike, with the latest, before there is a contract', async () => {
  const { w, approved } = await fixture()
  const titled = [['Our contacts'], HEAD, ['ana@example.test', 'Ana Sample']]
  const path = await chosenWorkbook(w.dir, 'clients.xlsx', { Contacts: titled, 'Contacts (old)': titled, [NOV]: titled, Companies: [['Our companies'], ['Name', 'Country']] })
  approved.push(path)
  const before = await fs.readFile(path)
  const found = done(await w.items.run(AGENT, 'sheets', { file: 'clients.xlsx', header: 2 }))
  expect(found).toMatchObject({ file: 'clients.xlsx', path, headerRow: 2, sheets: ['Contacts', 'Contacts (old)', NOV, 'Companies'],
    lookAlike: [{ sheets: ['Contacts', 'Contacts (old)', NOV], latest: NOV }] })
  // Read only: the workbook is as it was.
  await expect(fs.readFile(path)).resolves.toStrictEqual(before)
  // With no date in any name, latest is null and the agent asks without suggesting one.
  const plain = await chosenWorkbook(w.dir, 'plain.xlsx', { People: [HEAD], 'People (copy)': [HEAD] })
  approved.push(plain)
  expect(done(await w.items.run(AGENT, 'sheets', { file: plain }))).toMatchObject({ sheets: ['People', 'People (copy)'], lookAlike: [{ sheets: ['People', 'People (copy)'], latest: null }] })
  expect(formatDataHuman('sheets', found)).toBe(`clients.xlsx: Contacts, Contacts (old), ${NOV}, Companies\nLook alike: Contacts, Contacts (old), ${NOV} (latest: ${NOV})`)
})

test('T-U-161 data sheets refuses a workbook the user didn\'t choose, a file that isn\'t a workbook, a bad header row, and a panel', async () => {
  const { w, approved } = await fixture()
  const unchosen = await chosenWorkbook(w.dir, 'unchosen.xlsx', { Contacts: [HEAD], 'Contacts (old)': [HEAD] })
  expect(refusedWith(await w.items.run(AGENT, 'sheets', { file: unchosen }), 'no-access').message).toBe(englishT('sources:sheets.notChosen', { file: 'unchosen.xlsx' }))
  const csv = w.path('people.csv')
  await fs.writeFile(csv, 'Email,Name\n')
  approved.push(csv)
  expect(refusedWith(await w.items.run(AGENT, 'sheets', { file: csv }), 'bad-args').message).toBe(englishT('sources:sheets.notWorkbook', { file: 'people.csv' }))
  expect(refusedWith(await w.items.run(AGENT, 'sheets', { file: w.path('gone.xlsx') }), 'no-file').message).toBe(englishT('sources:sheets.missing', { file: 'gone.xlsx' }))
  approved.push(unchosen)
  refusedWith(await w.items.run(AGENT, 'sheets', { file: unchosen, header: 0 }), 'bad-args')
  refusedWith(await w.items.run(AGENT, 'sheets', {}), 'bad-args')
  refusedWith(await w.items.run(PANEL, 'sheets', { file: unchosen }), 'bad-args')
})

test('T-U-161 data sheets on a connected source shows the sheet in use, the engine\'s discovery and the sheet offered', async () => {
  const { w, id, offer } = await fixture()
  expect(done(await w.items.run(OTHER_AGENT, 'sheets', { item: id, source: 'people' }))).toMatchObject({
    item: { id }, source: 'people', file: 'contacts.xlsx', sheet: NOV, sheets: [NOV, 'Contacts Oct 2026', 'Companies'],
    lookAlike: [{ sheets: [NOV, 'Contacts Oct 2026'], latest: NOV }], columns: { Email: 'A', Name: 'B' } })
  await offer([HEAD, ['bo@example.test', 'Bo Invented']])
  const found = done(await w.items.run(OTHER_AGENT, 'sheets', { item: id, source: 'people' }))
  expect(found).toMatchObject({ sheet: NOV, lookAlike: [{ sheets: [NOV, 'Contacts Oct 2026', DEC], latest: DEC }], offered: { sheet: DEC } })
  expect(found.offered).not.toHaveProperty('failure')
  expect(formatDataHuman('sheets', found)).toContain(`In use: ${NOV}\nLook alike: ${NOV}, Contacts Oct 2026, ${DEC} (latest: ${DEC})\nOffered: ${DEC}`)
  refusedWith(await w.items.run(AGENT, 'sheets', { item: id, source: 'calls' }), 'bad-args')
  refusedWith(await w.items.run(AGENT, 'sheets', { item: id }), 'bad-args')
  refusedWith(await w.items.run(PANEL, 'sheets', { item: id, source: 'people' }), 'bad-args')
})

test('T-U-162 data switch takes the offered sheet through Switch\'s route: tests first, nothing written, the offer answered, open panels told', async () => {
  const { w, id, file, offer, people, notifySourceData } = await fixture()
  await offer([HEAD, ['bo@example.test', 'Bo Invented']])
  const bytes = await fs.readFile(file)
  notifySourceData.mockClear()
  const result = done(await w.items.run(AGENT, 'switch', { item: id, source: 'people', sheet: DEC }))
  expect(result).toStrictEqual({ item: { id, name: 'Vendor renewal' }, source: 'people', sheet: DEC })
  expect(formatDataHuman('switch', result)).toBe(`Vendor renewal (${id}) now uses ${DEC} for people.`)
  await expect(fs.readFile(file)).resolves.toStrictEqual(bytes)
  await expect(people()).resolves.toMatchObject({ sheet: DEC, tested: true })
  expect((await w.items.sourceRows(id))[0]!.lookAlike).toBeUndefined()
  expect(notifySourceData).toHaveBeenCalledWith(id)
  // Answered: the same sheet isn't waiting any more.
  refusedWith(await w.items.run(AGENT, 'switch', { item: id, source: 'people', sheet: DEC }), 'bad-args')
})

test('T-U-162 data switch refuses without control, from a panel, and for a sheet never offered; failing tests change nothing and say why', async () => {
  const { w, id, file, offer, people } = await fixture()
  // Contacts Oct 2026 looks alike but was there at connection: only the user's offer can be taken.
  expect(refusedWith(await w.items.run(AGENT, 'switch', { item: id, source: 'people', sheet: 'Contacts Oct 2026' }), 'bad-args').message)
    .toBe(englishT('extensions:itemSources.lookAlikeNotOffered', { sheet: 'Contacts Oct 2026', title: 'Contacts' }))
  // Two contacts: the extension's test that counts one fails on this sheet.
  await offer([HEAD, ['bo@example.test', 'Bo Invented'], ['cy@example.test', 'Cy Invented']])
  refusedWith(await w.items.run(OTHER_AGENT, 'switch', { item: id, source: 'people', sheet: DEC }), 'not-in-control')
  refusedWith(await w.items.run(PANEL, 'switch', { item: id, source: 'people', sheet: DEC }), 'bad-args')
  const bytes = await fs.readFile(file)
  const failed = refusedWith(await w.items.run(AGENT, 'switch', { item: id, source: 'people', sheet: DEC }), 'connector-untested' as never)
  expect(failed.reason).toMatchObject({ key: 'sources:examples.exampleFailed', params: { action: 'count' } })
  expect(failed.message).toContain(englishT('sources:examples.expectedStep', { step: JSON.stringify({ value: { count: 1 } }) }))
  await expect(fs.readFile(file)).resolves.toStrictEqual(bytes)
  await expect(people()).resolves.not.toHaveProperty('sheet')
  // The panel's failure notice shows it, and data sheets tells the agent the reason in words.
  expect((await w.items.sourceRows(id))[0]!.lookAlike).toMatchObject({ sheet: DEC, failure: { key: 'sources:examples.exampleFailed' } })
  expect(done(await w.items.run(AGENT, 'sheets', { item: id, source: 'people' })).offered.failure).toContain('count — Counts the one contact')
})
