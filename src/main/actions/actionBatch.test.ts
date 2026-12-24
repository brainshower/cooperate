// Related sheets of one workbook (REQ-002.7): an item's Contacts and Companies sources on two
// sheets of one file share one registry entry; an action, or a batch of lines, changes both
// sheets or neither, and one Undo puts both back. Made-up workbooks only.
// Test Plan: extension-sources §4.1.2
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { SourceRegistry } from '../sources/registry'
import { workspaceAction, type WorkspaceActionOptions } from './workspaceAction'

// The full library, untyped: the app's own declaration covers only what the engine uses.
const XlsxPopulate = createRequire(import.meta.url)('xlsx-populate')

let root: string, file: string, base: WorkspaceActionOptions
const contract = (sheet: string, identifier: string, fields: Record<string, unknown>) => JSON.stringify({ format: 'xlsx', sheet, headerRow: 1, identifier, fields })
const source = (title: string, file: string) => ({ title, meaning: title, kind: 'spreadsheet' as const, formats: ['xlsx' as const], access: 'read-write' as const, contract: file })

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'related-sheets-')))
  file = join(root, 'crm.xlsx')
  const wb = await XlsxPopulate.fromBlankAsync()
  wb.sheet(0).name('Contacts').cell('A1').value([['Email', 'Name', 'Company'], ['ana@example.test', 'Ana Sample', 'Bolt Works']])
  wb.addSheet('Companies').cell('A1').value([['Name', 'Country'], ['Bolt Works', 'UK']])
  await wb.toFileAsync(file)
  writeFileSync(join(root, 'contacts.json'), contract('Contacts', 'email', { email: { column: 'Email', type: 'text' }, name: { column: 'Name', type: 'text', required: true }, company: { column: 'Company', type: 'text' } }))
  writeFileSync(join(root, 'companies.json'), contract('Companies', 'name', { name: { column: 'Name', type: 'text' }, country: { column: 'Country', type: 'choice', allowed: ['UK', 'FR'], required: true } }))
  writeFileSync(join(root, 'actions.mjs'), `export default { async 'add-contact'({ email, name, company, country }, { companies }) {
    const known = (await companies.read()).some(row => row.id === company)
    return { plan: { contacts: [{ op: 'add', fields: { email, name, company } }], ...(!known && { companies: [{ op: 'add', fields: { name: company, country } }] }) } }
  } }`)
  // Both sources registered as the user connects them: one entry for the one file.
  const registry = new SourceRegistry(root)
  const entry = registry.connect(file, { extensionId: 'crm', itemId: 'item', sourceId: 'contacts', access: 'read-write' })
  registry.connect(file, { extensionId: 'crm', itemId: 'item', sourceId: 'companies', access: 'read-write' })
  const binding = { entryId: entry.id, path: file, access: 'read-write' as const, tested: true }
  base = { schema: { id: 'crm', sources: { contacts: source('Contacts', 'contacts.json'), companies: source('Companies', 'companies.json') },
    actions: { 'add-contact': { title: 'Add contact', description: 'Adds a contact, and the company when it is new', access: 'write', uses: ['contacts', 'companies'],
      inputs: { email: { type: 'text', meaning: 'Email' }, name: { type: 'text', meaning: 'Name' }, company: { type: 'text', meaning: 'Company' }, country: { type: 'text', meaning: 'Country' } },
      returns: { type: 'nothing', meaning: 'Saved' } } } } as unknown as WorkspaceActionOptions['schema'],
  workspace: { workspaceRoot: root, itemId: 'item', itemFolder: join(root, 'item'), by: { kind: 'user', through: 'crm' }, bindings: { contacts: binding, companies: binding } },
  codeFolder: root, name: 'add-contact', input: {}, readOnly: false, ctx: { today: '2026-11-25', now: '2026-11-25T12:00:00Z' } }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const sheets = async () => {
  const wb = await XlsxPopulate.fromFileAsync(file)
  return { contacts: wb.sheet('Contacts').usedRange()!.value(), companies: wb.sheet('Companies').usedRange()!.value() }
}
const NEW = { email: 'bo@example.test', name: 'Bo Invented', company: 'Cog Supply', country: 'FR' }

test('T-U-156 two sheets of one workbook are one registry entry; one action changes both, and one Undo puts both back', async () => {
  expect(new SourceRegistry(root).list()).toStrictEqual([expect.objectContaining({ path: file, owners: [expect.objectContaining({ sourceId: 'contacts' }), expect.objectContaining({ sourceId: 'companies' })] })])
  const before = readFileSync(file)
  const added = await workspaceAction({ ...base, input: NEW })
  expect(added).toMatchObject({ ok: true, change: expect.stringMatching(/^ch_/), changed: expect.arrayContaining(['contacts:bo@example.test', 'companies:Cog Supply']) })
  await expect(sheets()).resolves.toStrictEqual({ contacts: [['Email', 'Name', 'Company'], ['ana@example.test', 'Ana Sample', 'Bolt Works'], ['bo@example.test', 'Bo Invented', 'Cog Supply']],
    companies: [['Name', 'Country'], ['Bolt Works', 'UK'], ['Cog Supply', 'FR']] })
  await workspaceAction({ ...base, name: 'undo', input: { change: added.change } })
  expect(readFileSync(file)).toStrictEqual(before)
})

test('T-U-156 when the new company breaks its rule, neither sheet changes, for one action and for a batch whose second line fails', async () => {
  const before = readFileSync(file)
  await expect(workspaceAction({ ...base, input: { ...NEW, country: 'Atlantis' } })).rejects.toMatchObject({ code: 'contract' })
  expect(readFileSync(file)).toStrictEqual(before)
  // A batch publishes the lines before the one that fails as one change, both sheets together; one Undo takes them back.
  let failed: { code?: string; details?: { change?: string; failedLine?: number } } | undefined
  try { await workspaceAction({ ...base, inputs: [NEW, { ...NEW, email: 'cy@example.test', company: 'Dyn Ltd', country: 'Atlantis' }] }) } catch (error) { failed = error as typeof failed }
  expect(failed).toMatchObject({ code: 'contract', details: { failedLine: 2, change: expect.stringMatching(/^ch_/) } })
  expect((await sheets()).companies).toStrictEqual([['Name', 'Country'], ['Bolt Works', 'UK'], ['Cog Supply', 'FR']])
  expect((await sheets()).contacts).toHaveLength(3)
  await workspaceAction({ ...base, name: 'undo', input: { change: failed!.details!.change } })
  expect(readFileSync(file)).toStrictEqual(before)
})
