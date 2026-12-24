// Exercise the shipped example checker against the original extension examples and made-up files.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import type { ItemSourceBinding } from '../../shared/extensionData'
import { BRAND } from '../../shared/brand'
import { createSourceFile } from '../sources/formats'
import { checkItemExamples } from './itemExamples'

const poc = resolve('src/test/fixtures/connector-reference')
const files: Record<string, Record<string, string>> = {
  books:{books:'books.json'},'deck-presenter':{deck:'review.pptx'},habits:{},'sticky-board':{},
  inventory: { stock: 'stock.xlsx' }, projects: { projects: 'projects.xlsx', milestones: 'projects.xlsx' },
  crm: { contacts: 'contacts.xlsx' }, expenses: { expenses: 'expenses.csv' }, clients: { clients: 'clients.xlsx' },
  budget: { budget: 'budget.xlsx' }, 'people-csv': { people: 'people.csv' },
  'people-template': { people: 'contacts.xlsx' }, 'people-sparse': { people: 'people.xlsx' },
}

it.each(Object.entries(files))('T-U-043 runs each file-backed action in %s through the installed example checker', async (id, sourceFiles) => {
  const scratch = mkdtempSync(join(tmpdir(), 'installed-source-'))
  try {
    const folder = join(scratch, 'code')
    const original = join(poc, 'extensions', id)
    const sample = join(poc, 'samples', id)
    cpSync(original, folder, { recursive: true })
    const schema: ExtensionDeclaration = JSON.parse(readFileSync(join(folder, 'extension.json'), 'utf8'))
    const actions = readFileSync(join(folder, 'actions.mjs'), 'utf8')
    const local = actions.includes('../_shared/people-actions.mjs') ? readFileSync(join(poc, 'extensions/_shared/people-actions.mjs'), 'utf8') : actions
    writeFileSync(join(folder, 'actions.mjs'), local.replaceAll('../../kit/actions.mjs', BRAND.pinned.cliCommand))
    const bindings: Record<string, ItemSourceBinding> = {}
    for (const [sourceId, filename] of Object.entries(sourceFiles)) {
      const source = schema.sources![sourceId]!
      if(source.kind==='mcp')throw Error('Expected a file fixture')
      const path = join(scratch, filename)
      if (existsSync(join(sample, filename))) cpSync(join(sample, filename), path)
      else if (source.starts === 'new-file') {
        await createSourceFile(path, source, JSON.parse(readFileSync(join(folder, source.contract), 'utf8')))
      }
      bindings[sourceId] = { path, access: source.access, entryId: filename.replace(/\./g, '-') }
    }
    for (const action of Object.values(schema.actions ?? {})) for (const example of action.examples ?? []) {
      for (const replacement of Object.values(example.replace ?? {})) {
        const target = join(folder, 'test-files', replacement)
        if (existsSync(target)) continue
        mkdirSync(dirname(target), { recursive: true })
        cpSync(join(sample, replacement), target)
      }
    }
    // The full 13-extension compatibility suite also covers the POC own-record adapter.
    // Installed own-record actions have their separate workspace integration cases in phase B.
    const fileActions=schema.actions??{}
    expect(Object.keys(fileActions).length).toBeGreaterThan(0)
    if (id === 'expenses') {
      // The supplied bank export needs the identifier column the examples introduce.
      await expect(checkItemExamples({ ...schema, actions: fileActions }, folder, bindings,{root:scratch,itemId:'example',folder:sample}))
        .rejects.toMatchObject({ code: 'connector-untested', message: expect.stringContaining('Column missing: Nr') })
      cpSync(bindings.expenses!.path, join(folder, 'test-files/before-identifier.csv'))
      cpSync(join(folder, 'test-files/expenses-with-nr.csv'), bindings.expenses!.path)
      // The installed item now has a valid source. Exercise the original missing-column
      // assertions against the export they describe, regardless of today's connected file.
      for (const action of Object.values(fileActions)) for (const example of action.examples ?? []) {
        if (example.expect === 'contract' && example.data === 'as-is' && !example.replace) {
          example.replace = { expenses: 'before-identifier.csv' }
        }
      }
    }
    await checkItemExamples({ ...schema, actions: fileActions }, folder, bindings,{root:scratch,itemId:'example',folder:sample})
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}, 240_000)
