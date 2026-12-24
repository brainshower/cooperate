// Build 3 in Excel: the template's first rows, and the sparse sheet after a fix and a removal.
import { readFileSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runAction } from '../actions.mjs'
import { sourcesFor } from '../run-examples.mjs'
import { inspect } from './inspect.mjs'
import { excelOpens, cleanUp } from '../../../01-spreadsheet-libraries/src/excel-opens.mjs'
const ROOT = resolve(new URL('../..', import.meta.url).pathname)
const run = async (ext, file, steps, read) => {
  const dir = join(ROOT, 'extensions', ext); const schema = JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8'))
  const code = (await import(join(dir, 'actions.mjs'))).default
  const work = join(ROOT, 'out/b3', ext); rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true })
  const src = await sourcesFor(dir, schema, work)
  for (const [a, i] of steps) await runAction({ schema, code }, a, i, src)
  return { x: excelOpens(join(work, file), read), after: await inspect(join(work, file)) }
}
{ const { x, after } = await run('people-template', 'contacts.xlsx', [['add-person', { name: 'Kit Cole', email: 'kit@contoso.example', status: 'Lead' }], ['add-person', { name: 'Lee Park', email: 'lee@adatum.example', status: 'Won' }]], ['Contacts', 'A3'])
  console.log('template: Excel opens', x.opens, '| A3 =', x.value, '| table', after.features['table:Contacts'], '| dropdown', after.features['Contacts:dataValidations']) }
{ const { x, after } = await run('people-sparse', 'people.xlsx', [['set-status', { person: 'casey@fabrikam.example', status: 'Proposal' }], ['remove-person', { person: 'blake@contoso.example' }]], ['People', 'B10'])
  console.log('sparse: Excel opens', x.opens, '| Total (B10) =', x.value, '| title merge', after.features['People:merges']) }
cleanUp()
