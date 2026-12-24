// After real actions, does Excel open the CRM's sheet cleanly, and did the table and its
// dropdown and conditional format follow the rows? Uses POC 1's Excel check.
import { readFileSync, cpSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runAction } from '../actions.mjs'
import { sourcesFor } from '../run-examples.mjs'
import { inspect } from './inspect.mjs'
import { excelOpens, cleanUp } from '../../../01-spreadsheet-libraries/src/excel-opens.mjs'

const ROOT = resolve(new URL('../..', import.meta.url).pathname)
const dir = join(ROOT, 'extensions/crm')
const schema = JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8'))
const code = (await import(join(dir, 'actions.mjs'))).default
const cases = {
  'add two contacts': [['add-contact', { name: 'Kit Cole', email: 'kit@contoso.example', tag: ['client'] }], ['add-contact', { name: 'Lee Park', email: 'lee@adatum.example', status: 'Won' }]],
  'remove a contact': [['remove-contact', { contact: 'devon@tailspin.example' }]],
  'log a call': [['log-call', { contact: 'gray@wingtip.example', on: '2026-11-25' }]],
}
for (const [label, steps] of Object.entries(cases)) {
  const work = join(ROOT, 'out', 'excel', label.replace(/ /g, '-'))
  rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true })
  const sources = await sourcesFor(dir, schema, work)
  for (const [a, input] of steps) await runAction({ schema, code }, a, input, sources)
  const f = (await inspect(join(work, 'contacts.xlsx'))).features
  const x = excelOpens(join(work, 'contacts.xlsx'), ['Summary', 'B9'])
  console.log(label.padEnd(18), `Excel opens: ${x.opens}, total contacts: ${x.value}, table: ${f['table:ContactsTable']}, dropdown: ${f['Contacts:dataValidations']}, colour rule: ${f['Contacts:conditionalFormats']}, links: ${f['Contacts:hyperlinks']}`)
}
cleanUp()
